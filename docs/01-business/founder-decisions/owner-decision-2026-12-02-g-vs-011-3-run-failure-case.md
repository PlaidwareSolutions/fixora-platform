# Decision 2026-12-02: A Failed Campaign Run Opens an Operations Case (Gap G-VS-011-3)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The engineering lead, taking the recommended option under the owner's standing rule for this project (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible); reported in the Growth and Intelligence lane's thread |
| How reached | Planning FIX-VS-011 found that a campaign run paused by a job failure leaves only an audit row and a `PAUSED` campaign: Growth publishes no failure signal and the Operations case intake opens no case (FIX-GROW-004 hand-off H-6), although OD-W9-24 A asks for an `OpsCase` once FIX-OPS-002 is merged (it is). FIX-VS-011 Part 2 needs its forced failure to end with a person (G-VS-011-3, lead ruling L3) |
| Related | `docs/requirements/wave-9/FIX-GROW-006.md`; `docs/requirements/wave-9/FIX-VS-011.md`; `docs/implementation/FIX-VS-011-plan.md` (G-VS-011-3, L3, section 8) on the FIX-VS-011 branch; `docs/implementation/FIX-GROW-004-plan.md` (D-10, H-6); `docs/execution/wave-9/founder-decisions-needed.md` (OD-W9-24, G-VS-011-3) |

## Decision

1. **Option A of G-VS-011-3:** a new Wave 9 row, FIX-GROW-006, in which Growth publishes a catalogued failure signal when a job pauses a campaign run (`RUN_FAILED`) and the Operations case intake opens a case for it, as OD-W9-24 A adopted. This was the engineering recommendation of the FIX-VS-011 plan.
2. FIX-GROW-006 is a gate for FIX-VS-011 Part 2 (L3); FIX-VS-011's dependencies gain it "for Part 2".

## Options considered

- **Chosen:** (A) the catalogued Growth failure signal and its Operations intake (FIX-GROW-006).
- **Not chosen:** (B) the interim person path only (the audit row, the paused campaign on the Management screen and a staff member who completes it), recorded as a deviation from OD-W9-24 A; the FIX-VS-011 plan names it a deviation, not a substitute.

## Consequences (engineering reading, marked as such)

- FIX-GROW-006 is added to Wave 9 as an unnumbered row ("before 16"), so no other row is renumbered. Owner `growth`, with Operations participating; P0, the priority of FIX-VS-011, which depends on it; review tier HIGH proposed. Together with FIX-PLAT-011 (gap G-VS-011-7, decided the same day) the catalog grows from 260 to 262 rows and Wave 9 from 22 to 24.
- The row's real dependencies are FIX-GROW-004 and FIX-OPS-002, and FIX-OPS-004, whose Part A1 built the case intake; all three are DONE.
- No owner value is invented: the job's existing terminal-failure rule decides when a run fails; the case kind and queue follow OD-W8-15 A and are set by the row's plan. FIX-VS-011 Part 1 keeps proving the interim honestly.

## Counsel status

Not required: a product mechanics decision with no legal, tax or insurance content. The event carries no person, recipient or content.
