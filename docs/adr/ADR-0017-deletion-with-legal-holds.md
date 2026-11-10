# ADR-0017: Deletion honours legal holds through a two-phase tombstone

**Status:** Accepted (founder decision round 13, 2026-11-10; asked and answered as OD-RISK-002-04 / OD-W2-11)
**Date:** 2026-11-10
**Deciders:** Founder (the protocol and the initial veto window); engineering proposed the options and recommended this one

## Context

Trust & Risk owns legal and claim holds (FD-14 F-6; FIX-RISK-002). Any job that deletes data a hold may cover — raw diagnosis media (FIX-DIAG-004's retention class, the Diagnosis deletion consumer of FIX-DIAG-008), property media (FIX-HOME-005 part B) and account deletion (FIX-ID-006) — must not delete what a hold preserves. A naive "check the hold, then delete" leaves a race: a hold placed between the check and the delete loses its evidence. The register carried this as OD-RISK-002-04 ("check-then-act"), ADR-level and reserved to the founder.

Options put to the founder on 2026-11-10:

1. **Two-phase tombstone with a veto window** (recommended, chosen).
2. **Same-transaction hold read**: the deletion transaction calls an allowlisted Trust & Risk read and shares a per-subject lock with hold placement. Immediate, but requires a cross-domain read inside the caller's transaction and a cross-domain locking convention — the tightest coupling the platform would have.
3. **Check then delete with no window**: simplest; a hold raced with a deletion can lose. Rejected as the weakest for legal preservation.

## Decision

Deletion of hold-eligible data is **two-phase**:

1. **Intent.** The owning domain records a deletion intent (a tombstone row in its own schema: subject, data class, requested-at) through its own operations and publishes the intent as a critical event through the transactional outbox. The data itself is untouched.
2. **Veto window.** A Trust & Risk consumer reads each intent, checks the hold state for the subject, and records a **veto** (a hold applies) or a **clearance** in its own schema, published back as an event. The window's length is a declared policy value (`trust-risk.deletion-veto-window`), **initial value 24 hours** — founder data, never a code literal (the G-6 discipline).
3. **Hard delete.** A second pass in the owning domain hard-deletes only intents that are past the veto window and carry no veto. A veto freezes the intent until the hold is released; releasing the hold re-opens the intent for the next pass.

A hold placed at any time before the hard delete therefore always wins: during the window it produces a veto; the hard delete re-checks for a recorded veto before acting and skips anything vetoed.

## Consequences

- Deletions complete after the veto window, not immediately. Customer-facing deletion requests are acknowledged at intent time; FD-14's deletion timelines are measured against completion, and a 24-hour window sits comfortably inside them.
- No cross-domain transaction, table access or lock is introduced; the pattern is the existing outbox plus idempotent consumers (Constitution rules). ADR-0011's call-depth rules are untouched.
- Each participating domain adds one intent table, one intent publisher and one hard-delete pass; Trust & Risk adds one consumer and the veto/clearance record. All three deletion consumers (Home, Diagnosis, Identity) use this one protocol — settled once, as the register asked.
- The veto window is read as decided policy data (the `readDecidedPolicyValues` path, FIX-FUL-002 precedent). With no active version the system fails closed: intents never reach hard delete.
- This unblocks FIX-HOME-005 part B, FIX-DIAG-004's raw-media retention class, FIX-DIAG-008 and, downstream, FIX-ID-006.
