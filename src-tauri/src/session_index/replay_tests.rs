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

#[test]
fn failed_codex_switch_never_deletes_the_resume_target() -> Result<()> {
    check_failed_switch(HarnessId::Codex, "saved")
}

#[test]
fn failed_acp_switch_never_deletes_the_load_target() -> Result<()> {
    check_failed_switch(HarnessId::Claude, "saved")
}

#[test]
fn failed_history_page_preserves_the_saved_index_and_thread() -> Result<()> {
    check_failed_switch(HarnessId::Codex, "partial")
}

fn check_failed_switch(harness: HarnessId, target: &str) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("mock-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const fs = require("node:fs");
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const reply = result => console.log(JSON.stringify({id, result}));
  if (method === "initialize")
    return reply({agentCapabilities:{loadSession:true,sessionCapabilities:{delete:{}}}});
  if (method === "thread/start") return reply({thread:{id:"blank"}});
  if (method === "session/new") return reply({sessionId:"blank"});
  if (method === "thread/resume" && params.threadId === "partial")
    return reply({thread:{id:"partial",historyMode:"paginated"}});
  if (method === "thread/turns/list" && !params.cursor)
    return reply({data:[{id:"turn",items:[{type:"agentMessage",text:"partial"}]}],nextCursor:"next"});
  if (["thread/resume","thread/turns/list","session/load"].includes(method))
    return console.log(JSON.stringify({id,error:{code:-32000,message:"history unavailable"}}));
  if (method.endsWith("/delete"))
    fs.appendFileSync("deleted", (params.threadId ?? params.sessionId) + "\n");
  reply({});
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let file = dir.path().join("index.json");
    let index = Arc::new(SessionIndex::load(file.clone()));
    index.merge_remote(
        harness,
        cwd,
        &[json!({"sessionId":target,"firstMessage":"keep"})],
    );
    let before = index.list(cwd);
    assert_eq!(before.len(), 1);
    let backend: Box<dyn SessionBackend> = if harness == HarnessId::Codex {
        Box::new(codex_backend::CodexBackend::spawn(&cli, cwd, None, index.clone())?.0)
    } else {
        Box::new(acp_backend::AcpBackend::spawn(harness, &cli, cwd, None, index.clone(), None)?.0)
    };
    let Err(err) = backend.switch_session(Some(target)) else {
        panic!("expected a failed in-place switch");
    };
    assert_eq!(err.to_string(), "history unavailable");
    backend.stop();
    backend.stop();
    assert_eq!(fs::read_to_string(dir.path().join("deleted"))?, "blank\n");
    assert_eq!(SessionIndex::load(file).list(cwd), before);
    Ok(())
}
