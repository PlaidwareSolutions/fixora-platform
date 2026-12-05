# FIXORA
# Data Architecture Specification
## Transactional, Object, Cache, Projection and Analytical Data Contracts

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Purpose

This specification defines how Fixora stores, owns, references, versions, protects, moves and evolves data across the initial Railway + Cloudflare deployment while preserving the Day-4 service-extraction path.

# 2. Data Categories

Fixora uses five data categories:

1. **Transactional system of record** - PostgreSQL.
2. **Unstructured/private objects** - Cloudflare R2.
3. **Ephemeral coordination/cache** - Redis.
4. **Operational projections/search** - initially PostgreSQL/Redis; dedicated search later if justified.
5. **Analytical/historical/model data** - initially event-derived PostgreSQL projections; warehouse/lake later.

# 3. PostgreSQL Ownership

One initial PostgreSQL cluster is a physical optimization. Logical ownership remains strict.

| Schema | Owner | Domain package |
|---|---|---|
| `identity` | Customer & Identity | `customer-identity` |
| `home` | Home Intelligence | `home-intelligence` |
| `diagnosis` | Diagnosis & AI | `diagnosis-ai` |
| `supply` | Marketplace Supply | `marketplace-supply` |
| `fulfillment` | Marketplace Fulfillment | `marketplace-fulfillment` |
| `service` | Service Execution | `service-execution` |
| `commerce` | Commerce | `commerce` |
| `risk` | Trust & Risk | `trust-risk` |
| `engagement` | Engagement | `engagement` |
| `growth` | Growth & Demand Orchestration | `growth` |
| `operations` | Operations | `operations` |
| `intelligence` | Intelligence Platform | `intelligence` |
| `ecosystem` | Ecosystem Platform | `ecosystem` |
| `platform` | Shared platform infrastructure | `platform/*` |

# 4. Cross-Domain Rule

A domain MUST NOT write another domain's schema.

Approved interaction:

```text
Domain A command
   |
   +--> Domain A repository
   |
   +--> public interface to Domain B when synchronous truth is required
   |
   +--> canonical event when asynchronous propagation is sufficient
```

Cross-schema SQL joins MAY be used only in explicitly approved read projections/operational reporting, never as a shortcut for ownership in command logic.

# 5. Identifier Standard

Use UUID-compatible globally unique internal IDs for business entities.

Rules:

- Internal ID is canonical.
- External provider/source IDs are separate columns/tables.
- IDs are opaque to clients.
- Never encode mutable business meaning in primary keys.
- Client-generated operation IDs are allowed for idempotent offline/retry workflows, not as authorization.

# 6. Common Column Standard

Mutable business records generally include:

```text
id
created_at
updated_at
version            # when optimistic concurrency is required
```

Use explicit business timestamps:

```text
occurred_at
effective_at
approved_at
completed_at
cancelled_at
expires_at
```

Do not overload `updated_at` as business history.

# 7. Versioned / Immutable Concepts

Use immutable version records for:

- Scope versions
- Estimate versions
- Policy versions
- Prompt/model/rule versions
- Message template versions
- Campaign versions
- Material configuration where historical reproduction is required

Once referenced by an executed business decision, a version SHOULD NOT be edited in place.

# 8. Provenance Standard

Home/Digital Twin and AI-derived facts require provenance.

Minimum provenance fields:

```text
source_type
source_reference
observed_at
recorded_at
confidence
status
created_by
supersedes_reference
```

Source types:

```text
USER_PROVIDED
DOCUMENT_EXTRACTED
BUILDER_TEMPLATE
MANUFACTURER_DATA
PARTNER_DATA
AI_INFERRED
HUMAN_REVIEWED
TECHNICIAN_CONFIRMED
SYSTEM_DERIVED
```

# 9. Data Classification

At minimum classify data as:

```text
PUBLIC
INTERNAL
CONFIDENTIAL
RESTRICTED
```

Examples:

- Public marketing content: PUBLIC.
- Ordinary operational metrics: INTERNAL.
- Customer contact/property data: CONFIDENTIAL.
- Credentials, claims evidence, sensitive media, secrets: RESTRICTED.

Classification drives logging, caching, export, retention and access.

# 10. Referential Integrity

Within a domain schema, use database foreign keys where they strengthen invariants without harming lifecycle design.

Across domain boundaries:

- Store referenced domain ID.
- Do not assume a permanent cross-schema foreign key is required.
- Validate existence/eligibility through domain contract where command correctness depends on it.
- Event consumers tolerate referenced entity lifecycle changes.

This preserves future service extraction.

# 11. Transaction Standard

Transactions normally remain within one domain plus `platform.outbox_events` and approved audit/idempotency rows.

Example:

```text
BEGIN
  update service.work_orders
  insert service.scope_versions
  insert platform.outbox_events
  insert platform.audit_events
COMMIT
```

Avoid distributed transactions.

# 12. Outbox Tables

`platform.outbox_events` minimum:

```text
id
event_type
event_version
aggregate_type
aggregate_id
payload_json
metadata_json
occurred_at
recorded_at
published_at
attempt_count
last_error
correlation_id
causation_id
market_id
```

Indexes:

- unpublished/recorded time
- aggregate ID
- event type/time
- correlation ID

# 13. Idempotency Table

`platform.idempotency_records`:

```text
idempotency_key
operation
actor_id
request_hash
status
result_reference
response_snapshot_or_hash
created_at
expires_at
```

Unique key SHOULD include operation namespace to prevent accidental collision.

# 14. Audit Table

`platform.audit_events`:

```text
audit_id
actor_type
actor_id
action
resource_type
resource_id
before_summary
after_summary
reason
request_id
correlation_id
occurred_at
network/device_context_if_appropriate
```

Audit is append-oriented.

# 15. Soft Delete

Do not apply soft delete universally.

Use:

- Status/closure for business lifecycle.
- Hard delete for safe ephemeral data.
- Tombstone/soft delete where referential history, recovery or legal policy requires it.
- Privacy deletion/anonymization workflow where required.

# 16. R2 Object Architecture

Private prefixes:

```text
diagnostics/{diagnostic_case_id}/original/
diagnostics/{diagnostic_case_id}/frames/
diagnostics/{diagnostic_case_id}/audio/
diagnostics/{diagnostic_case_id}/processed/

properties/{property_id}/equipment/
properties/{property_id}/receipts/
properties/{property_id}/manuals/
properties/{property_id}/documents/

work-orders/{work_order_id}/before/
work-orders/{work_order_id}/after/
work-orders/{work_order_id}/scope-change/
work-orders/{work_order_id}/completion/

contractors/{contractor_id}/credentials/
contractors/{contractor_id}/insurance/
technicians/{technician_id}/credentials/
claims/{claim_id}/evidence/
exports/privacy/
```

# 17. Object Metadata

PostgreSQL owns object metadata:

```text
asset_id
owner_domain
owner_entity_type
owner_entity_id
bucket
object_key
content_type
size_bytes
checksum
classification
retention_policy
deletion_status
uploaded_by
uploaded_at
verified_at
processing_status
```

Authorization MUST use metadata/domain access, not object-key obscurity.

# 18. Signed Upload/Read

Upload:

```text
client -> API authorization -> metadata row -> short-lived signed upload
-> R2 -> confirmation -> event/job
```

Read:

```text
client -> API authorization -> short-lived signed read or protected delivery
```

Never make sensitive buckets public for convenience.

# 19. Redis Data Contract

Redis is reconstructible and non-authoritative.

Allowed:

- BullMQ
- Rate limits
- Locks
- Short caches
- Temporary presence/location
- SSE fanout assistance
- Staff sign-in sessions, sealed and expiring with the session (ADR-0022)

Prohibited as sole truth:

- Payment
- Scope approval
- Work order
- Consent
- Technician eligibility
- Claims

# 20. Cache Keys

Namespace:

```text
fixora:{environment}:{purpose}:{entity}:{<built-in function id>}:{version?}
```

Cache entries require explicit TTL/invalidation strategy.

Do not cache authorization-sensitive data without considering revocation latency.

# 21. Queue Persistence

BullMQ is operational delivery state, not business truth.

Important async intent is recoverable from:

- Outbox
- Domain state
- Provider event table
- Job failure records

# 22. Search

Initial operational search uses PostgreSQL indexes/read projections.

Introduce dedicated search only when fuzzy/cross-domain/search volume justifies it.

Search index is eventually consistent and never authoritative.

# 23. Geospatial Data

Represent:

```text
Country -> State/Jurisdiction -> Market -> ServiceRegion -> Community -> GeoCell
```

Store normalized coordinates and zone references where required.

A later spatial extension/service may be adopted by ADR.

# 24. Analytical Evolution

Initial:

```text
canonical events -> PostgreSQL projections -> operational dashboards
```

Growth:

```text
canonical events/change pipeline
   -> warehouse
   -> historical object/lake data
   -> model/evaluation datasets
```

Analytics cannot mutate transactional truth.

# 25. Privacy Deletion and Export

The data platform must support:

- Data subject/account export.
- Account deletion workflow.
- Media deletion.
- Consent/preference history handling.
- Legal/claim hold.
- Retention-based cleanup.
- De-identification where deletion conflicts with required financial/audit records.

Exact retention durations remain legal/policy decisions.

# 26. Backup and Recovery

PostgreSQL:

- Automated backups.
- PITR if selected/supported.
- Restore tests.
- Backup retention policy.
- Production recovery runbook.

R2:

- Lifecycle/retention rules.
- Controlled deletion.
- Evidence/legal hold where required.

Redis:

- Reconstructible; business continuity does not depend on perfect Redis restore.

# 27. Migration Standard

Use expand/migrate/contract:

```text
add compatible structure
deploy dual-compatible code
backfill
switch reads/writes
verify
remove old structure later
```

Large backfills run as observable jobs.

# 28. Environment Isolation

Development, staging and production use isolated:

- PostgreSQL
- Redis
- R2 namespace/bucket strategy
- Provider credentials
- Webhooks
- Secrets
- Observability labels

Production data is not casually copied downward.

# 29. Data Access in Code

Repositories are domain-private.

Approved package pattern:

```text
domains/<domain>/
  application/
  domain/
  infrastructure/
    repositories/
  contracts/
```

No generic `db` package may become a backdoor for cross-domain writes.

# 30. Initial Physical Database Scaling

Prefer:

1. Query/index tuning.
2. Connection pooling.
3. Vertical scaling.
4. Read projections.
5. Archival/analytics separation.
6. Domain database extraction only with ADR.

Do not prematurely shard.

# 31. Data Quality

Critical records SHOULD expose validation/reconciliation signals.

Examples:

- Duplicate external identifier.
- Missing provenance.
- Stale credential projection.
- Orphaned object metadata.
- Provider/ledger mismatch.
- Event projection lag.

# 32. Claude Data Rules

Claude MUST identify data owner before adding a table/column.

Claude MUST NOT:

- Add a cross-domain write.
- Put binary media in PostgreSQL.
- Make Redis authoritative.
- Edit immutable historical versions.
- Add unclassified sensitive local/client storage.
- Add a new database technology without ADR.

# 33. Definition of Done

Data architecture is implemented when schema ownership, migrations, outbox, idempotency, audit, R2 metadata, Redis namespaces, backup/restore, privacy workflows and architecture tests are present and documented.

# Amendment 2026-11-24: money (ADR-0018)

Recorded as ADR-0018's consequence ("The Data Architecture Specification gains a dated note referencing this ADR ... made when this record is accepted"; `docs/adr/ADR-0018-money-representation.md`, accepted by the owner on 2026-11-24), and made by FIX-COM-001, the first requirement after acceptance. The text above is unchanged and reads together with this note.

- **Amount columns (ADR-0018 M-4 to M-6).** An amount is `bigint NOT NULL`, named `<meaning>_minor`, a whole number of the currency's minor units, bounded by a named CHECK to ±9,007,199,254,740,991; never `integer`, `numeric`, `real`, `double precision` or `money`. A row holding amounts carries one `currency text NOT NULL` column with a format CHECK (`^[A-Z]{3}$`) and a separately named `<table>_currency_supported` CHECK. A child record that must share its parent's currency references the parent by `(parent_id, currency)`. Amounts are non-negative magnitudes except where the record is itself a difference, and each signed column's comment states its meaning of positive.
- **Reading amounts (M-8).** A repository reads an amount column as text (`amount_minor::text`) and builds the `Money` value of `@fixora/money`; it never relies on a driver-wide type parser.
- **Enforcement.** The architecture rule `ARCH_MONEY_COLUMN_TYPE` checks every migration (FIX-COM-001). The first schema under these rules is `commerce` (migration `0055`).

# Amendment 2026-11-28: the `ecosystem` columns (FIX-ECO-001)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and correction W10-C8 (founder round 24, 2026-11-27); outline G-9 notes that this specification had no Ecosystem section although the Ecosystem specification defers its columns here. The text above is unchanged and reads together with this note.

- **Where the contract is.** The columns, keys, indexes and classifications of the eleven `ecosystem` tables are those of migration `0094_ecosystem-foundation.sql` (number allotted by the lead at merge) and decisions D-4 to D-17 of `docs/implementation/FIX-ECO-001-plan.md`.
- **Secrets (section 9).** No `ecosystem` column holds a credential, key or signing secret, and none is `bytea`, `json` or `jsonb`. A credential reference holds the name of a Railway variable in a fixed `INTEGRATION_SECRET_` format and is classified CONFIDENTIAL; the secret itself stays a runtime variable (OD-W10-06 A).
- **Provider ids (section 5; Constitution section 14).** Partner-specific ids are metadata columns: an external id is unique only together with its partner and its source, and is never a primary or foreign key of an internal record.
- **Cross-domain references (section 10).** The only ids of other domains are the granting and revoking staff users on an entitlement and the canonical event a delivery carries, as bare identifiers with no foreign key.
- **Retention (section 25).** Every `ecosystem` table is a deferred class under OD-W10-07, never purged by a job and deleted only through the ADR-0017 erasure path.

# Amendment 2026-11-28: FIX-PLAT-009 (the staff read of the audit table)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 23 (OD-W8-08 option A: audit history is readable by administrators only and every read is itself logged; OD-W8-06 option A: personal detail only on an explicit logged reveal). The text above is unchanged and reads together with this note (`docs/implementation/FIX-PLAT-009-plan.md`, decisions D-1 to D-11).

- **Section 14, reading the audit table.** `platform.audit_events` has one production read, `listAuditEventPage` of `@fixora/platform-audit`: a keyset page of at most 50 rows, newest first, optionally narrowed by actor, resource, action and a time window. It returns identifiers, the action, the resource type and the time; an identifier only when it is a uuid. `reason`, `before_summary` and `after_summary` are never selected; a row states only whether each was recorded (OD-PLAT-009-01 open). The table stays append-only; the read changes no row.
- **Indexes.** Migration `0102` adds `(occurred_at, audit_id)`, `(actor_id, occurred_at, audit_id)` and `(resource_type, resource_id, occurred_at, audit_id)` on `platform.audit_events` and `(last_failed_at, id)` on `platform.job_failures`, all descending.
- **The job-failure table.** `platform.job_failures` gains the matching read, `listJobFailurePage` of `@fixora/platform-outbox`, with the same field rules.
- **Audit of the reads.** Each read through the API writes one audit row (`audit-event.list`, `job-failure.list`) in its own transaction, naming the reader, the validated filters and the row count.


# Amendment 2026-12-01: the `ecosystem` delivery columns and attention items (FIX-ECO-004)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), with the FIX-ECO-004 plan (`docs/implementation/FIX-ECO-004-plan.md`, decisions D-7, D-9, D-14). The text above is unchanged and reads together with this note. Migration `0121_ecosystem-deliveries-and-attention.sql` is expand only; its number is a placeholder that the lead allots at merge.

- **`webhook_deliveries`, five columns.**
  - `attempts_made`, `last_attempted_at` and `next_attempt_at`: the attempt is never uncounted, and the next attempt time is set exactly while the delivery is `RETRYING`.
  - `subject_integration_id` and `source_occurred_at`: what the partner body is rebuilt from. A composite key ties the integration to the delivery's own partner, and both columns are fixed once written.
  - No payload column exists, and no column is `json`, `jsonb` or `bytea` (G-ECO-DEL-1).
- **`ecosystem.attention_items`, a twelfth table (OD-W10-14 A).** Each row is an item needing a person: closed kinds and reason codes, and ids only. There is at most one open row per kind, subject and reason (one item per subject and reason), and the table is append only. It is INTERNAL, under the deferred retention class `ecosystem-attention-item`.
- **Closed lists.** `WEBHOOK_TEST` is added to the entitlement-key and delivery event-type checks. Each check was dropped and re-added as a superset of the old one.

# Amendment 2026-12-01: the resolution of `ecosystem.attention_items` (FIX-ECO-005)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), with the FIX-ECO-005 plan (`docs/implementation/FIX-ECO-005-plan.md`, decisions D-3 to D-7). The text above is unchanged and reads together with this note; it narrows "append only" in the FIX-ECO-004 amendment. Migrations `0122_ecosystem-attention-resolution.sql` and `0123_identity-ecosystem-attention-permissions.sql` are expand only; their numbers are placeholders that the lead allots at merge.

- **One resolution update.** `attention_items` gains `resolved_at`, `resolved_by` (the staff user, by reference) and `resolution_code` (an opaque upper-case code), all three or none. A guard trigger admits exactly one UPDATE per row, from unresolved to resolved with every other column unchanged (`attention_items_resolved_once`). A second resolution, any other change, DELETE and TRUNCATE stay refused.
- **The open key is partial.** `attention_items_open_key` is unique on `(kind, subject_id, reason_code)` `WHERE resolved_at IS NULL`: at most one open item per kind, subject and reason, and a resolved item can be raised again. The raise uses an unnamed `ON CONFLICT DO NOTHING`, which matches the full key of 0121 and the partial key of 0122 alike.
- **The list index.** `attention_items_open_list_idx` on `(created_at, id)` `WHERE resolved_at IS NULL` serves the staff list of open items, keyset paged.

# Amendment 2026-12-01: FIX-MGMT-013 (a second read of the audit table)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 31 (OD-PLAT-009-01 option A). The text above, including the FIX-PLAT-009 amendment, is unchanged and reads together with this note (`docs/implementation/FIX-MGMT-013-plan.md`, D-2, D-4).

- **Section 14, reading the audit table.** `platform.audit_events` has a second production read, `revealAuditEventText` of `@fixora/platform-audit`: one row's `reason`, `before_summary` and `after_summary` by its id, for the per-row reveal of a `platform_admin` (`audit-event.reveal`). Each reveal writes one audit row naming the row, the revealer, the reason given and which fields were shown, never their text. The list read may now be narrowed by a resource type alone (the existing `audit_events_resource_idx` leads with it). The table stays append-only; neither read changes a row.
