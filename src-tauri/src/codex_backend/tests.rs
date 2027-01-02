#[cfg(unix)]
mod compaction;

use super::*;
use std::fs;

#[cfg(unix)]
#[test]
fn failed_resume_closes_the_child_and_preserves_the_saved_session() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("codex");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const fs = require("node:fs");
const input = require("node:readline").createInterface({input: process.stdin});
input.on("close", () => fs.writeFileSync("closed", "yes"));
input.on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const reply = method === "thread/resume" ?
    {error: {code: -32600, message: "no rollout found for thread id " + params.threadId}} :
    {result: {thread: {id: "other"}}};
  console.log(JSON.stringify({id, ...reply}));
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    index.merge_remote(
        HarnessId::Codex,
        cwd,
        &[json!({"sessionId": "saved", "firstMessage": "hello"})],
    );
    let rows = index.list(cwd);
    let result = CodexBackend::spawn(&cli, cwd, Some("saved"), index.clone());
    let Err(error) = result else {
        panic!("A failed history open must not silently start a different thread");
    };
    assert_eq!(error.to_string(), "no rollout found for thread id saved");
    assert!(dir.path().join("closed").exists());
    assert_eq!(index.list(cwd), rows);
    Ok(())
}

#[test]
fn mock_codex_end_to_end_turn_approval_resume_and_sync() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("mock-codex.mjs");
    fs::write(
        &script,
        r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const cwd = process.cwd();
let activeTurn = null;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { codexHome: cwd } });
  } else if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [
      { id: "gpt-test", model: "gpt-test", displayName: "GPT Test", serviceTiers: [{ id: "priority" }], defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] }
    ] } });
  } else if (msg.method === "accountSession/list") {
    send({ id: msg.id, result: {} });
  } else if (msg.method === "account/read") {
    send({ id: msg.id, result: { requiresOpenaiAuth: true, account: { type: "apiKey" } } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "thr_1", cwd, preview: "" }, model: "gpt-test", modelProvider: "openai", reasoningEffort: "high", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } } });
  } else if (msg.method === "thread/resume") {
    send({ id: msg.id, result: { thread: { id: msg.params.threadId, cwd, name: "Saved", turns: [
      { status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "old" }] }, { type: "agentMessage", text: "reply" }] }
    ] }, model: "gpt-test", modelProvider: "openai", reasoningEffort: "high" } });
  } else if (msg.method === "thread/list") {
    send({ id: msg.id, result: { data: [{ id: "thr_sync", cwd, name: "Synced", preview: "hello", updatedAt: 1797909993 }] } });
  } else if (msg.method === "turn/start") {
    if (msg.params.serviceTier !== "priority" || msg.params.effort !== "low") throw Error("Wrong turn settings");
    activeTurn = "turn_1";
    send({ id: msg.id, result: { turn: { id: activeTurn, status: "inProgress" } } });
    send({ method: "turn/started", params: { threadId: "thr_1", turn: { id: activeTurn } } });
    send({ method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "thinking" } });
    send({ method: "item/started", params: { item: { type: "commandExecution", id: "c1", command: "echo ok", cwd } } });
    send({ id: 77, method: "item/commandExecution/requestApproval", params: { itemId: "c1", threadId: "thr_1", turnId: activeTurn, command: "echo ok", reason: "Run" } });
  } else if (msg.id === 77 && msg.result) {
    send({ method: "item/completed", params: { item: { type: "commandExecution", id: "c1", command: "echo ok", status: "completed", exitCode: 0, aggregatedOutput: "ok" } } });
    send({ method: "item/agentMessage/delta", params: { itemId: "m1", delta: "done!" } });
    send({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: activeTurn, status: "completed" } } });
  } else if (msg.method === "thread/name/set") {
    send({ id: msg.id, result: {} });
  }
});
"#,
    )?;
    let wrapper = dir.path().join("codex");
    fs::write(
        &wrapper,
        format!("#!/bin/sh\nexec node \"{}\"\n", script.display()),
    )?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755))?;
    }

    let index = Arc::new(SessionIndex::load(dir.path().join("acp-sessions.json")));
    let cwd = dir.path().to_str().unwrap();
    assert!(sync_remote_sessions(&wrapper, cwd, &index)?);
    assert_eq!(index.list(cwd)[0]["name"], "Synced");
    assert_eq!(index.list(cwd)[0]["firstMessage"], "hello");

    let (backend, rx) = CodexBackend::spawn(&wrapper, cwd, None, index.clone())?;
    assert_eq!(backend.session_ref(), "acp://codex/thr_1");
    assert_eq!(backend.get_models()?.as_array().unwrap().len(), 1);
    backend.set_config_option("effort", "low")?;
    backend.set_config_option("fastMode", "on")?;
    backend.prompt(json!({"message": "run"}))?;

    let mut saw_text = false;
    let mut saw_tool_end = false;
    let mut saw_settled = false;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline && !saw_settled {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Incoming::Dialog(req)) => {
                assert_eq!(req["method"], "permission");
                backend.reply_dialog(json!({"id": req["id"], "value": "accept"}))?;
            }
            Ok(Incoming::Batch(events)) => {
                for ev in events {
                    if ev["type"] == "message_update"
                        && ev["assistantMessageEvent"]["type"] == "text_delta"
                    {
                        saw_text = true;
                    }
                    if ev["type"] == "tool_execution_end" {
                        saw_tool_end = true;
                    }
                    if ev["type"] == "agent_settled" {
                        saw_settled = true;
                    }
                }
            }
            Ok(Incoming::Closed) => break,
            _ => {}
        }
    }
    assert!(saw_text && saw_tool_end && saw_settled);
    assert_eq!(
        backend.get_messages()?["messages"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    backend.stop();

    let (resumed, _) = CodexBackend::spawn(&wrapper, cwd, Some("thr_old"), index)?;
    assert_eq!(
        resumed.get_messages()?["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    resumed.stop();
    Ok(())
}

#[cfg(unix)]
#[test]
fn steers_the_running_codex_turn_through_desktop_actions() -> Result<()> {
    use crate::{
        agent::{Agent, Agents},
        service::Events,
        tools::Tools,
    };
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir()?;
    let cli = dir.path().join("codex");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const send = obj => console.log(JSON.stringify(obj));
const threadId = "thread-A";
const turn = { id: "turn-A" };
const notify = (method, params) => send({method, params: {threadId, ...params}});
const user = content => {
  const item = {type: "userMessage", content};
  notify("item/started", {item});
  notify("item/completed", {item});
};
let started;
let count = 0;
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {method, params, id} = JSON.parse(line);
  if (!id) return;
  const fail = message => send({id, error: {code: -32602, message}});
  if (method === "thread/start") return send({id, result: {thread: {id: threadId}}});
  if (method === "turn/start") {
    if (started) return fail("extra turn");
    started = id;
    // The turn is available via notification before the start RPC returns.
    send({method: "turn/started", params: {threadId: "other", turn: {id: "wrong"}}});
    notify("turn/started", {turn});
    user(params.input);
    notify("item/agentMessage/delta", {itemId: "a1", delta: "before"});
    return;
  }
  if (method !== "turn/steer") return send({id, result: {}});
  if (params.threadId !== threadId || params.expectedTurnId !== turn.id) return fail("wrong turn");
  if (params.input[0].text === "reject") return fail("steer rejected");
  if (params.input[0].text !== "again" || params.input[1]?.url !== "data:image/png;base64,YQ==")
    return fail("wrong input");
  if (++count === 1) send({id: started, result: {turn}});
  send({id, result: {turnId: turn.id}});
  user(params.input);
  if (count === 2) {
    notify("item/agentMessage/delta", {itemId: "a2", delta: "after"});
    notify("turn/completed", {turn: {...turn, status: "completed"}});
  }
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let agents = Agents::new(
        Events::default(),
        Arc::new(Tools::new(dir.path().into(), cli.clone())?),
    );
    let agent = Agent::for_test(
        "cx".into(),
        HarnessId::Codex,
        dir.path().to_str().unwrap().into(),
        json!({"executable":cli,"protocol":"codex-app-server"}),
        None,
    );
    {
        let mut book = agents.book.lock().unwrap();
        book.active = agent.key();
        book.list.insert(agent.key(), agent.clone());
    }
    assert_eq!(agents.boot(&agent)?["capabilities"]["directSteering"], true);
    agents.action("pi:prompt", &json!([{"message": "again"}]))?;
    let rejected = agents.action("pi:steer", &json!(["reject"])).unwrap_err();
    assert!(rejected.to_string().contains("steer rejected"));
    let image = json!({"type":"image", "mimeType":"image/png", "data":"YQ=="});
    for _ in 0..2 {
        assert_eq!(agent.state()?["isStreaming"], true);
        assert_eq!(
            agents.action("pi:steer", &json!(["again", [image]]))?,
            "steered"
        );
        assert!(!agent.run.lock().unwrap().submitting);
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while agent.state()?["isStreaming"] == true {
        ensure!(Instant::now() < deadline, "turn failed to settle");
        thread::sleep(Duration::from_millis(5));
    }
    assert!(agents.action("pi:steer", &json!(["too late"])).is_err());
    let messages = agent.backend()?.get_messages()?;
    let rows = messages["messages"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[0]["content"], "again");
    assert_eq!(rows[1]["content"][0]["text"], "before");
    for row in &rows[2..4] {
        assert_eq!(row["role"], "user");
        assert_eq!(row["content"][0]["text"], "again");
        assert_eq!(row["content"][1], image);
    }
    assert_eq!(rows[4]["content"][0]["text"], "after");
    agents.shutdown();
    Ok(())
}

#[test]
fn resume_and_catalog_overlap_even_when_turns_need_a_separate_read() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("overlap.cjs");
    fs::write(
        &script,
        r#"
const pending = {};
const send = (id, result) => console.log(JSON.stringify({id, result}));
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {method, id} = JSON.parse(line);
  pending[method] = id;
  if (method === "thread/read") {
    send(id, {thread: {turns: [{items: [{type: "agentMessage", text: "restored"}]}]}});
  } else if (pending["model/list"] && pending["thread/resume"]) {
    send(pending["thread/resume"], {thread: {id: "saved"}, model: "test", serviceTier: "fast"});
    send(pending["model/list"], {data: [{id: "test", model: "test", additionalSpeedTiers: ["fast"], defaultReasoningEffort: "high"}]});
  }
});
"#,
    )?;
    let (rpc, _rx) = AcpRpc::spawn(Path::new("node"), &["overlap.cjs"], dir.path())?;
    let p = Mutex::new(CodexProjector::new());
    assert_eq!(
        threads::open(&rpc, &p, dir.path().to_str().unwrap(), Some("saved"), true)?,
        "saved"
    );
    rpc.stop();
    let p = p.lock().unwrap();
    assert_eq!(p.current_thinking_level(), "high");
    assert!(p
        .build_config_options()
        .as_array()
        .unwrap()
        .iter()
        .any(|o| o["id"] == "fastMode" && o["currentValue"] == "on"));
    assert_eq!(p.message_count(), 1);
    Ok(())
}

#[cfg(unix)]
#[test]
fn codex_branches_bind_duplicate_prompts_to_their_turn_and_preserve_the_source() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("codex");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
if (process.argv.includes("generate-json-schema")) {
  const dir = path.join(process.argv.at(-1), "v2");
  fs.mkdirSync(dir);
  for (const name of ["ThreadForkParams", "ThreadRevertParams"])
    fs.writeFileSync(path.join(dir, name+".json"), JSON.stringify({properties:{beforeTurnId:{type:"string"}}}));
  return;
}
const user = {type:"userMessage", content:[{type:"text",text:"again"}]};
const answer = {type:"agentMessage", text:"ok"};
const steer = {...user, id:"steer"};
const image = {type:"image", url:"data:image/png;base64,YQ=="};
const turns = [
  {id:"first",items:[user,answer]},
  {id:"second",items:[{...user,content:[...user.content,image]},answer,steer,answer]}
];
let opened;
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id,method,params} = JSON.parse(line);
  if (!id) return;
  const reply = result => console.log(JSON.stringify({id,result}));
  if (method === "thread/resume") {
    opened = params.threadId;
    return reply({thread:{id:opened,historyMode:opened==="legacy"?"legacy":"paginated", turns}});
  }
  if (method === "thread/fork") {
    assert(!opened, "source must not keep the fork's writer lock");
    assert.equal(params.threadId,"original");
    assert.equal(params.beforeTurnId,"second");
    return reply({thread:{id:"branch"}});
  }
  if (method === "thread/revert") {
    assert.equal(opened,"original");
    assert.deepEqual(params,{threadId:opened,beforeTurnId:"second"});
    return reply({thread:{id:opened,turns:[]}});
  }
  reply({});
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    let open = |id: &str| CodexBackend::spawn(&cli, cwd, Some(id), index.clone());
    let (source, _rx) = open("original")?;
    let points = source.fork_messages()?;
    assert_eq!(points.as_array().unwrap().len(), 2);
    let entry = points[1]["entryId"].as_str().unwrap();
    assert_ne!(points[0]["entryId"], entry);
    assert!(source.get_messages()?["messages"][4]["entryId"].is_null());
    let fork = source.fork(entry)?;
    assert_eq!(fork["sessionPath"], "acp://codex/branch");
    assert_eq!(fork["images"][0]["data"], "YQ==");
    assert_eq!(source.state()?["messageCount"], 6);
    let draft = source.revert(entry)?;
    assert_eq!(draft["text"], "again");
    assert_eq!(draft["images"], fork["images"]);
    assert_eq!(source.state()?["messageCount"], 2);
    assert_eq!(index.list(cwd)[0]["messageCount"], 2);
    assert!(source.revert(entry).is_err());
    source.stop();

    let (legacy, _rx) = open("legacy")?;
    assert_eq!(legacy.capabilities()["fork"], true);
    assert_eq!(legacy.capabilities()["revert"], false);
    let points = legacy.fork_messages()?;
    assert!(legacy
        .revert(points[0]["entryId"].as_str().unwrap())
        .is_err());
    legacy.stop();
    Ok(())
}

#[cfg(unix)]
#[test]
fn checks_login_before_sending_but_keeps_history_readable() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("codex");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const fs = require("node:fs");
const mode = fs.readFileSync("mode", "utf8");
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (id == null) return;
  let result = {};
  if (method === "thread/start" || method === "thread/resume") {
    const turns = params.threadId ?
      [{status:"completed",items:[{type:"agentMessage",text:"saved reply"}]}] : [];
    result = {thread:{id:params.threadId || "blank",turns}, model:"test",
      modelProvider:mode === "custom" ? "custom" : "openai"};
  } else if (method === "accountSession/list") {
    require("node:assert/strict").equal(params.refreshWorkspaceMetadata, false);
    fs.appendFileSync("local", mode + "\n");
    if (mode === "unsupported")
      return console.log(JSON.stringify({id,error:{code:-32601,message:"Unknown method"}}));
    if (mode === "active" || mode === "signed-in")
      result = {activeSessionId:"a",sessions:[{sessionId:mode === "active" ? "a" : "b",isActive:true}]};
  } else if (method === "account/read") {
    fs.appendFileSync("checks", mode + ":" + params.refreshToken + "\n");
    if (mode === "unsupported")
      return console.log(JSON.stringify({id,error:{code:-32601,message:"Unknown method"}}));
    result = {requiresOpenaiAuth:mode !== "optional",account:null};
    if (mode === "partial") delete result.account;
    if (mode === "signed-in") result.account = {type:"apiKey"};
  } else if (method === "thread/delete") {
    fs.appendFileSync("deleted", params.threadId + "\n");
  } else if (method === "turn/start") {
    fs.writeFileSync("sent", "yes");
  }
  console.log(JSON.stringify({id,result}));
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    let spawn = |mode, id| {
        fs::write(dir.path().join("mode"), mode)?;
        CodexBackend::spawn(&cli, cwd, id, index.clone())
    };
    let Err(err) = spawn("missing", None) else {
        panic!("a signed-out OpenAI session should go to setup");
    };
    assert_eq!(err.to_string(), threads::AUTH_REQUIRED);
    let (reader, _events) = spawn("missing", Some("saved"))?;
    assert_eq!(reader.state()?["loginRequired"], true);
    assert_eq!(reader.state()?["messageCount"], 1);
    assert!(reader.prompt(json!({"message": "draft"})).is_err());
    assert_eq!(reader.state()?["messageCount"], 1);
    assert!(reader.switch_session(None)?.is_none());
    reader.stop();
    assert!(!dir.path().join("sent").exists());
    assert_eq!(fs::read_to_string(dir.path().join("deleted"))?, "blank\n");

    for mode in ["custom", "active", "signed-in", "optional", "partial", "unsupported"] {
        let (backend, _events) = spawn(mode, None)?;
        assert!(backend.state()?.get("loginRequired").is_none(), "{mode}");
        backend.stop();
    }
    assert_eq!(
        fs::read_to_string(dir.path().join("local"))?,
        "missing\nmissing\nactive\nsigned-in\noptional\npartial\nunsupported\n"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("checks"))?,
        "missing:false\nmissing:false\nsigned-in:false\noptional:false\npartial:false\nunsupported:false\n"
    );
    Ok(())
}
