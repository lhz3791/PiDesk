//! Codex can cut only at a turn boundary. An in-turn steer is never a
//! separate branch point, even when its text matches the initial prompt.
use super::*;

pub(super) struct BranchPoint {
    row: usize,
    turn: Option<String>,
}

impl CodexProjector {
    // Local prompts are displayed before turn/start returns. Keep a stable
    // view id and bind the actual turn id when the server announces it.
    pub(super) fn register_prompt(&mut self, turn: Option<&str>) -> String {
        self.branches.push(BranchPoint {
            row: self.messages.len(),
            turn: turn.map(str::to_owned),
        });
        uuid::Uuid::new_v4().to_string()
    }

    pub(super) fn bind_turn(&mut self, turn: &Value) {
        let Some(id) = turn["id"].as_str().filter(|id| !id.is_empty()) else {
            return;
        };
        if let Some(point) = self
            .branches
            .last_mut()
            .filter(|point| point.turn.is_none())
        {
            point.turn = Some(id.to_owned());
        }
    }

    pub fn discard_unbound_branch(&mut self) {
        if self.branches.last().is_some_and(|p| p.turn.is_none()) {
            self.branches.pop();
        }
    }

    pub fn branch_draft(&self, entry: &str) -> Option<(String, Value)> {
        let point = self
            .branches
            .iter()
            .find(|point| self.messages[point.row]["entryId"] == entry)?;
        let content = &self.messages[point.row]["content"];
        let text = content.as_str().or_else(|| content[0]["text"].as_str())?;
        let images: Vec<_> = content
            .as_array()
            .into_iter()
            .flatten()
            .filter(|b| b["type"] == "image")
            .collect();
        Some((point.turn.clone()?, json!({"text":text, "images":images})))
    }

    pub fn fork_messages(&self) -> Value {
        Value::Array(
            self.branches
                .iter()
                .filter(|p| p.turn.is_some())
                .map(|p| {
                    let msg = &self.messages[p.row];
                    let content = &msg["content"];
                    let text = content.as_str().or_else(|| content[0]["text"].as_str());
                    json!({"entryId":msg["entryId"], "text":text})
                })
                .collect(),
        )
    }

    // thread/revert returns metadata with an empty turns array. Retain the
    // prefix already displayed, including its original row ids and attachments.
    pub fn revert_before(&mut self, turn: &str) {
        let Some(index) = self
            .branches
            .iter()
            .position(|p| p.turn.as_deref() == Some(turn))
        else {
            return;
        };
        self.messages.truncate(self.branches[index].row);
        self.branches.truncate(index);
        if self.branches.is_empty() {
            self.first_message.clear();
        }
        self.pending_usage = None;
        self.context_tokens = None;
        self.total_input = 0;
        self.total_output = 0;
        self.total_cache_read = 0;
        self.total_cache_write = 0;
        self.total_tokens = 0;
    }
}
