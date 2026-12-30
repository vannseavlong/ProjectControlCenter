import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderId } from "@pcc/protocol";
import { config } from "./config";

/** Name under which an agent sees the tools of this program. */
export const TOOL_SERVER = "pcc";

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

/** Logins in variables. An agent gets those of its own vendor only, and none when its account has a folder. */
const LOGIN_VARIABLES: Record<ProviderId, string[]> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  codex: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
};
export const FOLDER_VARIABLE: Record<ProviderId, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" };

/** For the vendor's program, signed in with the account in `folder`. */
export function providerEnv(provider: ProviderId, folder: string | null): NodeJS.ProcessEnv {
  const env = agentEnv();
  for (const [vendor, names] of Object.entries(LOGIN_VARIABLES)) {
    if (vendor !== provider || folder !== null) for (const name of names) delete env[name];
  }
  if (folder !== null) env[FOLDER_VARIABLE[provider]] = folder;
  return env;
}

export const accountsFolder = () => join(config.stateDir, "accounts");

/** Files with a login in them. Not on macOS for Claude, which uses the keychain there. */
function loginFiles(): string[] {
  const root = accountsFolder();
  const folders = existsSync(root) ? readdirSync(root).map((name) => join(root, name)) : [];
  const usual = [process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), process.env.CODEX_HOME ?? join(homedir(), ".codex")];
  return [...usual, ...folders].flatMap((folder) => [join(folder, ".credentials.json"), join(folder, "auth.json")]);
}

/** What no agent may read: the bridge's own files and every login. */
export function secretPaths(): { files: string[]; folders: string[] } {
  return {
    files: [...STATE_FILES.map((name) => join(config.stateDir, name)), join(process.cwd(), ".env"), ...loginFiles()],
    folders: STATE_FOLDERS.map((name) => join(config.stateDir, name)),
  };
}

/**
 * Claude settings for an agent without full access. Commands run in Claude's sandbox, most without a question: they write
 * only in the agent's folder and reach no network. Checked against the real CLI, 2.1.358: `ask: ["Bash"]` does not
 * apply to those, but a command that has to leave the sandbox always asks, also when the owner's own settings allow
 * it, and so does every command on a computer where the sandbox can't start.
 */
export function agentSettings(options: { cwd: string; readOnly: boolean; protect?: string[]; hasTools: boolean }): string {
  const { cwd, readOnly, protect, hasTools } = options;
  const { files, folders } = secretPaths();
  const hidden = [...files, ...folders];
  // The sandbox covers commands only, so the Read tool needs its own rule. There, `//` starts an absolute path.
  const deny = [...files, ...folders.map((path) => `${path}/**`)].map((path) => `Read(/${path})`);
  const allow = hasTools ? [`mcp__${TOOL_SERVER}__*`] : [];
  // Work for a goal is in the sandbox in any case: another agent wrote its instructions.
  if (!config.sandbox && !readOnly && !protect) return JSON.stringify({ permissions: { allow, deny } });
  return JSON.stringify({
    permissions: { allow, ask: ["Bash"], deny },
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: !readOnly,
      filesystem: { denyRead: hidden, denyWrite: [...hidden, ...(readOnly ? [cwd] : []), ...(protect ?? [])] },
    },
  });
}
