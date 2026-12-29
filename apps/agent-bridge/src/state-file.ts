import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config";

/** A small JSON file in this computer's state folder. */
export function stateFile<T>(name: string, empty: T) {
  const path = () => join(config.stateDir, name);
  return {
    read(): T {
      try {
        return JSON.parse(readFileSync(path(), "utf8")) as T;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return empty;
        throw new Error(`${path()} can't be read: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    write(value: T): void {
      mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
      const temporary = `${path()}.tmp`;
      writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
      renameSync(temporary, path()); // Atomic, so a crash can't leave half a file.
    },
  };
}
