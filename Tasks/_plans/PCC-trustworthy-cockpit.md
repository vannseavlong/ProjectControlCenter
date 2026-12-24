# Plan: make PCC a trustworthy portfolio cockpit

Written 2026-12-24 from the code at `b93efb2`, the GitHub Actions history and the 2027 handover pack (`05_PCC_SPEC.md`).

## Goal
The owner can answer quickly: what works, what is broken, what is blocked and what decision is due. A stale
or missing value must look stale or missing, never healthy.

## Flow
| Step | State |
|---|---|
| Scheduler calls `/api/cron/health-check`, which pings 7 backends and 19 frontends and writes the sheet | change |
| Dashboard reads projects and ping logs, polls every 45 s | change |
| Widget reads `/api/widget/summary` | change (stale state only, contract unchanged) |
| Owner reads and edits the seven portfolio projects on one page | new |

## Findings that drive the plan
1. **The health check times out.** 89 of the latest 100 runs failed. Every failed run read in detail (9 of the
   latest 14) was `504 FUNCTION_INVOCATION_TIMEOUT` at the 60 s limit. Cause: backends are pinged one after
   another, up to 10 s for each path tried, then up to 26 projects are written one at a time.
   The successful runs prove the secret and URL are right.
2. **GitHub ran the schedule every 3 to 8 hours, not every 10 minutes**, so it never kept Render awake.
   The schedule was switched off on 2026-12-23. The last statuses stay on screen as if current.
3. **Dashboard numbers mislead.** The API returns only the newest 50 pings. "Pings logged" stops at 50, the
   "14 days" trend holds about 7 runs, and timeouts count as 10 s responses in the average.
4. **No Vercel deploy state is being recorded.** In the successful runs read, 19 of 19 frontends came from a plain URL check.
5. **The cron route is open if `CRON_SECRET` is unset.**
6. **PCC has no portfolio view.** Its "projects" are services, not the seven businesses.
7. **Docs contradict the code**: they say agent messaging is a 501 stub and agent-bridge is empty. Both are built.

## Decisions
- A status older than 12 hours is shown as not verified. The threshold sits in one constant.
- Portfolio data lives in the private sheet, never in this public repository. The tab is created from the
  page by the owner, because it changes the production sheet. It only adds a tab.
- Money is not shown yet. No project ledger feeds PCC, so the page says "not tracked" instead of 0.
- Vitest is added: this repository had no tests, and these rules need them. MIT licence, development only.

## Task breakdown
| Task | Depends on | Tier | Parallel |
|---|---|---|---|
| PCC-01 Health check finishes in time and fails closed | none | T3 | yes |
| PCC-02 Dashboard and widget show stale data as stale | none | T2 | yes |
| PCC-03 Portfolio overview page | none | T3 | yes |
| PCC-04 Reconcile docs with code | 01 to 03 | T0 | last |

## Open questions
- Turn a schedule back on? Recommended: yes, after one manual run succeeds in production.

## Review
A separate agent reviewed the merged diff and found four defects. All are fixed and tested: a dead sheet read that
blocked later reads, a stored "up" that hid newer failures, slugs with a stray space, and a hand-typed priority
overwritten with "NaN".

## Out of scope
Money and growth numbers, alerts, real user telemetry, agent changes, any UI rebuild. See `1-backlog/`.
