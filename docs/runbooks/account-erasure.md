# Runbook: Account erasure (FIX-ID-006 Part B, ADR-0017)

Status: built, **switched off**. Nothing in any real environment records, vetoes, clears or erases an account through this path until the owner completes the steps in "Switching it on". The delay before a deletion request is due is the governed placeholder (`OD-0011-2`: counsel approved the approach and the safe defaults on 2026-11-11, round 14, and returned no value), so `AccountDeletionWorkflow` publishes nothing in any environment. Closing an account opens a deletion request (origin `CLOSURE`); a person can also ask explicitly (origin `REQUEST`).

## What happens, in order

1. **Due (Customer & Identity).** `AccountDeletionWorkflow` selects a closed, not-erased user with an open `REQUESTED` request past the delay, moves the request to `DUE` and publishes `USER_DELETION_DUE`.
2. **Intent (Customer & Identity).** The consumer `customer-identity.deletion-due` records a tombstone in `identity.deletion_intents` (one open intent per user) and publishes `ACCOUNT_ERASURE_REQUESTED`. No data is touched.
3. **Veto or clearance (Trust & Risk).** The consumer `trust-risk.identity-deletion-requested` reads the decided `trust-risk.deletion-veto-window` and the subject's holds in its own schema, exactly as for Diagnosis and Home (`docs/runbooks/diagnosis-media-deletion.md`): a hold vetoes, otherwise the sweep `trust-risk.deletion-sweep` re-checks the hold at the end of the window and publishes the clearance. A released hold re-opens a veto with a fresh window. **The veto window is enforced here; Customer & Identity never computes it.**
4. **Apply (Customer & Identity).** `customer-identity.deletion-cleared`, `.deletion-vetoed` and `.deletion-reopened` store the answer on the intent. A veto moves the request to `HELD` (the person sees it as due, without a reason); a re-open returns it to `DUE` with a fresh generation.
5. **Erase (Customer & Identity).** `runErasureHardDeletePass` (actor `customer-identity.hard-delete`, exposed on the worker object) erases, through `EraseUserPersonalData`, the user of each intent that is cleared and past its window; the intent becomes `DELETED`, the request `COMPLETED`. The anonymous internal user id and every audit row stay (FD-14 statements 2 and 3).

## Switching it on (owner actions, in this order; none is done by the build)

**The delay is the last switch.** A request becomes due only once the delay has a value, and a due request publishes `ACCOUNT_ERASURE_REQUESTED`. If no Trust & Risk consumer is composed to receive it, the event row is settled by redispatch with no consumer owed it and the intent strands as `REQUESTED` forever (symptom: a `REQUESTED` intent in `identity.deletion_intents` with no row in `risk.deletion_decisions`). So the receiving side comes first:

1. Done (round 14): counsel approved the implemented erasure semantics.
2. A deployment change composes, in `fixora-worker`: the Trust & Risk consumer (`createIdentityDeletionRequestedConsumer`) with its event route, the sweep job (shared with Diagnosis and Home), and a scheduled job for `runErasureHardDeletePass`. The four Customer & Identity consumers are already composed and inert.
3. Create, approve and activate a `trust-risk.deletion-veto-window` policy version. **Until a version is ACTIVE no intent can clear.**
4. Only then give the workflow its delay rule. The value is decided: **14 days** (founder round 15, 2026-11-14, `docs/01-business/founder-decisions/founder-round-15.md`), but it is applied only at this step, after steps 2 and 3. Before this step nothing is due, in any environment.

**Recovering a stranded intent** (it was recorded before step 2 was done): do not edit the tables. With the consumer composed, republish the intent through the outbox mechanisms of the Diagnosis runbook ("Recovering a stuck delivery"): the row either was parked (`retryParked`) or settled without a consumer owed, in which case ask engineering to re-publish the stored `ACCOUNT_ERASURE_REQUESTED` envelope to the new consumer. Nothing was erased in the meantime.

## Behaviour to know

- The exposure window of ADR-0017 applies: once an intent is `CLEARED` no veto will arrive for it; a hold placed then is not noticed until the pass reads the intent under its lock (a veto event that already arrived wins).
- A cleared intent whose user cannot be erased (not closed, unknown) is retained and rolled back, never completed.
- Recovering a stuck delivery: as in the Diagnosis runbook (consumer names `event-consumer:customer-identity.*`).
- The old consumer that asked a hold port and then erased (check-then-act) is retired; the registry entry `customer-identity.account-deleted` stays (append-only).

## Operator notes

- **Head of line.** The pass takes the oldest cleared intents first. An intent that is retained for good (a user that cannot be erased, a request in an impossible state) is selected again on every pass, and `batchSize` of them starve the rest. **Watch the retained count** of each pass summary and look at the cause rather than raising the batch size, as in the Home runbook.

## Watching it

- Intents by state (`identity.deletion_intents`), requests by state (`identity.deletion_requests`), decisions by state (`risk.deletion_decisions`).
- The retained count of the erasure pass summary; a `REQUESTED` intent older than the veto window with no decision row (the stranded symptom above, or an unreadable veto-window policy).
- `platform.job_failures` rows `event-consumer:customer-identity.*` and `event-consumer:trust-risk.identity-deletion-requested`.

## What not to do

Edit `identity.deletion_intents`, `identity.deletion_requests` or `risk.deletion_decisions` by hand, or erase a user by hand: the guards refuse the first two and a hold could be lost by the last. A hold is placed through Trust & Risk (`PlaceRetentionHold`).
