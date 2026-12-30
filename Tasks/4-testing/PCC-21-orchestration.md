# PCC-21 Goals: a manager agent, tasks and a dependency graph

- **Project / priority:** PCC, P5 · **Tier:** T3 (agents start agents, writes to the owner's repositories) · **Owner:** agent · **Cost:** $0
- **Plan:** phase 4 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`

## Problem
Larger work had to be split, handed out, checked and put together by hand.

## Change
- A goal goes to a manager agent. It proposes tasks and what each waits for, the owner approves exactly those.
- Each task runs in its own worktree. The manager reviews it, accepted work comes together on the goal's branch.
- Only the owner starts a plan and merges the goal. Agents never touch the project folder.
- Limits: 12 tasks, 30 minutes and 10 USD (list price) per run, two rounds of changes, three agents at once, Stop all.
- The app shows the graph, each task's state, the combined changes and a history. Notifications for a plan, a problem
  and a finished goal, not for each step.

## Done when
- [x] Tests against real Git repositories with a simulated agent
- [x] Interface in Chrome, real bridge, real Claude CLI, in-memory sheet: one goal split into three tasks, two of them at
  the same time, reviewed, merged into `main`
- [x] Independent review: 19 findings, 11 of them high or medium, among them a task that ran again while it was merged, a
  stop that was undone, and a plan that could change under the owner's click. Fixed, each reproduced one with a test, except the ones below.
  The fixes had no second review
- [ ] Checked with the real CLI: a sandboxed agent can't move `main` or the goal's branch. The settings forbid it, and
  the runtime refuses to merge when the goal's branch moved, but whether the sandbox enforces it was not tried
- [ ] Owner used it on a real project

## Rollout
Rebuild the app on each laptop, see "Updating the app" in `apps/desktop/README.md`. The portal does not change.

## Risk and rollback
The local database goes to version 3, which older versions refuse to open. To go back, stop the runtime and restore the
copy that was made at the update: `~/.pcc/backups/before-version-3.db`. Goal and task branches are ordinary Git.

## Known and left
- One level below the manager, where the plan allowed two.
- The time and money limits are for each run. A task that is sent back twice can use three times as much.
- "Bring in the latest" adds its task also when a goal has 12 already.
- A crash in the second between making a copy and recording it leaves a worktree the app does not know (`git worktree list`).
- Goals stay on the computer they were made on, and the portal does not show them.
