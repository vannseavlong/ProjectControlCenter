import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { TOOL_SERVER } from "./sandbox";

/*
 * Actions that ask the owner in every mode, also with full access. Fixed rules, so no model can be talked out of them.
 * They read the text of a command, and a command can hide what it does, for example in a script. So this comes on top of the
 * sandbox and does not replace it.
 */

/** Where a command's name can start: also `/bin/rm`, `$(rm …)` and after `&&`. */
const RUN = String.raw`(?:^|[\s;&|(){}\x60!/])`;
const command = (names: string, rest = "") => new RegExp(`${RUN}(?:${names})(?=$|[\\s;&|)\\x60])${rest}`, "im");
/** For names that are also ordinary words: only where a command starts, or after a program that starts another. */
const first = (names: string) =>
  new RegExp(String.raw`(?:^|[;&|({\x60]|\b(?:npx|bunx|dlx|exec|env|xargs|nohup|time|command)\s)\s*(?:\w+=\S*\s+)*(?:\S*/)?(?:${names})(?=$|[\s;&|)\x60])`, "im");
/** Up to the end of this one command. */
const LATER = String.raw`[^;&|\n]*`;

const COMMANDS: [RegExp, string][] = [
  [command("sudo|doas"), "runs as administrator"],
  [first("su"), "runs as administrator"],
  [command("rm", String.raw`${LATER}\s(?:-[a-z]*r|--recursive)`), "deletes folders"],
  [command("rm", String.raw`${LATER}[*?]`), "deletes many files"],
  [command("find|fd", String.raw`${LATER}\s-(?:delete|exec(?:dir)?|ok|x)\b`), "runs something on many files"],
  [first("shred|srm|dd|mkfs\\S*|diskutil|truncate"), "can destroy data"],
  [command("git", String.raw`${LATER}\s(?:push|send-pack)\b`), "pushes code"],
  [command("git", String.raw`${LATER}\s(?:reset\b${LATER}--hard|clean|filter-branch|filter-repo|update-ref|symbolic-ref|reflog|gc|prune|rebase)\b`), "can lose work in Git"],
  [command("git", String.raw`${LATER}\s(?:checkout|restore)\b${LATER}\s(?:--|\.)(?=\s|$)`), "throws away changes"],
  [command("git", String.raw`${LATER}\s(?:branch|tag)\b${LATER}\s(?:-[a-z]*[df]|--delete|--force)\b`), "deletes or moves a branch or tag"],
  [command("git", String.raw`${LATER}\s(?:stash\s+(?:drop|clear)|worktree\s+remove)\b`), "can lose work in Git"],
  [command("git", String.raw`${LATER}\s(?:config|remote\s+(?:add|set-url|remove|rename)|credential\S*)(?=\s|$)`), "changes Git settings or reads logins"],
  [command("curl|wget|nc|ncat|netcat|telnet|ssh|scp|sftp|rsync|ftp|socat"), "connects to another computer"],
  [command("npm|pnpm|yarn|bun|cargo|gem|twine|poetry|uv", String.raw`${LATER}\s(?:publish|unpublish|deprecate|owner|token|login|adduser)\b`), "publishes a package or uses its login"],
  [first("vercel|netlify|wrangler|flyctl|fly|heroku|render|railway|firebase|supabase|aws|gcloud|az|doctl|kubectl|helm|terraform|tofu|pulumi|ansible\\S*|gh|glab|stripe"), "can change an online service"],
  [command("docker|podman", String.raw`${LATER}\s(?:push|login|run|exec|rm|rmi|prune|compose)\b`), "can change containers or reach outside"],
  [command("chmod|chown|chgrp|chflags|xattr|setfacl"), "changes permissions"],
  [first("launchctl|crontab|systemctl|service|at|defaults|csrutil|spctl|scutil|networksetup|pmset|tccutil|dscl"), "changes the computer's settings"],
  [first("security|ssh-add|ssh-keygen|gpg|op|pass|keyring"), "uses keys or passwords"],
  [first("osascript|open|pbpaste"), "controls other programs"],
  [first("kill|killall|pkill"), "ends programs"],
  [first("eval|source"), "runs text as a command"],
  [command("(?:ba|z|da|k|fi)?sh", String.raw`${LATER}\s-[a-z]*c\b`), "runs text as a command"],
  [/\|\s*(?:\S*\/)?(?:env\s+)?(?:(?:ba|z|da|k|fi)?sh|python[\d.]*|node|perl|ruby|php|osascript)(?=$|[\s;&|)])/im, "runs the output of another command"],
  [/(?:^|[;&|]\s*)\$\{?\w/m, "hides which command it runs"],
  [/\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from)\b/i, "deletes data in a database"],
  [/\b(?:migrate\s+(?:reset|deploy)|db\s+(?:push|drop|reset)|db:(?:push|drop|reset|sync))\b/i, "changes a database"],
  [/>>?\s*(?:~|\$\{?HOME)/, "writes outside the project"],
  [/\/dev\/(?:tcp|udp|r?disk|sd)/, "reaches a device or the network"],
];
/** Without a sandbox, a line of code can do anything a command can. */
const INLINE_CODE = command(String.raw`python[\d.]*|node|deno|bun|perl|ruby|php`, String.raw`${LATER}\s(?:-[a-z]*[ce]|--eval|--print|eval|-r)(?=\s|$)`);

/** Only things that are built again. */
const REBUILT = /^rm\s+-[rf]+(?:\s+(?:\.\/)?(?:node_modules|dist|build|out|coverage|\.next|\.turbo|\.cache)\/?)+$/;

/** Files with secrets. Examples without real values are fine. */
const SECRET_NAME = String.raw`(?:\.env(?!\.(?:example|sample|template)\b)(?:\.[\w.-]+)?|\.netrc|\.pgpass|\.npmrc|\.pypirc|\.git-credentials|credentials(?:\.json)?|service-account\S*\.json|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]+\.(?:pem|p12|pfx|keystore|jks))`;
const SECRET_FOLDER = String.raw`\.(?:ssh|aws|gnupg|kube|azure|tauri|pcc)`;
const SECRET_FILE = new RegExp(String.raw`(?:^|/)(?:${SECRET_NAME}$|${SECRET_FOLDER}(?:/|$))|\.key$`, "i");
const SECRET_IN_COMMAND = new RegExp(String.raw`(?:^|[\s/=:<>@(])(?:${SECRET_NAME}(?=$|[\s;&|)<>:])|${SECRET_FOLDER}(?:/|$|\s))`, "im");

/** Decides what runs later without the owner: hooks, CI, and the settings of agents and editors. */
const CONTROL_FILE = /(?:^|\/)(?:\.git|\.github|\.gitlab|\.circleci|\.husky|\.claude|\.codex|\.opencode|\.vscode|\.idea)\/|(?:^|\/)(?:\.git|\.mcp\.json|\.gitmodules|\.gitlab-ci\.yml|\.envrc|\.pre-commit-config\.yaml|lefthook\.ya?ml|CODEOWNERS)$/i;
const CONTROL_IN_COMMAND = /(?:>|\b(?:tee|cp|mv|ln|install|sed|rm|touch|mkdir)\b)[^;&|\n]*(?:^|[\s/'"])(?:\.git|\.github|\.husky|\.claude|\.codex|\.vscode)\//im;

export interface GatePlace {
  cwd: string;
  /** Its commands are in the sandbox unless they say otherwise. */
  sandboxed: boolean;
  /** Where the vendor's program keeps the account. */
  accountFolder: string | null;
}

/** Why the owner has to be asked about this, in a few words. Null: the mode decides. */
export function criticalReason(tool: string, input: Record<string, unknown>, place: GatePlace): string | null {
  if (tool === "Bash" || tool === "Monitor") return typeof input.command === "string" ? inCommand(input.command, place) : "can't be read";
  const path = [input.file_path, input.notebook_path, input.path].find((value) => typeof value === "string");
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool)) {
    return path === undefined ? "can't be read" : inEdit(path, place);
  }
  if (path !== undefined && SECRET_FILE.test(realPath(resolve(place.cwd, path)))) return "reads secrets";
  // What another program offers can send or delete anything. With full access the owner decided about those already.
  if (tool.startsWith("mcp__") && !tool.startsWith(`mcp__${TOOL_SERVER}__`) && place.sandboxed) return "uses another program";
  // An address can carry data out.
  if (tool === "WebFetch" && place.sandboxed) return "opens a web address";
  return null;
}

function inCommand(text: string, { sandboxed }: GatePlace): string | null {
  const joined = text.replace(/\\\r?\n/g, " ").trim();
  if (REBUILT.test(joined)) return null;
  // `r\m` and `"rm"` are rm too.
  for (const version of [joined, joined.replace(/['"\\]/g, "")]) {
    for (const [pattern, reason] of COMMANDS) if (pattern.test(version)) return reason;
    if (SECRET_IN_COMMAND.test(version)) return "uses a file with secrets";
    if (CONTROL_IN_COMMAND.test(version)) return "changes what runs automatically";
    if (!sandboxed && INLINE_CODE.test(version)) return "runs code that can do anything";
  }
  return null;
}

function inEdit(path: string, { cwd, accountFolder }: GatePlace): string | null {
  const real = realPath(resolve(cwd, path));
  if (SECRET_FILE.test(real)) return "changes a file with secrets";
  const inside = within(realPath(cwd), real);
  if (inside !== null) return CONTROL_FILE.test(inside) ? "changes what runs automatically" : null;
  // Claude's own notes and temporary files.
  const notes = within(realPath(join(accountFolder ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects")), real);
  if (notes !== null && /^[^/]+\/memory\//.test(notes)) return null;
  if (/^(?:\/private)?\/tmp\/claude-[^/]+\//.test(real)) return null;
  return "changes a file outside the project";
}

/** The path inside `folder`, or null. */
function within(folder: string, path: string): string | null {
  const inside = relative(folder, path);
  return inside && inside !== ".." && !inside.startsWith("../") && !isAbsolute(inside) ? inside : null;
}

/** Follows links, also when the file itself does not exist yet: a link can lead out of the project. */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}
