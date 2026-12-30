import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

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
  openUrl(url: string): Promise<void>;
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
  openUrl: (url) => invoke("open_url", { url }),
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
