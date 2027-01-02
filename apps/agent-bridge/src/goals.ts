import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { LocalDb } from "@pcc/local-db";
import type { AgentMode, GoalMode, Changes, EndedStatus, Goal, Run, Task, TeamMember, TextView, Worktree } from "@pcc/protocol";
import type { Agent } from "@pcc/types";
import { listChanges, showDiff } from "./changes";
import { config } from "./config";
import { managerTools, planPrompt, reviewPrompt, taskPrompt, type ProposedTask } from "./goal-prompts";
import { logger } from "./logger";
import type { TurnTool } from "./provider";
import { baseOf, commitAll, createWorktree, isDirty, mergeBack, parentsOf, ref, removeWorktree, repositoryOf, sharedGitDir, tipOf, topOf } from "./worktrees";

/** Ids of a goal's own manager and sub-agents start with this. They exist on this computer only, for that goal. */
export const TEAM_PREFIX = "goal:";
const MANAGER = "Project Manager";
/** How often a manager can send one task back before the owner has to look. */
const MAX_ROUNDS = 2;
const MAX_LOG = 300;

/** One turn of an agent for a goal. */
export interface Job {
  agent: Agent;
  goalId: string;
  taskId: string | null;
  cwd: string;
  /** What the owner sees as the message, and what the agent gets. */
  instruction: string;
  prompt: string;
  /** What comes before the prompt when the session belongs to another account. */
  handoff: string;
  sessionId: string | null;
  onSession(sessionId: string): void;
  /** `plan`: it can change nothing. */
  mode: AgentMode;
  /** What its commands must not change besides. */
  protect: string[];
  tools?: TurnTool[];
}

export interface JobEnd {
  status: EndedStatus;
  text: string;
  /** Set when the account's usage limit was reached: what the owner has to know. */
  limited: string | null;
}

/** What goals need from the runtime. */
export interface GoalHost {
  readonly db: LocalDb;
  readonly closing: boolean;
  publishGoal(goal: Goal): void;
  /** The agents of this computer, straight from the sheet. */
  team(): Promise<Agent[]>;
  hasRoom(): boolean;
  /** Whether the agent has nothing to do. */
  isFree(agentId: string): boolean;
  /** Why the agent's account can't work now, or null. */
  limitOf(agentId: string): string | null;
  /** See `Job.handoff`. */
  handoff(agentId: string, goalId: string, taskId: string | null, session: string | null, worktree: Worktree): Promise<string>;
  /** Takes the agent and a place until `work` is over, so nobody else gets them in between. */
  occupy(key: string, agentId: string, work: () => Promise<void>): void;
  /** Runs one turn inside of `occupy`. Never rejects. */
  runJob(key: string, job: Job): Promise<JobEnd>;
  activeRuns(): Run[];
  stop(runId: string): boolean;
  /** Runs a Git job while nobody works in `folders`. */
  hold<T>(id: string, folders: string[], job: () => Promise<T>): Promise<T>;
  /** Makes the next round come soon. */
  wake(): void;
}

const isOpen = ({ status }: Goal) => status !== "done" && status !== "cancelled";
const isOver = ({ status }: Task) => status === "done" || status === "cancelled";
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Splits goals into tasks and brings them to an end. The rules are kept here and not by the agents: nothing starts
 * before the owner's yes, a task starts when what it depends on is done, and only the owner merges into the project.
 */
export class Goals {
  /** Agents at work for a goal: `<goal>` for its manager, `<goal>/<task>` for a task. */
  private readonly working = new Set<string>();
  /** Work on its way into another branch: `<goal>/<task>` into the goal, `<goal>` into the project. Nothing else may touch it. */
  private readonly merging = new Set<string>();
  private readonly jobs = new Set<Promise<void>>();
  /** The last Git job in each goal's copy. Two at once would get in each other's way. */
  private readonly lines = new Map<string, Promise<unknown>>();

  constructor(private readonly host: GoalHost) {
    for (const goal of host.db.listGoals().filter(isOpen)) this.recover(goal);
  }

  get busy(): boolean {
    return this.jobs.size > 0;
  }

  async idle(): Promise<void> {
    while (this.jobs.size > 0) await Promise.all(this.jobs);
  }

  list(): Goal[] {
    return this.host.db.listGoals();
  }

  /** A goal for a project folder, with a manager of its own that makes its sub-agents. */
  createWithTeam(folder: string, text: string, mode: GoalMode = "auto"): Promise<Goal> {
    const id = randomUUID();
    return this.open({ id, text, folder, manager_id: `${TEAM_PREFIX}${id}:manager`, manager_name: MANAGER, team: [], mode });
  }

  async create(managerId: string, text: string, mode: GoalMode = "auto"): Promise<Goal> {
    const manager = (await this.host.team()).find(({ _id }) => _id === managerId);
    if (!manager) throw new Error("This agent is not on this computer.");
    if (manager.status !== "active") throw new Error(`${manager.agent_name} is ${manager.status}, so it takes no work.`);
    const folder = manager.local_project_path ?? "";
    if (!isAbsolute(folder)) throw new Error(`${manager.agent_name} has no full path to a project folder.`);
    return this.open({ id: randomUUID(), text, folder, manager_id: managerId, manager_name: manager.agent_name, mode });
  }

  private async open(given: Pick<Goal, "id" | "text" | "manager_id" | "manager_name" | "team" | "mode"> & { folder: string }): Promise<Goal> {
    const { id, text, folder } = given;
    const title = text.split("\n")[0]!.slice(0, 40);
    const worktree = await this.track(createWorktree({ id, name: title, folder }, this.copies, "goal"));
    const tip = await this.track(tipOf(worktree));
    const goal: Goal = {
      ...given,
      status: "planning",
      plan: randomUUID(),
      approved: false,
      note: null,
      waits_for: [],
      tip,
      summary: null,
      message: null,
      session_id: null,
      worktree,
      tasks: [],
      log: [{ at: new Date().toISOString(), text: `You gave this goal to ${given.manager_name}.` }],
      created_at: new Date().toISOString(),
      ended_at: null,
    };
    this.host.db.saveGoal(goal);
    this.host.publishGoal(goal);
    this.host.wake();
    return goal;
  }

  setMode(goalId: string, mode: GoalMode): Goal {
    return this.act(goalId, (goal) => void (goal.mode = mode));
  }

  start(goalId: string, plan: string): Goal {
    return this.act(goalId, (goal) => {
      const drafts = this.drafts(goal, plan);
      for (const task of drafts) task.status = "ready";
      goal.approved = true;
      goOn(goal, "running");
      note(goal, `You started ${drafts.map(({ id }) => id).join(", ")}.`);
    });
  }

  drop(goalId: string, plan: string): Goal {
    return this.act(goalId, (goal) => {
      const drafts = this.drafts(goal, plan);
      if (!goal.approved) throw new Error("Without these tasks nothing is left. Write to the manager, or cancel the goal.");
      goal.tasks = goal.tasks.filter((task) => !drafts.includes(task));
      goal.plan = randomUUID();
      if (goal.status === "proposed") goOn(goal, "running");
      note(goal, `You left out ${drafts.map(({ id, title }) => `${id} (${title})`).join(", ")}.`);
    });
  }

  /** The proposed tasks, if they are still the ones the owner saw. */
  private drafts(goal: Goal, plan: string): Task[] {
    this.mustBeQuiet(goal);
    const drafts = goal.tasks.filter(({ status }) => status === "draft");
    if (drafts.length === 0) throw new Error("There is no plan to decide about.");
    if (goal.plan !== plan) throw new Error("The plan has changed in the meantime. Look at it again first.");
    if (this.working.has(goal.id)) throw new Error("The manager is at work and may still change the plan. Wait until it is done.");
    return drafts;
  }

  message(goalId: string, text: string): Goal {
    return this.act(goalId, (goal) => {
      this.mustBeQuiet(goal);
      goal.message = goal.message ? `${goal.message}\n\n${text}` : text;
      goOn(goal, goal.approved ? "running" : "planning");
      note(goal, `You wrote: ${text}`);
    });
  }

  pause(goalId: string, reason = "Paused by you.", waitsFor: string[] = []): Goal {
    return this.change(goalId, (goal) => {
      this.mustBeQuiet(goal);
      pauseFor(goal, reason, waitsFor);
    });
  }

  resume(goalId: string): Goal {
    return this.act(goalId, (goal) => {
      if (goal.status !== "paused") throw new Error("This goal is not paused.");
      if (goal.waits_for.length > 0) throw new Error(`Decide about ${goal.waits_for.join(", ")} first, or write to the manager.`);
      const isPlanned = goal.tasks.length > 0 && goal.message === null;
      goOn(goal, goal.approved ? "running" : isPlanned ? "proposed" : "planning");
      for (const task of goal.tasks) {
        if (task.status !== "stopped" || isWornOut(task) || this.merging.has(`${goalId}/${task.id}`)) continue;
        task.status = "ready";
        task.note = null;
      }
      note(goal, "You let it go on.");
    });
  }

  cancel(goalId: string): Goal {
    const goal = this.act(goalId, (goal) => {
      this.mustBeQuiet(goal);
      for (const task of goal.tasks) if (!isOver(task)) task.status = "cancelled";
      end(goal, "cancelled", "You cancelled this goal.");
    });
    for (const run of this.host.activeRuns()) if (run.goal_id === goalId) this.host.stop(run.id);
    return goal;
  }

  pauseAll(reason: string): void {
    for (const { id, status, waits_for } of this.list()) {
      // Also a goal that waits for a decision: that may be on its way, and would let it go on.
      const canGoOn = status === "planning" || status === "running" || (status === "paused" && waits_for.length > 0);
      if (canGoOn) this.pause(id, reason);
    }
  }

  retry(goalId: string, taskId: string): Goal {
    return this.act(goalId, (goal) => {
      this.mustBeQuiet(goal, taskId);
      const task = taskOf(goal, taskId);
      if (task.status !== "stopped" || this.working.has(`${goalId}/${taskId}`)) throw new Error("This task is not stopped.");
      task.status = "ready";
      task.note = null;
      task.rounds = 0; // The owner has looked.
      decided(goal, taskId);
      note(goal, `You let ${taskId} run again.`);
    });
  }

  /** Adds a task that brings what happened on the base branch into the goal's work. */
  async update(goalId: string): Promise<Goal> {
    const goal = this.read(goalId);
    if (!goal.worktree || goal.status !== "review") throw new Error("Only when all tasks are over.");
    const base = await baseOf(goal.worktree);
    const agent = (await this.members(goal))[0];
    if (!agent) throw new Error("No agent of this project is free to do it.");
    return this.act(goalId, (goal) => {
      this.mustBeQuiet(goal);
      if (goal.status !== "review") throw new Error("Only when all tasks are over.");
      const id = `T${goal.tasks.length + 1}`;
      goal.tasks.push({
        ...newTask(id, agent),
        title: `Bring in the latest ${base}`,
        instructions:
          `Merge the branch "${base}" into the branch you are on: \`git merge ${base}\`. Solve every conflict so that ` +
          "both sides keep what they meant to do, commit the merge, then run the project's checks.",
        status: "ready",
      });
      goOn(goal, "running");
      note(goal, `You asked to bring in the latest ${base}, as ${id}.`);
    });
  }

  /** The owner's merge into the project. */
  async merge(goalId: string, base: string): Promise<Goal> {
    const { status, worktree } = this.read(goalId);
    if (status !== "review" || !worktree) throw new Error("Only when all tasks are over.");
    const job = this.whileMerging(goalId, () =>
      this.host.hold(goalId, [worktree.path, repositoryOf(worktree)], async () => {
        await this.checkBranch(goalId);
        const { ahead } = await listChanges(worktree.cwd, worktree);
        if (ahead) await mergeBack(worktree, base);
        // Before the lock is released, so nobody can merge or cancel it a second time.
        this.change(goalId, (goal) => end(goal, "done", ahead ? `You merged it into ${base}.` : "Finished. There was nothing to merge."));
      }),
    );
    await this.track(job);
    return this.read(goalId);
  }

  async accept(goalId: string, taskId: string): Promise<Goal> {
    const task = taskOf(this.read(goalId), taskId);
    if (this.working.has(goalId)) throw new Error("The manager is looking at this right now. Wait until it is done, or pause and stop it.");
    if (task.status !== "stopped" && task.status !== "review") throw new Error("This task has nothing to accept.");
    await this.track(this.take(goalId, taskId, "You accepted"));
    // Not when the goal was paused for another reason in the meantime.
    this.act(goalId, (goal) => decided(goal, taskId));
    return this.read(goalId);
  }

  changes(goalId: string, taskId?: string): Promise<Changes> {
    const worktree = this.copyOf(goalId, taskId);
    return listChanges(worktree.cwd, worktree);
  }

  diff(goalId: string, taskId: string | undefined, path: string): Promise<TextView> {
    const worktree = this.copyOf(goalId, taskId);
    return showDiff(worktree.cwd, worktree, path);
  }

  /** Starts whatever can start now. */
  async tick(): Promise<void> {
    for (const { id, worktree, tasks } of this.list().filter((goal) => !isOpen(goal))) {
      const isWorking = [...this.working].some((key) => key === id || key.startsWith(`${id}/`));
      if ((worktree || tasks.some((task) => task.worktree)) && !isWorking) await this.track(this.clearAway(id));
    }
    let team: Agent[] | null = null;
    for (const { id } of this.list().filter(isOpen).reverse()) {
      if (this.host.closing) return;
      this.settle(id);
      const goal = this.read(id);
      const next = [...(this.needsManager(goal) ? [goal.manager_id] : []), ...this.startable(goal).map(({ agent_id }) => agent_id)];
      const limit = next.map((agentId) => this.host.limitOf(agentId)).find((reason) => reason !== null);
      if (limit) {
        this.pause(id, limit);
        continue;
      }
      const canStart =
        (this.needsManager(goal) && this.host.isFree(goal.manager_id)) || this.startable(goal).some(({ agent_id }) => this.host.isFree(agent_id));
      if (!canStart || !this.host.hasRoom()) continue;
      if (!goal.team) team ??= await this.host.team();
      if (this.host.closing) return;
      // Read again: the owner may have stopped it during the read of the sheet.
      const now = this.read(id);
      const people = now.team ? ownTeam(now) : (team ?? []);
      if (this.needsManager(now)) this.startManager(id, people);
      for (const task of this.startable(this.read(id))) this.startTask(id, task.id, people);
    }
  }

  private get copies(): string {
    return join(config.stateDir, "worktrees");
  }

  private needsManager(goal: Goal): boolean {
    return !this.working.has(goal.id) && hasWorkForManager(goal);
  }

  private startable(goal: Goal): Task[] {
    if (goal.status !== "running") return [];
    const done = new Set(goal.tasks.filter(({ status }) => status === "done").map(({ id }) => id));
    return goal.tasks.filter(
      (task) => task.status === "ready" && !this.working.has(`${goal.id}/${task.id}`) && task.depends_on.every((id) => done.has(id)),
    );
  }

  /** Brings the status of a running goal in line with its tasks. */
  private settle(goalId: string): void {
    const goal = this.read(goalId);
    if (goal.status !== "running" || this.needsManager(goal)) return;
    const isMoving = (key: string) => this.working.has(key) || this.merging.has(key);
    if (isMoving(goalId) || goal.tasks.some(({ id }) => isMoving(`${goalId}/${id}`))) return;
    if (this.startable(goal).length > 0) return;
    const stopped = goal.tasks.filter(({ status }) => status === "stopped").map(({ id }) => id);
    if (goal.tasks.some(({ status }) => status === "draft")) {
      this.change(goalId, (goal) => void (goal.status = "proposed"));
    } else if (stopped.length > 0) {
      this.pause(goalId, `${stopped.join(", ")} did not finish. Let it run again, accept what is there, or write to the manager.`, stopped);
    } else if (goal.tasks.every(isOver)) {
      this.change(goalId, (goal) => {
        goal.status = "review";
        note(goal, "Every task is over. The result is ready for you.");
      });
    }
  }

  private startManager(goalId: string, team: Agent[]): void {
    const goal = this.read(goalId);
    const manager = team.find(({ _id }) => _id === goal.manager_id);
    if (manager?.status !== "active" || !goal.worktree) {
      this.pause(goalId, `${goal.manager_name}, who manages this, is not active on this computer.`);
      return;
    }
    const { cwd } = goal.worktree;
    const protect = [sharedGitDir(goal.worktree)];
    if (!this.host.hasRoom() || !this.host.isFree(manager._id)) return;
    this.launch(goalId, manager._id, async () => {
      const members = await this.members(goal, team);
      const planning = goal.status === "planning";
      const reviewing = goal.tasks.filter(({ status }) => status === "review");
      const instruction = goal.message ?? (planning ? goal.text : `Review ${reviewing.map(({ id }) => id).join(", ")}`);
      const prompt = planning
        ? planPrompt(goal, manager, members)
        : reviewPrompt(goal, members, await Promise.all(reviewing.map((task) => describeWork(goal, task))));
      const handoff = await this.host.handoff(manager._id, goalId, null, goal.session_id, goal.worktree!);
      if (this.host.closing || !hasWorkForManager(this.read(goalId))) return; // Stopped in the meantime.
      const end = await this.host.runJob(goalId, {
        agent: manager,
        goalId,
        taskId: null,
        cwd,
        instruction,
        prompt,
        handoff,
        sessionId: goal.session_id,
        onSession: (sessionId) => this.change(goalId, (goal) => void (goal.session_id = sessionId)),
        mode: "plan",
        protect,
        tools: managerTools({
          propose: (tasks) => this.propose(goalId, tasks, members),
          accept: (taskId) => this.take(goalId, taskId, `${goal.manager_name} accepted`, true),
          sendBack: (taskId, what) => this.sendBack(goalId, taskId, what),
        }, !!goal.team),
      });
      this.afterManager(goalId, end, goal.message, reviewing);
    });
  }

  private afterManager(goalId: string, end: JobEnd, answered: string | null, reviewed: Task[]): void {
    this.change(goalId, (goal) => {
      if (!isOpen(goal)) return;
      if (end.status !== "done") return pauseFor(goal, end.limited ?? `${goal.manager_name} did not finish: ${end.text}`);
      goal.summary = end.text;
      // The owner may have written more in the meantime.
      if (answered !== null && goal.message !== null) goal.message = goal.message.slice(answered.length).trim() || null;
      if (goal.status === "paused") return;
      if (goal.status === "planning") {
        // Without tasks it has a question, which is in the summary.
        if (goal.message === null) goal.status = "proposed";
        return;
      }
      const open = reviewed.filter(({ id }) => taskOf(goal, id).status === "review").map(({ id }) => id);
      if (open.length > 0) pauseFor(goal, `${goal.manager_name} did not decide about ${open.join(", ")}. Its answer is below.`, open);
    });
  }

  /** Checks a plan and keeps it for the owner. What it throws goes back to the manager. */
  private async propose(goalId: string, proposed: ProposedTask[], members: Agent[]): Promise<string> {
    const goal = this.change(goalId, (goal) => {
      mustBeOpen(goal);
      const kept = goal.tasks.filter(({ status }) => status !== "draft");
      const team = goal.team && withNewMembers(goal, proposed);
      const added = checkPlan(kept, proposed, team ? team.map((member) => asAgent(goal, member)) : members);
      goal.tasks = [...kept, ...added];
      if (team) goal.team = team.filter(({ id }) => goal.tasks.some((task) => task.agent_id === id));
      // The owner agreed to the goal's first plan. What the manager finds missing later belongs to the same goal.
      if (goal.team && goal.approved) for (const task of added) task.status = "ready";
      goal.plan = randomUUID();
      note(goal, `${goal.manager_name} proposed ${proposed.length} task${proposed.length === 1 ? "" : "s"}.`);
    });
    const drafts = goal.tasks.filter(({ status }) => status === "draft");
    if (drafts.length === 0 && proposed.length > 0) {
      this.host.wake();
      return "Saved. These tasks start as soon as they can.";
    }
    if (drafts.length === 0) return "Withdrawn. The owner sees no proposed tasks any more.";
    return `Saved as ${drafts.map(({ id, title }) => `${id} (${title})`).join(", ")}. The owner decides whether they start.`;
  }

  /** Merges a task's work into the goal's copy. */
  private take(goalId: string, taskId: string, who: string, byManager = false): Promise<string> {
    return this.whileMerging(`${goalId}/${taskId}`, () => this.takeInLine(goalId, taskId, who, byManager));
  }

  private takeInLine(goalId: string, taskId: string, who: string, byManager: boolean): Promise<string> {
    return this.inLine(goalId, async () => {
      const goal = this.read(goalId);
      mustBeOpen(goal);
      const task = taskOf(goal, taskId);
      if (byManager && task.status === "stopped") throw new Error(`${taskId} is stopped. Only the owner can accept it now.`);
      if (task.status !== "review" && task.status !== "stopped") throw new Error(`${taskId} is ${task.status}, there is nothing to accept.`);
      if (task.worktree && goal.worktree) {
        await this.checkBranch(goalId, task.worktree);
        const isDirtyNow = await isDirty(task.worktree);
        // The owner sees the files as they are now. The manager read what was committed.
        if (byManager && (isDirtyNow || (await tipOf(task.worktree)) !== task.tip)) {
          throw new Error(`${taskId} changed after it was finished. Use request_changes to have its agent look at it again.`);
        }
        if (isDirtyNow) await commitAll(task.worktree, `${taskId}: ${task.title}`);
        const { ahead } = await listChanges(task.worktree.cwd, task.worktree);
        if (ahead) await mergeBack(task.worktree, goal.worktree.branch);
        const tip = await tipOf(goal.worktree);
        this.change(goalId, (goal) => void (goal.tip = tip));
      }
      this.change(goalId, (goal) => {
        const task = taskOf(goal, taskId);
        task.status = "done";
        task.note = null;
        note(goal, `${who} ${taskId}.`);
      });
      await this.dropCopy(goalId, taskId);
      this.host.wake();
      return `${taskId} is accepted and part of the goal's branch now.`;
    });
  }

  private async sendBack(goalId: string, taskId: string, what: string): Promise<string> {
    let answer = `${taskId} goes back to its agent.`;
    this.act(goalId, (goal) => {
      this.mustBeQuiet(goal, taskId);
      const task = taskOf(goal, taskId);
      if (task.status !== "review" && task.status !== "stopped") throw new Error(`${taskId} is ${task.status}, so it can't go back.`);
      task.feedback = what;
      if (task.rounds >= MAX_ROUNDS) {
        task.status = "stopped";
        task.note = `Sent back ${MAX_ROUNDS} times already. The manager still wants: ${what}`;
        answer = `${taskId} was sent back ${MAX_ROUNDS} times already, so the owner decides now.`;
      } else {
        task.status = "ready";
        task.rounds += 1;
        task.note = null;
      }
      note(goal, `${goal.manager_name} sent ${taskId} back: ${what}`);
    });
    return answer;
  }

  private startTask(goalId: string, taskId: string, team: Agent[]): void {
    const goal = this.read(goalId);
    const task = taskOf(goal, taskId);
    const agent = team.find(({ _id }) => _id === task.agent_id);
    const problem = agent?.status === "active" ? null : `${task.agent_name} is not active on this computer.`;
    if (!agent || problem || !goal.worktree) return this.stopTask(goalId, taskId, problem ?? "The goal's copy is gone.");
    if (!this.host.hasRoom() || !this.host.isFree(agent._id)) return;
    const source = goal.worktree;
    const key = `${goalId}/${taskId}`;
    this.change(goalId, (goal) => {
      taskOf(goal, taskId).status = "running";
      note(goal, `${agent.agent_name} started ${taskId}.`);
    });
    this.launch(key, agent._id, async () => {
      try {
        const worktree = task.worktree ?? (await this.makeCopy(goalId, task, source));
        if (!existsSync(worktree.cwd)) throw new Error(`Its copy ${worktree.path} no longer exists.`);
        const handoff = await this.host.handoff(agent._id, goalId, taskId, task.session_id, worktree);
        if (this.host.closing || this.read(goalId).status !== "running") {
          this.change(goalId, (goal) => {
            const task = taskOf(goal, taskId);
            if (task.status === "running") task.status = "ready"; // Nothing ran yet.
          });
          return;
        }
        const end = await this.host.runJob(key, {
          agent,
          goalId,
          taskId,
          cwd: worktree.cwd,
          instruction: task.feedback ?? `${taskId}: ${task.title}\n\n${task.instructions}`,
          prompt: taskPrompt(goal, task, agent, worktree),
          handoff,
          sessionId: task.session_id,
          onSession: (sessionId) => this.change(goalId, (goal) => void (taskOf(goal, taskId).session_id = sessionId)),
          mode: this.read(goalId).mode ?? "auto",
          protect: protectedIn(source, worktree),
        });
        if (this.read(goalId).status === "cancelled") return;
        if (end.status !== "done") {
          // A task goes on with its button, not with a message.
          this.stopTask(goalId, taskId, end.text.replace(/ The conversation is kept: send "continue" to go on\.$/, ""));
          if (end.limited && isOpen(this.read(goalId))) this.pause(goalId, end.limited);
          return;
        }
        if (await isDirty(worktree)) await commitAll(worktree, `${taskId}: ${task.title}`);
        const tip = await tipOf(worktree);
        this.change(goalId, (goal) => {
          const task = taskOf(goal, taskId);
          if (isOver(task)) return; // Cancelled in the meantime.
          task.status = "review";
          task.tip = tip;
          task.report = end.text;
          task.feedback = null;
          note(goal, `${agent.agent_name} finished ${taskId}.`);
        });
      } catch (err) {
        this.stopTask(goalId, taskId, messageOf(err));
      }
    });
  }

  private async makeCopy(goalId: string, task: Task, source: Worktree): Promise<Worktree> {
    const id = `${goalId}/${task.id}`;
    const name = `${source.branch.replace(/^goal\//, "")}-${task.id}`;
    // From the goal's branch, so what it depends on is in it.
    const worktree = await this.inLine(goalId, async () => {
      await this.checkBranch(goalId);
      return createWorktree({ id, name, folder: source.cwd }, this.copies, "task");
    });
    this.change(goalId, (goal) => void (taskOf(goal, task.id).worktree = worktree));
    return worktree;
  }

  private stopTask(goalId: string, taskId: string, why: string): void {
    this.change(goalId, (goal) => {
      const task = taskOf(goal, taskId);
      if (isOver(task)) return;
      task.status = "stopped";
      task.note = why;
      note(goal, `${taskId} stopped: ${why}`);
    });
  }

  private async dropCopy(goalId: string, taskId: string | null): Promise<void> {
    const goal = this.read(goalId);
    const holder = taskId ? taskOf(goal, taskId) : goal;
    if (!holder.worktree) return;
    let left: string | null = null;
    try {
      // Only after a goal was cancelled: work that nobody looked at is kept on its branch.
      if (await isDirty(holder.worktree)) await commitAll(holder.worktree, "Not finished");
      const kept = await removeWorktree(holder.worktree);
      if (kept.length > 0) left = `Work that was not merged is still on ${kept.join(" and ")}.`;
    } catch (err) {
      left = `The copy ${holder.worktree.path} was left in place: ${messageOf(err)}`;
    }
    this.change(goalId, (goal) => {
      (taskId ? taskOf(goal, taskId) : goal).worktree = null;
      if (left) note(goal, left);
    });
  }

  /** Removes the copies of a goal that is over. */
  private clearAway(goalId: string): Promise<void> {
    return this.inLine(goalId, async () => {
      for (const { id, worktree } of this.read(goalId).tasks) if (worktree) await this.dropCopy(goalId, id);
      await this.dropCopy(goalId, null);
    });
  }

  /** After the program ended without a goodbye, or while agents worked. Nothing is repeated without the owner. */
  private recover(goal: Goal): void {
    const cut = goal.tasks.filter(({ status }) => status === "running");
    const wasActive = goal.status === "planning" || goal.status === "running";
    if (cut.length === 0 && !wasActive) return;
    this.change(goal.id, (goal) => {
      for (const { id } of cut) Object.assign(taskOf(goal, id), { status: "stopped", note: "The runtime was stopped during this." });
      if (goal.status !== "paused") pauseFor(goal, "The runtime was stopped before this was over.");
    });
  }

  /** Active agents of this computer that work in the goal's repository. */
  private async members(goal: Goal, team?: Agent[]): Promise<Agent[]> {
    if (goal.team) return ownTeam(goal).filter(({ _id }) => _id !== goal.manager_id);
    const source = goal.worktree?.source;
    if (!source) return [];
    const agents = (team ?? (await this.host.team())).filter(({ status }) => status === "active");
    const [top, ...tops] = await Promise.all([source, ...agents.map((agent) => agent.local_project_path ?? "")].map(topOf));
    return agents.filter((_, index) => top !== null && tops[index] === top);
  }

  /** Keeps everybody else away from work while it is merged. Set before anything is awaited. */
  private whileMerging<T>(key: string, job: () => Promise<T>): Promise<T> {
    if (this.merging.has(key)) throw new Error("This is being merged right now.");
    this.merging.add(key);
    return job().finally(() => this.merging.delete(key));
  }

  /** Refuses a change while the goal, or this task of it, is being merged. */
  private mustBeQuiet(goal: Goal, taskId?: string): void {
    mustBeOpen(goal);
    if (this.merging.has(goal.id) || (taskId && this.merging.has(`${goal.id}/${taskId}`))) {
      throw new Error("This is being merged right now. Try again in a moment.");
    }
  }

  /**
   * All copies share one Git folder, so an agent's command could move the goal's branch and skip the review.
   * `taken` is the copy being merged: after a crash its merge can be there already without being noted.
   */
  private async checkBranch(goalId: string, taken?: Worktree): Promise<void> {
    const { worktree, tip } = this.read(goalId);
    if (!worktree) return;
    const now = await tipOf(worktree);
    if (now === tip) return;
    if (taken) {
      const [first, second, ...more] = await parentsOf(worktree, now);
      if (first === tip && second === (await tipOf(taken)) && more.length === 0) return;
    }
    throw new Error(
      `The branch "${worktree.branch}" was changed by something other than an accepted task, so nothing was merged. Look at it in the ` +
        `terminal. To go on, set it back with: git -C '${worktree.path}' reset --hard ${tip}`,
    );
  }

  private launch(key: string, agentId: string, job: () => Promise<void>): void {
    this.working.add(key);
    this.host.occupy(key, agentId, async () => {
      try {
        await job();
      } catch (err) {
        logger.error("work on a goal failed", { key, error: messageOf(err) });
        const goalId = key.split("/")[0]!;
        if (isOpen(this.read(goalId))) this.pause(goalId, `Something went wrong: ${messageOf(err)}`);
      } finally {
        this.working.delete(key);
      }
    });
  }

  /** So that stopping the runtime waits for it. */
  private track<T>(job: Promise<T>): Promise<T> {
    const settled = job.then(
      () => {},
      () => {},
    );
    this.jobs.add(settled);
    void settled.then(() => this.jobs.delete(settled));
    return job;
  }

  private inLine<T>(goalId: string, job: () => Promise<T>): Promise<T> {
    const next = (this.lines.get(goalId) ?? Promise.resolve()).then(job, job);
    this.lines.set(goalId, next);
    return next;
  }

  private copyOf(goalId: string, taskId?: string): Worktree {
    const goal = this.read(goalId);
    const { worktree } = taskId ? taskOf(goal, taskId) : goal;
    if (!worktree) throw new Error(taskId ? "This task has no copy: it has not started, or its work was accepted." : "This goal is over, its copy is gone.");
    return worktree;
  }

  private read(goalId: string): Goal {
    const goal = this.host.db.getGoal(goalId);
    if (!goal) throw new Error("There is no such goal.");
    return goal;
  }

  /** Reads, changes and stores in one go, so no change is lost. Nothing is stored when `edit` throws. */
  private change(goalId: string, edit: (goal: Goal) => void): Goal {
    const goal = this.read(goalId);
    edit(goal);
    this.host.db.saveGoal(goal);
    this.host.publishGoal(goal);
    return goal;
  }

  /** A change by the owner, or one that lets something else start. */
  private act(goalId: string, edit: (goal: Goal) => void): Goal {
    const goal = this.change(goalId, edit);
    this.host.wake();
    return goal;
  }
}

/** Someone of a goal's own team, as the rest of the runtime knows agents. Never with full access. */
const asAgent = (goal: Goal, { id, name, role }: TeamMember): Agent => ({
  _id: id,
  _created_at: goal.created_at,
  _updated_at: goal.created_at,
  agent_name: name,
  assigned_project_id: "",
  local_project_path: goal.folder ?? "",
  brief: role,
  status: "active",
});

/** The goal's own manager and sub-agents. */
const ownTeam = (goal: Goal): Agent[] =>
  [{ id: goal.manager_id, name: goal.manager_name, role: "" }, ...(goal.team ?? [])].map((member) => asAgent(goal, member));

/** The team, with a new sub-agent for every name it does not have. */
function withNewMembers(goal: Goal, proposed: ProposedTask[]): TeamMember[] {
  const team = [...(goal.team ?? [])];
  for (const task of proposed) {
    const known = team.find(({ id, name }) => id === task.agent || name.toLowerCase() === task.agent.toLowerCase());
    if (!known) team.push({ id: `${TEAM_PREFIX}${goal.id}:${randomUUID().slice(0, 8)}`, name: task.agent, role: task.role });
    task.agent = known?.id ?? team.at(-1)!.id;
  }
  return team;
}

/** Turns a plan into tasks, or throws what is wrong with it. */
export function checkPlan(existing: Task[], proposed: ProposedTask[], members: Agent[]): Task[] {
  if (proposed.length === 0 && existing.length === 0) throw new Error("The plan has no tasks.");
  if (existing.length + proposed.length > config.maxGoalTasks) {
    throw new Error(`A goal can have at most ${config.maxGoalTasks} tasks, and ${existing.length} exist already.`);
  }
  const ids = new Map(existing.map(({ id }) => [id, id]));
  proposed.forEach(({ key }, index) => {
    if (ids.has(key)) throw new Error(`The key "${key}" is used twice.`);
    ids.set(key, `T${existing.length + index + 1}`);
  });
  const tasks = proposed.map((task): Task => {
    const agent = members.find(({ _id, agent_name }) => _id === task.agent || agent_name === task.agent);
    if (!agent) throw new Error(`"${task.agent}" is not in the team. Use an id from the list.`);
    const depends_on = task.depends_on.map((key) => {
      const id = ids.get(key);
      if (!id) throw new Error(`"${task.key}" depends on "${key}", which does not exist.`);
      return id;
    });
    return { ...newTask(ids.get(task.key)!, agent), title: task.title, instructions: task.instructions, depends_on: [...new Set(depends_on)] };
  });
  // Taking out what is free again and again leaves only circles.
  let left = tasks;
  for (let before = Infinity; left.length < before; ) {
    before = left.length;
    left = left.filter(({ depends_on }) => depends_on.some((id) => left.some((other) => other.id === id)));
  }
  if (left.length > 0) throw new Error(`These tasks wait for each other in a circle: ${left.map(({ title }) => title).join(", ")}.`);
  return tasks;
}

const newTask = (id: string, agent: Agent): Task => ({
  id,
  title: "",
  instructions: "",
  agent_id: agent._id,
  agent_name: agent.agent_name,
  depends_on: [],
  status: "draft",
  rounds: 0,
  feedback: null,
  report: null,
  note: null,
  session_id: null,
  worktree: null,
  tip: null,
});

async function describeWork(goal: Goal, task: Task): Promise<{ task: Task; files: string[]; range: string | null }> {
  if (!task.worktree || !goal.worktree) return { task, files: [], range: null };
  const { files } = await listChanges(task.worktree.cwd, task.worktree);
  return {
    task,
    files: files.map(({ kind, path, added, removed }) => `${kind} ${JSON.stringify(path)}${added === null ? "" : ` (+${added} -${removed})`}`),
    range: `${goal.worktree.branch}...${task.worktree.branch}`,
  };
}

function taskOf(goal: Goal, taskId: string): Task {
  const task = goal.tasks.find(({ id }) => id === taskId);
  if (!task) throw new Error(`There is no task ${taskId}.`);
  return task;
}

function mustBeOpen(goal: Goal): void {
  if (!isOpen(goal)) throw new Error("This goal is over.");
}

function note(goal: Goal, text: string): void {
  goal.log = [...goal.log, { at: new Date().toISOString(), text }].slice(-MAX_LOG);
}

const hasWorkForManager = ({ status, message, tasks }: Goal): boolean =>
  status === "planning" || (status === "running" && (message !== null || tasks.some((task) => task.status === "review")));

/** Sent back as often as allowed, so only the owner can decide. */
const isWornOut = ({ rounds, feedback }: Task) => rounds >= MAX_ROUNDS && feedback !== null;

/** What a task's agent must not change in the Git folder that all copies share: branches that are not its own. */
function protectedIn(goal: Worktree, task: Worktree): string[] {
  const shared = sharedGitDir(task);
  return [ref(goal.base), ref(goal.branch), "packed-refs", "HEAD", "index"].map((name) => join(shared, name));
}

function goOn(goal: Goal, status: "running" | "planning" | "proposed"): void {
  goal.status = status;
  goal.note = null;
  goal.waits_for = [];
}

/** The owner decided about a task. The goal goes on if that was all it was paused for. */
function decided(goal: Goal, taskId: string): void {
  if (goal.status !== "paused" || !goal.waits_for.includes(taskId)) return;
  goal.waits_for = goal.waits_for.filter((id) => id !== taskId);
  if (goal.waits_for.length === 0) goOn(goal, "running");
}

function pauseFor(goal: Goal, why: string, waitsFor: string[] = []): void {
  goal.status = "paused";
  goal.note = why;
  goal.waits_for = waitsFor;
  note(goal, why);
}

function end(goal: Goal, status: "done" | "cancelled", text: string): void {
  goal.status = status;
  goal.note = null;
  goal.waits_for = [];
  goal.ended_at = new Date().toISOString();
  note(goal, text);
}
