# G-COM-004-1 step 3: the hold of an ended job is freed

**Rule:** ADR-0023 and its amendment of 2026-12-25. **Plan of all steps:** `docs/implementation/G-COM-004-1-plan.md`. **Review tier:** HIGH. **Test money only.**

## 1. Two pull requests

| Part | What it gives | Safe alone, because |
| --- | --- | --- |
| 3a | The states `VOID_PENDING` and `VOIDED`, the database rules, the published fields, what both screens show, and the whole release: the ask, the send, the answers and what a person does with an unclear one | Nothing in the running programs asks for a release. No payment can enter the new states |
| 3b | What starts it: the consumer of `WORK_ORDER_CANCELLED` and the regular check | It uses only what 3a holds, and 3a is live everywhere first |

## 2. When a hold is freed

Commerce asks two domains, always in this order: Service Execution for the work order, then Fulfillment for how its assignment ended.

| Work order | Its assignment | Result |
| --- | --- | --- |
| `CANCELLED` | Live, or taken back from the company | Freed |
| `CANCELLED` | Ended because the work was completed, or for an unknown reason | A person decides |
| Not completed | Taken back by staff, or the homeowner cancelled. The whole question gives this twice | Freed |
| `COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED` | Taken back | A person decides: the company may be owed money |
| Any | Live or completed | Not freed |
| Unknown state, unknown work order | Any | A person decides |

And the card must be free of a charge: no charge was asked for, or each one took nothing for certain (never sent, or not taken at its only attempt) and no report says otherwise. A **declined** charge stays with staff, who can try it again. A hold or a raise without a clear answer is settled first.

## 3. Asked, sent, answered

1. **Asked.** Under the payment's lock: the payment moves to `VOID_PENDING` and the request is written down. From here every charge and raise is refused. The database allows one release for each payment, for all time.
2. **Sent.** Section 2 is asked again. The job is asked just before the claim, outside the transaction, because it is another domain's data. Charges, holds and raises are asked in the claim itself, under the payment's lock. When anything is in doubt, nothing is sent and a person gets `HOLD_NOT_RELEASED`.
3. **Answered.** The full amount of the same hold: `VOIDED`, and `PAYMENT_AUTHORIZATION_VOIDED` is published once. A hold that had lapsed counts as freed, and the audit row says so. No fee is recorded.

| The provider | What happens |
| --- | --- |
| Gave no clear answer | Never sent again. A person reads the hold and confirms |
| Was not reached | A person has it sent again, under the same operation |
| Refused, or says the hold was charged | A person decides. The item cannot be closed while the payment waits |

## 4. What the API says

`contracts/api/README.md` forbids a new value in a published list, because a client that does not know it breaks. So `state` keeps its values and `hold_release` was added: `PENDING` (with `state` `AUTHORIZED`) or `RELEASED` (with `state` `CREATED`). This replaces "the published payment status gains two values" in the plan of all steps. The homeowner sees no new sentence: the approved texts have none.

## 5. Limits

- **A few milliseconds.** Work completed between the last question and the call is not seen. The hold is then freed although the work is done. Asking in the same transaction is not possible across domains.
- **A refused release has no way out in Fixora.** The payment stays `VOID_PENDING`, its item stays open, and the bank lets the hold lapse. Staff look at the provider.
- **To check in the sandbox:** whether Stripe sends `refund.*` events with the release's key when a hold is cancelled. The verifier refuses them today, so Stripe would keep sending them.

## 6. Before it is live

Test money only. In each environment: the database change 0159, then `fixora-api` and `fixora-worker` of part 3a, both everywhere, then part 3b.
