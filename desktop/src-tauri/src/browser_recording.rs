use super::{
    destination, evaluate_page, observation_identity, page_protocol, set_manual_input,
    trusted_caller, validate_account_session, BrowserState,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    time::{Duration, Instant},
};
use tauri::{Manager, Url, Webview};
use webview2_com::{
    CoTaskMemPWSTR, DevToolsProtocolEventReceivedEventHandler, WebMessageReceivedEventHandler,
};
use windows::core::PWSTR;

#[path = "browser_recording_archive.rs"]
mod archive;

const DEMO_ORIGIN: &str = "http://127.0.0.1:8080";
const DEMO_PAGE: &str = "/automation-research-demo.html";
const DEMO_API: &str = "/api/automation/research-demo";
const REQUEST_EVENT: &str = "Network.requestWillBeSent";
const REQUEST_EXTRA_EVENT: &str = "Network.requestWillBeSentExtraInfo";
const RESPONSE_EVENT: &str = "Network.responseReceived";
const FINISHED_EVENT: &str = "Network.loadingFinished";
const FAILED_EVENT: &str = "Network.loadingFailed";
const URL_CHANGED_EVENT: &str = "Page.navigatedWithinDocument";
const LIMIT: usize = 40;
const RESPONSE_BYTES: usize = 256 * 1024;
const API_REPLAY_RESPONSE_BYTES: usize = 1024 * 1024;
const RECORDING_RESPONSE_BUDGET: usize = 1024 * 1024;
const FINISH_GRACE: Duration = Duration::from_millis(600);
const SESSION_LIMIT: Duration = Duration::from_secs(600);
const NEAR_ACTION: Duration = Duration::from_secs(4);
const EVENT_REORDER: Duration = Duration::from_millis(500);
const INPUT_HISTORY_LIMIT: usize = 24;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    kind: String,
    label: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    locator: Option<Value>,
    #[serde(skip)]
    value: Option<Value>,
    #[serde(skip)]
    at: Instant,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageStep {
    eureka_recording: String,
    kind: String,
    locator: Value,
    label: String,
    value: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplayPlan {
    start_url: String,
    steps: Vec<ReplayStep>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplayStep {
    kind: String,
    label: String,
    path: String,
    locator: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayInput {
    step: usize,
    value: Value,
}

#[derive(Clone)]
struct Request {
    id: String,
    at: Instant,
    kind: &'static str,
    origin: String,
    method: String,
    path: String,
    parameters: BTreeMap<String, Vec<String>>,
    body_parameters: BTreeMap<String, Vec<String>>,
    example: Value,
    status: Option<u64>,
    mime_type: Option<String>,
    finished: bool,
    failed: bool,
    redirected: bool,
    response_body: Option<Value>,
    response_issue: Option<&'static str>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Recording,
    Finishing,
    Complete,
    Replaying,
    Interrupted,
}

pub(super) struct Recording {
    id: String,
    label: String,
    origin: String,
    start_url: Url,
    started: Instant,
    api: bool,
    phase: Phase,
    steps: Vec<Step>,
    input_history: BTreeMap<usize, VecDeque<(Instant, Value)>>,
    requests: Vec<Request>,
    pending_headers: BTreeMap<String, Value>,
    main_frame: Option<String>,
    finish_time: Option<Instant>,
    network_truncated: bool,
    truncated: bool,
    archive: Option<archive::Capture>,
}

fn script(recording: Option<&Recording>) -> String {
    let config = recording
        .map(|r| json!({ "id": r.id, "origin": r.origin, "api": r.api }))
        .unwrap_or(Value::Null);
    format!("{}({config})", include_str!("browser-recording.js"))
}

pub(super) fn interrupt(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<BrowserState>();
    let mut slot = state.recording.lock().unwrap();
    if let Some(r) = slot.as_mut().filter(|r| {
        r.label == label
            && matches!(
                r.phase,
                Phase::Recording | Phase::Finishing | Phase::Replaying
            )
    }) {
        r.phase = Phase::Interrupted;
        if let Some(archive) = r.archive.as_mut() { archive.seal(true); }
        drop(slot);
        if let Some(view) = app.get_webview(label) {
            let _ = view.eval(script(None));
        }
    }
}

pub(super) fn discard(app: &tauri::AppHandle, label: &str) {
    interrupt(app, label);
    let state = app.state::<BrowserState>();
    let mut slot = state.recording.lock().unwrap();
    if slot.as_ref().is_some_and(|r| r.label == label) {
        slot.take();
    }
}

pub(super) fn document_ready(view: &Webview, url: &Url) {
    let state = view.app_handle().state::<BrowserState>();
    let slot = state.recording.lock().unwrap();
    let Some(r) = slot
        .as_ref()
        .filter(|r| r.label == view.label() && r.phase == Phase::Recording)
    else {
        return;
    };
    if url.origin().ascii_serialization() != r.origin {
        if r.archive.is_some() { return; }
        drop(slot);
        interrupt(view.app_handle(), view.label());
    } else {
        let install = script(Some(r));
        drop(slot);
        let _ = view.eval(install);
    }
}

fn push_step(r: &mut Recording, step: Step) {
    if r.archive.is_some() || r.steps.len() < LIMIT {
        r.steps.push(step);
        persist_archive_steps(r);
    } else {
        r.truncated = true;
    }
}

fn persist_archive_steps(r: &mut Recording) {
    if let Some(capture) = r.archive.as_mut() {
        let steps = r.steps.iter().map(|step| {
            let mut value = json!(step);
            value["offsetMs"] = json!(step.at.saturating_duration_since(r.started).as_millis());
            if let Some(sample) = &step.value {
                if !sample.as_str().is_some_and(secret_text) { value["sample"] = sample.clone(); }
            }
            value
        }).collect::<Vec<_>>();
        capture.steps(json!(steps));
    }
}

fn push_page_step(r: &mut Recording, step: Step) {
    if r.api && step.kind == "fill" && !r.steps.is_empty() {
        let index = r.steps.len() - 1;
        let previous = &mut r.steps[index];
        if previous.kind == "fill" && previous.path == step.path && previous.locator == step.locator
        {
            if previous.value == step.value {
                return;
            }
            if let Some(value) = previous.value.take() {
                let history = r.input_history.entry(index).or_default();
                if history.len() >= INPUT_HISTORY_LIMIT {
                    history.pop_front();
                }
                history.push_back((previous.at, value));
            }
            *previous = step;
            persist_archive_steps(r);
            return;
        }
    }
    push_step(r, step);
}

pub(super) fn manual_navigation(view: &Webview, target: &Url) {
    let state = view.app_handle().state::<BrowserState>();
    let mut slot = state.recording.lock().unwrap();
    let Some(r) = slot
        .as_mut()
        .filter(|r| r.label == view.label() && r.phase == Phase::Recording)
    else {
        return;
    };
    if target.origin().ascii_serialization() != r.origin
        || target.query().is_some()
        || target.fragment().is_some()
        || !recordable_path(target)
    {
        if r.archive.is_some() { return; }
        drop(slot);
        interrupt(view.app_handle(), view.label());
        return;
    }
    push_step(
        r,
        Step {
            kind: "navigate".into(),
            label: target.path().into(),
            path: target.path().into(),
            locator: None,
            value: None,
            at: Instant::now(),
        },
    );
}

fn text_within(value: &str, max: usize) -> bool {
    value.len() <= max && !value.chars().any(char::is_control)
}

fn recordable_path(url: &Url) -> bool {
    text_within(url.path(), 1000) && !url.path().starts_with("//")
}

fn secret_name(value: &str) -> bool {
    let name = value.to_ascii_lowercase();
    let signature = name
        .split(['.', '[', ']', '-', '_'])
        .any(|part| part == "sign");
    signature
        || [
            "password",
            "passwd",
            "captcha",
            "token",
            "cookie",
            "secret",
            "authorization",
            "credential",
            "sessionid",
            "session_id",
            "csrf",
            "api_key",
            "apikey",
            "appkey",
            "_m_h5_tk",
            "signature",
            "密码",
            "验证码",
        ]
        .iter()
        .any(|part| name.contains(part))
}

fn secret_text(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("bearer ")
        || value.starts_with("eyJ")
        || lower.split(['?', '&']).any(|pair| {
            pair.split_once('=')
                .is_some_and(|(key, _)| secret_name(key))
        })
}

fn locator_valid(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    obj.iter().all(|(key, value)| {
        matches!(key.as_str(), "css" | "testId" | "label" | "role" | "name")
            && value.as_str().is_some_and(|text| {
                !text.is_empty() && text_within(text, 400) && !secret_name(text)
            })
    }) && (obj.len() == 1
        && ["css", "testId", "label"]
            .iter()
            .any(|key| obj.contains_key(*key))
        || obj.len() == 2 && obj.contains_key("role") && obj.contains_key("name"))
}

fn record_page_step(app: &tauri::AppHandle, label: &str, source: &str, raw: &str) {
    if raw.len() > 3000 {
        return;
    }
    let Ok(source) = destination(source) else {
        return;
    };
    let Ok(step) = serde_json::from_str::<PageStep>(raw) else {
        return;
    };
    let valid_value = match step.kind.as_str() {
        "fill" | "select" => step
            .value
            .as_ref()
            .and_then(Value::as_str)
            .is_some_and(|v| text_within(v, 1024)),
        "check" => step.value.as_ref().is_some_and(Value::is_boolean),
        "click" | "enter" => step.value.is_none(),
        _ => false,
    };
    if !valid_value
        || !locator_valid(&step.locator)
        || !text_within(&step.label, 400)
        || secret_name(&step.label)
    {
        return;
    }
    let state = app.state::<BrowserState>();
    let mut slot = state.recording.lock().unwrap();
    let Some(r) = slot.as_mut().filter(|r| {
        r.id == step.eureka_recording
            && r.label == label
            && r.phase == Phase::Recording
            && (r.archive.is_some() || r.started.elapsed() < SESSION_LIMIT)
    }) else {
        return;
    };
    if source.origin().ascii_serialization() != r.origin || !recordable_path(&source) {
        return;
    }
    push_page_step(
        r,
        Step {
            kind: step.kind,
            label: step.label,
            path: source.path().into(),
            locator: Some(step.locator),
            value: step.value,
            at: Instant::now(),
        },
    );
}

fn add_parameter(parameters: &mut BTreeMap<String, Vec<String>>, key: &str, value: Option<&str>) {
    if key.is_empty()
        || !text_within(key, 80)
        || secret_name(key)
        || parameters.len() >= 32 && !parameters.contains_key(key)
    {
        return;
    }
    let values = parameters.entry(key.to_owned()).or_default();
    if let Some(value) = value.filter(|value| text_within(value, 256) && values.len() < 8) {
        values.push(value.to_owned());
    }
}

fn embedded_json(value: &str) -> Option<Value> {
    parse_embedded_json(value, 4096)
}

fn parse_embedded_json(value: &str, max_bytes: usize) -> Option<Value> {
    let value = value.trim();
    if value.len() > max_bytes || !value.starts_with(['{', '[']) {
        return None;
    }
    serde_json::from_str(value).ok()
}

fn json_parameters(
    parameters: &mut BTreeMap<String, Vec<String>>,
    key: &str,
    value: &Value,
    depth: u8,
) {
    if depth > 5 || !text_within(key, 80) || secret_name(key) {
        return;
    }
    match value {
        Value::Object(fields) => {
            for (field, value) in fields.iter().take(16) {
                if !secret_name(field) {
                    let field = if key.is_empty() {
                        field.clone()
                    } else {
                        format!("{key}.{field}")
                    };
                    json_parameters(parameters, &field, value, depth + 1);
                }
            }
        }
        Value::Array(items) => {
            for (index, value) in items.iter().take(8).enumerate() {
                json_parameters(parameters, &format!("{key}[{index}]"), value, depth + 1);
            }
        }
        Value::String(value) => {
            if let Some(nested) = embedded_json(value) {
                json_parameters(parameters, key, &nested, depth + 1);
            } else {
                add_parameter(parameters, key, Some(value));
            }
        }
        Value::Bool(_) | Value::Number(_) => {
            add_parameter(parameters, key, Some(&value.to_string()))
        }
        Value::Null => add_parameter(parameters, key, None),
    }
}

fn url_parameters(url: &Url) -> BTreeMap<String, Vec<String>> {
    let mut parameters = BTreeMap::new();
    for (key, value) in url.query_pairs().take(32) {
        if let Some(nested) = embedded_json(&value) {
            json_parameters(&mut parameters, &key, &nested, 0);
        } else {
            add_parameter(&mut parameters, &key, Some(&value));
        }
    }
    parameters
}

fn body_parameters(raw: &str) -> BTreeMap<String, Vec<String>> {
    let mut parameters = BTreeMap::new();
    if raw.len() > 4096 {
        return parameters;
    }
    if let Some(value) = embedded_json(raw) {
        json_parameters(&mut parameters, "", &value, 0);
    } else if raw.contains('=') && !raw.chars().any(char::is_control) {
        let mut url = Url::parse("http://localhost/").expect("static URL");
        url.set_query(Some(raw));
        parameters = url_parameters(&url);
    }
    parameters
}

fn is_mtop(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some_and(|host| {
            [".taobao.com", ".tmall.com"]
                .iter()
                .any(|suffix| host.ends_with(suffix))
        })
        && url.path().starts_with("/h5/mtop.")
}

fn example_pairs(url: &Url, signed: bool) -> (Vec<(String, String)>, bool) {
    let mut incomplete = false;
    let pairs = url
        .query_pairs()
        .take(33)
        .enumerate()
        .filter_map(|(index, (key, value))| {
            if signed && matches!(key.as_ref(), "t" | "sign" | "appKey") {
                return None;
            }
            if index >= 32
                || secret_name(&key)
                || matches!(
                    key.to_ascii_lowercase().as_str(),
                    "_m_h5_tk" | "_m_h5_tk_enc"
                )
            {
                incomplete = true;
                return None;
            }
            if !text_within(&key, 80) || !text_within(&value, 4096) {
                incomplete = true;
                return None;
            }
            if let Some(mut data) = embedded_json(&value) {
                let changed = redact_json(&mut data, 0, 4096, false);
                incomplete |= changed;
                return Some((
                    key.into_owned(),
                    if changed {
                        data.to_string()
                    } else {
                        value.into_owned()
                    },
                ));
            }
            if secret_text(&value) {
                incomplete = true;
                return None;
            }
            Some((key.into_owned(), value.into_owned()))
        })
        .collect();
    (pairs, incomplete)
}

fn observed_headers(raw: &Value) -> Value {
    let mut headers = BTreeMap::new();
    if let Some(fields) = raw.as_object() {
        for (name, value) in fields.iter().take(64) {
            let name = name.to_ascii_lowercase();
            if name.is_empty()
                || name.len() > 80
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            {
                continue;
            }
            let business = [
                "business", "query", "tenant", "shop", "store", "region", "locale", "site",
            ]
            .iter()
            .any(|prefix| {
                name.strip_prefix("x-")
                    .and_then(|key| key.strip_prefix(prefix))
                    .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with('-'))
            });
            let public = matches!(
                name.as_str(),
                "accept"
                    | "content-type"
                    | "referer"
                    | "x-requested-with"
                    | "user-agent"
                    | "origin"
            ) || business;
            let safe = value.as_str().filter(|v| {
                public
                    && !secret_name(&name)
                    && !name.contains("xsrf")
                    && !name.ends_with("-key")
                    && text_within(v, 1024)
                    && !secret_text(v)
            });
            headers.insert(name, safe);
        }
    }
    Value::Array(
        headers
            .into_iter()
            .map(|(name, value)| json!([name, value]))
            .collect(),
    )
}

fn merge_observed_headers(example: &mut Value, headers: Value) {
    if example.is_null() || !headers.is_array() {
        return;
    }
    let mut merged = BTreeMap::new();
    for pair in example["headers"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(headers.as_array().into_iter().flatten())
    {
        if let Some(name) = pair[0].as_str() {
            merged.insert(name, &pair[1]);
        }
    }
    let result: Vec<_> = merged
        .into_iter()
        .take(64)
        .map(|(name, value)| json!([name, value]))
        .collect();
    example["headers"] = json!(result);
}

fn request_example(url: &Url, raw: &Value) -> Value {
    let signed = is_mtop(url) && url.query_pairs().any(|(key, _)| key == "sign");
    let public_app_key = signed
        .then(|| {
            url.query_pairs()
                .find(|(key, value)| {
                    key == "appKey"
                        && !value.is_empty()
                        && value.len() <= 30
                        && value.bytes().all(|byte| byte.is_ascii_digit())
                })
                .map(|(_, value)| value.into_owned())
        })
        .flatten();
    let (query, mut incomplete) = example_pairs(url, signed);
    let body = match raw["postData"].as_str() {
        Some(text) if text.len() <= 4096 => {
            if let Some(mut data) = embedded_json(text) {
                incomplete |= redact_json(&mut data, 0, 4096, false);
                json!({"kind":"json", "value":data})
            } else if text.contains('=') && !text.chars().any(char::is_control) {
                let mut form = Url::parse("http://localhost/").expect("static URL");
                form.set_query(Some(text));
                let (fields, redacted) = example_pairs(&form, signed);
                incomplete |= redacted;
                json!({"kind":"form", "fields":fields})
            } else {
                incomplete = true;
                json!({"kind":"unavailable"})
            }
        }
        None if raw["hasPostData"] != true => json!({"kind":"none"}),
        _ => {
            incomplete = true;
            json!({"kind":"unavailable"})
        }
    };
    let runtime_fields = if signed { &["t", "sign"][..] } else { &[][..] };
    json!({"query":query, "body":body, "headers": observed_headers(&raw["headers"]), "incomplete":incomplete || signed && public_app_key.is_none(), "runtimeFields":runtime_fields,
        "signature": public_app_key.map(|app_key| json!({"kind":"taobao-mtop", "appKey":app_key}))})
}

fn record_network(app: &tauri::AppHandle, label: &str, event: &str, raw: &str) {
    if raw.len() > (archive::BODY_LIMIT * 6 + 64_000) {
        return;
    }
    let Ok(data) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let state = app.state::<BrowserState>();
    let mut slot = state.recording.lock().unwrap();
    let Some(r) = slot.as_mut().filter(|r| {
        r.label == label
            && r.api
            && matches!(
                r.phase,
                Phase::Recording | Phase::Finishing | Phase::Replaying
            )
            && (r.archive.is_some() || r.started.elapsed() < SESSION_LIMIT)
    }) else {
        return;
    };
    if let Some(archive) = r.archive.as_mut() {
        let work = archive.event(event, &data, r.started.elapsed().as_millis(), r.phase == Phase::Finishing);
        let id = r.id.clone();
        drop(slot);
        if let Some(work) = work { collect_archive_body(app, label, id, work); }
    } else if raw.len() <= 64_000 {
        apply_network_event(r, event, &data, Instant::now());
    }
}

fn collect_archive_body(app: &tauri::AppHandle, label: &str, id: String, work: archive::BodyWork) {
    let Some(view) = app.get_webview(label) else { return; };
    tauri::async_runtime::spawn(async move {
        let (method, request, content_type) = match &work {
            archive::BodyWork::Request { request, content_type, .. } => ("Network.getRequestPostData", request, content_type),
            archive::BodyWork::Response { request, content_type, .. } => ("Network.getResponseBody", request, content_type),
        };
        let body = match page_protocol(&view, method, json!({"requestId":request})).await {
            Ok(value) => {
                let key = if method == "Network.getResponseBody" { "body" } else { "postData" };
                let bytes = value[key].as_str().ok_or("浏览器未提供正文").and_then(|text| {
                    if value["base64Encoded"] == true {
                        base64::engine::general_purpose::STANDARD.decode(text).map_err(|_| "正文解码失败")
                    } else { Ok(text.as_bytes().to_vec()) }
                });
                bytes.and_then(|bytes| archive::body_value(bytes, content_type))
            }
            Err(error) if error == "浏览器协议回执过大" => Err("正文超过浏览器读取上限"),
            Err(_) => Err("浏览器未保留可读取的正文"),
        };
        let state = view.app_handle().state::<BrowserState>();
        let mut slot = state.recording.lock().unwrap();
        if let Some(r) = slot.as_mut().filter(|r| r.id == id && matches!(r.phase, Phase::Recording | Phase::Finishing | Phase::Replaying)) {
            if let Some(capture) = r.archive.as_mut() { capture.complete_body(&work, body, true); }
        }
    });
}

fn apply_network_event(r: &mut Recording, event: &str, data: &Value, at: Instant) {
    let id = data["requestId"].as_str().unwrap_or_default();
    if event == REQUEST_EXTRA_EVENT {
        if id.is_empty() || id.len() > 128 {
            return;
        }
        let headers = observed_headers(&data["headers"]);
        if let Some(request) = r.requests.iter_mut().find(|request| request.id == id) {
            if !request.redirected {
                merge_observed_headers(&mut request.example, headers);
            }
        } else if r.pending_headers.len() < LIMIT {
            r.pending_headers.insert(id.into(), headers);
        }
        return;
    }
    if event != REQUEST_EVENT && event != URL_CHANGED_EVENT {
        if let Some(request) = r.requests.iter_mut().find(|request| request.id == id) {
            if request.redirected || id.is_empty() {
                return;
            }
            match event {
                RESPONSE_EVENT => {
                    request.status = http_status(&data["response"]["status"]);
                    request.mime_type = data
                        .pointer("/response/mimeType")
                        .and_then(Value::as_str)
                        .map(|mime| {
                            mime.split(';')
                                .next()
                                .unwrap_or(mime)
                                .trim()
                                .to_ascii_lowercase()
                        })
                        .filter(|mime| !mime.is_empty());
                }
                FINISHED_EVENT => request.finished = true,
                FAILED_EVENT => {
                    request.finished = true;
                    request.failed = true;
                }
                _ => {}
            }
        }
        return;
    }
    // A redirect reuses the same CDP ID. Its destination cannot prove the original request.
    if event == REQUEST_EVENT && data.get("redirectResponse").is_some() {
        if let Some(request) = r.requests.iter_mut().find(|request| request.id == id) {
            if !request.redirected {
                request.status = http_status(&data["redirectResponse"]["status"]);
                request.redirected = true;
                request.finished = true;
            }
        }
        return;
    }
    if r.phase == Phase::Finishing && r.finish_time.is_none_or(|end| at >= end + FINISH_GRACE) {
        return;
    }
    let top_frame = r
        .main_frame
        .as_deref()
        .is_some_and(|frame| data["frameId"].as_str() == Some(frame));
    let request = &data["request"];
    let (kind, raw_url, method) = if event == URL_CHANGED_EVENT && top_frame {
        ("url-change", &data["url"], "")
    } else {
        if id.is_empty() {
            return;
        }
        let kind = match data["type"].as_str() {
            Some("Fetch") => "fetch",
            Some("XHR") => "xhr",
            Some("Document") if top_frame => "document",
            _ => return,
        };
        let Some(method) = request["method"].as_str().filter(|method| {
            matches!(
                *method,
                "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
            )
        }) else {
            return;
        };
        (kind, &request["url"], method)
    };
    let Some(url) = raw_url.as_str().and_then(|url| destination(url).ok()) else {
        return;
    };
    if !recordable_path(&url) {
        return;
    }
    if r.requests.len() >= LIMIT {
        r.network_truncated = true;
        return;
    }
    let mut example = if matches!(kind, "fetch" | "xhr") {
        request_example(&url, request)
    } else {
        Value::Null
    };
    if let Some(headers) = r.pending_headers.remove(id) {
        merge_observed_headers(&mut example, headers);
    }
    r.requests.push(Request {
        id: id.into(),
        at,
        kind,
        origin: url.origin().ascii_serialization(),
        method: method.into(),
        path: url.path().into(),
        parameters: url_parameters(&url),
        body_parameters: request["postData"]
            .as_str()
            .map(body_parameters)
            .unwrap_or_default(),
        example,
        status: None,
        mime_type: None,
        finished: false,
        failed: false,
        redirected: false,
        response_body: None,
        response_issue: None,
    });
}

async fn install_hooks(view: &Webview) -> Result<(), String> {
    let app = view.app_handle().clone();
    let label = view.label().to_owned();
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| unsafe {
        let result = (|| -> windows::core::Result<()> {
            let core = platform.controller().CoreWebView2()?;
            let mut listeners = Vec::new();
            for event in [
                REQUEST_EVENT,
                REQUEST_EXTRA_EVENT,
                archive::RESPONSE_EXTRA,
                RESPONSE_EVENT,
                FINISHED_EVENT,
                FAILED_EVENT,
                URL_CHANGED_EVENT,
            ] {
                let app = app.clone();
                let label = label.clone();
                let handler =
                    DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            let mut raw = PWSTR::null();
                            let result = args.ParameterObjectAsJson(&mut raw);
                            let raw = CoTaskMemPWSTR::from(raw);
                            if result.is_ok() {
                                record_network(&app, &label, event, &raw.to_string());
                            }
                        }
                        Ok(())
                    }));
                let registration = (|| -> windows::core::Result<_> {
                    let name = windows::core::HSTRING::from(event);
                    let receiver = core.GetDevToolsProtocolEventReceiver(&name)?;
                    let mut token = 0;
                    receiver.add_DevToolsProtocolEventReceived(&handler, &mut token)?;
                    Ok((receiver, token))
                })();
                match registration {
                    Ok(listener) => listeners.push(listener),
                    Err(error) => {
                        for (receiver, token) in listeners {
                            let _ = receiver.remove_DevToolsProtocolEventReceived(token);
                        }
                        return Err(error);
                    }
                }
            }
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut raw = PWSTR::null();
                    let result = args.TryGetWebMessageAsString(&mut raw);
                    let raw = CoTaskMemPWSTR::from(raw);
                    if result.is_ok() {
                        let mut source = PWSTR::null();
                        let result = args.Source(&mut source);
                        let source = CoTaskMemPWSTR::from(source);
                        if result.is_ok() {
                            record_page_step(&app, &label, &source.to_string(), &raw.to_string());
                        }
                    }
                }
                Ok(())
            }));
            if let Err(error) = core.add_WebMessageReceived(&handler, &mut 0) {
                for (receiver, token) in listeners {
                    let _ = receiver.remove_DevToolsProtocolEventReceived(token);
                }
                return Err(error);
            }
            Ok(())
        })();
        let _ = tx.send(result.is_ok());
    })
    .map_err(|_| "无法连接网页录制器")?;
    if tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(5)))
        .await
        .ok()
        .and_then(Result::ok)
        == Some(true)
    {
        Ok(())
    } else {
        Err("无法订阅 WebView2 录制事件".into())
    }
}

struct RequestMatch<'a> {
    request: &'a Request,
    trigger: Option<(usize, Instant)>,
    reason: &'static str,
    parameters: Vec<ParameterMatch<'a>>,
}

#[derive(Clone, Copy)]
struct ActiveInput<'a> {
    index: usize,
    step: &'a Step,
    at: Instant,
    value: &'a str,
}

impl ActiveInput<'_> {
    fn final_value(self) -> bool {
        self.step.value.as_ref().and_then(input_value) == Some(self.value)
    }
}

struct ParameterMatch<'a> {
    location: &'static str,
    name: &'a str,
    values: &'a [String],
    input: Option<ActiveInput<'a>>,
}

fn input_value(value: &Value) -> Option<&str> {
    match value {
        Value::String(text) => Some(text.trim()),
        Value::Bool(true) => Some("true"),
        Value::Bool(false) => Some("false"),
        _ => None,
    }
}

fn distinctive_value(value: &str) -> bool {
    let length = value.chars().count();
    if value.bytes().all(|byte| byte.is_ascii_digit()) {
        return length >= 4;
    }
    !["true", "false", "null", "undefined", "on", "off", "all"]
        .iter()
        .any(|word| value.eq_ignore_ascii_case(word))
        && (length >= 3
            || length >= 2 && value.chars().any(|ch| !ch.is_ascii() && ch.is_alphabetic()))
        && value.chars().any(char::is_alphanumeric)
}

fn first_input_at(r: &Recording, index: usize) -> Instant {
    r.input_history
        .get(&index)
        .and_then(VecDeque::front)
        .map_or(r.steps[index].at, |(at, _)| *at)
}

fn active_inputs(r: &Recording, at: Instant, start: usize, end: usize) -> Vec<ActiveInput<'_>> {
    let mut inputs: Vec<ActiveInput<'_>> = Vec::new();
    for index in start..=end {
        let step = &r.steps[index];
        let Some(current) = step.value.as_ref() else {
            continue;
        };
        let Some((observed_at, value)) = (if step.at <= at {
            Some((step.at, current))
        } else {
            r.input_history
                .get(&index)
                .and_then(|history| history.iter().rev().find(|(time, _)| *time <= at))
                .map(|(time, value)| (*time, value))
                .or_else(|| {
                    (step.at.saturating_duration_since(at) <= EVENT_REORDER)
                        .then_some((step.at, current))
                })
        }) else {
            continue;
        };
        let Some(value) = input_value(value) else {
            continue;
        };
        let newer = ActiveInput {
            index,
            step,
            at: observed_at,
            value,
        };
        if let Some(existing) = inputs
            .iter_mut()
            .find(|input| step.locator.is_some() && input.step.locator == step.locator)
        {
            if existing.at <= at && newer.at > at {
                continue;
            }
            *existing = newer;
        } else {
            inputs.push(newer);
        }
    }
    inputs
}

fn match_parameters<'a>(
    request: &'a Request,
    inputs: &[ActiveInput<'a>],
) -> Vec<ParameterMatch<'a>> {
    request
        .parameters
        .iter()
        .map(|(key, values)| ("query", key, values))
        .chain(
            request
                .body_parameters
                .iter()
                .map(|(key, values)| ("body", key, values)),
        )
        .filter(|(location, key, _)| {
            !(*location == "query"
                && key.as_str() == "t"
                && request.example["runtimeFields"]
                    .as_array()
                    .is_some_and(|fields| !fields.is_empty()))
        })
        .take(48)
        .map(|(location, name, values)| {
            let input = inputs
                .iter()
                .copied()
                .filter(|input| {
                    !input.value.is_empty()
                        && values
                            .iter()
                            .any(|value| value == input.value && !secret_text(value))
                })
                .max_by_key(|input| {
                    (
                        input.final_value(),
                        input.at <= request.at,
                        input.at,
                        input.index,
                    )
                });
            ParameterMatch {
                location,
                name,
                values,
                input,
            }
        })
        .collect()
}

fn time_difference(request: Instant, action: Instant) -> i64 {
    request.saturating_duration_since(action).as_millis() as i64
        - action.saturating_duration_since(request).as_millis() as i64
}

fn match_requests(r: &Recording) -> Vec<RequestMatch<'_>> {
    r.requests
        .iter()
        .map(|request| {
            let nearest = r.steps.iter().enumerate().min_by_key(|(index, step)| {
                (
                    time_difference(request.at, step.at).abs(),
                    usize::MAX - index,
                )
            });
            let mut matched = RequestMatch {
                request,
                trigger: nearest.map(|(index, step)| (index, step.at)),
                reason: "",
                parameters: Vec::new(),
            };
            matched.reason = match request.kind {
                "document" | "url-change" => request.kind,
                _ if request.redirected => "redirected",
                _ if request.method == "OPTIONS" => "preflight",
                _ if r.steps.is_empty() => "no-action",
                _ => "outside-action",
            };
            if matched.reason != "outside-action" {
                return matched;
            }

            // The latest page segment supplies the inputs. A short overlap only
            // compensates for ordering differences between the two event streams.
            let Some(end) = (0..r.steps.len())
                .rfind(|&index| first_input_at(r, index) <= request.at)
                .or_else(|| {
                    (0..r.steps.len()).find(|&index| {
                        first_input_at(r, index).saturating_duration_since(request.at)
                            <= EVENT_REORDER
                    })
                })
            else {
                return matched;
            };
            let path = &r.steps[end].path;
            let start = (0..=end)
                .rev()
                .find_map(|index| {
                    let step = &r.steps[index];
                    if &step.path != path {
                        Some(index + 1)
                    } else if step.kind == "navigate" {
                        Some(index)
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let end = (end + 1..r.steps.len())
                .take_while(|&index| {
                    let step = &r.steps[index];
                    &step.path == path
                        && step.kind != "navigate"
                        && first_input_at(r, index).saturating_duration_since(request.at)
                            <= EVENT_REORDER
                })
                .last()
                .unwrap_or(end);
            let inputs = active_inputs(r, request.at, start, end);
            matched.parameters = match_parameters(request, &inputs);
            let evidence: Vec<_> = matched
                .parameters
                .iter()
                .filter_map(|parameter| parameter.input)
                .collect();
            let latest = evidence
                .iter()
                .copied()
                .filter(|input| input.final_value())
                .max_by_key(|input| (input.at, input.index));
            if let Some(input) = latest {
                let submit = (input.index + 1..=end)
                    .filter_map(|index| {
                        let step = &r.steps[index];
                        (matches!(step.kind.as_str(), "click" | "enter")
                            && step.at >= input.at
                            && request.at.saturating_duration_since(step.at) <= NEAR_ACTION)
                            .then_some((index, step.at))
                    })
                    .min_by_key(|(index, at)| {
                        (time_difference(request.at, *at).abs(), usize::MAX - index)
                    });
                let final_inputs: BTreeSet<_> = evidence
                    .iter()
                    .filter(|input| input.final_value())
                    .map(|input| input.value)
                    .collect();
                let confirmed = final_inputs.iter().any(|value| distinctive_value(value))
                    || submit.is_some() && final_inputs.len() > 1;
                matched.trigger = submit.or(Some((input.index, input.at)));
                matched.reason = if confirmed { "matched" } else { "common-input" };
            } else if let Some(input) = evidence.iter().max_by_key(|input| (input.at, input.index))
            {
                matched.trigger = Some((input.index, input.at));
                matched.reason = "input-changed";
            } else if nearest.is_some_and(|(_, step)| {
                request.at.saturating_duration_since(step.at) <= NEAR_ACTION
                    && step.at.saturating_duration_since(request.at) <= EVENT_REORDER
            }) {
                matched.reason = "input-not-matched";
            }
            matched
        })
        .collect()
}

async fn ensure_hooks(view: &Webview) -> Result<(), String> {
    let state = view.app_handle().state::<BrowserState>();
    if state
        .session
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|session| session.label == view.label() && session.recording_hooks)
    {
        return Ok(());
    }
    install_hooks(view).await?;
    let mut slot = state.session.lock().unwrap();
    let session = slot
        .as_mut()
        .filter(|session| session.label == view.label())
        .ok_or("录制网页已关闭")?;
    session.recording_hooks = true;
    Ok(())
}

async fn enable_recording_network(view: &Webview) -> Result<Option<String>, String> {
    page_protocol(
        view,
        "Network.enable",
        json!({
            "maxPostDataSize": 4096,
            "maxResourceBufferSize": RESPONSE_BYTES,
            "maxTotalBufferSize": 8 * 1024 * 1024,
        }),
    )
    .await?;
    let _ = page_protocol(view, "Page.enable", json!({})).await;
    Ok(page_protocol(view, "Page.getFrameTree", json!({}))
        .await
        .ok()
        .and_then(|tree| {
            tree.pointer("/frameTree/frame/id")
                .and_then(Value::as_str)
                .map(str::to_owned)
        }))
}

fn request_rows(matches: &[RequestMatch<'_>]) -> Vec<Value> {
    let mut request_budget: usize = 192 * 1024;
    let mut response_budget = RECORDING_RESPONSE_BUDGET;
    matches.iter().filter_map(|item| {
        let (index, at) = item.trigger.filter(|_| item.reason == "matched")?;
        let request = item.request;
        let parameters: Vec<_> = item.parameters.iter().map(|parameter| {
            let values: Vec<_> = parameter.values.iter().filter(|value| !secret_text(value)).collect();
            let input = parameter.input.filter(|input| input.final_value());
            json!({"location": parameter.location, "name": parameter.name, "values": values,
                "source": input.map(|input| &input.step.label), "inputStep": input.map(|input| input.index + 1)})
        }).collect();
        let mut row = json!({"step": index + 1, "method": request.method, "origin": request.origin, "path": request.path,
            "parameters": parameters, "example":request.example, "status": request.status,
            "association": {"offsetMs": time_difference(request.at, at), "evidence": match_evidence(item)},
            "response": {"status": request.status, "body": null, "captured": false, "issue": request.response_issue}});
        request_budget = request_budget.checked_sub(row.to_string().len())?;
        if let Some(body) = &request.response_body {
            if let Some(remaining) = response_budget.checked_sub(body.to_string().len()) {
                response_budget = remaining;
                row["response"]["body"] = body.clone();
                row["response"]["captured"] = Value::Bool(true);
            } else {
                row["response"]["issue"] = json!("响应正文超过本轮录制的保存总量上限");
            }
        }
        Some(row)
    }).collect()
}

fn match_evidence(item: &RequestMatch<'_>) -> Vec<Value> {
    item.parameters.iter().filter_map(|parameter| {
        let input = parameter.input?;
        Some(json!({"location": parameter.location, "name": parameter.name, "inputStep": input.index + 1,
            "offsetMs": time_difference(item.request.at, input.at), "finalValue": input.final_value()}))
    }).take(12).collect()
}

fn network_report(r: &Recording, matches: &[RequestMatch<'_>], rows: usize) -> Value {
    let mut budget: usize = 128 * 1024;
    let candidates = matches.iter().filter(|item| item.reason != "matched").map(|item| {
        let request = item.request;
        let offset = item.trigger.map(|(_, at)| time_difference(request.at, at));
        json!({"kind": request.kind, "origin": request.origin, "path": request.path,
            "method": (!request.method.is_empty()).then_some(&request.method), "status": request.status,
            "step": item.trigger.map(|(index, _)| index + 1), "offsetMs": offset, "reason": item.reason,
            "evidence": match_evidence(item),
            "queryFields": request.parameters.keys().take(24).collect::<Vec<_>>(),
            "bodyFields": request.body_parameters.keys().take(24).collect::<Vec<_>>()})
    }).filter(|row| {
        let Some(remaining) = budget.checked_sub(row.to_string().len()) else { return false; };
        budget = remaining;
        true
    }).collect::<Vec<_>>();
    json!({"observed": r.requests.len(), "truncated": r.network_truncated || candidates.len() + rows < matches.len(), "candidates": candidates})
}

fn http_status(value: &Value) -> Option<u64> {
    let status = value.as_f64()?;
    ((100.0..=599.0).contains(&status) && status.fract() == 0.0).then_some(status as u64)
}

fn redact_response(value: &mut Value, depth: usize) {
    redact_json(value, depth, RESPONSE_BYTES, true);
}

fn response_embedded_json(text: &str, max_bytes: usize) -> Option<Value> {
    if let Some(parsed) = parse_embedded_json(text, max_bytes) {
        return Some(parsed);
    }
    let text = text.trim();
    if text.len() <= max_bytes && text.starts_with('"') {
        let decoded: String = serde_json::from_str(text).ok()?;
        if decoded.trim_start().starts_with(['{', '[', '"']) {
            return Some(Value::String(decoded));
        }
    }
    None
}

fn redact_json(value: &mut Value, depth: usize, max_text: usize, decode_nested: bool) -> bool {
    if depth > if decode_nested { 24 } else { 8 } {
        *value = json!("[已截断]");
        return true;
    }
    match value {
        Value::Object(fields) => {
            let before = fields.len();
            fields.retain(|key, _| !secret_name(key));
            let mut changed = before != fields.len();
            for value in fields.values_mut() {
                changed |= redact_json(value, depth + 1, max_text, decode_nested);
            }
            changed
        }
        Value::Array(items) => {
            let mut changed = !decode_nested && items.len() > 80;
            if changed {
                items.truncate(80);
                items.push(json!("[已截断]"));
            }
            for value in items {
                changed |= redact_json(value, depth + 1, max_text, decode_nested);
            }
            changed
        }
        Value::String(text) => {
            let decoded = if decode_nested {
                response_embedded_json(text, max_text)
            } else {
                embedded_json(text)
            };
            if let Some(mut decoded) = decoded {
                let changed = redact_json(&mut decoded, depth + 1, max_text, decode_nested);
                if decode_nested {
                    *value = decoded;
                } else if changed {
                    *text = decoded.to_string();
                }
                return changed;
            }
            if text.len() > max_text || secret_text(text) {
                *value = json!("[已省略]");
                return true;
            }
            false
        }
        _ => false,
    }
}

fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'+' | b'/' | b'=')
}

fn redact_text_secrets(input: &str) -> String {
    redact_text_fields(input, secret_name, "[已省略]")
}

fn redact_text_fields(input: &str, sensitive: impl Fn(&str) -> bool, placeholder: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        let rest = &input[i..];
        let lower_bearer = bytes[i..].len() >= 7
            && bytes[i..i + 6].eq_ignore_ascii_case(b"bearer")
            && bytes[i + 6].is_ascii_whitespace();
        let boundary = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        if boundary && lower_bearer {
            out.push_str(&input[i..i + 6]);
            let mut j = i + 6;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                out.push(bytes[j] as char);
                j += 1;
            }
            let start = j;
            while j < bytes.len() && is_token_byte(bytes[j]) {
                j += 1;
            }
            if j > start {
                out.push_str(placeholder);
                i = j;
                continue;
            }
            i = start;
            continue;
        }
        if boundary && rest.starts_with("eyJ") {
            let mut j = i;
            let mut dots = 0;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'-' | b'_' | b'.')) {
                if bytes[j] == b'.' {
                    dots += 1;
                }
                j += 1;
            }
            if dots >= 2 && j - i >= 16 {
                out.push_str(placeholder);
                i = j;
                continue;
            }
        }
        if bytes[i] == b'=' && i > 0 {
            let mut key_start = i;
            while key_start > 0 && (bytes[key_start - 1].is_ascii_alphanumeric() || matches!(bytes[key_start - 1], b'_' | b'-' | b'.')) {
                key_start -= 1;
            }
            let key = &input[key_start..i];
            if !key.is_empty() && sensitive(key) {
                let mut val_end = i + 1;
                while val_end < bytes.len() && !matches!(bytes[val_end], b'&' | b'#' | b'"' | b'\'' | b'<' | b'>') && !bytes[val_end].is_ascii_whitespace() {
                    val_end += 1;
                }
                if val_end > i + 1 {
                    out.push('=');
                    out.push_str(placeholder);
                    i = val_end;
                    continue;
                }
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn decode_response_body(raw: &Value, mime_type: Option<&str>) -> Result<Value, &'static str> {
    let body = raw["body"].as_str().ok_or("正文不可读取")?;
    let bytes = if raw["base64Encoded"] == true {
        base64::engine::general_purpose::STANDARD
            .decode(body)
            .map_err(|_| "正文解码失败")?
    } else {
        body.as_bytes().to_vec()
    };
    if bytes.len() > RESPONSE_BYTES {
        return Err("响应正文超过单条录制上限（256 KiB）");
    }
    let json_bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    if let Ok(mut value) = serde_json::from_slice::<Value>(json_bytes) {
        redact_response(&mut value, 0);
        return Ok(value);
    }
    if let Ok(text) = std::str::from_utf8(&bytes) {
        return Ok(Value::String(redact_text_secrets(text)));
    }
    Ok(json!({
        "kind": "binary",
        "mimeType": mime_type,
        "size": bytes.len(),
        "base64": base64::engine::general_purpose::STANDARD.encode(&bytes)
    }))
}

async fn collect_responses(view: &Webview) {
    let state = view.app_handle().state::<BrowserState>();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let all_settled = {
            let slot = state.recording.lock().unwrap();
            let Some(r) = slot
                .as_ref()
                .filter(|r| r.label == view.label() && r.phase == Phase::Finishing)
            else {
                return;
            };
            r.finish_time
                .is_some_and(|time| time.elapsed() >= FINISH_GRACE)
                && match_requests(r)
                    .iter()
                    .filter(|item| item.reason == "matched")
                    .all(|item| {
                        item.request.finished
                            && (item.request.status.is_some() || item.request.failed)
                    })
        };
        if all_settled || Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(75)).await;
    }
    let candidates = {
        let slot = state.recording.lock().unwrap();
        let Some(r) = slot
            .as_ref()
            .filter(|r| r.label == view.label() && r.phase == Phase::Finishing)
        else {
            return;
        };
        match_requests(r)
            .into_iter()
            .filter(|item| item.reason == "matched")
            .map(|item| item.request.clone())
            .collect::<Vec<_>>()
    };
    let body_budget = Instant::now() + Duration::from_secs(4);
    for (index, request) in candidates.into_iter().enumerate() {
        if !state
            .recording
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|r| r.label == view.label() && r.phase == Phase::Finishing)
        {
            return;
        }
        let captured = if request.failed {
            Err("原请求失败")
        } else if !request.finished {
            Err("等待原响应超时")
        } else if request.status.is_none() {
            Err("未捕获原响应状态码")
        } else if index >= 8 || Instant::now() >= body_budget {
            Err("超出本轮正文采集上限")
        } else {
            match tokio::time::timeout(
                body_budget.saturating_duration_since(Instant::now()),
                page_protocol(
                    view,
                    "Network.getResponseBody",
                    json!({"requestId": request.id}),
                ),
            )
            .await
            {
                Ok(Ok(raw)) => decode_response_body(&raw, request.mime_type.as_deref()),
                Ok(Err(error)) if error == "浏览器协议回执过大" => {
                    Err("原响应正文超过浏览器采集上限")
                }
                Ok(Err(_)) => Err("浏览器未保留可读取的原响应正文"),
                Err(_) => Err("读取原响应正文超时"),
            }
        };
        let mut slot = state.recording.lock().unwrap();
        let Some(r) = slot
            .as_mut()
            .filter(|r| r.label == view.label() && r.phase == Phase::Finishing)
        else {
            return;
        };
        if let Some(request) = r.requests.iter_mut().find(|item| item.id == request.id) {
            match captured {
                Ok(body) => request.response_body = Some(body),
                Err(issue) => request.response_issue = Some(issue),
            }
        }
    }
}

const PRODUCT_RESULT: &str = r#"(() => {
        const result = document.querySelector('#result');
        const id = document.querySelector('#result-id')?.textContent;
        const name = document.querySelector('#result-name')?.textContent;
        const stock = document.querySelector('#result-stock')?.textContent;
        return { ready: Boolean(result && !result.hidden), id, name, stock, revision: Number(result?.dataset.queryRevision || 0) };
    })()"#;

async fn product_result(
    view: &Webview,
    item_id: &str,
    after_revision: Option<u64>,
) -> Result<Value, String> {
    for _ in 0..15 {
        let result = evaluate_page(view, PRODUCT_RESULT.into()).await?;
        let fresh = after_revision.is_none_or(|previous| {
            result["revision"]
                .as_u64()
                .is_some_and(|current| current > previous)
        });
        if fresh && result["ready"] == true && result["id"] == item_id {
            let stock = result["stock"]
                .as_str()
                .and_then(|stock| stock.parse::<u64>().ok())
                .ok_or("网页结果缺少有效库存")?;
            let name = result["name"]
                .as_str()
                .filter(|name| !name.is_empty())
                .ok_or("网页结果缺少商品名称")?;
            return Ok(json!({ "id": item_id, "name": name, "stock": stock }));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("网页未显示对应商品的完整查询结果".into())
}

fn demo_item_id(steps: &[Step]) -> Option<&str> {
    steps
        .iter()
        .rev()
        .find(|step| {
            step.kind == "fill"
                && step
                    .locator
                    .as_ref()
                    .is_some_and(|locator| locator["css"] == "#item-id")
        })
        .and_then(|step| step.value.as_ref())
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

async fn verify_demo(
    view: &Webview,
    owner: &str,
    session_id: &str,
    origin: &str,
    url: &Url,
    rows: &[Value],
) -> Result<Option<Value>, String> {
    if origin != DEMO_ORIGIN || url.path() != DEMO_PAGE || rows.len() != 1 {
        return Ok(None);
    }
    let row = &rows[0];
    if row["method"] != "GET"
        || row["origin"] != DEMO_ORIGIN
        || row["path"] != DEMO_API
        || row["status"].as_u64().is_some_and(|status| status != 200)
    {
        return Ok(None);
    }
    let Some(params) = row["parameters"]
        .as_array()
        .filter(|params| params.len() == 1)
    else {
        return Ok(None);
    };
    let param = &params[0];
    if param["location"] != "query" || param["name"] != "itemId" || param["source"].is_null() {
        return Ok(None);
    }
    let Some(item_id) = param["values"]
        .as_array()
        .filter(|v| v.len() == 1)
        .and_then(|v| v[0].as_str())
        .filter(|v| matches!(*v, "DEMO-001" | "DEMO-002"))
    else {
        return Ok(None);
    };
    let expected = product_result(view, item_id, None).await?;
    let check = || {
        let app = view.app_handle();
        let state = app.state::<BrowserState>();
        let active = state.session.lock().unwrap().as_ref().is_some_and(|s| {
            s.id == session_id
                && s.owner == owner
                && s.label == view.label()
                && s.touched.elapsed() < Duration::from_secs(30)
        });
        let finishing = state
            .recording
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|r| r.label == view.label() && r.phase == Phase::Finishing);
        if active
            && finishing
            && view.url().is_ok_and(|current| {
                current.origin() == url.origin() && current.path() == DEMO_PAGE
            })
        {
            Ok(())
        } else {
            Err("浏览器会话已变化，复查已停止".into())
        }
    };
    let response = crate::automation_session_request::execute_with_stream(view,
        json!({"url": format!("{origin}{DEMO_API}"), "method":"GET", "response":"json", "timeoutMs":5000}),
        json!({"query":{"itemId":item_id}}), origin, None, None, check).await?;
    let mut body = response["data"].clone();
    redact_response(&mut body, 0);
    let recheck = json!({"status":response["status"], "body":body, "captured":true});
    Ok(Some(if matching_product(&response, &expected) {
        json!({"status":"passed", "product":expected, "response":recheck})
    } else {
        json!({"status":"failed", "message":"API 与网页的商品编号、名称或库存不一致", "response":recheck})
    }))
}

async fn execute_recorded_api(
    view: &Webview,
    owner: &str,
    session_id: &str,
    payload: Option<String>,
    ticket: Option<String>,
) -> Value {
    let mut failure = crate::automation_session_request::ReplayFailure::new();
    match execute_recorded_api_inner(view, owner, session_id, payload, ticket, &mut failure).await {
        Ok(response) => response,
        Err(message) if message.starts_with("MTOP 登录") || message.starts_with("API 登录已失效")
            || message.starts_with("请回到录制网站并确认已登录") =>
            json!({"needsLogin": true, "message": message, "failure": failure}),
        Err(message) => json!({"error": message, "failure": failure}),
    }
}

async fn authorized_archive_command(app: &tauri::AppHandle, owner: &str, session_id: &str, payload: Option<String>, ticket: Option<String>, operation: &str) -> Result<Value, String> {
    let payload = payload.filter(|value| value.len() <= 100_000).ok_or("录制授权载荷无效")?;
    let ticket = ticket.ok_or("录制操作缺少授权")?;
    let request: Value = serde_json::from_str(&payload).map_err(|_| "录制授权格式无效")?;
    if request["kind"] != "recording-archive" || request["operation"] != operation || request["owner"] != owner || request["browserId"] != session_id {
        return Err("录制授权与当前浏览环境不匹配".into());
    }
    let port = crate::local_service::port(app)?;
    tauri::async_runtime::spawn_blocking(move || super::consume_application_ticket(port, &ticket, &payload))
        .await.map_err(|_| "录制授权读取失败")??;
    Ok(request)
}

async fn execute_recorded_api_inner(
    caller: &Webview,
    owner: &str,
    session_id: &str,
    payload: Option<String>,
    ticket: Option<String>,
    failure: &mut crate::automation_session_request::ReplayFailure,
) -> Result<Value, String> {
    failure.stage = "prepare";
    let payload = payload
        .filter(|value| value.len() <= 32_000)
        .ok_or("API 回放请求无效")?;
    failure.stage = "authorization";
    let ticket = ticket.ok_or("API 回放缺少授权")?;
    failure.stage = "prepare";
    let mut request: Value = serde_json::from_str(&payload).map_err(|_| "API 回放请求格式无效")?;
    if request["kind"] != "recording-replay"
        || request["owner"] != owner
        || request["browserId"] != session_id
    {
        return Err("API 回放与当前浏览环境不匹配".into());
    }
    let page = request["page"]
        .as_str()
        .and_then(|value| destination(value).ok())
        .ok_or("录制入口无效")?;
    let origin = page.origin().ascii_serialization();
    failure.stage = "authorization";
    let port = crate::local_service::port(caller.app_handle())?;
    tauri::async_runtime::spawn_blocking(move || {
        super::consume_application_ticket(port, &ticket, &payload)
    })
    .await
    .map_err(|_| "API 回放授权读取失败")??;
    failure.stage = "browser";
    let (view, generation) = super::recording_cookie_store(caller, owner)?;
    let check = || check_recorded_api(caller, &view, owner, session_id, generation);
    check()?;
    let mut result = crate::automation_session_request::execute_replay(
        &view,
        request["declaration"].take(),
        request["input"].take(),
        &origin,
        check,
        failure,
    )
    .await?;
    let status = result["status"].take();
    let mut body = result["data"].take();
    redact_json(&mut body, 0, API_REPLAY_RESPONSE_BYTES, true);
    let success = status
        .as_u64()
        .is_some_and(|status| (200..300).contains(&status))
        && (body["ok"] == true
            || body
                .pointer("/data/result/success")
                .is_some_and(|success| *success == true));
    let response = if body.to_string().len() <= API_REPLAY_RESPONSE_BYTES {
        json!({"status": status, "body": body, "captured": true})
    } else {
        json!({"status": status, "body": null, "captured": false, "issue": "响应正文超过 API 回放上限（1 MiB）"})
    };
    Ok(json!({"response": response, "businessSuccess": success}))
}

fn check_recorded_api(caller: &Webview, cookies: &Webview, owner: &str, session_id: &str, generation: u64) -> Result<(), String> {
    let app = caller.app_handle();
    if !trusted_caller(caller) || app.get_webview(cookies.label()).is_none()
        || !super::accounts::active(app, owner, super::accounts::DEFAULT_ID)
            .is_ok_and(|(_, account)| account.generation == generation) {
        return Err("后台登录环境已失效".into());
    }
    let state = app.state::<BrowserState>();
    let active = state.session.lock().unwrap();
    if let Some(session) = active.as_ref().filter(|s| s.owner == owner && s.id == session_id) {
        if session.control_token.is_some() || session.snapshot.controlled
            || state.recording.lock().unwrap().as_ref().is_some_and(|recording| {
                recording.label == session.label && !matches!(recording.phase, Phase::Complete | Phase::Interrupted)
            }) {
            return Err("请先结束当前录制或网页回放".into());
        }
    }
    Ok(())
}

fn matching_product(response: &Value, expected: &Value) -> bool {
    response["status"] == 200
        && response["data"]["ok"] == true
        && response["data"]["product"] == *expected
}

async fn wait_for_path(
    view: &Webview,
    origin: &str,
    path: &str,
    check: &impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    for _ in 0..30 {
        check()?;
        if view
            .url()
            .is_ok_and(|url| url.origin().ascii_serialization() == origin && url.path() == path)
        {
            if evaluate_page(
                view,
                "({ ready: document.readyState !== 'loading' })".into(),
            )
            .await
            .is_ok_and(|result| result["ready"] == true)
            {
                return Ok(());
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("回放时未到达记录中的网页，已停止".into())
}

async fn replay(
    view: &Webview,
    origin: &str,
    start: &Url,
    steps: &[Step],
    executed_at: &mut Vec<Instant>,
    verify_legacy_demo: bool,
    check: impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    if steps.is_empty() {
        return Err("本次没有可回放的网页步骤".into());
    }
    let mut paths = vec![start.path()];
    paths.extend(steps.iter().map(|step| step.path.as_str()));
    check()?;
    if view.url().is_ok_and(|url| url != *start) {
        view.navigate(start.clone())
            .map_err(|_| "无法打开录制起始页面")?;
    }
    wait_for_path(view, origin, start.path(), &check).await?;
    let expected_product = if verify_legacy_demo && origin == DEMO_ORIGIN && start.path() == DEMO_PAGE {
        let item_id = steps
            .iter()
            .rev()
            .find(|step| {
                step.kind == "fill"
                    && step
                        .locator
                        .as_ref()
                        .is_some_and(|locator| locator["css"] == "#item-id")
            })
            .and_then(|step| step.value.as_ref())
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or("这次未录到商品编号。请重新录制，并输入编号后点击查询。")?;
        let revision = evaluate_page(view, PRODUCT_RESULT.into()).await?["revision"]
            .as_u64()
            .unwrap_or(0);
        Some((item_id, revision))
    } else {
        None
    };
    for step in steps {
        check()?;
        if step.kind == "navigate" {
            let url = start.join(&step.path).map_err(|_| "录制中的导航地址无效")?;
            if url.origin().ascii_serialization() != origin {
                return Err("录制中的导航超出站点范围".into());
            }
            executed_at.push(Instant::now());
            view.navigate(url).map_err(|_| "录制中的网页导航失败")?;
        } else {
            wait_for_path(view, origin, &step.path, &check).await?;
            let request = json!({ "method":"operation", "site":{"startUrl":start.as_str(), "paths":paths,
                "operations":[{"id":"recorded", "kind":step.kind, "effect":"query", "locator":step.locator}]},
                "args":{"operationId":"recorded", "input":{"value":step.value}} });
            let adapter = include_str!("app-browser.js");
            let preflight =
                evaluate_page(view, format!("{adapter}({request}, 'preflight', '', null)")).await?;
            if let Some(error) = preflight["error"].as_str() {
                return Err(format!("{} · {error}", step.label));
            }
            let preview = evaluate_page(
                view,
                format!(
                    "{adapter}({request}, 'preview', {}, null)",
                    preflight["key"]
                ),
            )
            .await?;
            if preview["previewed"] != true {
                return Err(format!(
                    "{} · {}",
                    step.label,
                    preview["error"].as_str().unwrap_or("无法标记回放控件")
                ));
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
            check()?;
            executed_at.push(Instant::now());
            let result = evaluate_page(
                view,
                format!(
                    "{adapter}({request}, 'execute', {}, {})",
                    preflight["key"], preflight["before"]
                ),
            )
            .await?;
            if result["dispatched"] != true {
                return Err(format!(
                    "{} · {}",
                    step.label,
                    result["error"].as_str().unwrap_or("网页操作未完成")
                ));
            }
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
    }
    check()?;
    if let Some((item_id, revision)) = expected_product {
        return product_result(view, item_id, Some(revision)).await;
    }
    Ok(Value::Null)
}

fn apply_replay_inputs(
    steps: &mut [Step],
    inputs: Vec<ReplayInput>,
    require_all: bool,
) -> Result<usize, String> {
    if inputs.len() > steps.len() {
        return Err("回放参数超过录制步骤数".into());
    }
    let mut used = Vec::new();
    for input in inputs {
        let target = input
            .step
            .checked_sub(1)
            .and_then(|index| steps.get_mut(index))
            .ok_or("回放参数指向不存在的步骤")?;
        if used.contains(&input.step) {
            return Err("同一个步骤只能指定一个回放参数".into());
        }
        let valid = match target.kind.as_str() {
            "fill" | "select" => input
                .value
                .as_str()
                .is_some_and(|value| text_within(value, 256)),
            "check" => input.value.is_boolean(),
            _ => false,
        };
        if !valid {
            return Err(format!(
                "第 {} 步不是可替换的输入，或参数格式不正确",
                input.step
            ));
        }
        target.value = Some(input.value);
        used.push(input.step);
    }
    if require_all {
        let missing = steps
            .iter()
            .enumerate()
            .filter(|(_, step)| {
                matches!(step.kind.as_str(), "fill" | "select" | "check") && step.value.is_none()
            })
            .map(|(index, step)| format!("第 {} 步「{}」", index + 1, step.label))
            .collect::<Vec<_>>();
        if !missing.is_empty() {
            return Err(format!("请提供回放输入 {}", missing.join("、")));
        }
    }
    Ok(used.len())
}

fn saved_steps(plan: ReplayPlan, active_url: &Url) -> Result<(Url, Vec<Step>), String> {
    saved_steps_with_scope(plan, active_url, false)
}

fn saved_steps_with_scope(plan: ReplayPlan, active_url: &Url, archive: bool) -> Result<(Url, Vec<Step>), String> {
    let start = destination(&plan.start_url)?;
    if start.origin() != active_url.origin()
        || !recordable_path(&start)
        || (!archive && (start.query().is_some() || start.fragment().is_some()))
        || plan.steps.is_empty()
        || (!archive && plan.steps.len() > LIMIT)
    {
        return Err("保存的录制和当前网页不匹配，请打开原网页并确认登录状态".into());
    }
    let steps = plan
        .steps
        .into_iter()
        .map(|step| {
            let path = start
                .join(&step.path)
                .ok()
                .filter(|url| url.origin() == start.origin() && url.path() == step.path)
                .filter(recordable_path);
            let valid_operation = match step.kind.as_str() {
                "navigate" => step.locator.is_none(),
                "fill" | "select" | "check" | "click" | "enter" => {
                    step.locator.as_ref().is_some_and(locator_valid)
                }
                _ => false,
            };
            if path.is_none()
                || !valid_operation
                || !text_within(&step.label, 400)
                || secret_name(&step.label)
            {
                return Err("保存的录制包含无法复现的步骤".to_owned());
            }
            Ok(Step {
                kind: step.kind,
                label: step.label,
                path: step.path,
                locator: step.locator,
                value: None,
                at: Instant::now(),
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok((start, steps))
}

#[tauri::command]
pub async fn desktop_browser_recording(
    webview: Webview,
    owner: String,
    session_id: String,
    action: String,
    api: Option<bool>,
    replay_plan: Option<ReplayPlan>,
    replay_inputs: Option<Vec<ReplayInput>>,
    api_payload: Option<String>,
    api_ticket: Option<String>,
) -> Result<Value, String> {
    if !trusted_caller(&webview) || !session_id.starts_with("automation:recording:") {
        return Err("网页录制会话无效".into());
    }
    let app = webview.app_handle();
    let state = app.state::<BrowserState>();
    if action == "cancel" {
        let label = state
            .session
            .lock()
            .unwrap()
            .as_ref()
            .filter(|s| s.owner == owner && s.id == session_id)
            .map(|s| s.label.clone());
        if let Some(label) = label {
            interrupt(app, &label);
        }
        return Ok(json!({}));
    }
    let _operation = state.operation.lock().await;
    if matches!(action.as_str(), "archive_start" | "archive_finish") {
        validate_account_session(app, true)?;
        let label = state.session.lock().unwrap().as_ref()
            .filter(|s| s.owner == owner && s.id == session_id && s.control_token.is_none() && !s.snapshot.controlled)
            .map(|s| s.label.clone()).ok_or("录制侧栏已关闭")?;
        let view = app.get_webview(&label).ok_or("录制侧栏已关闭")?;
        if action == "archive_start" {
            let mut command = authorized_archive_command(app, &owner, &session_id, api_payload, api_ticket, "capture").await?;
            let page = command["page"].as_str().ok_or("缺少录制地址").and_then(|url| destination(url).map_err(|_| "录制地址无效"))?;
            let id = command["recordingId"].as_str().ok_or("录制编号无效")?.to_owned();
            let path = command["directory"].take().as_str().ok_or("录制暂存路径无效")?.to_owned();
            let capture = archive::Capture::new(path.into())?;
            ensure_hooks(&view).await?;
            let api = command["captureApi"] == true;
            if api {
                page_protocol(&view, "Network.enable", json!({"maxPostDataSize":65536,
                    "maxResourceBufferSize":archive::BODY_LIMIT,"maxTotalBufferSize":4*archive::BODY_LIMIT})).await?;
            }
            *state.recording.lock().unwrap() = Some(Recording {
                id, label: label.clone(), origin: page.origin().ascii_serialization(), start_url: page.clone(),
                started: Instant::now(), api, phase: Phase::Recording, steps: Vec::new(), input_history: BTreeMap::new(),
                requests: Vec::new(), pending_headers: BTreeMap::new(), main_frame: None, finish_time: None,
                network_truncated: false, truncated: false, archive: Some(capture),
            });
            if view.navigate(page).is_err() {
                interrupt(app, &label);
                return Err("已保留暂存记录，无法打开录制网页".into());
            }
            return Ok(json!({"ok":true}));
        }
        let id = {
            let mut slot = state.recording.lock().unwrap();
            let r = slot.as_mut().filter(|r| r.label == label && r.archive.is_some()).ok_or("没有进行中的网页录制")?;
            if r.phase == Phase::Interrupted { return Ok(json!({"ok":true})); }
            r.phase = Phase::Finishing;
            r.id.clone()
        };
        let _ = view.eval(script(None));
        let deadline = Instant::now() + Duration::from_secs(6);
        loop {
            let finished = {
                let mut slot = state.recording.lock().unwrap();
                let r = slot.as_mut().filter(|r| r.id == id).ok_or("网页录制已中断")?;
                if r.phase == Phase::Interrupted { true }
                else if Instant::now() >= deadline || r.archive.as_ref().is_some_and(archive::Capture::ready_to_finish) {
                    if let Some(capture) = r.archive.as_mut() { capture.seal(false); }
                    r.phase = Phase::Complete;
                    true
                } else { false }
            };
            if finished { break; }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let _ = page_protocol(&view, "Network.disable", json!({})).await;
        return Ok(json!({"ok":true}));
    }
    if action == "api_replay" {
        return Ok(execute_recorded_api(&webview, &owner, &session_id, api_payload, api_ticket).await);
    }
    if action == "archive_api" {
        let package = authorized_archive_command(app, &owner, &session_id, api_payload, api_ticket, "replay").await;
        let package = match package {
            Ok(package) => package,
            Err(message) => { let mut failure = crate::automation_session_request::ReplayFailure::new(); failure.stage = "authorization"; return Ok(json!({"error":message,"failure":failure})); }
        };
        package["page"].as_str().and_then(|url| destination(url).ok()).ok_or("录制入口无效")?;
        let (view, generation) = match super::recording_cookie_store(&webview, &owner) {
            Ok(store) => store,
            Err(message) => return Ok(json!({"error":message,"failure":crate::automation_session_request::ReplayFailure::new()})),
        };
        let check = || check_recorded_api(&webview, &view, &owner, &session_id, generation);
        return archive::replay_exchange(&view, &package, check).await;
    }
    validate_account_session(app, true)?;
    let page_command = if action == "archive_page" && (api_payload.is_some() || api_ticket.is_some()) {
        Some(authorized_archive_command(app, &owner, &session_id, api_payload, api_ticket, "page-replay").await?)
    } else { None };
    let view = if let Some(command) = &page_command {
        let page = command["page"].as_str().ok_or("网页回放缺少入口")?;
        let label = state.session.lock().unwrap().as_ref().filter(|s| {
            s.owner == owner && s.id == session_id && s.initial_url == page && !s.ui_blocked
                && s.touched.elapsed() < Duration::from_secs(30)
        }).map(|s| s.label.clone()).ok_or("网页回放侧栏尚未就绪")?;
        app.get_webview(&label).ok_or("网页回放侧栏已关闭")?
    } else { observation_identity(app, &owner, &session_id)?.0 };
    if state.session.lock().unwrap().as_ref().is_some_and(|s| s.control_token.is_some() || s.snapshot.controlled) {
        return Err("当前侧栏由其他任务控制".into());
    }
    let url = view.url().map_err(|_| "无法读取当前网页地址")?;
    match action.as_str() {
        "start" => {
            ensure_hooks(&view).await?;
            let api = api.unwrap_or(false);
            let main_frame = if api {
                enable_recording_network(&view).await?
            } else {
                None
            };
            let start_url = {
                let mut start = url.clone();
                start.set_query(None);
                start.set_fragment(None);
                start
            };
            let r = Recording {
                id: uuid::Uuid::new_v4().to_string(),
                label: view.label().into(),
                origin: url.origin().ascii_serialization(),
                start_url,
                started: Instant::now(),
                api,
                phase: Phase::Recording,
                steps: Vec::new(),
                input_history: BTreeMap::new(),
                requests: Vec::new(),
                pending_headers: BTreeMap::new(),
                main_frame,
                finish_time: None,
                network_truncated: false,
                truncated: false,
                archive: None,
            };
            let install = script(Some(&r));
            *state.recording.lock().unwrap() = Some(r);
            if !evaluate_page(&view, install)
                .await
                .is_ok_and(|value| value["active"] == true)
            {
                interrupt(app, view.label());
                return Err("无法在当前页面启动录制，请重新打开页面后再试".into());
            }
            Ok(json!({}))
        }
        "finish" => {
            let (api, origin, start) = {
                let mut slot = state.recording.lock().unwrap();
                let r = slot
                    .as_mut()
                    .filter(|r| {
                        r.label == view.label()
                            && r.phase == Phase::Recording
                            && r.started.elapsed() < SESSION_LIMIT
                    })
                    .ok_or("本轮录制已停止或超时，请重新录制")?;
                r.phase = Phase::Finishing;
                r.finish_time = Some(Instant::now());
                (r.api, r.origin.clone(), r.start_url.clone())
            };
            let _ = view.eval(script(None));
            if api {
                collect_responses(&view).await;
                let _ = page_protocol(&view, "Network.disable", json!({})).await;
            }
            let (steps, rows, network, truncated, network_truncated) = {
                let slot = state.recording.lock().unwrap();
                let r = slot
                    .as_ref()
                    .filter(|r| r.label == view.label() && r.phase == Phase::Finishing)
                    .ok_or("网页录制已中断")?;
                let matches = match_requests(r);
                let rows = request_rows(&matches);
                let network = r.api.then(|| network_report(r, &matches, rows.len()));
                let network_truncated = network
                    .as_ref()
                    .is_some_and(|report| report["truncated"] == true);
                (
                    r.steps.clone(),
                    rows,
                    network,
                    r.truncated,
                    network_truncated,
                )
            };
            let verification = if api && !truncated && !network_truncated {
                match verify_demo(&view, &owner, &session_id, &origin, &url, &rows).await {
                    Ok(Some(result)) => result,
                    Ok(None) => {
                        json!({ "status":"pending", "message":"当前记录没有可自动复查的已知只读查询" })
                    }
                    Err(message) => json!({ "status":"failed", "message":message }),
                }
            } else {
                Value::Null
            };
            let page_result = if origin == DEMO_ORIGIN && url.path() == DEMO_PAGE && !truncated {
                if let Some(item_id) = demo_item_id(&steps) {
                    product_result(&view, item_id, None).await.ok()
                } else {
                    None
                }
            } else {
                None
            };
            let mut slot = state.recording.lock().unwrap();
            let r = slot
                .as_mut()
                .filter(|r| r.label == view.label() && r.phase == Phase::Finishing)
                .ok_or("网页录制已中断")?;
            r.phase = Phase::Complete;
            Ok(
                json!({ "id":r.id, "startUrl":start, "steps":steps, "requests":rows, "network":network, "verification":verification, "pageResult":page_result, "truncated":truncated }),
            )
        }
        "replay" | "replay_with_inputs" | "archive_page" => {
            let (replay_plan, replay_inputs, page_capture) = if let Some(command) = page_command {
                let plan = serde_json::from_value(command["plan"].clone()).map_err(|_| "网页回放步骤无效")?;
                let inputs = serde_json::from_value(command["inputs"].clone()).map_err(|_| "网页回放输入无效")?;
                let target = serde_json::from_value(command["target"].clone()).map_err(|_| "目标响应范围无效")?;
                let mut capture = archive::Capture::new(command["directory"].as_str().ok_or("缺少网页回放暂存目录")?.into())?;
                capture.expect(target);
                (Some(plan), Some(inputs), Some(capture))
            } else { (replay_plan, replay_inputs, None) };
            let observing_page = page_capture.is_some();
            let (origin, start, steps, changed) = {
                let mut slot = state.recording.lock().unwrap();
                let mut inputs = replay_inputs.unwrap_or_default();
                let mut changed = 0;
                if let Some(plan) = replay_plan {
                    if slot.as_ref().is_some_and(|r| {
                        r.label == view.label()
                            && r.phase != Phase::Complete
                            && r.phase != Phase::Interrupted
                    }) {
                        return Err("请先结束当前录制或回放".into());
                    }
                    let (start_url, mut steps) = if action == "archive_page" {
                        let entry = if observing_page && url.as_str() == "about:blank" {
                            destination(&plan.start_url)?
                        } else { url.clone() };
                        saved_steps_with_scope(plan, &entry, true)?
                    } else { saved_steps(plan, &url)? };
                    changed = apply_replay_inputs(&mut steps, std::mem::take(&mut inputs), true)?;
                    *slot = Some(Recording {
                        id: uuid::Uuid::new_v4().to_string(),
                        label: view.label().into(),
                        origin: start_url.origin().ascii_serialization(),
                        start_url,
                        started: Instant::now(),
                        api: false,
                        phase: Phase::Complete,
                        steps,
                        input_history: BTreeMap::new(),
                        requests: Vec::new(),
                        pending_headers: BTreeMap::new(),
                        main_frame: None,
                        finish_time: None,
                        network_truncated: false,
                        truncated: false,
                        archive: page_capture,
                    });
                }
                let r = slot
                    .as_mut()
                    .filter(|r| {
                        r.label == view.label() && r.phase == Phase::Complete && !r.truncated
                    })
                    .ok_or("没有可以回放的完整记录")?;
                let mut steps = r.steps.clone();
                changed += apply_replay_inputs(&mut steps, inputs, false)?;
                r.phase = Phase::Replaying;
                r.api = false;
                (r.origin.clone(), r.start_url.clone(), steps, changed)
            };
            let check =
                || {
                    let active = state
                        .session
                        .lock()
                        .unwrap()
                        .as_ref()
                        .is_some_and(|s| s.label == view.label() && !s.ui_blocked);
                    let playing =
                        state.recording.lock().unwrap().as_ref().is_some_and(|r| {
                            r.label == view.label() && r.phase == Phase::Replaying
                        });
                    if active && playing {
                        Ok(())
                    } else {
                        Err("网页回放已暂停".into())
                    }
                };
            let observe = action == "replay_with_inputs" && api == Some(true);
            let (observing, capture_issue) = if observe {
                let start_capture = async {
                    ensure_hooks(&view).await?;
                    enable_recording_network(&view).await
                }
                .await;
                match start_capture {
                    Ok(main_frame) => {
                        let mut slot = state.recording.lock().unwrap();
                        let recording = slot
                            .as_mut()
                            .filter(|r| r.label == view.label() && r.phase == Phase::Replaying);
                        if let Some(r) = recording {
                            r.api = true;
                            r.started = Instant::now();
                            r.main_frame = main_frame;
                            r.finish_time = None;
                            r.requests.clear();
                            r.pending_headers.clear();
                            r.network_truncated = false;
                        }
                        (true, None)
                    }
                    Err(error) => (false, Some(error)),
                }
            } else {
                (false, None)
            };
            let mut executed_at = Vec::with_capacity(steps.len());
            let network = if observing_page {
                async {
                    ensure_hooks(&view).await?;
                    page_protocol(&view, "Network.enable", json!({"maxPostDataSize":65536,
                        "maxResourceBufferSize":archive::BODY_LIMIT,"maxTotalBufferSize":4*archive::BODY_LIMIT})).await?;
                    {
                        let mut slot = state.recording.lock().unwrap();
                        let r = slot.as_mut().filter(|r| r.label == view.label() && r.phase == Phase::Replaying).ok_or("网页回放已中断")?;
                        r.api = true;
                        r.started = Instant::now();
                    }
                    Ok::<_, String>(())
                }.await
            } else { Ok(()) };
            let result = match network {
                Ok(()) => match set_manual_input(&view, false).await {
                Ok(()) => replay(&view, &origin, &start, &steps, &mut executed_at, action != "archive_page", check).await,
                Err(error) => Err(error),
                },
                Err(error) => Err(error),
            };
            if observing_page {
                let finish_from = Instant::now();
                loop {
                    let finished = {
                        let mut slot = state.recording.lock().unwrap();
                        let Some(r) = slot.as_mut().filter(|r| r.label == view.label() && r.phase == Phase::Replaying) else { break; };
                        let elapsed = finish_from.elapsed();
                        let matching = executed_at.first().is_some_and(|first| r.archive.as_ref().is_some_and(|capture|
                            capture.target_finished_since(first.saturating_duration_since(r.started).as_millis())
                        ));
                        if result.is_err() || elapsed >= Duration::from_secs(6)
                            || elapsed >= Duration::from_millis(500) && matching {
                            for (step, at) in r.steps.iter_mut().zip(&executed_at) { step.at = *at; }
                            persist_archive_steps(r);
                            if let Some(capture) = r.archive.as_mut() { capture.seal(result.is_err()); }
                            r.phase = Phase::Complete;
                            true
                        } else { false }
                    };
                    if finished { break; }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                let _ = page_protocol(&view, "Network.disable", json!({})).await;
            }
            let capture_ready = if observing && result.is_ok() {
                let mut slot = state.recording.lock().unwrap();
                if let Some(r) = slot
                    .as_mut()
                    .filter(|r| r.label == view.label() && r.phase == Phase::Replaying)
                {
                    r.phase = Phase::Finishing;
                    r.finish_time = Some(Instant::now());
                    r.input_history.clear();
                    r.steps = steps
                        .iter()
                        .cloned()
                        .zip(executed_at)
                        .map(|(mut step, at)| {
                            step.at = at;
                            step
                        })
                        .collect();
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if capture_ready {
                collect_responses(&view).await;
            }
            if observing {
                let _ = page_protocol(&view, "Network.disable", json!({})).await;
            }
            let unlocked = set_manual_input(&view, true).await;
            if unlocked.is_err() {
                super::close_current(app);
                return Err("无法恢复网页手动输入，已关闭该页面".into());
            }
            let mut capture = None;
            if let Some(r) = state.recording.lock().unwrap().as_mut().filter(|r| {
                r.label == view.label()
                    && matches!(
                        r.phase,
                        Phase::Replaying | Phase::Finishing | Phase::Interrupted
                    )
            }) {
                if capture_ready && r.phase == Phase::Finishing {
                    r.id = uuid::Uuid::new_v4().to_string();
                    let matches = match_requests(r);
                    let rows = request_rows(&matches);
                    let network = network_report(r, &matches, rows.len());
                    capture = Some(json!({"id":r.id, "startUrl":r.start_url, "steps":r.steps,
                        "requests":rows, "network":network, "verification":null,
                        "pageResult":result.as_ref().ok(), "truncated":false}));
                }
                r.phase = Phase::Complete;
            }
            Ok(
                json!({"product":result?, "stepCount":steps.len(), "changed":changed, "recording":capture, "captureIssue":capture_issue}),
            )
        }
        _ => Err("未知网页录制命令".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_integer_http_status_and_redacts_original_json() {
        assert_eq!(http_status(&json!(200.0)), Some(200));
        assert_eq!(http_status(&json!(200.5)), None);
        assert_eq!(http_status(&Value::Null), None);
        let raw = json!({"body": "{\"product\":{\"stock\":0,\"token\":\"secret\"},\"headers\":{\"Authorization\":\"Bearer test\"}}"});
        assert_eq!(
            decode_response_body(&raw, Some("application/json")).unwrap(),
            json!({"product":{"stock":0}, "headers":{}})
        );
        assert_eq!(
            decode_response_body(
                &json!({"body":"<html>error?token=secret-123</html>"}),
                Some("text/html")
            )
            .unwrap(),
            json!("<html>error?token=[已省略]</html>")
        );
        assert_eq!(
            decode_response_body(
                &json!({"body":"mtopjsonp1({\"ok\":true,\"bearer\":\"Bearer abc-xyz\"})"}),
                Some("text/javascript")
            )
            .unwrap(),
            json!("mtopjsonp1({\"ok\":true,\"bearer\":\"Bearer [已省略]\"})")
        );
        let binary = decode_response_body(
            &json!({"body":"//8A", "base64Encoded": true}),
            Some("application/octet-stream"),
        )
        .unwrap();
        assert_eq!(binary["kind"], "binary");
        assert_eq!(binary["mimeType"], "application/octet-stream");
        assert_eq!(binary["size"], 3);
        assert_eq!(binary["base64"], "//8A");
    }

    #[test]
    fn retains_large_double_encoded_business_responses() {
        let items = (0..140)
            .map(|index| json!({"stock":index, "detail":"product description ".repeat(18)}))
            .collect::<Vec<_>>();
        let nested = json!({"items":items, "sessionToken":"private-value", "longDescription":"x".repeat(6000)});
        let embedded = serde_json::to_string(&nested.to_string()).unwrap();
        let body = json!({"data":{"result":embedded}}).to_string();
        assert!(body.len() > 32_000);
        let decoded = decode_response_body(&json!({"body":body}), Some("application/json")).unwrap();
        let result = &decoded["data"]["result"];
        assert_eq!(result["items"].as_array().unwrap().len(), 140);
        assert_eq!(result["items"][139]["stock"], 139);
        assert_eq!(result["longDescription"].as_str().unwrap().len(), 6000);
        assert!(result.get("sessionToken").is_none());
    }

    #[test]
    fn preserves_nested_request_values_with_signed_fields_described_separately() {
        let url = Url::parse("https://h5api.m.taobao.com/h5/mtop.fixture/1.0/?api=mtop.fixture&appKey=123&v=1.0&t=111&sign=private-sign").unwrap();
        let data = r#"{"jsonBody":{"filter":{"id":"001"},"pagination":{"current":1,"pageSize":20},"active":false},"url":"/catalog/search"}"#;
        let mut form = Url::parse("https://fixture.example/").unwrap();
        form.query_pairs_mut()
            .append_pair("data", data)
            .append_pair("tag", "a")
            .append_pair("tag", "b");
        let observed = request_example(&url, &json!({"postData":form.query().unwrap()}));
        assert_eq!(
            observed["query"],
            json!([["api", "mtop.fixture"], ["v", "1.0"]])
        );
        assert_eq!(
            observed["body"]["fields"],
            json!([["data", data], ["tag", "a"], ["tag", "b"]])
        );
        assert_eq!(
            observed["signature"],
            json!({"kind":"taobao-mtop","appKey":"123"})
        );
        assert_eq!(observed["runtimeFields"], json!(["t", "sign"]));
        assert_eq!(observed["incomplete"], false);
        assert!(!observed.to_string().contains("private-sign"));

        let inner = json!({"products":[{"id":"001","stock":0,"note":"x".repeat(2500)}],"cookie":"private-cookie"});
        let body = json!({"data":{"result":inner.to_string()}}).to_string();
        let result = decode_response_body(&json!({"body":body}), Some("application/json")).unwrap();
        assert_eq!(result["data"]["result"]["products"][0]["stock"], 0);
        assert!(result["data"]["result"].get("cookie").is_none());
    }

    #[test]
    fn replaces_recorded_values_and_validates_saved_replay_scope() {
        let plan = || {
            serde_json::from_value::<ReplayPlan>(json!({
            "startUrl": "https://example.test/catalog",
            "steps": [
                {"kind":"fill","label":"商品ID","path":"/catalog","locator":{"css":"#product-id"}},
                {"kind":"click","label":"搜索","path":"/catalog","locator":{"css":"#search"}}
            ]
        })).unwrap()
        };
        let current = Url::parse("https://example.test/catalog?itemId=001").unwrap();
        let (_, mut steps) = saved_steps(plan(), &current).unwrap();
        assert!(apply_replay_inputs(&mut steps, Vec::new(), true).is_err());
        assert!(apply_replay_inputs(
            &mut steps,
            vec![ReplayInput {
                step: 2,
                value: json!("002")
            }],
            true
        )
        .is_err());
        assert_eq!(
            apply_replay_inputs(
                &mut steps,
                vec![ReplayInput {
                    step: 1,
                    value: json!("002")
                }],
                true
            )
            .unwrap(),
            1
        );
        assert_eq!(steps[0].value, Some(json!("002")));
        assert!(saved_steps(plan(), &Url::parse("https://other.test/catalog").unwrap()).is_err());
    }

    #[test]
    fn associates_business_request_and_input_without_exposing_other_values() {
        let now = Instant::now();
        let step = |kind: &str, value| Step {
            kind: kind.into(),
            label: "商品编号".into(),
            path: DEMO_PAGE.into(),
            locator: None,
            value,
            at: now,
        };
        let request = |path: &str| Request {
            id: path.into(),
            at: now,
            kind: "fetch",
            origin: DEMO_ORIGIN.into(),
            method: "GET".into(),
            path: path.into(),
            parameters: BTreeMap::new(),
            body_parameters: BTreeMap::new(),
            example: Value::Null,
            status: Some(200),
            mime_type: Some("application/json".into()),
            finished: true,
            failed: false,
            redirected: false,
            response_body: None,
            response_issue: None,
        };
        let mut lookup = request(DEMO_API);
        add_parameter(&mut lookup.parameters, "itemId", Some("DEMO-001"));
        add_parameter(&mut lookup.parameters, "page", Some("1"));
        add_parameter(&mut lookup.parameters, "access_token", Some("private"));
        let mut post = request("/api/lookup");
        post.method = "POST".into();
        post.body_parameters = body_parameters(r#"{"itemId":"DEMO-001","password":"private"}"#);
        let mut recording = Recording {
            id: String::new(),
            label: String::new(),
            origin: DEMO_ORIGIN.into(),
            start_url: Url::parse(DEMO_ORIGIN).unwrap(),
            started: now,
            api: true,
            phase: Phase::Finishing,
            steps: vec![step("fill", Some(json!("DEMO-001"))), step("click", None)],
            input_history: BTreeMap::new(),
            requests: vec![request("/poll"), lookup, post],
            pending_headers: BTreeMap::new(),
            main_frame: None,
            finish_time: None,
            network_truncated: false,
            truncated: false,
            archive: None,
        };

        let rows = request_rows(&match_requests(&recording));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["step"], 2);
        assert_eq!(
            rows[0]["parameters"],
            json!([
                {"location":"query", "name":"itemId", "values":["DEMO-001"], "source":"商品编号", "inputStep":1},
                {"location":"query", "name":"page", "values":["1"], "source":null, "inputStep":null}
            ])
        );
        assert_eq!(
            rows[1]["parameters"],
            json!([{"location":"body", "name":"itemId", "values":["DEMO-001"], "source":"商品编号", "inputStep":1}])
        );
        assert!(!serde_json::to_string(&recording.steps)
            .unwrap()
            .contains("DEMO-001"));

        let mut delayed = request("/api/orders");
        delayed.at = now + Duration::from_secs(8);
        delayed.origin = "https://api.other.example".into();
        delayed.method = "POST".into();
        delayed.body_parameters = body_parameters(r#"{"filters":{"ids":["DEMO-001"]}}"#);
        let mut background = request("/api/poll");
        background.at = delayed.at;
        add_parameter(&mut background.parameters, "page", Some("1"));
        recording.steps.push(step("select", Some(json!("1"))));
        recording.requests = vec![delayed, background];
        let matches = match_requests(&recording);
        let rows = request_rows(&matches);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["step"], 1);
        assert_eq!(rows[0]["association"], json!({"offsetMs":8000, "evidence":[
            {"location":"body", "name":"filters.ids[0]", "inputStep":1, "offsetMs":8000, "finalValue":true}
        ]}));
        let report = network_report(&recording, &matches, rows.len());
        assert_eq!(report["candidates"][0]["reason"], "common-input");
        assert_eq!(report["candidates"][0]["offsetMs"], 8000);
        assert_eq!(report["candidates"][0]["evidence"][0]["name"], "page");

        recording.steps.clear();
        let mut edit = step("fill", Some(json!("DEMO-001")));
        edit.locator = Some(json!({"css":"#id"}));
        push_page_step(&mut recording, edit.clone());
        edit.at = now + Duration::from_secs(2);
        edit.value = Some(json!("DEMO-002"));
        push_page_step(&mut recording, edit);
        let mut intermediate = request("/api/suggestions");
        intermediate.at = now + Duration::from_secs(1);
        add_parameter(&mut intermediate.parameters, "search", Some("DEMO-001"));
        let mut stale = intermediate.clone();
        stale.at = now + Duration::from_secs(8);
        recording.requests = vec![intermediate, stale];
        assert_eq!(recording.steps.len(), 1);
        let matches = match_requests(&recording);
        assert_eq!(matches[0].reason, "input-changed");
        assert_eq!(match_evidence(&matches[0])[0]["offsetMs"], 1000);
        assert_eq!(matches[1].reason, "outside-action");
        assert!(match_evidence(&matches[1]).is_empty());
    }

    #[test]
    fn reports_cross_origin_search_navigation_and_unmatched_requests() {
        let now = Instant::now();
        let mut recording = Recording {
            id: String::new(),
            label: String::new(),
            origin: "https://product.example".into(),
            start_url: Url::parse("https://product.example/search").unwrap(),
            started: now,
            api: true,
            phase: Phase::Recording,
            steps: vec![
                Step {
                    kind: "fill".into(),
                    label: "编号".into(),
                    path: "/search".into(),
                    locator: None,
                    value: Some(json!("123456")),
                    at: now,
                },
                Step {
                    kind: "click".into(),
                    label: "搜索".into(),
                    path: "/search".into(),
                    locator: None,
                    value: None,
                    at: now + Duration::from_millis(100),
                },
            ],
            requests: Vec::new(),
            input_history: BTreeMap::new(),
            pending_headers: BTreeMap::new(),
            main_frame: Some("main".into()),
            finish_time: None,
            network_truncated: false,
            truncated: false,
            archive: None,
        };
        let click = now + Duration::from_millis(120);
        let mut form = Url::parse("https://product.example/").unwrap();
        form.query_pairs_mut().append_pair(
            "data",
            r#"{"filters":[{"id":123456}],"access_token":"never-record"}"#,
        );
        let post_data = form.query().unwrap();
        apply_network_event(
            &mut recording,
            REQUEST_EVENT,
            &json!({
                "type":"XHR", "requestId":"business", "request":{"method":"POST","url":"https://api.product.example/items","postData":post_data}
            }),
            click,
        );
        apply_network_event(
            &mut recording,
            RESPONSE_EVENT,
            &json!({
                "requestId":"business", "response":{"status":200.0,"mimeType":"application/json"}
            }),
            click,
        );
        apply_network_event(
            &mut recording,
            REQUEST_EVENT,
            &json!({
                "type":"Fetch", "requestId":"background","request":{"method":"GET","url":"https://analytics.example/metrics?access_token=never-record&event=never-record"}
            }),
            click,
        );
        apply_network_event(
            &mut recording,
            REQUEST_EVENT,
            &json!({
                "type":"Document", "frameId":"main","requestId":"document",
                "request":{"method":"GET","url":"https://product.example/results?id=123456"}
            }),
            click,
        );
        apply_network_event(
            &mut recording,
            URL_CHANGED_EVENT,
            &json!({
                "frameId":"main","url":"https://product.example/search?id=123456"
            }),
            click,
        );
        apply_network_event(
            &mut recording,
            REQUEST_EVENT,
            &json!({
                "type":"Document", "frameId":"iframe","requestId":"iframe",
                "request":{"method":"GET","url":"https://product.example/iframe?id=123456"}
            }),
            click,
        );
        let matches = match_requests(&recording);
        let rows = request_rows(&matches);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["step"], 2);
        assert_eq!(rows[0]["origin"], "https://api.product.example");
        assert_eq!(rows[0]["method"], "POST");
        assert_eq!(rows[0]["parameters"][0]["name"], "data.filters[0].id");
        assert_eq!(rows[0]["parameters"][0]["values"], json!(["123456"]));
        assert_eq!(rows[0]["status"], 200);
        let report = network_report(&recording, &matches, rows.len());
        assert_eq!(report["observed"], 4);
        assert_eq!(report["candidates"][0]["reason"], "input-not-matched");
        assert_eq!(report["candidates"][1]["reason"], "document");
        assert_eq!(report["candidates"][2]["reason"], "url-change");
        assert_eq!(report["candidates"][2]["queryFields"], json!(["id"]));
        assert!(!report.to_string().contains("never-record"));
        assert!(!rows[0].to_string().contains("never-record"));
    }

    #[test]
    fn api_baseline_matches_zero_stock_but_requires_field_and_business_success() {
        let expected = json!({"id":"DEMO-001", "name":"Product", "stock":0});
        let mut response = json!({"status":200, "data":{"ok":true, "product":expected}});
        assert!(matching_product(&response, &expected));
        response["data"]["product"]["stock"] = Value::Null;
        assert!(!matching_product(&response, &expected));
        response["data"]["product"]["stock"] = json!(0);
        response["data"]["ok"] = json!(false);
        assert!(!matching_product(&response, &expected));
    }
}
