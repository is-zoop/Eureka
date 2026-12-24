use super::{capture_viewport_for_state, collect_page, evaluate_page, observation_identity, page_protocol};
use serde_json::{json, Value};
use std::hash::{Hash, Hasher};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Only slider and click puzzles may be attempted automatically. Other
/// challenges (SMS/OTP, QR, face, unknown widgets) still require the user.
fn challenge_kind(state: &Value) -> Option<&'static str> {
    if state["challenge"]["present"].as_bool() != Some(true) {
        return None;
    }
    match state["challenge"]["kind"].as_str() {
        Some("slider") => Some("slider"),
        Some("click") => Some("click"),
        _ => None,
    }
}

/// Slider/click puzzles are attempted directly. A login page whose verification
/// widget lives in a cross-origin frame cannot be classified from the top DOM,
/// so it becomes an unclassified verification candidate that the model may
/// inspect by screenshot before dragging or clicking. SMS/QR/face constraints
/// are enforced by the shared visual prompt and the attempt budget.
fn verification_mode(state: &Value) -> Option<&'static str> {
    if let Some(kind) = challenge_kind(state) {
        return Some(kind);
    }
    let present = state["challenge"]["present"].as_bool() == Some(true);
    let kind = state["challenge"]["kind"].as_str();
    if present && kind != Some("unknown") {
        return None;
    }
    if state["blocked"] == true
        && state["sensitive"]["frame"].as_bool() == Some(true)
        && (state["sensitive"]["login"].as_bool() == Some(true)
            || state["sensitive"]["secret"].as_bool() == Some(true))
    {
        return Some("unknown");
    }
    None
}

fn challenge_view(state: &Value) -> Value {
    let present = state["challenge"]["present"].as_bool().unwrap_or(false);
    let kind: Option<&str> = if present {
        match state["challenge"]["kind"].as_str() {
            Some("slider") => Some("slider"),
            Some("click") => Some("click"),
            _ => None,
        }
    } else {
        None
    };
    json!({"present": present, "kind": kind})
}

async fn guard(view: &tauri::Webview, identity: &str) -> Result<(Value, String), String> {
    let state = evaluate_page(view, include_str!("visual-guard.js").into()).await?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    // The authoring approval dialog temporarily hides the view and bumps its
    // revision. Bind to the view, URL and document layout across that dialog.
    // Within a dispatch current() still checks the complete revision.
    (view.label(), identity.rsplit(':').next(), state.to_string()).hash(&mut hash);
    Ok((state, format!("{:016x}", hash.finish())))
}

fn point(args: &Value, state: &Value, x: &str, y: &str) -> Result<(i64, i64), String> {
    let get = |key: &str, limit: &str| {
        args[key]
            .as_i64()
            .filter(|n| *n >= 0 && *n < state[limit].as_i64().unwrap_or(0))
            .ok_or("坐标超出网页视口")
    };
    Ok((get(x, "width")?, get(y, "height")?))
}

async fn mouse(
    view: &tauri::Webview,
    kind: &str,
    (x, y): (i64, i64),
    down: bool,
) -> Result<(), String> {
    let move_only = kind == "mouseMoved";
    page_protocol(
        view,
        "Input.dispatchMouseEvent",
        json!({
            "type":kind,"x":x,"y":y,"button":if move_only && !down {"none"}else{"left"},
            "buttons":if down {1}else{0},"clickCount":if move_only {0}else{1}
        }),
    )
    .await
    .map(|_| ())
}

fn next_unit(seed: &mut u64) -> f64 {
    let mut x = *seed;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *seed = x;
    (x % 10_000) as f64 / 10_000.0
}

fn new_seed() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    (nanos ^ 0x9e37_79b9_7f4a_7c15) | 1
}

/// Server-synthesized human-like drag: approach, short hesitation, eased path
/// with slight vertical wobble, settle at the target and pause before release.
async fn human_drag(
    view: &tauri::Webview,
    from: (i64, i64),
    to: (i64, i64),
    duration_ms: u64,
    limit: (i64, i64),
    seed: &mut u64,
    check: &impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    let max_x = (limit.0.max(1) - 1) as f64;
    let max_y = (limit.1.max(1) - 1) as f64;
    mouse(view, "mouseMoved", from, false).await?;
    tokio::time::sleep(Duration::from_millis(40 + (next_unit(seed) * 90.0) as u64)).await;
    check()?;
    mouse(view, "mousePressed", from, true).await?;
    tokio::time::sleep(Duration::from_millis(70 + (next_unit(seed) * 90.0) as u64)).await;
    let steps = (duration_ms / 22).clamp(16, 48) as i64;
    let base = duration_ms as f64 / steps as f64;
    let mut last = from;
    for i in 1..=steps {
        if i % 5 == 0 {
            check()?;
        }
        let t = i as f64 / steps as f64;
        let eased = t * t * (3.0 - 2.0 * t);
        let wobble = (next_unit(seed) - 0.5) * 1.8;
        let x = from.0 as f64 + (to.0 - from.0) as f64 * eased;
        let y = from.1 as f64 + (to.1 - from.1) as f64 * t + wobble;
        last = (
            (x.round() as i64).clamp(0, max_x as i64),
            (y.round() as i64).clamp(0, max_y as i64),
        );
        let wait = (base * (0.55 + next_unit(seed) * 0.9)) as u64;
        tokio::time::sleep(Duration::from_millis(wait.max(4))).await;
        mouse(view, "mouseMoved", last, true).await?;
    }
    let end = (
        to.0.clamp(0, max_x as i64),
        to.1.clamp(0, max_y as i64),
    );
    if last != end {
        tokio::time::sleep(Duration::from_millis(30 + (next_unit(seed) * 40.0) as u64)).await;
        mouse(view, "mouseMoved", end, true).await?;
    }
    tokio::time::sleep(Duration::from_millis(70 + (next_unit(seed) * 100.0) as u64)).await;
    check()?;
    mouse(view, "mouseReleased", end, false).await?;
    Ok(())
}

async fn wait_challenge_resolved(view: &tauri::Webview, id: &str, kind: &str) -> &'static str {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(3000);
    loop {
        tokio::time::sleep(Duration::from_millis(300)).await;
        if let Ok((state, _)) = guard(view, id).await {
            if kind == "unknown" {
                let login = state["sensitive"]["login"].as_bool() == Some(true);
                let secret = state["sensitive"]["secret"].as_bool() == Some(true);
                if state["challenge"]["present"].as_bool() != Some(true) && !login && !secret {
                    return "passed";
                }
                if state["sensitive"]["frame"].as_bool() != Some(true)
                    && state["sensitive"]["password"].as_bool() != Some(true)
                    && state["challenge"]["present"].as_bool() != Some(true)
                {
                    return "passed";
                }
            } else if state["challenge"]["present"].as_bool() != Some(true) {
                return "passed";
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return if kind == "unknown" { "pending" } else { "failed" };
        }
    }
}

pub(super) async fn run(
    app: &tauri::AppHandle,
    owner: &str,
    session: &str,
    args: &Value,
    before_download: impl FnOnce(&str) -> Result<(), String>,
    check: impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    let (view, id) = observation_identity(app, owner, session)?;
    let current = || -> Result<(), String> {
        check()?;
        if observation_identity(app, owner, session)?.1 != id {
            return Err("网页已变化，请重新观察。".into());
        }
        Ok(())
    };
    let (state, stamp) = guard(&view, &id).await?;
    let verifying_kind = verification_mode(&state);
    let verifying = verifying_kind.is_some();
    // On ordinary login pages (for example when a site defaults to SMS/QR
    // login) the model may inspect the page and click UI such as a login-method
    // tab or agreement checkbox. Typing secrets and key presses stay blocked.
    let login_assist = !verifying && state["sensitive"]["login"].as_bool() == Some(true);
    if state["blocked"] == true && !verifying && !login_assist {
        return Err("登录、验证或敏感表单需要人工处理，已暂停视觉操作。".into());
    }
    let relaxed = verifying || login_assist;
    let action = args["action"].as_str().ok_or("缺少网页操作")?;
    current()?;
    if matches!(action, "observe" | "screenshot") {
        let mut page = collect_page(&view).await?;
        if action == "screenshot" {
            let _ = evaluate_page(&view, include_str!("visual-grid-add.js").into()).await;
            let shot = capture_viewport_for_state(&view, &state).await;
            let _ = evaluate_page(&view, include_str!("visual-grid-remove.js").into()).await;
            page["image"] = json!({"mimeType":"image/jpeg","data":shot?});
        }
        if !relaxed && guard(&view, &id).await?.1 != stamp {
            return Err("布局已变化，请重新观察。".into());
        }
        current()?;
        page["id"] = json!(stamp);
        page["capturedAt"] = json!(std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis());
        page["challenge"] = match verifying_kind {
            Some(kind) => json!({"present":true,"kind":kind}),
            None if login_assist => json!({"present":false,"kind":null}),
            None => challenge_view(&state),
        };
        return Ok(page);
    }
    if !relaxed && args["snapshot"].as_str() != Some(stamp.as_str()) {
        return Err("快照已失效，请重新观察。".into());
    }
    if relaxed && !matches!(action, "move" | "click" | "drag" | "scroll") {
        return Err("登录或验证处理仅支持观察、截图、点击、拖动或滚动。".into());
    }
    let verification_action = action == "drag" || (action == "click" && verifying_kind == Some("click"));
    let mut seed = new_seed();
    match action {
        "move" | "click" | "drag" | "scroll" => {
            let pos = point(args, &state, "x", "y")?;
            let end = if action == "drag" {
                point(args, &state, "toX", "toY")?
            } else {
                pos
            };
            if action == "scroll" {
                let delta = args["deltaY"]
                    .as_i64()
                    .filter(|d| (-2000..=2000).contains(d))
                    .ok_or("滚动距离无效")?;
                page_protocol(
                    &view,
                    "Input.dispatchMouseEvent",
                    json!({"type":"mouseWheel","x":pos.0,"y":pos.1,"deltaX":0,"deltaY":delta}),
                )
                .await?;
            } else {
                mouse(&view, "mouseMoved", pos, false).await?;
                if action != "move" {
                    current()?;
                    if !relaxed && guard(&view, &id).await?.1 != stamp {
                        return Err("悬停后页面已变化，请重新观察。".into());
                    }
                    current()?;
                    if action == "drag" {
                        let duration = args["durationMs"]
                            .as_i64()
                            .map(|d| d.clamp(300, 2500) as u64)
                            .unwrap_or_else(|| {
                                if verifying {
                                    900 + (next_unit(&mut seed) * 400.0) as u64
                                } else {
                                    650 + (next_unit(&mut seed) * 250.0) as u64
                                }
                            });
                        if relaxed || args["durationMs"].is_number() {
                            let limit = (
                                state["width"].as_i64().unwrap_or(0),
                                state["height"].as_i64().unwrap_or(0),
                            );
                            human_drag(&view, pos, end, duration, limit, &mut seed, &current).await?;
                        } else {
                            mouse(&view, "mousePressed", pos, true).await?;
                            let mut last = pos;
                            let moved: Result<(), String> = async {
                                for i in 1..=12 {
                                    current()?;
                                    last = (
                                        pos.0 + (end.0 - pos.0) * i / 12,
                                        pos.1 + (end.1 - pos.1) * i / 12,
                                    );
                                    mouse(&view, "mouseMoved", last, true).await?;
                                }
                                Ok(())
                            }
                            .await;
                            let released = mouse(&view, "mouseReleased", last, false).await;
                            moved?;
                            released?;
                        }
                    } else {
                        if !relaxed { before_download(view.label())?; }
                        mouse(&view, "mousePressed", pos, true).await?;
                        if verifying {
                            tokio::time::sleep(Duration::from_millis(
                                45 + (next_unit(&mut seed) * 65.0) as u64,
                            ))
                            .await;
                        }
                        mouse(&view, "mouseReleased", pos, false).await?;
                    }
                }
            }
        }
        "type" => {
            if state["editable"] != true {
                return Err("请先聚焦普通文本框。".into());
            }
            let text = args["text"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 4000 && !s.chars().any(char::is_control))
                .ok_or("仅支持单行普通文本")?;
            page_protocol(&view, "Input.insertText", json!({"text":text})).await?;
        }
        "key" => {
            let key = args["key"].as_str().ok_or("缺少按键")?;
            let code = match key {
                "Enter" => 13,
                "Tab" => 9,
                "Escape" => 27,
                "ArrowUp" => 38,
                "ArrowDown" => 40,
                "ArrowLeft" => 37,
                "ArrowRight" => 39,
                "Backspace" if state["editable"] == true => 8,
                _ => return Err("按键不支持".into()),
            };
            if key == "Enter" { before_download(view.label())?; }
            for kind in ["keyDown", "keyUp"] {
                page_protocol(&view,"Input.dispatchKeyEvent",json!({"type":kind,"key":key,"code":key,"windowsVirtualKeyCode":code,"text":if key=="Enter" && kind=="keyDown"{"\r"}else{""}})).await?;
            }
        }
        _ => return Err("网页操作不支持".into()),
    }
    if verifying && verification_action {
        let kind = verifying_kind.unwrap_or("unknown");
        let status = wait_challenge_resolved(&view, &id, kind).await;
        return Ok(json!({"dispatched":true,"verification":{"kind":kind,"status":status}}));
    }
    Ok(json!({"dispatched":true}))
}
