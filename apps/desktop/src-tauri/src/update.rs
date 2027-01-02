//! Finds new versions of this app on GitHub and installs them. Every download has to be signed with the owner's key,
//! for exactly the version it claims to be, see `plugins.updater` in tauri.conf.json.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(4 * 60 * 60);
/// After a check that failed, for example without internet.
const RETRY: Duration = Duration::from_secs(15 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    installing: AtomicBool,
}

/// Returns the newer version, if there is one, and tells the window.
pub async fn check(app: &AppHandle) -> Result<Option<String>, String> {
    let updater = app.updater_builder().timeout(CHECK_TIMEOUT).build().map_err(|err| err.to_string())?;
    let found = updater.check().await.map_err(|err| err.to_string())?;
    let version = found.as_ref().map(|update| update.version.clone());
    *app.state::<Updates>().found.lock().unwrap() = found;
    let _ = app.emit_to("main", "update-found", &version);
    Ok(version)
}

/// Checks for as long as the app runs. `on_new` is called once for each version.
pub fn watch(app: AppHandle, on_new: impl Fn(&str) + Send + 'static) {
    thread::spawn(move || {
        let mut told = None;
        loop {
            let result = tauri::async_runtime::block_on(check(&app));
            if let Ok(Some(version)) = &result {
                if told.as_ref() != Some(version) {
                    on_new(version);
                    told = Some(version.clone());
                }
            }
            thread::sleep(if result.is_ok() { CHECK_EVERY } else { RETRY });
        }
    });
}

/// The version found last, for a window that was loaded after it was found.
#[tauri::command]
pub async fn update_found(updates: State<'_, Updates>) -> Result<Option<String>, String> {
    Ok(updates.found.lock().unwrap().as_ref().map(|update| update.version.clone()))
}

/// Downloads the new version and puts it in this app's place. It runs after `update_restart`.
#[tauri::command]
pub async fn update_install(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    let mut update = updates.found.lock().unwrap().clone().ok_or("There is no newer version.")?;
    if updates.installing.swap(true, Ordering::SeqCst) {
        return Err("The update is already being installed.".into());
    }
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let (mut done, mut shown) = (0u64, 0u64);
    let result = update
        .download_and_install(
            |bytes, total| {
                done += bytes as u64;
                let percent = total.filter(|total| *total > 0).map_or(0, |total| (done * 100 / total).min(100));
                if percent > shown {
                    shown = percent;
                    let _ = app.emit_to("main", "update-progress", percent);
                }
            },
            || {},
        )
        .await;
    updates.installing.store(false, Ordering::SeqCst);
    result.map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn update_restart(app: AppHandle) {
    app.restart();
}
