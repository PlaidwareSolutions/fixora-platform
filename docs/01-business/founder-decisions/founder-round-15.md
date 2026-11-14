# Founder Round 15: Deletion Delay and Privacy Export Values

| Record | |
| --- | --- |
| Date | 2026-11-14 |
| Decided by | The owner (founder decision interview, round 15) |
| Related | Counsel round 14 (`counsel-round-14.md`), OD-0011-2, OD-W2-08, OD-ID-006-02, OD-ID-006-03, FIX-ID-006, `docs/runbooks/account-erasure.md` |

Counsel approved the approach and the implemented safe defaults in round 14 and returned no values. The owner set the four values below. Each was asked with trade-offs; the owner adopted the recommended option in every case.

## Decisions

### OD-ID-006-03 (b) — deletion grace delay: 14 days — DECIDED

A deletion request becomes due 14 days after it is opened (closure opens one; a person can also ask explicitly). During those 14 days the person can cancel from the closed-account screen; after them, Trust & Risk holds its veto window, then the hard-delete pass erases. With the veto window and the pass cadence, erasure completes well inside a 30-day "undue delay" expectation.

**This value is applied only at activation.** The workflow delay in code stays the governed `unresolved('OD-0011-2')` placeholder until the owner performs the switch-on steps of `docs/runbooks/account-erasure.md`, in their stated order — the receiving side (Trust & Risk consumer, sweep, erase pass, ACTIVE veto-window version) comes first, and the delay is the last switch. Wiring 14 days before that order is complete would strand intents, as the runbook explains.

### OD-W2-08 (format and deadline half) — JSON archive — DECIDED

"A copy of my data" is one zip archive of per-domain JSON files plus an index file. Machine-readable and portable, lossless for nested records. Generated asynchronously; the person is notified when it is ready. Target within 24 hours; 30-day outer deadline. Counsel approved the approach in round 14; this sets the concrete format and timing. The rights/content list remains as implemented and approved.

### OD-W2-08 (household half) — exclude other members' personal data — DECIDED

A member's export contains that member's own data plus only the household references they already see in the product (display names, roles, household identifiers). Other members' contact details and records are never included in a third party's export.

### OD-ID-006-02 — export file retention: 7 days — DECIDED

The generated export bundle is stored as a private object and deleted 7 days after it is ready. The person can re-request a fresh export at any time. The FIX-ID-006 Part C retention class takes this value.

## What stays open

- OD-0011-2 activation itself: owner-performed, per the runbook order. Round 15 supplies the delay value only.
- The counsel/broker value lists (OD-W3-02, OD-W3-03, OD-W3-09) stay OPEN and fail-closed.
- Queued for the next counsel contact: confirmation that a privileged (staff) closure opening a deletion request matches counsel's intent (the recorded default is applied literally; the request is cancellable and Trust & Risk can hold it).
