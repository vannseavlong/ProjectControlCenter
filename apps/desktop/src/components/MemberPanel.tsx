import type { Goal, RunEventRecord, Task } from "@pcc/protocol";
import { Button, cn, revealHidden, StatusDot, UntrustedText } from "@pcc/ui";
import { X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText, PROVIDER_LABEL, TASK_LABEL, timeAgo } from "../lib/format";
import { goalIsOpen, runsOf } from "../lib/state";
import { managerOf, MEMBER_LABEL, MEMBER_TONE, memberRun, memberState, teamRows, type Member } from "../lib/team";
import type { Runtime } from "../lib/useRuntime";
import { ChangesView } from "./ChangesView";
import { Composer } from "./Composer";
import { Markdown } from "./Markdown";
import { RunView } from "./RunView";

const NO_EVENTS: RunEventRecord[] = [];
const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");
const LABEL = { chat: "Chat", tasks: "Tasks", changes: "Changes", history: "History" } as const;
export type MemberView = keyof typeof LABEL;

interface MemberPanelProps {
  goal: Goal;
  memberId: string;
  view: MemberView;
  onView: (view: MemberView) => void;
  runtime: Runtime;
  text: string;
  onText: (text: string) => void;
  onClose: () => void;
  now: number;
}

/** One agent of a goal: what it says and does, its tasks, and what it changed. */
export function MemberPanel({ goal, memberId, view, onView, runtime, text, onText, onClose, now }: MemberPanelProps) {
  const member = memberId === goal.manager_id ? managerOf(goal) : teamRows(goal).flat().find(({ id }) => id === memberId);
  if (!member) return null; // The manager changed its mind about the team.
  const status = memberState(runtime.state, goal, member);
  const views: MemberView[] = member.isManager ? ["chat", "changes", "history"] : ["tasks", "chat", "changes"];
  const shown = views.includes(view) ? view : views[0]!;
  return (
    <section aria-label={member.name} className="flex min-h-0 flex-1 flex-col">
      <header className="space-y-2 border-b border-border p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{plain(member.name)}</h2>
            <StatusDot tone={MEMBER_TONE[status]} label={MEMBER_LABEL[status]} />
          </div>
          <Button variant="ghost" className="size-8 p-0" aria-label="Close" onClick={onClose}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        {member.role ? <p className="break-words text-xs text-muted-foreground">{plain(member.role)}</p> : null}
        {goal.team && goalIsOpen(goal) ? <AccountChoice goal={goal} member={member} runtime={runtime} /> : null}
      </header>
      <div role="tablist" aria-label={member.name} className="flex gap-1 border-b border-border px-3">
        {views.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={shown === name}
            className={cn(
              "border-b-2 border-transparent px-2.5 py-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              shown === name && "border-primary text-foreground",
            )}
            onClick={() => onView(name)}
          >
            {LABEL[name]}
          </button>
        ))}
      </div>
      {shown === "chat" ? <Chat key={member.id} goal={goal} member={member} runtime={runtime} text={text} onText={onText} now={now} /> : null}
      {shown === "tasks" ? <Tasks goal={goal} member={member} runtime={runtime} /> : null}
      {shown === "changes" ? <MemberChanges key={member.id} goal={goal} member={member} runtime={runtime} /> : null}
      {shown === "history" ? (
        <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm">
          {goal.log.toReversed().map(({ at, text: line }, index) => (
            <li key={goal.log.length - index}>
              <time dateTime={at} className="block text-xs text-muted-foreground">
                {timeAgo(at, now)}
              </time>
              <span className="whitespace-pre-wrap break-words">{plain(line)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

/** What an agent did so far is passed on, so it can change its account in the middle of a goal. */
function AccountChoice({ goal, member, runtime: { state, call } }: { goal: Goal; member: Member; runtime: Runtime }) {
  const [error, setError] = useState<string | null>(null);
  const { accounts } = state;
  const current = accounts.find(({ agent_ids }) => agent_ids.includes(member.id)) ?? accounts[0];
  if (!current) return null;
  const isBusy = memberRun(state, goal, member) !== undefined;
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        Account
        <select
          value={current.id}
          disabled={isBusy || state.connection !== "open" || accounts.length < 2}
          title={isBusy ? "Not while it works" : accounts.length < 2 ? "Add another one under Accounts" : undefined}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
          onChange={({ target }) => {
            setError(null);
            call("goals.use_account", { goal_id: goal.id, agent_id: member.id, account_id: target.value }).catch((err: unknown) => setError(errorText(err)));
          }}
        >
          {accounts.map(({ id, name, provider }) => (
            <option key={id} value={id}>
              {name === PROVIDER_LABEL[provider] ? name : `${name} (${PROVIDER_LABEL[provider]})`}
            </option>
          ))}
        </select>
      </label>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

interface ChatProps {
  goal: Goal;
  member: Member;
  runtime: Runtime;
  text: string;
  onText: (text: string) => void;
  now: number;
}

function Chat({ goal, member, runtime, text, onText, now }: ChatProps) {
  const { state, loadHistory, stop, call } = runtime;
  const online = state.connection === "open";
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!online) return;
    let isCurrent = true;
    loadHistory(member.id).then(
      () => isCurrent && setError(null),
      (err: unknown) => isCurrent && setError(errorText(err)),
    );
    return () => void (isCurrent = false);
  }, [online, member.id, loadHistory]);

  // Follows new text, unless the owner scrolled up to read.
  const boxRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box && following.current) box.scrollTop = box.scrollHeight;
  });
  const runs = runsOf(state, member.id).filter((run) => run.goal_id === goal.id);
  return (
    <>
      <div
        ref={boxRef}
        tabIndex={0}
        role="region"
        aria-label={`What ${member.name} did`}
        className="min-h-0 flex-1 space-y-8 overflow-y-auto p-4 focus-visible:outline-none"
        onScroll={({ currentTarget: box }) => {
          following.current = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
        }}
      >
        {error ? <p role="alert" className="text-sm text-destructive">Could not read the history. {error}</p> : null}
        {runs.length === 0 ? <p className="text-sm text-muted-foreground">It has not started yet.</p> : null}
        {runs.map((run) => (
          <RunView key={run.id} run={run} events={state.events[run.id] ?? NO_EVENTS} draft={state.drafts[run.id]} onStop={stop} online={online} now={now} />
        ))}
      </div>
      {goalIsOpen(goal) && !member.isManager ? (
        <div className="border-t border-border p-4">
          <Composer
            agentName={member.name}
            placeholder={`Ask for something about ${member.name}’s work`}
            text={text}
            onText={onText}
            onSend={async (message) => void (await call("goals.message", { goal_id: goal.id, text: `About ${member.name}: ${message}` }))}
            blocked={online ? null : "Not connected"}
          />
          <p className="mt-1.5 text-xs text-muted-foreground">Goes through {goal.manager_name}, so the plan stays right.</p>
        </div>
      ) : null}
    </>
  );
}

function Tasks({ goal, member, runtime: { state, call } }: { goal: Goal; member: Member; runtime: Runtime }) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isManagerBusy = memberRun(state, goal, managerOf(goal)) !== undefined;
  async function run(job: () => Promise<unknown>) {
    setRunning(true);
    setError(null);
    try {
      await job();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRunning(false);
    }
  }
  const ready = state.connection === "open" && !running && goalIsOpen(goal);
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      {error ? <p role="alert" className="break-words text-sm text-destructive">{error}</p> : null}
      {member.tasks.map((task) => {
        const ids = { goal_id: goal.id, task_id: task.id };
        // In review, it is the manager's turn first.
        const canAccept = task.status === "stopped" || (task.status === "review" && goal.status === "paused" && !isManagerBusy);
        return (
          <article key={task.id} aria-label={task.id} className="space-y-3 rounded-lg border border-border bg-card p-3">
            <div>
              <h3 className="text-sm font-semibold">{plain(task.title)}</h3>
              <p className="text-xs text-muted-foreground">{describe(goal, task)}</p>
            </div>
            {task.note ? <p className="whitespace-pre-wrap break-words text-sm text-status-sleeping">{plain(task.note)}</p> : null}
            {task.status === "stopped" || canAccept ? (
              <div className="flex flex-wrap gap-2">
                {task.status === "stopped" ? (
                  <Button className="h-8 text-xs" disabled={!ready} onClick={() => void run(() => call("tasks.retry", ids))}>
                    Let it run again
                  </Button>
                ) : null}
                {canAccept ? (
                  <Button variant="secondary" className="h-8 text-xs" disabled={!ready} onClick={() => void run(() => call("tasks.accept", ids))}>
                    Accept what is there
                  </Button>
                ) : null}
              </div>
            ) : null}
            {task.report ? <Markdown text={task.report} /> : null}
            {task.feedback ? <Told title="To be changed" text={task.feedback} /> : null}
            <Told title="What it is told" text={task.instructions} />
          </article>
        );
      })}
    </div>
  );
}

function describe(goal: Goal, task: Task): string {
  const before = task.depends_on.flatMap((id) => goal.tasks.find((other) => other.id === id)?.title ?? []);
  const rounds = task.rounds > 0 ? `, sent back ${task.rounds === 1 ? "once" : "twice"}` : "";
  return plain(`${TASK_LABEL[task.status]}${rounds}${before.length > 0 ? `. After: ${before.join(", ")}` : ""}`);
}

/** Letter by letter: formatting could hide some of it from the owner. */
const Told = ({ title, text }: { title: string; text: string }) => (
  <div className="space-y-1">
    <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
    <div className="whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">
      <UntrustedText text={text} />
    </div>
  </div>
);

function MemberChanges({ goal, member, runtime }: { goal: Goal; member: Member; runtime: Runtime }) {
  const withCopy = member.tasks.filter(({ worktree }) => worktree);
  const [chosen, setChosen] = useState<string | null>(null);
  const task = withCopy.find(({ id }) => id === chosen) ?? withCopy.at(-1);
  if (member.isManager ? !goal.worktree : !task) {
    const text = member.isManager
      ? goal.status === "done" ? "This is merged into your project." : "This goal has no copy of the project any more."
      : member.tasks.some(({ status }) => status === "done") ? "Its work was accepted and is part of the goal now. See the changes of the manager." : "It has not started yet.";
    return <p className="p-4 text-sm text-muted-foreground">{text}</p>;
  }
  return (
    <>
      {withCopy.length > 1 ? (
        <select aria-label="Task" value={task?.id} className="m-3 h-8 rounded-md border border-input bg-background px-2 text-xs" onChange={({ target }) => setChosen(target.value)}>
          {withCopy.map(({ id, title }) => (
            <option key={id} value={id}>
              {plain(title)}
            </option>
          ))}
        </select>
      ) : null}
      <CopyChanges key={task?.id} goalId={goal.id} taskId={member.isManager ? undefined : task?.id} runtime={runtime} />
    </>
  );
}

/** Without a task: everything in the goal so far. */
function CopyChanges({ goalId, taskId, runtime: { state, call } }: { goalId: string; taskId: string | undefined; runtime: Runtime }) {
  const list = useCallback(() => call("goals.changes", { goal_id: goalId, task_id: taskId }), [call, goalId, taskId]);
  const diff = useCallback((path: string) => call("goals.diff", { goal_id: goalId, task_id: taskId, path }), [call, goalId, taskId]);
  return <ChangesView list={list} diff={diff} online={state.connection === "open"} stacked />;
}
