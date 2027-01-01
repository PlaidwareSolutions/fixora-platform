# FIX-PROD-004 - Failure drills for AI/payment/messaging/R2/Redis/Postgres

**Status:** IN PROGRESS (Part 1, the PostgreSQL and Redis outages, on branch `req/FIX-PROD-004-outage-drills`; Part 2, file storage, AI and email failures, on branch `req/FIX-PROD-004-part-2`; Part 3, payment failures, on branch `req/FIX-PROD-004-payment-outage`; all rehearsed locally and in CI; plan `docs/implementation/FIX-PROD-004-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 07 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). After FIX-PROD-006, so each drill follows a written runbook.
**Priority:** P0
**Owner:** platform
**Participating domains:** Diagnosis & AI, Commerce, Engagement (their failure paths are exercised, not changed unless a drill finds a defect)
**Client applications:** -
**Dependencies:** FIX-PROD-006, FIX-PROD-001, FIX-DATA-006, FIX-EVT-003B, FIX-DEP-005, FIX-DIAG-007, FIX-COM-006, FIX-ENG-006; OD-W11-16
**Required reading:** IDS sections 15, 19, 51, 55 to 57 and 67 ("Failure testing"); Constitution section 23; `docs/runbooks/` (all); the FIX-DATA-006 record (finding DATA6-1, the Redis position); the FIX-EVT-003B, FIX-DIAG-007, FIX-COM-006 and FIX-ENG-006 records; ADR-0019; `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make each critical dependency fail on purpose and show that Fixora fails closed, never records an ambiguous outcome as success, keeps the business fact, and reaches a person who can follow the runbook, so that the first real outage during the pilot is not the first time anyone has seen it.

## User / Actor

The engineering lead (designs and runs the drills); the owner (approves each Production step, OD-W11-16; plays or names the person reached).

## Who Does What

| Engineering | Owner | Vendors |
| --- | --- | --- |
| One drill per dependency, the fault injection, the expected outcome, the evidence, the runbook correction | Approves every Production step; named escalation person during the drill (FD-15, OD-W11-09) | Provider test modes for AI, payment and email; no live failure is induced at a vendor |

## Preconditions

- Every dependency is DONE. The payment and messaging drills need FIX-COM-006 (Wave 6, not merged) and FIX-ENG-006 (Wave 7, not merged).
- OD-W11-16 adopted (where drills run) or overruled.

## Primary Flow

1. **PostgreSQL:** the database unavailable during a request and during a worker job: requests fail with the standard error, nothing is half-committed, workers back off and resume (the restore itself is FIX-PROD-001).
2. **Redis:** Redis lost and rebuilt: published-but-lost jobs are redispatched (FIX-EVT-003B), the API keeps answering what does not need Redis, rate limits fail as the plan states (`docs/runbooks/postgresql-restore.md`, the Redis section).
3. **R2:** upload and signed-read failures, a missing object, an expired link (`docs/runbooks/r2-upload-failure.md`).
4. **AI:** provider timeout, malformed output and outage: a case is held for a person, never auto-published (IDS section 67; FIX-DIAG-007).
5. **Payment:** provider timeout and unknown outcome, duplicate webhook, failed capture, failed payout: no outcome guessed (ADR-0019), a reconciliation item and a person.
6. **Messaging:** provider timeout, bounce, duplicate callback: never recorded as delivered (Constitution section 23), suppression created, the business transaction untouched.
7. For each: the alert fired (OD-W11-22), the runbook was followed, the result and any runbook correction recorded.

## Business Rules / Invariants

- "Never convert ambiguity to success" (`docs/implementation/FIX-DEP-007-plan.md:12`).
- A drill never deletes or corrupts real data; destructive steps in Production are the owner's (operating model section 6).
- No live failure is caused at a vendor; provider failures are injected in Fixora's adapter boundary or the provider's test mode.

## Policy Decisions

None.

## Authorization

Drills use synthetic accounts; any staff action uses the audited staff script with its two-factor and recent sign-in rules (`docs/runbooks/staff-script.md`).

## API Contracts

None changed.

## Events Published

None new.

## Events Consumed

None new.

## Background Jobs

None new.

## Data Changes

Synthetic fixtures, removed after each drill.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Each drill records environment, commit, fault, expected and observed outcome, time to detection and time to recovery.

## Acceptance Criteria

- [ ] Each of the six dependencies has a drill record with fault, expected outcome, observed outcome and runbook followed.
- [ ] No drill ends with an ambiguous outcome recorded as success (checked in the evidence).
- [ ] Each drill's finding is either fixed (with a test) or a recorded item with an owner; each runbook carries a "last drilled" date.

## Tests

Set by the plan. Repeatable faults are automated as failure tests in CI where the IDS section 67 list allows.

## Out of Scope

- Authentication provider, Cloudflare and Railway outages beyond their runbooks (FIX-PROD-006); the plan may add drills for them.
- Live failures at a vendor.
- Chaos tooling as a permanent service.

## Open Decisions

OD-W11-09, OD-W11-16, OD-W11-22.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan approved, independent review (HIGH: external providers, payments), CI on the exact head, drill records and runbook corrections on `main`, completion record. DONE only by the reconciliation after merge to `main`.
