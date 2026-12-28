# G-COM-004-1 step 3: the hold of an ended job is freed

**Rule:** ADR-0023 and its amendment of 2026-12-25. **Plan of all steps:** `docs/implementation/G-COM-004-1-plan.md`. **Review tier:** HIGH. **Test money only.**

**Changed on 2026-12-28.** Fixora frees a hold by itself only when Service Execution says that no work was started. Founder direction 3 of 2026-12-28 protects payment for authorized work and materials. It supersedes, in part, the owner record of 2026-12-24 ("the whole hold is freed, by itself"): the conflict is C-8 of `docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`. That record stays as written. The narrower rule is the recommended option, confirmed by the part-owner on 2026-12-28 for test money (`docs/01-business/founder-decisions/owner-decision-2026-12-28-card-hold-only-before-work.md`). Not decided here: any fee, and who earns it.

## 1. Two pull requests

| Part | What it gives | Safe alone, because |
| --- | --- | --- |
| 3a | The states `VOID_PENDING` and `VOIDED`, the database rules, the published fields, what both screens show, and the whole release: the ask, the send, the answers and what a person does with an unclear one | Nothing in the running programs asks for a release. No payment can enter the new states |
| 3b | What starts it: the consumer of `WORK_ORDER_CANCELLED` and the regular check | It uses only what 3a holds, and 3a is live everywhere first |

## 2. When a hold is freed

Commerce asks two domains, always in this order: Service Execution for the work order, then Fulfillment for how its assignment ended.

| Work order | Its assignment | Result |
| --- | --- | --- |
| `CANCELLED`, and no work was started | Live, or taken back from the company | Freed |
| `CANCELLED`, and work was started or nobody can tell | Live, or taken back from the company | A person decides |
| `CANCELLED` | Ended because the work was completed, or for an unknown reason | A person decides |
| Not completed, and no work was started | Taken back by staff, or the homeowner cancelled. The whole question gives this twice | Freed |
| Not completed, and work was started or nobody can tell | Taken back by staff, or the homeowner cancelled | A person decides |
| `COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED` | Taken back | A person decides: the company may be owed money |
| Any | Live or completed | Not freed |
| Unknown state, unknown work order | Any | A person decides |

**Whether work was started** is the answer `workStart` of `GetApprovedScopeVersion` (G-FUL-002-1 step 2). Only `NOT_STARTED` frees a hold. `STARTED`, `NOT_KNOWN`, a value Fixora does not know and a missing one all leave it. `NOT_STARTED` means that nobody pressed "start"; it is no proof that no material was bought.

And the card must be free of a charge: no charge was asked for, or each one took nothing for certain (never sent, or not taken at its only attempt) and no report says otherwise. A **declined** charge stays with staff, who can try it again. A hold or a raise without a clear answer is settled first.

## 3. Asked, sent, answered

1. **Asked.** Under the payment's lock: the payment moves to `VOID_PENDING` and the request is written down. From here every charge and raise is refused. The database allows one release for each payment, for all time.
2. **Sent.** Section 2 is asked again. The job is asked just before the claim, outside the transaction, because it is another domain's data. Charges, holds and raises are asked in the claim itself, under the payment's lock. When anything is in doubt, nothing is sent and a person gets `HOLD_NOT_RELEASED`. When work was started or completed meanwhile, or nobody can tell whether it was started, or the card may have been charged, the ask is taken back too: the payment returns to `AUTHORIZED` or `CAPTURE_PENDING`. That needs proof, under the lock of every send, that nothing was ever sent.
3. **Answered.** The full amount of the same hold: `VOIDED`, and `PAYMENT_AUTHORIZATION_VOIDED` is published once. A hold that had lapsed counts as freed, and the audit row says so. No fee is recorded.

| The provider | What happens |
| --- | --- |
| Gave no clear answer | Never sent again. A person reads the hold and confirms |
| Was not reached | A person has it sent again, under the same operation. The 23 hours of G-COM-005-25 do not apply: a second release moves no money |
| Refused | A person asks the provider about the hold; once it shows as gone, a person confirms that: `VOIDED`. The item cannot be closed while the payment waits |
| Says that the hold was charged | A person decides. The item cannot be closed while the payment waits |
| Refused, and later reports by itself that this hold is gone | `VOIDED`. The item can then be closed |

## 4. What starts it (part 3b)

- **The news.** `commerce.work-order-cancelled` reads `WORK_ORDER_CANCELLED` and records the ask in the event's own transaction, so no charge is possible from then on. It sends nothing. A work order cannot be cancelled once its work was completed, so the event itself answers that question. When a charge or an open request is in the way it writes nothing: the check looks again. A worker without the provider of the payment asks for nothing either.
- **The regular check.** In the job on the `payments` queue, every five minutes, before the other steps and with a bound of its own (one minute, 100 requests and 100 payments). First it sends what was asked for and never sent. Then it looks at the payments in `AUTHORIZED` and `CAPTURE_PENDING` of its own provider, oldest first. It finds jobs taken back without a cancelled work order, holds that landed late, charges held back, and whatever a worker missed.
- **Nothing starves.** Each run goes on where the last one stopped and starts again at the end. The place and the failure counts are kept in the memory of one worker, as `EvaluatePayouts` keeps them. No table and no database change.
- **A person is told once for each payment** (`HOLD_NOT_RELEASED`) when a job ended and its hold is not freed: work was started or completed, nobody can tell whether it was started, nobody knows how the job ended, or a charge or request is in the way ten minutes after the latest one was asked for. When work was started or completed it is told beside any other open item, because work may be owed and the other item says nothing about it; in every other case not beside an open item. A job taken back only moments ago is told to nobody. When the job cannot be read five counted times, 30 minutes apart, the item is `SWEEP_ADVANCE_FAILED`; when staff close that one while it goes on failing, it comes back after five more.
- **Without a payment provider** the check reads nothing.
- **A list of every place that saves a cancelled work order** (plan, section 4, item 10) is held by the tests of step 1.

## 5. What the API says

`contracts/api/README.md` forbids a new value in a published list, because a client that does not know it breaks. So `state` keeps its values and `hold_release` was added: `PENDING` (with `state` `AUTHORIZED`) or `RELEASED` (with `state` `CREATED`). This replaces "the published payment status gains two values" in the plan of all steps. The homeowner sees no new sentence: the approved texts have none.

## 6. Limits

- **A person's case ends no hold.** When work was started, no command frees the hold or takes part of it: the money stays on the card until its bank drops it, after about seven days. A charge is refused too once the work order is cancelled. The staff command that ends such a case was decided for test money on 2026-12-28 and is the next step (register G-COM-004-1).
- **Its case stays in sight.** The `HOLD_NOT_RELEASED` item cannot be closed until the payment was charged or the hold was freed (`REQUEST_STUCK`): also when the hold is older than the provider keeps one, and when the payment ended without a charge. It never closes by itself. No staff command decides such a case yet; that is the next step (register G-COM-004-1).
- **On the way, not started.** A job that ends after the technician set out and before the start frees its hold. Confirmed on 2026-12-28 for test money. Whether something is owed for the way is not decided (F-1).
- **A start at the same moment is waited for (added 2026-12-28).** "Start work" reads the assignment without a lock and saves later, so a start can be saved after the job was taken back. Such a job therefore counts as ended only once every request from before is over: ten minutes after the end of its assignment. Until then nothing is sent, nobody is told, and the next check looks again. The ten minutes are no new number: they are the platform's longest lease of a running request (`MAX_LEASE_MS`). `API_REQUEST_TIMEOUT_MS` can now be set to half of it at most, so the wait covers the longest request twice; it is ten seconds everywhere today. A cancelled work order needs no wait, because a start is refused under its lock. **What stays:** the request limit answers the caller and does not stop the database work, so a start that is saved more than ten minutes after its job was taken back would still be missed.
- **A refused release waits for a person.** The payment stays `VOID_PENDING` and its item stays open. It ends when the provider reports that the hold is gone, or when staff ask the provider about the hold, the answer shows it gone, and a person confirms that (added 2026-12-28; no new release is sent). When the provider says that the hold was charged, Fixora has no command to settle it: nobody charged it through Fixora, and what follows must first be agreed. Registered as blocking live keys.
- **An attempt that did not reach the provider, and then the work is completed:** the ask is not taken back, because an attempt was made. The hold can no longer be charged in Fixora. Registered with it.
- **A charge that was held back before it was sent** cannot be asked again once the ask is taken back. That is so without a release too.
- **To check in the sandbox:** whether Stripe sends `refund.*` events with the release's key when a hold is cancelled. The verifier refuses them today, so Stripe would keep sending them.

## 7. Before it is live

Test money only. The order, and how to see that the check has finished once, is in `docs/runbooks/card-hold-release.md`: the database change 0167, `fixora-api` and `fixora-worker` of part 3a everywhere, then part 3b, every older worker stopped, one full pass of the check.
