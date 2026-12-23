use super::*;
use crate::{acp_backend, backend::SessionBackend, codex_backend, rpc::Incoming};
use std::{os::unix::fs::PermissionsExt, sync::Arc};

#[test]
fn codex_resume_preserves_order_until_prompt() -> Result<()> {
    check_resume(HarnessId::Codex)
}

#[test]
fn opencode_load_preserves_order_until_prompt() -> Result<()> {
    check_resume(HarnessId::OpenCode)
}

fn check_resume(harness: HarnessId) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("mock-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const send = msg => console.log(JSON.stringify({jsonrpc: "2.0", ...msg}));
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const reply = result => send({id, result});
  const content = {type: "text", text: "old prompt"};
  if (method === "initialize") {
    return reply({agentCapabilities: {loadSession: true, sessionCapabilities: {list: {}}}});
  }
  if (method === "thread/list") return reply({data: [{id: "old", name: "Old"}]});
  if (method === "session/list") return reply({sessions: [{sessionId: "old", title: "Old"}]});
  if (method === "turn/start") {
    const turn = {id: "t", status: "completed"};
    reply({turn});
    return send({method: "turn/completed", params: {threadId: params.threadId, turn}});
  }
  if (method === "thread/resume") {
    const items = [{type: "userMessage", content: [content]}, {type: "agentMessage", text: "reply"}];
    return reply({thread: {id: params.threadId, turns: [{items}]}});
  }
  if (method === "session/load") {
    const update = (sessionUpdate, content) => send({method: "session/update",
      params: {sessionId: params.sessionId, update: {sessionUpdate, content}}});
    update("user_message_chunk", content);
    update("agent_message_chunk", {type: "text", text: "reply"});
  }
  reply({});
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;

    let file = dir.path().join("index.json");
    let index = Arc::new(SessionIndex::load(file.clone()));
    let old = "2020-01-01T00:00:00Z";
    index.merge_remote(
        harness,
        cwd,
        &[
            json!({"sessionId":"old", "title":"Old", "updatedAt":old}),
            json!({"sessionId":"new", "title":"New", "updatedAt":"2021-01-01T00:00:00Z"}),
        ],
    );
    let (backend, rx): (Box<dyn SessionBackend>, _) = match harness {
        HarnessId::Codex => {
            let (backend, rx) =
                codex_backend::CodexBackend::spawn(&cli, cwd, Some("old"), index.clone())?;
            (Box::new(backend), rx)
        }
        _ => {
            let (backend, rx) = acp_backend::AcpBackend::spawn(
                harness,
                &cli,
                cwd,
                Some("old"),
                index.clone(),
                None,
            )?;
            (Box::new(backend), rx)
        }
    };
    let rows = SessionIndex::load(file).list(cwd);
    assert_eq!(rows[0]["id"], "new");
    assert_eq!(rows[1]["modified"], old);
    assert_eq!(rows[1]["messageCount"], 2);
    assert_eq!(rows[1]["firstMessage"], "old prompt");

    // A subsequent list without updatedAt must not substitute the refresh time.
    let changed = match harness {
        HarnessId::Codex => codex_backend::sync_remote_sessions(&cli, cwd, &index)?,
        _ => acp_backend::sync_remote_sessions(harness, &cli, cwd, &index, None)?,
    };
    assert!(!changed);
    assert_eq!(index.list(cwd), rows);

    backend.prompt(json!({"message":"next"}))?;
    assert_eq!(index.list(cwd)[0]["id"], "old");
    loop {
        if let Incoming::Batch(events) = rx.recv_timeout(Duration::from_secs(3))? {
            if events.iter().any(|event| event["type"] == "agent_settled") {
                break;
            }
        }
    }
    assert_eq!(index.list(cwd)[0]["id"], "old");
    backend.stop();
    Ok(())
}
