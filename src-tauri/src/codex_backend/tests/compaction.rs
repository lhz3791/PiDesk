use super::*;
use crate::{
    agent::{Agent, Agents},
    service::Events,
    tools::Tools,
};
use std::os::unix::fs::PermissionsExt;

#[test]
fn manual_compaction_owns_the_turn_until_codex_finishes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cli = dir.path().join("codex");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
setTimeout(() => process.exit(1), 10000).unref();
const send = obj => console.log(JSON.stringify(obj));
const threadId = "current";
let active, count = 0;
const notify = (method, turn, thread = threadId) => send({method, params: {threadId: thread, turn}});
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const reply = (result = {}) => send({id, result});
  const fail = message => send({id, error: {code: -1, message}});
  if (method === "thread/start") return reply({thread: {id: threadId}});
  if (method === "thread/compact/start") {
    active = {id: "compact-" + ++count};
    if (count === 3) {
      notify("turn/started", active);
      notify("turn/completed", {...active, status: "failed", error: {message: "test failure"}});
      return reply();
    }
    if (count === 4) return fail("request refused");
    reply();
    notify("turn/started", active);
    send({method: "item/completed", params: {threadId, turnId: active.id, item: {type:"contextCompaction", id:"item"}}});
    notify("turn/completed", {...active, status: "completed"}, "another-thread");
    notify("turn/completed", {id: "old", status: "completed"});
    if (count === 5) process.exit(0);
    return;
  }
  if (method === "turn/interrupt" || method === "test/complete") {
    if (params.threadId !== threadId || params.turnId !== active.id) return fail("wrong turn");
    notify("turn/completed", {...active, status: method === "turn/interrupt" ? "interrupted" : "completed"});
  }
  if (method === "turn/start" || method === "turn/steer") return fail("input reached Codex");
  reply();
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    let (backend, rx) = CodexBackend::spawn(&cli, dir.path().to_str().unwrap(), None, index)?;

    let backend = Arc::new(backend);
    let agents = Agents::new(
        Events::default(),
        Arc::new(Tools::new(dir.path().into(), cli)?),
    );
    let agent = Agent::for_test(
        "cx".into(),
        HarnessId::Codex,
        dir.path().to_str().unwrap().into(),
        json!({}),
        Some(backend.session_ref()),
    );
    *agent.backend.lock().unwrap() = Some(backend.clone());
    agent.ready.store(true, SeqCst);
    {
        let mut book = agents.book.lock().unwrap();
        book.active = agent.key();
        book.list.insert(agent.key(), agent.clone());
    }
    let compact = || agents.action("pi:compact", &json!([]));

    for n in 1..=2 {
        thread::scope(|scope| -> Result<()> {
            let request = scope.spawn(compact);
            let deadline = Instant::now() + Duration::from_secs(3);
            while !backend.turn.busy() {
                ensure!(Instant::now() < deadline, "compaction did not start");
                thread::sleep(Duration::from_millis(5));
            }
            let id = backend.turn.id(false)?;
            assert_eq!(id, format!("compact-{n}"));
            backend
                .rpc
                .request("test/barrier", json!({}), Some(SYNC_TIMEOUT))?;
            backend.rpc.flush_updates();
            assert!(!request.is_finished());
            assert!(agent.run.lock().unwrap().compacting);
            let state = agents.action("pi:get-state", &json!([]))?;
            assert_eq!(state["isStreaming"], false);
            assert_eq!(state["isCompacting"], true);
            assert!(agents
                .action("pi:prompt", &json!([{"message": "later"}]))
                .is_err());
            assert!(agents.action("pi:steer", &json!(["later"])).is_err());
            assert!(backend.prompt(json!({"message": "later"})).is_err());
            assert!(backend
                .steer(json!({"message": "later"}))
                .unwrap_err()
                .to_string()
                .contains("compacting"));
            assert!(backend.compact(None).is_err());
            if n == 1 {
                backend.rpc.request(
                    "test/complete",
                    json!({"threadId": "current", "turnId": id}),
                    Some(SYNC_TIMEOUT),
                )?;
                assert_eq!(request.join().unwrap()?, json!({"ok":true}));
            } else {
                agents.action("pi:abort", &json!([]))?;
                assert_eq!(
                    request.join().unwrap()?,
                    json!({"ok":false, "problem":"cancelled"})
                );
            }
            assert!(agent.confirmed_idle());
            assert_eq!(backend.state()?["isCompacting"], false);
            Ok(())
        })?;
    }
    for message in ["test failure", "request refused"] {
        assert_eq!(
            compact()?,
            json!({"ok":false, "problem":"failed", "detail":message})
        );
        assert!(agent.confirmed_idle());
    }
    assert_eq!(compact()?["problem"], "failed");
    assert!(!agent.busy());
    assert!(!backend.turn.busy());
    assert_eq!(backend.get_messages()?["messages"], json!([]));
    assert!(matches!(rx.recv_timeout(SYNC_TIMEOUT)?, Incoming::Closed));
    Ok(())
}
