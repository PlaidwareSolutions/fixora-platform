# FIX-FUL-002 - Marketplace Fulfillment: command/query application layer

**Status:** DONE (Part A and Part B; see the plan, Appendices D to G)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 03 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`). May land in two parts (requests and candidates; offers, assignment, appointments); the plan decides  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner of the `fulfillment` schema); Marketplace Supply (current eligibility and availability, synchronous query); Trust & Risk (`EvaluatePolicy`, eligibility-block query); Home Intelligence (service-region and zone by route, FIX-HOME-006); Customer & Identity (actor and organization membership)  
**Client applications:** none  
**Dependencies:** FIX-FUL-001, FIX-FUL-003, FIX-SUP-005, FIX-RISK-010, FIX-RISK-002, FIX-HOME-006, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) (sections 1 to 8, 12, 13, 17 to 19, 22, 24); Data Architecture sections 5 to 10, 15 to 17 and 25; FIX-SUP-001 to FIX-SUP-005 records (the pattern to repeat); ADR-0010, ADR-0011, ADR-0012; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`; Marketplace Supply specification sections 6, 7 and 11; Trust & Risk specification; Day-4 architecture section 20 (matching and ranking)

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Implement the commands and queries of specification sections 7 and 8, including deterministic candidate generation behind hard eligibility, offers, assignment, scheduling and the manual-dispatch escalation.

## User / Actor

Homeowners (create and cancel their own request), technicians (accept, decline), staff with dispatch authority (escalate, manually dispatch), and system jobs (match, expire).

## Preconditions

- FIX-FUL-001 and 003 are DONE; Supply and Trust & Risk Wave 3 rows are DONE.
- A matching policy version is active, or the request goes to `MANUAL_DISPATCH` (fail closed).

## Primary Flow

1. Write `docs/implementation/FIX-FUL-002-plan.md` with the command-by-command decision list of specification section 24.
2. Implement `CreateServiceRequest`, `StartMatching`, `GenerateMatchCandidates`, `OfferJob`, `AcceptJobOffer`, `DeclineJobOffer`, `ExpireJobOffer`, `AssignTechnician`, `ScheduleAppointment`, `RescheduleAppointment`, `CancelAppointment`, `MarkTechnicianEnRoute`, `UpdateOperationalLocation`, `MarkTechnicianArrived` and `EscalateManualDispatch` in the handler order of specification section 7.
3. Candidate generation asks Supply for current eligibility and availability, Trust & Risk for blocks and policy, and Home Intelligence for the service zone, applies hard filters first, then orders what remains by the rule OD-W4-03 names.
4. Implement the queries of section 8 as purpose-built DTOs; `ListOpenDispatchExceptions` is the read the dispatch fallback uses (OD-W4-01).
5. Expose the HTTP routes and update `contracts/api/openapi.yaml` in the plan's file-ownership map.

## Business Rules / Invariants

- Hard eligibility filters run before ranking and a score cannot override a block (invariants 1, 4). Candidate trade, zone, credential, insurance, policy and availability checks come from the owning domains' ports (ADR-0011), never their tables.
- With no active matching policy, no eligible candidate, or any dependency answer that is unknown, the request goes to `MANUAL_DISPATCH` and an event says so; eligibility is never relaxed (specification section 17).
- `AcceptJobOffer` is concurrency-protected and idempotent (invariant 3).
- `UpdateOperationalLocation` is refused unless OD-W4-05 allows capture; the default is refusal.
- A technician sees the customer's address only as OD-W4-09 allows.
- Offer count, expiry, retry and order values are policy data (OD-W4-02), not constants.

## Policy Decisions

A versioned matching policy (offer expiry, simultaneity, retries, ordering rule, address-exposure rule) evaluated through Trust & Risk per ADR-0010. The policy kind name and shape are set by the plan. With no active version the answer is manual dispatch. Values are OD-W4-02, OD-W4-03, OD-W4-09; none is invented here.

## Authorization

Server-side only, through the `Authorizer`. Homeowner scope is the owner of the request; technician scope is the offered technician and, for organization data, the Wave 3 organization scope (ADR-0012 R9); dispatch actions are staff roles the plan names against the existing vocabulary. Whether a new permission is needed is set by the plan.

## API Contracts

Routes for the commands and queries above under `/api/v1`, with `Idempotency-Key` on every retryable mutation (FIX-API-003) and version conflicts per FIX-API-004. Exact paths set by the plan.

## Events Published

None directly: events are registered and written by FIX-FUL-004. This requirement writes state only through operations that FIX-FUL-004 attaches outbox rows to; the plan decides whether FUL-004 lands first for the transactions that need an outbox row.

## Events Consumed

Handled by FIX-FUL-004.

## Background Jobs

Handled as jobs in FIX-FUL-004 and FIX-FUL-005 (`MatchServiceRequest`, `ExpireJobOffers`, `DispatchRetry`, `UnfulfilledRequestEscalation`). Set by the plan.

## Data Changes

Writes to the FIX-FUL-001 tables only, plus a policy-decision reference on `FulfillmentDecision` (policy name, version, subject, decision, reason codes, time; specification section 14).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Each command and query of sections 7 and 8 exists with an explicit DTO and a stable error code.
- [ ] A request in an area, trade or time with no eligible candidate lands in `MANUAL_DISPATCH` with a recorded reason.
- [ ] With no active matching policy no offer is ever created.
- [ ] Two concurrent accepts: one assignment, one refusal; a retry returns the prior result.
- [ ] A technician with an active eligibility block, expired credential, wrong zone or `INACTIVE` status never appears in candidates, even when a stale projection says otherwise.
- [ ] The OpenAPI contract is updated and its drift check passes.

## Completion record

Both parts are built (`docs/implementation/FIX-FUL-002-plan.md`, Appendices D to G): commands 1 to 16 with the internal `withdrawAdmission`, `ConfirmAppointment`, `WithdrawJobOffer` and `ExpireJobOffer`, every query of the specification and the amendments, the technician, homeowner and staff routes, the OpenAPI operations, the permission rows (migrations `0043` and, provisionally, `0047`), the calendar and reschedule migration (provisionally `0046`, with `btree_gist`), and the concurrency battery T-C1 to T-C11. DONE here means built on the branch; the progress report marks it DONE only after the merge to `main`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events and consumers (FIX-FUL-004).
- Authorization matrix and failure tests as a whole (FIX-FUL-005).
- Notifications (Wave 7; OD-W4-07).
- Payment, price, fees (Wave 6; OD-W4-08, OD-W4-10).
- Work-order creation in Service Execution (Wave 5); this requirement publishes the assignment fact only.
- A routing vendor (OD-W4-06).

## Open Decisions

OD-W4-01, OD-W4-02, OD-W4-03, OD-W4-05, OD-W4-06 (default: no vendor), OD-W4-09, OD-W4-12.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
