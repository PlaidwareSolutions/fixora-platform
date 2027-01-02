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
| `WaitlistEntry` | `home` | Authoritative domain entity (amendment below) |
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
| `ActivateProperty` | Mutation | Idempotent when externally retryable; validates actor, policy and current state (amendment below) |
| `ArchiveProperty` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `JoinWaitlist` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; reads the waitlist consent through the Customer & Identity port at decision time and fails closed (amendment below) |
| `LeaveWaitlist` | Mutation | Idempotent when externally retryable; validates actor, policy and current state (amendment below) |
| `RemoveUserWaitlistEntries` | Mutation | Idempotent when externally retryable; validates actor, policy and current state (amendment below) |
| `UpdateMarket` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; privileged, audited with before and after summaries (amendment below) |
| `RenameServiceRegion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; privileged, audited with before and after summaries (amendment below) |
| `RenameCommunity` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; privileged, audited with before and after summaries (amendment below) |
| `UpdateServiceRegionCoverage` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; privileged, audited with before and after summaries (amendment below) |
| `OpenServiceRegion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; privileged, audited with before and after summaries (amendment below) |
| `CloseServiceRegion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state; privileged, audited with before and after summaries (amendment below) |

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
| `CheckServiceability` | Query | Authorized projection/aggregate read (amendment below) |
| `ListMyWaitlistEntries` | Query | Authorized projection/aggregate read (amendment below) |
| `ListMarkets` | Query | Authorized projection/aggregate read (amendment below) |
| `GetWaitlistDemand` | Query | Authorized projection/aggregate read; aggregate counts only (amendment below) |
| `GetGeographyPath` | Query | Authorized projection/aggregate read; the public facade query of ADR-0011 S4 and ADR-0010 PE-3 (amendment below) |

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

- Customer & Identity `GetEffectiveConsent`, through the consent port (ADR-0011 S2); property access is authorised in the API pipeline (ADR-0011 S5).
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

# Amendment: property activation and the fact lifecycle

**Approved by the founder by merging this amendment's pull request**, under open decisions OD-HOME-003-01 and OD-HOME-003-02 (FIX-HOME-003 plan, decisions D1 to D8, pull request #163). This amendment adds one row to section 7 and adds to sections 5 and 6; the rest of the text above is unchanged and reads together with it.

- **Section 5, Property state machine (OD-HOME-003-01).** A property is created `DRAFT`. `DRAFT -> ACTIVE` requires a stored address and happens only through `ActivateProperty`. `DRAFT -> ARCHIVED` is added beside `ACTIVE -> ARCHIVED`, so an abandoned onboarding can be closed without deleting anything. `ARCHIVED` is terminal and refuses every mutation, except the removal of a deleted account's household reference that FD-14 statement 2 requires.
- **Section 7, Command contract (OD-HOME-003-01).** `ActivateProperty` (Mutation): idempotent when externally retryable; validates actor, policy and current state. It is the row added to the section 7 table, and the domain manifest lists it.
- **Section 5, Fact state machine (OD-HOME-003-02).** A seventh fact status, `REPORTED`, is the status of every `USER_PROVIDED` fact when recorded; it reads neither as confirmed nor as inferred or template-derived. A fact starts at the status its source may assert (`USER_PROVIDED`: `REPORTED`; `BUILDER_TEMPLATE`: `EXPECTED_TEMPLATE`; document, manufacturer, partner, AI and system sources: `INFERRED` or `EXPECTED_TEMPLATE`; `HUMAN_REVIEWED` and `TECHNICIAN_CONFIRMED`: the same-named status). The ladder `EXPECTED/TEMPLATE -> INFERRED -> HUMAN_REVIEWED -> TECHNICIAN_CONFIRMED` is a lineage of facts: each step is a new fact with its own provenance that supersedes the previous one, never an in-place change of status. In place, a fact moves only to `DISPUTED` (with a record of who disputed it and when) or to `SUPERSEDED` (with a successor); `SUPERSEDED` is final, and a `DISPUTED` fact is still current.
- **Section 6, invariant 2, clarified (OD-HOME-003-02).** A fact with a confirming source (`HUMAN_REVIEWED`, `TECHNICIAN_CONFIRMED`) is always recorded by a `user` actor, never by a `system` or `anonymous` actor, whether it confirms an earlier fact or is a first reading.
- **Not decided here.** Which sources may supersede which (OD-HOME-003-03): until the specification owner refines it, a fact asserted as confirmed is replaced only by a confirmation of the same rank or higher. Whether a "historical" fact (a replaced item, Constitution section 8) needs its own status stays an open question for the specification owner (FIX-HOME-001 OI-1); today a replaced unit's new serial reads as a correction.
- **Requirements.** FIX-HOME-003 implements the transitions and their guards, FIX-HOME-002 the commands, FIX-HOME-004 the events (activation as `PROPERTY_UPDATED`).

# Amendment 2026-11-03: geography and the waitlist

**Approved by the founder by merging this amendment's pull request**, under open decision OD-HOME-006-03 (FIX-HOME-006 plan, section 1.8, pull request #175). It applies FD-01 (statements 6 and 7), FD-14 ("Waitlist entries"), ADR-0010 PE-3 and ADR-0011 S2, S4 and S5. This amendment adds one row to section 3, nine rows to section 7 and five rows to section 8, and replaces the first line of section 11; the rows carry the mark "(amendment below)", and the rest of the text above is unchanged and reads together with it. It names no pilot community and no ZIP code: which communities and ZIP codes Fixora serves first (FD-01 F-1 and F-4) stays the founder's decision and is recorded as data, never in this specification.

- **Section 3, Owned entities.** One authoritative domain entity is added in schema `home`:
  - `WaitlistEntry`: an out-of-area homeowner's request to hear when Fixora serves a ZIP code. It holds the internal user id, the ZIP code and the market if known, nothing else (FD-01 statement 7; FD-14 "Waitlist entries"). `Market`, `ServiceRegion` and `Community` were already owned here; a service region's postal-code coverage is part of the `ServiceRegion` aggregate and is versioned, so every replacement of the list is kept and the audit record references the version.
- **Section 7, Command contract.** Nine mutations are added, each idempotent when externally retryable and validating actor, policy and current state:
  - `JoinWaitlist`, `LeaveWaitlist` and `RemoveUserWaitlistEntries` (the waitlist). `JoinWaitlist` reads the waitlist consent through the Customer & Identity port at decision time and fails closed: a refusal, a failure, a timeout or an unknown answer writes nothing (ADR-0011 S6). `RemoveUserWaitlistEntries` serves the deletion of an account (FD-14).
  - `UpdateMarket`, `RenameServiceRegion`, `RenameCommunity`, `UpdateServiceRegionCoverage`, `OpenServiceRegion` and `CloseServiceRegion` (the market model). They are privileged geography commands and are audited with before and after summaries (section 15).
- **Section 8, Query contract.** Five authorized reads are added:
  - `CheckServiceability` (whether a ZIP code is served, and by which market and service region), `ListMyWaitlistEntries` (the actor's own entries), `ListMarkets`, `GetWaitlistDemand` (aggregate counts only, never the users behind them) and `GetGeographyPath`, the public facade query of ADR-0011 S4 and ADR-0010 PE-3 through which the API layer reads a subject's geography path for any other domain.
- **Section 11, Synchronous dependencies.** "Customer & Identity for property access." is replaced by "Customer & Identity `GetEffectiveConsent`, through the consent port (ADR-0011 S2); property access is authorised in the API pipeline (ADR-0011 S5)." FIX-HOME-006 declares the same port in the domain manifest.
- **Not decided here.** The pilot communities and ZIP codes (FD-01 F-1 and F-4); whether out-of-area property creation is refused (OD-HOME-006-01, decided against for Wave 1 on 2026-11-02).
- **Requirements.** FIX-HOME-006 implements the entity, the commands, the queries and the consent port; FIX-HOME-005 registers the system actors that call `RemoveUserWaitlistEntries` on account deletion.

# Amendment 2026-11-09: FIX-CON-007

- **Section 8, Query contract.** `ListServiceRegions` is added to the public facade beside `GetGeographyPath` (ADR-0011 S4): every service region that has ZIP coverage, with its display name, open or closed state and the coverage, sorted (a region with none, such as the migration's placeholder, is left out: nothing to choose), read on its own transaction. It lets the API layer offer a contractor the service areas to choose from; the ZIP lists stay Home Intelligence data (FD-01 statement 6), and nothing is cached or copied.

# Amendment 2026-11-10: FIX-HOME-007 (automatic waitlist removal, FIX-HOME-005 part B)

This amendment transcribes what FIX-HOME-007 builds in Home Intelligence under ADR-0017 (founder, 2026-11-10), under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It chooses no length of time and no erasure semantics: the veto window is Trust & Risk policy data (`trust-risk.deletion-veto-window`) and the timing of real erasure is OD-0011-2 (open, counsel).

- **Section 3, Owned entities.** `WaitlistDeletionIntent` (`home.waitlist_deletion_intents`): a tombstone of one user's waitlist entries, its reason (`CONSENT_WITHDRAWN`, `ACCOUNT_DELETION`), a generation, a state (`REQUESTED`, `CLEARED`, `VETOED`, `DELETED`) and the instants of the request and of the end of its veto window. At most one open intent exists per user and reason. A deleted intent keeps no user id (the database refuses a deleted intent that still names one). The intent carries two instants: `requested_at` anchors the veto window and restarts on every re-open or reset; `entries_cutoff_at` is the erasure cutoff, the withdrawal's own effective instant, never moved by a re-open. A later withdrawal while an intent is open is a protocol reset: the cutoff advances, the intent returns to `REQUESTED` at the next generation with the window cleared, and it is published again, so every cutoff has a full veto window after it was set.
- **Deletion is two-phase.** Phase 1 records the intent and publishes it through the transactional outbox; no entry is touched. Trust & Risk answers with a veto or a clearance. Phase 3 (the hard-delete pass) deletes only the entries created at or before the intent's `entries_cutoff_at`, and only for an intent that is cleared and past its window; an entry joined after the withdrawal (the consent granted again) is kept. Amended 2027-01-02: that includes a new join for a ZIP code whose old entry is still there. `JoinWaitlist` then moves the entry's `created_at` past the cutoff of the open consent-withdrawal intent and writes a join audit row, and answers 200 with the same entry; it does nothing of the kind while an account-deletion intent is open. The withdrawal must have been recorded by its consumer before the new join. One audit row per deleted entry names the system actor, the entry id and the market, never the ZIP code. `LeaveWaitlist` stays immediate (a user deleting their own entry) and is outside this protocol.
- **Section 9, Published events.** `HOME_WAITLIST_DELETION_REQUESTED`: aggregate `WaitlistDeletionIntent`; the intent, its generation, the user, the reason and the requested-at; identifiers and closed values only.
- **Section 10, Consumed events.** `USER_DELETION_DUE`: records an account-deletion intent when the user has entries (consumer `home-intelligence.account-deleted`).
- **Section 10, Consumed events.** `CONSENT_WITHDRAWN`: for the `waitlist` consent only, records a consent-withdrawal intent when the user has entries; every other consent type changes nothing (consumer `home-intelligence.consent-withdrawn`).
- **Section 10, Consumed events.** `TRUST_RISK_DELETION_CLEARED`: stores the clearance (consumer `home-intelligence.deletion-cleared`).
- **Section 10, Consumed events.** `TRUST_RISK_DELETION_VETOED`: freezes the intent (consumer `home-intelligence.deletion-vetoed`).
- **Section 10, Consumed events.** `TRUST_RISK_DELETION_REOPENED`: re-opens the intent at the next generation (consumer `home-intelligence.deletion-reopened`).
- **The hold port.** Home does not ask Trust & Risk whether a subject is held: the hold check is Trust & Risk's own consumer (ADR-0017), which supersedes the hold-query port of the FIX-HOME-007 requirement text.
- **Not built, open.** Clearing a deleted account's household reference and the person link of provenance (FIX-HOME-005 AC-13, second half) needs the user's households from Customer & Identity and a rule for households that keep other members: open decision `OD-HOME-007-01`; nothing is cleared meanwhile.
- **Not switched on.** The consumers, the sweep and the hard-delete pass are composable units that no deployable composes. See `docs/runbooks/home-waitlist-deletion.md`.

# Amendment 2026-11-14: The privacy export section (FIX-ID-006 Part C)

**Recorded by the FIX-ID-006 plan (section 11, decisions C2 and C10) under founder round 15 (OD-W2-08); the text above is unchanged and reads together with it.**

- **Section 10, Consumed events.** `PRIVACY_EXPORT_REQUESTED`: consumed by `home-intelligence.privacy-export`, which builds the requester's waitlist entries from this domain's own tables and writes it as a private object `exports/privacy/<export-id>/home-intelligence.json` through the storage port. Customer & Identity assembles the bundle; this domain reads no other domain's table and writes no table. FIX-ID-006 Part C, founder round 15: consumes `PRIVACY_EXPORT_REQUESTED` (customer-identity) to write the requester's own export section as a private object via the storage port; the domain depends on the platform storage package (`@fixora/platform-storage`) for that port.

# Amendment 2026-11-15: FIX-TECH-006 (the technician property context)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. It adds no table and no event and chooses no value.

- **The technician property context (section 8).** The existing query named in the manifest is built, taking a property id and an optional equipment id: the technician projection of the twin. It returns the case's equipment (category, model and serial from its current identifier facts, or `null`), the categories of the property's systems and the current facts (any status but `SUPERSEDED`) whose attribute is on a governed allowlist. It returns no address, no household, no identifier of any record, no provenance, no actor and no dispute detail. The allowlist (`technicianFactAllowlist`, composition configuration) is **empty** until the founder names the attributes (OD-W4-16), so no fact is served. An unknown or archived property answers `HOME_PROPERTY_NOT_FOUND`, which the API composition turns into the same refusal as a request that is not the caller's. The route that authorises the read is Marketplace Fulfillment's (access follows the live assignment).

# Amendment 2026-11-26: a home's market after a coverage change (FIX-VS-004 finding 1)

Recorded under the delegated authority of the engineering lead for spec amendments, following the FIX-VS-004 Staging run of 2026-11-26 (`docs/implementation/FIX-VS-004-plan.md` section 10.6, finding 1); the text above is unchanged and reads together with it. It amends FIX-HOME-006 plan decision D2. It adds no table, no event and no command, and chooses no value. Record: `docs/implementation/home-market-after-coverage-change-plan.md`.

- **The coverage command (section 7).** `UpdateServiceRegionCoverage`: after the new list is stored, in the same transaction, every property with no market, not `ARCHIVED`, whose United States address ZIP the region now covers is given the region's market, when that market is `ACTIVE` and of the address country (the rule `CreateProperty` and `UpdatePropertyAddress` apply). A property that already has a market keeps it: a coverage change never changes or clears a recorded market. Before this amendment a home created before its ZIP was covered kept no market for good, so no booking could be offered for it. Re-applying a region's current list reaches such a home: the replacement is recorded as the next coverage version and audited as before.
- **Ordering (section 13).** A coverage change takes a transaction-scoped advisory lock on the lock bucket of each ZIP it adds (at most 1,024 keys), and `CreateProperty` and `UpdatePropertyAddress` take the shared lock on their address ZIP before any property row lock, so a home created or moved into a ZIP while a coverage change of that ZIP is uncommitted still ends with the market. Candidate homes are locked in `created_at, id` order, the order of the homeowner's list read.
- **No event (section 9).** Unchanged: recording a market publishes no event. The market is derived data outside the Property aggregate (no version step), `PROPERTY_UPDATED` names address and status changes only, and no consumer holds a property's market; Marketplace Fulfillment reads it live when it decides a booking. The property's next event carries the new `market_id` in its envelope.
- **Audit (section 15).** Each market recorded this way writes one audit row, action `home.property.market.record`, resource the property, actor the administrator who replaced the coverage, before `{ market_id: null }` and after `{ market_id, service_region_id, coverage_version }`. Identifiers only: no ZIP code and no address part.
- **Not covered.** No command makes a market `ACTIVE` or creates a region; the requirement that adds one applies the same rule in it. A homeowner screen to edit an address is a client follow-up.

# Amendment 2026-11-27: completed-work learning (FIX-HOME-008)

Recorded under the delegated authority of the engineering lead for spec amendments, under OD-W7-08 (founder, round 19: record the data, compute no scores) and OD-W7-22 (lead-adopted, option A); the text above is unchanged and reads together with it. Record: `docs/implementation/FIX-HOME-008-plan.md`. It chooses no value: the retention period, who sees the history (OD-W7-09, read here on its placeholder C) and what happens to the person references on an account erasure (G-HOME-008-2, with OD-HOME-007-01) stay open. It records FIX-HOME-008 Part 1; technician-confirmed equipment facts are Part 2 (G-HOME-008-1).

- **Section 3, Owned entities.** `ServiceHistory` and `InstalledPartProjection` are read models built from events (invariant 6; ADR-0011 R2), never the authority for work-order truth. `ServiceHistory` is held in four insert-only tables: the property of a service request (`home.service_request_links`), one completed work order of the house (`home.service_history_entries`), finding references (`home.service_history_findings`) and outcomes (`home.service_history_outcomes`); `InstalledPartProjection` in `home.installed_part_projections`. Each row is keyed by the id of the record it projects and holds identifiers, closed codes, counts and instants only: never a finding's text, a part's description, make, model or serial number, an outcome summary, evidence, a price or an address. The request link also keeps the request's creator (`requester_user_id`, from `SERVICE_REQUESTED`), only so the read can return an entry to that creator alone. Each row records its source (`TECHNICIAN_CONFIRMED` for the technician's records; the work order as source reference), the source record's actor (the technician, or the staff user for an outcome), the source record's own instant, the consumed event and the recording consumer; a record's status (`CURRENT`, or `SUPERSEDED` with its successor) is derived on read from the supersession references, so nothing is updated and a superseded record is never erased (invariant 3).
- **Section 10, Consumed events.** `WORK_COMPLETED`: records the completed work order (consumer `home-intelligence.work-completed`).
- **Section 10, Consumed events.** `TECHNICIAN_FINDING_RECORDED`: records a reference to the finding, never its text (consumer `home-intelligence.technician-finding-recorded`).
- **Section 10, Consumed events.** `PART_INSTALLED`: records the installed part (consumer `home-intelligence.part-installed`).
- **Section 10, Consumed events.** `SERVICE_OUTCOME_RECORDED`: records the outcome code (consumer `home-intelligence.service-outcome-recorded`).
- **Section 10, Consumed events.** `SERVICE_REQUESTED` (Marketplace Fulfillment): records the property and the creator of the request, nothing else (consumer `home-intelligence.service-requested`). No Service Execution event names a property, and Home Intelligence may declare no port on Service Execution or Fulfillment, because both already depend on it (ADR-0011 S4): the property of a work order is found by joining its request to this link on read. Each consumer is idempotent and tolerates duplicate and out-of-order delivery (each record is inserted once under its own id; a different copy of a stored record is refused and reaches an operator through the runner's failure record). They write only these tables and change no `Property`.
- **Section 8, Query contract.** `ListServiceHistory`: the completed work of one property, newest first, in pages, each entry with its finding references, installed parts and outcomes and their statuses; no actor id and no text. The requesting user's internal id is a required input and the query returns only entries whose linked service request that user created (OD-W7-09 placeholder C, enforced in the query); an entry whose request link never arrived is never returned. An unknown or `ARCHIVED` property answers `HOME_PROPERTY_NOT_FOUND`. It is a composition-root read; the route that serves it (FIX-HO-015) authorises property access in the pipeline (ADR-0011 S5) and passes the principal's user id.
- **Equipment facts (section 5).** No technician-confirmed equipment fact is written from an event yet (FIX-HOME-008 Part 2 waits on G-HOME-008-1, whose recommended remedy is a new Service Execution event version, a catalog change): no structured equipment datum reaches Home Intelligence (a finding is free text; a part's make, model and serial are carried by no event and readable through no port), and a part names no Home equipment. OD-W7-22 option A is the rule when such data arrives; until then its placeholder holds ("no equipment fact is written from an event"), registered as G-HOME-008-1. No `PROPERTY_FACT_CONFIRMED`, `PROPERTY_FACT_SUPERSEDED` or `EQUIPMENT_IDENTIFIED` is published by these consumers.
- **Section 17, Failure model.** The consumers run in their own transaction after Service Execution committed; a failure retries and is then recorded for an operator (FIX-EVT-004), and never changes a work order. The audited fallback is the OD-W7-19 path: a named engineer re-drives the event; no `home` row is edited by hand.
- **Section 18, Security and privacy.** An archived property's completed work is still recorded (the history stays with the house, FD-14 statement 2) but not read. `actor_id` (on every table) and `requester_user_id` (on the request link) are pseudonymous person references: with the property and the instants they record which technician worked at which house and when, and who booked it. FD-14 statement 3 and ADR-0012 R3 keep such ids unchanged in audit and outbox rows; these tables are neither, so keeping them unchanged on an account erasure is the fail-closed placeholder of G-HOME-008-2 (rows kept, nothing erased), decided with OD-HOME-007-01 and counsel's FD-14 F-1 review; any other answer needs a migration relaxing the append-only triggers. The rows are property records, household-shared, outside a personal privacy export (FIX-ID-006 C10). They are retained under deferred classes until a period is named.

# Amendment 2026-11-27: warranty and maintenance records (FIX-HOME-009)

Recorded under the delegated authority of the engineering lead for spec amendments, under FD-13 (founder, round 19, OD-W7-04 option A: record only what the homeowner types in, labelled as theirs; show dates as entered; never say a repair is covered; nothing about insurance; the wording waits for counsel) and the open OD-W7-05 and OD-W7-10 (no schedule, no due state, no time-based job); the text above is unchanged and reads together with it. Record: `docs/implementation/FIX-HOME-009-plan.md`. It chooses no value: no interval, lead time, retention period or wording.

- **Section 3, Owned entities.** `Warranty` (`home.warranties`) and `MaintenanceRecord` (`home.maintenance_records`) are built, each its own insert-only aggregate outside the `Property` aggregate (no property version step). A warranty holds its subject (the property, one of its systems or one equipment item), the homeowner's provider name and the start and end dates exactly as entered (each optional); a maintenance record holds its subject, the date the homeowner says the work was done and their description. The text is user-provided and bounded (200 and 4000 characters); the provider name is single-line plain text, and the description may hold line feeds but no other control character. No column holds a coverage, active, expiring or expired state, a claim, an insurance field, a document, an interval or a due date. `MaintenanceSchedule` is **not built** (OD-W7-05 placeholder: no schedule is created). A part's warranty by `installed_part_id` is not offered while OD-W7-09 is open (G-HOME-009-2).
- **Section 5, Warranty state machine.** Not exercised. FD-13 statement 2 forbids a coverage statement, and every state past `UNKNOWN` is one, so no warranty state is stored or computed from the dates. A record's status is the fact status of its source: `REPORTED` when recorded (`USER_PROVIDED`), `SUPERSEDED` once a correction names it, derived on read; a superseded record is kept (invariant 3).
- **The command contract (section 7), no row added.** `RecordWarranty` and `RecordMaintenanceCompletion` are built for the household's own entries (household members with property access; `property.update` in the pipeline, ADR-0011 S5). They are written only through a household-role or grant path (ADR-0012 R17 (a)): an allow through a staff role (R17 (b)) is refused `AUTH_FORBIDDEN`, because an entry stored as `USER_PROVIDED` is shown as the household's (FD-13 statement 1; review M-1). Each also records a **correction**: a complete new entry naming its predecessor of the same property, which must not already be superseded (a record has at most one successor). Both take the property row `FOR SHARE` as their only lock and no ZIP advisory lock (they record no market). One audit row each, with ids and codes only. `CreateMaintenanceSchedule` stays unbuilt (OD-W7-05). Maintenance recorded on a completed job is not routed here: no event or projection carries maintenance detail (G-HOME-009-1).
- **Section 8, Query contract.** `ListWarranties`: one page of a property's warranty entries, newest first, superseded entries included with their successor, each as entered with its source and status; no actor id, no computed state. `USER_PROVIDED` reads as "entered by your household": members share the records and the read names no member, so it never says "you entered this". An unknown property answers `HOME_PROPERTY_NOT_FOUND`; an archived property's entries are still read.
- **Section 8, Query contract.** `ListMaintenanceRecords`: the same read for the property's maintenance records. `GetWarrantyStatus` and `GetMaintenanceDue` stay unbuilt (they would state coverage and due dates).
- **The published events (section 9), no row added.** `WARRANTY_RECORDED` v1 (aggregate `Warranty`) and `MAINTENANCE_COMPLETED` v1 (aggregate `MaintenanceRecord`) are registered: the record id, the property id, the subject, the source type, the status and the superseded record id; identifiers and closed values only, never the entered text or a date. `WARRANTY_EXPIRING` and `MAINTENANCE_DUE` stay `pending`.
- **Section 16, Background jobs.** `MaintenanceDueScan` and `WarrantyExpirationScan` stay unbuilt while OD-W7-05 and OD-W7-10 are open.
- **Section 18, Security and privacy.** The entries are property-linked personal content (CONFIDENTIAL). They describe the house and are household-shared, so they are outside a personal privacy export (FIX-ID-006 C10); on an account erasure they are kept with the house, the recording member's `actor_id` remaining a pseudonymous reference. Whether the entered text is that person's personal data, whether the author's export lists it and whether a homeowner may withdraw an entry is G-HOME-009-3 (with G-HOME-008-2, OD-HOME-007-01 and counsel's FD-14 F-1); until decided, rows are kept and the schema refuses UPDATE, DELETE and TRUNCATE. Retained under deferred classes (OD-W7-14). No server message carries warranty, coverage, insurance or advice wording (OD-W7-13).

# Amendment 2026-11-28: technician-confirmed equipment facts (FIX-SVC-008; FIX-HOME-008 Part 2)

Recorded under the delegated authority of the engineering lead for spec amendments, under OD-W7-08 (founder, round 19: record the technician-confirmed equipment facts, compute nothing), OD-W7-22 (lead-adopted, option A) and G-HOME-008-1 remedy (a) (owner, round 22); the text above is unchanged and reads together with it. It supersedes the "Equipment facts (section 5)" bullet of the amendment of 2026-11-27 (FIX-HOME-008). Record: `docs/implementation/FIX-SVC-008-plan.md`.

- **Invariant 2 (OD-W7-22 option A, clarified).** A technician-confirmed fact recorded by a consumer is the technician's confirmation: its actor is the technician (a `user`, the actor of the consumed `PART_INSTALLED` event), its source `TECHNICIAN_CONFIRMED`, its source reference the work order (`work_order:<id>`, a new reference kind), its observed time the part's installed instant; the consumer is the recording mechanism (the actor of its ledger and audit rows), never the fact's actor. A confirmation is still never attributed to a `system` actor.
- **Section 5, Fact state machine (supersession).** From a `PART_INSTALLED` version 2 event that names an equipment item, the part's make (attribute `manufacturer`, a plain fact), model (`identifier.model`) and serial (`identifier.serial`) are recorded through the FIX-HOME-003 operations, one save and one event per fact. With no current fact a new one is created; a current fact asserted `REPORTED`, `INFERRED` or `EXPECTED_TEMPLATE` (also while `DISPUTED`) is superseded by the technician's confirmation and stays readable, linked to its successor; a current fact asserted `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED` is never superseded by it: the same value writes nothing and another value reaches a person, except the producer's own correction: a part of the same work order that supersedes the part whose value the current fact holds, down the chain of corrections (Service Execution invariant 6; lead ruling, FIX-SVC-008 review, 2026-11-28). A replaced unit is kept as a superseded fact with its successor (FIX-HOME-001 OI-1 open). Nothing is computed.
- **Section 8, Query contract.** `ListEquipmentForTechnician` (input: the property id): the property's equipment items, every item's id and category key, and the systems' category keys, nothing else (no model, serial, fact, provenance or actor), for the technician who names the item a part was fitted to and for the Service Execution route that checks that name; an unknown or archived property is `HOME_PROPERTY_NOT_FOUND`. Read under the technician brief's access rule (FIX-TECH-006); for an unknown or STOPPED case the route shows the ids only, every category null and no system, as the brief (lead ruling 2026-11-29, FIX-SVC-008 review MINOR-A). **Decided 2026-11-29 (founder, round 31): G-SVC-008-1 option A** (`docs/01-business/founder-decisions/founder-round-31.md`); it replaces the placeholder of 2026-11-28 (a category only for the case's own equipment).
- **The published events (section 9), no row added.** `PROPERTY_FACT_CONFIRMED` v1 is registered and published once per confirmed fact (the fact, its status and source, subject and attribute key, the superseded fact and its previous status; never a value). `PROPERTY_FACT_SUPERSEDED` and `EQUIPMENT_IDENTIFIED` keep announcing `SupersedePropertyFact` and `IdentifyEquipment` only.
- **The consumed events (section 10), no row added.** `PART_INSTALLED` versions 1 and 2: the installed-part projection (consumer `home-intelligence.part-installed`) reads either and stores no identifier; the equipment facts (consumer `home-intelligence.part-installed-equipment-facts`) are written from version 2 only. A fact is written only when the equipment belongs to the property of the request linked to the work order (`home.service_request_links`, a cross-check that can only refuse); a version 1 event, no equipment, no identifiers or values already confirmed write none; nothing is backfilled.
- **Section 17, Failure model.** The consumer runs after Service Execution committed, in its own transaction, so a failure never rolls back the repair. A missing request link, a correction whose predecessor is not yet recorded or a malformed delivery is retried and then recorded for an operator (FIX-EVT-004); another property's or an unknown equipment, an archived property, a confirmed fact with another value, a value Home cannot store, a correction that moves to another equipment and a correction that leaves out a value its predecessor holds write one `home.equipment-fact.needs-person` audit row with the code (OD-W7-19's audited path). Each part leaves one ledger row (`home.part_equipment_fact_records`), so a redelivery writes nothing more.
- **Section 18, Security and privacy.** Make, model and serial number never reach a log line, an audit summary, a metric label or an error. The facts are property records like every Home fact (household-shared, outside a personal export, FIX-ID-006 C10); the technician's id on their provenance is the `created_by` of every confirmed fact (OD-HOME-007-01, G-HOME-008-2). The ledger holds no value and no person reference.

# Amendment 2026-12-01: the service-history route (FIX-HO-015)

Recorded under the delegated authority of the engineering lead for spec amendments, under FIX-HO-015 amendment A-1 and the open OD-W7-09 (read on its placeholder C, without evidence) and OD-W7-20 (placeholder B); the text above is unchanged and reads together with it. Record: `docs/implementation/FIX-HO-015-plan.md`. It adds no table, no event, no command and no permission key, and chooses no value.

- **The route of `ListServiceHistory` (section 8, Query contract; no query added).** `GET /api/v1/properties/{propertyId}/service-history` (operation `listServiceHistory`, query `after`: the previous page's `next_after`). It is authorised in the pipeline with `property.read` on the property (`visibleProperty`, ADR-0011 S5); a caller who may not read the property gets `404 HOME_PROPERTY_NOT_FOUND`, the same answer as an unknown id. The handler passes the principal's internal user id; the query's creator filter (OD-W7-09 placeholder C) is neither widened nor repeated.
- **The trade and the text are not Home's.** The route adds them by composition in the API layer (ADR-0011 R1, S4). The trade is `trade_code` from Marketplace Fulfillment's `getServiceRequest` (null for an unknown request). A finding's and a part's `description` and the outcome's `summary` come from Service Execution's existing household reads, with a `HOMEOWNER` viewer of the caller, which re-apply that domain's own creator and completed-work rules. A refusal (`SERVICE_ACTOR_NOT_PERMITTED`) leaves the text null; any other failure fails the read (`SERVICE_PORT_UNAVAILABLE`, 503; S6). Home's tables still hold no trade and no text (FIX-HOME-008 D-2). The response carries no price, estimate, payment, make, model, serial, actor or evidence field.

# Amendment 2026-12-28: the address for the assigned technician (OD-W4-09, recommendation A)

Built off, under the open decision OD-W4-09; the text above is unchanged and reads together with it. Plan: `docs/implementation/customer-disclosure-plan.md`.

- **Section 8, Query contract.** `GetServiceAddressForTechnician` (input: the property id): the current address as one line, or none when none is recorded, and nothing else of the home. An unknown or archived property answers `HOME_PROPERTY_NOT_FOUND`. It has no route. Marketplace Fulfillment asks it through its declared port, after it proved the assignment, and only where the switch of that decision is on.

# Amendment 2027-01-02: whether a property exists (FIX-RISK-005)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. No table, event, command, route or permission is added.

- **Section 8, Query contract.** `PropertyExists` (facade only) answers whether a property has an id, in any status, and nothing else of the home. The route that places a retention hold asks it.
