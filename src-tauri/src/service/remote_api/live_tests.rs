use super::*;
use crate::{agent::Agent, harness::HarnessId};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    sync::{mpsc, Arc},
    time::Duration,
};

// Hold a turn longer than a history page open until both views have joined.
const CLI: &str = r#"#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('api')) process.exit(1);
const send = value => console.log(JSON.stringify(value));
const notify = (method,params) => send({jsonrpc:'2.0',method,params});
const finish = done => {
  const timer = setInterval(() => {
    if (!fs.existsSync('finish')) return;
    clearInterval(timer);
    done();
  }, 10);
};
const calls = Array.from({length: 82}, (_,i) => 'call-'+i);
const messages = [];
let running = false;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id,type,method,params} = JSON.parse(line);
  if (type) {
    if (type === 'prompt') {
      running = true;
      send({type:'agent_start'});
      messages.push({role:'user',content:'question'});
      send({type:'message_end',message:messages[0]});
      for (const id of calls) {
        const step = {role:'assistant',content:[{type:'thinking',thinking:id},{type:'toolCall',id,name:'bash',arguments:{}}]};
        const result = {role:'toolResult',toolCallId:id,toolName:'bash',content:[]};
        messages.push(step, result);
        send({type:'message_end',message:step});
        send({type:'message_end',message:result});
      }
      send({type:'message_start',message:{role:'assistant'}});
      send({type:'message_update',assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:'partial'}});
      finish(() => {
        running = false;
        messages.push({role:'assistant',content:[{type:'text',text:'partial'}]});
        send({type:'message_end',message:messages.at(-1)});
        send({type:'agent_settled'});
      });
    }
    const data = type === 'get_messages' ? {messages} : {isStreaming:running,messageCount:messages.length};
    return send({id,type:'response',success:true,data});
  }
  if (!id) return;
  const reply = result => send({jsonrpc:'2.0',id,result});
  if (method === 'initialize') return reply({agentCapabilities:{loadSession:true}});
  if (method === 'thread/start') return reply({thread:{id:'fresh',turns:[]}});
  if (method === 'session/new') return reply({sessionId:'fresh'});
  if (method === 'thread/resume') return reply({thread:{id:params.threadId,turns:[]}});
  if (method === 'turn/start') {
    const turn = {id:'t',status:'inProgress'};
    reply({turn});
    notify('turn/started',{threadId:params.threadId,turn});
    for (const id of calls) {
      notify('item/reasoning/textDelta',{itemId:'think-'+id,delta:id});
      notify('item/completed',{item:{type:'commandExecution',id,command:'true',exitCode:0}});
    }
    notify('item/agentMessage/delta',{itemId:'m',delta:'partial'});
    return finish(() => notify('turn/completed',{threadId:params.threadId,turn:{...turn,status:'completed'}}));
  }
  if (method === 'session/prompt') {
    const update = update => notify('session/update',{sessionId:params.sessionId,update});
    for (const toolCallId of calls) {
      update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:toolCallId}});
      update({sessionUpdate:'tool_call',name:'bash',toolCallId});
      update({sessionUpdate:'tool_call_update',toolCallId,status:'completed'});
    }
    notify('session/update',{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'partial'}}});
    return finish(() => reply({stopReason:'end_turn'}));
  }
  reply({});
});
"#;

fn fixture(dir: &tempfile::TempDir) -> Result<Arc<Service>> {
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("mock.cjs");
    fs::write(&cli, CLI)?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let service = Service::start(cli.clone(), dir.path().into(), None)?;
    service.set_roots(&json!([{"cwd":cwd}]))?;
    Ok(service)
}

fn boot(
    service: &Arc<Service>,
    cwd: &str,
    harness: HarnessId,
    key: &str,
    path: Option<String>,
) -> Result<Arc<Agent>> {
    let cli = std::path::Path::new(cwd).join("mock.cjs");
    let runtime = json!({"executable":cli,"protocol":harness.protocol().as_str(),
            "nodePath":"node","cliPath":cli});
    let agent = Agent::for_test(key.into(), harness, cwd.into(), runtime, path);
    service
        .agents
        .book
        .lock()
        .unwrap()
        .list
        .insert(agent.key(), agent.clone());
    service.agents.boot(&agent)?;
    Ok(agent)
}

#[test]
fn mobile_composer_survives_idle_collection_until_released() -> Result<()> {
    for harness in HarnessId::VISIBLE {
        let dir = tempfile::tempdir()?;
        let cwd = dir.path().to_str().unwrap();
        let service = fixture(&dir)?;
        let agent = boot(&service, cwd, harness, "blank", None)?;
        let reply = service.call_remote(
            "phone",
            "pi:new-session",
            &json!([cwd, harness.as_str()]),
            None,
        )?;
        assert_eq!(reply["sessionKey"], "blank", "{harness:?}");
        assert!(service.agents.active().is_none());

        // Older mobile renderers supply only extra panes in the list and the main key on the frame.
        service.call_remote("phone", "pi:retain-sessions", &json!([[]]), Some("blank"))?;
        let reap = || {
            *agent.touched.lock().unwrap() = std::time::Instant::now() - Duration::from_secs(180);
            service.agents.reap();
        };
        reap();
        assert!(service.agents.pinned(&agent), "{harness:?} while typing");
        assert!(service
            .call_remote("phone", "pi:get-state", &json!([]), Some("blank"))
            .is_ok());
        service.on_remote_disconnect("phone");
        reap();
        assert!(
            service.agents.all().is_empty(),
            "{harness:?} after disconnect"
        );
        service.shutdown();
    }
    Ok(())
}

#[test]
fn remote_join_restores_in_flight_response_then_only_settled_history() -> Result<()> {
    for harness in HarnessId::VISIBLE {
        let dir = tempfile::tempdir()?;
        let cwd = dir.path().to_str().unwrap();
        let service = fixture(&dir)?;
        let path = if harness == HarnessId::Pi {
            service
                .agents
                .sessions
                .dir(cwd)
                .join("test.jsonl")
                .to_string_lossy()
                .into_owned()
        } else {
            format!("acp://{}/saved", harness.as_str())
        };
        let agent = boot(&service, cwd, harness, "live", Some(path.clone()))?;
        let (tx, rx) = mpsc::sync_channel(1024);
        service.events.add_remote_sink("observer".into(), tx);
        let wait_for = |kind: &str| -> Result<Value> {
            loop {
                let frame = rx.recv_timeout(Duration::from_secs(5))?;
                if let Some(events) = frame["payload"].as_array() {
                    if let Some(event) = events.iter().find(|e| {
                        e["type"] == kind
                            && (kind != "message_update"
                                || e["assistantMessageEvent"]["delta"] == "partial")
                    }) {
                        return Ok(event.clone());
                    }
                }
            }
        };
        service
            .agents
            .submit(&agent, json!({"type":"prompt","message":"question"}))?;
        let delta = wait_for("message_update")?;
        let open = || service.call_remote("phone", "pi:switch-session", &json!([path, cwd]), None);
        let artifact = dir.path().join("report.zip");
        fs::write(&artifact, [0, 255, 42])?;
        let download = || {
            service.call_remote(
                "phone",
                "remote:download-chunk",
                &json!([artifact, 0]),
                Some("live"),
            )
        };
        let reply = open()?;
        assert_eq!(download()?["data"], "AP8q", "{harness:?} live");
        assert_eq!(reply["sessionKey"], "live");
        assert_eq!(reply["transcript"][0]["role"], "user", "{harness:?}");
        let live = &reply["liveReplay"];
        assert_eq!(live["through"], delta["eventSeq"]);
        assert_eq!(
            live["events"].as_array().unwrap().last().unwrap()["assistantMessageEvent"]["delta"],
            "partial"
        );
        assert!(service.agents.active().is_none());
        check_activity(&reply, harness);
        for channel in ["pi:open-background", "pi:switch-session", "pi:start"] {
            let args = if channel == "pi:start" {
                json!([{"sessionPath":path,"cwd":cwd}])
            } else {
                json!([path, cwd, true])
            };
            let desktop = service.call(channel, &args)?;
            assert_eq!(desktop["liveReplay"], *live, "{harness:?} {channel}");
            assert_eq!(
                desktop["transcript"], reply["transcript"],
                "{harness:?} {channel}"
            );
        }

        fs::write(dir.path().join("finish"), "")?;
        let event = wait_for("agent_settled")?;
        assert_eq!(event["cwd"], cwd);
        assert_eq!(event["sessionPath"], path);
        assert_eq!(event["sessionKey"], "live");
        let settled = open()?;
        service.call_remote(
            "phone",
            "pi:retain-sessions",
            &json!([["live"]]),
            Some("live"),
        )?;
        assert!(service.agents.pinned(&agent), "{harness:?} reopened");
        service.call_remote("phone", "remote:release-session", &json!([]), None)?;
        assert!(!service.agents.pinned(&agent), "{harness:?} released");
        assert_eq!(download()?["data"], "AP8q", "{harness:?} reopened");
        assert_eq!(settled["liveReplay"]["events"], json!([]));
        check_activity(&settled, harness);
        let history = service.call("pi:get-messages", &json!(["live"]))?;
        assert_eq!(history, settled["transcript"], "{harness:?} reopened");
        service.shutdown();
    }
    Ok(())
}

fn check_activity(reply: &Value, harness: HarnessId) {
    let rows = reply["transcript"].as_array().unwrap();
    let events = reply["liveReplay"]["events"].as_array().unwrap();
    let count = |block: &str, update: &str| {
        rows.iter()
            .filter(|m| m["role"] == "assistant")
            .flat_map(|m| m["content"].as_array().unwrap())
            .filter(|b| b["type"] == block)
            .count()
            + events
                .iter()
                .filter(|e| e["assistantMessageEvent"]["type"] == update)
                .count()
    };
    assert_eq!(count("thinking", "thinking_delta"), 82, "{harness:?}");
    assert_eq!(count("toolCall", "toolcall_start"), 82, "{harness:?}");
    assert_eq!(
        rows.iter().filter(|m| m["role"] == "toolResult").count(),
        82,
        "{harness:?}"
    );
}
