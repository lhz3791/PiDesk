//! Privileged or silent installation and relaunch for a downloaded,
//! signature-verified PiDesk package. Manifest and checksum checks live in the
//! Node helper; this side only accepts a platform installer inside the app's
//! update cache and hands the running process over to the new binary.
#[cfg(target_os = "linux")]
use anyhow::bail;
use anyhow::{ensure, Context, Result};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};
use tauri::AppHandle;

fn valid_package_name(artifact: &Path) -> bool {
    let name = artifact
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    #[cfg(target_os = "linux")]
    {
        name.ends_with(".deb") || name.ends_with(".rpm")
    }
    #[cfg(target_os = "windows")]
    {
        name.ends_with(".exe")
    }
    #[cfg(target_os = "macos")]
    {
        name.ends_with(".tar.gz")
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = name;
        false
    }
}

/** Reject anything the helper did not place under `<profile>/updates/`. */
pub fn validate_artifact(path: &str, profile: &Path) -> Result<PathBuf> {
    let cache = profile
        .join("updates")
        .canonicalize()
        .context("Update cache is missing")?;
    let artifact = Path::new(path)
        .canonicalize()
        .context("Update package is missing")?;
    ensure!(
        artifact.starts_with(&cache),
        "Update package is outside the update cache"
    );
    ensure!(
        valid_package_name(&artifact),
        "Update package has an unexpected extension"
    );
    ensure!(artifact.is_file(), "Update package is not a file");
    Ok(crate::settings::strip_verbatim(artifact))
}

/** Install a verified `.deb` or `.rpm` package with the desktop's polkit prompt. */
#[cfg(target_os = "linux")]
pub fn install_linux_package(path: &Path) -> Result<()> {
    ensure!(
        Path::new("/usr/bin/pkexec").is_file(),
        "Installing an update requires polkit (pkexec)"
    );
    let is_rpm = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("rpm"));
    let mut cmd = Command::new("/usr/bin/pkexec");
    if is_rpm {
        let rpm = if Path::new("/usr/bin/rpm").is_file() {
            "/usr/bin/rpm"
        } else {
            "/bin/rpm"
        };
        cmd.arg(rpm).args(["-U", "--replacepkgs"]).arg(path);
    } else {
        let dpkg = if Path::new("/usr/bin/dpkg").is_file() {
            "/usr/bin/dpkg"
        } else {
            "/bin/dpkg"
        };
        cmd.arg(dpkg)
            .arg("-i")
            .arg(path)
            .env("DEBIAN_FRONTEND", "noninteractive");
    }
    let output = cmd
        .stdin(Stdio::null())
        .output()
        .context("Could not start the installer")?;
    if output.status.success() {
        return Ok(());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail = [stderr.trim(), stdout.trim()]
        .into_iter()
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if detail.is_empty() {
        bail!("Installer exited with {}", output.status);
    }
    bail!("{detail}")
}

#[cfg(target_os = "linux")]
fn linux_launcher(current: &Path) -> Result<&Path> {
    use std::os::unix::{ffi::OsStrExt, fs::PermissionsExt};

    let installed = Path::new("/opt/PiDesk/pidesk-desktop");
    let launcher = if current.starts_with("/opt/PiDesk/bin") && installed.is_file() {
        installed
    } else if current.is_file() {
        current
    } else {
        // Rebuilding a running Cargo binary unlinks the old inode. Linux
        // appends this marker to /proc/self/exe, even for same-version builds.
        let path = current
            .as_os_str()
            .as_bytes()
            .strip_suffix(b" (deleted)")
            .context("Could not locate the PiDesk executable")?;
        Path::new(std::ffi::OsStr::from_bytes(path))
    };
    let meta = launcher
        .metadata()
        .context("Could not locate the PiDesk executable")?;
    ensure!(
        meta.is_file() && meta.permissions().mode() & 0o111 != 0,
        "PiDesk is not executable"
    );
    Ok(launcher)
}

/**
 * Start a detached shell that waits for this process to exit, then launches
 * the installed wrapper. Starting the new copy while this one still holds the
 * single-instance lock would make it hand focus back and quit instead.
 */
#[cfg(target_os = "linux")]
pub fn schedule_relaunch(app: &AppHandle) -> Result<()> {
    let current = std::env::current_exe().context("Could not locate the running app")?;
    let launcher = linux_launcher(&current)?;
    let pid = std::process::id().to_string();
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg("while kill -0 \"$1\" 2>/dev/null; do sleep 0.1; done; exec \"$2\"")
        .args(["sh", &pid])
        .arg(launcher)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Own process group so the relauncher survives the app's exit cleanup.
    command.process_group(0);
    command.spawn().context("Could not schedule the restart")?;
    let handle = app.clone();
    thread::spawn(move || {
        // Let the invoke reply reach the window before the app exits.
        thread::sleep(Duration::from_millis(200));
        handle.exit(0);
    });
    Ok(())
}

#[cfg(target_os = "windows")]
fn encode_powershell_command(script: &str) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let utf16: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    STANDARD.encode(utf16)
}

#[cfg(target_os = "windows")]
fn spawn_hidden_powershell(script: &str, envs: &[(&str, &std::ffi::OsStr)]) -> Result<()> {
    // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP keeps PowerShell headless
    // while preserving the hidden console host PowerShell requires (DETACHED_PROCESS
    // causes powershell.exe to exit 0 immediately without executing -Command).
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    let encoded = encode_powershell_command(script);
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-EncodedCommand",
            &encoded,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    for (key, value) in envs {
        command.env(key, value);
    }
    command
        .spawn()
        .context("Could not start the Windows update helper")?;
    Ok(())
}

/**
 * Wait for this process to exit, run the staged NSIS installer silently if one
 * was downloaded (avoiding Windows file-lock errors on the running binary),
 * and relaunch the updated PiDesk binary.
 */
#[cfg(target_os = "windows")]
pub fn schedule_install_and_relaunch(
    app: &AppHandle,
    profile: &Path,
    installer: Option<&Path>,
) -> Result<()> {
    use std::ffi::OsStr;
    let current = crate::settings::strip_verbatim(
        std::env::current_exe().context("Could not locate the running app")?,
    );
    let installed = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|base| base.join("PiDesk").join("pidesk-tauri.exe"));
    let launcher = installed.filter(|path| path.is_file()).unwrap_or(current);
    let log_dir = profile.join("logs");
    let _ = std::fs::create_dir_all(&log_dir);
    let log_path = log_dir.join("updater.log");
    let pid = std::process::id().to_string();
    let script = r#"
$ErrorActionPreference = 'Continue'
$log = $env:PIDESK_UPDATER_LOG
function Write-Log([string]$msg) {
    if ($log) {
        try { Add-Content -LiteralPath $log -Value ("[" + (Get-Date -Format 'o') + "] " + $msg) -Encoding UTF8 } catch {}
    }
}
Write-Log ("start waitPid=" + $env:PIDESK_WAIT_PID + " installer=" + $env:PIDESK_UPDATER_EXE + " relaunch=" + $env:PIDESK_RELAUNCH_EXE)
$waitPid = [int]$env:PIDESK_WAIT_PID
for ($i = 0; $i -lt 200; $i++) {
    if (-not (Get-Process -Id $waitPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 150
}
Start-Sleep -Milliseconds 300
if ($env:PIDESK_UPDATER_EXE -and (Test-Path -LiteralPath $env:PIDESK_UPDATER_EXE)) {
    $exitCode = -1
    for ($attempt = 1; $attempt -le 2; $attempt++) {
        $proc = Start-Process -FilePath $env:PIDESK_UPDATER_EXE -ArgumentList '/S' -Wait -PassThru
        $exitCode = $proc.ExitCode
        Write-Log ("installer attempt=" + $attempt + " exit=" + $exitCode)
        if ($exitCode -eq 0) { break }
        Start-Sleep -Seconds 1
    }
}
$exe = $env:PIDESK_RELAUNCH_EXE
if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {
    $exe = Join-Path $env:LOCALAPPDATA 'PiDesk\pidesk-tauri.exe'
}
if (Test-Path -LiteralPath $exe) {
    Write-Log ("relaunch " + $exe)
    Start-Process -FilePath $exe
} else {
    Write-Log ("relaunch missing: " + $exe)
}
"#;
    let empty = OsStr::new("");
    let installer_os = installer.map(Path::as_os_str).unwrap_or(empty);
    spawn_hidden_powershell(
        script,
        &[
            ("PIDESK_WAIT_PID", OsStr::new(&pid)),
            ("PIDESK_RELAUNCH_EXE", launcher.as_os_str()),
            ("PIDESK_UPDATER_EXE", installer_os),
            ("PIDESK_UPDATER_LOG", log_path.as_os_str()),
        ],
    )?;
    let handle = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        handle.exit(0);
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn macos_app_bundle(current_exe: &Path) -> Option<PathBuf> {
    current_exe
        .ancestors()
        .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
        .map(Path::to_path_buf)
}

/**
 * Wait for this process to exit, replace the enclosing `.app` bundle from the
 * verified `.app.tar.gz` archive (with atomic backup/rollback), and relaunch it.
 */
#[cfg(target_os = "macos")]
pub fn schedule_install_and_relaunch(
    app: &AppHandle,
    profile: &Path,
    installer: Option<&Path>,
) -> Result<()> {
    let current = std::env::current_exe().context("Could not locate the running app")?;
    let bundle = macos_app_bundle(&current).unwrap_or_else(|| PathBuf::from("/Applications/PiDesk.app"));
    let log_dir = profile.join("logs");
    let _ = std::fs::create_dir_all(&log_dir);
    let log_path = log_dir.join("updater.log");
    let pid = std::process::id().to_string();
    let script = r#"
log() { printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >> "$PIDESK_UPDATER_LOG"; }
log "start waitPid=$PIDESK_WAIT_PID tar=$PIDESK_UPDATER_TAR bundle=$PIDESK_APP_BUNDLE"
i=0
while kill -0 "$PIDESK_WAIT_PID" 2>/dev/null && [ "$i" -lt 200 ]; do
  sleep 0.15
  i=$((i + 1))
done
if [ -n "$PIDESK_UPDATER_TAR" ] && [ -f "$PIDESK_UPDATER_TAR" ]; then
  parent="$(dirname "$PIDESK_APP_BUNDLE")"
  stage="$(mktemp -d "$parent/.pidesk-update.XXXXXX")"
  if /usr/bin/tar -xzf "$PIDESK_UPDATER_TAR" -C "$stage"; then
    next="$(find "$stage" -maxdepth 2 -name '*.app' -type d | head -n 1)"
    if [ -n "$next" ]; then
      backup="${PIDESK_APP_BUNDLE}.bak.$$"
      rm -rf "$backup"
      if [ -e "$PIDESK_APP_BUNDLE" ]; then mv "$PIDESK_APP_BUNDLE" "$backup"; fi
      if mv "$next" "$PIDESK_APP_BUNDLE"; then
        rm -rf "$backup"
        log "replaced bundle successfully"
      else
        if [ -e "$backup" ]; then mv "$backup" "$PIDESK_APP_BUNDLE"; fi
        log "failed to replace bundle; restored backup"
      fi
    else
      log "no .app bundle found in archive"
    fi
  else
    log "tar extraction failed"
  fi
  rm -rf "$stage"
fi
if [ -d "$PIDESK_APP_BUNDLE" ]; then
  log "relaunch $PIDESK_APP_BUNDLE"
  /usr/bin/open -n "$PIDESK_APP_BUNDLE"
fi
"#;
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg(script)
        .env("PIDESK_WAIT_PID", &pid)
        .env("PIDESK_APP_BUNDLE", &bundle)
        .env("PIDESK_UPDATER_LOG", &log_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(archive) = installer {
        command.env("PIDESK_UPDATER_TAR", archive);
    } else {
        command.env_remove("PIDESK_UPDATER_TAR");
    }
    command.process_group(0);
    command
        .spawn()
        .context("Could not schedule the macOS update restart")?;
    let handle = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        handle.exit(0);
    });
    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn schedule_relaunch(_app: &AppHandle) -> Result<()> {
    anyhow::bail!("In-app updates are not supported on this platform")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn relaunch_finds_a_rebuilt_binary_and_rejects_a_missing_replacement() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir()?;
        let binary = temp.path().join("pidesk-tauri");
        let replaced = temp.path().join("pidesk-tauri (deleted)");
        assert!(linux_launcher(&replaced).is_err());
        std::fs::write(&binary, b"build")?;
        assert!(linux_launcher(&replaced).is_err());
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755))?;
        assert_eq!(linux_launcher(&replaced)?, binary);
        assert_eq!(linux_launcher(&binary)?, binary);
        Ok(())
    }

    #[test]
    fn accepts_only_platform_packages_inside_the_update_cache() {
        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("updates");
        std::fs::create_dir_all(&cache).unwrap();
        let sample = if cfg!(target_os = "windows") {
            "pidesk-desktop-0.3.11.exe"
        } else if cfg!(target_os = "macos") {
            "pidesk-desktop-0.3.11.app.tar.gz"
        } else {
            "pidesk-desktop-0.3.11.deb"
        };
        let pkg = cache.join(sample);
        std::fs::write(&pkg, b"pkg").unwrap();
        assert!(validate_artifact(pkg.to_str().unwrap(), temp.path()).is_ok());

        #[cfg(target_os = "linux")]
        {
            let rpm = cache.join("pidesk-desktop-0.3.11.rpm");
            std::fs::write(&rpm, b"rpm").unwrap();
            assert!(validate_artifact(rpm.to_str().unwrap(), temp.path()).is_ok());
        }

        let other = temp.path().join(sample);
        std::fs::write(&other, b"pkg").unwrap();
        assert!(validate_artifact(other.to_str().unwrap(), temp.path()).is_err());

        let text = cache.join("notes.txt");
        std::fs::write(&text, b"text").unwrap();
        assert!(validate_artifact(text.to_str().unwrap(), temp.path()).is_err());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn hidden_powershell_runner_executes_encoded_script() {
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("ran.txt");
        let script = r#"Set-Content -LiteralPath $env:PIDESK_TEST_MARKER -Value 'ok' -NoNewline"#;
        spawn_hidden_powershell(script, &[("PIDESK_TEST_MARKER", marker.as_os_str())]).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if marker.is_file() {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(std::fs::read_to_string(&marker).unwrap(), "ok");
    }
}
