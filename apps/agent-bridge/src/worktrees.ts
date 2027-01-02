import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Worktree } from "@pcc/protocol";
import { git, gitChange, gitSays, type Repo } from "./git";

export const copyOf = (worktree: Worktree): Repo => ({ dir: worktree.path, gitDir: worktree.git_dir });

/** Makes a copy of `folder` below `root`, on a new branch from the last commit. `kind` starts the branch's name. */
/** The branch that work on this folder goes back to. Throws, in words for the owner, when no copy can be made of it. */
export async function checkSource(folder: string): Promise<string> {
  const source: Repo = { dir: folder };
  if (!existsSync(folder)) throw new Error(`${folder} does not exist.`);
  if (!(await gitSays(source, ["rev-parse", "--is-inside-work-tree"]))) {
    throw new Error(`${folder} is not in a Git repository, so there is nothing to make a copy of.`);
  }
  if (!(await gitSays(source, ["rev-parse", "--verify", "--quiet", "HEAD"]))) {
    throw new Error("The repository has no commit yet.");
  }
  const base = (await git(source, ["branch", "--show-current"])).trim();
  if (!base) throw new Error("No branch is checked out in the project folder, so the work could not go back to one.");
  return base;
}

export async function createWorktree(
  agent: { id: string; name: string; folder: string },
  root: string,
  kind = "agent",
): Promise<Worktree> {
  const source: Repo = { dir: agent.folder };
  const base = await checkSource(agent.folder);
  const top = withoutNewline(await git(source, ["rev-parse", "--show-toplevel"]));
  const project = `${basename(top)}-${createHash("sha256").update(top).digest("hex").slice(0, 8)}`;
  const { branch, path } = await freeName(source, kind, slug(agent.name, kind), join(root, project));
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  await gitChange(source, ["worktree", "add", "--quiet", "-b", branch, path, "HEAD"]);

  const cwd = join(path, relative(top, realpathSync.native(agent.folder)));
  if (!existsSync(cwd)) {
    await gitChange(source, ["worktree", "remove", path]);
    await git(source, ["branch", "-D", branch]);
    throw new Error(`${agent.folder} is not in the last commit, so a copy would not have it. Commit it first.`);
  }
  return {
    agent_id: agent.id,
    source: agent.folder,
    path,
    cwd,
    git_dir: withoutNewline(await git({ dir: path }, ["rev-parse", "--absolute-git-dir"])),
    branch,
    base,
    created_at: new Date().toISOString(),
  };
}

/** The branch the copy's work goes to: the one it was made from, or the project folder's if that one is gone. */
export async function baseOf({ source, base }: Worktree): Promise<string> {
  const target: Repo = { dir: source };
  if (await gitSays(target, ["show-ref", "--verify", "--quiet", ref(base)])) return base;
  const current = (await git(target, ["branch", "--show-current"])).trim();
  if (current) return current;
  throw new Error(`The branch "${base}" no longer exists. Switch the project folder to the branch that should get this work.`);
}

/** Top of the repository that `folder` is in, or null. */
export const topOf = (folder: string): Promise<string | null> =>
  existsSync(folder) ? git({ dir: folder }, ["rev-parse", "--show-toplevel"]).then(withoutNewline, () => null) : Promise.resolve(null);

/** Top folder of the project's repository. A merge changes files in all of it. */
export function repositoryOf({ source, path, cwd }: Worktree): string {
  return resolve(existsSync(source) ? realpathSync.native(source) : source, relative(cwd, path));
}

/** Removes the copy. Returns the branches with commits that the project folder does not have. */
export async function removeWorktree(worktree: Worktree): Promise<string[]> {
  const { source, path, git_dir, branch } = worktree;
  const target: Repo = { dir: source };
  if (!existsSync(source)) {
    if (existsSync(path)) throw new Error(`${source} does not exist, so Git can't remove the copy.`);
    return [branch];
  }
  if (existsSync(path) && (await isDirty(worktree))) {
    throw new Error("The copy has changes that are not committed. Commit them, or undo them in the terminal, first.");
  }
  let current = branch;
  if (existsSync(git_dir)) {
    const head: Repo = { dir: source, gitDir: git_dir }; // Also works after the copy was deleted by hand.
    current = (await git(head, ["branch", "--show-current"])).trim();
    if (!current && !(await git(head, ["for-each-ref", "--count=1", "--contains", "HEAD"])).trim()) {
      throw new Error("The copy has commits that are on no branch and would be lost. Make a branch for them in the terminal first.");
    }
    await gitChange(target, ["worktree", "remove", path]);
  }
  const kept: string[] = [];
  for (const name of new Set([branch, current].filter(Boolean))) {
    if (!(await gitSays(target, ["show-ref", "--verify", "--quiet", ref(name)]))) continue;
    const merged = await gitSays(target, ["merge-base", "--is-ancestor", ref(name), "HEAD"]);
    // Only the branch made for the copy is deleted. Git refuses when it is checked out elsewhere.
    if (!merged || (name === branch && !(await gitSays(target, ["branch", "-D", name])))) kept.push(name);
  }
  return kept;
}

export async function commitAll(worktree: Worktree, message: string): Promise<void> {
  const copy = copyOf(worktree);
  if (!(await isDirty(worktree))) throw new Error("There is nothing to commit.");
  await onItsBranch(worktree);
  const conflicts = await unresolved(copy);
  if (conflicts) throw new Error(`These files still have conflicts. Ask the agent to solve them first:\n${conflicts}`);
  // Git lists a repository inside this one as a folder, and would record a link to it without its files.
  const nested = paths(await git(copy, ["ls-files", "--others", "--exclude-standard", "-z"])).filter((path) => path.endsWith("/"));
  if (nested.length > 0) {
    throw new Error(`These folders are Git repositories of their own, so their files would be left out. Remove their .git first:\n${nested.join("\n")}`);
  }
  await gitChange(copy, ["add", "--all"]);
  await gitChange(copy, ["commit", "--quiet", "-m", message]);
}

/**
 * Merges the copy's branch into `base`, in the project folder. Leaves everything as it was when that fails.
 * `base` is what the owner agreed to.
 */
export async function mergeBack(worktree: Worktree, base: string): Promise<void> {
  const { source, branch } = worktree;
  const target: Repo = { dir: repositoryOf(worktree) };
  if (!existsSync(source)) throw new Error(`${source} does not exist.`);
  if (await isDirty(worktree)) throw new Error("The copy has changes that are not committed. Commit them first.");
  await onItsBranch(worktree);
  if (base !== (await baseOf(worktree))) throw new Error("The branch to merge into has changed. Look at it again first.");
  const current = (await git(target, ["branch", "--show-current"])).trim();
  if (current !== base) throw new Error(`The project folder is on "${current || "no branch"}". Switch it to "${base}" first.`);
  for (const head of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    if (await gitSays(target, ["rev-parse", "--verify", "--quiet", head])) {
      throw new Error("The project folder is in the middle of another merge, cherry-pick or revert. Finish or abort it first.");
    }
  }
  if ((await git(target, ["status", "--porcelain", "--untracked-files=no"])).trim()) {
    throw new Error("The project folder has changes that are not committed. Commit or put them aside first.");
  }
  if (await gitSays(target, ["merge-base", "--is-ancestor", ref(branch), "HEAD"])) throw new Error("There is nothing to merge.");
  const endangered = await filesAtRisk(target, ref(branch));
  if (endangered.length > 0) {
    throw new Error(
      `The merge would overwrite files in the project folder that Git does not keep. Move them away, or ask the agent ` +
        `to take them out of its branch:\n${endangered.join("\n")}`,
    );
  }
  try {
    await gitChange(target, ["merge", "--no-ff", "--quiet", "-m", `Merge ${branch}`, ref(branch)]);
  } catch (err) {
    const conflicts = await unresolved(target);
    if (await gitSays(target, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])) await gitChange(target, ["merge", "--abort"]);
    if (!conflicts) throw err;
    throw new Error(
      `Both sides changed the same lines, so nothing was merged. Ask the agent to merge "${base}" into its branch ` +
        `and solve this:\n${conflicts}`,
    );
  }
}

/** Git merges over ignored files, and over files it was told to assume unchanged, without a word. */
async function filesAtRisk(target: Repo, branch: string): Promise<string[]> {
  const [touched, added, tracked] = await Promise.all([
    git(target, ["diff", "--name-only", "--no-renames", "-z", "HEAD", branch, "--"]),
    git(target, ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", "HEAD", branch, "--"]),
    git(target, ["ls-files", "-v", "-z"]),
  ]);
  const entries = paths(tracked).map((entry) => ({ tag: entry[0]!, path: entry.slice(2) }));
  const ignoresCase = process.platform === "darwin" || process.platform === "win32";
  const key = (path: string) => (ignoresCase ? path.normalize("NFC").toLowerCase() : path);
  const known = new Set(entries.map(({ path }) => key(path)));
  const atRisk = new Set<string>();
  for (const path of paths(added)) {
    // Also a file where the branch has a folder.
    const parts = path.split("/");
    for (let n = 1; n <= parts.length; n++) {
      const part = parts.slice(0, n).join("/");
      const found = lstatSync(join(target.dir, part), { throwIfNoEntry: false });
      if (!found) break;
      if (n < parts.length && found.isDirectory()) continue;
      if (!known.has(key(part))) atRisk.add(part);
      break;
    }
  }
  const changes = new Set(paths(touched));
  for (const { tag, path } of entries) {
    const unwatched = tag === "S" || tag !== tag.toUpperCase();
    if (unwatched && changes.has(path) && existsSync(join(target.dir, path))) atRisk.add(path);
  }
  return [...atRisk];
}

/** The agent may have switched branches in its copy. What was reviewed is on this one. */
async function onItsBranch(worktree: Worktree): Promise<void> {
  const current = (await git(copyOf(worktree), ["branch", "--show-current"])).trim();
  const { branch } = worktree;
  if (current !== branch) throw new Error(`The copy is on "${current || "no branch"}" and not on "${branch}". Switch it back first.`);
}

/** The commit a copy's branch is on. */
export const tipOf = async ({ source, branch }: Worktree): Promise<string> =>
  (await git({ dir: source }, ["rev-parse", "--verify", `${ref(branch)}^{commit}`])).trim();

/** The commits that a commit was made from. */
export const parentsOf = async ({ source }: Worktree, commit: string): Promise<string[]> =>
  (await git({ dir: source }, ["show", "--no-patch", "--format=%P", commit])).trim().split(" ").filter(Boolean);

/** Git's folder that all copies of the project share. */
export const sharedGitDir = ({ git_dir }: Worktree): string => dirname(dirname(git_dir));

/** Whether something is not committed. */
export async function isDirty(worktree: Worktree): Promise<boolean> {
  return (await git(copyOf(worktree), ["status", "--porcelain"])).trim() !== "";
}

const unresolved = async (repo: Repo) => (await git(repo, ["diff", "--name-only", "--diff-filter=U"])).trim();

/** A tag can have the same name as a branch, and Git would take the tag. */
export const ref = (branch: string) => `refs/heads/${branch}`;

const paths = (text: string) => text.split("\0").filter(Boolean);

async function freeName(source: Repo, kind: string, name: string, folder: string): Promise<{ branch: string; path: string }> {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    const branch = `${kind}/${candidate}`;
    const path = join(folder, candidate);
    const taken = existsSync(path) || (await gitSays(source, ["show-ref", "--verify", "--quiet", ref(branch)]));
    if (!taken) return { branch, path };
  }
}

/** For a branch and a folder. Names without Latin letters become `fallback`. */
function slug(name: string, fallback: string): string {
  const plain = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return plain.replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || fallback;
}

const withoutNewline = (text: string) => text.replace(/\r?\n$/, "");
