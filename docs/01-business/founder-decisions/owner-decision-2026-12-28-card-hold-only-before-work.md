# Owner Decision 2026-12-28: A Card Hold Is Freed by Itself Only When Work Never Started

| Record | |
| --- | --- |
| Date | 2026-12-28 |
| Decided by | A part-owner of Fixora |
| How reached | Recommended option, confirmed by the part-owner on 2026-12-28: the part-owner told the engineering lead to take the recommended answer on the open questions. No option was picked on a card of its own |
| Applies to | Test money only. Real money stays a separate decision |
| Related | F-2 and C-8 of `founder-direction-2026-12-28-business-policies.md`; G-COM-004-1 (`docs/execution/wave-6/founder-decisions-needed.md`); ADR-0023; pull requests #910 and #912 |

## Decision

When a job ends before the card is charged:

- **Work never started:** Fixora frees the whole hold by itself and charges nothing. This is also so when the technician was already on the way.
- **Every other case,** also when nobody can tell whether work started: nothing is freed by itself. A person decides.

## Consequences (engineering reading)

- The record of 2026-12-24 (`owner-decision-2026-12-24-cancelled-job-card-hold.md`) said that the whole hold is freed for every cancelled job. That is narrowed here. The rest of it stands.
- F-2 is answered for test money, and C-8 is settled.
- **Not decided:** any fee for the way or for a diagnosis, what the company is owed for work that was started, and who frees the rest of such a hold (C-5 to C-7, F-1).

## Counsel status

Not asked. Fees and customer wording still need counsel before real customers.
