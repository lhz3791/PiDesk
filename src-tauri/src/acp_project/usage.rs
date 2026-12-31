//! OpenCode sends a prompt total over ACP even when it made several model calls.
use super::*;
use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

const MAX_STEPS: usize = 64;
// Match the live sampler in chat/lib/throughput.ts, including on history replay.
const MIN_RATE_WINDOW_MS: u64 = 1_000;

#[derive(Default)]
struct Step {
    id: Option<String>,
    tool: Option<String>,
    thinking: bool,
}

impl Step {
    fn matches(&self, row: &Value, started: i64) -> bool {
        if let Some(id) = &self.id {
            return row["id"] == *id;
        }
        // Tool-only calls have no ACP messageId. A provider may reuse a tool
        // id in older turns, so require both the id and this prompt's time.
        let Some(tool) = self.tool.as_deref().filter(|id| !id.is_empty()) else {
            return false;
        };
        started > 0
            && row["time"]["created"]
                .as_i64()
                .is_some_and(|t| t >= started)
            && row["content"].as_array().is_some_and(|parts| {
                parts
                    .iter()
                    .any(|part| part["type"] == "tool" && part["id"] == tool)
            })
    }
}

fn stream_duration(time: &Value) -> Option<u64> {
    let start = time["firstToken"].as_u64()?;
    let end = time["streamed"].as_u64()?;
    if start == 0
        || time["created"]
            .as_u64()
            .is_some_and(|created| created > start)
        || time["completed"]
            .as_u64()
            .is_some_and(|completed| completed < end)
    {
        return None;
    }
    // completed may include minutes spent waiting for tools.
    end.checked_sub(start)
}

#[derive(Default)]
pub(super) struct Response {
    pub(super) started: i64,
    pub(super) steers: usize,
    closed: VecDeque<Step>,
    current: Step,
    usage: Option<Value>,
    pub(super) snapshot: Option<Value>,
    pub(super) reported_context: bool,
    samples: Vec<Value>,
}

fn acp_usage_object(usage: &Value, harness: HarnessId) -> Value {
    let pick_u64 = |keys: &[&str]| -> u64 {
        for key in keys {
            if let Some(v) = usage.get(*key).and_then(Value::as_u64) {
                return v;
            }
        }
        0
    };
    let input = pick_u64(&["inputTokens", "input_tokens", "input"]);
    let output = pick_u64(&["outputTokens", "output_tokens", "output"]);
    let cache_read = usage["cachedReadTokens"]
        .as_u64()
        .or_else(|| usage["cacheRead"].as_u64())
        .or_else(|| usage["cache_read_input_tokens"].as_u64())
        .or_else(|| usage["cache"]["read"].as_u64())
        .unwrap_or(0);
    let cache_write = usage["cachedWriteTokens"]
        .as_u64()
        .or_else(|| usage["cacheCreationTokens"].as_u64())
        .or_else(|| usage["cacheWrite"].as_u64())
        .or_else(|| usage["cache_creation_input_tokens"].as_u64())
        .or_else(|| usage["cache"]["write"].as_u64())
        .unwrap_or(0);
    let reasoning = pick_u64(&["thoughtTokens", "reasoningTokens", "reasoning"]);
    let reported = usage["totalTokens"]
        .as_u64()
        .or_else(|| usage["total_tokens"].as_u64())
        .or_else(|| usage["total"].as_u64());
    // Grok ACP reports `inputTokens` inclusive of cached read/write tokens
    // (`inputTokens + outputTokens == totalTokens`). Normalize to uncached input
    // so `input + cacheRead + cacheWrite + output == totalTokens` across kernels.
    let cached = cache_read.saturating_add(cache_write);
    let input = if harness == HarnessId::Grok
        && cached > 0
        && input >= cached
        && reported == Some(input.saturating_add(output))
    {
        input.saturating_sub(cached)
    } else {
        input
    };
    // OpenCode reports reasoning separately. PiDesk counts it as a subset
    // of output. Honour providers whose total already includes it in output.
    let base = input
        .saturating_add(output)
        .saturating_add(cache_read)
        .saturating_add(cache_write);
    let extra = if harness == HarnessId::OpenCode && reported != Some(base) {
        reasoning
    } else {
        0
    };
    let output = output.saturating_add(extra);
    let total = reported.unwrap_or_else(|| base.saturating_add(extra));
    json!({
        "input": input,
        "output": output,
        "cacheRead": cache_read,
        "cacheWrite": cache_write,
        "reasoning": reasoning,
        "totalTokens": total,
        "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
    })
}

impl AcpProjector {
    pub(super) fn note_response(&mut self, update: &Value, delta: &str, out: &mut Vec<Value>) {
        if self.replaying {
            return;
        }
        if !self.assistant_open && !self.steer_echoes.is_empty() {
            self.flush_steers(out);
        }
        if update["sessionUpdate"] == "tool_call" {
            if self.tool_indices.is_empty() && !self.response.closed.is_empty() {
                self.flush_steers(out);
            }
            return;
        }
        let thought = update["sessionUpdate"] == "agent_thought_chunk";
        if let Some(id) = update["messageId"].as_str().filter(|s| !s.is_empty()) {
            // OpenCode suffixes thought part ids within the same assistant response.
            let id = id.split_once(":reasoning:").map_or(id, |(base, _)| base);
            if self
                .response
                .current
                .id
                .as_deref()
                .is_some_and(|prev| prev != id)
            {
                self.end_response(out);
            }
            if self.assistant_open
                && self.response.current.id.is_none()
                && !self.response.closed.is_empty()
            {
                self.flush_steers(out);
            }
            self.response
                .current
                .id
                .get_or_insert_with(|| id.to_owned());
        }
        self.response.current.thinking |= thought && !delta.trim().is_empty();
    }

    pub(super) fn end_response(&mut self, out: &mut Vec<Value>) {
        let response = &mut self.response;
        response.reported_context = false;
        if response.closed.len() == MAX_STEPS {
            response.closed.pop_front();
        }
        response
            .closed
            .push_back(std::mem::take(&mut response.current));
        out.push(json!({"type":"response_usage"}));
    }

    pub(super) fn end_tool_response(&mut self, id: &str, out: &mut Vec<Value>) {
        self.response.current.tool = Some(id.to_owned());
        self.end_response(out);
    }

    pub fn response_query(&self) -> (usize, i64) {
        let r = &self.response;
        // Include the prompt, steering and idle markers in the first API read.
        (
            (r.closed.len() + usize::from(r.current.id.is_some()) + r.steers + 4).min(100),
            r.started,
        )
    }

    pub fn match_responses(&mut self, rows: &[Value]) {
        self.observe_steps(rows);
        let r = &mut self.response;
        let mut seen = HashSet::new();
        // Offsets count the same response_usage boundaries as the UI, including
        // steps with no token data. Never zip a partial API page to local events.
        let steps = std::iter::once(&r.current).chain(r.closed.iter().rev());
        // Multiple parallel tool calls can belong to one assistant message.
        // Prefer its exact text/thought id over a later tool-only boundary.
        let explicit: HashSet<_> = steps
            .clone()
            .filter_map(|step| step.id.as_deref())
            .collect();
        for (back, step) in steps.enumerate() {
            let mut matches = rows
                .iter()
                .filter(|row| row["type"] == "assistant" && step.matches(row, r.started));
            let Some(row) = matches.next() else { continue };
            let Some(id) = row["id"].as_str().filter(|id| !id.is_empty()) else {
                continue;
            };
            if matches.next().is_some()
                || (step.id.is_none() && explicit.contains(id))
                || !seen.insert(id)
                || row["time"]["created"]
                    .as_i64()
                    .is_some_and(|at| at < r.started)
                || !row["error"].is_null()
                || !row["tokens"]["output"].is_u64()
            {
                continue;
            }
            let tokens = acp_usage_object(&row["tokens"], self.harness);
            let output = streamed_output(&tokens, step.thinking);
            if output == 0 {
                continue;
            }
            let mut sample = json!({"back":back,"streamedOutput":output});
            if let Some(ms) = stream_duration(&row["time"]) {
                sample["durationMs"] = ms.into();
            }
            r.samples.push(sample);
        }
    }

    // Rows are newest first. A tool can still be executing after streaming
    // has stopped. Only the provider's stream clock measures that model call.
    pub fn observe_steps(&mut self, rows: &[Value]) {
        let mut need_context = !self.response.reported_context;
        for row in rows {
            if row["type"] == "compaction" {
                break;
            }
            let raw = &row["tokens"];
            if row["type"] != "assistant"
                || !row["error"].is_null()
                || !raw["output"].is_u64()
                || row["time"]["created"].as_i64().unwrap_or_default() < self.response.started
            {
                continue;
            }
            let usage = acp_usage_object(raw, self.harness);
            if need_context && raw["input"].is_u64() {
                // The most recent prompt occupies the window, including cached
                // input. Session totals would count the same prefix repeatedly.
                self.context_used = Some(
                    usage["input"]
                        .as_u64()
                        .unwrap_or(0)
                        .saturating_add(usage["cacheRead"].as_u64().unwrap_or(0))
                        .saturating_add(usage["cacheWrite"].as_u64().unwrap_or(0)),
                );
                need_context = false;
            }
            let Some(ms) = stream_duration(&row["time"]).filter(|ms| *ms >= MIN_RATE_WINDOW_MS)
            else {
                continue;
            };
            let thinking = row["content"].as_array().is_some_and(|parts| {
                parts.iter().any(|part| {
                    part["type"] == "reasoning"
                        && part["text"].as_str().is_some_and(|s| !s.trim().is_empty())
                })
            });
            let tokens = streamed_output(&usage, thinking);
            // Like the UI's buffered-stream guard, reject single deliveries
            // at or above 1,000 tok/s. Keep looking for a measurable call.
            if tokens > 0 && tokens < ms {
                self.last_response = Some(json!({"tokens":tokens, "durationMs":ms}));
                break;
            }
        }
    }

    // session.get is cumulative. Keep it separate from the committed totals
    // so that finish_usage can still account for the prompt exactly once.
    pub fn preview_usage(&mut self, session: &Value) {
        let raw = &session["tokens"];
        if raw["input"].is_u64() && raw["output"].is_u64() {
            let tokens = acp_usage_object(raw, self.harness);
            if tokens["totalTokens"].as_u64().unwrap_or(0) >= self.total_tokens {
                self.response.snapshot = Some(json!({"tokens":tokens,"cost":session["cost"]}));
            }
        }
    }

    pub fn needs_context(&self) -> bool {
        self.context_used.is_none()
    }

    pub fn note_context_used(&mut self, used: u64) {
        if used > 0 {
            self.context_used = Some(used);
            self.response.reported_context = true;
        }
    }

    fn add_usage(&mut self, u: &Value) {
        self.total_input = self
            .total_input
            .saturating_add(u["input"].as_u64().unwrap_or(0));
        self.total_output = self
            .total_output
            .saturating_add(u["output"].as_u64().unwrap_or(0));
        self.total_cache_read = self
            .total_cache_read
            .saturating_add(u["cacheRead"].as_u64().unwrap_or(0));
        self.total_cache_write = self
            .total_cache_write
            .saturating_add(u["cacheWrite"].as_u64().unwrap_or(0));
        self.total_tokens = self
            .total_tokens
            .saturating_add(u["totalTokens"].as_u64().unwrap_or(0));
    }

    pub fn take_totals_refresh(&mut self) -> Option<(Arc<()>, usize)> {
        std::mem::take(&mut self.refresh_totals)
            .then(|| (self.usage_epoch.clone(), self.message_count()))
    }

    pub fn restore_usage(
        &mut self,
        session: Option<&Value>,
        rows: &[Value],
        (epoch, count): (Arc<()>, usize),
    ) -> bool {
        // An idle child may already hold another session with the same row count.
        if !Arc::ptr_eq(&epoch, &self.usage_epoch) || self.message_count() != count {
            return false;
        }
        self.observe_steps(rows);
        let Some(session) = session else {
            return !rows.is_empty();
        };
        let tokens = &session["tokens"];
        if !tokens["input"].is_u64() || !tokens["output"].is_u64() {
            return !rows.is_empty();
        }
        self.commit_snapshot(&acp_usage_object(tokens, self.harness), &session["cost"])
            || !rows.is_empty()
    }

    fn commit_snapshot(&mut self, usage: &Value, cost: &Value) -> bool {
        if usage["totalTokens"].as_u64().unwrap_or(0) < self.total_tokens {
            return false;
        }
        self.total_input = usage["input"].as_u64().unwrap_or(0);
        self.total_output = usage["output"].as_u64().unwrap_or(0);
        self.total_cache_read = usage["cacheRead"].as_u64().unwrap_or(0);
        self.total_cache_write = usage["cacheWrite"].as_u64().unwrap_or(0);
        self.total_tokens = usage["totalTokens"].as_u64().unwrap_or(0);
        if let Some(cost) = cost.as_f64().filter(|c| *c >= 0.0) {
            self.cost_total = cost;
        }
        true
    }

    pub(super) fn note_usage(&mut self, raw: &Value) {
        let usage = acp_usage_object(raw, self.harness);
        if !self.replaying {
            // A prompt result takes precedence over an interim snapshot.
            self.response.usage = Some(usage);
        } else {
            self.add_usage(&usage);
        }
    }

    pub(super) fn finish_usage(
        &mut self,
        raw: Option<&Value>,
        out: &mut Vec<Value>,
    ) -> Option<Value> {
        let response = std::mem::take(&mut self.response);
        let usage = raw
            .filter(|u| u.is_object())
            .map(|u| acp_usage_object(u, self.harness))
            .or(response.usage);
        if let Some(u) = &usage {
            self.add_usage(u);
        }
        // Cancellation may omit prompt usage. Preserve the last cumulative
        // reading until the post-turn refresh completes.
        if let Some(snapshot) = response.snapshot {
            self.commit_snapshot(&snapshot["tokens"], &snapshot["cost"]);
        }
        if self.assistant_open && !response.samples.is_empty() {
            out.push(json!({"type":"response_usage","steps":response.samples}));
        } else if self.assistant_open && response.steers > 0 && !response.closed.is_empty() {
            // A steer can start a fresh display message without starting a new
            // prompt. Never apply a combined usage total to that last segment.
            out.push(json!({"type":"response_usage","steps":[]}));
        }
        usage
    }
}

fn streamed_output(tokens: &Value, thinking: bool) -> u64 {
    let output = tokens["output"].as_u64().unwrap_or(0);
    if thinking {
        output
    } else {
        output.saturating_sub(tokens["reasoning"].as_u64().unwrap_or(0))
    }
}
