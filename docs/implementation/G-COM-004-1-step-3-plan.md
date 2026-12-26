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
2. **Sent.** Section 2 is asked again. The job is asked just before the claim, outside the transaction, because it is another domain's data. Charges, holds and raises are asked in the claim itself, under the payment's lock. When anything is in doubt, nothing is sent and a person gets `HOLD_NOT_RELEASED`. When the work was completed meanwhile, or the card may have been charged, the ask is taken back too: the payment returns to `AUTHORIZED` or `CAPTURE_PENDING`. That needs proof, under the lock of every send, that nothing was ever sent.
3. **Answered.** The full amount of the same hold: `VOIDED`, and `PAYMENT_AUTHORIZATION_VOIDED` is published once. A hold that had lapsed counts as freed, and the audit row says so. No fee is recorded.

| The provider | What happens |
| --- | --- |
| Gave no clear answer | Never sent again. A person reads the hold and confirms |
| Was not reached | A person has it sent again, under the same operation |
| Refused, or says the hold was charged | A person decides. The item cannot be closed while the payment waits |
| Refused or was not reached, and later reports that this hold is gone | `VOIDED`, also when the request is still open. The item can then be closed. Never when a charge is not ruled out |

**A person's `READ` of the charge can say more than its answer did** (G-COM-005-12). When the provider's own record shows the hold as charged, the charge is not ruled out: no release is asked for, and one that is asked is not sent and is taken back, so staff can record the charge. When the read comes back while a release is under way, a person gets an item in any case. While a release is asked, no new read of the charge can be started.

## 4. What starts it (part 3b)

- **The news.** `commerce.work-order-cancelled` reads `WORK_ORDER_CANCELLED` and records the ask in the event's own transaction, so no charge is possible from then on. It sends nothing. A work order cannot be cancelled once its work was completed, so the event itself answers that question. When a charge or an open request is in the way it writes nothing: the check looks again. A worker without the provider of the payment asks for nothing either.
- **The regular check.** In the job on the `payments` queue, every five minutes, before the other steps and with a bound of its own (one minute, 100 requests and 100 payments). First it sends what was asked for and never sent. Then it looks at the payments in `AUTHORIZED` and `CAPTURE_PENDING` of its own provider, oldest first. It finds jobs taken back without a cancelled work order, holds that landed late, charges held back, and whatever a worker missed.
- **Nothing starves.** Each run goes on where the last one stopped and starts again at the end. The place and the failure counts are kept in the memory of one worker, as `EvaluatePayouts` keeps them. No table and no database change.
- **A person is told once for each payment** (`HOLD_NOT_RELEASED`) when a job ended and its hold cannot be freed: the work was completed first, nobody knows how the job ended, or a charge or request is in the way ten minutes after the latest one was asked for. Never beside another open item of that payment. When the job cannot be read five counted times, 30 minutes apart, the item is `SWEEP_ADVANCE_FAILED`.
- **Without a payment provider** the check reads nothing.
- **A list of every place that saves a cancelled work order** (plan, section 4, item 10) is held by the tests of step 1.

## 5. What the API says

`contracts/api/README.md` forbids a new value in a published list, because a client that does not know it breaks. So `state` keeps its values and `hold_release` was added: `PENDING` (with `state` `AUTHORIZED`) or `RELEASED` (with `state` `CREATED`). This replaces "the published payment status gains two values" in the plan of all steps. The homeowner sees no new sentence: the approved texts have none.

## 6. Limits

- **A few milliseconds.** Work completed between the last question and the call is not seen. The hold is then freed although the work is done. Asking in the same transaction is not possible across domains.
- **A refused release waits for the provider.** The payment stays `VOID_PENDING` and its item stays open until the provider reports that the hold is gone. That report must carry the release's own key: a hold that lapses at Stripe is only acknowledged, and one cancelled on Stripe's own page comes without the key and the amount. If no such report comes, or the provider says that the hold was charged, Fixora has no command to settle it. Registered as blocking live keys.
- **An attempt that did not reach the provider, and then the work is completed:** the ask is not taken back, because an attempt was made. The hold can no longer be charged in Fixora. Registered with it.
- **A charge that was held back before it was sent** cannot be asked again once the ask is taken back. That is so without a release too.
- **To check in the sandbox:** whether Stripe sends `refund.*` events with the release's key when a hold is cancelled. The verifier refuses them today, so Stripe would keep sending them.

## 7. Before it is live

Test money only. The order, and how to see that the check has finished once, is in `docs/runbooks/card-hold-release.md`: the database change 0163, `fixora-api` and `fixora-worker` of part 3a everywhere, then part 3b, every older worker stopped, one full pass of the check.
