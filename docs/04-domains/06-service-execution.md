# FIXORA
# Domain 6: Service Execution
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own the authoritative professional work record: work orders, technician findings, confirmed scope, scope changes, tasks, parts, completion evidence, signoff and final service outcome.

**Owning PostgreSQL schema:** `service`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `service` tables directly.

# 2. Responsibilities

The domain MUST:

- Maintain authoritative state for the entities listed below.
- Expose explicit commands and queries.
- Validate actor authorization and domain invariants.
- Invoke versioned policy where policy applies.
- Write canonical events through the transactional outbox for material state changes.
- Generate audit records for sensitive/manual/high-impact actions.
- Remain independent of client technology.
- Support later service extraction without redefining ownership.

# 3. Owned Entities

| Entity | Schema | Ownership |
|---|---|---|
| `WorkOrder` | `service` | Authoritative domain entity |
| `TechnicianFinding` | `service` | Authoritative domain entity |
| `ScopeVersion` | `service` | Authoritative domain entity |
| `ScopeConfirmation` | `service` | Authoritative domain entity |
| `ScopeChange` | `service` | Authoritative domain entity |
| `WorkTask` | `service` | Authoritative domain entity |
| `InstalledPart` | `service` | Authoritative domain entity |
| `CompletionEvidence` | `service` | Authoritative domain entity |
| `TechnicianCompletion` | `service` | Authoritative domain entity |
| `CustomerSignoff` | `service` | Authoritative domain entity |
| `ServiceOutcome` | `service` | Authoritative domain entity |

The Data Architecture Specification defines exact columns, keys, indexes and cross-domain reference conventions.

# 4. Aggregate Guidance

Claude SHOULD organize repositories around transactional aggregates rather than one repository per table.

Guidance:

- Keep aggregate transactions inside this domain.
- Load only data required to enforce the command's invariants.
- Cross-domain context comes through public interfaces or approved projections.
- Do not construct distributed aggregates across schemas.
- Version concurrency-sensitive aggregates.

# 5. State Machines

```text
WorkOrder:
CREATED -> ACCEPTED -> TECH_REVIEW -> SCOPE_CONFIRMED -> SCHEDULED
-> EN_ROUTE -> ARRIVED -> IN_PROGRESS -> COMPLETED -> CUSTOMER_REVIEW -> CLOSED

Scope-change branch:
IN_PROGRESS -> SCOPE_CHANGE_PENDING -> CUSTOMER_APPROVED -> IN_PROGRESS
                                \-> CUSTOMER_REJECTED -> IN_PROGRESS/CANCELLED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Technician-confirmed finding is distinct from AI preliminary diagnosis.
2. Every approved scope references an immutable scope version.
3. No extra work requiring approval may proceed without current valid customer approval.
4. Stale scope-version approval returns conflict.
5. Completion requires configured evidence/checklist conditions.
6. Installed parts and final outcome are append/history-friendly and feed Home Intelligence asynchronously.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateWorkOrder` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AcceptWorkOrder` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordTechnicianFinding` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ConfirmScope` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RequestScopeChange` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ApproveScopeChange` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RejectScopeChange` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `StartWork` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordWorkTask` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordInstalledPart` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AttachCompletionEvidence` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CompleteWork` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordCustomerSignoff` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CloseWorkOrder` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordServiceOutcome` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

Each command handler follows:

```text
authenticate actor
  -> authorize resource/action
  -> load aggregate
  -> validate expected version/idempotency
  -> evaluate applicable policy
  -> validate domain invariants
  -> mutate aggregate
  -> persist state + outbox in one transaction
  -> return stable result/error
```

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetWorkOrder` | Query | Authorized projection/aggregate read |
| `GetCurrentScope` | Query | Authorized projection/aggregate read |
| `GetScopeHistory` | Query | Authorized projection/aggregate read |
| `GetTechnicianFindings` | Query | Authorized projection/aggregate read |
| `GetCompletionEvidence` | Query | Authorized projection/aggregate read |
| `GetServiceOutcome` | Query | Authorized projection/aggregate read |
| `GetCustomerApprovalStatus` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `WORK_ORDER_CREATED` | v1 | Published after authoritative state change where applicable |
| `WORK_ORDER_ACCEPTED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_FINDING_RECORDED` | v1 | Published after authoritative state change where applicable |
| `SCOPE_CONFIRMED` | v1 | Published after authoritative state change where applicable |
| `SCOPE_CHANGE_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `SCOPE_CHANGE_APPROVED` | v1 | Published after authoritative state change where applicable |
| `SCOPE_CHANGE_REJECTED` | v1 | Published after authoritative state change where applicable |
| `WORK_STARTED` | v1 | Published after authoritative state change where applicable |
| `WORK_TASK_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `PART_INSTALLED` | v1 | Published after authoritative state change where applicable |
| `COMPLETION_EVIDENCE_ATTACHED` | v1 | Published after authoritative state change where applicable |
| `WORK_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `CUSTOMER_SIGNED_OFF` | v1 | Published after authoritative state change where applicable |
| `SERVICE_OUTCOME_RECORDED` | v1 | Published after authoritative state change where applicable |
| `WORK_ORDER_CLOSED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `TECHNICIAN_ASSIGNED`
- `TECHNICIAN_ARRIVED`
- `PAYMENT_AUTHORIZED`
- `CLAIM_OPENED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Fulfillment for assignment/appointment context.
- Identity for actor/access.
- Trust & Risk for service/scope policy.
- Commerce for payment authorization prerequisites where required.
- Storage for evidence upload.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `service`.

Rules:

- Repository implementations live inside this domain.
- Other domains do not import these repositories.
- Use globally unique IDs for externally referenced records.
- Add `created_at`, `updated_at` where appropriate.
- Use explicit business timestamps.
- Use immutable/version records for historically significant decisions.
- Avoid universal soft-delete.
- Cross-domain IDs are references, not ownership.
- Index state/time/foreign-reference fields used by operational queries.

# 13. Concurrency and Idempotency

Commands that can be retried externally MUST accept/use an idempotency key or stable operation ID.

Concurrency-sensitive transitions MUST use one or more of:

- Aggregate version check.
- Unique constraint.
- Row-level lock.
- Compare-and-set update.
- Idempotency record.

A retry MUST return the prior committed result where safe rather than duplicate side effects.

# 14. Policy Integration

Policy evaluation is explicit and versioned.

A policy decision record SHOULD retain:

```text
policy_name
policy_version
subject/context references
decision
reason_codes
evaluated_at
```

Domain code MUST NOT scatter business/risk thresholds as ungoverned constants.

# 15. Audit Requirements

Audit material actions including:

- Privileged/manual actions.
- State overrides.
- Approvals/rejections.
- Access/eligibility/financial/risk changes where relevant.
- Policy-driven blocks and exceptions.

Audit payloads summarize change without copying unnecessary sensitive content.

# 16. Background Jobs

- `CompletionEvidenceValidation`
- `StaleScopeChangeReminder`
- `CustomerSignoffReminder`
- `HomeIntelligenceProjection`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Scope approval, safety and required evidence fail closed. Human Ops resolves disputes/conflicts.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Work evidence may contain home/customer data. Approval/signoff actions require strong actor identity, versioning and audit.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=service-execution
operation
request_id
correlation_id
causation_id
actor_id
market_id
aggregate_type
aggregate_id
duration_ms
result
error_code
```

Domain health metrics SHOULD include state-machine backlog, command failures, event/outbox lag and business exceptions.

# 20. Operations Integration

Automation failure that requires human resolution creates or links an `OpsCase`.

Operations may invoke approved commands but MUST NOT directly edit `service` tables.

# 21. Client Mapping

The Homeowner, Technician, Operations, Contractor and Management clients consume this domain only through API/query contracts appropriate to their authorization.

No client receives repository or database semantics.

# 22. Testing Requirements

Minimum:

- State transition unit tests.
- Invariant tests.
- Authorization negative tests.
- Policy version tests.
- Idempotency tests.
- Concurrency tests for exclusive transitions.
- Repository integration tests.
- Outbox atomicity tests.
- Consumer duplicate-delivery tests.
- Failure/retry tests.
- API contract tests.

# 23. Service Extraction Readiness

Likely remains core longer because it is central transactional truth; extract when independent team/scale/release needs become material.

Before extraction, an ADR MUST show evidence for scale, isolation, security/compliance, team ownership, technology specialization, release independence, stable data boundary or regional need.

# 24. Claude Build Rules

Before changing this domain Claude MUST identify:

```text
aggregate
command/query
state transition
invariants
authorization
policy
persistence owner
sync dependencies
published events
consumed events
idempotency
audit
failure behavior
tests
```

Claude MUST NOT add a cross-domain repository import to make implementation easier.

# 25. Initial Definition of Done

The domain foundation is complete when:

1. Domain manifest exists.
2. Schema migrations exist.
3. Aggregate/repository interfaces exist.
4. Commands and queries use explicit DTOs.
5. State transitions are tested.
6. Canonical events are registered.
7. Outbox integration works.
8. Authorization/policy hooks exist.
9. Audit requirements are implemented.
10. Idempotency/concurrency behavior is tested.
11. Ops fallback exists for material automation failure.
12. Architecture dependency tests pass.

# Amendment 2026-11-24: FIX-SVC-003 (correction W5-C7)

Recorded under founder round 17, OD-W5-01 option A (correction W5-C7: the specification amendments land as dated notes with wording closed at planning; `docs/01-business/founder-decisions/founder-round-17.md`). The text above is unchanged and reads together with this note. The note adds no state and no command; it records what the FIX-SVC-003 plan decided for sections 5, 7 and 10 (`docs/implementation/FIX-SVC-003-plan.md`, decisions D-3 and D-4; outline A-1, A-2 and G-8).

- **Section 5, the visit states and Marketplace Fulfillment.** Fulfillment's `Appointment` stays the authority for the visit. The work order's `SCOPE_CONFIRMED -> SCHEDULED`, `SCHEDULED -> EN_ROUTE` and `EN_ROUTE -> ARRIVED` follow the state of the assignment's live appointment, read through the Fulfillment port: each is taken only once the appointment has reached it (`SCHEDULED` at `SCHEDULED`, `CONFIRMED`, `EN_ROUTE` or `ARRIVED`; `EN_ROUTE` at `EN_ROUTE` or `ARRIVED`; `ARRIVED` at `ARRIVED`), one move at a time. A work order whose appointment ran ahead (the appointment is scheduled at assignment, before the technician's review) catches up after `SCOPE_CONFIRMED`; no state of the chain is skipped.
- **Section 10, consumed events.** `TECHNICIAN_EN_ROUTE` is not consumed. The `TECHNICIAN_ARRIVED` consumer applies, in order, the visit moves still due for the work order; `ConfirmScope` applies the ones already due when it confirms the scope.
- **Moves with no command of their own (section 7; this bullet adds no command to the section 7 table).** `ACCEPTED -> TECH_REVIEW`, the three visit moves, `COMPLETED -> CUSTOMER_REVIEW` and `CUSTOMER_APPROVED -> IN_PROGRESS` are explicit domain operations without a command of their own; the commands and consumers that run them are named by the FIX-SVC-002 and FIX-SVC-004 plans. `CUSTOMER_REJECTED -> IN_PROGRESS` and `CUSTOMER_REJECTED -> CANCELLED` are taken on the technician's recorded choice, confirmed by a person (OD-W5-06 option A).

# Amendment 2026-11-24: FIX-SVC-002 (OD-SVC-003-01 option N, correction W5-C7)

Recorded under founder round 17, OD-W5-01 option A (W5-C7: amendments land as dated notes with wording closed at planning), and the founder's decision of OD-SVC-003-01, option N, on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-17.md`, addendum of 2026-11-24). The text above is unchanged and reads together with this note (`docs/implementation/FIX-SVC-002-plan.md`, decisions D-3, D-5, D-8 and section 4).

- **State machine (section 5), supersession on reassignment.** A work order whose Fulfillment assignment has already ended through the staff takeover (Marketplace Fulfillment GAP-2, founder round 17), and whose request has a new live assignment, is closed as `CANCELLED` when the work order of the new assignment is created, and only from a state before `IN_PROGRESS`. It is a consequence of the Fulfillment fact, read through the Fulfillment port, not anyone's choice; there is no general cancel. A work order in `IN_PROGRESS` or later is never closed this way: the new work order is refused while it is open and the case reaches a person through the OD-W5-02 path. **The predicate (narrowed by FIX-FUL-008 on 2026-11-24):** "ended through the takeover" is read as: Fulfillment's end reason of the work order's assignment is `STAFF_TAKEOVER` (read through the Fulfillment port), AND the request's current live assignment is a different assignment of the same request made at or after that end, on a request that is not closed. A cancellation, or an end recorded before Fulfillment stored the reason (`UNRECORDED`), never supersedes. (Until FIX-FUL-008 built the takeover and the end reason, an interim predicate without the reason applied; `docs/implementation/FIX-FUL-008-plan.md` D-11.) The added arrows:

```text
Supersession (OD-SVC-003-01 option N):
CREATED/ACCEPTED/TECH_REVIEW/SCOPE_CONFIRMED/SCHEDULED/EN_ROUTE/ARRIVED -> CANCELLED
```

- **Triggers of the moves with no command (this bullet adds no command).** `ACCEPTED -> TECH_REVIEW` is taken inside `AcceptWorkOrder`; the visit moves due after `SCOPE_CONFIRMED` inside `ConfirmScope` (and by the `TECHNICIAN_ARRIVED` consumer of FIX-SVC-004); `CUSTOMER_APPROVED -> IN_PROGRESS` inside `ApproveScopeChange`; `COMPLETED -> CUSTOMER_REVIEW` only inside the audited path by which a person records the homeowner's sign-off at the homeowner's explicit instruction (OD-W5-09); the supersession inside `CreateWorkOrder`.
- **Section 7, command contract.** `RecordRejectionPathChoice` (Mutation; idempotent when externally retryable; validates actor, policy and current state): after the homeowner rejected a scope change, the work order's own technician records the path, continue under the last authorised scope or stop (OD-W5-06 option A); nothing moves.
- **Section 7, command contract.** `ConfirmRejectionPath` (Mutation; idempotent when externally retryable; validates actor, policy and current state): a person confirms the recorded path and the work order moves in the same transaction, `CUSTOMER_REJECTED -> IN_PROGRESS` or `CUSTOMER_REJECTED -> CANCELLED` (OD-W5-06 option A; the two section 5 arrows of the scope-change branch).
- **Live assignment (sections 6, 7 and 18).** A technician acts on a work order, and a homeowner decides a change on it, only while its Fulfillment assignment is live; once Fulfillment ended it the work order is frozen for both and reaches a person.
- **Policy integration (section 14).** `CompleteWork` evaluates the declared policy `service.completion-evidence` through Trust & Risk (ADR-0010 PE-22) with the verified evidence counts as context; the decision id is kept with the technician completion.
- **Query contract (section 8), the list queries of outline A-3 (this bullet adds no name to the manifest).** A technician lists the work orders assigned to them; the homeowner, and staff through the OD-W5-02 path, list the work orders of a service request. Both return the same purpose-built work-order summary as the single read.

# Amendment 2026-11-24: FIX-SVC-004 (canonical events, consumers and jobs; correction W5-C7)

Recorded under founder round 17, OD-W5-01 option A (W5-C7: amendments land as dated notes with wording closed at planning), with OD-W5-06 option A, OD-W5-09 option C and OD-W5-11 option A of the same round (`docs/01-business/founder-decisions/founder-round-17.md`). The text above is unchanged and reads together with this note, which adds no command, query, event, state or table (`docs/implementation/FIX-SVC-004-plan.md`, decisions D-1 to D-15).

- **Published events (section 9).** The fifteen events are registered at version 1 with strict payloads of identifiers, closed codes, counts and instants (never a work description, finding text, part description, make, model or serial number, summary, object key, price or address). Each is appended through the transactional outbox in the transaction of the state change that names it, from the transition records the commands hand over; a record with no event of its own publishes nothing: the visit moves (Marketplace Fulfillment publishes the visit facts), the review and resume moves, the supersession and the two moves after a rejected scope change. `SCOPE_CHANGE_APPROVED`, `SCOPE_CHANGE_REJECTED` and `CUSTOMER_SIGNED_OFF` name the homeowner by reference and are classified CONFIDENTIAL; the other twelve are INTERNAL. A cancelled work order publishes nothing, because this section names no event for it (open decision OD-SVC-004-01).
- **Consumed events (section 10).** `TECHNICIAN_ASSIGNED` runs `CreateWorkOrder` for the assignment as the registered consumer actor `service-execution.technician-assigned` (outline A-1: the work order is created by the consumer, after the assignment, at the request's current appointment state). A creation refused for a reason no retry can change is acknowledged; when a person has to act (an open work order already in progress, an assignment Fulfillment does not know) it is recorded as one audit row with the stable code for the OD-W5-02 path. `TECHNICIAN_ARRIVED` applies the visit moves still due for the work order, as the 2026-11-24 amendment of FIX-SVC-003 says, as `service-execution.technician-arrived`; an arrival the live appointment no longer shows is recorded for a person. `PAYMENT_AUTHORIZED` and `CLAIM_OPENED` have no producer and no registered payload before Wave 6, so nothing consumes them yet.
- **The assignment end (OD-W5-11 option A; outline G-9).** `WORK_COMPLETED` names the work order's assignment and technician; Marketplace Fulfillment consumes it and ends that assignment (the Marketplace Fulfillment amendment of the same date). Service Execution writes no Fulfillment row and calls no Fulfillment command. Once the assignment has ended, every technician route of this domain already refuses the displaced technician (the live-assignment rule of the FIX-SVC-002 amendment).
- **Background jobs (section 16).** None of the four runs in Wave 5. `CompletionEvidenceValidation`: the stored object is verified when the evidence is attached, and no source lets a job reject verified evidence or abandon a pending upload. `StaleScopeChangeReminder`: OD-W5-06 option A sets no expiry and no reminder. `CustomerSignoffReminder`: OD-W5-09 says the reminder job does not run. `HomeIntelligenceProjection`: installed parts and the final outcome feed Home Intelligence as the events `PART_INSTALLED` and `SERVICE_OUTCOME_RECORDED`, which Home Intelligence consumes with the Digital Twin learning slice (Wave 7); a job here would write another domain's records. The idempotency, retry, timeout, backoff, terminal-failure and Ops-escalation contract each job must meet when it is built is section 5 of the plan.
- **Retention (section 12).** The idempotency keys of `service.aggregate_operations` expire 30 days after they were recorded (FD-14 statement 8); every other `service` table stays under its deferred class until OD-W5-11's period is named.

# Amendment 2026-11-25: FIX-SVC-005 (authorization, policy, audit and failure proofs; correction W5-C7)

Recorded under founder round 17, OD-W5-01 option A (W5-C7: amendments land as dated notes with wording closed at planning), with OD-W5-02 option A, OD-W5-05 option A and OD-W5-06 option A of the same round (`docs/01-business/founder-decisions/founder-round-17.md`). The text above is unchanged and reads together with this note, which adds no command, event, state or table (`docs/implementation/FIX-SVC-005-plan.md`, decisions D-10 and D-11, section 6).

- **Query contract (section 8), the pending list (this bullet adds no name to the manifest).** OD-W5-06 option A says a pending scope change stays pending and surfaces to a person. Staff, through the OD-W5-02 path, list every work order whose scope change is pending, oldest request first, with the work order and the change by ids, states, versions and instants only (no work text); the list is paged by a keyset cursor and each row says whether the homeowner can decide it today or it is frozen (the assignment ended, or the creator is the technician, OD-SVC-005-01). No time limit, reminder or age is applied: none is decided.
- **Independence (sections 6, 15 and 18).** The second person a rule relies on is never the work order's own technician: the user of the work order's own technician row (read from Marketplace Supply whatever the row's status; a row Supply does not know is refused) may not confirm the path after a rejection or record the homeowner's sign-off, outcome or closure, and may not, as the request's creator, approve or reject that work order's scope change (open decision OD-SVC-005-01; refused until the founder answers). Each is the non-participant answer and writes nothing.
- **Policy integration (section 14).** A decision that names another policy than `service.completion-evidence` is no answer about the completion conditions: completion is refused as the policy source being unavailable and nothing is written.
- **Storage failures (sections 11 and 17).** An object store that cannot sign an upload link or say what is stored answers the retryable `SERVICE_STORAGE_UNAVAILABLE`; nothing is written and the evidence is never read as verified.

# Amendment 2026-11-25: FIX-SVC-006 (price on the technician-confirmed scope version; correction W6-C4)

Recorded under founder round 18, OD-W6-01 option A (corrections W6-C4 and W6-C8: the specification amendments land as dated notes with wording closed at planning) and OD-W6-04 option A of the same round (the technician enters the price in the confirmed job scope and the homeowner approves that exact price; OD-W5-04 is lifted for technician-confirmed prices only, never for the AI estimate, OD-W2-06), with ADR-0018 (money representation, accepted 2026-11-24) (`docs/01-business/founder-decisions/founder-round-18.md`; `docs/implementation/FIX-SVC-006-plan.md`, decisions D-1 to D-14). The text above is unchanged and reads together with this note, which adds no command, query name, event, state or route.

- **Owned entities (section 3).** A `ScopeVersion` may carry a price: one or two lines of the kinds `LABOR` and `MATERIALS` (business plan section 8.10), at most one per kind, each a positive whole number of minor units, all in one supported currency, and a total that is their exact sum. It is stored with the version in two append-only `service` tables (`scope_version_prices`, `scope_version_price_lines`) as ADR-0018 amounts. No fee, tax, minimum, maximum, default or rounding exists here (FD-12, OD-W6-05, OD-W6-10); Service Execution holds the price only and Commerce owns everything financial after it.
- **Invariants 2 to 4 (section 6).** A price belongs to exactly one immutable scope version and can never change: the database refuses an update, a delete, and a price or a line on a version already confirmed or proposed. Changing a price is a new scope change the homeowner approves; once a version of a work order is priced, every later version must be (`PRICE_REQUIRED`). Approving a version approves exactly its price; a stale approval still conflicts and writes nothing.
- **Command contract (section 7), the two scope commands (this bullet adds no name to the manifest).** `ConfirmScope` and `RequestScopeChange` accept an optional price entered by the work order's own ACTIVE technician under the existing scope permission; an invalid price is a request error naming its fields. Whether a scope may be confirmed without a price is open (OD-SVC-006-02); a version without one has nothing Commerce can authorize.
- **Query contract (section 8), the scope reads (this bullet adds no name to the manifest).** `GetCurrentScope` and `GetScopeHistory` return each version's price; `GetCustomerApprovalStatus` returns the base and proposed prices and the signed change between their totals.
- **Section 8, Query contract.** `GetApprovedScopeVersion` (Query; the cross-domain facade read of ADR-0011 S2, exported from `contracts/public.ts`; Initial Deployment Specification section 7, `ServiceExecution.getApprovedScopeVersion()`): for a work order, the current authorised scope version (the confirmed version or the latest approved proposal) with its technician-confirmed price, and whether a proposal is pending, read on its own transaction; the caller (Commerce's composition root) authorizes its own actor.
- **Published events (section 9; supersedes, for these two events only, the FIX-SVC-004 note that no payload carries a price).** Founder round 18 approved correction W6-C4 ("the amount carried on `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (new event versions)"). Both are published at version 2: the version 1 payload plus `approved_total`, the total of the named scope version's technician-confirmed price as the ADR-0018 M-7 object, `null` when the version was recorded without a price; never the price lines. Version 2 is published for every confirmation and approval, priced or not, so a consumer reads one version. Version 1 of both stays registered (events already delivered still validate) and is no longer published: nothing consumed it, so no dual publishing was planned (Canonical Event Catalog section 26). `SCOPE_CONFIRMED` version 2 is classified CONFIDENTIAL (it carries a price); `SCOPE_CHANGE_APPROVED` stays CONFIDENTIAL. Every other payload, `SCOPE_CHANGE_REJECTED` included, still carries no amount.

# Amendment 2026-11-25: FIX-TECH-007 (the findings read states what may be recorded)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-TECH-007-plan.md`, decision D-3).

- **Query contract (section 8), `GetTechnicianFindings` (this bullet adds no name to the manifest).** Besides the findings (superseded ones included), the read states, from the same transaction, the work-order version `RecordTechnicianFinding` compares, whether that command's state rule accepts a finding now (true only for the work order's technician), and which findings a correction may name (those nothing supersedes yet; none when no finding may be recorded). It also states whether `AcceptWorkOrder` would accept the work order now (true only for the work order's technician), computed by that command's own steps. These are computed by the command's own rules, so the technician screen offers exactly what the command accepts; the command's answer stays final. Invariant 1 is unchanged: a finding is the technician's own record and is never shown as, or merged into, the AI preliminary diagnosis.

# Amendment 2026-11-25: FIX-TECH-008 (the scope read states what may be confirmed and started)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-TECH-008-plan.md`, decision D-3).

- **Query contract (section 8), `GetCurrentScope` (this bullet adds no name to the manifest).** Besides the current authorised version and the pending proposal, the read states, from the same transaction, the work-order version `ConfirmScope` and `StartWork` compare, whether `ConfirmScope` without a price would accept now (its own steps: the version based on the latest, then the confirmation; false once any version of the work order is priced, FIX-SVC-006 D-4) and whether `StartWork` would accept now. Both are true only for the work order's technician (false for every household and staff viewer); the commands' answers stay final. Invariant 2 is unchanged: a scope version is immutable once recorded.

# Amendment 2026-11-25: FIX-TECH-009 (the scope read states what may be requested and recorded after a rejection)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-TECH-009-plan.md`, decision D-3).

- **Query contract (section 8), `GetCurrentScope` (this bullet adds no name to the manifest).** Besides what the FIX-TECH-008 note lists, the read states, from the same transaction, whether `RequestScopeChange` without a price would accept now (its own steps: the proposal based on the current authorised version, then the request; false while a change is pending, since a work order has at most one pending change (OD-W5-06), outside work in progress, and once any version of the work order is priced, FIX-SVC-006 D-4), whether `RecordRejectionPathChoice` would accept now (its own step, with the path already recorded for the latest rejection: true only after a rejection and until a path is recorded), and the path recorded after the latest rejected change with whether a person confirmed it (OD-W5-06 option A), loaded exactly as that command loads it. All three are stated only for the work order's technician (false and null for every household and staff viewer); the commands' answers stay final. The technician reads the homeowner's decision on each change from `GetScopeHistory` (the change's status and decision time, the fact `GetCustomerApprovalStatus` reads for the household, whose route a technician cannot call).

# Amendment 2026-11-25: FIX-TECH-011 (the technician reads the installed parts)

Recorded under the delegated authority of the engineering lead for spec amendments (lead ruling on FIX-TECH-011 D-3, 2026-11-25); the text above is unchanged and reads together with this note, which adds one query and no command, event, state, table or permission (`docs/implementation/FIX-TECH-011-plan.md`, decision D-3).

- **Section 8, Query contract.** `GetInstalledParts` (Query; authorized projection/aggregate read): for the work order's own technician, every installed part of the work order, superseded ones included (invariant 6: a correction is a new part that names the one it corrects; nothing is rewritten), with no price (OD-W5-04), and, from the same transaction, the work-order version `RecordInstalledPart` compares, whether that command would accept a part with no task now, and which parts a correction may name (those nothing supersedes yet), computed by the command's own rule. The household reads no installed part here (the homeowner's view of completed work is OD-W7-09, Wave 7); the actor and live-assignment checks are the other technician reads'. Home Intelligence's later read of the part details (FIX-SVC-004 hand-off H-3) is not this query.

# Amendment 2026-11-25: G-TECH-009-1 (a recorded rejection path surfaces to the person who confirms it)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 17, OD-W5-06 option A ("the outcome after rejection is recorded by the technician and confirmed by a person"; a pending change surfaces to a person) and OD-W5-02 option A; the text above is unchanged and reads together with this note, which adds one query and no command, event, state, table or permission (`docs/implementation/G-TECH-009-1-rejection-paths-plan.md`, decisions D-1 to D-9; the gap G-TECH-009-1 of the Wave 5 register).

- **Section 8, Query contract.** `ListUnconfirmedRejectionPaths` (Query; staff list, the shape of the FIX-SVC-005 pending list): every work order waiting in `CUSTOMER_REJECTED` whose technician recorded the path after the latest rejected scope change and that no person has confirmed yet, oldest choice first, decided by the same rule `ConfirmRejectionPath` applies before it moves anything (the state, the choice belonging to the latest decided change when that change is a rejection, and no confirmation yet). Each row carries ids (the work order, its request, the rejected change), the recorded choice and its instant, the work order's version (the confirmation's `expected_version`) and whether it can be confirmed today (the technician row's owner known; for `RESUME` a live assignment, read after the read transaction closed, unknown when a fact cannot be read); no personal data, work text or price. One keyset page with a cursor; no time limit, reminder or age applies (none is decided). Every staff caller sees the same rows; the confirmation still refuses the work order's own technician (FIX-SVC-005 independence note).

# Amendment 2026-11-26: FIX-TECH-010 (the evidence read states what the upload accepts)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-TECH-010-plan.md`, decision D-3).

- **Query contract (section 8), `GetCompletionEvidence` (this bullet adds no name to the manifest).** Besides the evidence metadata (never the object key or the bucket), the read states, from the same transaction, whether the state rule of `AttachCompletionEvidence` (both steps: the upload request and the attach) accepts a photo now, computed by running `prepareEvidence` itself, true only for the work order's technician (false for staff, who never attach work-order evidence), and the limits the upload request checks (the allowed media types and the largest size, OD-SVC-001-01, set per environment as configuration), or null while the environment sets none. The commands' answers stay final. The household is refused as before; who may view evidence stays OD-W5-10's separate decision, and no read link is issued.

# Amendment 2026-11-26: FIX-HO-012 (the approval status states who may decide now)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-HO-012-plan.md`, decision D-2).

- **Query contract (section 8), `GetCustomerApprovalStatus` (this bullet adds no name to the manifest).** Besides the pending change and the latest decision, the read states whether `ApproveScopeChange` and `RejectScopeChange` would accept the reader's answer now for the pending change at its own version and proposed version, by the commands' own steps: the pure decision rules in the read's transaction (the work order waiting for the change, the change pending and based on the current authorised version), then, after the transaction closed and only when those accept, the actor steps the commands call (the request's creator, OD-W5-05; not the work order's own technician, OD-SVC-005-01; a live assignment). Both are false for a technician or staff viewer, for every other household reader and once the change is decided. A failed read of the request or the technician while a decision is possible answers `SERVICE_PORT_UNAVAILABLE`, never a pass. What true covers is exactly those steps: the pure rules, the creator, independence and a live assignment. Not covered, because the routes check them before the commands run: the permission `scope-change.decide` on the property and the recent sign-in (ADR-0014 decision 2). The commands' answers stay final.

# Amendment 2026-11-27: FIX-TECH-012 (the evidence read states what completion would answer)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-TECH-012-plan.md`, decision D-3).

- **Query contract (section 8), `GetCompletionEvidence` (this bullet adds no name to the manifest).** The read also states, from the same transaction, the work order's version and what `CompleteWork` would answer now, computed by the command's own steps in its order: the state rule first, then the completion conditions of OD-W5-08 (the declared policy `service.completion-evidence`, previewed through Trust & Risk so that no decision is recorded; the decided minimums; the domain rule over the same verified evidence). The statement is one of ready, not now (the state rule refuses), conditions unconfigured, conditions not met (with the kinds short of their minimum) or unavailable (a port could not answer), with the governed minimums per kind beside the verified evidence held of that kind. True only for the work order's technician. `CompleteWork` evaluates the policy again and its answer stays final; a read never records a decision. The policy port gains an optional preview (ADR-0010 PE-22: a preview that gates nothing may skip persistence); without it the statement is unavailable.

# Amendment 2026-11-27: FIX-CON-009 (work-order counts for the contractor job report)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-CON-009-plan.md`, decisions D-1 and D-2; OD-W5-15 option A); the text above is unchanged and reads together with this note. It adds no command, event, table or state.

- **Facade read `countWorkOrdersOfTechnicians`** (`createServiceExecutionWorkOrderCounts`, exported from the public entry beside the FIX-SVC-006 facade). For the technician rows the caller names (Marketplace Supply's answer, passed in by the API composition), the number of work orders in each state of the closed section 5 list, every state present and zero when none. Counts only: no work-order, request, homeowner, price or time leaves the read. It runs in its own transaction on the handle it is given (the decision pool); a failed read rejects and is never read as zero. It is a facade read for a composition root, not a client query, so no name is added to section 8 or to the manifest.

# Amendment 2026-11-27: OD-SVC-003-02 (the staff close of a work order whose assignment ended during the visit)

Recorded under the delegated authority of the engineering lead for spec amendments, under the owner's decision of OD-SVC-003-02 (founder round 21, `docs/01-business/founder-decisions/founder-round-21.md`: "an audited staff action closes such a work order, with a recorded reason, by a staff member independent of the job"; until an operations screen exists the named engineer finds these work orders through a staff list, the OD-W5-02 path; OD-SVC-003-01 is otherwise unchanged and no general cancel is added). The text above is unchanged and reads together with this note, which adds one command, one query and one permission and no state, arrow, event or table (`docs/implementation/OD-SVC-003-02-staff-close-plan.md`, decisions D-1 to D-11).

- **Section 5, state machine (no arrow is added).** The arrow `CUSTOMER_REJECTED -> CANCELLED` of the scope-change branch gains a second trigger: besides a person confirming the technician's recorded `CANCEL` (OD-W5-06 option A), a person independent of the job closes a work order waiting in `CUSTOMER_REJECTED` once Marketplace Fulfillment has ended its assignment (any end reason, read through the Fulfillment port), unless a recorded `CANCEL` awaits confirmation (that confirmation closes it). Every other state, a work order in progress included, keeps OD-SVC-003-01 option N: no cancel.
- **Section 7, command contract.** `CloseWorkOrderAfterAssignmentEnded` (Mutation; idempotent when externally retryable; validates actor, policy and current state): the move above, with a reason code from a governed list and the version the person read. The person is a user, never a system actor, and is independent of the job: not the user of the work order's own technician row (whatever its status; a row Supply does not know is refused), not the request's creator (an unknown request is refused), and holding no technician row of any status at the contractor of that row (Supply's affiliation test); the rest of "independent" is open (OD-SVC-003-04). The closed list of reasons is not decided (OD-SVC-003-03): until it is configured every such close is refused (`SERVICE_CLOSE_REASONS_UNCONFIGURED`) and nothing is written.
- **Section 8, query contract.** `ListWorkOrdersWithEndedAssignment` (Query; staff list, the shape of the G-TECH-009-1 list): every work order the command above would accept by its own rule, oldest entry into `CUSTOMER_REJECTED` first (each poll starts from the first page), one keyset page, with ids, the work order's version, the instants, Fulfillment's end reason, the frozen recorded path if any and whether it can be closed today; the codes the close accepts now; no personal data, work text or price. Each read is audited.
- **Section 9, published events.** None: this section names no event for a cancelled work order (OD-SVC-004-01, open). The assignment has already ended, so no assignment end is owed.
- **Section 15, audit.** The close writes one audit row naming the person, the reason code and its list name and version, Fulfillment's end reason and instant and the frozen path's id, in the transaction of the state change.

# Amendment 2026-11-27: FIX-TECH-021 (every scope version carries a price; the priced operations)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 21 (OD-SVC-006-02 option B: the price is required once the technician's price screen exists, through a new versioned operation with the old one retired in place) and founder round 18 (OD-W6-04 option A); the text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/FIX-TECH-021-plan.md`, decisions D-1 to D-4).

- **Invariants (section 6) and `ConfirmScope`, `RequestScopeChange` (section 7).** Every scope version carries the technician's price: a confirmation or a proposal without one is refused (`SERVICE_PRECONDITION_NOT_MET`, `PRICE_REQUIRED`) before anything is written, whatever the history (this supersedes the FIX-SVC-006 rule "once any version is priced" for every version written from now on). Versions recorded before this note keep their recorded state, a version without a price among them; nothing is rewritten. The price rules of FIX-SVC-006 (lines, exact total, one supported currency, no bound, fee, tax or rounding) are unchanged.
- **API (section 8 commands as published).** The two commands are published at their next version, whose request requires the price (`confirmScopeV2`, `requestScopeChangeV2`); the Wave 5 operations stay published, deprecated, and refuse a body without a price as above. No staff or household route writes a price; who may enter one is unchanged (the work order's own ACTIVE technician on a live assignment, permission `technician.work-order.scope`).
- **Query contract (section 8), `GetCurrentScope` (this bullet adds no name to the manifest).** The read also states, from the same transaction and by the commands' own steps with a would-be price (never written or returned), whether `ConfirmScope` and `RequestScopeChange` with a price would accept now. The statements without a price are kept and are now always false. All are stated only for the work order's technician; the commands' answers stay final.
- **Query contract (section 8), who reads the price (OD-SVC-006-03 option C, founder round 21; review round of 2026-11-27).** On the household reads `GetCurrentScope`, `GetScopeHistory` and `GetCustomerApprovalStatus` only the request's creator reads the price of a version, the two prices of a pending change and their difference; every other household reader reads the scope words with each price null, as for a version recorded without one. The creator is read through the Fulfillment port after the read's transaction closed (the `GetCustomerApprovalStatus` decision-rights precedent); a failed read withholds the price on the two scope reads, and on `GetCustomerApprovalStatus` is the retryable port error, where one read of the creator serves both the decision rights and the prices. The technician reads of the work order's own technician, the scope commands' answers and the cross-domain facade `GetApprovedScopeVersion` are unchanged; no Service Execution staff route reads a scope or a price (staff read a payment's amount through Commerce's `getPaymentAsStaff`, which this rule does not govern).

# Amendment 2026-11-28: OD-SVC-003-03 to 05 (the staff close after the assignment ended, before completion)

Recorded under the delegated authority of the engineering lead for spec amendments, under the owner's decisions of founder round 25 (2026-11-28, question round; `docs/01-business/founder-decisions/founder-round-25.md`): OD-SVC-003-05 option A (the audited staff close extends to any work order whose Fulfillment assignment has ended, in any state before completion), OD-SVC-003-04 option D (the request's household is not independent of the job) and OD-SVC-003-03 option D (a provisional closed list of reasons in code). The text above and the amendment of 2026-11-27 (OD-SVC-003-02) are unchanged and read together with this note, which adds three arrows and no state, command, query, event, table or permission (`docs/implementation/OD-SVC-003-02-staff-close-plan.md`, section 8, decisions D-R1 to D-R8). OD-SVC-003-01 option N is otherwise unchanged: there is still no general cancel, and the supersession predicate is not touched.

- **State machine (section 5).** A person independent of the job may close a work order as `CANCELLED` from any non-terminal state before `COMPLETED` (`CREATED`, `ACCEPTED`, `TECH_REVIEW`, `SCOPE_CONFIRMED`, `SCHEDULED`, `EN_ROUTE`, `ARRIVED`, `IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED`, `CUSTOMER_REJECTED`), and only once Marketplace Fulfillment has ended the work order's assignment (any end reason, read through the Fulfillment port). A live assignment is refused; `COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED` and `CANCELLED` have no such move. A recorded `CANCEL` path awaiting confirmation is still refused (the confirmation closes it). From the seven states before `IN_PROGRESS` and from `CUSTOMER_REJECTED` the move takes the arrow that already exists (one operation per arrow; the staff close is a further trigger of it). The added arrows, the staff close during work:

```text
Staff close after the assignment ended, during work (OD-SVC-003-05 option A):
IN_PROGRESS/SCOPE_CHANGE_PENDING/CUSTOMER_APPROVED -> CANCELLED
```

- **What a closed work order keeps.** Nothing is deleted or rewritten: findings, scope versions and confirmations, a scope change (a `PENDING` one stays `PENDING`, OD-W5-06 option A: never withdrawn or expired), tasks, installed parts, completion evidence and recorded rejection paths stay as recorded, and no child record may be written afterwards. The staff list of pending scope changes no longer shows a change whose work order is `CLOSED` or `CANCELLED`: it awaits nobody.
- **Command contract (section 7; this bullet adds no command).** `CloseWorkOrderAfterAssignmentEnded` covers the moves above. Besides the refusals of 2026-11-27, the person must not be able to access the request's property through Customer & Identity (an owner or member of the household holding it, read through Customer & Identity's property access; a failed read is refused as unavailable); the refusal is the same as a stranger's. Contractor staff who hold no technician row remain unrefused (no port states it). The reason is a code of the provisional closed list (OD-SVC-003-03 option D, marked provisional, as request cancellations): `HOMEOWNER_CANCELLED_MID_VISIT`, `TECHNICIAN_COULD_NOT_CONTINUE`, `DUPLICATE_WORK_ORDER`, `OPENED_IN_ERROR`, `OTHER`; no free text. The list is read through the same port, so a governed list may replace it; the audit row names the list and its version label.
- **Query contract (section 8; this bullet adds no name to the manifest).** `ListWorkOrdersWithEndedAssignment` lists every work order the command would accept by its own rule, in all the states above, oldest entry into its current state first, and states each row's state.
- **Published events (section 9).** None: no event is named for a cancelled work order (OD-SVC-004-01, open), and the assignment has already ended.

# Amendment 2026-11-28: FIX-HO-014 Part 1 (the request creator reads the completed work)

Recorded under the delegated authority of the engineering lead for spec amendments, under the OD-W7-09 placeholder C (Wave 7 register: only the request's creator sees findings, parts and outcome as text; no photo; nothing for a later owner); the text above is unchanged and reads together with this note, which adds no command, event, state, table or permission (`docs/implementation/FIX-HO-014-plan.md`, decision D-2).

- **Query contract (section 8), `GetTechnicianFindings` and `GetInstalledParts` for the household.** Published as the household operations `getTechnicianFindingsAsHomeowner` and `getInstalledPartsAsHomeowner` (`GET /api/v1/work-orders/{id}/findings` and `/parts`, permission `work-order.read`). A household viewer is answered only while the work order is `COMPLETED`, `CUSTOMER_REVIEW` or `CLOSED` and only as the request's creator, read through the Fulfillment port after the read's transaction closed; any other household viewer, and the creator before completion, meets the non-participant answer; a failed port read is the retryable port error. The technician write statements of both reads are false for a household viewer. A household viewer reads only the current rows: a finding or part another row supersedes is not listed (review MINOR-1, the `GetServiceOutcome` rule); the technician and staff reads still list every row (invariant 6).
- **Query contract (section 8), `GetServiceOutcome`.** Of the household, only the request's creator reads the outcome (the same creator step); before this note every household viewer did.
- **Unchanged.** `GetCompletionEvidence` stays closed to the household (OD-W7-09 placeholder: no photo). The technician and staff reads are unchanged. `COMPLETED -> CUSTOMER_REVIEW` is still taken only inside the OD-W5-09 person path: the homeowner's own sign-off waits for G-HO-014-2.

# Amendment 2026-11-28: FIX-SVC-008 (the equipment a part was fitted to; `PART_INSTALLED` version 2)

Recorded under the delegated authority of the engineering lead for spec amendments, under G-HOME-008-1 remedy (a) (owner, round 22: Service Execution publishes the identifier facts and the home's equipment id in a second version of its parts event) and OD-W7-22 option A; the text above is unchanged and reads together with this note (`docs/implementation/FIX-SVC-008-plan.md`, D-1 to D-4).

- **The `InstalledPart` entity (section 3), no row added.** An installed part may name the Home Intelligence equipment item it was fitted to (`equipment_id`, nullable, by reference, written once with the row; a part names at most one). A correction is still a new part that names the one it corrects (invariant 6).
- **The `RecordInstalledPart` command (section 7), no row added.** The command accepts the optional equipment id. The route reads the equipment ids of the work order's property from the owners (the request's property from Marketplace Fulfillment, the equipment from Home Intelligence's `ListEquipmentForTechnician`, ADR-0011 S4) and passes them as input; the command refuses any other id as `SERVICE_REQUEST_INVALID` naming `equipment_id`, after its actor checks. `GetInstalledParts` returns the reference.
- **The published events (section 9), no row added.** `PART_INSTALLED` is published at version 2: version 1 plus the work order's `service_request_id`, the `equipment_id` and the part's `manufacturer`, `model_number` and `serial_number` as stored (each nullable), `CONFIDENTIAL`, through the transactional outbox in the transaction that records the part. Version 1 stays registered and is no longer published (as FIX-SVC-006 did for the scope events); its one consumer, Home Intelligence, lists both.
- **FIX-SVC-004 D-3 reversed for version 2, hand-off H-3 withdrawn.** The identifiers travel in the event and Home Intelligence reads them from the payload (ADR-0011 R2). No Service Execution query keyed by `installed_part_id` is added, and Home Intelligence declares no port on Service Execution (it would close a cycle, ADR-0011 S4).
- **Section 15 and 18, audit and privacy.** The `work-order.part.record` audit row adds the equipment id; a make, model or serial number never reaches an audit summary, a log line, a metric label or an error.

# Amendment 2026-11-28: FIX-SVC-007 (the records a person must look at, and their staff lists)

Recorded under the delegated authority of the engineering lead for spec amendments, under OD-W5-02 option B (before invited users; its note of 2026-11-25) and founder round 23 (OD-W8-06 A, OD-W8-12 A, OD-W8-14 A); the text above is unchanged and reads together with this note, which adds two records (tables, not section 3 entities), two queries and no command, event, state or permission (`docs/implementation/FIX-SVC-007-plan.md`, decisions D-1 to D-13).

- **Records (section 12; work-order records, not section 3 entities, as the rejection-path choice and the scope-version price).** The needs-person record (`NeedsPersonRecord` in code): a consumer refusal a person must resolve (a work order the `TECHNICIAN_ASSIGNED` consumer could not create, with its stable code; an arrival the live appointment no longer shows), by ids (the request, the assignment, the work order when one exists), a closed kind and code, the consumed event and an instant.
- **Records (section 12, as above).** The refused completion (`RefusedCompletion` in code): a `CompleteWork` attempt refused because its conditions are not configured, by ids (the work order, its request, its technician row, the Trust & Risk decision when one was recorded), the version read, the answered code, a closed basis (`POLICY_NOT_COMPOSED`, `NO_ACTIVE_VERSION`, `POLICY_OUTCOME_NOT_DECIDED`, `DENY_WITHOUT_SHORTFALL`, `CONDITIONS_INVALID`) and instants. Neither holds personal detail, text or an object key.
- **Sections 10 and 13, the needs-person record.** The consumer writes the record in its own transaction beside the audit row of the FIX-SVC-004 note (which is unchanged), once per event and subject: a redelivery adds nothing.
- **Sections 7, 13 and 17, the refused completion.** A refusal still refuses and its answer is unchanged. The record is written once per attempt (the request's idempotency key, or the operation id without one) in a transaction of its own on the decision pool, after the command refused and before the refusal is answered, because the request's own transaction rolls back; it names no work-order key, so it commits whatever the refusing request holds and never blocks it. This write outside the request transaction is a second exception to ADR-0011 S3, proposed as a dated ADR-0011 amendment in `docs/implementation/FIX-SVC-007-adr-0011-proposal.md` (owner; not yet accepted). A record that cannot be written is logged for a person and changes no answer. A shortfall of evidence (`SERVICE_COMPLETION_CONDITIONS_NOT_MET`, which the technician cures) and a retryable port failure are not recorded.
- **Section 8, query contract.** `ListNeedsPersonRecords` (Query; a staff list of the needs-person records, permission `work-order.staff-read`, the staff session rules, not power actions): oldest first, one keyset page, the record's ids (the work order and its request; never the assignment, the technician row or a user, which the records keep but no answer names), codes and instants and the current state of the work order it names; each page read is audited. No time limit, reminder or age applies.
- **Section 8, query contract.** `ListRefusedCompletions` (Query; the staff list of the refused completions, with the same permission, session rules, order, paging, audit and answer rules as `ListNeedsPersonRecords`).
- **Section 12, persistence.** `service.needs_person_records` and `service.refused_completions`, append only, never deleted, under a deferred retention class until counsel and the owner name a period (OD-W8-12).
- **Section 20, operations integration.** These are the records an `OpsCase` opens from under OD-W8-14 A once Service Execution publishes an event for them; no such event is in the canonical registry yet (gap G-SVC-007-1), so none is published.

# Amendment 2026-11-29: FIX-HO-014 Part 2 (the homeowner signs off completed work)

Recorded under the delegated authority of the engineering lead for spec amendments, under the lead's adoption of G-HO-014-2 option A (2026-11-28, Wave 7 register), OD-W7-07 option A (founder round 19: sign-off means "the work was completed as described"; no window, countdown or automatic close), OD-W5-05 option A (only the creator signs off, with a recent sign-in, ADR-0014) and the OD-W7-13 counsel placeholder (founder round 16: interim wording in test environments only; a release composition refuses it). The text above and the FIX-HO-014 Part 1 amendment of 2026-11-28 are unchanged except where this note says so, and read together with it; it adds one permission and no command name, state, arrow, event or table (`docs/implementation/FIX-HO-014-plan.md`, section 9).

- **Triggers of the moves with no command (amends the FIX-SVC-002 amendment of 2026-11-24 and the "Unchanged" bullet of 2026-11-28).** `COMPLETED -> CUSTOMER_REVIEW` is taken inside the two paths of `RecordCustomerSignoff`: the audited person path of OD-W5-09 (unchanged) and the homeowner's own sign-off below.
- **Command contract (section 7; this bullet adds no command).** `RecordCustomerSignoff` gains the homeowner's own path, published as `recordCustomerSignoffAsHomeowner` (`POST /api/v1/work-orders/{id}/signoff`, API specification section 13; permission `work-order.signoff`, property-typed, held by the household owner role only; a recent sign-in, ADR-0014 decision 2; one idempotency key; `expected_version` required). In the command's order, every refusal before the first write: the caller is the request's creator, read through the Fulfillment port at the command (anyone else, a household member, a co-owner who did not book and a later owner included, meets the non-participant answer; a failed read is the retryable port error); the caller is independent of the work order's technician (OD-SVC-005-01, fail closed); the composition serves a sign-off statement (none: `SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED`, nothing written; the production composition serves none while the wording is interim); then the operation id and the version. No live assignment is required: Marketplace Fulfillment ends the assignment when it consumes `WORK_COMPLETED` (the FIX-SVC-004 amendment), so a completed work order never has a live one. The command opens the customer review (unless it is open) and records the sign-off of the technician completion, signed by the creator with no recorder, in one transaction.
- **Query contract (section 8; this bullet adds no name to the manifest).** `GetServiceOutcome` also states the work order's version and `can_sign_off`: true only for a household viewer who is the request's creator, while the composition serves a statement, the command's own pure steps accept a sign-off now and the caller is independent of the technician (read through the Supply port after the read's transaction closed; a failed read while a sign-off is possible is the retryable port error). Every other viewer reads false. The route's recent sign-in is not stated.
- **Published events (section 9).** `CUSTOMER_SIGNED_OFF` as registered, with `recorded_for_homeowner` false; no event is added.
- **Section 15, audit.** One audit row `work-order.signoff.record` naming the creator, the work order's state and version before and after, the sign-off id and the statement version served, in the transaction of the state change.
- **Unchanged.** No window, countdown, reminder or automatic close (FD-10 open); `CloseWorkOrder` is still the OD-W5-09 person path. The sign-off is not an acceptance of payment; its `CUSTOMER_SIGNED_OFF` event is a payout-eligibility fact Commerce consumes where a release rule sets `requireCustomerSignoff`, as for the person path.

# Amendment 2026-11-29: FIX-HO-014 Part 3 (the homeowner reports a problem with completed work)

Recorded under the delegated authority of the engineering lead for spec amendments, under the lead's adoption of G-HO-014-1 option A (2026-11-28, Wave 7 register), OD-W7-07 option A (founder round 19: "report a problem" records the homeowner's statement on the work order and reaches a person; no window, countdown or automatic close) and OD-W5-05 option A (only the creator acts, with a recent sign-in, ADR-0014). The text above and the FIX-HO-014 amendments of 2026-11-28 and 2026-11-29 (Part 2) are unchanged except where this note says so, and read together with it; it adds one command, one query, one permission and one work-order record, and no state, arrow or event (`docs/implementation/FIX-HO-014-plan.md`, section 10).

- **Records (section 12; a work-order record, not a section 3 entity, as the rejection-path choice).** The customer concern (`CustomerConcern` in code): the request creator's statement of a problem with completed work, the homeowner's own text (1 to 4000 characters, no control character), with the creator's id, the work order's version read and its state (`COMPLETED` or `CUSTOMER_REVIEW`) and an instant. Several may be recorded on one work order. It is not a complaint and opens none: complaints are FIX-RISK-008's.
- **Section 7, command contract.** `RecordCustomerConcern` (Mutation; idempotent when externally retryable; validates actor, policy and current state): the homeowner's "report a problem", published as `recordCustomerConcern` (`POST /api/v1/work-orders/{id}/concerns`; permission `work-order.concern.record`, property-typed, held by the household owner role only; a recent sign-in, ADR-0014 decision 2; one idempotency key; `expected_version` required). In the command's order, every refusal before the first write: `expected_version` present (`EXPECTED_VERSION_REQUIRED`) and the statement bounded text (`SERVICE_REQUEST_INVALID`), before any read; the caller is the request's creator, read through the Fulfillment port at the command (anyone else, a household member, a co-owner who did not book and a later owner included, meets the non-participant answer; a failed read is the retryable port error); the caller is independent of the work order's technician (OD-SVC-005-01, fail closed); the operation id and the version; then the state rule (only `COMPLETED` or `CUSTOMER_REVIEW`, else `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`). No live assignment is required (as for the homeowner's sign-off). The statement is appended under the work-order version (compared and bumped); the work order's state is not changed.
- **Section 8, query contract.** `ListOpenCustomerConcerns` (Query; a staff list, permission `work-order.staff-read`, the staff session rules, not power actions): the statements whose work order is still `COMPLETED` or `CUSTOMER_REVIEW` (a person has not closed it), oldest first, one keyset page (the `ListUnconfirmedRejectionPaths` shape), with the concern, work order and request ids, the work order's current state, the version read, the statement and its instant; never the homeowner's user id. Each page read is audited (the page size, never the text). No time limit, reminder or age applies. This is the OD-W5-02 person path's way to the statement.
- **Published events (section 9).** None is added and none is published: the canonical registry has no concern event.
- **Section 12, persistence.** `service.customer_concerns`, append only, never deleted, CONFIDENTIAL (the statement and its author are personal data, never logged), under the deferred work-order retention class until the founder and counsel name a period (OD-W5-11).
- **Section 15, audit.** One audit row `work-order.concern.record` naming the creator, the work order's state and version before and after and the concern id, never the text, in the transaction of the write; one `work-order.customer-concern.list` row per staff page.
- **Unchanged.** No window, countdown, reminder or automatic close (FD-10 open); a statement does not block the sign-off (a person decides), does not move the work order and is resolved only by a person closing the work order through the existing paths.

# Amendment 2026-11-29: G-SVC-DEL-1 (the held report in the account-deletion run)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 31 (`docs/01-business/founder-decisions/founder-round-31.md`, G-SVC-DEL-1: build the reporting half now; nothing is erased and no period is named) and ADR-0017. The text above is unchanged except where this note says so; it adds one consumed event and one consumer, and no command, query, state, table or published event (`docs/implementation/G-SVC-DEL-1-plan.md`).

- **Section 10, consumed events.** `ACCOUNT_ERASURE_REQUESTED` (Customer & Identity, v1), by the consumer `service-execution.erasure-held-report` under its own registered system actor (registry version 28).
- **What it does.** One audit row `account-erasure.held` on the user, per intent and generation, whose summary (`account-erasure-held.v1`, the shape shared with the Operations participant) lists every Service Execution table from the retention registry, each held under its class: `HELD` with the class's blocking decision for a deferred class, `EXPIRES` with its window for an active one (today only `service.aggregate_operations`), and `erased: 0`. It reads and writes no `service` row and publishes no event. A redelivery, and a second event for the same intent and generation, write nothing (two consumer markers in `platform.idempotency_records`, 30 days).
- **What it does not say.** The report is per table, never per row or per person, and never content. Some tables hold free text that can name a person (`service.customer_concerns`, the technician's finding text); the report lists them held like every other table.
- **Section 12, persistence.** Unchanged: every table keeps its deferred class (OD-W5-11, OD-W8-12) and refuses DELETE. The erasure half stays open (G-SVC-DEL-1) and blocks real customers.

# Amendment 2026-11-29: FIX-HO-014 hand-off H-8 (the outcome read states whether the creator may report a problem)

Recorded under the delegated authority of the engineering lead for spec amendments, under the lead's adoption of G-HO-014-1 option A (2026-11-28, Wave 7 register) and the FIX-HO-014 plan hand-off H-8. The text above is unchanged except as stated here.

- **Query contract (section 8; this bullet adds no name to the manifest).** `GetServiceOutcome` also states `can_report_problem`: true only for a household viewer who is the request's creator (the creator step the read already runs), while `RecordCustomerConcern`'s own state rule accepts a statement now (`COMPLETED` or `CUSTOMER_REVIEW`, the `customerConcern` row of the child-write table, run in the read's transaction) and the caller is independent of the technician (the same Supply check as `can_sign_off`, asked once after the read's transaction closed; a failed read while either statement is possible is the retryable port error). Every other viewer reads false. No statement gate applies: OD-W7-13 governs the sign-off wording only, so a composition that serves no sign-off statement still offers the statement of a problem. The route's recent sign-in is not stated. No route, permission, migration or event is added.

# Amendment 2026-12-01: FIX-TECH-013 (completed work of named technician rows, for the technician's earnings)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-TECH-013-plan.md`, decision D-6); the text above is unchanged and reads together with this note. It adds no command, event, table, state or permission.

- **Facade read `completedWorkOfTechnicians`** (`createServiceExecutionCompletedWork`, exported from the public entry beside `countWorkOrdersOfTechnicians`). For the technician rows the caller names (Marketplace Supply's answer, passed in by the API composition), the work orders whose technician completion names one of those rows, newest completion first, at most the limit asked (1 to 100): the work order id and the completion instant only. It runs in its own transaction on the handle it is given (the decision pool); a failed read rejects and is never read as "no completed work". It is a facade read for a composition root (Commerce's `GetTechnicianEarnings`), not a client query, so no name is added to section 8 or to the manifest.

# Amendment 2026-12-02: FIX-TECH-022 (the technician reads the work tasks)

Recorded under the delegated authority of the engineering lead for spec amendments, under the owner's decision on gap G-P2a-1 (2026-12-02); the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-022-plan.md`, decision D-3), which adds one query and no command, event, state, table or permission.

- **Section 8, Query contract.** `GetWorkTasks` (Query; authorized projection/aggregate read): for the work order's own technician, every work task of the work order (append-only; no task is corrected or rewritten), with no price (OD-W5-04), and, from the same transaction, the work-order version `RecordWorkTask` compares, whether that command would accept a task now, and the current customer-approved scope version a task is recorded under now (invariant 3; none when no task would be accepted), computed by the command's own rule. The household reads no work task (no household task view is asked for); staff read the tasks with no offer; the actor and live-assignment checks are the other technician reads'.

# Amendment 2026-12-24: G-COM-004-1 step 1 (a cancelled work order is announced)

Recorded under the owner's decision of 2026-12-24, item 3 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`), which answers the announcement part of OD-SVC-004-01. The text above is unchanged and reads together with this note, which adds one event and no command, query, state, arrow, table or permission (`docs/implementation/G-COM-004-1-step-1-plan.md`).

- **Section 9, published events.** `WORK_ORDER_CANCELLED` v1 is appended through the transactional outbox in the transaction that moves a work order to `CANCELLED`, once, on every path into that state. This supersedes the statements of the amendments of 2026-11-24, 2026-11-27 and 2026-11-28 that a cancelled work order publishes nothing. Payload exactly `work_order_id`, `service_request_id`, `state` (`CANCELLED`), `cause` and `cancelled_at`; `INTERNAL`. It carries no staff reason (that stays in the audit row), person, work text, price or address.
- **The causes, one per path.** `REJECTED_SCOPE_CHANGE`: a person confirmed the technician's recorded choice to stop (`ConfirmRejectionPath`). `SUPERSEDED`: a new work order replaced it after a takeover (`CreateWorkOrder`). `ASSIGNMENT_ENDED`: the staff close (`CloseWorkOrderAfterAssignmentEnded`), from whichever state it leaves. The rule that decides the move states the cause; the arrow alone does not tell it, because the staff close shares arrows with the other two paths.
- **Fails closed.** A move into `CANCELLED` that announces nothing, or states no cause, is refused and its transaction rolls back.
- **Not decided or built here.** The one consumer is the Operations timeline, which records identifiers, the type and times and decides nothing. Commerce does not consume the event yet. Whether it also ends the technician's assignment stays open (the other half of OD-SVC-004-01): a person ends the assignment as before. Work orders cancelled before this change announce nothing.

# Amendment 2026-12-25: `GetApprovedScopeVersion` answers the assignment (section 8; G-COM-002-21)

The facade read also answers `assignmentId`, the assignment the work order was made for. It is fixed at creation. Commerce reads the payee from it. It reaches no client.

# Amendment 2026-12-26: G-SVC-006-1 (a price below the minimum job price is refused)

Recorded under the owner decision of 2026-12-24, item 2 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`; OD-W6-05). The text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission (`docs/implementation/G-SVC-006-1-plan.md`).

- **`ConfirmScope`, `RequestScopeChange` (section 7).** The total of the technician's price must be at least the minimum job price in force, compared in whole minor units of one currency. Below it the command is refused with the minimum, so the technician sees why. Exactly the minimum is accepted. A refusal writes nothing. This supersedes, for these two commands, the statements that no minimum exists here.
- **Policy integration (section 14).** The minimum is the active version of the declared policy `service.minimum-job-price`, evaluated through Trust & Risk for the geography stored on the service request (read through the Fulfillment port). With no active version for that area no minimum applies (OD-W6-05, 2026-12-24). If the area is not known, the price is refused only while a minimum is in force somewhere. An amount that waits for a decision, or a version marked as a placeholder in Production, is no approved amount: the version of the next wider area is asked, so it hides no approved minimum. Without one no minimum applies and the audit row says `PLACEHOLDER_NOT_APPLIED`. Staff get one open record per such version on the list of failed jobs in the same transaction; the next accepted price after that version is no longer in force closes it. A version that is invalid or in another currency refuses every price until a person corrects or retires it. The decision holds the work order id and no price. No amount is decided and none is written in code.
- **What is not judged again.** A repeat of an accepted request, a price already recorded, and the homeowner's approval of a change that is already waiting.

# Amendment 2026-12-28: `GetApprovedScopeVersion` answers whether work had started (section 8; G-FUL-002-1 step 2)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder direction 3 of 2026-12-28 (payment for authorized work and materials is protected). The text above is unchanged and reads together with this note, which adds no command, event, state or permission (`docs/implementation/G-FUL-002-1-step-2-plan.md`).

- **Aggregate.** A work order keeps `work_start`: `NOT_STARTED`, `STARTED` or `NOT_KNOWN`. It becomes `STARTED` when the work order enters `IN_PROGRESS`, and it stays so in every later state, `CANCELLED` included. The database keeps it from the state; no command writes it.
- **Query contract.** The facade read also answers `workStart`. It reaches no client. A reader that decides about money treats every value except `NOT_STARTED` as started.
- **Older rows.** A work order that was cancelled before this note and has no task, part or scope change is `NOT_KNOWN`. It is never counted as "not started".

# Amendment 2026-12-28: C-10 (the minimum job price by trade)

Recorded under the founder direction of 2026-12-28, point 6 and the amendment of ADR-0010 of the same day. The text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission.

- **Policy integration (section 14).** `service.minimum-job-price` is evaluated for the geography and the trade of the service request. The trade comes from Marketplace & Supply through a port, by the code stored at the booking. A version for the trade and the area counts before one for the area alone. A placeholder hides neither.
- **An unknown trade.** The versions for every trade apply. While one for a single trade is in force, the price is refused as `SERVICE_MINIMUM_PRICE_NOT_USABLE`.

# Amendment 2026-12-28: G-FUL-002-1 step 3 (started work that stops before it is completed is announced)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), under statements 3 and 4 of the founder direction of 2026-12-28. The text above is unchanged and reads together with this note, which adds no command, state, permission or migration (`docs/implementation/G-FUL-002-1-step-3-plan.md`).

- **Section 9, Published events.** `WORK_STOPPED_UNFINISHED` v1 is published once for each work order whose work had started and whose assignment ended before the work was completed: the work order, its service request and the instant the assignment ended. It carries no reason, person, price or address.
- **Section 9, Published events.** `WORK_COMPLETED_IN_ENDED_VISIT` v1, with the same fields, is published once for a work order whose work was completed while its assignment ended by a takeover or a cancellation: both were written in the same instant. The work is finished and nobody else is to be sent.
- **Consumed events (section 10).** `APPOINTMENT_CANCELLED` (Marketplace Fulfillment) and this domain's own `WORK_STARTED`. After each, the domain reads its work orders of that request and, through the Fulfillment port, whether their assignment has ended. Each reader runs after its own side was committed, so the later one always sees both facts, whichever came first. A Fulfillment that cannot answer is retried, never read as "the job goes on".
- **What it does not do.** No work order moves. Staff close it with `CloseWorkOrderAfterAssignmentEnded`. No payment, hold or fee is touched. The hold is kept for a person to decide.

# Amendment 2026-12-28 (FIX-PROD-005 Part 3: this domain's section of a person's copy)

Content decided under G-PROD-005-3 and OD-W2-08 (recommended option, confirmed by the part-owner on 2026-12-28). Plan: `docs/implementation/FIX-PROD-005-plan.md`, section 17.

- **Section 10, consumed events.** `PRIVACY_EXPORT_REQUESTED` (Customer & Identity, v1), by the consumer `service-execution.privacy-export` under its own registered system actor. It writes a private object `exports/privacy/<export-id>/service-execution.json`, and one audit row. In it: the person's own problem reports; and, while they can still open the home, the jobs they booked, by the rules of the app's own reads (scope and price for whoever booked; findings, parts and the outcome of completed work, without what a correction replaced). Never a technician, a file, a task or a staff record.

# Amendment 2026-12-28: FIX-COM-005 box 4 (the photos and parts of a job, for Commerce)

Recorded under the owner's standing delegation for specification amendments (2026-11-03). It adds one read and no command, event, state, table, route or permission.

- **Section 8, Query contract.** `GetJobRecords` (new query, internal; no route): the uploaded photos and the recorded parts of one work order, each with its id and the time, and the name of a part. A part that was corrected is not listed. Commerce reads it when staff decide whether work on a job that ended unfinished is charged. No price, person or picture.

# Amendment 2026-12-29: independence behind the staff decisions about a job

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. No command, state, event, error code, permission or migration is added.**

- **Independence.** `ConfirmRejectionPath`: the person is independent of the job by the rule of `CloseWorkOrderAfterAssignmentEnded` (OD-SVC-003-04 option D): not the technician, not the person who asked for the job or their household, no technician of the same company, and no member of that company without a technician row (an owner, office staff). Before, only the technician was refused. Another staff member confirms the path.
- **An approved manual action** (`REJECTION_PATH_CONFIRM`, `WORK_ORDER_STAFF_CLOSE`): the rule is asked about the person who proposed it, the one who authorized it and the one who executes it. Operations hands over their ids; Service Execution decides. A known tie counts also when another fact, about the same person or another of them, could not be read.
- **`CloseWorkOrderAfterAssignmentEnded` (added 2026-12-30).** The same rule: an active member of the technician's company is refused with or without a technician row. The membership is read from Customer & Identity in process (`getOrganizationMemberships`, ADR-0011 S2); a failed read is `SERVICE_PORT_UNAVAILABLE`. This replaces the limit recorded with OD-SVC-003-04 on 2026-11-28.

# Amendment 2026-12-30: independence behind what staff record for the homeowner (G-W5-09-1)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. No command, state, event, error code, permission or migration is added.**

- **Independence.** `RecordCustomerSignoff` recorded by staff (OD-W5-09), `RecordServiceOutcome` and `CloseWorkOrder`: the person is independent of the job by the rule of `CloseWorkOrderAfterAssignmentEnded` (OD-SVC-003-04, with its note of 2026-12-30). Before, only the technician was refused, and the person who asked for the job for the sign-off. The refusal is the one that exists (`AUTH_FORBIDDEN` at the route); a fact that cannot be read is `SERVICE_PORT_UNAVAILABLE`. The homeowner's own sign-off (`recordCustomerSignoffAsHomeowner`) is unchanged.

# Amendment 2027-01-01: the homeowner's list of work orders says whether work was ever started (read only)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as a lead decision under the part-owner's standing instruction to take the recommended option. No command, state, event, error code, permission or migration is added. Plan: `docs/implementation/homeowner-work-start-plan.md`.**

- **Query contract (section 8), the list of a request's work orders for its homeowner (this bullet adds no name to the manifest).** Each work order also carries the stored start of its work: NOT_STARTED, STARTED or NOT_KNOWN. The state loses this fact once the work order is cancelled. NOT_KNOWN is never to be read as "not started".
- **Who reads it.** The household, which reads the state of each work order there already. The list for staff, the technician's own list and the answers of the commands do not carry it.
