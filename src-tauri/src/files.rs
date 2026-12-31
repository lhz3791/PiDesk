//! File descriptors stay rooted in the approved workspace, including during a
//! concurrent symlink swap. Never truncate until the opened fd is verified.
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
#[cfg(target_os = "linux")]
use rustix::fs::{openat2, Mode, OFlags, ResolveFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(target_os = "linux")]
use std::os::fd::AsRawFd;
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::UNIX_EPOCH,
};

const TEXT: u64 = 512 * 1024;
const IMAGE: u64 = 10 * 1024 * 1024;
const AUDIO: u64 = 25 * 1024 * 1024;
// Keep media preview chunks small enough to clear relay frame limits after double base64.
const PREVIEW_CHUNK: u64 = 512 * 1024;
const SEARCH_MAX_DEPTH: usize = 12;
const SEARCH_MAX_VISITED: usize = 20_000;
const SEARCH_MAX_CANDIDATES: usize = 1000;
const MAX_SAVE_BYTES: usize = 4 * 1024 * 1024;

static SAVE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn is_skipped_search_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | ".next" | ".nuxt" | "__pycache__" | ".venv" | "venv"
    )
}

fn search_rank(name_lower: &str, rel_lower: &str, query_lower: &str) -> u8 {
    if name_lower == query_lower {
        0
    } else if name_lower.starts_with(query_lower) {
        1
    } else if name_lower.contains(query_lower) {
        2
    } else if rel_lower.contains(query_lower) {
        3
    } else {
        4
    }
}

fn search(root: &Path, query: &str, limit: usize) -> Result<Value> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(json!({ "query": "", "entries": [], "truncated": false }));
    }
    let query_lower = trimmed.to_lowercase();
    let tokens: Vec<&str> = query_lower.split_whitespace().collect();
    let limit = limit.clamp(1, 200);
    let base = root.canonicalize()?;
    let mut stack: Vec<(PathBuf, usize)> = vec![(base.clone(), 0)];
    let mut visited = 0usize;
    let mut truncated = false;
    let mut candidates: Vec<(u8, usize, String, Value)> = Vec::new();

    while let Some((dir, depth)) = stack.pop() {
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        for item in read_dir {
            let Ok(item) = item else {
                continue;
            };
            visited += 1;
            if visited > SEARCH_MAX_VISITED {
                truncated = true;
                break;
            }
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            let full = dir.join(&name);
            let Ok(mut kind) = item.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                let Ok(canon) = full.canonicalize() else {
                    continue;
                };
                if !canon.starts_with(&base) {
                    continue;
                }
                let Ok(meta) = fs::metadata(&canon) else {
                    continue;
                };
                kind = meta.file_type();
            }
            if kind.is_dir() {
                if depth < SEARCH_MAX_DEPTH && !is_skipped_search_dir(&name) {
                    stack.push((full, depth + 1));
                }
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let Ok(rel_path) = full.strip_prefix(&base) else {
                continue;
            };
            let rel = rel_path.to_string_lossy().replace('\\', "/");
            let rel_lower = rel.to_lowercase();
            if !tokens.iter().all(|token| rel_lower.contains(token)) {
                continue;
            }
            let name_lower = name.to_lowercase();
            let rank = search_rank(&name_lower, &rel_lower, &query_lower);
            candidates.push((
                rank,
                rel.len(),
                rel_lower,
                json!({
                    "name": name,
                    "path": root.join(rel_path),
                    "relativePath": rel,
                    "isDirectory": false,
                }),
            ));
            if candidates.len() >= SEARCH_MAX_CANDIDATES {
                truncated = true;
                break;
            }
        }
        if truncated {
            break;
        }
    }

    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));
    if candidates.len() > limit {
        truncated = true;
        candidates.truncate(limit);
    }
    let entries: Vec<Value> = candidates.into_iter().map(|entry| entry.3).collect();
    Ok(json!({ "query": trimmed, "entries": entries, "truncated": truncated }))
}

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

fn media_spec(path: &Path) -> Option<(&'static str, String, u64)> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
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
    if !audio_mime.is_empty() {
        return Some(("audio", audio_mime.to_owned(), AUDIO));
    }
    let image_sub = match ext.as_str() {
        "jpg" | "jpeg" => "jpeg",
        "ico" => "x-icon",
        "svg" => "svg+xml",
        "avif" | "bmp" | "gif" | "png" | "webp" => ext.as_str(),
        _ => "",
    };
    if !image_sub.is_empty() {
        return Some(("image", format!("image/{image_sub}"), IMAGE));
    }
    None
}

fn preview(root: &Path, path: &Path) -> Result<Value> {
    preview_with_options(root, path, false)
}

fn preview_with_options(root: &Path, path: &Path, chunked: bool) -> Result<Value> {
    let file = open_readonly(root, path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "not a file");
    let size = meta.len();
    let mut buf = Vec::new();
    if let Some((kind, mime, limit)) = media_spec(path) {
        if size > limit {
            return Ok(json!({"kind":"too-large","size":size,"path":path}));
        }
        if chunked && size > PREVIEW_CHUNK {
            let modified = meta.modified()?;
            let to_read = size.min(PREVIEW_CHUNK) as usize;
            buf.resize(to_read, 0);
            let mut file = file;
            file.read_exact(&mut buf)?;
            ensure!(file.metadata()?.modified()? == modified, "file changed");
            return Ok(json!({
                "kind": kind,
                "mime": mime,
                "size": size,
                "modified": modified.duration_since(UNIX_EPOCH).ok(),
                "path": path,
                "chunked": true,
                "offset": 0,
                "data": STANDARD.encode(&buf),
            }));
        }
        file.take(limit + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > limit {
            return Ok(json!({"kind":"too-large","size":size,"path":path}));
        }
        return Ok(json!({
            "kind": kind,
            "size": size,
            "path": path,
            "dataUrl": format!("data:{mime};base64,{}", STANDARD.encode(buf)),
        }));
    }
    let mut size = meta.len();
    let mut buf = Vec::new();
    for attempt in 0..2 {
        let mut handle = open_readonly(root, path)?;
        let before = handle.metadata()?;
        size = before.len();
        buf.clear();
        Read::by_ref(&mut handle).take(TEXT).read_to_end(&mut buf)?;
        let after = handle.metadata()?;
        if attempt == 1 || (before.modified().ok() == after.modified().ok() && before.len() == after.len()) {
            break;
        }
    }
    if buf.contains(&0) {
        return Ok(json!({"kind":"binary","size":size,"path":path}));
    }
    let truncated = size > TEXT;
    let mut answer = json!({"kind":"text","path":path,"content":String::from_utf8_lossy(&buf),"size":size,"truncated":truncated});
    if !truncated {
        answer["rev"] = json!(sha256_hex(&buf));
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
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
fn sandbox_media_target_in(sandbox_root: &Path, raw: &str) -> Option<PathBuf> {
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
    Some(target.to_path_buf())
}

#[cfg(all(test, unix))]
fn preview_sandbox_media_in(sandbox_root: &Path, raw: &str) -> Option<Result<Value>> {
    sandbox_media_target_in(sandbox_root, raw).map(|target| preview(sandbox_root, &target))
}

#[cfg(unix)]
fn resolve_preview_target(root: &Path, raw: &str) -> Result<(PathBuf, PathBuf)> {
    match inside(root, raw) {
        Ok(path) => Ok((root.to_path_buf(), path)),
        Err(err) => {
            let sandbox = Path::new(SANDBOX_DATA_ROOT);
            match sandbox_media_target_in(sandbox, raw) {
                Some(target) => Ok((sandbox.to_path_buf(), target)),
                None => Err(err),
            }
        }
    }
}

#[cfg(not(unix))]
fn resolve_preview_target(root: &Path, raw: &str) -> Result<(PathBuf, PathBuf)> {
    Ok((root.to_path_buf(), inside(root, raw)?))
}

pub fn preview_chunk(root: &Path, raw: &str, offset: u64) -> Result<Value> {
    let (base, path) = resolve_preview_target(root, raw)?;
    let (_, _, limit) = media_spec(&path).ok_or_else(|| anyhow::anyhow!("not a media file"))?;
    let mut file = open_readonly(&base, &path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "not a file");
    let size = meta.len();
    ensure!(size <= limit, "file is too large to preview");
    ensure!(offset <= size, "invalid preview offset");
    let modified = meta.modified()?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0u8; (size - offset).min(PREVIEW_CHUNK) as usize];
    file.read_exact(&mut bytes)?;
    ensure!(file.metadata()?.modified()? == modified, "file changed");
    Ok(json!({
        "size": size,
        "modified": modified.duration_since(UNIX_EPOCH).ok(),
        "offset": offset,
        "data": STANDARD.encode(&bytes),
    }))
}

fn save_file(root: &Path, path: &Path, text: &str, options: Option<&Value>) -> Result<Value> {
    ensure!(text.len() <= MAX_SAVE_BYTES, "file is too large to save");
    let expected_rev = options
        .and_then(|v| v.get("expectedRev"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let force = options
        .and_then(|v| v.get("force"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let create_if_missing = options
        .and_then(|v| v.get("createIfMissing"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let _guard = SAVE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    match open_readonly(root, path) {
        Err(err) => {
            let missing = !path.exists() && fs::symlink_metadata(path).is_err();
            if missing && force && create_if_missing {
                let base = root.canonicalize()?;
                let parent = path
                    .parent()
                    .ok_or_else(|| anyhow::anyhow!("path has no parent directory"))?
                    .canonicalize()?;
                ensure!(parent.starts_with(&base), "path is outside the workspace");
                let mut tmp = tempfile::NamedTempFile::new_in(&parent)?;
                tmp.write_all(text.as_bytes())?;
                tmp.persist(path)?;
                return preview(root, path);
            }
            if missing && expected_rev.is_some() {
                return Ok(json!({ "kind": "deleted", "path": path }));
            }
            Err(err)
        }
        Ok(mut existing) => {
            let meta = existing.metadata()?;
            ensure!(meta.is_file(), "not a file");
            if !force {
                if let Some(expected) = expected_rev {
                    let mut current_bytes = Vec::new();
                    Read::by_ref(&mut existing)
                        .take(MAX_SAVE_BYTES as u64 + 1)
                        .read_to_end(&mut current_bytes)?;
                    let current_rev = sha256_hex(&current_bytes);
                    if current_rev != expected {
                        drop(existing);
                        let current = preview(root, path)?;
                        return Ok(json!({
                            "kind": "conflict",
                            "path": path,
                            "current": current,
                        }));
                    }
                }
            }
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
            preview(root, path)
        }
    }
}

pub fn call(channel: &str, root: &Path, args: &Value) -> Result<Value> {
    if channel == "pi:files-search" {
        let query = args.get(1).and_then(|v| v.as_str()).unwrap_or("");
        let limit = args.get(2).and_then(|v| v.as_u64()).unwrap_or(80) as usize;
        return search(root, query, limit);
    }
    let raw = args[1].as_str().unwrap_or("");
    if channel == "pi:files-preview" {
        let chunked = args.get(2).and_then(|v| v["chunked"].as_bool()).unwrap_or(false);
        let (base, path) = resolve_preview_target(root, raw)?;
        return preview_with_options(&base, &path, chunked);
    }
    let path = inside(root, raw)?;
    match channel {
        "pi:files-list" => listing(root, &path),
        "pi:files-save" => save_file(root, &path, crate::string(&args[2])?, args.get(3)),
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

    #[test]
    fn chunked_media_preview_streams_large_images_and_keeps_small_inline() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::write(root.join("small.png"), [1, 2, 3])?;
        let small = call("pi:files-preview", root, &json!([root, "small.png", {"chunked": true}]))?;
        assert_eq!(small["dataUrl"], "data:image/png;base64,AQID");
        assert!(small.get("chunked").is_none());

        let mut large_bytes = vec![0xabu8; PREVIEW_CHUNK as usize];
        large_bytes.extend([7, 8, 9]);
        fs::write(root.join("big.png"), &large_bytes)?;
        let first = call("pi:files-preview", root, &json!([root, "big.png", {"chunked": true}]))?;
        assert_eq!(first["kind"], "image");
        assert_eq!(first["mime"], "image/png");
        assert_eq!(first["chunked"], true);
        assert_eq!(first["size"], large_bytes.len());
        let mut combined = STANDARD.decode(first["data"].as_str().unwrap())?;
        let second = preview_chunk(root, "big.png", combined.len() as u64)?;
        assert_eq!(second["modified"], first["modified"]);
        combined.extend(STANDARD.decode(second["data"].as_str().unwrap())?);
        assert_eq!(combined, large_bytes);
        assert!(preview_chunk(root, "big.png", large_bytes.len() as u64 + 1).is_err());
        Ok(())
    }

    #[test]
    fn search_ranks_matches_and_skips_ignored_dirs_and_escapes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::create_dir_all(root.join("src/features/panel"))?;
        fs::create_dir_all(root.join("panel/nested"))?;
        fs::create_dir_all(root.join(".git"))?;
        fs::create_dir_all(root.join("node_modules/pkg"))?;

        fs::write(root.join("src/features/panel/index.ts"), "export {}")?;
        fs::write(root.join("panel/nested/other.ts"), "export {}")?;
        fs::write(root.join("panel.ts"), "export {}")?;
        fs::write(root.join("panel-utils.ts"), "export {}")?;
        fs::write(root.join(".git/panel-config"), "x")?;
        fs::write(root.join("node_modules/pkg/panel.js"), "x")?;

        #[cfg(unix)]
        {
            let outside = tempfile::NamedTempFile::new()?;
            fs::write(outside.path(), "secret")?;
            std::os::unix::fs::symlink(outside.path(), root.join("panel-link.ts"))?;
        }

        let empty = call("pi:files-search", root, &json!([root, "   ", 20]))?;
        assert_eq!(empty["entries"].as_array().unwrap().len(), 0);
        assert_eq!(empty["truncated"], false);

        let result = call("pi:files-search", root, &json!([root, "panel", 20]))?;
        let rels: Vec<&str> = result["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["relativePath"].as_str().unwrap())
            .collect();
        assert_eq!(rels[0], "panel.ts");
        assert_eq!(rels[1], "panel-utils.ts");
        assert!(rels.contains(&"src/features/panel/index.ts"));
        assert!(rels.contains(&"panel/nested/other.ts"));
        assert!(!rels.iter().any(|r| r.contains(".git") || r.contains("node_modules")));
        assert!(!rels.iter().any(|r| r.contains("panel-link.ts")));

        let multi = call("pi:files-search", root, &json!([root, "features index", 20]))?;
        let multi_rels: Vec<&str> = multi["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["relativePath"].as_str().unwrap())
            .collect();
        assert_eq!(multi_rels, vec!["src/features/panel/index.ts"]);
        Ok(())
    }

    #[test]
    fn save_checks_revision_conflict_force_and_deleted() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let file = root.join("note.txt");
        fs::write(&file, "v1\n")?;

        let initial = preview(root, &file)?;
        let rev1 = initial["rev"].as_str().unwrap();
        assert_eq!(rev1.len(), 64);

        // Save with matching revision succeeds and updates rev.
        let saved = call(
            "pi:files-save",
            root,
            &json!([root, "note.txt", "v2\n", { "expectedRev": rev1 }]),
        )?;
        assert_eq!(saved["kind"], "text");
        assert_eq!(saved["content"], "v2\n");
        let rev2 = saved["rev"].as_str().unwrap().to_owned();
        assert_ne!(rev1, rev2);

        // Concurrent external edit triggers conflict without overwriting disk.
        fs::write(&file, "agent edit\n")?;
        let conflict = call(
            "pi:files-save",
            root,
            &json!([root, "note.txt", "user edit\n", { "expectedRev": rev2 }]),
        )?;
        assert_eq!(conflict["kind"], "conflict");
        assert_eq!(conflict["current"]["content"], "agent edit\n");
        assert_eq!(fs::read_to_string(&file)?, "agent edit\n");

        // Forced save overwrites disk and returns the fresh revision.
        let forced = call(
            "pi:files-save",
            root,
            &json!([root, "note.txt", "user win\n", { "expectedRev": rev2, "force": true }]),
        )?;
        assert_eq!(forced["kind"], "text");
        assert_eq!(forced["content"], "user win\n");
        assert_eq!(fs::read_to_string(&file)?, "user win\n");
        let rev3 = forced["rev"].as_str().unwrap().to_owned();

        // Deleting file on disk reports deleted when expectedRev is supplied.
        fs::remove_file(&file)?;
        let deleted = call(
            "pi:files-save",
            root,
            &json!([root, "note.txt", "reborn\n", { "expectedRev": rev3 }]),
        )?;
        assert_eq!(deleted["kind"], "deleted");
        assert!(!file.exists());

        // Forced recreate restores the file safely inside the workspace.
        let recreated = call(
            "pi:files-save",
            root,
            &json!([root, "note.txt", "reborn\n", { "expectedRev": rev3, "force": true, "createIfMissing": true }]),
        )?;
        assert_eq!(recreated["kind"], "text");
        assert_eq!(fs::read_to_string(&file)?, "reborn\n");

        // Traversal is still blocked even with force + createIfMissing.
        assert!(call(
            "pi:files-save",
            root,
            &json!([root, "../escape.txt", "x", { "force": true, "createIfMissing": true }]),
        )
        .is_err());
        Ok(())
    }
}
