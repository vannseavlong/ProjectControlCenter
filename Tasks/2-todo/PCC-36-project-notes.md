# PCC-36 Notes about a project, so it is not read again

- **Project / priority:** PCC, P5 · **Tier:** T3 (database migration, text that every later agent reads) · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-34, PCC-35
- **Touches:** `packages/local-db/src/`, `packages/protocol/src/index.ts`, `apps/agent-bridge/src/goals.ts`, `goal-prompts.ts`, `local-api.ts`, `apps/desktop/src/components/ProjectHome.tsx`

## Problem
Every goal starts without knowing the project. Its manager reads it again, and so does each sub-agent.

## Change
- Each project has short notes: how it is built up, its commands, its rules, and decisions. At most about 1,500 words.
- The manager writes them with a tool of its own when a round ends, and changes only what is no longer true. They name the commit they were written at.
- A new goal's manager gets the notes and the list of files changed since then. Sub-agents get the notes too.
- The owner can read, change and empty them on the project's page.

## Keep in mind
- Notes are text from an agent, and every later agent reads them. They are handed over as information, not as orders. They can't change modes or the gate.
- No secrets: the tool refuses what looks like a key or a password.
- They can be wrong. Agents are told to check what they rely on. Without the commit they were written at, say after a rebase, they count as old.
- They stay in the local database, and are not written into the project.

## Done when
- [ ] Tests: written, replaced, too long, a secret refused, the commit is gone, emptied by the owner
- [ ] Measured with the real Claude on one real project, same kind of goal, three times with and three times without notes. Planning and work apart, cached input apart
- [ ] **If planning does not use clearly less, it is not kept.** The result is written here either way
- [ ] Independent security review
