//! Reclaim dead V8 objects without ever unloading the foreground session or
//! stopping its extensions. Only a private, unreferenced socket reaches pi;
//! a notification can't be mistaken for an RPC command or keep pi alive.
use crate::agent::{idle, Agents};
use std::{
    io::Write,
    path::Path,
    process::Command,
    sync::{atomic::Ordering::SeqCst, Arc, Mutex},
    time::{Duration, Instant},
};

const QUIET: Duration = Duration::from_secs(60);

#[cfg(unix)]
struct HintChannel {
    socket: std::os::unix::net::UnixStream,
}

#[cfg(unix)]
impl HintChannel {
    fn attach(cmd: &mut Command, helper: &Path) -> Option<Self> {
        use std::os::unix::{io::AsRawFd, net::UnixStream, process::CommandExt};
        let (socket, peer) = UnixStream::pair().ok()?;
        socket.set_nonblocking(true).ok()?;
        if peer.as_raw_fd() < 3 {
            return None;
        }
        cmd.arg("--expose-gc-as=__pideskIdleGC")
            .arg("--require")
            .arg(helper)
            .env("PIDESK_IDLE_FD", peer.as_raw_fd().to_string());
        // SAFETY: only async-signal-safe fcntl runs after fork. Move the
        // owning peer into the command so the descriptor cannot be reused.
        // Clearing CLOEXEC in the parent would leak it to concurrent spawns.
        unsafe {
            cmd.pre_exec(move || {
                if libc::fcntl(peer.as_raw_fd(), libc::F_SETFD, 0) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        Some(Self { socket })
    }

    fn notify(&self) {
        let _ = (&self.socket).write(&[1]);
    }
}

#[cfg(target_os = "windows")]
struct HintChannel {
    stream: Arc<Mutex<Option<std::net::TcpStream>>>,
}

#[cfg(target_os = "windows")]
impl HintChannel {
    fn attach(cmd: &mut Command, helper: &Path) -> Option<Self> {
        use std::{io::Read, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").ok()?;
        let port = listener.local_addr().ok()?.port();
        listener.set_nonblocking(true).ok()?;
        let token = uuid::Uuid::new_v4().simple().to_string();
        cmd.arg("--expose-gc-as=__pideskIdleGC")
            .arg("--require")
            .arg(helper)
            .env("PIDESK_IDLE_PORT", port.to_string())
            .env("PIDESK_IDLE_TOKEN", &token);
        let slot: Arc<Mutex<Option<std::net::TcpStream>>> = Arc::new(Mutex::new(None));
        let sink = Arc::clone(&slot);
        let expected = token.into_bytes();
        // Accept a single authenticated loopback connection from the spawned pi helper,
        // then drop the listener so the ephemeral port is closed promptly.
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let mut received = vec![0u8; expected.len()];
                        if stream.read_exact(&mut received).is_ok() && received == expected {
                            let _ = stream.set_nonblocking(true);
                            *sink.lock().unwrap() = Some(stream);
                            return;
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => return,
                }
            }
        });
        Some(Self { stream: slot })
    }

    fn notify(&self) {
        if let Ok(mut guard) = self.stream.lock() {
            if let Some(stream) = guard.as_mut() {
                if stream.write(&[1]).is_err() {
                    *guard = None;
                }
            }
        }
    }

    #[cfg(test)]
    fn wait_ready(&self) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if self.stream.lock().unwrap().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
struct HintChannel;

#[cfg(not(any(unix, target_os = "windows")))]
impl HintChannel {
    fn attach(_cmd: &mut Command, _helper: &Path) -> Option<Self> {
        None
    }

    fn notify(&self) {}
}

pub struct IdleHint {
    channel: HintChannel,
    last: Mutex<Option<Instant>>,
}

impl IdleHint {
    pub fn attach(cmd: &mut Command, helper: &Path) -> Option<Self> {
        if !helper.is_file() || std::env::var_os("PIDESK_IDLE_GC").is_some_and(|v| v == "0") {
            return None;
        }
        let channel = HintChannel::attach(cmd, helper)?;
        Some(Self {
            channel,
            last: Mutex::new(None),
        })
    }

    fn claim(&self, touched: Instant, now: Instant) -> bool {
        if now.saturating_duration_since(touched) < QUIET {
            return false;
        }
        let mut last = self.last.lock().unwrap();
        if *last == Some(touched) {
            return false;
        }
        // A missing or failed probe is not permission to collect. Don't poll
        // a wedged client repeatedly; a new settled turn re-arms the hint.
        *last = Some(touched);
        true
    }

    fn notify(&self) {
        self.channel.notify();
    }
}

fn can_collect(state: &serde_json::Value) -> bool {
    idle(state) && state["isCompacting"] == false && state["pendingMessageCount"] == 0
}

impl Agents {
    pub fn collect_idle(&self) {
        // Cover both the active session and any pinned split-pane sessions so
        // long-lived side panes also reclaim idle V8 heap.
        for a in self.all() {
            if !(self.is_active(&a) || self.pinned(&a)) || !a.ready.load(SeqCst) || a.busy() {
                continue;
            }
            let Ok(rpc) = a.client() else { continue };
            let Some(hint) = &rpc.idle_hint else {
                continue;
            };
            let touched = *a.touched.lock().unwrap();
            if !rpc.quiet() || !hint.claim(touched, Instant::now()) {
                continue;
            }
            // Don't block session switching, send or abort on a slow state probe.
            let Ok(state) = rpc.probe() else { continue };
            if !can_collect(&state) {
                continue;
            }
            let Ok(_guard) = self.switch.try_lock() else {
                continue;
            };
            if !self.draining.load(SeqCst)
                && (self.is_active(&a) || self.pinned(&a))
                && a.ready.load(SeqCst)
                && !a.closed.load(SeqCst)
                && a.client().is_ok_and(|current| Arc::ptr_eq(&rpc, &current))
                && !a.busy()
                && rpc.quiet()
                && *a.touched.lock().unwrap() == touched
            {
                hint.notify();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicitly_empty_idle_state_qualifies() {
        use serde_json::json;
        let state = json!({"isStreaming":false,"isCompacting":false,"pendingMessageCount":0});
        assert!(can_collect(&state));
        for (field, busy) in [
            ("isStreaming", json!(true)),
            ("isCompacting", json!(true)),
            ("pendingMessageCount", json!(1)),
        ] {
            let mut other = state.clone();
            other[field] = busy;
            assert!(!can_collect(&other));
            other.as_object_mut().unwrap().remove(field);
            assert!(!can_collect(&other));
        }
    }

    #[cfg(any(unix, target_os = "windows"))]
    #[test]
    fn real_node_helper_handles_a_hint_without_touching_rpc_or_holding_the_process_open(
    ) -> anyhow::Result<()> {
        use std::{
            io::{BufRead, BufReader},
            process::Stdio,
        };
        let mut cmd = crate::child("node");
        let cache = tempfile::tempdir()?;
        cmd.env("PIDESK_COMPILE_CACHE", cache.path());
        let helper = Path::new(env!("CARGO_MANIFEST_DIR")).join("linux/idle.cjs");
        let Some(hint) = IdleHint::attach(&mut cmd, &helper) else {
            assert_eq!(std::env::var("PIDESK_IDLE_GC").as_deref(), Ok("0"));
            return Ok(());
        };
        let mut child = cmd
            .args([
                "-e",
                r#"
const assert = require('node:assert/strict');
assert.equal(process.env.PIDESK_IDLE_FD, undefined);
assert.equal(process.env.PIDESK_IDLE_PORT, undefined);
assert.equal(process.env.PIDESK_IDLE_TOKEN, undefined);
assert.equal(process.env.PIDESK_COMPILE_CACHE, undefined);
const modules = require('node:module');
if (modules.enableCompileCache && !process.env.NODE_DISABLE_COMPILE_CACHE && !process.env.NODE_COMPILE_CACHE)
  assert.ok(modules.getCompileCacheDir());
assert.equal(globalThis.__pideskIdleGC, undefined);
assert.ok(!process.execArgv.some(a => a.replace(/\\/g, '/').endsWith('/idle.cjs')));
const {PerformanceObserver, constants} = require('node:perf_hooks');
const deadline = setTimeout(() => process.exit(2), 3000);
const observer = new PerformanceObserver(list => {
 if(list.getEntries().some(e => e.detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR)) {
   observer.disconnect(); clearTimeout(deadline); console.log('done');
 }
});
observer.observe({entryTypes:['gc']});
console.log('ready');
"#,
            ])
            .stdout(Stdio::piped())
            .spawn()?;
        drop(cmd);
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert_eq!(lines.next().transpose()?.as_deref(), Some("ready"));
        #[cfg(target_os = "windows")]
        hint.channel.wait_ready();
        hint.notify();
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait()?.is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        if child.try_wait()?.is_none() {
            child.kill()?;
        }
        assert!(child.wait()?.success());
        assert_eq!(lines.next().transpose()?.as_deref(), Some("done"));
        assert!(lines.next().is_none());
        Ok(())
    }

    #[test]
    fn one_hint_per_quiet_period() {
        #[cfg(unix)]
        let channel = {
            let (socket, _peer) = std::os::unix::net::UnixStream::pair().unwrap();
            HintChannel { socket }
        };
        #[cfg(target_os = "windows")]
        let channel = HintChannel {
            stream: Arc::new(Mutex::new(None)),
        };
        #[cfg(not(any(unix, target_os = "windows")))]
        let channel = HintChannel;
        let hint = IdleHint {
            channel,
            last: Mutex::new(None),
        };
        let start = Instant::now();
        assert!(!hint.claim(start, start + QUIET / 2));
        assert!(hint.claim(start, start + QUIET));
        assert!(!hint.claim(start, start + QUIET * 3));
        assert!(hint.claim(start + QUIET * 4, start + QUIET * 5));
    }
}
