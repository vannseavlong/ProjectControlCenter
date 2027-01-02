import type { Account, AccountInfo, AgentEvent, AgentMode, Approval, Decision, EndedStatus, Goal, ProjectFolder, Run, RunEventRecord, RunStatus, Worktree } from "@pcc/protocol";

/** How a portal message ended. Kept until the sheet has it. */
export interface Outcome {
  command_id: string;
  status: "pending" | "done" | "failed";
  /** Null leaves the sheet's `result` as it is. */
  result: string | null;
}

export type Usage = Pick<Run, "input_tokens" | "output_tokens" | "cost_usd">;

/** The account an agent was given, and what its next conversation has to start with. Empty: nothing. */
export interface Placement {
  agent_id: string;
  account_id: string;
  handoff: string;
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
  setRunAccount(id: string, accountId: string): Run;
  setRunStatus(id: string, status: "running" | "waiting"): Run;
  /**
   * Ends a run once: sets `ended_at`, cancels its pending approvals, forgets its process, and stores
   * the outcome for the sheet if given, all in one transaction. Returns null if it had already ended.
   */
  endRun(
    id: string,
    end: { status: EndedStatus; result: string; usage?: Usage },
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
  /** Starts a new conversation that has nothing to do with the one before. */
  forgetSession(agentId: string): void;
  /** Runs of the agent's conversation that have ended, oldest first, also from before it changed accounts. No goals. */
  conversation(agentId: string, limit: number): Run[];
  /** The same for a task of a goal, or for its manager. */
  jobConversation(goalId: string, taskId: string | null, limit: number): Run[];
  /** Null for a session from before there were accounts. */
  accountOfSession(sessionId: string): string | null;

  /** Oldest first. */
  listAccounts(): Account[];
  createAccount(account: Account): void;
  /** Throws when an agent still has it. */
  deleteAccount(id: string): void;
  saveLimits(id: string, limits: Account["limits"]): void;
  /** Runs that ended after `since`, by account. */
  usageSince(since: string): Map<string, AccountInfo["week"]>;
  getPlacement(agentId: string): Placement | null;
  listPlacements(): Placement[];
  savePlacement(placement: Placement): void;

  /** Null when none was chosen. */
  getMode(agentId: string): AgentMode | null;
  saveMode(agentId: string, mode: AgentMode | null): void;

  getWorktree(agentId: string): Worktree | null;
  createWorktree(worktree: Worktree): void;
  deleteWorktree(agentId: string): void;

  /** By name. */
  listProjects(): ProjectFolder[];
  createProject(project: ProjectFolder): void;
  deleteProject(id: string): void;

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
