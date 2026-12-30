# PCC-18 Local runtime: parallel agents, live output, approvals

- **ID:** T-0005
- **Project / priority:** PCC, P5 · **Tier:** T3 (sheet schema, agent permissions) · **Owner:** agent · **Cost:** $0
- **Plan:** phase 1 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`

## Problem
One agent worked at a time per computer, nothing was visible until it was done, and an action that needed approval was
refused instead of asked.

## Change
- Up to three agents work at once, never two in the same folder.
- An agent that needs approval waits. Allow once, deny or stop it in the portal or with `watch` on the computer.
- Live output on the computer over a private socket, ready for the desktop app.
- Runs, events, approvals and conversations are kept in SQLite in `~/.pcc`, with a daily copy.
- New sheet tab `run_signals`. The portal only adds rows, the bridge only reads them.

## Done when
- [x] Tests for the store, socket, provider, runtime and routes
- [x] Lint, type-check, tests, build pass
- [x] Real bridge with the real Claude CLI against an in-memory sheet: three agents at once, allow, deny, stop, crash
- [x] Pages checked in a browser at 1280 and 360 px
- [x] Reviewed by two agents that did not write the code. 16 findings: 15 fixed, one documented (more than three can work
  for a moment after answers). The fixes have not had a second review
- [ ] Owner ran it on both laptops with the production sheet

## Rollout
1. Deploy the web app. It works with the old bridge too.
2. On each laptop: pull, `pnpm install`, restart the bridge. Node 22 or newer. It adds the tab.

## Risk and rollback
Additive tab. After a revert the old bridge works again, but starts new conversations, because they now are in the
database. Live output reaches the portal only as status and questions, not word by word.
