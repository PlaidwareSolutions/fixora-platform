# A dispute item on a payment

**Owner:** commerce (FIX-COM-005, G-COM-005-2; OD-W6-07 option A, OD-W6-13). **Implementation record:** `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-2. **State:** test money only; no deployable composes a live payment provider.

A homeowner's bank can take a charge back. The provider reports it, and Fixora opens an item on the payment for a staff member. Fixora never answers a dispute at the provider: a person does that there.

| Item kind | What it means | Close it when |
| --- | --- | --- |
| `DISPUTE_OPENED` | A dispute is open and recorded on the payment | You have handled it at the provider |
| `DISPUTE_CLOSED` | The provider closed it; the outcome is on the payment | You have noted the outcome |
| `DISPUTE_NOT_RECORDED` | The provider reported a dispute, and **Fixora could not record it**. The payment looks normal, but the dispute may be real | **Only** when you have seen at the provider that no dispute of this charge is open |
| `PROVIDER_FACT_REFUSED` | A report did not fit the payment, for example more money than was charged, or a second dispute | You have found out at the provider what it was, and no dispute of this charge is open |

## Before you close `DISPUTE_NOT_RECORDED`

1. Open the payment at the provider and look at its disputes.
2. **A dispute is open:** leave the item open. It is what stops the payout and any refund. Handle the dispute at the provider.
3. **A dispute has ended:** leave the item open and ask the commerce lead. What an ended dispute does to the payout does not cover this case.
4. **There is no dispute of this charge:** close the item (`ResolveReconciliationItem`) and write in the reason what you looked at and when. Never write a card number.

**Closing the item lets the payout be released**, and nothing checks your answer (G-COM-005-4). If you are not sure, leave it open: a payout that waits can be sent later, and one that was sent cannot be taken back.
