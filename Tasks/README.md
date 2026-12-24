# Tasks

New work uses one file per task. The folder is the status, the same board as Mongkolka and Growth Ops.

| Folder | Handover pack status | Meaning |
|---|---|---|
| `1-backlog/` | BACKLOG | Captured, not scheduled |
| `2-todo/` | READY | Scoped, can start |
| `3-in-progress/` | IN_PROGRESS | Being built |
| `4-testing/` | IN_REVIEW | Built, a check is still open |
| `5-done/` | DONE | Merged, every acceptance check shown |

Plans live in `_plans/`. Tiers: T0 docs only, T1 small change, T2 new page, route or dependency, T3 auth,
secrets, sheet schema or CI. T2 and T3 need tests and a review by an agent that did not write the code.

`app-frontend.md`, `app-backend.md`, `agent-bridge.md`, `agent-chat.md` and the `widgets-*` files are the
earlier checklists. They stay as history; do not add new work to them.
