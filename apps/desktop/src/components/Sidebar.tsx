import type { AgentInfo, Goal } from "@pcc/protocol";
import { cn, revealHidden, StatusDot } from "@pcc/ui";
import { KeyRound, LayoutGrid, Target } from "lucide-react";
import { GOAL_LABEL, GOAL_TONE, STATE_LABEL, STATE_TONE } from "../lib/format";
import { agentState, byProject, goalIsOpen, type State } from "../lib/state";

interface SidebarProps {
  agents: AgentInfo[];
  state: State;
  /** Null: the overview. */
  selected: string | null;
  onSelect: (agentId: string | null) => void;
  /** The goal on screen, or "new" for the form. */
  goal: string | null;
  onGoal: (goalId: string) => void;
  /** Whether the accounts are on screen. */
  accounts: boolean;
  onAccounts: () => void;
}

const plain = (text: string) => revealHidden(text.split("\n")[0]!).map((part) => part.text).join("");

const ITEM =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

export function Sidebar({ agents, state, selected, onSelect, goal, onGoal, accounts, onAccounts }: SidebarProps) {
  const overview = selected === null && goal === null && !accounts;
  const open = state.goals.filter(goalIsOpen);
  const over = state.goals.filter((candidate) => !goalIsOpen(candidate));
  const goalButton = ({ id, text, status }: Goal) => (
    <li key={id}>
      <button type="button" aria-current={goal === id ? "page" : undefined} className={cn(ITEM, goal === id && "bg-sidebar-accent")} onClick={() => onGoal(id)}>
        <StatusDot tone={state.connection === "open" ? GOAL_TONE[status] : "unknown"} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{plain(text)}</span>
          <span className="block text-xs text-muted-foreground">{GOAL_LABEL[status]}</span>
        </span>
      </button>
    </li>
  );
  return (
    <nav aria-label="Agents" className="space-y-5 overflow-y-auto p-3">
      <button
        type="button"
        aria-current={overview ? "page" : undefined}
        className={cn(ITEM, overview && "bg-sidebar-accent")}
        onClick={() => onSelect(null)}
      >
        <LayoutGrid className="size-4 shrink-0" aria-hidden /> Command center
      </button>
      <button type="button" aria-current={accounts ? "page" : undefined} className={cn(ITEM, "!mt-1", accounts && "bg-sidebar-accent")} onClick={onAccounts}>
        <KeyRound className="size-4 shrink-0" aria-hidden /> Accounts
      </button>
      <section className="space-y-1">
        <h2 className="hud-label px-2">Goals</h2>
        <button type="button" aria-current={goal === "new" ? "page" : undefined} className={cn(ITEM, goal === "new" && "bg-sidebar-accent")} onClick={() => onGoal("new")}>
          <Target className="size-4 shrink-0" aria-hidden /> New goal
        </button>
        <ul>{open.map(goalButton)}</ul>
        {over.length > 0 ? (
          <details>
            <summary className="cursor-pointer px-2 py-1 text-xs text-muted-foreground">Finished ({over.length})</summary>
            <ul>{over.map(goalButton)}</ul>
          </details>
        ) : null}
      </section>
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
