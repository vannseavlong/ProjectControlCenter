import { open, readdir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { FileEntry, TextView } from "@pcc/protocol";

const MAX_TEXT_BYTES = 512 * 1024;
const MAX_ENTRIES = 2_000;

/** The real path of `path` in `root`. Throws when it leads outside, also through a link. */
async function inside(root: string, path: string): Promise<string> {
  const [realRoot, real] = await Promise.all([realpath(root), realpath(join(root, path))]);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error("This leads out of the agent's folder.");
  return real;
}

/** Folders first, then by name. Git's own folder is left out. */
export async function listFolder(root: string, path: string): Promise<FileEntry[]> {
  const entries = await readdir(await inside(root, path), { withFileTypes: true });
  return entries
    .filter(({ name }) => name !== ".git")
    .map((entry): FileEntry => ({ name: entry.name, kind: entry.isDirectory() ? "folder" : entry.isFile() ? "file" : "other" }))
    .sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name))
    .slice(0, MAX_ENTRIES);
}

export async function readText(root: string, path: string): Promise<TextView> {
  const real = await inside(root, path);
  // Opening a pipe or a device could wait forever.
  if (!(await stat(real)).isFile()) throw new Error("This is not a file that can be shown.");
  const file = await open(real, "r");
  try {
    const buffer = Buffer.alloc(MAX_TEXT_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return toView(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export function toView(bytes: Buffer): TextView {
  if (bytes.subarray(0, 8_000).includes(0)) return { text: "", cut: false, binary: true };
  const cut = bytes.length > MAX_TEXT_BYTES;
  // Up to the last whole line, so no character is cut in two.
  const end = cut ? bytes.lastIndexOf(0x0a, MAX_TEXT_BYTES) + 1 || MAX_TEXT_BYTES : bytes.length;
  return { text: bytes.subarray(0, end).toString("utf8"), cut, binary: false };
}
