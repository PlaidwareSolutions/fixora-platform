# A dispute item on a payment

**Owner:** commerce (FIX-COM-005, G-COM-005-2; OD-W6-07 option A, OD-W6-13). **Implementation record:** `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-2. **State:** test money only; no deployable composes a live payment provider.

A homeowner's bank can take a charge back. The provider reports it, and Fixora opens an item on the payment for a staff member. Fixora never answers a dispute at the provider: a person does that there.

| Item kind | What it means | Close it when |
| --- | --- | --- |
| `DISPUTE_OPENED` | A dispute is open and recorded on the payment | You have handled it at the provider |
| `DISPUTE_CLOSED` | The provider closed it; the outcome is on the payment | You have checked that the provider shows the same outcome. **If the homeowner lost, closing the last item can free the payout** (see below) |
| `DISPUTE_NOT_RECORDED` | The provider reported a dispute, and **Fixora could not record it**. The payment looks normal, but the dispute may be real | **Only** when you have seen at the provider that no dispute of this charge is open |
| `PROVIDER_FACT_REFUSED` | A report did not fit the payment, for example more money than was charged, or a second dispute | You have found out at the provider what it was, and no dispute of this charge is open |

## Before you close `DISPUTE_NOT_RECORDED`

1. Open the payment at the provider and look at its disputes.
2. **A dispute is open:** leave the item open. It is what stops the payout and any refund. Handle the dispute at the provider.
3. **A dispute has ended:** leave the item open and ask the commerce lead. The rule for ended disputes covers only a dispute that Fixora recorded.
4. **There is no dispute of this charge:** close the item (`ResolveReconciliationItem`) and write in the reason what you looked at and when. Never write a card number.

**Closing the item lets the payout be released**, and nothing checks your answer (G-COM-005-4). If you are not sure, leave it open: a payout that waits can be sent later, and one that was sent cannot be taken back.

## The payout after a recorded dispute has ended

This is the rule while we use test money (Commerce specification, amendment of 2026-12-24). The provider's words are from our side: `WON` means the homeowner lost, `LOST` means the homeowner won.

| What happened | The contractor's payout |
| --- | --- |
| The dispute is open | Refused |
| `WON`, and every item is closed | A staff member can release it, if every other check passes |
| `WON`, and an item is still open | Refused until it is closed |
| `LOST` | Refused. The owner has not decided who bears the loss (G-COM-005-6) |
| `OTHER` | Refused. Ask the commerce lead |
| A second dispute, a different outcome later, or a report Fixora could not record | Refused, **also after you close the item**. Ask the commerce lead (G-COM-005-5) |

The payment still shows `DISPUTED` after a win. That is expected, and it cannot be refunded.
