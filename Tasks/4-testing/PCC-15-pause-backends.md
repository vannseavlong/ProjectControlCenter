# PCC-15 Pause backends, quick actions on the dashboard

- **ID:** T-0002
- **Project / priority:** PCC, P5 · **Tier:** T3 (new sheet column) · **Owner:** agent · **Effort:** half a day · **Cost:** $0
- **Touches:** `projects` schema and type, `packages/db/src/projects.ts`, `lib/backends.ts`, `lib/wake-all.ts`, `lib/health-check.ts`, `lib/widget/summary.ts`, `app/api/projects/[id]/route.ts`, `components/BackendActions.tsx`, `components/BackendQuickActions.tsx`, the dashboard and backend pages

## Problem and evidence
The owner asked on 2026-12-26 to pause some backends so "Wake all" stops calling them, and to open or wake a backend from the dashboard.

## Change
- Pause and Resume in the backend's menu. Paused backends are skipped by "Wake all", the widget's wake and the scheduled check, and left out of counts and warnings. The skipped scheduled check is the agent's reading of the request.
- Dashboard card with every backend: open its row, open its address, wake or resume it, wake all.
- `/backend?search=` fills the search box.
- The `paused` column is added to the sheet on the first pause.

## Done when
- [x] Tests: old sheet without the column, skip, resume, all paused, refused values, widget totals
- [x] Lint, type-check, tests, build pass
- [x] Both pages checked in a browser with a fake API, 1280 and 360 px
- [x] Reviewed by an agent that did not write the code
- [ ] Owner paused a backend in production

## Known limit
The new column goes right after the last header in the `projects` tab. A note kept there without a header is overwritten when its row is next saved.

## Risk and rollback
Additive column, blank means not paused. Reverting the commit makes paused backends active again; the column is harmless.
