import type { AccountInfo, AgentInfo } from "@pcc/protocol";
import { Button, cn, StatusDot } from "@pcc/ui";
import { RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { AccountsPane } from "./components/AccountsPane";
import { AgentCard } from "./components/AgentCard";
import { AgentPane, type AgentView } from "./components/AgentPane";
import { Approvals } from "./components/Approvals";
import { CommandBar } from "./components/CommandBar";
import { GoalPane } from "./components/GoalPane";
import { NewGoal } from "./components/NewGoal";
import { PortalLink } from "./components/PortalLink";
import { Sidebar } from "./components/Sidebar";
import { StartRuntime } from "./components/StartRuntime";
import { UpdateBar } from "./components/UpdateBar";
import type { Place } from "./lib/commands";
import { describeLimit, errorText, resetText, STATE_TONE, timeAgo } from "./lib/format";
import { isSignInError } from "./lib/start-problem";
import { agentState, currentLimits, goalNeedsOwner, isWorking, knownAgents, limitHolds, openApprovals } from "./lib/state";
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
  /** Agents opened as tabs, and the one in front. Null: the command center. */
  const [tabs, setTabs] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  /** The goal on screen, or "new" for the form. */
  const [goalId, setGoalId] = useState<string | null>(null);
  const [showAccounts, setShowAccounts] = useState(false);
  /** Unsent messages by agent, goal, or "new". */
  const [texts, setTexts] = useState<Record<string, string>>({});

  /** The tab in front, by agent. */
  const [views, setViews] = useState<Record<string, AgentView>>({});

  const online = state.connection === "open";
  const agents = knownAgents(state);
  const goal = state.goals.find(({ id }) => id === goalId);
  const current = agents.find(({ id }) => id === selected);
  const setText = (agentId: string) => (text: string) => setTexts((all) => ({ ...all, [agentId]: text }));

  function openGoal(id: string) {
    setShowAccounts(false);
    setSelected(null);
    setGoalId(id);
  }
  function open(agentId: string | null) {
    setShowAccounts(false);
    setGoalId(null);
    setSelected(agentId);
    if (agentId) setTabs((ids) => (ids.includes(agentId) ? ids : [...ids, agentId]));
  }
  function openAccounts() {
    setGoalId(null);
    setSelected(null);
    setShowAccounts(true);
  }
  function go(place: Place) {
    if (place === "accounts") return openAccounts();
    if (place === "center") return open(null);
    if ("agent" in place) return open(place.agent);
    if ("goal" in place) return openGoal(place.goal);
    // What was typed there before stays.
    if (place.newGoal) setTexts((all) => ({ ...all, new: [all.new?.trim(), place.newGoal].filter(Boolean).join("\n") }));
    openGoal("new");
  }
  function close(agentId: string) {
    setTabs((ids) => ids.filter((id) => id !== agentId));
    if (selected === agentId) setSelected(null);
  }
  function blocked(agent: AgentInfo): string | null {
    if (!online) return "The runtime is not connected";
    return agent.status === "active" ? null : `${agent.name} is ${agent.status}`;
  }

  if (state.connection === "connecting") return null; // Takes a moment only.
  // Before the first connection there is nothing to show. Later the last known state stays on screen.
  if (!online && (!state.status || !supported)) return <StartRuntime auto={!state.status} />;
  if (!supported) return <TooOld onStop={(state.status?.protocol ?? 0) >= 2 ? runtime.shutdown : null} />;

  return (
    <div className="starfield-backdrop grid h-full grid-cols-[15rem_minmax(0,1fr)_21rem] grid-rows-[auto_minmax(0,1fr)_auto]">
      <TopBar runtime={runtime} />
      <aside className="row-span-2 flex min-h-0 flex-col border-r border-border bg-sidebar/80">
        <Sidebar agents={agents} state={state} selected={current?.id ?? null} onSelect={open} goal={goalId} onGoal={openGoal} accounts={showAccounts} onAccounts={openAccounts} />
      </aside>
      <main className="flex min-h-0 flex-col">
        <CommandBar runtime={runtime} context={{ agentId: current?.id ?? null, goalId: goal?.id ?? null }} now={now} onOpen={go} />
        <div className="min-h-0 flex-1 overflow-hidden">
        {!online ? (
          <StartRuntime auto={false} />
        ) : showAccounts ? (
          <AccountsPane accounts={state.accounts} agents={state.agents} call={runtime.call} now={now} />
        ) : goalId === "new" ? (
          <NewGoal agents={agents} text={texts.new ?? ""} onText={setText("new")} call={runtime.call} onCreated={openGoal} />
        ) : goal ? (
          <GoalPane key={goal.id} goal={goal} runtime={runtime} text={texts[goal.id] ?? ""} onText={setText(goal.id)} onAgent={open} now={now} />
        ) : current ? (
          <AgentPane
            key={current.id}
            view={views[current.id] ?? "Conversation"}
            onView={(view) => setViews((all) => ({ ...all, [current.id]: view }))}
            agent={current}
            runtime={runtime}
            text={texts[current.id] ?? ""}
            onText={setText(current.id)}
            blocked={blocked(current)}
            now={now}
          />
        ) : (
          <div className="h-full overflow-y-auto p-5">
            <h1 className="mb-4 text-lg font-semibold">Command center</h1>
            {state.agentsError ? (
              <p role="alert" className="mb-4 break-words text-sm text-destructive">
                {state.agents ? "The list of agents may be out of date. " : "Could not read your agents. "}
                {isSignInError(state.agentsError)
                  ? "Google no longer accepts the saved sign-in. Choose “Stop runtime”, then start it again to sign in."
                  : state.agentsError}
              </p>
            ) : null}
            {agents.length === 0 && state.agents === null ? (
              state.agentsError ? null : <p className="text-sm text-muted-foreground">Reading your agents…</p>
            ) : agents.length === 0 ? (
              <p className="max-w-md text-sm text-muted-foreground">
                No agent works on this computer yet. Choose “Manage agents”, edit an agent and set its computer to{" "}
                {state.status?.device_name}.
              </p>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-4">
                {agents.map((agent) => (
                  <AgentCard
                    key={agent.id}
                    agent={agent}
                    state={state}
                    text={texts[agent.id] ?? ""}
                    onText={setText(agent.id)}
                    onSend={(text) => runtime.send(agent.id, text)}
                    onOpen={() => open(agent.id)}
                    blocked={blocked(agent)}
                    now={now}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
        </div>
      </main>
      <aside className="row-span-2 flex min-h-0 flex-col border-l border-border bg-sidebar/80">
        <Approvals
          approvals={openApprovals(state)}
          agentName={({ run_id, agent_id }) => state.runs[run_id]?.agent_name ?? agents.find(({ id }) => id === agent_id)?.name ?? "Unknown agent"}
          onAnswer={runtime.answer}
          onOpen={open}
          goals={state.goals.filter(goalNeedsOwner)}
          onGoal={openGoal}
          online={online}
          now={now}
        />
        <UsageLimits accounts={state.accounts} now={now} onOpen={openAccounts} />
      </aside>
      {tabs.length > 0 ? (<footer className="flex min-h-10 items-center gap-1 overflow-x-auto border-t border-border bg-sidebar/80 px-2" aria-label="Open agents">
        {tabs.map((id) => {
          const agent = agents.find((candidate) => candidate.id === id);
          return agent ? (
            <span key={id} className={cn("flex shrink-0 items-center rounded-md", id === selected && "bg-sidebar-accent")}>
              <button type="button" className="flex items-center gap-2 py-1 pl-2.5 text-xs" onClick={() => open(id)}>
                <StatusDot tone={STATE_TONE[agentState(state, agent)]} />
                {agent.name}
              </button>
              <button type="button" className="p-1.5 text-muted-foreground hover:text-foreground" aria-label={`Close ${agent.name}`} onClick={() => close(id)}>
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ) : null;
        })}
      </footer>) : null}
    </div>
  );
}

function TopBar({ runtime: { state, refreshAgents, shutdown, call } }: { runtime: Runtime }) {
  const online = state.connection === "open";
  const [confirming, setConfirming] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const runs = Object.values(state.runs);
  const count = (status: string) => runs.filter((run) => run.status === status).length;

  return (
    <header className="col-span-3 flex items-center gap-5 border-b border-border bg-sidebar/80 px-4 py-2 text-sm">
      <span className="font-semibold">Project Control Center</span>
      <StatusDot tone={online ? "up" : "down"} label={online ? state.status?.device_name : "Runtime not connected"} />
      {online ? (
        <span className="text-xs text-muted-foreground">
          {count("running")} of {state.status?.max_parallel} working, {count("waiting")} waiting for you, {count("queued")} queued
        </span>
      ) : null}
      {stopError ? <span role="alert" className="truncate text-xs text-destructive">{stopError}</span> : null}
      <span className="ml-auto flex items-center gap-1">
        <Button
          variant="ghost"
          className="h-8 text-xs text-destructive"
          disabled={!online || !isWorking(state)}
          onClick={() => {
            setStopError(null);
            call("stop_all", {}).catch((err: unknown) => setStopError(`Not stopped. ${errorText(err)}`));
          }}
        >
          Stop all
        </Button>
        <Button
          variant="ghost"
          className="h-8 px-2"
          aria-label="Read agents again"
          disabled={!online || refreshing}
          onClick={() => {
            setRefreshing(true);
            void refreshAgents().finally(() => setRefreshing(false));
          }}
        >
          <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden />
        </Button>
        <PortalLink />
        {!online ? null : confirming ? (
          <>
            <span className="text-xs text-muted-foreground">Working agents finish first, waiting ones end.</span>
            <Button variant="destructive" className="h-8 text-xs" onClick={() => void shutdown().catch(() => {}).finally(() => setConfirming(false))}>
              Stop it
            </Button>
            <Button variant="ghost" className="h-8 text-xs" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button variant="ghost" className="h-8 text-xs" onClick={() => setConfirming(true)}>
            Stop runtime
          </Button>
        )}
      </span>
    </header>
  );
}

/** Only what the vendors reported during a run, with its age: nobody reports it in between. */
function UsageLimits({ accounts, now, onOpen }: { accounts: AccountInfo[]; now: number; onOpen: () => void }) {
  const known = accounts.flatMap((account) => currentLimits(account, now).map((limit) => ({ account, limit })));
  return (
    <section aria-label="Usage limits" className="max-h-60 space-y-2 overflow-y-auto border-t border-border p-4 text-sm">
      <h2 className="hud-label">Usage limits</h2>
      {known.length === 0 ? <p className="text-muted-foreground">Not known until an agent works.</p> : null}
      {known.map(({ account, limit }) => (
        <div key={`${account.id} ${limit.window}`}>
          <p className={limitHolds(limit, now) ? "text-destructive" : undefined}>
            {accounts.length > 1 ? `${account.name}: ` : ""}
            {describeLimit(limit)}
          </p>
          <p className="text-xs text-muted-foreground">
            Reported {timeAgo(limit.at, now)}
            {resetText(limit)}
          </p>
        </div>
      ))}
      <Button variant="ghost" className="-ml-2 h-7 px-2 text-xs" onClick={onOpen}>
        Manage accounts
      </Button>
    </section>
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
