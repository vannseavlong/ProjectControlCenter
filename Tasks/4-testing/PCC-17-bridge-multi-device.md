# PCC-17 Safe agent bridge on several computers

- **ID:** T-0004
- **Project / priority:** PCC, P5 · **Tier:** T3 (sheet schema, agent permissions) · **Owner:** agent · **Cost:** $0
- **Plan:** phase 0 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`

## Problem and evidence
The owner uses two laptops. Two bridges could run the same command (50 of 50 overlapping attempts in a test), a portal
edit could be lost, a restart repeated half-done work, a timeout lost the conversation, and every agent had full access.

## Change
- Each computer registers itself in a new `devices` tab. Every agent is assigned to one computer.
- Agents show as running, ready, needs you, or offline. Settings lists the computers.
- Actions that need approval are blocked and listed in the reply. Full access is a setting per agent, off by default.
- Interrupted commands are reported, not repeated. A stopped run keeps its conversation.
- The bridge no longer writes the `agents` tab. Sessions are kept on the computer.
- A Mac stays awake while an agent works.

## Done when
- [x] Tests for the bridge and the routes
- [x] Lint, type-check, tests, build pass
- [x] Real bridge process with the real Claude CLI against an in-memory sheet: blocked action, resumed session, stop
- [x] Pages checked in a browser with a fake API, 1280 and 360 px
- [x] Reviewed by an agent that did not write the code. 11 findings: 9 fixed, cloned ids and native Windows documented
- [ ] Owner ran it on both laptops with the production sheet

## Rollout
1. Stop the old bridge on every computer. Old ones ignore the assignment and run with full access.
2. Deploy the web app.
3. Start the new bridge on each laptop. It adds the tab and columns to the sheet.
4. Check the Agent Staff page for agents with waiting messages. Old ones run as soon as the agent has a computer.
5. Edit each agent and choose its computer. Until then messages to it are refused.

## Risk and rollback
Additive tab and columns. Existing agents lose full access until it is switched on for them. After a revert the old
bridge works again and ignores the new columns.
