import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { LocalDb } from "@pcc/local-db";
import type { Account, AccountCheck, AccountInfo, AccountLimit, AgentEvent, ProviderId } from "@pcc/protocol";
import type { Provider } from "./provider";
import { accountsFolder } from "./sandbox";

const WEEK_MS = 7 * 24 * 60 * 60_000;
const MAX_NAME = 40;
/** Vendors give the same reset a little differently each time. */
const SAME_RESET_MS = 5 * 60_000;

export type Providers = Record<ProviderId, Provider>;

const holds = ({ blocked, resets_at }: AccountLimit): boolean => blocked && (resets_at === null || Date.parse(resets_at) > Date.now());

/** Plain usage numbers, for example from another agent, don't end a reached limit. The next window does. */
const isSameWindow = (before: AccountLimit, resets_at: string | null): boolean =>
  before.resets_at === null || resets_at === null || Date.parse(resets_at) <= Date.parse(before.resets_at) + SAME_RESET_MS;

/**
 * The logins of this computer and which agent uses which. An agent changes its account only when the owner says so:
 * at a limit it waits.
 */
export class Accounts {
  constructor(
    private readonly db: LocalDb,
    private readonly providers: Providers,
    private readonly publish: (accounts: AccountInfo[]) => void,
  ) {}

  list(): AccountInfo[] {
    const placements = this.db.listPlacements();
    const usage = this.db.usageSince(new Date(Date.now() - WEEK_MS).toISOString());
    return this.db.listAccounts().map((account) => ({
      ...account,
      agent_ids: placements.filter(({ account_id }) => account_id === account.id).map(({ agent_id }) => agent_id),
      week: usage.get(account.id) ?? { runs: 0, unmeasured: 0, input_tokens: 0, output_tokens: 0, cost_usd: null },
    }));
  }

  get(id: string): AccountInfo {
    const account = this.list().find((candidate) => candidate.id === id);
    if (!account) throw new Error("There is no such account.");
    return account;
  }

  /** The one the agent works with. The first, unless the owner chose another. */
  of(agentId: string): Account {
    const accounts = this.db.listAccounts();
    const chosen = this.db.getPlacement(agentId)?.account_id;
    return accounts.find(({ id }) => id === chosen) ?? accounts[0]!;
  }

  /** The account a session belongs to. Sessions from before there were accounts belong to the first. */
  ofSession(sessionId: string): string {
    return this.db.accountOfSession(sessionId) ?? this.db.listAccounts()[0]!.id;
  }

  async add(provider: ProviderId, name: string): Promise<AccountInfo> {
    const wanted = name.trim();
    const mustBeNew = () => {
      if (!wanted || wanted.length > MAX_NAME) throw new Error(`A name needs 1 to ${MAX_NAME} characters.`);
      const isTaken = this.db.listAccounts().some((account) => account.name.toLowerCase() === wanted.toLowerCase());
      if (isTaken) throw new Error(`There is an account "${wanted}" already.`);
    };
    mustBeNew();
    await this.providers[provider].verify();
    mustBeNew(); // The check took a moment.
    const id = `${provider}-${randomUUID().slice(0, 8)}`;
    const folder = join(accountsFolder(), id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.db.createAccount({ id, provider, name: wanted, folder, limits: [], created_at: new Date().toISOString() });
    this.changed();
    return this.get(id);
  }

  async check(id: string): Promise<AccountCheck> {
    const { provider, folder } = this.get(id);
    const vendor = this.providers[provider];
    const sign_in_command = vendor.signInCommand(folder);
    try {
      await vendor.verify();
      return { ...(await vendor.whoIsSignedIn(folder)), problem: null, sign_in_command };
    } catch (err) {
      return { signed_in: null, detail: null, problem: err instanceof Error ? err.message : String(err), sign_in_command };
    }
  }

  /** Agents that still have it although `isUsed` says no are gone, so their choice is forgotten. */
  async remove(id: string, isUsed: () => boolean): Promise<{ folder: string }> {
    const { provider, folder, agent_ids } = this.get(id);
    if (folder === null) throw new Error("This is the login that was there before. Sign out with the vendor's own program.");
    const mustBeUnused = () => {
      if (isUsed()) throw new Error("An agent still uses this account. Give it another one first.");
    };
    mustBeUnused();
    await this.providers[provider].signOut(folder);
    mustBeUnused();
    const first = this.db.listAccounts()[0]!.id;
    for (const agent_id of agent_ids) this.db.savePlacement({ agent_id, account_id: first, handoff: "" });
    this.db.deleteAccount(id);
    this.changed();
    return { folder };
  }

  /** Keeps what the vendor reported. */
  report(id: string, { type: _type, ...limit }: Extract<AgentEvent, { type: "limit" }>): void {
    void _type;
    const account = this.db.listAccounts().find((candidate) => candidate.id === id);
    if (!account) return;
    const others = account.limits.filter(({ window }) => window !== limit.window);
    const before = account.limits.find(({ window }) => window === limit.window);
    const stays = before && holds(before) && !limit.blocked && isSameWindow(before, limit.resets_at);
    const next = stays ? { ...before, used: limit.used } : { ...limit, at: new Date().toISOString() };
    this.db.saveLimits(id, [...others, next]);
    this.changed();
  }

  /** A run that began at `since` got its answer, so a limit from before that is over. Also its own, if it went on. */
  worked(id: string, since: string, wentOn: boolean): void {
    this.lift(id, ({ at }) => wentOn || at < since);
  }

  unblock(id: string): true {
    this.get(id);
    this.lift(id, () => true);
    return true;
  }

  /** Why this agent has to wait, or null. */
  limitOf(agentId: string): string | null {
    const { name, limits } = this.of(agentId);
    const reached = limits.filter(holds);
    if (reached.length === 0) return null;
    // All of them have to be over, and an unknown time is later than any known one.
    const until = reached.some(({ resets_at }) => resets_at === null) ? null : reached.map(({ resets_at }) => resets_at!).sort().at(-1)!;
    const when = until ? `until ${new Date(until).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "and did not say until when";
    return `The account "${name}" reached its usage limit ${when}. Wait, or give the agent another account.`;
  }

  changed(): void {
    this.publish(this.list());
  }

  private lift(id: string, isOver: (limit: AccountLimit) => boolean): void {
    const limits = this.db.listAccounts().find((account) => account.id === id)?.limits ?? [];
    if (!limits.some((limit) => limit.blocked && isOver(limit))) return;
    this.db.saveLimits(id, limits.map((limit) => (limit.blocked && isOver(limit) ? { ...limit, blocked: false, used: null } : limit)));
    this.changed();
  }
}
