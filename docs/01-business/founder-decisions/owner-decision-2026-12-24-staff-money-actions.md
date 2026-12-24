# Owner Decision 2026-12-24: How Staff Send a Money Action

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | One question card. The recommended option was chosen |
| Applies to | Test money only |
| Related | G-OPSW-008-4 (`docs/execution/wave-8/founder-decisions-needed.md`), FIX-OPSW-008, FIX-OPSW-011 |

## Decision

1. **Straight from the payment.** On the staff payment screen, staff charge a card, refund a customer or pay a contractor from the payment itself. Example shown on the card: staff refund $50 to a customer.

The card said that either way three things hold: staff must have signed in with two steps within the last 15 minutes, they must give a reason, and Fixora saves who did it.

## Options considered

1. Straight from the payment (chosen), or only through a case, with a fixed list of reasons that the owners would write first.

## Consequences (engineering reading)

- The screens call Commerce's own staff commands. Those already require the recent sign-in and the reason and write the audit record.
- A money action is not a manual action of FIX-OPSW-011. No Commerce manual-action kind and no list of money reasons is needed.
- **Nothing is built by this record.** No amount, limit or second-person rule is set by it. The two-person rule for a disputed payout is a separate decision.
- Real money was not asked about.
