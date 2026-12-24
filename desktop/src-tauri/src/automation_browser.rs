//! Native child WebView. Model observations and scoped input are explicit requests.
#[path = "browser_visual.rs"]
mod browser_visual;
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex}, time::{Duration, Instant}};
use tauri::{webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder}, LogicalPosition, LogicalSize, Manager, Rect, WebviewUrl};
use crate::automation_accounts as accounts;
use crate::browser_overlay::Overlay;

#[path = "browser_recording.rs"]
pub mod recording;
#[path = "browser_ticket_http.rs"]
mod browser_ticket_http;

#[derive(Default)]
pub struct BrowserState {
    operation: tauri::async_runtime::Mutex<()>,
    session: Mutex<Option<Session>>,
    // Only `session` is presented. Inactive task pages retain their document
    // and identity; blank environment keepers have an empty identity. Neither
    // kind can execute IPC commands until explicitly presented and re-claimed.
    parked: Mutex<Vec<Session>>,
    next: AtomicU64,
    recording: Mutex<Option<recording::Recording>>,
}
struct Session {
    account_id: Option<String>,
    account_generation: u64,
    // One OS lease per environment, shared by its independent page controllers.
    _account_lease: Option<Arc<std::fs::File>>,
    control_token: Option<String>,
    control_sequence: u64,
    revision: u64,
    owner: String,
    id: String,
    label: String,
    initial_url: String,
    profile: PathBuf,
    touched: Instant,
    snapshot: Snapshot,
    ui_blocked: bool,
    recording_hooks: bool,
}
impl Session {
    fn matches_task_page(&self, owner: &str, id: &str, account: &Option<String>, generation: u64, entry: &str) -> bool {
        !self.id.is_empty() && self.owner == owner && self.id == id && &self.account_id == account
            && self.account_generation == generation && self.initial_url == entry
    }
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    controlled: bool,
    opened: bool,
    active: bool,
    title: String,
    url: String,
    loading: bool,
    notice: Option<String>,
    zoom_percent: u16,
}
async fn sync_browser_zoom(view: &tauri::Webview, percent: Option<u16>) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| unsafe {
        let result = (|| -> windows::core::Result<u16> {
            let controller = platform.controller();
            if let Some(percent) = percent { controller.SetZoomFactor(f64::from(percent) / 100.0)?; }
            let mut factor = 1.0; controller.ZoomFactor(&mut factor)?;
            Ok((factor * 100.0).round() as u16)
        })();
        let _ = tx.send(result.map_err(|_| ()));
    }).map_err(|_| "无法调整网页缩放")?;
    let actual = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(3))).await
        .map_err(|_| "无法读取网页缩放")?.map_err(|_| "读取网页缩放超时")?.map_err(|_| "无法调整网页缩放")?;
    let state = view.app_handle().state::<BrowserState>();
    let mut guard = state.session.lock().unwrap();
    if let Some(session) = guard.as_mut().filter(|s| s.label == view.label()) {
        if session.snapshot.zoom_percent != actual { session.revision += 1; }
        session.snapshot.zoom_percent = actual;
    }
    Ok(())
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    x: f64, y: f64, width: f64, height: f64,
    viewport_width: f64, viewport_height: f64,
}

fn destination(raw: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(raw).map_err(|_| "请输入完整的 HTTP/HTTPS 网页地址")?;
    if raw.len() > 16_384 || !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err("仅支持不含用户名密码的 HTTP/HTTPS 网页地址".into());
    }
    Ok(url)
}
fn display_url(url: &tauri::Url) -> String {
    // This snapshot is only returned to the authenticated local address bar.
    // Query/hash routes must remain visible; model observations use their own
    // redacted URL collector and never consume this snapshot.
    url.to_string()
}
pub(crate) fn trusted_caller(view: &tauri::Webview) -> bool {
    crate::local_service::trusted_view(view)
}
fn rect(bounds: &Bounds, width: f64, height: f64) -> Result<Rect, String> {
    let b = bounds;
    if [b.x, b.y, b.width, b.height, b.viewport_width, b.viewport_height, width, height].iter().any(|v| !v.is_finite())
        || b.x < 0.0 || b.y < 0.0 || b.width < 1.0 || b.height < 1.0
        || b.viewport_width < 1.0 || b.viewport_height < 1.0
        || b.x + b.width > b.viewport_width + 1.0 || b.y + b.height > b.viewport_height + 1.0
        || width <= 0.0 || height <= crate::TITLEBAR_HEIGHT {
        return Err("浏览器显示区域无效".into());
    }
    let sx = width / b.viewport_width;
    let sy = (height - crate::TITLEBAR_HEIGHT) / b.viewport_height;
    Ok(Rect {
        position: LogicalPosition::new(b.x * sx, crate::TITLEBAR_HEIGHT + b.y * sy).into(),
        size: LogicalSize::new(b.width * sx, b.height * sy).into(),
    })
}
fn update(app: &tauri::AppHandle, label: &str, change: impl FnOnce(&mut Snapshot)) {
    let state = app.state::<BrowserState>();
    let mut guard = state.session.lock().unwrap();
    if let Some(session) = guard.as_mut().filter(|s| s.label == label) { session.revision += 1; change(&mut session.snapshot); return; }
    drop(guard);
    let mut pages = state.parked.lock().unwrap();
    if let Some(session) = pages.iter_mut().find(|s| s.label == label) { session.revision += 1; change(&mut session.snapshot); }
}
pub(crate) fn manual_download_allowed(app: &tauri::AppHandle, label: &str) -> bool {
    app.state::<BrowserState>().session.lock().unwrap().as_ref().is_some_and(|s| {
        s.label == label && !s.id.is_empty() && s.snapshot.active && !s.snapshot.controlled
            && !s.ui_blocked && s.touched.elapsed() < Duration::from_secs(30)
    })
}
pub(crate) fn download_started(app: &tauri::AppHandle, label: &str, url: String) {
    update(app, label, |s| { s.url = url; s.loading = false; s.notice = None; });
}
pub(crate) fn download_notice(app: &tauri::AppHandle, label: &str, message: &str) {
    update(app, label, |s| s.notice = Some(message.into()));
}
fn dispose(app: &tauri::AppHandle, session: Session) {
    if let Some(view) = app.get_webview(&session.label) {
        let _ = view.hide();
        if session.account_id.is_none() { let _ = view.clear_all_browsing_data(); }
        let _ = view.close();
    }
    if session.account_id.is_some() { return; } // Persistent profile is browser-owned; closing is not logout.
    // The path is generated here, never supplied by the webpage or frontend.
    let Ok(root) = app.path().app_cache_dir().map(|p| p.join("automation-webviews")) else { return };
    if session.profile.parent() != Some(root.as_path()) { return; }
    std::thread::spawn(move || {
        for _ in 0..20 {
            if std::fs::remove_dir_all(&session.profile).is_ok() || !session.profile.exists() { break; }
            std::thread::sleep(Duration::from_millis(250));
        }
    });
}
pub fn close_all(app: &tauri::AppHandle) {
    let state = app.state::<BrowserState>();
    state.recording.lock().unwrap().take();
    let old = state.session.lock().unwrap().take();
    if let Some(session) = old { dispose(app, session); }
    let parked = std::mem::take(&mut *state.parked.lock().unwrap());
    for session in parked { dispose(app, session); }
}
fn park(app: &tauri::AppHandle, mut session: Session) {
    session.control_token = None;
    session.snapshot.controlled = false;
    session.snapshot.active = false;
    session.ui_blocked = true;
    session.revision += 1;
    if !session.id.is_empty() || session.account_id.is_some() {
        if let Some(view) = app.get_webview(&session.label) {
            if view.hide().is_ok() {
                // Hidden pages keep their document and cookies, but never keep
                // automation authority or intercept another page's input.
                let main = view.window().hwnd().ok().map(|h| h.0 as usize);
                let callback_app = app.clone(); let label = session.label.clone();
                let _ = view.with_webview(move |platform| unsafe {
                    if callback_app.state::<BrowserState>().session.lock().unwrap().as_ref().is_some_and(|s| s.label == label) { return; }
                    use windows_sys::Win32::UI::{Input::KeyboardAndMouse::EnableWindow, WindowsAndMessaging::IsChild};
                    let mut parent = windows::Win32::Foundation::HWND::default();
                    if let Some(main) = main {
                        if platform.controller().ParentWindow(&mut parent).is_ok() && !parent.0.is_null()
                            && parent.0 as usize != main && IsChild(main as _, parent.0) != 0 { EnableWindow(parent.0, 0); }
                    }
                });
                app.state::<BrowserState>().parked.lock().unwrap().push(session);
                return;
            }
        }
    }
    dispose(app, session);
}
pub fn release_current(app: &tauri::AppHandle) {
    let old = app.state::<BrowserState>().session.lock().unwrap().take();
    if let Some(session) = old { recording::interrupt(app, &session.label); park(app, session); }
}

pub fn release_content_pages(app: &tauri::AppHandle) {
    release_current(app);
    // The content document owns the manual tab list. Close its old pages on
    // reload through the usual path so the profile keeps its session cookies.
    let pages = app.state::<BrowserState>().parked.lock().unwrap().iter()
        .filter(|session| session.id.starts_with("automation:workspace:"))
        .map(|session| (session.owner.clone(), session.id.clone()))
        .collect::<Vec<_>>();
    if pages.is_empty() { return; }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<BrowserState>();
        let _operation = state.operation.lock().await;
        for (owner, id) in pages { close_page(&app, &owner, &id); }
    });
}
fn close_current(app: &tauri::AppHandle) {
    let old = app.state::<BrowserState>().session.lock().unwrap().take();
    if let Some(session) = old { recording::discard(app, &session.label); dispose(app, session); }
}
fn page_snapshot(app: &tauri::AppHandle, owner: &str, id: &str) -> Snapshot {
    let state = app.state::<BrowserState>();
    if let Some(session) = state.session.lock().unwrap().as_ref().filter(|s| s.owner == owner && s.id == id && !s.id.is_empty()) {
        return if app.get_webview(&session.label).is_some() { session.snapshot.clone() } else { Snapshot::default() };
    }
    let snapshot = state.parked.lock().unwrap().iter().find(|s| s.owner == owner && s.id == id && !s.id.is_empty() && app.get_webview(&s.label).is_some())
        .map(|s| s.snapshot.clone()).unwrap_or_default();
    snapshot
}
fn close_page(app: &tauri::AppHandle, owner: &str, id: &str) {
    let state = app.state::<BrowserState>();
    let mut removed = {
        let mut current = state.session.lock().unwrap();
        if current.as_ref().is_some_and(|s| s.owner == owner && s.id == id) { current.take() } else { None }
    };
    if removed.is_none() {
        let mut pages = state.parked.lock().unwrap();
        removed = pages.iter().position(|s| s.owner == owner && s.id == id && !s.id.is_empty()).map(|index| pages.remove(index));
    }
    let Some(mut session) = removed else { return; };
    recording::discard(app, &session.label);
    let same_environment = |s: &Session| s.owner == session.owner && s.account_id == session.account_id && s.account_generation == session.account_generation && app.get_webview(&s.label).is_some();
    let another_current = state.session.lock().unwrap().as_ref().is_some_and(&same_environment);
    let another = another_current || state.parked.lock().unwrap().iter().any(same_environment);
    let valid_profile = session.account_id.as_ref().is_some_and(|account| accounts::active(app, owner, account).is_ok_and(|(_, profile)| profile.generation == session.account_generation));
    if valid_profile && !another {
        // The last page becomes a blank environment keeper so session cookies
        // survive closing all tabs. A future task still gets a NEW page.
        session.id.clear(); session.initial_url.clear(); session.snapshot.opened = false;
        if let Some(view) = app.get_webview(&session.label) { let _ = view.navigate(tauri::Url::parse("about:blank").unwrap()); }
        park(app, session);
    } else { dispose(app, session); }
}
fn discard_parked(app: &tauri::AppHandle, predicate: impl Fn(&Session) -> bool) {
    let state = app.state::<BrowserState>();
    let removed = {
        let mut parked = state.parked.lock().unwrap();
        let mut removed = Vec::new();
        let mut i = 0;
        while i < parked.len() {
            if predicate(&parked[i]) { removed.push(parked.remove(i)); } else { i += 1; }
        }
        removed
    };
    for session in removed { dispose(app, session); }
}
fn account_items(app: &tauri::AppHandle, owner: &str) -> Result<Vec<serde_json::Value>, String> {
    let mut items = accounts::list(app, owner)?;
    let state = app.state::<BrowserState>();
    let current = state.session.lock().unwrap();
    let parked = state.parked.lock().unwrap();
    // Blank keepers are browser-owned, not an active task. Retained task pages
    // still count as users of the environment for reset/delete management.
    for item in &mut items {
        let matches = |s: &Session| s.owner == owner && s.account_id.as_deref() == item["id"].as_str();
        let owned = current.as_ref().is_some_and(&matches) || parked.iter().any(&matches);
        let task_page = current.as_ref().is_some_and(|s| matches(s) && !s.id.is_empty()) || parked.iter().any(|s| matches(s) && !s.id.is_empty());
        if owned && !task_page {
            item["inUse"] = false.into();
        }
    }
    Ok(items)
}
pub fn start_expiry(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let state = app.state::<BrowserState>();
        let _operation = state.operation.blocking_lock();
        let stale = {
            let mut guard = state.session.lock().unwrap();
            if guard.as_ref().is_some_and(|s| s.touched.elapsed() > Duration::from_secs(30)) { guard.take() } else { None }
        };
        if let Some(session) = stale { park(&app, session); }
    });
}

#[tauri::command]
pub async fn desktop_automation_browser(
    webview: tauri::Webview, action: String, owner: String, session_id: String,
    url: Option<String>, bounds: Option<Bounds>, account_id: Option<String>, temporary: Option<bool>,
    zoom_percent: Option<u16>,
    overlay: Option<Overlay>,
    defer_navigation: Option<bool>,
) -> Result<Snapshot, String> {
    if !trusted_caller(&webview) { return Err("仅 Eureka 本机界面可管理网站视图".into()); }
    if owner.len() != 64 || !owner.bytes().all(|c| c.is_ascii_hexdigit()) || !session_id.starts_with("automation:") || session_id.len() > 100 {
        return Err("浏览器会话无效".into());
    }
    let app = webview.app_handle().clone();
    let state = app.state::<BrowserState>();
    if overlay.as_ref().is_some_and(|overlay| !overlay.valid()) { return Err("弹层显示区域无效".into()); }
    if matches!(action.as_str(), "open" | "bounds") {
        if let Some(overlay) = &overlay {
            let mut guard = state.session.lock().unwrap();
            if let Some(s) = guard.as_mut().filter(|s| s.owner == owner && s.id == session_id) {
                let blocked = overlay.blocks_input();
                if s.ui_blocked != blocked { s.revision += 1; }
                s.ui_blocked = blocked;
                // Stop pending steps before waiting for an in-flight operation.
                if s.ui_blocked { s.control_token = None; }
            }
        }
    }
    let _operation = state.operation.lock().await;
    if temporary.unwrap_or(false) && account_id.is_some() { return Err("accountInvalid".into()); }
    let account_id = if temporary.unwrap_or(false) { None } else { Some(account_id.unwrap_or_else(|| accounts::DEFAULT_ID.into())) };
    if action == "close" { close_page(&app, &owner, &session_id); return Ok(Snapshot::default()); }
    let is_current = state.session.lock().unwrap().as_ref().is_some_and(|s| s.owner == owner && s.id == session_id);
    if !is_current && matches!(action.as_str(), "status" | "hide" | "renew" | "bounds") {
        // A late hide/renew from an old React component must never act on the
        // newly selected task page. Status can discover a retained page.
        if action == "renew" {
            if let Some(page) = state.parked.lock().unwrap().iter_mut().find(|s| s.owner == owner && s.id == session_id) { page.touched = Instant::now(); }
        }
        return Ok(page_snapshot(&app, &owner, &session_id));
    }
    let window = webview.window();
    // Windows can report a zero/tiny client area during minimization. Retain
    // the last valid child rectangle instead of failing the frontend layout loop.
    if action == "bounds" && window.is_minimized().unwrap_or(false) {
        return Ok(state.session.lock().unwrap().as_ref()
            .filter(|s| s.owner == owner && s.id == session_id)
            .map(|s| s.snapshot.clone()).unwrap_or_default());
    }
    if zoom_percent.is_some_and(|percent| !(25..=200).contains(&percent)) { return Err("网页缩放需在 25% 到 200% 之间".into()); }
    let area = if let Some(bounds) = bounds.as_ref() {
        let size = window.inner_size().map_err(|_| "无法读取窗口大小")?.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
        Some(rect(bounds, size.width, size.height)?)
    } else { None };

    if action == "open" {
        let raw = url.clone().ok_or("缺少网站地址")?;
        let target = destination(&raw)?;
        let deferred = defer_navigation == Some(true) && session_id.starts_with("automation:recording:");
        let area = area.clone().ok_or("缺少浏览器显示区域")?;
        let account = if let Some(id) = account_id.as_deref() {
            let (dir, account) = if id == accounts::DEFAULT_ID { accounts::ensure_default(&app, &owner)? } else { accounts::active(&app, &owner, id)? };
            if id != accounts::DEFAULT_ID && account.origin != target.origin().ascii_serialization() { return Err("accountSiteMismatch".into()); }
            Some((dir, account))
        } else { None };
        let account_generation = account.as_ref().map(|(_, a)| a.generation).unwrap_or(0);
        let reuse = state.session.lock().unwrap().as_ref().is_some_and(|s| s.matches_task_page(&owner, &session_id, &account_id, account_generation, &raw) && app.get_webview(&s.label).is_some());
        if !reuse {
            release_current(&app);
            // Never transfer a live profile to another signed-in Eureka user,
            // nor revive a generation retired by clear-login/delete.
            discard_parked(&app, |s| s.owner != owner || app.get_webview(&s.label).is_none()
                || s.account_id == account_id && s.account_generation != account_generation
                || s.owner == owner && s.id == session_id && !s.matches_task_page(&owner, &session_id, &account_id, account_generation, &raw));
            let cached = {
                let mut parked = state.parked.lock().unwrap();
                parked.iter().position(|s| s.matches_task_page(&owner, &session_id, &account_id, account_generation, &raw)
                    && app.get_webview(&s.label).is_some()).map(|i| parked.remove(i))
            };
            if let Some(mut session) = cached {
                session.touched = Instant::now();
                session.ui_blocked = overlay.as_ref().is_some_and(Overlay::blocks_input);
                session.snapshot.notice = None;
                session.snapshot.active = true;
                *state.session.lock().unwrap() = Some(session);
                // Re-present the existing document; do not navigate or repeat
                // a query just because the user returned to this task.
            } else {
            let n = state.next.fetch_add(1, Ordering::Relaxed);
            let label = format!("automation-browser-{}-{n}", std::process::id());
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
            let (profile, account_lease) = if let Some((dir, mut account)) = account {
                let shared_lease = state.parked.lock().unwrap().iter().find(|s| s.owner == owner && s.account_id == account_id && s.account_generation == account_generation)
                    .and_then(|s| s._account_lease.clone());
                let lease = if let Some(lease) = shared_lease { lease } else { Arc::new(accounts::lease(&dir)?) };
                // Re-read under the cross-process lease: reset/delete may have won the race.
                let latest = accounts::read(&dir)?;
                if latest.deleted || latest.generation != account.generation { return Err("accountMissing".into()); }
                account = latest;
                account.last_used_at = Some(accounts::now()); accounts::write(&dir, &account)?;
                (accounts::profile(&dir, account.generation), Some(lease))
            } else {
                let root = app.path().app_cache_dir().map_err(|_| "无法创建临时网站环境")?.join("automation-webviews");
                (root.join(format!("{}-{stamp}-{n}", std::process::id())), None)
            };
            std::fs::create_dir_all(&profile).map_err(|_| "无法创建临时网站环境")?;
            *state.session.lock().unwrap() = Some(Session {
                account_id: account_id.clone(), account_generation, _account_lease: account_lease,
                control_token: None, control_sequence: 0,
                ui_blocked: overlay.as_ref().is_some_and(Overlay::blocks_input),
                revision: 0, recording_hooks: false,
                owner: owner.clone(), id: session_id.clone(), label: label.clone(), initial_url: raw,
                profile: profile.clone(), touched: Instant::now(),
                snapshot: Snapshot { controlled: false, opened: true, active: true, title: "网页".into(),
                    url: if deferred { "about:blank".into() } else { display_url(&target) }, loading: !deferred, notice: None, zoom_percent: 100 },
            });
            let nav_app = app.clone(); let nav_label = label.clone();
            let popup_app = app.clone(); let popup_label = label.clone();
            let first_page = tauri::Url::parse("about:blank").expect("static URL");
            let builder = WebviewBuilder::new(&label, WebviewUrl::External(first_page))
                .data_directory(profile).incognito(account_id.is_none()).focused(false)
                // Use browser defaults for site networking and verification.
                .additional_browser_args("")
                .zoom_hotkeys_enabled(false)
                .on_navigation(move |url| {
                    let external_while_controlled = nav_app.state::<BrowserState>().session.lock().unwrap().as_ref().is_some_and(|s|
                        s.label == nav_label && s.snapshot.controlled && tauri::Url::parse(&s.snapshot.url).is_ok_and(|current| current.origin() != url.origin()));
                    let allowed = !external_while_controlled && (url.as_str() == "about:blank" || destination(url.as_str()).is_ok());
                    if external_while_controlled { update(&nav_app, &nav_label, |s| s.notice = Some("跨站跳转需要暂停 AI 后由你操作".into())); }
                    if allowed { update(&nav_app, &nav_label, |s| { s.url = display_url(url); s.loading = !deferred || url.as_str() != "about:blank"; }); }
                    allowed
                })
                .on_page_load(move |view, payload| {
                    update(view.app_handle(), view.label(), |s| { s.url = display_url(payload.url()); s.loading = payload.event() == PageLoadEvent::Started && (!deferred || payload.url().as_str() != "about:blank"); });
                    if payload.event() == PageLoadEvent::Finished { recording::document_ready(&view, payload.url()); }
                })
                .on_document_title_changed(|view, title| update(view.app_handle(), view.label(), |s| s.title = title.chars().take(200).collect()))
                .on_new_window(move |url, _| {
                    // First iteration keeps HTTP links in the same native view.
                    // No standalone Chrome and no privilege-bearing app WebView.
                    let current = popup_app.state::<BrowserState>().session.lock().unwrap().as_ref()
                        .filter(|s| s.label == popup_label).map(|s| (s.id.clone(), s.snapshot.controlled));
                    let Some((id, controlled)) = current else { return NewWindowResponse::Deny; };
                    if controlled { update(&popup_app, &popup_label, |s| s.notice = Some("弹出窗口需要暂停 AI 后由你操作".into())); }
                    else if destination(url.as_str()).is_ok() {
                        let app = popup_app.clone(); let label = popup_label.clone();
                        std::thread::spawn(move || {
                            if app.state::<BrowserState>().session.lock().unwrap().as_ref().is_some_and(|s| s.label == label && s.id == id && !s.snapshot.controlled) {
                                if let Some(view) = app.get_webview(&label) { let _ = view.navigate(url); }
                            }
                        });
                    } else { update(&popup_app, &popup_label, |s| s.notice = Some("该弹出页面暂不支持，请使用当前页完成操作".into())); }
                    NewWindowResponse::Deny
                });
            let view = match window.add_child(builder, area.position, area.size) {
                Ok(view) => view,
                Err(_) => { close_current(&app); return Err("原生网站视图创建失败，请检查 WebView2 运行时".into()); }
            };
            if let Err(error) = crate::browser_download::install_website(&view).await {
                close_current(&app); return Err(error);
            }
            if !deferred && view.navigate(target).is_err() {
                close_current(&app); return Err("无法打开网站地址".into());
            }
            }
            let enabled = account_id.as_deref().map(|id| accounts::active(&app, &owner, id).map(|(_, a)| a.password_autosave)).transpose()?.unwrap_or(false);
            let label = state.session.lock().unwrap().as_ref().ok_or("accountNotOpen")?.label.clone();
            let view = app.get_webview(&label).ok_or("accountNotOpen")?;
            if let Err(error) = set_password_autosave(&view, enabled).await { close_current(&app); return Err(error); }
        }
    }
    let label = {
        let mut guard = state.session.lock().unwrap();
        let Some(session) = guard.as_mut().filter(|s| s.owner == owner && s.id == session_id && s.account_id == account_id) else {
            return if matches!(action.as_str(), "close" | "hide" | "status") { Ok(Snapshot::default()) } else { Err("网站视图已关闭，请重新打开".into()) };
        };
        // Only authorization refreshes renew the lease; resize/status do not.
        if matches!(action.as_str(), "open" | "renew") { session.touched = Instant::now(); }
        if action == "open" && session.snapshot.controlled && zoom_percent.is_some_and(|percent| percent != session.snapshot.zoom_percent) { return Err("请先暂停 AI 再调整网页缩放".into()); }
        session.label.clone()
    };
    if validate_account_session(&app, false).is_err() { close_current(&app); return Err("accountMissing".into()); }
    if matches!(action.as_str(), "navigate" | "back" | "forward" | "reload" | "zoom") && state.session.lock().unwrap().as_ref().is_some_and(|s| s.snapshot.controlled) {
        return Err("请先暂停 AI 并接管网页".into());
    }
    let view = app.get_webview(&label).ok_or("网站视图已关闭，请重新打开")?;
    let result = match action.as_str() {
        "open" | "bounds" => {
            if let Some(area) = area { view.set_bounds(area).map_err(|_| "无法调整网站显示区域")?; }
            if let (Some(overlay), Some(bounds)) = (overlay, bounds) {
                let controlled = state.session.lock().unwrap().as_ref().is_some_and(|s| s.label == label && s.snapshot.controlled);
                set_manual_input(&view, !controlled).await?;
                crate::browser_overlay::apply(&view, overlay, bounds.width, bounds.height).await?;
            }
            view.show()
        }
        "zoom" => { sync_browser_zoom(&view, Some(zoom_percent.ok_or("缺少缩放比例")?)).await?; Ok(()) }
        "hide" => {
            if let Some(session) = state.session.lock().unwrap().as_mut().filter(|s| s.label == label && !s.ui_blocked) {
                session.ui_blocked = true;
                session.revision += 1;
            }
            recording::interrupt(&app, &label);
            view.hide()
        }
        "navigate" => {
            let target = destination(&url.ok_or("缺少网站地址")?)?;
            recording::manual_navigation(&view, &target);
            view.navigate(target)
        }
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "renew" | "status" => Ok(()),
        _ => return Err("不支持的浏览器操作".into()),
    };
    result.map_err(|_| "网站操作未完成，请重试")?;
    // History API and hash routing need not emit a full page-load event.
    // Read the committed top-level URL on the existing status/lease polls,
    // rather than returning only the last navigation callback's cached URL.
    if let Ok(current) = view.url() {
        let address = display_url(&current);
        let mut guard = state.session.lock().unwrap();
        if let Some(session) = guard.as_mut().filter(|s| s.label == label) {
            if session.snapshot.url != address {
                session.snapshot.url = address;
                session.revision += 1;
            }
        }
    }
    if matches!(action.as_str(), "open" | "status" | "renew") { sync_browser_zoom(&view, if action == "open" { zoom_percent } else { None }).await?; }
    let snapshot = state.session.lock().unwrap().as_ref().map(|s| s.snapshot.clone()).unwrap_or_default();
    Ok(snapshot)
}

fn observation_identity(app: &tauri::AppHandle, owner: &str, id: &str) -> Result<(tauri::Webview, String), String> {
    validate_account_session(app, false)?;
    use std::hash::{Hash, Hasher};
    let state = app.state::<BrowserState>();
    let (label, revision) = {
        let guard = state.session.lock().unwrap();
        let session = guard.as_ref().filter(|s| s.owner == owner && s.id == id && s.touched.elapsed() < Duration::from_secs(30))
            .ok_or("网站视图已关闭，请重新打开")?;
        if session.ui_blocked { return Err("请先关闭当前菜单或弹窗，再继续操作网页".into()); }
        if session.snapshot.loading { return Err("网页正在加载，请稍后重新读取".into()); }
        (session.label.clone(), session.revision)
    };
    let view = app.get_webview(&label).ok_or("网站视图已关闭，请重新打开")?;
    let url = view.url().map_err(|_| "无法读取页面身份")?;
    destination(url.as_str())?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    url.as_str().hash(&mut hash);
    Ok((view, format!("{label}:{revision}:{:x}", hash.finish())))
}

async fn collect_page(view: &tauri::Webview) -> Result<serde_json::Value, String> {
    evaluate_page(view, include_str!("observe-page.js").into()).await
}

async fn evaluate_page(view: &tauri::Webview, script: String) -> Result<serde_json::Value, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    view.eval_with_callback(script, move |value| { let _ = tx.send(value); })
        .map_err(|_| "无法读取网页，请重新打开网站")?;
    let raw = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(6))).await
        .map_err(|_| "读取网页失败")?.map_err(|_| "读取网页超时，请稍后重试")?;
    if raw.len() > 250_000 { return Err("页面内容过大，请缩小页面范围后重试".into()); }
    let value: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "页面未返回可读取内容")?;
    if !value.is_object() { return Err("页面未返回可读取内容".into()); }
    Ok(value)
}

fn consume_application_ticket(port: u16, ticket: &str, payload: &str) -> Result<(), String> { application_ticket(port,ticket,payload,false) }
fn application_ticket(port: u16, ticket: &str, payload: &str, check_only:bool) -> Result<(), String> {
    use std::{io::{ErrorKind, Write}, net::{Ipv4Addr, SocketAddr, TcpStream}};
    if ticket.len() != 64 || !ticket.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("网页派发凭证无效".into()); }
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).map_err(|_| "本机网页授权服务未连接")?;
    stream.set_write_timeout(Some(Duration::from_secs(3))).map_err(|_| "网页授权写入失败")?;
    let header = format!("POST /api/automation/browser-ticket HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nX-Eureka-Browser-Ticket: {ticket}\r\nX-Eureka-Browser-Ticket-Check: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", if check_only {1}else{0}, payload.len());
    stream.write_all(header.as_bytes()).and_then(|_| stream.write_all(payload.as_bytes())).map_err(|_| "网页授权发送失败")?;
    // A development route may compile on its first call after startup.
    let timeout = if !check_only && std::env::var_os("EUREKA_DEV_URL").is_some() { 20 } else { 6 };
    let impact = if check_only { "无法继续确认当前请求的授权" } else { "网站请求未派发" };
    match browser_ticket_http::read_status(&mut stream, Duration::from_secs(timeout)) {
        Ok(204) => Ok(()),
        Ok(409) => Err("网页授权已撤销、过期或运行已停止".into()),
        Ok(status) => Err(format!("本机网页授权服务返回 HTTP {status}，{impact}")),
        Err(error) => {
            let reason = match error.kind() {
                ErrorKind::TimedOut | ErrorKind::WouldBlock => "本机网页授权响应超时",
                ErrorKind::UnexpectedEof | ErrorKind::InvalidData => "本机网页授权响应不完整或格式无效",
                _ => "本机网页授权连接中断",
            };
            Err(format!("{reason}，{impact}"))
        }
    }
}

/// Generic applications use a fixed DOM adapter and a final one-use server gate.
/// No script, Cookie, CDP port or credential can be supplied by an application.
#[tauri::command]
pub async fn desktop_automation_app(webview: tauri::Webview, owner: String, session_id: String,
    token: String, payload: String, ticket: String) -> Result<serde_json::Value, String> {
    if !trusted_caller(&webview) || !session_id.starts_with("automation:app:") || payload.len() > 100000 { return Err("应用网页请求无效".into()); }
    let request: serde_json::Value = serde_json::from_str(&payload).map_err(|_| "应用网页请求格式无效")?;
    let method = request.get("method").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(method, "probe" | "observe" | "visual" | "read" | "locate" | "extract" | "operation" | "navigate" | "request") { return Err("应用网页方法不支持".into()); }
    let app = webview.app_handle().clone(); let state = app.state::<BrowserState>();
    let mut operation_guard = Some(state.operation.lock().await);
    validate_account_session(&app, method != "probe")?;
    let (view, _) = observation_identity(&app, &owner, &session_id)?;
    let (sequence, environment) = {
        let guard = state.session.lock().unwrap();
        let s = guard.as_ref().filter(|s| s.owner == owner && s.id == session_id).ok_or("应用浏览器已关闭")?;
        if method != "probe" && s.control_token.as_deref() != Some(token.as_str()) { return Err("网页控制已暂停，未派发操作".into()); }
        (s.control_sequence, s.account_id.as_ref().map(|id| format!("account:{id}:{}", s.account_generation)).unwrap_or_else(|| format!("temporary:{}", s.label)))
    };
    if let Some(expected) = request.get("expected").and_then(|v| v.get("environment")).and_then(|v| v.as_str()) {
        if expected != environment { return Err("浏览环境已重置或切换，请重新连接".into()); }
    }
    let mut page_request=request.clone();
    for pointer in ["/args/input/files","/args/input/multipart/files"] {if let Some(files)=page_request.pointer_mut(pointer).and_then(|v|v.as_array_mut()){for file in files{if let Some(file)=file.as_object_mut(){file.remove("path");file.remove("sha256");}}}}
    let script = |phase: &str, key: &str, before: &serde_json::Value| format!("{}({},{},{},{});", include_str!("app-browser.js"), page_request, serde_json::json!(phase), serde_json::json!(key), before);
    let before = evaluate_page(&view, script("preflight", "", &serde_json::Value::Null)).await?;
    if let Some(error) = before.get("error").and_then(|v| v.as_str()) { return Err(error.into()); }
    let gate_ticket = ticket.clone(); let gate_payload = payload.clone();
    let port = crate::local_service::port(&app)?;
    tauri::async_runtime::spawn_blocking(move || consume_application_ticket(port, &gate_ticket, &gate_payload)).await.map_err(|_| "网页授权核对失败")??;
    {
        let guard = state.session.lock().unwrap(); let s = guard.as_ref().filter(|s| s.owner == owner && s.id == session_id && s.control_sequence == sequence).ok_or("网页控制已变化")?;
        if method != "probe" && s.control_token.as_deref() != Some(token.as_str()) { return Err("网页控制已暂停，结果未重复派发".into()); }
    }
    if method == "request" && (request.pointer("/args/stream").is_some() || request.pointer("/args/input/multipart").is_some() || request.pointer("/site/operations").and_then(|v|v.as_array()).is_some_and(|ops|ops.iter().any(|op|op.pointer("/request/auth").is_some()))) { drop(operation_guard.take()); }
    let mut result = if method == "visual" {
        browser_visual::run(&app,&owner,&session_id,&request["args"], |_| Ok(()), || {
            if !state.session.lock().unwrap().as_ref().is_some_and(|s| s.control_sequence == sequence && s.control_token.as_deref() == Some(token.as_str())) {
                return Err("自动化网页控制已暂停".into());
            }
            Ok(())
        }).await?
    } else if method == "request" {
        let operation_id = request.pointer("/args/operationId").and_then(|v| v.as_str()).ok_or("API 操作引用缺失")?;
        let operation = request.pointer("/site/operations").and_then(|v| v.as_array()).and_then(|ops| ops.iter().find(|o| o.get("id").and_then(|v| v.as_str()) == Some(operation_id))).ok_or("API 操作未声明")?;
        let declaration = operation.get("request").cloned().ok_or("API 请求声明缺失")?;
        let input = request.pointer("/args/input").cloned().unwrap_or(serde_json::json!({}));
        let origin = tauri::Url::parse(request.pointer("/site/startUrl").and_then(|v| v.as_str()).ok_or("网站入口缺失")?).map_err(|_| "网站入口无效")?.origin().ascii_serialization();
        // Return the business response without DOM verification. Applications
        // decide success from the endpoint's contract (for example data.ok).
        let sink = request.pointer("/args/stream").cloned().map(serde_json::from_value).transpose().map_err(|_|"Invalid download staging options")?;
        let app_id=request.get("appId").and_then(|value|value.as_str()).unwrap_or("");
        let extended=declaration.get("auth").is_some()||input.get("multipart").is_some();
        let checked_at=std::sync::Mutex::new(Instant::now());
        crate::automation_session_request::execute_with_stream(&view, declaration, input, &origin, sink, Some((&app,&owner,app_id,request.pointer("/args/expectedCredentialRevision").and_then(|v|v.as_str()))), || {
            if extended && checked_at.lock().unwrap().elapsed()>Duration::from_secs(1) {application_ticket(port,&ticket,&payload,true)?;*checked_at.lock().unwrap()=Instant::now();}
            let guard=state.session.lock().map_err(|_|"Browser state unavailable")?;
            let current=guard.as_ref().filter(|s|s.owner==owner && s.id==session_id && s.control_sequence==sequence).ok_or("Download cancelled: browser session changed")?;
            if current.control_token.as_deref()!=Some(token.as_str()){return Err("Download cancelled: browser control revoked".into());} Ok(())
        }).await?
    } else if matches!(method, "operation" | "navigate") {
        let key = before.get("key").and_then(|v| v.as_str()).ok_or("网页预检查缺少引用")?;
        let baseline = before.get("before").cloned().unwrap_or(serde_json::Value::Null);
        let mut value = evaluate_page(&view, script("execute", key, &baseline)).await.map_err(|_| "网页操作结果未知，不会自动重试")?;
        if value.get("nativeUpload").and_then(|v|v.as_bool())==Some(true) {
            let operation_id=request.pointer("/args/operationId").and_then(|v|v.as_str()).ok_or("上传操作缺失")?;
            let operation=request.pointer("/site/operations").and_then(|v|v.as_array()).and_then(|ops|ops.iter().find(|op|op["id"].as_str()==Some(operation_id))).ok_or("上传未声明")?;
            if operation["kind"]!="upload"||operation["effect"]!="mutation"||operation.get("verify").is_none(){return Err("浏览器上传需要变更声明与校验".into());}
            let files=request.pointer("/args/input/files").and_then(|v|v.as_array()).ok_or("上传文件缺失")?;
            native_upload_files(&view,key,operation,files).await?;
            value=evaluate_page(&view,script("verify",key,&baseline)).await.map_err(|_|"上传已派发，校验结果未知，不自动重试")?;
        }
        if method == "operation" {
            let operation_id = request.pointer("/args/operationId").and_then(|v| v.as_str()).unwrap_or("");
            let verified = request.pointer("/site/operations").and_then(|v| v.as_array()).and_then(|ops| ops.iter().find(|o| o.get("id").and_then(|v| v.as_str()) == Some(operation_id))).is_some_and(|o| o.get("verify").is_some());
            if verified && value.get("error").is_none() {
                for _ in 0..25 {
                    if value.get("verified").and_then(|v| v.as_bool()) == Some(true) { break; }
                    if !state.session.lock().unwrap().as_ref().is_some_and(|s| s.owner == owner && s.id == session_id && s.control_sequence == sequence && s.control_token.as_deref() == Some(token.as_str())) { return Err("网页变更已派发，但核对被暂停；结果未知，不重复提交".into()); }
                    tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(200))).await.map_err(|_| "网页校验等待失败")?;
                    value = evaluate_page(&view, script("verify", key, &baseline)).await.map_err(|_| "网页变更校验结果未知，不重复提交")?;
                }
            }
        }
        value
    } else { evaluate_page(&view, script("read", "", &serde_json::Value::Null)).await? };
    if method == "request" && !state.session.lock().unwrap().as_ref().is_some_and(|s| s.owner == owner && s.id == session_id && s.control_sequence == sequence && s.control_token.as_deref() == Some(token.as_str())) { return Err("API 已派发但网页连接已变化，结果未知，不重复提交".into()); }
    result["environment"] = serde_json::json!(environment);
    Ok(result)
}

// Fixed internal operations only; no CDP method or JavaScript supplied by an application.
async fn page_protocol(view:&tauri::Webview,method:&'static str,parameters:serde_json::Value)->Result<serde_json::Value,String>{
    let(tx,rx)=std::sync::mpsc::channel();let parameters=parameters.to_string();
    view.with_webview(move|platform|unsafe{
        let completion=tx.clone();let callback=webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move|status,result|{let _=completion.send(if status.is_ok(){Ok(result)}else{Err(())});Ok(())}));
        let method=windows::core::HSTRING::from(method);let parameters=windows::core::HSTRING::from(parameters);
        if platform.controller().CoreWebView2().and_then(|core|core.CallDevToolsProtocolMethod(&method,&parameters,&callback)).is_err(){let _=tx.send(Err(()));}
    }).map_err(|_|"浏览器协议不可用")?;
    let raw=tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(Duration::from_secs(6))).await.map_err(|_|"浏览器协议不可用")?.map_err(|_|"浏览器操作结果未知，不自动重试")?.map_err(|_|"浏览器操作未确认，不自动重试")?;
    let limit = if matches!(method, "Network.getResponseBody" | "Network.getRequestPostData") { 6 * 16 * 1024 * 1024 + 64_000 } else { 32_000 };
    if raw.len() > limit { return Err("浏览器协议回执过大".into()); }
    let value:serde_json::Value=serde_json::from_str(&raw).map_err(|_|"浏览器协议回执无效")?;
    if value.get("error").is_some()||value.get("exceptionDetails").is_some(){return Err("浏览器操作未完成，不自动重试".into());}Ok(value)
}
fn browser_upload_paths(operation:&serde_json::Value,files:&[serde_json::Value])->Result<(Vec<String>,Vec<std::fs::File>),String>{
    use std::os::windows::fs::{MetadataExt,OpenOptionsExt};
    let max=operation.pointer("/upload/maxBytes").and_then(|v|v.as_u64()).unwrap_or(536870912);
    if max==0||max>536870912||files.is_empty()||files.len()>16||files.len()>1&&operation.pointer("/upload/multiple").and_then(|v|v.as_bool())!=Some(true){return Err("浏览器上传大小或数量无效".into());}
    let mut paths=Vec::new();let mut handles=Vec::new();let mut total=0u64;
    for file in files {
        let path=std::path::Path::new(file["path"].as_str().ok_or("上传快照缺失")?);
        let folder=path.parent().and_then(|v|v.file_name()).and_then(|v|v.to_str()).and_then(|v|v.strip_prefix(".eureka-upload-")).unwrap_or("");
        if !path.is_absolute()||folder.len()!=32||!folder.bytes().all(|v|v.is_ascii_hexdigit())||path.file_name().and_then(|v|v.to_str())!=file["filename"].as_str(){return Err("上传快照路径无效".into());}
        for parent in path.ancestors(){let meta=std::fs::symlink_metadata(parent).map_err(|_|"上传快照不可读取")?;if meta.file_attributes()&0x400!=0{return Err("上传快照不能是链接".into());}}
        if operation.pointer("/upload/contentTypes").and_then(|v|v.as_array()).is_some_and(|values|!values.contains(&file["contentType"])){return Err("上传文件类型未授权".into());}
        let handle=std::fs::OpenOptions::new().read(true).share_mode(0x1|0x4).open(path).map_err(|_|"上传快照不可读取")?;let meta=handle.metadata().map_err(|_|"上传快照不可读取")?;
        if !meta.is_file()||Some(meta.len())!=file["size"].as_u64()||meta.len()>max-total{return Err("上传快照大小已变化或超出限制".into());}total+=meta.len();paths.push(path.to_string_lossy().into_owned());handles.push(handle);
    }Ok((paths,handles))
}
async fn native_upload_files(view:&tauri::Webview,key:&str,operation:&serde_json::Value,files:&[serde_json::Value])->Result<(),String>{
    let(paths,_handles)=browser_upload_paths(operation,files)?;
    let expression=format!("(()=>{{const s=window.__eurekaAppUpload;delete window.__eurekaAppUpload;return s&&s.id==={}&&s.target?.isConnected?s.target:null;}})()",serde_json::json!(key));
    let remote=page_protocol(view,"Runtime.evaluate",serde_json::json!({"expression":expression,"returnByValue":false,"objectGroup":"eureka-upload"})).await?;
    let object=remote.pointer("/result/objectId").and_then(|v|v.as_str()).ok_or("上传控件已变化，未派发")?;
    let outcome=async{
        let node=page_protocol(view,"DOM.describeNode",serde_json::json!({"objectId":object})).await?;
        let backend=node.pointer("/node/backendNodeId").and_then(|v|v.as_u64()).ok_or("上传控件已失效")?;
        if node.pointer("/node/nodeName").and_then(|v|v.as_str())!=Some("INPUT"){return Err("上传目标不是文件控件".into());}
        page_protocol(view,"DOM.setFileInputFiles",serde_json::json!({"files":paths,"backendNodeId":backend})).await?;Ok(())
    }.await;
    let _=page_protocol(view,"Runtime.releaseObject",serde_json::json!({"objectId":object})).await;outcome
}

// Browser-owned password storage and prompts only; no credentials cross IPC.
async fn set_password_autosave(view: &tauri::Webview, enabled: bool) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| unsafe {
        use windows::core::Interface;
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
        let result = (|| -> windows::core::Result<()> {
            let settings: ICoreWebView2Settings4 = platform.controller().CoreWebView2()?.Settings()?.cast()?;
            settings.SetIsPasswordAutosaveEnabled(enabled)
        })();
        let _ = tx.send(result.is_ok());
    }).map_err(|_| "accountPasswordUnavailable")?;
    let ok = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(6))).await
        .map_err(|_| "accountPasswordUnavailable")?.map_err(|_| "accountPasswordUnavailable")?;
    if ok { Ok(()) } else { Err("accountPasswordUnavailable".into()) }
}

async fn capture_viewport_with(view: &tauri::Webview, parameters: String) -> Result<String, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| unsafe {
        let completion = tx.clone();
        let callback = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, result| {
            let _ = completion.send(if status.is_ok() { Ok(result) } else { Err(()) });
            Ok(())
        }));
        let method = windows::core::HSTRING::from("Page.captureScreenshot");
        let parameters = windows::core::HSTRING::from(parameters);
        let result = platform.controller().CoreWebView2().and_then(|core| core.CallDevToolsProtocolMethod(&method, &parameters, &callback));
        if result.is_err() { let _ = tx.send(Err(())); }
    }).map_err(|_| "截图不可用")?;
    let raw = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(6))).await
        .map_err(|_| "截图不可用")?.map_err(|_| "截图超时")?.map_err(|_| "截图不可用")?;
    if raw.len() > 4_000_000 { return Err("截图过大".into()); }
    let value: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "截图不可用")?;
    value.get("data").and_then(|v| v.as_str()).filter(|v| !v.is_empty()).map(String::from).ok_or("截图不可用".into())
}

async fn capture_viewport(view: &tauri::Webview) -> Result<String, String> {
    capture_viewport_with(view, r#"{"format":"jpeg","quality":65,"captureBeyondViewport":false}"#.into()).await
}

/// Capture the current viewport at 1 image pixel per CSS pixel even when the
/// page is zoomed out (window.devicePixelRatio < 1). CDP `clip` scaling pads
/// the canvas under WebView2 page zoom, so temporarily pin the device scale to
/// 1 for the capture and clear the override afterwards; the CSS viewport size
/// is unchanged so layout and coordinates stay valid.
pub(super) async fn capture_viewport_for_state(view: &tauri::Webview, state: &serde_json::Value) -> Result<String, String> {
    let width = state["width"].as_f64().unwrap_or(0.0).ceil() as i64;
    let height = state["height"].as_f64().unwrap_or(0.0).ceil() as i64;
    let dpr = state["scale"].as_f64().unwrap_or(1.0);
    if width <= 0 || height <= 0 || dpr >= 0.95 {
        return capture_viewport(view).await;
    }
    let override_ok = page_protocol(view, "Emulation.setDeviceMetricsOverride", serde_json::json!({
        "width": width,
        "height": height,
        "deviceScaleFactor": 1.0,
        "mobile": false,
        "screenWidth": width,
        "screenHeight": height,
    })).await.is_ok();
    let shot = if override_ok { Some(capture_viewport(view).await) } else { None };
    if override_ok {
        let _ = page_protocol(view, "Emulation.clearDeviceMetricsOverride", serde_json::json!({})).await;
    }
    match shot {
        Some(result) => result,
        None => capture_viewport(view).await,
    }
}

#[tauri::command]
pub async fn desktop_browser_visual(webview: tauri::Webview, owner: String, session_id: String, args: serde_json::Value) -> Result<serde_json::Value,String> {
    if !trusted_caller(&webview) || !(session_id.starts_with("automation:browser:") || session_id.starts_with("automation:workspace:")) {
        return Err("仅本机会话的当前网页支持视觉操作".into());
    }
    let app = webview.app_handle().clone();
    let state = app.state::<BrowserState>();
    let _lock = state.operation.lock().await;
    let mut ticket = None;
    let mut reply = browser_visual::run(&app,&owner,&session_id,&args,|label| {
        if let Some(target) = args.get("chatDownload") {
            if !manual_download_allowed(&app, label) { return Err("网页已切换或下载不可用".into()); }
            ticket = Some(crate::browser_download::chat::Ticket::arm(label, target)?);
        }
        Ok(())
    },||Ok(())).await?;
    drop(_lock);
    if let Some(ticket) = ticket {
        reply["download"] = ticket.wait().await?;
    }
    Ok(reply)
}

/// Observation never exposes arbitrary JS, CDP methods, cookies or a debugging port.
/// The website itself still has no Tauri capability. No operation lock is held
/// while collecting: stop/close must remain responsive, and invalidate the reply.
#[tauri::command]
pub async fn desktop_automation_observe(webview: tauri::Webview, owner: String, session_id: String,
    screenshot: Option<bool>, expected_id: Option<String>, read_document: Option<bool>) -> Result<serde_json::Value, String> {
    if !trusted_caller(&webview) { return Err("仅 Eureka 本机界面可读取网站视图".into()); }
    let app = webview.app_handle().clone();
    let (view, identity) = observation_identity(&app, &owner, &session_id)?;
    if let Some(expected) = expected_id {
        return if expected == identity { Ok(serde_json::json!({ "current": true })) } else { Err("页面已变化，请重新读取".into()) };
    }
    let mut value = if read_document == Some(true) {
        evaluate_page(&view, include_str!("read-document.js").into()).await?
    } else {
        collect_page(&view).await?
    };
    if screenshot.unwrap_or(false) {
        match capture_viewport(&view).await {
            Ok(data) => value["image"] = serde_json::json!({ "mimeType": "image/jpeg", "data": data }),
            Err(_) => { if let Some(items) = value["limitations"].as_array_mut() { items.push(serde_json::json!("screenshot-unavailable")); } }
        }
    }
    if observation_identity(&app, &owner, &session_id)?.1 != identity { return Err("页面已变化，请重新读取".into()); }
    value["id"] = identity.into();
    value["capturedAt"] = serde_json::json!(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64);
    Ok(value)
}

// Disable only Wry's child container, never the main Eureka window. This gates
// physical mouse/keyboard input without intercepting site events or forwarding video.
async fn set_manual_input(view: &tauri::Webview, enabled: bool) -> Result<(), String> {
    let main = view.window().hwnd().map_err(|_| "inputLockFailed")?.0 as usize;
    let app = view.app_handle().clone(); let label = view.label().to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| unsafe {
        use windows_sys::Win32::UI::{Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled}, WindowsAndMessaging::IsChild};
        let mut child = windows::Win32::Foundation::HWND::default();
        let result = platform.controller().ParentWindow(&mut child);
        let hwnd = child.0;
        let valid = result.is_ok() && !hwnd.is_null() && hwnd as usize != main && IsChild(main as _, hwnd) != 0;
        let enabled = enabled && app.state::<BrowserState>().session.lock().unwrap().as_ref().is_some_and(|s| s.label == label && !s.ui_blocked);
        if valid { EnableWindow(hwnd, if enabled { 1 } else { 0 }); }
        let ok = valid && (IsWindowEnabled(hwnd) != 0) == enabled;
        let _ = tx.send(ok);
    }).map_err(|_| "inputLockFailed")?;
    let ok = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(6))).await
        .map_err(|_| "inputLockFailed")?.map_err(|_| "inputLockFailed")?;
    if ok { Ok(()) } else { Err("inputLockFailed".into()) }
}

#[tauri::command]
pub async fn desktop_automation_control(webview: tauri::Webview, owner: String, session_id: String,
    mode: String, token: String, sequence: u64, expected_id: Option<String>) -> Result<(), String> {
    if !trusted_caller(&webview) || token.len() > 100 || token.is_empty() || !matches!(mode.as_str(), "claim" | "pause") { return Err("invalidControl".into()); }
    let app = webview.app_handle().clone();
    let state = app.state::<BrowserState>();
    // Record newer intent before waiting for a dispatched step. Late claims and
    // queued steps can no longer regain ownership after pause.
    {
        let mut guard = state.session.lock().unwrap();
        let s = guard.as_mut().filter(|s| s.owner == owner && s.id == session_id).ok_or("browserClosed")?;
        if sequence <= s.control_sequence { return Err("staleControl".into()); }
        s.control_sequence = sequence;
        s.control_token = None;
    }
    let _operation = state.operation.lock().await;
    if mode == "claim" { validate_account_session(&app, true)?; }
    if mode == "claim" && expected_id.as_deref() != Some(observation_identity(&app, &owner, &session_id)?.1.as_str()) {
        return Err("staleObservation".into());
    }
    let label = {
        let guard = state.session.lock().unwrap();
        let s = guard.as_ref().filter(|s| s.owner == owner && s.id == session_id && s.control_sequence == sequence && s.touched.elapsed() < Duration::from_secs(30)).ok_or("staleControl")?;
        s.label.clone()
    };
    let view = app.get_webview(&label).ok_or("browserClosed")?;
    if set_manual_input(&view, mode == "pause").await.is_err() {
        close_current(&app); return Err("inputLockFailed".into());
    }
    let mut guard = state.session.lock().unwrap();
    let s = guard.as_mut().filter(|s| s.label == label && s.control_sequence == sequence).ok_or("staleControl")?;
    s.control_token = if mode == "claim" { Some(token) } else { None };
    s.snapshot.controlled = mode == "claim";
    drop(guard);
    if mode == "claim" { let _ = webview.set_focus(); }
    Ok(())
}

fn validate_account_session(app: &tauri::AppHandle, require_site: bool) -> Result<(), String> {
    let account = app.state::<BrowserState>().session.lock().unwrap().as_ref().and_then(|s|
        s.account_id.as_ref().map(|id| (s.owner.clone(), id.clone(), s.account_generation, s.label.clone())));
    if let Some((owner, id, generation, label)) = account {
        let (_, account) = accounts::active(app, &owner, &id)?;
        if account.generation != generation { return Err("accountMissing".into()); }
        if require_site && id != accounts::DEFAULT_ID && app.get_webview(&label).ok_or("accountNotOpen")?.url().map_err(|_| "accountNotOpen")?.origin().ascii_serialization() != account.origin {
            return Err("accountSiteMismatch".into());
        }
    }
    Ok(())
}

// Called under the browser operation lock after authorizing a recorded API request.
// API transport only needs the profile's cookie store. Never present a task page
// or navigate to the recorded site to obtain it.
fn recording_cookie_store(caller: &tauri::Webview, owner: &str) -> Result<(tauri::Webview, u64), String> {
    let app = caller.app_handle();
    let state = app.state::<BrowserState>();
    let (dir, account) = accounts::ensure_default(app, owner)?;
    let generation = account.generation;
    let matches_profile = |s: &Session| s.owner == owner && s.account_id.as_deref() == Some(accounts::DEFAULT_ID)
        && s.account_generation == generation;
    let existing = {
        let current = state.session.lock().unwrap();
        let parked = state.parked.lock().unwrap();
        current.iter().chain(parked.iter()).filter(|s| matches_profile(s))
            .find_map(|s| app.get_webview(&s.label))
    };
    if let Some(view) = existing { return Ok((view, generation)); }

    let lease = Arc::new(accounts::lease(&dir)?);
    let latest = accounts::read(&dir)?;
    if latest.deleted || latest.generation != generation { return Err("accountMissing".into()); }
    let profile = accounts::profile(&dir, generation);
    std::fs::create_dir_all(&profile).map_err(|_| "无法打开后台登录环境")?;
    let number = state.next.fetch_add(1, Ordering::Relaxed);
    let label = format!("automation-browser-{}-{number}", std::process::id());
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(tauri::Url::parse("about:blank").unwrap()))
        .data_directory(profile.clone()).focused(false).additional_browser_args("")
        .on_navigation(|url| url.as_str() == "about:blank")
        .on_new_window(|_, _| NewWindowResponse::Deny);
    let view = caller.window().add_child(builder, LogicalPosition::new(-2.0, -2.0), LogicalSize::new(1.0, 1.0))
        .map_err(|_| "无法打开后台登录环境")?;
    if view.hide().is_err() {
        let _ = view.close();
        return Err("无法隐藏后台登录环境".into());
    }
    // Use the existing blank keeper lifecycle, including account reset and app exit.
    state.parked.lock().unwrap().push(Session {
        account_id: Some(accounts::DEFAULT_ID.into()), account_generation: generation,
        _account_lease: Some(lease), control_token: None, control_sequence: 0, revision: 0,
        owner: owner.into(), id: String::new(), label, initial_url: String::new(),
        profile, touched: Instant::now(), snapshot: Snapshot::default(), ui_blocked: true, recording_hooks: false,
    });
    Ok((view, generation))
}

#[tauri::command]
pub async fn desktop_browser_cookies(
    webview: tauri::Webview,
    owner: String,
    url: String,
) -> Result<serde_json::Value, String> {
    if !trusted_caller(&webview) {
        return Err("仅 Eureka 本机界面可读取内置浏览器 Cookie".into());
    }
    if owner.len() != 64 || !owner.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("浏览器身份无效".into());
    }
    let target = destination(&url)?;
    let app = webview.app_handle().clone();
    let state = app.state::<BrowserState>();
    let _operation = state.operation.lock().await;
    let (view, _generation) = recording_cookie_store(&webview, &owner)?;
    let raw_cookies = view
        .cookies_for_url(target.clone())
        .map_err(|_| "无法读取内置浏览器 Cookie")?;
    let mut cookies = serde_json::Map::new();
    let mut pairs = Vec::new();
    for cookie in raw_cookies {
        if target.scheme() != "https" && cookie.secure() == Some(true) {
            continue;
        }
        let name = cookie.name().to_string();
        let value = cookie.value().to_string();
        if name.is_empty() {
            continue;
        }
        pairs.push(format!("{name}={value}"));
        cookies.entry(name).or_insert_with(|| serde_json::Value::String(value));
    }
    let count = cookies.len();
    let cookie_header = pairs.join("; ");
    Ok(serde_json::json!({
        "ok": true,
        "url": target.as_str(),
        "cookies": cookies,
        "cookieHeader": cookie_header,
        "count": count,
    }))
}

fn is_login_like_url(raw: &str) -> bool {
    let Ok(url) = tauri::Url::parse(raw) else {
        return true;
    };
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    let login_host = host.starts_with("login")
        || host.starts_with("havanalogin")
        || host.starts_with("passport.")
        || host.starts_with("sso.")
        || host.starts_with("auth.")
        || host.starts_with("signin.")
        || host.starts_with("sec.")
        || host.starts_with("verify.");
    let login_path = [
        "/login",
        "/signin",
        "/sign-in",
        "/passport",
        "/mini_login",
        "/verify",
        "/captcha",
        "/challenge",
        "/punish",
        "/security",
    ]
    .iter()
    .any(|seg| path.contains(seg));
    login_host || login_path
}

fn is_challenge_url(raw: &str) -> bool {
    let Ok(url) = tauri::Url::parse(raw) else {
        return false;
    };
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    host.starts_with("sec.")
        || host.starts_with("verify.")
        || ["/verify", "/captcha", "/challenge", "/punish", "/baxia", "/security/check"]
            .iter()
            .any(|seg| path.contains(seg))
}

fn build_login_state_inspect_expression() -> &'static str {
    r#"(() => {
  const collect = (root, out = []) => {
    if (!root) return out;
    const nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of nodes) {
      out.push(el);
      if (el.shadowRoot) collect(el.shadowRoot, out);
    }
    return out;
  };
  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 8 && rect.height > 8;
  };

  const all = collect(document);
  const hasPasswordForm = all.some(
    (el) => el.tagName === "INPUT" && (el.type || "").toLowerCase() === "password" && !el.disabled && isVisible(el),
  );

  const iframeChallenge = /(?:captcha|baxia|sufei|nc_|verifycenter|geetest|turnstile|recaptcha|hcaptcha|punish|secsdk|slider|challenge)/i;
  const classChallenge = /(?:nc_wrapper|nc-container|baxia-dialog|captcha|slider-verify|verify-bar|geetest|secsdk-captcha|vc_captcha|sm-pop-inner|verify-modal|captcha_verify)/i;
  const textChallenge = /(?:请按住滑块|拖动滑块|向右滑动|滑动验证|安全验证|人机验证|图形验证码|点选验证|短信验证|手机验证码|二次验证|身份验证|verify you are human|complete the captcha)/i;

  let verificationHint = "";
  for (const el of all) {
    if (!isVisible(el)) continue;
    if (el.tagName === "IFRAME") {
      const src = el.getAttribute("src") || "";
      if (iframeChallenge.test(src)) {
        verificationHint = "页面弹出了安全验证或滑块验证码";
        break;
      }
    }
    const idClass = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
    if (classChallenge.test(idClass)) {
      verificationHint = "页面出现了滑块或图形验证码";
      break;
    }
    if (el.children.length === 0) {
      const text = (el.textContent || "").trim();
      if (text.length >= 4 && text.length <= 80 && textChallenge.test(text)) {
        verificationHint = text;
        break;
      }
    }
  }

  const errorPattern = /(?:密码错误|账号或密码|帐号或密码|用户名或密码|账号不存在|帐号不存在|密码不正确|登录失败|账号异常|账号已被|invalid password|wrong password|incorrect password)/i;
  let loginError = "";
  for (const el of all) {
    if (!isVisible(el)) continue;
    const role = el.getAttribute("role") || "";
    const idClass = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
    if (role === "alert" || /error|err-msg|tip|warn|toast/i.test(idClass) || el.children.length === 0) {
      const text = (el.textContent || "").trim();
      if (text.length >= 4 && text.length <= 120 && errorPattern.test(text)) {
        loginError = text;
        break;
      }
    }
  }

  return {
    hasPasswordForm,
    hasVerification: Boolean(verificationHint),
    verificationHint,
    loginError,
  };
})()"#
}

fn collect_frame_targets(node: &serde_json::Value, out: &mut Vec<(String, String)>) {
    if let (Some(id), Some(url)) = (
        node.pointer("/frame/id").and_then(|v| v.as_str()),
        node.pointer("/frame/url").and_then(|v| v.as_str()),
    ) {
        out.push((id.to_string(), url.to_string()));
    }
    if let Some(children) = node.get("childFrames").and_then(|v| v.as_array()) {
        for child in children {
            collect_frame_targets(child, out);
        }
    }
}

fn build_login_fill_expression(username: &str, password: &str, submit: bool, allow_tab_switch: bool) -> String {
    let args = serde_json::json!({
        "username": username,
        "password": password,
        "submit": submit,
        "allowTabSwitch": allow_tab_switch,
    });
    format!(
        r#"(async () => {{
  const cfg = {args};
  const collect = (root, out = []) => {{
    if (!root) return out;
    const nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of nodes) {{
      out.push(el);
      if (el.shadowRoot) collect(el.shadowRoot, out);
    }}
    return out;
  }};
  const isVisible = (el) => {{
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 8 && rect.height > 8;
  }};
  const setNativeValue = (el, val) => {{
    try {{ el.focus(); }} catch {{}}
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (desc && typeof desc.set === "function") desc.set.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event("input", {{ bubbles: true, composed: true }}));
    el.dispatchEvent(new Event("change", {{ bubbles: true, composed: true }}));
  }};

  const all = collect(document);
  const inputs = all.filter((el) => el.tagName === "INPUT" && !el.disabled && !el.readOnly && isVisible(el));
  const pwInput = inputs.find((el) => (el.type || "").toLowerCase() === "password");

  if (!pwInput) {{
    if (cfg.allowTabSwitch) {{
      const tabPattern = /(?:密码登录|账号密码|帐号密码|账号登录|帐号登录|password\s*log\s*in)/i;
      const tab = all.find((el) => {{
        if (!isVisible(el)) return false;
        const tag = el.tagName;
        if (!["A", "BUTTON", "DIV", "SPAN", "LI"].includes(tag)) return false;
        const text = (el.textContent || "").trim();
        if (!text || text.length > 24) return false;
        return tabPattern.test(text);
      }});
      if (tab) {{
        tab.click();
        return {{ status: "switched_tab" }};
      }}
    }}
    return {{ status: "no_form" }};
  }}

  const formScope = pwInput.form || pwInput.closest("form") || document;
  const scopeAll = formScope === document ? all : collect(formScope);
  const scopeInputs = scopeAll.filter((el) => el.tagName === "INPUT" && !el.disabled && !el.readOnly && isVisible(el));
  const textTypes = new Set(["", "text", "email", "tel", "search"]);
  const excludePattern = /(?:captcha|verify|code|sms|otp|验证码|校验码|动态码|search|搜索)/i;
  const preferPattern = /(?:user|login|account|email|phone|mobile|member|fm-login-id|账号|帐号|手机|邮箱|用户名)/i;
  const textCandidates = (scopeInputs.length > 1 ? scopeInputs : inputs).filter((el) => {{
    if (el === pwInput) return false;
    const t = (el.type || "").toLowerCase();
    if (!textTypes.has(t)) return false;
    const meta = [el.name, el.id, el.placeholder, el.autocomplete, el.getAttribute("aria-label")].filter(Boolean).join(" ");
    return !excludePattern.test(meta);
  }});
  const pwRect = pwInput.getBoundingClientRect();
  const userInput =
    textCandidates.find((el) => {{
      const meta = [el.name, el.id, el.placeholder, el.autocomplete, el.getAttribute("aria-label")].filter(Boolean).join(" ");
      return preferPattern.test(meta);
    }})
    || textCandidates.find((el) => el.getBoundingClientRect().top <= pwRect.top + 8)
    || textCandidates[0]
    || null;

  if (userInput) setNativeValue(userInput, cfg.username);
  setNativeValue(pwInput, cfg.password);

  let submitted = false;
  if (cfg.submit) {{
    await new Promise((r) => setTimeout(r, 140));
    const agreePattern = /(?:同意|已阅读|服务协议|隐私|条款|agree|terms|privacy)/i;
    for (const box of scopeAll) {{
      if (box.tagName === "INPUT" && (box.type || "").toLowerCase() === "checkbox" && !box.checked && !box.disabled && isVisible(box)) {{
        const labelText = (box.closest("label")?.textContent || box.parentElement?.textContent || "").trim();
        if (agreePattern.test(labelText)) box.click();
      }}
    }}
    const submitInclude = /(?:^登\s*录$|立即登录|安全登录|确认登录|账号登录|登\s*录|sign\s*in|log\s*in)/i;
    const submitExclude = /(?:短信|验证码|扫码|二维码|忘记|注册|切换|密码登录|账号密码|帐号密码)/i;
    const buttons = scopeAll.filter((el) => {{
      if (!isVisible(el) || el.disabled) return false;
      const tag = el.tagName;
      if (tag === "BUTTON") return true;
      if (tag === "INPUT" && ["submit", "button"].includes((el.type || "").toLowerCase())) return true;
      if (el.getAttribute("role") === "button") return true;
      return false;
    }});
    const submitBtn =
      buttons.find((el) => (el.type || "").toLowerCase() === "submit")
      || buttons.find((el) => {{
        const text = (el.textContent || el.value || "").trim();
        return text.length > 0 && text.length <= 20 && submitInclude.test(text) && !submitExclude.test(text);
      }});
    if (submitBtn) {{
      submitBtn.click();
      submitted = true;
    }}
  }}
  return {{ status: "filled", filledUsername: Boolean(userInput), submitted }};
}})()"#
    )
}

#[tauri::command]
pub async fn desktop_browser_login(
    webview: tauri::Webview,
    owner: String,
    session_id: String,
    username: Option<String>,
    submit: Option<bool>,
) -> Result<serde_json::Value, String> {
    if !trusted_caller(&webview) {
        return Err("仅 Eureka 本机界面可调用自动登录".into());
    }
    if owner.len() != 64 || !owner.bytes().all(|c| c.is_ascii_hexdigit()) || !session_id.starts_with("automation:browser:") || session_id.len() > 100 {
        return Err("内置浏览器会话无效".into());
    }
    let app = webview.app_handle().clone();
    let state = app.state::<BrowserState>();
    let _operation = state.operation.lock().await;

    let (view, env_id, initial_url) = {
        let guard = state.session.lock().unwrap();
        let session = guard
            .as_ref()
            .filter(|s| s.owner == owner && s.id == session_id)
            .ok_or("内置浏览器尚未打开，请先打开登录页面")?;
        let env_id = session
            .account_id
            .clone()
            .unwrap_or_else(|| accounts::DEFAULT_ID.into());
        let view = app
            .get_webview(&session.label)
            .ok_or("内置浏览器视图不可用")?;
        (view, env_id, session.snapshot.url.clone())
    };

    if !initial_url.starts_with("http://") && !initial_url.starts_with("https://") {
        return Err("内置浏览器尚未加载有效网页".into());
    }

    let lookup = crate::browser_passwords::resolve_credential_for_domain(
        &app,
        &owner,
        &env_id,
        &initial_url,
        username.as_deref(),
    )?;

    let cred = match lookup {
        crate::browser_passwords::CredentialLookup::NotFound { domain } => {
            return Ok(serde_json::json!({
                "ok": false,
                "status": "not_found",
                "domain": domain,
                "error": format!("未在已保存的账号密码中找到 {domain} 对应的账号。"),
            }));
        }
        crate::browser_passwords::CredentialLookup::Multiple { domain, usernames } => {
            return Ok(serde_json::json!({
                "ok": false,
                "status": "multiple_accounts",
                "domain": domain,
                "usernames": usernames,
                "error": format!("{domain} 下保存了多个账号，请指定要使用的账号名。"),
            }));
        }
        crate::browser_passwords::CredentialLookup::Found(c) => c,
    };

    let target_domain = crate::browser_passwords::registrable_domain(&cred.origin);
    let do_submit = submit.unwrap_or(true);
    let _ = page_protocol(&view, "Page.enable", serde_json::json!({})).await;

    let mut filled = false;
    let mut filled_username = false;
    let mut submitted = false;
    let mut matched_frame_url = initial_url.clone();
    let mut tab_switched = false;

    for _attempt in 0..16 {
        let mut frames: Vec<(String, String)> = Vec::new();
        if let Ok(tree) = page_protocol(&view, "Page.getFrameTree", serde_json::json!({})).await {
            if let Some(root) = tree.get("frameTree") {
                collect_frame_targets(root, &mut frames);
            }
        }
        let matching_frames: Vec<(String, String)> = frames
            .into_iter()
            .filter(|(_, url)| {
                (url.starts_with("http://") || url.starts_with("https://"))
                    && crate::browser_passwords::registrable_domain(url) == target_domain
            })
            .collect();

        let mut switched_this_round = false;
        for (frame_id, frame_url) in matching_frames {
            let Ok(world) = page_protocol(
                &view,
                "Page.createIsolatedWorld",
                serde_json::json!({
                    "frameId": frame_id,
                    "worldName": "eureka-browser-login",
                    "grantUniveralAccess": false,
                }),
            )
            .await
            else {
                continue;
            };
            let Some(context_id) = world.get("executionContextId").and_then(|v| v.as_i64()) else {
                continue;
            };

            let mut expr = build_login_fill_expression(
                &cred.username,
                &cred.password,
                do_submit,
                !tab_switched,
            );
            let eval = page_protocol(
                &view,
                "Runtime.evaluate",
                serde_json::json!({
                    "contextId": context_id,
                    "expression": expr,
                    "awaitPromise": true,
                    "returnByValue": true,
                }),
            )
            .await;
            unsafe {
                let bytes = expr.as_bytes_mut();
                std::ptr::write_bytes(bytes.as_mut_ptr(), 0, bytes.len());
            }

            if let Ok(reply) = eval {
                let value = reply.pointer("/result/value");
                let status = value.and_then(|v| v.get("status")).and_then(|v| v.as_str());
                if status == Some("filled") {
                    filled = true;
                    filled_username = value.and_then(|v| v.get("filledUsername")).and_then(|v| v.as_bool()).unwrap_or(false);
                    submitted = value.and_then(|v| v.get("submitted")).and_then(|v| v.as_bool()).unwrap_or(false);
                    matched_frame_url = frame_url;
                    break;
                }
                if status == Some("switched_tab") {
                    tab_switched = true;
                    switched_this_round = true;
                    break;
                }
            }
        }
        if filled {
            break;
        }
        tokio::time::sleep(Duration::from_millis(if switched_this_round { 500 } else { 400 })).await;
    }

    let matched_username = cred.username.clone();
    drop(cred);

    if !filled {
        return Ok(serde_json::json!({
            "ok": false,
            "status": "no_login_form",
            "username": matched_username,
            "domain": target_domain,
            "url": initial_url,
            "error": "未在当前页面检测到可填写的账号密码输入框（可能已登录、处于扫码/短信界面或登录框由跨域安全控件隔离）。",
        }));
    }

    let mut final_url = initial_url.clone();
    let mut navigated = false;
    let mut login_status = if !do_submit { "filled_only" } else { "pending_verification" };
    let mut verification_hint = String::new();
    let mut login_error = String::new();

    if submitted {
        for _ in 0..10 {
            tokio::time::sleep(Duration::from_millis(450)).await;
            let current_url = state
                .session
                .lock()
                .unwrap()
                .as_ref()
                .filter(|s| s.owner == owner && s.id == session_id)
                .map(|s| s.snapshot.url.clone())
                .unwrap_or_else(|| final_url.clone());
            final_url = current_url;
            if final_url != initial_url {
                navigated = true;
            }

            if is_challenge_url(&final_url) {
                login_status = "verification_required";
                verification_hint = "页面已跳转到安全验证页".into();
                break;
            }

            let mut frames: Vec<(String, String)> = Vec::new();
            if let Ok(tree) = page_protocol(&view, "Page.getFrameTree", serde_json::json!({})).await {
                if let Some(root) = tree.get("frameTree") {
                    collect_frame_targets(root, &mut frames);
                }
            }

            let mut any_password_form = false;
            let mut found_verification = String::new();
            let mut found_error = String::new();

            for (frame_id, frame_url) in frames {
                if is_challenge_url(&frame_url) {
                    found_verification = "页面加载了验证码或安全验证框".into();
                    break;
                }
                if !(frame_url.starts_with("http://") || frame_url.starts_with("https://"))
                    || crate::browser_passwords::registrable_domain(&frame_url) != target_domain
                {
                    continue;
                }
                let Ok(world) = page_protocol(
                    &view,
                    "Page.createIsolatedWorld",
                    serde_json::json!({
                        "frameId": frame_id,
                        "worldName": "eureka-browser-login-check",
                        "grantUniveralAccess": false,
                    }),
                )
                .await
                else {
                    continue;
                };
                let Some(context_id) = world.get("executionContextId").and_then(|v| v.as_i64()) else {
                    continue;
                };
                if let Ok(reply) = page_protocol(
                    &view,
                    "Runtime.evaluate",
                    serde_json::json!({
                        "contextId": context_id,
                        "expression": build_login_state_inspect_expression(),
                        "returnByValue": true,
                    }),
                )
                .await
                {
                    let val = reply.pointer("/result/value");
                    if val.and_then(|v| v.get("hasPasswordForm")).and_then(|v| v.as_bool()) == Some(true) {
                        any_password_form = true;
                    }
                    if found_verification.is_empty()
                        && val.and_then(|v| v.get("hasVerification")).and_then(|v| v.as_bool()) == Some(true)
                    {
                        found_verification = val
                            .and_then(|v| v.get("verificationHint"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("页面需要人工完成验证码")
                            .to_string();
                    }
                    if found_error.is_empty() {
                        if let Some(err) = val
                            .and_then(|v| v.get("loginError"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                        {
                            found_error = err.to_string();
                        }
                    }
                }
            }

            if !found_verification.is_empty() {
                login_status = "verification_required";
                verification_hint = found_verification;
                break;
            }
            if !found_error.is_empty() {
                login_status = "login_failed";
                login_error = found_error;
                break;
            }
            if navigated && !is_login_like_url(&final_url) && !any_password_form {
                login_status = "logged_in";
                break;
            }
        }
    }

    Ok(serde_json::json!({
        "ok": true,
        "status": "filled",
        "loginStatus": login_status,
        "filled": true,
        "filledUsername": filled_username,
        "submitted": submitted,
        "navigated": navigated,
        "username": matched_username,
        "domain": target_domain,
        "url": final_url,
        "frameUrl": matched_frame_url,
        "verificationHint": if verification_hint.is_empty() { serde_json::Value::Null } else { serde_json::json!(verification_hint) },
        "loginError": if login_error.is_empty() { serde_json::Value::Null } else { serde_json::json!(login_error) },
    }))
}

#[tauri::command]
pub async fn desktop_automation_accounts(webview: tauri::Webview, owner: String, action: String,
    id: Option<String>, name: Option<String>, origin: Option<String>, enabled: Option<bool>) -> Result<serde_json::Value, String> {
    if !trusted_caller(&webview) { return Err("accountInvalid".into()); }
    let app = webview.app_handle().clone();
    accounts::owner_root(&app, &owner)?;
    let state = app.state::<BrowserState>();
    if matches!(action.as_str(), "reset" | "delete") {
        if let Some(s) = state.session.lock().unwrap().as_mut().filter(|s| s.owner == owner && s.account_id.as_ref() == id.as_ref()) { s.control_token = None; }
    }
    let _operation = state.operation.lock().await;
    if action == "list" { return Ok(serde_json::json!({ "accounts": account_items(&app, &owner)? })); }
    let id = id.ok_or("accountInvalid")?;
    let dir = accounts::directory(&app, &owner, &id)?;
    // Only explicit logout/delete retires a dormant browser. Metadata/password
    // changes and old-generation cleanup retain the current live login.
    if matches!(action.as_str(), "reset" | "delete") {
        discard_parked(&app, |s| s.owner == owner && s.account_id.as_deref() == Some(id.as_str()));
    }
    if action == "create" {
        accounts::create(&app, &owner, &id, &name.ok_or("accountInvalid")?, &origin.ok_or("accountInvalid")?)?;
    } else {
        let current_label = state.session.lock().unwrap().as_ref().filter(|s| s.owner == owner && s.account_id.as_deref() == Some(id.as_str())).map(|s| s.label.clone());
        let parked_label = state.parked.lock().unwrap().iter().find(|s| s.owner == owner && s.account_id.as_deref() == Some(id.as_str())).map(|s| s.label.clone());
        if action == "update" {
            if current_label.is_some() || state.parked.lock().unwrap().iter().any(|s| s.owner == owner && s.account_id.as_deref() == Some(id.as_str()) && !s.id.is_empty()) { return Err("accountBusy".into()); }
            let name = name.ok_or("accountInvalid")?; let origin = origin.ok_or("accountInvalid")?;
            if parked_label.is_some() { accounts::update_leased(&dir, &id, &name, &origin)?; }
            else { accounts::update(&app, &owner, &id, &name, &origin)?; }
        } else if action == "passwords" {
            let enabled = enabled.ok_or("accountInvalid")?;
            let _lease = if current_label.is_some() || parked_label.is_some() { None } else { Some(accounts::lease(&dir)?) };
            let mut account = accounts::read(&dir)?;
            if account.deleted { return Err("accountMissing".into()); }
            let previous = account.password_autosave;
            if state.session.lock().unwrap().as_ref().is_some_and(|s| s.owner == owner && s.account_id.as_deref() == Some(id.as_str()) && s.snapshot.controlled) { return Err("accountBusy".into()); }
            let mut labels = state.parked.lock().unwrap().iter().filter(|s| s.owner == owner && s.account_id.as_deref() == Some(id.as_str())).map(|s| s.label.clone()).collect::<Vec<_>>();
            if let Some(label) = &current_label { labels.push(label.clone()); }
            let views = labels.iter().filter_map(|label| app.get_webview(label)).collect::<Vec<_>>();
            for view in &views {
                if let Err(error) = set_password_autosave(view, enabled).await {
                    for old in &views { let _ = set_password_autosave(old, previous).await; }
                    return Err(error);
                }
            }
            account.password_autosave = enabled;
            if let Err(error) = accounts::write(&dir, &account) {
                for view in &views { let _ = set_password_autosave(view, previous).await; }
                return Err(error);
            }
        } else if matches!(action.as_str(), "reset" | "delete") {
            if id == accounts::DEFAULT_ID && action == "delete" { return Err("accountInvalid".into()); }
            // The operation lock waits for an in-flight step before invalidation.
            // Close the old view before changing its generation. Browser process
            // teardown can lag; retired profile cleanup therefore retries separately.
            if current_label.is_some() { close_current(&app); }
            let lease = accounts::lease(&dir)?;
            let mut account = accounts::read(&dir)?;
            if account.deleted { return Err("accountMissing".into()); }
            if account.retired.len() >= 100 { return Err("accountCleanupRequired".into()); }
            account.retired.push(account.generation);
            account.generation = account.generation.checked_add(1).ok_or("accountStorageFailed")?;
            account.status = "needs_login".into(); account.confirmed_at = None;
            account.deleted = action == "delete";
            accounts::write(&dir, &account)?;
            drop(lease);
            accounts::schedule_cleanup(dir);
            if action == "delete" {
                crate::browser_passwords::delete_for_env(&app, &owner, &id);
            }
        } else if action == "cleanup" {
            if current_label.is_some() { return Err("accountBusy".into()); }
            if parked_label.is_some() { accounts::cleanup_leased(&dir)?; } else { accounts::cleanup(&dir)?; }
        } else { return Err("accountInvalid".into()); }
    }
    Ok(serde_json::json!({ "accounts": account_items(&app, &owner)? }))
}


#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_uploads_require_private_snapshots_and_enforce_size_and_type() {
        let root=std::env::temp_dir().join(format!(".eureka-upload-{}",uuid::Uuid::new_v4().simple()));std::fs::create_dir(&root).unwrap();let path=root.join("report.csv");std::fs::write(&path,[0x81u8,0,0xff]).unwrap();
        let operation=serde_json::json!({"upload":{"maxBytes":3,"contentTypes":["text/csv"]}});
        let file=serde_json::json!({"path":path.to_string_lossy(),"filename":"report.csv","size":3,"contentType":"text/csv"});
        {let(paths,handles)=browser_upload_paths(&operation,&[file.clone()]).unwrap();assert_eq!(paths.len(),1);assert_eq!(handles.len(),1);}
        for invalid in [serde_json::json!({"size":4}),serde_json::json!({"contentType":"text/plain"}),serde_json::json!({"filename":"other.csv"}),serde_json::json!({"path":"C:/outside.csv"})] {let mut changed=file.clone();for(key,value)in invalid.as_object().unwrap(){changed[key]=value.clone();}assert!(browser_upload_paths(&operation,&[changed]).is_err());}
        assert!(browser_upload_paths(&operation,&[file.clone(),file]).is_err());std::fs::remove_file(path).unwrap();std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn task_pages_are_not_retargeted_by_environment_or_empty_keeper_identity() {
        let mut page = Session { account_id: Some("profile-a".into()), account_generation: 1, _account_lease: None,
            control_token: None, control_sequence: 7, revision: 0, owner: "owner-a".into(), id: "task-a".into(),
            label: "page-a".into(), initial_url: "https://example.com/start".into(), profile: PathBuf::from("fixture"),
            touched: Instant::now(), snapshot: Snapshot::default(), ui_blocked: true, recording_hooks: false };
        assert!(page.matches_task_page("owner-a", "task-a", &Some("profile-a".into()), 1, "https://example.com/start"));
        assert!(!page.matches_task_page("owner-a", "task-b", &Some("profile-a".into()), 1, "https://example.com/start"));
        assert!(!page.matches_task_page("owner-b", "task-a", &Some("profile-a".into()), 1, "https://example.com/start"));
        assert!(!page.matches_task_page("owner-a", "task-a", &Some("profile-a".into()), 2, "https://example.com/start"));
        page.id.clear();
        assert!(!page.matches_task_page("owner-a", "", &Some("profile-a".into()), 1, "https://example.com/start"));
    }
    #[test]
    fn urls_do_not_allow_files_credentials_or_script() {
        for raw in ["file:///C:/secret", "javascript:alert(1)", "https://a:b@example.com", "not a URL"] { assert!(destination(raw).is_err()); }
        assert!(destination("https://myseller.taobao.com/home.htm?q=1").is_ok());
        assert_eq!(display_url(&destination("https://example.com/a?page=2#/refunds").unwrap()), "https://example.com/a?page=2#/refunds");
    }
    #[test]
    fn native_bounds_account_for_zoom_and_titlebar_and_reject_overflow() {
        let mut b = Bounds { x: 500.0, y: 80.0, width: 300.0, height: 400.0, viewport_width: 800.0, viewport_height: 600.0 };
        let r = rect(&b, 1200.0, 932.0).unwrap();
        assert_eq!(r.position, LogicalPosition::new(750.0, 152.0).into());
        assert_eq!(r.size, LogicalSize::new(450.0, 600.0).into());
        b.x = -1.0; assert!(rect(&b, 1200.0, 932.0).is_err());
        b.x = 501.1; assert!(rect(&b, 1200.0, 932.0).is_err());
        b.x = f64::NAN; assert!(rect(&b, 1200.0, 932.0).is_err());
    }
}
