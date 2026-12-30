import type { AgentInfo, RunEventRecord } from "@pcc/protocol";
import { Badge, Button, StatusDot } from "@pcc/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText, STATE_LABEL, STATE_TONE } from "../lib/format";
import { agentState, isOver, runsOf } from "../lib/state";
import type { Runtime } from "../lib/useRuntime";
import { Composer } from "./Composer";
import { RunView } from "./RunView";

/** One list for all, so a run without events is not drawn again for nothing. */
const NO_EVENTS: RunEventRecord[] = [];

interface AgentPaneProps {
  agent: AgentInfo;
  runtime: Runtime;
  text: string;
  onText: (text: string) => void;
  blocked: string | null;
  now: number;
}

/** The conversation with one agent. */
export function AgentPane({ agent, runtime, text, onText, blocked, now }: AgentPaneProps) {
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
  const status = agentState(state, agent);
  const busy = runs.some((run) => !isOver(run));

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
        {agent.full_access ? <Badge variant="destructive">Full access, never asks</Badge> : null}
        <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-muted-foreground" title={agent.folder}>
          {agent.folder || "No folder set"}
        </span>
        <Button variant="secondary" className="h-7 px-2 text-xs" disabled={!online || busy} onClick={() => void startOver()}>
          New conversation
        </Button>
      </header>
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
  );
}
