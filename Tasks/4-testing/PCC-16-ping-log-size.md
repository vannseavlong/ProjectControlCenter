# PCC-16 Smaller ping log response, and old pings cleared

- **ID:** T-0003
- **Project / priority:** PCC, P5 · **Tier:** T1 for the response, T3 for deleting rows · **Owner:** agent · **Effort:** half a day · **Cost:** $0
- **Touches:** `packages/db/src/ping-logs.ts`, `lib/health-check.ts`, `lib/ping-wire.ts`, `lib/ping-stats.ts`, `lib/api-client.ts`, `app/api/ping-logs/`, ping type

## Problem and evidence
The owner asked on 2026-12-26 to clear old ping logs and make the response smaller. The route already returns only 14 days, but every ping repeated ids, field names and dates.

## Change
- [x] The response is grouped by project with three values per ping. For 1,040 sample pings: 201 KB to 23 KB, or 15 KB to 6 KB compressed.
- [ ] The scheduled check deletes pings older than 30 days, as one block. It cannot be undone, except through the sheet's version history. The merge waits for the owner's cutoff.

## Done when
- [x] Tests: nothing the screens use is lost, order, size
- [x] Lint, type-check, tests, build pass
- [ ] Old rows cleared in production

## Known limit
Deleting a project in the seconds the clean-up runs can remove a few pings of other projects.

## Risk and rollback
A page left open during the deploy can't read the new shape until it is reloaded. Revert the commit to restore the old shape.
