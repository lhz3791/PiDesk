//! File descriptors stay rooted in the approved workspace, including during a
//! concurrent symlink swap. Never truncate until the opened fd is verified.
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
#[cfg(target_os = "linux")]
use rustix::fs::{openat2, Mode, OFlags, ResolveFlags};
use serde_json::{json, Value};
#[cfg(target_os = "linux")]
use std::os::fd::AsRawFd;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

const TEXT: u64 = 512 * 1024;
const IMAGE: u64 = 10 * 1024 * 1024;
const AUDIO: u64 = 25 * 1024 * 1024;

pub fn inside(root: &Path, name: &str) -> Result<PathBuf> {
    let path = root.join(name);
    let rel = path.strip_prefix(root)?;
    ensure!(
        !rel.components().any(|c| c == Component::ParentDir),
        "path is outside the workspace"
    );
    Ok(path)
}

#[cfg(target_os = "linux")]
fn open(root: &Path, path: &Path, flags: OFlags) -> Result<File> {
    let dir = File::open(root)?;
    let base = root.canonicalize()?;
    let target = path.canonicalize()?;
    ensure!(target.starts_with(&base), "path is outside the workspace");
    let rel = target.strip_prefix(base)?;
    let fd = openat2(
        dir,
        if rel.as_os_str().is_empty() {
            Path::new(".")
        } else {
            rel
        },
        flags | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOCTTY,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_MAGICLINKS,
    )?;
    Ok(File::from(fd))
}

pub fn open_readonly(root: &Path, path: &Path) -> Result<File> {
    #[cfg(target_os = "linux")]
    {
        open(root, path, OFlags::RDONLY)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let base = root.canonicalize()?;
        let target = path.canonicalize()?;
        ensure!(target.starts_with(&base), "path is outside the workspace");
        Ok(File::open(&target)?)
    }
}

#[cfg(target_os = "linux")]
fn listing(root: &Path, path: &Path) -> Result<Value> {
    let dir = open(root, path, OFlags::RDONLY | OFlags::DIRECTORY)?;
    let mut entries = Vec::new();
    let mut truncated = false;
    for item in fs::read_dir(format!("/proc/self/fd/{}", dir.as_raw_fd()))? {
        let item = item?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        let full = path.join(&name);
        let mut kind = item.file_type()?;
        if kind.is_symlink() {
            let Ok(file) = open(root, &full, OFlags::PATH) else {
                continue;
            };
            kind = file.metadata()?.file_type();
        }
        if kind.is_dir() && matches!(name.as_str(), ".git" | "node_modules") {
            continue;
        }
        if !kind.is_dir() && !kind.is_file() {
            continue;
        }
        if entries.len() >= 5000 {
            truncated = true;
            break;
        }
        entries.push((
            !kind.is_dir(),
            name.to_lowercase(),
            json!({"name":name,"path":full,"isDirectory":kind.is_dir()}),
        ));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    if entries.len() > 500 {
        truncated = true;
        entries.truncate(500);
    }
    Ok(
        json!({"cwd":path,"truncated":truncated,"entries":entries.into_iter().map(|e|e.2).collect::<Vec<_>>() }),
    )
}

#[cfg(not(target_os = "linux"))]
fn listing(root: &Path, path: &Path) -> Result<Value> {
    let base = root.canonicalize()?;
    let target = path.canonicalize()?;
    ensure!(target.starts_with(&base), "path is outside the workspace");
    ensure!(target.is_dir(), "not a directory");
    let mut entries = Vec::new();
    let mut truncated = false;
    for item in fs::read_dir(&target)? {
        let item = item?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        let full = path.join(&name);
        let mut kind = item.file_type()?;
        if kind.is_symlink() {
            let Ok(resolved) = full.canonicalize() else {
                continue;
            };
            if !resolved.starts_with(&base) {
                continue;
            }
            let Ok(meta) = fs::metadata(&resolved) else {
                continue;
            };
            kind = meta.file_type();
        }
        if kind.is_dir() && matches!(name.as_str(), ".git" | "node_modules") {
            continue;
        }
        if !kind.is_dir() && !kind.is_file() {
            continue;
        }
        if entries.len() >= 5000 {
            truncated = true;
            break;
        }
        entries.push((
            !kind.is_dir(),
            name.to_lowercase(),
            json!({"name":name,"path":full,"isDirectory":kind.is_dir()}),
        ));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    if entries.len() > 500 {
        truncated = true;
        entries.truncate(500);
    }
    Ok(
        json!({"cwd":path,"truncated":truncated,"entries":entries.into_iter().map(|e|e.2).collect::<Vec<_>>() }),
    )
}

fn language(ext: &str) -> Option<&str> {
    Some(match ext {
        "js" | "cjs" | "mjs" | "jsx" => "javascript",
        "ts" | "cts" | "mts" | "tsx" => "typescript",
        "bash" | "profile" | "sh" | "zsh" => "bash",
        "md" | "markdown" | "mdx" => "markdown",
        "diff" | "patch" => "diff",
        "html" | "htm" | "xml" => "xml",
        "py" | "pyi" => "python",
        "yaml" | "yml" => "yaml",
        "rs" => "rust",
        "css" | "json" | "go" | "sql" => ext,
        _ => return None,
    })
}

fn preview(root: &Path, path: &Path) -> Result<Value> {
    let file = open_readonly(root, path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "not a file");
    let size = meta.len();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "jpeg",
        "ico" => "x-icon",
        "svg" => "svg+xml",
        "avif" | "bmp" | "gif" | "png" | "webp" => ext.as_str(),
        _ => "",
    };
    let audio_mime = match ext.as_str() {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "weba" => "audio/webm",
        _ => "",
    };
    let mut buf = Vec::new();
    if !audio_mime.is_empty() {
        if size <= AUDIO {
            file.take(AUDIO + 1).read_to_end(&mut buf)?;
        }
        if size > AUDIO || buf.len() as u64 > AUDIO {
            return Ok(json!({"kind":"too-large","size":size,"path":path}));
        }
        return Ok(
            json!({"kind":"audio","size":size,"path":path,"dataUrl":format!("data:{};base64,{}",audio_mime,STANDARD.encode(buf))}),
        );
    }
    if !mime.is_empty() {
        if size <= IMAGE {
            file.take(IMAGE + 1).read_to_end(&mut buf)?;
        }
        if size > IMAGE || buf.len() as u64 > IMAGE {
            return Ok(json!({"kind":"too-large","size":size,"path":path}));
        }
        return Ok(
            json!({"kind":"image","size":size,"path":path,"dataUrl":format!("data:image/{mime};base64,{}",STANDARD.encode(buf))}),
        );
    }
    file.take(TEXT).read_to_end(&mut buf)?;
    if buf.contains(&0) {
        return Ok(json!({"kind":"binary","size":size,"path":path}));
    }
    let mut answer = json!({"kind":"text","path":path,"content":String::from_utf8_lossy(&buf),"size":size,"truncated":size>TEXT});
    if let Some(lang) = language(&ext) {
        answer["language"] = json!(lang)
    }
    Ok(answer)
}

#[cfg(unix)]
const SANDBOX_DATA_ROOT: &str = "/mnt/data";

#[cfg(unix)]
const SANDBOX_MEDIA_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "ico", "svg", "avif", "bmp", "gif", "png", "webp", "wav", "mp3", "ogg", "oga",
    "opus", "m4a", "aac", "flac", "weba",
];

#[cfg(unix)]
fn preview_sandbox_media_in(sandbox_root: &Path, raw: &str) -> Option<Result<Value>> {
    let target = Path::new(raw);
    if !target.is_absolute()
        || !target.starts_with(sandbox_root)
        || target == sandbox_root
        || target.components().any(|c| c == Component::ParentDir)
    {
        return None;
    }
    let ext = target
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !SANDBOX_MEDIA_EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }
    Some(preview(sandbox_root, target))
}

#[cfg(unix)]
fn preview_sandbox_media(raw: &str) -> Option<Result<Value>> {
    preview_sandbox_media_in(Path::new(SANDBOX_DATA_ROOT), raw)
}

#[cfg(not(unix))]
fn preview_sandbox_media(_raw: &str) -> Option<Result<Value>> {
    None
}

pub fn call(channel: &str, root: &Path, args: &Value) -> Result<Value> {
    let raw = args[1].as_str().unwrap_or("");
    if channel == "pi:files-preview" {
        return match inside(root, raw) {
            Ok(path) => preview(root, &path),
            Err(err) => preview_sandbox_media(raw).unwrap_or(Err(err)),
        };
    }
    let path = inside(root, raw)?;
    match channel {
        "pi:files-list" => listing(root, &path),
        "pi:files-save" => {
            let text = crate::string(&args[2])?;
            ensure!(text.len() <= 4 * 1024 * 1024, "file is too large to save");
            let existing = open_readonly(root, &path)?;
            let meta = existing.metadata()?;
            ensure!(meta.is_file(), "not a file");
            // Release the read handle before atomic replace so Windows does not reject the move.
            drop(existing);
            let base = root.canonicalize()?;
            let target = path.canonicalize()?;
            ensure!(target.starts_with(&base), "path is outside the workspace");
            let parent = target
                .parent()
                .ok_or_else(|| anyhow::anyhow!("path has no parent directory"))?;
            let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
            tmp.as_file().set_permissions(meta.permissions())?;
            tmp.write_all(text.as_bytes())?;
            tmp.persist(&target)?;
            preview(root, &path)
        }
        _ => anyhow::bail!("Unknown file command"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_and_payloads() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let path = root.join("a.rs");
        fs::write(&path, "hi")?;
        fs::create_dir(root.join(".git"))?;
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/passwd", root.join("link"))?;
            assert!(preview(root, &root.join("link")).is_err());
        }
        assert!(inside(root, "../escape").is_err());
        assert_eq!(listing(root, root)?["entries"].as_array().unwrap().len(), 1);
        assert_eq!(
            call("pi:files-save", root, &json!([root, path, "中文"]))?["size"],
            6
        );
        assert_eq!(preview(root, &path)?["language"], "rust");
        assert!(call("pi:files-save", root, &json!([root, "missing", "test"])).is_err());
        fs::write(&path, [0, 1])?;
        assert_eq!(preview(root, &path)?["kind"], "binary");
        fs::write(root.join("a.png"), [1, 2, 3])?;
        assert_eq!(
            preview(root, &root.join("a.png"))?["dataUrl"],
            "data:image/png;base64,AQID"
        );
        fs::write(root.join("a.wav"), b"RIFF")?;
        let wav = preview(root, &root.join("a.wav"))?;
        assert_eq!(wav["kind"], "audio");
        assert_eq!(wav["dataUrl"], "data:audio/wav;base64,UklGRg==");
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn sandbox_media_preview_allows_media_and_blocks_text_and_escapes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let sandbox = dir.path().join("data");
        let outside = dir.path().join("outside.png");
        fs::create_dir(&sandbox)?;
        fs::write(&outside, [1, 2, 3])?;

        let img = sandbox.join("preview.png");
        fs::write(&img, [1, 2, 3])?;
        let preview = preview_sandbox_media_in(&sandbox, img.to_str().unwrap())
            .expect("media file should be handled")?;
        assert_eq!(preview["kind"], "image");
        assert_eq!(preview["dataUrl"], "data:image/png;base64,AQID");

        let note = sandbox.join("notes.txt");
        fs::write(&note, "hello")?;
        assert!(preview_sandbox_media_in(&sandbox, note.to_str().unwrap()).is_none());

        let escape = sandbox.join("escape.png");
        std::os::unix::fs::symlink(&outside, &escape)?;
        assert!(preview_sandbox_media_in(&sandbox, escape.to_str().unwrap())
            .expect("symlinked media extension should be rejected")
            .is_err());

        let traversal = format!("{}/../outside.png", sandbox.display());
        assert!(preview_sandbox_media_in(&sandbox, &traversal).is_none());
        Ok(())
    }
}
