import type { Changes, ChangedFile, TextView, Worktree } from "@pcc/protocol";
import { readText, toView } from "./files";
import { git, gitSays, type Repo } from "./git";
import { baseOf, copyOf, ref } from "./worktrees";

const MAX_FILES = 500;
/** No external programs for showing differences: a project's settings can name one. */
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--find-renames"];
const KINDS: Record<string, ChangedFile["kind"]> = { A: "added", D: "deleted", R: "renamed" };

interface Place {
  repo: Repo;
  /** Commit to compare with. */
  from: string;
  /** The branch the work of an own copy goes to. */
  base: string | null;
}

/** Everything below works from the top of the repository, because that is what git's paths start from. */
async function place(folder: string, worktree: Worktree | null): Promise<Place> {
  if (worktree) {
    const repo = copyOf(worktree);
    const base = await baseOf(worktree);
    return { repo, from: (await git(repo, ["merge-base", ref(base), "HEAD"])).trim(), base };
  }
  if (!(await gitSays({ dir: folder }, ["rev-parse", "--is-inside-work-tree"]))) {
    throw new Error("This folder is not in a Git repository, so changes can't be shown.");
  }
  const repo = { dir: (await git({ dir: folder }, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "") };
  const hasCommit = await gitSays(repo, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return { repo, from: hasCommit ? "HEAD" : (await git(repo, ["hash-object", "-t", "tree", "/dev/null"])).trim(), base: null };
}

export async function listChanges(folder: string, worktree: Worktree | null): Promise<Changes> {
  const { repo, from, base } = await place(folder, worktree);
  const [raw, counts, untracked, status, branch, unresolved] = await Promise.all([
    git(repo, [...DIFF, "--raw", "-z", from, "--"]),
    git(repo, [...DIFF, "--numstat", "-z", from, "--"]),
    git(repo, ["ls-files", "--others", "--exclude-standard", "-z"]),
    git(repo, ["status", "--porcelain", "--untracked-files=all", "--no-renames", "-z"]),
    git(repo, ["branch", "--show-current"]),
    git(repo, ["diff", "--name-only", "--diff-filter=U", "-z"]),
  ]);
  const lines = readCounts(counts);
  const conflicts = new Set(split(unresolved));
  const files: ChangedFile[] = [
    ...readRaw(raw).map((file) => ({ ...file, ...(lines.get(file.path) ?? { added: null, removed: null }) })),
    ...split(untracked).map((path) => ({ path, old_path: null, kind: "untracked" as const, added: null, removed: null })),
  ]
    .map((file) => (conflicts.has(file.path) ? { ...file, kind: "conflict" as const } : file))
    .sort((a, b) => a.path.localeCompare(b.path));
  const count = async (range: string) => Number(await git(repo, ["rev-list", "--count", range]));
  return {
    branch: branch.trim() || null,
    uncommitted: split(status).length,
    base,
    ahead: base ? await count(`${ref(base)}..HEAD`) : null,
    behind: base ? await count(`HEAD..${ref(base)}`) : null,
    files: files.slice(0, MAX_FILES),
    total: files.length,
  };
}

export async function showDiff(folder: string, worktree: Worktree | null, path: string): Promise<TextView> {
  const { repo, from } = await place(folder, worktree);
  const file = readRaw(await git(repo, [...DIFF, "--raw", "-z", from, "--"])).find((candidate) => candidate.path === path);
  if (!file) {
    const untracked = await git(repo, ["ls-files", "--others", "--exclude-standard", "-z", "--", `:(top,literal)${path}`]);
    // Otherwise it no longer differs: it was undone or merged since the list was read.
    return split(untracked).includes(path) ? asAdded(await readText(repo.dir, path)) : { text: "", cut: false, binary: false };
  }
  const paths = [file.old_path, path].flatMap((name) => (name ? [`:(top,literal)${name}`] : []));
  const text = await git(repo, [...DIFF, from, "--", ...paths]);
  return { ...toView(Buffer.from(text)), binary: /^Binary files .* differ$/m.test(text) };
}

/** Git has nothing to compare an untracked file with. Read like any other file: it can be a link to elsewhere. */
function asAdded(view: TextView): TextView {
  if (view.binary || !view.text) return view;
  const lines = view.text.replace(/\n$/, "").split("\n");
  return { ...view, text: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}` };
}

const split = (text: string) => text.split("\0").filter(Boolean);

/** `:<mode> <mode> <hash> <hash> <letter>` NUL path NUL, and a second path after a rename. */
function readRaw(text: string): Pick<ChangedFile, "path" | "old_path" | "kind">[] {
  const parts = text.split("\0");
  const files: Pick<ChangedFile, "path" | "old_path" | "kind">[] = [];
  for (let i = 0; parts[i]?.startsWith(":"); ) {
    const letter = parts[i]!.split(" ")[4]![0]!;
    const isRename = letter === "R" || letter === "C";
    files.push({
      path: parts[i + (isRename ? 2 : 1)]!,
      old_path: isRename ? parts[i + 1]! : null,
      kind: KINDS[letter] ?? "changed",
    });
    i += isRename ? 3 : 2;
  }
  return files;
}

/** `<added> TAB <removed> TAB path` NUL. After a rename the path is empty and both paths follow. */
function readCounts(text: string): Map<string, { added: number | null; removed: number | null }> {
  const parts = text.split("\0");
  const counts = new Map<string, { added: number | null; removed: number | null }>();
  for (let i = 0; parts[i]; ) {
    const [added, removed, ...path] = parts[i]!.split("\t");
    const name = path.join("\t");
    const lines = (value: string | undefined) => (value === "-" ? null : Number(value)); // "-" for binary files.
    counts.set(name || parts[i + 2]!, { added: lines(added), removed: lines(removed) });
    i += name ? 1 : 3;
  }
  return counts;
}
