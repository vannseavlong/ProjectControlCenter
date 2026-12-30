# PCC-13 Daily portfolio update

- **ID:** T-0011
- **Project / priority:** PCC, P5 · **Tier:** T3 (new key, new sheet column) · **Owner:** agent · **Effort:** half a day · **Cost:** $0
- **Depends on:** PCC-03
- **Touches:** `apps/web/src/lib/access-token.ts`, `portfolio-key.ts`, `portfolio-store.ts`, `portfolio.ts`, `widget/token.ts`, `app/api/portfolio-sync/`, `app/api/portfolio-key/`, `app/api/portfolio/route.ts`, `app/api/settings/route.ts`, `proxy.ts`, `components/PortfolioKeyCard.tsx`, `components/PortfolioCard.tsx`, `packages/db/schemas/admin/portfolio.ts`, `packages/types/src/portfolio.ts`

## Problem and evidence
The Portfolio page is only as current as the last import by hand. The owner asked for daily updates on 2026-12-25.

## Change
- `PUT /api/portfolio-sync`, opened by its own key. It changes `status`, `health`, `next_milestone`, `milestone_due` and `blocker` of projects already on the page. The other editable fields are refused, server-set fields such as `reviewed_at` are ignored, unknown projects are named and not added, and no stored value is returned.
- Settings has a "Portfolio update key" card: create, replace, revoke. Only a hash is stored. Creating the key also creates the tab or adds the new column.
- New column `auto_updated_at`. `reviewed_at` stays the owner's own review, and the page shows both.
- The caller sends only what changed since its last update, and the slug alone when nothing did. A value the owner edits on the page is then kept until there is new information.

## Threats considered
- **Key leaks:** the holder can write wrong statuses, milestones and blockers, and can test which project slugs exist, nothing else. Revoke it in Settings.
- **Key guessed:** 256 random bits, constant-time compare, fails closed.
- **Hostile text:** the import validation applies, cells are written as raw text (no formulas), React escapes it, and links cannot be set.

## Done when
- [x] Tests: allowed fields, refused fields, wrong keys, revoked key, old tab without the column, proxy
- [x] Lint, type-check, tests, build pass
- [x] Key card and portfolio card checked in a browser with a fake API, 1280 and 360 px
- [x] Reviewed by an agent that did not write the code
- [x] Owner created the key and the first daily update arrived in production

## Known limits
- lsdb writes a whole row, as the page's own save already did. A formula the owner adds in an extra column of the `portfolio` tab becomes plain text at the next update.
- An edit saved in the same second or two as the daily update can be overwritten by it.

## Risk and rollback
Revoke the key to stop updates at once. Revert the commit to remove the route; the extra column is harmless.
