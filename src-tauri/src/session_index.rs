//! Lightweight local index of ACP sessions across curated harnesses.
//! Provides sidebar listing, custom titles, deletion, and remote-sync cooldowns
//! without touching any harness's private database directly.
use crate::harness::{HarnessId, SessionRef};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const SYNC_COOLDOWN: Duration = Duration::from_secs(15);

fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_owned())
}

/// Matches OpenCode's auto-generated empty session titles:
/// `"New session - YYYY-MM-DDTHH:MM:SS.sssZ"`.
fn is_opencode_default_title(title: &str) -> bool {
    let Some(rest) = title.trim().strip_prefix("New session - ") else {
        return false;
    };
    let bytes = rest.as_bytes();
    bytes.len() >= 11
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[4] == b'-'
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[7] == b'-'
        && bytes[8..10].iter().all(u8::is_ascii_digit)
        && bytes[10] == b'T'
}

pub fn is_empty_placeholder(harness: HarnessId, title: Option<&str>, first_message: &str) -> bool {
    // Grok Build omits blank sessions from `session/list`; untitled persisted
    // sessions arrive without a title or preview until renamed or opened.
    if harness == HarnessId::Grok {
        return false;
    }
    if !first_message.trim().is_empty() {
        return false;
    }
    let Some(name) = title.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    harness == HarnessId::OpenCode && is_opencode_default_title(name)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpSessionRecord {
    pub path: String,
    pub id: String,
    #[serde(rename = "harnessId")]
    pub harness_id: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub created: String,
    pub modified: String,
    #[serde(rename = "messageCount")]
    pub message_count: usize,
    #[serde(rename = "firstMessage")]
    pub first_message: String,
}

impl AcpSessionRecord {
    pub fn to_summary(&self) -> Value {
        let mut row = json!({
            "path": self.path,
            "id": self.id,
            "harnessId": self.harness_id,
            "cwd": self.cwd,
            "created": self.created,
            "modified": self.modified,
            "messageCount": self.message_count,
            "firstMessage": self.first_message,
        });
        if let Some(name) = &self.name {
            row["name"] = Value::String(name.clone());
        }
        row
    }
}

pub enum IndexUpdate {
    Replay,
    Activity,
    Revert,
}

pub struct SessionIndex {
    file: PathBuf,
    deleted_file: PathBuf,
    records: Mutex<HashMap<String, AcpSessionRecord>>,
    deleted: Mutex<HashSet<String>>,
    synced_at: Mutex<HashMap<(HarnessId, String), Instant>>,
}

impl SessionIndex {
    pub fn load(file: PathBuf) -> Self {
        let deleted_file = file.with_file_name("acp-deleted.json");
        let deleted_rows: Vec<String> = fs::read(&deleted_file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let rows: Vec<AcpSessionRecord> = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let original_len = rows.len();
        let records: HashMap<String, AcpSessionRecord> = rows
            .into_iter()
            .filter(|r| {
                if r.message_count > 1 {
                    return true;
                }
                let harness = HarnessId::parse(&r.harness_id).unwrap_or(HarnessId::OpenCode);
                !is_empty_placeholder(harness, r.name.as_deref(), &r.first_message)
            })
            .map(|r| (r.path.clone(), r))
            .collect();
        let pruned = records.len() < original_len;
        let index = Self {
            file,
            deleted_file,
            records: Mutex::new(records),
            deleted: Mutex::new(deleted_rows.into_iter().collect()),
            synced_at: Mutex::default(),
        };
        if pruned {
            let map = index.records.lock().unwrap();
            index.save(&map);
        }
        index
    }

    fn save_json(&self, path: &PathBuf, bytes: &[u8]) {
        let Some(parent) = path.parent() else {
            return;
        };
        let _ = fs::create_dir_all(parent);
        if let Ok(mut tmp) = NamedTempFile::new_in(parent) {
            if tmp.write_all(bytes).is_ok() && tmp.flush().is_ok() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o600));
                }
                let _ = tmp.persist(path);
            }
        }
    }

    fn save(&self, map: &HashMap<String, AcpSessionRecord>) {
        let rows: Vec<&AcpSessionRecord> = map.values().collect();
        let Ok(bytes) = serde_json::to_vec_pretty(&rows) else {
            return;
        };
        self.save_json(&self.file, &bytes);
    }

    fn save_deleted(&self, set: &HashSet<String>) {
        let rows: Vec<&String> = set.iter().collect();
        let Ok(bytes) = serde_json::to_vec_pretty(&rows) else {
            return;
        };
        self.save_json(&self.deleted_file, &bytes);
    }

    pub fn cwd_of(&self, session_ref: &str) -> Option<String> {
        self.records
            .lock()
            .unwrap()
            .get(session_ref)
            .map(|r| r.cwd.clone())
    }

    pub fn list(&self, cwd: &str) -> Vec<Value> {
        let records = self.records.lock().unwrap();
        let mut rows: Vec<&AcpSessionRecord> =
            records.values().filter(|r| r.cwd == cwd).collect();
        rows.sort_by(|a, b| b.modified.cmp(&a.modified));
        rows.into_iter().map(AcpSessionRecord::to_summary).collect()
    }

    pub fn upsert(&self, source: IndexUpdate, record: AcpSessionRecord) {
        {
            let mut deleted = self.deleted.lock().unwrap();
            if deleted.remove(&record.path) {
                self.save_deleted(&deleted);
            }
        }
        let mut records = self.records.lock().unwrap();
        if let Some(existing) = records.get_mut(&record.path) {
            if let Some(name) = record.name {
                // Keep a custom local rename when replaying history.
                if existing.name.is_none() || !matches!(source, IndexUpdate::Replay) {
                    existing.name = Some(name);
                }
            }
            if matches!(source, IndexUpdate::Revert) || record.message_count >= existing.message_count {
                existing.message_count = record.message_count;
            }
            if matches!(source, IndexUpdate::Revert) || !record.first_message.is_empty() {
                existing.first_message = record.first_message;
            }
            // Replaying history can fill in the preview and count without new activity.
            if !matches!(source, IndexUpdate::Replay) && record.modified >= existing.modified {
                existing.modified = record.modified;
            }
        } else {
            records.insert(record.path.clone(), record);
        }
        self.save(&records);
    }

    /// Merges remote `session/list` rows for `(harness, cwd)`. Returns `true` if
    /// any record was inserted or updated.
    pub fn merge_remote(&self, harness: HarnessId, cwd: &str, remote_sessions: &[Value]) -> bool {
        let deleted = self.deleted.lock().unwrap().clone();
        let mut records = self.records.lock().unwrap();
        let mut changed = false;
        for row in remote_sessions {
            let Some(id) = row["sessionId"].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            let row_cwd = row["cwd"].as_str().unwrap_or(cwd);
            if row_cwd != cwd {
                continue;
            }
            let path = SessionRef {
                harness,
                native_id: id.to_owned(),
            }
            .format();
            if deleted.contains(&path) {
                continue;
            }
            let title = row["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let first_message = row["firstMessage"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_default();
            if is_empty_placeholder(harness, title.as_deref(), &first_message) {
                continue;
            }
            let updated = row["updatedAt"].as_str().filter(|s| !s.trim().is_empty());

            match records.get_mut(&path) {
                Some(existing) => {
                    if let Some(timestamp) =
                        updated.filter(|&t| t > existing.modified.as_str())
                    {
                        existing.modified = timestamp.to_owned();
                        changed = true;
                    }
                    if existing.name.is_none() && title.is_some() {
                        existing.name = title;
                        changed = true;
                    }
                    if existing.first_message.is_empty() && !first_message.is_empty() {
                        existing.first_message = first_message;
                        changed = true;
                    }
                }
                None => {
                    let updated = updated.map(str::to_owned).unwrap_or_else(now_rfc3339);
                    records.insert(
                        path.clone(),
                        AcpSessionRecord {
                            path,
                            id: id.to_owned(),
                            harness_id: harness.as_str().to_owned(),
                            cwd: cwd.to_owned(),
                            name: title,
                            created: updated.clone(),
                            modified: updated,
                            message_count: 1,
                            first_message,
                        },
                    );
                    changed = true;
                }
            }
        }
        if changed {
            self.save(&records);
        }
        changed
    }

    pub fn rename(&self, session_ref: &str, name: &str) -> Result<()> {
        let trimmed = name.trim();
        ensure!(!trimmed.is_empty(), "Session name cannot be empty");
        let mut records = self.records.lock().unwrap();
        let Some(entry) = records.get_mut(session_ref) else {
            return Ok(());
        };
        entry.name = Some(trimmed.to_owned());
        self.save(&records);
        Ok(())
    }

    pub fn remove(&self, session_ref: &str) -> bool {
        let mut records = self.records.lock().unwrap();
        let removed = records.remove(session_ref).is_some();
        if removed {
            self.save(&records);
        }
        removed
    }

    /// Removes a session and remembers it as deleted so remote sync will not resurrect it.
    pub fn remove_and_hide(&self, session_ref: &str) -> bool {
        let removed = self.remove(session_ref);
        let mut deleted = self.deleted.lock().unwrap();
        if deleted.insert(session_ref.to_owned()) {
            self.save_deleted(&deleted);
        }
        removed
    }

    /// Returns `true` and records the current instant if `(harness, cwd)` is due
    /// for a remote `session/list` refresh.
    pub fn mark_synced(&self, harness: HarnessId, cwd: &str) -> bool {
        let key = (harness, cwd.to_owned());
        let mut synced = self.synced_at.lock().unwrap();
        if let Some(last) = synced.get(&key) {
            if last.elapsed() < SYNC_COOLDOWN {
                return false;
            }
        }
        synced.insert(key, Instant::now());
        true
    }
}

pub fn now_iso() -> String {
    now_rfc3339()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_merges_renames_removes_and_dedupes_sync() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("acp-sessions.json");
        let index = SessionIndex::load(file.clone());

        assert!(index.mark_synced(HarnessId::OpenCode, "/work"));
        assert!(!index.mark_synced(HarnessId::OpenCode, "/work"));

        assert!(index.merge_remote(
            HarnessId::OpenCode,
            "/work",
            &[json!({
                "sessionId": "ses_1",
                "cwd": "/work",
                "title": "Initial",
                "updatedAt": "2026-12-22T01:00:00Z"
            }), json!({
                "sessionId": "ses_other",
                "cwd": "/other",
                "title": "Ignore",
                "updatedAt": "2026-12-22T01:00:00Z"
            })],
        ));
        assert!(!index.merge_remote(
            HarnessId::OpenCode,
            "/work",
            &[json!({
                "sessionId": "ses_1",
                "cwd": "/work",
                "title": "Initial",
                "updatedAt": "2026-12-22T01:00:00Z"
            })],
        ));

        index.rename("acp://opencode/ses_1", "Renamed").unwrap();
        let reloaded = SessionIndex::load(file);
        let list = reloaded.list("/work");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["name"], "Renamed");
        assert_eq!(list[0]["harnessId"], "opencode");

        assert!(reloaded.remove("acp://opencode/ses_1"));
        assert!(reloaded.list("/work").is_empty());
    }

    #[test]
    fn filters_and_prunes_empty_placeholder_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("acp-sessions.json");
        let stale = vec![
            AcpSessionRecord {
                path: "acp://opencode/ses_empty".to_owned(),
                id: "ses_empty".to_owned(),
                harness_id: "opencode".to_owned(),
                cwd: "/work".to_owned(),
                name: Some("New session - 2026-12-22T04:08:15.075Z".to_owned()),
                created: "2026-12-22T04:08:15.075Z".to_owned(),
                modified: "2026-12-22T04:08:15.075Z".to_owned(),
                message_count: 1,
                first_message: String::new(),
            },
            AcpSessionRecord {
                path: "acp://opencode/ses_real".to_owned(),
                id: "ses_real".to_owned(),
                harness_id: "opencode".to_owned(),
                cwd: "/work".to_owned(),
                name: Some("Fix login bug".to_owned()),
                created: "2026-12-22T04:00:00Z".to_owned(),
                modified: "2026-12-22T04:00:00Z".to_owned(),
                message_count: 1,
                first_message: String::new(),
            },
            AcpSessionRecord {
                path: "acp://opencode/ses_default_with_msg".to_owned(),
                id: "ses_default_with_msg".to_owned(),
                harness_id: "opencode".to_owned(),
                cwd: "/work".to_owned(),
                name: Some("New session - 2026-12-22T03:00:00.000Z".to_owned()),
                created: "2026-12-22T03:00:00.000Z".to_owned(),
                modified: "2026-12-22T03:00:00.000Z".to_owned(),
                message_count: 2,
                first_message: String::new(),
            },
        ];
        fs::write(&file, serde_json::to_vec(&stale).unwrap()).unwrap();

        let index = SessionIndex::load(file.clone());
        let rows = index.list("/work");
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|r| r["id"] != "ses_empty"));

        let changed = index.merge_remote(
            HarnessId::OpenCode,
            "/work",
            &[json!({
                "sessionId": "ses_new_empty",
                "cwd": "/work",
                "title": "New session - 2026-12-22T04:10:00.000Z",
                "updatedAt": "2026-12-22T04:10:00.000Z"
            })],
        );
        assert!(!changed);

        let codex_changed = index.merge_remote(
            HarnessId::Codex,
            "/work",
            &[
                json!({
                    "sessionId": "thr_empty",
                    "cwd": "/work",
                    "updatedAt": "2026-12-22T04:10:00Z"
                }),
                json!({
                    "sessionId": "thr_real",
                    "cwd": "/work",
                    "firstMessage": "hello codex",
                    "updatedAt": "2026-12-22T04:10:00Z"
                }),
            ],
        );
        assert!(codex_changed);
        let after = index.list("/work");
        assert!(after.iter().all(|r| r["id"] != "thr_empty"));
        assert!(after.iter().any(|r| r["id"] == "thr_real"));

        // Grok Build omits blank sessions from session/list, so untitled rows stay visible.
        let grok_changed = index.merge_remote(
            HarnessId::Grok,
            "/work",
            &[json!({
                "sessionId": "grok_untitled_1",
                "cwd": "/work",
                "updatedAt": "2026-12-22T04:12:00Z"
            })],
        );
        assert!(grok_changed);
        assert!(index.list("/work").iter().any(|r| r["id"] == "grok_untitled_1"));

        let persisted: Vec<AcpSessionRecord> =
            serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert!(persisted.iter().all(|r| r.id != "ses_empty"));
    }

    #[test]
    fn preserves_local_rename_on_replay_and_hides_deleted_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("acp-sessions.json");
        let index = SessionIndex::load(file.clone());

        assert!(index.merge_remote(
            HarnessId::OpenCode,
            "/work",
            &[json!({
                "sessionId": "ses_1",
                "cwd": "/work",
                "title": "Remote Title",
                "updatedAt": "2026-12-22T02:00:00Z"
            })],
        ));
        index.rename("acp://opencode/ses_1", "My Custom Name").unwrap();
        index.upsert(
            IndexUpdate::Replay,
            AcpSessionRecord {
                path: "acp://opencode/ses_1".to_owned(),
                id: "ses_1".to_owned(),
                harness_id: "opencode".to_owned(),
                cwd: "/work".to_owned(),
                name: Some("Remote Title".to_owned()),
                created: "2026-12-22T02:00:00Z".to_owned(),
                modified: "2026-12-22T02:00:00Z".to_owned(),
                message_count: 2,
                first_message: "hello".to_owned(),
            },
        );
        assert_eq!(index.list("/work")[0]["name"], "My Custom Name");

        assert!(index.remove_and_hide("acp://opencode/ses_1"));
        let reloaded = SessionIndex::load(file);
        assert!(!reloaded.merge_remote(
            HarnessId::OpenCode,
            "/work",
            &[json!({
                "sessionId": "ses_1",
                "cwd": "/work",
                "title": "Remote Title",
                "updatedAt": "2026-12-22T03:00:00Z"
            })],
        ));
        assert!(reloaded.list("/work").is_empty());
    }
}

#[cfg(all(test, unix))]
mod replay_tests;
