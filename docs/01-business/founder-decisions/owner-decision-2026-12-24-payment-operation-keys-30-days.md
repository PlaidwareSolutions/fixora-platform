# Owner Decision 2026-12-24: Payment Request Codes Are Deleted After 30 Days

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | One question card with two options. The recommended option was chosen |
| Related | OD-W6-14 (`docs/execution/wave-6/founder-decisions-needed.md`); FD-14 statement 8; FIX-COM-004 Part 4 (`docs/implementation/FIX-COM-004-plan.md`) |

## Decision

**The code Fixora saves for each request for a charge, refund or payout, so the same request is not done twice, is deleted 30 days after it was saved.** The payment, refund and payout records themselves are kept.

## What the card said

- The records of the payments, refunds and payouts are kept.
- An independent check found no way for a deleted code to cause a second charge, refund or payout.
- The owners had already chosen 30 days for similar codes, but that decision (FD-14 statement 8) did not mention these.
- Deleted codes cannot be brought back.

## Options considered

1. Delete them after 30 days. Chosen.
2. Keep them for now and choose a time later, before real money. Not chosen.

## Consequences (engineering reading)

- It covers one table, `commerce.aggregate_operations`, and its retention class `commerce-aggregate-operation`.
- Every other Commerce retention class stays open under OD-W6-14 (counsel with a CPA). Nothing else in Commerce is deleted.
- The markers of payment webhooks have their own decision (G-COM-006-2) and do not rest on this one.
