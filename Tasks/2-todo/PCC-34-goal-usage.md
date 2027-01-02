# PCC-34 What a goal used

- **Project / priority:** PCC, P5 · **Tier:** T3 (database migration) · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-33
- **Touches:** `packages/protocol/src/index.ts`, `packages/local-db/src/`, `apps/agent-bridge/src/provider.ts`, `claude-provider.ts`, `codex-provider.ts`, `runtime.ts`, `apps/desktop/src/components/GoalWorkspace.tsx`

## Problem
The owner can't see where tokens go. The first two real goals used about 2.0 million input tokens each: planning 9 and 12 %, work 80 and 75 %,
review 11 and 13 %. Text that Claude reads again from its cache is in these numbers and costs less, but it is not stored apart.

## Change
- Store the cached part of the input for each run. Runs from before have none, which is shown as unknown, never as 0.
- A goal shows its input, cached input and output, split into planning, work and review, also while it runs. Runs that reported nothing are named.
- No money, because a plan is not billed by the token.

## Done when
- [ ] Test for the migration, with a backup of the version before
- [ ] Tests for the sums, for runs without numbers, and for runs from before
- [ ] What Claude reports for a continued conversation is checked with the real program: for that turn only, or for all so far. The sums follow that
- [ ] `ARCHITECTURE.md` §7 names the numbers and their source
- [ ] Independent review
