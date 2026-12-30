import type { AccountInfo, Goal, RunEventRecord, RuntimeMethod, RuntimeMethods } from "@pcc/protocol";
import type { Shell } from "./shell";

const RETRY_MS = 2_000;
const REQUEST_TIMEOUT_MS = 40_000; // The runtime itself gives the sheet 30 s.
const GIT_TIMEOUT_MS = 15 * 60_000; // Git can be slow in a large project, and goes on anyway.

interface Waiting {
  resolve: (result: never) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RuntimeListener {
  /** Connected and subscribed. */
  onOpen(): void;
  onLost(): void;
  onEvent(record: RunEventRecord): void;
  onGoal(goal: Goal): void;
  onAccounts(accounts: AccountInfo[]): void;
}

/** Speaks the protocol with the runtime and reconnects for as long as the window is open. */
export class RuntimeClient {
  private connection: number | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  /** Lines can arrive before `connect` has returned the connection's number. */
  private early: { connection: number; line: string }[] = [];
  private earlyClosed = new Set<number>();
  private connecting = false;

  constructor(
    private readonly shell: Shell,
    private readonly listener: RuntimeListener,
  ) {}

  async start(): Promise<void> {
    await this.shell.onLine((connection, line) => {
      if (connection === this.connection) this.read(line);
      else if (this.connecting) this.early.push({ connection, line });
    });
    await this.shell.onClosed((connection) => {
      if (connection === this.connection) this.lost();
      else if (this.connecting) this.earlyClosed.add(connection);
    });
    void this.connect();
  }

  call<M extends RuntimeMethod>(method: M, params: RuntimeMethods[M]["params"]): Promise<RuntimeMethods[M]["result"]> {
    if (this.connection === null) return Promise.reject(new Error("The agent runtime is not running."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error("The agent runtime did not answer in time."));
      }, /^(worktrees|goals|tasks)\./.test(method) ? GIT_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      this.shell.sendLine(JSON.stringify({ id, method, params })).catch((err: unknown) => {
        this.waiting.delete(id);
        clearTimeout(timer);
        reject(new Error(String(err)));
      });
    });
  }

  private async connect(): Promise<void> {
    this.connecting = true;
    this.early = [];
    this.earlyClosed.clear();
    try {
      const connection = await this.shell.connect();
      this.connection = connection;
      this.connecting = false;
      for (const early of this.early) if (early.connection === connection) this.read(early.line);
      if (this.earlyClosed.has(connection)) return this.lost();
      await this.call("subscribe", {});
      if (this.connection === connection) this.listener.onOpen();
    } catch {
      this.connecting = false;
      this.lost();
    }
  }

  private lost(): void {
    this.connection = null;
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(new Error("The connection to the agent runtime was lost."));
    }
    this.waiting.clear();
    this.listener.onLost();
    this.retry ??= setTimeout(() => {
      this.retry = undefined;
      void this.connect();
    }, RETRY_MS);
  }
  private retry: ReturnType<typeof setTimeout> | undefined;

  private read(line: string): void {
    const message = JSON.parse(line) as { event: RunEventRecord } | { goal: Goal } | { accounts: AccountInfo[] } | { id: number; result?: unknown; error?: string };
    if ("event" in message) return this.listener.onEvent(message.event);
    if ("goal" in message) return this.listener.onGoal(message.goal);
    if ("accounts" in message) return this.listener.onAccounts(message.accounts);
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id);
    clearTimeout(waiting.timer);
    if (message.error !== undefined) waiting.reject(new Error(message.error));
    else waiting.resolve(message.result as never);
  }
}
