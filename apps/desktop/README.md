# Desktop app

The command center on your own computer: agents by project, live conversations, approvals, own
copies of a project for each agent, their changes, files and a terminal, menu bar and notifications.
It is a [Tauri](https://tauri.app) window around the agent runtime ([apps/agent-bridge](../agent-bridge/README.md)).
Agents run in the runtime, never in here, so closing or quitting the app does not stop them.

macOS only for now. Windows needs a named pipe in `src-tauri/src/connection.rs`.

## Build and install

Needs Rust and Node 22.9 or newer from nodejs.org or nvm (Homebrew's Node can't be shipped, the build says so).

```bash
pnpm install
pnpm --filter @pcc/desktop app:build
open apps/desktop/src-tauri/target/release/bundle/macos   # drag the app to Applications
```

The app is signed for local use only. Built on the computer it runs on, it opens without a warning. Handing it to
others needs an Apple Developer account. The app contains Node and the bridge, so it has to be rebuilt to update either.

## First start

1. Give the runtime its Google Sheet access once. The app shows the same command until the file exists:
   `mkdir -p ~/.pcc && cp apps/agent-bridge/.env ~/.pcc/bridge.env && chmod 600 ~/.pcc/bridge.env`
2. Stop a bridge that runs in a terminal or through `launchd`. Only one can run, and one that is older than the app is
   refused, the app then asks you to stop it. A `launchd` job starts its bridge again after "Stop runtime", so use either that or the app.
3. Press **Start the runtime**. It goes on after the app quits, until "Stop runtime" or a restart of the computer.
   Its log is `~/.pcc/logs/bridge.log`.

## Several agents in one project

Two agents never work in the same folder at once. To let them, open an agent, choose **Changes** and **Give it its own
copy**: a Git worktree in `~/.pcc/worktrees`, on a branch such as `agent/ada`.

- The copy starts from the last commit. Files that Git ignores are not in it: the agent has to install packages, and
  `.env` files have to be copied by you if it needs them. The project's `.claude/settings.local.json` is usually
  ignored too, so commands you allowed there are asked for again.
- The agent starts a new conversation there.
- **Commit all** and **Merge** are yours, in the Changes tab. A merge goes into the branch the copy started from, in your
  project folder, and pushes nothing. It is refused while that folder has uncommitted changes, is on another branch, or an
  agent works in it. On a conflict nothing changes; ask the agent to merge that branch into its own and solve it.
- The project's Git hooks do not run for these two, because an agent can edit them. Run your checks before you push.
- A merge is refused when it would overwrite files that Git ignores or does not watch, such as your `.env`.
- Git filters set up in your repository's own configuration still run. If one starts a script from the project, an agent
  could have changed that script.
- **Remove copy** is refused while something is not committed, or has commits that are on no branch. Commits that were not merged stay on their branch.
- A copy keeps agents out of each other's way. It is no wall: a command you allow can still reach everything you can.

## Updating the app

Quit it, replace it in Applications and open it. A runtime started by the older version still runs: the app offers to
stop it, then start the new one. The new version changes the local database, and older versions refuse to open it
afterwards. A copy from before is `~/.pcc/backups/before-version-2.db`.

## Good to know

- Messages sent here go straight to the runtime and are not in the Google Sheet, so the portal shows the agent as
  working but not the message or the answer.
- A message to a busy agent, or to one whose folder is in use, waits. It can be taken back until it starts.
- Agents and projects are edited in the portal ("Manage agents"). Changes show up within two minutes, or at once with
  the refresh button.
- The usage limit is shown only after an agent worked, because Claude reports it only then.

## Development

```bash
pnpm --filter @pcc/desktop app:dev    # the app, with live reload of the interface
pnpm --filter @pcc/desktop test
cd apps/desktop/src-tauri && cargo test
```

`AGENT_BRIDGE_STATE_DIR` moves everything away from `~/.pcc`, for the app and the runtime.

| Where | What |
|---|---|
| `src/lib/runtime.ts` | Speaks the protocol (`packages/protocol`) and reconnects |
| `src/lib/state.ts` | Everything on screen, as one pure reducer |
| `src-tauri/src/connection.rs` | Passes lines between the window and the runtime's socket |
| `src-tauri/src/watcher.rs` | Menu bar and notifications, on a connection of its own |
| `src-tauri/src/terminal.rs` | Your own shells. Agents have no way to them, and they end with the app |
| `src-tauri/src/launcher.rs` | Starts the bundled runtime |
| `scripts/bundle-runtime.mjs` | Packs Node, the bridge and SQLite into the app |

The window loads nothing from the network. Links open in the browser, and only `https` and local addresses do.
Keep `strip = "none"` in `Cargo.toml`: macOS 27 refuses to load some stripped files, which breaks the build.
