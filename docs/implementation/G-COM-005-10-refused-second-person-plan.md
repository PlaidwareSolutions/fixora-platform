# G-COM-005-10 A refused second-person attempt is audited: plan

Tier HIGH (staff money actions). Built 2027-01-01. No migration, no contract change, no change of any refusal.

## What is missing

Where two people are needed, the second step by the same person is refused. The refusal rolls its transaction back, and everything written in it goes too, so nothing says that it was tried.

## What is built

1. **The pipeline** (`apps/api/src/http`) has an opt-in step for a route, `afterRefusal`. It runs when the route's own work was refused, after its transaction has ended and before the answer is sent. It holds no second database connection while the first is in use. If it fails, that is logged and the refusal is answered as before. The answer waits for it 2 seconds at most, and never longer than half of the time the request has left. Otherwise a slow write would turn a clear refusal into "the outcome is not known", which invites another try. A row that is no longer waited for may still be written later; for an audit row that is right.
2. **Commerce** decides which refusals are meant: `SECOND_PERSON_NEEDED`, `PAYEE_SET_UP_BY_YOU` and `PAYOUT_SENT_BY_YOU`, and no other. For these it writes one audit row in a transaction of its own.
3. **Every staff route of Commerce that changes something** has the step, so a new two-person rule is covered when it uses one of these codes.

## The row

| Field | Value |
|---|---|
| Actor | the signed-in staff member |
| Action | `payment.second-person.refused`, `payout.second-person.refused`, `payee.second-person.refused` or `reconciliation-item.second-person.refused` |
| Resource | what the address of the request names: the payment, the payout, the company or the item |
| After | `request` (the operation's name), `rule` (the code), and the refund, record or item that the address names as well |

No reason text, amount or provider reference. The row is kept as every audit row is.

## Decisions

- **One row for each attempt.** Each refused request has a row of its own.
- **Not audited:** a page that only shows that somebody else is needed, and a request that is refused for another reason first. Neither is an attempt at the two-person rule.
- **The row is written before the answer,** so a refusal that staff saw has its row unless the write failed or took too long, which the log says.

## Proof

- `apps/api/src/http/after-refusal.test.ts`: order, once, never for a success, a failure of the step, a step that never ends, the deadline.
- `domains/commerce/src/application/commands/refused-second-person.test.ts`: which refusals count, and what the row holds.
- `apps/api/src/routes/commerce.test.ts`: exactly the staff routes that change something have the step.
- `apps/api/src/payment-outage-drills.integration.test.ts` over HTTP on a real database: the refused person has one row, nothing else of the request is kept, and the other person's has none.
