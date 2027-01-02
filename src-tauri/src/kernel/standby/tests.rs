use super::*;
use crate::{
    acp_backend::{sync_remote_sessions, sync_remote_sessions_with_notify, AcpBackend},
    backend::SessionBackend,
    session_index::SessionIndex,
};
use anyhow::{ensure, Result};
use serde_json::json;
use std::{fs, process::Command};

struct Fixture {
    dir: tempfile::TempDir,
    cli: PathBuf,
    index: Arc<SessionIndex>,
    standby: Arc<Standby>,
}

impl Fixture {
    fn new() -> Result<Self> {
        Self::with_script(
            r#"
const fs = require("node:fs");
const send = msg => console.log(JSON.stringify(msg));
let attempts = 0;
let turn;
process.stdin.on("end", () => fs.writeFileSync("eof", ""));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const {method, id, params} = JSON.parse(line);
  fs.appendFileSync("calls", method + "\n");
  if (method === "initialize") {
    if (fs.existsSync("fail")) return send({id,error:{code:-32000,message:"test failure"}});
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
        )
    }

    fn with_script(script: &str) -> Result<Self> {
        let dir = tempfile::tempdir()?;
        // Node runs "acp" / "agent" as a script on both Unix and Windows.
        let node = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()?;
        ensure!(node.status.success(), "Node unavailable");
        let cli = PathBuf::from(String::from_utf8(node.stdout)?.trim());
        fs::write(dir.path().join("acp"), script)?;
        fs::write(dir.path().join("agent"), script)?;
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

    fn list(&self, harness: HarnessId, ticket: Reservation) -> Result<()> {
        sync_remote_sessions(harness, &self.cli, self.cwd(), &self.index, Some(ticket))?;
        Ok(())
    }

    fn set_since_expired(&self, harness: HarnessId) {
        let mut slots = self.standby.0.lock().unwrap();
        if let Some(SlotState::Ready(idle)) = slots.get_mut(&harness).map(|s| &mut s.state) {
            idle.since -= GRACE;
        }
    }

    fn bump_stamp(&self, harness: HarnessId) {
        let mut slots = self.standby.0.lock().unwrap();
        if let Some(SlotState::Ready(idle)) = slots.get_mut(&harness).map(|s| &mut s.state) {
            idle.stamp.1 += 1;
        }
    }

    fn stop_idle(&self, harness: HarnessId) {
        let slots = self.standby.0.lock().unwrap();
        if let Some(SlotState::Ready(idle)) = slots.get(&harness).map(|s| &s.state) {
            idle.process
                .is_usable();
        }
        // Claim and drop to stop the underlying RPC cleanly for test coverage.
        drop(slots);
        if let Some(proc) = self.standby.claim(harness, self.cwd(), &self.cli, "") {
            drop(proc);
        }
    }

    fn is_empty(&self, harness: HarnessId) -> bool {
        matches!(
            self.standby.0.lock().unwrap().get(&harness).map(|s| &s.state),
            None | Some(SlotState::Empty)
        )
    }
}

#[test]
fn failed_initialize_releases_the_child_without_a_live_backend() -> Result<()> {
    let f = Fixture::new()?;
    fs::write(f.dir.path().join("fail"), "")?;
    let result = AcpBackend::spawn(
        HarnessId::OpenCode,
        &f.cli,
        f.cwd(),
        None,
        f.index.clone(),
        None,
    );
    assert!(result.is_err());
    assert!(f.dir.path().join("eof").is_file());
    Ok(())
}

#[test]
fn listing_hands_off_one_initialized_child_without_creating_a_session() -> Result<()> {
    for existing in [None, Some("saved")] {
        let f = Fixture::new()?;
        let ticket = f.standby.reserve(HarnessId::OpenCode);
        f.list(HarnessId::OpenCode, ticket)?;
        let log = f.dir.path().join("calls");
        assert_eq!(fs::read_to_string(&log)?, "initialize\nsession/list\n");
        assert!(f
            .standby
            .claim(HarnessId::OpenCode, "other", &f.cli, "")
            .is_none());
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
        assert!(f
            .standby
            .claim(HarnessId::OpenCode, f.cwd(), &f.cli, "")
            .is_none());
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
    let ticket = f.standby.reserve(HarnessId::OpenCode);
    f.list(HarnessId::OpenCode, ticket)?;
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
    while backend.state()?["isStreaming"] == true {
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
    let stale = f.standby.reserve(HarnessId::OpenCode);
    f.standby.invalidate();
    f.list(HarnessId::OpenCode, stale)?;
    assert!(f
        .standby
        .claim(HarnessId::OpenCode, f.cwd(), &f.cli, "")
        .is_none());

    let ticket = f.standby.reserve(HarnessId::OpenCode);
    f.list(HarnessId::OpenCode, ticket)?;
    f.set_since_expired(HarnessId::OpenCode);
    f.standby.reap(false);
    assert!(f.is_empty(HarnessId::OpenCode));

    let ticket = f.standby.reserve(HarnessId::OpenCode);
    f.list(HarnessId::OpenCode, ticket)?;
    f.bump_stamp(HarnessId::OpenCode);
    assert!(f
        .standby
        .claim(HarnessId::OpenCode, f.cwd(), &f.cli, "")
        .is_none());

    let ticket = f.standby.reserve(HarnessId::OpenCode);
    f.list(HarnessId::OpenCode, ticket)?;
    f.standby.reap(true);
    assert!(f
        .standby
        .claim(HarnessId::OpenCode, f.cwd(), &f.cli, "")
        .is_none());

    let ticket = f.standby.reserve(HarnessId::OpenCode);
    f.list(HarnessId::OpenCode, ticket)?;
    f.stop_idle(HarnessId::OpenCode);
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
    let ticket = f.standby.reserve(HarnessId::OpenCode);
    f.list(HarnessId::OpenCode, ticket)?;
    assert!(f
        .standby
        .claim(HarnessId::OpenCode, f.cwd(), &f.cli, "")
        .is_none());
    Ok(())
}

#[test]
fn opencode_warms_location_via_throwaway_session_and_notifies_before_warmup() -> Result<()> {
    for existing in [None, Some("saved")] {
        let f = Fixture::with_script(
            r#"
const fs = require("node:fs");
const send = msg => console.log(JSON.stringify(msg));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const {method, id, params} = JSON.parse(line);
  fs.appendFileSync("calls", method + "\n");
  if (method === "initialize") {
    return send({id, result: {
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, delete: {} } },
      _meta: { steering: { supported: true } }
    }});
  }
  if (method === "session/list") {
    return send({id, result: {sessions: [{sessionId: "saved", title: "Saved", cwd: params.cwd}]}});
  }
  if (method === "session/new") {
    const first = !fs.existsSync("warmed");
    if (first) {
      fs.writeFileSync("warmed", "");
      while (!fs.existsSync("notified")) {}
      return send({id, result: {sessionId: "warm_tmp"}});
    }
    return send({id, result: {sessionId: "fresh"}});
  }
  if (method === "session/delete") {
    send({method: "session/update", params: {
      sessionId: params.sessionId,
      update: {sessionUpdate: "available_commands_update", availableCommands: []}
    }});
    return send({id, result: {}});
  }
  if (method === "session/load") return send({id, result: {}});
});
"#,
        )?;
        let log = f.dir.path().join("calls");
        let notified_flag = f.dir.path().join("notified");
        let ticket = f.standby.reserve(HarnessId::OpenCode);
        let changed = sync_remote_sessions_with_notify(
            HarnessId::OpenCode,
            &f.cli,
            f.cwd(),
            &f.index,
            Some(ticket),
            || {
                fs::write(&notified_flag, "").unwrap();
            },
        )?;
        assert!(changed);
        assert!(notified_flag.is_file());
        let (backend, _rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            &f.cli,
            f.cwd(),
            existing,
            f.index.clone(),
            Some(&f.standby),
        )?;
        assert_eq!(backend.session_id(), existing.unwrap_or("fresh"));
        let tail = if existing.is_some() { "load" } else { "new" };
        assert_eq!(
            fs::read_to_string(&log)?,
            format!("initialize\nsession/list\nsession/new\nsession/delete\nsession/{tail}\n")
        );
        backend.stop();
    }
    Ok(())
}

#[test]
fn grok_drains_xai_notifications_and_keeps_independent_slot_from_opencode() -> Result<()> {
    let f = Fixture::with_script(
        r#"
const fs = require("node:fs");
const isGrok = process.argv.some(a => a.endsWith("agent"));
const send = msg => console.log(JSON.stringify(msg));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const {method, id} = JSON.parse(line);
  fs.appendFileSync("calls", method + "\n");
  if (method === "initialize") {
    if (isGrok) send({method: "_x.ai/settings/update", params: {}});
    return send({id, result: {
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }
    }});
  }
  if (method === "session/list") {
    if (isGrok) send({method: "_x.ai/announcements/update", params: {}});
    return send({id, result: {sessions: []}});
  }
  if (method === "session/new") return send({id, result: {sessionId: "new"}});
  if (method === "session/load") return send({id, result: {}});
});
"#,
    )?;
    let oc = f.standby.reserve(HarnessId::OpenCode);
    let gk = f.standby.reserve(HarnessId::Grok);
    f.list(HarnessId::OpenCode, oc)?;
    f.list(HarnessId::Grok, gk)?;
    assert!(f.standby.has_cwd(HarnessId::OpenCode, f.cwd()));
    assert!(f.standby.has_cwd(HarnessId::Grok, f.cwd()));

    f.standby.invalidate_harness(HarnessId::OpenCode);
    assert!(!f.standby.has_cwd(HarnessId::OpenCode, f.cwd()));
    assert!(f.standby.has_cwd(HarnessId::Grok, f.cwd()));

    let (backend, _rx) = AcpBackend::spawn(
        HarnessId::Grok,
        &f.cli,
        f.cwd(),
        None,
        f.index.clone(),
        Some(&f.standby),
    )?;
    assert_eq!(backend.session_id(), "new");
    backend.stop();
    let calls = fs::read_to_string(f.dir.path().join("calls"))?;
    assert_eq!(calls.matches("session/new").count(), 1);
    Ok(())
}

#[test]
fn foreground_claim_joins_inflight_warmup_and_falls_back_on_failure() -> Result<()> {
    let f = Fixture::with_script(
        r#"
const fs = require("node:fs");
const send = msg => console.log(JSON.stringify(msg));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const {method, id} = JSON.parse(line);
  fs.appendFileSync("calls", method + "\n");
  if (method === "initialize") {
    if (fs.existsSync("gate")) {
      while (!fs.existsSync("release")) {}
    }
    if (fs.existsSync("fail_init")) return send({id, error: {code:-32000, message:"boom"}});
    return send({id, result: {
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }
    }});
  }
  if (method === "session/list") return send({id, result: {sessions: []}});
  if (method === "session/new") return send({id, result: {sessionId: "joined"}});
});
"#,
    )?;
    fs::write(f.dir.path().join("gate"), "")?;
    let standby = f.standby.clone();
    let cli = f.cli.clone();
    let cwd = f.cwd().to_owned();
    let idx = f.index.clone();
    let ticket = standby.reserve(HarnessId::Grok);
    let worker = thread::spawn(move || {
        sync_remote_sessions(HarnessId::Grok, &cli, &cwd, &idx, Some(ticket))
    });
    let deadline = Instant::now() + Duration::from_secs(2);
    while !f.standby.has_cwd(HarnessId::Grok, f.cwd()) {
        ensure!(Instant::now() < deadline, "warmup did not enter Warming state");
        thread::sleep(Duration::from_millis(5));
    }
    let standby_claim = f.standby.clone();
    let cli_claim = f.cli.clone();
    let cwd_claim = f.cwd().to_owned();
    let idx_claim = f.index.clone();
    let opener = thread::spawn(move || {
        AcpBackend::spawn(
            HarnessId::Grok,
            &cli_claim,
            &cwd_claim,
            None,
            idx_claim,
            Some(&standby_claim),
        )
    });
    thread::sleep(Duration::from_millis(40));
    fs::write(f.dir.path().join("release"), "")?;
    worker.join().unwrap()?;
    let (backend, _rx) = opener.join().unwrap()?;
    assert_eq!(backend.session_id(), "joined");
    backend.stop();
    let calls = fs::read_to_string(f.dir.path().join("calls"))?;
    assert_eq!(calls.matches("initialize").count(), 1);
    assert_eq!(calls.matches("session/new").count(), 1);

    // Verify retain_cwd keeps matching workspace and drops mismatched workspace.
    let ticket = f.standby.reserve(HarnessId::Grok);
    f.list(HarnessId::Grok, ticket)?;
    f.standby.retain_cwd(f.cwd());
    assert!(f.standby.has_cwd(HarnessId::Grok, f.cwd()));
    f.standby.retain_cwd("/some/other/workspace");
    assert!(!f.standby.has_cwd(HarnessId::Grok, f.cwd()));
    Ok(())
}

#[test]
fn inflight_claim_returns_none_when_warmup_fails() -> Result<()> {
    let f = Fixture::new()?;
    let ticket = f.standby.reserve(HarnessId::Grok);
    let guard = ticket.begin(&f.cli, f.cwd(), "").unwrap();
    let standby = f.standby.clone();
    let cli = f.cli.clone();
    let cwd = f.cwd().to_owned();
    let claimer = thread::spawn(move || standby.claim(HarnessId::Grok, &cwd, &cli, ""));
    thread::sleep(Duration::from_millis(20));
    drop(guard);
    assert!(claimer.join().unwrap().is_none());
    Ok(())
}
