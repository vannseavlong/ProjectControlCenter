import type { AgentInfo, Changes } from "@pcc/protocol";
import { Button, cn, Input } from "@pcc/ui";
import { useCallback, useState } from "react";
import { errorText } from "../lib/format";
import { closeTerminal } from "../lib/terminals";
import type { Runtime } from "../lib/useRuntime";
import { ChangesView } from "./ChangesView";
import { Confirm } from "./Confirm";

interface ChangesTabProps {
  agent: AgentInfo;
  runtime: Runtime;
  busy: boolean;
}

/** What an agent changed, and the way back into the project for work in its own copy. */
export function ChangesTab({ agent, runtime, busy }: ChangesTabProps) {
  const { call, state } = runtime;
  const online = state.connection === "open";
  const list = useCallback(() => call("changes.list", { agent_id: agent.id }), [call, agent.id]);
  const diff = useCallback((path: string) => call("changes.diff", { agent_id: agent.id, path }), [call, agent.id]);
  return (
    <ChangesView list={list} diff={diff} online={online}>
      {(changes, reload) => (
        <OwnCopy agent={agent} changes={changes} runtime={runtime} enabled={online && !busy} busy={busy} onDone={reload} />
      )}
    </ChangesView>
  );
}

interface OwnCopyProps {
  agent: AgentInfo;
  changes: Changes | null;
  runtime: Runtime;
  enabled: boolean;
  busy: boolean;
  onDone: () => Promise<void>;
}

type Step = "create" | "commit" | "merge" | "remove";

/** Whether the agent shares the project folder, and what can be done about it. */
function OwnCopy({ agent, changes, runtime, enabled, busy, onDone }: OwnCopyProps) {
  const { id: agent_id, worktree } = agent;
  const { call } = runtime;
  const base = changes?.base ?? worktree?.base ?? "";
  const [running, setRunning] = useState<Step | null>(null);
  const [confirming, setConfirming] = useState<Step | null>(null);
  const [message, setMessage] = useState("");
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

  async function run(step: Step, job: () => Promise<string | null>) {
    setRunning(step);
    setConfirming(null);
    setNote(null);
    try {
      const text = await job();
      setNote(text ? { text, failed: false } : null);
      await onDone();
    } catch (err) {
      setNote({ text: errorText(err), failed: true });
    } finally {
      setRunning(null);
    }
  }

  const ready = enabled && !running;
  const button = "h-8 text-xs";
  return (
    <div className="space-y-2 border-b border-border px-5 py-3 text-sm">
      {worktree ? (
        <>
          <p>
            Works in its own copy, on <code className="font-mono text-xs">{worktree.branch}</code>.{" "}
            {changes?.ahead != null ? (
              <span className="text-muted-foreground">
                {changes.uncommitted} not committed, {changes.ahead} commit{changes.ahead === 1 ? "" : "s"} to merge into {base}
                {changes.behind ? `, ${changes.behind} behind it` : ""}.
              </span>
            ) : null}
          </p>
          {confirming === "merge" ? (
            <Confirm
              text={`Merge ${worktree.branch} into ${base} in the project of ${worktree.source}? Nothing is pushed.`}
              action="Merge"
              onYes={() => void run("merge", async () => (await call("worktrees.merge", { agent_id, base }), `Merged into ${base}.`))}
              onNo={() => setConfirming(null)}
            />
          ) : confirming === "remove" ? (
            <Confirm
              text="Remove the copy? Files that Git ignores, such as node_modules and .env files in it, are deleted. Commits that were not merged stay on their branch."
              action="Remove the copy"
              onYes={() =>
                void run("remove", async () => {
                  const kept = await runtime.removeWorktree(agent_id);
                  closeTerminal(agent_id, worktree.cwd);
                  setMessage("");
                  return kept.length > 0 ? `Removed. Commits that were not merged are still on ${kept.join(" and ")}.` : "Removed.";
                })
              }
              onNo={() => setConfirming(null)}
            />
          ) : (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run("commit", async () => {
                  await call("worktrees.commit", { agent_id, message: message.trim() });
                  setMessage("");
                  return null;
                });
              }}
            >
              <Input
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                aria-label="Commit message"
                placeholder="Commit message"
                className="h-8 w-64 text-xs"
              />
              <Button type="submit" variant="secondary" className={button} disabled={!ready || !message.trim() || !changes?.uncommitted}>
                {running === "commit" ? "Committing…" : "Commit all"}
              </Button>
              <Button
                type="button"
                className={button}
                disabled={!ready || !changes?.ahead || changes.uncommitted > 0}
                onClick={() => setConfirming("merge")}
              >
                {running === "merge" ? "Merging…" : `Merge into ${base}`}
              </Button>
              <Button type="button" variant="ghost" className={button} disabled={!ready} onClick={() => setConfirming("remove")}>
                {running === "remove" ? "Removing…" : "Remove copy"}
              </Button>
            </form>
          )}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-muted-foreground">
            Works in the project folder itself, so no other agent can work there at the same time. Its own copy starts from the last commit,
            without files that Git ignores, and with a new conversation.
          </p>
          <Button
            variant="secondary"
            className={button}
            disabled={!ready}
            onClick={() => void run("create", async () => (await runtime.createWorktree(agent_id), null))}
          >
            {running === "create" ? "Copying…" : "Give it its own copy"}
          </Button>
        </div>
      )}
      {busy ? <p className="text-xs text-muted-foreground">These wait until the agent is done.</p> : null}
      {note ? (
        <p role={note.failed ? "alert" : "status"} className={cn("whitespace-pre-wrap break-words text-xs", note.failed ? "text-destructive" : "text-muted-foreground")}>
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
