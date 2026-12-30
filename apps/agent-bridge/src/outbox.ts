import { commandQueueTable } from "@pcc/db";
import type { LocalDb } from "@pcc/local-db";
import { sheetCall } from "./sheet-call";

/**
 * Writes the outcomes the sheet does not have yet. They stay in the local database until the sheet
 * accepts them, because an answer exists only here.
 */
export class Outbox {
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly db: LocalDb) {}

  /** One flush after another, so two runs that end together don't write the same row twice. */
  flush(): Promise<void> {
    const next = this.last.then(() => this.write());
    this.last = next.catch(() => {});
    return next;
  }

  private async write(): Promise<void> {
    for (const { command_id, status, result } of this.db.listOutcomes()) {
      const data = result === null ? { status } : { status, result };
      await sheetCall(["command_queue"], () => commandQueueTable().update({ where: { _id: command_id }, data }));
      this.db.deleteOutcome(command_id);
    }
  }
}
