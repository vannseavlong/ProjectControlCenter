# PCC-19 Desktop app

- **ID:** T-0006
- **Project / priority:** PCC, P5 · **Tier:** T3 (agent permissions) · **Owner:** agent · **Cost:** $0
- **Plan:** phase 2 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`

## Problem
Live output existed only in a terminal, and every message to an agent took a detour of up to 10 s through the sheet.

## Change
- `apps/desktop`: a Tauri app for macOS with agents by project, live conversations, approvals, menu bar, notifications.
- It contains Node and the bridge, starts it, and leaves it running when it quits.
- The runtime takes messages from this computer, queues them, starts new conversations and can be stopped by a client.
- `packages/theme` and the approval question in `packages/ui` are shared with the portal.

## Done when
- [x] Tests for the runtime, client, state and menu bar logic. Lint, type-check, tests, builds pass
- [x] The interface in Chrome with a real bridge and the real Claude CLI on an in-memory sheet: ask, allow, queue, take
  back, stop, new conversation, 20 runs of 1.5 MB, unreadable sheet, an older bridge
- [x] The built app starts, connects, and agents go on after it quits
- [x] Portal's approval card checked again in a browser at 360 px
- [x] Reviewed by an agent that did not write the code. 14 findings, all fixed except parts of two: text being written is
  still drawn once per piece, and agents still inherit the bridge's environment. The fixes have not had a second review
- [x] Owner checked by eye: the window, menu bar and notifications (2026-12-30)
- [ ] Owner used it for a day's work without the web console, on both laptops with the production sheet

## Rollout
1. Merge. The portal only changes where its theme and approval question live.
2. On each laptop, follow `apps/desktop/README.md`.

## Risk and rollback
No change to the sheet. The local database can hold a new run status, `queued`. Before going back to the old bridge, take
queued messages back.
