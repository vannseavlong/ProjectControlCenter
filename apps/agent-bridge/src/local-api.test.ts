import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunEventRecord, RuntimeHandlers } from "@pcc/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLines, startLocalApi, type LocalApi } from "./local-api";

const handlers = {
  status: vi.fn<RuntimeHandlers["status"]>(),
  "agents.list": vi.fn<RuntimeHandlers["agents.list"]>(),
  "goals.list": vi.fn<RuntimeHandlers["goals.list"]>(),
  "projects.list": vi.fn<RuntimeHandlers["projects.list"]>(),
  "projects.add": vi.fn<RuntimeHandlers["projects.add"]>(),
  "projects.remove": vi.fn<RuntimeHandlers["projects.remove"]>(),
  "goals.use_account": vi.fn<RuntimeHandlers["goals.use_account"]>(),
  "goals.create": vi.fn<RuntimeHandlers["goals.create"]>(),
  "goals.set_mode": vi.fn<RuntimeHandlers["goals.set_mode"]>(),
  "agents.set_mode": vi.fn<RuntimeHandlers["agents.set_mode"]>(),
  "goals.start": vi.fn<RuntimeHandlers["goals.start"]>(),
  "goals.drop": vi.fn<RuntimeHandlers["goals.drop"]>(),
  "goals.message": vi.fn<RuntimeHandlers["goals.message"]>(),
  "goals.pause": vi.fn<RuntimeHandlers["goals.pause"]>(),
  "goals.resume": vi.fn<RuntimeHandlers["goals.resume"]>(),
  "goals.cancel": vi.fn<RuntimeHandlers["goals.cancel"]>(),
  "goals.update": vi.fn<RuntimeHandlers["goals.update"]>(),
  "goals.merge": vi.fn<RuntimeHandlers["goals.merge"]>(),
  "goals.changes": vi.fn<RuntimeHandlers["goals.changes"]>(),
  "goals.diff": vi.fn<RuntimeHandlers["goals.diff"]>(),
  "tasks.retry": vi.fn<RuntimeHandlers["tasks.retry"]>(),
  "tasks.accept": vi.fn<RuntimeHandlers["tasks.accept"]>(),
  "accounts.list": vi.fn<RuntimeHandlers["accounts.list"]>(),
  "accounts.add": vi.fn<RuntimeHandlers["accounts.add"]>(),
  "accounts.check": vi.fn<RuntimeHandlers["accounts.check"]>(),
  "accounts.remove": vi.fn<RuntimeHandlers["accounts.remove"]>(),
  "accounts.unblock": vi.fn<RuntimeHandlers["accounts.unblock"]>(),
  "agents.handoff": vi.fn<RuntimeHandlers["agents.handoff"]>(),
  "agents.use_account": vi.fn<RuntimeHandlers["agents.use_account"]>(),
  "stop_all": vi.fn<RuntimeHandlers["stop_all"]>(),
  "worktrees.create": vi.fn<RuntimeHandlers["worktrees.create"]>(),
  "worktrees.remove": vi.fn<RuntimeHandlers["worktrees.remove"]>(),
  "worktrees.commit": vi.fn<RuntimeHandlers["worktrees.commit"]>(),
  "worktrees.merge": vi.fn<RuntimeHandlers["worktrees.merge"]>(),
  "changes.list": vi.fn<RuntimeHandlers["changes.list"]>(),
  "changes.diff": vi.fn<RuntimeHandlers["changes.diff"]>(),
  "files.list": vi.fn<RuntimeHandlers["files.list"]>(),
  "files.read": vi.fn<RuntimeHandlers["files.read"]>(),
  "agents.forget": vi.fn<RuntimeHandlers["agents.forget"]>(),
  "runs.start": vi.fn<RuntimeHandlers["runs.start"]>(),
  shutdown: vi.fn<RuntimeHandlers["shutdown"]>(),
  "runs.list": vi.fn<RuntimeHandlers["runs.list"]>(),
  "runs.events": vi.fn<RuntimeHandlers["runs.events"]>(),
  "runs.stop": vi.fn<RuntimeHandlers["runs.stop"]>(),
  "approvals.answer": vi.fn<RuntimeHandlers["approvals.answer"]>(),
};
const status = { protocol: 2, device_id: "d", device_name: "Mac", max_parallel: 2, active: [], queued: [], approvals: [] };
const record = (text: string): RunEventRecord => ({ seq: 1, run_id: "r", at: "now", event: { type: "text", text } });

let folder: string;
let path: string;
let api: LocalApi;
let sockets: Socket[];

beforeEach(async () => {
  vi.resetAllMocks();
  handlers.status.mockReturnValue(status);
  handlers["runs.list"].mockReturnValue([]);
  handlers["runs.stop"].mockResolvedValue(true);
  handlers["approvals.answer"].mockReturnValue(true);
  folder = mkdtempSync(join(tmpdir(), "pcc-api-"));
  path = join(folder, "runtime.sock");
  sockets = [];
  api = await startLocalApi(path, handlers);
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await api.close();
  rmSync(folder, { recursive: true, force: true });
});

function open() {
  const socket = connect(path);
  sockets.push(socket);
  const received: unknown[] = [];
  readLines(socket, Infinity, (line) => received.push(JSON.parse(line)));
  let closed = false;
  socket.on("error", () => {});
  socket.on("close", () => (closed = true));
  return {
    socket,
    received,
    isClosed: () => closed,
    ask: (id: unknown, method: unknown, params: unknown = {}) =>
      socket.write(`${JSON.stringify({ id, method, params })}\n`),
    async next(count: number) {
      await vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(count));
      return received;
    },
  };
}

describe("requests", () => {
  it("answers each with its id", async () => {
    const client = open();
    client.ask(1, "status");
    client.ask(2, "runs.stop", { run_id: "r1", extra: 1 });
    client.ask(3, "approvals.answer", { approval_id: "a1", decision: "deny" });
    const received = await client.next(3);
    expect(received).toContainEqual({ id: 1, result: status });
    expect(received).toContainEqual({ id: 2, result: true });
    expect(received).toContainEqual({ id: 3, result: true });
    expect(handlers["runs.stop"]).toHaveBeenCalledWith({ run_id: "r1" });
    expect(handlers["approvals.answer"]).toHaveBeenCalledWith({ approval_id: "a1", decision: "deny" });
  });

  it("refuses wrong ones without calling a handler", async () => {
    const client = open();
    const wrong: [unknown, unknown][] = [
      ["nope", {}],
      ["constructor", {}],
      [["status"], {}],
      ["status", null],
      ["status", []],
      ["runs.list", { limit: "5" }],
      ["runs.list", { limit: -1 }],
      ["runs.list", { agent_id: 3 }],
      ["runs.events", {}],
      ["runs.events", { run_id: "r", after_seq: 1.5 }],
      ["runs.stop", { run_id: 1 }],
      ["approvals.answer", { approval_id: "a", decision: "yes" }],
      ["approvals.answer", { approval_id: "a" }],
      ["approvals.answer", { decision: "allow" }],
    ];
    wrong.forEach(([method, params], index) => client.ask(index + 1, method, params));
    const received = await client.next(wrong.length);
    expect(received).toEqual(wrong.map((_, index) => ({ id: index + 1, error: expect.any(String) })));
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });

  it("answers lines it can't read with id 0 and goes on", async () => {
    const client = open();
    client.socket.write('{"id":1,\nnull\n\n{"id":"1","method":"status","params":{}}\n');
    client.ask(7, "status");
    const received = await client.next(5);
    expect(received.slice(0, 4)).toEqual(Array(4).fill({ id: 0, error: expect.any(String) }));
    expect(received[4]).toEqual({ id: 7, result: status });
  });

  it("returns the message of a handler that throws", async () => {
    handlers.status.mockImplementation(() => {
      throw new Error("broken");
    });
    handlers["runs.stop"].mockRejectedValue(new Error("later"));
    const client = open();
    client.ask(1, "status");
    client.ask(2, "runs.stop", { run_id: "r" });
    const received = await client.next(2);
    expect(received).toContainEqual({ id: 1, error: "broken" });
    expect(received).toContainEqual({ id: 2, error: "later" });
  });

  it("puts characters that arrive in pieces together", async () => {
    const client = open();
    const bytes = Buffer.from(`${JSON.stringify({ id: 1, method: "runs.stop", params: { run_id: "é😀" } })}\n`);
    for (const byte of bytes) {
      client.socket.write(Buffer.from([byte]));
      await new Promise((resolve) => setImmediate(resolve));
    }
    await client.next(1);
    expect(handlers["runs.stop"]).toHaveBeenCalledWith({ run_id: "é😀" });
  });

  it("drops a client whose line passes 1 MB", async () => {
    const [client, other] = [open(), open()];
    client.socket.write("x".repeat(1024 * 1024 + 1));
    await vi.waitFor(() => expect(client.isClosed()).toBe(true));
    other.ask(1, "status");
    expect(await other.next(1)).toHaveLength(1);
  });
});

describe("events", () => {
  it("go only to connections that subscribed", async () => {
    const [subscriber, other] = [open(), open()];
    subscriber.ask(1, "subscribe");
    await subscriber.next(1);
    api.publish(record("a\u2028b\n"));
    expect(await subscriber.next(2)).toEqual([{ id: 1, result: true }, { event: record("a\u2028b\n") }]);
    other.ask(1, "status");
    expect(await other.next(1)).toEqual([{ id: 1, result: status }]);
  });

  it("disconnects a subscriber that does not read", async () => {
    const [lazy, good] = [open(), open()];
    lazy.ask(1, "subscribe");
    good.ask(1, "subscribe");
    await Promise.all([lazy.next(1), good.next(1)]);
    lazy.socket.pause();
    const big = record("x".repeat(1024 * 1024));
    for (let i = 0; i < 14; i++) {
      api.publish(big);
      await good.next(i + 2);
    }
    lazy.socket.resume();
    await vi.waitFor(() => expect(lazy.isClosed()).toBe(true));
    expect(lazy.received.length).toBeLessThan(15);
    expect(good.isClosed()).toBe(false);
  });

  it("survive a client that leaves in the middle of a write", async () => {
    const client = open();
    client.ask(1, "subscribe");
    await client.next(1);
    client.socket.pause();
    api.publish(record("x".repeat(4 * 1024 * 1024)));
    client.socket.destroy();
    api.publish(record("after"));
    const other = open();
    other.ask(1, "status");
    expect(await other.next(1)).toHaveLength(1);
    api.publish(record("later"));
  });
});

describe("socket", () => {
  it.skipIf(process.platform === "win32")("is only for this user and leaves the umask alone", () => {
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const umask = process.umask(0o022);
    process.umask(umask);
    expect(umask).not.toBe(0o177);
  });

  it.skipIf(process.platform === "win32")("replaces a leftover socket but no other file", async () => {
    const second = await startLocalApi(path, handlers);
    const client = open();
    client.ask(1, "status");
    expect(await client.next(1)).toHaveLength(1);
    client.socket.destroy();
    await second.close();

    const file = join(folder, "file");
    writeFileSync(file, "keep");
    await expect(startLocalApi(file, handlers)).rejects.toThrow(/EADDRINUSE/);
    expect(statSync(file).isFile()).toBe(true);
  });

  it("delivers what was published before close, then takes no more requests", async () => {
    const client = open();
    client.ask(1, "subscribe");
    await client.next(1);
    api.publish(record("last"));
    const closing = api.close();
    client.ask(2, "runs.stop", { run_id: "r" });
    await closing;
    await vi.waitFor(() => expect(client.isClosed()).toBe(true));
    expect(client.received).toEqual([{ id: 1, result: true }, { event: record("last") }]);
    expect(handlers["runs.stop"]).not.toHaveBeenCalled();
    // For afterEach.
    api = { publish: () => {}, publishGoal: () => {}, publishAccounts: () => {}, close: () => Promise.resolve() };
    await new Promise<void>((resolve) => {
      const free = createServer().listen(path, () => free.close(() => resolve()));
    });
  });
});
