import type { Goal, Task } from "@pcc/protocol";
import { Button, cn, revealHidden, StatusDot, UntrustedText, useSettled } from "@pcc/ui";
import { useCallback, useEffect, useState } from "react";
import { errorText, GOAL_LABEL, GOAL_TONE, TASK_LABEL, timeAgo } from "../lib/format";
import { currentRun, goalIsOpen } from "../lib/state";
import type { Runtime } from "../lib/useRuntime";
import { ChangesView } from "./ChangesView";
import { Composer } from "./Composer";
import { Confirm } from "./Confirm";
import { Markdown } from "./Markdown";
import { TaskGraph } from "./TaskGraph";

const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");
const VIEWS = ["Plan", "Changes", "History"] as const;
const BUTTON = "h-8 text-xs";

interface GoalPaneProps {
  goal: Goal;
  runtime: Runtime;
  /** Unsent message to the manager. */
  text: string;
  onText: (text: string) => void;
  onAgent: (agentId: string) => void;
  now: number;
}

/** One goal: its plan, how far it is, what came of it, and what the owner has to decide. */
export function GoalPane({ goal, runtime, text, onText, onAgent, now }: GoalPaneProps) {
  const { state, call } = runtime;
  const online = state.connection === "open";
  const [view, setView] = useState<(typeof VIEWS)[number]>("Plan");
  const [selected, setSelected] = useState<string | null>(null);
  const [asking, setAsking] = useState<"cancel" | "merge" | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The branch a merge goes to. Not the one it started from, if that is gone. */
  const [base, setBase] = useState<string | null>(null);
  const settled = useSettled(`${goal.plan} ${goal.status}`);

  const goal_id = goal.id;
  const list = useCallback(() => call("goals.changes", { goal_id }), [call, goal_id]);
  const diff = useCallback((path: string) => call("goals.diff", { goal_id, path }), [call, goal_id]);

  const canMerge = goal.status === "review" && online;
  useEffect(() => {
    if (!canMerge) return;
    let isCurrent = true;
    list().then(
      (changes) => isCurrent && setBase(changes.base),
      (err: unknown) => isCurrent && setError(errorText(err)),
    );
    return () => void (isCurrent = false);
  }, [canMerge, list]);

  /** Every answer also arrives as an event, so nothing has to be done with it here. */
  async function run(job: () => Promise<unknown>) {
    setRunning(true);
    setAsking(null);
    setError(null);
    try {
      await job();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRunning(false);
    }
  }

  const isOpen = goalIsOpen(goal);
  const ready = online && !running;
  const drafts = goal.tasks.filter(({ status }) => status === "draft");
  const done = goal.tasks.filter(({ status }) => status === "done").length;
  const task = goal.tasks.find(({ id }) => id === selected);
  const managerRun = currentRun(state, goal_id, null);
  const label = (candidate: Task) =>
    currentRun(state, goal_id, candidate.id)?.status === "waiting" ? "waits for your answer" : TASK_LABEL[candidate.status].toLowerCase();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="space-y-2 border-b border-border px-5 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold" title={plain(goal.text)}>
            {plain(goal.text.split("\n")[0]!)}
          </h1>
          <StatusDot tone={online ? GOAL_TONE[goal.status] : "unknown"} label={online ? GOAL_LABEL[goal.status] : `Last known: ${GOAL_LABEL[goal.status]}`} />
          {goal.tasks.length > 0 ? (
            <span className="text-xs tabular-nums text-muted-foreground">
              {done} of {goal.tasks.length} tasks accepted
            </span>
          ) : null}
          {goal.status === "paused" && goal.waits_for.length === 0 ? (
            <Button variant="secondary" className={BUTTON} disabled={!ready} onClick={() => void run(() => call("goals.resume", { goal_id }))}>
              Go on
            </Button>
          ) : goal.status === "running" || goal.status === "planning" ? (
            <Button variant="secondary" className={BUTTON} disabled={!ready} onClick={() => void run(() => call("goals.pause", { goal_id }))}>
              Pause
            </Button>
          ) : null}
          {isOpen ? (
            <Button variant="ghost" className={BUTTON} disabled={!ready} onClick={() => setAsking("cancel")}>
              Cancel goal
            </Button>
          ) : null}
        </div>
        {asking === "cancel" ? (
          <Confirm
            text="Cancel this goal? Its agents stop and its copies are removed. Work that was not merged stays on its branches."
            action="Cancel the goal"
            onYes={() => void run(() => call("goals.cancel", { goal_id }))}
            onNo={() => setAsking(null)}
          />
        ) : null}
        {goal.note ? <p className="whitespace-pre-wrap break-words text-sm text-status-sleeping">{plain(goal.note)}</p> : null}
        {error ? (
          <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {goal.status === "review" ? (
          asking === "merge" && base ? (
            <Confirm
              text={`Merge everything into ${base} in your project folder? Nothing is pushed.`}
              action="Merge"
              onYes={() => void run(() => call("goals.merge", { goal_id, base }))}
              onNo={() => setAsking(null)}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button className={BUTTON} disabled={!ready || !base} onClick={() => setAsking("merge")}>
                {running ? "Working…" : base ? `Merge into ${base}` : "Merge"}
              </Button>
              <Button variant="secondary" className={BUTTON} disabled={!ready} onClick={() => setView("Changes")}>
                Look at the changes
              </Button>
              <Button variant="ghost" className={BUTTON} disabled={!ready} onClick={() => void run(() => call("goals.update", { goal_id }))}>
                Have an agent bring in the latest {base ?? "changes"}
              </Button>
            </div>
          )
        ) : null}
      </header>
      <div role="tablist" aria-label="Goal" className="flex gap-1 border-b border-border px-4 py-1.5">
        {VIEWS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={view === name}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              view === name && "bg-accent text-foreground",
            )}
            onClick={() => setView(name)}
          >
            {name}
          </button>
        ))}
      </div>

      {view === "Changes" ? (
        goal.worktree ? (
          <ChangesView list={list} diff={diff} online={online} />
        ) : (
          <p className="flex-1 p-5 text-sm text-muted-foreground">{goal.status === "done" ? "This is merged into your project." : "This goal has no copy of the project any more."}</p>
        )
      ) : view === "History" ? (
        <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto p-5 text-sm">
          {goal.log.map(({ at, text: line }, index) => (
            <li key={index} className="flex gap-4">
              <time dateTime={at} className="w-24 shrink-0 text-xs leading-5 text-muted-foreground">
                {timeAgo(at, now)}
              </time>
              <span className="min-w-0 whitespace-pre-wrap break-words">{plain(line)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {goal.text.includes("\n") ? <p className="whitespace-pre-wrap break-words text-sm">{plain(goal.text)}</p> : null}
          {managerRun ? (
            <p role="status" className="text-sm text-muted-foreground">
              {goal.manager_name} {managerRun.status === "waiting" ? "waits for your answer." : goal.status === "planning" ? "is making a plan…" : "is reviewing…"}{" "}
              <button type="button" className="underline hover:text-foreground" onClick={() => onAgent(goal.manager_id)}>
                Watch
              </button>
            </p>
          ) : goal.status === "planning" ? (
            <p className="text-sm text-muted-foreground">{goal.manager_name} makes a plan as soon as it is free.</p>
          ) : null}
          {goal.summary ? (
            <section aria-label={`From ${goal.manager_name}`} className="space-y-1">
              <h2 className="hud-label">{goal.manager_name}</h2>
              <Markdown text={goal.summary} />
            </section>
          ) : null}
          {goal.tasks.length > 0 ? (
            <section aria-label="Tasks" className="space-y-3">
              <h2 className="hud-label">Tasks and what they wait for</h2>
              <TaskGraph tasks={goal.tasks} label={label} selected={selected} onSelect={(id) => setSelected(id === selected ? null : id)} />
              {drafts.length > 0 && isOpen ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    className={BUTTON}
                    disabled={!ready || !settled || !!managerRun}
                    onClick={() => void run(() => call("goals.start", { goal_id, plan: goal.plan }))}
                  >
                    Start {drafts.length === 1 ? "this task" : `these ${drafts.length} tasks`}
                  </Button>
                  {goal.approved ? (
                    <Button
                      variant="secondary"
                      className={BUTTON}
                      disabled={!ready || !settled || !!managerRun}
                      onClick={() => void run(() => call("goals.drop", { goal_id, plan: goal.plan }))}
                    >
                      Leave {drafts.length === 1 ? "it" : "them"} out
                    </Button>
                  ) : null}
                  <p className="text-xs text-muted-foreground">Choose a task to read what its agent will be told. To change the plan, write to {goal.manager_name} below.</p>
                </div>
              ) : null}
            </section>
          ) : null}
          {task ? (
            <TaskDetails
              key={task.id}
              goalId={goal_id}
              task={task}
              call={call}
              online={online}
              // In review, it is the manager's turn first.
              canAccept={task.status === "stopped" || (task.status === "review" && goal.status === "paused" && !managerRun)}
              label={label(task)}
              ready={ready && isOpen}
              onAgent={onAgent}
              onRetry={() => void run(() => call("tasks.retry", { goal_id, task_id: task.id }))}
              onAccept={() => void run(() => call("tasks.accept", { goal_id, task_id: task.id }))}
            />
          ) : null}
        </div>
      )}

      {isOpen ? (
        <div className="border-t border-border px-5 py-3">
          <Composer
            agentName={goal.manager_name}
            text={text}
            onText={onText}
            onSend={async (message) => void (await call("goals.message", { goal_id, text: message }))}
            blocked={online ? null : "The runtime is not connected"}
          />
          {goal.message ? <p className="mt-1.5 text-xs text-muted-foreground">{goal.manager_name} reads your message at its next turn.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

interface TaskDetailsProps {
  goalId: string;
  call: Runtime["call"];
  online: boolean;
  canAccept: boolean;
  task: Task;
  label: string;
  ready: boolean;
  onAgent: (agentId: string) => void;
  onRetry: () => void;
  onAccept: () => void;
}

function TaskDetails({ goalId, task, call, online, canAccept, label, ready, onAgent, onRetry, onAccept }: TaskDetailsProps) {
  const [showChanges, setShowChanges] = useState(false);
  const list = useCallback(() => call("goals.changes", { goal_id: goalId, task_id: task.id }), [call, goalId, task.id]);
  const diff = useCallback((path: string) => call("goals.diff", { goal_id: goalId, task_id: task.id, path }), [call, goalId, task.id]);
  return (
    <section aria-label={task.id} className="space-y-3 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="min-w-0 flex-1 text-sm font-semibold">
          {task.id} {plain(task.title)}
        </h3>
        <span className="text-xs text-muted-foreground">
          {label}
          {task.depends_on.length > 0 ? `, after ${task.depends_on.join(" and ")}` : ""}
          {task.rounds > 0 ? `, sent back ${task.rounds === 1 ? "once" : "twice"}` : ""}
        </span>
        <Button variant="ghost" className={BUTTON} onClick={() => onAgent(task.agent_id)}>
          Open {task.agent_name}
        </Button>
      </div>
      {task.note ? <p className="whitespace-pre-wrap break-words text-sm text-status-sleeping">{plain(task.note)}</p> : null}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {task.status === "stopped" ? (
          <Button className={BUTTON} disabled={!ready} onClick={onRetry}>
            Let it run again
          </Button>
        ) : null}
        {task.worktree ? (
          <Button variant="secondary" className={BUTTON} aria-expanded={showChanges} onClick={() => setShowChanges(!showChanges)}>
            {showChanges ? "Hide its changes" : "Show its changes"}
          </Button>
        ) : null}
        {canAccept ? (
          <Button variant="secondary" className={BUTTON} disabled={!ready} onClick={onAccept}>
            Accept what is there
          </Button>
        ) : null}
      </div>
      {showChanges && task.worktree ? (
        <div className="flex h-96 flex-col overflow-hidden rounded-md border border-border">
          <ChangesView list={list} diff={diff} online={online} />
        </div>
      ) : null}
      <div className="space-y-1">
        <h4 className="hud-label">What {task.agent_name} is told</h4>
        <Exactly text={task.instructions} />
      </div>
      {task.feedback ? (
        <div className="space-y-1">
          <h4 className="hud-label">To be changed</h4>
          <Exactly text={task.feedback} />
        </div>
      ) : null}
      {task.report ? (
        <div className="space-y-1">
          <h4 className="hud-label">Its report</h4>
          <Markdown text={task.report} />
        </div>
      ) : null}
    </section>
  );
}

/** What an agent is told, letter by letter: formatting could hide some of it from the owner. */
const Exactly = ({ text }: { text: string }) => (
  <div className="whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">
    <UntrustedText text={text} />
  </div>
);
