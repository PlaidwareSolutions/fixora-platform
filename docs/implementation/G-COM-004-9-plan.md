# G-COM-004-9: a provider report that matches no payment reaches a person (plan)

**Status:** step 1 (pull request #760) is on `main` as commit `32d340d64`. Step 2 (this branch) is built and must not be released before section 6 is satisfied.
**Register:** G-COM-004-9 and G-COM-005-7. **Decisions it follows:** ADR-0019 PC-7 and PC-9, ADR-0021 SC-11, OD-W6-08 option A, OD-W6-25 option A.
**Review tier:** HIGH for both (a money record and its event contract). Money is test money only. No deployed service composes a payment provider and the webhook address is off, so no such report exists in any environment.

## 1. The gap in one example

A staff member refunds $50 on the provider's own dashboard. The provider tells Fixora, and Fixora finds no request of its own behind it. Today Fixora keeps the report and writes a count to a log. Nobody sees it on a screen. After this change it opens a reconciliation item that staff can list and close with a reason.

## 2. What opens an item, and what could repeat

"Now" is `main` at 2026-12-24. The provider sweep (`provider-sweep.ts`) decides every row, once every 5 minutes.

| # | Report | Reason recorded | Now | After |
| --- | --- | --- | --- | --- |
| 1 | A refund made on the provider's dashboard | `STILL_HELD` after 10 minutes | Log count | `UNMATCHED_REFUND` |
| 2 | A capture, hold or raise without Fixora's operation id | `STILL_HELD` after 10 minutes | Log count | `UNMATCHED_CAPTURE`, `UNMATCHED_AUTHORIZATION` |
| 3 | A payout report that matches no release | `STILL_HELD` or `NO_INTENT` | Log count | `UNMATCHED_PAYOUT` |
| 4 | A report about a provider call Commerce has no request for | `NO_INTENT` | Log count | The kind of its subject |
| 5 | A dispute that names no charge (G-COM-005-7) | `DISPUTE` | Log count | `UNMATCHED_DISPUTE` |
| 6 | A dispute whose charge no capture holds after a day, since 2026-12-30 after 10 minutes (G-COM-005-7) | None: it is not concluded, so a late capture can still join it | Log count on every run | `UNMATCHED_DISPUTE`, and it can still join later |
| 7 | A report whose stored receipt is gone | `NO_RECEIPT` | Item only for a dispute of a known charge | The kind of its subject when no payment is known |
| 8 | A report the sweep failed on | `SWEEP_FAILED` | As row 7 | As row 7 |

Unchanged: a report that names a payment keeps the item it opens today. An event the adapter refuses (`WEBHOOK_PAYLOAD_INVALID`) is never recorded, so it opens nothing here; that is G-COM-006-3.

**What can repeat, and what stops it**

| Repeat | What stops a second item |
| --- | --- |
| The provider delivers the same event again | The receipt and the unique `(provider, provider_event_id)` of `provider_events`. The second delivery writes nothing |
| Every sweep run sees the same report | Rows 1 to 5, 7 and 8: one sweep record for each report, for good (primary key). Row 6: the check of D-3 |
| Two workers sweep at once | The lock on the report's row, then the lock of D-3 on the provider's object |
| Several events about one refund, dispute or payout (a dispute sends one for each step) | D-3: while an item about that object is open, later reports join it |
| A report that failed is tried again | The attempt and the item commit together, or neither does |

One report can therefore never open two items. A new report about the same object, received after a person closed the item, opens one new item: it is news nobody has seen.

## 3. Decisions

- **D-1. An item with no payment.** A row of `commerce.reconciliation_items` with `payment_id` and `payout_id` empty, `provider_event_id` set, and a difference of zero, because nothing is compared. No migration: the columns already allow it.
- **D-2. Five kinds, one for each thing a person checks at the provider:** `UNMATCHED_AUTHORIZATION` (a hold or a raise), `UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_DISPUTE`, `UNMATCHED_PAYOUT`. The technical reason stays on the sweep record.
- **D-3. One open item for each provider object.** Under a transaction lock named by the provider and its object reference, a report is covered when an item of the same kind about the same object is open, or was opened after the report was recorded. A report that came while the item was open, and was not yet joined to it when it was closed, therefore opens one new item: nobody has looked since it arrived. A covered report opens nothing. A report with no reference is covered only by an item that names the same event.
- **D-4. Closing an item never settles its report.** The rule that stops a payout reads the item the *report's own record* names. For row 6 the record names none, so closing the item does not mark the dispute as dealt with. If its capture arrives later, the dispute is applied and the payout is refused as today. A test holds this. *Changed 2026-12-29 for payouts only (G-COM-002-20, part 3): closing the `UNMATCHED_PAYOUT` item of a report ends what that report holds back; a different person then sends the payout again.*
- **D-4a. Closing the last item can free the payout of an ended dispute, so it needs a second person** (corrected 2026-12-24, review of #772). When the dispute is joined and the homeowner then loses it, the unmatched item still holds the payout until somebody closes it. That person may not release or retry the payout: `closedDisputeItem` counts an `UNMATCHED_DISPUTE` item when its report is one of the payment's (G-COM-005-4). Before this correction one person could do both.
- **D-5. The event.** `RECONCILIATION_EXCEPTION_CREATED` version 2 is version 1 with `payment_id` nullable (still required) and the five kinds. An `UNMATCHED_*` kind never names a payment; every other kind may name one or none, because a contractor's onboarding item will have none either. Commerce publishes version 2 for every item, so a consumer reads one version; version 1 stays registered.
- **D-6. Operations reads versions 1 and 2** through the timeline consumer that exists. An event with no payment names no case subject, so it writes no timeline entry and is finished. Staff see these items in the list, not on a case.
- **D-7. One staff list.** `listReconciliationItems` (FIX-OPSW-008, on `main` with pull request #761) is the only list. It holds both ids empty for these items.
- **D-8. The staff close.** A new command on the item's id and version, for items with no payment only; an item of a payment keeps today's close. `ResolveUnmatchedReconciliationItem`, `POST /api/v1/manage/reconciliation-items/{reconciliationItemId}/resolve`. It needs a reason, the payment permission today's close uses (`payment.reconcile`), and a sign-in with two steps in the last 15 minutes. It writes one audit row. It changes the item and nothing else. The checks "not the payer" and "not a member of the company being paid" cannot run, because no payment is known; the audit row names the person.

## 4. May a contractor be paid while such an item is open? (option C since 2026-12-30, for test money)

**Changed 2026-12-30: option C, for test money. It replaces option B below.** Recommended option taken under the part-owner's standing instruction, not a separate answer. The reason: the owner's word for closing FIX-COM-005 says that in such cases Fixora stops the next payment and staff see an alert, and with option B Fixora stopped nothing.

- **What stops.** From the moment a dispute that no payment has is recorded, no payout is released, retried, sent again or started again (`UNMATCHED_DISPUTE_OPEN`), and a release already asked for is not sent. The condition is the one the warning had (`hasUnmatchedDispute`). A payout is still checked and still becomes ready.
- **Right before the send.** The claim of a send asks once more, under a lock that every dispute report takes too. A report that is being saved is waited for and seen. One that comes later finds the send already begun: that payout follows the rules it had before, and the next one is stopped.
- **When it ends.** When a person closes the item, or when a payment gets the dispute. Then only that payment's payout is refused.
- **Nothing gets stuck.** A release that was stopped before its send ends with a `PROVIDER_CALL_NOT_SENT` item, and staff start the payout again afterwards. A repeat that was stopped is asked for again.
- **What staff see, and when.** At once: a notice on the page of every payout that can be checked or sent, and the refusal in words. After 10 to 15 minutes: the item in the list of open items on `/ops/payments`. Until 2026-12-30 the item came after a day, and nobody could have ended the stop before that. Nobody gets an email or a message on a phone.
- **The cost, known and accepted for test money:** one unknown report holds back every contractor's pay until somebody has looked.
- **A later report of a dispute that names a charge,** received while its item was open, is not covered by closing that item. Payouts stop again until the sweep has opened a new item, within 15 minutes, and a person has closed that one too.
- **One lock for all companies.** The claims of all payouts and the reports of disputes queue at one lock for the moment of the claim, never during a call to the provider. Nothing limits how long they wait. **To consider before live keys:** a time limit for that wait, and one lock for each provider.
- **Who may send afterwards.** As before: whoever closed the item is refused the payout of that dispute's own payment once Fixora knows it. For every other payout the closer is not refused, because nothing links the two.
- **Limits.** A report that never reached Fixora, or that nobody could read, stops nothing. An item closed by mistake lets the disputed job be paid. **It is looked at again before live keys.**

**The text below is the decision of 2026-12-24, kept as it was.**

**May a contractor be paid while such an item is open?** Example: the provider reports a $300 dispute that Fixora cannot match to a job. Meanwhile a staff member presses Pay on a $300 job. It may be the same job, and Fixora cannot tell.

| Option | What happens | Cost |
| --- | --- | --- |
| A | Nothing stops. Staff see the item in the list | The disputed job could be paid by mistake |
| B | Staff see a warning before they release any payout | A person must read it |
| C | Every payout waits while an `UNMATCHED_DISPUTE` item is open | One unknown report stops every contractor's pay |

**Decided 2026-12-24: option B, for test money only.** Staff see a warning before they release any payout while an `UNMATCHED_DISPUTE` item is open. It does not block. This is the recommended option, taken under a part-owner's standing instruction of 2026-12-24 to take recommended options; it was not a separate answer. Pull request #764 holds the decision record.

**Built (2026-12-24).** The staff payout view says `unmatched_dispute_open` from the moment such a dispute is recorded, for every payout, because Fixora cannot tell which one it is about. It does not wait for the item, which can open a day later. It ends when a person closes the item, or when a payment gets the dispute: from then on only that payment's payout is refused, although the item stays open. While it is true, the payout's page warns above its actions, with a link to the open items, and the confirmation of a release, a retry or a repeated request begins with the warning. Nothing is blocked. The page says that the item can take a day to appear, and that the list starts with the oldest and may not show every item. **Limits:** the page says what its last read said, so a dispute recorded after that shows at the next read. A report that never reached Fixora shows nowhere. **For #814:** its "send again" button also sends a payout, so it needs the same warning on the page and in its confirmation. **The decision covers test money only, so G-COM-005-7 is decided again before live keys.**

## 5. Tests

1. Each row of section 2 opens one item with the right kind, no payment, one version 2 event and no movement of any payment or payout.
2. Each repeat of section 2 opens none. Two sweeps at once open one.
3. A new report after the item was closed opens one new item.
4. Row 6 still joins a late capture, with its item open and with it closed, and the payout stays refused.
5. The close: refused without the permission, the recent two-step sign-in, a reason or the current version; refused for an item of a payment; writes one audit row; changes no payment.
6. The version 2 schema: with and without a payment; an unknown field or kind is refused.
7. Operations reads version 1 and version 2. An event with no payment writes no entry and is not a failure.
8. Every new rule is broken by hand once and a test must fail.

## 6. Order of the two pull requests

| Step | Pull request | Contents |
| --- | --- | --- |
| 1 | Operations reads first | Version 2 registered; the timeline consumer lists versions 1 and 2. Commerce still publishes version 1 |
| 2 | Commerce publishes | The items, version 2, the staff close, the list's use. Built on the list of FIX-OPSW-008 |

**Step 1 must be merged, its `fixora-worker` live, and every older `fixora-worker` stopped in an environment before step 2 is deployed there.** A worker built before step 1 does not know version 2. It refuses the event, and its sweep marks the event finished within about a minute, so the new worker does not pick it up by itself.

**What the wrong order loses:** timeline entries of payments, because step 2 publishes version 2 for every item. No item is lost: the staff list reads Commerce's own table, never the event.

**How to find and repair an event that an old worker refused**

- The refusal happens before any consumer is chosen (`envelopeOf` in `apps/worker/src/consumers.ts`). The record has the job type `event-router`, the code `EVENT_CONTRACT_VIOLATION` and the event id as its `job_id`. It names no consumer, so a search for `event-consumer:<consumer>` finds nothing:

  ```sh
  node scripts/staff/staff-call.mjs call listJobFailures --environment <env> \
    --query status=open --query job_type=event-router
  ```

- Redeliver that event id to `ops-timeline.commerce.reconciliation_exception_created` within 30 days less one hour (`docs/runbooks/event-redelivery.md`).
- **The `event-router` record stays open after a successful redelivery.** A delivery resolves only the consumer's own record, and no command closes this one. The redelivery's own status is the proof. Registered as G-PLAT-EVT-ROUTER-1.

**How a person checks it, for each environment, before step 2 is released there**

1. List the worker's deployments, with the ids in `deploy/railway/<environment>.json`:

   ```sh
   railway deployment list --service fixora-worker --project <project.id> \
     --environment <environment.id> --limit 20 --json
   ```

2. Take the newest entry whose state is `SUCCESS` or `SLEEPING`. If a newer one is `CRASHED`, the check fails. If any older entry is still `SUCCESS`, `SLEEPING` or `REMOVING`, an old worker may be running: wait and read the list again. The entry's commit is `meta.commitHash`.
3. `<step-1>` is `32d340d64`, the commit that merged step 1 into `main`. Run:

   ```sh
   git merge-base --is-ancestor <step-1> <meta.commitHash> && echo "step 1 is live"
   ```

4. Only the printed line is a pass. If the list cannot be read or nothing is printed, step 2 is not released there.

Once step 2 is live, never roll `fixora-worker` back past step 1. This is the check of `docs/runbooks/claim-withdrawal.md`, which had the same order.

### Amendment 2026-12-24 (engineering lead): what counts as proof

The text above is unchanged. This says which proof is enough in which environment.

| Environment | Enough proof |
| --- | --- |
| Development and Staging | GitHub shows `fixora-worker: success` on step 1's commit and again on a later `main` commit |
| Production | **Only the check above.** A person with Railway access sees that only the new worker runs, before version 2 is published there |

**Seen in both environments:** `32d340d64` (step 1; 2026-12-25, 00:41 UTC) and the later `25f92f3bc` (01:21 UTC).

**Why it is enough there:** no money, item, audit row or staff list can be lost. Only an event's entry on the payment's timeline can, and that event can be redelivered. The committed Staging manifest has `PAYMENT_PROVIDER=unselected`, so no provider reports arrive.

**What this proof does not show**

- That the new worker is still running. Its status follows one health check.
- That the older worker has stopped. Only Railway's list shows that.
- The live value of `PAYMENT_PROVIDER`. Only the committed manifest was read.

The Production check is row Z-56 of `docs/execution/wave-11/paid-pilot-readiness-checklist.md`.

## 7. Built in step 2, and what stays open

| Plan | Test |
| --- | --- |
| Section 2, rows 1 to 4, 7 and 8, with their repeats | `unmatched-items.integration.test.ts` |
| Version 2 through the real outbox and dispatcher, with and without a payment | `apps/worker/src/commerce-events.integration.test.ts` |
| Rows 5 and 6, and D-4 (written first) | `dispute-facts.integration.test.ts`, "G-COM-005-7", "G-COM-004-9 row 6" and "G-COM-004-9 D-4" |
| D-8, the staff close | `unmatched-items.integration.test.ts`; its route in `commerce-routes.integration.test.ts` and the permission matrix |

- **A report of a known payment that the sweep fails on opens nothing here.** It was applied when it arrived, or its payment already has the item; only a repeated settlement was owed.
- **The button for D-8** is on the Operations page `/ops/payments` (`docs/implementation/FIX-OPSW-008-plan.md`, section 4b).
- **Open: staff cannot see which record at the provider an item is about.** The list shows the kind and the time. The provider's own reference is never shown, and the reported amount is not on the list. A later read could add the amount and the provider's time. Registered at G-COM-004-9.
- **Open: staff are not told which item holds a payout.** When a dispute is joined late and has ended, the payment's own items may all be closed while the `UNMATCHED_DISPUTE` item is still open. The refusal says only `DISPUTE_RECORDED`, and the open item is on the general list, which names no payment. The runbook tells staff to look there.
- **Built for test money 2026-12-30: the stop of section 4.** Tests: `dispute-facts.integration.test.ts` ("G-COM-005-7, option C"), `payments.test.tsx`, `refusals.test.ts`, `payments.spec.ts` and `stuck-payouts.spec.ts`.
- **Built for test money: the warning of section 4.** Tests: `dispute-facts.integration.test.ts` ("G-COM-005-7: the staff view"), `payments.test.tsx` and `payments.spec.ts`.
- **A contractor's onboarding item** (FIX-COM-002 Part 15) names no payment. It is announced by version 2, and `ResolveUnmatchedReconciliationItem` closes it once its request has ended: G-COM-002-11 (b), `G-COM-002-9-plan.md`, section 6.
- **A guard removed.** `itemOfUnmatched` also asked whether the recorder had opened an item. Every such item comes with the payment, so asking for the payment is enough.
- **Two runs at once.** The re-check under the lock ("already swept") is held by a test that gives one run an older list than the other, not by racing two runs.
