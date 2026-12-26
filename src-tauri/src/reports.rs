//! History and usage share one snapshot, independent of the transcript cache.
//! Each live process has its own slot. Disk previews share one separate slot.
use crate::{
    agent::Agents,
    report_entries::Reports,
    rpc::{Rpc, MAX_STDOUT_LINE},
    sessions::{file_identity, scan, Sessions},
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::BufReader,
    sync::{atomic::Ordering::SeqCst, Arc, Mutex},
    time::SystemTime,
};

#[derive(PartialEq)]
struct Revision {
    path: Option<String>,
    stamp: Option<(u64, u64, SystemTime)>,
    live: Option<(Value, Value, u64)>,
}

#[derive(Default)]
pub(crate) struct ReportCache(Mutex<Option<(Revision, Arc<Reports>)>>);

impl ReportCache {
    fn read(&self, key: Revision, load: impl FnOnce() -> Result<Reports>) -> Result<Arc<Reports>> {
        // Serialize only panel reads on this slot. Never hold an RPC, agent or
        // session registry lock across the scan or get_entries round trip.
        let mut slot = self.0.lock().unwrap();
        if let Some((_, hit)) = slot.as_ref().filter(|(old, _)| *old == key) {
            return Ok(Arc::clone(hit));
        }
        let reports = Arc::new(load()?);
        // Bound the amount retained for inactive processes. Larger outlines
        // remain fully readable, just not resident between requests.
        *slot = (reports.entries.len() + reports.usage.len() <= 24_000)
            .then(|| (key, Arc::clone(&reports)));
        Ok(reports)
    }
}

fn stamp(file: &File) -> Result<(u64, u64, SystemTime)> {
    let meta = file.metadata()?;
    Ok((file_identity(&meta), meta.len(), meta.modified()?))
}

fn disk_reports(sessions: &Sessions, path: &str) -> Result<Arc<Reports>> {
    let file = sessions.open(path)?;
    let key = Revision {
        path: Some(path.to_owned()),
        stamp: Some(stamp(&file)?),
        live: None,
    };
    sessions.reports.read(key, || {
        let mut reports = Reports::default();
        scan(BufReader::with_capacity(64 * 1024, file), |line| {
            // A concurrent append may have left a partial last line.
            if let Ok(entry) = serde_json::from_slice(line) {
                reports.push(entry);
            }
        })?;
        Ok(reports)
    })
}

impl Rpc {
    fn live_reports(&self, sessions: &Sessions, state: &Value) -> Result<Arc<Reports>> {
        let path = state["sessionFile"].as_str();
        let stamp = path
            .and_then(|p| sessions.open(p).ok())
            .and_then(|f| stamp(&f).ok());
        // pi sends the entire entry log on one line. Beyond the bounded RPC
        // reader's limit use the saved log instead of waiting for a dropped reply.
        if let (Some(path), Some((_, len, _))) = (path, stamp) {
            if len >= MAX_STDOUT_LINE as u64 {
                return disk_reports(sessions, path);
            }
        }
        let key = Revision {
            path: path.map(str::to_owned),
            stamp,
            live: Some((
                state["sessionId"].clone(),
                state["messageCount"].clone(),
                self.report_revision.load(SeqCst),
            )),
        };
        self.reports
            .read(key, || {
                let mut data = self.report_entries()?;
                let mut reports = Reports::default();
                let entries = data
                    .get_mut("entries")
                    .and_then(Value::as_array_mut)
                    .context("Missing session entries")?;
                for raw in entries {
                    if let Ok(entry) = serde_json::from_value(raw.take()) {
                        reports.push(entry);
                    }
                }
                // The active leaf can sit on a different branch from the last append.
                reports.leaf = data
                    .get_mut("leafId")
                    .filter(|id| id.is_string())
                    .map(Value::take)
                    .unwrap_or_default();
                Ok(reports)
            })
            .or_else(|error| {
                // A display-only fallback must never affect fork/revert operations.
                if let (Some(path), Some(_)) = (path, stamp) {
                    let timed_out = error.downcast_ref::<std::sync::mpsc::RecvTimeoutError>()
                        == Some(&std::sync::mpsc::RecvTimeoutError::Timeout);
                    let overflowed = error
                        .to_string()
                        .contains(crate::rpc::RPC_FRAME_OVERFLOW_ERROR);
                    if timed_out || overflowed {
                        return disk_reports(sessions, path);
                    }
                }
                Err(error)
            })
    }
}

pub(crate) fn reports_from_messages(messages: &[Value]) -> Reports {
    let mut reports = Reports::default();
    let mut prev_id: Option<String> = None;
    for (idx, msg) in messages.iter().enumerate() {
        let native_id = msg["entryId"].as_str().filter(|s| !s.is_empty());
        let id = native_id
            .map(str::to_owned)
            .unwrap_or_else(|| format!("msg-{idx}"));
        let mut entry = json!({
            "id": id,
            "type": "message",
            "message": msg,
        });
        if let Some(parent) = &prev_id {
            entry["parentId"] = Value::String(parent.clone());
        }
        if let Ok(parsed) = serde_json::from_value(entry) {
            reports.push(parsed);
            if native_id.is_none() && msg["role"] == "user" {
                if let Some(row) = reports.entries.last_mut().filter(|row| row["id"] == id) {
                    row["forkable"] = json!(false);
                }
            }
            prev_id = Some(id);
        }
    }
    reports
}

impl Agents {
    pub(crate) fn history(&self, channel: &str, file: Option<&str>) -> Result<Value> {
        let agent = self.find(file);
        if let Some(a) = agent.as_ref().filter(|a| a.ready.load(SeqCst)) {
            if a.harness != crate::harness::HarnessId::Pi {
                let backend = a.backend()?;
                let mut live = backend.get_messages()?;
                // Live OpenCode echoes may precede their native IDs. The adapter
                // validates the entire prompt sequence before binding those IDs.
                if channel == "pi:session-tree"
                    && a.harness == crate::harness::HarnessId::OpenCode
                    && a.capabilities.lock().unwrap()["fork"] == true
                    && live["messages"].as_array().is_some_and(|rows| {
                        rows.iter()
                            .any(|m| m["role"] == "user" && m["entryId"].is_null())
                    })
                    && backend.fork_messages().is_ok()
                {
                    live = backend.get_messages()?;
                }
                let messages = live["messages"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                return Ok(reports_from_messages(messages).panel(channel, a.file().as_deref()));
            }
            let key = a.key();
            let rpc = a.client()?;
            let state = a.state()?;
            let path = state["sessionFile"].as_str();
            if file.is_none() || file == path {
                let data = rpc.live_reports(&self.sessions, &state)?;
                ensure!(
                    a.key() == key && Arc::ptr_eq(&rpc, &a.client()?),
                    "Session changed"
                );
                return Ok(data.panel(channel, path));
            }
        }
        let path = file
            .map(str::to_owned)
            .or_else(|| agent.and_then(|a| a.file()));
        if let Some(raw) = path.as_deref() {
            if crate::harness::SessionRef::parse(raw)
                .is_ok_and(|parsed| parsed.harness != crate::harness::HarnessId::Pi)
            {
                return Ok(Reports::default().panel(channel, Some(raw)));
            }
        }
        let data = match &path {
            Some(path) => disk_reports(&self.sessions, path)?,
            None => Arc::default(),
        };
        Ok(data.panel(channel, path.as_deref()))
    }
}

impl Reports {
    fn panel(&self, channel: &str, path: Option<&str>) -> Value {
        if channel == "pi:session-usage" {
            return Value::Array(self.usage.clone());
        }
        let mut result = json!({"leafId":self.leaf});
        if let Some(path) = path {
            result["sessionPath"] = json!(path);
        }
        result["entries"] = Value::Array(self.entries.clone());
        result
    }
}

#[cfg(test)]
#[path = "report_tests.rs"]
mod tests;
