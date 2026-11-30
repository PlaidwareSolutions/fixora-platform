# FIX-HO-014 - Completion/signoff

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 10 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). The review prompt, if reviews are in, is a second part after FIX-ENG-005.
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution through the API; Engagement for the review part
**Client applications:** Homeowner
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-012, FIX-HO-011, FIX-ID-005, ADR-0014; review part: FIX-ENG-002, FIX-ENG-005
**Required reading:** Homeowner App Specification (sections 5, 7 journey 6, 10, 11, 14, 16, 17); Service Execution Domain Specification sections 5 to 8; API and Contract Specification section 13 (`POST /api/v1/work-orders/{id}/signoff`); Client Experience Standard; FIX-HO-011 and FIX-HO-012 drafts or records (Wave 5); ADR-0012, ADR-0013, ADR-0014; Wave 5 founder decisions OD-W5-05, OD-W5-09, OD-W5-10 (`docs/execution/wave-5/founder-decisions-needed.md`); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

> **Plan note 2026-11-28 (`docs/implementation/FIX-HO-014-plan.md`, D-1).** Built in parts. Part 1 (this branch): the read-only completion page over the request creator's reads of completed work (OD-W7-09 placeholder C), which is the OD-W7-07 placeholder screen. Part 2, the homeowner's sign-off, waits for a reserved identity migration number (G-HO-014-2). Part 3, "report a problem", waits for a decision on the command that records the statement (G-HO-014-1). Part 4, the review request, waits for OD-ENG-001-01. Acceptance criterion 2 is Parts 2 and 3. "Data Changes: None" holds (no migration); the server gains two household read routes and the outcome read is narrowed to the creator, so the review tier is HIGH, not STANDARD.

> **Plan note 2026-11-29 (Part 2, server, `docs/implementation/FIX-HO-014-plan.md` section 9).** G-HO-014-2 option A built: the homeowner's own sign-off route (`POST /api/v1/work-orders/{id}/signoff`, permission `work-order.signoff`, migration `0096`), `can_sign_off` on the outcome read, and the OD-W7-13 production refusal. The completion page's sign-off control is not in this part. "Data Changes: None" no longer holds: one identity migration (reference rows only).

> **Plan note 2026-11-29 (Part 3, server, `docs/implementation/FIX-HO-014-plan.md` section 10).** G-HO-014-1 option A built: the homeowner's "report a problem" (`RecordCustomerConcern`, `POST /api/v1/work-orders/{id}/concerns`, permission `work-order.concern.record`, Customer & Identity migration `0097`), the record `service.customer_concerns` (Service Execution migration `0098`; both numbers provisional), and the staff list of open statements (`GET /api/v1/manage/customer-concerns`). No event. The completion page's "report a problem" control is not in this part.

> **Plan note 2026-11-29 (hand-offs H-6 and H-8, `docs/implementation/FIX-HO-014-plan.md` section 11).** The completion page now carries the creator's sign-off and "report a problem", each offered only from the server's outcome read (`can_sign_off`, shown only in Development and Staging under the interim label, OD-W7-13; and the new `can_report_problem`, added to `GetServiceOutcome` by the command's own steps, no route or migration), each with an in-place confirm, `expected_version`, one idempotency key per attempt, the recent sign-in step-up and the server's answer only; nothing is sent offline. Acceptance criterion 2 is met by Parts 2, 3 and this part together. The page is now a critical workflow for the service worker.

## Business Objective

Let the homeowner see the completed work and sign it off or report a problem themselves, replacing the interim in which only a person at Fixora could record sign-off on the homeowner's instruction (OD-W5-09).

## User / Actor

The homeowner who created the service request, with a recent sign-in (OD-W5-05; ADR-0014).

## Preconditions

- Every dependency is DONE.
- OD-W7-07 (what sign-off means) and OD-W7-09 (what the homeowner sees) are decided; until then the screen is read-only.

## Primary Flow

1. From the active service page, open `/service/:id/complete` once the work order is `COMPLETED`.
2. Show the completed work from the server: technician-confirmed findings, tasks, installed parts and, as OD-W7-09 decides, completion evidence; labelled apart from the AI preliminary result.
3. Offer "sign off" (the OD-W7-07 statement) and "report a problem"; each is a server command with an idempotency key and the work order's expected version; the server confirms.
4. If reviews are in (OD-W7-06), after sign-off show the review request served by Engagement (second part).

## Business Rules / Invariants

- Sign-off is never treated as committed offline (Homeowner App Specification section 11) and never inferred from a client event.
- A stale version conflicts and writes nothing.
- No price, payment, estimate or payment status is shown (FIX-HO-013, Wave 6, not yet planned; W7-C10).
- No window, countdown or automatic close is shown or assumed (OD-W7-07; FD-10 open).
- Technician-confirmed outcome stays distinguishable from the earlier AI hypothesis (journey 6 critical rule).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants. Only the request's creator may sign off (OD-W5-05); every other actor sees the non-participant refusal.

## API Contracts

`GetWorkOrder`, `GetTechnicianFindings`, `GetCompletionEvidence` (as OD-W7-09 allows), `RecordCustomerSignoff`; the "report a problem" command the plan names with OD-W7-07; the review read and submit of FIX-ENG-002 if reviews are in.

## Events Published

None (the server publishes `CUSTOMER_SIGNED_OFF`).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed. "Report a problem" reaches a person through the OD-W7-19 and OD-W5-02 paths.

## Acceptance Criteria

- [ ] The completed work is shown from the server and labelled apart from the AI result.
- [ ] Sign-off and "report a problem" are confirmed by the server; a stale version conflicts; offline never commits.
- [ ] Another homeowner's work order is unreachable; a household member who did not book sees the refusal OD-W5-05 sets.
- [ ] No payment or price text appears (source scan).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Payment status (FIX-HO-013, Wave 6).
- Service history (FIX-HO-015).
- Complaints and claims (Trust & Risk, Wave 6, not yet planned).

## Open Decisions

OD-W7-06, OD-W7-07, OD-W7-09, OD-W7-13.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
