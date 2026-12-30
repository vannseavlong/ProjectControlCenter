import { devicesTable } from "@pcc/db";
import type { Approval } from "@pcc/protocol";
import type { AgentActivity, PendingApproval } from "@pcc/types";
import { logger } from "./logger";
import { sheetCall } from "./sheet-call";

interface DeviceInfo {
  device_id: string;
  name: string;
  platform: string;
}

/** What an agent is doing. Approvals are given whole, `Presence` fits them into the sheet. */
export type Activity = Pick<AgentActivity, "state" | "command_id"> & { approvals?: Approval[] };

// All agents of a computer share one cell of about 50,000 characters.
const MAX_APPROVALS = 5;
const MAX_APPROVALS_IN_ALL = 40;
const DETAIL_BUDGET = 24_000;
const MAX_DETAIL = 4_000;
const CUT_DETAIL = 200;

/** Length as stored: a line break takes two characters there, other control characters six. */
const storedLength = (text: string): number => JSON.stringify(text).length;

function cut(detail: string): string {
  let text = detail.slice(0, CUT_DETAIL);
  while (storedLength(text) > 2 * CUT_DETAIL) text = text.slice(0, text.length / 2);
  return text;
}

/** Keeps this computer's `devices` row current: that it is online, and what each agent is doing. */
export class Presence {
  private activity: Record<string, AgentActivity> = {};
  private approvals: Record<string, Approval[]> = {};
  private shownInFull = new Set<string>();
  private writing: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  constructor(private readonly device: DeviceInfo) {}

  /** Registers the computer. Throws when the sheet can't be reached, unlike the later updates. */
  async register(): Promise<void> {
    const row = await sheetCall(["devices"], () =>
      devicesTable().findOne({ where: { device_id: this.device.device_id } }),
    );
    const stored = row?.agent_activity;
    if (stored && typeof stored === "object") {
      // Nothing runs yet, so anything unfinished is left over from a bridge that stopped mid-run.
      this.activity = Object.fromEntries(
        Object.entries(stored).map(([id, { state, at }]) => [
          id,
          { state: state === "running" || state === "waiting" ? "needs_you" : state, at },
        ]),
      );
    }
    await this.write();
  }

  setAgent(agentId: string, { approvals = [], ...activity }: Activity): Promise<void> {
    this.activity = { ...this.activity, [agentId]: { ...activity, at: new Date().toISOString() } };
    this.approvals = { ...this.approvals, [agentId]: approvals };
    return this.beat();
  }

  /** Whether the sheet has shown all of this approval's text. If not, the portal may not allow it. */
  wasShownInFull(approvalId: string): boolean {
    return this.shownInFull.has(approvalId);
  }

  /**
   * Resolves when the sheet has the state of this moment. One write at a time, so an older one can't
   * overwrite a newer one, and everything that changes during it goes into a single next one: each write
   * also costs a read, and reads are limited. Never throws, a missed update must not fail an agent's work.
   */
  beat(): Promise<void> {
    if (this.writing) {
      this.next ??= this.writing.then(() => {
        this.next = null;
        return this.beat();
      });
      return this.next;
    }
    this.writing = this.write()
      .catch((err: unknown) => {
        logger.warn("could not update this computer's status", {
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        this.writing = null;
      });
    return this.writing;
  }

  private async write(): Promise<void> {
    let budget = DETAIL_BUDGET;
    let places = MAX_APPROVALS_IN_ALL;
    const shown = new Set<string>();
    const fit = ({ id, tool, detail, created_at }: Approval): PendingApproval => {
      const size = storedLength(detail);
      if (size > Math.min(MAX_DETAIL, budget)) {
        return { id, tool, detail: cut(detail), cut: true, at: created_at };
      }
      budget -= size;
      shown.add(id);
      return { id, tool, detail, at: created_at };
    };
    const agent_activity = Object.fromEntries(
      Object.entries(this.activity).map(([agentId, activity]) => {
        const approvals = (this.approvals[agentId] ?? []).slice(0, Math.min(MAX_APPROVALS, places)).map(fit);
        places -= approvals.length;
        return [agentId, approvals.length > 0 ? { ...activity, approvals } : activity];
      }),
    );
    // Before the write: once the row is there, an answer may arrive even if the request reports an error.
    this.shownInFull = shown;
    await sheetCall(["devices"], () =>
      devicesTable().upsert({
        where: { device_id: this.device.device_id },
        data: { ...this.device, last_seen: new Date().toISOString(), agent_activity },
      }),
    );
  }
}
