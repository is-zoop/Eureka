use serde_json::{json, Value};
use std::time::Duration;
use tauri::Manager;

pub struct RemoteAccessState {
    pub token: String,
}

impl RemoteAccessState {
    pub fn new() -> Self {
        let development_token = std::env::var_os("EUREKA_DEV_URL")
            .and_then(|_| std::env::var("EUREKA_REMOTE_ACCESS_ADMIN").ok())
            .filter(|token| {
                token.len() == 64
                    && token
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            });
        Self {
            token: development_token.unwrap_or_else(|| {
                format!(
                    "{}{}",
                    uuid::Uuid::new_v4().simple(),
                    uuid::Uuid::new_v4().simple()
                )
            }),
        }
    }
}

fn serve_origin(config: &Value, port: u16) -> Option<String> {
    if config["TCP"]["443"]["HTTPS"] != true {
        return None;
    }
    let routes = config["Web"].as_object()?;
    routes.iter().find_map(|(authority, route)| {
        let hostname = authority.strip_suffix(":443")?;
        if config["AllowFunnel"][authority.as_str()] == true || !hostname.ends_with(".ts.net") {
            return None;
        }
        let proxy = route["Handlers"]["/"]["Proxy"].as_str()?;
        let backend = tauri::Url::parse(proxy).ok()?;
        if backend.scheme() != "http"
            || !matches!(backend.host_str(), Some("127.0.0.1" | "localhost"))
            || backend.port_or_known_default() != Some(port)
            || backend.path() != "/"
            || backend.query().is_some()
            || backend.fragment().is_some()
            || !backend.username().is_empty()
            || backend.password().is_some()
        {
            return None;
        }
        tailscale_origin(hostname)
    })
}

fn dns_label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 63
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn tailscale_origin(hostname: &str) -> Option<String> {
    let hostname = hostname.trim_end_matches('.').to_ascii_lowercase();
    let base = hostname.strip_suffix(".ts.net")?;
    let mut labels = base.split('.');
    labels.next().filter(|label| dns_label(label))?;
    labels.next().filter(|label| dns_label(label))?;
    if !labels.all(dns_label) {
        return None;
    }
    Some(format!("https://{hostname}"))
}

fn status_origin(status: &Value) -> Option<String> {
    if status["BackendState"] != "Running" || status["Self"]["Online"] == false {
        return None;
    }
    tailscale_origin(status["Self"]["DNSName"].as_str()?)
}

fn adapter_origin(output: &str, computer: &str) -> Option<String> {
    // ipconfig labels are localized. Keep the adapter heading, DNS suffix and
    // address on the same interface, and use only the ASCII values.
    if !dns_label(computer) {
        return None;
    }
    let mut tailscale = false;
    let mut suffix = None;
    let mut has_address = false;
    for line in output.lines().filter(|line| !line.trim().is_empty()) {
        if !line.starts_with(char::is_whitespace) {
            tailscale = line
                .trim_end_matches(':')
                .split_whitespace()
                .last()
                .is_some_and(|word| word.eq_ignore_ascii_case("Tailscale"));
            suffix = None;
            has_address = false;
        } else if tailscale {
            for word in line.split_whitespace() {
                let value = word.trim_end_matches('.');
                if value.strip_suffix(".ts.net").is_some_and(dns_label) {
                    suffix = Some(value);
                }
                if let Ok(address) = value.parse::<std::net::Ipv4Addr>() {
                    let [first, second, ..] = address.octets();
                    has_address |= first == 100 && (64..=127).contains(&second);
                }
            }
            if let Some(suffix) = suffix.filter(|_| has_address) {
                return tailscale_origin(&format!("{computer}.{suffix}"));
            }
        }
    }
    None
}

#[cfg(windows)]
fn read_tailscale(args: &[&str]) -> Option<Value> {
    use std::{os::windows::process::CommandExt, path::PathBuf, process::Command};
    let executable = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|dir| PathBuf::from(dir).join("Tailscale").join("tailscale.exe"))
        .find(|path| path.is_absolute() && path.is_file())?;
    let output = Command::new(executable)
        .args(args)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .output()
        .ok()?;
    if !output.status.success() || output.stdout.len() > 256 * 1024 {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

#[cfg(not(windows))]
fn read_tailscale(_: &[&str]) -> Option<Value> {
    None
}

#[cfg(windows)]
fn windows_adapter_origin() -> Option<String> {
    use std::{os::windows::process::CommandExt, path::PathBuf, process::Command};
    let computer = std::env::var("COMPUTERNAME").ok()?;
    let root = PathBuf::from(std::env::var_os("SystemRoot")?);
    if !root.is_absolute() {
        return None;
    }
    let output = Command::new(root.join("System32").join("ipconfig.exe"))
        .creation_flags(0x08000000)
        .output()
        .ok()?;
    if !output.status.success() || output.stdout.len() > 256 * 1024 {
        return None;
    }
    adapter_origin(&String::from_utf8_lossy(&output.stdout), &computer)
}

#[cfg(not(windows))]
fn windows_adapter_origin() -> Option<String> {
    None
}

async fn discover(port: u16) -> Value {
    use tauri::async_runtime::spawn_blocking;
    use tokio::time::{timeout_at, Instant};
    let deadline = Instant::now() + Duration::from_secs(5);
    let serve = spawn_blocking(move || {
        read_tailscale(&["serve", "status", "--json"]).and_then(|config| serve_origin(&config, port))
    });
    let status = spawn_blocking(|| {
        read_tailscale(&["status", "--json"]).and_then(|status| status_origin(&status))
    });
    let adapter = spawn_blocking(windows_adapter_origin);
    if let Some(origin) = timeout_at(deadline, serve)
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
    {
        return json!({ "origin": origin, "verified": true });
    }
    let origin = timeout_at(deadline, status)
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
    let origin = match origin {
        Some(origin) => Some(origin),
        None => timeout_at(deadline, adapter)
            .await
            .ok()
            .and_then(Result::ok)
            .flatten(),
    };
    json!({ "origin": origin, "verified": false })
}

#[tauri::command]
pub async fn desktop_remote_access(
    webview: tauri::Webview,
    state: tauri::State<'_, RemoteAccessState>,
    payload: Value,
) -> Result<Value, String> {
    if !crate::local_service::trusted_view(&webview) {
        return Err("Remote device management requires the local Eureka window.".into());
    }
    if payload["action"] == "discover" {
        return Ok(discover(crate::local_service::port(webview.app_handle())?).await);
    }
    let url = crate::local_service::origin(webview.app_handle()).ok_or("local_service_unavailable")?
        .join("api/remote-access/desktop").map_err(|_| "local_service_unavailable")?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| "unavailable")?;
    let response = client
        .post(url)
        .header("x-eureka-remote-admin", &state.token)
        .json(&payload)
        .send()
        .await
        .map_err(|_| "unavailable")?;
    let status = response.status();
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::NOT_FOUND {
        return Err("local_service_unavailable".into());
    }
    let result: Value = response.json().await.map_err(|_| "unavailable")?;
    if !status.is_success() {
        return Err(result["error"].as_str().unwrap_or("unavailable").to_owned());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_only_a_private_https_proxy_to_eureka() {
        let hostname = "computer.tailnet.ts.net:443";
        let mut config = json!({
            "TCP": { "443": { "HTTPS": true }},
            "Web": { (hostname): { "Handlers": { "/": { "Proxy": "http://127.0.0.1:8080" }}}},
        });
        assert_eq!(
            serve_origin(&config, 8080).as_deref(),
            Some("https://computer.tailnet.ts.net")
        );
        config["AllowFunnel"] = json!({ (hostname): true });
        assert_eq!(serve_origin(&config, 8080), None);
        config["AllowFunnel"] = json!({});
        config["Web"][hostname]["Handlers"]["/"]["Proxy"] = json!("http://127.0.0.1:3000");
        assert_eq!(serve_origin(&config, 8080), None);
        assert_eq!(serve_origin(&config, 3000).as_deref(), Some("https://computer.tailnet.ts.net"));
    }

    #[test]
    fn finds_a_suggested_address_without_serve_administration_access() {
        let status = json!({
            "BackendState": "Running",
            "Self": { "Online": true, "DNSName": "Renamed-PC.test-tailnet.ts.net." }
        });
        assert_eq!(
            status_origin(&status).as_deref(),
            Some("https://renamed-pc.test-tailnet.ts.net")
        );
        let ipconfig = "Unknown adapter Tailscale:\r\n\r\n   connection . : test-tailnet.ts.net\r\n   address . : 100.77.210.42\r\n\r\nEthernet adapter Local:\r\n   address . : 192.168.1.10\r\n";
        assert_eq!(
            adapter_origin(ipconfig, "DESKTOP-TEST").as_deref(),
            Some("https://desktop-test.test-tailnet.ts.net")
        );
        assert_eq!(
            adapter_origin(
                &ipconfig.replace("100.77.210.42", "192.168.1.10"),
                "DESKTOP-TEST"
            ),
            None
        );
        assert_eq!(
            adapter_origin(
                &ipconfig.replace("Unknown adapter Tailscale:", "Unknown adapter Ethernet:"),
                "DESKTOP-TEST"
            ),
            None
        );
    }
}
