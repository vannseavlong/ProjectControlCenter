# PCC-02 Dashboard and widget show stale data as stale

- **ID:** T-0008
- **Project / priority:** PCC, P5 · **Tier:** T2 (shared read rules, API parameter) · **Owner:** agent · **Effort:** 0.5 day · **Cost:** $0
- **Depends on:** none
- **Touches:** `apps/web/src/lib/freshness.ts` and `lib/ping-stats.ts` (new), `lib/format.ts`, `app/(app)/page.tsx`, `app/(app)/backend/page.tsx`, `app/api/ping-logs/route.ts`, `lib/widget/summary.ts`, their tests

## Problem and evidence
Old statuses look current, and three dashboard numbers do not mean what their label says. See the plan, findings 2 and 3.

## Change
- One rule: a stored status older than 12 hours, or never checked, counts as `unknown` and is labelled with its age ("last seen up 2d ago").
- Use it on the dashboard counts, the backend table and the widget summary. The widget contract (`WidgetSummary`) must not change.
- `GET /api/ping-logs` returns the last 14 days, capped at 2,000 rows, newest first.
- Success rate, average response and ping count come from pure functions, state their period, skip timeouts in the average and treat `null` as missing.
- Show when a backend has failed 2 or more checks in a row, so one timeout does not read as an outage.
- Show a notice on the dashboard when no backend was checked in the last 12 hours.
- `formatResponseTime(null)` must return the dash.

## Not in scope
Portfolio page, cron route, new charts, visual redesign.

## Done when
- [x] Unit tests cover fresh, stale, never checked, invalid date, null response time, streaks
- [x] A widget summary test shows a stale "up" is counted as unknown
- [x] Lint, type-check, tests, build pass
- [x] Dashboard checked in a browser at desktop and 360px width

## Risk and rollback
Revert the commit. Read-only change.
