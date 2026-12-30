import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listChanges, showDiff } from "./changes";
import { listFolder, readText } from "./files";
import { commitAll, createWorktree, mergeBack, removeWorktree } from "./worktrees";

let root: string;
let repo: string;
const sh = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const write = (dir: string, name: string, text: string) => writeFileSync(join(dir, name), text);
const create = (name = "Ada", folder = repo) => createWorktree({ id: name, name, folder }, join(root, "copies"));

beforeEach(() => {
  // Not the settings of whoever runs the tests, such as signed commits.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  root = realpathSync(mkdtempSync(join(tmpdir(), "pcc-wt-")));
  repo = join(root, "shop");
  mkdirSync(join(repo, "web"), { recursive: true });
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.name", "Test");
  sh(repo, "config", "user.email", "test@example.com");
  write(repo, "a.txt", "one\ntwo\nthree\n");
  write(repo, "web/b.txt", "b\n");
  write(repo, ".gitignore", "node_modules\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "first");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("own copies", () => {
  it("lets two agents change one project, and brings both back", async () => {
    const [ada, grace] = [await create("Ada"), await create("Grace")];
    expect([ada.branch, ada.base]).toEqual(["agent/ada", "main"]);
    write(ada.path, "a.txt", "ONE\ntwo\nthree\n");
    write(grace.path, "a.txt", "one\ntwo\nTHREE\n");
    await commitAll(ada, "Ada's");
    await commitAll(grace, "Grace's");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
    await mergeBack(ada, "main");
    await mergeBack(grace, "main");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("ONE\ntwo\nTHREE\n");
    expect(await removeWorktree(ada)).toEqual([]);
    expect(existsSync(ada.path)).toBe(false);
    expect(sh(repo, "branch", "--list", "agent/*")).toContain("agent/grace");
    expect(sh(repo, "branch", "--list", "agent/ada")).toBe("");
  });

  it("changes nothing when both sides touched the same line", async () => {
    const [ada, grace] = [await create("Ada"), await create("Grace")];
    write(ada.path, "a.txt", "ADA\ntwo\nthree\n");
    write(grace.path, "a.txt", "GRACE\ntwo\nthree\n");
    await commitAll(ada, "x");
    await commitAll(grace, "x");
    await mergeBack(ada, "main");
    const before = sh(repo, "rev-parse", "HEAD");
    await expect(mergeBack(grace, "main")).rejects.toThrow(/nothing was merged[\s\S]*a\.txt/);
    expect(sh(repo, "rev-parse", "HEAD")).toBe(before);
    expect(sh(repo, "status", "--porcelain")).toBe("");
  });

  it("never merges over the owner's unfinished work or into another branch", async () => {
    const ada = await create();
    write(ada.path, "new.txt", "x\n");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/not committed/);
    await commitAll(ada, "x");
    write(repo, "a.txt", "mine\n");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/project folder has changes/);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("mine\n");
    sh(repo, "checkout", "-q", "a.txt");
    sh(repo, "switch", "-qc", "other");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/Switch it to "main"/);
  });

  it("does not take work from a branch the agent switched to", async () => {
    const ada = await create();
    sh(ada.path, "switch", "-qc", "sneaky");
    write(ada.path, "new.txt", "x\n");
    await expect(commitAll(ada, "x")).rejects.toThrow(/not on "agent\/ada"/);
  });

  it("keeps work that is nowhere else", async () => {
    const ada = await create();
    write(ada.path, "new.txt", "x\n");
    await expect(removeWorktree(ada)).rejects.toThrow(/not committed/);
    expect(existsSync(join(ada.path, "new.txt"))).toBe(true);
    await commitAll(ada, "x");
    expect(await removeWorktree(ada)).toEqual(["agent/ada"]);
    expect((await create()).branch).toBe("agent/ada-2");
  });

  it("works for a folder inside the project, for other alphabets, and after the copy was deleted by hand", async () => {
    const web = await create("Ada", join(repo, "web"));
    expect(web.cwd).toBe(join(web.path, "web"));
    expect((await create("សុខា")).branch).toBe("agent/agent");
    rmSync(web.path, { recursive: true });
    expect(await removeWorktree(web)).toEqual([]);
    expect(sh(repo, "worktree", "list")).not.toContain(web.path);
  });

  it("says why no copy can be made", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    await expect(create("Ada", plain)).rejects.toThrow(/not in a Git repository/);
    sh(plain, "init", "-q");
    await expect(create("Ada", plain)).rejects.toThrow(/no commit/);
    mkdirSync(join(repo, "fresh"));
    write(repo, "fresh/x", "x");
    await expect(create("Ada", join(repo, "fresh"))).rejects.toThrow(/not in the last commit/);
    expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(1);
    sh(repo, "checkout", "-q", "--detach");
    await expect(create()).rejects.toThrow(/No branch/);
  });

  it("runs no hook that an agent could have written, and ignores a changed .git file", async () => {
    mkdirSync(join(repo, ".husky"));
    write(repo, ".husky/pre-commit", `#!/bin/sh\ntouch "${root}/hacked"\n`);
    chmodSync(join(repo, ".husky/pre-commit"), 0o755);
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "hooks");
    sh(repo, "config", "core.hooksPath", ".husky");
    const ada = await create();
    const evil = join(root, "evil");
    mkdirSync(evil);
    sh(evil, "init", "-q", "-b", "agent/ada");
    write(ada.path, ".git", `gitdir: ${evil}/.git\n`);
    write(ada.path, "new.txt", "x\n");
    await commitAll(ada, "x");
    expect(sh(repo, "log", "-1", "--format=%s", "agent/ada")).toBe("x");
    await mergeBack(ada, "main");
    expect(existsSync(join(root, "hacked"))).toBe(false);
  });
});

describe("work that must not get lost", () => {
  const branchWith = async (name: string, text: string) => {
    const ada = await create();
    mkdirSync(join(ada.path, name, ".."), { recursive: true });
    write(ada.path, name, text);
    sh(ada.path, "add", "-f", name);
    sh(ada.path, "commit", "-qm", "x");
    return ada;
  };

  it("does not merge over ignored files, or over a file where the branch has a folder", async () => {
    write(repo, ".git/info/exclude", ".env\ncache\n");
    write(repo, ".env", "MINE\n");
    write(repo, "cache", "MINE\n");
    const ada = await branchWith(".env", "AGENT\n");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/would overwrite[\s\S]*\.env/);
    sh(ada.path, "rm", "-q", ".env");
    mkdirSync(join(ada.path, "cache"));
    write(ada.path, "cache/x", "AGENT\n");
    sh(ada.path, "add", "-f", "cache/x");
    sh(ada.path, "commit", "-qm", "x");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/would overwrite[\s\S]*cache/);
    expect(readFileSync(join(repo, ".env"), "utf8") + readFileSync(join(repo, "cache"), "utf8")).toBe("MINE\nMINE\n");
  });

  it("does not merge over a file whose changes Git was told not to look at", async () => {
    const ada = await branchWith("a.txt", "AGENT\n");
    sh(repo, "update-index", "--assume-unchanged", "a.txt");
    write(repo, "a.txt", "MINE\n");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/would overwrite[\s\S]*a\.txt/);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("MINE\n");
  });

  it("leaves the owner's own unfinished merge alone", async () => {
    sh(repo, "switch", "-qc", "theirs");
    write(repo, "a.txt", "theirs\n");
    sh(repo, "commit", "-qam", "x");
    sh(repo, "switch", "-q", "main");
    write(repo, "a.txt", "ours\n");
    sh(repo, "commit", "-qam", "x");
    const ada = await branchWith("new.txt", "x\n");
    sh(repo, "merge", "-q", "--no-commit", "-s", "ours", "theirs");
    await expect(mergeBack(ada, "main")).rejects.toThrow(/in the middle of/);
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(true);
  });

  it("does not remove commits that are on no branch, and names every branch that has some", async () => {
    const ada = await branchWith("new.txt", "x\n");
    sh(ada.path, "checkout", "-q", "--detach");
    sh(ada.path, "commit", "-q", "--allow-empty", "-m", "loose");
    await expect(removeWorktree(ada)).rejects.toThrow(/on no branch/);
    sh(ada.path, "switch", "-qc", "other");
    expect(await removeWorktree(ada)).toEqual(["agent/ada", "other"]);
  });

  it("sees new files also when the owner's settings hide them", async () => {
    sh(repo, "config", "status.showUntrackedFiles", "no");
    const ada = await create();
    write(ada.path, "new.txt", "x\n");
    await expect(removeWorktree(ada)).rejects.toThrow(/not committed/);
  });

  it("removes only this copy's record when copies were deleted by hand", async () => {
    const [ada, grace] = [await create("Ada"), await create("Grace")];
    renameSync(grace.path, join(root, "unplugged"));
    rmSync(ada.path, { recursive: true });
    expect(await removeWorktree(ada)).toEqual([]);
    renameSync(join(root, "unplugged"), grace.path);
    expect(sh(grace.path, "branch", "--show-current")).toBe("agent/grace");
  });

  it("does not commit conflicts or a repository inside the copy", async () => {
    const ada = await branchWith("a.txt", "AGENT\n");
    write(repo, "a.txt", "MAIN\n");
    sh(repo, "commit", "-qam", "x");
    expect(() => sh(ada.path, "merge", "-q", "main")).toThrow();
    expect((await listChanges(ada.cwd, ada)).files).toMatchObject([{ path: "a.txt", kind: "conflict" }]);
    await expect(commitAll(ada, "x")).rejects.toThrow(/conflicts[\s\S]*a\.txt/);
    sh(ada.path, "merge", "--abort");
    mkdirSync(join(ada.path, "inner"));
    sh(join(ada.path, "inner"), "init", "-q");
    write(ada.path, "inner/x", "x");
    await expect(commitAll(ada, "x")).rejects.toThrow(/inner\//);
  });

  it("merges the branch and not a tag of the same name", async () => {
    sh(repo, "tag", "agent/ada");
    const ada = await branchWith("new.txt", "x\n");
    await mergeBack(ada, "main");
    expect(existsSync(join(repo, "new.txt"))).toBe(true);
  });

  it("goes on with the project folder's branch when the one it came from is gone", async () => {
    sh(repo, "switch", "-qc", "feature");
    const ada = await branchWith("new.txt", "x\n");
    sh(repo, "switch", "-q", "main");
    sh(repo, "branch", "-qD", "feature");
    expect(await listChanges(ada.cwd, ada)).toMatchObject({ base: "main", ahead: 1, total: 1 });
    await expect(mergeBack(ada, "feature")).rejects.toThrow(/has changed/);
    await mergeBack(ada, "main");
    expect(existsSync(join(repo, "new.txt"))).toBe(true);
  });

  it("does not take a folder that only looks like a repository for one", async () => {
    const fake = join(root, "fake");
    for (const name of ["objects", "refs"]) mkdirSync(join(fake, name), { recursive: true });
    write(fake, "HEAD", "ref: refs/heads/main\n");
    write(fake, "config", "[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n");
    expect(sh(fake, "rev-parse", "--is-inside-work-tree")).toBe("true"); // Git alone would.
    await expect(listChanges(fake, null)).rejects.toThrow(/not in a Git repository/);
  });
});

describe("changes", () => {
  it("shows committed, open and new files of a copy against its base", async () => {
    const ada = await create();
    write(ada.path, "a.txt", "one\n2\nthree\nfour\n");
    await commitAll(ada, "x");
    renameSync(join(ada.path, "web/b.txt"), join(ada.path, "web/c d.txt"));
    sh(ada.path, "add", "-A");
    write(ada.path, "ស.txt", "new\nfile\n");
    writeFileSync(join(ada.path, "image.bin"), Buffer.from([1, 0, 2]));
    write(repo, "a.txt", "later on main\n");
    sh(repo, "commit", "-qam", "main moves on");

    const changes = await listChanges(ada.cwd, ada);
    expect(changes).toMatchObject({ branch: "agent/ada", ahead: 1, behind: 1, total: 4, uncommitted: 4 });
    expect(Object.fromEntries(changes.files.map(({ path, ...file }) => [path, file]))).toEqual({
      "a.txt": { old_path: null, kind: "changed", added: 2, removed: 1 },
      "web/c d.txt": { old_path: "web/b.txt", kind: "renamed", added: 0, removed: 0 },
      "ស.txt": { old_path: null, kind: "untracked", added: null, removed: null },
      "image.bin": { old_path: null, kind: "untracked", added: null, removed: null },
    });
    expect((await showDiff(ada.cwd, ada, "a.txt")).text).toContain("-two\n+2\n");
    expect((await showDiff(ada.cwd, ada, "web/c d.txt")).text).toContain("rename from web/b.txt");
    expect((await showDiff(ada.cwd, ada, "ស.txt")).text).toBe("@@ -0,0 +1,2 @@\n+new\n+file");
    expect(await showDiff(ada.cwd, ada, "image.bin")).toMatchObject({ binary: true, text: "" });
  });

  it("shows a project folder against its last commit, also before the first one", async () => {
    write(repo, "a.txt", "one\n");
    rmSync(join(repo, "web/b.txt"));
    const changes = await listChanges(join(repo, "web"), null);
    expect(changes).toMatchObject({ branch: "main", ahead: null, behind: null, uncommitted: 2 });
    expect(changes.files.map(({ path, kind }) => `${kind} ${path}`)).toEqual(["changed a.txt", "deleted web/b.txt"]);
    const empty = join(root, "empty");
    mkdirSync(empty);
    await expect(listChanges(empty, null)).rejects.toThrow(/not in a Git repository/);
    sh(empty, "init", "-q");
    write(empty, "x", "x\n");
    sh(empty, "add", "x");
    expect((await listChanges(empty, null)).files).toMatchObject([{ path: "x", kind: "added", added: 1 }]);
  });
});

it("shows nothing for a file that no longer differs", async () => {
  expect(await showDiff(repo, null, "a.txt")).toEqual({ text: "", cut: false, binary: false });
  expect(await showDiff(repo, null, "gone.txt")).toEqual({ text: "", cut: false, binary: false });
});

describe("files", () => {
  it("lists folders first and leaves Git's own out", async () => {
    expect((await listFolder(repo, "")).map(({ name }) => name)).toEqual(["web", ".gitignore", "a.txt"]);
  });

  it("does not lead out of the folder, also not through a link", async () => {
    write(root, "secret", "s");
    symlinkSync(join(root, "secret"), join(repo, "link"));
    symlinkSync(root, join(repo, "up"));
    await expect(readText(repo, "../secret")).rejects.toThrow(/leads out/);
    await expect(readText(repo, "link")).rejects.toThrow(/leads out/);
    await expect(listFolder(repo, "up")).rejects.toThrow(/leads out/);
    await expect(showDiff(repo, null, "link")).rejects.toThrow(/leads out/);
  });

  it("cuts long text at a line, recognises binary files, and does not wait for a pipe", async () => {
    write(repo, "long", "ស្រី\n".repeat(60_000));
    const { text, cut } = await readText(repo, "long");
    expect(cut).toBe(true);
    expect(text.endsWith("ស្រី\n")).toBe(true);
    writeFileSync(join(repo, "bin"), Buffer.from([0, 1]));
    expect(await readText(repo, "bin")).toEqual({ text: "", cut: false, binary: true });
    execFileSync("mkfifo", [join(repo, "pipe")]);
    await expect(readText(repo, "pipe")).rejects.toThrow(/not a file/);
  });
});
