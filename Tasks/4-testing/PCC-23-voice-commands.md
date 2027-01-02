# PCC-23 Commands by voice or text

- **Project / priority:** PCC, P6 · **Tier:** T2 (microphone, new native dependencies) · **Owner:** agent · **Cost:** $0
- **Plan:** phase 6 of `Tasks/_plans/PCC-multi-agent-desktop-audit.md`. The owner chose English only and no Gemini for now

- **2027-01-02:** the owner does not want voice in the desktop app. PCC-28 removed the command bar and speech there. The website keeps its voice console

## Problem
Every action needed the mouse, and the voice console on the website talks to one agent only, through the slow sheet.

## Change
- A command bar in the desktop app, typed (⌘K) or spoken (⇧⌘K). Fixed rules, no model.
- Changes are shown first and need a yes. Stopping needs a click. Agents' questions are never answered here.
- Speech to text by macOS, on the Mac only. Answers to spoken commands are read aloud, shortened.
- Website: a long dictation in the voice console keeps its earlier sentences.

## Done when
- [x] Tests for the commands, names that were misheard, and what must not happen
- [x] Interface in Chrome with a real bridge, real Claude, an in-memory sheet and simulated speech
- [x] Independent review: 15 findings, 3 of them high. "Tell QA not to deploy" became "Deploy", and the microphone could
  stay on after a quick cancel or in a hidden window. All fixed. The fixes had no second review
- [ ] Spoken for real in the Mac app. Only the owner can allow the microphone

## Rollout
Rebuild the app on each laptop. The runtime and its database do not change. The website fix comes with the next deploy.

## Risk and rollback
Install the earlier build. Nothing else is affected.

## Known and left
- English (US) only. Apple has no speech recognition for Khmer, so that would need a cloud service.
- Gemini: with an API key only, and not built.
- The dictation fix for Android Chrome was not tried on a phone.
- No global shortcut: the window has to be in front.
