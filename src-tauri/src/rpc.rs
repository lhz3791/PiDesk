//! One private stdio transport per pi process. Commands are correlated by id,
//! never FIFO: an abort or extension answer can overtake an outstanding prompt.
use crate::{process_tree::ProcessTree, stream_batch, string};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub(crate) const MAX_STDOUT_LINE: usize = 32 * 1024 * 1024;
pub(crate) const RPC_FRAME_OVERFLOW_ERROR: &str = "pi response exceeded the RPC frame limit";
pub(crate) const MAX_STDERR_LINE: usize = 16 * 1024;
pub(crate) const MAX_STDERR_TAIL: usize = 16 * 1024;

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;
pub struct Rpc {
    pub(crate) reports: crate::reports::ReportCache,
    pub(crate) report_revision: Arc<AtomicU64>,
    pending: Pending,
    pub idle_hint: Option<crate::idle::IdleHint>,
    input: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<(Child, ProcessTree)>>,
    stderr_tail: Arc<Mutex<String>>,
    next: AtomicU64,
    ended: Arc<AtomicBool>,
}
pub enum Incoming {
    Batch(Vec<Value>),
    Dialog(Value),
    Stderr(String),
    Closed,
}

/// Reads one `\n`-delimited line into `buf` without exceeding `max_bytes`.
/// Returns `Ok(None)` on EOF, `Ok(Some(false))` for a complete line, or
/// `Ok(Some(true))` when the line exceeded `max_bytes` and its remainder was
/// drained up to the next newline.
pub(crate) fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<Option<bool>> {
    buf.clear();
    let mut overflow = false;
    let mut read_any = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(if read_any { Some(overflow) } else { None });
        }
        read_any = true;
        let (chunk, found_newline) = match available.iter().position(|&b| b == b'\n') {
            Some(pos) => (&available[..pos], true),
            None => (available, false),
        };
        if !overflow {
            if buf.len() + chunk.len() > max_bytes {
                overflow = true;
                let room = max_bytes.saturating_sub(buf.len());
                buf.extend_from_slice(&chunk[..room]);
            } else {
                buf.extend_from_slice(chunk);
            }
        }
        let consumed = chunk.len() + usize::from(found_newline);
        reader.consume(consumed);
        if found_newline {
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return Ok(Some(overflow));
        }
    }
}

fn use_small_nursery(options: &str) -> bool {
    let options = options.replace('_', "-");
    ![
        "semi-space-size",
        "--max-heap-size",
        "--max-old-space-size",
        "--huge-max-old-generation-size",
    ]
    .iter()
    .any(|flag| options.contains(flag))
}

#[test]
fn preserve_explicit_node_heap_policy() {
    assert!(use_small_nursery("--enable-source-maps"));
    assert!(!use_small_nursery("--max-semi-space-size=16"));
    assert!(!use_small_nursery("--max_semi_space_size 8"));
    assert!(!use_small_nursery("--max-old-space-size=2048"));
}

/// Scans a JSON string token starting at `"` and returns `(content, rest)`.
fn take_json_string(input: &str) -> Option<(&str, &str)> {
    let bytes = input.as_bytes();
    if bytes.first() != Some(&b'"') {
        return None;
    }
    let mut i = 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'"' => return Some((&input[1..i], &input[i + 1..])),
            _ => i += 1,
        }
    }
    None
}

/// Extracts the numeric `id` from the leading bytes of an overflowed JSONL
/// response line so the waiting request fails immediately instead of timing out.
fn overflow_response_id(prefix: &[u8]) -> Option<u64> {
    let limit = prefix.len().min(512);
    let head = String::from_utf8_lossy(&prefix[..limit]);
    let mut rest = head.trim_start().strip_prefix('{')?;
    let mut kind: Option<&str> = None;
    let mut id: Option<&str> = None;
    loop {
        rest = rest.trim_start();
        if rest.is_empty() || rest.starts_with('}') {
            break;
        }
        let (key, after_key) = take_json_string(rest)?;
        rest = after_key.trim_start().strip_prefix(':')?.trim_start();
        if rest.starts_with('"') {
            let (value, after_val) = take_json_string(rest)?;
            if key == "type" {
                kind = Some(value);
            } else if key == "id" {
                id = Some(value);
            }
            rest = after_val;
        } else if rest.starts_with('{') || rest.starts_with('[') {
            // Stop before descending so a nested `data.id` can never match.
            break;
        } else {
            let end = rest
                .find(|c: char| c == ',' || c == '}' || c.is_ascii_whitespace())
                .unwrap_or(rest.len());
            if end == 0 {
                break;
            }
            rest = &rest[end..];
        }
        if kind.is_some() && id.is_some() {
            break;
        }
        rest = rest.trim_start();
        let Some(after_comma) = rest.strip_prefix(',') else {
            break;
        };
        rest = after_comma;
    }
    if kind == Some("response") {
        id.and_then(|s| s.parse::<u64>().ok())
    } else {
        None
    }
}

#[test]
fn overflow_response_id_matches_top_level_responses_only() {
    assert_eq!(
        overflow_response_id(br#"{"id":"42","type":"response","command":"get_messages","success":true,"data":{"#),
        Some(42)
    );
    assert_eq!(
        overflow_response_id(br#"{"type": "response", "success": true, "id": "7", "data": {"#),
        Some(7)
    );
    assert_eq!(
        overflow_response_id(br#"{"type":"message_update","id":"9","delta":"x"}"#),
        None
    );
    assert_eq!(
        overflow_response_id(br#"{"type":"response","data":{"id":"9"}}"#),
        None
    );
    assert_eq!(overflow_response_id(br#"{"type":"respo"#), None);
    assert_eq!(overflow_response_id(b"not-json"), None);
}

#[test]
fn bounded_line_handles_non_utf8_and_overflow() {
    let input = b"ok\n\xff\xfeinvalid\n1234567890\nafter\n";
    let mut reader = BufReader::new(&input[..]);
    let mut buf = Vec::new();
    assert_eq!(read_bounded_line(&mut reader, &mut buf, 8).unwrap(), Some(false));
    assert_eq!(buf, b"ok");
    assert_eq!(read_bounded_line(&mut reader, &mut buf, 8).unwrap(), Some(true));
    assert!(!String::from_utf8_lossy(&buf).is_empty());
    assert_eq!(read_bounded_line(&mut reader, &mut buf, 8).unwrap(), Some(true));
    assert_eq!(buf, b"12345678");
    assert_eq!(read_bounded_line(&mut reader, &mut buf, 8).unwrap(), Some(false));
    assert_eq!(buf, b"after");
    assert_eq!(read_bounded_line(&mut reader, &mut buf, 8).unwrap(), None);
}

impl Rpc {
    pub fn spawn(
        cwd: &Path,
        runtime: &Value,
        approve: bool,
        path: Option<&str>,
        tools: &crate::tools::Tools,
    ) -> Result<(Self, mpsc::Receiver<Incoming>)> {
        ensure!(runtime["nodeTooOld"] != true, "Node.js is too old for Pi");
        let mut cmd = crate::child(string(&runtime["nodePath"])?);
        // Keep the copying nursery small across multiple pi processes. Unlike
        // an old-space limit this does not cap a long session's live heap.
        // Pass only to this CLI, not NODE_OPTIONS (which reaches every tool).
        let options = std::env::var("NODE_OPTIONS").unwrap_or_default();
        if use_small_nursery(&options) {
            cmd.arg("--max-semi-space-size=4");
        }
        #[cfg(windows)]
        crate::shell_output::configure(&mut cmd, tools);
        let idle_hint = if use_small_nursery(&options) && !options.contains("--inspect") {
            crate::idle::IdleHint::attach(&mut cmd, &tools.idle_helper())
        } else {
            None
        };
        cmd.arg(string(&runtime["cliPath"])?)
            .args(["--mode", "rpc"])
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        ProcessTree::prepare(&mut cmd);
        if approve {
            cmd.arg("--approve");
        }
        if let Some(file) = path {
            cmd.args(["--session", file]);
        }
        let mut child = cmd.spawn().context("Could not start pi")?;
        let tree = ProcessTree::attach(&child);
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let pending = Pending::default();
        let replies = pending.clone();
        let ended = Arc::new(AtomicBool::new(false));
        let closed = ended.clone();
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        let tail_sink = stderr_tail.clone();
        let (sink, events) = mpsc::sync_channel(128);
        let errors = sink.clone();
        thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut buf = Vec::with_capacity(512);
            // Diagnostics can use a Windows code page. RPC frames stay UTF-8.
            while let Ok(Some(_)) = read_bounded_line(&mut reader, &mut buf, MAX_STDERR_LINE) {
                if buf.is_empty() {
                    continue;
                }
                let decoded = crate::shell_output::decode(&buf);
                let cleaned = crate::shell_output::strip_ansi(&decoded);
                let trimmed = cleaned.trim_end_matches('\n');
                if trimmed.trim().is_empty() {
                    continue;
                }
                let line: String = trimmed.chars().take(2000).collect();
                {
                    let mut tail = tail_sink.lock().unwrap();
                    if !tail.is_empty() {
                        tail.push('\n');
                    }
                    tail.push_str(&line);
                    if tail.len() > MAX_STDERR_TAIL {
                        let mut cut = tail.len() - MAX_STDERR_TAIL;
                        while !tail.is_char_boundary(cut) {
                            cut += 1;
                        }
                        tail.drain(..cut);
                    }
                }
                if errors.send(Incoming::Stderr(line)).is_err() {
                    break;
                }
            }
        });
        let (tx, rx) = mpsc::sync_channel(256);
        let report_revision = Arc::new(AtomicU64::new(0));
        let revision = Arc::clone(&report_revision);
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::with_capacity(4096);
            while let Ok(Some(overflow)) = read_bounded_line(&mut reader, &mut buf, MAX_STDOUT_LINE)
            {
                if overflow {
                    if let Some(id) = overflow_response_id(&buf) {
                        if let Some(sender) = replies.lock().unwrap().remove(&id) {
                            let _ = sender.send(json!({
                                "type": "response",
                                "id": id.to_string(),
                                "success": false,
                                "error": RPC_FRAME_OVERFLOW_ERROR,
                            }));
                        }
                    }
                    continue;
                }
                if buf.is_empty() {
                    continue;
                }
                let Ok(frame) = serde_json::from_slice::<Value>(&buf) else {
                    continue;
                };
                // Invalidate before batching: a panel may open before the UI
                // receives the append, including changes to an unsaved session.
                if matches!(
                    frame["type"].as_str(),
                    Some("entry_appended" | "message_end" | "compaction_end" | "agent_end")
                ) {
                    revision.fetch_add(1, Ordering::SeqCst);
                }
                if frame["type"] == "response" {
                    let Some(id) = frame["id"].as_str().and_then(|s| s.parse::<u64>().ok()) else {
                        continue;
                    };
                    if let Some(sender) = replies.lock().unwrap().remove(&id) {
                        let _ = sender.send(frame);
                    }
                } else if frame["type"].is_string() && tx.send(frame).is_err() {
                    break;
                }
            }
            closed.store(true, Ordering::Release);
            replies.lock().unwrap().clear();
        });
        thread::spawn(move || {
            let mut waiting_for_token = true;
            while let Ok(first) = rx.recv() {
                let until = Instant::now() + stream_batch::window(&first);
                let mut batch = Vec::new();
                let mut received = 0;
                let mut next = Some(first);
                while let Some(record) = next {
                    if record["type"] == "extension_ui_request" {
                        if !batch.is_empty() {
                            let _ = sink.send(Incoming::Batch(std::mem::take(&mut batch)));
                        }
                        let _ = sink.send(Incoming::Dialog(record));
                        break;
                    }
                    if record["type"] == "message_start" {
                        waiting_for_token = true;
                    }
                    // Preserve the first token as the rate/latency baseline. End
                    // the batch on settle so the next turn cannot delay it.
                    let first_token = waiting_for_token && stream_batch::has_token(&record);
                    let boundary = stream_batch::boundary(&record);
                    if first_token {
                        waiting_for_token = false;
                    }
                    stream_batch::push(&mut batch, record);
                    received += 1;
                    if first_token || boundary || received >= 128 || Instant::now() >= until {
                        break;
                    }
                    next = rx
                        .recv_timeout(until.saturating_duration_since(Instant::now()))
                        .ok();
                }
                if !batch.is_empty() && sink.send(Incoming::Batch(batch)).is_err() {
                    return;
                }
            }
            let _ = sink.send(Incoming::Closed);
        });
        Ok((
            Self {
                reports: Default::default(),
                report_revision,
                input: Mutex::new(stdin),
                idle_hint,
                pending,
                stderr_tail,
                ended,
                next: AtomicU64::new(1),
                child: Mutex::new(Some((child, tree))),
            },
            events,
        ))
    }
    pub fn stderr_tail(&self) -> String {
        self.stderr_tail.lock().unwrap().clone()
    }
    pub fn quiet(&self) -> bool {
        !self.ended() && self.pending.lock().unwrap().is_empty()
    }
    pub fn ended(&self) -> bool {
        self.ended.load(Ordering::Acquire)
    }
    pub fn send(&self, record: Value) -> Result<()> {
        let mut input = self.input.lock().unwrap();
        let stream = input.as_mut().context("pi is not running")?;
        let mut data = serde_json::to_vec(&record)?;
        data.push(b'\n');
        stream.write_all(&data)?;
        Ok(())
    }
    pub fn probe(&self) -> Result<Value> {
        self.timed_request(json!({"type":"get_state"}), Duration::from_secs(2))
    }
    // A saved report can fall back to the JSONL if the response exceeds
    // the frame budget (the on-disk byte count is only an estimate).
    pub(crate) fn report_entries(&self) -> Result<Value> {
        self.timed_request(json!({"type":"get_entries"}), Duration::from_secs(5))
    }
    pub fn request(&self, cmd: Value) -> Result<Value> {
        let name = string(&cmd["type"])?.to_owned();
        let timeout = match name.as_str() {
            // A prompt is acknowledged only after preflight compaction.
            "switch_session" | "prompt" | "compact" | "get_state" => 600,
            "abort" => 120,
            _ => 300,
        };
        self.timed_request(cmd, Duration::from_secs(timeout))
    }
    fn timed_request(&self, mut cmd: Value, timeout: Duration) -> Result<Value> {
        let name = string(&cmd["type"])?.to_owned();
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        cmd["id"] = json!(id.to_string());
        let (tx, rx) = mpsc::channel();
        {
            let mut map = self.pending.lock().unwrap();
            ensure!(!self.ended(), "pi process exited");
            map.insert(id, tx);
        }
        let response = self.send(cmd).and_then(|_| {
            rx.recv_timeout(timeout)
                .with_context(|| format!("pi {name} stopped or timed out"))
        });
        self.pending.lock().unwrap().remove(&id);
        let mut response = response?;
        if response["success"] != true {
            bail!(
                "{}",
                response["error"].as_str().unwrap_or("pi command failed")
            )
        }
        if matches!(
            name.as_str(),
            "switch_session" | "new_session" | "fork" | "compact"
        ) {
            self.report_revision.fetch_add(1, Ordering::SeqCst);
        }
        Ok(response["data"].take())
    }
    pub fn stop(&self) {
        let entry = self.child.lock().unwrap().take();
        let Some((mut child, tree)) = entry else {
            return;
        };
        let snapshot = tree.snapshot(&child);
        self.ended.store(true, Ordering::Release);
        self.pending.lock().unwrap().clear();
        self.input.lock().unwrap().take();
        // Give pi the chance to flush the session on EOF. Signal both its
        // process group and any detached MCP descendants we recorded.
        for i in 0..60 {
            if let Ok(Some(_)) = child.try_wait() {
                tree.cleanup_after_exit();
                return;
            }
            if i == 40 {
                tree.request_terminate(&snapshot);
            }
            thread::sleep(Duration::from_millis(25));
        }
        tree.force_kill(&mut child, &snapshot);
        let _ = child.wait();
    }
}
impl Drop for Rpc {
    fn drop(&mut self) {
        self.stop();
    }
}
