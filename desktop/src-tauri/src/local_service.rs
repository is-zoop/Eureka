use std::{
    io,
    net::{Ipv4Addr, TcpListener},
    sync::OnceLock,
};

use tauri::{webview::cookie::{Cookie, SameSite}, AppHandle, Manager, Url, Webview};

pub const DEFAULT_PORT: u16 = 8080;
pub const DESKTOP_ACCESS_COOKIE: &str = "eureka_desktop_access";

pub struct LocalService {
    origin: OnceLock<Url>,
    access_token: String,
}

impl Default for LocalService {
    fn default() -> Self {
        Self {
            origin: OnceLock::new(),
            access_token: format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple()),
        }
    }
}

pub fn loopback_url(port: u16) -> Url {
    Url::parse(&format!("http://127.0.0.1:{port}/")).expect("valid loopback URL")
}

pub fn select_port(preferred: u16) -> io::Result<u16> {
    for port in [preferred, 18080] {
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
            Ok(listener) => return Ok(listener.local_addr()?.port()),
            Err(error) if matches!(error.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied) => {},
            Err(error) => return Err(error),
        }
    }
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

pub fn origin(app: &AppHandle) -> Option<Url> {
    app.state::<LocalService>().origin.get().cloned()
}

pub fn access_token(app: &AppHandle) -> String {
    app.state::<LocalService>().access_token.clone()
}

pub fn valid_access_token(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn authorize_window(view: &Webview, token: &str) -> tauri::Result<()> {
    view.set_cookie(Cookie::build((DESKTOP_ACCESS_COOKIE, token))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .build())
}

pub fn port(app: &AppHandle) -> Result<u16, String> {
    origin(app).and_then(|url| url.port_or_known_default()).ok_or_else(|| "Eureka 本机服务未就绪".into())
}

pub fn is_origin(app: &AppHandle, url: &Url) -> bool {
    origin(app).is_some_and(|base| matches_origin(&base, url))
}

pub fn is_app_asset(app: &AppHandle, url: &Url) -> bool {
    let dev_url = if tauri::is_dev() { app.config().build.dev_url.as_ref() } else { None };
    matches_asset_origin(dev_url, url)
}

fn matches_asset_origin(dev_url: Option<&Url>, url: &Url) -> bool {
    let bundled = matches!((url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    ) && url.port().is_none() && url.username().is_empty() && url.password().is_none();
    bundled || dev_url.is_some_and(|base| matches_origin(base, url))
}

fn matches_origin(base: &Url, url: &Url) -> bool {
    url.origin() == base.origin() && url.username().is_empty() && url.password().is_none()
}

fn content_allowed(base: &Url, label: &str, url: &Url) -> bool {
    label == crate::CONTENT_LABEL && matches_origin(base, url)
}

pub fn trusted_view(view: &Webview) -> bool {
    origin(view.app_handle()).is_some_and(|base| view.url().is_ok_and(|url| content_allowed(&base, view.label(), &url)))
}

pub fn ready(app: &AppHandle, base: &Url) -> Result<(), String> {
    if let Some(current) = origin(app) {
        return if current == *base { Ok(()) } else { Err("Eureka service origin changed".into()) };
    }

    // Grant remote IPC only to the instance that passed the startup probe.
    let mut capability: serde_json::Value = serde_json::from_str(include_str!("../capabilities/eureka-localhost.json"))
        .map_err(|error| error.to_string())?;
    capability["identifier"] = "eureka-local-service".into();
    capability["local"] = false.into();
    capability["remote"] = serde_json::json!({ "urls": [format!("{}*", base.as_str())] });
    app.add_capability(capability.to_string()).map_err(|error| error.to_string())?;
    app.state::<LocalService>().origin.set(base.clone()).map_err(|_| "Eureka service origin already registered".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_a_bound_loopback_port() {
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = occupied.local_addr().unwrap().port();
        assert_ne!(select_port(port).unwrap(), port);
    }

    #[test]
    fn trusts_only_the_content_view_at_the_selected_port() {
        let base = loopback_url(18080);
        assert!(content_allowed(&base, crate::CONTENT_LABEL, &base.join("settings").unwrap()));
        assert!(!content_allowed(&base, "automation-browser-1", &base));
        assert!(!content_allowed(&base, crate::CONTENT_LABEL, &loopback_url(8080)));
        assert!(!content_allowed(&base, crate::CONTENT_LABEL, &Url::parse("https://example.com/").unwrap()));
    }

    #[test]
    fn accepts_the_configured_dev_assets_for_splash_and_retry() {
        let assets = loopback_url(1430);
        for path in ["startup.html", "error.html?stage=page"] {
            let url = assets.join(path).unwrap();
            assert!(matches_asset_origin(Some(&assets), &url));
            assert!(!matches_asset_origin(None, &url));
        }
        assert!(!matches_asset_origin(Some(&assets), &loopback_url(1431)));
        assert!(matches_asset_origin(None, &Url::parse("http://tauri.localhost/error.html").unwrap()));
    }
}
