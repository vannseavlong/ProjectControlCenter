import type { AgentInfo, Goal, ProjectFolder } from "@pcc/protocol";
import { Button, cn, revealHidden, StatusDot } from "@pcc/ui";
import { Folder, KeyRound, Plus } from "lucide-react";
import { GOAL_LABEL, GOAL_TONE, STATE_LABEL, STATE_TONE } from "../lib/format";
import { agentState, goalIsOpen, type State } from "../lib/state";

/** What the middle of the window shows. */
export type Place = { kind: "project"; id: string } | { kind: "goal"; id: string } | { kind: "agent"; id: string } | { kind: "accounts" };

interface SidebarProps {
  agents: AgentInfo[];
  state: State;
  place: Place | null;
  onPlace: (place: Place) => void;
  onAddProject: () => void;
}

const plain = (text: string) => revealHidden(text.split("\n")[0]!).map((part) => part.text).join("");
const ITEM =
  "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-sidebar-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
const ON = "bg-sidebar-accent hover:bg-sidebar-accent";

export function Sidebar({ agents, state, place, onPlace, onAddProject }: SidebarProps) {
  const online = state.connection === "open";
  const projects = state.projects ?? [];
  const isAt = (kind: Place["kind"], id?: string) => place?.kind === kind && (id === undefined || ("id" in place && place.id === id));
  const open = state.goals.filter(goalIsOpen);
  const others = open.filter(({ folder }) => !projects.some((project) => project.folder === folder));

  const goalItem = ({ id, text, status }: Goal) => (
    <li key={id}>
      <button type="button" aria-current={isAt("goal", id) ? "page" : undefined} className={cn(ITEM, "pl-8", isAt("goal", id) && ON)} title={GOAL_LABEL[status]} onClick={() => onPlace({ kind: "goal", id })}>
        <StatusDot tone={online ? GOAL_TONE[status] : "unknown"} />
        <span className="min-w-0 flex-1 truncate">{plain(text)}</span>
        <span className="sr-only">{GOAL_LABEL[status]}</span>
      </button>
    </li>
  );
  const projectItem = ({ id, name, folder }: ProjectFolder) => (
    <li key={id}>
      <button type="button" aria-current={isAt("project", id) ? "page" : undefined} className={cn(ITEM, isAt("project", id) && ON)} title={folder} onClick={() => onPlace({ kind: "project", id })}>
        <Folder className="size-4 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      </button>
      <ul>{open.filter((goal) => goal.folder === folder).map(goalItem)}</ul>
    </li>
  );

  return (
    <nav aria-label="Projects" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-3">
        <section className="space-y-1">
          <div className="flex items-center justify-between pl-2">
            <h2 className="text-xs font-medium text-muted-foreground">Projects</h2>
            <Button variant="ghost" className="size-7 p-0" aria-label="Add a project" title="Add a project" disabled={!online} onClick={onAddProject}>
              <Plus className="size-4" aria-hidden />
            </Button>
          </div>
          <ul className="space-y-1">{projects.map(projectItem)}</ul>
        </section>
        {others.length > 0 ? (
          <section className="space-y-1">
            <h2 className="pl-2 text-xs font-medium text-muted-foreground">Other goals</h2>
            <ul>{others.map(goalItem)}</ul>
          </section>
        ) : null}
        {agents.length > 0 ? (
          <section className="space-y-1">
            <h2 className="pl-2 text-xs font-medium text-muted-foreground">Single agents</h2>
            <ul>
              {agents.map((agent) => {
                const status = agentState(state, agent);
                return (
                  <li key={agent.id}>
                    <button type="button" aria-current={isAt("agent", agent.id) ? "page" : undefined} className={cn(ITEM, isAt("agent", agent.id) && ON)} title={agent.project_name ?? undefined} onClick={() => onPlace({ kind: "agent", id: agent.id })}>
                      <StatusDot tone={STATE_TONE[status]} />
                      <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{STATE_LABEL[status]}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
      <div className="border-t border-border p-3">
        <button type="button" aria-current={isAt("accounts") ? "page" : undefined} className={cn(ITEM, isAt("accounts") && ON)} onClick={() => onPlace({ kind: "accounts" })}>
          <KeyRound className="size-4 shrink-0" aria-hidden /> Accounts and usage
        </button>
      </div>
    </nav>
  );
}
