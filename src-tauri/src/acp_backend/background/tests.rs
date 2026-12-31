use super::*;

#[test]
fn is_session_idle_matches_opencode_busy_predicate() {
    let check = opencode::OpenCode::is_session_idle;
    assert_eq!(
        check(&json!({"time":{"busy":2000,"idle":1000}})),
        Some((false, None))
    );
    assert_eq!(
        check(&json!({"time":{"busy":2000,"idle":3000},"outcome":"succeeded"})),
        Some((true, Some("succeeded")))
    );
    assert_eq!(
        check(&json!({"time":{"busy":2000,"idle":2000},"outcome":"failed"})),
        Some((true, Some("failed")))
    );
    assert_eq!(check(&json!({"time":{"busy":2000}})), Some((false, None)));
    assert_eq!(
        check(&json!({"time":{"idle":3000},"outcome":"interrupted"})),
        Some((true, Some("interrupted")))
    );
    assert_eq!(check(&json!({"time":{}})), None);
    assert_eq!(check(&json!({})), None);
}

#[test]
fn is_live_activity_filters_metadata_and_orphan_terminal_tools() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    let check = |p: &AcpProjector, update: Value| {
        p.is_live_activity(&json!({"update": update}))
    };

    assert!(check(
        &p,
        json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"hmmm"}})
    ));
    assert!(check(
        &p,
        json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"}})
    ));
    assert!(check(
        &p,
        json!({"sessionUpdate":"tool_call","toolCallId":"t1","name":"shell"})
    ));
    assert!(check(
        &p,
        json!({"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"in_progress"})
    ));

    // Metadata updates never start a background turn.
    assert!(!check(
        &p,
        json!({"sessionUpdate":"usage_update","used":100,"size":1000})
    ));
    assert!(!check(
        &p,
        json!({"sessionUpdate":"session_info_update","title":"Renamed"})
    ));
    assert!(!check(
        &p,
        json!({"sessionUpdate":"config_option_update","configOptions":[]})
    ));
    assert!(!check(
        &p,
        json!({"sessionUpdate":"current_mode_update","currentModeId":"build"})
    ));
    assert!(!check(
        &p,
        json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"hi"}})
    ));
    assert!(!check(
        &p,
        json!({"sessionUpdate":"tool_call_update","toolCallId":"orphan","status":"completed"})
    ));
    assert!(!check(
        &p,
        json!({"sessionUpdate":"tool_call_update","toolCallId":"orphan","status":"failed"})
    ));

    // Once a tool call is tracked, its terminal update counts as live activity.
    let _ = p.handle_update(&json!({"update":{"sessionUpdate":"tool_call","toolCallId":"t1","name":"shell"}}));
    assert!(check(
        &p,
        json!({"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"completed"})
    ));
}

#[cfg(unix)]
mod e2e {
    use super::*;
    use crate::{
        agent::{Agent, Agents},
        backend::SessionBackend,
        tools::Tools,
    };
    use std::{fs, process::Command};

    fn make_mock(dir: &Path, script: &str) -> Result<(PathBuf, Arc<Agents>, Arc<Agent>)> {
        let node = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()?;
        ensure!(node.status.success(), "Node unavailable");
        let node_bin = PathBuf::from(std::str::from_utf8(&node.stdout)?.trim());
        let cli = dir.join("opencode");
        std::os::unix::fs::symlink("/bin/sh", &cli)?;
        fs::write(
            dir.join("api"),
            format!("exec \"{}\" mock.cjs api \"$@\"", node_bin.display()),
        )?;
        fs::write(
            dir.join("acp"),
            format!("exec \"{}\" mock.cjs acp", node_bin.display()),
        )?;
        fs::write(dir.join("mock.cjs"), script)?;
        let agents = Agents::new(
            Default::default(),
            Arc::new(Tools::new(dir.into(), cli.clone())?),
        );
        let agent = Agent::for_test(
            "oc".into(),
            HarnessId::OpenCode,
            dir.to_str().unwrap().into(),
            json!({"executable": cli}),
            None,
        );
        {
            let mut book = agents.book.lock().unwrap();
            book.active = agent.key();
            book.list.insert(agent.key(), agent.clone());
        }
        Ok((cli, agents, agent))
    }

    fn wait_for(deadline_secs: u64, mut cond: impl FnMut() -> bool, msg: &str) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(deadline_secs);
        while !cond() {
            ensure!(Instant::now() < deadline, "{msg}");
            thread::sleep(Duration::from_millis(15));
        }
        Ok(())
    }

    #[test]
    fn opencode_background_turn_tracks_streaming_and_settles_on_idle() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let script = r#"
const fs = require("node:fs");
const send = m => console.log(JSON.stringify(m));
const sessionId = "ses_bg";
if (process.argv[2] === "api") {
  const op = process.argv[4];
  const root = "/api/session/{sessionID}";
  if (op === "GET") return send({paths:{
    [root]: {get:{operationId:"session.get"}},
    [root+"/message"]: {get:{operationId:"session.message.list"}}
  }});
  if (op === "session.get") {
    const state = fs.existsSync("state.json") ? JSON.parse(fs.readFileSync("state.json","utf8")) : {mode:"busy"};
    if (state.mode === "idle") {
      return send({data:{id:sessionId, outcome:"succeeded", time:{busy:2000, idle:3000},
        tokens:{input:200,output:80,reasoning:20,cache:{read:100,write:0}}}});
    }
    return send({data:{id:sessionId, time:{busy:2000, idle:1000}}});
  }
  return send({data:[]});
}
const update = fields => send({method:"session/update", params:{sessionId, update:fields}});
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, method} = JSON.parse(line);
  if (method === "initialize") return send({id, result:{
    agentCapabilities:{loadSession:true, sessionCapabilities:{close:{}, resume:{}}},
    _meta:{steering:{supported:true}}
  }});
  if (method === "session/new") return send({id, result:{sessionId}});
  if (method === "session/prompt") {
    update({sessionUpdate:"agent_message_chunk", messageId:"m1", content:{type:"text", text:"waiting"}});
    send({id, result:{stopReason:"end_turn"}});
    setTimeout(() => {
      update({sessionUpdate:"usage_update", used:50, size:1000});
      fs.writeFileSync("meta_sent", "");
    }, 60);
    setTimeout(() => {
      update({sessionUpdate:"agent_thought_chunk", messageId:"m2:reasoning:0", content:{type:"text", text:"thinking"}});
      update({sessionUpdate:"tool_call", toolCallId:"t1", name:"shell", rawInput:{cmd:"sleep 10"}});
      update({sessionUpdate:"agent_message_chunk", messageId:"m2", content:{type:"text", text:"still working"}});
      fs.writeFileSync("bg_sent", "");
    }, 180);
  }
});
"#;
        let (_cli, _agents, _agent) = make_mock(dir.path(), script)?;
        let index = Arc::new(SessionIndex::load(dir.path().join("idx.json")));
        let (backend, rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            &dir.path().join("opencode"),
            dir.path().to_str().unwrap(),
            None,
            index,
            None,
        )?;
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink = events.clone();
        thread::spawn(move || {
            for item in rx {
                if let Incoming::Batch(batch) = item {
                    sink.lock().unwrap().extend(batch);
                }
            }
        });

        backend.prompt(json!({"message":"start"}))?;
        wait_for(
            5,
            || {
                events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|e| e["type"] == "agent_settled")
            },
            "foreground prompt did not settle",
        )?;
        assert_eq!(backend.state()?["isStreaming"], false);

        // Metadata-only update must not re-enter streaming.
        wait_for(5, || dir.path().join("meta_sent").exists(), "meta not sent")?;
        thread::sleep(Duration::from_millis(40));
        assert_eq!(backend.state()?["isStreaming"], false);

        // Unsolicited background updates must emit agent_start + turn_start and keep isStreaming true.
        wait_for(5, || dir.path().join("bg_sent").exists(), "bg not sent")?;
        wait_for(
            5,
            || {
                events
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|e| e["type"] == "agent_start")
                    .count()
                    == 2
            },
            "background turn did not emit agent_start",
        )?;
        assert_eq!(backend.state()?["isStreaming"], true);
        {
            let evs = events.lock().unwrap();
            let bg_start = evs
                .iter()
                .rposition(|e| e["type"] == "agent_start")
                .unwrap();
            assert_eq!(evs[bg_start + 1]["type"], "turn_start");
        }

        // While session.get reports busy, isStreaming must remain true past poll ticks.
        thread::sleep(Duration::from_millis(400));
        assert_eq!(backend.state()?["isStreaming"], true);

        // Once session.get reports idle + succeeded, background turn settles and persists messages.
        fs::write(dir.path().join("state.json"), r#"{"mode":"idle"}"#)?;
        wait_for(
            5,
            || {
                events
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|e| e["type"] == "agent_settled")
                    .count()
                    == 2
            },
            "background turn did not settle on idle",
        )?;
        assert_eq!(backend.state()?["isStreaming"], false);
        let evs = events.lock().unwrap();
        assert!(evs.iter().any(|e| e["type"] == "session_stats"));
        let messages = backend.get_messages()?["messages"].as_array().unwrap().clone();
        assert_eq!(messages.len(), 3, "user + foreground assistant + background assistant");
        backend.stop();
        Ok(())
    }

    #[test]
    fn opencode_background_turn_abort_closes_and_resumes_session() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let script = r#"
const fs = require("node:fs");
const send = m => console.log(JSON.stringify(m));
const sessionId = "ses_abort";
if (process.argv[2] === "api") {
  const op = process.argv[4];
  const root = "/api/session/{sessionID}";
  if (op === "GET") return send({paths:{
    [root]: {get:{operationId:"session.get"}},
    [root+"/message"]: {get:{operationId:"session.message.list"}}
  }});
  if (op === "session.get") return send({data:{id:sessionId, time:{busy:2000, idle:1000}}});
  return send({data:[]});
}
const update = fields => send({method:"session/update", params:{sessionId, update:fields}});
const log = [];
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (method === "initialize") return send({id, result:{
    agentCapabilities:{loadSession:true, sessionCapabilities:{close:{}, resume:{}}},
    _meta:{steering:{supported:true}}
  }});
  if (method === "session/new") {
    send({id, result:{sessionId}});
    setTimeout(() => {
      update({sessionUpdate:"agent_message_chunk", messageId:"bg1", content:{type:"text", text:"running"}});
    }, 50);
    return;
  }
  if (method === "session/cancel") {
    log.push("cancel");
    fs.writeFileSync("rpc_log.json", JSON.stringify(log));
    return;
  }
  if (method === "session/close") {
    log.push("close");
    fs.writeFileSync("rpc_log.json", JSON.stringify(log));
    return send({id, result:{}});
  }
  if (method === "session/resume") {
    log.push("resume");
    fs.writeFileSync("rpc_log.json", JSON.stringify(log));
    return send({id, result:{}});
  }
  if (method === "session/prompt") {
    update({sessionUpdate:"agent_message_chunk", messageId:"fg2", content:{type:"text", text:"after abort"}});
    return send({id, result:{stopReason:"end_turn"}});
  }
});
"#;
        let (_cli, _agents, _agent) = make_mock(dir.path(), script)?;
        let index = Arc::new(SessionIndex::load(dir.path().join("idx.json")));
        let (backend, rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            &dir.path().join("opencode"),
            dir.path().to_str().unwrap(),
            None,
            index,
            None,
        )?;
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink = events.clone();
        thread::spawn(move || {
            for item in rx {
                if let Incoming::Batch(batch) = item {
                    sink.lock().unwrap().extend(batch);
                }
            }
        });

        wait_for(
            5,
            || backend.state().is_ok_and(|s| s["isStreaming"] == true),
            "background turn did not start",
        )?;
        backend.abort()?;
        wait_for(
            5,
            || {
                events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|e| e["type"] == "agent_settled" && e["aborted"] == true)
            },
            "background abort did not emit agent_settled(aborted)",
        )?;
        assert_eq!(backend.state()?["isStreaming"], false);
        let log: Vec<String> = serde_json::from_str(&fs::read_to_string(dir.path().join("rpc_log.json"))?)?;
        assert_eq!(log, vec!["cancel", "close", "resume"]);

        // Subsequent prompt works on the resumed session.
        backend.prompt(json!({"message":"continue"}))?;
        wait_for(
            5,
            || {
                events
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|e| e["type"] == "agent_settled")
                    .count()
                    == 2
            },
            "prompt after background abort did not settle",
        )?;
        backend.stop();
        Ok(())
    }

    #[test]
    fn opencode_background_turn_steer_injected_and_fallback_to_prompt() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let script = r#"
const send = m => console.log(JSON.stringify(m));
const sessionId = "ses_steer";
if (process.argv[2] === "api") {
  const op = process.argv[4];
  const root = "/api/session/{sessionID}";
  if (op === "GET") return send({paths:{
    [root]: {get:{operationId:"session.get"}},
    [root+"/message"]: {get:{operationId:"session.message.list"}}
  }});
  if (op === "session.get") return send({data:{id:sessionId, time:{busy:2000, idle:1000}}});
  return send({data:[]});
}
const update = fields => send({method:"session/update", params:{sessionId, update:fields}});
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (method === "initialize") return send({id, result:{
    agentCapabilities:{loadSession:true, sessionCapabilities:{close:{}, resume:{}}},
    _meta:{steering:{supported:true}}
  }});
  if (method === "session/new") {
    send({id, result:{sessionId}});
    setTimeout(() => {
      update({sessionUpdate:"agent_message_chunk", messageId:"bg1", content:{type:"text", text:"running"}});
    }, 50);
    return;
  }
  if (method === "_session/steering") {
    if (params.prompt[0].text === "inject") {
      return send({id, result:{outcome:"injected"}});
    }
    return send({id, result:{outcome:"promptRequired", reason:"noRunningTurn"}});
  }
  if (method === "session/prompt") {
    update({sessionUpdate:"agent_message_chunk", messageId:"fg", content:{type:"text", text:"started fresh"}});
    return send({id, result:{stopReason:"end_turn"}});
  }
});
"#;
        let (_cli, _agents, _agent) = make_mock(dir.path(), script)?;
        let index = Arc::new(SessionIndex::load(dir.path().join("idx.json")));
        let (backend, rx) = AcpBackend::spawn(
            HarnessId::OpenCode,
            &dir.path().join("opencode"),
            dir.path().to_str().unwrap(),
            None,
            index,
            None,
        )?;
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink = events.clone();
        thread::spawn(move || {
            for item in rx {
                if let Incoming::Batch(batch) = item {
                    sink.lock().unwrap().extend(batch);
                }
            }
        });

        wait_for(
            5,
            || backend.state().is_ok_and(|s| s["isStreaming"] == true),
            "background turn did not start",
        )?;
        // First steer is injected into the running background turn.
        assert_eq!(
            backend.steer(json!({"message":"inject"}))?,
            json!({"disposition":"steered"})
        );
        assert_eq!(backend.state()?["isStreaming"], true);

        // Second steer hits promptRequired/noRunningTurn -> settles background turn and starts fresh prompt.
        assert_eq!(
            backend.steer(json!({"message":"fresh"}))?,
            json!({"disposition":"started"})
        );
        wait_for(
            5,
            || {
                events
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|e| e["type"] == "agent_settled")
                    .count()
                    == 2
            },
            "fallback prompt did not settle",
        )?;
        backend.stop();
        Ok(())
    }
}
