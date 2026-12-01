# Train 4: combined-head record

Status: frozen for one pull request and one CI run. Written 2026-12-01.

Base: `main` at `c3cc97fc` (FIX-ID-009 #506 with migrations 0102 and 0103, #520, the hand-over #536). The three branches were reviewed on their own before this train (`docs/execution/handover/2026-12-01-session-handover.md`, section 4) and were 61 to 119 commits behind `main`; they were merged in the order below with merge commits, none was rebased or force-pushed.

## Contents (merge order)

| Branch | Head | What |
| --- | --- | --- |
| `req/FIX-OPSW-006-dispatch-workbench` | `72d49d6a` | FIX-OPSW-006 Part 1: the dispatch exception workbench in the Operations app (no server change) |
| `req/FIX-OPS-004-case-producers` | `5c8663a2` | FIX-OPS-004 Part A1: five Operations case events, five case-intake consumers, one working case per subject and kind; migration 0104; system-actor registry version 34 |
| `feat/tech-019-part2` | `ea330431` | FIX-TECH-019 Part 2: critical workflow abandonment (`workflow_abandoned`, technician app only) |

Migration 0104. System-actor registry 33 to 34. Next free: migration 0105, registry version 35. `pnpm contracts:generate` on the combined head changed nothing.

## Changes made at stacking

- **FIX-OPSW-006 against train 3's entry rule (founder round 32).** The branch was built when the Operations app had one entry key. On the combined head: the shell entry stays the two review keys founder round 32 names (`diagnostic.review.read`, `credential.review.read`); `dispatch.exception.read` does not widen it, because `ops_agent` (0102) and `platform_admin` both hold `credential.review.read` already. The AI review entry keeps its own key. The dispatch navigation entry and the home link show only for a holder of `dispatch.exception.read`. The two dispatch pages are wrapped in a page gate of their own (`DispatchExceptionsOnly`), as founder round 32 requires of every surface; the source scan now covers the three surfaces, and the gate and home tests cover an operations agent's keys. Broken by hand: the dispatch list page without its gate fails `source-scan.test.ts` "every page under app/ops/dispatch wraps its whole screen in DispatchExceptionsOnly".
- **FIX-OPSW-006 seed test against FIX-ID-009.** The branch asserted the dispatch keys were granted to `platform_admin` only; 0102 grants the four dispatch keys (not `work-order.staff-read`) to `ops_agent` (OD-W8-03 B). The test now requires exactly that.
- **Wave 8 register renumbered:** FIX-OPSW-006 section 8 to 11, FIX-OPS-004 section 11 to 12 (sections 8 to 10 are FIX-ID-009, FIX-OPS-002 and FIX-OPS-003 on `main`). The two plans' references follow.
- FIX-TECH-019 merged without conflict.

## Statuses

- **FIX-TECH-019: DONE in this pull request.** Part 1 (train 2, #529) met the three acceptance criteria for the states its plan lists; Part 2 completes Primary Flow 2 and closes G-TECH-019-2 (Part 1 plan, section 0.3). G-TECH-019-1, -3 and -4 stay open as the lead's verification items, none of them an acceptance criterion.
- FIX-OPSW-006 (Parts 2 and 3) and FIX-OPS-004 (Parts A2 and B) stay IN PROGRESS.

## Local gate

See the pull request description for the results on the gated head. Integration and browser suites run in CI on the exact head.

## After the merge

Let `main`'s CI finish on the merge commit before anything else merges (a cancelled run skips every deployment). Confirm the API and worker deployed at or after the merge commit in Development and Staging (the API's pre-deploy step applies 0104), then smoke.
