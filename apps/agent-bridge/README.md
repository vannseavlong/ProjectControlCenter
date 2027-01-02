# agent-bridge

The local daemon described in [project-control-center-plan.md](../../project-control-center-plan.md) §4.4 (Option A)
and §10, and in [Tasks/agent-bridge.md](../../Tasks/agent-bridge.md). This is Phase 4 of the build plan — **the
daemon is fully built and working**, not a scaffold: it polls `command_queue`, executes instructions with the Claude
Code CLI, and writes results back to the row. The portal side is built too.

## What it does

The portal runs on Vercel and can't reach your files or run the Claude Code CLI. This process runs on each of your
computers instead, one per computer.

1. **Start.** Checks that the Claude CLI can ask for approval, adds missing tabs and columns to the sheet, and registers
   this computer. Exits if any of that fails, or if a bridge already runs here.
2. **Interrupted work.** Agents that outlived a killed bridge are stopped. Commands of this computer that were cut off
   are marked `failed` with an explanation. They are never repeated on their own.
3. **Every 10 s** it takes `pending` commands of `active` agents assigned to this computer, oldest first, and starts
   agents while fewer than three work. A result the sheet refuses is kept on this computer and written later.
4. **Questions.** An agent that needs approval waits. The question goes to the portal, and to clients on this computer.
   While agents are active, each poll also reads the portal's answers (`run_signals`): allow, deny or stop.
5. **Every 30 s** it reports that the computer is online, and what each agent is doing.
6. **Stop.** On `SIGINT` or `SIGTERM` working agents finish first, and waiting ones are ended with their conversation
   kept. A second signal ends everything.

Two agents never work in the same folder, or in a folder inside the other's. The second message waits. An agent with its
own copy of the project (a Git worktree in `~/.pcc/worktrees`, made in the [desktop app](../desktop/README.md)) works
there instead, so it can run next to the others. Which agent has one is known only on this computer.

The bridge runs Git in folders that agents can edit, so it starts nothing from them: `src/git.ts` turns off hooks, file
monitors and external diff programs, and does not trust the `.git` file of a copy.

## Watching live

```bash
pnpm --filter @pcc/agent-bridge watch   # live output, and allow, deny or stop without the 10 s delay
```

It talks to the bridge over a socket in `~/.pcc` that only your user can open. The [desktop app](../desktop/README.md)
uses the same connection, see `packages/protocol`. It can also start and stop the bridge, and send messages without the
sheet: these wait in the local database until the agent, its folder and a place are free, and start before the portal's.

## What is kept on this computer

`~/.pcc/pcc.db` (SQLite, `packages/local-db`) holds runs, events, approvals, conversations and results not yet in the
sheet. Command output can contain private data, so the file is readable by your user only. A copy is made once a day in
`~/.pcc/backups`, the last seven are kept. Nothing is deleted from the database yet.

## Several computers

- Each computer creates its own id on the first run and keeps it in `~/.pcc`, together with its agents' sessions.
- In the portal, choose a computer for every agent. An agent without one can't receive messages.
- Two bridges can't take the same command, because only the agent's own computer may take it. The sheet itself can't
  guarantee this: it has no atomic update.
- **Stop every older bridge before starting this version.** Older ones take commands of any computer, and run them
  without approval.
- **Copying a home folder to another computer** (Migration Assistant, a restored backup) copies the id too. Delete
  `~/.pcc` on the new computer before starting the bridge there, or both take the same commands.
- **Windows:** run the bridge inside WSL. Directly on Windows it is untested, and can't start an npm-installed `claude`.
- Every computer and the portal share Google's limit of 60 sheet reads per minute. An idle bridge uses about 8,
  one with active agents about 14, and each open portal page 6 to 12.

## Running it locally (foreground / dev)

Needs Node 22 or newer, because of the local database.

```bash
pnpm --filter @pcc/agent-bridge dev     # tsx watch — restarts on source changes, for iterating on the daemon itself
pnpm --filter @pcc/agent-bridge start   # tsx, no watch — a single run, this is what day-to-day running uses
```

Both load `.env` via `tsx`'s `--env-file-if-exists` if present in `apps/agent-bridge/`.

### Env vars

Same Sheets/OAuth credentials as `packages/db/.env.example`, mirrored into this app's own `.env` (Node processes
don't share env across sibling packages — see the root `CLAUDE.md`'s Data layer section):

| Var | Required | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | yes | Same values as `packages/db/.env` |
| `GOOGLE_REDIRECT_URI` | yes | Same value as `packages/db/.env` |
| `ADMIN_SHEET_ID` | yes | The admin Google Sheet this daemon reads/writes |
| `ADMIN_OAUTH_REFRESH_TOKEN` | yes | Same value as `packages/db/.env` |
| `AGENT_BRIDGE_POLL_INTERVAL_MS` | no | Default `10000` (10s) |
| `AGENT_BRIDGE_MAX_PARALLEL` | no | Default `3` agents at once |
| `AGENT_BRIDGE_COMMAND_TIMEOUT_MS` | no | Default `600000` (10 min) — see "Known limitations" |
| `AGENT_BRIDGE_MAX_GOAL_TASKS` | no | Default `12` tasks in one goal |
| `AGENT_BRIDGE_TASK_TIMEOUT_MS` | no | Default `1800000` (30 min) for one run of a goal's task |
| `AGENT_BRIDGE_TASK_BUDGET_USD` | no | Default `10` for one run in a goal, counted by Claude at list prices. Codex has no such limit |
| `AGENT_BRIDGE_APPROVAL_WAIT_MS` | no | Default `43200000` (12 h) |
| `AGENT_BRIDGE_MAX_RESULT_LENGTH` | no | Default `40000` — see "Known limitations" |
| `AGENT_BRIDGE_DEVICE_NAME` | no | Name shown in the portal. Default: the computer's host name |
| `AGENT_BRIDGE_SANDBOX` | no | `off` runs agents' commands without the sandbox, see "What an agent may do" |
| `AGENT_BRIDGE_STATE_DIR` | no | Default `~/.pcc` |
| `AGENT_BRIDGE_CODEX_BIN` | no | Default `codex`. Needed only for agents on a Codex account |
| `AGENT_BRIDGE_CLAUDE_BIN` | no | Default `claude` — override only if the CLI isn't on `PATH` under that name |

None of the Sheets credential vars are re-validated in `src/config.ts` itself — `packages/db`'s `buildAdapter()`
already throws a clear `Missing required env var: X` error the first time a table is touched, which happens during
this daemon's own startup health check, so duplicating the check here would just be two places that can drift.

## Running it day-to-day: `launchd` (recommended)

A plain foreground terminal works for development but doesn't survive logout, sleep/wake weirdness, or a reboot —
and this daemon is only useful if it's actually running when a command shows up in the queue. Decision: use a
**`launchd` user agent** (macOS-native, ships with the OS, no extra dependency like `pm2` to install/update/babysit)
rather than a manual terminal or `pm2`. `pm2` is a reasonable alternative if you're already running it for other
processes, but for a single daemon on a single Mac, `launchd` needing nothing beyond a plist is the simplest thing
that actually works unattended.

Create `~/Library/LaunchAgents/io.suntel.pcc-agent-bridge.plist` (adjust `WorkingDirectory` and the `tsx`/node paths
to match your machine — run `which pnpm` and check your Node version manager's shim path if `node`/`pnpm` aren't at
the locations below):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>io.suntel.pcc-agent-bridge</string>

  <key>WorkingDirectory</key>
  <string>/Users/YOUR_USER/personal/ProjectControlCenter/apps/agent-bridge</string>

  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/pnpm</string>
    <string>start</string>
  </array>

  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <!-- Seconds to finish running agents when stopped. The default, 20, would cut it off. -->
  <key>ExitTimeOut</key>
  <integer>660</integer>

  <key>StandardOutPath</key>
  <string>/Users/YOUR_USER/Library/Logs/pcc-agent-bridge.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/YOUR_USER/Library/Logs/pcc-agent-bridge.err.log</string>
</dict>
</plist>
```

Then:

```bash
launchctl load ~/Library/LaunchAgents/io.suntel.pcc-agent-bridge.plist    # start now + on every login
launchctl unload ~/Library/LaunchAgents/io.suntel.pcc-agent-bridge.plist  # stop, remove from login items
tail -f ~/Library/Logs/pcc-agent-bridge.log                               # watch the JSON log lines
```

`KeepAlive: true` restarts the process if it ever exits unexpectedly (e.g. an uncaught error) — combined with the
startup step above, the bridge comes back after a crash and reports the command that was cut off.
Note this still doesn't cover the machine being asleep or powered off — see "Known limitations."

## What an agent may do

By default an agent can edit files in its folder, and its commands run in Claude's sandbox, most without a question: they
write only in its folder and temporary folders, and reach no network. In its own copy it can also commit. It asks for:

- **Bash outside the sandbox**: a command that has to write elsewhere or needs more of the computer. It always asks, also
  when your own Claude settings allow that command. `npm` and `pnpm install` end up here, because they write to a shared cache.
- **Network access**: one server. The answer counts for the rest of that message. Some programs, such as macOS's `curl`,
  still can't check certificates in the sandbox and have to run outside.
- **Bash**: a command in the sandbox that Claude Code can't judge beforehand, such as a shell loop or some inline scripts.
- Everything else that Claude Code asks about, such as editing files elsewhere.

The portal shows "Waiting for your answer" with the whole command. **Allow once** covers that one action.

- The bridge's credentials are not passed on to agents, and its files in `~/.pcc` are closed to them.
- The sandbox is not a wall. Commands can read most other files of your account, and can change branches of the
  project's repository. Claude's sandbox covers commands only, not hooks and MCP servers.
- Where the sandbox can't start (Windows without WSL, Linux without `bubblewrap`), every command asks.
- `AGENT_BRIDGE_SANDBOX=off` in the bridge's `.env` turns it off. Claude's own settings then decide what asks.
- A question too long to show in full in the portal can only be allowed on the computer itself, with `watch`.
- After 12 hours without an answer the run is ended and its conversation kept.
- Waiting does not count towards the 10 minutes, and does not take up one of the three places. An answered agent goes on
  at once, so for a moment more than three can work.

**Codex** agents have the same limits, enforced by Codex's own sandbox, which `AGENT_BRIDGE_SANDBOX` does not turn off. Differences:

- Codex keeps `.git` closed to commands, so a commit by the agent asks. **Commit all** in the app doesn't need it.
- **No network, also after your yes.** An allowed command can reach more files, but not the network, so `git push` or
  `npm install` by a Codex agent fails. Run it yourself in the **Terminal** tab.
- The project's own `.codex` folder is not used: its settings, MCP servers and rules could get around these limits.
- Questions always come to you. Codex would send them to an automatic reviewer by default, so the bridge checks what Codex
  says it applied and doesn't start the agent otherwise.
- Needs Codex 0.180.0 or newer (`npm install -g @openai/codex`).

**Modes** are chosen in the desktop app, for a single agent or for a goal's sub-agents. They count from the next message or task on.

| Mode | By itself | Asks first |
|---|---|---|
| Manual | Reads | Edits and commands |
| Accept edits | Also edits files in its folder | Commands, apart from simple ones such as `touch` |
| Plan | Reads, and answers with a plan. Can't change anything | |
| Auto (default) | Also runs commands in the sandbox, without network | Leaving the sandbox, or what Claude's own check doesn't pass |

Codex has Plan and Auto only.

**Critical actions ask in every mode**, also with full access (`src/gate.ts`): deleting folders, `sudo`, pushing and Git commands that lose
work, connections to other computers, deploying and publishing, permissions and system settings, databases, files with secrets,
files outside the project, and files that run by themselves later, such as Git hooks, CI and agent settings. The rules are fixed, no model decides.
They read the text of a command, so a script can hide what it does. The sandbox is what holds then. Codex has its sandbox only, not these rules.

**Full access** in the agent's settings turns the sandbox off (`bypassPermissions`). Only critical actions still ask, and a script can
get around that. Use it only for a folder and computer where any command is acceptable. Codex then never asks.

`claude -p` also runs the hooks and MCP servers of the project folder without asking, so only point agents at
repositories you trust.

## Known limitations

- **10-minute limit** per command (`AGENT_BRIDGE_COMMAND_TIMEOUT_MS`). The run is stopped, the conversation is kept, and
  the next message continues it.
- **A restart ends running agents.** Their conversations are kept, so "continue" picks them up. In `dev`, every change to
  the bridge's source is a restart.
- **Sessions only grow.** Long conversations get slower and more expensive. "New conversation" in the desktop app
  starts fresh.
- **Sessions stay on their computer.** An agent moved to another one starts a new conversation.
- **Sleep.** On macOS the computer stays awake while an agent works, unless the lid is closed.
- **Results** are cut at 40,000 characters, because a sheet cell holds about 50,000.

## Testing it alone

This daemon works standalone against `command_queue` — you can insert a row by hand (or via a throwaway script using
`commandQueueTable().create(...)`) and watch it get claimed, executed, and resolved. Its agent needs this computer's `device_id`. The portal side
(`POST /api/agents/:id/message` and `GET /api/commands/:id` in `apps/web`) is built too.

`pnpm --filter @pcc/agent-bridge test` runs the bridge code against an in-memory sheet and a stand-in for the CLI.
