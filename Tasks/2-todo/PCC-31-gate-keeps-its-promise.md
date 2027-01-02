# PCC-31 The gate and the modes keep their promise

- **Project / priority:** PCC, P5 · **Tier:** T3 (what agents may do without asking) · **Owner:** nobody yet · **Cost:** $0
- **Written / updated:** 2027-01-02 / 2027-01-02 · **Plan:** `Tasks/_plans/PCC-desktop-before-merge.md`
- **Branch:** `feat/pcc-28-agent-workspace` · **Depends on:** PCC-30 is committed
- **Touches:** `apps/agent-bridge/src/gate.ts`, `gate.test.ts`, `sandbox.ts`, `claude-provider.ts`, `claude-provider.test.ts`, `apps/agent-bridge/README.md`

## Problem
The gate asks where nothing is critical, so goals stall, and it is silent where something is. Findings 1, 2, 4, 5, 6, 9 and 10 of the review.

## Change
- **1, first of all.** Copies are in `~/.pcc/worktrees/…`, and every path with `.pcc` counts as secret. Inside `cwd`, test only the path relative to
  `cwd`. Name the bridge's real secret files (see `secretPaths()` in `sandbox.ts`) instead of all of `.pcc`. This also holds for reads, Grep, commands that
  name the copy, and notes in `~/.pcc/accounts/…`.
- **2, security.** Send `ask: ["Bash"]` in `manual` and `accept_edits` on every platform. Without it, an allow rule in someone's Claude settings wins. Find out what
  `sandbox.excludedCommands` does in `auto`, and close it if such commands run without a question.
- **4, security.** Accept flags and `@version` after `npx`, `dlx` and so on. Add `pnpm`, `yarn`, `do` and `then` as starts. Add `git checkout -f`, `git restore <path>`,
  `git switch --discard-changes`, and `>`, `tee`, `cp`, `mv` to places outside the project.
- **5, security.** Look at `glob` and `pattern` of Grep and Glob too. A search of a folder that holds a secret file must not show it: deny rules for Read on `.env`
  files, or a question.
- **6, security.** Give the gate `fullAccess` as a field of its own. Other programs' tools and web addresses are skipped only with full access, not when the sandbox is off.
- **9.** Match the Git subcommand, which is the first word after `git` and its global options. Not words in a commit message.
- **10.** `verify()` also looks for the choices `auto` and `manual` in `claude --help`, and says to run `claude update`.

## Done when
- [ ] A test with a `cwd` below `.pcc/worktrees`: ordinary edits, reads, searches and `cd <copy> && ls` do not ask
- [ ] A test for every example in the review, in both directions. `git commit -m 'Clean up imports'` does not ask, `git clean -fd` does
- [ ] `.env.example` is still free, `.env` asks with Read, Grep, Glob and Bash
- [ ] Real Claude, Manual, a project whose settings allow `Bash(npm run *)`: it asks
- [ ] Real Claude, Auto, an excluded command: it asks or stays in the sandbox
- [ ] Real Claude, a whole goal in `~/.pcc`, not in a temporary folder: no question for ordinary work
- [ ] Independent security review

## Known
The gate reads text, so a script can still hide what it does. The README says so, and has to go on saying it.
