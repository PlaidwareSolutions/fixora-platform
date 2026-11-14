# Counsel Round 14: Approach and Defaults Approved

| Record | |
| --- | --- |
| Date | 2026-11-11 |
| Decided by | The owner (founder decision interview, round 14), relaying outside counsel's review |
| Sent | The counsel brief (`counsel-brief-2026-11.md`, ten privacy questions) and the licensing annex (`counsel-annex-licensing-2026-11.md`, four questions) |
| Related | ADR-0017 (`docs/adr/ADR-0017-deletion-with-legal-holds.md`), OD-0011-2, OD-W2-07 |

## What was sent

The founder sent counsel the privacy brief and the licensing annex (round 13, 2026-11-10, chose to send the package). Each question came with the safe default the platform already implements.

## What counsel approved

Counsel approved the platform's approach and its implemented safe defaults as they stand. No change to the implementation was requested.

- OD-0011-2 (erasure semantics; closing an account is a deletion request, per the recorded default) is counsel-approved. The owner will activate the deletion protocol as a next step: the `trust-risk.deletion-veto-window` policy version and the deferred retention classes (see `docs/runbooks/diagnosis-media-deletion.md`).
- OD-0011-3 (waitlist consent wording and retention), the FD-14 follow-ups, the export approach (OD-W2-08) and OD-OPSW-005-03 (a) are approved as implemented.
- OD-W3-01 (contractor classification): approach approved. The agreement wording still arrives as a governed version; nothing is hard-coded.

## What remains outstanding

Counsel and the broker have not yet returned concrete value lists. These stay OPEN and fail-closed (no active policy, nobody eligible, nothing deleted):

- OD-W3-02: the per-trade credential list.
- OD-W3-03: the insurance minimums.
- OD-W3-09: the document retention periods.
- The agreement wording for OD-W3-01, and counsel-approved safety templates and recommendation-code lists for invited users.

## What it unblocks

- Wave 3's four remaining rows (FIX-CON-005, FIX-CON-006, FIX-CON-012 and FIX-VS-003) are cleared to build on this basis.
- FIX-DIAG-008 activation now waits only on the owner executing the runbook steps.
- FIX-ID-006 and FIX-HOME-005 part B no longer wait on counsel's OD-0011-2 answer.
