import { chmodSync, lstatSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type {
  AccountInfo,
  Goal,
  RunEventRecord,
  RuntimeHandlers,
  RuntimeMethod,
  RuntimeMethods,
  RuntimePush,
  RuntimeResponse,
} from "@pcc/protocol";

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_UNSENT_BYTES = 8 * 1024 * 1024;
/** On close, how long clients get to receive what was already sent. */
const CLOSE_GRACE_MS = 500;

export interface LocalApi {
  publish(record: RunEventRecord): void;
  publishGoal(goal: Goal): void;
  publishAccounts(accounts: AccountInfo[]): void;
  close(): Promise<void>;
}

export function localApiPath(stateDir: string, deviceId: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\pcc-runtime-${deviceId}` : join(stateDir, "runtime.sock");
}

/**
 * Calls `onLine` for each line. Splits bytes, not text, so a character cut in two by the transport
 * stays whole. A line over `maxBytes` ends the connection.
 */
export function readLines(socket: Socket, maxBytes: number, onLine: (line: string) => void): void {
  let parts: Buffer[] = [];
  let bytes = 0;
  socket.on("data", (chunk: Buffer) => {
    let start = 0;
    while (!socket.destroyed) {
      const end = chunk.indexOf(0x0a, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      bytes += part.length;
      if (bytes > maxBytes) {
        socket.destroy();
        return;
      }
      parts.push(part);
      if (end === -1) return;
      const line = Buffer.concat(parts).toString("utf8");
      parts = [];
      bytes = 0;
      start = end + 1;
      onLine(line);
    }
  });
}

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(fields: Fields, name: string): string {
  const value = fields[name];
  if (typeof value !== "string" || value === "") throw new Error(`"${name}" must be a text`);
  return value;
}

function oneOf<T extends string>(fields: Fields, name: string, values: readonly T[]): T {
  const value = values.find((value) => value === fields[name]);
  if (value === undefined) throw new Error(`"${name}" must be one of: ${values.join(", ")}`);
  return value;
}
const GOAL_MODES = ["manual", "accept_edits", "auto"] as const;
const AGENT_MODES = [...GOAL_MODES, "plan"] as const;

function wholeNumber(fields: Fields, name: string, min: number): number {
  const value = fields[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`"${name}" must be a whole number of at least ${min}`);
  }
  return value;
}

const taskId = (fields: Fields) => (fields.task_id === undefined ? {} : { task_id: text(fields, "task_id") });

/** Throws when a parameter is missing or wrong. Fields that are not in the protocol are dropped. */
const readParams: { [M in RuntimeMethod]: (fields: Fields) => RuntimeMethods[M]["params"] } = {
  status: () => ({}),
  subscribe: () => ({}),
  shutdown: () => ({}),
  "agents.list": (fields) => ({ fresh: fields.fresh === true }),
  "worktrees.create": (fields) => ({ agent_id: text(fields, "agent_id") }),
  "worktrees.remove": (fields) => ({ agent_id: text(fields, "agent_id") }),
  "worktrees.commit": (fields) => ({ agent_id: text(fields, "agent_id"), message: text(fields, "message") }),
  "worktrees.merge": (fields) => ({ agent_id: text(fields, "agent_id"), base: text(fields, "base") }),
  "goals.list": () => ({}),
  "projects.list": () => ({}),
  "projects.add": (fields) => ({ folder: text(fields, "folder") }),
  "projects.remove": (fields) => ({ project_id: text(fields, "project_id") }),
  "goals.create": (fields) => ({
    text: text(fields, "text"),
    ...(fields.mode !== undefined && { mode: oneOf(fields, "mode", GOAL_MODES) }),
    ...(fields.manager_id === undefined ? { project_id: text(fields, "project_id") } : { manager_id: text(fields, "manager_id") }),
  }),
  "goals.use_account": (fields) => ({ goal_id: text(fields, "goal_id"), agent_id: text(fields, "agent_id"), account_id: text(fields, "account_id") }),
  "goals.set_mode": (fields) => ({ goal_id: text(fields, "goal_id"), mode: oneOf(fields, "mode", GOAL_MODES) }),
  "agents.set_mode": (fields) => ({ agent_id: text(fields, "agent_id"), mode: fields.mode === null ? null : oneOf(fields, "mode", AGENT_MODES) }),
  "goals.start": (fields) => ({ goal_id: text(fields, "goal_id"), plan: text(fields, "plan") }),
  "goals.drop": (fields) => ({ goal_id: text(fields, "goal_id"), plan: text(fields, "plan") }),
  "goals.message": (fields) => ({ goal_id: text(fields, "goal_id"), text: text(fields, "text") }),
  "goals.pause": (fields) => ({ goal_id: text(fields, "goal_id") }),
  "goals.resume": (fields) => ({ goal_id: text(fields, "goal_id") }),
  "goals.cancel": (fields) => ({ goal_id: text(fields, "goal_id") }),
  "goals.update": (fields) => ({ goal_id: text(fields, "goal_id") }),
  "goals.merge": (fields) => ({ goal_id: text(fields, "goal_id"), base: text(fields, "base") }),
  "goals.changes": (fields) => ({ goal_id: text(fields, "goal_id"), ...taskId(fields) }),
  "goals.diff": (fields) => ({ goal_id: text(fields, "goal_id"), ...taskId(fields), path: text(fields, "path") }),
  "tasks.retry": (fields) => ({ goal_id: text(fields, "goal_id"), task_id: text(fields, "task_id") }),
  "tasks.accept": (fields) => ({ goal_id: text(fields, "goal_id"), task_id: text(fields, "task_id") }),
  stop_all: () => ({}),
  "accounts.list": () => ({}),
  "accounts.add": (fields) => {
    const { provider } = fields;
    if (provider !== "claude" && provider !== "codex") throw new Error('"provider" must be "claude" or "codex"');
    return { provider, name: text(fields, "name") };
  },
  "accounts.check": (fields) => ({ account_id: text(fields, "account_id") }),
  "accounts.remove": (fields) => ({ account_id: text(fields, "account_id") }),
  "accounts.unblock": (fields) => ({ account_id: text(fields, "account_id") }),
  "agents.handoff": (fields) => ({ agent_id: text(fields, "agent_id") }),
  "agents.use_account": (fields) => ({
    agent_id: text(fields, "agent_id"),
    account_id: text(fields, "account_id"),
    handoff: fields.handoff === "" ? "" : text(fields, "handoff"),
    last_run_id: fields.last_run_id === null || fields.last_run_id === undefined ? fields.last_run_id : text(fields, "last_run_id"),
  }),
  "changes.list": (fields) => ({ agent_id: text(fields, "agent_id") }),
  "changes.diff": (fields) => ({ agent_id: text(fields, "agent_id"), path: text(fields, "path") }),
  "files.list": (fields) => ({ agent_id: text(fields, "agent_id"), path: fields.path === "" ? "" : text(fields, "path") }),
  "files.read": (fields) => ({ agent_id: text(fields, "agent_id"), path: text(fields, "path") }),
  "agents.forget": (fields) => ({ agent_id: text(fields, "agent_id") }),
  "runs.start": (fields) => ({ agent_id: text(fields, "agent_id"), instruction: text(fields, "instruction") }),
  "runs.list": (fields) => ({
    ...(fields.limit !== undefined && { limit: wholeNumber(fields, "limit", 1) }),
    ...(fields.agent_id !== undefined && { agent_id: text(fields, "agent_id") }),
  }),
  "runs.events": (fields) => ({
    run_id: text(fields, "run_id"),
    ...(fields.after_seq !== undefined && { after_seq: wholeNumber(fields, "after_seq", 0) }),
  }),
  "runs.stop": (fields) => ({ run_id: text(fields, "run_id") }),
  "approvals.answer": (fields) => {
    const { decision } = fields;
    if (decision !== "allow" && decision !== "deny") throw new Error('"decision" must be "allow" or "deny"');
    return { approval_id: text(fields, "approval_id"), decision };
  },
};

const isMethod = (value: unknown): value is RuntimeMethod =>
  typeof value === "string" && Object.hasOwn(readParams, value);

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function parseRequest(line: string): { id: number; method: unknown; params: unknown } {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    throw new Error("Not a JSON line");
  }
  if (!isObject(request) || typeof request.id !== "number") throw new Error('A request needs a number as "id"');
  return { id: request.id, method: request.method, params: request.params };
}

function send(socket: Socket, line: string): void {
  if (!socket.writable) return;
  // Checked before writing, so one large answer still gets through to a client that reads.
  if (socket.writableLength > MAX_UNSENT_BYTES) socket.destroy();
  else socket.write(line);
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // Stays on after the start: a failed accept later must not end the process.
    server.on("error", reject);
    // The socket file is created inside `listen`, so it never exists with wider permissions.
    const umask = process.umask(0o177);
    try {
      server.listen(path, resolve);
    } finally {
      process.umask(umask);
    }
  });
}

/** The caller must hold the device lock: a socket file at `path` is taken for a leftover and removed. */
export async function startLocalApi(path: string, handlers: RuntimeHandlers): Promise<LocalApi> {
  const clients = new Set<Socket>();
  const subscribers = new Set<Socket>();
  let closing = false;

  function call<M extends Exclude<RuntimeMethod, "subscribe">>(method: M, fields: Fields) {
    return handlers[method](readParams[method](fields));
  }

  async function answer(socket: Socket, line: string): Promise<void> {
    let id = 0;
    let response: RuntimeResponse;
    try {
      const request = parseRequest(line);
      id = request.id;
      if (!isMethod(request.method)) throw new Error("Unknown method");
      if (!isObject(request.params)) throw new Error('"params" must be an object');
      if (request.method === "subscribe") {
        response = { id, result: true };
        subscribers.add(socket);
      } else {
        response = { id, result: await call(request.method, request.params) };
      }
    } catch (err) {
      response = { id, error: messageOf(err) };
    }
    send(socket, `${JSON.stringify(response)}\n`);
  }

  const server = createServer((socket) => {
    clients.add(socket);
    socket.on("error", () => {}); // A client that went away. "close" follows.
    socket.on("close", () => {
      clients.delete(socket);
      subscribers.delete(socket);
    });
    readLines(socket, MAX_REQUEST_BYTES, (line) => {
      if (!closing) void answer(socket, line);
    });
  });

  if (process.platform !== "win32") {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) rmSync(path);
  }
  await listen(server, path);
  if (process.platform !== "win32") chmodSync(path, 0o600);

  function push(message: RuntimePush): void {
    if (subscribers.size === 0) return;
    const line = `${JSON.stringify(message)}\n`;
    for (const socket of subscribers) send(socket, line);
  }

  return {
    publish: (record) => push({ event: record }),
    publishGoal: (goal) => push({ goal }),
    publishAccounts: (accounts) => push({ accounts }),
    close() {
      closing = true;
      return new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of clients) {
          socket.end();
          setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref();
        }
      });
    },
  };
}
