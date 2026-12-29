import { commandQueueTable } from "@pcc/db";
import type { Command } from "@pcc/types";
import { logger } from "./logger";
import { sheetCall } from "./sheet-call";
import { stateFile } from "./state-file";

type Outcome = Pick<Command, "status" | "result">;

/** Outcomes the sheet doesn't have yet, by command id. On disk, because an answer exists only here. */
const outbox = stateFile<Record<string, Outcome>>("outbox.json", {});

/** Writes everything that is waiting. Throws when the sheet refuses, and keeps the rest for later. */
export async function flushOutbox(): Promise<void> {
  for (const [commandId, data] of Object.entries(outbox.read())) {
    await sheetCall(["command_queue"], () => commandQueueTable().update({ where: { _id: commandId }, data }));
    const { [commandId]: _saved, ...rest } = outbox.read();
    void _saved;
    outbox.write(rest);
  }
}

/** Records how a command ended. If the sheet can't be reached, the poll loop writes it later. */
export async function settle(commandId: string, outcome: Outcome): Promise<void> {
  outbox.write({ ...outbox.read(), [commandId]: outcome });
  try {
    await flushOutbox();
  } catch (err) {
    logger.warn("could not save a result yet, it is kept on this computer", {
      command_id: commandId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
