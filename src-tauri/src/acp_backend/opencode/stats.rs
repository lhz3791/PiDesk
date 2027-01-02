use super::*;
use crate::acp_backend::{ActiveTurn, BridgeItem};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Weak;

#[cfg(not(test))]
const STEP_DEBOUNCE: Duration = Duration::from_millis(250);
#[cfg(test)]
const STEP_DEBOUNCE: Duration = Duration::from_millis(50);

const TIMEOUT: Duration = Duration::from_millis(1500);

impl OpenCode {
    pub(in crate::acp_backend) fn session_info(&self) -> Option<Value> {
        if !self.session_get {
            return None;
        }
        let sid = format!("sessionID={}", self.session);
        let mut reply = self
            .run_with_timeout(&["session.get", "--param", &sid], TIMEOUT)
            .ok()?;
        (reply["data"]["id"] == self.session).then(|| reply["data"].take())
    }

    fn recent_steps(&self) -> Vec<Value> {
        let sid = format!("sessionID={}", self.session);
        self.run_with_timeout(
            &[
                "session.message.list",
                "--param",
                &sid,
                "--param",
                "order=desc",
                "--param",
                "limit=6",
            ],
            TIMEOUT,
        )
        .ok()
        .and_then(|mut reply| reply["data"].as_array_mut().map(std::mem::take))
        .unwrap_or_default()
    }

    // Wake only at model/tool boundaries. A bounded channel collapses parallel
    // tools and leaves at most one trailing read during the cooldown.
    pub fn watch_steps(&self, backend: &AcpBackend, started: Instant) -> SyncSender<()> {
        self.watch_steps_with(
            Arc::downgrade(&backend.active_turn),
            Arc::downgrade(&backend.projector),
            backend.event_tx.clone(),
            backend.session_ref(),
            started,
        )
    }

    pub(in crate::acp_backend) fn watch_steps_with(
        &self,
        active: Weak<Mutex<Option<ActiveTurn>>>,
        projector: Weak<Mutex<AcpProjector>>,
        event_tx: SyncSender<BridgeItem>,
        path: String,
        started: Instant,
    ) -> SyncSender<()> {
        let (tx, rx) = mpsc::sync_channel(1);
        let api = self.clone();
        thread::spawn(move || {
            let mut next_read = Instant::now();
            while rx.recv().is_ok() {
                // Allow OpenCode to persist the tokens after announcing a tool.
                let until = next_read.max(Instant::now() + STEP_DEBOUNCE);
                while let Some(wait) = until.checked_duration_since(Instant::now()) {
                    match rx.recv_timeout(wait) {
                        Ok(()) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                    }
                }
                next_read = Instant::now() + Duration::from_secs(5);
                let rows = api.recent_steps();
                let totals = api.session_info();
                let (Some(active), Some(projector)) = (active.upgrade(), projector.upgrade())
                else {
                    return;
                };
                let turn = active.lock().unwrap();
                if !turn.as_ref().is_some_and(|turn| turn.started == started) {
                    return;
                }
                let mut p = projector.lock().unwrap();
                p.observe_steps(&rows);
                if let Some(session) = totals {
                    p.preview_usage(&session);
                }
                let stats = p.build_stats(&api.session, &path);
                let _ = event_tx.try_send(BridgeItem::Event(
                    json!({"type":"session_stats","stats":stats}),
                ));
            }
        });
        tx
    }

    // Replay omits historical counts. Reconcile once per load or finished prompt.
    pub fn restore_stats_async(
        &self,
        projector: Arc<Mutex<AcpProjector>>,
        event_tx: SyncSender<BridgeItem>,
        session_id: String,
        session_ref: String,
    ) {
        let mut p = projector.lock().unwrap();
        let Some(ticket) = p.take_totals_refresh() else {
            return;
        };
        let read_steps = p.needs_context();
        drop(p);
        let api = self.clone();
        thread::spawn(move || {
            let session = api.session_info();
            let rows = if read_steps {
                api.recent_steps()
            } else {
                Vec::new()
            };
            let stats = {
                let mut p = projector.lock().unwrap();
                if !p.restore_usage(session.as_ref(), &rows, ticket) {
                    return;
                }
                p.build_stats(&session_id, &session_ref)
            };
            let _ = event_tx.send(BridgeItem::Event(
                json!({"type":"session_stats","stats":stats}),
            ));
        });
    }
}

#[cfg(all(test, unix))]
#[test]
fn stats_arrive_during_a_tool_wait_and_survive_reopen() -> Result<()> {
    use crate::{backend::SessionBackend, rpc::Incoming, session_index::SessionIndex};
    use std::fs;
    let dir = tempfile::tempdir()?;
    let cli = dir.path().join("opencode");
    std::os::unix::fs::symlink("/bin/sh", &cli)?;
    fs::write(dir.path().join("api"), "exec node stub.cjs api \"$@\"")?;
    fs::write(dir.path().join("acp"), "exec node stub.cjs acp")?;
    fs::write(
        dir.path().join("stub.cjs"),
        r#"
const send = m => console.log(JSON.stringify(m));
const sessionId = "ses_live";
if (process.argv[2] === "api") {
  const op = process.argv[4];
  const root = "/api/session/{sessionID}";
  if (op === "GET") return send({paths:{
    [root]: {get:{operationId:"session.get"}},
    [root+"/message"]: {get:{operationId:"session.message.list"}}
  }});
  if (op === "session.get") return send({data:{id:sessionId,
    tokens:{input:2500,output:500,reasoning:120,cache:{read:5000,write:20}}}});
  const t = Date.now();
  return send({data:[
    {type:"assistant",id:"msg_pending",time:{created:t+33000}},
    {type:"assistant",id:"msg_fast",tokens:{input:400,output:320,cache:{read:800,write:20}},
      time:{created:t+31000,firstToken:t+32000,streamed:t+32999}},
    {type:"assistant",id:"msg_a",tokens:{input:250,output:80,reasoning:120},
      content:[{type:"reasoning",text:"visible"},{type:"tool",id:"one"}],
      time:{created:t,firstToken:t+1000,streamed:t+3000,completed:t+30000}}
  ]});
}
let turn;
const update = fields => send({method:"session/update", params:{sessionId,update:fields}});
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {id,method}=JSON.parse(line);
  if(method==="initialize") return send({id,result:{agentCapabilities:{loadSession:true},_meta:{steering:{supported:false}}}});
  if(method==="session/new" || method==="session/load") return send({id,result:{sessionId}});
  if(method==="session/prompt"){
    turn = id;
    update({sessionUpdate:"agent_thought_chunk",messageId:"msg_a:reasoning:0",content:{type:"text",text:"visible"}});
    update({sessionUpdate:"tool_call",toolCallId:"one",name:"shell"});
    update({sessionUpdate:"tool_call",toolCallId:"two",name:"shell"});
  }
  if(method==="session/cancel"){
    update({sessionUpdate:"usage_update",used:1300,size:10000});
    send({id:turn,result:{stopReason:"cancelled",usage:{input:2500,output:500,reasoning:120,cache:{read:5000,write:20}}}});
  }
});
"#,
    )?;
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    let (backend, rx) = AcpBackend::spawn(
        HarnessId::OpenCode,
        &cli,
        dir.path().to_str().unwrap(),
        None,
        index,
        None,
    )?;
    let receive = |kind: &str| -> Result<Value> {
        loop {
            if let Incoming::Batch(events) = rx.recv_timeout(Duration::from_secs(5))? {
                for ev in events {
                    if ev["type"] == kind {
                        return Ok(ev);
                    }
                }
            }
        }
    };
    backend.prompt(json!({"message":"go"}))?;
    let live = receive("session_stats")?["stats"].clone();
    assert_eq!(backend.state()?["isStreaming"], true);
    assert_eq!(
        live["contextUsage"],
        json!({"tokens":1220,"contextWindow":null,"percent":null})
    );
    assert_eq!(
        live["lastResponse"],
        json!({"tokens":200,"durationMs":2000})
    );
    assert_eq!(live["tokens"]["total"], 8140);
    assert_eq!(live, backend.get_stats()?);
    backend.abort()?;
    receive("agent_settled")?;
    // `agent_settled` is enqueued right before `streaming` flips to false.
    let deadline = Instant::now() + Duration::from_secs(2);
    while backend.state()?["isStreaming"] == true {
        anyhow::ensure!(Instant::now() < deadline, "turn did not finish settling");
        thread::sleep(Duration::from_millis(5));
    }
    let end = backend.projector.lock().unwrap().build_stats("s", "p");
    assert_eq!(end["tokens"]["total"], 8140);
    assert_eq!(end["contextUsage"]["percent"], 13.0);
    backend.switch_session(Some("ses_live"))?;
    let reopened = receive("session_stats")?["stats"].clone();
    assert_eq!(reopened["contextUsage"], live["contextUsage"]);
    assert_eq!(reopened["tokens"]["total"], 8140);
    assert_eq!(reopened["lastResponse"], live["lastResponse"]);
    backend.stop();
    Ok(())
}
