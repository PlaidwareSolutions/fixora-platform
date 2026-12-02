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

# Amendment 2026-12-01: FIX-ECO-003 (state machines; ambiguities A-1 and A-2)

Proposed with the FIX-ECO-003 plan (`docs/implementation/FIX-ECO-003-plan.md`, decisions D-3 to D-8) under the owner's standing delegation for specification amendments (2026-11-03) and correction W10-C8 (approved in founder round 24, 2026-11-27), adopting the engineering-recommended readings (the owner's standing rule); the lead ratifies or overturns it at the review of FIX-ECO-003. The text above is unchanged and reads together with this note. It adds the arrows below to section 5, names the command of every arrow, and records what `SENT` and `ACKNOWLEDGED` mean. It adds no state, no table and no event.

```text
Integration:
TESTING -> FAILED
FAILED -> CONFIGURED
FAILED -> TESTING
DEGRADED -> DISABLED
DISABLED -> CONFIGURED

WebhookDelivery:
RETRYING -> SENT
SENT -> FAILED_FINAL
PENDING -> FAILED_FINAL
```

- **Section 5, `Integration` (A-1).** The `FAILED` branch leaves `TESTING` only: `FAILED` means a test did not pass; a configuration the command refuses moves nothing. The ways out of `FAILED` are a reconfiguration (`FAILED -> CONFIGURED`) and a retest (`FAILED -> TESTING`). `DEGRADED -> DISABLED` exists (a misbehaving partner is switched off without first being recovered). `DISABLED -> CONFIGURED` exists, so a disabled integration comes back only through a new test and an activation; nothing moves a disabled integration straight to `ACTIVE`. Nothing else is added (no arrow into `DISABLED` from a state that never operated, no arrow out of `ACTIVE` to `TESTING`).
- **The command of each `Integration` arrow (sections 5 and 7).** `ConfigureIntegration`: `DRAFT`, `FAILED` or `DISABLED` to `CONFIGURED`. `TestIntegration`: `CONFIGURED` or `FAILED` (the retest) to `TESTING`, and `TESTING -> FAILED` when the test answer is not a pass. `ActivateIntegration`: `TESTING -> ACTIVE`, only on a passed test (the partner's answer says healthy; an ambiguous or failed probe never activates). New staff commands, added to section 7 by this note: `DegradeIntegration` (`ACTIVE -> DEGRADED`), `RecoverIntegration` (`DEGRADED -> ACTIVE`) and `RotateIntegrationCredential` (a credential reference added or retired under the integration version; no state moves). `DisableIntegration`: `ACTIVE` or `DEGRADED` to `DISABLED`.
- **Section 5, `WebhookDelivery` (A-2).** `SENT` means an attempt was made: the request may have reached the partner. `ACKNOWLEDGED` means the partner's own confirmed answer to an attempt: a 2xx within the transport's deadline and body cap (OD-W10-09 A; FIX-ECO-006 plan D-8). A timeout, a lost or invalid answer and any answer the rules cannot classify are ambiguous and **never** `ACKNOWLEDGED`: the delivery is retried with the same delivery id while the retry setting allows (`SENT -> RETRYING`), and ends `FAILED_FINAL` otherwise (Constitution section 23). `RETRYING -> SENT` is the retry itself. `SENT -> FAILED_FINAL` ends an attempt the partner definitely refused, or the last attempt the retry setting allows, without a fabricated `RETRYING` entry. `PENDING -> FAILED_FINAL` is a pre-send refusal (the destination guard, a missing signing secret, or a delivery that is not deliverable because its integration does not operate or its entitlement is not current): nothing is sent, no attempt is counted, and a delivery refused because the integration is disabled leaves no receipt marker. `RETRYING -> FAILED_FINAL` is the same refusal at a retry.
- **The command of each `WebhookDelivery` arrow.** `DeliverWebhook` makes the first attempt (`PENDING -> SENT`, or `PENDING -> FAILED_FINAL` before sending) and records the answer (`SENT` to `ACKNOWLEDGED`, `RETRYING` or `FAILED_FINAL`); the `WebhookDeliveryRetry` job makes each retry (`RETRYING -> SENT`, or `RETRYING -> FAILED_FINAL` before sending) and records its answer the same way.
- **`FAILED_FINAL` and `ACKNOWLEDGED` are terminal.** Nothing leaves `FAILED_FINAL` by automation or by any arrow; every entry into it is flagged for a person, who acts through the governed, audited resolution of OD-W10-14 A (FIX-ECO-004, FIX-ECO-005), not by moving the delivery.
- **Section 17, read strictly (OD-W10-11 A).** "Provider outage degrades integration and retries": an outage is recorded and deliveries retry, but the integration moves to `DEGRADED` (or back to `ACTIVE`) automatically only under a named, versioned policy value; until one is named, only a staff command degrades, recovers or disables. No automation disables an integration.
- **Section 6, the invariants as rules.** A `DISABLED` integration, or one that never operated, delivers nothing and accepts no inbound event (only `ACTIVE` and `DEGRADED` operate). A delivery is created, and each attempt made, only under a current (never revoked) entitlement of its partner for its event type; a revocation stops the next attempt (invariant 6; OD-W10-12 A). A partner's answer moves only the delivery, never the integration, and no other domain depends on Ecosystem state (invariant 4). An ordinary read never holds a secret or a credential variable name (invariant 5).

# Amendment 2026-12-01: FIX-ECO-002 (commands, queries and the staff routes; A-5)

Proposed with the FIX-ECO-002 plan (`docs/implementation/FIX-ECO-002-plan.md`, decisions D-1 to D-17) under the owner's standing delegation for specification amendments (2026-11-03), adopting the engineering-recommended readings (the owner's standing rule); the lead ratifies or overturns it at the review of FIX-ECO-002. The text above is unchanged and reads together with this note. It adds commands and queries the sections name only by implication, two columns and no table, state or event.

- **Section 7, Command contract.** `CreateIntegration` (Mutation) creates a `DRAFT` integration of a partner through a named adapter: section 5 starts at `DRAFT` and no command of section 7 creates one.
- **Section 7, Command contract.** `RetireWebhookEndpoint` (Mutation) writes an endpoint's retirement once, under the integration version; it is refused while an unretired outbound credential reference names the endpoint.
- **Section 7, Command contract.** `GrantPartnerEntitlement` (Mutation) grants a partner one key of the closed entitlement list with an opaque reason code and the staff member who acted (OD-W10-12 A); at most one entitlement per partner and key is current.
- **Section 7, Command contract.** `RevokePartnerEntitlement` (Mutation) revokes a current entitlement under its version, with an opaque reason code and the staff member who acted.
- **Section 7, Command contract.** `DegradeIntegration` (Mutation), named by the FIX-ECO-003 amendment above (`ACTIVE -> DEGRADED` by staff), listed here so the manifest transcribes it.
- **Section 7, Command contract.** `RecoverIntegration` (Mutation), named by the FIX-ECO-003 amendment above (`DEGRADED -> ACTIVE` by staff).
- **Section 7, Command contract.** `RotateIntegrationCredential` (Mutation), named by the FIX-ECO-003 amendment above: a credential reference added or retired under the integration version; on an operating integration the added name must resolve and no purpose is left without an unretired reference.
- **The `TestIntegration` reading (section 7).** The connection test is made through the partner port before any row is written, and its classified answer is stored on the integration (`last_test_outcome`: `PASSED`, `REFUSED` or `AMBIGUOUS`, with `last_tested_at`). Anything but a healthy answer leaves the integration `FAILED`; an ambiguous answer is never a pass. `ActivateIntegration` activates only on a stored `PASSED`. `DeliverWebhook` is built by FIX-ECO-004.
- **The `RecordInboundWebhook` reading (section 7; OD-W10-10 A).** The record of a verified inbound event is the ingress receipt marker (the deduplication by the partner's event id), the row of this schema it changes (with its provenance) and one audit row naming the outcome; no payload is stored. Two inbound types exist: `external_identifier.synced` (a new source version of a mapping staff made) and `catalog_reference.synced` (a catalogue reference). Any other type, a malformed body or an unknown mapping is recorded `REJECTED` and answered normally.
- **Section 8, Query Contract.** `ListPartners` (Query) returns partners keyset paged by id, at most 50 a page (A-5).
- **Section 8, Query Contract.** `ListIntegrations` (Query) returns integrations, optionally one partner's, keyset paged by id, at most 50 a page (A-5).
- **Persistence (section 12), two columns, expand only.** `integrations.last_test_outcome` and `last_tested_at` (both or neither); `webhook_endpoints.retired_at` (written once, not before creation; the append-only trigger becomes a guard that fixes every other column; DELETE and TRUNCATE stay refused).
- **Client mapping (section 21).** The staff routes are `/api/v1/manage/partners...` and `/api/v1/manage/integrations...` (OD-W10-08 A: no partner-facing API); every route needs the staff session rules and every mutation a recent sign-in (OD-W10-13 A); the permissions are seven `ecosystem.*` platform keys held by `platform_admin` only.

# Amendment 2026-12-01: FIX-ECO-004 (events, delivery consumers and jobs; A-3, A-4)

Proposed with the FIX-ECO-004 plan (`docs/implementation/FIX-ECO-004-plan.md`, decisions D-1 to D-20) under the owner's standing delegation for specification amendments (2026-11-03), adopting the engineering-recommended readings (the owner's standing rule); the lead ratifies or overturns it at the review of FIX-ECO-004. The text above is unchanged and reads together with this note. It adds one table, five columns, one entitlement key and the jobs' readings; it adds no state and no canonical event.

- **Section 9, Published canonical events.** No event is added. The eight events are registered at version 1, with their schemas under contracts/events/ecosystem, and written through the transactional outbox in the transaction of the state change they announce. Payloads hold identifiers, closed codes and instants only. The delivery failure event is written for every move into the final failed state (a refusal before sending, a partner's refusal, or the attempts used up).
- **Section 10, Consumed events (A-3; OD-W10-04 A).** "Selected canonical events exposed to entitled partners" reads as the integration-health subset: `INTEGRATION_ACTIVATED`, `INTEGRATION_DEGRADED`, `INTEGRATION_DISABLED`. One consumer for each creates one `PENDING` delivery per unretired endpoint of every operating integration of the event's own partner, only under that partner's current entitlement for the key, read in the consumer's transaction. A consumer never calls a partner. No other event is exposed.
- **The test event (A-3; G-ECO-001-2).** `WEBHOOK_TEST` is added to the entitlement keys and the delivery event types. It is a partner-contract event only and never canonical. Its producer is a later requirement's (plan D-5).
- **The partner contract (A-4).** The signed body is the partner webhook contract version 1 (`contracts/schemas/partner-webhooks/partner-webhook.v1.schema.json`): `contract`, `contract_version`, `delivery_id`, `event_id`, `event_type`, `occurred_at`, `data { partner_id, integration_id }`. The body is rebuilt from the delivery's typed columns on every attempt, so the same bytes are signed each time. The partner contract has its own version, independent of the internal one.
- **Section 16, Jobs.** The six jobs run on an integration lane of their own inside `fixora-worker` (OD-W10-16 A): one unit at a time per integration and at most four integrations at once, every partner call under the FIX-ECO-006 deadline. The delivery jobs read fairly per integration (at most ten due rows of each in a run, every integration's first before any integration's second) and never read the deliveries of an integration whose adapter is not composed, so one partner's backlog cannot starve another.
  - `DeliverWebhook` and `WebhookDeliveryRetry` attempt in the FIX-ECO-003 D-4 order: the gate before the call, recording never gated, the answer through `deliveryAnswerStep`, the retry after the FIX-ECO-006 backoff.
  - `PartnerHealthCheck` probes each operating integration.
  - `IntegrationSync` checks that this deployable can serve each operating integration: every credential reference resolves, and every endpoint has a signing reference.
  - `CatalogSync` reads one page of each catalogue feed staff synced before.
  - `ExternalIdentifierReconciliation` finds a subject mapped by more than one external id of one source.
  - No job moves an integration (OD-W10-11 A). A finding is an attention item.
- **Section 19, Ops fallback (OD-W10-14 A).** Each item needing a person is one row of `ecosystem.attention_items`: a delivery that ended `FAILED_FINAL`, or a job finding. A row holds a closed kind, a closed reason code and ids only. There is at most one open row per kind, subject and reason (one item per subject and reason), and the table is append only. The staff list and the resolution are FIX-ECO-005's.
- **Persistence (section 12), expand only.**
  - `webhook_deliveries` gains these columns:
    - `attempts_made`, `last_attempted_at` and `next_attempt_at`: the next attempt time is set exactly while the delivery is `RETRYING`.
    - `subject_integration_id` and `source_occurred_at`: what the body is rebuilt from. The integration must belong to the delivery's own partner, and both columns are fixed once written.
  - `ecosystem.attention_items` is a new table, with a deferred retention class (`ecosystem-attention-item`).
  - No payload column exists. No stored value can carry personal text (G-ECO-DEL-1).

# Amendment 2026-12-01: FIX-ECO-005 (the OD-W10-14 list and resolution)

Proposed with the FIX-ECO-005 plan (`docs/implementation/FIX-ECO-005-plan.md`, decisions D-1 to D-14) under the owner's standing delegation for specification amendments (2026-11-03), adopting the engineering-recommended readings (the owner's standing rule); the lead ratifies or overturns it at the review of FIX-ECO-005. The text above is unchanged and reads together with this note. It adds one command, one query and three columns; it adds no state and no event.

- **Section 7, Command contract.** `ResolveAttentionItem` (Mutation) records once that a person resolved an item needing one: the instant, the staff member who acted and an opaque upper-case resolution code. It moves no delivery, integration or entitlement and writes no event. A second resolution of the same item is refused. Staff who want an integration moved use that move's own command.
- **Section 8, Query Contract.** `ListAttentionItems` (Query) returns the attention items in one state (open by default, or resolved), keyset paged, at most 50 a page. It returns ids, closed kinds and codes, and instants. It does not return the resolving staff member.
- **Section 19, Ops fallback (OD-W10-14 A).** At most one open row exists per kind, subject and reason; a resolved row may be raised again as a new open row. A row is never deleted. Its only change is the one resolution write.
- **Persistence (section 12), expand only.** `attention_items` gains `resolved_at`, `resolved_by` and `resolution_code` (all three or none, written once). The unique key on kind, subject and reason becomes partial on unresolved rows.
- **Client mapping (section 21).** The routes are `GET /api/v1/manage/integrations/attention-items` and `POST /api/v1/manage/integrations/attention-items/{id}/resolve`. Each needs the staff session rules, and the resolution also needs a recent sign-in (OD-W10-13 A). The permissions are two `ecosystem.attention-item.*` platform keys held by `platform_admin` only.

# Amendment 2026-12-01: FIX-MGMT-009 Part 2 (the test delivery; the FIX-ECO-004 D-5 hand-off)

Proposed with the FIX-MGMT-009 plan (`docs/implementation/FIX-MGMT-009-plan.md`, section 7, decisions P2-D1 to P2-D5) under the owner's standing delegation for specification amendments (2026-11-03), adopting the engineering-recommended readings (the owner's standing rule); the lead ratifies or overturns it at the review of FIX-MGMT-009. The text above is unchanged and reads together with this note. It adds one command; it adds no state, no event, no table and no permission.

- **Section 7, Command contract.** `SendTestDelivery` (Mutation) is the only producer of a `WEBHOOK_TEST` delivery. A staff member names one unretired endpoint of an operating integration (`ACTIVE` or `DEGRADED`). The command reads the partner's current `WEBHOOK_TEST` entitlement `FOR SHARE` in its transaction, as the delivery consumers do, and creates one `PENDING` delivery through the delivery repository under `assertDeliveryCreatable`, with one audit row (`ecosystem.webhook-test.requested`). The delivery's `source_event_id` is a fresh id for each action, `subject_integration_id` is the integration under test and `source_occurred_at` is the instant of the action. No event is written: `WEBHOOK_TEST` stays a partner-contract event only. It moves no integration version, so it takes no expected version. Refusals: `ECOSYSTEM_DELIVERY_NOT_PERMITTED` (`INTEGRATION_NOT_OPERATING` or `ENTITLEMENT_NOT_CURRENT`) and `INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND` (an endpoint that is retired or another integration's), each before any row is written.
- **Section 16, Jobs.** Unchanged: the integration lane sends a test delivery like any other, with the gate before every attempt (a revoked entitlement or an integration that stopped operating stops it).
- **Client mapping (section 21).** The route is `POST /api/v1/manage/integrations/{id}/test-deliveries`, permission `ecosystem.integration.configure`, a staff power action. The entitlement and delivery routes publish `WEBHOOK_TEST` only at their `/v2` successors (`getPartnerEntitlementsV2`, `grantPartnerEntitlementV2`, `revokePartnerEntitlementV2`, `getWebhookDeliveryV2`, same keys). The version 1 routes are retired in place and never answer the key (API specification amendment of the same date).
