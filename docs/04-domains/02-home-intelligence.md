# FIXORA
# Domain 2: Home Intelligence
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own the Property Digital Twin: properties, systems, equipment, warranties, maintenance, documents, observations, service history projections and provenance.

**Owning PostgreSQL schema:** `home`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `home` tables directly.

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
| `Property` | `home` | Authoritative domain entity |
| `Address` | `home` | Authoritative domain entity |
| `Market` | `home` | Authoritative domain entity |
| `ServiceRegion` | `home` | Authoritative domain entity |
| `Community` | `home` | Authoritative domain entity |
| `Builder` | `home` | Authoritative domain entity |
| `FloorPlan` | `home` | Authoritative domain entity |
| `PropertySystem` | `home` | Authoritative domain entity |
| `Equipment` | `home` | Authoritative domain entity |
| `EquipmentIdentifier` | `home` | Authoritative domain entity |
| `Warranty` | `home` | Authoritative domain entity |
| `Manual` | `home` | Authoritative domain entity |
| `Document` | `home` | Authoritative domain entity |
| `MaintenanceSchedule` | `home` | Authoritative domain entity |
| `MaintenanceRecord` | `home` | Authoritative domain entity |
| `ServiceHistory` | `home` | Authoritative domain entity |
| `InstalledPartProjection` | `home` | Authoritative domain entity |
| `PropertyObservation` | `home` | Authoritative domain entity |
| `ProvenanceRecord` | `home` | Authoritative domain entity |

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
Property:
DRAFT -> ACTIVE -> ARCHIVED

Equipment fact confidence:
EXPECTED/TEMPLATE -> INFERRED -> HUMAN_REVIEWED -> TECHNICIAN_CONFIRMED
Facts may also become DISPUTED or SUPERSEDED without deleting provenance.

Warranty:
UNKNOWN -> ACTIVE -> EXPIRING -> EXPIRED
                 \-> VOID/NOT_APPLICABLE when supported by evidence
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Every material Digital Twin fact records provenance/source type, observed/effective time and confidence/status.
2. AI-inferred facts never silently become confirmed facts.
3. Technician-confirmed facts supersede but do not erase prior inference/history.
4. Property access is checked through Customer & Identity.
5. Documents/media are private; database stores metadata/object references, not binary bodies.
6. Cross-domain service history is a projection; Service Execution remains authority for work-order truth.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateProperty` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `UpdatePropertyAddress` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AddPropertySystem` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AddEquipment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `IdentifyEquipment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordPropertyObservation` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AttachPropertyDocument` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordWarranty` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateMaintenanceSchedule` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordMaintenanceCompletion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `DisputePropertyFact` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ConfirmPropertyFact` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SupersedePropertyFact` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ArchiveProperty` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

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
| `GetProperty` | Query | Authorized projection/aggregate read |
| `GetPropertyTwin` | Query | Authorized projection/aggregate read |
| `ListEquipment` | Query | Authorized projection/aggregate read |
| `GetEquipment` | Query | Authorized projection/aggregate read |
| `GetWarrantyStatus` | Query | Authorized projection/aggregate read |
| `GetMaintenanceDue` | Query | Authorized projection/aggregate read |
| `GetPropertyContextForDiagnosis` | Query | Authorized projection/aggregate read |
| `GetPropertyContextForTechnician` | Query | Authorized projection/aggregate read |
| `GetProvenanceHistory` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `PROPERTY_CREATED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_UPDATED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_SYSTEM_ADDED` | v1 | Published after authoritative state change where applicable |
| `EQUIPMENT_ADDED` | v1 | Published after authoritative state change where applicable |
| `EQUIPMENT_IDENTIFIED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_FACT_INFERRED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_FACT_CONFIRMED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_FACT_DISPUTED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_FACT_SUPERSEDED` | v1 | Published after authoritative state change where applicable |
| `WARRANTY_RECORDED` | v1 | Published after authoritative state change where applicable |
| `WARRANTY_EXPIRING` | v1 | Published after authoritative state change where applicable |
| `MAINTENANCE_DUE` | v1 | Published after authoritative state change where applicable |
| `MAINTENANCE_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_DOCUMENT_ATTACHED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `WORK_COMPLETED`
- `TECHNICIAN_FINDING_RECORDED`
- `PART_INSTALLED`
- `SERVICE_OUTCOME_RECORDED`
- `DIAGNOSTIC_RESULT_READY`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Customer & Identity for property access.
- Geospatial platform for normalized geography when needed.
- Storage platform for signed document/media access.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `home`.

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

- `MaintenanceDueScan`
- `WarrantyExpirationScan`
- `ServiceHistoryProjection`
- `PropertyFactReconciliation`
- `DocumentMetadataExtraction`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Digital Twin enrichment may continue asynchronously; failure must not roll back a completed repair. Access/privacy fail closed.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Property data, serial numbers, documents and service history may be sensitive. Provenance is immutable/auditable.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=home-intelligence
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

Operations may invoke approved commands but MUST NOT directly edit `home` tables.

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

Core domain likely remains together until Digital Twin scale or partner ingestion volume justifies a dedicated service.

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
