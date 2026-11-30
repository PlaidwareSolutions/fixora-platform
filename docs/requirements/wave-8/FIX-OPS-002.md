# FIX-OPS-002 - Operations: command/query application layer

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 03 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations; Customer & Identity (operator permission); each owning domain through a declared port for its manual-action kinds
**Client applications:** Operations (through FIX-OPSW-002, 010, 011, 004, 003, 012, 013)
**Dependencies:** FIX-OPS-001, FIX-OPS-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014; staff-close kind: OD-SVC-003-02 follow-up (Wave 5, not merged)
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 7, 8, 11, 13 to 15, 20; API and Contract Specification (`docs/05-platform/api-contract-specification.md`); ADR-0011 (ports), ADR-0012 (R11, R16, R17), ADR-0014 (staff factors, recent sign-in); `apps/api/src/staff-routes.test.ts` (`STAFF_SESSION_RULES`, `POWER_ACTIONS`); the FIX-ENG-002 and FIX-SVC-002 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Expose the Operations commands and queries: create, assign, escalate, note, resolve and close a case; propose, authorize and execute a manual action that calls exactly one owning-domain command; and read queues, a case, its manual-action history and SLA status, each authorized server-side.

## User / Actor

Staff (today `platform_admin`; the roles of OD-W8-03 once seeded); system actors creating cases from events (FIX-OPS-004).

## Preconditions

- FIX-OPS-001 and FIX-OPS-003 are DONE.
- OD-W8-03 decided in founder round 23 (2026-11-27) (B): the Operations permissions are held by `platform_admin` and by `ops_agent` (cases, queues, dispatch, credential reviews; no money, policy, role-change or account-closure action) once FIX-ID-009 seeds it; OD-W8-04 decided (B): a second person for policy version approval and staff role changes.
- OD-W8-17 (manual-action kinds) decided or its placeholder accepted.

## Primary Flow

1. Commands of section 7: `CreateOpsCase`, `AssignOpsCase`, `EscalateOpsCase`, `AddInternalNote`, `ResolveOpsCase`, `CloseOpsCase`, `ProposeManualAction`, `AuthorizeManualAction`, `ExecuteManualAction`; each follows the section 7 handler order (authenticate, authorize, load, version and idempotency, policy, invariants, mutate, persist with outbox).
2. Queries of section 8: `ListOpsQueues`, `GetOpsCase`, `GetManualActionHistory`, `GetSLAStatus`; `GetUnifiedTimeline` and `SearchOperationalEntities` are declared here and filled by FIX-OPS-004 and FIX-OPSW-003's plan (OD-W8-18, OD-W8-19).
3. One declared port per manual-action kind to the owning domain's existing staff command (ADR-0011), for example Fulfillment's `takeOverServiceRequest` and `assignTechnician`, Supply's credential decisions, Trust & Risk's `overrideEligibilityBlock`, Service Execution's `confirmRejectionPath` and, once merged, the staff close built by the Wave 5 follow-up of OD-SVC-003-02 (a manual-action kind; it carries no fee, refund or other money consequence, which founder round 21 left undecided). The port's refusal, timeout or unknown answer is never success (ADR-0011 S6).
4. Declare the Operations permissions under ADR-0012 R16 and R17; the seed lands as a Customer & Identity migration in this row's pull request (R11), held by `platform_admin` and any OD-W8-03 role.
5. Mount the routes under `/api/v1/manage/` so the staff factor and session rules apply; propose which new commands are power actions (OD-W8-24); add them to `contracts/api/openapi.yaml` with permissions and error codes; regenerate the client and the staff script's contract index.

## Business Rules / Invariants

- Manual actions invoke owning-domain operations; direct writes are prohibited (invariant 2; Constitution section 19 rule 3).
- Queue assignment grants nothing (invariant 5): every command authorizes the actor's own permission.
- A high-impact action records actor, reason, authorization and result (invariant 3); the reason is a closed code plus optional text per OD-W8-17.
- A query returns a purpose-built DTO, never a persistence entity (section 8); internal-note text only where OD-W8-07 allows.

## Policy Decisions

Where a manual action is policy-governed in its owning domain, that domain evaluates its own policy; Operations evaluates none of its own in Wave 8 unless the plan finds one (ADR-0010).

## Authorization

Server-side, per route, through the FIX-ID-005 `Authorizer`; staff factor and session rules on every route; recent sign-in on the power actions OD-W8-24 lists.

## API Contracts

Set by the plan: routes under `/api/v1/manage/ops/...` (or the plan's naming), DTOs, error codes. Every externally retryable command takes an idempotency key (FIX-API-003) and an expected version (FIX-API-004).

## Events Published

None directly (FIX-OPS-004 attaches the outbox rows).

## Events Consumed

None (FIX-OPS-004).

## Background Jobs

None (FIX-OPS-004).

## Data Changes

The Customer & Identity permission migration; no new `operations` table unless the plan shows one is needed.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Idempotency: every mutation keyed; a replay returns the prior committed result (section 13).
- Concurrency: version checks on case and action transitions; `ExecuteManualAction` claims the action before calling the port, so two executions cannot both call it.
- Audit: every command writes an audit row with actor, request and correlation ids, action, target, reason and before/after versions (Constitution section 21).
- Ops fallback: Operations is itself the fallback; its own failure fails closed for privileged mutations (section 17).

## Acceptance Criteria

- [ ] Every command and query of sections 7 and 8 in scope exists, is in the OpenAPI contract with its permission and error codes, and is mounted under `/api/v1/manage/` (asserted by `apps/api/src/staff-routes.test.ts`).
- [ ] A manual action can only call its declared port; a kind with no port is refused (tested).
- [ ] A port refusal leaves the action `REJECTED` and a port timeout leaves it `EXECUTING`, with the owning record unchanged (tested).
- [ ] Assigning a case to a person who lacks a permission does not let them act (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Events and consumers (FIX-OPS-004).
- The authorization matrix and failure battery (FIX-OPS-005).
- Screens (FIX-OPSW rows).

## Hand-offs Carried In

- OD-OPSW-005-03 (b): a hand-over of a stranded AI review "by a second administrator with a reason, audited" was adopted by the lead and is not built (`docs/execution/wave-2/founder-decisions-needed.md`); it becomes a manual-action kind once Diagnosis builds the command (OD-W8-17).
- OD-SVC-003-02: the staff close is decided and unbuilt (`docs/execution/wave-5/founder-decisions-needed.md`). The close, its list of frozen work orders and the specification amendment adding the edge into `CANCELLED` are a Wave 5 follow-up already queued with the Waves 5 and 6 lead (founder round 21, "What follows" item 3; owner item 6, 2026-11-26), not a Wave 8 row. This row adds the close as a manual-action kind once that follow-up merges; the rest of this row does not wait for it. The closed list of close reasons (round 21, "Not decided here") is asked of the founder by whichever of the follow-up and this row builds the close first; the other reuses it.

## Open Decisions

OD-W8-03, OD-W8-04, OD-W8-07, OD-W8-17, OD-W8-24.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan recorded, independent review at the tier the plan assigns (HIGH expected: staff authority), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Hand-off from FIX-OPS-001 (2026-11-28)

Carried from the FIX-OPS-001 record (`docs/implementation/FIX-OPS-001-plan.md`, section 7 and decisions D-1 to D-18). They add to the criteria above; dependencies and scope are unchanged.

- [ ] **Expected versions.** Every command passes the expected root version to every repository write: each case child (assignment, its end, escalation, note) compares and bumps the case version, so a stale write is `VERSION_CONFLICT` and writes nothing. A second current assignment is `OPERATIONS_CASE_ALREADY_ASSIGNED`; a reassignment uses `reassign` (end and start under one case version).
- [ ] **`proposeAction` does not compare the case version** (a manual action is its own aggregate, D-1). Either `ProposeManualAction` takes the case's version in the same transaction (for example a `saveCase` at the version read) or the plan states by rule why a proposal may land on a case that moved; the plan says which, with a test.
- [ ] **Queues, kinds and codes.** The queues are created here (no queue is seeded, OD-W8-15, D-10). The closed list of manual-action kinds and the reason codes are this row's (OD-W8-17); `ProposeManualAction` refuses every kind until the list exists. The "what will change" summary of OD-W8-17 is added here by an expand migration if needed (D-8). `subject_type` and `target_type` are held to a catalogue that never names another domain's sensitive fact by its type.
- [ ] **Note text never in an audit or event payload** (D-7, D-19): audit payloads name the note by id only; a test proves the text is absent.
- [ ] **Second-person rule** (OD-W8-04 B): a second person who did not propose it authorizes only policy version approval and staff role changes; money follows OD-W6-08 unchanged. The schema records `proposed_by_user_id` and `authorized_by_user_id` and holds no such CHECK (D-8); the rule is FIX-OPS-003's, applied here.
- [ ] **No SLA write.** `operations.slas` refuses every row while OD-W8-05 stands; `GetSLAStatus` shows age only from `opened_at` (D-9).
- [ ] **Idempotency.** No domain operation table exists (D-15); if a command needs one beyond FIX-API-003's store and `execution_operation_id`, it is an expand migration with its own retention class.

## Permissions declared (Part 1, 2026-11-30; ADR-0012 R11, R17)

Recorded by the Part 1 plan (`docs/implementation/FIX-OPS-002-plan.md`, D-6). Eight platform keys, no resource type, no R18 recovery mark, held by `platform_admin` only until FIX-ID-009 seeds `ops_agent` (OD-W8-03 B); seeded by the Customer & Identity migration `identity-operations-permissions`: `ops-queue.read`, `ops-case.read`, `ops-case.create`, `ops-case.assign`, `ops-case.escalate`, `ops-case.note.add`, `ops-case.resolve`, `ops-case.close`. None is a power action (OD-W8-24 A). Part 2 declares the manual-action keys.
