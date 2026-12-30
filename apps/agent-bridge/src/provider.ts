import type { AgentEvent, Decision, ProviderId } from "@pcc/protocol";

/** Something the agent can call in this program. */
export interface TurnTool {
  name: string;
  description: string;
  /** JSON Schema of the input. The vendor does not promise to keep to it, so check. */
  schema: Record<string, unknown>;
  /** Returns what the agent reads. What it throws is shown to the agent as an error it can correct. */
  run(input: Record<string, unknown>): Promise<string>;
}

export interface TurnOptions {
  /** Where the vendor's program keeps the account. Null: its usual place. */
  accountFolder: string | null;
  cwd: string;
  prompt: string;
  /** Continue this session. If the vendor no longer has it, the provider starts a new one. */
  resumeSessionId?: string;
  /** True: every tool runs without asking, so `onApproval` is never called. */
  fullAccess: boolean;
  /** The agent can read the project and call `tools`, but change nothing. */
  readOnly?: boolean;
  /** Files and folders its commands must not change. Its commands are then in the sandbox in any case. */
  protect?: string[];
  tools?: TurnTool[];
  /** Upper limit for one turn, at the vendor's list prices. Codex has no such limit and ignores it. */
  budgetUsd?: number;
  /** Working time allowed. Time spent waiting for an approval does not count. */
  timeoutMs: number;
  /** Called before each launch, so the session is known even if the turn never finishes. */
  onSession(sessionId: string): void;
  /** Called with the process id after each launch. The process leads its own process group. */
  onProcess(pid: number): void;
  onEvent(event: AgentEvent): void;
  /** `requestId` is unique within the turn. Answer with `Turn.answer`. */
  onApproval(request: { requestId: string; tool: string; detail: string }): void;
  /** The provider withdrew a request, so nobody has to answer it any more. */
  onApprovalCancelled(requestId: string): void;
}

export interface TurnResult {
  /** `stopped`: ended by `Turn.stop`. `timeout`: ended by the time limit. */
  outcome: "done" | "failed" | "stopped" | "timeout";
  /** The final answer, or what went wrong. Never empty. */
  text: string;
  /** Actions that were denied, such as "Bash: git push", without repeats. */
  denied: string[];
  exitCode: number | null;
  /** Null where the vendor said nothing. */
  usage: { input_tokens: number | null; output_tokens: number | null; cost_usd: number | null };
}

export interface Turn {
  /** Never rejects. */
  done: Promise<TurnResult>;
  /** Unknown and already answered ids are ignored. */
  answer(requestId: string, decision: Decision): void;
  /** Ends the turn properly, and by force if it does not react. The session can be continued. */
  stop(): void;
  /** Ends it at once, for a forced exit. */
  kill(): void;
}

export interface Provider {
  id: ProviderId;
  /** Throws when the vendor's program is missing or too old to ask for approval. */
  verify(): Promise<void>;
  startTurn(options: TurnOptions): Turn;
  /** For the owner's terminal. */
  signInCommand(folder: string | null): string;
  /** Asks the vendor's program who is signed in. Throws when it doesn't say. */
  whoIsSignedIn(folder: string | null): Promise<{ signed_in: boolean; detail: string | null }>;
  signOut(folder: string): Promise<void>;
}
