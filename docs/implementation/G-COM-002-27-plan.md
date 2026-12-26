# G-COM-002-27: a charge on a job that was taken back during the call

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-002-27. **Review tier:** HIGH (money). **Test money only.** No migration, route, permission or state changes. One new kind of item, in version 2 of `RECONCILIATION_EXCEPTION_CREATED`.

**Built: part 1, a person is told.** Parts 2 and 3 are plans. The gap keeps blocking live keys.

## 1. The problem

Staff press charge for Ali's job. While the card provider is working, another staff member takes the job back from Ali. The homeowner has paid for a job that Ali no longer has, and nobody was told.

## 2. Part 1, built: open an item for a person

When a charge is recorded, Commerce asks once more how the job stands, in the same transaction. It is one place (`applyFact`), so it holds for the call's own answer, a provider report and a person's confirmation.

| The job | What happens |
| --- | --- |
| The company has it, or did the work (also when it was cancelled or closed afterwards) | Nothing more |
| Taken over or cancelled before the work was completed | One item `CHARGED_JOB_TAKEN_BACK` |
| Fixora cannot tell: not readable, an end it does not know, or a job without these ports | The same item. Its text says that the job must be looked at first |

- **The charge stays recorded, always.** A failed look never stops it.
- **Item and charge are saved together,** so there is no charge without its item.
- **"Taken back" is asked twice,** as before the send (G-COM-002-22): the work may be completed between the two reads.
- **The item does not stop the money from going back.** `RetryDeclinedRefund` ignores it.
- **The look runs inside the transaction,** on the decision pool, as for `CapturePayment`. The payment is locked while it runs, so it gets **three seconds** (`JOB_OF_CHARGE_LIMIT_MS`), both looks together. After that the job counts as unknown: the charge is saved and the item opened. The limit ends the waiting, not the hung read itself: that keeps its connection until the database or the network ends it.
- **`fixora-worker` cannot read the job** (it has none of these ports). A charge it records is one whose answer nobody saved for ten minutes. It always opens the item: rare, and a false alarm costs one look.
- **A kind of its own,** because `WORK_ORDER_NOT_CHARGEABLE` tells staff that nothing was sent.
- **Deploy:** an old worker refuses an event with the new kind. Replace all `fixora-worker` instances together, as for earlier kinds (`docs/runbooks/payment-dispute-item.md`, "Before the version with `CHARGED_JOB_TAKEN_BACK` reaches Staging").

**Tests:** `commands.integration.test.ts`, "G-COM-002-27"; with the real takeover over HTTP, `apps/api` `payment-after-completion.integration.test.ts`. **Broken by hand, one at a time, all caught and restored:** nobody told; "taken back" not asked again; a cancelled work order ignored; an unknown answer let through; the item blocks the refund; completed work ignored; no time limit, or one for the first look only; the item saved without the request it is about.

## 3. Part 2, plan only: taken back after the charge was recorded

A charge is allowed while the company still has the job, so before the work is completed. If the job is taken back after that, nobody is told either. Part 1 looks once, when the charge is recorded. A takeover a moment later is missed.

**Plan:** Commerce hears of the takeover and of the cancellation as events, and opens the same item for a payment that was charged and whose work was not completed. It needs new consumers, their contracts and a rule for events that come in another order. That is larger than this change and needs its own plan and review.

## 4. Part 3, plan only: finished work closed as taken back

The opposite order, simulated in the review of #883. The technician's completion is still being saved when a takeover lands, and both of Commerce's looks fall in between. The charge is closed as `WORK_ORDER_NOT_CHARGEABLE` and never sent. The payment stays `CAPTURE_PENDING` and a new charge is refused. No money moves.

**Plan:** let `RetryDeclinedCapture` also take a charge that was never sent.

1. Condition: every earlier request of the charge is closed, and each was either proven declined or rejected (as today) or has **no provider-call record at all**. A closed request without a record can never be sent (`intentStillOpen`).
2. The job is asked about as for any charge (`approvedPriceOf`), so it works only once the job reads as completed. The age of the hold, the second-person rule and the check before the send stay.
3. The old item (`WORK_ORDER_NOT_CHARGEABLE`) must be one the retry may close, and no report of a charge may exist.
4. Tests: never sent and then completed; never sent and really taken back (refused); sent and unclear (refused); two people at once; a report between the press and the send.

**Not built here because** it changes when a card may be charged again, and the release of holds (G-COM-004-1, step 3) reads the same standing and is being changed at the same time. It should follow that work.

## 5. Owner-visible, not changed

**Giving everything back takes two refunds.** A full refund in one step from `CAPTURED` is refused (`FULL_REFUND_FROM_CAPTURED`). That is OD-COM-003-01, open; engineering recommends allowing it.
