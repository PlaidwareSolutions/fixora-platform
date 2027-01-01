# FIXORA
# Domain 11: Operations
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own human exception workflows: cases, queues, assignments, escalations, notes, manual-action records, SLAs and runbook references.

**Owning PostgreSQL schema:** `operations`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `operations` tables directly.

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
| `OpsCase` | `operations` | Authoritative domain entity |
| `OpsQueue` | `operations` | Authoritative domain entity |
| `OpsAssignment` | `operations` | Authoritative domain entity |
| `OpsEscalation` | `operations` | Authoritative domain entity |
| `InternalNote` | `operations` | Authoritative domain entity |
| `ManualAction` | `operations` | Authoritative domain entity |
| `SLA` | `operations` | Authoritative domain entity |
| `RunbookReference` | `operations` | Authoritative domain entity |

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
OpsCase:
OPEN -> ASSIGNED -> IN_PROGRESS -> WAITING_EXTERNAL/WAITING_CUSTOMER
-> RESOLVED -> CLOSED
      \-> ESCALATED

ManualAction:
PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED
                                 \-> FAILED / REJECTED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Operations owns the human case, not the underlying business entity.
2. Manual actions invoke owning-domain operations; direct arbitrary DB writes are prohibited.
3. Every high-impact manual action records actor, reason, authorization and result.
4. Unified timeline is a projection and cannot become transactional authority.
5. Queue assignment does not grant permissions beyond actor's role.
6. Forced transitions require explicit owning-domain support and audit.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateOpsCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AssignOpsCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `EscalateOpsCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AddInternalNote` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ResolveOpsCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CloseOpsCase` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ProposeManualAction` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AuthorizeManualAction` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ExecuteManualAction` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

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
| `ListOpsQueues` | Query | Authorized projection/aggregate read |
| `GetOpsCase` | Query | Authorized projection/aggregate read |
| `GetUnifiedTimeline` | Query | Authorized projection/aggregate read |
| `SearchOperationalEntities` | Query | Authorized projection/aggregate read |
| `GetSLAStatus` | Query | Authorized projection/aggregate read |
| `GetManualActionHistory` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `OPS_CASE_CREATED` | v1 | Published after authoritative state change where applicable |
| `OPS_CASE_ASSIGNED` | v1 | Published after authoritative state change where applicable |
| `OPS_CASE_ESCALATED` | v1 | Published after authoritative state change where applicable |
| `OPS_CASE_RESOLVED` | v1 | Published after authoritative state change where applicable |
| `OPS_CASE_CLOSED` | v1 | Published after authoritative state change where applicable |
| `MANUAL_ACTION_PROPOSED` | v1 | Published after authoritative state change where applicable |
| `MANUAL_ACTION_EXECUTED` | v1 | Published after authoritative state change where applicable |
| `MANUAL_ACTION_FAILED` | v1 | Published after authoritative state change where applicable |
| `SLA_AT_RISK` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `HUMAN_REVIEW_REQUESTED`
- `MANUAL_DISPATCH_REQUIRED`
- `PAYMENT_CAPTURE_FAILED`
- `PAYOUT_FAILED`
- `CREDENTIAL_REJECTED`
- `CLAIM_OPENED`
- `NOTIFICATION_FAILED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Identity for operator permission.
- Owning domains through explicit operations.
- Search/read projections for timeline/context.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `operations`.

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

- `SLAMonitor`
- `QueueRouting`
- `StaleCaseReminder`
- `TimelineProjection`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

If automated workflow cannot continue safely, Operations is the human fallback. Ops tooling itself must fail closed for privileged mutations.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Internal notes, claims and customer context are least-privilege. Audit access/actions for sensitive queues where appropriate.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=operations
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

Operations may invoke approved commands but MUST NOT directly edit `operations` tables.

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

Likely remains shared platform capability until operations scale/team ownership warrants independent service.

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

# Amendment 2026-11-28: FIX-OPS-001 (founder round 23)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning; `docs/01-business/founder-decisions/founder-round-23.md`). The text above is unchanged and reads together with this note. The note adds no entity, state, command or event; it records how the FIX-OPS-001 plan (`docs/implementation/FIX-OPS-001-plan.md`, decisions D-1, D-7, D-8, D-9, D-10) built the entities of section 3 under the round's decisions.

- **SLA (section 3) under OD-W8-05 option B (age only).** The `SLA` entity has its table, `operations.slas`, and the table refuses every row: no SLA target exists until the FD-15 values are named. The requirement that records them adds the target shape.
- **Queues (OD-W8-15, lead-adopted A).** No queue is seeded; FIX-OPS-002 creates the queues as the case kinds are named.
- **Internal notes (OD-W8-07 option A).** Free text, staff only, never shown to customers, RESTRICTED, append only (a correction is a later note) and not indexed for search until OD-W8-06 and OD-W8-07 allow it.
- **Section 5, the ManualAction machine.** Each step after the proposal (authorization, execution, result) is written once and never cleared, and an execution needs an authorization (the drawn `AUTHORIZED -> EXECUTING`). Where `REJECTED` may be reached from, and the second-person rule of OD-W8-04, are FIX-OPS-003's.

# Amendment 2026-11-29: G-OPS-001-1 reporting half (founder round 31)

Recorded under founder round 31 (2026-11-29, `docs/01-business/founder-decisions/founder-round-31.md`: "build the reporting now ... Nothing is erased and no retention period is named") and OD-W8-12 option A (founder round 23: Operations joins the ADR-0017 participant contract). The text above is unchanged and reads together with this note. The note adds no entity, state, command, published event or table; it records the plan `docs/implementation/FIX-OPS-001-erasure-report-plan.md`.

- **Section 10, consumed events.** Operations also consumes `ACCOUNT_ERASURE_REQUESTED` (Customer & Identity, v1), through one consumer, `operations.erasure-held-report`, composed in `fixora-worker`.
- **What it does.** Once per account intent and generation it writes one `platform.audit_events` row (action `account-erasure.held`, resource `user`, report `account-erasure-held.v1`, `erased: 0`) naming every `operations` table and its retention class, built from the retention registry at run time: a deferred class is `HELD` with its blocker, an active class `EXPIRES` with its window, both copied verbatim. It reads and writes no `operations` row and publishes nothing.
- **What stays open.** The erasure half of G-OPS-001-1 (relaxing the DELETE guards under ADR-0017, the rule for notes whose text names a person, the privacy-export section after OD-W8-07). Account erasure is not activated for real users meanwhile (`docs/runbooks/account-erasure.md`).

# Amendment 2026-11-30: FIX-OPS-002 Part 1 (case and queue commands; interim case moves)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning), OD-W8-15 option A (lead-adopted) and OD-W8-14 option A. The text above is unchanged and reads together with this note. It records the plan `docs/implementation/FIX-OPS-002-plan.md` (decisions D-2 to D-5, D-13); it adds no entity, state or event.

- **Section 5, the OpsCase moves the Part 1 commands make (interim, G-OPS-002-2).** Until FIX-OPS-003 builds the machines, the commands of section 7 move a case only as follows. Drawn: `OPEN -> ASSIGNED` (AssignOpsCase), `RESOLVED -> CLOSED` (CloseOpsCase). Interim, where the drawing does not name a source: AssignOpsCase in `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER` or `ESCALATED` is a reassignment with no move; EscalateOpsCase moves `OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL` or `WAITING_CUSTOMER` to `ESCALATED`; ResolveOpsCase moves `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER` or `ESCALATED` to `RESOLVED` (the drawn `WAITING_* -> RESOLVED` included); AddInternalNote makes no move and is refused on a `CLOSED` case. Every other combination is refused (`OPERATIONS_CASE_MOVE_NOT_ALLOWED`). No command moves a case to `IN_PROGRESS` or a waiting state. FIX-OPS-003 confirms or replaces these arrows.
- **Section 3, queues (OD-W8-15 A).** One queue per case kind, keyed by the kind, seeded by migration: `DISPATCH`, `CREDENTIAL`, `SERVICE_RECOVERY`, `NOTIFICATION_FAILURE`, `SAFETY`, `COMPLAINT_CLAIM`. The payment queue follows Commerce's failure events. A case's subject is a record kind of its owning domain, by reference.
- **One case per subject and kind (OD-W8-14 A).** CreateOpsCase refuses a second case of a kind about a subject while the first is not `CLOSED`; FIX-OPS-004 decides linking and reopening.
- **Section 8, ListOpsQueues.** It also answers one queue's cases that are not closed, oldest first (the queue's page). GetSLAStatus answers a case's age from the case's opened-at time only (OD-W8-05 B).
- **Escalation reasons.** An escalation records a reason code from the owner's closed list (OD-OPS-002-01); no list exists yet, so every escalation is refused.
- **Not yet built.** ProposeManualAction, AuthorizeManualAction, ExecuteManualAction, GetUnifiedTimeline and SearchOperationalEntities (FIX-OPS-002 Part 2 after FIX-OPS-003; FIX-OPS-004; FIX-OPSW-003; G-OPS-002-1).

# Amendment 2026-11-30: FIX-OPS-003 (the machines, the invariants and separation of duties)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning), OD-W8-04 option B with the founder's list and OD-W8-17 option A (lead-adopted). The text above is unchanged and reads together with this note, which replaces the interim case moves of the FIX-OPS-002 note above (G-OPS-002-2). It records the plan `docs/implementation/FIX-OPS-003-plan.md` (decisions D-2 to D-10, D-14); it adds no entity, state, command, event or table.

- **Section 5, the `\-> ESCALATED` branch (D-2, G-OPS-003-1).** The backslash sits under `RESOLVED`; the branch is **not** read as `RESOLVED -> ESCALATED` (escalation asks for help with open work, and a resolved case has none). It is read as escalation from every open working state: `OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER`. Not from `ESCALATED`, `RESOLVED` or `CLOSED`.
- **Section 5, the arrows the drawing leaves implicit (D-3).** A case that waited resumes work (`WAITING_* -> IN_PROGRESS`); work finished without waiting on anyone, or the escalated work done, is resolved (`ASSIGNED`, `IN_PROGRESS`, `ESCALATED -> RESOLVED`). No arrow leaves `CLOSED`, none leaves `RESOLVED` but the close, and no arrow de-escalates; reopening is FIX-OPS-004's.

```text
OpsCase:
OPEN/ASSIGNED/IN_PROGRESS/WAITING_EXTERNAL/WAITING_CUSTOMER -> ESCALATED
WAITING_EXTERNAL/WAITING_CUSTOMER -> IN_PROGRESS
ASSIGNED/IN_PROGRESS/ESCALATED -> RESOLVED
```

- **Section 5, a case is taken before it is worked (D-4).** Starting work, waiting, resuming and resolving need the case to have a current assignment (every drawn path to `RESOLVED` runs through `ASSIGNED`): an escalated case nobody took is not resolved (`OPERATIONS_CASE_NOT_TAKEN`). Resolving and closing keep the current assignment as the record of who held the case last (D-5); it grants nothing (invariant 5).
- **Section 5, the ManualAction machine as drawn (D-6, D-9, D-10).** No arrow is added. `REJECTED` is reached only from `EXECUTING`: the owning domain refused the operation and committed nothing; `FAILED` is the owning domain's definite failure with nothing committed. Neither makes any further call. An answer that is not exactly known leaves the action `EXECUTING` for reconciliation (section 17), never `SUCCEEDED`. A person declining a proposal has no arrow yet (G-OPS-003-2): a proposal nobody authorizes stays `PROPOSED`.
- **Section 6, invariant 2 (OD-W8-17 A).** Each manual-action kind declares exactly one owning-domain operation, one record type of that domain and one duty; no kind is declared until FIX-OPS-002 Part 2 adds them with their ports.
- **Section 7, AuthorizeManualAction (OD-W8-04 B).** A person other than the proposer authorizes policy version approval and staff role changes; account closure and an eligibility override are one person with a recorded reason and a recent sign-in; every other kind is one person with a recorded reason. Money: the amount above which a second person authorizes is not named; until it is, no money kind is authorized through a manual action (money actions follow OD-W6-08 unchanged) and no second-person rule for money is applied.
- **Sections 5 and 7, a manual action and its case (D-14).** A manual action serving a case is proposed, authorized and executed only while the case is not `RESOLVED` or `CLOSED`; the answer of an action already executing is always recorded.

# Amendment 2026-11-30: FIX-OPS-004 Part A1 (case events and the case intake)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning), OD-W8-14 option A, OD-W8-15 option A (lead-adopted) and OD-W8-05 option B. The text above is unchanged and reads together with this note. It records the plan `docs/implementation/FIX-OPS-004-plan.md` (decisions D-2 to D-11); it adds one record (the signal a case received, a child of `OpsCase`) and no state, arrow or command.

- **Published events (section 9; no event is added).** `OPS_CASE_CREATED`, `OPS_CASE_ASSIGNED`, `OPS_CASE_ESCALATED`, `OPS_CASE_RESOLVED` and `OPS_CASE_CLOSED` v1 are registered and written through the outbox in the transaction of their state change (by the case commands; `OPS_CASE_CREATED` also by the case intake). Identifiers, closed codes, the state and the case version only. `MANUAL_ACTION_PROPOSED`, `MANUAL_ACTION_EXECUTED`, `MANUAL_ACTION_FAILED` and `SLA_AT_RISK` stay pending (G-OPS-004-2).
- **Consumed events (section 10; OD-W8-14 A).** The case intake consumes `MANUAL_DISPATCH_REQUIRED` (a `DISPATCH` case about the service request), `CREDENTIAL_REJECTED` and `CREDENTIAL_EXPIRED` (a `CREDENTIAL` case about the technician, or the contractor when the credential names no technician), `NOTIFICATION_FAILED` when it is escalated (a `NOTIFICATION_FAILURE` case about the notification) and `SAFETY_ESCALATED` (a `SAFETY` case about the diagnostic case). `HUMAN_REVIEW_REQUESTED` opens no case: the AI review queue stays Diagnosis's (OD-W8-15 A; G-OPS-004-4). `TECHNICIAN_SUSPENDED` is not consumed until the open work it leaves is published by its owner (G-OPS-004-3). `PAYMENT_CAPTURE_FAILED`, `PAYOUT_FAILED` and `CLAIM_OPENED` are Part B.
- **One case per subject and kind; linking (G-OPS-004-1).** A case is working in every state but `RESOLVED` and `CLOSED`. At most one working case of a kind exists about a subject (a partial unique key). A signal links to that case (recorded on it, no move); when none is working a new case opens `OPEN` in the kind's queue. No case is reopened. The decision reads the cases as they are when the signal is handled, never the signal's `occurred_at`: a signal older than a case's resolution, delivered after it, opens a new case, and a redelivered signal already recorded is skipped. `CreateOpsCase` refuses a second working case and allows a new one once the earlier case is `RESOLVED` or `CLOSED`; this replaces "while the first is not `CLOSED`" of the FIX-OPS-002 note above.
- **Jobs (section 16).** `QueueRouting` is the routing step of case creation (kind to its queue; never a person). `SLAMonitor` and `StaleCaseReminder` find no SLA target and compute and publish nothing (OD-W8-05 B); they are not scheduled yet. `TimelineProjection` and `GetUnifiedTimeline` are FIX-OPS-004 Part A2 (G-OPS-004-5).

# Amendment 2026-12-01: FIX-OPS-002 Part 2 (manual actions and their ports)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning), OD-W8-17 option A and OD-W8-24 option A (lead-adopted). The text above is unchanged and reads together with this note. It records the plan `docs/implementation/FIX-OPS-002-plan.md` (Part 2, decisions D-19 to D-28) and the ADR-0011 amendment of 2026-12-01; it adds no entity, state, arrow, table or event.

- **The declared kinds (invariant 2; D-21).** Three kinds, each one existing owning-domain staff command that takes nothing but the record, the person and the reason: the dispatch takeover (Marketplace Fulfillment, a service request), the rejection-path confirm and the staff close of a work order stranded after its assignment ended (Service Execution, a work order); each is one person with a recorded reason. The kinds that need more input (the dispatch assign, the credential decisions, the eligibility override) wait for a recorded-input column (G-OPS-002-4); the stranded-review hand-over waits for Diagnosis's command.
- **Proposing on a case (D-20).** Every manual action proposed through the routes serves a working case; the proposal compares and moves the case's version in its own transaction, so it never lands on a case that moved.
- **Executing (D-23, D-24; section 17).** The execute saves the action `EXECUTING` with its operation id before the owning command is called; the call runs after that commit, outside any Operations transaction, and its answer is recorded in a transaction of its own: an exact success is `SUCCEEDED`, the owning domain's refusal is `REJECTED` with its code, and anything else leaves the action `EXECUTING` for a person.
- **Authority (invariant 5; D-25, D-26, D-28).** Three platform keys (propose, authorize, execute), held by `platform_admin` only until the `ops_agent` question is answered (G-OPS-002-5). Executing also needs the kind's owning permission, and a sign-in within 15 minutes (a staff power action).

# Amendment 2026-12-01: FIX-OPS-004 Part A2 (the unified timeline)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning) and OD-W8-18 option C as A (lead-adopted). The text above is unchanged and reads together with this note. It records the plan `docs/implementation/FIX-OPS-004-plan.md` (Part A2, decisions D-14 to D-19); it adds one projection table and one query route, and no entity, state, arrow, command or event.

- **Consumed events (section 10).** Besides the signals, `TimelineProjection` consumes every registered event version of another domain whose payload names a case subject (a service request, work order, technician, contractor, notification, diagnostic case, complaint or claim), as a read projection: it records the event id, type, version, producing domain, `occurred_at` and the subject by reference, and nothing else. It opens, links or moves no case and acts for nobody (no system actor, no audit row). The list is the manifest's and is held equal to the event registry by a contract test.
- **Queries (section 8; invariant 4).** `GetUnifiedTimeline` answers one page of the case subject's entries, oldest first, under `ops-case.read`. It is a projection, rebuilt from the outbox if lost, and never authority: it decides nothing and enables no action. Detail stays with the owning domain (OD-W8-06).
- **Jobs (section 16).** `TimelineProjection` is the consumers above; no timer is scheduled. `SLAMonitor` and `StaleCaseReminder` stay unscheduled until an SLA target can exist (FD-15; OD-W8-05 B).

# Amendment 2026-12-01: FIX-OPSW-003 (SearchOperationalEntities)

Recorded under founder round 23, OD-W8-06 option A and OD-W8-19 option A (lead-adopted). The text above is unchanged and reads together with this note, which records the plan `docs/implementation/FIX-OPSW-003-plan.md` (decisions D-1 to D-6). It adds one query, one route, one error code and one audit action; no entity, state, event or table.

- **Section 8 (`SearchOperationalEntities`, the search key).** One search by a key the server decides: a uuid is an identifier, an exact `local@domain` address an email; any other text is refused `OPERATIONS_SEARCH_KEY_REFUSED` (`details.key` `unsupported`), and an email from a caller without Customer & Identity's `user.find-by-email` the same code (`email_not_permitted`). Staff route `POST /api/v1/manage/ops/search` (`ops-case.read`), the text in the body only.
- **The SearchService port (OD-W8-19 A).** Operations declares the port; the API composes it per request from each owning domain's own staff read by identifier (an Operations case, a Customer & Identity user, a Service Execution work order, a Commerce payment), each asked only when the caller holds that read's key, and the email lookup from Customer & Identity. No search engine and no Operations table: search is derived and never authoritative (Constitution section 25).
- **The answer.** Kind, identifier and status, and a work order's service request; never a name, an address, an amount or the text.
- **Audit.** `operations.search.performed` per accepted search: the key kind and the hits per kind, never the text. A refused key writes nothing. Customer & Identity audits its own reads.
- **Not searched (G-OPSW-003-1, G-OPSW-003-2).** Exact address, service requests and properties.

# Amendment 2026-12-02: FIX-OPS-006 (manual actions with recorded input)

Recorded under the owner's standing rule (gap G-OPS-002-4, option A; `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-ops-002-4-manual-action-input.md`). The text above is unchanged and reads together with this note. It records the plan `docs/implementation/FIX-OPS-006-plan.md`.

- **The recorded input (invariant 3; D-1, D-2).** A manual action records what its owning command is sent beyond the record, the person and the reason: a closed object per kind, of identifiers and record versions only. It is checked against the kind's declaration at the proposal (any other shape is refused and nothing is written) and can never change afterwards. The authorizer sees it, the audit row of the proposal holds it, and the executor sends exactly it.
- **Three more kinds (invariant 2; D-3, D-4).** The dispatch assign (Marketplace Fulfillment, a service request; the technician is recorded), and the credential verify and reject (Marketplace Supply, a credential; the credential's version the proposer read is recorded). Each is one person with a recorded reason. A credential that changed after the proposal is Supply's version conflict: the action ends `REJECTED` and nothing is read again.
- **Reasons (G-OPS-006-3).** A reject's reason is checked at the proposal against Supply's rejection list; an assign's against Fulfillment's dispatch escalation list (provisional).
- **Not built (G-OPS-006-1).** No kind re-sends a notice: OD-W7-19 A stands, and a notification-failure case is resolved by a person without a manual action.

# Amendment 2026-12-02: FIX-OPS-004 Part B (the Commerce and claims signals)

Recorded under founder round 23, OD-W8-01 option A (correction W8-C14: the specification amendments land as dated notes with wording closed at planning), OD-W8-14 option A and OD-W8-15 option A (lead-adopted). The text above is unchanged and reads together with this note, which records the plan `docs/implementation/FIX-OPS-004-plan.md` section 11 (decisions D-21 to D-25). It adds one case kind and its queue (an expand migration), three consumers and their system actors; no route, permission, event or job.

- **Section 3, queues (OD-W8-15 A).** The `PAYMENT` queue joins the six, for the `PAYMENT` case kind, whose subject is a Commerce payment or payout by reference (never an amount, a payee or a state).
- **Consumed events (section 10; OD-W8-14 A).** The case intake also consumes `PAYMENT_CAPTURE_FAILED` (a `PAYMENT` case about the payment), `PAYOUT_FAILED` (a `PAYMENT` case about the payout) and `CLAIM_OPENED` (a `COMPLAINT_CLAIM` case about the claim), with the linking rule of Part A1. A case moves no money and decides nothing of a claim; the Commerce and Trust & Risk commands stay the only way to act (FIX-OPSW-008, FIX-OPSW-009).
- **The timeline (Part A2).** A payment and a payout are case subjects, so the Commerce events that name them (`payment_id`, `payout_id`) are projected for them, identifiers only.

# Amendment 2026-12-02: FIX-OPS-004 Part C (the manual-action events)

Recorded under the owner's standing rule. The text above is unchanged and reads together with this note, which records `docs/implementation/FIX-OPS-004-plan.md` section 11.7 (D-26 to D-28).

- **Published events (section 9).** `MANUAL_ACTION_PROPOSED`, `MANUAL_ACTION_EXECUTED` and `MANUAL_ACTION_FAILED` v1 are registered and written through the outbox in the transaction of their state change: the proposal, and the recorded finish of the owning-domain call (`SUCCEEDED` is executed; `FAILED` and `REJECTED` are failed, the state named). Authorizing and claiming the execution publish nothing. Identifiers, closed codes, the state and the versions only; never the recorded input. `SLA_AT_RISK` stays pending while no SLA target exists (OD-W8-05).

# Amendment 2026-12-02: FIX-GROW-006 (a failed campaign run opens a case)

Recorded under the owner's standing rule (gap G-VS-011-3, option A; OD-W9-24 A, OD-W8-14 A, OD-W8-15 A). The text above is unchanged and reads together with this note, which records `docs/implementation/FIX-GROW-006-plan.md` (decisions D-4 to D-8). It adds one case kind and its queue (an expand migration), one consumer and its system actor; no route, permission, event or job.

- **Section 3, queues (OD-W8-15 A).** The `CAMPAIGN` queue joins the seven, for the `CAMPAIGN` case kind, whose subject is a Growth campaign run by reference (never a recipient, an audience or a failure code).
- **Consumed events (section 10; OD-W8-14 A).** The case intake also consumes `CAMPAIGN_RUN_FAILED` (a `CAMPAIGN` case about the run), with the linking rule of Part A1. A case changes nothing in Growth; the paused campaign stays paused.
- **The timeline (Part A2).** A campaign run has no timeline source: Growth's other events that name a run include one per recipient and are not projected. The case shows its own history.

# Amendment 2026-12-24: G-COM-004-9 (the timeline reads version 2 of a Commerce event)

Recorded with the plan `docs/implementation/G-COM-004-9-plan.md` (D-5, D-6). The text above is unchanged and reads together with this note.

- `TimelineProjection` reads `RECONCILIATION_EXCEPTION_CREATED` versions 1 and 2. Version 2 may name no payment. Such an event names no case subject, so the projection finishes it and writes no entry. Staff find that item in Commerce's own list, not on a case.

# Amendment 2026-12-24: G-OPS-004-7 (two Diagnosis events reach the timeline)

Recorded with `docs/implementation/G-OPS-004-7-plan.md`. The text above is unchanged and reads together with this note.

- `TimelineProjection` receives `DIAGNOSTIC_CASE_SUBMITTED` and `MEDIA_UPLOADED`. Both were registered before, but were sent to the AI worker's queue alone. They now go to both workers.

# Amendment 2026-12-26: G-OPS-004-8 (a complaint opens a case)

Recorded with `docs/implementation/G-OPS-004-8-plan.md` (OD-W8-15 A). The text above is unchanged and reads together with this note. It adds one consumer and its system actor; no queue, route, permission, event, job or migration.

- **Consumed events (section 10).** The case intake also consumes `COMPLAINT_OPENED`: a `COMPLAINT_CLAIM` case about the complaint, with the linking rule of Part A1. The case decides nothing of the complaint and sends no message.
- **Incidents.** Superseded the same day by the next amendment. Earlier text: `INCIDENT_OPENED` opens no case.

# Amendment 2026-12-26: G-OPS-004-9 (an incident opens a case)

Recorded with `docs/implementation/G-OPS-004-9-plan.md` and the owner's answer of 2026-12-26. The text above is unchanged and reads together with this note. It adds one consumer, its system actor and one subject type; no queue, route, permission, event, job or migration.

- **Consumed events (section 10).** The case intake also consumes `INCIDENT_OPENED`: a `SAFETY` case about the incident, with the linking rule of Part A1. The case holds the incident's id, never its reason code or its job, and sets no severity.
- **Subject types.** A `SAFETY` case may also be about an `INCIDENT`. Its timeline shows the incident's own event and a claim that names the incident.
- **Not included.** Nobody is paged (G-OPS-004-10).

# Amendment 2026-12-26: G-OPS-004-10 (an open incident case comes first)

Recorded with `docs/implementation/G-OPS-004-10-plan.md` and the owner's answer of 2026-12-26. The text above is unchanged and reads together with this note. It adds no severity, stored priority, route, permission, event, job or migration.

- **Section 8, ListOpsQueues.** A queue's page lists the cases about an incident that are neither resolved nor closed before all others, whichever order was asked: first those nobody has taken, then the taken ones, the oldest first in each group. Each queue also answers how many of those cases nobody has taken, and when the newest of them was opened.

# Amendment 2026-12-28: G-FUL-002-1 step 3 (work that stopped unfinished opens a case)

Recorded with `docs/implementation/G-FUL-002-1-step-3-plan.md`. The text above is unchanged and reads together with this note. It adds two consumers and their system actors; no queue, route, permission, event, job, subject type or migration.

- **Consumed events (section 10).** The case intake also consumes `WORK_STOPPED_UNFINISHED` (Service Execution): a `SERVICE_RECOVERY` case about the work order, with the linking rule of Part A1. The event is also on the timeline. So does `WORK_COMPLETED_IN_ENDED_VISIT`: the work is finished, and the person sends nobody else.
- **What the person does.** They look at the job and at its payment. The case decides nothing of either, frees no hold and charges nothing.
- **Not included.** Nobody is paged (G-OPS-004-10).

# Amendment 2026-12-28: G-FUL-002-1, Q7a (a request closed before its work is on the timeline)

Recorded with `docs/implementation/G-FUL-002-1-close-before-work-plan.md`. The text above is unchanged and reads together with this note.

- **Consumed events (section 10).** The timeline also takes `REQUEST_CLOSED_BEFORE_WORK` (Marketplace Fulfillment). It opens no case.

# Amendment 2026-12-30: G-ID-009-4, part 2 (a question to the homeowner is on the timeline)

Recorded with `docs/implementation/G-ID-009-4-ask-the-customer-plan.md`. The text above is unchanged and reads together with this note.

- **Consumed events (section 10).** The timeline also takes `HOMEOWNER_QUESTION_ASKED` (Marketplace Fulfillment). It opens no case.
