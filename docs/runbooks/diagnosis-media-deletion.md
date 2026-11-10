# Runbook: Diagnosis media retention and deletion (FIX-DIAG-008, ADR-0017)

Status: built, **switched off**. Nothing in any real environment marks, vetoes, clears or deletes anything until the owner completes the steps in "Switching it on". OD-0011-2 (erasure timing and semantics, founder with counsel) must be answered first.

## What happens, in order

1. **Intent (Diagnosis).** The retention class `diagnosis-raw-media` (one year after the case closes or is cancelled, FD-14 statement 5) or a `USER_DELETION_DUE` event records tombstones in `diagnosis.deletion_intents`, marks each asset `DELETION_PENDING` and publishes `DIAGNOSIS_MEDIA_DELETION_REQUESTED`. No byte moves.
2. **Veto or clearance (Trust & Risk).** The consumer `trust-risk.deletion-requested` reads the decided `trust-risk.deletion-veto-window` and the subject's holds. A hold vetoes at once. Otherwise a pending decision waits for the end of the window and the sweep `trust-risk.deletion-sweep` re-checks the hold then and publishes the clearance (or a veto). A released hold re-opens a veto with a fresh window.
3. **Hard delete (Diagnosis).** `RunHardDeletePass` deletes the object (private bucket, through the storage adapter) of each intent that is cleared and past its window, then marks it `DELETED`. A failed storage call leaves everything for the next pass.

## Switching it on (owner actions, in this order; none is done by the build)

1. Counsel answers OD-0011-2; the founder confirms the erasure semantics.
2. The owner creates, approves and activates a `trust-risk.deletion-veto-window` policy version (`vetoWindowHours`, the founder's initial value is 24) through the policy tools. **Until a version is ACTIVE no intent can clear**, whatever else is composed.
3. A reviewed registry change flips `diagnosis-raw-media` to `active` (window `{ years: 1 }`, source FD-14 statement 5, operation `DIAGNOSIS_RAW_MEDIA_RETENTION`) and adds its binding in `apps/worker/src/retention.ts` from `createDiagnosisRawMediaRetention`.
4. A deployment change composes, in `fixora-worker`: the five Diagnosis consumers (`createDeletionConsumers`) and the Trust & Risk consumer (`createDeletionRequestedConsumer`) with their event routes, a scheduled job for `runDeletionSweep`, and a scheduled job for `runHardDeletePass` in the process that holds the `storage` variables (the AI worker, FIX-DIAG-006 D-14, or the worker once given them).

## Watching it

- Intents by state (`diagnosis.deletion_intents`), decisions by state (`risk.deletion_decisions`), the retention job's `retention.overdue.oldest_age` for `diagnosis-raw-media`, and `platform.job_failures` for the consumers (`event-consumer:<name>`).
- A `REQUESTED` intent with no decision for longer than the window means the veto-window policy is not readable (no ACTIVE version, a placeholder, or an invalid value): the consumer is failing retryably, by design.
- A `CLEARED` intent that does not complete means the storage call is failing (`PROVIDER_*` in the pass's retained count). The object is still present; nothing was marked deleted.

## Never do

Delete an object or a media row by hand, or update `diagnosis.deletion_intents` or `risk.deletion_decisions`: the guards refuse it, and a hold could be lost. A legal or claim hold is placed through Trust & Risk (`PlaceRetentionHold`), which a veto reads.
