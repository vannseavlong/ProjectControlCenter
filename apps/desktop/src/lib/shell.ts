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
};
