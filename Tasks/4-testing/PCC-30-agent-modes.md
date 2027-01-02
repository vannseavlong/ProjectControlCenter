# PCC-30 Modes for agents, and a gate for critical actions

- **Project / priority:** PCC, P5 · **Tier:** T3 (what agents may do without asking) · **Owner:** agent · **Cost:** $0
- **Started / updated:** 2027-01-02 / 2027-01-02

## Problem
An agent either worked in the sandbox or had full access and never asked. The owner wants the modes of Claude Code, and
critical actions that ask first in all of them.

## Change
- Manual, Accept edits, Plan and Auto, per goal and per single agent. Auto is the default.
- Before every tool, Claude asks the runtime. Fixed rules (`gate.ts`) make critical actions ask the owner, with the reason.
- **Full access now asks about critical actions too.** Before, it never asked.
- In Auto, commands in the sandbox have no network. Claude's own Auto would let them connect without a question.
- If Claude does not accept the gate, the agent does not start.

## Done when
- [x] Tests for the rules, each mode, and a Claude that refuses the gate
- [x] Each mode with the real Claude 2.1.358, also a sub-agent of an agent that tries to delete a folder. In a temporary folder only, which hid finding 1
- [ ] Independent review. Done 2027-01-02, findings 1 to 6, 9, 10 and 16 are open, 4 of them security: PCC-31, PCC-32 and PCC-33
- [ ] The owner used it

## Known
- The rules read the text of a command. A script can hide what it does, and then only the sandbox holds. With full access there is none.
- Codex has no such rules, so it offers Plan and Auto only.

## Risk and rollback
Older versions refuse the new database: put back `~/.pcc/backups/before-version-6.db`, then install the earlier version.
