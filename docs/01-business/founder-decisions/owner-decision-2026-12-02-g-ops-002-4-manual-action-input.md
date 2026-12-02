# Decision 2026-12-02: Manual Actions with Recorded Input (Gap G-OPS-002-4)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The engineering lead, taking the recommended option under the owner's standing rule for this project (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible); put to the owner on a decision card in the verification lane's thread and reported in the project chat |
| How reached | Planning FIX-VS-009 found that its three named sources (`MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `NOTIFICATION_FAILED`) are resolved by commands that need more than the record and a reason (a technician, a credential decision, a re-send), which no manual-action kind can carry today (G-OPS-002-4) |
| Related | `docs/requirements/wave-8/FIX-OPS-006.md`; `docs/requirements/wave-8/FIX-VS-009.md`; `docs/execution/wave-8/founder-decisions-needed.md` (G-OPS-002-4); `docs/implementation/FIX-OPS-002-plan.md` D-21 |

## Decision

1. **Option A of G-OPS-002-4:** a recorded-input column on the manual action, then one kind per owning command, built as a new Wave 8 row, FIX-OPS-006, before FIX-VS-009. The option as put on the card: "A new Wave 8 row (gap G-OPS-002-4) adds dispatch assign, credential decision and notification resend as manual actions. VS-009 then proves all three as written." This was the recommended option.

## Options considered

- **Chosen:** build the missing kinds first (FIX-OPS-006).
- **Not chosen:** prove the three sources without a manual action (case, take and resolve only; the manual-action legs on the three existing kinds), amending FIX-VS-009 and leaving the gap open.

## Consequences (engineering reading, marked as such)

- FIX-OPS-006 is added to Wave 8 as an unnumbered row (as the W8-C3 to W8-C8 rows), so no other row is renumbered. The catalog grows from 256 to 257 rows, Wave 8 from 34 to 35, and FIX-VS-009's dependency column gains FIX-OPS-006.
- The row is offered to the Operations lane (it owns `domains/operations` and `apps/operations`); the verification lane plans FIX-VS-009 meanwhile.
- Each new kind's duty follows OD-W8-04 and OD-W8-17; no owner value is invented.

## Counsel status

Not required: a product mechanics decision with no legal, tax or insurance content.
