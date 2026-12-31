//! Generic stdio JSON-RPC 2.0 transport for ACP and Codex app-server harnesses.
//! Supports client->agent requests/notifications, agent->client notifications,
//! and agent->client server requests without deadlocking.
use crate::{
    process_tree::ProcessTree,
    rpc::{read_bounded_line, MAX_STDERR_LINE, MAX_STDERR_TAIL, MAX_STDOUT_LINE},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};

pub(crate) const FRAME_LIMIT_ERROR: &str = "ACP response exceeded the RPC frame limit";

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value>>>>>;

#[derive(Debug)]
pub(crate) struct RpcError {
    pub code: Option<i64>,
    message: String,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RpcError {}

pub enum AcpIncoming {
    Notification {
        method: String,
        params: Value,
    },
    ServerRequest {
        rpc_id: Value,
        method: String,
        params: Value,
    },
    Barrier(mpsc::SyncSender<()>),
    Stderr(String),
    Closed,
}

pub struct AcpRpc {
    pending: Pending,
    input: Arc<Mutex<Option<ChildStdin>>>,
    child: Mutex<Option<(Child, ProcessTree)>>,
    stderr_tail: Arc<Mutex<String>>,
    sink: mpsc::Sender<AcpIncoming>,
    next_id: AtomicU64,
    ended: Arc<AtomicBool>,
}

impl AcpRpc {
    pub fn spawn(
        program: &Path,
        args: &[&str],
        cwd: &Path,
    ) -> Result<(Self, mpsc::Receiver<AcpIncoming>)> {
        let mut cmd = crate::child(program);
        cmd.args(args)
            .current_dir(cwd)
            .env("NO_COLOR", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = ProcessTree::spawn(cmd)
            .with_context(|| format!("Could not start ACP harness {}", program.display()))?;
        let tree = ProcessTree::attach(&child);
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().context("ACP stdout missing")?;
        let stderr = child.stderr.take().context("ACP stderr missing")?;

        let pending: Pending = Pending::default();
        let replies = pending.clone();
        let ended = Arc::new(AtomicBool::new(false));
        let closed = ended.clone();
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        let tail_sink = stderr_tail.clone();
        let read_tail_sink = stderr_tail.clone();
        let input = Arc::new(Mutex::new(stdin));
        let (sink, rx) = mpsc::channel();
        let barrier_sink = sink.clone();
        let errors = sink.clone();

        // Drain stderr concurrently so a chatty harness cannot block on pipe buffer limits.
        thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut buf = Vec::with_capacity(512);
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
                if errors.send(AcpIncoming::Stderr(line)).is_err() {
                    break;
                }
            }
        });

        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::with_capacity(4096);
            loop {
                let overflow = match read_bounded_line(&mut reader, &mut buf, MAX_STDOUT_LINE) {
                    Ok(Some(overflow)) => overflow,
                    Ok(None) => break,
                    Err(err) => {
                        let line = format!("ACP stdout read failed: {err}");
                        {
                            let mut tail = read_tail_sink.lock().unwrap();
                            if !tail.is_empty() {
                                tail.push('\n');
                            }
                            tail.push_str(&line);
                        }
                        let _ = sink.send(AcpIncoming::Stderr(line));
                        break;
                    }
                };
                if overflow {
                    if let Some(id) = overflow_jsonrpc_id(&buf) {
                        if let Some(sender) = replies.lock().unwrap().remove(&id) {
                            let _ = sender.send(Err(anyhow::anyhow!(FRAME_LIMIT_ERROR)));
                        }
                    }
                    continue;
                }
                if buf.is_empty() {
                    continue;
                }
                let Ok(mut frame) = serde_json::from_slice::<Value>(&buf) else {
                    continue;
                };
                // Session replay can carry large tool results in either notifications
                // or replies. Move the decoded payload out of its envelope once.
                if let Some(method) = frame
                    .get("method")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                {
                    let params = frame
                        .get_mut("params")
                        .map(Value::take)
                        .unwrap_or(Value::Null);
                    let rpc_id = frame.get_mut("id").filter(|v| !v.is_null());
                    if let Some(rpc_id) = rpc_id {
                        if sink
                            .send(AcpIncoming::ServerRequest {
                                rpc_id: rpc_id.take(),
                                method,
                                params,
                            })
                            .is_err()
                        {
                            break;
                        }
                    } else if sink
                        .send(AcpIncoming::Notification { method, params })
                        .is_err()
                    {
                        break;
                    }
                    continue;
                }
                if let Some(id) = frame.get("id").and_then(Value::as_u64) {
                    let outcome = if let Some(err) = frame.get("error").filter(|v| !v.is_null()) {
                        let msg = err["message"]
                            .as_str()
                            .unwrap_or("RPC request failed")
                            .to_owned();
                        Err(RpcError {
                            code: err["code"].as_i64(),
                            message: msg,
                        }
                        .into())
                    } else {
                        Ok(frame
                            .get_mut("result")
                            .map(Value::take)
                            .unwrap_or(Value::Null))
                    };
                    if let Some(sender) = replies.lock().unwrap().remove(&id) {
                        let _ = sender.send(outcome);
                    }
                }
            }
            closed.store(true, Ordering::Release);
            replies.lock().unwrap().clear();
            let _ = sink.send(AcpIncoming::Closed);
        });

        Ok((
            Self {
                pending,
                input,
                child: Mutex::new(Some((child, tree))),
                stderr_tail,
                sink: barrier_sink,
                next_id: AtomicU64::new(1),
                ended,
            },
            rx,
        ))
    }

    pub fn request(&self, method: &str, params: Value, timeout: Option<Duration>) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let mut pending = self.pending.lock().unwrap();
            // Check `ended()` while holding `pending` so stdout EOF cannot
            // clear the map between the check and insertion.
            ensure!(!self.ended(), "ACP process is not running");
            pending.insert(id, tx);
        }
        let frame = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Err(err) = self.write_json(&frame) {
            self.pending.lock().unwrap().remove(&id);
            return Err(err);
        }
        let received = match timeout {
            Some(limit) => rx.recv_timeout(limit).map_err(|err| {
                self.pending.lock().unwrap().remove(&id);
                anyhow::anyhow!("ACP {method} failed: {err}")
            })?,
            None => rx.recv().map_err(|_| {
                self.pending.lock().unwrap().remove(&id);
                anyhow::anyhow!("ACP process exited during {method}")
            })?,
        };
        received
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.write_json(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
    }

    pub fn respond_result(&self, rpc_id: Value, result: Value) -> Result<()> {
        self.write_json(&json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "result": result,
        }))
    }

    pub fn respond_error(&self, rpc_id: Value, code: i64, message: &str) -> Result<()> {
        self.write_json(&json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "error": {
                "code": code,
                "message": message,
            },
        }))
    }

    fn write_json(&self, frame: &Value) -> Result<()> {
        write_frame(&self.input, frame)
    }

    pub fn ended(&self) -> bool {
        self.ended.load(Ordering::Acquire)
    }

    /// Waits until all `session/update` notifications already read from stdout
    /// have been processed by the `AcpIncoming` consumer.
    pub fn flush_updates(&self) {
        let (tx, rx) = mpsc::sync_channel(1);
        if self.sink.send(AcpIncoming::Barrier(tx)).is_err() {
            return;
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while std::time::Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) if self.ended() => return,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    }

    pub fn stderr_tail(&self) -> String {
        self.stderr_tail.lock().unwrap().clone()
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

impl Drop for AcpRpc {
    fn drop(&mut self) {
        self.stop();
    }
}

fn write_frame(input: &Mutex<Option<ChildStdin>>, frame: &Value) -> Result<()> {
    let mut guard = input.lock().unwrap();
    let Some(stream) = guard.as_mut() else {
        bail!("ACP process is not running");
    };
    let mut bytes = serde_json::to_vec(frame)?;
    bytes.push(b'\n');
    stream.write_all(&bytes)?;
    stream.flush()?;
    Ok(())
}

/// Extracts a top-level numeric JSON-RPC `id` from a truncated response frame
/// without descending into nested objects or matching requests/notifications.
pub(crate) fn overflow_jsonrpc_id(prefix: &[u8]) -> Option<u64> {
    let text = String::from_utf8_lossy(prefix);
    let mut rest = text.trim_start().strip_prefix('{')?;
    let mut id = None;
    loop {
        rest = rest.trim_start();
        if !rest.starts_with('"') {
            break;
        }
        let (key, after_key) = parse_json_str_prefix(rest)?;
        rest = after_key.trim_start().strip_prefix(':')?.trim_start();
        if key == "method" {
            return None;
        }
        if rest.starts_with('"') {
            let (_, after_val) = parse_json_str_prefix(rest)?;
            rest = after_val;
        } else if rest.starts_with('{') || rest.starts_with('[') {
            break;
        } else {
            let end = rest
                .find(|c: char| c == ',' || c == '}' || c.is_ascii_whitespace())
                .unwrap_or(rest.len());
            if end == 0 {
                break;
            }
            if key == "id" {
                id = rest[..end].parse::<u64>().ok();
            }
            rest = &rest[end..];
        }
        rest = rest.trim_start();
        let Some(after_comma) = rest.strip_prefix(',') else {
            break;
        };
        rest = after_comma;
    }
    id
}

fn parse_json_str_prefix(input: &str) -> Option<(&str, &str)> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overflow_jsonrpc_id_matches_top_level_responses_only() {
        assert_eq!(
            overflow_jsonrpc_id(br#"{"jsonrpc":"2.0","id":42,"result":{"text":"..."#),
            Some(42)
        );
        assert_eq!(
            overflow_jsonrpc_id(br#"{"jsonrpc":"2.0","result":{"id":9},"id":42"#),
            None
        );
        assert_eq!(
            overflow_jsonrpc_id(br#"{"jsonrpc":"2.0","id":7,"method":"session/update","params":{"#),
            None
        );
        assert_eq!(overflow_jsonrpc_id(b"not-json"), None);
    }
}
