//! Where the runtime keeps its files. Must match `stateDir` in apps/agent-bridge/src/config.ts.

use std::env;
use std::path::PathBuf;

pub fn state_dir() -> PathBuf {
    match env::var_os("AGENT_BRIDGE_STATE_DIR") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => PathBuf::from(env::var_os("HOME").unwrap_or_default()).join(".pcc"),
    }
}

pub fn socket_path() -> PathBuf {
    state_dir().join("runtime.sock")
}

/// The sheet's credentials, copied there by the owner. This app only looks whether the file exists.
pub fn env_file() -> PathBuf {
    state_dir().join("bridge.env")
}

pub fn log_file() -> PathBuf {
    state_dir().join("logs").join("bridge.log")
}
