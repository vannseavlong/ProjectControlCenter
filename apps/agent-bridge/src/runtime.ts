import { isAbsolute } from "node:path";
import { agentsTable, dropPendingReads } from "@pcc/db";
import type { LocalDb, Outcome } from "@pcc/local-db";
import type { AgentEvent, Approval, Decision, Run, RunEvent, RunEventRecord, RunStatus } from "@pcc/protocol";
import type { Agent, Command, RunSignal } from "@pcc/types";
import { config } from "./config";
import { foldersOverlap } from "./folders";
import { logger } from "./logger";
import { Outbox } from "./outbox";
import type { Activity, Presence } from "./presence";
import type { Provider, Turn, TurnResult } from "./provider";
import { rememberProcess } from "./leftover";
import { claimNextPending, failInterrupted, readSignals } from "./queue";
import { sheetCall } from "./sheet-call";

type StopReason = "owner" | "shutdown" | "unanswered";

interface ActiveRun {
  run: Run;
  turn: Turn;
  /** Open questions, by approval id. */
  approvals: Map<string, { approval: Approval; requestId: string }>;
  stopReason: StopReason | null;
  waitTimer: NodeJS.Timeout | undefined;
}

export interface RuntimeOptions {
  db: LocalDb;
  provider: Provider;
  presence: Presence;
  deviceId: string;
  /** Receives everything that happens, for clients on this computer. */
  publish: (record: RunEventRecord) => void;
  /** Called when a run ends or stops counting, so the next message need not wait for the next poll. */
  onFree: () => void;
}

/** Starts agents, passes their questions to the owner, and records how each run ends. */
export class Runtime {
  private readonly active = new Map<string, ActiveRun>();
  /** Commands taken by this process, by id. The agent and folder are set until the command is over. */
  private readonly taken = new Map<string, { agentId: string; folder: string } | null>();
  /** Commands seen in progress that belong to other computers. */
  private readonly foreign = new Set<string>();
  private readonly work = new Set<Promise<void>>();
  private readonly outbox: Outbox;
  private closing = false;

  constructor(private readonly options: RuntimeOptions) {
    this.outbox = new Outbox(options.db);
  }

  get busy(): boolean {
    return this.work.size > 0;
  }

  activeRuns(): Run[] {
    return [...this.active.values()].map(({ run }) => run);
  }

  /** One round of the poll loop. Throws when the sheet can't be reached; running agents go on. */
  async poll(): Promise<void> {
    const { deviceId } = this.options;
    let unsaved: unknown;
    await this.outbox.flush().catch((err: unknown) => (unsaved = err));
    // Also when a result can't be saved: the owner must be able to stop an agent.
    if (this.active.size > 0) this.applySignals(await readSignals(deviceId));
    if (unsaved) throw unsaved; // Without its result a finished command would count as interrupted.
    await failInterrupted(deviceId, (id) => this.repair(id) || this.taken.has(id), this.foreign);
    while (!this.closing && this.runningCount() < config.maxParallel) {
      const claim = await claimNextPending(deviceId, (command, agent) => this.canRun(command, agent));
      if (!claim) break;
      this.start(claim.command, claim.agent);
    }
  }

  /** Ends a run's current turn. The conversation stays. */
  stop(runId: string, reason: StopReason = "owner"): boolean {
    const active = this.active.get(runId);
    if (!active) return false;
    active.stopReason ??= reason;
    active.turn.stop();
    return true;
  }

  answer(approvalId: string, decision: Decision): boolean {
    const active = [...this.active.values()].find((candidate) => candidate.approvals.has(approvalId));
    if (!active) return false;
    const approval = this.options.db.answerApproval(approvalId, decision);
    if (!approval) return false;
    const { requestId } = active.approvals.get(approvalId)!;
    active.approvals.delete(approvalId);
    active.turn.answer(requestId, decision);
    logger.info("approval answered", { agent_id: approval.agent_id, approval_id: approvalId, decision });
    this.publish(active.run.id, { type: "approval_changed", approval });
    this.showState(active);
    return true;
  }

  /** Takes nothing new. Runs that work may finish, runs that wait for the owner are ended. */
  close(): void {
    this.closing = true;
    for (const active of this.active.values()) {
      if (active.approvals.size > 0) this.stop(active.run.id, "shutdown");
    }
  }

  /** For a forced exit: agents have their own process groups and would go on unsupervised. */
  kill(): void {
    for (const { turn } of this.active.values()) turn.kill();
  }

  /** Resolves once every run has ended and was recorded. */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.all(this.work);
  }

  /** Writes what the sheet does not have yet. */
  flush(): Promise<void> {
    return this.outbox.flush();
  }

  /** A run that waits for the owner uses no computer time, so it does not take up a place. Once answered it goes on at once. */
  private runningCount(): number {
    return this.work.size - [...this.active.values()].filter(({ approvals }) => approvals.size > 0).length;
  }

  /**
   * True when the sheet is behind on this command. If its run is over, a request that timed out has
   * reached the sheet late and undone the result, so the result is sent again. Never run it twice.
   */
  private repair(commandId: string): boolean {
    if (this.taken.get(commandId)) return true; // At work right now.
    const { db } = this.options;
    if (db.listOutcomes().some((outcome) => outcome.command_id === commandId)) return true;
    const run = db.findRunOfCommand(commandId);
    if (!run?.ended_at) return false;
    logger.warn("the sheet lost a result, sending it again", { command_id: commandId, run_id: run.id });
    this.save({
      command_id: commandId,
      status: run.status === "done" ? "done" : "failed",
      result: forSheet(run.result ?? "", []),
    });
    return true;
  }

  private canRun(command: Command, agent: Agent): boolean {
    if (this.repair(command._id) || this.taken.has(command._id)) return false;
    for (const place of this.taken.values()) {
      if (!place) continue;
      if (place.agentId === agent._id || foldersOverlap(place.folder, agent.local_project_path)) return false;
    }
    return true;
  }

  private start(command: Command, agent: Agent): void {
    this.taken.set(command._id, { agentId: agent._id, folder: agent.local_project_path });
    let ran = true;
    const work = this.execute(command, agent)
      .then((result) => {
        ran = result;
      })
      .catch((err: unknown) => {
        logger.error("command could not be run", { command_id: command._id, error: message(err) });
        this.save({ command_id: command._id, status: "failed", result: `Could not run this: ${message(err)}` });
        this.show(agent._id, { state: "needs_you" });
      })
      .finally(() => {
        // Remembered after it ran, so a slow, outdated read can't make it look pending or interrupted.
        if (ran) this.taken.set(command._id, null);
        else this.taken.delete(command._id);
        this.work.delete(work);
        if (ran) this.options.onFree();
      });
    this.work.add(work);
  }

  /**
   * Runs one claimed command. Returns false when it was put back instead. Never writes the `agents`
   * row: the portal edits it, and lsdb writes whole rows, so one of two changes would be lost.
   */
  private async execute(command: Command, claimedFor: Agent): Promise<boolean> {
    const { db, provider } = this.options;
    const agent = await this.readAgent(command);
    if (agent === "unreadable") return false;
    if (!agent) {
      this.save({ command_id: command._id, status: "failed", result: `Agent ${command.agent_id} no longer exists.` });
      return true;
    }
    const changed =
      agent.status !== "active" ||
      agent.device_id !== this.options.deviceId ||
      agent.local_project_path !== claimedFor.local_project_path;
    if (changed || this.closing) {
      logger.warn("agent was changed or the bridge is stopping, putting the command back", {
        agent_id: agent._id,
        command_id: command._id,
      });
      this.save({ command_id: command._id, status: "pending", result: null });
      return false;
    }

    if (!isAbsolute(agent.local_project_path ?? "")) {
      const result = `${agent.agent_name} has no full path to a project folder. Set it in the agent's settings.`;
      this.save({ command_id: command._id, status: "failed", result });
      this.show(agent._id, { state: "needs_you" });
      return true;
    }

    const run = db.createRun({
      agent_id: agent._id,
      agent_name: agent.agent_name,
      command_id: command._id,
      instruction: command.instruction,
      cwd: agent.local_project_path,
    });
    const fullAccess = agent.full_access === true;
    logger.info("run started", { agent_id: agent._id, command_id: command._id, run_id: run.id, full_access: fullAccess });

    let result: TurnResult;
    let active: ActiveRun | undefined;
    try {
      const turn = provider.startTurn({
        cwd: run.cwd,
        prompt: buildPrompt(agent, command.instruction),
        resumeSessionId: db.getSession(agent._id) ?? agent.claude_session_id ?? undefined,
        fullAccess,
        timeoutMs: config.commandTimeoutMs,
        onSession: (sessionId) => {
          db.saveSession(agent._id, sessionId);
          this.changed(run.id, db.setRunSession(run.id, sessionId));
        },
        onProcess: (pid) => rememberProcess(db, run.id, pid),
        onEvent: (event) => this.publish(run.id, event, db.addEvent(run.id, event)),
        onApproval: (request) => this.ask(run.id, request),
        onApprovalCancelled: (requestId) => this.withdraw(run.id, requestId),
      });
      active = { run: db.getRun(run.id) ?? run, turn, approvals: new Map(), stopReason: null, waitTimer: undefined };
      this.active.set(run.id, active);
      this.showState(active);
      result = await turn.done;
    } catch (err) {
      result = { outcome: "failed", text: `Could not run this: ${message(err)}`, denied: [], exitCode: null, costUsd: null };
    }

    clearTimeout(active?.waitTimer);
    this.active.delete(run.id);
    const { status, text } = describeEnd(result, active?.stopReason ?? null);
    const ended = db.endRun(
      run.id,
      { status, result: text },
      { command_id: command._id, status: status === "done" ? "done" : "failed", result: forSheet(text, result.denied) },
    );
    for (const approval of ended?.cancelled ?? []) this.publish(run.id, { type: "approval_changed", approval });
    if (ended) this.publish(run.id, { type: "run_changed", run: ended.run });
    // Stopped by the owner is an answer already. Everything else that isn't done needs a look.
    const settled = status === "done" || active?.stopReason === "owner";
    this.show(agent._id, { state: settled ? "idle" : "needs_you" });
    logger.info("run ended", {
      agent_id: agent._id,
      command_id: command._id,
      run_id: run.id,
      status,
      denied_actions: result.denied.length,
      exit_code: result.exitCode,
      session_cost_usd: result.costUsd,
    });
    await this.tryFlush();
    return true;
  }

  private async readAgent(command: Command): Promise<Agent | null | "unreadable"> {
    try {
      // The claim just read this tab. Read it again, so a pause or withdrawn access counts right away.
      dropPendingReads("agents");
      return await sheetCall(["agents"], () => agentsTable().findOne({ where: { _id: command.agent_id } }));
    } catch (err) {
      logger.warn("could not read the agent, putting the command back", { command_id: command._id, error: message(err) });
      this.save({ command_id: command._id, status: "pending", result: null });
      return "unreadable";
    }
  }

  private ask(runId: string, { requestId, tool, detail }: { requestId: string; tool: string; detail: string }): void {
    const active = this.active.get(runId);
    if (!active) return;
    const approval = this.options.db.createApproval({ run_id: runId, agent_id: active.run.agent_id, tool, detail });
    active.approvals.set(approval.id, { approval, requestId });
    logger.info("approval needed", { agent_id: approval.agent_id, approval_id: approval.id, tool });
    this.publish(runId, { type: "approval_changed", approval });
    this.showState(active);
    if (this.closing) this.stop(runId, "shutdown");
  }

  private withdraw(runId: string, requestId: string): void {
    const active = this.active.get(runId);
    const open = [...(active?.approvals.values() ?? [])].find((candidate) => candidate.requestId === requestId);
    if (!active || !open) return;
    active.approvals.delete(open.approval.id);
    const approval = this.options.db.cancelApproval(open.approval.id);
    if (approval) this.publish(runId, { type: "approval_changed", approval });
    this.showState(active);
  }

  /** Brings the run's status, its waiting limit and the portal in line with its open questions. */
  private showState(active: ActiveRun): void {
    const waiting = active.approvals.size > 0;
    const status = waiting ? "waiting" : "running";
    if (active.run.status !== status) this.changed(active.run.id, this.options.db.setRunStatus(active.run.id, status));
    if (waiting) {
      active.waitTimer ??= setTimeout(() => this.stop(active.run.id, "unanswered"), config.approvalWaitMs);
      this.options.onFree();
    } else {
      clearTimeout(active.waitTimer);
      active.waitTimer = undefined;
    }
    this.show(active.run.agent_id, {
      state: status,
      command_id: active.run.command_id ?? undefined,
      approvals: [...active.approvals.values()].map(({ approval }) => approval),
    });
  }

  private applySignals(signals: RunSignal[]): void {
    // If both answers were sent, no is the safe one.
    const order = ["stop", "deny", "allow"];
    for (const { kind, target_id } of [...signals].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
      if (kind === "stop") {
        const active = [...this.active.values()].find(({ run }) => run.command_id === target_id);
        if (active && !active.stopReason) this.stop(active.run.id);
      } else if (kind === "deny" || this.options.presence.wasShownInFull(target_id)) {
        this.answer(target_id, kind);
      }
    }
  }

  private changed(runId: string, run: Run): void {
    const active = this.active.get(runId);
    if (active) active.run = run;
    this.publish(runId, { type: "run_changed", run });
  }

  private publish(runId: string, event: RunEvent | AgentEvent, seq: number | null = null): void {
    this.options.publish({ seq, run_id: runId, at: new Date().toISOString(), event });
  }

  /** Not awaited: showing the status must not delay the work. */
  private show(agentId: string, activity: Activity): void {
    void this.options.presence.setAgent(agentId, activity);
  }

  private save(outcome: Outcome): void {
    this.options.db.saveOutcome(outcome);
    void this.tryFlush();
  }

  private async tryFlush(): Promise<void> {
    try {
      await this.outbox.flush();
    } catch (err) {
      logger.warn("could not save a result yet, it is kept on this computer", { error: message(err) });
    }
  }
}

/** The brief is repeated every time: a stored session can turn out to be gone, and then it is all the agent has. */
function buildPrompt(agent: Agent, instruction: string): string {
  const parts: string[] = [];
  if (agent.brief?.trim()) {
    parts.push(
      `You are "${agent.agent_name}", a Claude Code agent assigned to this project. Your standing brief:\n${agent.brief.trim()}`,
    );
  }
  parts.push(`Instruction:\n${instruction}`);
  return parts.join("\n\n");
}

const CONTINUE = 'The conversation is kept: send "continue" to go on.';

function describeEnd(
  result: TurnResult,
  reason: StopReason | null,
): { status: Exclude<RunStatus, "running" | "waiting">; text: string } {
  switch (result.outcome) {
    case "done":
      return { status: "done", text: result.text };
    case "failed":
      return { status: "failed", text: result.text };
    case "timeout": {
      const minutes = Math.round(config.commandTimeoutMs / 60_000);
      return { status: "failed", text: `Stopped after the ${minutes}-minute limit, so this may be partly done. ${CONTINUE}` };
    }
    case "stopped":
      if (reason === "shutdown") {
        return { status: "interrupted", text: `agent-bridge was stopped while this waited for your answer. ${CONTINUE}` };
      }
      if (reason === "unanswered") {
        const hours = Math.round(config.approvalWaitMs / 3_600_000);
        return { status: "stopped", text: `Stopped: a question was not answered for ${hours} hours. ${CONTINUE}` };
      }
      return { status: "stopped", text: `Stopped by you, so this may be partly done. ${CONTINUE}` };
  }
}

const MAX_DENIED_SHOWN = 10;

/** Fits a result into a sheet cell. The denied list comes after the cut, so a long answer can't hide it. */
function forSheet(text: string, denied: string[]): string {
  const cut =
    text.length <= config.maxResultLength
      ? text
      : `${text.slice(0, config.maxResultLength)}\n\n[agent-bridge left out ${text.length - config.maxResultLength} characters, a sheet cell holds about 50,000]`;
  if (denied.length === 0) return cut;
  const lines = denied.slice(0, MAX_DENIED_SHOWN).map((action) => `- ${action.slice(0, 300)}`);
  if (denied.length > MAX_DENIED_SHOWN) lines.push(`- and ${denied.length - MAX_DENIED_SHOWN} more`);
  return `${cut}\n\n**Not done**, because it was not allowed:\n${lines.join("\n")}`;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
