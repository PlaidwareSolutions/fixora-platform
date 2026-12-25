# FIX-COM-004: a payout evaluation that keeps failing alerts a person (plan)

**Closes the gap in:** the box "Each job has a documented idempotency, retry and terminal-failure behaviour and an Ops escalation" of `docs/requirements/wave-6/FIX-COM-004.md`. **Ruling (engineering lead, 2026-12-24):** a run reported as `partial` is not enough; it must open an alert for a person. **Review tier:** HIGH. Test money only.

## 1. The gap in one example

Ali is owed $87 for a finished job. Every five minutes Fixora checks whether his payout may be held for release, and every time the check breaks. Today Fixora writes a count to a log and tries again, for ever. Ali waits and nobody knows. After this change staff get one alert that names his payout.

## 2. When an evaluation fails

| What the look finds | Counted as a failure |
| --- | --- |
| It throws: a read, a write or the release rule's policy read fails | Yes |
| The only thing missing is Trust & Risk's answer about a claim or a risk hold | Yes: the payout waits for nothing else |
| An answer is missing, and there is also a known reason to wait (the work is not finished) | No |
| A known reason only: an open claim, a blocked payee, no active release rule | No |
| Another writer moved the payout at the same moment | Neither: the count stays as it was |

A look that is not a failure sets the count back to none.

## 3. Decisions

- **E-1. The item kind is `SWEEP_ADVANCE_FAILED`, which exists.** `ReconcilePayments` uses it for a request it could not finish, and `EvaluatePayouts` is part of the same job. So there is no migration, no new table and no change of an event contract, and no worker has to be replaced in a certain order. `PAYOUT_NOT_CREATED` does not fit: this payout exists.
- **E-2. "Keeps failing" is five counted failures in a row, at least 30 minutes apart**, so two hours at the earliest. These are the numbers of `disputeAttempts` and `disputeAttemptSpacingMs`, where the provider sweep asks the same question: how often may one money record fail before a person gets it. The spacing is there so an outage of a few minutes cannot use the count up. One failure is enough for a stuck request in `ReconcilePayments`, because it would block the batch; here the walk moves on by itself. Age alone does not work: a payout can wait for weeks for a good reason, and then one short fault would open an alert.
- **E-3. The count is kept in memory,** as the job's place in its walk is. A restart counts again from none. See section 5.
- **E-4. One open item per payout,** checked under the payment's lock. When a person closes it and the evaluation still fails, the next look opens one again, as `PAYOUT_NOT_CREATED` does (G-COM-005-9).
- **E-5. A good evaluation later does not close the item.** A person closes it with `ResolveReconciliationItem`, with a reason and an audit row. It is not about a dispute, so whoever closes it may also release the payout.
- **E-6. The item moves nothing.** The payout is still evaluated on every walk. Nothing is released, held or sent because of the item.
- **E-7. An item that cannot be written** is counted (`evaluation_handoff_failed`), makes the run `partial`, and is tried on the next look. The same now holds for the counts of the request half of `ReconcilePayments`: `handoff_failed`, `payout_failed` and `payout_handoff_failed` make a run `partial`, as `failed` already did. An item that was written does not: the run did its work, and a person has the rest.

## 4. What a person does with the item

First make sure that no release request of the payout lists the item (section 5). If one does, the item is about sending the payout, not about this plan: ask the provider for the answer, and never pay outside Fixora.

1. Open the payment. If the payout is `HOLD`, a later evaluation worked: close the item with a reason.
2. If it is still `NOT_ELIGIBLE`, start `EvaluatePayoutEligibility` for it. The answer names what is missing, or fails.
3. If it fails, or names `CLAIM_STATUS_UNKNOWN` or `RISK_HOLD_UNKNOWN`, tell the engineering lead. The fault is in Fixora, not in the payout. Keep the item open until it is mended.

Closing the item does not mend the evaluation and pays nobody.

The same steps for staff are in `docs/runbooks/payment-dispute-item.md`.

## 5. What stays open

- **A worker that restarts more often than every two hours never reaches the count.** The run is still reported as `partial` when an evaluation throws. A count that survives a restart needs a table.
- **A long outage of Trust & Risk opens one item for each payout that waits only for its answer.** That follows from one item per payout.

- **While the item is open, a declined refund of that payment cannot be sent again** once pull request #795 is on `main`: it refuses while any other item of the payment is open. Closing the item ends that.

- **The kind alone does not tell the causes apart.** A release request that `ReconcilePayments` could not finish opens the same kind, also with its payout, and there the money may have left. **The difference: that item is listed at one of the payout's release requests; the item of this plan is listed at none.** The payout's state does not tell it, because the item of this plan stays open after a good evaluation. The runbook says so, and so does the staff screen: an item of this kind that no request of the payment itself names has its own words ("Fixora could not finish something about a payout"), and the request of the payout that was handed over names its item.

## 6. Tests

`payouts.integration.test.ts`, "an evaluation that keeps failing reaches a person", and `commerce-worker.integration.test.ts` for E-7, and `offer.test.ts` of the operations app for the words. Every rule was broken by hand once; the results are in the pull request.
