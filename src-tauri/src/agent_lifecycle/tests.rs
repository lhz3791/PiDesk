use super::*;
use crate::{harness::HarnessId, tools::Tools};

fn registry() -> Result<(tempfile::TempDir, Arc<Agents>)> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("fixture.cjs");
    std::fs::write(&script, "")?;
    let agents = Agents::new(
        Default::default(),
        Arc::new(Tools::new(dir.path().into(), script)?),
    );
    Ok((dir, agents))
}

fn register(agents: &Agents, key: &str, harness: HarnessId, cwd: &str, age: u64) -> Arc<Agent> {
    let a = Agent::for_test(key.into(), harness, cwd.into(), Value::Null, None);
    a.ready.store(true, SeqCst);
    *a.touched.lock().unwrap() = Instant::now() - Duration::from_secs(age);
    agents
        .book
        .lock()
        .unwrap()
        .list
        .insert(key.into(), a.clone());
    a
}

#[test]
fn retention_keeps_recent_idle_per_harness_and_one_other_workspace() -> Result<()> {
    let (_dir, agents) = registry()?;
    register(&agents, "active", HarnessId::Pi, "/w", 300);
    agents.book.lock().unwrap().active = "active".into();
    let older_codex = register(&agents, "older", HarnessId::Codex, "/w", 60);
    let same_pi = register(&agents, "same", HarnessId::Pi, "/w", 40);
    let codex = register(&agents, "recent", HarnessId::Codex, "/w", 25);
    let oc = register(&agents, "oc", HarnessId::OpenCode, "/w", 20);
    let other = register(&agents, "other", HarnessId::OpenCode, "/other", 35);
    agents.reap();
    // older_codex is evicted (>30s and superseded by newer codex); same_pi, codex, oc, and other stay warm.
    assert!(older_codex.closed.load(SeqCst));
    assert!(!same_pi.closed.load(SeqCst));
    assert!(!codex.closed.load(SeqCst));
    assert!(!oc.closed.load(SeqCst));
    assert!(!other.closed.load(SeqCst));

    *oc.touched.lock().unwrap() = Instant::now() - WARM_HARNESS_GRACE;
    agents.reap();
    assert!(oc.closed.load(SeqCst));
    assert!(!codex.closed.load(SeqCst));
    Ok(())
}

#[test]
fn warm_session_yields_to_process_pressure_without_retiring_busy_or_pinned_agents() -> Result<()> {
    let (_dir, agents) = registry()?;
    register(&agents, "active", HarnessId::Pi, "/w", 60);
    agents.book.lock().unwrap().active = "active".into();
    let warm = register(&agents, "warm", HarnessId::Codex, "/w", 45);
    let busy = register(&agents, "busy", HarnessId::OpenCode, "/w", 180);
    busy.run.lock().unwrap().streaming = true;
    register(&agents, "pinned", HarnessId::Pi, "/w", 180);
    agents.retain(&json!(["pinned"]));
    register(&agents, "n1", HarnessId::Pi, "/w", 0);
    register(&agents, "n2", HarnessId::Pi, "/w", 0);
    register(&agents, "n3", HarnessId::Pi, "/w", 0);
    agents.reap();
    assert!(warm.closed.load(SeqCst));
    assert_eq!(agents.all().len(), 6);
    Ok(())
}

#[cfg(unix)]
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
    method === "thread/resume" ? {thread} : {};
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

#[cfg(unix)]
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
        agents.book.lock().unwrap().list.insert(agent.key(), agent.clone());
        agents.boot(&agent)?;
        Ok(agent)
    };

    let codex = boot(HarnessId::Codex, "t1")?;
    agents.book.lock().unwrap().active = codex.key();
    let switched_codex = agents.open(cwd, &json!({"sessionPath": "acp://codex/t2"}), false)?;
    assert_eq!(switched_codex["status"], "ready");
    assert_eq!(switched_codex["sessionPath"], "acp://codex/t2");
    assert_eq!(switched_codex["transcript"][0]["content"][0]["text"], "from-t2");
    assert_ne!(switched_codex["sessionKey"], "codex-1");

    let oc = boot(HarnessId::OpenCode, "ses_1")?;
    agents.book.lock().unwrap().active = oc.key();
    let switched_oc = agents.open(cwd, &json!({"sessionPath": "acp://opencode/ses_2"}), false)?;
    assert_eq!(switched_oc["status"], "ready");
    assert_eq!(switched_oc["sessionPath"], "acp://opencode/ses_2");
    assert_eq!(switched_oc["transcript"][0]["content"][0]["text"], "oc-ses_2");
    assert_ne!(switched_oc["sessionKey"], "opencode-1");

    agents.shutdown();
    let log = fs::read_to_string(dir.path().join("reuses"))?;
    assert_eq!(log, "co");
    Ok(())
}

#[cfg(unix)]
#[test]
fn superseded_open_cleans_up_child_without_hijacking_active() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let cli = dir.path().join("slow-cli");
    fs::write(
        &cli,
        r#"#!/usr/bin/env node
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (!id) return;
  const delay = method === "thread/resume" && params.threadId === "slow" ? 250 : 0;
  setTimeout(() => {
    const result = method === "initialize" ? {agentCapabilities: {}} :
      method === "thread/resume" ? {thread: {id: params.threadId, turns: []}} : {};
    console.log(JSON.stringify({jsonrpc: "2.0", id, result}));
  }, delay);
});
"#,
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let a = Agent::for_test(
        "winner".into(),
        HarnessId::Codex,
        cwd.into(),
        json!({"executable": cli, "protocol": "codex-app-server"}),
        Some("acp://codex/slow".into()),
    );
    let seq_at_start = agents.open_seq.fetch_add(1, SeqCst) + 1;
    // Simulate a newer open superseding this one before Phase 3 commits.
    let newer = register(&agents, "newer", HarnessId::Codex, cwd, 0);
    agents.book.lock().unwrap().active = newer.key();
    agents.open_seq.fetch_add(1, SeqCst);
    let res = agents.open_existing(
        a.clone(),
        None,
        crate::agent_open::OpenTarget {
            cwd,
            file: Some("acp://codex/slow"),
            defer: false,
            background: false,
            seq: Some(seq_at_start),
        },
    );
    assert_eq!(res.unwrap_err().to_string(), "Session switch superseded");
    assert_eq!(agents.active().unwrap().key(), "newer");
    agents.shutdown();
    Ok(())
}

#[test]
fn delete_sessions_removes_closed_acp_agent_and_hides_index_entry() -> Result<()> {
    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let session_ref = "acp://opencode/ses_dead";
    agents.acp_sessions.upsert(
        crate::session_index::IndexUpdate::Activity,
        crate::session_index::AcpSessionRecord {
            path: session_ref.into(),
            id: "ses_dead".into(),
            harness_id: "opencode".into(),
            cwd: cwd.into(),
            name: Some("Stale".into()),
            created: "2026-01-01T00:00:00Z".into(),
            modified: "2026-01-01T00:00:00Z".into(),
            message_count: 1,
            first_message: "hi".into(),
        },
    );
    let dead = Agent::for_test(
        "dead-oc".into(),
        HarnessId::OpenCode,
        cwd.into(),
        Value::Null,
        Some(session_ref.into()),
    );
    dead.closed.store(true, SeqCst);
    {
        let mut book = agents.book.lock().unwrap();
        book.list.insert(dead.key(), dead.clone());
        book.pinned.insert(dead.key());
    }

    let result = agents.action("pi:delete-sessions", &json!([[session_ref]]))?;
    assert_eq!(result["deleted"], json!([session_ref]));
    assert!(agents.acp_sessions.list(cwd).is_empty());
    assert!(agents.find(Some(session_ref)).is_none());
    Ok(())
}

#[cfg(unix)]
#[test]
fn codex_writer_locks_prefer_holder_stop_idle_holder_and_wait_for_stopping() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let lock_dir = dir.path().join("locks");
    fs::create_dir_all(&lock_dir)?;
    let cli = dir.path().join("mock-codex-locks");
    fs::write(
        &cli,
        format!(
            r#"#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const lockDir = {lock_dir};
const spawnLog = {spawn_log};
fs.appendFileSync(spawnLog, String(process.pid) + "\n");
function isAlive(pid) {{
  try {{ process.kill(pid, 0); return true; }} catch (e) {{ return e && e.code !== "ESRCH"; }}
}}
function acquire(tid) {{
  const file = path.join(lockDir, tid + ".pid");
  if (fs.existsSync(file)) {{
    const owner = Number(fs.readFileSync(file, "utf8").trim());
    if (owner && owner !== process.pid && isAlive(owner)) {{
      return false;
    }}
  }}
  fs.writeFileSync(file, String(process.pid));
  return true;
}}
require("node:readline").createInterface({{input: process.stdin}}).on("line", line => {{
  const {{id, method, params}} = JSON.parse(line);
  if (!id) return;
  if (method === "initialize") {{
    console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{agentCapabilities: {{}}}}}}));
    return;
  }}
  if (method === "model/list") {{
    console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{data: []}}}}));
    return;
  }}
  if (method === "thread/resume") {{
    const tid = params.threadId;
    if (!acquire(tid)) {{
      console.log(JSON.stringify({{jsonrpc: "2.0", id, error: {{code: -32600, message: "thread " + tid + " already has an active writer"}}}}));
      return;
    }}
    console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{thread: {{id: tid, turns: [{{items: [{{type: "agentMessage", text: "from-" + tid}}]}}]}}}}}}));
    return;
  }}
  // Intentionally keep the lock file on thread/unsubscribe until process exit.
  console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{}}}}));
}});
"#,
            lock_dir = serde_json::to_string(lock_dir.to_str().unwrap())?,
            spawn_log = serde_json::to_string(dir.path().join("spawns").to_str().unwrap())?,
        ),
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let spawns = || -> usize {
        fs::read_to_string(dir.path().join("spawns"))
            .unwrap_or_default()
            .lines()
            .count()
    };
    let boot = |key: &str, tid: &str| -> Result<Arc<Agent>> {
        let agent = Agent::for_test(
            key.into(),
            HarnessId::Codex,
            cwd.into(),
            json!({"executable": cli, "protocol": "codex-app-server"}),
            Some(format!("acp://codex/{tid}")),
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

    // 1. Prefer the lock-holding Codex process over a newer active sibling.
    let c1 = boot("codex-1", "t1")?;
    agents.book.lock().unwrap().active = c1.key();
    let to_t2 = agents.open(cwd, &json!({"sessionPath": "acp://codex/t2"}), false)?;
    assert_eq!(to_t2["status"], "ready");
    assert_eq!(to_t2["sessionPath"], "acp://codex/t2");
    assert!(c1.holds_session_lock("acp://codex/t1"));

    let c2 = boot("codex-2", "t3")?;
    c2.touch();
    agents.book.lock().unwrap().active = c2.key();
    let before_reuse = spawns();
    let back_to_t1 = agents.open(cwd, &json!({"sessionPath": "acp://codex/t1"}), false)?;
    assert_eq!(back_to_t1["status"], "ready");
    assert_eq!(back_to_t1["sessionPath"], "acp://codex/t1");
    assert_eq!(spawns(), before_reuse);

    let prepare_mock = |key: String, harness: HarnessId, cwd: &str, file: Option<&str>| -> Result<Arc<Agent>> {
        Ok(Agent::for_test(
            key,
            harness,
            cwd.into(),
            json!({"executable": cli, "protocol": "codex-app-server"}),
            file.map(str::to_owned),
        ))
    };

    // 2. Background/split open stops an idle unpinned holder to release the lock.
    let to_t4 = agents.open(cwd, &json!({"sessionPath": "acp://codex/t4"}), false)?;
    assert_eq!(to_t4["status"], "ready");
    assert!(c1.holds_session_lock("acp://codex/t1"));
    agents.book.lock().unwrap().active = c2.key();
    let bg_open = agents.open_with(
        cwd,
        &json!({"sessionPath": "acp://codex/t1"}),
        true,
        prepare_mock,
    )?;
    assert_eq!(bg_open["status"], "ready");
    assert_eq!(bg_open["sessionPath"], "acp://codex/t1");
    assert!(c1.closed.load(SeqCst));
    assert!(spawns() > before_reuse);

    // 3. Foreground open waits for an in-flight stopping holder before spawning.
    let holder = agents.find(Some("acp://codex/t1")).unwrap();
    let gate = agents.detach_for_stop_locked(&holder);
    let agents_bg = agents.clone();
    let stopper = thread::spawn(move || {
        thread::sleep(Duration::from_millis(150));
        agents_bg.finish_detached_stop(&holder, &gate);
    });
    let reopened = agents.open_with(
        cwd,
        &json!({"sessionPath": "acp://codex/t1"}),
        false,
        prepare_mock,
    )?;
    stopper.join().unwrap();
    assert_eq!(reopened["status"], "ready");
    assert_eq!(reopened["sessionPath"], "acp://codex/t1");

    agents.shutdown();
    Ok(())
}

#[cfg(unix)]
#[test]
fn codex_external_and_pinned_writer_locks_fail_fast_without_retry_or_fallback_spawn() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};

    let (dir, agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    let lock_dir = dir.path().join("locks");
    fs::create_dir_all(&lock_dir)?;
    // Hold t_ext with our own live PID to simulate an external Codex CLI / Desktop process.
    fs::write(lock_dir.join("t_ext.pid"), format!("{}", std::process::id()))?;
    let resume_log = dir.path().join("resumes");
    let spawn_log = dir.path().join("spawns");
    let cli = dir.path().join("mock-codex-ext-lock");
    fs::write(
        &cli,
        format!(
            r#"#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const lockDir = {lock_dir};
const resumeLog = {resume_log};
const spawnLog = {spawn_log};
fs.appendFileSync(spawnLog, String(process.pid) + "\n");
function isAlive(pid) {{
  try {{ process.kill(pid, 0); return true; }} catch (e) {{ return e && e.code !== "ESRCH"; }}
}}
function acquire(tid) {{
  const file = path.join(lockDir, tid + ".pid");
  if (fs.existsSync(file)) {{
    const owner = Number(fs.readFileSync(file, "utf8").trim());
    if (owner && owner !== process.pid && isAlive(owner)) return false;
  }}
  fs.writeFileSync(file, String(process.pid));
  return true;
}}
require("node:readline").createInterface({{input: process.stdin}}).on("line", line => {{
  const {{id, method, params}} = JSON.parse(line);
  if (!id) return;
  if (method === "initialize") {{
    console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{agentCapabilities: {{}}}}}}));
    return;
  }}
  if (method === "model/list") {{
    console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{data: []}}}}));
    return;
  }}
  if (method === "thread/resume") {{
    const tid = params.threadId;
    fs.appendFileSync(resumeLog, tid + "\n");
    if (!acquire(tid)) {{
      process.stderr.write("\x1b[2m2026-12-22T14:42:59.875Z\x1b[0m \x1b[31mERROR\x1b[0m codex_core: thread " + tid + " already has an active writer\n");
      console.log(JSON.stringify({{jsonrpc: "2.0", id, error: {{code: -32600, message: "thread " + tid + " already has an active writer"}}}}));
      return;
    }}
    console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{thread: {{id: tid, turns: []}}}}}}));
    return;
  }}
  console.log(JSON.stringify({{jsonrpc: "2.0", id, result: {{}}}}));
}});
"#,
            lock_dir = serde_json::to_string(lock_dir.to_str().unwrap())?,
            resume_log = serde_json::to_string(resume_log.to_str().unwrap())?,
            spawn_log = serde_json::to_string(spawn_log.to_str().unwrap())?,
        ),
    )?;
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755))?;
    let count_lines = |p: &std::path::Path| -> usize {
        fs::read_to_string(p)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let count_for = |p: &std::path::Path, target: &str| -> usize {
        fs::read_to_string(p)
            .unwrap_or_default()
            .lines()
            .filter(|l| *l == target)
            .count()
    };
    let prepare_mock = |key: String, harness: HarnessId, cwd: &str, file: Option<&str>| -> Result<Arc<Agent>> {
        Ok(Agent::for_test(
            key,
            harness,
            cwd.into(),
            json!({"executable": cli, "protocol": "codex-app-server"}),
            file.map(str::to_owned),
        ))
    };
    let boot = |key: &str, tid: &str| -> Result<Arc<Agent>> {
        let agent = prepare_mock(key.into(), HarnessId::Codex, cwd, Some(&format!("acp://codex/{tid}")))?;
        agents.book.lock().unwrap().list.insert(agent.key(), agent.clone());
        agents.boot(&agent)?;
        Ok(agent)
    };

    // 1. External lock conflict while reusing an active idle Codex child:
    //    exactly 1 resume attempt, no fallback spawn, dirtied child retired cleanly.
    let c_ext = boot("codex-ext", "t_ok")?;
    agents.book.lock().unwrap().active = c_ext.key();
    let spawns_before = count_lines(&spawn_log);
    let err_res = agents.open_with(
        cwd,
        &json!({"sessionPath": "acp://codex/t_ext"}),
        false,
        prepare_mock,
    )?;
    assert_eq!(err_res["status"], "error");
    assert!(err_res["message"]
        .as_str()
        .unwrap_or_default()
        .contains("already has an active writer"));
    assert_eq!(count_for(&resume_log, "t_ext"), 1);
    assert_eq!(count_lines(&spawn_log), spawns_before);
    assert!(c_ext.closed.load(SeqCst));
    assert!(agents.find(Some("acp://codex/t_ok")).is_none());

    // 2. Pinned live Codex child holds t_pinned_old (while currently on t_pinned_cur):
    //    fail immediately without disturbing an idle sibling or spawning a new process.
    let pinned = boot("codex-pinned", "t_pinned_old")?;
    agents.book.lock().unwrap().active = pinned.key();
    let moved = agents.open_with(
        cwd,
        &json!({"sessionPath": "acp://codex/t_pinned_cur"}),
        false,
        prepare_mock,
    )?;
    assert_eq!(moved["status"], "ready");
    assert!(pinned.holds_session_lock("acp://codex/t_pinned_old"));
    let idle = boot("codex-idle", "t_idle")?;
    {
        let mut book = agents.book.lock().unwrap();
        book.pinned.insert(pinned.key());
        book.active = idle.key();
    }
    let spawns_before_pinned = count_lines(&spawn_log);
    let blocked = agents.open_with(
        cwd,
        &json!({"sessionPath": "acp://codex/t_pinned_old"}),
        false,
        prepare_mock,
    )?;
    assert_eq!(blocked["status"], "error");
    assert!(blocked["message"]
        .as_str()
        .unwrap_or_default()
        .contains("already has an active writer"));
    assert_eq!(count_lines(&spawn_log), spawns_before_pinned);
    assert!(!idle.closed.load(SeqCst));
    assert!(!pinned.closed.load(SeqCst));

    agents.shutdown();
    Ok(())
}
