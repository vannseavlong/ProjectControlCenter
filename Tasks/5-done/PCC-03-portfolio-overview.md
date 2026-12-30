# PCC-03 Portfolio overview page

- **ID:** T-0009
- **Project / priority:** PCC, P5 · **Tier:** T3 (new sheet tab) · **Owner:** agent · **Effort:** 1 day · **Cost:** $0
- **Depends on:** none
- **Touches:** `packages/types/src/portfolio.ts` (new) and `index.ts`, `packages/db/schemas/admin/portfolio.ts` (new), `packages/db/src/*`, `apps/web/src/app/api/portfolio/**`, `apps/web/src/app/(app)/portfolio/`, `lib/portfolio.ts`, `lib/api-client.ts`, `hooks/usePortfolio.ts`, `components/nav-items.ts`, `components/Portfolio*.tsx`, `lib/offline.ts` (no change: portfolio is not cached offline)

## Problem and evidence
PCC lists services only. The owner cannot see priority, milestone, blocker or decision due for the seven projects (spec 05, section 3).

## Change
- New `portfolio` table: `slug` (unique), `name`, `priority` (1 to 7), `status` (the eight protocol labels), `health` (green, amber, red, unknown), `decision` (continue, improve, pause, stop, undecided), `next_milestone`, `milestone_due`, `blocker`, `decision_due`, `owner`, `source_url`, `source_label`, `reviewed_at`.
- `GET /api/portfolio` returns `{ ready: false, items: [] }` when the tab does not exist. Other errors stay errors.
- `POST /api/portfolio/setup` creates the tab. Only adds a tab; never edits another one. The page asks the owner to press the button.
- `PUT /api/portfolio` creates or updates one or many items by slug, validated, `reviewed_at` set by the server.
- Page `/portfolio`: attention list first (blockers, overdue milestones, decisions due, not reviewed for 14 days), then the projects by priority. Edit dialog. Import dialog that takes the JSON file.
- Missing values say "Not set". Money says "Not tracked yet".

## Not in scope
Money, growth numbers, hours, history, any portfolio data in this public repository.

## Done when
- [x] Unit tests for validation, attention rules and date edges
- [x] Route tests for missing tab, partial update, bad input, unsafe link (`javascript:`)
- [x] All page states checked in a browser with a fake API: setup, empty, filled, error, 360px width
- [x] Lint, type-check, tests, build pass
- [x] Owner pressed "Create portfolio tab" in production

## Risk and rollback
Revert the commit. The extra tab is harmless and can be deleted by hand.
