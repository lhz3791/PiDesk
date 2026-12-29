use super::*;

const APPROVAL_CHOICES: &[(&str, &str)] = &[
    ("on-request", "On request"),
    ("untrusted", "Untrusted"),
    ("never", "Never ask"),
];
const SANDBOX_CHOICES: &[(&str, &str)] = &[
    ("workspace-write", "Workspace write"),
    ("read-only", "Read only"),
    ("danger-full-access", "Full access"),
];
const FALLBACK_EFFORTS: &[(&str, &str)] = &[
    ("low", "Low"),
    ("medium", "Medium"),
    ("high", "High"),
    ("xhigh", "Extra high"),
];

fn capitalize(value: &str) -> String {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn is_fast(tier: &str) -> bool {
    matches!(tier, "priority" | "fast")
}

// Newer servers advertise "priority" alongside the legacy "fast" alias.
// Use the catalog's wire id, never a model name or a speed description.
fn fast_tier(row: &Value) -> Option<String> {
    let tier = row["serviceTiers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|tier| tier["id"].as_str())
        .find(|id| is_fast(id))
        .or_else(|| {
            row["additionalSpeedTiers"]
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .find(|id| is_fast(id))
        })?;
    Some(tier.to_owned())
}

// Do not present an unreported or custom policy as a selected preset.
fn normalize_approval_policy(raw: &Value) -> String {
    match raw.as_str() {
        Some(value @ ("on-request" | "untrusted" | "never")) => value.to_owned(),
        _ => String::new(),
    }
}

fn normalize_sandbox_mode(raw: &Value) -> String {
    let candidate = raw.as_str().or_else(|| raw["type"].as_str()).unwrap_or("");
    match candidate {
        "read-only" | "readOnly" => "read-only".to_owned(),
        "danger-full-access" | "dangerFullAccess" => "danger-full-access".to_owned(),
        "workspace-write" | "workspaceWrite" => "workspace-write".to_owned(),
        _ => String::new(),
    }
}

#[derive(Debug, Clone)]
pub struct CodexModelSpec {
    pub id: String,
    pub display_name: String,
    pub supported_efforts: Vec<(String, String)>,
    pub default_effort: String,
    fast_tier: Option<String>,
    pub input_modalities: Vec<String>,
}

impl CodexModelSpec {
    fn from_json(row: &Value) -> Option<Self> {
        if row["hidden"] == true {
            return None;
        }
        let id = row["model"]
            .as_str()
            .or_else(|| row["id"].as_str())
            .filter(|s| !s.is_empty())?;
        let display_name = row["displayName"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_owned();
        let supported_efforts: Vec<(String, String)> = row["supportedReasoningEfforts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| {
                let effort = e["reasoningEffort"].as_str().filter(|s| !s.is_empty())?;
                Some((effort.to_owned(), capitalize(effort)))
            })
            .collect();
        let default_effort = row["defaultReasoningEffort"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| supported_efforts.first().map(|(e, _)| e.clone()))
            .unwrap_or_else(|| "medium".to_owned());
        let mut input_modalities = string_vec(&row["inputModalities"]);
        if input_modalities.is_empty() {
            input_modalities = vec!["text".to_owned(), "image".to_owned()];
        }
        Some(Self {
            id: id.to_owned(),
            display_name,
            supported_efforts,
            default_effort,
            fast_tier: fast_tier(row),
            input_modalities,
        })
    }

    fn to_model_info(&self, provider: &str) -> Value {
        json!({
            "id": self.id,
            "name": self.display_name,
            "provider": provider,
            "api": "codex-app-server",
            "reasoning": !self.supported_efforts.is_empty(),
            "input": self.input_modalities,
            "contextWindow": 0,
            "maxTokens": 0,
        })
    }
}

impl CodexProjector {
    pub fn load_models(&mut self, list_response: &Value) {
        self.models = list_response["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(CodexModelSpec::from_json)
            .collect();
    }

    pub fn apply_thread_settings(&mut self, response: &Value) {
        if let Some(p) = response["modelProvider"].as_str().filter(|s| !s.is_empty()) {
            self.model_provider = p.to_owned();
        }
        let prev_model = self.current_model.clone();
        if let Some(m) = response["model"].as_str().filter(|s| !s.is_empty()) {
            self.current_model = m.to_owned();
        }
        // A follow-up thread/read for history may omit the settings entirely.
        if let Some(tier) = response.get("serviceTier") {
            self.fast_mode = tier.as_str().is_some_and(is_fast);
            self.fast_mode_overridden = false;
        }
        if let Some(e) = response["reasoningEffort"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            self.current_effort = e.to_owned();
        } else if self.current_effort.is_empty() || prev_model != self.current_model {
            if let Some(spec) = self.models.iter().find(|m| m.id == self.current_model) {
                let valid = spec
                    .supported_efforts
                    .iter()
                    .any(|(e, _)| e == &self.current_effort);
                if self.current_effort.is_empty() || !valid {
                    self.current_effort = spec.default_effort.clone();
                }
            }
        }
        if !response["approvalPolicy"].is_null() {
            self.approval_policy = normalize_approval_policy(&response["approvalPolicy"]);
        }
        if !response["sandbox"].is_null() {
            self.sandbox_mode = normalize_sandbox_mode(&response["sandbox"]);
        }
        if let Some(name) = response["thread"]["name"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            self.session_name = Some(name.to_owned());
        }
        if let Some(preview) = response["thread"]["preview"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            self.note_first_message(preview);
        }
    }

    pub fn extract_models(&self) -> Value {
        let mut rows: Vec<Value> = self
            .models
            .iter()
            .map(|m| m.to_model_info(&self.model_provider))
            .collect();
        if !self.current_model.is_empty() && !self.models.iter().any(|m| m.id == self.current_model)
        {
            rows.insert(
                0,
                json!({
                    "id": self.current_model,
                    "name": self.current_model,
                    "provider": self.model_provider,
                    "api": "codex-app-server",
                    "reasoning": true,
                    "input": ["text", "image"],
                    "contextWindow": 0,
                    "maxTokens": 0,
                }),
            );
        }
        Value::Array(rows)
    }

    pub fn current_model(&self) -> Option<Value> {
        if self.current_model.is_empty() {
            return None;
        }
        if let Some(spec) = self.models.iter().find(|m| m.id == self.current_model) {
            return Some(spec.to_model_info(&self.model_provider));
        }
        Some(json!({
            "id": self.current_model,
            "name": self.current_model,
            "provider": self.model_provider,
            "api": "codex-app-server",
            "reasoning": true,
            "input": ["text", "image"],
            "contextWindow": 0,
            "maxTokens": 0,
        }))
    }

    pub fn current_thinking_level(&self) -> String {
        match self.current_effort.as_str() {
            "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" => {
                self.current_effort.clone()
            }
            "ultra" | "persistent" => "max".to_owned(),
            _ => "medium".to_owned(),
        }
    }

    pub fn build_config_options(&self) -> Value {
        let mut model_choices: Vec<Value> = self
            .models
            .iter()
            .map(|m| json!({"value": m.id, "name": m.display_name}))
            .collect();
        if !self.current_model.is_empty() && !self.models.iter().any(|m| m.id == self.current_model)
        {
            model_choices.insert(
                0,
                json!({"value": self.current_model, "name": self.current_model}),
            );
        }
        let effort_choices: Vec<Value> = self
            .models
            .iter()
            .find(|m| m.id == self.current_model)
            .filter(|m| !m.supported_efforts.is_empty())
            .map(|m| {
                m.supported_efforts
                    .iter()
                    .map(|(v, n)| json!({"value": v, "name": n}))
                    .collect()
            })
            .unwrap_or_else(|| {
                FALLBACK_EFFORTS
                    .iter()
                    .map(|(v, n)| json!({"value": v, "name": n}))
                    .collect()
            });
        let make_choices = |items: &[(&str, &str)]| -> Vec<Value> {
            items
                .iter()
                .map(|(v, n)| json!({"value": v, "name": n}))
                .collect()
        };
        let mut options = vec![
            json!({
                "id": "model",
                "category": "model",
                "name": "Model",
                "currentValue": self.current_model,
                "options": model_choices,
            }),
            json!({
                "id": "effort",
                "category": "thought_level",
                "name": "Reasoning",
                "currentValue": self.current_effort,
                "options": effort_choices,
            }),
            json!({
                "id": "approval",
                "category": "mode",
                "name": "Approval",
                "currentValue": self.approval_policy,
                "options": make_choices(APPROVAL_CHOICES),
            }),
            json!({
                "id": "sandbox",
                "category": "other",
                "name": "Sandbox",
                "currentValue": self.sandbox_mode,
                "options": make_choices(SANDBOX_CHOICES),
            }),
        ];
        if self.current_fast_tier().is_some() {
            options.push(json!({
                "id": "fastMode",
                "category": "other",
                "name": "Fast mode",
                "currentValue": if self.fast_mode { "on" } else { "off" },
                "options": [{"value":"off","name":"Off"}, {"value":"on","name":"On"}],
            }));
        }
        Value::Array(options)
    }

    fn current_fast_tier(&self) -> Option<&str> {
        self.models
            .iter()
            .find(|m| m.id == self.current_model)?
            .fast_tier
            .as_deref()
    }

    pub fn apply_speed_override(&self, params: &mut Value) {
        // Omission inherits the thread's setting. Explicit null clears it.
        if self.fast_mode_overridden {
            params["serviceTier"] = if self.fast_mode {
                json!(self.current_fast_tier())
            } else {
                Value::Null
            };
        }
    }

    pub fn set_model(&mut self, model_id: &str) {
        self.current_model = model_id.to_owned();
        if self.fast_mode && self.current_fast_tier().is_none() {
            self.fast_mode = false;
            self.fast_mode_overridden = true;
        }
        if let Some(spec) = self.models.iter().find(|m| m.id == model_id) {
            if !spec.supported_efforts.is_empty()
                && !spec
                    .supported_efforts
                    .iter()
                    .any(|(e, _)| e == &self.current_effort)
            {
                self.current_effort = spec.default_effort.clone();
            }
        }
    }

    pub fn set_config_option(&mut self, option_id: &str, value: &str) {
        match option_id {
            "model" => self.set_model(value),
            "effort" => self.current_effort = value.to_owned(),
            "fastMode" if self.current_fast_tier().is_some() && matches!(value, "on" | "off") => {
                self.fast_mode = value == "on";
                self.fast_mode_overridden = true;
            }
            "approval" | "mode" if APPROVAL_CHOICES.iter().any(|(id, _)| *id == value) => {
                self.approval_policy = value.to_owned();
                self.approval_overridden = true;
            }
            "sandbox" if SANDBOX_CHOICES.iter().any(|(id, _)| *id == value) => {
                self.sandbox_mode = value.to_owned();
                self.sandbox_overridden = true;
            }
            _ => {}
        }
    }

    pub fn sandbox_policy_value(&self) -> Value {
        match self.sandbox_mode.as_str() {
            "read-only" => json!({"type": "readOnly"}),
            "danger-full-access" => json!({"type": "dangerFullAccess"}),
            _ => json!({"type": "workspaceWrite"}),
        }
    }
}
