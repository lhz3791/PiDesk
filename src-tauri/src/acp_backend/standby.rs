//! Windows can hand the OpenCode process used by session/list to the next
//! foreground open. No session is created until the user actually opens one.
use super::*;
use crate::acp_rpc::AcpIncoming;
use std::time::{Instant, SystemTime};

const GRACE: Duration = Duration::from_secs(60);

type Stamp = (u64, u64, SystemTime);

fn stamp(executable: &Path) -> Option<Stamp> {
    let meta = executable.metadata().ok()?;
    Some((
        crate::sessions::file_identity(&meta),
        meta.len(),
        meta.modified().ok()?,
    ))
}

pub(super) struct Initialized {
    pub(super) rpc: AcpRpc,
    pub(super) rx: mpsc::Receiver<AcpIncoming>,
    pub(super) init: Value,
}

struct Idle {
    process: Initialized,
    cwd: String,
    executable: PathBuf,
    stamp: Stamp,
    since: Instant,
}

impl Idle {
    fn usable(&self) -> bool {
        if self.since.elapsed() >= GRACE || self.process.rpc.ended() {
            return false;
        }
        // Never forward a list-time dialog or notification into a new session.
        // Retire a chatty child instead of draining an unbounded queue.
        for _ in 0..128 {
            match self.process.rx.try_recv() {
                Ok(AcpIncoming::Stderr(_)) => {}
                Err(mpsc::TryRecvError::Empty) => return true,
                _ => return false,
            }
        }
        false
    }
}

#[derive(Default)]
struct Slot {
    generation: u64,
    idle: Option<Idle>,
}

#[derive(Default)]
pub(crate) struct Standby(Mutex<Slot>);

pub(crate) struct Reservation {
    standby: Arc<Standby>,
    generation: u64,
}

impl Standby {
    pub(crate) fn reserve(self: &Arc<Self>) -> Reservation {
        Reservation {
            standby: self.clone(),
            generation: self.0.lock().unwrap().generation,
        }
    }

    pub(super) fn claim(&self, cwd: &str, executable: &Path) -> Option<Initialized> {
        let idle = {
            let mut slot = self.0.lock().unwrap();
            slot.generation += 1;
            if slot.idle.as_ref()?.cwd != cwd {
                return None;
            }
            slot.idle.take()?
        };
        if idle.executable == executable && stamp(executable) == Some(idle.stamp) && idle.usable() {
            return Some(idle.process);
        }
        // Dropping an obsolete RPC can wait on process exit. Keep it off the open path.
        thread::spawn(move || drop(idle));
        None
    }

    pub(crate) fn invalidate(&self) {
        let idle = {
            let mut slot = self.0.lock().unwrap();
            slot.generation += 1;
            slot.idle.take()
        };
        if let Some(idle) = idle {
            thread::spawn(move || drop(idle));
        }
    }

    pub(crate) fn reap(&self, force: bool) {
        let stale = {
            let mut slot = self.0.lock().unwrap();
            if force {
                slot.generation += 1;
            }
            slot.idle.take_if(|idle| force || !idle.usable())
        };
        drop(stale);
    }
}

impl Reservation {
    pub(super) fn prepare(self, executable: &Path, cwd: &str) -> Option<impl FnOnce(Initialized)> {
        let stamp = stamp(executable)?;
        let executable = executable.to_owned();
        let cwd = cwd.to_owned();
        Some(move |process| {
            let idle = Idle {
                process,
                cwd,
                executable,
                stamp,
                since: Instant::now(),
            };
            let mut slot = self.standby.0.lock().unwrap();
            // A restart, a workspace close or a competing foreground open
            // supersedes an in-flight sidebar refresh.
            if slot.generation == self.generation && slot.idle.is_none() && idle.usable() {
                slot.idle = Some(idle);
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};

    struct Fixture {
        dir: tempfile::TempDir,
        cli: PathBuf,
        index: Arc<SessionIndex>,
        standby: Arc<Standby>,
    }

    impl Fixture {
        fn new() -> Result<Self> {
            let dir = tempfile::tempdir()?;
            // Node runs "acp" as a script on both Unix and Windows.
            let node = Command::new("node")
                .args(["-p", "process.execPath"])
                .output()?;
            ensure!(node.status.success(), "Node unavailable");
            let cli = PathBuf::from(String::from_utf8(node.stdout)?.trim());
            fs::write(
                dir.path().join("acp"),
                r#"
const fs = require("node:fs");
const send = msg => console.log(JSON.stringify(msg));
let attempts = 0;
let turn;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const {method, id, params} = JSON.parse(line);
  fs.appendFileSync("calls", method + "\n");
  if (method === "initialize") {
    const meta = fs.existsSync("missing") ? {} : {_meta:{steering:{supported:true}}};
    return send({id, result: {agentCapabilities: {loadSession: true, sessionCapabilities: {list:{}}}, ...meta}});
  }
  if (method === "session/list") {
    if (fs.existsSync("dialog")) send({id: 100, method: "session/request_permission", params:{}});
    return send({id, result: {sessions:[]}});
  }
  if (method === "_session/steering") {
    if (!params.sessionId) {
      require("node:assert/strict").deepEqual(params, {});
      return send({id,error:{code:-32602,message:"Invalid params"}});
    }
    if (!attempts++) return send({id,result:{outcome:"promptRequired",reason:"noRunningTurn"}});
    return send({id,result:{outcome:"injected"}});
  }
  if (method === "session/prompt") {turn = id; return;}
  if (method === "session/cancel") return send({id:turn,result:{stopReason:"cancelled"}});
  if (method === "session/new") return send({id, result: {sessionId:"new"}});
  if (method === "session/load") return send({id, result:{}});
});
"#,
            )?;
            fs::write(dir.path().join("api"), "process.exit(1)")?;
            let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
            Ok(Self {
                dir,
                cli,
                index,
                standby: Arc::default(),
            })
        }

        fn cwd(&self) -> &str {
            self.dir.path().to_str().unwrap()
        }

        fn list(&self, ticket: Reservation) -> Result<()> {
            sync_remote_sessions(
                HarnessId::OpenCode,
                &self.cli,
                self.cwd(),
                &self.index,
                Some(ticket),
            )?;
            Ok(())
        }
    }

    #[test]
    fn listing_hands_off_one_initialized_child_without_creating_a_session() -> Result<()> {
        for existing in [None, Some("saved")] {
            let f = Fixture::new()?;
            f.list(f.standby.reserve())?;
            let log = f.dir.path().join("calls");
            assert_eq!(fs::read_to_string(&log)?, "initialize\nsession/list\n");
            assert!(f.standby.claim("other", &f.cli).is_none());
            let (backend, _rx) = AcpBackend::spawn(
                HarnessId::OpenCode,
                &f.cli,
                f.cwd(),
                existing,
                f.index.clone(),
                Some(&f.standby),
            )?;
            assert_eq!(backend.capabilities()["directSteering"], true);
            assert_eq!(backend.session_id(), existing.unwrap_or("new"));
            assert!(f.standby.claim(f.cwd(), &f.cli).is_none());
            let op = if existing.is_some() { "load" } else { "new" };
            assert_eq!(
                fs::read_to_string(log)?,
                format!("initialize\nsession/list\nsession/{op}\n")
            );
            backend.stop();
        }
        Ok(())
    }

    #[test]
    fn warm_opencode_detects_unadvertised_steering_and_retries_only_non_delivery() -> Result<()> {
        let f = Fixture::new()?;
        fs::write(f.dir.path().join("missing"), "")?;
        f.list(f.standby.reserve())?;
        let (backend, _rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            &f.cli,
            f.cwd(),
            Some("saved"),
            f.index.clone(),
            Some(&f.standby),
        )?;
        assert_eq!(backend.capabilities()["directSteering"], true);
        backend.prompt(json!({"message":"first"}))?;
        assert_eq!(
            backend.steer(json!({"message":"redirect"}))?["disposition"],
            "steered"
        );
        backend.abort()?;
        let deadline = Instant::now() + Duration::from_secs(5);
        while backend.streaming.load(SeqCst) {
            ensure!(Instant::now() < deadline, "turn did not settle");
            thread::sleep(Duration::from_millis(5));
        }
        let calls = fs::read_to_string(f.dir.path().join("calls"))?;
        assert_eq!(calls.matches("session/prompt").count(), 1);
        assert_eq!(calls.matches("_session/steering").count(), 3);
        let messages = backend.get_messages()?;
        assert_eq!(messages["messages"].as_array().unwrap().len(), 2);
        assert_eq!(messages["messages"][1]["content"], "redirect");
        backend.stop();
        Ok(())
    }

    #[test]
    fn rejects_stale_expired_or_replaced_children_and_unexpected_dialogs() -> Result<()> {
        let f = Fixture::new()?;
        let stale = f.standby.reserve();
        f.standby.invalidate();
        f.list(stale)?;
        assert!(f.standby.claim(f.cwd(), &f.cli).is_none());

        f.list(f.standby.reserve())?;
        f.standby.0.lock().unwrap().idle.as_mut().unwrap().since -= GRACE;
        f.standby.reap(false);
        assert!(f.standby.0.lock().unwrap().idle.is_none());

        f.list(f.standby.reserve())?;
        f.standby.0.lock().unwrap().idle.as_mut().unwrap().stamp.1 += 1;
        assert!(f.standby.claim(f.cwd(), &f.cli).is_none());

        f.list(f.standby.reserve())?;
        f.standby.reap(true);
        assert!(f.standby.claim(f.cwd(), &f.cli).is_none());

        f.list(f.standby.reserve())?;
        f.standby
            .0
            .lock()
            .unwrap()
            .idle
            .as_ref()
            .unwrap()
            .process
            .rpc
            .stop();
        let (backend, _rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            &f.cli,
            f.cwd(),
            Some("saved"),
            f.index.clone(),
            Some(&f.standby),
        )?;
        assert_eq!(backend.session_id(), "saved");
        backend.stop();

        fs::write(f.dir.path().join("dialog"), "")?;
        f.list(f.standby.reserve())?;
        assert!(f.standby.claim(f.cwd(), &f.cli).is_none());
        Ok(())
    }
}
