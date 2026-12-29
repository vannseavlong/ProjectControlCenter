import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { release } from "node:os";
import { join } from "node:path";

/** This computer's id: created on the first run and kept in the user's home, never in the repo. */
export function loadDeviceId(stateDir: string): string {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const file = join(stateDir, "device-id");
  try {
    const stored = readFileSync(file, "utf8").trim();
    if (stored) return stored;
  } catch (err) {
    // Any other error must stop the start: a new id would orphan every agent on this computer.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const id = randomUUID();
  writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

/** WSL reports "linux", but the owner thinks of it as the Windows laptop. */
export function devicePlatform(): string {
  return process.platform === "linux" && /microsoft/i.test(release()) ? "wsl" : process.platform;
}

const listen = (path: string) =>
  new Promise<Server>((resolve, reject) => {
    const server = createServer((socket) => socket.end());
    server.once("error", reject);
    server.listen(path, () => resolve(server));
  });

const answers = (path: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/**
 * Makes sure only one bridge runs per computer. A listening socket instead of a pid file, because
 * the system drops it when the process dies, however it dies. Returns null if another bridge has it.
 */
export async function acquireDeviceLock(stateDir: string, deviceId: string): Promise<Server | null> {
  const path = process.platform === "win32" ? `\\\\.\\pipe\\pcc-bridge-${deviceId}` : join(stateDir, "bridge.sock");
  try {
    return await listen(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    if (await answers(path)) return null;
    unlinkSync(path); // Left behind by a bridge that was killed.
    const server = await listen(path);
    const own = statSync(path).ino;
    // Another bridge starting at this moment may have removed our socket the same way. The last one
    // keeps the lock. Not closed here, because closing would delete the other one's file.
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (statSync(path, { throwIfNoEntry: false })?.ino === own) return server;
    server.unref();
    return null;
  }
}
