use super::*;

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
        agents
            .book
            .lock()
            .unwrap()
            .list
            .insert(agent.key(), agent.clone());
        agents.boot(&agent)?;
        Ok(agent)
    };

    let codex = boot(HarnessId::Codex, "t1")?;
    agents.book.lock().unwrap().active = codex.key();
    let switched_codex = agents.open(cwd, &json!({"sessionPath": "acp://codex/t2"}), false)?;
    assert_eq!(switched_codex["status"], "ready");
    assert_eq!(switched_codex["sessionPath"], "acp://codex/t2");
    assert_eq!(
        switched_codex["transcript"][0]["content"][0]["text"],
        "from-t2"
    );
    assert_ne!(switched_codex["sessionKey"], "codex-1");

    let oc = boot(HarnessId::OpenCode, "ses_1")?;
    agents.book.lock().unwrap().active = oc.key();
    let switched_oc = agents.open(cwd, &json!({"sessionPath": "acp://opencode/ses_2"}), false)?;
    assert_eq!(switched_oc["status"], "ready");
    assert_eq!(switched_oc["sessionPath"], "acp://opencode/ses_2");
    assert_eq!(
        switched_oc["transcript"][0]["content"][0]["text"],
        "oc-ses_2"
    );
    assert_ne!(switched_oc["sessionKey"], "opencode-1");

    // Reading the active OpenCode thread for longer than the grace period
    // must not make it expire immediately when a warm Codex child is reused.
    *oc.touched.lock().unwrap() = Instant::now() - WARM_HARNESS_GRACE;
    let back = agents.open(cwd, &json!({"sessionPath": "acp://codex/t3"}), false)?;
    assert_eq!(back["status"], "ready");
    assert!(agents.is_active(&codex));
    agents.reap();
    assert!(!oc.closed.load(SeqCst));
    let again = agents.open(cwd, &json!({"sessionPath": "acp://opencode/ses_2"}), false)?;
    assert_eq!(again["sessionKey"], switched_oc["sessionKey"]);

    agents.shutdown();
    let log = fs::read_to_string(dir.path().join("reuses"))?;
    assert_eq!(log, "co");
    Ok(())
}
