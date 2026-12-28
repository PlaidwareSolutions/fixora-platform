# Decision 2026-12-24: Sending a Declined Refund Again

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | The lead, taking the recommended option under a part-owner's standing instruction of the same day |
| How reached | **No question about this was put to an owner.** The instruction: take the recommended option without asking, unless the matter really needs an owner |
| Applies to | Test money only |
| Related | OD-COM-003-03 and G-COM-005-13 (`docs/execution/wave-6/founder-decisions-needed.md`) |

## Decision

**When the payment company declines a refund, staff may send it again.** Example: staff refund $50, and the payment company says no.

- The same amount, with a reason each time.
- Only when the payment company itself answered no, and nothing says that the refund was paid.
- The first refund is marked as failed and no longer counts against what can still be refunded.
- Fixora never sends one again by itself.
- If something later says that the first refund was paid, a staff member is told and it counts again.

## Options considered

1. Staff may send it again. Recommended and taken.
2. No second refund: the case stays with a staff member until the owners decide.

## Risk

If the first refund went out although the payment company said no, the homeowner gets the money twice. Fixora cannot take a refund back.

## Still open

- An owner may change this at any time. Real money needs an owner's own answer.
- Whether the payment company can ever pay a refund it declined must be tried in its sandbox before live keys (G-COM-005-13).
- What the homeowner is told, and what follows when the second refund is declined too.

## Addition 2026-12-24: withdrawing a refund that was never sent (standing instruction, not a separate answer)

**The recommended option, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only and looked at again before live keys.** Adopted by the engineering lead for G-COM-005-13.

A staff member may withdraw a refund that Fixora stopped before it was sent, with a reason. That amount can then be refunded again. A refund that was sent, whatever came of it, can never be withdrawn. The payer and members of the company being paid may not do it.

## Addition 2026-12-24: a refund the payment company refused to take (standing instruction, not a separate answer)

**The recommended option, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only and looked at again before live keys.** Adopted by the engineering lead for G-COM-005-17.

A staff member may also send a refund again that the payment company itself refused to take for another reason than a decline, when it was sent exactly once and so moved no money. The other rules above apply unchanged.
