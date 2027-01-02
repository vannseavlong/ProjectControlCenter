# PCC-28 A team of agents on one screen

- **Project / priority:** PCC, P5 · **Tier:** T3 (agents start without a yes for each, database migration) · **Owner:** agent · **Cost:** $0
- **Started / updated:** 2027-01-02 / 2027-01-02

## Problem
The command center was confusing. Agents had to be made in the portal first, a wrong portal address could not be corrected
and led to a 404, and the owner does not want voice in this app.

## Change
- Project folders are added in the app. A goal goes to a project, and its manager makes the sub-agents it needs.
- One yes to the plan. After that, tasks start, get reviewed and get fixed without asking. The owner does the final merge.
- The team is a tree with live status. A click shows an agent's tasks, conversation, changes and account.
- The portal is in a menu, and its address can always be changed. Command bar and speech are gone.
- The database gets a table for projects (version 5, and 6 with PCC-30). A copy from before is kept.

## Done when
- [x] Tests for the team, the single yes, parallel work, moving an account, and the tree
- [x] A real Claude manager made two sub-agents, they worked at the same time, and it reviewed and accepted both. Small goal, throwaway project, without the window
- [x] Interface in Chrome with a simulated runtime
- [ ] Independent review. Done 2027-01-02, findings 7, 8 and 11 to 15 are open: PCC-32 and PCC-33
- [ ] The owner used it for a real goal

## Known
Claude Code asks the owner about commands it can't read in advance, such as loops. Agents are told to avoid them, which is no guarantee:
a question then shows under "Needs you" and that agent waits.

## Risk and rollback
Older versions refuse the new database: put back `~/.pcc/backups/before-version-6.db`, then install 0.3.0.
More agents at once use the plan's limit faster. At the limit a goal pauses and asks.
