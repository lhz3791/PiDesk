//! Proxy environment resolution for PiDesk's Node helper (`config.cjs`).
//!
//! Node's built-in `fetch()` (undici) ignores `HTTP_PROXY`/`HTTPS_PROXY` unless
//! `NODE_USE_ENV_PROXY=1` is set, and on Windows/macOS GUI apps do not receive
//! OS system proxy settings as process environment variables. Explicit env vars
//! always win; OS system proxy settings are read only as a fallback for network
//! helper commands so local settings/workspace calls never spawn extra processes.

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SystemProxy {
    pub http: Option<String>,
    pub https: Option<String>,
    pub no_proxy: Option<String>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
fn normalize_http_proxy(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    if let Some(index) = trimmed.find("://") {
        let scheme = &trimmed[..index];
        return (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
            .then(|| trimmed.to_owned());
    }
    Some(format!("http://{trimmed}"))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn format_host_port(host: &str, port: Option<&str>) -> Option<String> {
    let host = host.trim();
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return None;
    }
    if host.contains("://") {
        return normalize_http_proxy(host);
    }
    let formatted_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    match port.map(str::trim).filter(|p| !p.is_empty() && *p != "0") {
        Some(port) if port.chars().all(|c| c.is_ascii_digit()) => {
            Some(format!("http://{formatted_host}:{port}"))
        }
        Some(_) => None,
        None => Some(format!("http://{formatted_host}")),
    }
}

/// Parses `reg query "HKCU\...\Internet Settings"` stdout into HTTP(S) proxy values.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn parse_windows_reg_proxy(output: &str) -> Option<SystemProxy> {
    let mut enabled = false;
    let mut server: Option<&str> = None;
    let mut override_list: Option<&str> = None;

    for line in output.lines() {
        let trimmed = line.trim();
        let mut parts = trimmed.split_whitespace();
        let Some(name) = parts.next() else { continue };
        let Some(kind) = parts.next() else { continue };
        let rest = trimmed[name.len()..].trim_start();
        let Some(value) = rest.strip_prefix(kind).map(str::trim) else {
            continue;
        };
        if name.eq_ignore_ascii_case("ProxyEnable") {
            let parsed = value
                .strip_prefix("0x")
                .or_else(|| value.strip_prefix("0X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| value.parse::<u32>().ok());
            enabled = parsed.is_some_and(|n| n != 0);
        } else if name.eq_ignore_ascii_case("ProxyServer") && !value.is_empty() {
            server = Some(value);
        } else if name.eq_ignore_ascii_case("ProxyOverride") && !value.is_empty() {
            override_list = Some(value);
        }
    }

    if !enabled {
        return None;
    }
    let server = server?;
    let mut proxy = SystemProxy::default();
    if server.contains('=') {
        for entry in server.split(';') {
            let Some((scheme, target)) = entry.split_once('=') else {
                continue;
            };
            let scheme = scheme.trim();
            if scheme.eq_ignore_ascii_case("http") {
                proxy.http = normalize_http_proxy(target);
            } else if scheme.eq_ignore_ascii_case("https") {
                proxy.https = normalize_http_proxy(target);
            }
        }
    } else if let Some(url) = normalize_http_proxy(server) {
        proxy.http = Some(url.clone());
        proxy.https = Some(url);
    }

    if proxy.http.is_none() && proxy.https.is_none() {
        return None;
    }

    if let Some(raw) = override_list {
        let mut entries = Vec::new();
        for item in raw.split([';', ',']).map(str::trim).filter(|s| !s.is_empty()) {
            if item.eq_ignore_ascii_case("<local>") {
                for local in ["localhost", "127.0.0.1", "::1"] {
                    if !entries.iter().any(|existing: &String| existing == local) {
                        entries.push(local.to_owned());
                    }
                }
            } else if !entries.iter().any(|existing| existing == item) {
                entries.push(item.to_owned());
            }
        }
        if !entries.is_empty() {
            proxy.no_proxy = Some(entries.join(","));
        }
    }
    Some(proxy)
}

/// Parses `scutil --proxy` stdout into HTTP(S) proxy values.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn parse_macos_scutil_proxy(output: &str) -> Option<SystemProxy> {
    let mut http_enable = false;
    let mut http_host: Option<&str> = None;
    let mut http_port: Option<&str> = None;
    let mut https_enable = false;
    let mut https_host: Option<&str> = None;
    let mut https_port: Option<&str> = None;
    let mut exceptions = Vec::new();
    let mut in_exceptions = false;

    for line in output.lines() {
        let trimmed = line.trim();
        if in_exceptions {
            if trimmed == "}" {
                in_exceptions = false;
                continue;
            }
            if let Some((_, value)) = trimmed.split_once(':') {
                let value = value.trim();
                if !value.is_empty() && !exceptions.iter().any(|existing: &String| existing == value)
                {
                    exceptions.push(value.to_owned());
                }
            }
            continue;
        }
        let Some((key, value)) = trimmed.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim();
        match key {
            "ExceptionsList" if value.contains("<array>") => in_exceptions = true,
            "HTTPEnable" => http_enable = value == "1",
            "HTTPProxy" => http_host = Some(value),
            "HTTPPort" => http_port = Some(value),
            "HTTPSEnable" => https_enable = value == "1",
            "HTTPSProxy" => https_host = Some(value),
            "HTTPSPort" => https_port = Some(value),
            _ => {}
        }
    }

    let http = if http_enable {
        http_host.and_then(|host| format_host_port(host, http_port))
    } else {
        None
    };
    let https = if https_enable {
        https_host.and_then(|host| format_host_port(host, https_port))
    } else {
        None
    };
    if http.is_none() && https.is_none() {
        return None;
    }
    let no_proxy = (!exceptions.is_empty()).then(|| exceptions.join(","));
    Some(SystemProxy {
        http,
        https,
        no_proxy,
    })
}

#[cfg(target_os = "windows")]
fn detect_os_proxy() -> Option<SystemProxy> {
    let output = crate::child("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_windows_reg_proxy(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(target_os = "macos")]
fn detect_os_proxy() -> Option<SystemProxy> {
    let output = crate::child("scutil").arg("--proxy").output().ok()?;
    if !output.status.success() {
        return None;
    }
    parse_macos_scutil_proxy(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn detect_os_proxy() -> Option<SystemProxy> {
    None
}

/// Computes proxy env overrides for `config.cjs`.
pub fn env_overrides(
    get: impl Fn(&str) -> Option<String>,
    detect_system: impl FnOnce() -> Option<SystemProxy>,
    allow_system_probe: bool,
) -> Vec<(&'static str, String)> {
    let mut overrides = Vec::new();
    if non_empty(get("NODE_USE_ENV_PROXY")).is_none() {
        overrides.push(("NODE_USE_ENV_PROXY", "1".to_owned()));
    }

    let mut has_http = non_empty(get("HTTP_PROXY"))
        .or_else(|| non_empty(get("http_proxy")))
        .is_some();
    let mut has_https = non_empty(get("HTTPS_PROXY"))
        .or_else(|| non_empty(get("https_proxy")))
        .is_some();
    let has_no_proxy = non_empty(get("NO_PROXY"))
        .or_else(|| non_empty(get("no_proxy")))
        .is_some();

    let all_proxy = non_empty(get("ALL_PROXY"))
        .or_else(|| non_empty(get("all_proxy")))
        .and_then(|value| {
            (value.starts_with("http://") || value.starts_with("https://")).then_some(value)
        });
    if let Some(proxy) = all_proxy {
        if !has_http {
            overrides.push(("HTTP_PROXY", proxy.clone()));
            has_http = true;
        }
        if !has_https {
            overrides.push(("HTTPS_PROXY", proxy));
            has_https = true;
        }
    }

    if allow_system_probe && !has_http && !has_https {
        if let Some(system) = detect_system() {
            if let Some(http) = system.http {
                overrides.push(("HTTP_PROXY", http));
            }
            if let Some(https) = system.https {
                overrides.push(("HTTPS_PROXY", https));
            }
            if !has_no_proxy {
                if let Some(no_proxy) = system.no_proxy {
                    overrides.push(("NO_PROXY", no_proxy));
                }
            }
        }
    }

    overrides
}

/// Applies proxy env overrides to a spawned `node config.cjs` command.
pub fn apply(cmd: &mut std::process::Command, needs_network: bool) {
    for (key, value) in env_overrides(
        |name| std::env::var(name).ok(),
        detect_os_proxy,
        needs_network,
    ) {
        cmd.env(key, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn parses_windows_registry_single_and_per_protocol_proxies() {
        let single = "\
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;127.*;<local>
";
        assert_eq!(
            parse_windows_reg_proxy(single),
            Some(SystemProxy {
                http: Some("http://127.0.0.1:7890".into()),
                https: Some("http://127.0.0.1:7890".into()),
                no_proxy: Some("localhost,127.*,127.0.0.1,::1".into()),
            })
        );

        let per_proto = "\
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=http://127.0.0.1:8443;socks=127.0.0.1:1080
";
        assert_eq!(
            parse_windows_reg_proxy(per_proto),
            Some(SystemProxy {
                http: Some("http://127.0.0.1:8080".into()),
                https: Some("http://127.0.0.1:8443".into()),
                no_proxy: None,
            })
        );

        let disabled = "\
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7890
";
        assert_eq!(parse_windows_reg_proxy(disabled), None);
    }

    #[test]
    fn parses_macos_scutil_proxy_output() {
        let output = "\
<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
    2 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : ::1
}
";
        assert_eq!(
            parse_macos_scutil_proxy(output),
            Some(SystemProxy {
                http: Some("http://127.0.0.1:7890".into()),
                https: Some("http://[::1]:7891".into()),
                no_proxy: Some("*.local,169.254/16,localhost".into()),
            })
        );

        let disabled = "\
<dictionary> {
  HTTPEnable : 0
  HTTPProxy : 127.0.0.1
  HTTPPort : 7890
  HTTPSEnable : 0
}
";
        assert_eq!(parse_macos_scutil_proxy(disabled), None);
    }

    #[test]
    fn respects_explicit_env_and_uses_system_proxy_only_for_network_calls() {
        let run = |pairs: &[(&str, &str)], system: Option<SystemProxy>, net: bool| {
            let map: HashMap<String, String> = pairs
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect();
            env_overrides(move |name| map.get(name).cloned(), move || system, net)
        };
        let sys = || {
            Some(SystemProxy {
                http: Some("http://127.0.0.1:7890".into()),
                https: Some("http://127.0.0.1:7890".into()),
                no_proxy: Some("localhost".into()),
            })
        };

        assert_eq!(
            run(&[], sys(), false),
            vec![("NODE_USE_ENV_PROXY", "1".into())]
        );
        assert_eq!(
            run(&[], sys(), true),
            vec![
                ("NODE_USE_ENV_PROXY", "1".into()),
                ("HTTP_PROXY", "http://127.0.0.1:7890".into()),
                ("HTTPS_PROXY", "http://127.0.0.1:7890".into()),
                ("NO_PROXY", "localhost".into()),
            ]
        );
        // Explicit env var wins over system proxy.
        assert_eq!(
            run(&[("HTTPS_PROXY", "http://127.0.0.1:9999")], sys(), true),
            vec![("NODE_USE_ENV_PROXY", "1".into())]
        );
        // Explicit NO_PROXY is preserved when system proxy supplies HTTP(S)_PROXY.
        assert_eq!(
            run(&[("NO_PROXY", "internal.corp")], sys(), true),
            vec![
                ("NODE_USE_ENV_PROXY", "1".into()),
                ("HTTP_PROXY", "http://127.0.0.1:7890".into()),
                ("HTTPS_PROXY", "http://127.0.0.1:7890".into()),
            ]
        );
        // Explicit NODE_USE_ENV_PROXY=0 is honored.
        assert_eq!(run(&[("NODE_USE_ENV_PROXY", "0")], None, true), vec![]);
        // HTTP ALL_PROXY fills missing HTTP/HTTPS proxies; socks5 is left alone.
        assert_eq!(
            run(&[("ALL_PROXY", "http://127.0.0.1:2080")], sys(), true),
            vec![
                ("NODE_USE_ENV_PROXY", "1".into()),
                ("HTTP_PROXY", "http://127.0.0.1:2080".into()),
                ("HTTPS_PROXY", "http://127.0.0.1:2080".into()),
            ]
        );
        assert_eq!(
            run(&[("ALL_PROXY", "socks5://127.0.0.1:1080")], None, true),
            vec![("NODE_USE_ENV_PROXY", "1".into())]
        );
    }
}
