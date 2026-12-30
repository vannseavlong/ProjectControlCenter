//! The window's connection to the runtime. Lines pass through unread, `src/lib/runtime.ts` speaks the protocol.

use crate::paths::socket_path;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Connection(Mutex<Current>);

#[derive(Default)]
struct Current {
    /// Counts connections, so the end of an old one can't be taken for the end of the new one.
    id: u64,
    stream: Option<UnixStream>,
}

#[derive(Clone, serde::Serialize)]
struct Line {
    connection: u64,
    line: String,
}

/// Connects, replacing an earlier connection (the window was reloaded). Returns the connection's number.
#[tauri::command]
pub async fn connect(app: AppHandle, connection: State<'_, Connection>) -> Result<u64, String> {
    let stream = UnixStream::connect(socket_path()).map_err(|err| err.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).map_err(|err| err.to_string())?;
    let reader = stream.try_clone().map_err(|err| err.to_string())?;

    let mut current = connection.0.lock().unwrap();
    if let Some(old) = current.stream.replace(stream) {
        let _ = old.shutdown(std::net::Shutdown::Both);
    }
    current.id += 1;
    let id = current.id;
    drop(current);

    thread::spawn(move || {
        for line in BufReader::new(reader).lines() {
            let Ok(line) = line else { break };
            let _ = app.emit_to("main", "runtime-line", Line { connection: id, line });
        }
        let state = app.state::<Connection>();
        let mut current = state.0.lock().unwrap();
        if current.id == id {
            current.stream = None;
        }
        drop(current);
        let _ = app.emit_to("main", "runtime-closed", id);
    });
    Ok(id)
}

#[tauri::command]
pub async fn send_line(line: String, connection: State<'_, Connection>) -> Result<(), String> {
    if line.contains('\n') {
        return Err("One line at a time.".into());
    }
    let mut current = connection.0.lock().unwrap();
    let stream = current.stream.as_mut().ok_or("Not connected.")?;
    // One write, so a failed one can't leave half a line for the next message to continue.
    let result = stream.write_all(format!("{line}\n").as_bytes());
    if result.is_err() {
        let _ = stream.shutdown(std::net::Shutdown::Both);
        current.stream = None;
    }
    result.map_err(|err| err.to_string())
}
