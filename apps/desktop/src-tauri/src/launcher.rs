//! Starts the bundled runtime as a program of its own: it goes on when this app quits.

use crate::paths::{env_file, log_file, state_dir};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use tauri::{path::BaseDirectory, AppHandle, Manager, State};

const LOG_KEPT_BYTES: u64 = 5 * 1024 * 1024;
const TAIL_BYTES: u64 = 4 * 1024;

#[derive(serde::Serialize)]
pub struct RuntimeInfo {
    has_env_file: bool,
    env_file: String,
    log_file: String,
    /// The end of the log, for when the runtime does not come up.
    log_tail: String,
}

#[tauri::command]
pub async fn runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        has_env_file: env_file().is_file(),
        env_file: env_file().display().to_string(),
        log_file: log_file().display().to_string(),
        log_tail: tail().unwrap_or_default(),
    }
}

fn tail() -> std::io::Result<String> {
    let mut file = File::open(log_file())?;
    let start = file.metadata()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    // The first line is cut unless the whole file fit.
    Ok(if start == 0 { text } else { text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or_default() })
}

/// The runtime's device lock makes a second one exit, so starting twice is harmless.
#[tauri::command]
pub async fn start_runtime(app: AppHandle) -> Result<(), String> {
    if !env_file().is_file() {
        return Err(format!("{} does not exist yet.", env_file().display()));
    }
    let (node, bridge) = (bundled(&app, "node")?, bundled(&app, "bridge.mjs")?);
    // macOS runs a download from a temporary copy until it was moved. That copy goes away with the app, the runtime stays.
    if [&node, &bridge].iter().any(|path| is_temporary(path)) {
        return Err("Drag the app to Applications first, then open it from there.".into());
    }
    let log = open_log().map_err(|err| format!("Could not open the log file: {err}"))?;
    let errors = log.try_clone().map_err(|err| err.to_string())?;

    // Through the login shell: an app opened from Finder does not have the PATH that `claude` is on.
    let mut command = Command::new(login_shell());
    command
        .args(["-l", "-i", "-c", r#"exec "$0" "$@""#])
        .arg(node)
        .arg(format!("--env-file-if-exists={}", env_file().display()))
        .arg(bridge)
        .current_dir(state_dir())
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(errors);
    // Set when this app was started by an agent or from its terminal. The runtime's own agents would take
    // themselves for a part of that session. What the owner sets on purpose comes back with the login shell.
    for name in agent_variables() {
        command.env_remove(name);
    }
    // SAFETY: setsid is async-signal-safe and touches no memory of this process.
    unsafe {
        command.pre_exec(|| if libc::setsid() == -1 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
    let mut child = command.spawn().map_err(|err| format!("Could not start the agent runtime: {err}"))?;
    thread::spawn(move || child.wait()); // Otherwise it stays as a zombie after it ended.
    Ok(())
}

fn bundled(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    app.path().resolve(format!("runtime/{name}"), BaseDirectory::Resource).map_err(|err| err.to_string())
}

/// The running sign-in's stdin. It ends when this is dropped, so also when the app quits.
#[derive(Default)]
pub struct SignIn(Mutex<Option<ChildStdin>>);

/// Renews the Google sign-in in the browser. Returns when the owner is done there, see apps/agent-bridge/src/sign-in.ts.
#[tauri::command]
pub async fn sign_in(app: AppHandle, current: State<'_, SignIn>) -> Result<(), String> {
    let mut child = Command::new(bundled(&app, "node")?)
        .arg(bundled(&app, "sign-in.mjs")?)
        .arg(env_file())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| format!("Could not start the sign-in: {err}"))?;
    *current.0.lock().unwrap() = child.stdin.take(); // `wait_with_output` would close it.
    let output = tauri::async_runtime::spawn_blocking(move || child.wait_with_output())
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    let reason = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Err(if reason.is_empty() { "The sign-in stopped unexpectedly. Please try again.".into() } else { reason })
}

#[tauri::command]
pub async fn sign_in_cancel(current: State<'_, SignIn>) -> Result<(), String> {
    current.0.lock().unwrap().take();
    Ok(())
}

/// Also when it was opened inside the disk image.
fn is_temporary(path: &Path) -> bool {
    path.to_string_lossy().starts_with("/Volumes/Project Control Center") || path.components().any(|part| part.as_os_str() == "AppTranslocation")
}

/// The variables Claude Code gives to the programs it starts.
pub fn agent_variables() -> impl Iterator<Item = OsString> {
    std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| name.to_str().is_some_and(|name| name == "CLAUDECODE" || name.starts_with("CLAUDE_CODE_")))
}

/// zsh and bash take the options above, others may not.
pub fn login_shell() -> String {
    std::env::var("SHELL").ok().filter(|shell| shell.ends_with("/zsh") || shell.ends_with("/bash")).unwrap_or("/bin/zsh".into())
}

fn open_log() -> std::io::Result<File> {
    let path = log_file();
    if let Some(dir) = path.parent() {
        fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    if fs::metadata(&path).is_ok_and(|meta| meta.len() > LOG_KEPT_BYTES) {
        fs::rename(&path, path.with_extension("old.log"))?;
    }
    OpenOptions::new().create(true).append(true).mode(0o600).open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_a_place_that_goes_away() {
        assert!(is_temporary(Path::new("/private/var/folders/x/T/AppTranslocation/1-2/d/A.app/Contents/Resources/runtime/node")));
        assert!(is_temporary(Path::new("/Volumes/Project Control Center/A.app/Contents/Resources/runtime/node")));
        assert!(!is_temporary(Path::new("/Applications/A.app/Contents/Resources/runtime/node")));
    }
}
