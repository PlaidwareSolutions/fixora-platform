# G-COM-004-1: release the card hold when a job is cancelled (plan; step 1 merged)

**Status of this plan:** ready to build. An owner accepted ADR-0023 for test money on 2026-12-24 and allowed the cancellation message (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`).
**Step 1:** merged in pull request #753 (`docs/implementation/G-COM-004-1-step-1-plan.md`). Step 2: merged in pull request #896. Step 3 is built in two parts, not merged (`docs/implementation/G-COM-004-1-step-3-plan.md`). Step 4 is not built.
**Register:** G-COM-004-1 (b) and (c), OD-SVC-004-01, OD-W6-06, G-COM-006-1.
**Review tier when built:** HIGH (it calls the payment provider and adds payment states).

## 1. The rule in one example

A homeowner's card holds $300 for a repair. The job is cancelled before the card is charged. The full $300 is freed and nothing is charged. If the card was already charged, nothing here applies: a staff member decides on a refund.

## 2. The cancellation event (draft, not registered)

Service Execution publishes it in the transaction that moves a work order to `CANCELLED`, on every path into that state.

| Field | Meaning |
| --- | --- |
| `work_order_id`, `service_request_id` | The cancelled work order and its request |
| `state` | Always `CANCELLED` |
| `cause` | `REJECTED_SCOPE_CHANGE`, `SUPERSEDED` or `ASSIGNMENT_ENDED`: one per path in the state machine |
| `cancelled_at` | When it was cancelled |

- Name: `WORK_ORDER_CANCELLED`, version 1, owner `service-execution`. It follows `WORK_ORDER_CLOSED`: identifiers, closed codes and instants only. It carries no staff reason, person, price or address.
- Commerce consumes it. Marketplace Fulfillment may consume the same event to end the assignment, which is the other half of OD-SVC-004-01. That is a separate change, and it still needs the owner's answer.
- Work orders cancelled before the event exists announce nothing. A one-time read of payments still `AUTHORIZED` on a cancelled work order finds them.

## 3. Build steps

Each step is its own pull request.

| Step | Change | Size |
| --- | --- | --- |
| 1 | Service Execution publishes `WORK_ORDER_CANCELLED`; catalog, registry, schema and examples | One new event contract. No migration expected |
| 2 | `releaseAuthorization` on the payments port, the scripted provider and its suite, and the Stripe adapter with the `payment_intent.canceled` mapping (**it must tell a release by Fixora from one on the dashboard: ADR-0021, amendment 2026-12-25**) | A package contract change. A migration: the call record allows a fixed list of operations |
| 3 | Commerce: the states `VOID_PENDING` and `VOIDED`, a release intent, the consumer, the advance, the sweep and the person's confirmation | A migration (state check, transition guard, intents). The published payment answers gain the field `hold_release` (a published list of states may not grow, step 3 plan, section 4), and one new event says a hold was released |
| 3, same pull request | **Required.** A regular check that finds every payment still `AUTHORIZED` on a cancelled work order and starts its release. It is also the one-time read of old holds | A bounded Commerce job, with its own test. No migration of its own |
| 4 | Homeowner and staff screens show a released hold | Text waits for OD-W6-12 |

Step 3 is deployed after step 1 is live, and every screen that reads the payment status must accept the two new values before Commerce publishes them.

**Hard condition of step 3 (lead, 2026-12-24).** A worker that has step 1 but not Commerce's consumer marks `WORK_ORDER_CANCELLED` finished **with no failure record** (reproduced in the review of #753). The card hold stays and nobody is told. In each environment, in this order:

1. The `fixora-worker` that holds Commerce's consumer is live.
2. **Every older `fixora-worker` has stopped.** While one still runs, it can finish another event unseen.
3. The regular check then completes one full run. Step 3 is not complete in an environment before that, and until each payment it found is released or with a person.

**A regular check, not a single read.** Decided for this plan:

- A single read must be timed after the last old worker stops, by hand, in every environment, and again after any roll back. A check that runs again needs no timing: whatever a run missed, the next one finds.
- It is a Commerce job on the `payments` queue. It reads payments in `AUTHORIZED`, oldest first and bounded, asks Service Execution for the state of each work order through the port Commerce uses today, and starts the same release the consumer starts. The release is asked once for each payment, so the check and the consumer together never release twice.
- A work order whose state cannot be read is left for the next run. How often it runs is an engineering setting; the plan of step 3 sets it.

### Change of 2026-12-24 to step 2: a second migration

Step 2 has two migrations, not one. The coordinator accepted the second before it was built; the author of this plan has no conflict with it for step 3.

- **`0157_platform-payment-hold-release.sql`** (in the plan): the call record accepts `releaseAuthorization`. It also gains one nullable column, `hold_already_ended`, so the reason ADR-0023 RH-9 asks for survives a crash.
- **`0158_commerce-hold-release-report.sql`** (new): Commerce's record of a payment webhook accepts the subject `AUTHORIZATION_RELEASE`. **Reason:** once `payment_intent.canceled` is mapped, that record is where the report is stored. Without the change the insert is refused, the API answers an error and Stripe keeps retrying.

Both only widen: longer lists and one nullable column. 0157 and 0158 follow 0156 of the label reading (FIX-DIAG-013).

### Step 2 as built

- **The operation.** `releaseAuthorization({ operationId, authorizationReference, amount })`. The amount is the whole hold as Commerce recorded it, raises included. Stripe is sent no amount. The answer carries the amount Stripe reports, for step 3 to compare.
- **Released or expired.** A succeeded release says how the hold ended, and the call record keeps it:

| `holdAlreadyEnded` | Meaning |
| --- | --- |
| `false` | Fixora's call ended the hold: its own answer, or the report with its key, said so |
| `true` | The hold had ended before the call, or a read shows that it expired |
| `null` | A read shows that it ended, but not how |

- **Three meanings of `payment_intent.canceled`** (ADR-0021, amendment 2026-12-25, #838). In none of them does this step move a payment.

| Stripe's report | Read as | What happens |
| --- | --- | --- |
| With the key of Fixora's release | `AUTHORIZATION_RELEASE`, with the amount held | It settles that call. If no such call is found, one `UNMATCHED_AUTHORIZATION` item tells a person |
| No Fixora key: somebody cancelled the hold at Stripe | `AUTHORIZATION`, no amount | It joins its payment. One `PROVIDER_OUTCOME_UNKNOWN` item tells a person |
| No Fixora key, reason `automatic` or `expired`: the hold lapsed | Acknowledged only (`HOLD_ENDED_BY_PROVIDER`) | No item, no false alarm. The rule for it is still open (G-COM-006-1) |

  A report with the key of any other Fixora call is refused.
- **A hold already charged** is answered `DECLINED`.
- **An unclear answer** is settled only by a read of the hold or by the report with the release's key, and both need a person (PC-5a). The read needs the account and the hold's reference as its scope.
- **Only news of the same hold counts** (review of #862). The call record keeps no hold, only the fingerprint of the request. So before an answer, a read or a report settles a release, the hold it names is compared with the one asked for. News of another hold settles nothing, even with the right amount and the right key: a report is kept and one `UNMATCHED_AUTHORIZATION` item tells a person, and a read or an answer leaves the release unclear.
- **A lost answer is never sent again.** The repeat that a person may ask for since G-COM-002-9 (#827) is for a customer or a company record only; a release asked for that way is answered from the record, and nothing is sent.
- **The shared port suite** of FIX-COM-006 (#872) has the release's cases, for the fake and the Stripe adapter: ended by this call, already ended, already charged, another amount than the recorded hold, and the four failures.
- **Nothing calls the operation yet.** Step 3 does.

### Rules step 3 must hold itself (review of #862)

- **One release for each payment.** The call record stops a repeat of the same operation id only. Two releases of one hold under two operation ids are both sent, and both succeed (the second as already ended). Step 3 must refuse the second before it is recorded.
- **Contradicting answers.** `saved-answers.ts` in Commerce lists the payment calls whose own answer is compared again later. `releaseAuthorization` is not in that list, because nothing sends it yet. Step 3 adds it, with a test.
- **Work that was completed.** Before a release is recorded, and again just before it is sent, Commerce asks Service Execution whether the work order was completed. A homeowner can cancel after the work is done and before that news arrives. Completed, unknown or a failed read: no release, and one item for a person.
- **A charge that was held back** because the job had ended leaves the payment in `CAPTURE_PENDING` with the hold still on the card, so a search for `AUTHORIZED` payments misses it. Step 3 must find it too, and release only when no charge was sent or the recorded one was not applied. A raise held back the same way leaves the payment `AUTHORIZED`; its closed request must not block the release.

### Notes for step 3, not built yet

- The rule on who has the job is `assignmentStandingOf`: release only on `TAKEN_BACK`. The Fulfillment port of G-COM-002-22 also answers it; use the same completed-work read as G-COM-002-22. Test the order: complete, cancel, deliver the news late.
- Adopted: when a job is taken back from a company, or the homeowner cancels the request, Fixora frees that hold by itself through the regular check, with no new Fulfillment event. Recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; looked at again before live keys. Record it as a dated amendment of ADR-0023.
- Nothing is released when a charge was sent, is unclear or succeeded, or while a raise is open or unclear. An unknown end reason releases nothing and tells a person. No cancellation fee is assumed.
- Homeowner cancellation is the third trigger: show it with the real command.
- Just before the send, under the payment row's lock, ask again whether the job is still taken back or cancelled and whether a charge exists. Test a job given back to the same company within five minutes.
- The regular check is bounded, oldest first, and rows that keep failing cannot starve it. A check that fails for good reaches a person.
- The homeowner and staff screens accept `VOID_PENDING` and `VOIDED` in the same pull request, and the contract says how an older reader treats a new value.

### What must be live first

| Order | What | Why |
| --- | --- | --- |
| 1 | Migrations 0157 and 0158 | The new code reads the new column on every payment call |
| 2 | `fixora-worker` of step 2 | An older worker cannot read the new subject. Its sweep fails on the report and marks it as waiting for a person (`SWEEP_FAILED`) for good: a later worker does not take it up |
| 3 | `fixora-api` of step 2 | It holds both the Stripe mapping and the code that stores the report, so neither is live without the other |
| 4 | The Stripe endpoint is subscribed to `payment_intent.canceled` (the mapping list has it since #838) | Reports of a release are read only from row 3 on. Reports without a Fixora key are read since #838 |
| 5 | Step 3 | It makes the first release call |

**To check in the sandbox before step 3 (review of step 2, by reading):** Stripe may also send `refund.*` events when a hold is cancelled. With the key of Fixora's release the verifier refuses them (`verifier.ts`), so Stripe would keep sending them.

**A report of a release that arrives too early:** the older API answers `WEBHOOK_PAYLOAD_INVALID` and stores nothing. Stripe sends it again for a limited time, so it is stored only if row 3 is done by then. That time is about three days in live mode; for test mode, which is all Fixora uses, it has to be checked in the sandbox run. After it, somebody has to resend the report from Stripe. Row 4 prevents this.

## 4. What the tests must prove

1. Each of the three paths into `CANCELLED` publishes one event. A repeated delivery changes nothing.
2. A held payment is released once, in full. Nothing is charged and no fee row is written.
3. A cancelled job with no payment, or with one that failed, was charged or was refunded, is left alone.
4. A charge and a cancellation at the same moment end in exactly one of the two, in both orders.
5. A hold or a raise confirmed after the cancellation is released.
6. A lost answer sends nothing twice and reaches a person. A webhook that arrives first is joined to the same call.
7. A hold that already lapsed ends as `VOIDED`, not as an error.
8. No later charge, raise or new hold is possible on a `VOIDED` payment.
9. The regular check releases the hold of a job cancelled while no consumer read the event, once, also beside the consumer; it leaves every other payment alone, and it takes up an unreadable work order again on the next run.
10. Step 3 or earlier: a list of every place in the code that saves a work order's state, held by a test, so that no later command can save `CANCELLED` without its event.

## 5. Not decided here

- Whether a cancellation ever costs anything, how much, and until when it is free (OD-W6-06, founder with counsel).
- Who may cancel a job and when (OD-W4-10 remainder).
- What a homeowner is told (OD-W6-12).
