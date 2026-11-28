use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum FileAction {
    Open,
    OpenWith,
    Reveal,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum FileTarget {
    File {
        path: String,
        session_id: Option<String>,
    },
    Recording {
        session_id: String,
        recording_id: String,
    },
}

#[tauri::command]
pub(crate) async fn desktop_file_action(
    webview: tauri::Webview,
    action: FileAction,
    target: FileTarget,
) -> Result<(), String> {
    if webview.label() != crate::CONTENT_LABEL
        || !webview.url().is_ok_and(|url| {
            url.scheme() == "http"
                && url.host_str() == Some("127.0.0.1")
                && url.port() == Some(8080)
        })
    {
        return Err("仅 Eureka 本机界面可使用文件菜单。".into());
    }

    #[cfg(windows)]
    return windows_impl::run(webview, action, target).await;
    #[cfg(not(windows))]
    {
        let _ = (action, target);
        Err("此文件操作需要 Windows 桌面端。".into())
    }
}

#[cfg(windows)]
mod windows_impl {
    use super::{FileAction, FileTarget};
    use std::path::{Component, Path, PathBuf, Prefix};
    use std::time::Duration;
    use tauri::Manager;
    use windows::Win32::{
        Foundation::HWND,
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::{
            ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, SHOpenWithDialog, ShellExecuteW,
            OAIF_EXEC, OPENASINFO,
        },
        UI::WindowsAndMessaging::SW_SHOWNORMAL,
    };
    use windows_core::PCWSTR;

    const BASE: &str = "http://127.0.0.1:8080/";
    const RECORDING_LIMIT: usize = 2 * 1024 * 1024;
    const UNAVAILABLE: &str = "文件不存在或无法打开。";

    fn parse_id(id: &str) -> Result<uuid::Uuid, String> {
        uuid::Uuid::parse_str(id).map_err(|_| "会话或录制编号无效。".into())
    }

    fn workspace_file_url(path: &str, session_id: Option<&str>) -> Result<tauri::Url, String> {
        let file = Path::new(path);
        if !file.is_absolute()
            || !matches!(file.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
            || path.chars().any(char::is_control)
            || path[2..].contains(':')
        {
            return Err("请选择本机磁盘上的文件。".into());
        }
        let mut url = tauri::Url::parse(BASE).expect("valid loopback URL");
        url.path_segments_mut()
            .expect("hierarchical loopback URL")
            .extend(["api", "files"])
            .extend(
                path.split(['/', '\\'])
                    .filter(|segment| !segment.is_empty()),
            );
        url.query_pairs_mut().append_pair("type", "meta");
        if let Some(id) = session_id {
            url.query_pairs_mut()
                .append_pair("sessionId", &parse_id(id)?.to_string());
        }
        Ok(url)
    }

    fn local_session_header<'a>(cookies: impl Iterator<Item = (&'a str, &'a str)>) -> String {
        cookies
            .filter(|(name, _)| {
                matches!(*name, "eureka_marketplace_session" | "eureka_guest_session")
            })
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    async fn get(
        webview: &tauri::Webview,
        client: &reqwest::Client,
        url: tauri::Url,
    ) -> Result<reqwest::Response, String> {
        if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port() != Some(8080)
        {
            return Err(UNAVAILABLE.into());
        }
        // Use only the main WebView's Eureka login for this loopback request.
        let cookies = webview
            .cookies_for_url(url.clone())
            .map_err(|_| "无法读取 Eureka 登录状态。")?;
        let cookie =
            local_session_header(cookies.iter().map(|cookie| (cookie.name(), cookie.value())));
        let mut request = client.get(url);
        if !cookie.is_empty() {
            request = request.header(reqwest::header::COOKIE, cookie);
        }
        let response = request
            .send()
            .await
            .map_err(|_| "无法连接 Eureka 本地服务。")?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err("Eureka 登录状态已失效，请登录后重试。".into());
        }
        if response.status() == reqwest::StatusCode::FORBIDDEN {
            return Err("当前会话无权打开此文件。".into());
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok());
        if response.status() != reqwest::StatusCode::OK
            || !content_type
                .is_some_and(|value| value.split(';').next() == Some("application/json"))
        {
            return Err(UNAVAILABLE.into());
        }
        Ok(response)
    }

    pub(super) async fn run(
        webview: tauri::Webview,
        action: FileAction,
        target: FileTarget,
    ) -> Result<(), String> {
        let owner = webview.window().hwnd().map_err(|_| "窗口不可用。")?.0 as usize;
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| UNAVAILABLE)?;
        let (path, recording) = match target {
            FileTarget::File { path, session_id } => {
                get(
                    &webview,
                    &client,
                    workspace_file_url(&path, session_id.as_deref())?,
                )
                .await?;
                (PathBuf::from(path), None)
            }
            FileTarget::Recording {
                session_id,
                recording_id,
            } => {
                let session_id = parse_id(&session_id)?;
                let recording_id = parse_id(&recording_id)?;
                let url = tauri::Url::parse(&format!(
                    "{BASE}api/sessions/{session_id}/recordings/{recording_id}"
                ))
                .map_err(|_| UNAVAILABLE)?;
                let mut response = get(&webview, &client, url).await?;
                let mut bytes = Vec::new();
                while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
                    if bytes.len() + chunk.len() > RECORDING_LIMIT {
                        return Err("录制文件超过大小限制。".into());
                    }
                    bytes.extend_from_slice(&chunk);
                }
                let path = webview
                    .app_handle()
                    .path()
                    .app_cache_dir()
                    .map_err(|_| UNAVAILABLE)?
                    .join("recording-exports")
                    .join(session_id.to_string())
                    .join(format!("recording-{recording_id}.json"));
                (path, Some(bytes))
            }
        };
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(bytes) = recording {
                std::fs::create_dir_all(path.parent().ok_or(UNAVAILABLE)?)
                    .map_err(|_| UNAVAILABLE)?;
                crate::save_file::write_chosen_file(&path, &bytes).map_err(|_| UNAVAILABLE)?;
            }
            show_file(&path, action, owner)
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }

    fn show_file(path: &Path, action: FileAction, owner: usize) -> Result<(), String> {
        let path = path.canonicalize().map_err(|_| UNAVAILABLE)?;
        if !path.is_file()
            || !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err(UNAVAILABLE.into());
        }
        let text = path.to_str().ok_or(UNAVAILABLE)?;
        let name: Vec<u16> = text
            .strip_prefix(r"\\?\")
            .unwrap_or(text)
            .encode_utf16()
            .chain([0])
            .collect();
        let name = PCWSTR(name.as_ptr());
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|_| UNAVAILABLE)?;
            let result = match action {
                FileAction::Open => {
                    // A null verb uses the default association registered in Windows.
                    let code = ShellExecuteW(
                        Some(HWND(owner as _)),
                        PCWSTR::null(),
                        name,
                        PCWSTR::null(),
                        PCWSTR::null(),
                        SW_SHOWNORMAL,
                    )
                    .0 as usize;
                    if code > 32 {
                        Ok(())
                    } else if code == 31 {
                        Err("Windows 没有为此类型设置默认应用，请使用「打开方式」。".to_string())
                    } else {
                        Err(format!("Windows 无法打开文件（错误 {code}）。"))
                    }
                }
                FileAction::OpenWith => {
                    let options = OPENASINFO {
                        pcszFile: name,
                        pcszClass: PCWSTR::null(),
                        oaifInFlags: OAIF_EXEC,
                    };
                    SHOpenWithDialog(Some(HWND(owner as _)), &options)
                        .or_else(|error| {
                            // Closing the picker is a normal outcome.
                            if matches!(error.code().0 as u32, 0x800704C7 | 0x80004004) {
                                Ok(())
                            } else {
                                Err(error)
                            }
                        })
                        .map_err(|error| format!("无法显示 Windows 的打开方式：{}", error.code()))
                }
                FileAction::Reveal => {
                    let item = ILCreateFromPathW(name);
                    if item.is_null() {
                        CoUninitialize();
                        return Err("资源管理器无法定位此文件。".into());
                    }
                    let result = SHOpenFolderAndSelectItems(item, None, 0);
                    ILFree(Some(item));
                    result.map_err(|error| format!("无法在资源管理器中打开：{}", error.code()))
                }
            };
            CoUninitialize();
            result
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn authorizes_workspace_paths_through_the_file_metadata_route() {
            let id = "00000000-0000-4000-8000-000000000001";
            let url = workspace_file_url(r"E:\My Reports\report#1.json", Some(id)).unwrap();
            assert_eq!(url.path(), "/api/files/E:/My%20Reports/report%231.json");
            assert_eq!(
                url.query(),
                Some(format!("type=meta&sessionId={id}").as_str())
            );
        }

        #[test]
        fn rejects_paths_that_are_not_local_disk_files() {
            for path in [
                r"relative\file.json",
                r"\\server\share\file.json",
                r"\\.\COM1",
                r"E:\file.json:stream",
            ] {
                assert!(workspace_file_url(path, None).is_err(), "{path}");
            }
        }

        #[test]
        fn local_file_requests_forward_only_eureka_session_cookies() {
            let cookies = [
                ("eureka_guest_session", "1"),
                ("_m_h5_tk", "omitted"),
                ("eureka_marketplace_session", "test-session"),
            ];
            assert_eq!(
                local_session_header(cookies.into_iter()),
                "eureka_guest_session=1; eureka_marketplace_session=test-session"
            );
        }
    }
}
