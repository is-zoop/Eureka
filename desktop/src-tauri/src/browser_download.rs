use std::{cell::RefCell, path::Path, sync::mpsc, time::Duration};
use tauri::{AppHandle, Emitter, Manager, Webview};
use webview2_com::{
    CoTaskMemPWSTR, DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Deferral, ICoreWebView2DownloadStartingEventArgs, ICoreWebView2_4,
        COREWEBVIEW2_DOWNLOAD_STATE, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED,
    },
    StateChangedEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};

#[path = "chat_download.rs"]
pub(crate) mod chat;

#[derive(Clone, Copy)]
pub(crate) enum Source {
    Website,
    Content,
}

struct Choice {
    args: ICoreWebView2DownloadStartingEventArgs,
    deferral: ICoreWebView2Deferral,
}

// WebView2 event arguments and deferrals stay on the UI thread. The Windows
// file dialog runs on its own STA so it can own the window without nesting the
// WebView2 event callback inside a modal message loop.
thread_local! { static CHOICE: RefCell<Option<Choice>> = const { RefCell::new(None) }; }

impl Source {
    fn allowed(self, app: &AppHandle, label: &str) -> bool {
        match self {
            Self::Website => crate::automation_browser::manual_download_allowed(app, label),
            Self::Content => app
                .get_webview(label)
                .is_some_and(|view| crate::automation_browser::trusted_caller(&view)),
        }
    }

    fn notice(self, app: &AppHandle, label: &str, message: &str, failed: bool) {
        match self {
            Self::Website => crate::automation_browser::download_notice(app, label, message),
            Self::Content if failed => {
                let _ = app.emit_to(
                    tauri::EventTarget::webview(label),
                    "desktop-browser-download-error",
                    message,
                );
            }
            Self::Content => {}
        }
    }
}

fn is_panel_download(app: &AppHandle, url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|url| {
        crate::local_service::is_origin(app, &url)
            && url.path() == "/api/browser/download"
            && url.username().is_empty()
            && url.password().is_none()
    })
}

fn filename(path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let name: String = name.chars().map(|ch| {
        if ch.is_control() || "<>:\"/\\|?*\u{202a}\u{202b}\u{202c}\u{202d}\u{202e}\u{2066}\u{2067}\u{2068}\u{2069}".contains(ch) { '_' } else { ch }
    }).collect();
    let name = name.trim().trim_end_matches(['.', ' ']);
    if name.is_empty() {
        "download".into()
    } else {
        name.into()
    }
}

pub(crate) fn install(view: &Webview, source: Source) -> Result<mpsc::Receiver<bool>, String> {
    let app = view.app_handle().clone();
    let label = view.label().to_owned();
    let owner = view
        .window()
        .hwnd()
        .map_err(|_| "无法打开文件保存对话框")?
        .0 as usize;
    let (send, receive) = mpsc::channel();
    view.with_webview(move |platform| unsafe {
        let result = (|| -> windows::core::Result<()> {
            let core: ICoreWebView2_4 = platform.controller().CoreWebView2()?.cast()?;
            let handler = DownloadStartingEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                if matches!(source, Source::Content) {
                    let mut uri = PWSTR::null();
                    args.DownloadOperation()?.Uri(&mut uri)?;
                    if !is_panel_download(&app, &CoTaskMemPWSTR::from(uri).to_string()) {
                        return Ok(());
                    }
                }
                args.SetCancel(true)?;
                args.SetHandled(true)?;
                if let (Source::Website, Some(sender)) = (source, sender) {
                    let mut url = PWSTR::null();
                    if sender.Source(&mut url).is_ok() {
                        crate::automation_browser::download_started(
                            &app,
                            &label,
                            CoTaskMemPWSTR::from(url).to_string(),
                        );
                    }
                }
                if !source.allowed(&app, &label) || CHOICE.with(|choice| choice.borrow().is_some())
                {
                    return Ok(());
                }
                let mut suggestion = PWSTR::null();
                args.ResultFilePath(&mut suggestion)?;
                let name = filename(&CoTaskMemPWSTR::from(suggestion).to_string());
                if matches!(source, Source::Website) && chat::start(&label, &args, &name)? {
                    return Ok(());
                }
                let deferral = args.GetDeferral()?;
                CHOICE.with(|choice| choice.replace(Some(Choice { args, deferral })));
                let dispatch = app.clone();
                let app = app.clone();
                let label = label.clone();
                std::thread::spawn(move || {
                    let chosen = crate::attachment_dialog::save(owner, &name);
                    let _ = dispatch
                        .run_on_main_thread(move || finish_choice(source, &app, &label, chosen));
                });
                Ok(())
            }));
            core.add_DownloadStarting(&handler, &mut 0)?;
            Ok(())
        })();
        let _ = send.send(result.is_ok());
    })
    .map_err(|_| "无法启用网页文件下载")?;
    Ok(receive)
}

pub(crate) async fn install_website(view: &Webview) -> Result<(), String> {
    let result = install(view, Source::Website)?;
    if tauri::async_runtime::spawn_blocking(move || {
        result.recv_timeout(Duration::from_secs(3)).unwrap_or(false)
    })
    .await
    .unwrap_or(false)
    {
        Ok(())
    } else {
        Err("无法启用网页文件下载，请检查 WebView2 运行时".into())
    }
}

fn finish_choice(
    source: Source,
    app: &AppHandle,
    label: &str,
    chosen: Result<Option<String>, String>,
) {
    let Some(choice) = CHOICE.with(|pending| pending.borrow_mut().take()) else {
        return;
    };
    let result = unsafe {
        (|| -> windows::core::Result<()> {
            if chosen.is_err() {
                source.notice(app, label, "无法打开文件保存对话框。", true);
                return Ok(());
            }
            let Ok(Some(path)) = chosen else {
                return Ok(());
            };
            if !Path::new(&path).is_absolute() || !source.allowed(app, label) {
                return Ok(());
            }
            let operation = choice.args.DownloadOperation()?;
            let event_app = app.clone();
            let event_label = label.to_owned();
            let handler = StateChangedEventHandler::create(Box::new(move |operation, _| {
                if let Some(operation) = operation {
                    let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                    operation.State(&mut state)?;
                    if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                        source.notice(&event_app, &event_label, "网页文件已保存。", false);
                    } else if state == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED {
                        source.notice(
                            &event_app,
                            &event_label,
                            "网页文件下载失败，请从网页重试。",
                            true,
                        );
                    }
                }
                Ok(())
            }));
            operation.add_StateChanged(&handler, &mut 0)?;
            choice.args.SetResultFilePath(&HSTRING::from(path))?;
            choice.args.SetCancel(false)
        })()
    };
    if result.is_err() {
        source.notice(app, label, "无法保存网页文件。", true);
    }
    unsafe {
        let _ = choice.deferral.Complete();
    }
}
