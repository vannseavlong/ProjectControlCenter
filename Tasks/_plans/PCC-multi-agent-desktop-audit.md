# PCC multi-agent desktop: technical audit and proposal

Date: 2026-12-28. Audited: `origin/main` at `dbcaff4`. Status: approved 2026-12-29. Phases 0 to 6 are in `Tasks/4-testing` (PCC-17 to PCC-23), without Gemini.

Evidence labels: **tested** (run during this audit), **code** (read in the source), **docs** (vendor page), **unverified**.

## Summary

- **Evolve, don't rewrite.** The web app, mobile widgets, data layer and UI kit stay. The bridge becomes the local agent runtime.
- **The agent path is not ready for parallel work.** It runs one command at a time for the whole computer, streams nothing, and runs without permission prompts. Its queue claim is unsafe when two bridges run.
- **Agent state needs a local database.** Google Sheets stays for projects, agents, settings and monitoring.
- **Desktop: a Tauri window over a separate Node runtime.** Closing the window must not stop agents.
- **Order: Claude Code first, then Codex, then others.** One provider working end to end proves the design.

Baseline of `origin/main` (**tested**): type-check, lint (1 warning), 169 tests and the build all pass. None of the tests cover `apps/agent-bridge`.

## 1. Existing architecture map

```mermaid
flowchart LR
  subgraph Cloud
    Web["apps/web on Vercel<br/>UI + API routes"]
    Sheet[("Google Sheet<br/>6 tables")]
    Cron["GitHub Actions<br/>every 4 h"]
  end
  subgraph Phones
    W["iOS and Android widgets"]
  end
  subgraph Mac["Your computer"]
    B["apps/agent-bridge"] --> C["claude -p, one at a time"] --> R["project folder"]
  end
  W -->|widget token| Web
  Cron -->|CRON_SECRET| Web
  Web <--> Sheet
  B <-->|polls every 10 s| Sheet
```

| Package | Role | Verdict |
|---|---|---|
| `apps/web` | Next.js 16 UI and API, password or Google sign-in | Keep |
| `apps/agent-bridge` | Local daemon, about 590 lines | Refactor into the runtime |
| `apps/ios`, `apps/android` | Status widgets, about 1,450 lines | Keep unchanged |
| `packages/db` | Typed Sheets access through `longcelot-sheet-db` | Keep for low-frequency data |
| `packages/ui` | 23 presentational components, no Next.js imports | Reuse in desktop |
| `packages/types` | Shared types, no runtime dependencies | Extend |
| `packages/config` | TypeScript, ESLint and Tailwind presets | Reuse |

## 2. Existing feature inventory

| Feature | State | In the new product |
|---|---|---|
| Project records, health checks, wake, pause | Working | Keep. Projects become the root of agent trees |
| Frontend status, SEO score, thumbnails, reordering | Working | Keep in web |
| Portfolio overview and daily update | Working | Keep in web |
| Widgets, PWA, offline copy | Working. Real-phone use unverified | Keep. `/api/widget/summary` must not change |
| Agent staff: create, edit, pause, fire, delete | Working | Extend into agent profiles |
| Agent messages through the queue | Built | Keep as the remote path; desktop uses the runtime directly |
| Voice console | Built, limited (section 4) | Refactor |
| Agent activity feed | Placeholder text only | Build |
| Bridge online indicator | Bridge writes a heartbeat, no page shows it | Build |
| Several computers, remote terminal | Design only | Several computers in phase 1; remote terminal last |
| Hierarchy, worktrees, approvals, providers, accounts, terminal, file explorer | Do not exist | Build |

## 3. Agent bridge capability assessment

| Needed | Today | Gap |
|---|---|---|
| Multiple providers | `claude` only | Provider interface |
| Multiple accounts | Uses whichever login the CLI has | Account profiles |
| Concurrent agents | One command at a time; a 10-minute job blocks all others | Scheduler with limits |
| Persistent sessions | Yes, one `claude_session_id` per agent | Extend to many sessions |
| Separate working folders | Agents given the same path share it | Worktree manager |
| Live output | None, only the final result, cut at 40,000 characters | Event stream |
| Process control | Start and timeout only | Interrupt, stop, resume |
| Recovery | Re-runs interrupted commands from the start | Resume the session, or ask |
| Approvals | None: always `bypassPermissions` | Approval requests |

**Worth keeping:** launch and result parsing, resume with fallback for expired sessions, graceful shutdown, structured logs, active-agent checks.

### Defects to fix before adding concurrency

1. **Two bridges can run the same command (tested).** `claimNextPending()` is described as atomic, but the library reads the sheet, then overwrites the row. In 50 of 50 overlapping attempts, both callers were told they had won.
2. **Edits can be lost (tested).** An update rewrites the whole row. When one process changed `brief` while another changed `last_active`, one change was lost in 50 of 50 overlapping attempts. The portal and bridge both write `agents` rows.
3. **Starting a second bridge restarts the first one's work (code).** Startup recovery requeues every `in_progress` row, including those running on another computer.
4. **A timeout loses the session (code, docs).** The bridge sends SIGTERM and discards output without saving a session ID. Claude Code records no result on SIGTERM; its docs say to send SIGINT to end a turn.
5. **Every agent has full access (code).** Anyone who can sign in to the portal or write to the sheet can run commands on the computer.

The race tests used the real library code with a simulated sheet and 20 ms delays. They show what happens when calls overlap, not how often that occurs.

**Decision:** the bridge is the right foundation. Its Sheets poller becomes one input to the runtime.

## 4. Voice console assessment

| Area | Today | Change |
|---|---|---|
| Speech input | Browser speech API, US English only | Not dependable in Tauri's macOS window. Put it behind an interface, then choose native or cloud speech |
| Long dictation | Each result replaces the text box, so earlier sentences can disappear (**code**) | Accumulate final results |
| Speech output | Google voices per agent, browser voice as fallback | Reuse. Speak a short summary, not the full markdown |
| Speed | 10 s bridge poll plus 3 s page poll | Direct event stream on desktop |
| History | In page memory only | Store in the local database |
| Switching agents | Stops waiting, so the reply never appears | Per-agent threads |
| Scope | One agent, plain messages | Command router: "pause QA", "what is blocked?" |

Voice commands that change something should show what was understood. Destructive ones need a click.

## 5. Data persistence assessment

**Sheets cannot carry agent activity.** Besides the races above, it has a default limit of 60 reads per minute per Google identity, and everything here shares one identity. An idle bridge uses about 12 reads a minute and one waiting voice console about 20. Two consoles and a bridge nearly fill the limit before any dashboard loads. Cells also hold only about 50,000 characters.

**SQLite fits (tested on this Mac):** 20,000 separate event writes took 0.2 seconds. When two connections claimed the same job one after the other, only one succeeded.

| Entity | Store | Note |
|---|---|---|
| Projects, ping logs, portfolio, settings | Sheets | Unchanged |
| Agent profiles | Sheets | Extend `agents`: parent, role, provider, model, device |
| Devices | Sheets | New. Each bridge writes only its own row |
| Remote commands | Sheets | Keep `command_queue`. Only the agent's assigned computer may claim |
| Providers, accounts, models | SQLite | Computer-specific. Never contains credentials |
| Sessions, context snapshots | SQLite | Replaces `claude_session_id`, which is imported once |
| Worktrees, tasks, task dependencies | SQLite | |
| Agent messages, execution events | SQLite | Append-only |
| Approval requests, usage records | SQLite | |

- **Files:** large logs go on disk, with a path in SQLite.
- **Ownership:** one writer per row. The runtime stops writing to `agents`, which removes the lost edits. Assigning each agent to a computer removes the double claim.
- **Backup:** task history would exist on one computer only, so phase 1 includes a daily local backup.
- **Library choice:** `better-sqlite3`, because Node's built-in SQLite still prints an experimental warning on the installed Node 24.

## 6. Desktop architecture proposal

```mermaid
flowchart TB
  subgraph Desktop["apps/desktop"]
    UI["React UI built with Vite"] <--> Shell["Tauri shell<br/>windows, tray, notifications"]
  end
  subgraph Runtime["Local runtime, evolved from agent-bridge"]
    API["Local API"] --> Orch["Orchestrator"]
    Orch --> Exec["Execution<br/>processes, worktrees, terminals"]
    Orch --> DB[("SQLite")]
    Exec --> Prov["Provider adapters"]
    Sync["Sheets sync"] --> Orch
  end
  Shell <-->|private local socket| API
  Prov --> CLIs["claude, codex, ..."]
  Sync <--> Sheet[("Google Sheet")]
  Web["Web app"] <--> Sheet
```

| Boundary | Owns | Must not |
|---|---|---|
| 1. Web | Monitoring, remote messages, project records | Touch local files or processes |
| 2. Desktop | Windows, tray, notifications, display | Start agents or hold agent state |
| 3. Execution | Processes, terminals, worktrees | Decide what work happens |
| 4. Orchestration and context | Tasks, dependencies, messages, approvals, snapshots | Know provider details |
| 5. Provider adapters | Translating each vendor's protocol | Leak vendor formats upward |

Boundaries 3 to 5 are modules in one local process. A hosted orchestration service would add cost and risk with no benefit for one user.

**Main choices**

- **Tauri over Electron.** The runtime is a separate Node process either way, so the shell can be thin. Costs: some Rust, and Safari's engine on macOS. Switch to Electron only if the terminal or graph performs badly in phase 2.
- **A new Vite UI.** The existing pages depend on Next.js routing and server routes. `packages/ui`, the theme and types are shared; the theme variables move out of `apps/web` into a shared package.
- **A private socket, not a network port.** Tauri relays messages, so a web page in your browser cannot reach the runtime.
- **Packaging.** Ship Node with the runtime files. **Tested:** `node-pty` 1.1.0 failed here because its helper file was not executable, and worked after `chmod +x`. The build must set that and sign the helper.

**New packages**

| Package | Contents |
|---|---|
| `packages/protocol` | Messages between desktop and runtime |
| `packages/local-db` | SQLite schema and migrations |
| `packages/theme` | Shared colours and tokens |

`CLAUDE.md` currently limits the bridge to `db` and `types`, so that rule needs updating.

### Mapping the reference screenshot

| Screen area | Needs |
|---|---|
| Agent tree and status counts | Agent hierarchy, session state |
| Prompt box on each card, chat panel | Event stream, message history |
| Dependencies & Flow | Tasks and dependencies |
| Worktree and Files tabs, changed-file count | Worktree manager, Git status |
| Tests tab | Commands configured per project |
| Bottom agent tabs | Open sessions |
| Percentages | Completed tasks divided by total |

- **Percentages:** agents do not report reliable progress. With no tasks, show no number, following the repo's rule against invented values.
- **Name:** keep PCC. "Codex" in the image is OpenAI's product name.

## 7. Multi-provider and multi-account proposal

Each adapter offers the same operations: start, resume, send, interrupt, stop, and a stream of common events (text, tool use, approval, usage, finished, error). It also declares what it cannot do, so the UI can hide it.

| Provider | Connection | Accounts | Order |
|---|---|---|---|
| Claude Code | Extend the current launch code with streaming JSON | A `CLAUDE_CONFIG_DIR` per account; login is separate on macOS too (**docs**) | 1 |
| Codex | `codex app-server` over standard input/output, with threads, interrupt and approvals (**docs**). Not installed here | A `CODEX_HOME` per account, using file-based credentials (**docs**) | 2 |
| Gemini | `gemini --acp`. Not installed here | API key | 3 |

**Account rules**

- Each account signs in through the vendor's own tool. PCC stores a name and folder, never tokens.
- Anthropic forbids developers from collecting Claude.ai credentials or routing other people's requests through subscription plans. It allows a person to sign in to the unmodified Claude Code program with their own subscription (**docs**).
- Google's Gemini CLI terms call using its services through third-party software with the Google login a violation. An API key is a supported way to sign in. Checked 2026-12-30; the owner chose to leave Gemini out for now.
- **Do not rotate accounts automatically when a limit is reached.** Anthropic says its limits assume ordinary individual use. I found no rule naming rotation, but it is a risk to your accounts. Pause, show the limit, and let you choose another account or an API key with a budget.

**Changing model or account** uses a handoff, because sessions do not move between vendors or account folders. The runtime saves a snapshot: goal, decisions, files changed, commit, open questions and next step. The new agent starts from that. Some context is lost, so the snapshot is shown before switching.

## 8. Agent orchestration architecture

**The runtime controls work; agents request it.** A project manager agent gets a small set of tools through a local MCP server: propose tasks, delegate, message an agent, report a result, ask you. The runtime checks limits and records each action.

- **Two structures:** the hierarchy says who delegates to whom; task dependencies say what must finish first. Circular dependencies are rejected.
- **Task states:** draft, ready, running, waiting for approval, blocked, review, done, failed, cancelled.
- **Messages:** structured, addressed and stored. Agents do not read each other's full transcripts.
- **Worktrees:** one per writing task, on its own branch. Read-only agents may share one. Removal is refused while there is uncommitted work.
- **Merging:** always reviewed by you. Agents never push or merge to `main`.
- **Recovery:** after a crash, check whether the process is still alive, resume its session if possible, otherwise mark it interrupted and ask. Never repeat it silently.

**Starting limits:** 3 agents at once, 2 levels below the project manager, a budget per task, and one Stop All button.

**Approvals:** agents may read and edit inside their worktree. Shell commands outside an allowed list, network access, pushes and anything outside the worktree need approval. Full access becomes a per-agent choice with a visible warning. Worktrees prevent edit conflicts but are not a security sandbox.

## 9. Migration and backward compatibility

1. Bring local `main` up to date. This checkout is 22 commits behind.
2. Only add sheet columns and tables; never rename or remove. Copy the sheet before `db:sync`.
3. Keep the web API, widget contract and `command_queue` format unchanged.
4. Import existing agents by their current ID. Existing agents become top-level.
5. Assign each agent to a computer. Unassigned agents do not run and show a warning.
6. Keep the old bridge mode behind a setting for one phase. Never run both modes for the same agent.
7. Existing agents move from full access to approvals. This is the one deliberate behaviour change. Commands sent from the web may then wait for approval on the desktop.

| Reuse | Refactor | New |
|---|---|---|
| Web app, API, auth, cron | Bridge loop, queue and recovery | Desktop app |
| Widgets and mobile apps | Claude launch code | SQLite store, local API |
| `packages/ui`, `types`, `config` | Voice console | Orchestrator, worktrees, approvals |
| Sheets access | Theme location | Provider adapters, terminal, file explorer, graph |

## 10. Phased roadmap

| Phase | Delivers | Done when | Size |
|---|---|---|---|
| 0. Make safe | Update checkout, bridge tests, fix the five defects, computer assignment, bridge online badge | Two bridges never run the same command | Small |
| 1. Runtime | SQLite, streaming, parallel sessions, interrupt, resume, approvals, local API | 3 agents run in parallel and survive a runtime restart | Large |
| 2. Desktop | Tauri app, agent tree, chat, status, approvals, tray | You can run a day's work without the web console | Large |
| 3. Worktrees and tools | Worktree manager, changes view, file explorer, terminal | Two agents edit one repo without conflict | Medium |
| 4. Orchestration | Project manager agent, tasks, dependency graph, limits | One goal is split, run and reviewed end to end | Large |
| 5. Accounts and Codex | Account switching, Codex adapter, handoff, usage | A task moves from Claude to Codex and continues | Medium |
| 6. Voice and more providers | Voice command router, better speech input, Gemini | Main actions work by voice, with confirmation | Medium |
| 7. Remote live control | Encrypted live view from the web, using `secure-terminal-spec.md` | Outside review passed | Large, optional |

Each phase is usable alone. Phases 0 and 1 improve the current web console even if the desktop app is never built. Until phase 3, parallel agents must use different folders.

### Main risks

| Risk | Response |
|---|---|
| Vendor protocols change | Pin tested versions, record sample sessions as tests |
| Parallel agents use up plan limits quickly | Low default concurrency, visible usage, budgets |
| Agents run harmful commands or follow malicious text in a repo | Approvals, restricted paths, sandbox evaluated in phase 3 |
| Scope is very large | Stop and review after phase 2 |

## Decisions (owner, 2026-12-29)

1. **Approvals by default:** yes. Every task shows whether it is running or waiting for an answer.
2. **Several computers:** yes. Any computer that connects and signs in can run agents, starting with two laptops.
3. **At an account limit:** pause and ask.

## Sources

- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [Claude Code authentication](https://code.claude.com/docs/en/authentication)
- [Claude Code programmatic use](https://code.claude.com/docs/en/headless)
- [Codex app-server](https://developers.openai.com/codex/app-server)
- [Codex authentication](https://developers.openai.com/codex/auth)
- [Gemini CLI ACP mode](https://geminicli.com/docs/cli/acp-mode/)
- [Gemini CLI terms](https://www.geminicli.com/docs/resources/tos-privacy)
- [Tauri: Node.js as a sidecar](https://v2.tauri.app/learn/sidecar-nodejs/)
