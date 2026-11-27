# FIX-RISK-008 - Trust & Risk: complaints

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 06 of 15 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Needs no Commerce fact; may run beside lane A once Wave 5's FIX-SVC-004 is DONE.
**Priority:** P1
**Owner:** trust-risk
**Participating domains:** Trust & Risk
**Client applications:** - (staff through the interim fallback of OD-W6-08)
**Dependencies:** FIX-RISK-002, FIX-RISK-004, FIX-SVC-004 (Wave 5); OD-W6-15
**Required reading:** Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`) sections 3, 5 to 9, 15 and 18 and its amendments; Operations App Specification journey 5; business plan section 8.13; ADR-0010, ADR-0011, ADR-0012; FIX-RISK-006, FIX-RISK-010 records and the FIX-RISK-007 draft (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Add the `Complaint` entity, its state machine and commands to Trust & Risk, so a complaint about a job, a technician or a contractor is a governed, audited record that a person works to closure, not a note.

## User / Actor

Staff (and, only if OD-W6-15 allows, homeowners or technicians through a later client row).

## Preconditions

- FIX-SVC-004 is DONE.
- OD-W6-15 is decided, or the fail-closed placeholder is built.

## Primary Flow

1. Write the plan, including the schema change (a new `risk` migration; no complaint table exists), the state machine and the audit.
2. Implement `Complaint`: `OPEN -> TRIAGED -> INVESTIGATING -> RESOLUTION_PENDING -> RESOLVED -> CLOSED` (specification section 5) with `OpenComplaint`, `TriageComplaint` and the commands for the states that have none, by amendment (outline A-3).
3. Implement `GetComplaint` and the list query the fallback needs.
4. Write `COMPLAINT_OPENED` and `COMPLAINT_RESOLVED` through the outbox in the transaction of the state change; register their payloads.
5. Reference the work order, technician or contractor by id, never by foreign key.

## Business Rules / Invariants

- Categories, severities and who may open a complaint are OD-W6-15; none is invented here.
- No complaint applies a suspension, eligibility block, payout hold or quality score automatically (FD-09; business plan section 8.13 "only according to approved effective policy").
- Complaint content is least-privilege and audited (section 18); audit payloads summarise, never copy free text.
- Trust & Risk calls no other domain's tables; facts arrive as command input (ADR-0011).

## Policy Decisions

Evaluated through the existing policy engine where the plan finds a policy applies; none is invented here.

## Authorization

Staff only under the placeholder; roles named by the plan against ADR-0012; permission keys in an identity migration. Plan (`docs/implementation/FIX-RISK-008-plan.md` D-13): `risk.complaint.open`, `risk.complaint.advance` and `risk.complaint.read`, `platform_admin` only.

## API Contracts

Staff routes set by the plan; `contracts/api/openapi.yaml` updated.

## Events Published

`COMPLAINT_OPENED`, `COMPLAINT_RESOLVED` (v1).

## Events Consumed

None unless the plan finds one.

## Background Jobs

None.

## Data Changes

A new `risk` migration for `Complaint` (set by the plan); a deferred retention class (OD-W6-14).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-RISK-006 and FIX-RISK-010 records.

## Acceptance Criteria

- [ ] Every transition has a command and a test; `OpenComplaint` is idempotent, audited and refused for any actor the placeholder does not allow.
- [ ] Both events are written in the transaction of their state change.
- [ ] No consequence is applied to a technician, contractor or payout.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A homeowner or technician complaint screen.
- The complaint workbench (FIX-OPSW-009, Wave 8).
- Claims (FIX-RISK-009) and any quality threshold (FD-09).

## Open Decisions

OD-W6-14, OD-W6-15.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
