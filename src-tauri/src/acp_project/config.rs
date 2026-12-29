use super::*;

/// Computes effective PiDesk capabilities from ACP `initialize.result.agentCapabilities`.
pub fn capabilities_from_init(harness: HarnessId, agent_caps: &Value) -> Value {
    let mut caps = acp_default_capabilities(harness);
    caps["loadSession"] = json!(agent_caps["loadSession"] == true);
    caps["listSessions"] = json!(true);
    caps["deleteSession"] = json!(true);
    caps["renameSession"] = json!(true);
    caps
}

/// Normalizes ACP `configOptions` (or synthesizes them from legacy `modes`/`models`).
pub fn extract_config_options(result: &Value) -> Value {
    if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
        let normalized: Vec<Value> = options
            .iter()
            .filter_map(|opt| {
                let id = opt["id"].as_str()?;
                let name = opt["name"].as_str().unwrap_or(id);
                let current = opt["currentValue"].as_str().unwrap_or("");
                let category = match opt["category"].as_str() {
                    Some("model") => "model",
                    Some("mode") => "mode",
                    Some("thought_level") => "thought_level",
                    _ => "other",
                };
                let choices: Vec<Value> = opt["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|c| {
                        let value = c["value"].as_str()?;
                        let mut item = json!({
                            "value": value,
                            "name": c["name"].as_str().unwrap_or(value),
                        });
                        if let Some(desc) = c["description"].as_str() {
                            item["description"] = Value::String(desc.to_owned());
                        }
                        Some(item)
                    })
                    .collect();
                Some(json!({
                    "id": id,
                    "category": category,
                    "name": name,
                    "currentValue": current,
                    "options": choices,
                }))
            })
            .collect();
        return Value::Array(normalized);
    }

    let mut synthesized = Vec::new();
    if let Some(models) = result
        .get("models")
        .and_then(|m| m.get("availableModels"))
        .and_then(Value::as_array)
    {
        let choices: Vec<Value> = models
            .iter()
            .filter_map(|m| {
                let id = m["modelId"].as_str()?;
                Some(json!({"value": id, "name": m["name"].as_str().unwrap_or(id)}))
            })
            .collect();
        if !choices.is_empty() {
            synthesized.push(json!({
                "id": "model",
                "category": "model",
                "name": "Model",
                "currentValue": result["models"]["currentModelId"].as_str().unwrap_or(""),
                "options": choices,
            }));
        }
    }
    if let Some(modes) = result
        .get("modes")
        .and_then(|m| m.get("availableModes"))
        .and_then(Value::as_array)
    {
        let choices: Vec<Value> = modes
            .iter()
            .filter_map(|m| {
                let id = m["id"].as_str()?;
                let mut item = json!({"value": id, "name": m["name"].as_str().unwrap_or(id)});
                if let Some(desc) = m["description"].as_str() {
                    item["description"] = Value::String(desc.to_owned());
                }
                Some(item)
            })
            .collect();
        if !choices.is_empty() {
            synthesized.push(json!({
                "id": "mode",
                "category": "mode",
                "name": "Mode",
                "currentValue": result["modes"]["currentModeId"].as_str().unwrap_or(""),
                "options": choices,
            }));
        }
    }
    Value::Array(synthesized)
}

fn model_entry(value: &str, name: &str, harness: HarnessId) -> Value {
    let (provider, id) = match value.split_once('/') {
        Some((p, rest)) if !p.is_empty() && !rest.is_empty() => (p, rest),
        _ => (harness.as_str(), value),
    };
    let mut entry = json!({
        "id": id,
        "name": name,
        "provider": provider,
        "api": "acp",
        "reasoning": true,
        "input": ["text", "image"],
        "contextWindow": 0,
        "maxTokens": 0,
    });
    // OpenCode prefixes ACP labels with the provider's display name, which
    // can differ from its ID. Keep it searchable without repeating it in rows.
    if harness == HarnessId::OpenCode && id != value {
        if name == value {
            entry["name"] = json!(id);
        } else if let Some((prefix, label)) = name.split_once(" / ") {
            if !prefix.trim().is_empty() && !label.trim().is_empty() {
                entry["providerName"] = json!(prefix.trim());
                entry["name"] = json!(label.trim());
            }
        }
    }
    entry
}

pub fn find_model_option(config_options: &Value) -> Option<&Value> {
    config_options
        .as_array()?
        .iter()
        .find(|opt| opt["category"] == "model" || opt["id"] == "model")
}

pub fn extract_models(config_options: &Value, harness: HarnessId) -> Value {
    let Some(opt) = find_model_option(config_options) else {
        return json!([]);
    };
    let rows: Vec<Value> = opt["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let value = c["value"].as_str()?;
            let name = c["name"].as_str().unwrap_or(value);
            Some(model_entry(value, name, harness))
        })
        .collect();
    Value::Array(rows)
}

pub fn current_model(config_options: &Value, harness: HarnessId) -> Option<Value> {
    let opt = find_model_option(config_options)?;
    let value = opt["currentValue"].as_str().filter(|s| !s.is_empty())?;
    let name = opt["options"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["value"] == value)
        .and_then(|c| c["name"].as_str())
        .unwrap_or(value);
    Some(model_entry(value, name, harness))
}

pub fn current_thinking_level(config_options: &Value) -> String {
    let Some(val) = config_options
        .as_array()
        .into_iter()
        .flatten()
        .find(|opt| opt["category"] == "thought_level" || opt["id"] == "effort")
        .and_then(|opt| opt["currentValue"].as_str())
    else {
        return "off".to_owned();
    };
    match val {
        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" => val.to_owned(),
        "default" => "medium".to_owned(),
        _ => "off".to_owned(),
    }
}

impl AcpProjector {
    // ACP replaces its entire option list after mode/model changes. Keep session
    // rules separate so they survive updates but never carry into another chat.
    pub fn visible_options(&self) -> Value {
        let mut options = self.config_options.clone();
        if let (Some(items), Some(policy)) = (options.as_array_mut(), &self.session_permissions) {
            if !items.iter().any(|item| item["id"] == policy["id"]) {
                items.push(policy.clone());
            }
        }
        options
    }
}
