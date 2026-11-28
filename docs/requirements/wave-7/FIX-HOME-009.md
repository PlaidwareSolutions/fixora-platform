# FIX-HOME-009 - Home Intelligence: warranty and maintenance records

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 15 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Added by correction W7-C6 in founder round 19. Carries FD-13; blocks no row but FIX-HO-016.
**Priority:** P1
**Owner:** home-intelligence
**Participating domains:** Home Intelligence
**Client applications:** -
**Dependencies:** FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005
**Required reading:** Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`), sections 3, 5 (the warranty machine), 6 to 9, 16 and amendments; FD-13 (`docs/01-business/founder-decisions/FD-13-warranty-insurance-language.md`); master business plan sections 8.12 and 11.2; FIX-HOME-001 plan (deferred `Warranty`, `MaintenanceSchedule`, `MaintenanceRecord`); FIX-HOME-008 record; ADR-0010, ADR-0011, ADR-0017; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Hold the homeowner's own warranty entries and the property's maintenance records in the home record, with their source, so the homeowner can keep them in one place without Fixora ever judging coverage.

## User / Actor

Members of the household with access to the property; the system recording maintenance completed on a professional job.

## Preconditions

- Every dependency is DONE.
- FD-13 is decided at the rule level (round 19): homeowner-entered warranty facts only, labelled as theirs, dates shown, no coverage statement, no insurance content; the wording waits for counsel.
- OD-W7-05 (maintenance source) is OPEN: until it is decided, only recorded maintenance exists.

## Primary Flow

1. Create `Warranty`, `MaintenanceRecord` and, only if OD-W7-05 allows schedules, `MaintenanceSchedule` in `home` (one migration), with retention classes at the deferred value.
2. Implement `RecordWarranty` for homeowner entries only, with provenance `USER_PROVIDED` (status `REPORTED`); a correction supersedes, never overwrites.
3. Implement `RecordMaintenanceCompletion` for the homeowner's own entries and for maintenance recorded on a completed job (through FIX-HOME-008's consumers, as the plan decides).
4. Add the authorised reads FIX-HO-016 needs; no read returns a computed coverage state.
5. Register `WARRANTY_RECORDED` and `MAINTENANCE_COMPLETED`; `WARRANTY_EXPIRING`, `MAINTENANCE_DUE`, `WarrantyExpirationScan` and `MaintenanceDueScan` stay unbuilt while OD-W7-05 and OD-W7-10 are open.

## Business Rules / Invariants

- Advisory only; never a definitive coverage determination (business plan section 8.12; FD-13 statement 2).
- No insurance field or content (FD-13 statement 3).
- No interval, lead time or due date is invented (OD-W7-05, OD-W7-10 open).
- Every record carries provenance and is shown as the homeowner's entry where it is one.
- Documents and manuals stay out (FD-14 F-4).

## Policy Decisions

None until OD-W7-05 names a schedule source; any later interval is versioned governed configuration (ADR-0010).

## Authorization

Server-side; property access in the API pipeline (ADR-0011 S5); writes by household members with property access, audited.

## API Contracts

Set by the plan, added to `contracts/api/openapi.yaml` (specification amendment for any read not in section 8).

## Events Published

`WARRANTY_RECORDED`, `MAINTENANCE_COMPLETED` (v1, strict payloads, no free text).

## Events Consumed

None new beyond FIX-HOME-008's, if completed-job maintenance is routed here.

## Background Jobs

None while OD-W7-05 and OD-W7-10 are open.

## Data Changes

One migration for the tables above.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-HOME-002 to FIX-HOME-005 records.

## Acceptance Criteria

- [ ] A warranty entry records only homeowner-supplied fields with `USER_PROVIDED` provenance; no coverage state is computed or returned (tested).
- [ ] No insurance field exists.
- [ ] With OD-W7-05 open, no schedule or due state exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Warranty-expiring and maintenance-due messages (Growth, Wave 9, unless the founder adds a transactional notice).
- Manufacturer or partner warranty data (Ecosystem, Wave 10).
- The homeowner screen (FIX-HO-016).

## Open Decisions

OD-W7-05, OD-W7-10, OD-W7-13 (wording), OD-W7-14 (retention class).

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
