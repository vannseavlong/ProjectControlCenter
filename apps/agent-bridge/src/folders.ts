import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

/** The folder's one true path: symlinks followed and, on macOS, the letter case as stored on disk. */
function realFolder(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path); // Does not exist. The run will fail and say so.
  }
}

/** Whether work in one folder can touch files of the other. */
export function foldersOverlap(a: string, b: string): boolean {
  if (!a || !b) return false; // A row edited by hand. It is refused before it starts.
  const [first, second] = [realFolder(a), realFolder(b)];
  const inside = (child: string, parent: string) =>
    child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
  return inside(first, second) || inside(second, first);
}
