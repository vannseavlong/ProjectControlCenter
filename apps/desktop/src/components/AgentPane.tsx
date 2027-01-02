import type { AgentInfo, AgentMode, RunEventRecord } from "@pcc/protocol";
import { Button, cn, StatusDot } from "@pcc/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { describeLimit, errorText, PROVIDER_LABEL, resetText, STATE_LABEL, STATE_TONE } from "../lib/format";
import { AGENT_MODES } from "../lib/modes";
import { agentState, isOver, reachedLimit, runsOf } from "../lib/state";
import type { Runtime } from "../lib/useRuntime";
import { ChangesTab } from "./ChangesTab";
import { Composer } from "./Composer";
import { FilesTab } from "./FilesTab";
import { ModePicker } from "./ModePicker";
import { RunView } from "./RunView";
import { SwitchAccount } from "./SwitchAccount";
import { TerminalTab } from "./TerminalTab";

/** One list for all, so a run without events is not drawn again for nothing. */
const NO_EVENTS: RunEventRecord[] = [];

const VIEWS = ["Conversation", "Changes", "Files", "Terminal"] as const;
export type AgentView = (typeof VIEWS)[number];

interface AgentPaneProps {
  view: AgentView;
  onView: (view: AgentView) => void;
  agent: AgentInfo;
  runtime: Runtime;
  text: string;
  onText: (text: string) => void;
  blocked: string | null;
  now: number;
}

/** One agent: its conversation, and the folder it works in. */
export function AgentPane({ view, onView, agent, runtime, text, onText, blocked, now }: AgentPaneProps) {
  const { state, loadHistory, forget, send, stop } = runtime;
  const online = state.connection === "open";
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    let current = true;
    loadHistory(agent.id).then(
      () => {
        if (!current) return;
        setLoaded(true);
        setHistoryError(null);
      },
      (err: unknown) => current && setHistoryError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [online, agent.id, loadHistory]);

  // Follows new text, unless the owner scrolled up to read.
  const boxRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box && following.current) box.scrollTop = box.scrollHeight;
  });

  const runs = runsOf(state, agent.id);
  const folder = agent.worktree?.cwd ?? agent.folder;
  const status = agentState(state, agent);
  const busy = runs.some((run) => !isOver(run));
  // What only waits is no reason: it can be the account it waits for.
  const working = runs.some(({ status: now }) => now === "running" || now === "waiting");
  const [switching, setSwitching] = useState(false);
  const account = state.accounts.find(({ id }) => id === agent.account_id);
  const reached = account && reachedLimit(account, now);

  async function changeMode(mode: AgentMode | null) {
    try {
      await runtime.setMode(agent.id, mode);
      setNote(working ? "The new mode counts from the next message on." : null);
    } catch (err) {
      setNote(errorText(err));
    }
  }

  async function startOver() {
    try {
      const done = await forget(agent.id);
      setNote(done ? "The next message starts a new conversation. The history below stays on this computer." : "Not while it is working.");
    } catch (err) {
      setNote(errorText(err));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-5 py-3">
        <h1 className="text-base font-semibold">{agent.name}</h1>
        <StatusDot tone={STATE_TONE[status]} label={STATE_LABEL[status]} />
        <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-muted-foreground" title={folder}>
          {folder || "No folder set"}
        </span>
        <ModePicker
          modes={AGENT_MODES}
          value={agent.mode}
          hasFullAccess={agent.full_access}
          isCodex={account?.provider === "codex"}
          disabled={!online}
          onChange={(mode) => void changeMode(mode)}
        />
        {account ? (
          <Button
            variant="secondary"
            className="h-7 max-w-56 px-2 text-xs"
            aria-expanded={switching}
            title={working ? "Not while it works" : "Change account"}
            disabled={!online || working}
            onClick={() => {
              setNote(null);
              onView("Conversation");
              setSwitching(!switching);
            }}
          >
            <span className="truncate">
              Account: {account.name}
              {account.name === PROVIDER_LABEL[account.provider] ? "" : ` (${PROVIDER_LABEL[account.provider]})`}
            </span>
          </Button>
        ) : null}
        <Button variant="secondary" className="h-7 px-2 text-xs" disabled={!online || busy} onClick={() => void startOver()}>
          New conversation
        </Button>
      </header>
      <div role="tablist" aria-label={agent.name} className="flex gap-1 border-b border-border px-4 py-1.5">
        {VIEWS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={view === name}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              view === name && "bg-accent text-foreground",
            )}
            onClick={() => onView(name)}
          >
            {name}
          </button>
        ))}
      </div>
      {view === "Changes" ? <ChangesTab agent={agent} runtime={runtime} busy={busy} /> : null}
      {view === "Files" ? <FilesTab key={folder} agentId={agent.id} call={runtime.call} /> : null}
      {view === "Terminal" ? <TerminalTab agentId={agent.id} folder={folder} /> : null}
      <div className={cn("flex min-h-0 flex-1 flex-col", view !== "Conversation" && "hidden")}>
      {switching && account ? (
        <SwitchAccount
          agent={agent}
          accounts={state.accounts}
          call={runtime.call}
          now={now}
          onDone={(text) => {
            setSwitching(false);
            setNote(text);
          }}
        />
      ) : reached && account ? (
        <p role="status" className="border-b border-border px-5 py-2 text-xs text-status-sleeping">
          “{account.name}”: {describeLimit(reached)}
          {resetText(reached)}. {reached.resets_at ? "Messages wait until then. You can also change the account." : "Messages wait. Try again under Accounts, or change the account."}
        </p>
      ) : null}
      {note ? (
        <p role="status" className="border-b border-border px-5 py-2 text-xs text-muted-foreground">
          {note}
        </p>
      ) : null}
      <div
        ref={boxRef}
        tabIndex={0}
        role="region"
        aria-label={`Conversation with ${agent.name}`}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4 focus-visible:outline-none"
        onScroll={({ currentTarget: box }) => {
          following.current = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
        }}
      >
        <div className="mx-auto max-w-3xl space-y-8">
          {historyError ? (
            <p role="alert" className="text-sm text-destructive">
              Could not read the history. {historyError}
            </p>
          ) : null}
          {runs.length === 0 && loaded ? (
            <p className="text-sm text-muted-foreground">No messages on this computer yet.</p>
          ) : null}
          {runs.map((run) => (
            <RunView
              key={run.id}
              run={run}
              events={state.events[run.id] ?? NO_EVENTS}
              draft={state.drafts[run.id]}
              onStop={stop}
              online={online}
              now={now}
            />
          ))}
        </div>
      </div>
      <div className="border-t border-border px-5 py-3">
        <div className="mx-auto max-w-3xl">
          <Composer
            agentName={agent.name}
            text={text}
            onText={onText}
            blocked={blocked}
            rows={3}
            onSend={async (message) => {
              setNote(null);
              following.current = true;
              await send(agent.id, message);
            }}
          />
          {busy && !blocked ? <p className="mt-1.5 text-xs text-muted-foreground">It is busy, so a new message waits its turn.</p> : null}
        </div>
      </div>
      </div>
    </div>
  );
}
