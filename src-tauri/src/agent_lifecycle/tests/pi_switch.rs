use super::*;
use std::fs;

#[test]
fn cached_pi_switch_reuses_child_and_reads_live_tail_only_after_activation() -> Result<()> {
    let (dir, mut agents) = registry()?;
    let cwd = dir.path().to_str().unwrap();
    Arc::get_mut(&mut agents).unwrap().sessions =
        crate::sessions::Sessions::with_root(dir.path().join("sessions"));
    let a = agents.sessions.dir(cwd).join("a.jsonl");
    let b = agents.sessions.dir(cwd).join("b.jsonl");
    fs::write(
        dir.path().join("fixture.cjs"),
        r#"
const fs = require("node:fs");
if (process.argv.includes("--mode")) {
  let sessionFile = process.argv[process.argv.indexOf("--session") + 1];
  require("node:readline").createInterface({input: process.stdin}).on("line", line => {
    const {type, id, sessionPath} = JSON.parse(line);
    if (type === "switch_session") sessionFile = sessionPath;
    let data = {isStreaming:false, messageCount:100, sessionFile, pid:process.pid};
    if (type === "get_messages") {
      fs.appendFileSync("reads", "x");
      data = {messages:Array.from({length:100}, () => ({role:"user", content:sessionFile}))};
    }
    console.log(JSON.stringify({type:"response", id, success:true, data}));
  });
} else {
  fs.readFileSync(0);
  console.log(JSON.stringify({data:{runtime:{nodePath:process.execPath, cliPath:__filename}}}));
}"#,
    )?;
    let first = agents.open(cwd, &json!({"sessionPath":a}), false)?;
    let second = agents.open(cwd, &json!({"sessionPath":b}), false)?;
    assert_eq!(second["transcript"][0]["content"], json!(b));
    assert_eq!(second["transcriptOffset"], 20);
    let back = agents.open(cwd, &json!({"sessionPath":a,"hasTranscript":true}), false)?;
    assert!(first["state"]["pid"].is_number());
    assert_eq!(first["state"]["pid"], second["state"]["pid"]);
    assert_eq!(second["state"]["pid"], back["state"]["pid"]);
    assert_ne!(first["sessionKey"], back["sessionKey"]);
    assert_eq!(back["state"]["sessionFile"], json!(a));
    assert!(back.get("transcript").is_none());
    assert_eq!(fs::read_to_string(dir.path().join("reads"))?, "xx");

    let page = agents.action(
        "pi:get-messages-page",
        &json!([back["sessionKey"], 9007199254740991_u64]),
    )?;
    assert_eq!(page["offset"], 20);
    assert_eq!(page["messages"][0]["content"], json!(a));
    assert_eq!(fs::read_to_string(dir.path().join("reads"))?, "xxx");
    // A pane can page and read its own usage while all actions stay on A.
    let pane = agents.open(cwd, &json!({"sessionPath":b}), true)?;
    let key = &pane["sessionKey"];
    let args = json!([key, 20, 10]);
    assert!(agents.action("pi:get-messages-page", &args).is_err());
    agents.retain(&json!([key]));
    let page = agents.action("pi:get-messages-page", &args)?;
    assert_eq!(page["offset"], 10);
    assert_eq!(page["messages"][0]["content"], json!(b));
    assert_eq!(
        agents.action("pi:get-stats", &json!([key]))?["sessionFile"],
        json!(b)
    );
    assert_eq!(
        agents.action("pi:get-stats", &json!([]))?["sessionFile"],
        json!(a)
    );
    agents.retain(&json!([]));
    assert!(agents.action("pi:get-stats", &json!([key])).is_err());
    agents.shutdown();
    Ok(())
}
