# Widgets + PWA plan

Status: **PLAN ONLY — no code written. Waiting for approval.** Branch to create on approval: `feat/pwa-widgets`.

## What I found in the repo

- `apps/web/src/proxy.ts` gates everything except `/login`, `/api/auth`, `/api/cron` on a signed `pcc_session` cookie (API → 401 JSON, pages → redirect to `/login`). Its matcher only excludes `_next/static`, `_next/image`, `favicon.ico`. **A manifest, service worker and icons would currently be redirected to `/login`**, which breaks installability, so the matcher/allowlist must change.
- `/api/cron/**` already has a precedent for non-cookie auth (bearer `CRON_SECRET`, checked inside the route, public in the proxy). The widget endpoint copies that pattern.
- `settings` table is key/value with a `secret` flag; the settings API masks secrets, never echoes them back.
- Backend state is already stored: `Project.status` (`up|down|sleeping|unknown`) + `last_checked`; latest `response_time_ms` is in `ping_logs`. **Vercel deploy state is not stored**; it is fetched live per request (`lib/vercel.ts` → `/api/projects/:id/deploy-status`).
- No `public/` dir, no manifest, no icons, no `sw.js`. Theme is dark-first oklch variables in `globals.css` (primary ≈ cyan, `--status-up/down/sleeping` already defined) — a good fit for the HUD look.
- `packages/types` is a zero-dependency leaf; the widget contract goes there.
- Dev machine is Linux/WSL: **I can't compile Swift/Xcode here, and likely not Android either** (no SDK checked yet). Native code will be written carefully but only the web/TS side can be verified by me.

## 1. PWA (apps/web)

- `src/app/manifest.ts` (Next metadata route): name, short_name, `display: standalone`, `start_url: /`, dark `theme_color`/`background_color` from the palette, icons incl. maskable.
- Icons: generated once from an original SVG "core gauge" mark → `public/icons/` (192, 512, maskable-512, apple-touch 180) + `appleWebApp` meta in `layout.tsx`.
- Service worker: **hand-written `public/sw.js`**, no `next-pwa`/Serwist (Next 16 + Turbopack compatibility is a risk, and the needs are small).
  - Precache an offline shell page (`/offline`) + icons; navigations are network-first, falling back to the shell.
  - Hashed `_next/static/*` cache-first.
  - **`/api/*` is never cached by the SW.** Caching authenticated responses in shared Cache Storage survives logout and is a leak risk.
- "Cached last dashboard data": persist the TanStack Query cache for the projects/ping queries to IndexedDB (`@tanstack/react-query-persist-client` + `idb-keyval`), shown with an "offline — last synced HH:MM" banner. Cleared on logout.
- Install prompt: small `InstallPrompt` component handling `beforeinstallprompt` (Android/desktop) and an iOS "Share → Add to Home Screen" hint; dismissal remembered in localStorage.
- Auth: SW/manifest/icons/offline are served without a session (they hold no data); everything else still goes through the unchanged cookie check. In `proxy.ts`, add `/manifest.webmanifest`, `/sw.js`, `/icons`, `/offline` to the public list and `/api/widget` to the bearer-auth list. SW served with `Cache-Control: no-cache` via `next.config.ts` headers.

## 2. Widget data API

**Contract** — `packages/types/src/widget.ts`, exported from the index:

```ts
export type WidgetBackendState = "up" | "down" | "sleeping" | "unknown";
export type WidgetDeployState = "ready" | "building" | "error" | "canceled" | "unknown";
export type WidgetOverall = "ok" | "degraded" | "down";   // drives the green/amber/red core

export interface WidgetProject {
  id: string; name: string; type: "frontend" | "backend";
  backend: WidgetBackendState | null;     // null for frontend projects
  responseMs: number | null;
  deploy: WidgetDeployState | null;       // null for backend projects
  updatedAt: string;                      // ISO, last check
}
export interface WidgetSummary {
  version: 1;
  generatedAt: string;
  overall: WidgetOverall;
  totals: { projects: number; up: number; down: number; sleeping: number; unknown: number };
  projects: WidgetProject[];              // capped (default 12, ?limit=), down first
  appUrl: string;                         // deep-link target
}
```

- `GET /api/widget/summary` — read-only, `Cache-Control: private, max-age=60`. Exposes only names and states (no URLs, repo links, notes).
- **Vercel deploy state**: calling Vercel live on every widget refresh (every 15 min × devices × N projects) is slow and burns rate limit. Proposal: the existing 10-minute cron also stores the latest deploy state. That needs **new `projects` columns (`deploy_state`, `deploy_checked`)** — a sheet schema change + `db:sync`. Alternative: live fetch with a 5-min in-memory cache and no schema change. (Question 3.)
- **Token**: random 32-byte token, format `pcc_w_<base64url>`. **Only a SHA-256 hash is stored** (`widget_token_hash` in `settings`, `secret: true`, plus `widget_token_created_at`); the raw token is shown once at creation. Constant-time compare. Revoke = delete the hash; rotate = create again. One active token (per-device tokens are a possible later step).
- Admin routes `POST/DELETE /api/widget-admin/token` (session cookie only) are kept under a separate prefix so the proxy's bearer-auth prefix `/api/widget` covers only the read-only summary. The generic `/api/settings` POST will refuse `widget_token_*` keys so the hash can't be overwritten through it.
- Settings page: new "Widget access" card — create/rotate (raw token plus a copyable setup string), revoke, created date.

**Models** — Swift and Kotlin are **hand-mirrored** from `widget.ts` (one small interface; a codegen pipeline isn't worth it). Each has a header comment pointing at the TS file, and `version` is checked so an old widget degrades gracefully. A shared fixture `packages/types/fixtures/widget-summary.json` is used by Swift previews, Kotlin previews and a web check so all three decode the same sample.

## 3. iOS (apps/ios)

- Hand-writing `.xcodeproj` is fragile, so default to **XcodeGen** (`project.yml` committed, `.xcodeproj` gitignored). Targets: `PCC` (SwiftUI host app) and `PCCWidgetExtension`, iOS 17+.
- Shared App Group + Keychain access group `group.<prefix>.pcc`. Host app: setup screen (API URL + token, paste the setup string, "Test connection"), writes to the shared keychain, then `WidgetCenter.reloadAllTimelines()`.
- Widget: `TimelineProvider` fetches `/api/widget/summary` with the bearer header, requests a refresh ~15 min out (`.after`), caches the last good snapshot in the App Group so failures render stale-with-badge, not blank. Families: `systemSmall/Medium/Large`, `accessoryCircular`, `accessoryRectangular`. `widgetURL` / per-row `Link` deep-links into the PWA URL.
- Limitation: iOS does not guarantee 15 min; WidgetKit budgets refreshes, real cadence is roughly 15–60 min.

## 4. Android (apps/android)

- Kotlin, Gradle Kotlin DSL, minSdk 26, Compose + **Glance** (`glance-appwidget`), `SizeMode.Responsive` for small/medium/large.
- `PeriodicWorkRequest` (WorkManager) every 15 min (platform minimum) plus refresh on app open; updates via `updateAll`. Last good payload cached in app storage (no secret in it).
- Token + URL in `EncryptedSharedPreferences`. That library is deprecated upstream but works and is what you asked for; I'll hide it behind a small `SecretStore` interface so it can be swapped.
- Setup activity in the host app (URL + token + test). Tap → `Intent.ACTION_VIEW` on the PWA URL.
- Gradle wrapper included; no keystore or `local.properties` committed.

## 5. HUD look ("engine HUD", original)

Design tokens written once in `Tasks/widgets-design.md`, then ported to CSS / SwiftUI / Glance:

- Panel: deep navy glass (≈ `oklch .15 .025 268` at 80–88% alpha), 1px electric-cyan edge, soft inner glow. Light mode: a frosted steel variant with dark text so contrast stays ≥ 4.5:1; status colors reuse `--status-*`.
- Texture: faint hex/grid pattern drawn as vector/Canvas (scales, no bitmap).
- **Core gauge**: ring of tick marks + arc segmented per project; monospace `UP/TOTAL` in the center; glow green/amber/red from `overall`.
- Rows: monospace labels (`SYS`, `LAT 142ms`, `DEPLOY READY`), L-shaped corner brackets per row, thin scan line.
- Scan lines are static frames in widgets (OSes don't allow continuous animation), CSS-animated in the PWA only, and off under `prefers-reduced-motion`.
- Sizes: small = core + count; medium = core + 3 rows; large = core + up to 6 rows; lock-screen accessory = mini gauge + `3/4`.
- The PWA dashboard gets the same panel/bracket/gauge treatment (CSS variables + `packages/ui` additions, no behavior change). Nothing derived from any film's logos, characters or UI.

## 6. Git, secrets, docs

Branch `feat/pwa-widgets`; small commits, each type-checking before the next:

1. types: widget contract + fixture
2. web: widget token lib + admin routes
3. web: `GET /api/widget/summary` + proxy allowlist
4. web: Settings "Widget access" card
5. web: manifest, icons, layout meta, proxy allowlist for PWA files
6. web: service worker, offline page, query persistence, install prompt
7. web: HUD theme for dashboard
8. ios: project, host app, widget
9. android: project, host app, widget
10. README: build + token sections

- Secrets: raw token is never stored server-side or logged. `.gitignore` gains `*.xcodeproj`, `xcuserdata`, `DerivedData`, `local.properties`, `*.jks`, `.gradle`, `build/`, local `.xcconfig`. No signing teams or live URLs committed (placeholder `Config.example.xcconfig`).
- README: "Widgets & PWA" — create the token in Settings, build iOS (xcodegen, set Team + App Group), build Android (Android Studio), enter URL + token on each device.
- What I can verify: `pnpm type-check`, `lint`, `build`; `curl` the endpoint with good / bad / revoked tokens; manifest/SW checks. Native apps stay **unverified until you build them** in Xcode / Android Studio, and I'll say so.
- Vercel: no new required env vars; no existing route behavior changes.

## Risks

- `proxy.ts` runs on Edge (no `node:crypto`); token hashing/verification happens in the route handler (Node), not in the proxy.
- Sheets quota (60 reads/min): summary does 2 reads (`projects`, recent `ping_logs`); add a ~30 s in-memory cache so widget bursts don't hit it.
- iOS App Groups on a physical device require an Apple ID/team; the simulator doesn't.
- Android's 15-min WorkManager floor; Doze can delay it further.

## Questions (answer these and I'll start)

1. **Token model**: store only the hash and show the token once (recommended), or store plaintext so Settings can re-display it?
2. **Identifiers**: iOS bundle ID prefix and Android `applicationId` (e.g. `com.<you>.pcc`)? Painful to change after signing/installing.
3. **Vercel deploy state**: add `deploy_state` columns written by the cron (recommended; one sheet schema change), or live-fetch with a short cache (no schema change, slower)?
4. **iOS project format**: XcodeGen `project.yml` (recommended) or a committed `.xcodeproj`?
5. **Default PWA URL** in the apps: `https://pcclongcelot.vercel.app` (from `.env.example`)?
