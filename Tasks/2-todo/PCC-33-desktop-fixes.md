# PCC-33 The screens: nothing jumps, gets lost or stays silent

- **Project / priority:** PCC, P5 · **Tier:** T2 · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-32
- **Touches:** `apps/desktop/src/App.tsx`, `components/ProjectHome.tsx`, `Sidebar.tsx`, `MemberPanel.tsx`, `AgentTree.tsx`, `GoalWorkspace.tsx`, `ModePicker.tsx`, `lib/team.ts`, and tests

## Problem
Findings 11 to 15 and the screen part of 16.

## Change
- **11.** The screen can jump to another goal while the owner types, and the message can go to the wrong manager. Keep the first place once it is known.
- **12.** The mode of a new goal falls back to Auto when the owner looks at something else. Keep it by project in `App`, next to the text.
- **13.** An error when adding a project is not shown while a goal is open and the list is empty. Show it whenever the welcome screen is not there.
- **14.** Finished goals without a listed project can't be opened. List them, closed, under "Other goals".
- **15.** In goals managed by an agent from the portal, the manager can have tasks too. Give it a Tasks view then, and draw it once.
- **16.** The mode picker and the account choice show which pairs don't work, and don't promise the gate for Codex.

## Done when
- [ ] Tests in `lib/` for 11, 14 and 15. Move the choice of the first place out of the component for that
- [ ] Each of the six seen in Chrome with a simulated runtime, also with data from before protocol 6
- [ ] Independent review
