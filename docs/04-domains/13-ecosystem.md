# FIXORA
# Domain 13: Ecosystem Platform
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own partners, integrations, credentials references, external identifiers, webhook endpoints/deliveries, entitlements and normalized catalog references.

**Owning PostgreSQL schema:** `ecosystem`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `ecosystem` tables directly.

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
| `Partner` | `ecosystem` | Authoritative domain entity |
| `PartnerOrganization` | `ecosystem` | Authoritative domain entity |
| `Integration` | `ecosystem` | Authoritative domain entity |
| `IntegrationCredentialReference` | `ecosystem` | Authoritative domain entity |
| `ExternalIdentifier` | `ecosystem` | Authoritative domain entity |
| `WebhookEndpoint` | `ecosystem` | Authoritative domain entity |
| `WebhookDelivery` | `ecosystem` | Authoritative domain entity |
| `PartnerEntitlement` | `ecosystem` | Authoritative domain entity |
| `ExternalCatalogReference` | `ecosystem` | Authoritative domain entity |
| `SyncCheckpoint` | `ecosystem` | Authoritative domain entity |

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
Integration:
DRAFT -> CONFIGURED -> TESTING -> ACTIVE
                     \-> FAILED
ACTIVE -> DEGRADED -> ACTIVE
      -> DISABLED

WebhookDelivery:
PENDING -> SENT -> ACKNOWLEDGED
               \-> RETRYING -> FAILED_FINAL
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. External providers are accessed through adapters/normalized models.
2. Preserve external source, external ID, source version and last-synced time.
3. Webhook deliveries and inbound webhook processing are idempotent/deduplicated.
4. External outage normally does not corrupt or roll back core service workflows.
5. Secrets are referenced from secret management and not exposed in ordinary reads.
6. Partner entitlements constrain API/data access.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreatePartner` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ConfigureIntegration` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `TestIntegration` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ActivateIntegration` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `DisableIntegration` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `MapExternalIdentifier` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RegisterWebhookEndpoint` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `DeliverWebhook` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordInboundWebhook` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SyncExternalCatalog` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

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
| `GetPartner` | Query | Authorized projection/aggregate read |
| `GetIntegrationStatus` | Query | Authorized projection/aggregate read |
| `ResolveExternalIdentifier` | Query | Authorized projection/aggregate read |
| `GetPartnerEntitlements` | Query | Authorized projection/aggregate read |
| `GetWebhookDelivery` | Query | Authorized projection/aggregate read |
| `GetCatalogReference` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `PARTNER_CREATED` | v1 | Published after authoritative state change where applicable |
| `INTEGRATION_CONFIGURED` | v1 | Published after authoritative state change where applicable |
| `INTEGRATION_ACTIVATED` | v1 | Published after authoritative state change where applicable |
| `INTEGRATION_DEGRADED` | v1 | Published after authoritative state change where applicable |
| `INTEGRATION_DISABLED` | v1 | Published after authoritative state change where applicable |
| `EXTERNAL_IDENTIFIER_MAPPED` | v1 | Published after authoritative state change where applicable |
| `WEBHOOK_DELIVERY_FAILED` | v1 | Published after authoritative state change where applicable |
| `EXTERNAL_CATALOG_SYNCED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `Selected canonical events exposed to entitled partners.`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Secret/config platform.
- Partner-specific adapters.
- Trust/Identity for partner entitlement/auth where applicable.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `ecosystem`.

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

- `IntegrationSync`
- `WebhookDeliveryRetry`
- `CatalogSync`
- `PartnerHealthCheck`
- `ExternalIdentifierReconciliation`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Provider outage degrades integration and retries; core transactional workflow continues unless the external provider is itself required for that transaction.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Partner credentials/secrets are never returned after storage. Partner APIs are scoped, rate-limited, audited and data-minimized.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=ecosystem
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

Operations may invoke approved commands but MUST NOT directly edit `ecosystem` tables.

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

Early extraction candidate as partner count, webhook volume and integration-specific runtimes grow.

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

# Amendment 2026-11-28: FIX-ECO-001 (column contract and entity readings)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and correction W10-C8 (approved in founder round 24, 2026-11-27), when FIX-ECO-001 was planned (`docs/implementation/FIX-ECO-001-plan.md`, decisions D-1 to D-17). The text above is unchanged and reads together with this note. It records the columns section 3 leaves to the Data Architecture Specification (outline G-9) and adds no state, arrow, command, query or event.

- **Section 3, `Partner` and `PartnerOrganization` (outline A-6).** A `Partner` is the outside company Fixora connects to: the counterparty that integrations, entitlements, external identifiers and catalogue references belong to, with a stable key that labels its webhook path. A `PartnerOrganization` is an organization unit of one partner that can later be the scope of an organization grant for the partner's own people (ADR-0012 R8). No partner person, sign-in, role or membership exists (outline G-15).
- **Section 3, `IntegrationCredentialReference` (OD-W10-06 A).** A reference holds the name of the Railway variable that holds the secret, never the secret, with its purpose (outbound signing for one webhook endpoint, or inbound verification) and its rotation instants. A name is used by one reference only.
- **Section 3, what may be mapped (OD-W10-04 A; outline G-12).** An `ExternalIdentifier` maps a partner system's id to the partner itself or one of its organizations only. Mapping any other domain's record (a person, a home, a job) needs a new founder answer, an expand migration and an ADR-0017 erasure participant.
- **Section 3, `ExternalCatalogReference` (OD-W10-05 A).** Source, id, version and sync time only; no catalogue content.
- **Sections 4 and 13.** The concurrency-sensitive aggregates `Integration` (with its endpoints and credential references as children), `WebhookDelivery` and `PartnerEntitlement` carry an aggregate version; the records written by syncs are ordered by their sync time.
- **Section 6, invariants 3 and 6 in storage.** One delivery per event per endpoint; a delivery names an entitlement of its partner for its event type, and an entitlement or a delivery names only one of the eight events of section 9 (the test event and the health subset are FIX-ECO-004's, G-ECO-001-2).

# Amendment 2026-11-29: G-ECO-DEL-1 reporting half

Recorded under the owner's standing delegation for specification amendments (2026-11-03), on the shape founder round 31 decided for Service Execution and Operations. The text above is unchanged and reads together with this note. The note adds no entity, state, command, published event or table; it records the plan `docs/implementation/G-ECO-DEL-1-erasure-report-plan.md`.

- **Section 10, consumed events.** Ecosystem also consumes `ACCOUNT_ERASURE_REQUESTED` (Customer & Identity, v1), through one consumer, `ecosystem.erasure-held-report`, composed in `fixora-worker`.
- **What it does.** Once per account intent and generation it writes one `platform.audit_events` row (action `account-erasure.held`, resource `user`, report `account-erasure-held.v1`, `erased: 0`) naming every `ecosystem` table and its retention class, built from the retention registry at run time: a deferred class is `HELD` with its blocker, an active class `EXPIRES` with its window, both copied verbatim. It reads and writes no `ecosystem` row and publishes nothing.
- **What stays open.** The erasure half of G-ECO-DEL-1 (the counsel annex OD-W10-07 and the domain's retention rule). Ecosystem holds only staff user ids by reference and company data; if FIX-ECO-004 or a later change stores a payload that can carry personal text, a participant must erase or tombstone it. Account erasure is not activated for real users meanwhile (`docs/runbooks/account-erasure.md`).
