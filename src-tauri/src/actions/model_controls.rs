//! Pi exposes dedicated model commands. Other kernels expose their choices
//! in the session configuration and apply them through set_config_option.
use super::*;
use crate::harness::HarnessId;

pub(super) fn thinking(agent: &Agent, channel: &str, value: &Value) -> Result<Value> {
    if agent.harness == HarnessId::Pi {
        return Ok(match channel {
            "pi:get-thinking-levels" => {
                agent.ask(json!({"type":"get_available_thinking_levels"}))?["levels"].take()
            }
            "pi:set-thinking-level" => {
                agent.ask(json!({"type":"set_thinking_level","level":value}))?
            }
            _ => agent.ask(json!({"type":"cycle_thinking_level"}))?["level"].take(),
        });
    }
    let backend = agent.backend()?;
    let state = backend.state()?;
    let option = state["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|item| item["category"] == "thought_level" || item["id"] == "effort");
    let levels = levels(option);
    if channel == "pi:get-thinking-levels" {
        return Ok(json!(levels));
    }
    let next = if channel == "pi:set-thinking-level" {
        let requested = string(value)?;
        ensure!(levels.contains(&requested), "Unsupported thinking level");
        requested
    } else {
        if levels.is_empty() {
            return Ok(Value::Null);
        }
        let current = option.and_then(|o| o["currentValue"].as_str());
        let index = levels.iter().position(|level| Some(*level) == current);
        levels[index.map_or(0, |i| (i + 1) % levels.len())]
    };
    let id = option
        .and_then(|o| o["id"].as_str())
        .context("Missing reasoning option")?;
    backend.set_config_option(id, next)?;
    Ok(json!(next))
}

// Only expose values representable by the shared ThinkingLevel type.
// Other variants remain available in the native configuration picker.
fn levels(option: Option<&Value>) -> Vec<&str> {
    option
        .and_then(|o| o["options"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|choice| choice["value"].as_str())
        .filter(|level| {
            matches!(
                *level,
                "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            )
        })
        .collect()
}

#[test]
fn thinking_levels_follow_native_order_and_skip_nonstandard_variants() {
    let option = json!({"options":[{"value":"high"},{"value":"default"},{"value":"low"}]});
    assert_eq!(levels(Some(&option)), ["high", "low"]);
    assert!(levels(None).is_empty());
}
