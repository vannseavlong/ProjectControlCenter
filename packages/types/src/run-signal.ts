import type { WithTimestamps } from "./common";

export type RunSignalKind = "allow" | "deny" | "stop";

/**
 * The owner's answer to a running agent, sent from the portal. The portal only adds rows and the
 * bridge only reads them, so no row has two writers.
 */
export interface RunSignal extends WithTimestamps {
  signal_id: string;
  /** The computer the run is on. */
  device_id: string;
  kind: RunSignalKind;
  /** The approval's id for `allow` and `deny`, the command's id for `stop`. */
  target_id: string;
}
