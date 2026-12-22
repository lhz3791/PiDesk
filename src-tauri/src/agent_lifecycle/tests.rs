use super::*;
use crate::{harness::HarnessId, tools::Tools};

fn registry() -> Result<(tempfile::TempDir, Arc<Agents>)> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("fixture.cjs");
    std::fs::write(&script, "")?;
    let agents = Agents::new(
        Default::default(),
        Arc::new(Tools::new(dir.path().into(), script)?),
    );
    Ok((dir, agents))
}

fn register(agents: &Agents, key: &str, harness: HarnessId, cwd: &str, age: u64) -> Arc<Agent> {
    let a = Agent::for_test(key.into(), harness, cwd.into(), Value::Null, None);
    a.ready.store(true, SeqCst);
    *a.touched.lock().unwrap() = Instant::now() - Duration::from_secs(age);
    agents
        .book
        .lock()
        .unwrap()
        .list
        .insert(key.into(), a.clone());
    a
}

#[test]
fn retention_keeps_recent_idle_per_harness_and_one_other_workspace() -> Result<()> {
    let (_dir, agents) = registry()?;
    register(&agents, "active", HarnessId::Pi, "/w", 300);
    agents.book.lock().unwrap().active = "active".into();
    let older_codex = register(&agents, "older", HarnessId::Codex, "/w", 60);
    let same_pi = register(&agents, "same", HarnessId::Pi, "/w", 40);
    let codex = register(&agents, "recent", HarnessId::Codex, "/w", 25);
    let oc = register(&agents, "oc", HarnessId::OpenCode, "/w", 20);
    let other = register(&agents, "other", HarnessId::OpenCode, "/other", 35);
    agents.reap();
    // older_codex is evicted (>30s and superseded by newer codex); same_pi, codex, oc, and other stay warm.
    assert!(older_codex.closed.load(SeqCst));
    assert!(!same_pi.closed.load(SeqCst));
    assert!(!codex.closed.load(SeqCst));
    assert!(!oc.closed.load(SeqCst));
    assert!(!other.closed.load(SeqCst));

    *oc.touched.lock().unwrap() = Instant::now() - WARM_HARNESS_GRACE;
    agents.reap();
    assert!(oc.closed.load(SeqCst));
    assert!(!codex.closed.load(SeqCst));
    Ok(())
}

#[test]
fn warm_session_yields_to_process_pressure_without_retiring_busy_or_pinned_agents() -> Result<()> {
    let (_dir, agents) = registry()?;
    register(&agents, "active", HarnessId::Pi, "/w", 60);
    agents.book.lock().unwrap().active = "active".into();
    let warm = register(&agents, "warm", HarnessId::Codex, "/w", 45);
    let busy = register(&agents, "busy", HarnessId::OpenCode, "/w", 180);
    busy.run.lock().unwrap().streaming = true;
    register(&agents, "pinned", HarnessId::Pi, "/w", 180);
    agents.retain(&json!(["pinned"]));
    register(&agents, "n1", HarnessId::Pi, "/w", 0);
    register(&agents, "n2", HarnessId::Pi, "/w", 0);
    register(&agents, "n3", HarnessId::Pi, "/w", 0);
    agents.reap();
    assert!(warm.closed.load(SeqCst));
    assert_eq!(agents.all().len(), 6);
    Ok(())
}

#[cfg(unix)]
#[test]
fn switching_back_after_a_pause_keeps_backend_and_session_key() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("mock-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
require("node:fs").appendFileSync("boots", "x");
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method} = JSON.parse(line);
  if (!id) return;
  const thread = {id: "old", turns: [{items: [{type: "agentMessage", text: "answer"}]}]};
  const result = method === "initialize" ? {agentCapabilities: {loadSession: true}} :
    method === "thread/resume" ? {thread} : {};
  console.log(JSON.stringify({jsonrpc: "2.0", id, result}));
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let boot = |id: HarnessId| -> Result<Arc<Agent>> {
        let agent = Agent::for_test(
            id.as_str().into(),
            id,
            cwd.into(),
            json!({"executable":cli,"protocol":id.protocol().as_str()}),
            Some(format!("acp://{}/old", id.as_str())),
        );
        agents
            .book
            .lock()
            .unwrap()
            .list
            .insert(agent.key(), agent.clone());
        agents.boot(&agent)?;
        Ok(agent)
    };
    let codex = boot(HarnessId::Codex)?;
    let opencode = boot(HarnessId::OpenCode)?;
    agents.book.lock().unwrap().active = codex.key();
    for target in [&opencode, &codex, &opencode] {
        *target.touched.lock().unwrap() = Instant::now() - Duration::from_secs(45);
        agents.reap();
        assert!(!target.closed.load(SeqCst));
        let reply = agents.open(cwd, &json!({"sessionPath":target.file()}), false)?;
        assert_eq!(reply["status"], "ready");
        assert_eq!(reply["sessionKey"], target.key());
        assert_eq!(reply["state"]["sessionFile"], target.file().unwrap());
        assert!(reply.get("transcript").is_none());
        assert!(agents.is_active(target));
        let rows = agents.action("pi:get-messages", &json!([target.key()]))?;
        if target.harness == HarnessId::OpenCode {
            assert_eq!(rows, json!([]));
            let stale = agents.action("pi:get-messages", &json!([codex.key()]));
            assert_eq!(stale.unwrap_err().to_string(), "Session changed");
        } else {
            assert_eq!(rows[0]["content"][0]["text"], "answer");
        }
    }
    agents.shutdown();
    assert_eq!(fs::read_to_string(dir.path().join("boots"))?, "xx");
    Ok(())
}

#[cfg(unix)]
#[test]
fn codex_and_opencode_reuse_one_child_across_session_switches() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("mock-reuse-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("api")) process.exit(1);
const tag = process.argv.includes("app-server") ? "c" : "o";
fs.appendFileSync("reuses", tag);
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  let result = {};
  if (method === "initialize") {
    result = {agentCapabilities: {loadSession: true}};
  } else if (method === "thread/resume") {
    result = {thread: {id: params.threadId, turns: [{items: [{type: "agentMessage", text: "from-" + params.threadId}]}]}};
  } else if (method === "session/load") {
    console.log(JSON.stringify({jsonrpc: "2.0", method: "session/update", params: {sessionId: params.sessionId, update: {sessionUpdate: "agent_message_chunk", messageId: "m1", content: {type: "text", text: "oc-" + params.sessionId}}}}));
  }
  console.log(JSON.stringify({jsonrpc: "2.0", id, result}));
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let boot = |id: HarnessId, native: &str| -> Result<Arc<Agent>> {
        let agent = Agent::for_test(
            format!("{}-1", id.as_str()),
            id,
            cwd.into(),
            json!({"executable": cli, "protocol": id.protocol().as_str()}),
            Some(format!("acp://{}/{native}", id.as_str())),
        );
        agents.book.lock().unwrap().list.insert(agent.key(), agent.clone());
        agents.boot(&agent)?;
        Ok(agent)
    };

    let codex = boot(HarnessId::Codex, "t1")?;
    agents.book.lock().unwrap().active = codex.key();
    let switched_codex = agents.open(cwd, &json!({"sessionPath": "acp://codex/t2"}), false)?;
    assert_eq!(switched_codex["status"], "ready");
    assert_eq!(switched_codex["sessionPath"], "acp://codex/t2");
    assert_eq!(switched_codex["transcript"][0]["content"][0]["text"], "from-t2");
    assert_ne!(switched_codex["sessionKey"], "codex-1");

    let oc = boot(HarnessId::OpenCode, "ses_1")?;
    agents.book.lock().unwrap().active = oc.key();
    let switched_oc = agents.open(cwd, &json!({"sessionPath": "acp://opencode/ses_2"}), false)?;
    assert_eq!(switched_oc["status"], "ready");
    assert_eq!(switched_oc["sessionPath"], "acp://opencode/ses_2");
    assert_eq!(switched_oc["transcript"][0]["content"][0]["text"], "oc-ses_2");
    assert_ne!(switched_oc["sessionKey"], "opencode-1");

    agents.shutdown();
    let log = fs::read_to_string(dir.path().join("reuses"))?;
    assert_eq!(log, "co");
    Ok(())
}

#[cfg(unix)]
#[test]
fn superseded_open_cleans_up_child_without_hijacking_active() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("slow-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const delay = method === "thread/resume" && params.threadId === "slow" ? 250 : 0;
  setTimeout(() => {
    const result = method === "initialize" ? {agentCapabilities: {}} :
      method === "thread/resume" ? {thread: {id: params.threadId, turns: []}} : {};
    console.log(JSON.stringify({jsonrpc: "2.0", id, result}));
  }, delay);
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let a = Agent::for_test(
        "winner".into(),
        HarnessId::Codex,
        cwd.into(),
        json!({"executable": cli, "protocol": "codex-app-server"}),
        Some("acp://codex/slow".into()),
    );
    let seq_at_start = agents.open_seq.fetch_add(1, SeqCst) + 1;
    // Simulate a newer open superseding this one before Phase 3 commits.
    let newer = register(&agents, "newer", HarnessId::Codex, cwd, 0);
    agents.book.lock().unwrap().active = newer.key();
    agents.open_seq.fetch_add(1, SeqCst);
    let res = agents.open_existing(
        a.clone(),
        None,
        crate::agent_open::OpenTarget {
            cwd,
            file: Some("acp://codex/slow"),
            defer: false,
            background: false,
            seq: Some(seq_at_start),
        },
    );
    assert_eq!(res.unwrap_err().to_string(), "Session switch superseded");
    assert_eq!(agents.active().unwrap().key(), "newer");
    agents.shutdown();
    Ok(())
}
