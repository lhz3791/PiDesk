//! Platform desktop integration: notifications, external opener, and clipboard text copy.
use crate::string;
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn is_external_url(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

#[cfg(unix)]
const SANDBOX_DATA_ROOT: &str = "/mnt/data";

#[cfg(unix)]
const BLOCKED_SANDBOX_EXTENSIONS: &[&str] = &[
    "sh", "bash", "zsh", "desktop", "appimage", "run", "command", "exe", "bat", "cmd", "ps1", "vbs",
];

/// Allow non-executable deliverables and directories under `/mnt/data` (codex/sandbox outputs).
#[cfg(unix)]
pub(crate) fn is_approved_sandbox_file_in(canonical: &Path, sandbox_root: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let Ok(base) = std::fs::canonicalize(sandbox_root) else {
        return false;
    };
    if !canonical.starts_with(&base) {
        return false;
    }
    let Ok(meta) = std::fs::metadata(canonical) else {
        return false;
    };
    if meta.is_dir() {
        return true;
    }
    if !meta.is_file() {
        return false;
    }
    if meta.permissions().mode() & 0o111 != 0 {
        return false;
    }
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    !BLOCKED_SANDBOX_EXTENSIONS.contains(&ext.as_str())
}

#[cfg(unix)]
fn is_approved_sandbox_file(canonical: &Path) -> bool {
    is_approved_sandbox_file_in(canonical, Path::new(SANDBOX_DATA_ROOT))
}

/// Only allow safe external web/mail links or existing files inside an approved workspace
/// (or non-executable deliverables inside `/mnt/data` on Unix).
pub(crate) fn validate_open_target(target: &str, roots: &[String]) -> Result<String> {
    let trimmed = target.trim();
    ensure!(
        !trimmed.is_empty() && !trimmed.chars().any(char::is_control),
        "Invalid target"
    );
    if is_external_url(trimmed) {
        return Ok(trimmed.to_owned());
    }
    let (_, path) = approved_file_path(trimmed, roots)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Return the approved root too, so remote reads can stay confined to it.
pub(crate) fn approved_file_path(target: &str, roots: &[String]) -> Result<(PathBuf, PathBuf)> {
    let trimmed = target.trim();
    ensure!(!trimmed.chars().any(char::is_control), "Invalid target");
    ensure!(
        !trimmed.starts_with("\\\\") && !trimmed.starts_with("//"),
        "Network paths are not allowed"
    );
    let path = Path::new(trimmed);
    ensure!(path.is_absolute(), "Only approved workspace paths can be opened");
    let canonical = std::fs::canonicalize(path).context("Path not found")?;
    let root = roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .find(|base| canonical.starts_with(base));
    #[cfg(unix)]
    let root = root.or_else(|| {
        is_approved_sandbox_file(&canonical).then(|| PathBuf::from(SANDBOX_DATA_ROOT))
    });
    let root = root.context("Path is outside open workspaces")?;
    let clean = crate::settings::strip_verbatim(canonical);
    let text = clean.to_string_lossy();
    ensure!(
        !text.starts_with("\\\\") && !text.starts_with("//"),
        "Network paths are not allowed"
    );
    Ok((root, clean))
}

#[cfg(target_os = "linux")]
pub fn call(
    app: Option<&tauri::AppHandle>,
    channel: &str,
    value: &Value,
    roots: &[String],
) -> Result<Value> {
    use std::{io::Write, process::Stdio, time::Duration};
    match channel {
        "pi:notify" => {
            let _ = crate::child("notify-send")
                .args([
                    "--",
                    string(&value["title"])?,
                    value["body"].as_str().unwrap_or_default(),
                ])
                .status();
        }
        "pi:open-path" => {
            let path = validate_open_target(string(value)?, roots)?;
            let mut opened = crate::child("xdg-open").arg(&path).status()?.success();
            if !opened {
                // Fall back to the containing directory when no MIME handler is registered (e.g. `.glb`).
                let target = Path::new(&path);
                if target.is_file() {
                    if let Some(parent) = target.parent() {
                        opened = crate::child("xdg-open")
                            .arg(parent)
                            .status()
                            .is_ok_and(|s| s.success());
                    }
                }
            }
            ensure!(opened, "Could not open path");
        }
        _ => {
            let text = string(value)?.to_owned();
            if let Some(handle) = app {
                // Native GTK clipboard works on both Wayland and X11 without spawning xclip.
                let (tx, rx) = std::sync::mpsc::sync_channel(1);
                handle.run_on_main_thread(move || {
                    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
                    clipboard.set_text(&text);
                    let _ = tx.send(());
                })?;
                let _ = rx.recv_timeout(Duration::from_secs(2));
            } else {
                let mut child = crate::child("xclip")
                    .args(["-selection", "clipboard"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()?;
                let sent = child.stdin.take().unwrap().write_all(text.as_bytes());
                let status = child.wait()?;
                sent?;
                ensure!(status.success(), "Clipboard unavailable");
            }
        }
    }
    Ok(Value::Null)
}

#[cfg(target_os = "windows")]
pub fn call(
    _app: Option<&tauri::AppHandle>,
    channel: &str,
    value: &Value,
    roots: &[String],
) -> Result<Value> {
    match channel {
        "pi:notify" => {
            let title = string(&value["title"])?.to_owned();
            let body = value["body"].as_str().unwrap_or_default().to_owned();
            // Dispatch the WinRT toast asynchronously so IPC never waits on PowerShell startup.
            std::thread::spawn(move || {
                let script = r#"
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$nodes = $xml.GetElementsByTagName('text')
$nodes.Item(0).AppendChild($xml.CreateTextNode($env:PIDESK_NOTIFY_TITLE)) | Out-Null
$nodes.Item(1).AppendChild($xml.CreateTextNode($env:PIDESK_NOTIFY_BODY)) | Out-Null
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('dev.pidesk.desktop').Show($toast)
"#;
                let _ = crate::child("powershell.exe")
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-WindowStyle",
                        "Hidden",
                        "-Command",
                        script,
                    ])
                    .env("PIDESK_NOTIFY_TITLE", title)
                    .env("PIDESK_NOTIFY_BODY", body)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status();
            });
        }
        "pi:open-path" => {
            use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};
            use windows_sys::Win32::UI::{
                Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL,
            };
            let path = validate_open_target(string(value)?, roots)?;
            let verb: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
            let file: Vec<u16> = OsStr::new(&path).encode_wide().chain(Some(0)).collect();
            let result = unsafe {
                ShellExecuteW(
                    ptr::null_mut(),
                    verb.as_ptr(),
                    file.as_ptr(),
                    ptr::null(),
                    ptr::null(),
                    SW_SHOWNORMAL,
                )
            };
            ensure!((result as isize) > 32, "Could not open path");
        }
        _ => {
            let text = string(value)?.to_owned();
            let mut clipboard = arboard::Clipboard::new().context("Clipboard unavailable")?;
            clipboard.set_text(text).context("Clipboard unavailable")?;
        }
    }
    Ok(Value::Null)
}

#[cfg(target_os = "macos")]
pub fn call(
    _app: Option<&tauri::AppHandle>,
    channel: &str,
    value: &Value,
    roots: &[String],
) -> Result<Value> {
    match channel {
        "pi:notify" => {
            let title = string(&value["title"])?.to_owned();
            let body = value["body"].as_str().unwrap_or_default().to_owned();
            std::thread::spawn(move || {
                let _ = crate::child("/usr/bin/osascript")
                    .args([
                        "-e",
                        "on run argv",
                        "-e",
                        "display notification (item 2 of argv) with title (item 1 of argv)",
                        "-e",
                        "end run",
                        "--",
                        &title,
                        &body,
                    ])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status();
            });
        }
        "pi:open-path" => {
            let path = validate_open_target(string(value)?, roots)?;
            ensure!(
                crate::child("/usr/bin/open").arg(path).status()?.success(),
                "Could not open path"
            );
        }
        _ => {
            let text = string(value)?.to_owned();
            let mut clipboard = arboard::Clipboard::new().context("Clipboard unavailable")?;
            clipboard.set_text(text).context("Clipboard unavailable")?;
        }
    }
    Ok(Value::Null)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn call(
    _app: Option<&tauri::AppHandle>,
    _channel: &str,
    _value: &Value,
    _roots: &[String],
) -> Result<Value> {
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn open_target_allows_web_links_and_workspace_files_only() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let workspace = dir.path().join("project");
        let outside = dir.path().join("outside.txt");
        fs::create_dir(&workspace)?;
        fs::write(&outside, "secret")?;
        let inside = workspace.join("readme.md");
        fs::write(&inside, "hello")?;
        let roots = vec![workspace.to_string_lossy().into_owned()];

        assert_eq!(
            validate_open_target("https://example.com/docs", &roots)?,
            "https://example.com/docs"
        );
        assert_eq!(
            validate_open_target("http://localhost:8080", &roots)?,
            "http://localhost:8080"
        );
        assert_eq!(
            validate_open_target("mailto:dev@example.com", &roots)?,
            "mailto:dev@example.com"
        );
        assert!(validate_open_target(inside.to_str().unwrap(), &roots).is_ok());

        for rejected in [
            "",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "http:no-slashes",
            "https://example.com/\nnewline",
            r"\\attacker\share\evil.exe",
            "//attacker/share/evil.exe",
            "relative/path.txt",
            outside.to_str().unwrap(),
        ] {
            assert!(
                validate_open_target(rejected, &roots).is_err(),
                "expected rejection for {rejected:?}"
            );
        }

        #[cfg(unix)]
        {
            let escape = workspace.join("escape.txt");
            std::os::unix::fs::symlink(&outside, &escape)?;
            assert!(validate_open_target(escape.to_str().unwrap(), &roots).is_err());
        }
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn sandbox_file_check_allows_deliverables_and_blocks_executables_and_escapes() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir()?;
        let sandbox = dir.path().join("data");
        let outside = dir.path().join("secret.glb");
        fs::create_dir(&sandbox)?;
        fs::write(&outside, "secret")?;

        let sub = sandbox.join("models");
        fs::create_dir(&sub)?;
        assert!(is_approved_sandbox_file_in(&fs::canonicalize(&sub)?, &sandbox));

        for name in ["model.glb", "scene.blend", "pack.zip", "preview.jpg"] {
            let file = sandbox.join(name);
            fs::write(&file, "data")?;
            assert!(
                is_approved_sandbox_file_in(&fs::canonicalize(&file)?, &sandbox),
                "expected sandbox deliverable {name} to be allowed"
            );
        }

        let exec_file = sandbox.join("tool.glb");
        fs::write(&exec_file, "bin")?;
        let mut perms = fs::metadata(&exec_file)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&exec_file, perms)?;
        assert!(!is_approved_sandbox_file_in(&fs::canonicalize(&exec_file)?, &sandbox));

        for blocked in ["run.sh", "evil.desktop", "app.AppImage", "script.bat"] {
            let file = sandbox.join(blocked);
            fs::write(&file, "script")?;
            assert!(
                !is_approved_sandbox_file_in(&fs::canonicalize(&file)?, &sandbox),
                "expected sandbox file {blocked} to be rejected"
            );
        }

        let escape = sandbox.join("escape.glb");
        std::os::unix::fs::symlink(&outside, &escape)?;
        assert!(!is_approved_sandbox_file_in(&fs::canonicalize(&escape)?, &sandbox));
        Ok(())
    }
}
