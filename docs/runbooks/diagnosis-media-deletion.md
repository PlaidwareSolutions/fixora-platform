# Runbook: Diagnosis media retention and deletion (FIX-DIAG-008, ADR-0017)

Status: built, **switched off**. Nothing in any real environment marks, vetoes, clears or deletes anything until the owner completes the steps in "Switching it on". OD-0011-2 (erasure timing and semantics) is ANSWERED: counsel approved the implemented default on 2026-11-11 (round 14); activation now waits only on the owner executing the steps in "Switching it on".

## What happens, in order

1. **Intent (Diagnosis).** The retention class `diagnosis-raw-media` (one year after the case closes or is cancelled, FD-14 statement 5) or a `USER_DELETION_DUE` event records tombstones in `diagnosis.deletion_intents`, marks each asset `DELETION_PENDING` and publishes `DIAGNOSIS_MEDIA_DELETION_REQUESTED`. No byte moves.
2. **Veto or clearance (Trust & Risk).** The consumer `trust-risk.deletion-requested` reads the decided `trust-risk.deletion-veto-window` and the subject's holds. A hold vetoes at once. Otherwise a pending decision waits for the end of the window and the sweep `trust-risk.deletion-sweep` re-checks the hold then and publishes the clearance (or a veto). A released hold re-opens a veto with a fresh window.
3. **Hard delete (Diagnosis).** `RunHardDeletePass` deletes the object (private bucket, through the storage adapter) of each intent that is cleared and past its window, then marks it `DELETED`. A failed storage call leaves everything for the next pass.

## Switching it on (owner actions, in this order; none is done by the build)

1. Done (round 14, 2026-11-11): counsel approved the implemented erasure semantics (OD-0011-2; closing an account is a deletion request). No action left in this step.
2. The owner creates, approves and activates a `trust-risk.deletion-veto-window` policy version (`vetoWindowHours`, the founder's initial value is 24) through the policy tools. **Until a version is ACTIVE no intent can clear**, whatever else is composed.
3. A reviewed registry change flips `diagnosis-raw-media` to `active` (window `{ years: 1 }`, source FD-14 statement 5, operation `DIAGNOSIS_RAW_MEDIA_RETENTION`) and adds its binding in `apps/worker/src/retention.ts` from `createDiagnosisRawMediaRetention`.
4. A deployment change composes, in `fixora-worker`: the five Diagnosis consumers (`createDeletionConsumers`) and the Trust & Risk consumer (`createDeletionRequestedConsumer`) with their event routes, a scheduled job for `runDeletionSweep`, and a scheduled job for `runHardDeletePass` in the process that holds the `storage` variables (the AI worker, FIX-DIAG-006 D-14, or the worker once given them).

## The exposure window (what the protocol does and does not promise)

Trust & Risk only ever vetoes a decision that is still `PENDING`. Once an intent is `CLEARED` no veto will arrive for it, and the row lock the hard-delete pass holds over the intent has nothing to order. From the clearance until a delete succeeds, a hold placed on the subject is **not noticed**: that is the tolerance ADR-0017 accepts (lead ruling Q-1: the sweep is the authoritative late check, and no hold command changed). The window is normally one pass wide, but it is **unbounded while the storage call keeps failing** (the intent stays `CLEARED` and the object stays). An operator who sees a `CLEARED` intent that does not complete should treat it as a deletion that has not been re-checked against holds: place the hold through Trust & Risk, and note that it will not stop the delete; if a delete must be stopped, stop the pass (do not schedule it) until the storage fault is fixed and the case is reviewed.

## Recovering a stuck delivery (operator steps)

Every hop is an outbox event consumed under `consumeOnce`, so every step is safe to retry. Two mechanisms put a stuck delivery back, and which one applies depends on where it stopped (never edit the outbox or the protocol tables by hand):

- **The outbox row never reached the queue** (parked after its last dispatch attempt: `platform.outbox_events.parked_at` set, one open `platform.job_failures` row for the dispatcher). The parked-row retry mechanism is `retryParked(tx, eventId)` of `@fixora/platform-outbox` (`platform/outbox/README.md`, "parked"): it makes the row due at once with a fresh set of attempts and resolves its failure record.
- **The row was published but a consumer exhausted its attempts** (an open `platform.job_failures` row `event-consumer:<name>` for the event id). The redispatch sweep of FIX-EVT-003B (`apps/worker/src/redispatch.ts`) does not count a consumer with an open failure record as owed the event, and a row no consumer is owed is settled at once, so the sweep never looks at it again; resolving the record (`resolveJobFailure`) only changes its status and republishes nothing, and `retryParked` acts only on a row that was never published. **No supported path redelivers such an event today** (platform gap G-PLAT-EVT-REDELIVER-1, `docs/execution/wave-8/founder-decisions-needed.md`). Exception, by accident and not supported: while another consumer of the same event is still owed it, the row is not settled, and if the record is resolved in that window the sweep counts this consumer as owed again and republishes the event to it (`apps/worker/src/redispatch.ts:164-179,215-223`); once every other consumer has applied it (or the row passed the cutoff), the sweep never reads the row again. Either way: fix the cause, leave the record open, record the event id and ask engineering; do not edit any table.

| Symptom | Likely cause | Recovery |
| --- | --- | --- |
| An intent stays `REQUESTED` with no row in `risk.deletion_decisions` | The `DIAGNOSIS_MEDIA_DELETION_REQUESTED` delivery is retrying or parked: no ACTIVE veto-window version, a placeholder or invalid value (`RISK_INPUT_SOURCE_UNAVAILABLE`), or an unreadable hold | Fix the policy (an owner action: activate a valid version), then let the retry run, or retry the delivery as above. Nothing was written; replay is a no-op if a decision already exists. |
| A decision is `CLEARED` or `VETOED` but the intent is still `REQUESTED` | The decision event (`TRUST_RISK_DELETION_CLEARED` or `_VETOED`) is retrying or parked on the Diagnosis consumer | Read the open `job_failures` row (`event-consumer:diagnosis.deletion-cleared` or `diagnosis.deletion-vetoed`), fix the cause, retry the delivery as above. A decision of another generation is consumed and changes nothing. |
| A decision is `REOPENED` but the intent is `VETOED` or `REQUESTED` at the old generation | The re-open overtook its veto: the consumer refuses it with the retryable `DIAGNOSIS_DELETION_OUT_OF_ORDER` until the veto applied | Nothing to do if the veto delivery is merely late: the retry lands after it. If the veto event is parked, retry it first, then the re-open. |
| An intent is `CLEARED` and past its window but the object remains | The hard-delete pass is not running, or the storage call fails (`PROVIDER_*`), or the asset's bucket differs from the configured store | Start or fix the pass and the storage fault; the next pass deletes (an absent object counts as success). A bucket mismatch is refused by design: correct the store configuration. |
| An intent is `CLEARED` but never reached Diagnosis as such | The clearance event is parked | retry the delivery as above. |

## Watching it

- Intents by state (`diagnosis.deletion_intents`), decisions by state (`risk.deletion_decisions`), the retention job's `retention.overdue.oldest_age` for `diagnosis-raw-media`, and `platform.job_failures` for the consumers (`event-consumer:<name>`).
- A `REQUESTED` intent with no decision for longer than the window means the veto-window policy is not readable (no ACTIVE version, a placeholder, or an invalid value): the consumer is failing retryably, by design.
- A `CLEARED` intent that does not complete means the storage call is failing (`PROVIDER_*` in the pass's retained count). The object is still present; nothing was marked deleted.

## Never do

Delete an object or a media row by hand, or update `diagnosis.deletion_intents` or `risk.deletion_decisions`: the guards refuse it, and a hold could be lost. A legal or claim hold is placed through Trust & Risk (`PlaceRetentionHold`), which a veto reads.

## Operator notes (added with FIX-HOME-007)

- The hard-delete pass takes the oldest cleared intents first, so an intent whose storage call keeps failing can crowd a batch: **watch the retained count** of each pass summary.
