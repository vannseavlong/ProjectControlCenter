import type { AgentEvent, Approval, Decision, EndedStatus, Goal, Run, RunEventRecord, RunStatus, Worktree } from "@pcc/protocol";

/** How a portal message ended. Kept until the sheet has it. */
export interface Outcome {
  command_id: string;
  status: "pending" | "done" | "failed";
  /** Null leaves the sheet's `result` as it is. */
  result: string | null;
}

/** A process that may outlive a killed runtime. A pid alone may belong to another program by now. */
export interface ProcessRecord {
  run_id: string;
  pid: number;
  /** Start time as `ps` prints it. */
  started: string;
}

/** Agent activity of this computer. One process writes it. Everything is synchronous. */
export interface LocalDb {
  /** `running` unless told otherwise. */
  createRun(
    run: Pick<Run, "agent_id" | "agent_name" | "command_id" | "instruction" | "cwd"> &
      Partial<Pick<Run, "goal_id" | "task_id">> & { status?: "queued" | "running" },
  ): Run;
  getRun(id: string): Run | null;
  /** The newest run of a portal message. */
  findRunOfCommand(commandId: string): Run | null;
  /** Newest first. Default limit 50. */
  listRuns(filter?: { limit?: number; agent_id?: string; status?: RunStatus[] }): Run[];
  setRunSession(id: string, sessionId: string): Run;
  /** Starts a queued run: from now on it is `running`, in `cwd`. */
  startRun(id: string, cwd: string): Run;
  setRunStatus(id: string, status: "running" | "waiting"): Run;
  /**
   * Ends a run once: sets `ended_at`, cancels its pending approvals, forgets its process, and stores
   * the outcome for the sheet if given, all in one transaction. Returns null if it had already ended.
   */
  endRun(
    id: string,
    end: { status: EndedStatus; result: string },
    outcome?: Outcome,
  ): { run: Run; cancelled: Approval[] } | null;

  /** Returns null for `text_delta`, which is not stored. */
  addEvent(runId: string, event: AgentEvent): number | null;
  listEvents(runId: string, afterSeq?: number): RunEventRecord[];

  createApproval(approval: Pick<Approval, "run_id" | "agent_id" | "tool" | "detail">): Approval;
  /** Null when it is not pending any more. An approval is answered at most once. */
  answerApproval(id: string, decision: Decision): Approval | null;
  /** The question was withdrawn. Null when it is not pending any more. */
  cancelApproval(id: string): Approval | null;
  /** Oldest first. */
  pendingApprovals(): Approval[];

  getSession(agentId: string): string | null;
  /** An empty id means: start a new one. */
  saveSession(agentId: string, sessionId: string): void;

  getWorktree(agentId: string): Worktree | null;
  createWorktree(worktree: Worktree): void;
  deleteWorktree(agentId: string): void;

  getGoal(id: string): Goal | null;
  /** Adds it, or replaces the one with this id. */
  saveGoal(goal: Goal): void;
  /** Newest first. */
  listGoals(): Goal[];

  /** Replaces an earlier outcome of the same command. */
  saveOutcome(outcome: Outcome): void;
  listOutcomes(): Outcome[];
  deleteOutcome(commandId: string): void;

  saveProcess(process: ProcessRecord): void;
  listProcesses(): ProcessRecord[];
  deleteProcess(runId: string): void;

  /** Copies the database to `<folder>/pcc-YYYY-MM-DD.db` once a day and keeps the newest `keep`. */
  backup(folder: string, keep: number): Promise<void>;
  close(): void;
}
