import { devicesTable } from "@pcc/db";
import type { AgentActivity, AgentRunState } from "@pcc/types";
import { logger } from "./logger";
import { sheetCall } from "./sheet-call";

interface DeviceInfo {
  device_id: string;
  name: string;
  platform: string;
}

/** Keeps this computer's `devices` row current: that it is online, and what each agent is doing. */
export class Presence {
  private activity: Record<string, AgentActivity> = {};
  /** Writes run one after another, so an older one can't overwrite a newer one. */
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly device: DeviceInfo) {}

  /** Registers the computer. Throws when the sheet can't be reached, unlike the later updates. */
  async register(): Promise<void> {
    const row = await sheetCall(["devices"], () =>
      devicesTable().findOne({ where: { device_id: this.device.device_id } }),
    );
    const stored = row?.agent_activity;
    if (stored && typeof stored === "object") {
      // Nothing runs yet, so "running" is left over from a bridge that stopped mid-run.
      this.activity = Object.fromEntries(
        Object.entries(stored).map(([id, entry]) => [
          id,
          entry.state === "running" ? { ...entry, state: "needs_you" as const } : entry,
        ]),
      );
    }
    await this.write();
  }

  setAgent(agentId: string, state: AgentRunState): Promise<void> {
    this.activity = { ...this.activity, [agentId]: { state, at: new Date().toISOString() } };
    return this.beat();
  }

  /** Never throws: a missed update must not stop or fail an agent's work. */
  beat(): Promise<void> {
    this.last = this.last
      .then(() => this.write())
      .catch((err: unknown) => {
        logger.warn("could not update this computer's status", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return this.last;
  }

  private async write(): Promise<void> {
    await sheetCall(["devices"], () =>
      devicesTable().upsert({
        where: { device_id: this.device.device_id },
        data: { ...this.device, last_seen: new Date().toISOString(), agent_activity: this.activity },
      }),
    );
  }
}
