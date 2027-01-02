# Desktop: everything before the next merge

Date: 2027-01-02. Branch: `feat/pcc-28-agent-workspace`. Status: written, nothing of it built yet.

**Rule from the owner: nothing is merged to `main` until every task here is done.**

## Goal
1. The 16 findings of the review of PCC-28 and PCC-30 are fixed.
2. The project manager stays after a merge, so the owner can go on with it.
3. Starting a goal does not read the whole project again, and the owner can see what each goal used.

## Where things stand
- PCC-28 (team as a tree) is committed and pushed, `41ed0fb`.
- PCC-30 (modes and gate) is **not committed**. It is only in the working folder `/Users/suntel/personal/PCC`. Commit it before anything else, after the owner's yes.
- Local builds 0.3.1 and 0.3.2 exist. **Do not use 0.3.2 for goals**: finding 1 makes its agents ask on nearly every step.
- The review was `/code-review high`. The gate findings 1, 4, 5, 6 and 9 were run again on 2027-01-02 and are all real. The others were not.

## Flow after this plan
| Step | Now | After |
|---|---|---|
| Give a goal | The manager reads the whole project | It starts from the project's notes and checks what changed |
| Sub-agents start | Each starts without knowing the project | Each gets the notes that matter |
| Work and review | Exists | Unchanged, without false questions |
| Merge | The goal closes, its copy goes, no more messages | The goal stays open. Write to it, and the next round starts from the merged code |
| Finish | Happens with the merge | "Close goal", chosen by the owner |
| Use | Only per account and week | Per goal, by planning, work and review |

## Tasks, in this order
| Task | What | Depends on | Tier |
|---|---|---|---|
| PCC-31 | The gate and the modes keep their promise (findings 1, 2, 4, 5, 6, 9, 10) | PCC-30 committed | T3 |
| PCC-32 | Stopping, follow-up tasks, and modes that fit the account (3, 7, 8, 16) | PCC-31 | T2 |
| PCC-33 | The screens (11 to 15, and 16 on screen) | PCC-32 | T2 |
| PCC-34 | What a goal used | PCC-33 | T3 |
| PCC-35 | The manager stays after a merge | PCC-34 | T2 |
| PCC-36 | Notes about a project, so it is not read again | PCC-34, PCC-35 | T3 |
| PCC-37 | Merge by itself, as a choice | PCC-35 | T2 |

They share `goals.ts`, `runtime.ts` and `App.tsx`, so one after another, one commit each. PCC-34 comes before PCC-36, to measure whether the notes save anything.

## Before the merge
- [ ] PCC-31 to PCC-37 are done, and PCC-28 and PCC-30 have their review ticked
- [ ] A second independent review of the whole branch, with nothing serious left
- [ ] A real goal **in the default folder `~/.pcc`**, in the built app, in Auto. The earlier real tests used a temporary folder and so missed finding 1
- [ ] The same in Manual, with one question allowed and one denied
- [ ] The owner used the build for a day's work
- [ ] README, `ARCHITECTURE.md` §6 and §7 say what is true
- [ ] Then the pull request, and the tag `desktop-v0.4.0`

## Decisions
- **Order:** safety first, then what is broken, then new things.
- **The manager's copy stays after a merge.** Claude finds a conversation by its folder, so a new copy would lose it.
- **No endless conversation per project.** Its history is read again with every turn, so it costs more the longer it gets. Notes are short.
- **Notes stay on this computer**, in the local database, not in the repository: it may be public.
- **Merging by itself is off by default.** The owner chose on 2027-01-02 to do the merge, and did not say yet whether to add the choice. It is last, so it can be left out.

## Open questions
| Question | Recommended |
|---|---|
| Build PCC-37 at all? | Yes, off by default. Leaving it out delays nothing |
| May the owner read and change a project's notes? | Yes. Wrong notes would mislead every later goal |

## Out of scope
OpenCode (PCC-29) and Windows (PCC-25). Both stay in the backlog and start after this merge.
