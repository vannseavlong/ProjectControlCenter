# PCC-37 Merge by itself, as a choice

- **Project / priority:** PCC, P5 · **Tier:** T2 · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-35
- **Touches:** `packages/protocol/src/index.ts`, `apps/agent-bridge/src/goals.ts`, `local-api.ts`, `apps/desktop/src/components/ProjectHome.tsx`, `GoalWorkspace.tsx`

## Problem
Some goals are small, and the owner does not want to press Merge for each.

## Change
- A choice per goal: "Merge by itself when every task passed the review". Off by default, and it can be changed while the goal runs.
- It merges only what the manager accepted. Not when the owner had to accept something in its place, a task was left out, or a task is stopped.
- All checks of a merge by hand hold: the same branch as shown at the start, no changes in the project folder that are not committed, no conflict.
- When one fails, the goal waits as today and says why. Nothing is ever pushed.

## Done when
- [ ] Tests: it merges, and each reason not to
- [ ] The choice says into which branch before it is turned on
- [ ] Independent review

## Can be left out
The owner has not decided on this yet. Nothing else depends on it.
