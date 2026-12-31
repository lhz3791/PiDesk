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
    method === "model/list" ? {data:["first","second"].map(model=>({id:model,model,defaultReasoningEffort:"low",supportedReasoningEfforts:[{reasoningEffort:"low"},{reasoningEffort:"high"}]}))} :
    method === "thread/resume" ? {thread,model:"first",modelProvider:"openai",reasoningEffort:"low"} : {};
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
    assert_eq!(
        agents.action("pi:get-thinking-levels", &json!([]))?,
        json!(["low", "high"])
    );
    assert_eq!(
        agents.action("pi:cycle-thinking-level", &json!([]))?,
        "high"
    );
    agents.action("pi:set-thinking-level", &json!(["low"]))?;
    assert_eq!(codex.state()?["thinkingLevel"], "low");
    assert_eq!(agents.action("pi:cycle-model", &json!([]))?["id"], "second");
    assert_eq!(agents.action("pi:cycle-model", &json!([]))?["id"], "first");
    assert_eq!(
        agents.action("pi:get-model-favorites", &json!([codex.key()]))?,
        json!([])
    );
    assert_eq!(
        agents.action(
            "pi:set-model-favorite",
            &json!([codex.key(), {"provider": "openai", "id": "second"}, true])
        )?,
        json!(["openai/second"])
    );
    assert_eq!(agents.action("pi:cycle-model", &json!([]))?["id"], "second");
    assert_eq!(agents.action("pi:cycle-model", &json!([]))?["id"], "second");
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
            assert_eq!(
                agents.action("pi:get-model-favorites", &json!([target.key()]))?,
                json!([])
            );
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

#[test]
fn codex_reopens_unloaded_thread_while_its_former_owner_is_busy() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("mock-codex-unload");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const result = method === "thread/resume" ?
    {thread: {id: params.threadId, turns: [{items: [{type: "agentMessage", text: "saved"}]}]}} : {};
  if (method === "thread/name/set") {
    console.log(JSON.stringify({method: "thread/closed", params: {threadId: "design"}}));
  }
  console.log(JSON.stringify({id, result}));
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let open = |path: &str| {
        agents.open_with(
            cwd,
            &json!({"sessionPath":path}),
            false,
            |key, harness, cwd, file| {
                Ok(Agent::for_test(
                    key,
                    harness,
                    cwd.into(),
                    json!({"executable":cli,"protocol":"codex-app-server"}),
                    file.map(str::to_owned),
                ))
            },
        )
    };
    let design = "acp://codex/design";
    let current = "acp://codex/current";
    assert_eq!(open(design)?["status"], "ready");
    let owner = agents.active().unwrap();
    assert_eq!(open(current)?["status"], "ready");
    owner.run.lock().unwrap().streaming = true;
    assert!(owner.holds_session_lock(design));
    assert_eq!(
        open(design).unwrap_err().to_string(),
        "Codex thread retained by PiDesk"
    );
    assert!(agents.is_active(&owner));

    // Trigger a delayed close for the previous thread on the same RPC stream.
    owner.backend()?.rename_remote("current")?;
    let deadline = Instant::now() + Duration::from_secs(2);
    while owner.holds_session_lock(design) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    assert!(!owner.holds_session_lock(design));
    assert!(owner.holds_session_lock(current));
    let reopened = open(design)?;
    assert_eq!(reopened["status"], "ready");
    assert_ne!(reopened["sessionKey"], owner.key());
    assert!(owner.busy());
    assert!(!owner.closed.load(SeqCst));
    assert_eq!(open(current)?["sessionKey"], owner.key());
    owner.run.lock().unwrap().streaming = false;
    agents.shutdown();
    Ok(())
}
