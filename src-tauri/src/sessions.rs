//! Streaming sidebar index. Preserve the summary cache across tool calls;
//! otherwise each completed turn would reread every JSONL in the workspace.
use crate::{files, settings};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub(crate) fn file_identity(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        meta.ino()
    }
    #[cfg(not(unix))]
    {
        meta.created()
            .ok()
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos() as u64)
    }
}

struct Cached {
    stamp: (u64, u64, SystemTime),
    summary: Value,
}
pub struct Sessions {
    pub(crate) reports: crate::reports::ReportCache,
    root: PathBuf,
    cache: Mutex<HashMap<PathBuf, Cached>>,
}
impl Sessions {
    pub fn new() -> Self {
        let agent = env::var_os("PI_AGENT_DIR")
            .or_else(|| env::var_os("PI_CODING_AGENT_DIR"))
            .map(PathBuf::from)
            .unwrap_or_else(|| settings::home_dir().join(".pi").join("agent"));
        Self::with_root(agent.join("sessions"))
    }
    pub(crate) fn with_root(root: PathBuf) -> Self {
        Self {
            reports: Default::default(),
            root,
            cache: Mutex::default(),
        }
    }
    pub fn dir(&self, cwd: &str) -> PathBuf {
        self.root.join(format!(
            "--{}--",
            cwd.strip_prefix(['/', '\\'])
                .unwrap_or(cwd)
                .replace(['/', '\\', ':'], "-")
        ))
    }
    pub fn check(&self, path: &str, cwd: Option<&str>) -> Result<()> {
        let file = Path::new(path);
        let root = cwd
            .map(|c| self.dir(c))
            .unwrap_or_else(|| self.root.clone());
        ensure!(
            file.extension().is_some_and(|s| s == "jsonl")
                && file.starts_with(&root)
                && !file
                    .components()
                    .any(|p| matches!(p, std::path::Component::ParentDir)),
            "Invalid session file"
        );
        let parent = file
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Invalid session path"))?;
        let workspace = if parent.ends_with(".archive") {
            parent.parent().unwrap_or(parent)
        } else {
            parent
        };
        ensure!(
            workspace.parent() == Some(self.root.as_path()) && (cwd.is_none() || workspace == root),
            "Invalid session directory"
        );
        // A new pi session may not have written its first message yet. Even
        // for a missing file reject dangling links and redirected parents.
        ensure!(
            !file.is_symlink() && !workspace.is_symlink() && !parent.is_symlink(),
            "Invalid session link"
        );
        if file.try_exists()? {
            ensure!(file.is_file(), "Invalid session file");
        }
        Ok(())
    }
    pub fn open(&self, path: &str) -> Result<fs::File> {
        self.check(path, None)?;
        let file = files::open_readonly(&self.root, Path::new(path))?;
        ensure!(file.metadata()?.is_file(), "Invalid session file");
        Ok(file)
    }
    pub fn list(&self, cwd: &str, archived: bool) -> Value {
        let mut dir = self.dir(cwd);
        if archived {
            dir.push(".archive")
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            return json!([]);
        };
        // Collect file metadata and check cache stamps without holding the cache
        // lock across slow JSONL disk scans.
        let mut candidates = Vec::new();
        let mut present = HashSet::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.extension().is_some_and(|e| e == "jsonl") {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() {
                continue;
            }
            let Ok(modified) = meta.modified() else {
                continue;
            };
            let stamp = (file_identity(&meta), meta.len(), modified);
            present.insert(path.clone());
            candidates.push((path, meta, modified, stamp));
        }
        let mut rows = Vec::new();
        let mut to_scan = Vec::new();
        {
            let cache = self.cache.lock().unwrap();
            for (path, meta, modified, stamp) in candidates {
                if let Some(hit) = cache.get(&path).filter(|c| c.stamp == stamp) {
                    if hit.summary["messageCount"] != 0
                        && (hit.summary["cwd"] == "" || hit.summary["cwd"] == cwd)
                    {
                        rows.push((modified, hit.summary.clone()));
                    }
                } else {
                    to_scan.push((path, meta, modified, stamp));
                }
            }
        }
        let mut fresh = Vec::new();
        for (path, meta, modified, stamp) in to_scan {
            let Ok(file) = files::open_readonly(&self.root, &path) else {
                continue;
            };
            let Ok(summary) = summarize(&path, &meta, file) else {
                continue;
            };
            if summary["messageCount"] != 0 && (summary["cwd"] == "" || summary["cwd"] == cwd) {
                rows.push((modified, summary.clone()));
            }
            fresh.push((path, Cached { stamp, summary }));
        }
        {
            let mut cache = self.cache.lock().unwrap();
            for (path, entry) in fresh {
                cache.insert(path, entry);
            }
            cache.retain(|path, _| path.parent() != Some(&dir) || present.contains(path));
        }
        rows.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
        Value::Array(rows.into_iter().map(|(_, v)| v).collect())
    }
}
fn id(path: &Path) -> &str {
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .rsplit('_')
        .next()
        .unwrap_or("")
}
fn date(t: SystemTime) -> String {
    OffsetDateTime::from(t).format(&Rfc3339).unwrap_or_default()
}
// The sidebar needs only two fields of each message after the first prompt.
// Serde skips unknown values (notably screenshots and signatures) in place.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(rename = "type")]
    kind: String,
    message: Option<Message>,
    cwd: Option<String>,
    timestamp: Option<String>,
    parent_session: Option<String>,
    name: Option<String>,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    role: String,
    stop_reason: Option<String>,
}
#[derive(serde::Deserialize)]
struct TextBlock {
    text: Option<String>,
}
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum UserContent {
    Text(String),
    Blocks(Vec<TextBlock>),
}
#[derive(serde::Deserialize)]
struct FirstUserEntry {
    message: FirstUserMessage,
}
#[derive(serde::Deserialize)]
struct FirstUserMessage {
    content: Option<UserContent>,
}

pub fn scan(mut file: impl BufRead, mut visit: impl FnMut(&[u8])) -> Result<()> {
    let mut line = Vec::new();
    while file.read_until(b'\n', &mut line)? != 0 {
        visit(&line);
        line.clear();
        // Don't pin the largest image in the scratch buffer for the entire file.
        if line.capacity() > 256 * 1024 {
            line = Vec::new();
        }
    }
    Ok(())
}

fn summarize(path: &Path, meta: &fs::Metadata, file: fs::File) -> Result<Value> {
    let modified = meta.modified()?;
    let mut row = json!({"path":path,"id":id(path),"harnessId":"pi","cwd":"","modified":date(modified),"created":date(meta.created().unwrap_or(modified)),"firstMessage":""});
    let (mut count, mut done, mut unfinished) = (0, false, false);
    scan(BufReader::new(file), |line| {
        let Ok(v) = serde_json::from_slice::<Entry>(line) else {
            return;
        };
        match v.kind.as_str() {
            "session" => {
                if let Some(cwd) = v.cwd {
                    row["cwd"] = Value::String(cwd);
                }
                if let Some(timestamp) = v.timestamp {
                    row["created"] = Value::String(timestamp);
                }
                if let Some(parent) = v
                    .parent_session
                    .as_deref()
                    .filter(|s| s.ends_with(".jsonl") && s.contains('_'))
                {
                    row["forkedFrom"] = json!(id(Path::new(parent)))
                }
            }
            "session_info" => {
                if let Some(name) = v.name {
                    row["name"] = Value::String(name);
                }
            }
            "message" => {
                let Some(m) = v.message.filter(|m| m.role != "system") else {
                    return;
                };
                count += 1;
                done = m.role == "assistant" && m.stop_reason.as_deref() == Some("stop");
                unfinished = m.role == "user"
                    || m.role == "toolResult"
                    || (m.role == "assistant"
                        && !done
                        && m.stop_reason.as_deref() != Some("aborted"));
                if m.role == "user" && row["firstMessage"] == "" {
                    // Typed deserialization skips base64 image `data` fields in place
                    // instead of allocating a full `Value` tree for a 10 MB screenshot.
                    let Ok(entry) = serde_json::from_slice::<FirstUserEntry>(line) else {
                        return;
                    };
                    let text = match entry.message.content {
                        Some(UserContent::Text(s)) => s,
                        Some(UserContent::Blocks(blocks)) => blocks
                            .into_iter()
                            .filter_map(|b| b.text)
                            .collect::<Vec<_>>()
                            .join(" "),
                        None => String::new(),
                    };
                    row["firstMessage"] = json!(text
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .chars()
                        .take(200)
                        .collect::<String>());
                }
            }
            _ => {}
        }
    })?;
    row["messageCount"] = json!(count);
    if unfinished {
        row["unfinished"] = json!(true)
    }
    if done {
        row["endedCleanly"] = json!(true)
    }
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn index_tracks_edits_moves_and_incomplete_turns() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let index = Sessions::with_root(temp.path().to_owned());
        let cwd = "/tmp/project:work";
        let dir = index.dir(cwd);
        assert!(dir.ends_with("--tmp-project-work--"));
        let archive = dir.join(".archive");
        fs::create_dir_all(&archive)?;
        let path = dir.join("first_123.jsonl");
        let mut out = fs::File::create(&path)?;
        writeln!(
            out,
            "{}",
            json!({"type":"session","cwd":cwd,"parentSession":"/other/prev_abc.jsonl"})
        )?;
        assert_eq!(index.list(cwd, false), json!([]));
        writeln!(out, "malformed")?;
        writeln!(
            out,
            "{}",
            json!({"type":"message","message":{"role":"user","content":[{"text":"  a  中文 "}]}})
        )?;
        let row = &index.list(cwd, false)[0];
        assert_eq!(row["firstMessage"], "a 中文");
        assert_eq!(row["unfinished"], true);
        assert_eq!(row["forkedFrom"], "abc");
        writeln!(
            out,
            "{}",
            json!({"type":"message","message":{"role":"assistant","stopReason":"stop"}})
        )?;
        let row = &index.list(cwd, false)[0];
        assert_eq!(row["messageCount"], 2);
        assert_eq!(row["endedCleanly"], true);
        fs::rename(&path, archive.join("first_123.jsonl"))?;
        assert_eq!(index.list(cwd, false), json!([]));
        assert_eq!(index.list(cwd, true)[0]["id"], "123");
        assert_eq!(index.cache.lock().unwrap().len(), 1);
        Ok(())
    }
    #[test]
    fn rejects_other_workspaces_and_dangling_links() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let index = Sessions::with_root(temp.path().to_owned());
        let dir = index.dir("/one");
        fs::create_dir(&dir)?;
        let path = dir.join("test.jsonl");
        let path = path.to_str().unwrap();
        index.check(path, Some("/one"))?;
        assert!(index.check(path, Some("/two")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("../missing.jsonl", path)?;
            assert!(index.check(path, None).is_err());
        }
        Ok(())
    }
}
