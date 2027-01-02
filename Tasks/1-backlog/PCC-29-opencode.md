# PCC-29 OpenCode agents, reviewed by Claude

- **Project / priority:** PCC, P5 · **Tier:** T3 · **Owner:** agent · **Cost:** $0 with free models

## When
After everything in `Tasks/_plans/PCC-desktop-before-merge.md` is merged.

## Goal
Claude manages, OpenCode agents write code, and a new Claude sub-agent reviews each finished task and sends problems back.

## Decided by the owner, 2027-01-02
- Free OpenCode models first. They can keep what they are sent, so only for projects where that is fine: say so in the app.
- The reviewer is a separate Claude agent that did not write the code.
- One yes to the plan, as in PCC-28.

## To find out
- How to run OpenCode in our sandbox, and how its questions reach the approvals. Candidates: `opencode acp`, `opencode serve`.
- What a free model does at its limit, and when it disappears.
