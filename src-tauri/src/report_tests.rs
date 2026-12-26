use super::disk_reports;
use crate::report_entries::Reports;
use crate::rpc::Rpc;
use crate::sessions::Sessions;
use crate::tools::Tools;
use anyhow::Result;
use serde_json::{json, Value};
use std::{fs, sync::Arc};

#[test]
fn usage_report_omits_history_but_preserves_billing_attribution() {
    let rows = json!([
        {"type":"message","message":{"role":"toolResult","content":"x".repeat(50000)}},
        {"type":"message","message":{"role":"assistant","provider":"p","model":"m","responseModel":"actual","usage":{"input":5},"content":"x".repeat(50000)}},
        {"type":"compaction","summary":"x".repeat(50000),"usage":{"output":3}},
        {"type":"usage","provider":"p","model":"m","usage":{"output":2}}
    ]);
    assert_eq!(
        {
            let mut reports = Reports::default();
            for row in rows.as_array().unwrap() {
                reports.push(serde_json::from_value(row.clone()).unwrap());
            }
            Value::Array(reports.usage)
        },
        json!([
            {"type":"message","message":{"role":"assistant","provider":"p","model":"m","responseModel":"actual","usage":{"input":5}}},
            {"type":"compaction","usage":{"output":3}},
            {"type":"usage","provider":"p","model":"m","usage":{"output":2}}
        ])
    );
}

#[test]
fn saved_panels_share_a_scan_but_refresh_after_an_append_or_rewrite() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let sessions = Sessions::with_root(dir.path().into());
    let folder = sessions.dir("/project");
    fs::create_dir(&folder)?;
    let path = folder.join("session.jsonl");
    let path = path.to_str().unwrap();
    let partial = r#"{"type":"session","id":"header"}
{"type":"message","id":"u","message":{"role":"user","timestamp":3,"content":[{"type":"image","data":"private"},{"type":"text","text":"one   two"}]}}
{"type":"message","id":"a","parentId":"u","message":{"role":"assistant","content":[{"type":"thinking","thinkingSignature":"private"},{"type":"toolCall","name":"write","id":"w","arguments":{"path":"target","content":"private"}}],"usage":{"output":50}}}
{"type":"message","id":"r","parentId":"a","message":{"role":"toolResult","toolCallId":"w","content":[{"type":"text","text":"done"}],"details":{"patch":"private"}}}
{"type":"label","parentId":"r","targetId":"u","id":"l""#;
    fs::write(path, partial)?;
    let first = disk_reports(&sessions, path)?;
    let other = disk_reports(&sessions, path)?;
    assert!(Arc::ptr_eq(&first, &other));
    let tree = first.panel("pi:session-tree", Some(path));
    assert_eq!(tree["leafId"], "r");
    assert_eq!(tree["entries"][0]["message"]["content"], "one two");
    assert_eq!(tree["entries"][0]["message"]["timestamp"], 3);
    assert_eq!(
        tree["entries"][1]["message"]["content"][0]["arguments"]["preview"],
        "target"
    );
    assert_eq!(tree["entries"][2]["message"]["toolCallId"], "w");
    assert!(!tree.to_string().contains("private"));
    assert_eq!(
        other.panel("pi:session-usage", None),
        json!([{"type":"message","message":{"role":"assistant","usage":{"output":50}}}])
    );
    use std::io::Write;
    fs::OpenOptions::new()
        .append(true)
        .open(path)?
        .write_all(br#","label":"saved"}"#)?;
    let appended = disk_reports(&sessions, path)?;
    assert_eq!(appended.leaf, "l");
    assert_eq!(appended.entries[3]["label"], "saved");
    fs::write(
        path,
        r#"{"type":"compaction","id":"c","summary":"   next   branch "}"#,
    )?;
    let cut = disk_reports(&sessions, path)?;
    assert_eq!(cut.leaf, "c");
    assert_eq!(cut.entries[0]["summary"], "next branch");
    assert!(cut.usage.is_empty());
    fs::remove_file(path)?;
    assert!(disk_reports(&sessions, path).is_err());
    Ok(())
}

#[test]
fn reports_from_messages_builds_linear_tree_and_usage() {
    let messages = vec![
        json!({"role": "user", "content": "hi", "timestamp": 1}),
        json!({
            "role": "assistant",
            "provider": "openai",
            "model": "gpt-6.3-astra",
            "content": [{"type": "text", "text": "hello"}],
            "usage": {"input": 100, "output": 20, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 120, "cost": {"total": 0}},
            "timestamp": 2
        }),
    ];
    let reports = super::reports_from_messages(&messages);
    assert_eq!(reports.leaf, "msg-1");
    assert_eq!(reports.entries.len(), 2);
    assert_eq!(reports.entries[1]["parentId"], "msg-0");
    assert_eq!(reports.entries[0]["forkable"], false);
    let bound = super::reports_from_messages(&[
        json!({"role":"user","entryId":"turn_1","content":"hello"}),
    ]);
    assert_eq!(bound.entries[0]["id"], "turn_1");
    assert_ne!(bound.entries[0]["forkable"], false);
    assert_eq!(reports.usage.len(), 1);
    assert_eq!(reports.usage[0]["message"]["usage"]["totalTokens"], 120);
    let tree = reports.panel("pi:session-tree", Some("acp://codex/thr_1"));
    assert_eq!(tree["leafId"], "msg-1");
    assert_eq!(tree["sessionPath"], "acp://codex/thr_1");
}

#[test]
fn live_panels_follow_rpc_leaf_and_invalidate_on_unsaved_entries() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let sessions = Sessions::with_root(dir.path().into());
    let cli = dir.path().join("test.cjs");
    fs::write(
        &cli,
        r#"
let reads=0;
require('readline').createInterface({input:process.stdin}).on('line', line=>{
 const {id,type}=JSON.parse(line);
 if(type==='append') console.log(JSON.stringify({type:'entry_appended'}));
 const data = type==='get_entries' ? {leafId:"u",entries:[
  {id:"u",type:"message",message:{role:"user",content:"hello"}},
  {id:"v",type:"message",parentId:"u",message:{role:"assistant",content:"other",usage:{output:++reads}}}
 ]} : {};
 console.log(JSON.stringify({type:'response',id,success:true,data}));
});"#,
    )?;
    let (rpc, _rx) = Rpc::spawn(
        dir.path(),
        &json!({"nodePath":"node","cliPath":cli}),
        false,
        None,
        &Tools::new(dir.path().into(), cli.clone())?,
    )?;
    let state = json!({"sessionId":"first","messageCount":1});
    let a = rpc.live_reports(&sessions, &state)?;
    let b = rpc.live_reports(&sessions, &state)?;
    assert!(Arc::ptr_eq(&a, &b));
    assert_eq!(a.leaf, "u");
    assert_eq!(b.usage[0]["message"]["usage"]["output"], 1);
    rpc.request(json!({"type":"append"}))?;
    let c = rpc.live_reports(&sessions, &state)?;
    assert_eq!(c.usage[0]["message"]["usage"]["output"], 2);
    let d = rpc.live_reports(&sessions, &json!({"sessionId":"second","messageCount":1}))?;
    assert_eq!(d.usage[0]["message"]["usage"]["output"], 3);
    // Simulate a saved log that cannot fit in one get_entries response.
    let folder = sessions.dir("/large");
    fs::create_dir(&folder)?;
    let path = folder.join("large.jsonl");
    let mut file = fs::File::create(&path)?;
    use std::io::{Seek, SeekFrom, Write};
    file.seek(SeekFrom::Start(crate::rpc::MAX_STDOUT_LINE as u64))?;
    file.write_all(b"\n")?;
    file.write_all(
        br#"{"type":"message","id":"saved","message":{"role":"user","content":"last"}}"#,
    )?;
    drop(file);
    let saved = rpc.live_reports(&sessions, &json!({"sessionFile":path}))?;
    assert_eq!(saved.leaf, "saved");
    rpc.stop();
    Ok(())
}

#[test]
fn huge_content_is_bounded_without_losing_links_or_billing() -> Result<()> {
    let mut reports = Reports::default();
    let large = "大".repeat(500000);
    for row in [
        json!({"type":"message","id":"u","message":{"role":"user","content":large}}),
        json!({"type":"message","id":"a","parentId":"u","message":{"role":"assistant","content":[{"type":"text","text":" "},{"type":"text","text":large},{"type":"thinking","thinkingSignature":large}],"usage":{"input":10}}}),
        json!({"type":"branch_summary","id":"s","parentId":"a","summary":large,"usage":{"output":20}}),
    ] {
        reports.push(serde_json::from_value(row)?);
    }
    assert_eq!(reports.entries[1]["message"]["content"], "大".repeat(161));
    assert_eq!(reports.entries[2]["parentId"], "a");
    assert_eq!(reports.usage.len(), 2);
    assert!(serde_json::to_vec(&reports.entries)?.len() < 2500);
    Ok(())
}
