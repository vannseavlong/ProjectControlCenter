import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** What the Rust side offers. See src-tauri/src. */
export interface RuntimeInfo {
  has_env_file: boolean;
  env_file: string;
  log_file: string;
  log_tail: string;
}

export interface Shell {
  /** Returns the connection's number. Its lines and its end carry the same number. */
  connect(): Promise<number>;
  sendLine(line: string): Promise<void>;
  onLine(handler: (connection: number, line: string) => void): Promise<unknown>;
  onClosed(handler: (connection: number) => void): Promise<unknown>;
  runtimeInfo(): Promise<RuntimeInfo>;
  startRuntime(): Promise<void>;
  /** Opens Google in the browser, and ends when the owner is done there. */
  signIn(): Promise<void>;
  cancelSignIn(): Promise<void>;
  openUrl(url: string): Promise<void>;
  /** New versions of this app. */
  update: {
    /** The newer version, when one was found already. */
    found(): Promise<string | null>;
    onFound(handler: (version: string | null) => void): Promise<UnlistenFn>;
    install(): Promise<void>;
    onProgress(handler: (percent: number) => void): Promise<UnlistenFn>;
    restart(): Promise<void>;
  };
  /** macOS turns speech into text, on this computer only. */
  speech: {
    /** Turns the microphone on. `session` is higher than any before, also before the window was reloaded. Its events carry it. */
    start(session: number, names: string[]): Promise<void>;
    stop(session: number): Promise<void>;
    /** Also holds when it arrives before the start. */
    cancel(session: number): Promise<void>;
    /** Everything that was said so far, each time. */
    onText(handler: (session: number, text: string) => void): Promise<UnlistenFn>;
    onEnded(handler: (session: number, text: string, error: string | null) => void): Promise<UnlistenFn>;
  };
  /** The owner's own shell. Output comes as base64, because a character can be cut in two. */
  terminal: {
    open(id: string, folder: string, rows: number, cols: number): Promise<void>;
    write(id: string, data: string): Promise<void>;
    /** Reports drawn bytes. Without it the output stops after a while. */
    shown(id: string, count: number): Promise<void>;
    resize(id: string, rows: number, cols: number): Promise<void>;
    close(id: string): Promise<void>;
    onOutput(handler: (id: string, data: string) => void): Promise<unknown>;
    onEnded(handler: (id: string) => void): Promise<unknown>;
  };
}

export const shell: Shell = {
  connect: () => invoke("connect"),
  sendLine: (line) => invoke("send_line", { line }),
  onLine: (handler) =>
    listen<{ connection: number; line: string }>("runtime-line", ({ payload }) => handler(payload.connection, payload.line)),
  onClosed: (handler) => listen<number>("runtime-closed", ({ payload }) => handler(payload)),
  runtimeInfo: () => invoke("runtime_info"),
  startRuntime: () => invoke("start_runtime"),
  signIn: () => invoke("sign_in"),
  cancelSignIn: () => invoke("sign_in_cancel"),
  openUrl: (url) => invoke("open_url", { url }),
  update: {
    found: () => invoke("update_found"),
    onFound: (handler) => listen<string | null>("update-found", ({ payload }) => handler(payload)),
    install: () => invoke("update_install"),
    onProgress: (handler) => listen<number>("update-progress", ({ payload }) => handler(payload)),
    restart: () => invoke("update_restart"),
  },
  speech: {
    start: (session, names) => invoke("speech_start", { session, names }),
    stop: (session) => invoke("speech_stop", { session }),
    cancel: (session) => invoke("speech_cancel", { session }),
    onText: (handler) => listen<{ session: number; text: string }>("speech-text", ({ payload }) => handler(payload.session, payload.text)),
    onEnded: (handler) =>
      listen<{ session: number; text: string; error: string | null }>("speech-ended", ({ payload }) => handler(payload.session, payload.text, payload.error)),
  },
  terminal: {
    open: (id, folder, rows, cols) => invoke("terminal_open", { id, folder, rows, cols }),
    write: (id, data) => invoke("terminal_write", { id, data }),
    shown: (id, count) => invoke("terminal_shown", { id, count }),
    resize: (id, rows, cols) => invoke("terminal_resize", { id, rows, cols }),
    close: (id) => invoke("terminal_close", { id }),
    onOutput: (handler) => listen<{ id: string; data: string }>("terminal-output", ({ payload }) => handler(payload.id, payload.data)),
    onEnded: (handler) => listen<string>("terminal-ended", ({ payload }) => handler(payload)),
  },
};
