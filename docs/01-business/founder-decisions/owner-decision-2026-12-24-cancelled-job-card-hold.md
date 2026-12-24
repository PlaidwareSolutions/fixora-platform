# Owner Decision 2026-12-24: The Card Hold When a Job Is Cancelled

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | Two question cards. The recommended option was chosen on each |
| Applies to | Test money only |
| Related | G-COM-004-1 (`docs/execution/wave-6/founder-decisions-needed.md`), OD-SVC-004-01 (`docs/execution/wave-5/founder-decisions-needed.md`), ADR-0023 |

## Decision

1. **The whole hold is freed and nothing is charged.** When a job is cancelled before the card is charged, Fixora frees the full hold. Example shown on the card: $300 is held, the job is cancelled, and the full $300 is freed.
2. **Fixora does it by itself.** No staff member has to press a button. If the payment company's answer is unclear, a staff member takes over.
3. **The system may tell the payments part that a job was cancelled.** The second card said that the answer approves this message too. It answers the announcement part of OD-SVC-004-01.

## Options considered

1. Free all of it (chosen), or leave the hold until the bank drops it.
2. Fixora by itself (chosen), or a staff member with a reason each time.

## Consequences (engineering reading)

- ADR-0023 is accepted for test money. Its build follows `docs/implementation/G-COM-004-1-plan.md`.
- **Nothing is built by this record.**
- A payment that was already charged is not covered. Returning that money stays a refund by a staff member.
- A cancellation fee stays undecided (OD-W6-06, founder with counsel), and so does what the homeowner is told (OD-W6-12).
- Whether the same message also ends the technician's assignment was not asked. That half of OD-SVC-004-01 stays open, and a person ends the assignment as today.
