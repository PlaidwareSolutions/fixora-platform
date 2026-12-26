# FIX-VS-009 - Operations exception handling

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 24 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Two parts: CI, then browsers and Staging with real sign-in.
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations; Marketplace Fulfillment, Marketplace Supply and Engagement as producers and owning domains
**Client applications:** Operations
**Dependencies:** FIX-OPS-001, FIX-OPS-002, FIX-OPS-003, FIX-OPS-004, FIX-OPS-005, FIX-OPSW-002, FIX-OPSW-006, FIX-OPSW-010, FIX-OPSW-011, FIX-OPS-006 (added 2026-12-02, G-OPS-002-4 A); FIX-SEC-005 (approved, W8-C3)
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 6, 17, 20; revised roadmap section 4.13; Architecture Constitution section 19; the FIX-VS-003 and FIX-VS-004 records (the slice pattern and the Staging runs with real sign-in); `docs/runbooks/staff-script.md`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the Wave 8 exit gate: an automation failure becomes an `OpsCase`, a person resolves it in the Operations application through the owning domain's command, the action is audited, and a refused or failed action changes nothing.

## User / Actor

A staff member (two, where OD-W8-04 asks for a second person), the system actors producing the failures, and the actors of the underlying journeys (a homeowner booking, a technician).

## Preconditions

- Every dependency is DONE and the Wave 8 plan is approved.
- OD-W8-14 decided in founder round 23 (2026-11-27) (A): the scenarios are cases of sources whose producers exist; one case per subject and kind.
- OD-W8-13 owner actions done for Staging (hostname, Cloudflare Access, allow-lists).

## Primary Flow

1. Part 1, server-side in CI against real PostgreSQL and Redis: for each confirmed source with a merged producer (at least a matching failure `MANUAL_DISPATCH_REQUIRED`, a `CREDENTIAL_REJECTED` and a `NOTIFICATION_FAILED`), the failure creates one case, a staff member takes it, executes the manual action that calls the owning command, and the case resolves; a duplicate event creates nothing; a refused command leaves the action `REJECTED` and the record unchanged; a port timeout leaves the action `EXECUTING` until reconciled.
2. Part 2, browser and Staging: the same journey with real sign-in, two factors and Cloudflare Access, through the Operations screens; no staff-script step for the legs whose screens exist (OD-W8-27).
3. Record the evidence: correlation id through the API log, the audit rows and the outbox rows for each step; synthetic identities only.

## Business Rules / Invariants

- No table edit at any step; every change is an owning-domain command.
- No real customer data; Staging test identities only.

## Policy Decisions

Uses the policy versions the earlier requirements built (fixture versions authored and retired by two staff members, as in FIX-VS-003); creates none.

## Authorization

Each actor acts only through its own session; cross-role refusals are negative-tested.

## API Contracts

No new routes.

## Events Published

None new.

## Events Consumed

Proves the FIX-OPS-004 consumers of the confirmed sources.

## Background Jobs

Proves `QueueRouting` and `TimelineProjection` on Staging.

## Data Changes

Test data only; cleaned up after the run as the run sheet says.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-003 and FIX-VS-004 records.

## Acceptance Criteria

- [x] CI run of every confirmed source passes, including duplicate delivery and a refused action.
  Six sources from their real producers through the real worker: `apps/api/src/vs-009-operations-exceptions.integration.test.ts` and `apps/api/src/vs-009-other-sources.integration.test.ts`; the table `apps/api/src/test-support/vs-009-sources.ts` must name a proof for every source of the code's list (`vs-009-sources.test.ts`). A failed notice, a safety case and a campaign run have no manual-action kind, so the refusal proved there is Operations' own (an undeclared kind); for the dispatch request and the two credential sources it is the owning domain's.
- [ ] Staging run passes through the Operations screens with real sign-in behind Cloudflare Access.
- [x] A forced failure of the owning command leaves the business record unchanged and the action `FAILED` or `REJECTED`, visible to the person.
  The owning record and the action: the two suites above. The person's screen: `tests/e2e/src/specs/vs-009-operations-exceptions.spec.ts`, the real Operations app over the real API (only the identity provider is a stand-in).
- [ ] Completion record lists the sources proved, the sources handed on (payment, claims) and the staff-script legs retired.

## Tests

Set by the plan: the slice tests are the acceptance criteria.

## Out of Scope

- Payment and claim exceptions (FIX-OPSW-008, 009; Wave 6 producers).
- Production.

## Hand-offs Carried In

- W3-C4 and W4-C3 recorded the interim script paths as the "Operations fallback" exit evidence of Waves 3 and 4 (`docs/execution/wave-3/execution-sequence.md`, `docs/execution/wave-4/founder-decisions-needed.md`); this slice is the evidence that replaces them.
- Diagnosis specification section 25 item 11 ("Ops fallback exists") "cannot be met by an `OpsCase`: the Operations domain is Wave 8" (`docs/runbooks/diagnosis-review.md`).

## Open Decisions

OD-W8-04, OD-W8-13, OD-W8-14, OD-W8-27.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-004 and FIX-VS-005: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded with its evidence, completion record. DONE only by the reconciliation after merge to `main`.
