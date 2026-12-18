use std::sync::Mutex;

use serde::Serialize;
use tauri::{ipc::Request, AppHandle, Emitter, EventTarget, Manager, Webview};

use crate::desktop_pet_layout::Perch;
use crate::desktop_pet_music::{self, MusicMotion, PetMusic};
use crate::desktop_pet_preferences::{PetChange, PetPreferences, PetSettingsView};

#[derive(Default)]
struct PetSurface {
    owner: usize,
    hwnd: usize,
    ready: bool,
    running: bool,
    perch: Option<Perch>,
    revision: u32,
    music: PetMusic,
}

#[derive(Default)]
pub struct PetState(Mutex<PetSurface>);

#[derive(Clone, Serialize)]
struct Layout {
    visible: bool,
    folded: bool,
    width: i32,
    height: i32,
    revision: u32,
}

#[derive(Clone, Serialize)]
struct Activity {
    running: bool,
    completed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    x: f64,
    y: f64,
    input_tick: Option<u32>,
    music: MusicMotion,
}

fn caption() -> EventTarget {
    EventTarget::webview(crate::TITLEBAR_LABEL)
}

#[cfg(windows)]
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(main) = app.get_window("main") else {
        return Ok(());
    };
    let owner = main.hwnd()?.0;
    let hwnd = crate::desktop_pet_surface::create(owner)?;
    let state = app.state::<PetState>();
    let mut surface = state.0.lock().unwrap();
    surface.owner = owner as usize;
    surface.hwnd = hwnd as usize;
    drop(surface);
    sync(app);
    watch_recycle_bin(app);
    Ok(())
}

#[cfg(not(windows))]
pub fn install(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

pub fn available(app: &AppHandle) -> bool {
    app.state::<PetState>().0.lock().unwrap().hwnd != 0
}

pub fn sync(app: &AppHandle) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        if let Err(error) = sync_surface(&handle) {
            eprintln!("Could not position the Eureka pet: {error}");
        }
    }) {
        eprintln!("Could not schedule the Eureka pet layout: {error}");
    }
}

#[cfg(windows)]
fn sync_surface(app: &AppHandle) -> tauri::Result<()> {
    let enabled = app
        .state::<crate::DesktopState>()
        .preferences
        .lock()
        .unwrap()
        .pet_visible;
    let state = app.state::<PetState>();
    let (ready, hwnd) = {
        let surface = state.0.lock().unwrap();
        (surface.ready, surface.hwnd)
    };
    if hwnd == 0 {
        return Ok(());
    }
    let perch = if enabled && ready {
        active_perch(app)?
    } else {
        None
    };

    let mut surface = state.0.lock().unwrap();
    let previous = surface.perch;
    if previous == perch {
        return Ok(());
    }
    surface.perch = perch;
    if perch.is_none() {
        surface.music.stop();
    }
    // A position-only move can reuse the last bitmap. A scale, tail or visibility
    // change invalidates any frames already in transit from the caption view.
    let shape = |bounds: Perch| (bounds.width, bounds.height, bounds.folded);
    if previous.map(shape) == perch.map(shape) {
        drop(surface);
        if let Some(bounds) = perch {
            crate::desktop_pet_surface::move_visible(hwnd as _, bounds)?;
        }
        return Ok(());
    }
    surface.revision = surface.revision.wrapping_add(1);
    let layout = Layout {
        visible: perch.is_some(),
        folded: perch.is_some_and(|bounds| bounds.folded),
        width: perch.map_or(0, |bounds| bounds.width),
        height: perch.map_or(0, |bounds| bounds.height),
        revision: surface.revision,
    };
    drop(surface);
    if perch.is_none() {
        crate::desktop_pet_surface::hide(hwnd as _);
    }
    app.emit_to(caption(), "desktop-pet-layout", layout)?;
    Ok(())
}

#[cfg(not(windows))]
fn sync_surface(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(windows)]
fn active_perch(app: &AppHandle) -> tauri::Result<Option<Perch>> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    let Some(main) = app.get_window("main") else {
        return Ok(None);
    };
    if unsafe { GetForegroundWindow() } != main.hwnd()?.0
        || !main.is_visible()?
        || main.is_minimized()?
        || main.is_maximized()?
        || main.is_fullscreen()?
    {
        return Ok(None);
    }
    let origin = main.inner_position()?;
    let size = main.inner_size()?;
    let right = origin.x.saturating_add(size.width as i32);
    let Some(monitor) =
        main.monitor_from_point(f64::from(right.saturating_sub(1)), f64::from(origin.y))?
    else {
        return Ok(None);
    };
    let work = monitor.work_area();
    Ok(crate::desktop_pet_layout::place(
        right,
        origin.y,
        [
            work.position.x,
            work.position.y,
            work.position.x.saturating_add(work.size.width as i32),
            work.position.y.saturating_add(work.size.height as i32),
        ],
        monitor.scale_factor().min(4.0),
    ))
}

#[tauri::command]
pub fn desktop_pet_ready(webview: Webview) -> Result<PetPreferences, String> {
    if webview.label() != crate::TITLEBAR_LABEL {
        return Err("Pet rendering requires the local titlebar.".into());
    }
    let app = webview.app_handle();
    let state = app.state::<PetState>();
    let running = {
        let mut surface = state.0.lock().unwrap();
        surface.ready = true;
        surface.perch = None;
        surface.running
    };
    app.emit_to(
        caption(),
        "desktop-pet-activity",
        Activity {
            running,
            completed: false,
        },
    )
    .map_err(|error| error.to_string())?;
    let preferences = app
        .state::<crate::DesktopState>()
        .preferences
        .lock()
        .unwrap()
        .pet
        .clone();
    sync(app);
    Ok(preferences)
}

#[tauri::command]
pub fn desktop_pet_settings(
    webview: Webview,
    change: Option<PetChange>,
    preview_encounter: Option<String>,
) -> Result<PetSettingsView, String> {
    if webview.label() != crate::CONTENT_LABEL || !available(webview.app_handle()) {
        return Err("Pet settings require the Eureka content view.".into());
    }
    let app = webview.app_handle();
    let state = app.state::<crate::DesktopState>();
    let mut preferences = state.preferences.lock().unwrap();
    let audio_available = desktop_pet_music::available();
    if let Some(change) = change {
        let mut updated = preferences.clone();
        updated.pet.apply(change, audio_available)?;
        updated
            .write(&state.path)
            .map_err(|error| error.to_string())?;
        *preferences = updated;
        let _ = app.emit_to(caption(), "desktop-pet-preferences", &preferences.pet);
    }
    if let Some(id) = preview_encounter {
        if !preferences.pet.can_preview(&id) {
            return Err("invalidEncounter".into());
        }
        if app.state::<PetState>().0.lock().unwrap().perch.is_none() {
            return Err("petHidden".into());
        }
        app.emit_to(caption(), "desktop-pet-encounter-preview", id)
            .map_err(|error| error.to_string())?;
    }
    Ok(preferences.pet.view(audio_available))
}

#[cfg(windows)]
fn watch_recycle_bin(app: &AppHandle) {
    use std::time::Duration;
    use windows_sys::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut previous = None;
        loop {
            tokio::time::sleep(Duration::from_millis(850)).await;
            if app.get_window("main").is_none() {
                break;
            }
            let visible = || {
                app.state::<crate::DesktopState>()
                    .preferences
                    .lock()
                    .unwrap()
                    .pet
                    .plays_on_trash()
                    && app.state::<PetState>().0.lock().unwrap().perch.is_some()
            };
            if !visible() {
                previous = None;
                continue;
            }
            let count = tauri::async_runtime::spawn_blocking(|| {
                let mut info = SHQUERYRBINFO {
                    cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
                    ..Default::default()
                };
                (unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut info) } >= 0)
                    .then_some(info.i64NumItems)
            })
            .await
            .ok()
            .flatten();
            if !visible() {
                previous = None;
                continue;
            }
            if let (Some(last), Some(current)) = (previous, count) {
                if current > last {
                    let _ = app.emit_to(caption(), "desktop-pet-trash", ());
                }
            }
            previous = count;
        }
    });
}

#[tauri::command]
pub fn desktop_pet_activity(
    webview: Webview,
    running: bool,
    completed: bool,
) -> Result<(), String> {
    if webview.label() != crate::CONTENT_LABEL {
        return Err("Pet activity requires the Eureka content view.".into());
    }
    let app = webview.app_handle();
    let state = app.state::<PetState>();
    let mut surface = state.0.lock().unwrap();
    if surface.running == running && !completed {
        return Ok(());
    }
    surface.running = running;
    app.emit_to(
        caption(),
        "desktop-pet-activity",
        Activity { running, completed },
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn desktop_pet_frame(webview: Webview, request: Request<'_>) -> Result<Option<Cursor>, String> {
    if webview.label() != crate::TITLEBAR_LABEL {
        return Err("Pet rendering requires the local titlebar.".into());
    }
    #[cfg(windows)]
    {
        use std::borrow::Cow;
        use tauri::ipc::InvokeBody;
        use windows_sys::Win32::{
            Foundation::POINT,
            UI::{
                Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
                WindowsAndMessaging::{GetCursorPos, GetForegroundWindow},
            },
        };

        let app = webview.app_handle();
        let state = app.state::<PetState>();
        let (bounds, hwnd, owner, revision) = {
            let surface = state.0.lock().unwrap();
            let Some(bounds) = surface.perch else {
                return Ok(None);
            };
            (bounds, surface.hwnd as _, surface.owner, surface.revision)
        };
        if unsafe { GetForegroundWindow() } != owner as _ {
            crate::desktop_pet_surface::hide(hwnd);
            state.0.lock().unwrap().music.stop();
            return Ok(None);
        }
        let expected = 4 + bounds.width as usize * bounds.height as usize * 4;
        let bytes: Cow<'_, [u8]> = match request.body() {
            InvokeBody::Raw(bytes) if bytes.len() == expected => Cow::Borrowed(bytes),
            InvokeBody::Json(value) => {
                // WebView2 can fall back to postMessage, which encodes bytes as an array.
                let Some(values) = value.as_array().filter(|values| values.len() == expected)
                else {
                    return Ok(None);
                };
                let decoded = values
                    .iter()
                    .map(|value| value.as_u64().and_then(|num| u8::try_from(num).ok()))
                    .collect::<Option<Vec<_>>>()
                    .ok_or("Invalid pet frame bytes")?;
                Cow::Owned(decoded)
            }
            _ => return Ok(None),
        };
        let (frame_revision, rgba) = bytes.split_at(4);
        if frame_revision != revision.to_le_bytes() {
            return Ok(None);
        }
        crate::desktop_pet_surface::present(hwnd, bounds, rgba)
            .map_err(|error| error.to_string())?;
        let mut point = POINT::default();
        if unsafe { GetCursorPos(&mut point) } == 0 {
            return Ok(None);
        }
        let mut input = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        let input_tick = (unsafe { GetLastInputInfo(&mut input) } != 0).then_some(input.dwTime);
        let music_enabled = app
            .state::<crate::DesktopState>()
            .preferences
            .lock()
            .unwrap()
            .pet
            .music;
        let music = state.0.lock().unwrap().music.sample(music_enabled);
        Ok(Some(Cursor {
            x: (f64::from(point.x) - f64::from(bounds.x)) / f64::from(bounds.width),
            y: (f64::from(point.y) - f64::from(bounds.y)) / f64::from(bounds.height),
            input_tick,
            music,
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Ok(None)
    }
}
