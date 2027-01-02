# Runbook: Home waitlist deletion (FIX-HOME-007, ADR-0017)

Status: built, **switched off**. Nothing in any real environment records, vetoes, clears or deletes a waitlist entry through this path until the owner completes the steps in "Switching it on". OD-0011-2 (erasure timing and semantics) is ANSWERED: counsel approved the implemented default on 2026-11-11 (round 14); activation now waits only on the owner executing the steps in "Switching it on". `LeaveWaitlist` (a homeowner deleting their own entry) is unchanged and immediate.

## What happens, in order

1. **Intent (Home Intelligence).** `CONSENT_WITHDRAWN` for the `waitlist` consent (consumer `home-intelligence.consent-withdrawn`) or `USER_DELETION_DUE` (consumer `home-intelligence.account-deleted`) records a tombstone in `home.waitlist_deletion_intents` when the user has entries, and publishes `HOME_WAITLIST_DELETION_REQUESTED`. No entry is touched. Another consent type, a user without entries and an unknown user change nothing.
2. **Veto or clearance (Trust & Risk).** The consumer `trust-risk.home-deletion-requested` reads the decided `trust-risk.deletion-veto-window` and the subject's holds, exactly as for Diagnosis (`docs/runbooks/diagnosis-media-deletion.md`): a hold vetoes, otherwise the decision waits for the end of the window and the sweep `trust-risk.deletion-sweep` re-checks the hold and publishes the clearance. A released hold re-opens a veto with a fresh window.
3. **Hard delete (Home Intelligence).** `runWaitlistHardDeletePass` (actor `home-intelligence.hard-delete`) deletes the entries the user had when the intent was requested, for each intent that is cleared and past its window, writes one audit row per entry (entry id and market, no ZIP code) and marks the intent `DELETED` with the person link erased. An entry joined after the request is kept, also when the person gave the consent again and joined again for the same ZIP code.

## Switching it on (owner actions, in this order; none is done by the build)

1. Done (round 14, 2026-11-11): counsel approved the implemented erasure semantics (OD-0011-2; closing an account is a deletion request). No action left in this step.
2. The owner creates, approves and activates a `trust-risk.deletion-veto-window` policy version (initial value 24 hours). **Until a version is ACTIVE no intent can clear**, whatever else is composed.
3. A deployment change composes, in `fixora-worker`: the five Home consumers (`createWaitlistDeletionConsumers`), the Trust & Risk consumer (`createHomeDeletionRequestedConsumer`) with their event routes, the sweep job (shared with Diagnosis) and a scheduled job for `runWaitlistHardDeletePass` (no storage variables needed).

## Behaviour to know

- After a consent withdrawal the entry stays until the window ends and a pass runs; no Wave 2 feature contacts waitlisted users, and any future contact job must read the consent through the port, not the entry.
- The exposure window of ADR-0017 applies as for Diagnosis: once an intent is `CLEARED` no veto will arrive for it.
- Recovering a stuck delivery: as in the Diagnosis runbook (consumer names `event-consumer:home-intelligence.*`).
- Open: clearing the household reference and provenance person links on account deletion is not built (`OD-HOME-007-01`); nothing is cleared meanwhile.

## Operator notes

- A later withdrawal while an intent is open restarts the protocol (a protocol reset: the cutoff advances, the intent returns to `REQUESTED` at the next generation with a fresh window). Expect two decision rows for such an intent; the old generation's answer is stale and ignored.
- The hard-delete pass takes the oldest cleared intents first. An intent that keeps failing can crowd a batch: **watch the retained count** of each pass summary and look at the cause rather than raising the batch size.
- The clearance and veto appliers are exported without an actor check (in-process only, as for Diagnosis).

## What not to do

Edit `home.waitlist_deletion_intents` or `risk.deletion_decisions` by hand, or delete a waitlist entry of a held user: the guards refuse the first and a hold could be lost by the second. A hold is placed through Trust & Risk (`PlaceRetentionHold`).
