//! Discover CLI candidates lazily and share version probes for unchanged binaries.
use std::{
    collections::{HashMap, HashSet},
    env,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_VERSION_BYTES: usize = 4096;
const VERSION_TTL: Duration = Duration::from_secs(300);

struct Version {
    stamp: (u64, u64, SystemTime),
    checked: Instant,
    output: String,
}

type Slot = Arc<Mutex<Option<Version>>>;
static VERSIONS: LazyLock<Mutex<HashMap<PathBuf, Slot>>> = LazyLock::new(Mutex::default);

pub(super) fn run_version_probe(bin: &Path) -> Option<String> {
    // Bootstrap, sidebar sync and foreground opens can all discover the same CLI.
    // Serialize only probes of that executable, never unrelated harnesses.
    let slot = {
        let mut versions = VERSIONS.lock().unwrap();
        if versions.len() >= 16 && !versions.contains_key(bin) {
            versions.clear();
        }
        versions.entry(bin.to_owned()).or_default().clone()
    };
    let mut cached = slot.lock().unwrap();
    let meta = bin.metadata().ok()?;
    let Ok(modified) = meta.modified() else {
        return read_version(bin).map(|(output, _)| output);
    };
    let stamp = (crate::sessions::file_identity(&meta), meta.len(), modified);
    if let Some(hit) = cached
        .as_ref()
        .filter(|v| v.stamp == stamp && v.checked.elapsed() < VERSION_TTL)
    {
        return Some(hit.output.clone());
    }
    let (output, success) = read_version(bin)?;
    if success && !output.trim().is_empty() {
        *cached = Some(Version {
            stamp,
            checked: Instant::now(),
            output: output.clone(),
        });
    }
    Some(output)
}

fn append_extra_bin_dirs(dirs: &mut Vec<PathBuf>, home: &Path, grok_home: Option<&str>) {
    let mut extras = vec![home.join(".opencode").join("bin")];
    if let Some(custom) = grok_home.map(str::trim).filter(|s| !s.is_empty()) {
        extras.push(PathBuf::from(custom).join("bin"));
    }
    extras.extend([
        home.join(".grok").join("bin"),
        home.join(".local").join("bin"),
        home.join(".cargo").join("bin"),
        home.join(".bun").join("bin"),
        home.join(".volta").join("bin"),
        home.join(".fnm").join("current").join("bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    for extra in extras {
        if !dirs.contains(&extra) {
            dirs.push(extra);
        }
    }
}

fn common_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = env::var_os("PATH")
        .map(|raw| env::split_paths(&raw).collect::<Vec<_>>())
        .unwrap_or_default();
    let home = crate::settings::home_dir();
    let grok_home = env::var("GROK_HOME").ok();
    append_extra_bin_dirs(&mut dirs, &home, grok_home.as_deref());
    dirs
}

fn bin_extensions() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        // npm also installs an extensionless POSIX shell shim on Windows.
        // Prefer the native binary in the same directory, then Windows shims.
        &[".exe", ".cmd", ".bat"]
    }
    #[cfg(not(windows))]
    {
        &[""]
    }
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub(super) fn find_on_path(names: &[&str]) -> Option<PathBuf> {
    let dirs = common_bin_dirs();
    for name in names {
        for dir in &dirs {
            for ext in bin_extensions() {
                let candidate = dir.join(format!("{name}{ext}"));
                if is_executable(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

/// Validates the output of `opencode --version`.
/// Rejects the `opencode-rune` desktop GUI binary (which cannot run `opencode acp`).
pub(crate) fn classify_opencode_version_output(output: &str) -> Result<String, &'static str> {
    let trimmed = output.lines().next().unwrap_or("").trim();
    if trimmed.is_empty() {
        return Err("empty-version");
    }
    if trimmed.to_ascii_lowercase().contains("opencode-rune") {
        return Err("desktop-binary-only");
    }
    Ok(trimmed.to_owned())
}

fn read_version(bin: &Path) -> Option<(String, bool)> {
    let mut cmd = crate::child(bin);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(s) = stdout {
            let _ = s.take(MAX_VERSION_BYTES as u64).read_to_end(&mut buf);
        }
        buf
    });
    let err_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(s) = stderr {
            let _ = s.take(MAX_VERSION_BYTES as u64).read_to_end(&mut buf);
        }
        buf
    });
    let started = Instant::now();
    let deadline = started + PROBE_TIMEOUT;
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                // Most native version commands finish in a few milliseconds.
                // Back off for slow wrappers without rounding every probe to 25 ms.
                let delay = if started.elapsed() < Duration::from_millis(100) {
                    2
                } else {
                    25
                };
                thread::sleep(Duration::from_millis(delay));
            }
            Err(_) => return None,
        }
    };
    let mut buf = out_reader.join().unwrap_or_default();
    let err_buf = err_reader.join().unwrap_or_default();
    if buf.is_empty() {
        buf = err_buf;
    }
    Some((String::from_utf8_lossy(&buf).into_owned(), success))
}

// Cache a successful Windows lookup briefly, so a foreground open after
// sidebar discovery need not stat every directory on a long or remote PATH.
#[cfg(any(windows, test))]
struct Preferred {
    path: Option<std::ffi::OsString>,
    home: PathBuf,
    executable: PathBuf,
    found: Instant,
}

#[cfg(any(windows, test))]
impl Preferred {
    fn current(&self, path: Option<&std::ffi::OsStr>, home: &Path) -> Option<PathBuf> {
        (self.path.as_deref() == path
            && self.home == home
            && self.found.elapsed() < Duration::from_secs(60))
        .then(|| self.executable.clone())
    }
}

#[cfg(windows)]
static PREFERRED: Mutex<Option<Preferred>> = Mutex::new(None);

#[cfg(windows)]
pub(super) fn remember_opencode(executable: &Path) {
    let mut cached = PREFERRED.lock().unwrap();
    let path = env::var_os("PATH");
    let home = crate::settings::home_dir();
    if cached
        .as_ref()
        .and_then(|c| c.current(path.as_deref(), &home))
        .as_deref()
        != Some(executable)
    {
        *cached = Some(Preferred {
            path,
            home,
            executable: executable.into(),
            found: Instant::now(),
        });
    }
}

fn in_dir(dir: PathBuf, name: &'static str) -> impl Iterator<Item = PathBuf> {
    bin_extensions()
        .iter()
        .map(move |ext| dir.join(format!("{name}{ext}")))
}

// Use the same standalone CLI as the shell. Do not fall back to an app bundle
// or a versioned copy staged by the desktop application.
fn opencode_search(dirs: Vec<PathBuf>) -> impl Iterator<Item = PathBuf> {
    dirs.into_iter().flat_map(|dir| in_dir(dir, "opencode"))
}

pub(crate) fn invalidate_version(bin: &Path) {
    VERSIONS.lock().unwrap().remove(bin);
}

pub(super) fn opencode_candidates() -> impl Iterator<Item = PathBuf> {
    #[cfg(windows)]
    let home = crate::settings::home_dir();
    #[cfg(windows)]
    let preferred = PREFERRED
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|c| c.current(env::var_os("PATH").as_deref(), &home));
    #[cfg(not(windows))]
    let preferred: Option<PathBuf> = None;
    let mut seen = HashSet::new();
    preferred
        .into_iter()
        .chain(std::iter::once_with(|| opencode_search(common_bin_dirs())).flatten())
        .filter(move |path| seen.insert(path.clone()) && is_executable(path))
}

#[test]
fn preferred_cli_expires_and_tracks_search_environment() {
    use std::ffi::OsStr;
    let home = Path::new("home");
    let path = Some(OsStr::new("bin"));
    let mut cli = Preferred {
        path: path.map(Into::into),
        home: home.into(),
        executable: "bin/opencode.exe".into(),
        found: Instant::now(),
    };
    assert_eq!(cli.current(path, home), Some(cli.executable.clone()));
    assert!(cli.current(None, home).is_none());
    assert!(cli.current(path, Path::new("other")).is_none());
    cli.found -= Duration::from_secs(61);
    assert!(cli.current(path, home).is_none());
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    #[test]
    fn custom_grok_home_bin_is_included_without_duplicates() {
        let mut dirs = vec![PathBuf::from("/usr/bin")];
        append_extra_bin_dirs(&mut dirs, Path::new("/home/u"), Some(" /custom/grok "));
        assert!(dirs.contains(&PathBuf::from("/custom/grok/bin")));
        assert!(dirs.contains(&PathBuf::from("/home/u/.grok/bin")));
        let custom_pos = dirs
            .iter()
            .position(|d| d == Path::new("/custom/grok/bin"))
            .unwrap();
        let default_pos = dirs
            .iter()
            .position(|d| d == Path::new("/home/u/.grok/bin"))
            .unwrap();
        assert!(custom_pos < default_pos);
        append_extra_bin_dirs(&mut dirs, Path::new("/home/u"), Some("/custom/grok"));
        assert_eq!(
            dirs.iter()
                .filter(|d| *d == Path::new("/custom/grok/bin"))
                .count(),
            1
        );
    }

    #[test]
    fn standalone_opencode_follows_path_without_desktop_fallbacks() {
        let dirs = vec![PathBuf::from("/custom/bin"), PathBuf::from("/usr/bin")];
        assert_eq!(
            opencode_search(dirs).collect::<Vec<_>>(),
            vec![
                PathBuf::from("/custom/bin/opencode"),
                PathBuf::from("/usr/bin/opencode")
            ]
        );
        assert_eq!(opencode_search(Vec::new()).count(), 0);
    }

    #[test]
    fn overlapping_probes_share_one_process_and_refresh_on_replacement() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let bin = temp.path().join("cli");
        let install = |version: &str| -> anyhow::Result<()> {
            let next = temp.path().join("next");
            fs::write(
                &next,
                format!("#!/bin/sh\necho x >> \"$0.calls\"\necho {version}\n"),
            )?;
            fs::set_permissions(&next, fs::Permissions::from_mode(0o755))?;
            fs::rename(next, &bin)?;
            Ok(())
        };
        install("1.0")?;
        thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| assert_eq!(run_version_probe(&bin).as_deref(), Some("1.0\n")));
            }
        });
        install("2.0")?;
        assert_eq!(run_version_probe(&bin).as_deref(), Some("2.0\n"));
        assert_eq!(fs::read_to_string(temp.path().join("cli.calls"))?, "x\nx\n");
        fs::remove_file(&bin)?;
        assert!(run_version_probe(&bin).is_none());
        Ok(())
    }
}
