//! Curated built-in harness registry, safe CLI probing, capabilities, and
//! opaque session references. The WebView may only select built-in IDs.
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

mod cli;
pub(crate) use cli::invalidate_version;
use cli::{classify_opencode_version_output, find_on_path, opencode_candidates, run_version_probe};

const ACP_PREFIX: &str = "acp://";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HarnessProtocol {
    PiRpc,
    Acp,
    CodexAppServer,
}

impl HarnessProtocol {
    pub fn as_str(self) -> &'static str {
        match self {
            HarnessProtocol::PiRpc => "pi-rpc",
            HarnessProtocol::Acp => "acp",
            HarnessProtocol::CodexAppServer => "codex-app-server",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HarnessId {
    Pi,
    OpenCode,
    Gemini,
    Claude,
    Codex,
}

impl HarnessId {
    pub const VISIBLE: [HarnessId; 3] = [HarnessId::Pi, HarnessId::OpenCode, HarnessId::Codex];

    pub fn as_str(self) -> &'static str {
        match self {
            HarnessId::Pi => "pi",
            HarnessId::OpenCode => "opencode",
            HarnessId::Gemini => "gemini",
            HarnessId::Claude => "claude",
            HarnessId::Codex => "codex",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "pi" => Some(HarnessId::Pi),
            "opencode" => Some(HarnessId::OpenCode),
            "gemini" => Some(HarnessId::Gemini),
            "claude" => Some(HarnessId::Claude),
            "codex" => Some(HarnessId::Codex),
            _ => None,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            HarnessId::Pi => "Pi",
            HarnessId::OpenCode => "OpenCode",
            HarnessId::Gemini => "Gemini CLI",
            HarnessId::Claude => "Claude Code",
            HarnessId::Codex => "Codex CLI",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            HarnessId::Pi => "Pi",
            HarnessId::OpenCode => "OC",
            HarnessId::Gemini => "GM",
            HarnessId::Claude => "CL",
            HarnessId::Codex => "CX",
        }
    }

    pub fn protocol(self) -> HarnessProtocol {
        match self {
            HarnessId::Pi => HarnessProtocol::PiRpc,
            HarnessId::Codex => HarnessProtocol::CodexAppServer,
            _ => HarnessProtocol::Acp,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRef {
    pub harness: HarnessId,
    pub native_id: String,
}

impl SessionRef {
    pub fn parse(raw: &str) -> Result<Self> {
        if !raw.starts_with(ACP_PREFIX) {
            return Ok(Self {
                harness: HarnessId::Pi,
                native_id: raw.to_owned(),
            });
        }
        let rest = &raw[ACP_PREFIX.len()..];
        let Some((id_str, native_id)) = rest.split_once('/') else {
            bail!("Invalid ACP session reference");
        };
        ensure!(!native_id.is_empty(), "Empty ACP session id");
        let Some(harness) = HarnessId::parse(id_str) else {
            bail!("Unsupported ACP harness: {id_str}");
        };
        ensure!(harness != HarnessId::Pi, "Pi sessions cannot use acp://");
        Ok(Self {
            harness,
            native_id: native_id.to_owned(),
        })
    }

    pub fn format(&self) -> String {
        if self.harness == HarnessId::Pi {
            self.native_id.clone()
        } else {
            format!("{ACP_PREFIX}{}/{}", self.harness.as_str(), self.native_id)
        }
    }
}

/// Resolves the command and arguments used to launch a curated ACP harness.
pub fn spawn_spec(id: HarnessId, executable: &Path) -> Result<(PathBuf, Vec<&'static str>)> {
    let args = match id {
        HarnessId::OpenCode => vec!["acp"],
        HarnessId::Gemini => vec!["--acp"],
        HarnessId::Claude => vec![],
        HarnessId::Codex => vec![],
        HarnessId::Pi => bail!("Pi uses pi-rpc, not ACP"),
    };
    Ok((executable.to_path_buf(), args))
}

pub fn pi_capabilities() -> Value {
    json!({
        "listSessions": true,
        "loadSession": true,
        "resumeOnRestart": true,
        "dormantPreview": true,
        "steeringQueue": true,
        "fork": true,
        "revert": "chat-only",
        "compact": true,
        "sessionTree": true,
        "archive": true,
        "renameSession": true,
        "deleteSession": true,
        "usageStats": true,
        "providerSettings": true,
        "mcpSettings": true,
        "projectTrust": true,
        "quickCommit": true,
        "configOptions": true,
    })
}

pub fn acp_default_capabilities(id: HarnessId) -> Value {
    json!({
        "listSessions": true,
        "loadSession": true,
        "resumeOnRestart": false,
        "dormantPreview": false,
        "steeringQueue": false,
        "fork": false,
        "revert": false,
        "compact": false,
        "sessionTree": true,
        "archive": false,
        "renameSession": false,
        "deleteSession": true,
        "usageStats": true,
        "providerSettings": true,
        "mcpSettings": true,
        "projectTrust": false,
        "quickCommit": id == HarnessId::OpenCode,
        "configOptions": true,
    })
}

pub fn codex_capabilities() -> Value {
    let mut caps = acp_default_capabilities(HarnessId::Codex);
    caps["quickCommit"] = json!(true);
    caps["directSteering"] = json!(true);
    caps["renameSession"] = json!(true);
    caps["compact"] = json!(true);
    caps
}

pub fn capabilities_for_protocol(id: HarnessId, protocol: HarnessProtocol) -> Value {
    match protocol {
        HarnessProtocol::PiRpc => pi_capabilities(),
        HarnessProtocol::CodexAppServer => codex_capabilities(),
        HarnessProtocol::Acp => acp_default_capabilities(id),
    }
}

pub fn capabilities_for(id: HarnessId) -> Value {
    capabilities_for_protocol(id, id.protocol())
}

#[derive(Debug, Clone)]
pub struct ProbedHarness {
    pub id: HarnessId,
    pub protocol: HarnessProtocol,
    pub available: bool,
    pub executable: Option<PathBuf>,
    pub version: Option<String>,
    pub missing_reason: Option<String>,
}

impl ProbedHarness {
    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "id": self.id.as_str(),
            "name": self.id.display_name(),
            "shortLabel": self.id.short_label(),
            "protocol": self.protocol.as_str(),
            "available": self.available,
            "capabilities": capabilities_for_protocol(self.id, self.protocol),
        });
        if let Some(version) = &self.version {
            v["version"] = Value::String(version.clone());
        }
        if let Some(reason) = &self.missing_reason {
            v["missingReason"] = Value::String(reason.clone());
        }
        v
    }
}

fn probe_opencode() -> ProbedHarness {
    let candidates = opencode_candidates();

    let mut saw_desktop_only = false;
    for candidate in candidates {
        let Some(output) = run_version_probe(&candidate) else {
            continue;
        };
        match classify_opencode_version_output(&output) {
            Ok(version) => {
                #[cfg(windows)]
                cli::remember_opencode(&candidate);
                return ProbedHarness {
                    id: HarnessId::OpenCode,
                    protocol: HarnessProtocol::Acp,
                    available: true,
                    executable: Some(candidate),
                    version: Some(version),
                    missing_reason: None,
                };
            }
            Err("desktop-binary-only") => saw_desktop_only = true,
            Err(_) => {}
        }
    }

    ProbedHarness {
        id: HarnessId::OpenCode,
        protocol: HarnessProtocol::Acp,
        available: false,
        executable: None,
        version: None,
        missing_reason: saw_desktop_only.then(|| "desktop-binary-only".to_owned()),
    }
}

fn first_version_line(bin: &Path) -> Option<String> {
    let output = run_version_probe(bin)?;
    let line = output.lines().find(|l| !l.trim().is_empty())?.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

fn probe_codex() -> ProbedHarness {
    if let Some(exe) = find_on_path(&["codex"]) {
        let version = first_version_line(&exe);
        return ProbedHarness {
            id: HarnessId::Codex,
            protocol: HarnessProtocol::CodexAppServer,
            available: true,
            executable: Some(exe),
            version,
            missing_reason: None,
        };
    }
    if let Some(exe) = find_on_path(&["codex-acp"]) {
        let version = first_version_line(&exe);
        return ProbedHarness {
            id: HarnessId::Codex,
            protocol: HarnessProtocol::Acp,
            available: true,
            executable: Some(exe),
            version,
            missing_reason: None,
        };
    }
    ProbedHarness {
        id: HarnessId::Codex,
        protocol: HarnessProtocol::CodexAppServer,
        available: false,
        executable: None,
        version: None,
        missing_reason: None,
    }
}

pub fn probe_one(id: HarnessId, pi_runtime: Option<&Value>) -> ProbedHarness {
    match id {
        HarnessId::Pi => {
            let outdated = pi_runtime.is_some_and(|rt| rt["nodeTooOld"] == true);
            let version = pi_runtime
                .and_then(|r| r["version"].as_str())
                .map(str::to_owned);
            ProbedHarness {
                id,
                protocol: HarnessProtocol::PiRpc,
                available: pi_runtime.is_some() && !outdated,
                executable: None,
                version,
                missing_reason: outdated.then(|| "node-too-old".into()),
            }
        }
        HarnessId::OpenCode => probe_opencode(),
        HarnessId::Gemini => {
            let exe = find_on_path(&["gemini"]);
            let version = exe.as_deref().and_then(first_version_line);
            ProbedHarness {
                id,
                protocol: HarnessProtocol::Acp,
                available: exe.is_some(),
                executable: exe,
                version,
                missing_reason: None,
            }
        }
        HarnessId::Claude => {
            let exe = find_on_path(&["claude-agent-acp"]);
            let version = exe.as_deref().and_then(first_version_line);
            ProbedHarness {
                id,
                protocol: HarnessProtocol::Acp,
                available: exe.is_some(),
                executable: exe,
                version,
                missing_reason: None,
            }
        }
        HarnessId::Codex => probe_codex(),
    }
}

pub fn probe_all(pi_runtime: Option<&Value>) -> Vec<Value> {
    HarnessId::VISIBLE
        .into_iter()
        .map(|id| probe_one(id, pi_runtime).to_json())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incompatible_pi_keeps_its_version_but_cannot_start() {
        let mut rt = json!({"version":"1.2.3","nodeTooOld":true});
        let info = probe_one(HarnessId::Pi, Some(&rt)).to_json();
        assert_eq!(info["version"], "1.2.3");
        assert_eq!(info["missingReason"], "node-too-old");
        assert_eq!(info["available"], false);
        rt["nodeTooOld"] = json!(false);
        assert!(probe_one(HarnessId::Pi, Some(&rt)).available);
    }

    #[test]
    fn session_ref_round_trips_and_validates() {
        let pi_ref = SessionRef::parse("/home/user/.pi/agent/sessions/a.jsonl").unwrap();
        assert_eq!(pi_ref.harness, HarnessId::Pi);
        assert_eq!(pi_ref.native_id, "/home/user/.pi/agent/sessions/a.jsonl");
        assert_eq!(pi_ref.format(), "/home/user/.pi/agent/sessions/a.jsonl");

        let oc_ref = SessionRef::parse("acp://opencode/ses_123").unwrap();
        assert_eq!(oc_ref.harness, HarnessId::OpenCode);
        assert_eq!(oc_ref.native_id, "ses_123");
        assert_eq!(oc_ref.format(), "acp://opencode/ses_123");

        assert!(SessionRef::parse("acp://unknown/ses_1").is_err());
        assert!(SessionRef::parse("acp://pi/a.jsonl").is_err());
        assert!(SessionRef::parse("acp://opencode/").is_err());
        assert!(SessionRef::parse("acp://opencode").is_err());
    }

    #[test]
    fn opencode_version_classifier_rejects_desktop_gui_binary() {
        assert_eq!(
            classify_opencode_version_output("opencode-rune 2.6.6 (stable)\n"),
            Err("desktop-binary-only")
        );
        assert_eq!(
            classify_opencode_version_output("OpenCode-Rune 3.0.0"),
            Err("desktop-binary-only")
        );
        assert_eq!(
            classify_opencode_version_output("   \n"),
            Err("empty-version")
        );
        assert_eq!(
            classify_opencode_version_output("opencode 1.2.3\n"),
            Ok("opencode 1.2.3".to_owned())
        );
        assert_eq!(
            classify_opencode_version_output("1.2.3"),
            Ok("1.2.3".to_owned())
        );
        assert_eq!(
            classify_opencode_version_output("opencode v2.6.6\n"),
            Ok("opencode v2.6.6".to_owned())
        );
    }

    #[test]
    fn spawn_spec_maps_curated_acp_harnesses() {
        let exe = Path::new("/usr/local/bin/opencode");
        assert_eq!(spawn_spec(HarnessId::OpenCode, exe).unwrap().1, vec!["acp"]);
        assert_eq!(spawn_spec(HarnessId::Gemini, exe).unwrap().1, vec!["--acp"]);
        assert!(spawn_spec(HarnessId::Claude, exe).unwrap().1.is_empty());
        assert!(spawn_spec(HarnessId::Codex, exe).unwrap().1.is_empty());
        assert!(spawn_spec(HarnessId::Pi, exe).is_err());
    }

    #[test]
    fn quick_commit_requires_a_native_one_shot_command() {
        for id in HarnessId::VISIBLE {
            assert_eq!(capabilities_for(id)["quickCommit"], true);
        }
        for id in [HarnessId::Codex, HarnessId::Gemini, HarnessId::Claude] {
            assert_eq!(
                capabilities_for_protocol(id, HarnessProtocol::Acp)["quickCommit"],
                false
            );
        }
    }

    #[test]
    fn codex_capabilities_enable_rename_and_config() {
        let caps = capabilities_for(HarnessId::Codex);
        assert_eq!(caps["directSteering"], true);
        assert_eq!(caps["steeringQueue"], false);
        assert_eq!(caps["renameSession"], true);
        assert_eq!(caps["deleteSession"], true);
        assert_eq!(caps["loadSession"], true);
        assert_eq!(caps["providerSettings"], true);
        assert_eq!(caps["mcpSettings"], true);
        assert_eq!(HarnessId::Codex.protocol(), HarnessProtocol::CodexAppServer);
    }

    #[test]
    fn probe_all_exposes_only_visible_harnesses() {
        let ids: Vec<&str> = probe_all(None)
            .into_iter()
            .filter_map(|v| {
                v["id"].as_str().map(|s| match s {
                    "pi" => "pi",
                    "opencode" => "opencode",
                    "codex" => "codex",
                    "gemini" => "gemini",
                    "claude" => "claude",
                    _ => "other",
                })
            })
            .collect();
        assert_eq!(ids, vec!["pi", "opencode", "codex"]);
    }

    #[test]
    fn codex_acp_fallback_advertises_acp_capabilities() {
        let probed = ProbedHarness {
            id: HarnessId::Codex,
            protocol: HarnessProtocol::Acp,
            available: true,
            executable: Some(PathBuf::from("/usr/bin/codex-acp")),
            version: None,
            missing_reason: None,
        };
        let payload = probed.to_json();
        assert_ne!(payload["capabilities"]["directSteering"], true);
        assert_eq!(payload["capabilities"]["renameSession"], false);
        assert_eq!(payload["capabilities"]["compact"], false);
    }
}
