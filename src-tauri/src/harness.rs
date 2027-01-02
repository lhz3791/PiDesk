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
    Grok,
}

impl HarnessId {
    #[cfg(test)]
    pub const VISIBLE: [HarnessId; 4] = [
        HarnessId::Pi,
        HarnessId::OpenCode,
        HarnessId::Codex,
        HarnessId::Grok,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            HarnessId::Pi => "pi",
            HarnessId::OpenCode => "opencode",
            HarnessId::Gemini => "gemini",
            HarnessId::Claude => "claude",
            HarnessId::Codex => "codex",
            HarnessId::Grok => "grok",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "pi" => Some(HarnessId::Pi),
            "opencode" => Some(HarnessId::OpenCode),
            "gemini" => Some(HarnessId::Gemini),
            "claude" => Some(HarnessId::Claude),
            "codex" => Some(HarnessId::Codex),
            "grok" => Some(HarnessId::Grok),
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
            HarnessId::Grok => "Grok Build",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            HarnessId::Pi => "Pi",
            HarnessId::OpenCode => "OC",
            HarnessId::Gemini => "GM",
            HarnessId::Claude => "CL",
            HarnessId::Codex => "CX",
            HarnessId::Grok => "GK",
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
        HarnessId::Grok => vec!["agent", "stdio"],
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
        "compact": id == HarnessId::Grok,
        "sessionTree": true,
        "archive": false,
        "renameSession": id == HarnessId::Grok,
        "deleteSession": true,
        "usageStats": true,
        "providerSettings": true,
        "mcpSettings": true,
        "projectTrust": false,
        "configOptions": true,
    })
}

pub fn codex_capabilities() -> Value {
    let mut caps = acp_default_capabilities(HarnessId::Codex);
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
        HarnessId::Grok => {
            let exe = find_on_path(&["grok"]);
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
    }
}

#[cfg(test)]
pub fn probe_all(pi_runtime: Option<&Value>) -> Vec<Value> {
    // Probe independent CLIs concurrently, preserving the picker order.
    std::thread::scope(|scope| {
        let probes = HarnessId::VISIBLE.map(|id| scope.spawn(move || probe_one(id, pi_runtime)));
        probes
            .into_iter()
            .map(|probe| probe.join().unwrap().to_json())
            .collect()
    })
}

#[cfg(test)]
mod tests;
