import type { AgentInfo, ChangedFile, Changes, TextView } from "@pcc/protocol";
import { Button, cn, Input, revealHidden } from "@pcc/ui";
import { useCallback, useEffect, useState } from "react";
import { errorText } from "../lib/format";
import { closeTerminal } from "../lib/terminals";
import type { Runtime } from "../lib/useRuntime";
import { CodeText } from "./CodeText";

const REFRESH_MS = 5_000;
const plain = (text: string) => revealHidden(text).map((part) => part.text).join("");

const KIND: Record<ChangedFile["kind"], { letter: string; label: string; className: string }> = {
  added: { letter: "A", label: "Added", className: "text-status-up" },
  untracked: { letter: "N", label: "New, not committed", className: "text-status-up" },
  changed: { letter: "M", label: "Changed", className: "text-status-sleeping" },
  renamed: { letter: "R", label: "Renamed", className: "text-primary" },
  conflict: { letter: "!", label: "Conflict, not solved", className: "text-status-down" },
  deleted: { letter: "D", label: "Deleted", className: "text-status-down" },
};

interface ChangesTabProps {
  agent: AgentInfo;
  runtime: Runtime;
  busy: boolean;
}

/** What an agent changed, and the way back into the project for work in its own copy. */
export function ChangesTab({ agent, runtime, busy }: ChangesTabProps) {
  const { call, state } = runtime;
  const online = state.connection === "open";
  const [changes, setChanges] = useState<Changes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ path: string; view: TextView } | null>(null);

  const load = useCallback(async () => {
    try {
      const found = await call("changes.list", { agent_id: agent.id });
      setChanges(found);
      if (selected && !found.files.some(({ path }) => path === selected)) setSelected(null);
      else if (selected) setDiff({ path: selected, view: await call("changes.diff", { agent_id: agent.id, path: selected }) });
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [call, agent.id, selected]);

  useEffect(() => {
    if (!online) return;
    // The next look starts when the last one is over: Git can be slow in a large project.
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const look = async () => {
      if (document.visibilityState === "visible") await load();
      if (current) timer = setTimeout(() => void look(), REFRESH_MS);
    };
    void look();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [online, load, agent.worktree?.path]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <OwnCopy agent={agent} changes={changes} runtime={runtime} enabled={online && !busy} busy={busy} onDone={load} />
      {error ? (
        <p role="alert" className="whitespace-pre-wrap break-words border-b border-border px-5 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {changes && changes.files.length === 0 ? (
        <p className="p-5 text-sm text-muted-foreground">
          {agent.worktree ? `Nothing differs from ${changes.base}.` : "Nothing has changed since the last commit."}
        </p>
      ) : null}
      {changes && changes.files.length > 0 ? (
        <div className="grid min-h-0 flex-1 grid-cols-[17rem_minmax(0,1fr)]">
          <ul aria-label="Changed files" className="overflow-y-auto border-r border-border py-2">
            {changes.files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  title={plain(file.old_path ? `${file.old_path} → ${file.path}` : file.path)}
                  aria-pressed={selected === file.path}
                  className={cn("flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-accent", selected === file.path && "bg-accent")}
                  onClick={() => setSelected(file.path)}
                >
                  <span className={cn("w-3 shrink-0 font-mono", KIND[file.kind].className)} title={KIND[file.kind].label}>
                    <span aria-hidden>{KIND[file.kind].letter}</span>
                    <span className="sr-only">{KIND[file.kind].label}</span>
                  </span>
                  <span dir="rtl" className="min-w-0 flex-1 truncate text-left font-mono">
                    <bdi dir="ltr">{plain(file.path)}</bdi>
                  </span>
                  {file.added === null ? null : (
                    <span className="shrink-0 tabular-nums">
                      <span className="text-status-up">+{file.added}</span> <span className="text-status-down">-{file.removed}</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
            {changes.total > changes.files.length ? (
              <li className="px-3 py-2 text-xs text-muted-foreground">and {changes.total - changes.files.length} more</li>
            ) : null}
          </ul>
          <div className="overflow-auto">
            {diff && diff.path === selected ? (
              <CodeText view={diff.view} isDiff />
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{selected ? "Reading…" : "Choose a file to see what changed."}</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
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

function Confirm({ text, action, onYes, onNo }: { text: string; action: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 break-words text-xs">{text}</p>
      <Button className="h-8 text-xs" onClick={onYes}>
        {action}
      </Button>
      <Button variant="ghost" className="h-8 text-xs" onClick={onNo}>
        Cancel
      </Button>
    </div>
  );
}
