# FIXORA
# Domain 8: Trust & Risk
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own versioned policy, risk findings, incidents, complaints, claims, eligibility blocks, fraud signals, compliance decisions and manual overrides.

**Owning PostgreSQL schema:** `risk`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `risk` tables directly.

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
| `PolicyDefinition` | `risk` | Authoritative domain entity |
| `PolicyVersion` | `risk` | Authoritative domain entity |
| `PolicyScope` | `risk` | Authoritative domain entity |
| `PolicyCondition` | `risk` | Authoritative domain entity |
| `PolicyDecision` | `risk` | Authoritative domain entity |
| `RiskFinding` | `risk` | Authoritative domain entity |
| `Incident` | `risk` | Authoritative domain entity |
| `Complaint` | `risk` | Authoritative domain entity |
| `Claim` | `risk` | Authoritative domain entity |
| `EligibilityBlock` | `risk` | Authoritative domain entity |
| `FraudSignal` | `risk` | Authoritative domain entity |
| `ManualOverride` | `risk` | Authoritative domain entity |
| `ComplianceDecision` | `risk` | Authoritative domain entity |
| `RetentionHold` | `risk` | Authoritative domain entity (amendment below) |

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
PolicyVersion:
DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED

Complaint:
OPEN -> TRIAGED -> INVESTIGATING -> RESOLUTION_PENDING -> RESOLVED -> CLOSED

Claim:
OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED

EligibilityBlock:
ACTIVE -> CLEARED / EXPIRED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Policies are versioned; historical decisions retain the exact policy version.
2. Policy hierarchy resolves Global -> Country/Jurisdiction -> Market -> Service Region -> Trade/Category.
3. Safety-critical uncertainty fails closed.
4. Manual override requires actor, authorization, reason, before/after, related policy and audit.
5. Risk/claim evidence is preserved according to retention/legal policy.
6. Fraud signals do not automatically become adverse action unless governed policy allows it.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreatePolicyVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ValidatePolicyVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ApprovePolicyVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; the approver is not the creator, except the Development self-approval of ADR-0010 PE-19 |
| `ActivatePolicyVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RetirePolicyVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `EvaluatePolicy` | Mutation | Synchronous command of ADR-0011 S3: commits its decision record in its own transaction before the caller writes; idempotent within one attempt by the caller's operation id |
| `RecordRiskFinding` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `OpenIncident` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `OpenComplaint` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `TriageComplaint` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `OpenClaim` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordClaimEvidence` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `DecideClaim` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateEligibilityBlock` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ClearEligibilityBlock` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateManualOverride` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `PlaceRetentionHold` | Mutation | Idempotent when externally retryable; a person with a reason; no automatic hold (FD-14 F-6) |
| `ReleaseRetentionHold` | Mutation | Idempotent when externally retryable; a person with a reason; `RELEASED` is terminal |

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

Authentication, authorization and the idempotency key run in the API pipeline before the handler (ADR-0011 S5); the handler starts at 'load aggregate'.

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetEffectivePolicy` | Query | Authorized projection/aggregate read |
| `GetPolicyDecision` | Query | Authorized projection/aggregate read |
| `GetPolicyVersion` | Query | Authorized projection/aggregate read of one version by identifier: state, stored scope path, window and values with placeholders; never a parameter value outside the version's own |
| `ListPolicies` | Query | Authorized projection/aggregate read |
| `ListPolicyVersions` | Query | Authorized projection/aggregate read |
| `GetEligibilityBlocks` | Query | Authorized projection/aggregate read |
| `GetComplaint` | Query | Authorized projection/aggregate read |
| `GetClaim` | Query | Authorized projection/aggregate read |
| `ListRiskQueue` | Query | Authorized projection/aggregate read |
| `GetOverrideHistory` | Query | Authorized projection/aggregate read |
| `GetRetentionHolds` | Query | Answers whether a subject is held; called by other domains through the public facade (ADR-0011); a failure is treated as held |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `POLICY_VERSION_ACTIVATED` | v1 | Published after authoritative state change where applicable |
| `POLICY_VERSION_RETIRED` | v1 | Published after authoritative state change where applicable |
| `RISK_FINDING_CREATED` | v1 | Published after authoritative state change where applicable |
| `INCIDENT_OPENED` | v1 | Published after authoritative state change where applicable |
| `COMPLAINT_OPENED` | v1 | Published after authoritative state change where applicable |
| `COMPLAINT_RESOLVED` | v1 | Published after authoritative state change where applicable |
| `CLAIM_OPENED` | v1 | Published after authoritative state change where applicable |
| `CLAIM_DECIDED` | v1 | Published after authoritative state change where applicable |
| `CLAIM_CLOSED` | v1 | Published after authoritative state change where applicable |
| `ELIGIBILITY_BLOCK_CREATED` | v1 | Published after authoritative state change where applicable |
| `ELIGIBILITY_BLOCK_CLEARED` | v1 | Published after authoritative state change where applicable |
| `ENTITY_SUSPENDED` | v1 | Published after authoritative state change where applicable |
| `MANUAL_OVERRIDE_RECORDED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `SAFETY_ESCALATED`
- `WORK_COMPLETED`
- `PAYMENT_CAPTURED`
- `CREDENTIAL_EXPIRED`
- `REVIEW_SUBMITTED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- In Wave 1, Trust & Risk declares no port and calls no other domain (ADR-0011 S4).
- Facts from other domains arrive in the caller's context snapshot or as command input from the route; the policy engine consumes snapshots, not repositories.
- Authorization of the actor and permissions runs in the API pipeline (ADR-0011 S5).
- Operations for human cases, from the wave that adds the Operations domain (linking a configuration fault to an `OpsCase`, ADR-0010 PE-5), through a port declared then within ADR-0011 S4.
- Other domains call `EvaluatePolicy` and `GetRetentionHolds` through the public facade, which never joins the caller's transaction (ADR-0011 T2).

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `risk`.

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

- `PolicyEffectiveDateActivation`
- `EligibilityBlockExpiration`
- `ClaimSLAMonitor`
- `RiskSignalEvaluation`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Safety, eligibility and high-risk decisions fail closed. Ambiguity routes to human review.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Highly sensitive complaint, claim, fraud and credential-related information is least-privilege and audited.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=trust-risk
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

Operations may invoke approved commands but MUST NOT directly edit `risk` tables.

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

May remain shared/core until risk team ownership or compliance isolation justifies separation.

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

# Amendment: `RetentionHold`

**Approved by the founder by merging this amendment's pull request**, under open decision OD-RISK-001-01 (FIX-RISK-001 plan, decision D9, pull request #156). It applies FD-14 statement 5 and follow-up F-6 ("a legal or claim hold overrides the deletion") and ADR-0011 ("Account deletion": every domain holding a person's data asks whether a hold applies before deleting). This amendment adds one row to section 3; the rest of the text above is unchanged and reads together with it.

- **Section 3, Owned entities.** `RetentionHold`, schema `risk`, an authoritative domain entity: a legal or claim hold placed on another domain's aggregate, named by a plain subject reference (type and identifier, no cross-schema foreign key). It is `ACTIVE` until released, records who placed and who released it with a short reason, and has no expiry or default duration. While an `ACTIVE` hold names a subject, retention expiry and deletion of that subject's data stop.
- **Not decided here.** When a hold must be placed, who may place or release one, and any automatic hold stay open under FD-14 F-6 and the counsel brief (question 4). Until then holds are placed and released manually.
- **Requirements.** FIX-RISK-001 creates the table and repository, FIX-RISK-002 the commands and the hold query that other domains call (ADR-0011), FIX-RISK-003 the state rules and FIX-RISK-005 the operations route.

# Amendment: policy version abandonment and the retention hold lifecycle

**Approved by the founder by merging this amendment's pull request**, under open decision OD-RISK-003-01 (FIX-RISK-003 plan, decision D17, pull request #162). It writes into section 5 what accepted ADR-0010 (PE-12) and the `RetentionHold` amendment above already establish. It adds to section 5; the rest of the text above is unchanged and reads together with it.

- **Section 5, PolicyVersion (ADR-0010 PE-12).** Beside `DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED`, a version that has never been `ACTIVE` may be abandoned: `DRAFT`, `VALIDATED` or `APPROVED -> RETIRED`. `RETIRED` is terminal. A version's content is fixed once it leaves `DRAFT` (PE-13); a rollback creates a new version with an earlier version's values.
- **Section 5, RetentionHold (FD-14 F-6).** `ACTIVE -> RELEASED`. `RELEASED` is terminal, and the release record (who released the hold, when and why) never changes. A hold has no expiry and no default duration.
- **Not decided here.** When a hold must be placed and who may place or release one (FD-14 F-6, counsel brief question 4); every policy value.
- **Requirements.** FIX-RISK-003 implements the transitions and their guards; FIX-RISK-002 the commands and FIX-RISK-005 the operations route.

# Amendment: application layer (FIX-RISK-002)

**Approved by the founder by merging this amendment's pull request**, under open decision OD-RISK-002-01 (FIX-RISK-002 plan). It applies ADR-0010 PE-12, PE-17 and PE-22, ADR-0011 S3 to S5 and T2, and FD-14 follow-up F-6. It edits sections 7, 8 and 11 in place; the rest of the text above is unchanged and reads together with it.

- **Section 7, Command contract.** Section 7 gains `ApprovePolicyVersion`, `PlaceRetentionHold` and `ReleaseRetentionHold` and restates `EvaluatePolicy`.
- **Section 8, Query contract.** Section 8 gains `ListPolicies`, `ListPolicyVersions` and `GetRetentionHolds`.
- **Section 11, Synchronous dependencies.** Section 11 records that Trust & Risk has no port in Wave 1 and when the Operations dependency arrives.
- **Not decided here.** When a hold applies and who may place or release one stay open under FD-14 F-6.

# Amendment: policy effective-date job (FIX-RISK-004)

**Approved by the founder by merging this amendment's pull request**, under open decision OD-RISK-004-01 (FIX-RISK-004 plan, section 2.1, pull request #174; drafted 2026-11-02). It applies ADR-0010 PE-16 and ADR-0012 (system-actor registry). It adds to section 16; the rest of the text above is unchanged and reads together with it.

- **Section 16, `PolicyEffectiveDateActivation`.** Housekeeping: it retires `ACTIVE` versions whose `effective_to` has passed through `RetirePolicyVersion`, as the system actor `trust-risk.policy-effective-date-activation` (kind `job`) with the fixed reason code `EFFECTIVE_WINDOW_CLOSED`, one version per transaction with its audit record and `POLICY_VERSION_RETIRED`. Correctness never depends on it: resolution uses the state and window (ADR-0010 PE-4), so a version stops applying when its window closes whether or not the job has run. A run is idempotent; a failure on one version rolls back that version only and the next run retries it.
- **Not decided here.** Every policy value; the retention of versions and decisions (OD-0010-2).

# Amendment: authoring routes (FIX-RISK-005)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under open decision OD-RISK-005-01 (FIX-RISK-005 plan, section 1.8, pull request #183). It applies ADR-0010 PE-18 to PE-21 and ADR-0011 S4 and S5. It adds one row to section 8; the rest of the text above is unchanged and reads together with it.

- **Section 8, Query contract.** Section 8 gains `GetPolicyVersion`, the read behind the authoring route `GET /api/v1/manage/policy-versions/{id}`. The authoring routes read the scope's geography path from Home Intelligence's public query and the approver's sole-holder fact from Customer & Identity's facade in the API layer and pass both as command input; Trust & Risk declares no port. API & Contract Specification section 18 lists the authoring routes.
- **Not decided here.** Who may place or release a retention hold stays open under FD-14 F-6; every policy value.
- **Requirements.** FIX-RISK-005 implements the query and the authoring routes.

# Amendment 2026-11-05: risk findings (FIX-RISK-006)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-006 (plan decisions D-1 to D-10, pull request #217). It applies ADR-0010, ADR-0011 (T3, E1, S4, S5) and ADR-0012 (R4, R11, R12). It restates two operations already named in sections 7 and 8, adds no command or query, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** RiskFinding (risk.risk_findings): a plain subject reference (for a Diagnosis safety escalation the case id, no cross-schema foreign key), a closed kind (SAFETY_ESCALATION), a severity token, the policy version that classified it when one did, the source event and cause, a closed status (OPEN, ACKNOWLEDGED, CLOSED), the recording actor and a version. It holds no case content and references, never copies, media or transcript. Rows are never deleted and their content never changes. Retention is open (OD-RISK-006-01).
- **Section 7, Command contract.** RecordRiskFinding stores one OPEN finding with its audit row and RISK_FINDING_CREATED in the caller's transaction. It is idempotent by operation id and by kind, subject and cause. The actor is an authorised user or the registered system actor trust-risk.safety-escalated. Severity is unclassified until the founder decides the scale (OD-W2-04). There is no create route for customers.
- **Section 8, Query contract.** ListRiskQueue returns the findings still waiting for a person (OPEN and ACKNOWLEDGED), oldest first and bounded, to a holder of risk.finding.read (platform_admin); the read is audited with a count.
- **Section 10, Consumed events.** SAFETY_ESCALATED is consumed by trust-risk.safety-escalated under consumeOnce: one finding per event, reading the payload through its registered schema and calling no other domain (ADR-0011 S4). A second event for the same case and analysis records nothing.
- **Not decided here.** The severity scale and the hazard categories (OD-W2-04); the retention of findings (OD-RISK-006-01); the finding state machine and who may close a finding (proposed amendment A-4); a reviewer route that records a finding by hand (A-5).
- **Requirements.** FIX-RISK-006 implements the table, the command, the query, the consumer and the read route.

# Amendment 2026-11-08: eligibility blocks (FIX-RISK-010)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-010 (plan decisions D-1 to D-16). It applies Constitution section 12 (a block outranks any ranking), ADR-0010, ADR-0011 (T2, T3, E1, S4, S5, S6) and ADR-0012 (R4, R11, R17). It restates two operations already named in section 7, one already named in section 8 and the two events of section 9, adds one query, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** EligibilityBlock (risk.eligibility_blocks): a plain subject reference (a technician or a contractor of Marketplace Supply, no cross-schema foreign key), a closed reason code (CREDENTIAL_EXPIRED, INSURANCE_EXPIRED, MANUAL_STAFF_BLOCK), the source event and cause (for a credential expiry the credential id) when a consumer made it, a closed status (ACTIVE, CLEARED, EXPIRED), the creating actor and, once cleared, the clearing actor, a closed clear reason code (CREDENTIAL_RENEWED, ISSUED_IN_ERROR, MANUAL_STAFF_CLEAR) and the instant. It holds no free text, no credential code and no licence data. Rows are never deleted and their content never changes; the only change is ACTIVE to CLEARED. It carries no expiry or duration.
- **Section 7, Command contract.** CreateEligibilityBlock stores one ACTIVE block with its audit row and ELIGIBILITY_BLOCK_CREATED in the caller's transaction. It is idempotent by operation id and, while a block is ACTIVE, by subject, reason code and cause. A person may use only MANUAL_STAFF_BLOCK; the registered system actor trust-risk.credential-expired may use only the two credential reason codes; any other pairing is RISK_ACTOR_NOT_PERMITTED.
- **Section 7, Command contract.** ClearEligibilityBlock moves an ACTIVE block to CLEARED under a row lock with a closed reason code, writes the audit row (before and after, and the reason code) and appends ELIGIBILITY_BLOCK_CLEARED. It is idempotent by clear operation id; any other clear of a block that is not ACTIVE is ELIGIBILITY_BLOCK_TRANSITION_INVALID. A person only: no system actor clears a block, so nothing automatic lifts a hard block. The governed override of a credential block (recent sign-in, separation of duties) is FIX-RISK-012.
- **Section 8, Query contract.** GetEligibilityBlocks returns the ACTIVE and CLEARED blocks of one subject, newest first and bounded, to a holder of risk.eligibility-block.read (platform_admin), without any cause or operation identifier; the read is audited with a count.
- **Section 8, Query contract.** `GetEligibilityBlockState` is the one read other domains use: given one to four subject references it answers CLEAR, BLOCKED or UNKNOWN, in a transaction of its own that never joins the caller's (ADR-0011 T2). BLOCKED when any ACTIVE block names a subject; CLEAR only when the read succeeded and found none; UNKNOWN for every other case (an invalid subject list, a failing database, a timeout), and it never throws. The answer is a gate input, not a score: only the literal CLEAR passes, so a block outranks any ranking and an unreadable state refuses (Constitution section 12; section 17). Marketplace Supply reads it through an adapter composed in the deployables; Supply reads no risk table.
- **Section 9, Published events.** ELIGIBILITY_BLOCK_CREATED and ELIGIBILITY_BLOCK_CLEARED are registered at version 1 with the block and subject identifiers, the closed reason codes, the credential id and source event id (created) or the clear reason code and instant (cleared), and the classification INTERNAL: no property is caller-typed.
- **Section 10, Consumed events.** CREDENTIAL_EXPIRED is consumed by trust-risk.credential-expired under consumeOnce: one block per event, on the technician (or, for company-held credentials and insurance, the contractor), reading only the credential id, the two holder ids and the kind through the registered schema and calling no other domain (ADR-0011 S4). A second event for a credential whose block is still ACTIVE records nothing.
- **Not decided here.** An automatic expiry or duration of a block (EXPIRED has no writer and the EligibilityBlockExpiration job is not built until the founder sets a value); automatic clearing after a renewal (a person clears, FIX-RISK-012 governs the override); revocation as a block (OD-SUP-003-01 option A is adopted, so it is not modelled); the staff routes (the Operations surface and the interim audited script of OD-W3-11).
- **Requirements.** FIX-RISK-010 implements the table, the two commands, the two queries, the consumer and the two events.

# Amendment 2026-11-09: compliance decisions (FIX-RISK-013)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-013 (plan decisions D-1 to D-13). It applies ADR-0010 (PE-3 to PE-6 resolution, PE-13 fixed content, PE-17 and PE-25 code definitions, PE-22 a failed evaluation yields no outcome, PE-23 no caching), ADR-0011 (T2, S6) and ADR-0012 (R4). It adds one query and one declared policy, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** ComplianceDecision is a PolicyDecision (risk.policy_decisions) of the policy trust-risk.technician-compliance: the policy name, the version (v followed by the number), the subject (a technician), the inputs, the outcome, the closed reason codes (REQUIREMENT_SET_PUBLISHED, REQUIREMENT_SET_EMPTY, REQUIREMENT_SET_INVALID), the instant, the actor and the request identifiers. There is no separate table. A deny is also audited (policy-decision.record). A failed evaluation records nothing (ADR-0010 PE-22).
- **Section 14, Policy integration.** The technician compliance policy is declared in code (domains/trust-risk/src/policies) with two list parameters, the required credential codes and the required skill identifiers, both supplied by a policy version. The logic only refuses an empty credential list and an entry outside Supply's grammar (an upper-case code token, a lower-case uuid skill id). The definition holds no credential code, trade, insurance type or limit: the values are OD-W3-02 (credentials, the founder with counsel) and OD-W3-03 (insurance, the broker). A required insurance type is one more credential code; a minimum coverage amount has no field yet.
- **Section 8, Query contract.** `GetComplianceRequirements` is the one read Marketplace Supply uses to receive a requirement set as data. For a technician it evaluates the policy at the global scope as the registered system actor trust-risk.compliance-requirements, which records the decision, and then reads the values of the exact decided version. The answer is a requirement set with the policy name and version, or no requirement set with a closed reason (NO_ACTIVE_POLICY, POLICY_UNRESOLVED, EMPTY_REQUIREMENT_SET, DECISION_NOT_ALLOW, VALUES_INVALID, INVALID_SUBJECT, POLICY_UNAVAILABLE). It runs in transactions of its own that never join the caller's (ADR-0011 T2), never throws, and answers a set only after an allow decision of an ACTIVE version resolved by ADR-0010 PE-4. With no active policy, a version that still names a governed placeholder, an empty list or any failure there is no requirement set, which Supply treats as not eligible (section 17). Supply reads no risk table: the deployables compose an adapter over this operation.
- **Section 7, Command contract.** EvaluatePolicy admits the system actor trust-risk.compliance-requirements (registry version 13) and no other.
- **Not decided here.** Which credentials each trade requires (OD-W3-02) and which insurance types and minimum limits apply (OD-W3-03): no value exists, so no requirement set exists. Trade- and geography-scoped sets (the read evaluates the global scope until a trade list exists). A minimum coverage amount per insurance type (a new policy definition when the broker answers). The retention of decisions, one per evaluation (OD-0010-2). No event is published: nothing consumes a requirement-set decision.
- **Requirements.** FIX-RISK-013 implements the policy, the read and the adapters; FIX-RISK-012 later governs overrides; the first real version needs the founder's values and the two-person approval of ADR-0010 PE-19.

# Amendment 2026-11-09: manual overrides (FIX-RISK-012)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-012 (plan decisions D-1 to D-15). It applies invariant 4 of section 6, ADR-0011 (S4, S5, S6, P1), ADR-0012 (R11, R12, R17) and ADR-0014 (decision 2, a sign-in within 15 minutes; decision 3, two factors for staff), and carries out OD-SUP-003-02 (adopted by the lead 2026-11-07, which the founder may overrule). It restates one command named in section 7, one query named in section 8 and adds one query; the rest of the text above is unchanged.

- **Section 3, Owned entities.** ManualOverride (risk.manual_overrides): the closed kind (ELIGIBILITY_BLOCK_CLEAR, TECHNICIAN_REINSTATEMENT), a plain subject reference (a technician or a contractor, no cross-schema foreign key) and the contractor concerned, the block it cleared (a clear override only) with its closed clear reason code, the person's reason in free text (RESTRICTED, never in an event, a log line, an error or an answer), closed before and after summaries, the related policy (the declared policy trust-risk.technician-compliance and, when one was in force, its version label), the acting user, the authority (the permission key and the sign-in time the command checked) and the operation identifier. Rows are never changed or deleted; a block has at most one clear override.
- **Section 7, Command contract.** CreateManualOverride records an override of an eligibility outcome in the caller's transaction, for a user only. Before any write it refuses, in order: a sign-in older than 15 minutes, missing or unreadable (the route's pipeline checks it first; the command checks the time the route passed again); a blank or over-long reason; a person acting for the contractor concerned, meaning anyone who belongs to that contractor whatever their role is called, or the technician concerned (OVERRIDE_CONTRACTOR_PERSON_REFUSED); and a scope that cannot be shown, missing, unreadable, incomplete or for another subject (OVERRIDE_SCOPE_UNKNOWN, fail closed). A clear override then clears the ACTIVE block through ClearEligibilityBlock in the same transaction (the block names the override as its clear operation) and writes one audit row risk.manual-override.create with the reason, the before and after, the authority, the kind and the related policy; the clear also writes its own audit row and ELIGIBILITY_BLOCK_CLEARED. It is idempotent by operation identifier, and a replay writes and appends nothing.
- **Section 7, Command contract (clear reasons).** ClearEligibilityBlock now checks the clear reason against the block's reason under the row lock, for every caller: CREDENTIAL_RENEWED clears only a credential block (CREDENTIAL_EXPIRED, INSURANCE_EXPIRED); a manual block (MANUAL_STAFF_BLOCK) is cleared with ISSUED_IN_ERROR or MANUAL_STAFF_CLEAR; a credential block may be cleared with any of the three, and MANUAL_STAFF_CLEAR on one is the judgment override. A pair outside this is ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH and nothing is written.
- **Section 7, Command contract (reinstatement, OD-SUP-003-02).** The kind TECHNICIAN_REINSTATEMENT records the authority for a suspended technician to return to ACTIVE: a person with a recorded reason, after the same eligibility check. The server-side caller passes the technician's status and the eligibility verdict it read from Marketplace Supply; the status must be SUSPENDED (any other state is OVERRIDE_REINSTATEMENT_STATE_INVALID) and the verdict the literal ELIGIBLE (anything else, an unknown answer included, is OVERRIDE_ELIGIBILITY_CHECK_FAILED). An INACTIVE or REJECTED technician starts a new onboarding (OVERRIDE_NEW_ONBOARDING_REQUIRED). The record changes no Supply state: the transition SUSPENDED to ACTIVE, its eligibility gate and its route belong to Marketplace Supply and are not built; until they are, the record authorises nothing and a suspension still ends only in termination.
- **Section 8, Query contract.** GetOverrideHistory returns the overrides of one subject, newest first and bounded, to a holder of risk.manual-override.read (platform_admin), without the reason text; the read is audited with a count. It has no route yet.
- **Section 8, Query contract.** `GetEligibilityBlockSubject` answers whom an eligibility block is about (the subject reference only), for the override route to build the independence scope before the command runs; the permission is the override's, it is not audited and its answer is not shown to the caller.
- **Section 9, Published events.** MANUAL_OVERRIDE_RECORDED is not built: the clear already publishes ELIGIBILITY_BLOCK_CLEARED in the same transaction and nothing consumes an override record. It stays a pending entry of the registry until a consumer needs it.
- **Authorization.** One route, POST /api/v1/manage/eligibility-blocks/{blockId}/override (overrideEligibilityBlock), is a staff power action: two factors, the staff session age and a sign-in within 15 minutes, with the permission risk.manual-override.create (platform_admin only). Both keys of this amendment (risk.manual-override.create and risk.manual-override.read) have rows in the Customer & Identity migration 0037. No route calls the bare ClearEligibilityBlock.
- **Not decided here.** A block duration or automatic expiry (OD-RISK-010-01, unchanged); automatic clearing after a renewal; the review tool for overrides (OD-W3-11); a founder ruling that the override joins or leaves the 15-minute list of ADR-0014 (the requirement builds it there, as decision 2 asks of the requirement that builds a credential override).
- **Requirements.** FIX-RISK-012 implements the table, the command, the two queries, the route and the permissions. The Supply reinstatement row is a hand-off.

# Amendment 2026-11-10: FIX-DIAG-008 (the deletion veto and clearance, ADR-0017)

This amendment transcribes what FIX-DIAG-008 builds in Trust & Risk under ADR-0017 (founder, 2026-11-10), under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It adds no command or route and changes no hold command.

- **Section 3, Owned entities.** `DeletionDecision` (`risk.deletion_decisions`): one row per (intent, generation) of a deleting domain: the intent id as a plain reference, the producing domain, the subject user, the intent's requested-at, the end of its veto window, the policy version that supplied the window, and a decision (`PENDING`, `CLEARED`, `VETOED`, `REOPENED`). Moves are one-way (`PENDING` to `CLEARED` or `VETOED`, `CLEARED` to `VETOED`, `VETOED` to `REOPENED`); rows are never deleted.
- **Section 4, Policy.** `trust-risk.deletion-veto-window` is declared in code (parameter `vetoWindowHours`, an integer of at least one). Its length is a version's value: the founder's initial value is 24 hours (ADR-0017), activated by the owner. With no `ACTIVE` version, a governed placeholder, an ambiguity or an invalid value the window cannot be read, the consumer writes nothing and fails retryably (`RISK_INPUT_SOURCE_UNAVAILABLE`), so no intent clears: fail closed. Trust & Risk reads its own decided values through its own policy source and repositories; the facade read for foreign domains is not used.
- **Section 10, the consumer.** `trust-risk.deletion-requested` (consumes `DIAGNOSIS_MEDIA_DELETION_REQUESTED`): reads the decided window and the subject's active holds in this domain's own tables; a hold records a `VETOED` decision and publishes `TRUST_RISK_DELETION_VETOED`; none records a `PENDING` decision whose window ends at the intent's requested-at plus the window.
- **Section 16, the sweep.** `trust-risk.deletion-sweep` is the authoritative late check: at or after the end of a pending window it re-checks the hold and only then publishes `TRUST_RISK_DELETION_CLEARED` (or a veto); a veto whose hold was released is re-opened (`TRUST_RISK_DELETION_REOPENED`) and the owning domain starts a fresh generation and a fresh window. A hold placed after the late check and before the delete is the narrow residual ADR-0017 accepts; the hold commands are unchanged. The consumer and the sweep are composable units that no deployable composes yet.
- **Section 9, Published events.** `TRUST_RISK_DELETION_VETOED`: a hold applies to the subject of a deletion intent; aggregate `DeletionDecision`; identifiers and instants only.
- **Section 9, Published events.** `TRUST_RISK_DELETION_CLEARED`: no hold at or after the end of the veto window (with `window_ends_at`).
- **Section 9, Published events.** `TRUST_RISK_DELETION_REOPENED`: the hold behind a veto was released; the owning domain re-opens with a fresh generation.
- **Section 10, Consumed events.** `DIAGNOSIS_MEDIA_DELETION_REQUESTED`: consumed by `trust-risk.deletion-requested` (other deleting domains will add their own request events; the answer names the domain by `source_domain`).

# Amendment 2026-11-10: FIX-HOME-007 (the waitlist deletion intent)

This amendment records the second deleting domain under ADR-0017, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it.

- **Section 10, Consumed events.** `HOME_WAITLIST_DELETION_REQUESTED`: consumed by `trust-risk.home-deletion-requested`, which runs the same decision as `trust-risk.deletion-requested` (the answer names the domain by `source_domain`, here `home-intelligence`). The sweep, the decision table and the three decision events are unchanged.

# Amendment 2026-11-12: FIX-ID-006 Part B (the account erasure intent)

This amendment records the third deleting domain under ADR-0017, under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it.

- **Section 10, Consumed events.** `ACCOUNT_ERASURE_REQUESTED`: consumed by `trust-risk.identity-deletion-requested`, which runs the same decision as `trust-risk.deletion-requested` (the answer names the domain by `source_domain`, here `customer-identity`). The sweep, the decision table and the three decision events are unchanged.
- **Section 16, the sweep as a job (added 2026-12-29, FIX-PROD-005).** `fixora-worker` can compose this consumer and the scheduled sweep `trust-risk-deletion-sweep` behind `ACCOUNT_ERASURE_DECISIONS_ENABLED`: off by default, refused in Production while no erasure pass is scheduled. The rules above are unchanged.

# Amendment 2026-11-24: FIX-FUL-007 (the policy preview on the facade)

Recorded under the delegated authority of the engineering lead for spec amendments, as an additive read on the facade in the precedent of `readDecidedPolicyValues` (FIX-FUL-002, lead ruling 2); the text above is unchanged and reads together with it. It closes FIX-RISK-002 hand-off H-12.

- **Section 8, Query contract.** `PreviewPolicy` is exposed on the public facade: the evaluation of `EvaluatePolicy` with the same checks, resolution and refusals (an undeclared policy, a malformed subject path, a context outside the schema, no active version) and **without persistence**: no decision row and no audit row (ADR-0010 PE-22: a preview that gates nothing may skip persistence; a later mutation evaluates again). It runs in a transaction of its own, takes no operation id and no actor, and answers the version label, outcome and reason codes. Its first caller is Marketplace Fulfillment's visit allowance, which tells a viewer whether a reschedule would be accepted without recording a decision on every read.

# Amendment 2026-11-27: incidents (FIX-RISK-007)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-007 (plan decisions D-1 to D-14). It carries out OD-W5-14 (founder round 17, 2026-11-16, option A) and applies invariants 1, 3 and 5 of section 6, ADR-0010 (PE-4, PE-17, PE-19), ADR-0011 (T2, S4, S5, S6, P1) and ADR-0012 (R11, R12, R17). It restates one entity of section 3, one command of section 7 and one event of section 9, adds a state machine, two queries and one declared policy, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** Incident (risk.incidents): a safety or loss event during service, as plain references to the work order and its service request (Service Execution ids, no cross-schema foreign key), a reason code, the version of the policy trust-risk.incident-reasons that listed it, the time the person states it occurred, a status, the opening person (a user only) and the operation id. It holds no free text, no severity, no party identifier (technician, homeowner, property or contractor) and no media or evidence reference. Rows never change and are never deleted.
- **Section 5, State machines.** Incident: OPEN. No transition exists: who closes or resolves an incident, and its link to a claim, are not decided (OD-RISK-007-02), so no command changes an incident and the table refuses every update.
- **Section 14, Policy integration.** The incident reason list is the declared policy trust-risk.incident-reasons (domains/trust-risk/src/policies), one list parameter, reasonCodes; its logic refuses an empty list and an entry that is not an upper-case token. No reason code is written in code: the list is a version's value that the founder and counsel approve (OD-W5-14, "approve before use"), approved by two people (ADR-0010 PE-19) and activated by the owner. It is read at the global scope at the command instant, in the caller's transaction.
- **Section 7, Command contract.** OpenIncident opens one OPEN incident with its audit row (risk.incident.open: status, reason code, list version, work order) and INCIDENT_OPENED in the caller's transaction. Before any write it refuses, in order: an actor that is not a person (RISK_ACTOR_NOT_PERMITTED; nothing opens an incident automatically); an occurrence after the command instant (INCIDENT_OCCURRED_AT_INVALID); no approved list in force, meaning no ACTIVE version, a governed placeholder, an ambiguity, or a list the policy refuses (INCIDENT_REASONS_NOT_APPROVED); a code outside the list (INCIDENT_REASON_NOT_LISTED). It is idempotent by operation id. It calls no other command, consumer or domain: no eligibility block, override, hold, finding, suspension or notification follows (OD-W5-14). The work order and its service request arrive as command input: the route reads them from Service Execution's public facade on the decision pool (an unknown work order is INCIDENT_WORK_ORDER_UNKNOWN, a failed read RISK_INPUT_SOURCE_UNAVAILABLE).
- **Section 8, Query contract.** `GetIncident` returns one incident with the v<n> label of its reason list version, never the operation id or the opener (INCIDENT_NOT_FOUND for an unknown id); held by risk.incident.read (platform_admin) and audited.
- **Section 8, Query contract.** `ListIncidents` returns the incidents of one work order, newest first and bounded (50, with a truncated flag); held by risk.incident.read (platform_admin) and audited with a count.
- **Section 9, Published events.** INCIDENT_OPENED is registered at version 1 with the incident, work order, service request and policy version identifiers, the reason code, the status and the occurrence instant, classified CONFIDENTIAL (the reason code is a governed list's member, not a schema enumeration, and the payload ties a safety or loss event to a work order). No consumer exists.
- **Authorization.** POST /api/v1/manage/incidents (openIncident), GET /api/v1/manage/incidents/{incidentId} (getIncident) and GET /api/v1/manage/incidents (listIncidents) are staff routes (two factors and the staff session); opening is not a power action (OD-HO-001-04 item 6 does not list it). The keys risk.incident.open and risk.incident.read have rows in the Customer & Identity migration 0069, platform_admin only. Technicians and homeowners hold neither (OD-W5-14 option B waits for counsel's categories).
- **Retention and erasure.** The deferred retention class risk-incident (CONFIDENTIAL) keeps every incident until OD-RISK-007-01 names a period; nothing is purged and the schema refuses DELETE. Account erasure removes nothing here: an incident holds no personal content beyond the opener's internal user id, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3).
- **Not decided here.** The reason list itself (the founder and counsel, OD-W5-14); severities, closing and resolution, and the link to claims (OD-RISK-007-02); the retention period (OD-RISK-007-01); a staff description or evidence on an incident (with OD-RISK-007-01); technician and homeowner reporting (OD-W5-14 option B); the Operations workbench (Wave 8).
- **Requirements.** FIX-RISK-007 implements the table, the policy, the command, the two queries, the event, the routes and the permissions. FIX-RISK-009 (claims) may reference an incident by its id; FIX-RISK-008 (complaints) is a separate entity.

# Amendment 2026-11-27: complaints (FIX-RISK-008)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-008 (plan decisions D-1 to D-17) and Wave 6 outline A-3 with correction W6-C8 (commands for the states that have none, by dated amendment). It builds the OD-W6-15 placeholder ("OpenComplaint accepts only a staff actor; no consequence, eligibility effect or notification"); OD-W6-15 itself stays open. It applies invariants 1, 3 and 5 of section 6, ADR-0010 (PE-4, PE-17, PE-19), ADR-0011 (T2, S4, S5, S6, P1) and ADR-0012 (R11, R12, R17). It restates one entity of section 3, two commands of section 7, one query of section 8 and two events of section 9, adds four commands, one query and one declared policy, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** Complaint (risk.complaints): a complaint about a job, the technician on it or the contractor on it, as plain references to the work order and its service request (Service Execution ids, no cross-schema foreign key), a subject kind (WORK_ORDER, TECHNICIAN or CONTRACTOR; no party identifier is stored), a category code, the version of the policy trust-risk.complaint-categories that listed it, a status, the opening person (a user only) and the operation id. Its steps are recorded in risk.complaint_transitions (the step, the acting person, the operation id, the instant). It holds no free text, no severity, no party identifier and no media or evidence reference. Content never changes and no row is deleted.
- **Section 5, State machines.** Complaint: the chain above, one step at a time; no step is skipped, none goes back, CLOSED is terminal. The database refuses any other change.
- **Section 7, Command contract.** OpenComplaint opens one OPEN complaint with its audit row (risk.complaint.open: status, subject kind, category code, list version, work order) and COMPLAINT_OPENED in the caller's transaction. Before any write it refuses, in order: an actor that is not a person (RISK_ACTOR_NOT_PERMITTED); an operation id already used for another complaint (RISK_WRITE_REJECTED; a retry of the same operation is answered from the stored complaint before the list is read); no approved list in force (COMPLAINT_CATEGORIES_NOT_APPROVED); a code outside the list (COMPLAINT_CATEGORY_NOT_LISTED). The work order and its service request arrive as command input: the route reads them from Service Execution's public facade on the decision pool (unknown is COMPLAINT_WORK_ORDER_UNKNOWN, a failed read RISK_INPUT_SOURCE_UNAVAILABLE).
- **Section 7, Command contract.** `StartComplaintInvestigation` (Mutation) moves a TRIAGED complaint to INVESTIGATING; TriageComplaint (section 7) moves OPEN to TRIAGED.
- **Section 7, Command contract.** `ProposeComplaintResolution` (Mutation) moves an INVESTIGATING complaint to RESOLUTION_PENDING.
- **Section 7, Command contract.** `ResolveComplaint` (Mutation) moves a RESOLUTION_PENDING complaint to RESOLVED and appends COMPLAINT_RESOLVED in the same transaction.
- **Section 7, Command contract.** `CloseComplaint` (Mutation) moves a RESOLVED complaint to CLOSED, which is terminal.
- **Steps (the five commands above).** Each is idempotent by operation id, takes the expected version, refuses a system actor (RISK_ACTOR_NOT_PERMITTED), an unknown complaint (COMPLAINT_NOT_FOUND), a stale version (VERSION_CONFLICT) and any state but its own source (COMPLAINT_TRANSITION_INVALID), and writes one step row and one audit row (risk.complaint.<step>). No step carries content (OD-RISK-008-02). No complaint command calls another command, consumer or domain: no eligibility block, override, hold, finding, suspension, payout effect, quality score or notification follows (FD-09).
- **Section 14, Policy integration.** The category list is the declared policy trust-risk.complaint-categories, one list parameter, categoryCodes; its logic refuses an empty list and an entry that is not an upper-case token. No category is written in code: the list is a version's value that the founder and counsel approve (OD-W6-15), approved by two people (ADR-0010 PE-19) and activated by the owner, read at the global scope at the command instant in the caller's transaction. Until one is active every open is refused.
- **Section 8, Query contract.** GetComplaint returns one complaint as it is now, with the v<n> label of its category list version, never the operation id or an actor (COMPLAINT_NOT_FOUND for an unknown id); held by risk.complaint.read (platform_admin) and audited.
- **Section 8, Query contract.** `ListComplaints` (Query, added) returns the complaints of one work order, newest first and bounded (50, with a truncated flag); held by risk.complaint.read and audited with a count.
- **Section 9, Published events.** COMPLAINT_OPENED and COMPLAINT_RESOLVED are registered at version 1 with the complaint, work order, service request and policy version identifiers, the subject kind, the category code and the status, classified CONFIDENTIAL. No consumer exists.
- **Authorization.** POST /api/v1/manage/complaints (openComplaint), the five step routes POST /api/v1/manage/complaints/{complaintId}/{triage, investigate, propose-resolution, resolve, close}, GET /api/v1/manage/complaints/{complaintId} (getComplaint) and GET /api/v1/manage/complaints (listComplaints) are staff routes (two factors and the staff session); none is a power action. The keys risk.complaint.open, risk.complaint.advance and risk.complaint.read have rows in a Customer & Identity migration, platform_admin only. Homeowners and technicians hold none (OD-W6-15 option B is a later client row).
- **Retention and erasure.** The deferred retention classes risk-complaint and risk-complaint-transition (CONFIDENTIAL) keep every row until OD-RISK-008-03 names a period; nothing is purged and the schema refuses DELETE. Account erasure removes nothing here: a complaint holds no personal content beyond actors' internal user ids, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3).
- **Not decided here.** The category list, who may open a complaint, against what, severities, and any effect on standing, eligibility or payout (OD-W6-15, FD-09); what a triage, an investigation or a resolution records, and any other arrow (OD-RISK-008-02); free text on a complaint (OD-RISK-008-01); party identifiers and complaints without a work order (G-RISK-008-1); the retention period and erasure treatment (OD-RISK-008-03); the Operations workbench (FIX-OPSW-009, Wave 8).
- **Requirements.** FIX-RISK-008 implements the two tables, the policy, the six commands, the two queries, the two events, the routes and the permissions. FIX-RISK-009 (claims) is a separate entity.

# Amendment 2026-11-27: claims (FIX-RISK-009)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-009 (plan decisions D-1 to D-17) and corrections W6-C2, W6-C6 and W6-C8 (OD-W6-01 option A, founder round 18, 2026-11-23). It applies the fail-closed placeholder of OD-W6-16 (staff only; an open claim always holds payout; ClaimSLAMonitor has no target and only reports), invariants 1, 3 and 5 of section 6, ADR-0010 (PE-4, PE-17, PE-19), ADR-0011 (T1, S4, S5, S6, P1) and ADR-0012 (R11, R12, R17), and outline A-3 (commands for the claim states that have none). It restates one entity of section 3, three commands of section 7, one query of section 8, three events of section 9 and one job of section 16, adds three commands, one query and one declared policy, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** Claim (risk.claims, with risk.claim_evidence and risk.claim_transitions): a claim of damage, injury or defective work opened by a person on a work order, as plain references to the work order and its service request (Service Execution ids, no cross-schema foreign key), optionally naming an incident of this schema by id; the status of section 5; once decided, the outcome code and the version of the policy trust-risk.claim-outcomes that listed it; the opener (a user only) and the operation id. Evidence is a reference (a work order or an incident by id), never a copy (invariant 5). Every step after OPEN is a row (from, to, the person, the instant, the operation id). No free text, category, amount or party identifier. Nothing is ever deleted; evidence and steps never change.
- **Section 5, State machines.** Claim: OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED, one step at a time, as drawn; no arrow is added (OD-RISK-009-01 asks about DECISION -> CLOSED and a way back from REVIEW). An incident is never changed by a claim (OD-RISK-007-02).
- **Section 7, Command contract.** OpenClaim opens one OPEN claim with its audit row (risk.claim.open) and CLAIM_OPENED. An incident it names must exist (CLAIM_INCIDENT_UNKNOWN) and concern the same work order (CLAIM_INCIDENT_MISMATCH).
- **Section 7, Command contract.** RecordClaimEvidence adds one evidence reference to a claim in OPEN or EVIDENCE_GATHERING (a work order the route found through Service Execution's facade, or an existing incident of the claim's own work order, CLAIM_INCIDENT_MISMATCH otherwise; an unknown reference is CLAIM_EVIDENCE_REFERENCE_UNKNOWN; the same reference twice is CLAIM_EVIDENCE_ALREADY_RECORDED); the first one moves the claim to EVIDENCE_GATHERING. Audit risk.claim.evidence; no event.
- **Section 7, Command contract.** `SubmitClaimForReview` moves a claim from EVIDENCE_GATHERING to REVIEW. Audit risk.claim.review; no event.
- **Section 7, Command contract.** *(The placeholder wording in this item, the opener-may-not-decide rule in every environment and the sign-in placeholder, is superseded by the amendment of 2026-11-28 below.)* DecideClaim moves a claim from REVIEW to DECISION with an outcome code from the approved list in force (the ACTIVE version of trust-risk.claim-outcomes at the global scope, read in the caller's transaction). As a fail-safe placeholder, not a settled rule, the person who opened the claim may not decide it (CLAIM_DECISION_SEPARATION_REQUIRED): who decides is open (OD-W6-16), and whether a second person is required, also in Development, is OD-RISK-009-03. Deciding needs a sign-in within 15 minutes, a placeholder under OD-RISK-009-03 (whether deciding is a money action under OD-W6-08 A), not a founder extension of the power-action list. No approved list (no ACTIVE version, a placeholder, an ambiguity, or a list the policy refuses) is CLAIM_OUTCOMES_NOT_APPROVED; a code outside it CLAIM_OUTCOME_NOT_LISTED. Audit risk.claim.decide; CLAIM_DECIDED. Until the founder, counsel and the broker approve a list (OD-W6-16), no claim is decided, so none is closed.
- **Section 7, Command contract.** `StartClaimRemediation` moves a decided claim from DECISION to REMEDIATION; it records no remediation content (OD-W6-16). Audit risk.claim.remediation; no event.
- **Section 7, Command contract.** *(The placeholder wording in this item, the opener-may-not-decide rule in every environment and the sign-in placeholder, is superseded by the amendment of 2026-11-28 below.)* `CloseClaim` moves a claim from REMEDIATION to CLOSED. Audit risk.claim.close; CLAIM_CLOSED. Closing needs a sign-in within 15 minutes (the same placeholder under OD-RISK-009-03).
- **Section 7, common rules.** Every claim command accepts a person only (RISK_ACTOR_NOT_PERMITTED otherwise: nothing opens, moves or decides a claim by itself). Each is idempotent by operation id, looked up before anything else; the four steps after the evidence are version-checked (VERSION_CONFLICT) under a row lock, and a claim in another state is CLAIM_TRANSITION_INVALID. The commands call no other command, consumer or domain: no eligibility block, override, retention hold, finding, suspension or notification follows. A person may preserve a claim's subjects with the existing PlaceRetentionHold (FD-14 F-6); nothing places a hold automatically. The payout hold is Commerce's, from CLAIM_OPENED and CLAIM_CLOSED (FIX-COM-004).
- **Section 8, Query contract.** GetClaim returns one claim with its evidence references and its steps (never an operation id or an actor; CLAIM_NOT_FOUND for an unknown id), held by risk.claim.read (platform_admin) and audited.
- **Section 8, Query contract.** `ListClaims` returns the claims of one work order, or the claims in one state (the staff queue), oldest opened first and bounded (50, with a truncated flag); held by risk.claim.read and audited with a count.
- **Section 9, Published events.** CLAIM_OPENED, CLAIM_DECIDED and CLAIM_CLOSED are registered at version 1 with the claim, work order and service request identifiers and the status; CLAIM_OPENED adds the incident identifier or null, CLAIM_DECIDED and CLAIM_CLOSED the outcome code and its policy version identifier. All three are CONFIDENTIAL. Consumers: Marketplace Supply (CLAIM_OPENED, records nothing, its amendment of 2026-11-27) and Commerce (FIX-COM-004).
- **Section 14, Policy integration.** The claim outcome list is the declared policy trust-risk.claim-outcomes (domains/trust-risk/src/policies), one list parameter, outcomeCodes; its logic refuses an empty list and an entry that is not an upper-case token. No outcome code is written in code: the list is a version's value that the founder, counsel and the broker approve, approved by two people (ADR-0010 PE-19) and activated by the owner; a decided claim keeps the version that listed its outcome (invariant 1).
- **Section 16, Background jobs.** ClaimSLAMonitor (trust-risk-claim-sla-monitor on the worker's scheduler, hourly with a ten-minute bound, engineering constants) reports the number of claims in each state but CLOSED and, for each, the age of the oldest claim since it was opened (not its time in that state), in one log line. The age is a report, not a service target: there is no target, it compares nothing and writes nothing (OD-W6-16).
- **Authorization.** POST /api/v1/manage/claims (openClaim), POST /api/v1/manage/claims/{claimId}/evidence, /review, /decision, /remediation and /close, GET /api/v1/manage/claims/{claimId} and GET /api/v1/manage/claims are staff routes (two factors and the staff session), not power actions. The keys risk.claim.open, risk.claim.progress, risk.claim.decide and risk.claim.read have rows in the Customer & Identity migration of FIX-RISK-009, platform_admin only.
- **Retention and erasure.** The deferred retention classes risk-claim, risk-claim-evidence and risk-claim-transition (CONFIDENTIAL) keep every row until OD-W6-14 names a period; nothing is purged and the schema refuses DELETE. Account erasure removes nothing here: a claim holds references, governed codes, instants and internal user ids, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3).
- **Not decided here.** Categories, response targets, remediation rules, the outcome list and who decides (OD-W6-16, the founder with counsel and the broker); whether the decider must differ from the opener and whether deciding or closing is a money action (OD-RISK-009-03); how a claim opened by mistake is withdrawn (OD-RISK-009-04; there is no audited way out today); the arrows of OD-RISK-009-01; any consequence of a claim for a technician or contractor (OD-RISK-009-02, links FD-09); media evidence (G-RISK-009-1); the retention period (OD-W6-14); the claim workbench (FIX-OPSW-009, Wave 8); insurance claims with an insurer (FD-07, FD-13).
- **Requirements.** FIX-RISK-009 implements the tables, the policy, the six commands, the two queries, the three events, the job, the routes and the permissions. FIX-COM-004 consumes CLAIM_OPENED and CLAIM_CLOSED for the payout hold (W6-C2).

# Amendment 2026-11-28: founder round 25 (claims and TEST lists)

**Recorded under the founder's delegation of 2026-11-03**, transcribing what FIX-RISK-009 plan section 12 builds for founder round 25 (2026-11-28). The FIX-RISK-009 amendment of 2026-11-27 is read together with this one; where they differ, this one applies.

- **Section 7, Command contract.** DecideClaim: in Production the person who opened the claim may not decide it (CLAIM_DECISION_SEPARATION_REQUIRED); in Development and Staging one person may do both (OD-RISK-009-03, decided). The rule is server side: the route passes the deployment's configured APP_ENV, never a request field, and any value other than exactly development or staging is treated as Production (fail closed). This replaces the placeholder wording of the 2026-11-27 amendment.
- **Section 7, Command contract.** DecideClaim and CloseClaim need a sign-in within 15 minutes in every environment (OD-RISK-009-03 (3), decided; as built, no longer a placeholder).
- **Section 14, Policy integration.** A policy version holding a value, or a list entry, that begins TEST_ (after leading white space, in any letter case) is approved and activated in Development and Staging only; in Production (and any other or missing APP_ENV) ApprovePolicyVersion and ActivatePolicyVersion each refuse it with POLICY_TEST_VALUES_NOT_PERMITTED before any write, so no TEST list can be active in Production. The scheduled effective-date job only retires versions whose window closed; it activates nothing. The TEST lists of OD-W5-14, OD-W6-15 and OD-W6-16 are drafted in docs/runbooks/risk-test-lists.md and activated by the owner in Development and Staging only.
- **Not decided here.** *(Superseded by the amendment of 2026-11-29 below: OD-RISK-009-05 was decided in founder round 31 and the withdrawal is built.)* The withdrawal of a claim opened in error (OD-RISK-009-04, decided by the owner) is not built: CLAIM_CLOSED version 1 requires an outcome code and an outcome list version, which a withdrawn claim cannot have, so the event is an owner decision (OD-RISK-009-05). Section 5 is unchanged until then.

# Amendment 2026-11-28: staff routes for eligibility blocks, override history, version lists and the preview (FIX-RISK-014)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-014 (plan decisions D-1 to D-11). It applies OD-W8-21 A and OD-W8-24 A (lead-adopted, reported in founder round 23, 2026-11-27), OD-W8-04 B (an eligibility override is one person with a recorded reason and a fresh sign-in), ADR-0010 PE-22, ADR-0011 (S4, S5, S6, P1), ADR-0012 (R11, R12, R17) and ADR-0014 (decision 2). It adds no command, query, event or table; it restates one command and gives four existing operations their staff routes. The text above is unchanged and reads together with it.

- **Section 7, Command contract.** CreateEligibilityBlock takes a person's reason: for a user it is required (non-blank text of at most 1,000 characters with no control character, RISK_TRANSITION_REASON_REQUIRED otherwise), checked after the actor and reason-code check and before any read or write, and written to the audit row risk.eligibility-block.create only, never to the block, the event, an answer or a log line. The credential expiry consumer gives none. A repeat with the same operation id is a replay only when the creating actor is the same as well; otherwise RISK_WRITE_REJECTED and nothing is written (this protects direct callers of the command; the route mints a fresh operation id per handler run, so over HTTP a repeat is the per-identity idempotency key's). A subject has at most one ACTIVE MANUAL_STAFF_BLOCK, enforced by a partial unique index (the Trust & Risk migration of FIX-RISK-014): a second create is ELIGIBILITY_BLOCK_ALREADY_ACTIVE (409) with nothing written, and a cleared block does not count; credential blocks are unchanged.
- **Section 8, Query contract.** ListPolicyVersions answers POLICY_NOT_DECLARED for a name that is neither declared in code nor registered; a declared policy with no version yet answers an empty list. PreviewPolicy declares the permission policy.preview for its staff route; on the facade its callers are not authorised on it. It evaluates the version in force for the subject path; it cannot evaluate a draft's values (G-RISK-014-1).
- **Authorization.** Five staff routes under /api/v1/manage, each with two factors and the staff session age: POST /eligibility-blocks (createEligibilityBlock; risk.eligibility-block.create; a staff power action with a sign-in within 15 minutes, OD-W8-24 A) creates a MANUAL_STAFF_BLOCK on a technician or contractor that Marketplace Supply knows (read on the decision pool before the command; unknown is ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN, a failed read RISK_INPUT_SOURCE_UNAVAILABLE); GET /eligibility-blocks and GET /manual-overrides with subject_type (technician or contractor) and subject_id (risk.eligibility-block.read, risk.manual-override.read; audited with a count); GET /policies/{policyName}/versions (policy-version.read); POST /policies/{policyName}/preview (policy.preview), which takes no idempotency key and writes no decision, audit or idempotency row. Clearing a block stays the override (FIX-RISK-012). The key policy.preview has its row in the Customer & Identity migration of FIX-RISK-014, platform_admin only; ops_agent holds none of these keys here (its grants are FIX-ID-009's, OD-W8-03 B).
- **Not decided here.** A block duration or automatic expiry (OD-RISK-010-01, unchanged); simulating a draft version before activation (G-RISK-014-1); which of these keys ops_agent holds (FIX-ID-009, within OD-W8-03 B).
- **Requirements.** FIX-RISK-014 implements the reason, the replay rule, the routes, the subject read and the permission. The screens are FIX-OPSW-007, FIX-MGMT-004 and FIX-MGMT-005.

# Amendment 2026-11-29: the withdrawal of a claim opened in error (FIX-RISK-009 withdrawal)

**Drafted by engineering for the lead's approval in review** (founder round 25 asks the lead for the section 5 amendment; lead ruling OQ-WD-5 of 2026-11-29), transcribing founder round 25 (OD-RISK-009-04 option A), founder round 31 (OD-RISK-009-05 option A) and the lead rulings of 2026-11-29 (`docs/implementation/FIX-RISK-009-withdrawal-plan.md`, sections 2 and 10). The amendments of 2026-11-27 and 2026-11-28 are read together with this one; where they differ, this one applies.

- **Section 5, State machines.** Claim: the chain OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED is unchanged, and two arrows are added for a claim opened in error: OPEN -> CLOSED and EVIDENCE_GATHERING -> CLOSED, taken only by WithdrawClaim and carrying no outcome. A CLOSED claim without an outcome is a withdrawn claim; a decided claim keeps its outcome to CLOSED. A CLOSED claim without an outcome is therefore a normal, complete state, and no later screen or read may show it as an error, a missing value or an incomplete claim (it reads as "withdrawn: opened in error"). No arrow leaves CLOSED and none reaches CLOSED from REVIEW or DECISION (OD-RISK-009-01 unchanged). Migration 0099 restates the arrows in the table guards.
- **Section 7, Command contract.** WithdrawClaim moves a claim from OPEN or EVIDENCE_GATHERING to CLOSED at the version the caller read (VERSION_CONFLICT otherwise); any other state is CLAIM_TRANSITION_INVALID. In Production the person who opened the claim may not withdraw it (CLAIM_WITHDRAWAL_SEPARATION_REQUIRED); in Development and Staging one person may do both; the configured APP_ENV decides, never a request field, and any other or missing value is Production. A person only (RISK_ACTOR_NOT_PERMITTED otherwise); idempotent by operation id. It takes no reason text: the fixed reason is WITHDRAWN_IN_ERROR. Permission risk.claim.progress (lead ruling OQ-WD-1); a sign-in within 15 minutes in every environment (lead ruling OQ-WD-2, under round 25 item 3).
- **Section 9, Published events.** CLAIM_CLOSED is published at version 2 for every close: the version 1 payload with outcome_code and policy_version_id nullable and a required closed_reason, DECIDED for CloseClaim (both codes) and WITHDRAWN_IN_ERROR for WithdrawClaim (neither). Version 1 stays registered and is no longer published. Commerce releases the claim's payout hold on either version through one path.
- **Section 15, Audit.** risk.claim.withdraw, with the person, the state before and, after, CLOSED and the fixed reason.
- **Not decided here.** A free-text note on a withdrawal (lead ruling OQ-WD-3: none; the owner may reopen, with counsel); when Commerce stops reading version 1 (OQ-WD-6); the redelivery gap of a settled event (G-RISK-009-3).
- **Deployment.** This change publishes version 2 and is deployed to an environment only after the worker that reads version 2 is live there (`docs/runbooks/claim-withdrawal.md`).


# Amendment 2026-12-01: fraud signals (FIX-RISK-011)

**Recorded under the founder's delegation of 2026-11-03** (specification amendments that transcribe what a requirement builds are merged by engineering), under FIX-RISK-011 (plan decisions D-1 to D-13, `docs/implementation/FIX-RISK-011-plan.md`) and Wave 6 outline A-4 (the specification lists FraudSignal with no command, query, event or state). It builds OD-W6-22 option A (lead-adopted, record only: signals are recorded and never acted on) and applies invariants 5 and 6 of section 6, sections 14 and 18, ADR-0011 (T3, E1, S4, S5) and ADR-0012 (R4, R11, R12, R17). It restates one entity of section 3, one consumed event of section 10 and one job of section 16, adds one query and two consumed events, and reads together with the sections it refers to; the rest of the text above is unchanged.

- **Section 3, Owned entities.** FraudSignal (risk.fraud_signals): a closed signal kind (AUTHORIZATION_FAILED, CAPTURE_DECLINED, CAPTURED_AFTER_AUTHORIZATION_FAILURE), the work order and the payment as plain references (no cross-schema foreign key), the source event of the payment fact it is derived from, the detection instant and the recording system actor. The payment facts it is derived from are held beside it (risk.payment_facts: one row per consumed Commerce event, a closed fact kind, the work order, the payment, the source event and its instant), and a same-schema foreign key ties each signal to its fact. Identifiers, closed codes and instants only: no amount, card data, provider reference, number, threshold or free text. Rows never change and are never deleted. A signal has no state and no transition.
- **Section 7, Command contract.** No command records a signal and no person writes one: the three consumers below record facts and RiskSignalEvaluation records signals, as the registered system actor trust-risk.fraud-signals. Nothing changes or removes a signal.
- **Section 8, Query contract.** `GetFraudSignals` returns the fraud signals of one work order, newest first and bounded (50, with a truncated flag): the signal id, kind, work order, payment, source event and detection instant, never the recording actor. Held by risk.fraud-signal.read (platform_admin only) and audited with the work order and the count (section 18).
- **Section 10, Consumed events.** PAYMENT_CAPTURED, PAYMENT_AUTHORIZATION_FAILED and PAYMENT_CAPTURE_FAILED (Commerce, version 1) are consumed by trust-risk.payment-captured, trust-risk.payment-authorization-failed and trust-risk.payment-capture-failed under consumeOnce, each reading only the work order id, the payment id and the envelope's event id and instant through the registered schema, and calling no other domain (ADR-0011 S4). Each records its event once as a payment fact (unique by source event: a duplicate delivery records nothing) and runs RiskSignalEvaluation in the same transaction. A malformed value fails closed before any write.
- **Section 16, Background jobs.** RiskSignalEvaluation is the derivation step each payment consumer runs in its transaction, not a scheduled job: under a per-work-order transaction advisory lock it records the fact and every signal the recorded facts of that work order make due (AUTHORIZATION_FAILED for each authorization failure, CAPTURE_DECLINED for each declined capture, CAPTURED_AFTER_AUTHORIZATION_FAILURE for each captured payment whose work order has at least one recorded authorization failure that happened at or before the capture by the two events' occurred_at, whatever order the facts arrived in), each signal once by kind and source event, with one audit row risk.fraud-signal.record. Idempotency is the two unique keys; a retry re-runs the whole transaction; a terminal failure is the consumer runner's (platform.job_failures). It carries no threshold, count, window or number.
- **Section 6, Invariant 6.** No hold, block, suspension, refusal, notification, event or call to another domain follows a signal: RiskSignalEvaluation publishes nothing and imports no other command, consumer or job (an architecture test holds it). A consequence is a founder-approved policy (OD-W6-22 option B) and needs its own amendment.
- **Authorization.** GET /api/v1/manage/fraud-signals?work_order_id= (getFraudSignals) is a staff route (two factors and the staff session age); the key risk.fraud-signal.read has its row in the Customer & Identity migration of FIX-RISK-011, platform_admin only (ops_agent holds none).
- **Retention and erasure.** The deferred retention classes risk-payment-fact (CONFIDENTIAL) and risk-fraud-signal (RESTRICTED) keep every row until OD-W6-14 names a period; nothing is purged and the schema refuses DELETE. Account erasure removes nothing here: the rows hold references, closed codes, instants and a system actor id.
- **Not decided here.** Any signal that needs a number, such as repeated authorization failures within a window (OD-RISK-011-01, founder; not built); any consequence of a signal (OD-W6-22 option B); a refund-after-payout or dispute signal (later Commerce events); identity or device fingerprinting and external fraud providers (a vendor decision).
- **Requirements.** FIX-RISK-011 implements the two tables, the three consumers, RiskSignalEvaluation, the query, the route and the permission.

# Amendment 2026-12-24: the open-claim read (G-COM-004-3; section 8)

- **Section 8, Query contract.** `GetOpenClaimState` answers `OPEN`, `NONE` or `UNKNOWN` for one work order. `OPEN` is a claim in any state but `CLOSED`; a withdrawn claim is `CLOSED`. It names no claim, person or outcome, runs in a transaction of its own and never throws: any failure is `UNKNOWN`. Commerce asks it before a payout. It has no route.

# Amendment 2026-12-24: the payout evaluation asks for the release rule (G-COM-004-11; section 7)

- **Section 7, Command contract.** EvaluatePolicy admits the system actor commerce.reconcile-payments (Commerce's EvaluatePayouts job) for the policy commerce.payout-release and for no other policy. It is refused for every other one (RISK_ACTOR_NOT_PERMITTED), and nothing is recorded. The line of the 2026-11-09 amendment that names trust-risk.compliance-requirements "and no other" was already out of date: Fulfillment's matching job (its own three policies) and Growth's two recipient jobs were admitted after it. The full list is EVALUATE_SYSTEM_ACTOR_KEYS; every other system actor stays refused (ADR-0012).
- **Not a new decision about money.** The job holds an eligible payout for a person and never releases one (OD-W6-07 option A). No value of the rule changes. It is the recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer.

# Amendment 2026-12-26: who reads the complaint and incident events (G-OPS-004-8, G-OPS-004-9; section 9)

- **Section 9, Published events.** The amendments of 2026-11-27 say that no consumer exists. Since then the Operations case timeline reads INCIDENT_OPENED, COMPLAINT_OPENED and COMPLAINT_RESOLVED (identifiers only). COMPLAINT_OPENED also opens an Operations case for staff. Nothing follows for the technician, the contractor or a payout (OD-W6-15 placeholder). INCIDENT_OPENED also opens an Operations case for staff, by the owner's answer of 2026-12-26 (G-OPS-004-9). No severity, consequence or message follows; the rest of OD-RISK-007-02 is open.

# Amendment 2026-12-26: a version marked as a placeholder (G-SVC-006-1; section 14)

- **Section 14, Policy integration.** ApprovePolicyVersion and ActivatePolicyVersion refuse a version whose values hold `placeholder: true` in Production (and with any other or missing APP_ENV) with POLICY_TEST_VALUES_NOT_PERMITTED, before any write, as they already refuse TEST_ values. Only `service.minimum-job-price` has that parameter today (`docs/implementation/G-SVC-006-1-plan.md`, D-4). In a policy with that parameter a value that waits for a decision (`unresolved`) is refused in the same way. In every other policy it may still be in force in Production: those commands fail closed on it.
- **Section 14, facade.** A read lists the versions in force of an allowlisted policy with their values, none for a version that waits for a decision (`listActivePolicyValues`). A caller learns from it whether a version exists; which one applies is still the answer of an evaluation alone.

# Amendment 2026-12-28: C-10 (a policy version for one trade)

Recorded under the amendment of ADR-0010 of the same date (founder direction of 2026-12-28, point 6). The text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission.

- **`CreatePolicyVersion` (section 7).** The scope may name one trade beside its geography node, for a policy declared with `tradeScopes`. Every other policy refuses it with `POLICY_SCOPE_INVALID`.
- **Resolution and conflicts.** ADR-0010 PE-4, PE-5 and PE-7 as written; stored versions now can have a trade.
- **`ListPolicies`, `ListPolicyVersions`, `GetPolicyVersion` (section 8).** They state whether a policy takes a trade, and the trade of a version. `listActivePolicyValues` of the public facade also states how far each version is narrowed.
- **`POLICY_VERSION_ACTIVATED`, `POLICY_VERSION_RETIRED` (section 9).** `scope.trade` is present only for a version of one trade.

# Amendment 2026-12-29: values a policy allows no version to hold (FIX-MGMT-008; section 7)

Recorded under the amendment of ADR-0010 of the same date. The text above is unchanged and reads together with this note, which adds no command, query, event, state, table or permission.

- **`ValidatePolicyVersion`, `ApprovePolicyVersion` and `ActivatePolicyVersion` (section 7).** A version whose values are of the right kind, but which its policy allows no version to hold, is refused with `POLICY_VERSION_VALUES_INVALID` (`value-not-allowed`, with the parameter names) and keeps its state. Today that is a lowest job price of zero or less, or one in a currency Fixora has no prices in. `RetirePolicyVersion` does not ask, so such a version can always be taken out of use.

# Amendment 2027-01-02: what a new hold may name (FIX-RISK-005; section 7)

Recorded under the founder's delegation of 2026-11-03. The text above is unchanged and reads together with this note, which adds no table, event, state or permission. It is a guard against typing mistakes, not a rule about holds: what a hold does, how long it lasts and who may place or release one do not change, and when a hold applies stays open (FD-14 F-6).

- **`PlaceRetentionHold` through its staff route (section 7).** The subject is a person (`user`) or a home (`property`), named by a uuid. Any other kind is `RISK_REQUEST_INVALID`.
- **The subject must exist.** The route asks the owning domain before the command: Customer & Identity (`UserExists`) or Home Intelligence (`PropertyExists`), in any status, a closed account included. An unknown one is `RETENTION_HOLD_SUBJECT_UNKNOWN`, a failed read `RISK_INPUT_SOURCE_UNAVAILABLE`; nothing is written. Trust & Risk declares no port (ADR-0011 S4).
- **Stored holds.** A hold on another kind stays readable and can be released.
