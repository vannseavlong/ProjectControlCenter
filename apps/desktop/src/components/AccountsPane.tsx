import type { AccountCheck, AccountInfo, AgentInfo, ProviderId } from "@pcc/protocol";
import { Badge, Button, Input, Label } from "@pcc/ui";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { describeLimit, describeUsage, errorText, PROVIDER_LABEL, resetText, timeAgo } from "../lib/format";
import { agentsOf, currentLimits, limitHolds } from "../lib/state";
import type { Runtime } from "../lib/useRuntime";
import { Confirm } from "./Confirm";

interface AccountsPaneProps {
  accounts: AccountInfo[];
  /** Null when they could not be read. */
  agents: AgentInfo[] | null;
  call: Runtime["call"];
  now: number;
}

export function AccountsPane({ accounts, agents, call, now }: AccountsPaneProps) {
  const [left, setLeft] = useState<string | null>(null);
  return (
    <div className="h-full max-w-3xl space-y-6 overflow-y-auto p-5">
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">Accounts</h1>
        <p className="text-sm text-muted-foreground">
          The logins your agents work with on this computer. You sign in with the vendor’s own program, this app never sees a password. When
          an account reaches its limit, its agents wait until you decide. You choose an agent’s account in its conversation.
        </p>
      </div>
      {left ? (
        <p role="status" className="break-words text-sm text-muted-foreground">
          Signed out and removed. Its conversations are still in <span className="select-text break-all font-mono text-xs">{left}</span>. Delete that folder if you don’t need them.
        </p>
      ) : null}
      <ul className="space-y-4">
        {accounts.map((account) => (
          <AccountItem key={account.id} account={account} users={agents && agentsOf(account.id, agents)} call={call} now={now} onRemoved={setLeft} />
        ))}
      </ul>
      <AddAccount call={call} />
    </div>
  );
}

function AccountItem({ account, users, call, now, onRemoved }: { account: AccountInfo; users: AgentInfo[] | null; call: Runtime["call"]; now: number; onRemoved: (folder: string) => void }) {
  const { id, name, provider, folder, week } = account;
  const [check, setCheck] = useState<AccountCheck | null>(null);
  const [checking, setChecking] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const limits = currentLimits(account, now);
  const isBlocked = limits.some((limit) => limitHolds(limit, now));

  // Asks the vendor's program, which takes a second.
  const look = useCallback(
    () =>
      call("accounts.check", { account_id: id })
        .then(
          (result) => {
            setCheck(result);
            setError(null);
          },
          (err: unknown) => setError(errorText(err)),
        )
        .finally(() => setChecking(false)),
    [call, id],
  );
  useEffect(() => void look(), [look]);

  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <li className="hud-panel space-y-3 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 break-words font-semibold">{name}</h2>
        <Badge variant="outline">{PROVIDER_LABEL[provider]}</Badge>
        {isBlocked ? <Badge variant="destructive">Limit reached</Badge> : null}
        <span className="ml-auto flex gap-1">
          <Button variant="ghost" className="h-7 px-2 text-xs" disabled={checking}
            onClick={() => {
              setChecking(true);
              setCopied(false);
              void look();
            }}
          >
            {checking ? "Checking…" : "Check sign-in"}
          </Button>
          {folder ? (
            <Button variant="ghost" className="h-7 px-2 text-xs" disabled={removing} onClick={() => setRemoving(true)}>
              Remove
            </Button>
          ) : null}
        </span>
      </div>
      {check === null ? (
        <p className="text-muted-foreground">{checking ? "Checking the sign-in…" : "Sign-in not known."}</p>
      ) : check.signed_in ? (
        <p>Signed in{check.detail ? `: ${check.detail}` : ""}</p>
      ) : (
        <div className="space-y-2">
          <p className={check.problem ? "break-words text-destructive" : "text-status-sleeping"}>{check.problem ? `Sign-in not known. ${check.problem}` : "Not signed in. Run this in a terminal, then check again:"}</p>
          {check.problem ? null : (
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 select-text break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">{check.sign_in_command}</code>
              <Button
                variant="secondary"
                className="h-7 px-2 text-xs"
                onClick={() => void act(() => navigator.clipboard.writeText(check.sign_in_command).then(() => setCopied(true)))}
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          )}
        </div>
      )}
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <div>
          <dt className="hud-label">Usage limit</dt>
          <dd className="space-y-1">
            {limits.length === 0 ? <p className="text-muted-foreground">Not known until an agent works.</p> : null}
            {limits.map((limit) => (
              <p key={limit.window} className={limitHolds(limit, now) ? "text-destructive" : undefined}>
                {describeLimit(limit)}
                <span className="block text-xs text-muted-foreground">
                  Reported {timeAgo(limit.at, now)}
                  {resetText(limit)}
                </span>
              </p>
            ))}
            {isBlocked ? (
              <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => void act(() => call("accounts.unblock", { account_id: id }))}>
                Try again now
              </Button>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="hud-label">Last 7 days on this computer</dt>
          <dd>{describeUsage(week).map((line) => <p key={line}>{line}</p>)}</dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">
        {users === null ? "The agents could not be read, so it is not known who uses it." : users.length === 0 ? "No agent uses it." : `Used by ${users.map((agent) => agent.name).join(", ")}.`}
      </p>
      {removing ? (
        <Confirm
          text={`Sign out of “${name}” and remove it? To use it again you have to sign in again.`}
          action="Sign out and remove"
          onNo={() => setRemoving(false)}
          onYes={() =>
            void act(async () => onRemoved((await call("accounts.remove", { account_id: id })).folder)).finally(() => setRemoving(false))
          }
        />
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function AddAccount({ call }: { call: Runtime["call"] }) {
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setAdding(true);
    setError(null);
    try {
      await call("accounts.add", { provider, name: name.trim() });
      setName("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAdding(false);
    }
  }

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <h2 className="hud-label">Add an account</h2>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="account-provider">Vendor</Label>
          <select
            id="account-provider"
            value={provider}
            onChange={(event) => setProvider(event.target.value as ProviderId)}
            className="block h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <option value="claude">Claude (Anthropic)</option>
            <option value="codex">Codex (OpenAI)</option>
          </select>
        </div>
        <div className="min-w-48 flex-1 space-y-1.5">
          <Label htmlFor="account-name">Name</Label>
          <Input id="account-name" value={name} maxLength={40} placeholder="Work" onChange={(event) => setName(event.target.value)} />
        </div>
        <Button type="submit" disabled={adding || !name.trim()}>
          {adding ? "Adding…" : "Add"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        A new account starts without your Claude or Codex settings, such as allowed commands and personal instructions. A task’s cost limit works
        with Claude only, Codex has its time limit.
      </p>
      {error ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
