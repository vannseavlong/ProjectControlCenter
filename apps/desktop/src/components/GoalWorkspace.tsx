import type { Goal } from "@pcc/protocol";
import { Button, revealHidden, StatusDot, useSettled } from "@pcc/ui";
import { useCallback, useEffect, useState } from "react";
import { errorText, GOAL_LABEL, GOAL_TONE } from "../lib/format";
import { GOAL_MODES } from "../lib/modes";
import { currentRun, goalIsOpen } from "../lib/state";
import { managerOf, memberState, teamRows } from "../lib/team";
import type { Runtime } from "../lib/useRuntime";
import { AgentTree } from "./AgentTree";
import { Composer } from "./Composer";
import { Confirm } from "./Confirm";
import { Markdown } from "./Markdown";
import { ModePicker } from "./ModePicker";

const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");
const BUTTON = "h-8 text-xs";

interface GoalWorkspaceProps {
  goal: Goal;
  runtime: Runtime;
  /** Unsent message to the manager. */
  text: string;
  onText: (text: string) => void;
  /** The agent in the panel. */
  member: string | null;
  onMember: (memberId: string, view?: "changes") => void;
}

/** One goal: its team at work, and what the owner has to decide. */
export function GoalWorkspace({ goal, runtime, text, onText, member, onMember }: GoalWorkspaceProps) {
  const { state, call } = runtime;
  const online = state.connection === "open";
  const [asking, setAsking] = useState<"cancel" | "merge" | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The branch a merge goes to. Not the one it started from, if that is gone. */
  const [base, setBase] = useState<string | null>(null);
  const settled = useSettled(`${goal.plan} ${goal.status}`);

  const goal_id = goal.id;
  const list = useCallback(() => call("goals.changes", { goal_id }), [call, goal_id]);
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
  const managerRun = currentRun(state, goal_id, null);
  const team = teamRows(goal).flat();
  const states = team.map((one) => memberState(state, goal, one));
  const count = (...wanted: string[]) => states.filter((one) => wanted.includes(one)).length;
  const counts = [
    [team.length, team.length === 1 ? "agent" : "agents"],
    [count("working"), "working"],
    [count("waiting", "blocked"), count("waiting", "blocked") === 1 ? "needs you" : "need you"],
    [count("review"), "in review"],
    [count("done"), "done"],
  ].filter(([value], index) => index === 0 || value !== 0);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-5 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
            <h1 className="min-w-0 truncate text-base font-semibold" title={plain(goal.text)}>
              {plain(goal.text.split("\n")[0]!)}
            </h1>
            <StatusDot className="shrink-0" tone={online ? GOAL_TONE[goal.status] : "unknown"} label={online ? GOAL_LABEL[goal.status] : `Last known: ${GOAL_LABEL[goal.status]}`} />
          </div>
          {team.length > 0 && online ? <p className="text-xs tabular-nums text-muted-foreground">{counts.map(([value, name]) => `${value} ${name}`).join(" · ")}</p> : null}
        </div>
        {isOpen ? (
          <ModePicker modes={GOAL_MODES} value={goal.mode ?? "auto"} onChange={(mode) => void run(() => call("goals.set_mode", { goal_id, mode: mode ?? "auto" }))} disabled={!ready} />
        ) : null}
        {goal.status === "paused" && goal.waits_for.length === 0 ? (
          <Button className={BUTTON} disabled={!ready} onClick={() => void run(() => call("goals.resume", { goal_id }))}>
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
      </header>

      <div className="canvas min-h-0 flex-1 space-y-6 overflow-y-auto p-6">
        <AgentTree goal={goal} state={state} selected={member} onSelect={onMember} />
        {goal.tasks.length === 0 && isOpen ? (
          <p role="status" className="text-center text-sm text-muted-foreground">
            {goal.status === "planning" ? (managerRun ? "Reading your project and choosing a team…" : "The plan starts in a moment…") : null}
          </p>
        ) : null}
      </div>

      <div className="max-h-[55%] shrink-0 space-y-3 overflow-y-auto border-t border-border bg-sidebar px-5 py-4">
        {asking === "cancel" ? (
          <Confirm
            text="Cancel this goal? Its agents stop and their copies are removed. Work that was not merged stays on its branches."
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
        {goal.summary && !managerRun ? (
          <div className="max-h-48 overflow-y-auto text-sm">
            <Markdown text={goal.summary} />
          </div>
        ) : null}
        {drafts.length > 0 && isOpen ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!ready || !settled || !!managerRun} onClick={() => void run(() => call("goals.start", { goal_id, plan: goal.plan }))}>
              {goal.approved ? `Start ${drafts.length} more` : "Start the team"}
            </Button>
            {goal.approved ? (
              <Button variant="secondary" disabled={!ready || !settled || !!managerRun} onClick={() => void run(() => call("goals.drop", { goal_id, plan: goal.plan }))}>
                Leave {drafts.length === 1 ? "it" : "them"} out
              </Button>
            ) : null}
            <p className="text-xs text-muted-foreground">Click an agent to read exactly what it will be told. To change the plan, write below.</p>
          </div>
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
              <Button disabled={!ready || !base} onClick={() => setAsking("merge")}>
                {running ? "Working…" : base ? `Merge into ${base}` : "Merge"}
              </Button>
              <Button variant="secondary" disabled={!ready} onClick={() => onMember(managerOf(goal).id, "changes")}>
                Look at the changes
              </Button>
              <Button variant="ghost" disabled={!ready} onClick={() => void run(() => call("goals.update", { goal_id }))}>
                Bring in the latest {base ?? "changes"} first
              </Button>
            </div>
          )
        ) : null}
        {isOpen ? (
          <div>
            <Composer
              agentName={goal.manager_name}
              placeholder={`Tell ${goal.manager_name} what to change, add or answer`}
              text={text}
              onText={onText}
              onSend={async (message) => void (await call("goals.message", { goal_id, text: message }))}
              blocked={online ? null : "Not connected"}
            />
            {goal.message ? <p className="mt-1.5 text-xs text-muted-foreground">{goal.manager_name} reads your message at its next turn.</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
