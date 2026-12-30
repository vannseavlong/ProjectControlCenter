import type { AgentInfo } from "@pcc/protocol";
import { cn, revealHidden, StatusDot } from "@pcc/ui";
import { RUN_LABEL, STATE_LABEL, STATE_TONE, timeAgo, toolLabel } from "../lib/format";
import { agentState, CUT, isOver, runsOf, type State } from "../lib/state";
import { Composer } from "./Composer";

/** The newest thing an agent did or said, from what this app received. */
function latestActivity(state: State, runId: string): string | null {
  const draft = state.drafts[runId];
  if (draft && draft !== CUT) return draft.length <= 200 ? draft : `…${draft.slice(-200).replace(/^\S*\s/, "")}`;
  const event = state.events[runId]?.findLast(({ event }) => event.type === "text" || event.type === "tool_use")?.event;
  if (event?.type === "text") return event.text.slice(0, 300);
  if (event?.type === "tool_use") return `${toolLabel(event.tool)} ${event.tool.startsWith("mcp__pcc__") ? "" : event.detail}`.slice(0, 300);
  return null;
}

interface AgentCardProps {
  agent: AgentInfo;
  state: State;
  text: string;
  onText: (text: string) => void;
  onSend: (text: string) => Promise<void>;
  onOpen: () => void;
  blocked: string | null;
  now: number;
}

export function AgentCard({ agent, state, text, onText, onSend, onOpen, blocked, now }: AgentCardProps) {
  const status = agentState(state, agent);
  const runs = runsOf(state, agent.id);
  const run = runs.find((candidate) => candidate.status === "running" || candidate.status === "waiting") ?? runs.at(-1);
  const activity = run ? ((isOver(run) && run.result?.slice(0, 300)) || latestActivity(state, run.id)) : null;
  return (
    <li className={cn("hud-panel flex flex-col gap-3 p-4", status === "waiting" && "hud-brackets !border-status-sleeping/70")}>
      <button type="button" className="space-y-2 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={onOpen}>
        <span className="flex items-center justify-between gap-3">
          <span className="truncate text-sm font-semibold">{agent.name}</span>
          <StatusDot tone={STATE_TONE[status]} label={STATE_LABEL[status]} className="shrink-0" />
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {agent.project_name ?? "Unknown project"}
          {agent.worktree ? ", own copy" : ""}
          {agent.full_access ? ", full access" : ""}
        </span>
        {run ? (
          <>
            <span className="block truncate text-sm">{run.instruction}</span>
            <span className="line-clamp-3 min-h-12 whitespace-pre-line break-words text-xs text-muted-foreground">
              {activity ? revealHidden(activity).map((part) => part.text).join("") : RUN_LABEL[run.status]}
            </span>
            <span className="block text-xs text-muted-foreground">
              {isOver(run) ? `${RUN_LABEL[run.status]}, ${timeAgo(run.ended_at ?? run.started_at, now)}` : `Sent ${timeAgo(run.started_at, now)}`}
            </span>
          </>
        ) : (
          <span className="block text-xs text-muted-foreground">No messages on this computer yet.</span>
        )}
      </button>
      <div className="mt-auto">
        <Composer agentName={agent.name} text={text} onText={onText} onSend={onSend} blocked={blocked} rows={1} />
      </div>
    </li>
  );
}
