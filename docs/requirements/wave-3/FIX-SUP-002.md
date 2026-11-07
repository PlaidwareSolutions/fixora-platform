# FIX-SUP-002 - Marketplace Supply: command/query application layer

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 04 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply; Customer & Identity (organization membership) and Trust & Risk (`EvaluatePolicy`, hold query) through ports; Home Intelligence geography by route  
**Client applications:** none directly  
**Dependencies:** FIX-SUP-001, FIX-SUP-003, FIX-ID-007, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-HOME-006, FIX-API-003, FIX-API-004, ADR-0011, ADR-0012 with its R9 amendment (2026-11-07)  
**Required reading:** Marketplace Supply Domain Specification; ADR-0011, ADR-0012; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Expose the commands and queries of specification sections 7 and 8 behind client-neutral routes, with the handler order of section 7, so the apps never touch persistence.

## User / Actor

Contractor administrators, technicians and Operations staff, through the API.

## Primary Flow

1. Write the plan: which FIX-SUP-003 operations become public commands, and the ports.
2. Add the Identity and Trust & Risk ports to ADR-0011's graph where needed; each failure fails closed.
3. Implement the commands through the transition service: authenticate, authorize, load, version and idempotency, policy, invariants, mutate, persist.
4. Implement the queries with purpose-built DTOs; credential detail stays restricted.
5. Add the routes, OpenAPI entries and error codes.
6. Validate unknown skill, trade and region ids before writing, so they answer 4xx, not `SUPPLY_WRITE_REJECTED` (FIX-SUP-001 review).

## Business Rules / Invariants

- A caller that catches a refusal from the transition service rolls back (FIX-SUP-003).
- `service_profiles.approved_at` gets its writer here (FIX-SUP-003 D-12).
- A decider's scope comes from Identity; a failed read is an unknown scope, which refuses.
- Audit rows are written here, from the transition records (invariant 6).
- A step gate names its step and technician; check that the policy behind it is the one for that step, because no policy name exists yet (FIX-SUP-003 review).
- A decider's `contractorIds` must list every membership: an empty list means "acts for nobody". The service checks technicians itself but cannot see an administrator (FIX-SUP-003 review); FIX-SUP-005 proves it.
- Whoever adds an evidence deletion path locks the credential row (FIX-SUP-003 review).
- The actor comes from the signed-in caller or the invitation, never a request body: `decider.userId`, `decider.contractorIds`, `actorUserId` and the `userId` of `startProfile` (Wave 3 security review, 2026-11-06).
- G-3 only excludes people, and allows anyone outside the contractor, including another contractor's administrator. A positive check that the person may decide sits in front of it. Activate, suspend and deactivate have no such check at the domain layer, so this requirement decides who may call them.
- The `bucket` of `addEvidence` comes from configuration; `verified_at` comes from a real upload check.
- `replaceSkills` has no state guard: decide what may change after approval.
- A replay returns the raw `Technician`: map it to a DTO, which omits `user_id`.
- A credential's code, submitted time and dates are fixed by the database once it exists, so a renewal is a new credential, not an update (FIX-SUP-001 re-review).

## Policy Decisions

`EvaluatePolicy` for step gates and eligibility requirements. No threshold in code.

## Authorization

Permissions seeded with FIX-ID-007; organization scope uses the R9 amendment of 2026-11-07 (the organization is `supply.contractors.id`).

## API Contracts

`/api/v1/` Supply routes, generated client.

## Events Published

None (FIX-SUP-004).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Every command of section 7 and query of section 8 exists or is recorded as deferred with its reason.
- [ ] Each handler follows the section 7 order, shown by tests.
- [ ] A failed port read refuses and writes nothing.
- [ ] A retried command returns the prior result.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events and scans (FIX-SUP-004).
- Background-check vendor (OD-W3-04): a port and a fake only.

## Open Decisions

OD-W3-01, OD-W3-04, OD-W3-05, OD-W3-07, OD-W3-08, OD-W3-14, OD-SUP-001-02

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (authorization and personal data). DONE only by the reconciliation after merge.
