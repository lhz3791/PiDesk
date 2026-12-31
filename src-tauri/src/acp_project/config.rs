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

/// Synthesizes a normalized `mode` config option from ACP `result.modes`.
fn extract_mode_option(result: &Value) -> Option<Value> {
    let modes = result
        .get("modes")
        .and_then(|m| m.get("availableModes"))
        .and_then(Value::as_array)?;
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
    if choices.is_empty() {
        return None;
    }
    Some(json!({
        "id": "mode",
        "category": "mode",
        "name": "Mode",
        "currentValue": result["modes"]["currentModeId"].as_str().unwrap_or(""),
        "options": choices,
    }))
}

/// Normalizes ACP `configOptions` (or synthesizes them from legacy `modes`/`models`).
pub fn extract_config_options(result: &Value) -> Value {
    if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
        let mut normalized: Vec<Value> = options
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
        // Harnesses such as Grok Build return `modes` alongside `configOptions`
        // rather than duplicating the mode selector inside `configOptions`.
        let has_mode = normalized
            .iter()
            .any(|opt| opt["category"] == "mode" || opt["id"] == "mode");
        if !has_mode {
            if let Some(mode_opt) = extract_mode_option(result) {
                normalized.push(mode_opt);
            }
        }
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
    if let Some(mode_opt) = extract_mode_option(result) {
        synthesized.push(mode_opt);
    }
    Value::Array(synthesized)
}

/// Preserves an existing `mode` option when an updated `configOptions` list
/// (e.g. from `session/set_config_option`) omits it.
pub fn merge_config_options(previous: &Value, mut next: Value) -> Value {
    let Some(next_arr) = next.as_array_mut() else {
        return previous.clone();
    };
    if next_arr.is_empty() {
        return previous.clone();
    }
    let has_mode = next_arr
        .iter()
        .any(|opt| opt["category"] == "mode" || opt["id"] == "mode");
    if !has_mode {
        if let Some(prev_mode) = previous
            .as_array()
            .into_iter()
            .flatten()
            .find(|opt| opt["category"] == "mode" || opt["id"] == "mode")
        {
            next_arr.push(prev_mode.clone());
        }
    }
    next
}

/// Extracts per-model `(contextWindow, supportsReasoning)` metadata from
/// `models.availableModels` or `_meta.modelState.availableModels`.
pub fn extract_model_metadata(result: &Value) -> HashMap<String, (u64, bool)> {
    let mut map = HashMap::new();
    let list = result
        .get("models")
        .and_then(|m| m.get("availableModels"))
        .or_else(|| {
            result
                .get("_meta")
                .and_then(|m| m.get("modelState"))
                .and_then(|m| m.get("availableModels"))
        })
        .and_then(Value::as_array);
    for item in list.into_iter().flatten() {
        let Some(id) = item["modelId"].as_str().filter(|s| !s.is_empty()) else {
            continue;
        };
        let meta = &item["_meta"];
        let context = meta["totalContextTokens"]
            .as_u64()
            .or_else(|| meta["contextWindow"].as_u64())
            .unwrap_or(0);
        let reasoning = meta["supportsReasoningEffort"].as_bool().unwrap_or(true);
        if context > 0 || !reasoning {
            map.insert(id.to_owned(), (context, reasoning));
        }
    }
    map
}

fn model_entry(
    value: &str,
    name: &str,
    harness: HarnessId,
    meta: Option<&HashMap<String, (u64, bool)>>,
) -> Value {
    let (provider, id) = match value.split_once('/') {
        Some((p, rest)) if !p.is_empty() && !rest.is_empty() => (p, rest),
        _ => (harness.as_str(), value),
    };
    let (context_window, reasoning) = meta
        .and_then(|m| m.get(value).or_else(|| m.get(id)).copied())
        .unwrap_or((0, true));
    let mut entry = json!({
        "id": id,
        "name": name,
        "provider": provider,
        "api": "acp",
        "reasoning": reasoning,
        "input": ["text", "image"],
        "contextWindow": context_window,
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

#[cfg(test)]
pub fn extract_models(config_options: &Value, harness: HarnessId) -> Value {
    extract_models_with_meta(config_options, harness, &HashMap::new())
}

pub fn extract_models_with_meta(
    config_options: &Value,
    harness: HarnessId,
    meta: &HashMap<String, (u64, bool)>,
) -> Value {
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
            Some(model_entry(value, name, harness, Some(meta)))
        })
        .collect();
    Value::Array(rows)
}

#[cfg(test)]
pub fn current_model(config_options: &Value, harness: HarnessId) -> Option<Value> {
    current_model_with_meta(config_options, harness, &HashMap::new())
}

pub fn current_model_with_meta(
    config_options: &Value,
    harness: HarnessId,
    meta: &HashMap<String, (u64, bool)>,
) -> Option<Value> {
    let opt = find_model_option(config_options)?;
    let value = opt["currentValue"].as_str().filter(|s| !s.is_empty())?;
    let name = opt["options"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["value"] == value)
        .and_then(|c| c["name"].as_str())
        .unwrap_or(value);
    Some(model_entry(value, name, harness, Some(meta)))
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
        "none" => "off".to_owned(),
        "default" => "medium".to_owned(),
        _ => "off".to_owned(),
    }
}

impl AcpProjector {
    /// Keeps `context_size` aligned with the active model's declared context window.
    pub fn sync_model_context_window(&mut self) {
        if let Some(model) = current_model_with_meta(&self.config_options, self.harness, &self.model_meta) {
            if let Some(window) = model["contextWindow"].as_u64().filter(|w| *w > 0) {
                self.context_size = Some(window);
            }
        }
    }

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
