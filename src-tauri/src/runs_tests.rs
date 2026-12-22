use super::*;
use crate::{service::Events, tools::Tools};

#[test]
fn recovery_does_not_hold_switch_during_preflight() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let script = temp.path().join("fixture.cjs");
    fs::write(
        &script,
        r#"
const emit = v => console.log(JSON.stringify(v));
if (!process.argv.includes('--mode')) {
  require('fs').readFileSync(0);
  emit({data:{runtime:{nodePath:process.execPath, cliPath:__filename}}});
} else {
  let pending;
  const reply = (cmd, data) => emit({type:'response',id:cmd.id,success:true,data});
  require('readline').createInterface({input:process.stdin}).on('line', line => {
    const cmd = JSON.parse(line);
    if (cmd.type === 'prompt') {
      pending = cmd;
      emit({type:'compaction_start',reason:'threshold'});
      setTimeout(() => process.exit(1), 8000).unref();
    } else if (cmd.type === 'get_state' && pending) {
      return; // A stalled status query must not stop the agent or its prompt.
    } else if (cmd.type === 'abort') {
      emit({type:'compaction_end',aborted:true});
      reply(pending,{disposition:'handled'});
      pending = undefined;
      reply(cmd,{});
    } else reply(cmd,{isStreaming:false,isCompacting:false,pendingMessageCount:0});
  });
}"#,
    )?;
    let tools = Tools::new(temp.path().into(), script)?;
    let agents = Agents::new(Events::default(), Arc::new(tools));
    let status = agents.open(temp.path().to_str().unwrap(), &json!({}), false)?;
    assert_eq!(status["status"], "ready");
    let a = agents.active().unwrap();
    thread::scope(|scope| -> Result<()> {
        scope.spawn(|| {
            agents.replay(
                &a,
                &json!({"streaming":true}),
                agents.switch.lock().unwrap(),
            )
        });
        let start = Instant::now();
        while !a.run.lock().unwrap().compacting {
            anyhow::ensure!(
                start.elapsed() < Duration::from_secs(3),
                "missing compaction"
            );
            thread::sleep(Duration::from_millis(5));
        }
        let switch_available = agents.switch.try_lock().is_ok();
        assert!(a.run.lock().unwrap().replaying);
        assert!(a.describe().is_err());
        assert!(!a.client()?.ended());
        agents.action("pi:abort", &json!([]))?;
        assert!(switch_available);
        Ok(())
    })?;
    assert!(!a.run.lock().unwrap().replaying);
    assert_eq!(a.describe()?["status"], "ready");
    agents.shutdown();
    Ok(())
}

#[test]
fn fork_and_revert_stop_active_run_first() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let session = temp.path().join("demo.jsonl");
    fs::write(&session, "{\"type\":\"session\",\"id\":\"s1\"}\n")?;
    let script = temp.path().join("fixture.cjs");
    fs::write(
        &script,
        format!(
            r#"
const sessionFile = {};
const emit = v => console.log(JSON.stringify(v));
if (!process.argv.includes('--mode')) {{
  const input = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  if (input.channel === 'cut') emit({{data:{{text:'hello'}}}});
  else emit({{data:{{runtime:{{nodePath:process.execPath, cliPath:__filename}}}}}});
}} else {{
  let streaming = false;
  let pending = 0;
  let aborts = 0;
  const reply = (cmd, data) => emit({{type:'response',id:cmd.id,success:true,data}});
  require('readline').createInterface({{input:process.stdin}}).on('line', line => {{
    const cmd = JSON.parse(line);
    if (cmd.type === 'prompt') {{
      streaming = true;
      pending = 1;
      emit({{type:'agent_start'}});
      emit({{type:'queue_update',steering:['follow'],followUp:[]}});
      reply(cmd, {{disposition:'started'}});
    }} else if (cmd.type === 'clear_queue') {{
      pending = 0;
      emit({{type:'queue_update',steering:[],followUp:[]}});
      reply(cmd, {{steering:[],followUp:[]}});
    }} else if (cmd.type === 'abort') {{
      aborts += 1;
      streaming = false;
      emit({{type:'agent_settled',aborted:true}});
      reply(cmd, {{}});
    }} else if (cmd.type === 'fork') {{
      reply(cmd, {{text:'hello',cancelled:false,aborts}});
    }} else if (cmd.type === 'get_entries') {{
      reply(cmd, {{entries:[{{id:'e1',type:'message',message:{{role:'user',content:'hello'}}}}]}});
    }} else if (cmd.type === 'switch_session') {{
      reply(cmd, {{cancelled:false}});
    }} else {{
      reply(cmd, {{sessionFile,isStreaming:streaming,isCompacting:false,pendingMessageCount:pending}});
    }}
  }});
}}"#,
            serde_json::to_string(&session.to_string_lossy().as_ref())?
        ),
    )?;
    let tools = Tools::new(temp.path().into(), script)?;
    let agents = Agents::new(Events::default(), Arc::new(tools));
    let status = agents.open(temp.path().to_str().unwrap(), &json!({}), false)?;
    assert_eq!(status["status"], "ready");
    let a = agents.active().unwrap();

    agents.action("pi:prompt", &json!([{"message":"hello"}]))?;
    let start = Instant::now();
    while !a.run.lock().unwrap().streaming {
        anyhow::ensure!(start.elapsed() < Duration::from_secs(3), "missing agent_start");
        thread::sleep(Duration::from_millis(5));
    }
    let forked = agents.action("pi:fork", &json!(["e1"]))?;
    assert_eq!(forked["text"], "hello");
    assert_eq!(forked["aborts"], 1);

    agents.action("pi:prompt", &json!([{"message":"hello"}]))?;
    let start = Instant::now();
    while !a.run.lock().unwrap().streaming {
        anyhow::ensure!(start.elapsed() < Duration::from_secs(3), "missing second agent_start");
        thread::sleep(Duration::from_millis(5));
    }
    let reverted = agents.action("pi:revert", &json!(["e1"]))?;
    assert_eq!(reverted["text"], "hello");
    assert!(!a.busy());

    agents.shutdown();
    Ok(())
}
