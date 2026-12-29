# agent-bridge

The local daemon described in [project-control-center-plan.md](../../project-control-center-plan.md) §4.4 (Option A)
and §10, and in [Tasks/agent-bridge.md](../../Tasks/agent-bridge.md). This is Phase 4 of the build plan — **the
daemon is fully built and working**, not a scaffold: it polls `command_queue`, executes instructions with the Claude
Code CLI, and writes results back to the row. The portal side is built too.

## What it does

The portal runs on Vercel and can't reach your files or run the Claude Code CLI. This process runs on each of your
computers instead, one per computer.

1. **Start.** Checks that the Claude CLI can block unapproved actions, adds the `devices` tab and the missing `agents`
   columns to the sheet, and registers this computer. Exits if any of that fails, or if a bridge already runs here.
2. **Interrupted work.** An agent that outlived a killed bridge is stopped. Commands of this computer that were cut off
   are marked `failed` with an explanation. They are never repeated on their own.
3. **Every 10 s** it takes the oldest `pending` command of an `active` agent assigned to this computer, runs it in the
   agent's folder, and writes the result back. One command at a time. A result the sheet refuses is kept in `~/.pcc`
   and written later.
4. **Every 30 s** it reports that the computer is online, and what each agent is doing.
5. **Stop.** On `SIGINT` or `SIGTERM` it finishes the current command first. A second signal ends that command too.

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
- Every computer and the portal share Google's limit of 60 sheet reads per minute. An idle bridge uses about 8.

## Running it locally (foreground / dev)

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
| `AGENT_BRIDGE_COMMAND_TIMEOUT_MS` | no | Default `600000` (10 min) — see "Known limitations" |
| `AGENT_BRIDGE_MAX_RESULT_LENGTH` | no | Default `40000` — see "Known limitations" |
| `AGENT_BRIDGE_DEVICE_NAME` | no | Name shown in the portal. Default: the computer's host name |
| `AGENT_BRIDGE_STATE_DIR` | no | Default `~/.pcc` |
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
  <!-- Seconds to finish the current command when stopped. The default, 20, would cut it off. -->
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

By default (`acceptEdits` with `--permission-prompts none`) an agent can read and edit files in its folder and run what
the project's or your own Claude settings already allow. Anything else is blocked, listed in the reply under "Needs
you", and the agent shows as "Needs you" in the portal. To let a project's agents run its tests, add them to that
project's `.claude/settings.json` permissions.

**Full access** in the agent's settings turns all of that off (`bypassPermissions`). Use it only for a folder and
computer where any command is acceptable. Approving a single blocked action from the portal is not built yet.

`claude -p` also runs the hooks and MCP servers of the project folder without asking, so only point agents at
repositories you trust.

## Known limitations

- **10-minute limit** per command (`AGENT_BRIDGE_COMMAND_TIMEOUT_MS`). The run is stopped, the conversation is kept, and
  the next message continues it.
- **One command at a time** per computer.
- **Sessions only grow.** Long conversations get slower and more expensive. To start fresh, stop the bridge and remove
  the agent from `~/.pcc/sessions.json`; also clear `claude_session_id` in the sheet if it has one.
- **Sessions stay on their computer.** An agent moved to another one starts a new conversation.
- **Sleep.** On macOS the computer stays awake while an agent works, unless the lid is closed.
- **Results** are cut at 40,000 characters, because a sheet cell holds about 50,000.

## Testing it alone

This daemon works standalone against `command_queue` — you can insert a row by hand (or via a throwaway script using
`commandQueueTable().create(...)`) and watch it get claimed, executed, and resolved. Its agent needs this computer's `device_id`. The portal side
(`POST /api/agents/:id/message` and `GET /api/commands/:id` in `apps/web`) is built too.

`pnpm --filter @pcc/agent-bridge test` runs the bridge code against an in-memory sheet and a stand-in for the CLI.
