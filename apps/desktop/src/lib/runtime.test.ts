import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RuntimeClient } from "./runtime";
import type { Shell } from "./shell";

let onLine: (connection: number, line: string) => void;
let onClosed: (connection: number) => void;
let sent: { id: number; method: string }[];
let connections: number;
const listener = { onOpen: vi.fn(), onLost: vi.fn(), onEvent: vi.fn(), onGoal: vi.fn(), onAccounts: vi.fn() };
const shell = {
  connect: vi.fn(async () => ++connections),
  sendLine: vi.fn(async (line: string) => {
    const request = JSON.parse(line);
    sent.push(request);
    if (request.method === "subscribe") onLine(connections, JSON.stringify({ id: request.id, result: true }));
  }),
  onLine: vi.fn(async (handler: typeof onLine) => void (onLine = handler)),
  onClosed: vi.fn(async (handler: typeof onClosed) => void (onClosed = handler)),
};

async function connected(): Promise<RuntimeClient> {
  const client = new RuntimeClient(shell as unknown as Shell, listener);
  await client.start();
  await vi.advanceTimersByTimeAsync(0);
  return client;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sent = [];
  connections = 0;
});
afterEach(() => vi.useRealTimers());

it("matches answers to requests and passes events on", async () => {
  const client = await connected();
  expect(listener.onOpen).toHaveBeenCalledTimes(1);
  const status = client.call("status", {});
  const failing = client.call("runs.stop", { run_id: "r1" });
  onLine(1, JSON.stringify({ id: sent[2]!.id, error: "nope" }));
  onLine(1, JSON.stringify({ id: sent[1]!.id, result: { protocol: 2 } }));
  await expect(status).resolves.toEqual({ protocol: 2 });
  await expect(failing).rejects.toThrow("nope");
  onLine(1, JSON.stringify({ event: { seq: 1 } }));
  expect(listener.onEvent).toHaveBeenCalledWith({ seq: 1 });
});

it("fails open requests and reconnects when the runtime goes away", async () => {
  const client = await connected();
  const open = client.call("status", {});
  onClosed(1);
  await expect(open).rejects.toThrow("lost");
  expect(listener.onLost).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(listener.onOpen).toHaveBeenCalledTimes(2);
  onClosed(1); // The old connection's end comes late.
  expect(listener.onLost).toHaveBeenCalledTimes(1);
});

it("keeps trying while the runtime is not running", async () => {
  shell.connect.mockRejectedValueOnce("refused").mockRejectedValueOnce("refused");
  const client = await connected();
  await expect(client.call("status", {})).rejects.toThrow("not running");
  await vi.advanceTimersByTimeAsync(4_000);
  expect(listener.onOpen).toHaveBeenCalledTimes(1);
});

it("passes goals on, and gives Git work for goals and tasks more time", async () => {
  const client = await connected();
  onLine(connections, JSON.stringify({ goal: { id: "g1" } }));
  expect(listener.onGoal).toHaveBeenCalledWith({ id: "g1" });
  const settled = vi.fn();
  client.call("goals.merge", { goal_id: "g1", base: "main" }).then(settled, settled);
  client.call("tasks.accept", { goal_id: "g1", task_id: "T1" }).then(settled, settled);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(settled).not.toHaveBeenCalled();
});
