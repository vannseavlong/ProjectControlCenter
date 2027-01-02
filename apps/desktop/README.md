# Desktop app

The command center on your own computer: agents by project, live conversations, approvals, own
copies of a project for each agent, their changes, files and a terminal, menu bar and notifications.
It is a [Tauri](https://tauri.app) window around the agent runtime ([apps/agent-bridge](../agent-bridge/README.md)).
Agents run in the runtime, never in here, so closing or quitting the app does not stop them.

macOS only for now. Windows needs a named pipe in `src-tauri/src/connection.rs`.

## Install

Download it from the **Download** page of the portal, open the file and drag the app to Applications. The app is not signed
by Apple, so the first time you have to allow it: System Settings, Privacy & Security, **Open Anyway**. For Apple silicon only.

If the runtime does not start after that, macOS may still block the Node inside the app. This removes the mark of a download:
`xattr -dr com.apple.quarantine "/Applications/Project Control Center.app"`

## Release a new version

On a commit of `main`, with the next version number:

```bash
git fetch origin main
git tag desktop-v0.2.0 origin/main
git push origin desktop-v0.2.0
```

Installed apps then find it by themselves. Each update is signed, and apps install nothing signed with another key:

- The key is `~/.tauri/pcc-updater.key` on the owner's Mac. **Keep a copy in a password manager.** Without it, every app has to be replaced by hand once.
- GitHub needs it once as a repository secret: Settings, Secrets and variables, Actions, **New repository secret**, named
  `TAURI_SIGNING_PRIVATE_KEY`. `pbcopy < ~/.tauri/pcc-updater.key` copies it. It has no password. Never commit it.

GitHub then tests, builds and publishes it (`.github/workflows/desktop-release.yml`). The Download page then shows
it. Releases are public, as this repository is. To test the build only, start the workflow by hand on the Actions tab.

## Build it yourself

Needs Rust and Node 22.9 or newer from nodejs.org or nvm (Homebrew's Node can't be shipped, the build says so).

```bash
pnpm install
pnpm --filter @pcc/desktop app:build
open apps/desktop/src-tauri/target/release/bundle/macos   # drag the app to Applications
```

Built on the computer it runs on, the app opens without a warning. It contains Node and the bridge, so it has to be rebuilt to update either.

## First start

1. Give the runtime its Google Sheet access once. The app shows the same command until the file exists:
   `mkdir -p ~/.pcc && cp apps/agent-bridge/.env ~/.pcc/bridge.env && chmod 600 ~/.pcc/bridge.env`
   On a Mac without the project folder, copy `~/.pcc/bridge.env` from a Mac where the app works, for example with AirDrop.
   Take `AGENT_BRIDGE_DEVICE_NAME` out if it is set, each computer needs its own name.
2. Stop a bridge that runs in a terminal or through `launchd`. Only one can run, and one that is older than the app is
   refused, the app then asks you to stop it. A `launchd` job starts its bridge again after "Stop runtime", so use either that or the app.
3. The app starts the runtime by itself when it opens. It goes on after the app quits, until "Stop runtime" or a restart of the computer.
   After "Stop runtime", press **Start**.
   Its log is `~/.pcc/logs/bridge.log`.

### When the Google sign-in has expired

The app shows **Sign in with Google**. It opens the browser, checks that the account can open the sheet, and saves the new
sign-in in `~/.pcc/bridge.env` on this Mac only. Other Macs and the portal keep their own. It needs the port in `GOOGLE_REDIRECT_URI` (3000)
for that moment, so stop the portal's dev server first. If it expires every week, the Google Cloud project's consent screen is probably
still in "Testing", where Google ends sign-ins after seven days.

## Goals

**New goal** hands a larger piece of work to one agent as its manager.

1. The manager reads the project in a copy it can't change, and proposes tasks. Nothing starts before you press **Start**.
   To change the plan, write to the manager below it. Tasks it proposes later need your yes too, or you leave them out.
2. Agents with the same project on this computer do the tasks, each in its own copy. Tasks that don't wait for each
   other run at the same time. A task that waits for another starts once the manager accepted that one.
3. The manager reviews each task. It accepts it, or sends it back at most twice. Then you decide,
   with that task's own changes in view.
4. Accepted work comes together on the goal's own branch, `goal/…`. **Merge** puts it into your branch, once, at the end.
   Nothing is pushed.

In a goal, agents always work in the sandbox, also those with full access. A new copy has no ignored files such as
`node_modules` or `.env`, so expect a question when a task has to install something. The manager can't start more managers.

**Pause** lets running work finish and starts nothing new. **Stop all** in the top bar stops every agent and pauses every
goal. After that, or at your usage limit, **Go on** lets the stopped tasks run again. **Cancel goal** removes the copies, and work that was not merged stays on its branches. After a restart nothing
runs again by itself: the goal is paused and says what was interrupted.

## Accounts

**Accounts** holds the logins of this computer. The first is the one Claude Code already has.

- **Add** makes an empty place in `~/.pcc/accounts`, and shows the command that signs you in there, in a terminal. The app never
  sees a password. Accounts and which agent uses which stay on this computer.
- A new account has none of your own Claude or Codex settings: allowed commands, personal instructions, MCP servers.
- Choose an agent's account at the top of its conversation, while it does not work. A conversation can't move to another
  account. The app shows what the new one will be told: messages, answers, the last steps and changed files. You can edit it. It goes to that vendor
  with your next message.
- At a usage limit the agent stops and later messages wait, until the limit is over, you change the account, or you press **Try again now**.
  A goal is paused and says why. Nothing changes accounts by itself: the vendors' limits are meant for ordinary use by one person.
- Usage is what the vendor reported at the end of each run on this computer. Codex reports no cost, and tokens of its
  sub-agents are not counted.
- **Remove** signs out. The folder with its conversations stays until you delete it.

## Commands by voice or text

The bar at the top takes commands in English. **⌘K** to type, **⇧⌘K** or the microphone to speak. A pause of 2.5
seconds ends it, **Esc** cancels.

| Say | What happens |
|---|---|
| “What is running?”, “What needs me?”, “How is Ada doing?” | An answer |
| “Tell Ada to fix the tests”, “Ada, look at the footer” | Shows the message, sends it after your yes |
| “Pause the goal”, “Resume goal checkout” | Shows which goal, does it after your yes |
| “Stop Ada”, “Stop everything” | Shows what ends. Needs a click |
| “Open Ada”, “Open accounts”, “New goal: add a dark mode” | Opens it. A new goal is only filled in |

- Anything else goes to the agent on screen as a message, also after your yes. The words are matched by fixed rules, no model is
  asked, so commands cost nothing.
- Questions from agents are never answered here, because you have to read them.
- macOS turns speech into text on this Mac. No sound is sent anywhere. It needs a yes for the microphone and for speech
  recognition the first time, and **Dictation** for English (US) in System Settings, Keyboard, if its download is missing.
- macOS ties that permission to the exact build, so expect the question again after each rebuild. If the microphone stays
  silent, remove the app from the lists in Privacy & Security, and allow it again.
- Answers to spoken commands are read aloud, also when the agent is done. The speaker button turns that off.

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

The app asks GitHub for a new version when it starts and every four hours. It then sends a notification and shows **Update and restart**
at the top of the window. That downloads the version, puts it in place and starts it, with its runtime. It waits while agents work.
To look at once, choose **Check for updates…** in the menu bar. Versions up to 0.2.0 can't do this: replace those by hand once.
After an update macOS can ask for the microphone again.

By hand: quit it, replace it in Applications and open it. A runtime started by the older version still runs: the app offers to
stop it, then start the new one. The new version changes the local database, and older versions refuse to open it
afterwards. A copy from before is `~/.pcc/backups/before-version-4.db`.

## Good to know

- Messages sent here go straight to the runtime and are not in the Google Sheet, so the portal shows the agent as
  working but not the message or the answer.
- A message to a busy agent, or to one whose folder is in use, waits. It can be taken back until it starts.
- Agents and projects are edited in the portal ("Manage agents"). Changes show up within two minutes, or at once with
  the refresh button.
- The usage limit is shown only after an agent worked, because the vendors report it only then.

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
| `src-tauri/src/update.rs` | Finds and installs new versions. `scripts/make-update.mjs` makes them |
| `src-tauri/src/watcher.rs` | Menu bar and notifications, on a connection of its own |
| `src-tauri/src/terminal.rs` | Your own shells. Agents have no way to them, and they end with the app |
| `src-tauri/src/launcher.rs` | Starts the bundled runtime and the Google sign-in (`apps/agent-bridge/src/sign-in.ts`) |
| `scripts/bundle-runtime.mjs` | Packs Node, the bridge and SQLite into the app |

The window loads nothing from the network. Links open in the browser, and only `https` and local addresses do.
Keep `strip = "none"` in `Cargo.toml`: macOS 27 refuses to load some stripped files, which breaks the build.
