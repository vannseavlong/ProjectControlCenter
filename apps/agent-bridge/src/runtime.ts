import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { agentsTable, dropPendingReads, prefetchTabs, projectsTable } from "@pcc/db";
import type { LocalDb, Outcome } from "@pcc/local-db";
import type { AccountInfo, AgentEvent, AgentInfo, AgentMode, Approval, Decision, EndedStatus, Goal, GoalMode, Handoff, ProjectFolder, Run, RunEvent, RunEventRecord, Worktree } from "@pcc/protocol";
import type { Agent, Command, RunSignal } from "@pcc/types";
import { Accounts, type Providers } from "./accounts";
import { config } from "./config";
import { foldersOverlap } from "./folders";
import { Goals, TEAM_PREFIX, type Job, type JobEnd } from "./goals";
import { HANDOFF_RUNS, writeHandoff } from "./handoff";
import { logger } from "./logger";
import { Outbox } from "./outbox";
import type { Activity, Presence } from "./presence";
import type { Turn, TurnResult } from "./provider";
import { rememberProcess } from "./leftover";
import { claimNextPending, failInterrupted, readSignals } from "./queue";
import { sheetCall } from "./sheet-call";
import { NO_USAGE } from "./turn-process";
import { checkSource, commitAll, createWorktree, mergeBack, removeWorktree, repositoryOf } from "./worktrees";

const AGENTS_FRESH_MS = 30_000;
const PLAN_PROMPT =
  "You are in plan mode: look at what you need, but change nothing, you can't. Answer with a plan the owner can decide about: what you would " +
  "change and where, in which order, how you would check it, and what is unclear.";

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
  providers: Providers;
  presence: Presence;
  deviceId: string;
  /** Receives everything that happens, for clients on this computer. */
  publish: (record: RunEventRecord) => void;
  publishGoal: (goal: Goal) => void;
  publishAccounts: (accounts: AccountInfo[]) => void;
  /** Called when a run ends or stops counting, so the next message need not wait for the next poll. */
  onFree: () => void;
}

/** Starts agents, passes their questions to the owner, and records how each run ends. */
export class Runtime {
  private readonly active = new Map<string, ActiveRun>();
  /** Commands and queued runs taken by this process, by id. The agent and folder are set until they are over. */
  private readonly taken = new Map<string, { agentId: string; folder: string } | null>();
  /** Commands seen in progress that belong to other computers. */
  private readonly foreign = new Set<string>();
  private readonly work = new Set<Promise<void>>();
  private readonly outbox: Outbox;
  private agentsRead: { at: number; agents: Promise<AgentInfo[]> } | null = null;
  /** Folders that Git changes right now, by agent. No agent may start in them. */
  private readonly held = new Map<string, string[]>();
  private readonly jobs = new Set<Promise<unknown>>();
  readonly goals: Goals;
  readonly accounts: Accounts;
  private closing = false;

  constructor(private readonly options: RuntimeOptions) {
    this.outbox = new Outbox(options.db);
    this.accounts = new Accounts(options.db, options.providers, options.publishAccounts);
    const isClosing = () => this.closing;
    this.goals = new Goals({
      db: options.db,
      get closing() {
        return isClosing();
      },
      publishGoal: options.publishGoal,
      team: () => this.readTeam(),
      hasRoom: () => this.runningCount() < config.maxParallel,
      isFree: (agentId) => !this.user(agentId, []) && !this.held.has(agentId),
      limitOf: (agentId) => this.accounts.limitOf(agentId),
      handoff: (agentId, goalId, taskId, session, worktree) => this.jobHandoff(agentId, goalId, taskId, session, worktree),
      occupy: (key, agentId, work) =>
        // `false`, because its next turn has the same key.
        void this.occupy(key, agentId, "", () => work().then(() => false)).then(options.onFree),
      runJob: (key, job) => this.runJob(key, job),
      activeRuns: () => this.activeRuns(),
      stop: (runId) => this.stop(runId),
      hold: (id, folders, job) => this.hold(id, folders, job),
      wake: options.onFree,
    });
  }

  get busy(): boolean {
    return this.work.size > 0 || this.jobs.size > 0 || this.goals.busy;
  }

  activeRuns(): Run[] {
    return [...this.active.values()].map(({ run }) => run);
  }

  /** One round of the poll loop. Throws when the sheet can't be reached; running agents go on. */
  async poll(): Promise<void> {
    const { deviceId } = this.options;
    await this.startQueued(); // First: whoever sent these is looking at the screen.
    if (!this.closing) await this.goals.tick();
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

  /** Ends a run's current turn, or takes a queued message back. The conversation stays. */
  stop(runId: string, reason: StopReason = "owner"): boolean {
    const active = this.active.get(runId);
    if (!active) return this.takeBack(runId);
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

  /** Queues a message from this computer. */
  async send(agentId: string, instruction: string): Promise<Run> {
    const agent = await this.agentHere(agentId);
    if (agent.status !== "active") throw new Error(`${agent.name} is ${agent.status}, so it takes no messages.`);
    if (this.closing) throw new Error("The bridge is stopping.");
    const run = this.options.db.createRun({
      agent_id: agentId,
      agent_name: agent.name,
      command_id: null,
      instruction,
      cwd: agent.worktree?.cwd ?? agent.folder,
      status: "queued",
    });
    this.publish(run.id, { type: "run_changed", run });
    this.options.onFree();
    return run;
  }

  /** The agents of this computer. The sheet is asked at most every 30 s unless `fresh`, the last run is always current. */
  async agents(fresh = false): Promise<AgentInfo[]> {
    if (fresh || !this.agentsRead || Date.now() - this.agentsRead.at > AGENTS_FRESH_MS) {
      const read = { at: Date.now(), agents: this.readAgents() };
      this.agentsRead = read;
      read.agents.catch(() => {
        if (this.agentsRead === read) this.agentsRead = null; // A failure is not worth keeping.
      });
    }
    const agents = await this.agentsRead.agents;
    return agents.map((agent) => ({
      ...agent,
      last_run: this.options.db.listRuns({ agent_id: agent.id, limit: 1 })[0] ?? null,
      worktree: this.options.db.getWorktree(agent.id),
      account_id: this.accounts.of(agent.id).id,
      mode: this.options.db.getMode(agent.id),
    }));
  }

  /** Makes the agent's next message start a new conversation. */
  forget(agentId: string): boolean {
    if (this.isAtWork(agentId)) return false;
    const { db } = this.options;
    db.forgetSession(agentId);
    const placement = db.getPlacement(agentId);
    if (placement?.handoff) db.savePlacement({ ...placement, handoff: "" });
    return true;
  }

  /** From its next message on. */
  async setMode(agentId: string, mode: AgentMode | null): Promise<true> {
    await this.agentHere(agentId);
    this.options.db.saveMode(agentId, mode);
    logger.info("agent changed its mode", { agent_id: agentId, mode });
    return true;
  }

  /** What the agent's next account would be told. */
  async handoff(agentId: string): Promise<Handoff> {
    const { folder, worktree } = await this.agentHere(agentId);
    const { db } = this.options;
    const runs = db.conversation(agentId, HANDOFF_RUNS);
    return { text: await writeHandoff(db, runs, worktree?.cwd ?? folder, worktree), last_run_id: runs.at(-1)?.id ?? null };
  }

  /** `lastRunId` as in the handoff the owner read, or undefined when there was none to read. */
  async useAccount(agentId: string, accountId: string, handoff: string, lastRunId?: string | null): Promise<true> {
    const { name } = await this.agentHere(agentId);
    const account = this.accounts.get(accountId);
    // Nothing is awaited from here on, so it can't start to work in between.
    if (this.isAtWork(agentId)) throw new Error("Not while this agent works. Wait until it is done, or stop it.");
    if (this.accounts.of(agentId).id === accountId) throw new Error(`${name} uses this account already.`);
    const { db } = this.options;
    if (lastRunId !== undefined && (db.conversation(agentId, 1)[0]?.id ?? null) !== lastRunId) {
      throw new Error(`${name} did more in the meantime, which this record lacks. Cancel and open it again.`);
    }
    // Started fresh, the old conversation must not come back with the next change either.
    if (handoff.trim()) db.saveSession(agentId, "");
    else db.forgetSession(agentId);
    db.savePlacement({ agent_id: agentId, account_id: accountId, handoff: handoff.trim() });
    logger.info("agent changed its account", { agent_id: agentId, provider: account.provider });
    this.accounts.changed();
    this.options.onFree();
    return true;
  }

  async addProject(folder: string): Promise<ProjectFolder> {
    if (!isAbsolute(folder)) throw new Error("This is not a full path to a folder.");
    await checkSource(folder);
    const { db } = this.options;
    const real = realpathSync.native(folder);
    const known = db.listProjects().find((project) => project.folder === real);
    if (known) return known;
    const project = { id: randomUUID(), name: basename(real), folder: real, created_at: new Date().toISOString() };
    db.createProject(project);
    return project;
  }

  /** A goal for a project folder, or for an agent from the portal. */
  createGoal({ text, project_id, manager_id, mode }: { text: string; project_id?: string; manager_id?: string; mode?: GoalMode }): Promise<Goal> {
    if (manager_id !== undefined) return this.goals.create(manager_id, text, mode);
    const project = this.options.db.listProjects().find(({ id }) => id === project_id);
    if (!project) throw new Error("There is no such project.");
    return this.goals.createWithTeam(project.folder, text, mode);
  }

  /** From the agent's next turn on. It is then told what it did with the other account, see `jobHandoff`. */
  useAccountInGoal(goalId: string, agentId: string, accountId: string): true {
    const goal = this.goals.list().find(({ id }) => id === goalId);
    if (!goal?.team || ![goal.manager_id, ...goal.team.map(({ id }) => id)].includes(agentId)) throw new Error("This agent is not in the goal's team.");
    this.accounts.get(accountId);
    if (this.isAtWork(agentId)) throw new Error("Not while this agent works. Wait until it is done, or stop it.");
    this.options.db.savePlacement({ agent_id: agentId, account_id: accountId, handoff: "" });
    this.accounts.changed();
    this.options.onFree();
    return true;
  }

  async removeAccount(accountId: string): Promise<{ folder: string }> {
    const here = (await this.agents()).map(({ id }) => id);
    const inGoals = () =>
      this.goals.list().flatMap(({ status, team, manager_id }) => (team && status !== "done" && status !== "cancelled" ? [manager_id, ...team.map(({ id }) => id)] : []));
    return this.accounts.remove(
      accountId,
      () => [...here, ...inGoals()].some((id) => this.accounts.of(id).id === accountId) || this.activeRuns().some(({ account_id }) => account_id === accountId),
    );
  }

  unblockAccount(accountId: string): true {
    this.accounts.unblock(accountId);
    this.options.onFree();
    return true;
  }

  private isAtWork(agentId: string): boolean {
    return [...this.taken.values()].some((place) => place?.agentId === agentId);
  }

  /** Where the agent works. */
  async workspace(agentId: string): Promise<{ cwd: string; worktree: Worktree | null }> {
    const { folder, worktree } = await this.agentHere(agentId);
    const cwd = worktree?.cwd ?? folder;
    if (!isAbsolute(cwd)) throw new Error("This agent has no full path to a project folder.");
    if (!existsSync(cwd)) throw new Error(`${cwd} does not exist.`);
    return { cwd, worktree };
  }

  async createWorktree(agentId: string): Promise<Worktree> {
    const agent = await this.agentHere(agentId);
    if (agent.worktree) throw new Error(`${agent.name} already has its own copy.`);
    if (!isAbsolute(agent.folder)) throw new Error(`${agent.name} has no full path to a project folder.`);
    return this.hold(agentId, [], async () => {
      const worktree = await createWorktree(agent, join(config.stateDir, "worktrees"));
      this.options.db.createWorktree(worktree);
      logger.info("worktree created", { agent_id: agentId, branch: worktree.branch });
      return worktree;
    });
  }

  removeWorktree(agentId: string): Promise<{ kept_branches: string[] }> {
    const worktree = this.worktreeOf(agentId);
    return this.hold(agentId, [worktree.path], async () => {
      const kept_branches = await removeWorktree(worktree);
      this.options.db.deleteWorktree(agentId);
      logger.info("worktree removed", { agent_id: agentId, kept_branches });
      return { kept_branches };
    });
  }

  commitWorktree(agentId: string, text: string): Promise<true> {
    const worktree = this.worktreeOf(agentId);
    return this.hold(agentId, [worktree.path], async () => {
      await commitAll(worktree, text);
      return true as const;
    });
  }

  mergeWorktree(agentId: string, base: string): Promise<true> {
    const worktree = this.worktreeOf(agentId);
    return this.hold(agentId, [worktree.path, repositoryOf(worktree)], async () => {
      await mergeBack(worktree, base);
      logger.info("worktree merged", { agent_id: agentId, branch: worktree.branch, base });
      return true as const;
    });
  }

  /** Everything on this computer, at once. Goals go on only when the owner says so. */
  stopAll(): true {
    this.goals.pauseAll("You stopped everything.");
    for (const run of this.options.db.listRuns({ status: ["queued"], limit: 1_000 })) this.takeBack(run.id);
    for (const { run } of this.active.values()) this.stop(run.id);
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

  /** Resolves once every run has ended and was recorded, and Git has finished. */
  async idle(): Promise<void> {
    while (this.busy) await Promise.allSettled([...this.work, ...this.jobs, this.goals.idle()]);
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
    return !this.repair(command._id) && !this.taken.has(command._id) && this.isFree(agent);
  }

  /** Whether neither the agent nor its folder is in use, and its account can work. Messages wait until then. */
  private isFree(agent: Agent): boolean {
    const folder = this.folderOf(agent);
    return !this.user(agent._id, [folder]) && !this.isHeld(agent._id, folder) && this.accounts.limitOf(agent._id) === null;
  }

  /** The agent at work that is `agentId` or uses one of `folders`. */
  private user(agentId: string, folders: string[]): string | undefined {
    const places = [...this.taken.values()].flatMap((place) => place ?? []);
    return places.find(
      (place) => place.agentId === agentId || folders.some((folder) => foldersOverlap(place.folder, folder)),
    )?.agentId;
  }

  private isHeld(agentId: string, folder: string): boolean {
    return this.held.has(agentId) || [...this.held.values()].flat().some((held) => foldersOverlap(held, folder));
  }

  /** Where the agent works: in its own copy if it has one. */
  private folderOf(agent: Agent): string {
    return this.options.db.getWorktree(agent._id)?.cwd ?? agent.local_project_path;
  }

  /** Runs a Git job while neither the agent nor anyone in `folders` works. */
  private async hold<T>(agentId: string, folders: string[], job: () => Promise<T>): Promise<T> {
    if (this.closing) throw new Error("The bridge is stopping.");
    const user = this.user(agentId, folders);
    if (user === agentId) throw new Error("Not while this agent works. Wait until it is done, or stop it.");
    if (user) throw new Error("Another agent works in the same project. Wait until it is done, or stop it.");
    if (this.held.has(agentId) || folders.some((folder) => this.isHeld(agentId, folder))) {
      throw new Error("The last change to this folder is not finished yet. Try again in a moment.");
    }
    this.held.set(agentId, folders);
    const work = job();
    this.jobs.add(work);
    try {
      return await work;
    } finally {
      this.held.delete(agentId);
      this.jobs.delete(work);
      this.options.onFree();
    }
  }

  private worktreeOf(agentId: string): Worktree {
    const worktree = this.options.db.getWorktree(agentId);
    if (!worktree) throw new Error("This agent has no copy of its own.");
    return worktree;
  }

  private async agentHere(agentId: string): Promise<AgentInfo> {
    const agent = (await this.agents()).find(({ id }) => id === agentId);
    if (!agent) throw new Error("This agent is not on this computer.");
    return agent;
  }

  private start(command: Command, agent: Agent): void {
    void this.occupy(command._id, agent._id, this.folderOf(agent), () =>
      this.execute(command, agent).catch((err: unknown) => {
        logger.error("command could not be run", { command_id: command._id, error: message(err) });
        this.save({ command_id: command._id, status: "failed", result: `Could not run this: ${message(err)}` });
        this.show(agent._id, { state: "needs_you" });
        return true;
      }),
    );
  }

  /** Holds the agent and its folder until `job` is over. `job` returns false when nothing ran. */
  private occupy(id: string, agentId: string, folder: string, job: () => Promise<boolean>): Promise<void> {
    this.taken.set(id, { agentId, folder });
    const work = job().then((ran) => {
      // Remembered after it ran, so a slow, outdated read can't make it look pending or interrupted.
      if (ran) this.taken.set(id, null);
      else this.taken.delete(id);
      this.work.delete(work);
      if (ran) this.options.onFree();
    });
    this.work.add(work);
    return work;
  }

  /** Starts messages sent from this computer, oldest first, as far as places, agents and folders are free. */
  private async startQueued(): Promise<void> {
    const { db } = this.options;
    if (this.closing || this.runningCount() >= config.maxParallel) return;
    const queued = db.listRuns({ status: ["queued"], limit: 1_000 }).reverse();
    if (queued.length === 0) return;

    const agents = await this.readTeam();
    for (const { id, agent_id } of queued) {
      if (this.closing || this.runningCount() >= config.maxParallel) return;
      if (db.getRun(id)?.status !== "queued") continue; // Taken back during the read.
      const agent = agents.find((candidate) => candidate._id === agent_id);
      const problem = agent ? this.findProblem(agent) : "This agent is no longer on this computer.";
      if (!agent || problem) this.endQueued(id, "failed", problem ?? "");
      else if (this.isFree(agent)) this.startOne(id, agent);
    }
  }

  private startOne(runId: string, agent: Agent): void {
    void this.occupy(runId, agent._id, this.folderOf(agent), async () => {
      try {
        const run = this.options.db.startRun(runId, this.folderOf(agent));
        this.publish(runId, { type: "run_changed", run });
        await this.runTurn(run, agent);
      } catch (err) {
        logger.error("run failed", { run_id: runId, error: message(err) });
        this.show(agent._id, { state: "needs_you" });
      }
      return true;
    });
  }

  /** One turn for a goal. It has a conversation of its own, and never full access: another agent wrote its instructions. */
  private async runJob(key: string, job: Job): Promise<JobEnd> {
    const { agent, cwd, instruction, goalId, taskId } = job;
    this.taken.set(key, { agentId: agent._id, folder: cwd });
    try {
      const run = this.options.db.createRun({
        agent_id: agent._id,
        agent_name: agent.agent_name,
        command_id: null,
        goal_id: goalId,
        task_id: taskId,
        instruction,
        cwd,
      });
      this.publish(run.id, { type: "run_changed", run });
      return await this.runTurn(run, agent, job);
    } catch (err) {
      logger.error("run failed", { goal_id: goalId, task_id: taskId, error: message(err) });
      return { status: "failed", text: message(err), limited: null };
    }
  }

  private async readTeam(): Promise<Agent[]> {
    dropPendingReads("agents"); // A pause or withdrawn access counts right away.
    return sheetCall(["agents"], () => agentsTable().findMany({ where: { device_id: this.options.deviceId } }));
  }

  private takeBack(runId: string): boolean {
    if (this.options.db.getRun(runId)?.status !== "queued") return false;
    return this.endQueued(runId, "stopped", "Taken back before it started.");
  }

  private endQueued(runId: string, status: EndedStatus, result: string): boolean {
    const ended = this.options.db.endRun(runId, { status, result });
    if (ended) this.publish(runId, { type: "run_changed", run: ended.run });
    return ended !== null;
  }

  /**
   * Runs one claimed command. Returns false when it was put back instead. Never writes the `agents`
   * row: the portal edits it, and lsdb writes whole rows, so one of two changes would be lost.
   */
  private async execute(command: Command, claimedFor: Agent): Promise<boolean> {
    const { db } = this.options;
    const agent = await this.readAgent(command);
    if (agent === "unreadable") return false;
    if (!agent) {
      this.save({ command_id: command._id, status: "failed", result: `Agent ${command.agent_id} no longer exists.` });
      return true;
    }
    // Git may have started in the folder, or the agent's own copy may have gone, while the sheet was read.
    const folder = this.folderOf(agent);
    const changed =
      this.isHeld(agent._id, folder) ||
      this.taken.get(command._id)?.folder !== folder ||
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
    const problem = this.findProblem(agent);
    if (problem) {
      this.save({ command_id: command._id, status: "failed", result: problem });
      this.show(agent._id, { state: "needs_you" });
      return true;
    }

    const run = db.createRun({
      agent_id: agent._id,
      agent_name: agent.agent_name,
      command_id: command._id,
      instruction: command.instruction,
      cwd: this.folderOf(agent),
    });
    await this.runTurn(run, agent);
    return true;
  }

  /** Runs the agent and records how it ended. */
  private async runTurn(run: Run, agent: Agent, job?: Job): Promise<JobEnd> {
    const { db, providers } = this.options;
    const account = this.accounts.of(agent._id);
    const chosen = job ? job.mode : db.getMode(agent._id);
    // A mode the owner chose on this computer comes before the full access from the portal.
    const fullAccess = chosen === null && agent.full_access === true;
    const mode = chosen ?? "auto";
    let limited = false;
    const ids = { agent_id: agent._id, command_id: run.command_id, run_id: run.id };
    logger.info("run started", { ...ids, provider: account.provider, full_access: fullAccess, mode });

    let result: TurnResult;
    let active: ActiveRun | undefined;
    try {
      this.changed(run.id, db.setRunAccount(run.id, account.id));
      // Empty means the owner asked for a new conversation, also instead of the one from the sheet.
      const session = (job ? job.sessionId : (db.getSession(agent._id) ?? agent.claude_session_id)) || undefined;
      const canResume = session !== undefined && this.accounts.ofSession(session) === account.id;
      const handoff = job ? job.handoff : (db.getPlacement(agent._id)?.handoff ?? "");
      let told = !handoff;
      const turn = providers[account.provider].startTurn({
        accountFolder: account.folder,
        cwd: run.cwd,
        prompt: [handoff, job?.prompt ?? buildPrompt(agent, run.instruction), !job && mode === "plan" ? PLAN_PROMPT : ""].filter(Boolean).join("\n\n---\n\n"),
        resumeSessionId: canResume ? session : undefined,
        fullAccess,
        mode,
        timeoutMs: job ? config.taskTimeoutMs : config.commandTimeoutMs,
        ...(job && { protect: job.protect, tools: job.tools, budgetUsd: config.taskBudgetUsd }),
        onSession: (sessionId) => {
          if (job) job.onSession(sessionId);
          else db.saveSession(agent._id, sessionId);
          this.changed(run.id, db.setRunSession(run.id, sessionId));
        },
        onProcess: (pid) => rememberProcess(db, run.id, pid),
        onEvent: (event) => {
          if (event.type === "limit") {
            limited ||= event.blocked;
            this.accounts.report(account.id, event);
          } else if (!told && !job) {
            // It got as far as reading it. Before that, for example at a limit, the next run has to be told again.
            told = true;
            db.savePlacement({ agent_id: agent._id, account_id: account.id, handoff: "" });
          }
          this.publish(run.id, event, db.addEvent(run.id, event));
        },
        onApproval: (request) => this.ask(run.id, request),
        onApprovalCancelled: (requestId) => this.withdraw(run.id, requestId),
      });
      active = { run: db.getRun(run.id) ?? run, turn, approvals: new Map(), stopReason: null, waitTimer: undefined };
      this.active.set(run.id, active);
      this.showState(active);
      result = await turn.done;
    } catch (err) {
      result = { outcome: "failed", text: `Could not run this: ${message(err)}`, denied: [], exitCode: null, usage: NO_USAGE };
    }

    clearTimeout(active?.waitTimer);
    this.active.delete(run.id);
    const { status, text } = describeEnd(result, active?.stopReason ?? null, job ? config.taskTimeoutMs : config.commandTimeoutMs);
    const outcome: Outcome | undefined = run.command_id
      ? { command_id: run.command_id, status: status === "done" ? "done" : "failed", result: forSheet(text, result.denied) }
      : undefined;
    const ended = db.endRun(run.id, { status, result: text, usage: result.usage }, outcome);
    if (status === "done") this.accounts.worked(account.id, run.started_at, limited);
    this.accounts.changed();
    for (const approval of ended?.cancelled ?? []) this.publish(run.id, { type: "approval_changed", approval });
    if (ended) this.publish(run.id, { type: "run_changed", run: ended.run });
    // Stopped by the owner is an answer already. Everything else that isn't done needs a look.
    const settled = status === "done" || active?.stopReason === "owner";
    this.show(agent._id, { state: settled ? "idle" : "needs_you" });
    logger.info("run ended", {
      ...ids,
      status,
      denied_actions: result.denied.length,
      exit_code: result.exitCode,
      session_cost_usd: result.usage.cost_usd,
    });
    if (outcome) await this.tryFlush();
    return { status, text, limited: status !== "done" && limited ? (this.accounts.limitOf(agent._id) ?? `The account "${account.name}" reached its usage limit.`) : null };
  }

  /** For a goal: what the agent did there with another account, or an empty text. */
  private async jobHandoff(agentId: string, goalId: string, taskId: string | null, session: string | null, worktree: Worktree): Promise<string> {
    if (!session || this.accounts.ofSession(session) === this.accounts.of(agentId).id) return "";
    const { db } = this.options;
    return writeHandoff(db, db.jobConversation(goalId, taskId, HANDOFF_RUNS), worktree.cwd, worktree);
  }

  /** Why this agent can't be started, or null. */
  private findProblem(agent: Agent): string | null {
    const name = agent.agent_name;
    if (agent.status !== "active") return `${name} is ${agent.status}, so it takes no messages.`;
    if (!isAbsolute(agent.local_project_path ?? "")) {
      return `${name} has no full path to a project folder. Set it in the agent's settings.`;
    }
    const worktree = this.options.db.getWorktree(agent._id);
    if (!worktree) return null;
    if (worktree.source !== agent.local_project_path) {
      return `${name} has its own copy of ${worktree.source}, but its project folder is now ${agent.local_project_path}. Remove the copy in the desktop app first.`;
    }
    if (existsSync(worktree.cwd)) return null;
    return `${name}'s own copy, ${worktree.path}, no longer exists. Remove it in the desktop app, and make a new one if you need it.`;
  }

  private async readAgents(): Promise<AgentInfo[]> {
    const tabs = ["agents", "projects"];
    await sheetCall(tabs, () => prefetchTabs(tabs));
    const where = { device_id: this.options.deviceId };
    const agents = await sheetCall(["agents"], () => agentsTable().findMany({ where, orderBy: "agent_name", order: "asc" }));
    const projects = await sheetCall(["projects"], () => projectsTable().findMany());
    const names = new Map(projects.map((project) => [project._id, project.project_name]));
    return agents.map((agent) => ({
      id: agent._id,
      name: agent.agent_name,
      project_name: names.get(agent.assigned_project_id) ?? null,
      folder: agent.local_project_path ?? "",
      brief: agent.brief ?? "",
      status: agent.status,
      full_access: agent.full_access === true,
      mode: null,
      account_id: "",
      last_run: null,
      worktree: null,
    }));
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
    if (agentId.startsWith(TEAM_PREFIX)) return; // The portal does not know these.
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
      `You are "${agent.agent_name}", an agent assigned to this project. Your standing brief:\n${agent.brief.trim()}`,
    );
  }
  parts.push(`Instruction:\n${instruction}`);
  return parts.join("\n\n");
}

const CONTINUE = 'The conversation is kept: send "continue" to go on.';

function describeEnd(
  result: TurnResult,
  reason: StopReason | null,
  timeoutMs: number,
): { status: EndedStatus; text: string } {
  switch (result.outcome) {
    case "done":
      return { status: "done", text: result.text };
    case "failed":
      return { status: "failed", text: result.text };
    case "timeout": {
      const minutes = Math.round(timeoutMs / 60_000);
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
