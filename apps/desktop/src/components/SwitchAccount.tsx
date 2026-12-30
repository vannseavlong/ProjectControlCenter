import type { AccountInfo, AgentInfo } from "@pcc/protocol";
import { Button, Label, Textarea } from "@pcc/ui";
import { useEffect, useState } from "react";
import { errorText, PROVIDER_LABEL } from "../lib/format";
import { currentLimits, limitHolds } from "../lib/state";
import type { Runtime } from "../lib/useRuntime";

interface SwitchAccountProps {
  agent: AgentInfo;
  accounts: AccountInfo[];
  call: Runtime["call"];
  now: number;
  onDone: (note: string | null) => void;
}

/** Shows what the next account will be told, because a conversation can't move between accounts. */
export function SwitchAccount({ agent, accounts, call, now, onDone }: SwitchAccountProps) {
  const others = accounts.filter(({ id }) => id !== agent.account_id);
  const [chosen, setChosen] = useState("");
  const [handoff, setHandoff] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<string | null | undefined>(undefined);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = others.find(({ id }) => id === chosen) ?? others[0];

  useEffect(() => {
    let current = true;
    call("agents.handoff", { agent_id: agent.id }).then(
      ({ text, last_run_id }) => {
        if (!current) return;
        setHandoff((typed) => typed ?? text);
        setLastRun(last_run_id);
      },
      (err: unknown) => current && setError(`Could not read the conversation. ${errorText(err)}`),
    );
    return () => void (current = false);
  }, [call, agent.id]);

  if (!account) {
    return (
      <section aria-label="Change account" className="flex items-center gap-3 border-b border-border px-5 py-3 text-sm">
        <p className="flex-1 text-muted-foreground">There is no other account yet. Add one under Accounts.</p>
        <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => onDone(null)}>
          Close
        </Button>
      </section>
    );
  }

  async function change(target: AccountInfo) {
    setSwitching(true);
    setError(null);
    try {
      await call("agents.use_account", { agent_id: agent.id, account_id: target.id, handoff: (handoff ?? "").trim(), last_run_id: lastRun });
      onDone(`${agent.name} works with “${target.name}” from the next message on.`);
    } catch (err) {
      setError(errorText(err));
      setSwitching(false);
    }
  }

  return (
    <section aria-label="Change account" className="space-y-3 border-b border-border px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Label htmlFor="switch-account">Continue with</Label>
        <select
          id="switch-account"
          value={account.id}
          onChange={(event) => setChosen(event.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {others.map((other) => (
            <option key={other.id} value={other.id}>
              {other.name} ({PROVIDER_LABEL[other.provider]}){currentLimits(other, now).some((limit) => limitHolds(limit, now)) ? ", limit reached" : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="switch-handoff">What it will be told</Label>
        <p className="text-xs text-muted-foreground">
          The conversation stays with the old account, and some of it is lost. This record goes with your next message, to{" "}
          {account.provider === "codex" ? "OpenAI" : "Anthropic"}. Change it as you like, or empty it to start fresh.
        </p>
        <Textarea
          id="switch-handoff"
          rows={9}
          className="max-h-[40vh] font-mono text-xs"
          disabled={handoff === null && !error}
          value={handoff ?? (error ? "" : "Reading the conversation…")}
          onChange={(event) => setHandoff(event.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button className="h-8 text-xs" disabled={switching || (handoff === null && !error)} onClick={() => void change(account)}>
          {switching ? "Changing…" : "Change account"}
        </Button>
        <Button variant="ghost" className="h-8 text-xs" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
