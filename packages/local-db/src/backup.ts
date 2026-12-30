import { closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";

const BACKUP = /^pcc-\d{4}-\d{2}-\d{2}\.db$/;
const UNFINISHED = /^pcc-\d{4}-\d{2}-\d{2}\.db\.tmp(-journal|-wal|-shm)?$/;

const twoDigits = (value: number) => String(value).padStart(2, "0");

function backupName(day: Date): string {
  return `pcc-${day.getFullYear()}-${twoDigits(day.getMonth() + 1)}-${twoDigits(day.getDate())}.db`;
}

function removeUnfinished(folder: string): void {
  for (const name of readdirSync(folder)) if (UNFINISHED.test(name)) rmSync(join(folder, name));
}

export async function backUp(db: Database.Database, folder: string, keep: number): Promise<void> {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const target = join(folder, backupName(new Date()));
  if (!existsSync(target)) {
    const temporary = `${target}.tmp`;
    removeUnfinished(folder);
    closeSync(openSync(temporary, "wx", 0o600)); // SQLite would create it readable by others.
    try {
      await db.backup(temporary);
      renameSync(temporary, target);
    } catch (err) {
      removeUnfinished(folder);
      throw err;
    }
  }
  const newestFirst = readdirSync(folder)
    .filter((name) => BACKUP.test(name))
    .sort()
    .reverse();
  for (const name of newestFirst.slice(keep)) rmSync(join(folder, name));
}
