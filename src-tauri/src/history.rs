//! Large display-only content should not travel through JS or live in every
//! session snapshot. An anonymous file lasts only for this process. No paths
//! or offsets from the WebView are accepted; failing to cache leaves data inline.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io,
    sync::{Arc, Mutex},
};

/// Cross-platform positional file store: lock-free `pread`/`pwrite` on Unix,
/// mutex-serialized seek I/O on Windows where handles share a cursor.
struct StoreFile {
    #[cfg(unix)]
    file: File,
    #[cfg(windows)]
    file: Mutex<File>,
}

impl StoreFile {
    fn new(file: File) -> Self {
        Self {
            #[cfg(unix)]
            file,
            #[cfg(windows)]
            file: Mutex::new(file),
        }
    }

    fn write_all_at(&self, buf: &[u8], offset: u64) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            self.file.write_all_at(buf, offset)
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileExt;
            let file = self
                .file
                .lock()
                .map_err(|_| io::Error::other("history file lock poisoned"))?;
            let mut written = 0;
            while written < buf.len() {
                let n = file.seek_write(&buf[written..], offset + written as u64)?;
                if n == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::WriteZero,
                        "failed to write history cache",
                    ));
                }
                written += n;
            }
            Ok(())
        }
    }

    fn read_exact_at(&self, buf: &mut [u8], offset: u64) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            self.file.read_exact_at(buf, offset)
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileExt;
            let file = self
                .file
                .lock()
                .map_err(|_| io::Error::other("history file lock poisoned"))?;
            let mut slice = buf;
            let mut pos = offset;
            while !slice.is_empty() {
                let n = file.seek_read(slice, pos)?;
                if n == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "failed to fill history buffer",
                    ));
                }
                let (_, rest) = slice.split_at_mut(n);
                slice = rest;
                pos += n as u64;
            }
            Ok(())
        }
    }
}

// A code session can have hundreds of 1–4 KiB file reads. They stay
// collapsed except for the latest tool, so keep them out of the JS heap.
// Two rotating generations bound tmpfs usage to <= 128 MiB while preventing
// permanent degradation into inline WebView payloads during long sessions.
const DEFER: usize = 1024;
const GEN_CAP: u64 = 64 * 1024 * 1024;
const GEN_MAX_ENTRIES: usize = 8192;
const MAX_ENTRY: usize = 24 * 1024 * 1024;

// Opening the compact button also opens the usage report. Never serialize
// every tool output, image and provider signature into WebKit for a meter.
pub fn usage_rows(mut data: Value) -> Value {
    if let Some(rows) = data.as_array_mut() {
        rows.retain_mut(|entry| {
            let Some(fields) = entry.as_object_mut() else {
                return false;
            };
            if fields.get("type").and_then(Value::as_str) == Some("message") {
                fields.retain(|key, _| matches!(key.as_str(), "type" | "message"));
                let Some(msg) = fields.get_mut("message").and_then(Value::as_object_mut) else {
                    return false;
                };
                msg.retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "role" | "provider" | "model" | "responseModel" | "usage"
                    )
                });
                msg.contains_key("usage")
            } else {
                fields.retain(|key, _| {
                    matches!(key.as_str(), "type" | "provider" | "model" | "usage")
                });
                fields.contains_key("usage")
            }
        });
    }
    data
}

#[derive(Default)]
struct Generation {
    id: u64,
    file: Option<Arc<StoreFile>>,
    end: u64,
    entries: HashMap<String, (u64, usize)>,
}

#[derive(Default)]
struct Index {
    next_gen: u64,
    active: Generation,
    previous: Option<Generation>,
}

#[derive(Default)]
pub struct History(Mutex<Index>);

impl History {
    fn put(&self, content: &Value) -> Option<String> {
        let bytes = serde_json::to_vec(content).ok()?;
        if bytes.len() > MAX_ENTRY {
            return None;
        }
        // Tool execution end, message end and a later history open often all
        // contain exactly the same screenshot. Keep only one copy.
        static SALT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        let salt = SALT.get_or_init(|| uuid::Uuid::new_v4().to_string());
        let key = URL_SAFE_NO_PAD.encode(
            Sha256::new()
                .chain_update(salt.as_bytes())
                .chain_update(&bytes)
                .finalize(),
        );
        let (gen_id, file, offset) = {
            let mut index = self.0.lock().ok()?;
            if index.active.entries.contains_key(&key)
                || index
                    .previous
                    .as_ref()
                    .is_some_and(|prev| prev.entries.contains_key(&key))
            {
                return Some(key);
            }
            if index.active.end + bytes.len() as u64 > GEN_CAP
                || index.active.entries.len() >= GEN_MAX_ENTRIES
            {
                index.next_gen += 1;
                let fresh = Generation {
                    id: index.next_gen,
                    file: Some(Arc::new(StoreFile::new(tempfile::tempfile().ok()?))),
                    end: 0,
                    entries: HashMap::new(),
                };
                let old = std::mem::replace(&mut index.active, fresh);
                index.previous = Some(old);
            }
            if index.active.file.is_none() {
                index.active.file = Some(Arc::new(StoreFile::new(tempfile::tempfile().ok()?)));
            }
            let offset = index.active.end;
            index.active.end += bytes.len() as u64;
            (
                index.active.id,
                Arc::clone(index.active.file.as_ref()?),
                offset,
            )
        };
        // Perform the blocking disk write outside the global index mutex.
        file.write_all_at(&bytes, offset).ok()?;
        let mut index = self.0.lock().ok()?;
        if index.active.id == gen_id {
            index.active.entries.insert(key.clone(), (offset, bytes.len()));
            Some(key)
        } else if let Some(prev) = index.previous.as_mut().filter(|p| p.id == gen_id) {
            prev.entries.insert(key.clone(), (offset, bytes.len()));
            Some(key)
        } else {
            None
        }
    }

    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        let (file, offset, len) = {
            let index = self.0.lock().ok()?;
            if let Some(&(offset, len)) = index.active.entries.get(key) {
                (Arc::clone(index.active.file.as_ref()?), offset, len)
            } else if let Some(prev) = &index.previous {
                let &(offset, len) = prev.entries.get(key)?;
                (Arc::clone(prev.file.as_ref()?), offset, len)
            } else {
                return None;
            }
        };
        let mut bytes = vec![0; len];
        file.read_exact_at(&mut bytes, offset).ok()?;
        Some(bytes)
    }

    fn defer(&self, message: &mut Value, user: bool) {
        let Some(fields) = message.as_object_mut() else {
            return;
        };
        fields.remove("displayKey");
        let Some(content) = fields.get_mut("content") else {
            return;
        };
        let Some(blocks) = content.as_array() else {
            return;
        };
        let size: usize = blocks
            .iter()
            .map(|b| match b["type"].as_str() {
                Some("image") => b["data"].as_str().map_or(0, str::len),
                Some("text") if !user => b["text"].as_str().map_or(0, str::len),
                _ => 0,
            })
            .sum();
        if !(DEFER..=MAX_ENTRY).contains(&size) {
            return;
        }
        if let Some(key) = self.put(content) {
            if user {
                // Search, branching and edits still need the precise prompt.
                content
                    .as_array_mut()
                    .unwrap()
                    .retain(|b| b["type"] != "image");
            } else {
                *content = json!([]);
            }
            fields.insert("displayKey".into(), Value::String(key));
        }
    }

    // Apply once at the boundary where an untrusted message becomes a
    // display message. A second pass would erase the key we just issued.
    pub fn message(&self, message: &mut Value) {
        match message["role"].as_str() {
            Some("assistant") => {
                // These belong to provider replay, not to the visible thinking
                // text. Never modify pi's source transcript or its RPC inputs.
                if let Some(fields) = message.as_object_mut() {
                    fields.remove("diagnostics");
                }
                if let Some(blocks) = message.get_mut("content").and_then(Value::as_array_mut) {
                    for block in blocks.iter_mut().filter_map(Value::as_object_mut) {
                        for field in ["thinkingSignature", "textSignature", "thoughtSignature"] {
                            block.remove(field);
                        }
                    }
                }
            }
            Some("toolResult") => self.tool_result(message),
            Some("user") => self.defer(message, true),
            _ => (),
        }
    }

    fn tool_result(&self, result: &mut Value) {
        // The edit chip and its line tally use the unified patch, not the
        // second rendering of that same edit in `diff`.
        if result["details"]["patch"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
        {
            if let Some(details) = result["details"].as_object_mut() {
                details.remove("diff");
            }
        }
        self.defer(result, false);
    }

    pub fn rows(&self, mut data: Value) -> Value {
        if let Some(rows) = data.as_array_mut() {
            for message in rows {
                self.message(message);
            }
        }
        data
    }

    pub fn event(&self, event: &mut Value) {
        // Only the settled message is authoritative. pi also embeds the same
        // payload in start/turn/agent notifications that the UI never reads.
        match event["type"].as_str() {
            Some("tool_execution_end") => {
                if let Some(result) = event.get_mut("result") {
                    self.tool_result(result);
                }
            }
            Some("compaction_end") => {
                // The renderer reads the outcome, never the generated summary or
                // extension details. The authoritative copy stays in pi's file.
                if let Some(map) = event.as_object_mut() {
                    map.remove("result");
                }
            }
            Some("message_end") => self.message(&mut event["message"]),
            Some("message_start") => event["message"] = json!({"role":event["message"]["role"]}),
            Some("tool_execution_update") => crate::stream_batch::reduce_preview(event),
            Some("message_update") => {
                if let Some(update) = event.get_mut("assistantMessageEvent") {
                    crate::stream_batch::project_update(update);
                }
            }
            Some("agent_end" | "turn_end" | "entry_appended") => {
                if let Some(map) = event.as_object_mut() {
                    for key in ["messages", "message", "toolResults", "entry"] {
                        map.remove(key);
                    }
                }
            }
            _ => (),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_event_only_sends_the_outcome() {
        let mut event = json!({"type":"compaction_end","reason":"threshold","aborted":false,
            "willRetry":true,"sessionKey":"a","result":{"summary":"x".repeat(100000)}});
        History::default().event(&mut event);
        assert_eq!(
            event,
            json!({"type":"compaction_end","reason":"threshold","aborted":false,
            "willRetry":true,"sessionKey":"a"})
        );
    }
    #[test]
    fn usage_report_omits_history_but_preserves_billing_attribution() {
        let rows = json!([
            {"type":"message","message":{"role":"toolResult","content":"x".repeat(50000)}},
            {"type":"message","message":{"role":"assistant","provider":"p","model":"m","responseModel":"actual","usage":{"input":5},"content":"x".repeat(50000)}},
            {"type":"compaction","summary":"x".repeat(50000),"usage":{"output":3}},
            {"type":"usage","provider":"p","model":"m","usage":{"output":2}}
        ]);
        assert_eq!(
            usage_rows(rows),
            json!([
                {"type":"message","message":{"role":"assistant","provider":"p","model":"m","responseModel":"actual","usage":{"input":5}}},
                {"type":"compaction","usage":{"output":3}},
                {"type":"usage","provider":"p","model":"m","usage":{"output":2}}
            ])
        );
    }
    #[test]
    fn repeated_tool_payloads_round_trip_once_and_never_resolve_paths() {
        let cache = History::default();
        let content = json!([{"type":"text","text":"字".repeat(5000)}]);
        let mut event = json!({"type":"tool_execution_end","result":{"content":content,"details":{"diff":"+1"}}});
        cache.event(&mut event);
        let mut msg =
            json!({"type":"message_end","message":{"role":"toolResult","content":content}});
        cache.event(&mut msg);
        let key = event["result"]["displayKey"].as_str().unwrap();
        assert_eq!(msg["message"]["displayKey"], key);
        assert_eq!(event["result"]["details"]["diff"], "+1");
        assert_eq!(cache.0.lock().unwrap().active.entries.len(), 1);
        assert_eq!(
            serde_json::from_slice::<Value>(&cache.get(key).unwrap()).unwrap(),
            content
        );
        assert!(cache.get("/etc/passwd").is_none());
    }
    #[test]
    fn user_text_and_small_outputs_stay_inline_and_generations_rotate() {
        let cache = History::default();
        let rows = json!([{"role":"user","content":[{"type":"text","text":"keep"},{"type":"image","data":"x".repeat(5000)}]}, {"role":"toolResult","content":[{"type":"text","text":"ok"}],"displayKey":"fake"}]);
        let rows = cache.rows(rows);
        assert_eq!(rows[0]["content"], json!([{"type":"text","text":"keep"}]));
        let first_key = rows[0]["displayKey"].as_str().unwrap().to_owned();
        assert!(rows[1].get("displayKey").is_none());
        // Filling the active generation rotates it to `previous` instead of
        // permanently degrading future large tool outputs back inline.
        cache.0.lock().unwrap().active.end = GEN_CAP;
        let next =
            cache.rows(json!([{"role":"toolResult","content":[{"type":"text","text":"a".repeat(6000)}]}]));
        let second_key = next[0]["displayKey"].as_str().unwrap().to_owned();
        assert!(cache.get(&first_key).is_some());
        assert!(cache.get(&second_key).is_some());
        // A second rotation evicts the oldest generation, bounding tmpfs usage.
        cache.0.lock().unwrap().active.end = GEN_CAP;
        let third =
            cache.rows(json!([{"role":"toolResult","content":[{"type":"text","text":"b".repeat(6000)}]}]));
        let third_key = third[0]["displayKey"].as_str().unwrap().to_owned();
        assert!(cache.get(&first_key).is_none());
        assert!(cache.get(&second_key).is_some());
        assert!(cache.get(&third_key).is_some());
    }
    #[test]
    fn ordinary_file_reads_stay_recoverable_without_accumulating_in_the_webview() {
        let cache = History::default();
        let rows = Value::Array((0..500).map(|n| json!({"role":"toolResult","content":[{"type":"text","text":format!("{n}-{}", "a".repeat(2048))}]})).collect());
        let original = serde_json::to_vec(&rows).unwrap().len();
        let projected = cache.rows(rows);
        let after = serde_json::to_vec(&projected).unwrap().len();
        println!("500 medium reads: {original} -> {after} bytes");
        assert!(after < original / 15);
        let key = projected[299]["displayKey"].as_str().unwrap();
        let result: Value = serde_json::from_slice(&cache.get(key).unwrap()).unwrap();
        assert_eq!(result[0]["text"], format!("299-{}", "a".repeat(2048)));
    }

    #[test]
    fn long_history_wire_size() {
        let cache = History::default();
        let rows=Value::Array((0..200).map(|n|json!({"role":"toolResult","toolCallId":n,"content":[{"type":"text","text":format!("{n}-{}","a".repeat(20000))}]})).collect());
        let before = serde_json::to_vec(&rows).unwrap().len();
        let rows = cache.rows(rows);
        let after = serde_json::to_vec(&rows).unwrap().len();
        println!(
            "200 tool results: {before} -> {after} bytes, temp {}",
            cache.0.lock().unwrap().active.end
        );
        assert!(after < before / 50);
    }
}
