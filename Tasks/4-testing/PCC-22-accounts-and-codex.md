# PCC-22 Several accounts, Codex, handoff and usage

- **Project / priority:** PCC, P5 · **Tier:** T3 (logins, a second vendor's agents) · **Owner:** agent · **Cost:** $0, plans and API use are the owner's
- **Plan:** phase 5 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`

## Problem
Every agent used the one Claude login. At its limit all work stopped, and there was no way to go on elsewhere.

## Change
- Accounts per computer, each in its own folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). Sign-in happens in the vendor's own program.
- The owner chooses an agent's account. The next conversation starts with a written record of the last one, shown and
  editable before. Tasks of a goal get theirs without the owner's look, because their agent was changed on purpose.
- At a limit messages wait and goals pause. Accounts are never changed automatically.
- Codex through `codex app-server`: live text, approvals, stop, resume, sandbox, manager tools, limits, tokens.
- Tokens and cost per account for 7 days, with the number of runs that reported nothing.

## Done when
- [x] Tests with simulated vendors, and with the messages recorded from the real Codex 0.180.0
- [x] The real Codex program with a simulated model: approve, deny, edit outside its folder, stop during a question, reached
  limit, resume, manager tools. Its sandbox kept a file closed, and refused writes elsewhere and the network
- [x] Interface in Chrome, real bridge, in-memory sheet: real Claude began, Codex read the handoff and went on, reached a
  limit, a message waited, and went to Claude after the change back
- [x] Independent review: 13 findings, 3 of them high. A project's `.codex` folder could run programs outside the sandbox
  and open the network. Fixed, and the attacks repeated with the real Codex: a new project, a trusted one, a worktree
  and a read-only run. The fixes had no second review
- [ ] A real OpenAI account. The owner has none, so no real Codex model has worked here
- [ ] A second real Claude account

## Rollout
Rebuild the app on each laptop, see "Updating the app" in `apps/desktop/README.md`. The portal does not change.

## Risk and rollback
The local database goes to version 4, which older versions refuse to open. To go back, stop the runtime and restore
`~/.pcc/backups/before-version-4.db`. An older bridge uses the first account for every agent.

## Known and left
- Commands of a Codex agent never get a network, also not after a yes. Codex can ask for it only through features it marks
  as under development.
- Tokens of Codex sub-agents are not counted, so its totals can be too low.
- A login added while an agent runs is hidden from that agent only from its next run on.
- Codex has no cost limit per run, only the time limit.
- `codex app-server` is marked experimental by OpenAI. A later version can change its messages. The bridge refuses to start an
  agent when its limits were not taken over, but does not know every future difference.
