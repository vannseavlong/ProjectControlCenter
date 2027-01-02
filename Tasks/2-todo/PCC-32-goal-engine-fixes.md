# PCC-32 Stopping, follow-up tasks, and modes that fit the account

- **Project / priority:** PCC, P5 · **Tier:** T2 · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-31
- **Touches:** `apps/agent-bridge/src/claude-provider.ts`, `goal-prompts.ts`, `goals.ts`, `runtime.ts`, and their tests

## Problem
Findings 3, 7, 8 and the runtime part of 16.

## Change
- **3.** An agent stopped while Claude is still starting gets its prompt anyway and works for up to 10 s. Do not send the prompt once the turn was ended. End the process instead.
- **7.** `readTask` cuts `agent` to 40 characters, but a team id has 50, so follow-up work makes a new agent with a broken name. Look the id up first, and cut only a new name.
- **8.** After the owner's yes, a manager that corrects its proposal gets both versions built. Tasks from the same turn that have not started are replaced. The tool's description says what
  really happens.
- **16.** `goals.set_mode` and `goals.use_account` refuse a Codex account together with Manual or Accept edits, and say what to choose. Also when a goal is created.

## Done when
- [ ] Test: stop before the answer to `initialize`. No prompt is ever sent, and the run ends as stopped
- [ ] Test: a second task for an existing member by its id, and by its name, goes to that member
- [ ] Test: two proposals in one turn of an approved goal leave only the second. A task that already started stays
- [ ] Test: each refused pair of mode and account
- [ ] Independent review
