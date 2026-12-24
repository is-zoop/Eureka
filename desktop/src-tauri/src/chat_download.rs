use super::*;
use std::{fs, os::windows::fs::MetadataExt, path::PathBuf, sync::Mutex, time::Instant};
use tokio::sync::oneshot;
use windows_sys::Win32::Storage::FileSystem::MoveFileW;

type Outcome = Result<serde_json::Value, String>;
struct Request {
    label: String,
    directory: PathBuf,
    name: Option<String>,
    expires: Instant,
    result: oneshot::Sender<Outcome>,
}

// A single active foreground site can claim the next download once.
static PENDING: Mutex<Option<Request>> = Mutex::new(None);
pub(crate) struct Ticket(oneshot::Receiver<Outcome>);
impl Drop for Ticket {
    fn drop(&mut self) {
        let mut pending = PENDING.lock().unwrap();
        self.0.close();
        if pending.as_ref().is_some_and(|p| p.result.is_closed()) {
            pending.take();
        }
    }
}

fn valid_component(s: &str) -> bool {
    let stem = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !s.is_empty()
        && filename(s) == s
        && !s.contains(['/', '\\', ':'])
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && stem.ends_with(|ch: char| ch.is_numeric()))
}

fn directory(raw: &str) -> Result<PathBuf, String> {
    let raw = raw.replace('/', "\\");
    let invalid = "请指定本地磁盘上的完整下载目录，不能包含链接或相对路径。";
    if !raw.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) || raw.get(1..3) != Some(":\\")
    {
        return Err(invalid.into());
    }
    let mut dir = PathBuf::from(&raw[..3]);
    if raw.len() == 3 {
        return Ok(dir);
    }
    for part in raw[3..].trim_end_matches('\\').split('\\') {
        if !valid_component(part) {
            return Err(invalid.into());
        }
        dir.push(part);
        match fs::create_dir(&dir) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(_) => return Err("无法创建下载目录，请检查路径和权限。".into()),
        }
        let info = fs::symlink_metadata(&dir).map_err(|_| invalid)?;
        if !info.is_dir() || info.file_attributes() & 0x400 != 0 {
            return Err(invalid.into());
        }
    }
    Ok(dir)
}

impl Ticket {
    pub(crate) fn arm(label: &str, target: &serde_json::Value) -> Result<Self, String> {
        let directory = directory(target["directory"].as_str().ok_or("缺少下载目录")?)?;
        let name = target["name"].as_str().map(str::to_owned);
        if name.as_ref().is_some_and(|n| !valid_component(n)) {
            return Err("下载文件名无效".into());
        }
        let (result, receiver) = oneshot::channel();
        let mut pending = PENDING.lock().unwrap();
        if pending.as_ref().is_some_and(|p| p.expires > Instant::now()) {
            return Err("正在等待网页下载".into());
        }
        *pending = Some(Request {
            label: label.into(),
            directory,
            name,
            expires: Instant::now() + Duration::from_secs(20),
            result,
        });
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_secs(20)).await;
            let mut pending = PENDING.lock().unwrap();
            if pending
                .as_ref()
                .is_some_and(|p| p.expires <= Instant::now())
            {
                let _ = pending
                    .take()
                    .unwrap()
                    .result
                    .send(Err("未检测到下载，请检查网页导出状态。".into()));
            }
        });
        Ok(Self(receiver))
    }

    pub(crate) async fn wait(mut self) -> Outcome {
        tokio::time::timeout(Duration::from_secs(105), &mut self.0)
            .await
            .map_err(|_| "未确认下载完成，请检查目录，勿重复提交。")?
            .map_err(|_| "网页下载未完成。")?
    }
}

fn publish(stage: &Path, dir: &Path, name: &str) -> Outcome {
    let bytes = stage.metadata().map_err(|_| "下载文件不可用")?.len();
    let (stem, ext) = name.rsplit_once('.').ok_or("缺少文件扩展名")?;
    let from = HSTRING::from(stage.as_os_str());
    for i in 0..10000 {
        let path = dir.join(if i == 0 {
            name.to_owned()
        } else {
            format!("{stem} ({i}).{ext}")
        });
        // Same-volume rename preserves WebView2 metadata and never replaces a file.
        if unsafe { MoveFileW(from.as_ptr(), HSTRING::from(path.as_os_str()).as_ptr()) } != 0 {
            return Ok(serde_json::json!({"path":path,"bytes":bytes}));
        }
        if std::io::Error::last_os_error().kind() != std::io::ErrorKind::AlreadyExists {
            break;
        }
    }
    Err("无法保存下载文件，请检查目录权限。".into())
}

pub(super) fn start(
    label: &str,
    args: &ICoreWebView2DownloadStartingEventArgs,
    suggested: &str,
) -> windows::core::Result<bool> {
    let request = {
        let mut pending = PENDING.lock().unwrap();
        if !pending.as_ref().is_some_and(|p| {
            p.label == label && p.expires > Instant::now() && !p.result.is_closed()
        }) {
            return Ok(false);
        }
        pending.take().unwrap()
    };
    let Request {
        directory,
        name,
        result,
        ..
    } = request;
    let ext = suggested
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    let name = name.unwrap_or_else(|| suggested.to_owned());
    if !valid_component(&name)
        || !name.to_ascii_lowercase().ends_with(&format!(".{ext}"))
        || !matches!(
            ext.as_str(),
            "xlsx"
                | "xls"
                | "csv"
                | "tsv"
                | "pdf"
                | "doc"
                | "docx"
                | "ppt"
                | "pptx"
                | "txt"
                | "json"
                | "xml"
                | "zip"
                | "rar"
                | "7z"
                | "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "gif"
                | "mp4"
                | "mp3"
                | "wav"
                | "md"
                | "ods"
                | "odt"
                | "gz"
                | "tar"
                | "log"
        )
    {
        let _ = result.send(Err(
            "文件类型不支持自动保存或扩展名不一致，请在保存窗口中选择位置。".into(),
        ));
        return Ok(false);
    }
    let stage = directory.join(format!(".eureka-{}.{ext}", uuid::Uuid::new_v4()));
    unsafe {
        args.SetResultFilePath(&HSTRING::from(stage.as_os_str()))?;
        let operation = args.DownloadOperation()?;
        let mut sender = Some(result);
        let handler = StateChangedEventHandler::create(Box::new(move |operation, _| {
            if let Some(operation) = operation {
                let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                operation.State(&mut state)?;
                if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED
                    || state == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED
                {
                    if let Some(tx) = sender.take() {
                        let outcome =
                            if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED && !tx.is_closed() {
                                publish(&stage, &directory, &name)
                            } else {
                                Err("网页下载已中断。".into())
                            };
                        if outcome.is_err() {
                            let _ = fs::remove_file(&stage);
                        }
                        let _ = tx.send(outcome);
                    }
                }
            }
            Ok(())
        }));
        operation.add_StateChanged(&handler, &mut 0)?;
        args.SetCancel(false)?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_paths_and_names() {
        for name in [
            "..",
            ".",
            "file:stream",
            "AUX.txt",
            "COM1",
            "a/b",
            "a\\b",
            "a.",
        ] {
            assert!(!valid_component(name), "{name}");
        }
        for dir in [
            r"\\server\share",
            r"C:relative",
            r"D:\..\other",
            r"\\?\C:\folder",
        ] {
            assert!(directory(dir).is_err());
        }
    }

    #[test]
    fn publishes_without_overwriting() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dir = directory(root.join("报表").to_str().unwrap()).unwrap();
        let stage = dir.join("temporary.xlsx");
        fs::write(dir.join("订单.xlsx"), b"original").unwrap();
        fs::write(&stage, b"new").unwrap();
        let saved = publish(&stage, &dir, "订单.xlsx").unwrap();
        assert_eq!(saved["bytes"], 3);
        assert_eq!(saved["path"], dir.join("订单 (1).xlsx").to_str().unwrap());
        assert_eq!(fs::read(dir.join("订单.xlsx")).unwrap(), b"original");
        assert_eq!(fs::read(dir.join("订单 (1).xlsx")).unwrap(), b"new");
        assert!(!stage.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
