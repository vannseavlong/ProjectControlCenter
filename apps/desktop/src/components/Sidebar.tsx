import type { AgentInfo } from "@pcc/protocol";
import { cn, StatusDot } from "@pcc/ui";
import { LayoutGrid } from "lucide-react";
import { STATE_LABEL, STATE_TONE } from "../lib/format";
import { agentState, byProject, type State } from "../lib/state";

interface SidebarProps {
  agents: AgentInfo[];
  state: State;
  /** Null: the overview. */
  selected: string | null;
  onSelect: (agentId: string | null) => void;
}

const ITEM =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

export function Sidebar({ agents, state, selected, onSelect }: SidebarProps) {
  return (
    <nav aria-label="Agents" className="space-y-5 overflow-y-auto p-3">
      <button
        type="button"
        aria-current={selected === null ? "page" : undefined}
        className={cn(ITEM, selected === null && "bg-sidebar-accent")}
        onClick={() => onSelect(null)}
      >
        <LayoutGrid className="size-4 shrink-0" aria-hidden /> Command center
      </button>
      {byProject(agents).map(({ project, agents: members }) => {
        const working = members.filter((agent) => ["working", "waiting"].includes(agentState(state, agent))).length;
        return (
          <section key={project ?? ""} className="space-y-1">
            <h2 className="flex items-baseline justify-between gap-2 px-2">
              <span className="hud-label truncate">{project ?? "Unknown project"}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {state.connection === "open" ? `${working}/${members.length} active` : `${members.length}`}
              </span>
            </h2>
            <ul>
              {members.map((agent) => {
                const status = agentState(state, agent);
                return (
                  <li key={agent.id}>
                    <button
                      type="button"
                      aria-current={selected === agent.id ? "page" : undefined}
                      className={cn(ITEM, selected === agent.id && "bg-sidebar-accent")}
                      onClick={() => onSelect(agent.id)}
                    >
                      <StatusDot tone={STATE_TONE[status]} />
                      <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{STATE_LABEL[status]}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
