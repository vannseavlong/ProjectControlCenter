import type { LocalDb } from "@pcc/local-db";
import type { Run, Worktree } from "@pcc/protocol";
import { listChanges } from "./changes";

export const HANDOFF_RUNS = 12;
const MAX_MESSAGE = 1_500;
const MAX_ANSWER = 3_000;
const MAX_ALL = 24_000;
const LAST_STEPS = 12;
const MAX_FILES = 60;

const cut = (text: string, length: number) => (text.length <= length ? text : `${text.slice(0, length)} [cut]`);

/** The last things an agent said and did in a run that has no answer of its own. */
function lastSteps(db: LocalDb, runId: string): string {
  const steps = db.listEvents(runId).flatMap(({ event }) => {
    if (event.type === "text") return [cut(event.text, 600)];
    return event.type === "tool_use" ? [`[${event.tool}] ${cut(event.detail, 300)}`] : [];
  });
  return steps.slice(-LAST_STEPS).join("\n");
}

function describeRun(db: LocalDb, run: Run): string {
  const answer = run.status === "done" ? cut(run.result ?? "", MAX_ANSWER) : `Not finished (${run.status}): ${cut(run.result ?? "", 600)}\nIts last steps:\n${lastSteps(db, run.id) || "none"}`;
  return `Message: ${cut(run.instruction, MAX_MESSAGE)}\n\nAnswer: ${answer}`;
}

async function describeFolder(cwd: string, worktree: Worktree | null): Promise<string> {
  try {
    const { branch, files, total } = await listChanges(cwd, worktree);
    const list = files.slice(0, MAX_FILES).map(({ kind, path }) => `- ${kind} ${JSON.stringify(path)}`);
    if (total > list.length) list.push(`- and ${total - list.length} more`);
    const since = worktree ? `compared with ${worktree.base}` : "not committed yet";
    return `Branch: ${branch ?? "none"}. Files that differ, ${since}:\n${list.join("\n") || "- none"}`;
  } catch {
    return "The state of the folder could not be read, look at it first.";
  }
}

/**
 * What an agent is told when it goes on with another account, which can't read the old conversation. Only from what was
 * recorded: the old account may be the one that can't answer any more. Empty when there is nothing to tell.
 */
export async function writeHandoff(db: LocalDb, runs: Run[], cwd: string, worktree: Worktree | null): Promise<string> {
  if (runs.length === 0) return "";
  const folder = await describeFolder(cwd, worktree);
  const parts: string[] = [];
  let length = folder.length;
  // The newest matter most, so the oldest are left out.
  for (const run of [...runs].reverse()) {
    const part = describeRun(db, run);
    length += part.length;
    if (length > MAX_ALL && parts.length > 0) break;
    parts.unshift(part);
  }
  return [
    "You take over work that was begun in another conversation, which you can't read. This is its record, oldest first. " +
      "Check the files before you rely on it, and do not repeat what is done.",
    ...parts,
    folder,
  ].join("\n\n---\n\n");
}
