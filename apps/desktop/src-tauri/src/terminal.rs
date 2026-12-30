//! The owner's own shells, one per agent folder. Agents have no way to them. They end with this app.

use crate::launcher::{agent_variables, login_shell};
use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, Manager, State};

/// Output the window has not drawn yet. Above this the program has to wait, as in any terminal.
const MAX_UNSHOWN: usize = 1024 * 1024;

#[derive(Default)]
pub struct Terminals(Mutex<HashMap<String, Terminal>>);

struct Terminal {
    master: Box<dyn MasterPty + Send>,
    /// To a thread of its own: writing waits while the program does not read.
    input: Sender<String>,
    /// The shell. It leads its own session and process group.
    pid: Option<libc::pid_t>,
    unshown: Arc<Unshown>,
}

#[derive(Default)]
struct Unshown {
    /// `None` once the terminal is closed.
    bytes: Mutex<Option<usize>>,
    changed: Condvar,
}

impl Unshown {
    /// Waits for room. False when the terminal was closed.
    fn add(&self, count: usize) -> bool {
        let bytes = self.bytes.lock().unwrap();
        let mut bytes = self.changed.wait_while(bytes, |bytes| bytes.is_some_and(|bytes| bytes > MAX_UNSHOWN)).unwrap();
        match bytes.as_mut() {
            Some(bytes) => *bytes += count,
            None => return false,
        }
        true
    }

    fn shown(&self, count: usize) {
        if let Some(bytes) = self.bytes.lock().unwrap().as_mut() {
            *bytes = bytes.saturating_sub(count);
        }
        self.changed.notify_all();
    }

    fn close(&self) {
        *self.bytes.lock().unwrap() = None;
        self.changed.notify_all();
    }
}

#[derive(Clone, serde::Serialize)]
struct Output {
    id: String,
    /// Base64, because a character can be cut in two.
    data: String,
}

fn size(rows: u16, cols: u16) -> PtySize {
    PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Opens a login shell in `folder`. `id` is chosen by the window and used once.
#[tauri::command]
pub async fn terminal_open(
    id: String,
    folder: String,
    rows: u16,
    cols: u16,
    app: AppHandle,
    terminals: State<'_, Terminals>,
) -> Result<(), String> {
    let output_to = app.clone();
    let output_id = id.clone();
    let ended_id = id.clone();
    let terminal = start(
        &folder,
        size(rows, cols),
        move |bytes| {
            let _ = output_to.emit_to("main", "terminal-output", Output { id: output_id.clone(), data: STANDARD.encode(bytes) });
        },
        move || {
            app.state::<Terminals>().0.lock().unwrap().remove(&ended_id);
            let _ = app.emit_to("main", "terminal-ended", ended_id);
        },
    )?;
    terminals.0.lock().unwrap().insert(id, terminal);
    Ok(())
}

fn start(
    folder: &str,
    size: PtySize,
    on_output: impl Fn(&[u8]) + Send + 'static,
    on_end: impl FnOnce() + Send + 'static,
) -> Result<Terminal, String> {
    if !Path::new(folder).is_dir() {
        return Err(format!("{folder} does not exist."));
    }
    let pair = native_pty_system().openpty(size).map_err(|err| err.to_string())?;
    let mut command = CommandBuilder::new(login_shell());
    command.arg("-l");
    command.cwd(folder);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    // An app opened from Finder has no language set, and without one letters outside ASCII break.
    if std::env::var_os("LANG").is_none() {
        command.env("LANG", "en_US.UTF-8");
    }
    for name in agent_variables() {
        command.env_remove(name);
    }
    let mut child = pair.slave.spawn_command(command).map_err(|err| err.to_string())?;
    drop(pair.slave); // Otherwise the output never ends.

    let mut reader = pair.master.try_clone_reader().map_err(|err| err.to_string())?;
    let unshown = Arc::new(Unshown { bytes: Mutex::new(Some(0)), changed: Condvar::new() });
    let mut writer = pair.master.take_writer().map_err(|err| err.to_string())?;
    let (input, typed) = channel::<String>();
    thread::spawn(move || typed.iter().all(|text| writer.write_all(text.as_bytes()).is_ok()));
    let terminal = Terminal {
        input,
        pid: child.process_id().and_then(|pid| pid.try_into().ok()),
        master: pair.master,
        unshown: unshown.clone(),
    };
    thread::spawn(move || {
        let mut buffer = [0; 16 * 1024];
        while let Ok(count @ 1..) = reader.read(&mut buffer) {
            // Read on after closing: macOS keeps a program from ending while its output waits.
            if unshown.add(count) {
                on_output(&buffer[..count]);
            }
        }
        let _ = child.wait();
        on_end();
    });
    Ok(terminal)
}

impl Terminal {
    /// Hangs up, as when a terminal window is closed: on the program in front, and on the shell, which
    /// waits for that program and would not pass it on.
    fn close(self) {
        self.unshown.close();
        for group in [self.master.process_group_leader(), self.pid].into_iter().flatten() {
            // SAFETY: only sends a signal. A group that is gone gives an error, which is fine.
            unsafe { libc::killpg(group, libc::SIGHUP) };
        }
    }
}

/// Not `async`: those run at the same time, and fast typing would arrive in the wrong order.
#[tauri::command]
pub fn terminal_write(id: String, data: String, terminals: State<'_, Terminals>) -> Result<(), String> {
    let terminals = terminals.0.lock().unwrap();
    let terminal = terminals.get(&id).ok_or("This terminal has ended.")?;
    terminal.input.send(data).map_err(|err| err.to_string())
}

/// The window has drawn `count` bytes.
#[tauri::command]
pub async fn terminal_shown(id: String, count: usize, terminals: State<'_, Terminals>) -> Result<(), String> {
    if let Some(terminal) = terminals.0.lock().unwrap().get(&id) {
        terminal.unshown.shown(count);
    }
    Ok(())
}

#[tauri::command]
pub async fn terminal_resize(id: String, rows: u16, cols: u16, terminals: State<'_, Terminals>) -> Result<(), String> {
    match terminals.0.lock().unwrap().get(&id) {
        Some(terminal) => terminal.master.resize(size(rows, cols)).map_err(|err| err.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn terminal_close(id: String, terminals: State<'_, Terminals>) -> Result<(), String> {
    let terminal = terminals.0.lock().unwrap().remove(&id);
    if let Some(terminal) = terminal {
        terminal.close();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn runs_a_shell_in_the_folder_and_ends_what_it_runs() {
        let folder = std::env::temp_dir().canonicalize().unwrap();
        let (output, shown) = channel::<Vec<u8>>();
        let (end, ended) = channel::<()>();
        let terminal = start(
            folder.to_str().unwrap(),
            size(24, 200),
            move |bytes| output.send(bytes.to_vec()).unwrap(),
            move || end.send(()).unwrap(),
        )
        .unwrap();
        for part in ["echo at=$(pwd)", " size=$(stty size)", " claude=${CLAUDECODE:-none}\n"] {
            terminal.input.send(part.into()).unwrap();
        }
        let expected = format!("at={} size=24 200 claude=none", folder.display());
        let mut text = String::new();
        while !text.contains(&expected) {
            let bytes = shown.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("got only: {text}"));
            terminal.unshown.shown(bytes.len());
            text += &String::from_utf8_lossy(&bytes);
        }
        terminal.input.send("sleep 1000\n".into()).unwrap();
        thread::sleep(Duration::from_millis(300));
        terminal.close();
        ended.recv_timeout(Duration::from_secs(5)).expect("the shell goes on after closing");
    }

    #[test]
    fn holds_output_back_until_it_was_shown_or_the_terminal_closes() {
        let unshown = Arc::new(Unshown { bytes: Mutex::new(Some(0)), changed: Condvar::new() });
        assert!(unshown.add(MAX_UNSHOWN + 1));
        let wait = |unshown: Arc<Unshown>| thread::spawn(move || unshown.add(1));
        let blocked = wait(unshown.clone());
        thread::sleep(Duration::from_millis(50));
        assert!(!blocked.is_finished());
        unshown.shown(10);
        assert!(blocked.join().unwrap());

        *unshown.bytes.lock().unwrap() = Some(MAX_UNSHOWN + 1);
        let closed = wait(unshown.clone());
        unshown.close();
        assert!(!closed.join().unwrap());
    }
}
