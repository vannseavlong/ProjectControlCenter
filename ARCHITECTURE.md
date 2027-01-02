# Project Control Center — Architecture & Runtime Guide

This doc explains how the pieces actually connect right now, checked directly against the
source — not what the original plan proposed. See [project-control-center-plan.md](./project-control-center-plan.md)
for the original design rationale and phased build order.

> Checked against the code and the GitHub Actions history on 2026-12-24. "Unknown" means it could not be checked from the repository.

## 1. How the pieces connect

```mermaid
flowchart TB
    subgraph devices["Your devices"]
        UI["Next.js UI: Dashboard, Portfolio, Backend, Frontend, Agents, Voice, Settings"]
        Widget["iOS and Android widgets"]
    end
    subgraph vercel["Vercel: apps/web"]
        API["API routes"]
    end
    Cron["GitHub Actions: health-check-cron.yml<br/>every 4 hours, or by hand"]
    DB[("Admin Google Sheet<br/>projects, ping_logs, agents,<br/>command_queue, settings, portfolio, devices, run_signals")]
    Services["Your backends and frontends"]
    VercelAPI["Vercel API"]
    subgraph local["Each of your computers"]
        Bridge["agent-bridge daemon"] --> CLI["Claude Code or Codex<br/>up to 3 at once"]
        Bridge --> Local[("SQLite in ~/.pcc")]
        Desktop["Desktop app (macOS)"] <-->|"private socket, live"| Bridge
    end

    UI <-->|"session cookie, polled every 45 s"| API
    Widget -->|"widget token"| API
    Daily["Daily portfolio update"] -->|"update-only key"| API
    Cron -->|"CRON_SECRET"| API
    API <-->|"longcelot-sheet-db"| DB
    API -->|"health, wake, reachability"| Services
    API -->|"deploy state, only with a Vercel project ID"| VercelAPI
    Bridge <-->|"claims commands, writes results"| DB
```

Every arrow exists in code. Whether `agent-bridge` is running on any computer today is unknown.

## 2. Hosting: is Vercel enough, or do I need a separate backend?

**Vercel alone is enough for everything except talking to your agents.**

- **Portal (`apps/web`)** — a normal Next.js app. Deploy it to Vercel like any other Next.js
  project. Its "API routes" (`/api/projects`, `/api/agents`, `/api/cron/health-check`, etc.) run
  as Vercel serverless/edge functions — there's no separate Express server or container to stand
  up.
- **Database** — not Postgres/Mongo, it's a Google Sheet accessed through `longcelot-sheet-db`. No
  database server to host either.
- **Cron** — the one place a "separate backend" shows up, but it's not a backend, it's GitHub
  Actions. Vercel Cron's free tier only runs daily. The job runs every 4 hours, see §5.
- **The one genuine exception: `agent-bridge`.** Vercel's serverless functions have no access to
  *your* laptop's filesystem, and can't run a long-lived process. Anything that needs to act on
  local project files (Claude Code executing inside a project directory) structurally cannot run
  on Vercel — see §3.

So: **one Vercel deployment + one free GitHub Actions workflow** covers monitoring and the whole
portal UI. You only need something running outside Vercel once you want the Agent Staff feature
to actually execute commands.

## 3. Where agent-bridge runs, and how

By design (plan §4.4, Option A) it's a **small daemon that runs on your own machine**, not on
Vercel — this is the intentional bridge between the hosted portal and your local filesystem,
since Vercel can't reach either.

The daemon is built, see [apps/agent-bridge/README.md](./apps/agent-bridge/README.md). It runs on every computer you
use, and each agent is assigned to one of them. An agent that needs approval waits for your answer, unless it has full
access. The flow:

```mermaid
sequenceDiagram
    participant You as You (Voice/Text console)
    participant Web as apps/web API
    participant Q as command_queue (Sheet)
    participant Bridge as agent-bridge (local)
    participant CLI as Claude Code CLI

    You->>Web: POST /api/agents/:id/message
    Web->>Q: insert row (status: pending)
    Bridge->>Q: poll for pending commands of its own agents
    Bridge->>Q: claim row (status: in_progress)
    Bridge->>CLI: run in agent.local_project_path,<br/>instruction as the prompt
    opt needs approval
        CLI-->>Bridge: question
        Bridge->>Web: question in its devices row
        You->>Web: allow once or deny
        Web->>Bridge: run_signals row, read within about 10 s
    end
    CLI-->>Bridge: stdout / result
    Bridge->>Q: write status: done/failed + result
    Web->>Q: read result, show it in the UI
```

Running it day to day means:

- It needs the **same Google Sheets credentials** as `packages/db` (it never depends on `apps/web`) — no separate credential set.
- It must be **kept running continuously** for agent execution to work at all — if it's not
  running, commands stay `pending`. The README describes the `launchd` setup that was chosen.

## 4. Environment variable setup, step by step

Two `.env.example` files exist on purpose (`packages/db/.env.example` and
`apps/web/.env.example`) because Sheets credentials and Render/Vercel credentials are different
concerns — but **Next.js only loads env files from `apps/web/`**, not sibling packages, so
several values have to be duplicated into `apps/web/.env` even though they're conceptually "the
db package's" variables.

1. **Google Cloud project** — in [console.cloud.google.com](https://console.cloud.google.com),
   enable the Sheets API and Drive API, then create an OAuth 2.0 Client ID. Put the values in
   `packages/db/.env`:
   ```
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   GOOGLE_REDIRECT_URI=http://localhost:3000/auth/callback
   ```
2. **Create the admin Google Sheet** and copy its ID into `ADMIN_SHEET_ID` (same file).
3. **Run the one-time OAuth consent flow**: `pnpm --filter @pcc/db db:sync` (this is
   `lsdb sync`). It walks you through browser consent and writes
   `packages/db/.lsdb-tokens.json`. Copy the `refresh_token` value out of that file into
   `ADMIN_OAUTH_REFRESH_TOKEN`.
4. **Mirror into `apps/web/.env`** — copy `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `GOOGLE_REDIRECT_URI`, `ADMIN_SHEET_ID`, and `ADMIN_OAUTH_REFRESH_TOKEN` in verbatim. This is
   the step that's easy to miss — the API routes run in the `apps/web` process and won't see
   `packages/db/.env` at all.
5. **Render + Vercel tokens** — generate `RENDER_API_KEY` (Render account settings) and
   `VERCEL_API_TOKEN` (Vercel account settings), add both to `apps/web/.env`.
6. **Auth gate for the portal itself** — this is a *separate* Google OAuth Web Client from step 1
   (used for logging into the portal, not for Sheets access):
   ```
   GOOGLE_OAUTH_CLIENT_ID=
   GOOGLE_OAUTH_CLIENT_SECRET=
   GOOGLE_OAUTH_REDIRECT_URI=http://localhost:3000/api/auth/google/callback
   AUTH_ALLOWED_EMAIL=          # the one email allowed to sign in
   AUTH_PASSWORD_HASH=          # generate: see the node one-liner in apps/web/.env.example
   AUTH_SESSION_SECRET=         # generate: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
7. **`CRON_SECRET`** — any random string. Set it in three places: `apps/web/.env` locally, your
   Vercel project's environment variables (production), and as a **GitHub repo secret** (see step
   8).
8. **Deploy `apps/web` to Vercel** — set every `apps/web/.env` variable above in the Vercel
   project's Environment Variables settings (Production, and Preview if you want preview deploys
   to work too).
9. **Wire up the GitHub Actions cron** — in the GitHub repo's Settings → Secrets, add:
   - `CRON_SECRET` — same value as step 7/8
   - `PORTAL_URL` — your deployed Vercel URL (e.g. `https://your-app.vercel.app`)

   No code changes needed — `.github/workflows/health-check-cron.yml` already reads both secrets.
10. **Agent-bridge** needs its own `.env` with the same Sheets credentials, see its README.

## 5. The health check

`GET /api/cron/health-check` (`apps/web/src/lib/health-check.ts`), called with `Authorization: Bearer CRON_SECRET`.

| Step | Limit |
|---|---|
| Read the project list | 10 s |
| Ping all backends and frontends at the same time | 20 s per project |
| Write ping logs in one call, then backend statuses, then frontend states, one at a time (sheet quota) | 8 s per write |
| Everything | 50 s. Vercel stops the function at 60 s |

- What was not written is listed in `skipped` or `errors`. If no backend could be recorded, the run returns 500.
- In production the route refuses to run without `CRON_SECRET`.
- **History:** 89 of the 100 runs before 2026-12-24 failed. All nine failures read in detail were the 60 s limit,
  because projects were pinged one after another. GitHub also started the job every 3 to 8 hours instead of every
  10 minutes, so it never kept a Render service awake. The schedule was switched off on 2026-12-23
  and came back on 2026-12-24, every 4 hours, after two production runs recorded all 7 backends (the first took 23 s).
  It keeps statuses current, it does not keep services awake.

**What a status means.** `up`: answered. `sleeping`: timed out, or Render refused the
wake-up with a 429. Usual for a free Render service, but it can also be broken. `down`: answered with an error or refused. `unknown`: never checked, or the last check is older than
12 hours (`STALE_AFTER_HOURS` in `lib/freshness.ts`). When a ping is newer than the stored status, the ping wins.

**Old pings.** After its other work, the scheduled check deletes pings older than 30 days (`PING_RETENTION_DAYS` in
`lib/ping-stats.ts`) from the sheet. The screens use the last 14 days.

**Paused backends.** The owner can pause a backend (`projects.paused`). "Wake all", the widget's wake and the
scheduled check never call it, it shows as "paused", and it is left out of the dashboard counts, warnings and
widgets. Resume it to bring it back. The first pause adds the `paused` column to the sheet. Editing a paused
backend does not call it either.

## 6. Feature status, 2026-12-24

| Feature | Status | Evidence |
|---|---|---|
| Sign-in: password or Google, one allowed email | Built | `apps/web/src/proxy.ts`, `api/auth/**` |
| Project, agent and settings records | Built | `api/projects`, `api/agents`, `api/settings` |
| Backend health check, wake one, wake all, pause | Built. Scheduled runs mostly failed before this change | §5 |
| Frontend status | Works by plain URL check. In the successful runs read, all 19 frontends used it and none reported a Vercel deploy state | Run logs of 2026-12-20 to 2026-12-22 |
| Stale statuses shown as unknown | Built 2026-12-24 | `lib/freshness.ts`, `lib/ping-stats.ts` |
| Portfolio overview | Built 2026-12-24. Needs its sheet tab created once from the page | `app/(app)/portfolio` |
| Daily portfolio update | Built 2026-12-25. Needs the owner to create the update key in Settings. A scheduled Claude task outside this repository sends the updates | `api/portfolio-sync`, `api/portfolio-key`, `lib/portfolio-key.ts` |
| SEO score, thumbnails, drag to reorder | Built | `lib/seo-analyzer.ts`, `lib/og-image.ts`, `api/projects/reorder` |
| Installable app with offline copy | Built | `public/sw.js`, `lib/offline.ts` |
| Widget API, iOS and Android widgets | API built and tested. Use on real phones: unknown | `api/widget/**`, `apps/ios`, `apps/android` |
| Agent messages from the portal | Built: message route, queue, result polling, daemon. In use: unknown | `api/agents/[id]/message`, `apps/agent-bridge` |
| Several computers, agent status, parallel agents | Built 2026-12-29. Not yet run against the production sheet | `apps/agent-bridge`, `lib/devices.ts`, `api/devices` |
| Allow, deny or stop an agent from the portal | Built 2026-12-29. Not yet run against the production sheet | `api/run-signals`, `apps/agent-bridge/src/runtime.ts` |
| Live agent output | On the computer only: in the desktop app, or `pnpm --filter @pcc/agent-bridge watch` | `packages/protocol`, `packages/local-db` |
| Desktop app: conversations, approvals, menu bar, notifications | Built 2026-12-30, macOS only. Used with the production sheet | `apps/desktop` |
| Own copy of a project per agent: changes, commit, merge | Built 2026-12-30, desktop app only | `apps/agent-bridge/src/worktrees.ts`, `changes.ts` |
| Goals: a manager agent plans, others work in parallel, the owner merges | Built 2026-12-30, desktop app only | `apps/agent-bridge/src/goals.ts`, `goal-prompts.ts` |
| Several accounts per computer, waiting at a usage limit, handoff between accounts | Built 2026-12-30, desktop app only | `apps/agent-bridge/src/accounts.ts`, `handoff.ts` |
| Codex agents | Built 2026-12-30 against Codex 0.180.0 with a simulated model. Never used with a real OpenAI account | `apps/agent-bridge/src/codex-provider.ts` |
| Usage per account, last 7 days | Built 2026-12-30, from what the vendor reports at the end of a run. Runs without a report are counted and named | `accounts.ts`, `packages/local-db` |
| Desktop app: project folders, a manager that makes its own sub-agents, the team as a tree | Built 2027-01-02, not released yet. Replaces the command bar and voice, which the owner dropped for the desktop | `apps/agent-bridge/src/goals.ts`, `apps/desktop/src/components/AgentTree.tsx`, `lib/team.ts` |
| Desktop app starts its runtime by itself, says why it could not, renews the Google sign-in in the browser | Built 2027-01-02, released in `desktop-v0.3.0`. Not tried with a real Google account | `apps/desktop/src/components/StartRuntime.tsx`, `apps/agent-bridge/src/sign-in.ts` |
| Mac app updates itself: checks GitHub every 4 h, notifies, installs signed versions | Built 2027-01-02, released in `desktop-v0.3.0` | `apps/desktop/src-tauri/src/update.rs`, `apps/desktop/scripts/make-update.mjs` |
| Mac app as a download: release from a tag, Download page | Built 2026-12-30. First release: `desktop-v0.2.0`, 2026-12-30. Installing it from the portal is not confirmed yet | `.github/workflows/desktop-release.yml`, `lib/desktop-release.ts` |
| Windows app | Not built, task PCC-25 | |
| Gemini agents | Not built. Google allows it with an API key only, not with a Google login | |
| File viewer and terminal in the desktop app | Built 2026-12-30 | `apps/agent-bridge/src/files.ts`, `apps/desktop/src-tauri/src/terminal.rs` |
| Sandbox for agents' commands | Built 2026-12-30, not for full access | `apps/agent-bridge/src/sandbox.ts` |
| Modes for agents (Manual, Accept edits, Plan, Auto), and critical actions that always ask | Built 2027-01-02, not released yet. Codex: Plan and Auto only, without the rules for critical actions | `apps/agent-bridge/src/gate.ts`, `apps/desktop/src/components/ModePicker.tsx` |
| Remote terminal | Not built, design only | `Tasks/agent-bridge.md` §7 |
| Render and Vercel tokens typed in Settings | Saved but never read. The code uses environment variables | `lib/env.ts` |
| Alerts | Not built | |
| Money, growth numbers, founder hours | Not built | §7 |

## 7. Metrics: source, use and gaps

| Metric | Source | Decision it supports |
|---|---|---|
| Backend status and failure streak | `projects`, `ping_logs` | Fix or wake a service |
| Success rate, average response, 14 days, timeouts left out of the average | `ping_logs` | Move or upgrade hosting |
| Frontend live | Live check from the dashboard | Fix a site |
| Computer online (seen in the last 90 s), agent running, waiting for an answer or needs you | `devices` tab, written by each bridge | Answer an agent, start a bridge |
| Portfolio status, health, milestone, blocker | `portfolio` tab, entered by the owner or the daily update. The page shows the date of each | Continue, improve, pause or stop |
| Portfolio priority, decision, decision due | `portfolio` tab, entered by the owner only, with a review date | Continue, improve, pause or stop |

| Not available yet | How to collect it |
|---|---|
| Failed deploys | Fill in each frontend's Vercel project ID and confirm `VERCEL_API_TOKEN` |
| Cash collected, costs, contribution | Read each project's own ledger once it exists; keep estimated, invoiced and collected apart |
| YouTube and Growth Ops numbers | Read them from Growth Ops, do not copy them by hand |
| Founder hours | One weekly number per project, entered at the review |

Missing values are shown as missing, never as zero. The follow-up tasks are in `Tasks/1-backlog/PCC-later.md`.
