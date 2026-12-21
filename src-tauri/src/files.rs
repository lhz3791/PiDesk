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

pub fn call(channel: &str, root: &Path, args: &Value) -> Result<Value> {
    let path = inside(root, args[1].as_str().unwrap_or(""))?;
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
        "pi:files-preview" => preview(root, &path),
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
}
