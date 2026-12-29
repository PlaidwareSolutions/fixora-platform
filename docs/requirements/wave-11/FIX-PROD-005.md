# FIX-PROD-005 - Privacy export/deletion operational test

**Status:** IN PROGRESS (Part 1, the local and CI drill, and Part 2, the copy, the logs and the restore; the decision half of an erasure in the worker, switched off; each criterion's state in `docs/implementation/FIX-PROD-005-plan.md`, section 14)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 08 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). After FIX-PROD-001, so the after-restore case can be tested.
**Priority:** P0
**Owner:** platform (privacy); participating domains own their deletion paths
**Participating domains:** Customer & Identity, Diagnosis & AI, Home Intelligence, Engagement, Trust & Risk, Commerce (records retained by law)
**Client applications:** Homeowner (export and closure entry points)
**Dependencies:** FIX-ID-006, FIX-DIAG-008, FIX-HOME-005, FIX-ENG-004, ADR-0017, FIX-PROD-001; OD-W11-14, OD-W11-21, OD-ENG-004-02
**Required reading:** FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`, statements 1 to 7, F-3, F-5); ADR-0017; `docs/runbooks/account-erasure.md`, `diagnosis-media-deletion.md`, `home-waitlist-deletion.md`, `postgresql-restore.md`; IDS section 60; counsel brief questions 1, 1.4 and 6; `docs/execution/wave-7/founder-decisions-needed.md` (OD-ENG-004-02); `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show, on the Production configuration and with a synthetic person, that a homeowner's data export arrives complete and that an erasure reaches every store and processor that holds the person's data, respects legal holds, and is not undone by a restore, so that FD-14's commitments hold in operation and not only in tests (FD-14 F-5: "No requirement before FIX-PROD-005 (Wave 11) owns retention or deletion" testing).

## User / Actor

A synthetic homeowner (created for the test, erased by it); the engineering lead; the owner (switches erasure on through the runbook steps, approves each Production step); counsel (what counts as proof at each processor).

## Who Does What

| Engineering | Owner | Counsel |
| --- | --- | --- |
| The test script and evidence per store and processor; confirms the `trust-risk.identity-deletion-requested` consumer is composed in the production worker; one small change correcting the two stale hold-port comments; the after-restore check | Performs the "Switching it on" steps of `docs/runbooks/account-erasure.md` (veto-window policy version, then the 14-day delay); decides OD-ENG-004-02 with counsel; approves Production steps | Proof required per processor (brief question 1.4); deleted data in backups (question 6); holds on job records (OD-ENG-004-02) |

## Preconditions

- **First: the Trust & Risk consumer `trust-risk.identity-deletion-requested` (`createIdentityDeletionRequestedConsumer`) is composed in the production worker, `fixora-worker`, with its event route, the sweep job and the scheduled `runErasureHardDeletePass` (`docs/runbooks/account-erasure.md`, "Switching it on", step 2).** Since FIX-ID-006 Part B (ADR-0017) the hold check is that consumer's, not a hold port: the worker bootstrap says the old port "is accepted and ignored" (`apps/worker/src/bootstrap.ts:212-215`). Two comments still say the production compositions wire `UNRESOLVED_RETENTION_HOLDS` (`apps/worker/src/retention-holds.ts:11-12`; `domains/customer-identity/src/application/ports/retention-holds.ts:12-16`); this requirement corrects both in one small comment-only change before the test.
- Every dependency is DONE; the owner has switched erasure on in the environment under test (runbook steps 2 to 4), which is FIX-PROD-008's switch R-12, lifted before this requirement's Production leg.
- OD-W11-21 adopted (scope) or overruled; counsel's answers to the tracker (OD-W11-14, decided in founder round 28: one tracker, sent by the owner) set the pass criteria per processor; until they arrive each processor line stays open.

## Primary Flow

1. Create a synthetic homeowner with a household, a property, a diagnosis case with media, a service history and notifications (no real data).
2. Request an export; check it holds every category FD-14 and FIX-ID-006 name, and that the export link expires.
3. Close the account; follow the ADR-0017 path: due, intent, veto window, clearance, erase (`account-erasure.md`, "What happens, in order").
4. Prove a hold vetoes: place a hold on the person; then, per OD-ENG-004-02's decision, on a related work order.
5. After erasure, check each store and processor in OD-W11-21's scope: PostgreSQL schemas, R2, Redis, logs, the observability sink, Stytch, the AI provider, the email and payment providers if live. Record what counsel accepts as proof for each.
6. Restore a backup taken before the erasure into a scratch target (FIX-PROD-001) and show what reappears; apply counsel's rule for re-applying erasures (OD-DATA-006-05).

## Business Rules / Invariants

- FD-14 statement 2: the person is deleted; anonymised property history is kept.
- Records law requires (payments, audit, claims) are kept with personal data removed where possible, for their own period (FD-14 F-3; values not set).
- No step deletes data of a real person.

## Policy Decisions

Both governed values are already decided by the founder and applied only at activation: the grace delay before a deletion request is due is 14 days (founder round 15, `docs/01-business/founder-decisions/founder-round-15.md`, OD-ID-006-03 (b)); the Trust & Risk veto window's initial value is 24 hours (founder round 13, ADR-0017, as the policy `trust-risk.deletion-veto-window`). No new value is set here.

## Authorization

The synthetic homeowner acts for itself; holds are placed by the roles ADR-0017 names; staff steps use the audited staff script.

## API Contracts

None changed.

## Events Published

None new.

## Events Consumed

None new.

## Background Jobs

The existing erasure jobs, run as composed.

## Data Changes

Synthetic data created and erased; a scratch restore created and dropped.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. The evidence names each store, what was checked, and the result; it contains no personal data.

## Acceptance Criteria

- [ ] An export for the synthetic person is complete against the FD-14 categories and expires.
- [ ] Erasure completes through ADR-0017; a hold vetoes it as decided.
- [ ] Each store and processor in scope has an evidence line meeting counsel's criterion, or the line is marked blocking.
- [ ] The after-restore result is recorded with counsel's rule applied, or marked blocking.

## Tests

Set by the plan. The script is repeatable on Staging in CI-like conditions.

## Out of Scope

- Setting retention periods (counsel and the owner).
- Re-engineering the erasure protocol unless a defect is found (then in the owning domain).

## Open Decisions

OD-W11-14, OD-W11-16, OD-W11-21, OD-ENG-004-02; carried OD-DATA-006-05, OD-0011-2 activation, FD-14 F-3.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan approved, independent review (HIGH: personal data, destructive operations), CI on the exact head, evidence and runbook updates on `main`, completion record. DONE only by the reconciliation after merge to `main`.
