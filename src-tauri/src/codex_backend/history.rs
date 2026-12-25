//! Read saved Codex history without requiring the whole thread in one RPC frame.
use super::*;
use crate::acp_rpc::FRAME_LIMIT_ERROR;

pub(super) fn replay(
    rpc: &AcpRpc,
    projector: &Mutex<CodexProjector>,
    tid: &str,
    thread: &Value,
) -> Result<()> {
    // Older servers may ignore excludeTurns and send the complete history.
    if let Some(turns) = thread["turns"].as_array().filter(|t| !t.is_empty()) {
        projector.lock().unwrap().replay_turns(turns);
        return Ok(());
    }
    if thread["historyMode"] != "paginated" {
        let read = rpc.request(
            "thread/read",
            json!({"threadId": tid, "includeTurns": true}),
            Some(SESSION_TIMEOUT),
        )?;
        let mut p = projector.lock().unwrap();
        p.apply_thread_settings(&read);
        if let Some(turns) = read["thread"]["turns"].as_array() {
            p.replay_turns(turns);
        }
        return Ok(());
    }

    let mut params = json!({"threadId":tid, "itemsView":"full", "sortDirection":"asc", "limit":4});
    let mut seen = HashSet::new();
    loop {
        let mut page = request_page(rpc, "thread/turns/list", &mut params)?;
        let turns = page["data"].as_array_mut().context("Missing Codex turns")?;
        for turn in turns.iter_mut() {
            if matches!(turn["itemsView"].as_str(), Some("notLoaded" | "summary")) {
                let turn_id = turn["id"].as_str().context("Missing Codex turn id")?;
                turn["items"] = read_items(rpc, tid, turn_id)?;
            }
            ensure!(turn["items"].is_array(), "Missing Codex turn items");
        }
        // Release the raw page before requesting another. Notifications can
        // still acquire the projector while the server is reading from disk.
        projector.lock().unwrap().replay_turns(turns);
        if !advance(&page, &mut params, &mut seen)? {
            return Ok(());
        }
    }
}

fn read_items(rpc: &AcpRpc, tid: &str, turn: &str) -> Result<Value> {
    let mut params = json!({"threadId":tid, "turnId":turn, "sortDirection":"asc", "limit":64});
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    loop {
        let mut page = request_page(rpc, "thread/items/list", &mut params)?;
        for row in page["data"].as_array_mut().context("Missing Codex items")? {
            ensure!(
                row["turnId"] == turn && row["item"].is_object(),
                "Invalid Codex turn item"
            );
            items.push(row["item"].take());
        }
        if !advance(&page, &mut params, &mut seen)? {
            return Ok(Value::Array(items));
        }
    }
}

fn request_page(rpc: &AcpRpc, method: &str, params: &mut Value) -> Result<Value> {
    loop {
        match rpc.request(method, params.clone(), Some(SESSION_TIMEOUT)) {
            Err(err) if err.to_string() == FRAME_LIMIT_ERROR => {
                // Retry the same cursor. A single tool-heavy turn may itself
                // exceed the frame limit, so fetch its items separately.
                let limit = params["limit"].as_u64().unwrap_or(1);
                if limit > 1 {
                    params["limit"] = json!(limit / 2);
                } else if params["itemsView"] == "full" {
                    params["itemsView"] = json!("notLoaded");
                } else {
                    return Err(err);
                }
            }
            result => return result,
        }
    }
}

fn advance(page: &Value, params: &mut Value, seen: &mut HashSet<String>) -> Result<bool> {
    if page["nextCursor"].is_null() {
        return Ok(false);
    }
    let cursor = page["nextCursor"]
        .as_str()
        .context("Invalid Codex history cursor")?;
    ensure!(
        seen.insert(cursor.to_owned()),
        "Repeated Codex history cursor"
    );
    params["cursor"] = json!(cursor);
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn oversized_history_retries_the_cursor_and_pages_a_single_large_turn() -> Result<()> {
        let dir = tempfile::tempdir()?;
        fs::write(
            dir.path().join("history.cjs"),
            r#"
const assert = require("node:assert/strict");
const answer = text => ({type:"agentMessage",text});
const prompt = text => ({type:"userMessage",content:[{type:"text",text}]});
const overflow = "ACP response exceeded the RPC frame limit";
let first = true;
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id,method,params:p} = JSON.parse(line);
  const reply = result => console.log(JSON.stringify({id,result}));
  const fail = message => console.log(JSON.stringify({id,error:{message}}));
  assert.equal(p.threadId,"saved");
  if (method === "thread/resume") {
    assert.equal(p.excludeTurns,true);
    return reply({thread:{id:p.threadId,historyMode:"paginated",turns:[]}});
  }
  assert.equal(p.sortDirection,"asc");
  if (method === "thread/turns/list") {
    if (!p.cursor) {
      assert(first);
      first = false;
      return reply({data:[{id:"a",items:[prompt("first"),answer("one")]}],nextCursor:"next"});
    }
    assert.equal(p.cursor,"next");
    if (p.itemsView === "full") return fail(overflow);
    assert.equal(p.limit,1);
    assert.equal(p.itemsView,"notLoaded");
    return reply({data:[{id:"b",items:[],itemsView:"notLoaded"}]});
  }
  assert.equal(method,"thread/items/list");
  assert.equal(p.turnId,"b");
  if (p.limit > 32) return fail(overflow);
  if (!p.cursor) return reply({data:[{turnId:"b",item:prompt("second")}],nextCursor:"more"});
  assert.equal(p.cursor,"more");
  reply({data:[{turnId:"b",item:answer("two")}]});
});
"#,
        )?;
        let (rpc, _rx) = AcpRpc::spawn(Path::new("node"), &["history.cjs"], dir.path())?;
        let p = Mutex::new(CodexProjector::new());
        threads::open(&rpc, &p, dir.path().to_str().unwrap(), Some("saved"), false)?;
        rpc.stop();
        let p = p.lock().unwrap();
        let messages = p.messages();
        assert_eq!(p.message_count(), 4);
        assert_eq!(messages[0]["content"], "first");
        assert_eq!(messages[1]["content"][0]["text"], "one");
        assert_eq!(messages[2]["content"], "second");
        assert_eq!(messages[3]["content"][0]["text"], "two");
        assert_eq!(p.fork_messages().as_array().unwrap().len(), 2);
        Ok(())
    }

    #[test]
    fn repeated_cursor_stops_replay() -> Result<()> {
        let mut params = json!({});
        let mut seen = HashSet::new();
        for cursor in ["a", "b"] {
            assert!(advance(
                &json!({"nextCursor":cursor}),
                &mut params,
                &mut seen
            )?);
        }
        assert!(advance(&json!({"nextCursor":"a"}), &mut params, &mut seen).is_err());
        Ok(())
    }
}
