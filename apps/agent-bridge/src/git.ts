import { execFile } from "node:child_process";

const READ_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Where a git command works. */
export interface Repo {
  dir: string;
  /**
   * Set for an agent's own copy. The `.git` file in the copy is within the agent's reach, so where it points
   * is not trusted.
   */
  gitDir?: string;
}

/**
 * Runs git and returns its output. Agents can edit the files here, so nothing from the folder may be executed:
 * no hooks (they can be ordinary files of the project, as with husky), no file monitor, and no folder that only
 * looks like a repository, whose settings the agent could have written. The owner's settings must not hide new files.
 */
export function git(repo: Repo, args: string[], timeout = READ_TIMEOUT_MS): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) if (!name.startsWith("GIT_")) env[name] = value;
  Object.assign(env, { LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" });
  if (repo.gitDir) Object.assign(env, { GIT_DIR: repo.gitDir, GIT_WORK_TREE: repo.dir });
  const settings = [
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "safe.bareRepository=explicit",
    "status.showUntrackedFiles=normal",
    "color.ui=false",
  ];
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...settings.flatMap((setting) => ["-c", setting]), ...args],
      { cwd: repo.dir, env, timeout, maxBuffer: MAX_OUTPUT_BYTES },
      (err, stdout, stderr) => {
        if (!err) resolve(stdout);
        else reject(new Error(stderr.trim() || stdout.trim() || err.message));
      },
    );
  });
}

/** For commands that change files. Never cut short: a merge that is killed stays half done. */
export const gitChange = (repo: Repo, args: string[]): Promise<string> => git(repo, args, 0);

/** Whether a git command that answers with its exit code says yes. */
export const gitSays = (repo: Repo, args: string[]): Promise<boolean> =>
  git(repo, args).then(
    () => true,
    () => false,
  );
