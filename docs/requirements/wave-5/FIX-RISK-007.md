# FIX-RISK-007 - Trust & Risk: incidents

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 14 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Needs FIX-SVC-004; may run beside the technician lane. Creates the `Incident` entity: no table exists yet (W5-C5).
**Priority:** P1
**Owner:** trust-risk
**Participating domains:** Trust & Risk, Service Execution
**Client applications:** -
**Dependencies:** FIX-RISK-002, FIX-RISK-004, FIX-SVC-004
**Required reading:** Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`); Service Execution Domain Specification; ADR-0010, ADR-0011; FIX-RISK-006 record (the pattern for a later Trust & Risk row); `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Add the `Incident` entity, the `OpenIncident` command and the `INCIDENT_OPENED` event to Trust & Risk, so a safety or loss event during service is a governed record, not a note.

## User / Actor

Staff (and, only if OD-W5-14 allows, technicians and homeowners).

## Preconditions

- FIX-SVC-004 is DONE.
- OD-W5-14 is decided, or the fail-closed placeholder is built.

## Primary Flow

1. Write the plan, including the schema change (new migration in the `risk` schema), the incident state machine and the audit.
2. Implement `OpenIncident`, the incident queries and the route(s) the plan names.
3. Write `INCIDENT_OPENED` through the outbox in the transaction of the state change.
4. Link an incident to the work order by reference, not by foreign key.

## Business Rules / Invariants

- Incident categories, severities and who may open one are OD-W5-14; none is invented here.
- Evidence is preserved with audit and role separation (Operations App Specification).
- No eligibility block, suspension or consequence follows automatically.
- Trust & Risk calls no other domain's tables; facts arrive as command input (ADR-0011).

## Policy Decisions

Evaluated through the existing policy engine where the plan finds a policy applies; none is invented here.

## Authorization

Staff-only under the fail-closed placeholder; roles named by the plan against the existing vocabulary.

Set by the plan (`docs/implementation/FIX-RISK-007-plan.md` D-10): `risk.incident.open` (OpenIncident) and `risk.incident.read` (GetIncident, ListIncidents), owner `trust-risk`, no resource type, held by `platform_admin` only (migration `0069`). The routes are staff routes (two factors, the staff session); opening is not a power action.

## API Contracts

Routes set by the plan; `contracts/api/openapi.yaml` updated.

## Events Published

`INCIDENT_OPENED` (v1).

## Events Consumed

None unless the plan finds one.

## Background Jobs

None.

## Data Changes

A new `risk` migration for the `Incident` entity (set by the plan).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-FUL-002 records.

## Acceptance Criteria

- [ ] `OpenIncident` is idempotent, audited and refused for any actor the placeholder does not allow.
- [ ] `INCIDENT_OPENED` is written in the transaction of the state change.
- [ ] Nothing is applied to a technician or contractor as a consequence.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Complaints, claims and fraud signals (Wave 6).
- The Operations workbench for incidents (Wave 8).
- Any eligibility effect.

## Open Decisions

OD-W5-14 (decided, option A; the reason list itself is still the founder and counsel's, and every open is refused until a list is approved). Raised by the plan: OD-RISK-007-01 (retention and erasure) and OD-RISK-007-02 (what follows an open incident).

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 and Wave 4 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
