import type { Goal } from "@pcc/protocol";
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, StatusDot } from "@pcc/ui";
import { Ellipsis, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { AccountsPane } from "./components/AccountsPane";
import { AgentPane, type AgentView } from "./components/AgentPane";
import { Approvals } from "./components/Approvals";
import { GoalWorkspace } from "./components/GoalWorkspace";
import { MemberPanel, type MemberView } from "./components/MemberPanel";
import { PortalDialog } from "./components/PortalDialog";
import { ProjectHome, Welcome } from "./components/ProjectHome";
import { Sidebar, type Place } from "./components/Sidebar";
import { StartRuntime } from "./components/StartRuntime";
import { UpdateBar } from "./components/UpdateBar";
import { errorText } from "./lib/format";
import { shell } from "./lib/shell";
import { isSignInError } from "./lib/start-problem";
import { goalIsOpen, goalNeedsOwner, isWorking, knownAgents, openApprovals } from "./lib/state";
import { isTeamId } from "./lib/team";
import { useRuntime, type Runtime } from "./lib/useRuntime";

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function App() {
  const runtime = useRuntime();
  return (
    <div className="flex h-full flex-col">
      <UpdateBar runtime={runtime} />
      <div className="min-h-0 flex-1">
        <Screen runtime={runtime} />
      </div>
    </div>
  );
}

function Screen({ runtime }: { runtime: Runtime }) {
  const { state, supported } = runtime;
  const now = useNow();
  const [chosen, setPlace] = useState<Place | null>(null);
  /** The agent in the panel, and what it shows of it. */
  const [member, setMember] = useState<{ id: string; view: MemberView } | null>(null);
  /** Unsent messages by agent, goal or project. */
  const [texts, setTexts] = useState<Record<string, string>>({});
  /** The tab in front, by agent. */
  const [views, setViews] = useState<Record<string, AgentView>>({});
  const [addError, setAddError] = useState<string | null>(null);

  const online = state.connection === "open";
  const agents = knownAgents(state);
  const setText = (id: string) => (text: string) => setTexts((all) => ({ ...all, [id]: text }));

  function go(place: Place) {
    setPlace(place);
    setMember(null);
    setAddError(null);
  }
  /** Agents of a goal are shown there, all others on their own. */
  function openAgent(agentId: string) {
    const goal = isTeamId(agentId) && state.goals.find(({ id }) => agentId.startsWith(`goal:${id}:`));
    if (!goal) return go({ kind: "agent", id: agentId });
    setPlace({ kind: "goal", id: goal.id });
    setMember({ id: agentId, view: "chat" });
  }
  async function addProject() {
    setAddError(null);
    try {
      const folder = await shell.chooseFolder();
      if (folder) go({ kind: "project", id: (await runtime.addProject(folder)).id });
    } catch (err) {
      setAddError(errorText(err));
    }
  }

  if (state.connection === "connecting") return null; // Takes a moment only.
  // Before the first connection there is nothing to show. Later the last known state stays on screen.
  if (!online && (!state.status || !supported)) return <StartRuntime auto={!state.status} />;
  if (!supported) return <TooOld onStop={(state.status?.protocol ?? 0) >= 2 ? runtime.shutdown : null} />;

  // Something useful at the start: what waits for the owner, then what goes on, then a project.
  const first = state.goals.find(goalNeedsOwner) ?? state.goals.find(goalIsOpen);
  const place: Place | null = chosen ?? (first ? { kind: "goal", id: first.id } : state.projects?.[0] ? { kind: "project", id: state.projects[0].id } : null);
  const goal = place?.kind === "goal" ? state.goals.find(({ id }) => id === place.id) : undefined;
  const project = place?.kind === "project" ? state.projects?.find(({ id }) => id === place.id) : undefined;
  const agent = place?.kind === "agent" ? agents.find(({ id }) => id === place.id) : undefined;
  const isInTeam = goal && member && (member.id === goal.manager_id || goal.tasks.some(({ agent_id }) => agent_id === member.id));
  const approvals = openApprovals(state);
  const waiting = state.goals.filter((one) => goalNeedsOwner(one) && one.id !== goal?.id);
  const hasPanel = approvals.length > 0 || isInTeam;

  return (
    <div className={cn("grid h-full grid-cols-[15rem_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]", hasPanel && "grid-cols-[15rem_minmax(0,1fr)_25rem]")}>
      <TopBar runtime={runtime} waiting={waiting} onGoal={(id) => go({ kind: "goal", id })} />
      <aside className="flex min-h-0 flex-col border-r border-border bg-sidebar">
        <Sidebar agents={agents} state={state} place={place} onPlace={go} onAddProject={() => void addProject()} />
      </aside>
      <main className="flex min-h-0 flex-col">
        {addError && state.projects?.length ? (
          <p role="alert" className="border-b border-border px-5 py-2 text-sm text-destructive [overflow-wrap:anywhere]">
            {addError}
          </p>
        ) : null}
        {state.agentsError ? (
          <p role="alert" className="border-b border-border px-5 py-2 text-sm text-status-sleeping [overflow-wrap:anywhere]">
            {isSignInError(state.agentsError)
              ? "Google no longer accepts the saved sign-in. In the menu at the top right choose “Stop the runtime”, then start it again to sign in."
              : `The list of single agents could not be read. ${state.agentsError}`}
          </p>
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">
          {!online ? (
            <StartRuntime auto={false} />
          ) : place?.kind === "accounts" ? (
            <AccountsPane accounts={state.accounts} agents={state.agents} call={runtime.call} now={now} />
          ) : goal ? (
            <GoalWorkspace
              key={goal.id}
              goal={goal}
              runtime={runtime}
              text={texts[goal.id] ?? ""}
              onText={setText(goal.id)}
              member={isInTeam ? member.id : null}
              onMember={(id, view) => setMember({ id, view: view ?? (id === goal.manager_id ? "chat" : member?.view ?? "tasks") })}
            />
          ) : agent ? (
            <AgentPane
              key={agent.id}
              view={views[agent.id] ?? "Conversation"}
              onView={(view) => setViews((all) => ({ ...all, [agent.id]: view }))}
              agent={agent}
              runtime={runtime}
              text={texts[agent.id] ?? ""}
              onText={setText(agent.id)}
              blocked={agent.status === "active" ? null : `${agent.name} is ${agent.status}`}
              now={now}
            />
          ) : project ? (
            <ProjectHome
              key={project.id}
              project={project}
              goals={state.goals.filter(({ folder }) => folder === project.folder)}
              runtime={runtime}
              text={texts[project.id] ?? ""}
              onText={setText(project.id)}
              onGoal={(id) => go({ kind: "goal", id })}
              onRemoved={() => setPlace(null)}
              now={now}
            />
          ) : state.projects === null ? null : (
            <Welcome onAdd={() => void addProject()} error={addError} />
          )}
        </div>
      </main>
      {hasPanel ? (
        <aside className="flex min-h-0 flex-col border-l border-border bg-sidebar">
          {approvals.length > 0 ? (
            <div className="flex max-h-[50%] min-h-0 flex-col border-b border-border">
              <Approvals
                approvals={approvals}
                agentName={({ run_id, agent_id }) => state.runs[run_id]?.agent_name ?? agents.find(({ id }) => id === agent_id)?.name ?? "Unknown agent"}
                onAnswer={runtime.answer}
                onOpen={openAgent}
                online={online}
                now={now}
              />
            </div>
          ) : null}
          {isInTeam ? (
            <MemberPanel
              goal={goal}
              memberId={member.id}
              view={member.view}
              onView={(view) => setMember({ id: member.id, view })}
              runtime={runtime}
              text={texts[member.id] ?? ""}
              onText={setText(member.id)}
              onClose={() => setMember(null)}
              now={now}
            />
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}

interface TopBarProps {
  runtime: Runtime;
  /** Goals that wait for a decision and are not on screen. */
  waiting: Goal[];
  onGoal: (goalId: string) => void;
}

function TopBar({ runtime: { state, refreshAgents, shutdown, call }, waiting, onGoal }: TopBarProps) {
  const online = state.connection === "open";
  const [asking, setAsking] = useState<"stop" | "portal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runs = Object.values(state.runs);
  const count = (status: string) => runs.filter((run) => run.status === status).length;
  const next = waiting[0];

  return (
    <header className="col-span-full flex items-center gap-4 border-b border-border bg-sidebar px-4 py-2 text-sm">
      <span className="font-semibold">Project Control Center</span>
      <StatusDot tone={online ? "up" : "down"} label={online ? (count("running") > 0 ? `${count("running")} working` : "Ready") : "Not connected"} />
      {error ? <span role="alert" className="truncate text-xs text-destructive">{error}</span> : null}
      <span className="ml-auto flex items-center gap-2">
        {asking === "stop" ? (
          <>
            <span className="text-xs text-muted-foreground">Working agents finish first, waiting ones end.</span>
            <Button variant="destructive" className="h-8 text-xs" onClick={() => void shutdown().catch(() => {}).finally(() => setAsking(null))}>
              Stop it
            </Button>
            <Button variant="ghost" className="h-8 text-xs" onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </>
        ) : null}
        {next && online ? (
          <Button variant="secondary" className="h-8 border-status-sleeping/60 text-xs text-status-sleeping" onClick={() => onGoal(next.id)}>
            {waiting.length === 1 ? "A goal needs you" : `${waiting.length} goals need you`}
          </Button>
        ) : null}
        {online && isWorking(state) ? (
          <Button
            variant="ghost"
            className="h-8 text-xs text-destructive"
            onClick={() => {
              setError(null);
              call("stop_all", {}).catch((err: unknown) => setError(`Not stopped. ${errorText(err)}`));
            }}
          >
            <Square className="mr-1.5 size-3" aria-hidden /> Stop all
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="size-8 p-0" aria-label="More">
              <Ellipsis className="size-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setAsking("portal")}>Open the web portal…</DropdownMenuItem>
            <DropdownMenuItem disabled={!online} onSelect={() => void refreshAgents()}>
              Read single agents again
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!online} onSelect={() => setAsking("stop")}>
              Stop the runtime
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      {asking === "portal" ? <PortalDialog onClose={() => setAsking(null)} /> : null}
    </header>
  );
}

/** `onStop` is null for a bridge from before the desktop app, which can't be stopped from here. */
function TooOld({ onStop }: { onStop: (() => Promise<void>) | null }) {
  const [stopping, setStopping] = useState(false);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md space-y-3">
        <h1 className="text-lg font-semibold">The running agent runtime is older than this app</h1>
        <p className="text-sm text-muted-foreground">
          {onStop
            ? "Stop it, then start the new one. Agents that work finish first, waiting ones end and keep their conversation."
            : "Stop the agent-bridge you started in a terminal. After that this app can start its own."}
        </p>
        {onStop ? (
          <Button
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              onStop().catch(() => setStopping(false));
            }}
          >
            {stopping ? "Stopping when agents are done…" : "Stop the old one"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
