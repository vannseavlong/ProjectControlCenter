//! The window, menu bar and notifications around the local agent runtime (apps/agent-bridge). Agents
//! never run in here, so closing or quitting this app does not stop them.

#[cfg(not(unix))]
compile_error!("The Windows version still needs a connection through a named pipe.");

mod connection;
mod launcher;
mod paths;
mod terminal;
mod update;
mod watcher;

use std::process::Command;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{include_image, App, AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use watcher::{Counts, Notice};

/// Opens a web page in the owner's browser. Links come from agents, so nothing but web pages is allowed.
#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    if !is_web_page(&url) {
        return Err("Only web pages can be opened.".into());
    }
    let url = tauri::Url::parse(&url).map_err(|err| err.to_string())?; // Passed on as parsed, not as written.
    let status = Command::new("/usr/bin/open").arg(url.as_str()).status().map_err(|err| err.to_string())?;
    if status.success() { Ok(()) } else { Err("The browser could not be opened.".into()) }
}

/// Asks the owner for a project folder. None when they cancel.
#[tauri::command]
async fn choose_folder(app: AppHandle) -> Result<Option<String>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_title("Choose a project folder").blocking_pick_folder())
        .await
        .map_err(|err| err.to_string())?;
    picked.map(|folder| folder.into_path().map(|path| path.display().to_string()).map_err(|err| err.to_string())).transpose()
}

fn is_web_page(url: &str) -> bool {
    let Ok(url) = tauri::Url::parse(url) else { return false };
    match url.scheme() {
        "https" => true,
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1")),
        _ => false,
    }
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn describe(counts: Option<Counts>) -> String {
    match counts {
        None => "Agent runtime is not running".into(),
        Some(Counts { working: 0, waiting: 0 }) => "No agent is working".into(),
        Some(Counts { working, waiting: 0 }) => format!("{working} working"),
        Some(Counts { working: 0, waiting }) => format!("{waiting} waiting for you"),
        Some(Counts { working, waiting }) => format!("{waiting} waiting for you, {working} working"),
    }
}

fn notify(app: &AppHandle, notice: Notice) {
    let focused = app.get_webview_window("main").is_some_and(|window| window.is_focused().unwrap_or(false));
    if !focused {
        let _ = app.notification().builder().title(notice.title).body(notice.body).show();
    }
}

fn new_version(version: &str) -> Notice {
    Notice { title: format!("Version {version} is available"), body: "Open Project Control Center to update.".into() }
}

/// From the menu bar. Answers in any case, the window shows only that there is a new version.
fn check_for_update(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let notice = match update::check(&app).await {
            Ok(Some(_)) => return show_window(&app),
            Ok(None) => Notice { title: "You have the newest version".into(), body: app.package_info().version.to_string() },
            Err(_) => Notice { title: "Could not check for updates".into(), body: "Check your internet connection and try again.".into() },
        };
        let _ = app.notification().builder().title(notice.title).body(notice.body).show();
    });
}

fn set_up_tray(app: &App) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", describe(None), false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Project Control Center", true, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", "Check for updates…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit (agents keep working)", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let tray = TrayIconBuilder::new()
        .icon_templated(include_image!("icons/tray.png"))
        .menu(&Menu::with_items(app, &[&status, &line, &open, &update, &quit])?)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_window(app),
            "update" => check_for_update(app.clone()),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;

    if !cfg!(debug_assertions) {
        let handle = app.handle().clone();
        update::watch(app.handle().clone(), move |version| notify(&handle, new_version(version)));
    }
    let handle = app.handle().clone();
    watcher::watch(
        move |counts| {
            let _ = status.set_text(describe(counts));
            let waiting = counts.map_or(0, |counts| counts.waiting);
            let _ = tray.set_title((waiting > 0).then(|| waiting.to_string()));
        },
        move |notice| notify(&handle, notice),
    );
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
        .manage(connection::Connection::default())
        .manage(terminal::Terminals::default())
        .manage(launcher::SignIn::default())
        .invoke_handler(tauri::generate_handler![
            connection::connect,
            connection::send_line,
            launcher::runtime_info,
            launcher::start_runtime,
            launcher::sign_in,
            launcher::sign_in_cancel,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_shown,
            terminal::terminal_resize,
            terminal::terminal_close,
            choose_folder,
            update::update_found,
            update::update_install,
            update::update_restart,
            open_url
        ])
        .setup(|app| Ok(set_up_tray(app)?))
        .on_window_event(|window, event| {
            // Stays in the menu bar, so questions still reach the owner.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("the app could not be started")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                show_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_web_pages_only() {
        assert!(is_web_page("https://example.com/a?b=c"));
        assert!(is_web_page("http://localhost:3000/agents"));
        for url in ["file:///etc/passwd", "-a Calculator", "javascript:alert(1)", "http://example.com", "http://localhost:1@example.com/", "https://a b", "/Applications"] {
            assert!(!is_web_page(url), "{url}");
        }
    }
}
