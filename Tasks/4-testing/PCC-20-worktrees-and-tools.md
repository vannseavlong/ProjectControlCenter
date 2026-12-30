# PCC-20 Worktrees, changes, files and terminal

- **Project / priority:** PCC, P5 · **Tier:** T3 (writes to the owner's repositories) · **Owner:** agent · **Cost:** $0
- **Plan:** phase 3 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`

## Problem
Agents with the same project folder had to wait for each other, and seeing what one changed needed another program.

## Change
- An agent can get its own copy of its project: a Git worktree on its own branch, kept in the local database.
- Changes tab: what differs, commit, merge into the starting branch, remove the copy. Only the owner does these.
- Agents without full access run their commands in Claude's sandbox. Leaving it, or reaching a server, asks.
- The bridge's sheet credentials are no longer passed on to agents.
- Files tab to read, Terminal tab with the owner's own shell.
- The app can stop a runtime that an older version of it started.

## Done when
- [x] Tests against real Git repositories: two agents in one project, conflicts, unfinished work in the project folder,
  hooks and `.git` files changed by an agent, links that lead outside, other alphabets
- [x] A real shell in a test: folder, size, and its programs end with it
- [x] Interface in Chrome, real bridge, real Claude CLI, in-memory sheet: two agents changed one project at the same time,
  both merged. Writing outside the copy asked first
- [x] Sandbox with the real CLI: commit in the copy works; `bridge.env`, `pcc.db`, the runtime's socket, the project
  folder, `.git/config` and hooks are closed; a command the owner's Claude settings allow still asks before leaving it
- [x] Independent review: 17 findings of high or medium weight, among them lost ignored files on a merge and lost commits
  on "Remove copy". All fixed, each Git and locking one with a test. The fixes had no second review
- [ ] Owner used it on a real project

## Rollout
Rebuild the app on each laptop, see "Updating the app" in `apps/desktop/README.md`. The portal does not change.

## Risk and rollback
The local database goes to version 2, which older versions refuse to open. To go back, stop the runtime and restore the
copy `~/.pcc/backups/before-version-2.db`. Worktrees and their branches are ordinary Git and stay usable without the app.
`AGENT_BRIDGE_SANDBOX=off` turns the sandbox off.

## Known and left
- A crash in the second between making a copy and recording it leaves a worktree the app does not know (`git worktree list`).
- A copy of an agent that moved to another computer can only be removed with Git.
- A text file that `.gitattributes` marks `-diff` shows as "not text".
