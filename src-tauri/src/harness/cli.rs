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

fn common_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = env::var_os("PATH")
        .map(|raw| env::split_paths(&raw).collect::<Vec<_>>())
        .unwrap_or_default();
    let home = crate::settings::home_dir();
    for extra in [
        home.join(".opencode").join("bin"),
        home.join(".local").join("bin"),
        home.join(".cargo").join("bin"),
        home.join(".bun").join("bin"),
        home.join(".volta").join("bin"),
        home.join(".fnm").join("current").join("bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ] {
        if !dirs.contains(&extra) {
            dirs.push(extra);
        }
    }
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
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(25));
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

fn staged_opencode_dirs(home: &Path) -> Vec<PathBuf> {
    // Staged CLI copies unpacked by OpenCode Rune desktop (newest version first).
    let staged_root = home
        .join(".local")
        .join("share")
        .join("rune-opencode.stable")
        .join("cli");
    if let Ok(entries) = std::fs::read_dir(&staged_root) {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.path())
            .collect();
        dirs.sort_by(|a, b| {
            let parse = |p: &Path| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| {
                        let clean = s.strip_prefix('v').unwrap_or(s);
                        let mut parts = clean.split(['.', '-', '+']);
                        (
                            parts
                                .next()
                                .and_then(|x| x.parse::<u64>().ok())
                                .unwrap_or(0),
                            parts
                                .next()
                                .and_then(|x| x.parse::<u64>().ok())
                                .unwrap_or(0),
                            parts
                                .next()
                                .and_then(|x| x.parse::<u64>().ok())
                                .unwrap_or(0),
                        )
                    })
                    .unwrap_or((0, 0, 0))
            };
            parse(b)
                .cmp(&parse(a))
                .then_with(|| b.file_name().cmp(&a.file_name()))
        });
        return dirs;
    }
    Vec::new()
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

fn opencode_search(home: PathBuf) -> impl Iterator<Item = PathBuf> {
    let bundled = [
        #[cfg(not(windows))]
        PathBuf::from("/usr/share/opencode/opencode-cli"),
        #[cfg(not(windows))]
        PathBuf::from("/Applications/OpenCode.app/Contents/MacOS/opencode-cli"),
        #[cfg(not(windows))]
        PathBuf::from("/Applications/OpenCode.app/Contents/Resources/opencode-cli"),
    ];
    let user_dirs =
        [".opencode", ".local", ".cargo", ".bun"].map(|name| home.join(name).join("bin"));
    let staged = std::iter::once_with(move || staged_opencode_dirs(&home)).flatten();
    let dirs = common_bin_dirs();
    bundled
        .into_iter()
        .chain(staged.flat_map(|dir| in_dir(dir, "opencode-cli")))
        .chain(
            user_dirs
                .into_iter()
                .flat_map(|dir| in_dir(dir, "opencode")),
        )
        .chain(
            ["opencode-cli", "opencode"]
                .into_iter()
                .flat_map(move |name| {
                    dirs.clone()
                        .into_iter()
                        .flat_map(move |dir| in_dir(dir, name))
                }),
        )
}

pub(super) fn opencode_candidates() -> impl Iterator<Item = PathBuf> {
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
        .chain(std::iter::once_with(move || opencode_search(home)).flatten())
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
