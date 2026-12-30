import { join } from "node:path";
import { config } from "./config";

/** What only the bridge needs. An agent could read or change the whole sheet with these. */
const SHEET_VARIABLES = [
  "ADMIN_SHEET_ID",
  "ADMIN_OAUTH_REFRESH_TOKEN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
];

/** The bridge's own files. Not all of the state folder, because the agents' working copies are in there too. */
const STATE_FILES = ["bridge.env", "pcc.db", "pcc.db-wal", "pcc.db-shm", "bridge.sock", "runtime.sock", "device-id"];
const STATE_FOLDERS = ["backups", "logs"];

export function agentEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of SHEET_VARIABLES) delete env[name];
  return env;
}

/**
 * Claude settings for an agent without full access. Commands run in Claude's sandbox, most without a question: they write
 * only in the agent's folder and reach no network. Checked against the real CLI, 2.1.358: `ask: ["Bash"]` does not
 * apply to those, but a command that has to leave the sandbox always asks, also when the owner's own settings allow
 * it, and so does every command on a computer where the sandbox can't start.
 */
export function agentSettings(): string {
  const files = [...STATE_FILES.map((name) => join(config.stateDir, name)), join(process.cwd(), ".env")];
  const folders = STATE_FOLDERS.map((name) => join(config.stateDir, name));
  const hidden = [...files, ...folders];
  // The sandbox covers commands only, so the Read tool needs its own rule. There, `//` starts an absolute path.
  const deny = [...files, ...folders.map((path) => `${path}/**`)].map((path) => `Read(/${path})`);
  if (!config.sandbox) return JSON.stringify({ permissions: { deny } });
  return JSON.stringify({
    permissions: { ask: ["Bash"], deny },
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: true,
      filesystem: { denyRead: hidden, denyWrite: hidden },
    },
  });
}
