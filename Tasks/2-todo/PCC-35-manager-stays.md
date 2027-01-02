# PCC-35 The manager stays after a merge

- **Project / priority:** PCC, P5 · **Tier:** T2 · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-34
- **Touches:** `apps/agent-bridge/src/goals.ts`, `goal-prompts.ts`, `worktrees.ts`, `packages/protocol/src/index.ts`, `apps/desktop/src/components/GoalWorkspace.tsx`, `Sidebar.tsx`, `lib/state.ts`

## Problem
A merge ends the goal: its copy is removed and the owner can't write to the manager any more. Every next step is a new goal, which reads the project again.

## Change
- After a merge the goal stays open and says when it was merged and into which branch. The team stays on screen, the message box too.
- A new message starts the next round in the same conversation. Before that, the goal's branch is brought up to the branch it was merged into.
- New tasks in a later round need the owner's yes again: the first yes was for what is merged now. Corrections within a round do not.
- **Close goal** ends it and removes the copy. It says so when work is not merged.
- The screen says before a merge: into which branch, that nothing is pushed, and that the conversation goes on.

## Keep in mind
- Claude finds a conversation by its folder, so the copy must stay until the goal is closed.
- The project folder may have moved on, or be on another branch. A conflict must leave both sides as they were and say what to do.
- Goals that were merged before this stay closed.

## Done when
- [ ] Test: merge, message, second plan, yes, second merge. Both are in the branch, and the manager kept its conversation
- [ ] Tests: the branch moved on in between, with and without a conflict. Close with and without unmerged work. Restart between two rounds
- [ ] A real goal with two rounds, and the tokens of the second plan next to those of the first
- [ ] Independent review
