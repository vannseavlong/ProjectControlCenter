# PCC-14 Sleeping backends shown as down

- **ID:** T-0012
- **Project / priority:** PCC, P5 · **Tier:** T1 · **Owner:** agent · **Effort:** 1 hour · **Cost:** $0
- **Touches:** `apps/web/src/lib/render.ts`, `apps/web/src/lib/ping-record.ts`, their tests, `ARCHITECTURE.md`

## Problem and evidence
Two backends showed "down, 6 failed checks in a row" on 2026-12-25. Both answered 200 on `/health` when asked directly, after 38 and 48 seconds of waking. While one slept, Render answered 429 with `x-render-routing: hibernate-rate-limited`. PCC stored every fast error as "down" and sent two more requests after each 429. The ping log does not keep status codes, so that production received 429s is inferred.

## Change
- A 429 is stored like a timeout: "sleeping", left out of the success rate.
- A ping stops at a 429. Waking waits 15 seconds before trying again.

## Done when
- [x] Tests for 429, 503 and the longer wait
- [x] Lint, type-check, tests, build pass
- [x] Production no longer shows the two backends as down

## Known limits
A broken service that Render keeps rate limiting also shows "sleeping". Old red bars in the history stay.
