# Owner Decision 2026-12-25: Three Answers (Payout Again, Parked Events, Availability Record)

| Record | |
| --- | --- |
| Date | 2026-12-25 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | Three questions in one status message, each with a recommended option. The part-owner answered "A", "yes" and "yes": the recommended option each time |
| Related | G-COM-005-19 (`docs/implementation/FIX-COM-005-plan.md`, pull request #869); G-PROD-006-2 (`docs/execution/wave-11/founder-decisions-needed.md`); FIX-OPSW-007, `replaceAvailability` (Supply); `owner-decision-2026-12-24-payment-testing-rules.md` |

**Statement 1 is for test money. It must be looked at again before real money.**

## Decision

1. **G-COM-005-19, option A: staff may pay a contractor again once Stripe has answered every attempt and reported the payout as failed.** Option B kept the earlier, stricter rule, under which nobody could pay that contractor again.
2. **G-PROD-006-2, option A: the staff who may have an event delivered again today may also start a parked event again.** A parked event never reached the queue. The right is the same (`event.redeliver`, `platform_admin`), with a recent sign-in, a reason and an audit record.
3. **The record of a change to a technician's available times also keeps the times before and after, and a reason.** The reason is picked from a fixed list, not typed.

## Options considered

1. (A) Pay again when every attempt was answered and the payout is reported failed. Chosen. (B) Never after a refused repeat.
2. (A) The same people and the same right. Chosen. (B) A right of its own. (C) No command: engineering repairs each case.
3. (A) Keep times and a reason. Chosen. (B) As today: who, when and how many times, but not which.

## Consequences (engineering reading)

- **Payout again.** Pull request #869 builds it. The cases that can still pay twice, or that stay stuck, are in the register and block live keys.
- **Parked events.** To be built. A parked event older than the 30 days for which a repeated delivery is recognised is refused, because a publish that timed out may still have arrived.
- **Availability record.** To be built, with a change to the API contract. The list of reasons is an engineering proposal. How long the record is kept does not change: it follows the audit rows it belongs to.

## Counsel status

None needed for test use.
