use super::*;
use std::{fs, time::Instant};

#[test]
fn mock_acp_end_to_end_turn_permission_and_config() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("mock-acp.mjs");
    fs::write(
        &script,
        r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
let pendingPromptId = null;
let configOptions = [
  { id: "model", name: "Model", category: "model", currentValue: "mock/fast", options: [{ value: "mock/fast", name: "Fast" }, { value: "mock/pro", name: "Pro" }] },
  { id: "mode", name: "Mode", category: "mode", currentValue: "build", options: [{ value: "build", name: "Build" }, { value: "plan", name: "Plan" }] }
];
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, delete: {} } } } });
  } else if (msg.method === "session/new") {
send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "ses_mock", configOptions } });
  } else if (msg.method === "session/prompt") {
pendingPromptId = msg.id;
send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_mock", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } } } });
send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_mock", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "bash", rawInput: { cmd: "echo ok" } } } });
send({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: { toolCall: { title: "Allow bash", kind: "execute", rawInput: { cmd: "echo ok" } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } });
  } else if (msg.id === 99 && msg.result) {
send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_mock", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "ok" } }] } } });
send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_mock", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done!" } } } });
send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
  } else if (msg.method === "session/set_config_option") {
configOptions = configOptions.map((o) => o.id === msg.params.configId ? { ...o, currentValue: msg.params.value } : o);
send({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
  } else if (msg.method === "session/cancel") {
if (pendingPromptId) send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "cancelled" } });
  }
});
"#,
    )?;

    let index = Arc::new(SessionIndex::load(dir.path().join("acp-sessions.json")));
    // Use Claude spawn spec (no extra CLI args) so `node mock-acp.mjs`? Spawn via wrapper script instead.
    let wrapper = dir.path().join("mock-acp.sh");
    fs::write(
        &wrapper,
        format!("#!/bin/sh\nexec node \"{}\"\n", script.display()),
    )?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755))?;
    }

    let (backend, rx) = AcpBackend::spawn(
        HarnessId::Claude,
        &wrapper,
        dir.path().to_str().unwrap(),
        None,
        index.clone(),
        None,
    )?;
    assert_eq!(backend.session_ref(), "acp://claude/ses_mock");

    let models = backend.get_models()?;
    assert_eq!(models.as_array().unwrap().len(), 2);

    backend.set_model(&json!("mock"), &json!("pro"))?;
    let state = backend.state()?;
    assert_eq!(state["model"]["id"], "pro");

    let opts = backend.set_config_option("mode", "plan")?;
    assert_eq!(opts[1]["currentValue"], "plan");

    backend.prompt(json!({"message": "run test"}))?;
    let mut saw_text = false;
    let mut saw_tool_end = false;
    let mut saw_settled = false;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline && !saw_settled {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Incoming::Dialog(req)) => {
                assert_eq!(req["method"], "permission");
                backend.reply_dialog(json!({"id": req["id"], "value": "allow"}))?;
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
    Ok(())
}

#[test]
fn untouched_fresh_acp_session_is_deleted_on_stop() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("mock-acp-del.mjs");
    let log_file = dir.path().join("deleted.txt");
    fs::write(
        &script,
        format!(
            r#"
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({{ input: process.stdin }});
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
rl.on("line", (line) => {{
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {{
send({{ jsonrpc: "2.0", id: msg.id, result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: true, sessionCapabilities: {{ list: {{}}, delete: {{}} }} }} }} }});
  }} else if (msg.method === "session/new") {{
send({{ jsonrpc: "2.0", id: msg.id, result: {{ sessionId: "ses_blank", configOptions: [] }} }});
  }} else if (msg.method === "session/delete") {{
fs.writeFileSync({}, msg.params.sessionId);
send({{ jsonrpc: "2.0", id: msg.id, result: {{}} }});
  }}
}});
"#,
            serde_json::to_string(&log_file.to_string_lossy().into_owned())?
        ),
    )?;
    let wrapper = dir.path().join("mock-acp-del.sh");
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
    let (backend, _rx) =
        AcpBackend::spawn(HarnessId::Claude, &wrapper, cwd, None, index.clone(), None)?;
    assert!(index.list(cwd).is_empty());
    backend.stop();
    assert_eq!(fs::read_to_string(&log_file)?, "ses_blank");
    assert!(index.list(cwd).is_empty());
    Ok(())
}

#[cfg(unix)]
#[test]
fn opencode_branches_use_native_ids_and_reload_only_the_edited_chat() -> Result<()> {
    use crate::{
        agent::{Agent, Agents},
        tools::Tools,
    };
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("opencode");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const fs = require("node:fs");
const assert = require("node:assert/strict");
const send = msg => console.log(JSON.stringify(msg));
const [cmd, standalone, op, ...args] = process.argv.slice(2);
const first = {type:"user", id:"msg_a", text:"first"};
const last = {type:"user", id:"msg_b", text:"again", files:[{mime:"image/png", data:"YQ=="}]};
const rows = fs.existsSync("edited") ? [first] : [first, last];
if (cmd === "api") {
  assert.equal(standalone, "--standalone");
  if (op === "GET") {
    const endpoint = (operationId, properties) => ({operationId,
      requestBody:{content:{"application/json":{schema:{properties}}}}});
    const root = "/api/session/{sessionID}/";
    return send({paths:{
      [root+"message"]:{get:endpoint("session.message.list")},
      [root+"message/{messageID}"]:{get:endpoint("session.message.get")},
      [root+"fork"]:{post:endpoint("session.fork", {before:{}})},
      [root+"revert/stage"]:{post:endpoint("session.revert.stage", {files:{}})},
      [root+"revert/commit"]:{post:endpoint("session.revert.commit")}
    }});
  }
  assert.equal(args[1], "sessionID=ses_source");
  if (op === "session.message.list") {
    assert(args.includes("order=asc") && args.includes("type=user"));
    return send({data:rows});
  }
  if (op === "session.message.get") {
    return send({data:args.includes("messageID=msg_b") ? last : {type:"assistant", id:"msg_bad", text:"no"}});
  }
  if (op === "session.fork") {
    assert.deepEqual(JSON.parse(args.at(-1)), {before:"msg_b"});
    return send({data:{id:"ses_fork"}});
  }
  if (op === "session.revert.stage") {
    assert.deepEqual(JSON.parse(args.at(-1)), {messageID:"msg_b",files:false});
    fs.writeFileSync("stage", "msg_b");
    return send({data:{messageID:"msg_b"}});
  }
  assert.equal(op,"session.revert.commit");
  return fs.renameSync("stage","edited");
}
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {method, id} = JSON.parse(line);
  if (method === "initialize") return send({id, result:{agentCapabilities:{loadSession:true}}});
  if (method === "_session/steering") return send({id,error:{code:-32601,message:"Unknown method"}});
  assert.equal(method, "session/load");
  for (const {text} of fs.existsSync("edited") ? [first] : rows) {
    for (const sessionUpdate of ["user_message_chunk", "agent_message_chunk"]) {
      send({method:"session/update", params:{sessionId:"ses_source",
        update:{sessionUpdate,content:{type:"text",text}}}});
    }
  }
  send({id,result:{}});
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let agents = Agents::new(
        Default::default(),
        Arc::new(Tools::new(dir.path().into(), cli.clone())?),
    );
    let agent = Agent::for_test(
        "key".into(),
        HarnessId::OpenCode,
        cwd.into(),
        json!({"executable":cli}),
        Some("acp://opencode/ses_source".into()),
    );
    agents
        .book
        .lock()
        .unwrap()
        .list
        .insert(agent.key(), agent.clone());
    agents.book.lock().unwrap().active = agent.key();
    let status = agents.boot(&agent)?;
    assert_eq!(status["capabilities"]["fork"], true);
    assert_eq!(status["capabilities"]["revert"], "chat-only");
    let points = agents.action("pi:get-fork-messages", &json!([]))?;
    assert_eq!(points[1], json!({"entryId":"msg_b","text":"again"}));
    let fork = agents.action("pi:fork", &json!(["msg_b"]))?;
    assert_eq!(fork["sessionPath"], "acp://opencode/ses_fork");
    assert_eq!(fork["images"][0]["mimeType"], "image/png");
    assert_eq!(agent.state()?["messageCount"], 4);
    assert!(agents.action("pi:revert", &json!(["msg_bad"])).is_err());
    assert!(!dir.path().join("stage").exists());
    let edit = agents.action("pi:revert", &json!(["msg_b"]))?;
    assert_eq!(edit["text"], "again");
    assert_eq!(edit["images"][0]["data"], "YQ==");
    assert_eq!(agent.state()?["sessionId"], "ses_source");
    assert_eq!(agents.acp_sessions.list(cwd)[0]["messageCount"], 2);
    let rows = agents.action("pi:get-messages", &json!(["key"]))?;
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["content"], "first");
    agents.shutdown();
    Ok(())
}

#[cfg(unix)]
#[test]
fn opencode_resumes_totals_and_matches_prompt_steps_in_one_read() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir()?;
    let cli = dir.path().join("opencode");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
const assert = require("node:assert/strict");
const send = msg => console.log(JSON.stringify(msg));
const [cmd, standalone, op, ...args] = process.argv.slice(2);
const sessionId = "ses_test";
if (cmd === "api") {
  assert.equal(standalone,"--standalone");
  const root = "/api/session/{sessionID}";
  if (op === "GET") return send({paths:{
    [root]:{get:{operationId:"session.get"}},
    [root+"/message"]:{get:{operationId:"session.message.list"}}
  }});
  assert.equal(args[1],"sessionID="+sessionId);
  if (op === "session.get" && require("node:fs").existsSync("prompt")) {
    require("node:fs").appendFileSync("reads","x");
    return send({data:{id:sessionId,cost:0.33,
      tokens:{input:510,output:185,reasoning:60,cache:{read:1650,write:10}}}});
  }
  if (op === "session.get") return send({data:{id:sessionId,cost:0.25,
    tokens:{input:100,output:30,reasoning:10,cache:{read:50,write:10}}}});
  assert.equal(op,"session.message.list");
  assert.deepEqual(args.slice(2), ["--param","order=desc","--param","limit=6"]);
  const t = Date.now();
  return send({data:[
    {type:"idle",time:{created:t+45000}},
    {id:"msg_final",type:"assistant",tokens:{output:60,reasoning:20},
      time:{created:t+44000,firstToken:t+44500,streamed:t+45000}},
    {id:"msg_plan",type:"assistant",tokens:{output:100,reasoning:20},
      time:{created:t,firstToken:t+3000,streamed:t+5000,completed:t+44000}},
    {type:"user",time:{created:t}}
  ]});
}
const update = (sessionUpdate, fields) =>
  send({method:"session/update",params:{sessionId,update:{sessionUpdate,...fields}}});
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {method,id} = JSON.parse(line);
  if (method === "initialize") return send({id,result:{agentCapabilities:{loadSession:true}}});
  if (method === "session/load") return send({id,result:{}});
  if (method === "_session/steering") return send({id,error:{code:-32601,message:"Unknown method"}});
  assert.equal(method,"session/prompt");
  require("node:fs").writeFileSync("prompt","sent");
  update("agent_message_chunk",{messageId:"msg_plan",content:{type:"text",text:"plan"}});
  update("tool_call",{toolCallId:"t",title:"read"});
  update("tool_call_update",{toolCallId:"t",status:"completed"});
  update("agent_message_chunk",{messageId:"msg_final",content:{type:"text",text:"done"}});
  update("usage_update",{used:1080,size:100000,cost:{amount:0.32,currency:"USD"}});
  send({id,result:{stopReason:"end_turn",usage:{
    inputTokens:400,outputTokens:160,thoughtTokens:40,cachedReadTokens:1600,totalTokens:2200
  }}});
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let index = Arc::new(SessionIndex::load(dir.path().join("sessions.json")));
    let (backend, rx) = AcpBackend::spawn(
        HarnessId::OpenCode,
        &cli,
        dir.path().to_str().unwrap(),
        Some("ses_test"),
        index,
        None,
    )?;
    let initial = loop {
        if let Ok(Incoming::Batch(batch)) = rx.recv_timeout(Duration::from_secs(4)) {
            if let Some(ev) = batch.into_iter().find(|v| v["type"] == "session_stats") {
                break ev["stats"].clone();
            }
        } else {
            anyhow::bail!("Expected initial session_stats event");
        }
    };
    assert_ne!(backend.capabilities()["directSteering"], true);
    assert!(backend.steer(json!({"message":"unsupported"})).is_err());
    assert_eq!(initial["cost"], 0.25);
    assert_eq!(initial["tokens"]["total"], 200);
    backend.prompt(json!({"message":"go"}))?;
    let mut events = Vec::new();
    while !events
        .last()
        .is_some_and(|v: &Value| v["type"] == "agent_settled")
    {
        if let Incoming::Batch(batch) = rx.recv_timeout(Duration::from_secs(4))? {
            events.extend(batch);
        }
    }
    let samples: Vec<_> = events
        .iter()
        .filter(|v| v["type"] == "response_usage")
        .collect();
    assert_eq!(samples.len(), 2);
    assert_eq!(samples[0], &json!({"type":"response_usage"}));
    assert_eq!(
        samples[1]["steps"],
        json!([
            {"back":0,"streamedOutput":60,"durationMs":500},
            {"back":1,"streamedOutput":100,"durationMs":2000}
        ])
    );
    assert_eq!(
        backend.get_messages()?["messages"][2]["usage"]["output"],
        200
    );
    let local = backend.projector.lock().unwrap().build_stats("s", "p");
    assert_eq!(local["tokens"]["total"], 2400);
    // Non-blocking get_stats triggers background reconciliation and returns immediately.
    let _ = backend.get_stats()?;
    let stats = loop {
        if let Ok(Incoming::Batch(batch)) = rx.recv_timeout(Duration::from_secs(4)) {
            if let Some(ev) = batch.into_iter().find(|v| v["type"] == "session_stats") {
                break ev["stats"].clone();
            }
        } else {
            anyhow::bail!("Expected reconciled session_stats event");
        }
    };
    assert_eq!(stats, backend.get_stats()?);
    assert_eq!(fs::read_to_string(dir.path().join("reads"))?, "x");
    assert_eq!(
        stats["tokens"],
        json!({"input":510,"output":245,"cacheRead":1650,"cacheWrite":10,"total":2415})
    );
    assert_eq!(stats["contextUsage"]["tokens"], 1080);
    assert_eq!(stats["cost"], 0.33);
    backend.stop();
    Ok(())
}

#[cfg(unix)]
#[test]
fn opencode_probes_during_session_open_and_degrades_on_failure() -> Result<()> {
    use std::os::unix::fs::symlink;

    for existing in [None, Some("ses_saved")] {
        let dir = tempfile::tempdir()?;
        let cwd = dir.path().to_str().unwrap();
        let cli = dir.path().join("opencode");
        // Use an existing executable. A concurrent fork can briefly inherit
        // the writer of a freshly created script and make exec fail with ETXTBSY.
        symlink("/bin/sh", &cli)?;
        fs::write(dir.path().join("acp"), "exec node mock.cjs acp")?;
        fs::write(dir.path().join("api"), "exec node mock.cjs api")?;
        fs::write(
            dir.path().join("mock.cjs"),
            r#"
const fs = require("node:fs");
const send = msg => console.log(JSON.stringify(msg));
// Both requests must be in flight before either can complete.
function meet(mine, other, done) {
  fs.writeFileSync(mine, "");
  const end = Date.now() + 3000;
  const timer = setInterval(() => {
    if (Date.now() > end) process.exit(1);
    if (!fs.existsSync(other)) return;
    clearInterval(timer);
    done();
  }, 5);
}
if (process.argv.includes("api")) {
  const root = "/api/session/{sessionID}/";
  return meet("probe", "opening", () => send({paths:{
    [root+"message"]:{get:{operationId:"session.message.list"}},
    [root+"message/{messageID}"]:{get:{operationId:"session.message.get"}},
    [root+"fork"]:{post:{operationId:"session.fork",requestBody:{
      content:{"application/json":{schema:{properties:{before:{}}}}}}}}
  }}));
}
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {method, id} = JSON.parse(line);
  if (method === "initialize") return send({id,result:{agentCapabilities:{loadSession:true}}});
  if (method === "_session/steering") return send({id,error:{code:-32601,message:"Unknown method"}});
  if (method === "session/new" || method === "session/load") {
    meet("opening", "probe", () => send({id,result:{sessionId:"ses_new"}}));
  }
});
"#,
        )?;
        let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
        let (backend, _rx) =
            AcpBackend::spawn(HarnessId::OpenCode, &cli, cwd, existing, index, None)?;
        assert_eq!(backend.session_id(), existing.unwrap_or("ses_new"));
        assert_eq!(backend.capabilities()["fork"], true);

        // A replacement binary invalidates cached capabilities. A failed
        // optional probe must leave the new session usable without stale actions.
        fs::remove_file(&cli)?;
        symlink("/usr/bin/false", &cli)?;
        let next = backend.switch_session(Some("ses_next"))?.unwrap();
        assert_eq!(next.capabilities["fork"], false);
        assert_eq!(backend.state()?["sessionId"], "ses_next");
        backend.stop();
    }
    Ok(())
}
