# FIX-CON-006 - Insurance management

**Status:** DONE  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 17 (approved 2026-11-07)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Marketplace Supply and Customer & Identity through the API  
**Client applications:** Contractor  
**Dependencies:** FIX-CON-005, OD-W3-03  
**Required reading:** Contractor App Specification; Client Experience Standard; FIX-HO-001 record (shell, generated client, session, E2E harness); ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Let a contractor submit insurance as a private object and see its status.

## User / Actor

Contractor administrators.

## Primary Flow

1. Upload the policy document.
2. Record carrier, number and dates.

## Business Rules / Invariants

- No coverage minimum is invented (OD-W3-03).

## Policy Decisions

None in the client.

## Authorization

Server-side; the client hides, the server refuses.

## API Contracts

Generated client only.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [x] Expiry shows from the server.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Completion record

Built on branch `req/FIX-CON-006-insurance-management` (stacked on FIX-CON-005); plan `docs/implementation/FIX-CON-006-plan.md`. Screens only: `/insurance` over the existing `recordInsurance` and `listContractorCredentials` routes; no new route, permission, migration, event or contract change. The certificate upload reuses the FIX-CON-005 uploader. OD-W3-03 stays pending: no minimum, coverage type or proof standard is named or compared. DONE counts only after the reconciliation that follows merge to `main`.

## Out of Scope

- Anything reading later domains.

## Open Decisions

OD-W3-03, OD-W3-09

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier STANDARD (presentation; raise to HIGH if it handles uploads or sign-in). DONE only by the reconciliation after merge.
