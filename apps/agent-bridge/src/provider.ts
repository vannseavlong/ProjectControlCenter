import type { AgentEvent, Decision } from "@pcc/protocol";

export interface TurnOptions {
  cwd: string;
  prompt: string;
  /** Continue this session. If the vendor no longer has it, the provider starts a new one. */
  resumeSessionId?: string;
  /** True: every tool runs without asking, so `onApproval` is never called. */
  fullAccess: boolean;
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
  costUsd: number | null;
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
  id: string;
  /** Throws when the vendor's program is missing or too old to ask for approval. */
  verify(): Promise<void>;
  startTurn(options: TurnOptions): Turn;
}
