# PCC-01 Health check finishes in time and fails closed

- **ID:** T-0007
- **Project / priority:** PCC, P5 · **Tier:** T3 (cron secret) · **Owner:** agent · **Effort:** 0.5 day · **Cost:** $0
- **Depends on:** none
- **Touches:** `apps/web/src/app/api/cron/health-check/`, `apps/web/src/lib/health-check.ts` (new), `lib/ping-record.ts`, `lib/cron-auth.ts` (new), their tests

## Problem and evidence
89 of the latest 100 scheduled runs failed with a 60 s function timeout. See the plan, finding 1 and 5.

## Change
- Ping all backends at the same time, and all frontends at the same time; both groups together. Cap the whole ping phase per project.
- Write sequentially (sheet quota): ping logs in one `createMany`, then the project updates.
- Keep a time budget. When it is nearly spent, stop writing and report what was skipped. Backend results are written before frontend results.
- One failing project or write must not stop the others; it goes into `errors`.
- Compare the secret in constant time. If `CRON_SECRET` is unset, refuse in production (500, clear message); still allow it in local development.
- Keep the response fields `checked`, `results`, `deploys`.

## Not in scope
Turning the schedule on, changing up / sleeping / down rules, alerts, `/wake`.

## Done when
- [x] A test with 7 backends that all hang and 19 frontends finishes inside the budget (fake timers)
- [x] Tests: missing secret in production, wrong secret, one failed write, budget spent
- [x] Lint, type-check, tests, build pass
- [x] One manual run in production returns 200

## Risk and rollback
Revert the commit. No schema change.
