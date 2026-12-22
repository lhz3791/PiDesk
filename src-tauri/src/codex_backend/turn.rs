//! Correlate an asynchronous turn/start with steering and interruption.
use super::{BridgeItem, CodexBackend, IndexUpdate, SESSION_TIMEOUT, SYNC_TIMEOUT};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    sync::{Condvar, Mutex},
    thread,
};

#[derive(Default)]
struct State {
    generation: u64,
    streaming: bool,
    id: Option<String>,
}

#[derive(Default)]
pub(super) struct ActiveTurn {
    state: Mutex<State>,
    ready: Condvar,
}

impl ActiveTurn {
    fn begin(&self) -> Result<u64> {
        let mut state = self.state.lock().unwrap();
        ensure!(!state.streaming, "Wait for the current response to finish");
        state.generation += 1;
        state.streaming = true;
        Ok(state.generation)
    }

    pub(super) fn streaming(&self) -> bool {
        self.state.lock().unwrap().streaming
    }

    // The notification and RPC response can arrive in either order.
    pub(super) fn started(&self, generation: Option<u64>, turn: &Value) {
        let Some(id) = turn["id"].as_str().filter(|s| !s.is_empty()) else {
            return;
        };
        let mut state = self.state.lock().unwrap();
        if state.streaming && state.id.is_none() && generation.is_none_or(|g| g == state.generation)
        {
            state.id = Some(id.to_owned());
            self.ready.notify_all();
        }
    }

    pub(super) fn finish(&self, generation: Option<u64>) -> bool {
        let mut state = self.state.lock().unwrap();
        if !state.streaming || generation.is_some_and(|g| g != state.generation) {
            return false;
        }
        state.streaming = false;
        state.id = None;
        self.ready.notify_all();
        true
    }

    pub(super) fn id(&self) -> Result<String> {
        let state = self.state.lock().unwrap();
        let generation = state.generation;
        // The composer can become available before turn/start returns. Never
        // let a waiting submission jump to the next turn in the same thread.
        let (state, _) = self
            .ready
            .wait_timeout_while(state, SYNC_TIMEOUT, |s| {
                s.generation == generation && s.streaming && s.id.is_none()
            })
            .unwrap();
        ensure!(
            state.generation == generation && state.streaming,
            "No active Codex turn"
        );
        state
            .id
            .clone()
            .context("Codex has not returned a turn id yet")
    }
}

fn input(cmd: &Value) -> Vec<Value> {
    let text = cmd["message"].as_str().unwrap_or_default();
    let mut input = vec![json!({"type": "text", "text": text, "text_elements": []})];
    for img in cmd["images"].as_array().into_iter().flatten() {
        if let (Some(data), Some(mime)) = (img["data"].as_str(), img["mimeType"].as_str()) {
            input.push(json!({"type": "image", "url": format!("data:{mime};base64,{data}")}));
        }
    }
    input
}

impl CodexBackend {
    pub(super) fn steer_turn(&self, cmd: Value) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        let id = self.turn.id()?;
        let tid = self.thread_id();
        let result = self.rpc.request(
            "turn/steer",
            json!({"threadId": tid, "expectedTurnId": id, "input": input(&cmd)}),
            Some(SESSION_TIMEOUT),
        )?;
        ensure!(result["turnId"] == id, "Codex returned a different turn id");
        // The userMessage item marks where Codex consumed the input.
        Ok(json!({"disposition": "steered"}))
    }

    pub(super) fn start_turn(&self, cmd: Value) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        let generation = self.turn.begin()?;
        let text = cmd["message"].as_str().unwrap_or_default();
        let input = input(&cmd);
        let tid = self.thread_id();
        let (start_events, params) = {
            let mut p = self.projector.lock().unwrap();
            let evs = p.record_user_prompt(text, cmd.get("images"));
            let mut params = json!({"threadId": tid, "input": input});
            if !p.current_model.is_empty() {
                params["model"] = Value::String(p.current_model.clone());
            }
            if !p.current_effort.is_empty() {
                params["effort"] = Value::String(p.current_effort.clone());
            }
            if p.approval_overridden {
                params["approvalPolicy"] = Value::String(p.approval_policy.clone());
            }
            if p.sandbox_overridden {
                params["sandboxPolicy"] = p.sandbox_policy_value();
            }
            (evs, params)
        };
        self.sync_index(IndexUpdate::Activity);
        for ev in start_events {
            let _ = self.event_tx.send(BridgeItem::Event(ev));
        }

        let rpc = self.rpc.clone();
        let projector = self.projector.clone();
        let turn = self.turn.clone();
        let event_tx = self.event_tx.clone();
        thread::spawn(
            move || match rpc.request("turn/start", params, Some(SESSION_TIMEOUT)) {
                Ok(res) => turn.started(Some(generation), &res["turn"]),
                Err(err) => {
                    if !turn.finish(Some(generation)) {
                        return;
                    }
                    let evs = {
                        let mut p = projector.lock().unwrap();
                        p.discard_unbound_branch();
                        p.finish_turn(false, Some(&err.to_string()))
                    };
                    for ev in evs {
                        let _ = event_tx.send(BridgeItem::Event(ev));
                    }
                }
            },
        );
        Ok(json!({"disposition": "started"}))
    }
}

#[test]
fn delayed_start_replies_cannot_target_or_finish_a_later_turn() -> Result<()> {
    let turn = ActiveTurn::default();
    let first = turn.begin()?;
    turn.started(None, &json!({"id": "first"}));
    assert_eq!(turn.id()?, "first");
    assert!(turn.finish(None));
    let second = turn.begin()?;
    turn.started(Some(first), &json!({"id": "stale"}));
    assert!(!turn.finish(Some(first)));
    turn.started(Some(second), &json!({"id": "second"}));
    assert_eq!(turn.id()?, "second");
    Ok(())
}
