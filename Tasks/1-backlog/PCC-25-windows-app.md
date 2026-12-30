# PCC-25 Windows app as a download

- **ID:** T-0014
- **Project / priority:** PCC, P5 · **Tier:** T3 (agent permissions, installer) · **Owner:** unassigned · **Cost:** $0, or a yearly signing certificate to avoid the warning
- **Depends on:** PCC-24

## Problem
The desktop app is for macOS only. On a Windows laptop there is the website, without live output, goals or commands.

## Decided
- Agents run inside WSL2, because Claude's sandbox does not run directly on Windows. The app itself is a Windows program.
- The first version has no voice input. Commands can be typed.

## Sub-tasks
- [ ] Find out how the app reaches the runtime inside WSL2 and starts it there. A Windows program can't open its Unix socket directly
- [ ] Connection, launcher and paths for Windows in `apps/desktop/src-tauri/src` (Unix only today)
- [ ] Bundle a Linux Node and `better-sqlite3` for the runtime
- [ ] Terminal tab opens a shell inside WSL2. Folders are Linux paths
- [ ] First start: check for WSL2, Claude Code and its sandbox (`bubblewrap`), and say what is missing
- [ ] Leave out speech, the microphone button is hidden
- [ ] Installer built by `.github/workflows/desktop-release.yml`, in the same release, and shown on the Download page
- [ ] Tested by the owner on the Windows laptop

## Done when
An agent on the Windows laptop does a task in its sandbox, asks a question that is answered in the app, and goes on after the app was closed.

## Until then
Install the website from Chrome or Edge. Agents on that laptop: run the bridge inside WSL, see `apps/agent-bridge/README.md`. Not tested on Windows yet.
