use super::{FINISHED_EVENT, FAILED_EVENT, REQUEST_EVENT, REQUEST_EXTRA_EVENT, RESPONSE_EVENT, URL_CHANGED_EVENT};
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}};
use tauri::Url;

pub const BODY_LIMIT: usize = 16 * 1024 * 1024;
pub const REDACTED: &str = "<eureka:credential>";
pub const RESPONSE_EXTRA: &str = "Network.responseReceivedExtraInfo";

fn credential_name(name: &str) -> bool {
    let key: String = name.to_ascii_lowercase().chars().filter(|ch| ch.is_ascii_alphanumeric()).collect();
    matches!(key.as_str(), "cookie" | "setcookie" | "authorization" | "proxyauthorization" |
        "password" | "passwd" | "clientsecret" | "apisecret" | "apikey" | "xapikey" |
        "accesstoken" | "refreshtoken" | "idtoken" | "authtoken" | "xauthtoken" | "sessiontoken" |
        "csrftoken" | "xcsrftoken" | "xsrftoken" | "xxsrftoken" | "otp" | "verificationcode" |
        "sign" | "signature" | "xsign" | "xsignature" | "requestsignature" | "xrequestsignature" |
        "xamzsignature" | "xamzcredential" | "xamzsecuritytoken" | "xgoogsignature" |
        "sessionid" | "authcode" | "mh5tk" | "mh5tkenc")
        || matches!(name, "密码" | "验证码" | "访问令牌")
}

fn credential_text(text: &str) -> bool {
    let text = text.trim();
    text.get(..7).is_some_and(|prefix| prefix.eq_ignore_ascii_case("bearer "))
        || text.starts_with("eyJ") && text.split('.').count() == 3
            && text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn scrub_value(value: &mut Value) -> bool {
    match value {
        Value::Object(fields) => {
            let mut changed = false;
            for (name, value) in fields {
                if credential_name(name) { *value = json!(REDACTED); changed = true; }
                else { changed |= scrub_value(value); }
            }
            changed
        }
        Value::Array(values) => values.iter_mut().fold(false, |changed, value| scrub_value(value) || changed),
        Value::String(text) => {
            if let Some(clean) = scrub_text(text) { *text = clean; true } else { false }
        }
        _ => false,
    }
}

fn scrub_text(text: &str) -> Option<String> {
    if credential_text(text) { return Some(REDACTED.into()); }
    let trimmed = text.trim_start();
    if trimmed.starts_with(['{', '[']) {
        let mut value = serde_json::from_str::<Value>(text).ok()?;
        return scrub_value(&mut value).then(|| value.to_string());
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let safe = safe_url(trimmed)?;
        return (safe != trimmed).then_some(safe);
    }
    None
}

fn scrub_pairs(pairs: impl Iterator<Item = (String, String)>) -> Option<Vec<(String, String)>> {
    let mut changed = false;
    let kept = pairs.map(|(key, mut value)| {
        if credential_name(&key) { value = REDACTED.into(); changed = true; }
        else if let Some(clean) = scrub_text(&value) { value = clean; changed = true; }
        (key, value)
    }).collect();
    changed.then_some(kept)
}

pub fn safe_url(text: &str) -> Option<String> {
    let mut url = Url::parse(text).ok()?;
    if !matches!(url.scheme(), "http" | "https" | "ws" | "wss") {
        return Some(format!("{}:[浏览器资源]", url.scheme()));
    }
    let has_credentials = !url.username().is_empty() || url.password().is_some();
    let has_fragment = url.fragment().is_some();
    let pairs = scrub_pairs(url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())));
    if !has_credentials && !has_fragment && pairs.is_none() { return Some(text.into()); }
    if has_credentials { url.set_password(None).ok()?; url.set_username("").ok()?; }
    url.set_fragment(None);
    if let Some(pairs) = pairs { url.query_pairs_mut().clear().extend_pairs(pairs); }
    Some(url.into())
}

pub fn safe_headers(value: &Value) -> Vec<(String, String)> {
    value.as_object().into_iter().flatten().filter_map(|(name, value)| {
        let text = value.as_str()?;
        let safe = if credential_name(name) { REDACTED.into() }
        else if name.eq_ignore_ascii_case("location") && text.starts_with('/') {
            safe_url(&format!("https://location.invalid{text}")).and_then(|url| url.strip_prefix("https://location.invalid").map(str::to_owned)).unwrap_or_else(|| "[已隐藏]".into())
        } else { scrub_text(text).unwrap_or_else(|| text.into()) };
        Some((name.to_ascii_lowercase(), safe))
    }).collect()
}

pub fn body_value(bytes: Vec<u8>, content_type: &str) -> Result<Value, &'static str> {
    if bytes.len() > BODY_LIMIT { return Err("正文超过桌面单体大小上限（16 MiB）"); }
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => return Ok(json!({"encoding":"base64", "content":base64::engine::general_purpose::STANDARD.encode(error.as_bytes())})),
    };
    let safe = if content_type.contains("application/x-www-form-urlencoded") {
        let mut form = Url::parse("https://form.invalid/").expect("static URL");
        // The form body is an encoded list of pairs, including repeated names.
        form.set_query(Some(&text));
        let pairs = scrub_pairs(form.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())));
        pairs.map(|pairs| { form.query_pairs_mut().clear().extend_pairs(pairs); form.query().unwrap_or_default().to_owned() })
    } else if content_type.contains("multipart/form-data") {
        return Err("浏览器未提供可安全重用的上传正文");
    } else if let Some(clean) = scrub_text(&text) { Some(clean) }
    else if text.trim_start().starts_with(['{', '[']) { None }
    else { Some(super::redact_text_fields(&text, credential_name, REDACTED)) };
    Ok(json!({"encoding":"text", "content":safe.unwrap_or(text)}))
}

#[derive(Clone)]
pub enum BodyWork {
    Request { request: String, index: usize, content_type: String },
    Response { request: String, index: usize, content_type: String },
}

#[derive(Default)]
struct Exchange {
    index: usize,
    body: bool,
    status: Option<u64>,
    content_type: String,
    ended: bool,
    response_headers: Vec<(String, String)>,
    request_headers: Vec<(String, String)>,
    response_issue: Option<&'static str>,
    target: bool,
    offset: u128,
}

#[derive(Deserialize)]
pub struct PageTarget { method: String, url: Url }

impl PageTarget {
    fn matches(&self, method: &str, url: &str) -> bool {
        self.method == method && Url::parse(url).is_ok_and(|url| url.origin() == self.url.origin() && url.path() == self.url.path())
    }
}

pub struct Capture {
    path: PathBuf,
    count: usize,
    active: HashMap<String, Exchange>,
    early_headers: HashMap<String, Vec<(String, String)>>,
    pending: usize,
    issue: Option<&'static str>,
    target: Option<PageTarget>,
}

fn write_json(path: &Path, name: &str, value: &Value) -> Result<(), String> {
    let temporary = path.join(format!(".{name}.part"));
    std::fs::write(&temporary, value.to_string()).and_then(|()| std::fs::rename(&temporary, path.join(name)))
        .map_err(|_| "无法写入录制暂存文件".into())
}

fn merge_headers(target: &mut Vec<(String, String)>, additional: Vec<(String, String)>) {
    for (key, value) in additional {
        if let Some(existing) = target.iter_mut().find(|(name, _)| name == &key) { existing.1 = value; }
        else { target.push((key, value)); }
    }
}

fn header_type(headers: &[(String, String)]) -> String {
    headers.iter().find(|(name, _)| name == "content-type").map(|(_, value)| value.clone()).unwrap_or_default()
}

impl Capture {
    pub fn new(path: PathBuf) -> Result<Self, String> {
        if !path.is_absolute() || !path.is_dir() || !path.file_name().and_then(|value| value.to_str()).is_some_and(|value| value.starts_with(".pending-") && value.ends_with(".archive")) {
            return Err("录制暂存位置无效".into());
        }
        Ok(Self { path, count: 0, active: HashMap::new(), early_headers: HashMap::new(), pending: 0, issue: None, target: None })
    }

    pub fn expect(&mut self, target: PageTarget) { self.target = Some(target); }

    fn write(&mut self, name: &str, value: &Value) {
        if write_json(&self.path, name, value).is_err() { self.issue = Some("本地存储写入失败，部分内容未保存"); }
    }

    pub fn steps(&mut self, steps: Value) { self.write("steps.json", &steps); }

    pub fn ready_to_finish(&self) -> bool { self.pending == 0 && self.active.values().all(|row| row.ended) }

    pub fn target_finished_since(&self, action_offset: u128) -> bool {
        self.active.values().filter(|row| row.target && row.offset >= action_offset)
            .max_by_key(|row| row.index).is_some_and(|row| row.ended)
            && self.pending == 0
    }

    pub fn seal(&mut self, interrupted: bool) {
        for row in self.active.values_mut() {
            if !row.ended { row.response_issue = Some("结束采集时请求尚未完成"); }
            else if row.body && row.response_issue.is_none() && !self.path.join(format!("response-{}.body.json", row.index)).is_file() {
                row.response_issue = Some("结束采集时浏览器正文尚未取回");
            }
            if !row.ended || row.response_issue.is_some() {
                let _ = write_json(&self.path, &format!("response-{}.json", row.index), &Self::response(row));
            }
        }
        self.write("state.json", &json!({"status":if interrupted { "interrupted" } else { "complete" }, "count":self.count, "issue":self.issue}));
    }

    fn response(row: &Exchange) -> Value {
        json!({"status":row.status, "responseHeaders":row.response_headers, "responseIssue":row.response_issue})
    }

    pub fn event(&mut self, event: &str, data: &Value, offset: u128, finishing: bool) -> Option<BodyWork> {
        let id = data["requestId"].as_str().unwrap_or_default();
        if event == URL_CHANGED_EVENT { return None; }
        if id.is_empty() { return None; }
        if event == REQUEST_EVENT {
            if let Some(redirect) = data.get("redirectResponse") {
                if let Some(mut previous) = self.active.remove(id) {
                    previous.status = http_status(&redirect["status"]);
                    previous.response_headers = safe_headers(&redirect["headers"]);
                    let mut response = Self::response(&previous);
                    response["redirected"] = json!(true);
                    response["responseIssue"] = json!("录制请求发生跳转，浏览器未保留该段正文");
                    self.write(&format!("response-{}.json", previous.index), &response);
                }
            }
            if finishing { return None; }
            let request = &data["request"];
            let url = request["url"].as_str().and_then(safe_url)?;
            let method = request["method"].as_str()?;
            let kind = data["type"].as_str().unwrap_or("Other");
            self.count += 1;
            let index = self.count;
            let mut headers = safe_headers(&request["headers"]);
            if let Some(additional) = self.early_headers.remove(id) { merge_headers(&mut headers, additional); }
            let expected = request["hasPostData"] == true || request["postData"].is_string();
            let content_type = header_type(&headers);
            let initiator = request_initiator(&data["initiator"]);
            self.write(&format!("request-{index}.json"), &json!({"index":index,"kind":kind,"method":method,"url":url,
                "offsetMs":offset,"headers":headers,"bodyExpected":expected,"initiator":initiator}));
            let target = self.target.as_ref().is_some_and(|target| target.matches(method, &url));
            let body = self.target.as_ref().map_or_else(
                || !matches!(kind, "Image" | "Font" | "Stylesheet" | "Media" | "Manifest" | "Ping" | "Preflight"),
                |_| target,
            );
            self.active.insert(id.into(), Exchange { index, offset, target, body, request_headers: headers, ..Exchange::default() });
            if let Some(text) = request["postData"].as_str() {
                let result = body_value(text.as_bytes().to_vec(), &content_type);
                self.complete_body(&BodyWork::Request { request: id.into(), index, content_type }, result, false);
            } else if expected {
                self.pending += 1;
                return Some(BodyWork::Request { request: id.into(), index, content_type });
            }
            return None;
        }
        if event == REQUEST_EXTRA_EVENT {
            let additional = safe_headers(&data["headers"]);
            if let Some(row) = self.active.get_mut(id) {
                merge_headers(&mut row.request_headers, additional);
                let index = row.index;
                let headers = row.request_headers.clone();
                self.write(&format!("headers-{index}.json"), &json!(headers));
            } else if !finishing { self.early_headers.insert(id.into(), additional); }
            return None;
        }
        let row = self.active.get_mut(id)?;
        let index = row.index;
        let mut work = None;
        match event {
            RESPONSE_EVENT => {
                row.status = http_status(&data["response"]["status"]);
                row.content_type = data["response"]["mimeType"].as_str().unwrap_or_default().into();
                merge_headers(&mut row.response_headers, safe_headers(&data["response"]["headers"]));
            }
            RESPONSE_EXTRA => {
                merge_headers(&mut row.response_headers, safe_headers(&data["headers"]));
                if let Some(status) = http_status(&data["statusCode"]) { row.status = Some(status); }
            }
            FINISHED_EVENT => {
                row.ended = true;
                if row.body && !matches!(row.status, Some(204 | 304)) {
                    self.pending += 1;
                    work = Some(BodyWork::Response { request: id.into(), index, content_type: row.content_type.clone() });
                } else { row.response_issue = Some("此请求没有需要保存的正文"); }
            }
            FAILED_EVENT => { row.ended = true; row.response_issue = Some("浏览器报告请求未完成"); }
            _ => return None,
        }
        let response = Self::response(row);
        self.write(&format!("response-{index}.json"), &response);
        work
    }

    pub fn complete_body(&mut self, work: &BodyWork, result: Result<Value, &'static str>, was_pending: bool) {
        if was_pending { self.pending = self.pending.saturating_sub(1); }
        let (index, kind) = match work {
            BodyWork::Request { index, .. } => (*index, "request"),
            BodyWork::Response { index, request, .. } => {
                if let Some(row) = self.active.get_mut(request).filter(|row| row.index == *index) {
                    row.response_issue = result.as_ref().err().copied();
                    let response = Self::response(row);
                    self.write(&format!("response-{index}.json"), &response);
                }
                (*index, "response")
            }
        };
        match result {
            Ok(value) => self.write(&format!("{kind}-{index}.body.json"), &value),
            Err(issue) => self.write(&format!("{kind}-{index}.issue.json"), &json!({"issue":issue})),
        }
    }
}

fn request_initiator(value: &Value) -> Option<Value> {
    let kind = value["type"].as_str()?;
    let mut scripts = Vec::new();
    let mut add = |url: &Value| {
        if let Some(url) = url.as_str().and_then(safe_url).filter(|url| url.starts_with("http://") || url.starts_with("https://")) {
            if !scripts.contains(&url) { scripts.push(url); }
        }
    };
    add(&value["url"]);
    let mut stack = &value["stack"];
    while let Some(frames) = stack["callFrames"].as_array() {
        for frame in frames { add(&frame["url"]); }
        stack = &stack["parent"];
    }
    Some(json!({"type":kind,"scripts":scripts}))
}

fn http_status(value: &Value) -> Option<u64> { super::http_status(value) }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplayRequest {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    signature_app_key: Option<String>,
    signing: Option<Signing>,
}

#[derive(Deserialize)]
struct Signing {
    target: SignatureTarget,
    parts: Vec<Option<String>>,
}

#[derive(Deserialize)]
struct SignatureTarget { location: String, name: String }

fn application_signature(parts: &[Option<String>], body: &[u8]) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    if parts.is_empty() { return Err("签名缺少依据字段".into()); }
    let mut hasher = Sha256::new();
    for part in parts {
        if part.as_deref().is_some_and(|part| part.contains(REDACTED) || credential_text(part)) {
            return Err("缺少签名所需的业务值".into());
        }
        hasher.update(part.as_ref().map_or(body, |value| value.as_bytes()));
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn set_application_signature(signing: &Signing, url: &mut Url, headers: &mut [(String, String)], body: &[u8]) -> Result<(String, Option<String>), String> {
    let SignatureTarget { location, name } = &signing.target;
    let key: String = name.to_ascii_lowercase().chars().filter(|ch| ch.is_ascii_alphanumeric()).collect();
    let is_signature = matches!(key.as_str(), "sign" | "signature" | "xsign" | "xsignature" | "requestsignature" | "xrequestsignature" | "xamzsignature" | "xgoogsignature");
    if name.is_empty() || credential_name(name) && !is_signature { return Err("签名不能覆盖登录凭证".into()); }
    let digest = application_signature(&signing.parts, body)?;
    match location.as_str() {
        "query" => {
            let mut pairs: Vec<_> = url.query_pairs().into_owned().collect();
            let mut targets = pairs.iter_mut().filter(|(key, _)| key == name);
            let Some((_, value)) = targets.next() else { return Err("签名字段已缺失".into()); };
            if targets.next().is_some() || value != REDACTED { return Err("签名字段必须是唯一占位符".into()); }
            *value = digest.clone();
            url.query_pairs_mut().clear().extend_pairs(pairs);
            Ok((digest, None))
        }
        "header" => {
            if matches!(name.as_str(), "host" | "origin" | "connection" | "content-length" | "transfer-encoding" | "upgrade" | "accept-encoding")
                || name.starts_with("proxy-") || name.starts_with(':') {
                return Err("签名不能覆盖保留请求头".into());
            }
            let mut targets = headers.iter_mut().filter(|(key, _)| key == name);
            let Some((_, value)) = targets.next() else { return Err("签名请求头已缺失".into()); };
            if targets.next().is_some() || value != REDACTED { return Err("签名请求头必须是唯一占位符".into()); }
            *value = digest.clone();
            Ok((digest, Some(name.clone())))
        }
        _ => Err("签名目标无效".into()),
    }
}

#[derive(Deserialize)]
struct SavedBody { encoding: String, content: String }

pub async fn replay_exchange(view: &tauri::Webview, input: &Value, check: impl Fn() -> Result<(), String>) -> Result<Value, String> {
    let path = PathBuf::from(input["directory"].as_str().ok_or("缺少回放暂存目录")?);
    let index: usize = input["index"].as_u64().filter(|index| *index > 0).and_then(|index| index.try_into().ok()).ok_or("回放请求编号无效")?;
    if !path.is_absolute() || !path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with(".pending-") && name.ends_with(".archive")) {
        return Err("回放暂存目录无效".into());
    }
    let mut failure = crate::automation_session_request::ReplayFailure::new();
    let mut response_headers = Vec::new();
    let result = transport(view, &path, index, check, &mut failure, &mut response_headers).await;
    let status = failure.status;
    let issue = result.as_ref().err();
    let diagnostic = result.is_err().then_some(&failure);
    let row = json!({"status":status,"responseHeaders":response_headers,"responseIssue":issue,"failure":diagnostic});
    write_json(&path, &format!("response-{index}.json"), &row)?;
    let captured = path.join(format!("response-{index}.body.json")).is_file();
    Ok(if failure.stage == "session" || issue.is_some_and(|issue| issue.starts_with("请回到录制网站")) {
        json!({"needsLogin":true,"message":issue,"failure":diagnostic})
    } else {
        json!({"archived":true,"status":status,"captured":captured,"issue":issue,"failure":diagnostic})
    })
}

async fn transport(view: &tauri::Webview, path: &Path, index: usize, check: impl Fn() -> Result<(), String>, failure: &mut crate::automation_session_request::ReplayFailure, response_headers: &mut Vec<(String, String)>) -> Result<(), String> {
    use crate::automation_session_request as transport;
    use reqwest::header;
    check()?;
    failure.stage = "prepare";
    let raw = std::fs::read(path.join(format!("request-{index}.json"))).map_err(|_| "无法读取回放请求")?;
    let mut request: ReplayRequest = serde_json::from_slice(&raw).map_err(|_| "回放请求格式无效")?;
    let signed = request.signature_app_key.is_some();
    let mut url = super::destination(&request.url)?;
    let mut body = match std::fs::read(path.join(format!("request-{index}.body.json"))) {
        Ok(raw) => {
            let saved: SavedBody = serde_json::from_slice(&raw).map_err(|_| "回放正文格式无效")?;
            if saved.encoding == "base64" { base64::engine::general_purpose::STANDARD.decode(saved.content).map_err(|_| "回放正文解码失败")? }
            else { saved.content.into_bytes() }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(_) => return Err("无法读取回放正文".into()),
    };
    if body.len() > BODY_LIMIT { return Err("回放正文超过桌面单体大小上限".into()); }
    let cookies = view.cookies_for_url(url.clone()).map_err(|_| "无法读取当前浏览环境的登录态")?;
    let cookies: Vec<_> = cookies.iter().filter(|cookie| url.scheme() == "https" || cookie.secure() != Some(true)).collect();
    let mut secrets: Vec<_> = cookies.iter().map(|cookie| cookie.value().to_owned()).collect();
    let mut generated_header = None;
    if let Some(signing) = &request.signing {
        if signed { return Err("不能同时使用两种签名方式".into()); }
        let (digest, header) = set_application_signature(signing, &mut url, &mut request.headers, &body)?;
        secrets.push(digest);
        generated_header = header;
    }
    if let Some(app_key) = &request.signature_app_key {
        let host = url.host_str().unwrap_or_default();
        if url.scheme() != "https" || !url.path().starts_with("/h5/mtop.")
            || !["taobao.com", "tmall.com"].iter().any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
            || app_key.is_empty() || !app_key.bytes().all(|b| b.is_ascii_digit()) { return Err("该请求没有已知的签名生成方式".into()); }
        let mut form = Url::parse("https://form.invalid/").expect("static URL");
        form.set_query(std::str::from_utf8(&body).ok());
        let values: Vec<_> = form.query_pairs().chain(url.query_pairs()).filter(|(name, _)| name == "data").map(|(_, value)| value.into_owned()).collect();
        if values.len() != 1 { return Err("签名请求缺少唯一的 data 参数".into()); }
        let token = cookies.iter().find(|cookie| cookie.name() == "_m_h5_tk").and_then(|cookie| cookie.value().split('_').next()).filter(|token| !token.is_empty());
        let Some(token) = token else { failure.stage = "session"; return Err("请在侧栏登录录制网站".into()); };
        let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "本机时间无效")?.as_millis().to_string();
        let signature = transport::mtop_md5(&format!("{token}&{timestamp}&{app_key}&{}", values[0]))?;
        secrets.extend([token.to_owned(), signature.clone()]);
        let pairs: Vec<_> = url.query_pairs().filter(|(name, _)| !matches!(name.as_ref(), "t" | "appKey" | "sign")).map(|(name, value)| (name.into_owned(), value.into_owned())).collect();
        url.query_pairs_mut().clear().extend_pairs(pairs).append_pair("t", &timestamp).append_pair("appKey", app_key).append_pair("sign", &signature);
    }
    if url.query_pairs().any(|(_, v)| v.contains(REDACTED)) || std::str::from_utf8(&body).is_ok_and(|v| v.contains(REDACTED) || v.contains("%3Ceureka%3Acredential%3E")) {
        return Err("请求包含未能在运行时取得的凭证".into());
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|_| "请求方法无效")?;
    if matches!(method, reqwest::Method::CONNECT | reqwest::Method::TRACE) { return Err("此方法与只读查询不兼容".into()); }
    let mut builder = transport::client()?.request(method, url.clone());
    for (name, value) in request.headers {
        if matches!(name.as_str(), "host" | "content-length" | "connection" | "transfer-encoding" | "upgrade" | "accept-encoding" | "cookie") || name.starts_with(':') || name.starts_with("proxy-") { continue; }
        if value.contains(REDACTED) || credential_name(&name) && generated_header.as_ref() != Some(&name) {
            return Err(format!("请求头 {name} 的凭证需要网站提供的运行时能力"));
        }
        builder = builder.header(name, value);
    }
    if !cookies.is_empty() { builder = builder.header(header::COOKIE, cookies.iter().map(|cookie| format!("{}={}", cookie.name(), cookie.value())).collect::<Vec<_>>().join("; ")); }
    if !body.is_empty() { builder = builder.body(std::mem::take(&mut body)); }
    let request = builder.build().map_err(|_| "回放请求格式无效")?;
    check()?;
    failure.stage = "transport";
    failure.dispatched = None;
    let response = transport::send_checked(request, &check).await?;
    let status = response.status().as_u16();
    failure.observe_response(&url, status, response.headers());
    let raw_headers = Value::Object(response.headers().iter().filter_map(|(name, value)| value.to_str().ok().map(|value| (name.to_string(), json!(value)))).collect());
    *response_headers = safe_headers(&raw_headers);
    if (300..400).contains(&status) {
        for (_, value) in response_headers.iter_mut().filter(|(key, _)| key == "location") { *value = "[见脱敏跳转诊断]".into(); }
    }
    let cookie_update = transport::update_browser_cookies(view, &url, response.headers(), &mut secrets);
    let content_type = header_type(response_headers);
    let mut bytes = transport::read_response_limited(response, BODY_LIMIT).await?;
    if let Ok(text) = std::str::from_utf8(&bytes) {
        let mut sanitized = text.to_owned();
        for secret in secrets.iter().filter(|secret| secret.len() >= 8) { sanitized = sanitized.replace(secret, REDACTED); }
        bytes = sanitized.into_bytes();
    }
    let mtop_login = signed && serde_json::from_slice::<Value>(&bytes).ok().is_some_and(|body| transport::mtop_login_required(&body));
    let saved = body_value(bytes, &content_type)?;
    write_json(path, &format!("response-{index}.body.json"), &saved)?;
    if mtop_login { failure.stage = "session"; return Err("请在侧栏完成登录后继续".into()); }
    if !(200..300).contains(&status) { return Err(format!("API 返回 HTTP {status}")); }
    cookie_update?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_are_readable_and_initiator_urls_are_scrubbed() {
        let path = std::env::temp_dir().join(format!(".pending-{}.archive", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let mut capture = Capture::new(path.clone()).unwrap();
        capture.event(REQUEST_EVENT, &json!({"requestId":"script","type":"Script",
            "request":{"url":"https://site.example/site.js","method":"GET"}}), 3, false);
        capture.event(RESPONSE_EVENT, &json!({"requestId":"script","response":{"status":200,"mimeType":"text/javascript"}}), 4, false);
        let work = capture.event(FINISHED_EVENT, &json!({"requestId":"script"}), 7, false).unwrap();
        let script = b"function query(id) { return fetch('/search?id=' + id); }";
        capture.complete_body(&work, body_value(script.to_vec(), "text/javascript"), true);
        capture.event(REQUEST_EVENT, &json!({"requestId":"query","type":"Fetch",
            "initiator":{"type":"script","stack":{"callFrames":[{"url":"https://site.example/site.js"}],
                "parent":{"callFrames":[{"url":"https://site.example/other.js?token=public&access_token=private"}]}}},
            "request":{"url":"https://site.example/search?id=1","method":"GET","headers":{"X-Signature":"private"}}}), 11, false);
        capture.event(RESPONSE_EVENT, &json!({"requestId":"query","response":{"status":200,"mimeType":"application/json"}}), 12, false);
        assert!(capture.event(FINISHED_EVENT, &json!({"requestId":"query"}), 13, false).is_some());
        capture.seal(false);
        let load = |name: &str| serde_json::from_slice::<Value>(&std::fs::read(path.join(name)).unwrap()).unwrap();
        assert_eq!(load("response-1.body.json")["content"], std::str::from_utf8(script).unwrap());
        let query = load("request-2.json");
        assert_eq!(query["initiator"]["scripts"][0], "https://site.example/site.js");
        assert!(!query.to_string().contains("private"));
        assert_eq!(query["headers"][0][1], REDACTED);
        assert_eq!(load("response-2.json")["responseIssue"], "结束采集时浏览器正文尚未取回");
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn signs_wire_body_and_replaces_only_the_recorded_field() {
        let mut url = Url::parse("https://site.example/search?tag=a&tag=b").unwrap();
        let mut headers = vec![("x-signature".into(), REDACTED.into()), ("x-tenant".into(), "tenant".into())];
        let signing = Signing {
            target: SignatureTarget { location: "header".into(), name: "x-signature".into() },
            parts: vec![Some("a".into()), None, Some("c".into())],
        };
        let (signature, header) = set_application_signature(&signing, &mut url, &mut headers, b"b").unwrap();
        assert_eq!(signature, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(header.as_deref(), Some("x-signature"));
        assert_eq!(headers[0].1, signature);
        assert_eq!(headers[1].1, "tenant");
        assert!(set_application_signature(&signing, &mut url, &mut headers, b"b").is_err());
        assert!(application_signature(&[Some(REDACTED.into())], b"").is_err());
    }

    #[test]
    fn page_capture_waits_for_the_scoped_response_body() {
        let path = std::env::temp_dir().join(format!(".pending-{}.archive", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let mut capture = Capture::new(path.clone()).unwrap();
        capture.expect(PageTarget { method: "POST".into(), url: Url::parse("https://site.example/search").unwrap() });
        let start = |capture: &mut Capture, id: &str, url: &str| {
            capture.event(REQUEST_EVENT, &json!({"requestId":id,"type":"Fetch","request":{"url":url,"method":"POST"}}), 12, false);
            capture.event(RESPONSE_EVENT, &json!({"requestId":id,"response":{"status":200}}), 13, false);
            capture.event(FINISHED_EVENT, &json!({"requestId":id}), 14, false)
        };
        assert!(start(&mut capture, "other", "https://other.example/search?id=9").is_none());
        assert!(!capture.target_finished_since(12));
        let work = start(&mut capture, "match", "https://site.example/search?id=9").unwrap();
        assert!(!capture.target_finished_since(12));
        capture.complete_body(&work, body_value(br#"{"id":9}"#.to_vec(), "application/json"), true);
        assert!(capture.target_finished_since(12));
        assert!(!capture.target_finished_since(13));
        capture.seal(false);
        assert!(path.join("response-2.body.json").is_file());
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn captures_startup_background_and_redirect_events_independently_of_page_steps() {
        let path = std::env::temp_dir().join(format!(".pending-{}.archive", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let mut capture = Capture::new(path.clone()).unwrap();
        assert!(capture.event(REQUEST_EVENT, &json!({"requestId":"init","type":"Fetch",
            "request":{"url":"http://catalog.example/shop?appKey=42&t=123&access_token=private-secret", "method":"GET",
            "headers":{"Cookie":"sid=private-secret","X-Shop-Id":"store-7"}}}), 10, false).is_none());
        capture.event(RESPONSE_EVENT, &json!({"requestId":"init","response":{"status":200.0,"mimeType":"application/json"}}), 50, false);
        let work = capture.event(FINISHED_EVENT, &json!({"requestId":"init"}), 60, false).unwrap();
        let body = br#"{"data":{"result":{"catalog":"store-7","cursor":"next-page"}},"access_token":"private-secret"}"#;
        capture.complete_body(&work, body_value(body.to_vec(), "application/json"), true);
        for index in 0..45 {
            capture.event(REQUEST_EVENT, &json!({"requestId":format!("asset-{index}"),"type":"Image",
                "request":{"method":"GET","url":"http://catalog.example/icon.png"}}), 8000 + index, false);
        }
        capture.event(REQUEST_EVENT, &json!({"requestId":"redirect","type":"Document","request":{"method":"GET","url":"http://catalog.example/search"}}), 9000, false);
        capture.event(REQUEST_EVENT, &json!({"requestId":"redirect","type":"Document","redirectResponse":{"status":302,"headers":{"Location":"/login?access_token=private-secret"}},
            "request":{"method":"GET","url":"http://catalog.example/login?access_token=private-secret"}}), 9050, false);
        capture.seal(true);
        let load = |file: &str| serde_json::from_slice::<Value>(&std::fs::read(path.join(file)).unwrap()).unwrap();
        let first = load("request-1.json");
        assert_eq!(first["headers"], json!([["cookie",REDACTED],["x-shop-id","store-7"]]));
        assert!(first["url"].as_str().unwrap().contains("appKey=42&t=123"));
        assert!(!first.to_string().contains("private-secret"));
        let saved = load("response-1.body.json");
        let parsed: Value = serde_json::from_str(saved["content"].as_str().unwrap()).unwrap();
        assert_eq!(parsed["data"]["result"]["cursor"], "next-page");
        assert_eq!(parsed["access_token"], REDACTED);
        assert_eq!(load("response-47.json")["status"], 302);
        assert_eq!(load("response-47.json")["redirected"], true);
        assert!(!load("response-47.json").to_string().contains("private-secret"));
        assert_eq!(load("state.json")["count"], 48);
        assert_eq!(load("state.json")["status"], "interrupted");
        std::fs::remove_dir_all(path).unwrap();
    }
}
