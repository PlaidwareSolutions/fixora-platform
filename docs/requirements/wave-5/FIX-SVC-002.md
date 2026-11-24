# FIX-SVC-002 - Service Execution: command/query application layer

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 03 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). May land in two parts (W5-C8): findings, scope and scope change; then work, parts, evidence, completion and sign-off.
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution, Marketplace Fulfillment, Trust & Risk, Customer & Identity
**Client applications:** -
**Dependencies:** FIX-SVC-001, FIX-SVC-003, FIX-FUL-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`); Marketplace Fulfillment Domain Specification (boundary); Data Architecture Specification; ADR-0010, ADR-0011, ADR-0012; FIX-FUL-001 to FIX-FUL-005 records (the pattern); `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Implement the fifteen commands and seven queries of specification sections 7 and 8, with policy evaluation, evidence upload through storage, and the list queries added by amendment (A-3).

## User / Actor

Technicians (findings, scope, work, parts, evidence, completion), homeowners (approve, reject, sign off), staff through the interim fallback, system consumers.

## Preconditions

- FIX-SVC-001 and FIX-SVC-003 are DONE; FIX-FUL-002 is DONE (assignment and appointment context).
- OD-W5-03 and OD-W5-08 are decided, or the plan builds the fail-closed placeholders.

## Primary Flow

1. Write `docs/implementation/FIX-SVC-002-plan.md` with the command-by-command decision list of specification section 24.
2. Implement `CreateWorkOrder`, `AcceptWorkOrder`, `RecordTechnicianFinding`, `ConfirmScope`, `RequestScopeChange`, `ApproveScopeChange`, `RejectScopeChange`, `StartWork`, `RecordWorkTask`, `RecordInstalledPart`, `AttachCompletionEvidence`, `CompleteWork`, `RecordCustomerSignoff`, `CloseWorkOrder` and `RecordServiceOutcome` in the handler order of specification section 7.
3. Implement `GetWorkOrder`, `GetCurrentScope`, `GetScopeHistory`, `GetTechnicianFindings`, `GetCompletionEvidence`, `GetServiceOutcome`, `GetCustomerApprovalStatus` as purpose-built DTOs, plus the list queries the plan adds by amendment.
4. Evidence upload goes through the storage contract (API section 19): request, direct upload, confirm; the server verifies the object before attaching it.
5. Expose the HTTP routes and update `contracts/api/openapi.yaml` in the plan's file-ownership map.

## Business Rules / Invariants

- Authorization is server-side; approval and sign-off require strong identity (ADR-0014; OD-W5-05).
- Scope approval, safety and required evidence fail closed; provider or network ambiguity never becomes assumed success (specification section 17).
- `ApproveScopeChange` validates the current scope version; a stale version returns a conflict and writes nothing (invariant 4).
- `CompleteWork` is refused unless the configured evidence conditions are met; with none configured it is refused (OD-W5-08).
- A suspended or blocked assignee's mutations follow the founder's open rule (OD-W4-10); the plan lists it as an unresolved input and fails closed.
- Completion ends the assignment through a Fulfillment operation, never a Fulfillment table write (G-9; OD-W5-11).
- No price, amount or payment field (OD-W5-04).

## Policy Decisions

A versioned scope-confirmation and approval policy evaluated through Trust & Risk per ADR-0010 and a completion-evidence configuration. The policy kind and shape are set by the plan; values are OD-W5-03 and OD-W5-08; none is invented here.

## Authorization

Server-side only, through the `Authorizer`. Technician scope is the assignee of the work order; homeowner scope is the request's creator unless OD-W5-05 widens it; staff actions are roles the plan names against the existing vocabulary. Whether a new permission is needed is set by the plan.

## API Contracts

Routes for the commands and queries above under `/api/v1`, with `Idempotency-Key` on every retryable mutation (FIX-API-003) and version conflicts per FIX-API-004. Exact paths set by the plan against API sections 13 and 14 (G-11).

## Events Published

None directly: events are registered and written by FIX-SVC-004; the plan decides whether FIX-SVC-004 lands first for the transactions that need an outbox row.

## Events Consumed

Handled by FIX-SVC-004.

## Background Jobs

Handled as jobs in FIX-SVC-004.

## Data Changes

Writes to the FIX-SVC-001 tables only, plus a policy-decision reference (policy name, version, subject, decision, reason codes, time; specification section 14).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-FUL-002 records.

## Acceptance Criteria

- [ ] Each command and query of sections 7 and 8 exists with an explicit DTO and a stable error code.
- [ ] Approval of a stale scope version returns a conflict and writes nothing.
- [ ] Extra work needing approval cannot be started without a current approval.
- [ ] Completion with the evidence conditions unmet, or none configured, is refused.
- [ ] A retry with the same idempotency key returns the prior result; two concurrent approvals produce one approval.
- [ ] The OpenAPI contract is updated and its drift check passes.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events and consumers (FIX-SVC-004).
- The authorization matrix as a whole (FIX-SVC-005).
- Screens (FIX-TECH-007 to 012, FIX-HO-011, FIX-HO-012).
- Price, payment, fees (Wave 6).
- Notifications (Wave 7).

## Open Decisions

OD-W5-02, OD-W5-03, OD-W5-05, OD-W5-06, OD-W5-08, OD-W5-09, OD-W5-11; carried OD-W4-10.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 and Wave 4 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
