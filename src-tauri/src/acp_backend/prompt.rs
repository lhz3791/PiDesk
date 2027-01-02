use super::*;

const STEER: &str = "_session/steering";

pub(super) fn supports_steering(
    dialect: &dyn dialect::AcpDialect,
    init: &Value,
    rpc: &AcpRpc,
) -> bool {
    for source in [init, &init["agentCapabilities"]] {
        if let Some(supported) = source["_meta"]["steering"]["supported"].as_bool() {
            return supported;
        }
    }
    // Some handshakes omit extension metadata. Before opening any session,
    // distinguish invalid parameters (-32602) from an unknown method (-32601).
    // No session, message or content is sent by this capability check.
    dialect.probes_unadvertised_steering()
        && rpc
            .request(STEER, json!({}), Some(Duration::from_millis(500)))
            .is_err_and(|err| {
                err.downcast_ref::<crate::acp_rpc::RpcError>()
                    .is_some_and(|rpc| rpc.code == Some(-32602))
            })
}

fn prompt_blocks(cmd: &Value) -> Vec<Value> {
    let text = cmd["message"].as_str().unwrap_or_default();
    let mut blocks = vec![json!({"type":"text","text":text})];
    if let Some(images) = cmd["images"].as_array() {
        for img in images {
            if let (Some(data), Some(mime)) = (img["data"].as_str(), img["mimeType"].as_str()) {
                blocks.push(json!({"type":"image","data":data,"mimeType":mime}));
            }
        }
    }
    blocks
}

impl AcpBackend {
    pub(super) fn start_prompt(&self, cmd: Value) -> Result<Value> {
        ensure!(!self.rpc.ended(), "ACP process is not running");
        let started = Instant::now();
        let blocks = prompt_blocks(&cmd);
        let opencode = {
            let mut active = self.active_turn.lock().unwrap();
            ensure!(active.is_none(), "Wait for the current response to finish");
            let opencode = self.opencode.lock().unwrap().clone();
            self.last_activity
                .store(background::now_ms_u64(), std::sync::atomic::Ordering::Release);
            *active = Some(ActiveTurn {
                started,
                kind: background::TurnKind::Foreground,
                steps: opencode.as_ref().map(|api| api.watch_steps(self, started)),
            });
            self.streaming.store(true, SeqCst);
            let start_events = self.projector.lock().unwrap().record_user_prompt(
                cmd["message"].as_str().unwrap_or_default(),
                cmd.get("images"),
            );
            for ev in start_events {
                let _ = self.event_tx.send(BridgeItem::Event(ev));
            }
            opencode
        };
        self.sync_index(IndexUpdate::Activity);

        bridge::spawn_prompt(bridge::PromptJob {
            started,
            rpc: self.rpc.clone(),
            sid: self.session_id(),
            blocks,
            projector: self.projector.clone(),
            streaming: self.streaming.clone(),
            active_turn: self.active_turn.clone(),
            pending_permissions: self.pending_permissions.clone(),
            event_tx: self.event_tx.clone(),
            index: self.index.clone(),
            session_ref: self.session_ref(),
            harness: self.harness,
            cwd: self.cwd.clone(),
            created_at: self.created_at.lock().unwrap().clone(),
            opencode,
        });

        Ok(json!({"disposition": "started"}))
    }

    pub(super) fn steer_prompt(&self, cmd: Value) -> Result<Value> {
        ensure!(
            self.capabilities()["directSteering"] == true,
            "Steering is not supported for this harness"
        );
        let (turn, kind) = self
            .active_turn
            .lock()
            .unwrap()
            .as_ref()
            .map(|turn| (turn.started, turn.kind))
            .context("No active ACP turn")?;
        let _serial = self.steering.lock().unwrap();
        let params = json!({"sessionId":self.session_id(), "prompt":prompt_blocks(&cmd)});
        let mut delays = [25, 50, 100, 200, 400].into_iter();
        loop {
            // Keep acceptance atomic with settlement, but let the prompt end
            // while waiting for the runtime to register a just-started turn.
            let active = self.active_turn.lock().unwrap();
            ensure!(
                active.as_ref().is_some_and(|a| a.started == turn),
                "No active ACP turn"
            );
            let result = self
                .rpc
                .request(STEER, params.clone(), Some(CONFIG_TIMEOUT))?;
            if result["outcome"] == "injected" {
                let events = self.projector.lock().unwrap().record_steer(
                    cmd["message"].as_str().unwrap_or_default(),
                    cmd.get("images"),
                );
                for event in events {
                    let _ = self.event_tx.send(BridgeItem::Event(event));
                }
                return Ok(json!({"disposition":"steered"}));
            }
            // Retry only an explicit non-delivery during startup. An ambiguous
            // response or timeout must never cause the message to be sent twice.
            ensure!(
                result["outcome"] == "promptRequired",
                "ACP did not confirm steering"
            );
            if result["reason"] == "noRunningTurn" && kind == background::TurnKind::Background {
                drop(active);
                background::finish(&self.turn_context(), turn, false, None, None, None, None);
                return self.start_prompt(cmd);
            }
            ensure!(
                result["reason"] == "noRunningTurn"
                    && turn.elapsed() < Duration::from_secs(2)
                    && self.projector.lock().unwrap().awaiting_first_response(),
                "No active ACP turn"
            );
            drop(active);
            let delay = delays.next().context("No active ACP turn")?;
            thread::sleep(Duration::from_millis(delay));
        }
    }
}

#[cfg(test)]
#[test]
fn opencode_steers_through_desktop_actions_without_starting_another_prompt() -> Result<()> {
    use crate::{
        agent::{Agent, Agents},
        tools::Tools,
    };
    use std::{fs, process::Command};

    let dir = tempfile::tempdir()?;
    // Run the same ACP fixture on Windows and Unix without a shell shim.
    let node = Command::new("node")
        .args(["-p", "process.execPath"])
        .output()?;
    ensure!(node.status.success(), "Node unavailable");
    let cli = PathBuf::from(std::str::from_utf8(&node.stdout)?.trim());
    fs::write(dir.path().join("api"), "process.exit(1)")?;
    fs::write(
        dir.path().join("acp"),
        r#"
const assert = require("node:assert/strict");
const send = msg => console.log(JSON.stringify(msg));
const sessionId = "ses_live";
const chunk = (messageId, text) => send({method:"session/update",params:{sessionId,
  update:{sessionUpdate:"agent_message_chunk", messageId, content:{type:"text",text}}}});
let turn;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {method,params,id} = JSON.parse(line);
  if (method === "initialize") return send({id,result:{
    agentCapabilities:{},_meta:{steering:{supported:true}}
  }});
  if (method === "session/new") return send({id,result:{sessionId}});
  assert.equal(params.sessionId,sessionId);
  if (method === "session/prompt") {
    assert.equal(turn,undefined);
    turn = id;
    chunk("msg_first","before");
    return require("node:fs").writeFileSync("started","");
  }
  if (method === "session/cancel") {
    chunk("msg_first"," tail");
    chunk("msg_next","after");
    return send({id:turn,result:{stopReason:"cancelled"}});
  }
  assert.equal(method,"_session/steering");
  if (params.prompt[0].text === "reject")
    return send({id,result:{outcome:"promptRequired",reason:"noRunningTurn"}});
  assert.deepEqual(params.prompt,[{type:"text",text:"redirect"},{type:"image",mimeType:"image/png",data:"YQ=="}]);
  send({id,result:{outcome:"injected"}});
});
"#,
    )?;
    let agents = Agents::new(
        Default::default(),
        Arc::new(Tools::new(dir.path().into(), cli.clone())?),
    );
    let agent = Agent::for_test(
        "oc".into(),
        HarnessId::OpenCode,
        dir.path().to_str().unwrap().into(),
        json!({"executable":cli}),
        None,
    );
    {
        let mut book = agents.book.lock().unwrap();
        book.active = agent.key();
        book.list.insert(agent.key(), agent.clone());
    }
    let caps = &agents.boot(&agent)?["capabilities"];
    assert_eq!(caps["directSteering"], true);
    assert_eq!(caps["steeringQueue"], false);
    assert!(agents.action("pi:steer", &json!(["idle"])).is_err());
    agents.action("pi:prompt", &json!([{"message":"go"}]))?;
    let deadline = Instant::now() + Duration::from_secs(4);
    while !dir.path().join("started").exists() {
        ensure!(Instant::now() < deadline, "prompt not submitted");
        thread::sleep(Duration::from_millis(5));
    }
    let rejected = agents.action("pi:steer", &json!(["reject"])).unwrap_err();
    assert!(rejected.to_string().contains("No active ACP turn"));
    let image = json!({"type":"image","mimeType":"image/png","data":"YQ=="});
    // The WebView may submit a second prompt before seeing agent_start.
    for channel in ["pi:steer", "pi:prompt"] {
        if channel == "pi:prompt" {
            let result =
                agents.action(channel, &json!([{"message":"redirect","images":[image]}]))?;
            assert_eq!(result["disposition"], "steered");
        } else {
            assert_eq!(
                agents.action(channel, &json!(["redirect", [image]]))?,
                "steered"
            );
        }
        assert_eq!(agent.state()?["isStreaming"], true);
        assert!(!agent.run.lock().unwrap().submitting);
    }
    agents.action("pi:abort", &json!([]))?;
    let deadline = Instant::now() + Duration::from_secs(4);
    while agent.state()?["isStreaming"] == true {
        ensure!(Instant::now() < deadline, "turn did not settle");
        thread::sleep(Duration::from_millis(5));
    }
    let messages = agent.backend()?.get_messages()?;
    let rows = messages["messages"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[1]["content"][0]["text"], "before tail");
    for row in &rows[2..4] {
        assert_eq!(row["role"], "user");
        assert_eq!(
            row["content"],
            json!([{"type":"text","text":"redirect"},image])
        );
    }
    assert_eq!(rows[4]["content"][0]["text"], "after");
    assert_eq!(rows[4]["stopReason"], "aborted");
    assert!(agents.action("pi:steer", &json!(["late"])).is_err());
    agents.shutdown();
    Ok(())
}
