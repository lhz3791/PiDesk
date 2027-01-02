//! Exercise the native side of the bridge without launching a WebView, reading
//! the user's sessions, or asking a provider to perform a real turn.
use crate::{
    agent::idle,
    git,
    rpc::{Incoming, Rpc},
    runs::Run,
    service::Service,
};
use anyhow::Result;
use serde_json::json;
use std::{fs, process::Command, time::Duration};

#[test]
fn retirement_requires_positive_idle_evidence() {
    for state in [
        json!({}),
        json!({"isStreaming":true}),
        json!({"isStreaming":false,"isCompacting":true}),
        json!({"isStreaming":false,"pendingMessageCount":1}),
    ] {
        assert!(!idle(&state));
    }
    assert!(idle(
        &json!({"isStreaming":false,"pendingMessageCount":0,"isCompacting":false})
    ));
    let mut run = Run::default();
    run.dialogs.insert("select".into());
    assert!(run.busy());
    run.dialogs.clear();
    run.submitting = true;
    assert!(run.busy());
    run.submitting = false;
    run.compacting = true;
    assert!(run.busy());
    run.compacting = false;
    run.replaying = true;
    assert!(run.busy());
    run.replaying = false;
    assert!(!run.busy());
}

#[test]
fn native_git_status_history_and_literal_paths() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let run = |args: &[&str]| {
        let result = Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .unwrap();
        assert!(result.status.success(), "{:?}", result.stderr);
    };
    run(&["init", "-q", "-b", "main"]);
    let name = "file [a] 中文.txt";
    fs::write(root.join(name), "original\n")?;
    run(&["add", "."]);
    run(&[
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=test@invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-qm",
        "sample",
    ]);
    fs::write(root.join(name), "original\nnext\n")?;
    let status = git::call("pi:git-status", root, &json!([root]))?;
    assert_eq!(status["branch"], "main");
    assert_eq!(status["changes"][0]["additions"], 1);
    let diff = git::call("pi:git-diff", root, &json!([root, name]))?;
    assert!(diff["diff"].as_str().unwrap().contains("+next"));
    let commits = git::call("pi:git-log", root, &json!([root]))?;
    let hash = &commits[0]["hash"];
    let changes = git::call("pi:git-commit-files", root, &json!([root, hash]))?;
    assert_eq!(changes[0]["path"], name);
    assert_eq!(changes[0]["status"], "added");
    assert!(git::call("pi:git-show", root, &json!([root, "--all", name])).is_err());
    assert!(git::call("pi:git-diff", root, &json!([root, "../file"])).is_err());
    Ok(())
}

#[test]
fn git_log_search_reaches_older_commits_and_pages_matches() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(root)
            .args([
                "-c",
                "user.name=测试 Author",
                "-c",
                "user.email=test@invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{:?}", output.stderr);
    };
    git(&["init", "-q", "-b", "main"]);
    assert_eq!(git::call("pi:git-log", root, &json!([root]))?, json!([]));
    git(&["commit", "--allow-empty", "-qm", "修复 [UI] --all"]);
    for i in 1..=31 {
        git(&["commit", "--allow-empty", "-qm", &format!("change {i}")]);
    }
    let recent = git::call("pi:git-log", root, &json!([root]))?;
    assert_eq!(recent.as_array().unwrap().len(), 30);
    let first_page = git::call(
        "pi:git-log",
        root,
        &json!([root, {"query":"","offset":0,"limit":51}]),
    )?;
    let first_page = first_page.as_array().unwrap();
    assert_eq!(first_page.len(), 32);
    assert_eq!(first_page[0]["subject"], "change 31");
    assert_eq!(first_page[31]["subject"], "修复 [UI] --all");
    let tail_page = git::call(
        "pi:git-log",
        root,
        &json!([root, {"query":"","offset":30,"limit":51}]),
    )?;
    let tail_page = tail_page.as_array().unwrap();
    assert_eq!(tail_page.len(), 2);
    assert_eq!(tail_page[0]["subject"], "change 1");
    assert_eq!(tail_page[1]["subject"], "修复 [UI] --all");
    assert_eq!(
        git::call(
            "pi:git-log",
            root,
            &json!([root, {"query":"","offset":100,"limit":51}]),
        )?,
        json!([])
    );
    let search = |query: &str, offset: usize| {
        git::call(
            "pi:git-log",
            root,
            &json!([root, {"query":query,"offset":offset,"limit":2}]),
        )
    };
    let oldest = search(" 修复 [ui] ", 0)?;
    assert_eq!(oldest[0]["subject"], "修复 [UI] --all");
    let hash = oldest[0]["hash"].as_str().unwrap().to_uppercase();
    assert_eq!(search(&hash[..12], 0)?, oldest);
    assert_eq!(search("--all", 0)?, oldest);
    assert_eq!(search(".*", 0)?, json!([]));
    assert_eq!(search("测试 AUTHOR", 0)?.as_array().unwrap().len(), 2);
    assert_eq!(search("change", 2)?[0]["subject"], "change 29");
    assert_eq!(search("change", 31)?, json!([]));
    Ok(())
}

#[test]
fn tool_runs_once_and_private_calls_are_not_exposed() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let script = temp.path().join("tool.cjs");
    fs::write(
        &script,
        r#"const cmd=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify({data:{locale:'en',pid:process.pid,channel:cmd.channel}}))"#,
    )?;
    let service = Service::start(script, temp.path().into(), None)?;
    // UI settings run natively in Rust without spawning the Node helper.
    let ui = service.call("pi:get-ui-settings", &json!([]))?;
    assert_eq!(ui["locale"], "zh");
    let first = service.call("pi:mcp-list", &json!([]))?;
    let next = service.call("pi:mcp-list", &json!([]))?;
    assert_eq!(first["channel"], "pi:mcp-list");
    assert_ne!(first["pid"], next["pid"]);
    assert!(service.call("prepare", &json!([])).is_err());
    assert!(service.call("pi:files-list", &json!(["/"])).is_err());
    service.shutdown();
    Ok(())
}

#[test]
fn blank_launch_stays_dormant_until_one_wake() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let script = temp.path().join("prepare.cjs");
    fs::write(
        &script,
        r#"
const fs = require('fs');
if (process.argv.includes('--mode')) {
  fs.appendFileSync('boots', 'x');
  require('readline').createInterface({input:process.stdin}).on('line', line => {
    const cmd = JSON.parse(line);
    console.log(JSON.stringify({type:'response',id:cmd.id,success:true,
      data:{isStreaming:false,isCompacting:false,pendingMessageCount:0,messageCount:0,sessionFile:'blank.jsonl'}}));
  });
} else {
  fs.readFileSync(0);
  console.log(JSON.stringify({data:{runtime:{nodePath:process.execPath,cliPath:__filename}}}));
}"#,
    )?;
    let tools = crate::tools::Tools::new(temp.path().into(), script)?;
    let agents = crate::agent::Agents::new(Default::default(), std::sync::Arc::new(tools));
    let answer = agents.open(temp.path().to_str().unwrap(), &json!({"defer":true}), false)?;
    let a = agents.active().unwrap();
    assert_eq!(answer["dormant"], true);
    assert_eq!(a.describe()?["dormant"], true);
    assert!(a.client().is_err());
    assert!(!temp.path().join("boots").exists());
    assert!(agents.wake()?);
    assert!(!agents.wake()?);
    assert_eq!(a.describe()?["status"], "ready");
    assert_eq!(a.describe()?["sessionKey"], answer["sessionKey"]);
    assert_eq!(fs::read_to_string(temp.path().join("boots"))?, "x");
    agents.shutdown();
    Ok(())
}

#[test]
fn rpc_correlates_reordered_replies_and_flushes_before_dialogs() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let cli = temp.path().join("fixture.cjs");
    fs::write(
        &cli,
        r#"
const queue=[];
const emit = v => console.log(JSON.stringify(v));
require('readline').createInterface({input:process.stdin}).on('line', line=>{
 const cmd=JSON.parse(line);
 queue.push(cmd);
 if(queue.length===2){
  emit({type:'agent_start'});
  emit({type:'extension_ui_request',method:'confirm',id:'ask'});
  for(const {id,type} of queue.reverse()) emit({type:'response',id,success:true,data:type});
 }
});"#,
    )?;
    let (rpc, rx) = Rpc::spawn(
        temp.path(),
        &json!({"nodePath":"node","cliPath":cli}),
        false,
        None,
        &crate::tools::Tools::new(temp.path().into(), cli.clone())?,
    )?;
    assert!(rpc.idle_hint.is_none());
    std::thread::scope(|scope| {
        let a = scope.spawn(|| rpc.request(json!({"type":"get_state"})));
        let b = scope.spawn(|| rpc.request(json!({"type":"get_messages"})));
        assert_eq!(a.join().unwrap().unwrap(), "get_state");
        assert_eq!(b.join().unwrap().unwrap(), "get_messages");
    });
    let timeout = Duration::from_secs(3);
    assert!(
        matches!(rx.recv_timeout(timeout)?,Incoming::Batch(events) if events[0]["type"]=="agent_start")
    );
    assert!(matches!(rx.recv_timeout(timeout)?,Incoming::Dialog(v) if v["id"]=="ask"));
    rpc.stop();
    assert!(rpc.ended());
    assert!(rpc.probe().is_err());
    Ok(())
}

#[test]
fn abort_overtakes_compaction_before_the_prompt_is_acknowledged() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let cli = temp.path().join("compact.cjs");
    fs::write(
        &cli,
        r#"
const emit = v => console.log(JSON.stringify(v));
const reply = (cmd,data) => emit({type:'response',command:cmd.type,id:cmd.id,success:true,data});
let pending;
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const cmd=JSON.parse(line);
 if(cmd.type==='prompt'||cmd.type==='compact'){
   pending=cmd;
   emit({type:'compaction_start',reason:cmd.type==='prompt'?'threshold':'manual'});
 }else if(cmd.type==='abort'){
   emit({type:'compaction_end',aborted:true});
   reply(pending,{disposition:'started'});
   pending=undefined;
   reply(cmd,{});
 }else reply(cmd,{isStreaming:false,isCompacting:!!pending});
});"#,
    )?;
    let (rpc, rx) = Rpc::spawn(
        temp.path(),
        &json!({"nodePath":"node","cliPath":cli}),
        false,
        None,
        &crate::tools::Tools::new(temp.path().into(), cli.clone())?,
    )?;
    for command in ["prompt", "compact"] {
        std::thread::scope(|scope| -> Result<()> {
            let pending = scope.spawn(|| rpc.request(json!({"type":command})));
            let timeout = Duration::from_secs(3);
            assert!(
                matches!(rx.recv_timeout(timeout)?, Incoming::Batch(events) if events[0]["type"]=="compaction_start")
            );
            assert!(!idle(&rpc.probe()?));
            rpc.request(json!({"type":"abort"}))?;
            assert!(
                matches!(rx.recv_timeout(timeout)?, Incoming::Batch(events) if events[0]["type"]=="compaction_end" && events[0]["aborted"]==true)
            );
            pending.join().unwrap()?;
            assert!(idle(&rpc.probe()?));
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn idle_process_reuses_same_workspace_session_without_restarting() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let script = temp.path().join("reuse.cjs");
    fs::write(
        &script,
        r#"
const fs = require('fs');
if (process.argv.includes('--mode')) {
  fs.appendFileSync('boots', 'x');
  let sessionFile = 'first.jsonl';
  let messageCount = 1;
  require('readline').createInterface({input:process.stdin}).on('line', line => {
    const cmd = JSON.parse(line);
    if (cmd.type === 'new_session') {
      fs.appendFileSync('cmds', 'new\n');
      sessionFile = 'second.jsonl';
      messageCount = 0;
      console.log(JSON.stringify({type:'response',id:cmd.id,success:true,data:{cancelled:false}}));
    } else if (cmd.type === 'get_messages') {
      console.log(JSON.stringify({type:'response',id:cmd.id,success:true,data:{messages:[]}}));
    } else {
      console.log(JSON.stringify({type:'response',id:cmd.id,success:true,
        data:{isStreaming:false,isCompacting:false,pendingMessageCount:0,messageCount,sessionFile}}));
    }
  });
} else {
  fs.readFileSync(0);
  console.log(JSON.stringify({data:{runtime:{nodePath:process.execPath,cliPath:__filename},approve:true}}));
}"#,
    )?;
    let tools = crate::tools::Tools::new(temp.path().into(), script)?;
    let agents = crate::agent::Agents::new(Default::default(), std::sync::Arc::new(tools));
    let cwd = temp.path().to_str().unwrap();

    let first = agents.open(cwd, &json!({}), false)?;
    assert_eq!(first["status"], "ready");
    let reused = agents.open(cwd, &json!({}), false)?;
    assert_eq!(reused["status"], "ready");
    // Reused the same live process without spawning a second one, while
    // assigning a fresh sessionKey so renderer snapshots never collide.
    assert_ne!(first["sessionKey"], reused["sessionKey"]);
    assert_eq!(reused["state"]["sessionFile"], "second.jsonl");
    assert_eq!(fs::read_to_string(temp.path().join("boots"))?, "x");
    assert_eq!(fs::read_to_string(temp.path().join("cmds"))?, "new\n");
    agents.shutdown();
    Ok(())
}

#[test]
fn manual_restart_reloads_only_the_current_idle_agent() -> Result<()> {
    use std::sync::Arc;

    let temp = tempfile::tempdir()?;
    let cwd = temp.path().to_str().unwrap();
    let script = temp.path().join("restart.cjs");
    fs::write(
        &script,
        r#"
const fs = require('fs');
if (process.argv.includes('--mode')) {
  const index = process.argv.indexOf('--session');
  const sessionFile = index === -1 ? undefined : process.argv[index + 1];
  const config = fs.readFileSync('config', 'utf8');
  require('readline').createInterface({input:process.stdin}).on('line', line => {
    const cmd = JSON.parse(line);
    const data = cmd.type === 'get_messages' ? {messages:[]} :
      {isStreaming:false,messageCount:sessionFile ? 1 : 0,sessionFile,config};
    console.log(JSON.stringify({type:'response',id:cmd.id,success:true,data}));
  });
} else {
  const call = JSON.parse(fs.readFileSync(0,'utf8'));
  const runtime = call.runtime ?? {nodePath:process.execPath,cliPath:__filename,probe:process.pid};
  console.log(JSON.stringify({data:{runtime}}));
}"#,
    )?;
    let tools = crate::tools::Tools::new(temp.path().into(), script)?;
    let mut agents = crate::agent::Agents::new(Default::default(), Arc::new(tools));
    Arc::get_mut(&mut agents).unwrap().sessions =
        crate::sessions::Sessions::with_root(temp.path().join("sessions"));
    let dir = agents.sessions.dir(cwd);
    fs::create_dir_all(&dir)?;
    let path = dir.join("saved.jsonl");
    fs::write(&path, "original history")?;
    fs::write(temp.path().join("config"), "before")?;
    let first = agents.open(cwd, &json!({"sessionPath":path}), false)?;
    let active = agents.active().unwrap();
    let peer = agents.open(cwd, &json!({}), true)?;
    let other = agents
        .all()
        .into_iter()
        .find(|a| a.key() != active.key())
        .unwrap();
    other.run.lock().unwrap().streaming = true;
    assert!(agents
        .restart_agent(peer["sessionKey"].as_str().unwrap())
        .is_err());
    active.run.lock().unwrap().submitting = true;
    assert!(agents.restart_agent(&active.key()).is_err());
    active.run.lock().unwrap().submitting = false;
    assert_eq!(active.state()?["config"], "before");

    fs::write(temp.path().join("config"), "after")?;
    let restarted = agents.restart_agent(&active.key())?;
    assert_eq!(restarted["status"], "ready");
    assert_eq!(restarted["sessionKey"], first["sessionKey"]);
    assert_eq!(restarted["state"]["sessionFile"], json!(path));
    assert_eq!(restarted["state"]["config"], "after");
    assert_ne!(restarted["runtime"]["probe"], first["runtime"]["probe"]);
    assert_eq!(fs::read_to_string(&path)?, "original history");
    assert!(active.client().is_err());
    assert!(!agents.is_active(&active));
    assert_eq!(other.state()?["config"], "before");
    other.run.lock().unwrap().streaming = false;
    // A new session's reserved path has no file yet and must not be passed
    // back to pi as a saved session on restart.
    let blank = agents.open(cwd, &json!({}), false)?;
    let blank_agent = agents.active().unwrap();
    let reserved = dir.join("unsaved.jsonl");
    *blank_agent.path.lock().unwrap() = Some(reserved.to_str().unwrap().to_owned());
    let fresh = agents.restart_agent(&blank_agent.key())?;
    assert_eq!(fresh["status"], "ready");
    assert_eq!(fresh["sessionKey"], blank["sessionKey"]);
    assert_eq!(fresh["state"]["messageCount"], 0);
    assert!(!reserved.exists());
    agents.shutdown();
    Ok(())
}

#[test]
fn manual_restart_reloads_codex_blank_and_saved_sessions() -> Result<()> {
    use crate::{agent::Agents, service::Events, tools::Tools};
    use std::sync::Arc;
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("mock-codex.mjs");
    fs::write(
        &script,
        r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const cwd = process.cwd();
let seq = 0;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { codexHome: cwd } });
  } else if (msg.method === "model/list") {
    send({ id: msg.id, result: { data: [] } });
  } else if (msg.method === "accountSession/list") {
    send({ id: msg.id, result: { activeSessionId: "s1", sessions: [{ sessionId: "s1", isActive: true }] } });
  } else if (msg.method === "account/read") {
    send({ id: msg.id, result: { requiresOpenaiAuth: false, account: null } });
  } else if (msg.method === "thread/delete" || msg.method === "thread/unsubscribe") {
    send({ id: msg.id, result: {} });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: `thr_fresh_${++seq}`, cwd, preview: "" }, model: "gpt-test", modelProvider: "openai" } });
  } else if (msg.method === "thread/resume") {
    send({ id: msg.id, result: { thread: { id: msg.params.threadId, cwd, name: "Saved", turns: [
      { status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "hi" }] }, { type: "agentMessage", text: "hello" }] }
    ] }, model: "gpt-test", modelProvider: "openai" } });
  }
});
"#,
    )?;
    let wrapper = dir.path().join("codex");
    fs::write(&wrapper, format!("#!/bin/sh\nexec node \"{}\"\n", script.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755))?;
    }

    let make_agent = |key: &str, cwd: &str, file: Option<&str>| -> Arc<crate::agent::Agent> {
        crate::agent::Agent::for_test(
            key.to_owned(),
            crate::harness::HarnessId::Codex,
            cwd.to_owned(),
            json!({
                "executable": wrapper.to_string_lossy(),
                "protocol": "codex-app-server",
            }),
            file.map(str::to_owned),
        )
    };

    let agents = Agents::new(Events::default(), Arc::new(Tools::new(dir.path().into(), script.clone())?));
    let cwd = dir.path().to_str().unwrap();

    // Blank session (`messageCount == 0`) drops old ref on restart.
    let blank = make_agent("cx-blank", cwd, None);
    {
        let mut book = agents.book.lock().unwrap();
        book.active = "cx-blank".to_owned();
        book.list.insert("cx-blank".to_owned(), blank.clone());
    }
    assert_eq!(agents.boot(&blank)?["status"], "ready");
    let mut seen_blank_file = Some("should-be-cleared");
    let blank_restarted = agents.restart_agent_with("cx-blank", |_h, c, f| {
        seen_blank_file = f.map(|_| "kept");
        Ok(make_agent("cx-blank", c, f))
    })?;
    assert_eq!(blank_restarted["status"], "ready");
    assert_eq!(blank_restarted["sessionKey"], "cx-blank");
    assert!(seen_blank_file.is_none());

    // Saved session (`messageCount > 0`) preserves and resumes its `acp://codex/...` ref.
    let saved_ref = "acp://codex/thr_saved";
    let saved = make_agent("cx-saved", cwd, Some(saved_ref));
    {
        let mut book = agents.book.lock().unwrap();
        book.active = "cx-saved".to_owned();
        book.list.insert("cx-saved".to_owned(), saved.clone());
    }
    assert_eq!(agents.boot(&saved)?["status"], "ready");
    let mut resumed_ref = None;
    let saved_restarted = agents.restart_agent_with("cx-saved", |_h, c, f| {
        resumed_ref = f.map(str::to_owned);
        Ok(make_agent("cx-saved", c, f))
    })?;
    assert_eq!(saved_restarted["status"], "ready");
    assert_eq!(resumed_ref.as_deref(), Some(saved_ref));
    assert_eq!(saved_restarted["state"]["sessionFile"], saved_ref);

    agents.shutdown();
    Ok(())
}
