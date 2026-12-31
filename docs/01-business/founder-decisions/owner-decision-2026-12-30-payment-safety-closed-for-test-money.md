# Owner Decision 2026-12-30: FIX-COM-005 Is Closed for Test Money, with Two Checks Not Met

| Record | |
| --- | --- |
| Date | 2026-12-30 |
| Decided by | A part-owner of Fixora |
| How reached | The engineering lead said in plain words which two checks are not met and in which cases, and sent a text for the answer. The part-owner approved that text in the project chat |
| Applies to | Test money only. Real payments stay off |
| Related | `docs/requirements/wave-6/FIX-COM-005.md`; `docs/implementation/FIX-COM-005-plan.md`, "Completion evidence"; `docs/execution/wave-11/paid-pilot-readiness-checklist.md`, section 13 |

## Decision

1. FIX-COM-005 may be closed for test money only.
2. Two of its acceptance checks stay recorded as **not met**:
   - "No retry, replay or concurrent request creates a second authorization, capture, refund or payout": in rare cases a second card hold, refund or payout is still possible.
   - "Each exception kind is resolved by the fallback through commands only": some problem cases have no command that ends them.
3. In those cases Fixora stops the next payment and staff see an alert. Two cases are excepted: a card hold that runs out unnoticed, and an unclear refund while no payment to the company is waiting.
4. Real payments stay off until everything on the "before live keys" list is solved.

## Options considered

- **Chosen:** close it for test money, with the two checks recorded as not met.
- **Not chosen:** keep it open until both checks are met, which needs answers that only the owner, counsel and a run at the payment provider can give.

## Consequences (engineering reading)

- The two boxes stay unticked and their wording stays as it is. DONE means here: closed with these two exceptions, not that the boxes are met.
- Among the problem cases without a command: whose a payout is, when the provider's data changes or several payouts are concerned (G-COM-005-58). Nothing is sent for them, and their alert stays open.
- Whether the proof at the provider (Z-63) and the owner's answer about giving up a refund (Z-88) belong to the first of the two checks no longer has to be settled for test money. Both stay on the "before live keys" list.
- A case in which the next payment is not stopped, or nobody is told, and which is not one of the two excepted ones, is not covered by this decision. It is built, or it goes back to the owner.
- Nothing is approved for real money: no price, limit, wording or rule, and no live key.

## Waiting for an owner's words

Two more cases are put to an owner: one about card holds, one about the amount that is still owed (G-COM-005-38, -49, -50). The words come here as they are given, with their date. Until then this record does not cover them, and FIX-COM-005 is not closed.

## Follow-ups

- The "before live keys" list is section 13 of the paid-pilot checklist, with the register of Wave 6 behind it. Owner of the list: the engineering lead. The business rules on it wait for the owner, some of them with counsel.

## Counsel status

Not asked. It changes no customer wording, price or fee. Real money needs counsel's review of the payment items first.
