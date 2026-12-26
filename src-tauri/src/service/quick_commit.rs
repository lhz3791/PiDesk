use super::Service;
use crate::string;
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::sync::atomic::Ordering::SeqCst;

impl Service {
    pub(super) fn quick_commit(&self, args: &Value) -> Result<Value> {
        let cwd = self.root(&args[0])?;
        // Split panes can have different models and executables in the same folder.
        // Snapshot both under the same session identity before starting the helper.
        let target = self.agents.read_view(string(&args[1])?, |agent| {
            ensure!(
                agent.cwd == cwd && agent.ready.load(SeqCst),
                "Session changed"
            );
            ensure!(
                agent.capabilities.lock().unwrap()["quickCommit"] == true,
                "Quick commit unavailable"
            );
            let state = agent.state()?;
            Ok(json!({
                "harness": agent.harness.as_str(),
                "runtime": agent.runtime,
                "model": state["model"],
            }))
        })?;
        self.tools.execute(json!({
            "channel": "pi:git-quick-commit", "args": [cwd], "commitTarget": target,
        }))
    }
}

#[test]
fn quick_commit_binds_the_native_model_and_runtime_to_the_requested_session() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let other = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let script = dir.path().join("fixture.cjs");
    std::fs::write(
        &script,
        r#"
if (process.argv.includes("--mode")) {
  require("node:readline").createInterface({input: process.stdin}).on("line", line => {
    const {id} = JSON.parse(line);
    const data = {isStreaming:false, messageCount:0, model:{id:"chosen",provider:"team"}};
    console.log(JSON.stringify({type:"response",id,success:true,data}));
  });
} else {
  const call = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  const runtime = {nodePath:process.execPath,cliPath:__filename};
  console.log(JSON.stringify({data:call.commitTarget ?? {runtime}}));
}
"#,
    )?;
    let service = Service::start(script.clone(), dir.path().into(), None)?;
    service.set_roots(&json!([{"cwd":cwd},{"cwd":other.path()}]))?;
    let view = service.agents.open(cwd, &json!({}), false)?;
    let key = &view["sessionKey"];
    let channel = "pi:git-quick-commit";
    assert!(service.call(channel, &json!([cwd, "retired"])).is_err());
    assert!(service.call(channel, &json!([other.path(), key])).is_err());
    let spoof = json!({"harness":"codex","runtime":{"executable":"wrong"}});
    let target = service.call(channel, &json!([cwd, key, spoof]))?;
    assert_eq!(target["harness"], "pi");
    assert_eq!(target["runtime"]["cliPath"], json!(script));
    assert_eq!(target["model"], json!({"provider":"team","id":"chosen"}));
    service.shutdown();
    Ok(())
}
