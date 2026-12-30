# FIXORA

# Day-4-Compatible Initial Deployment Specification
## Concrete Build Specification for Claude

**Document role:** This document converts the **Fixora Day-4 Target Architecture & Evolution Blueprint** into the exact initial physical deployment, repository, module, data, queue, storage, networking, CI/CD, security, observability, backup, and operational structure Claude should build first.

**Architecture strategy:** **Day-4 capable, Day-1 operable.**

**Infrastructure constraint:** Railway.com + Cloudflare.com.

**Authority:** This document is subordinate to the Day-4 Target Architecture & Evolution Blueprint and approved ADRs. If this document conflicts with the Blueprint, the Blueprint wins unless an explicit superseding ADR is approved.

---

# 1. How This Document Relates to App-Specific Specifications

This is a **platform-wide deployment specification**, not the detailed functional specification for each application.

It answers:

- What applications and backend processes exist initially?
- Where are they deployed?
- Which domain modules run where?
- How is the database organized?
- How are queues organized?
- How is R2 organized?
- How do applications communicate?
- How do environments, secrets, deployment, observability, backup, and recovery work?
- What boundaries must Claude preserve?

Separate app-specific specifications should be created **after this document** because they depend on this shared deployment foundation.

The next layer should contain at least:

```text
Homeowner App Specification
Technician App Specification
Operations App Specification
Contractor Portal Specification
Management Console Specification
```

Each app-specific specification will define:

- Routes/screens
- User journeys
- UI state
- API calls
- Authorization behavior
- Offline/retry behavior
- Notifications
- Error handling
- Accessibility
- Analytics
- App-specific acceptance criteria

Those app documents **must not redefine infrastructure or domain ownership**. They consume this specification.

Therefore the documentation stack is:

```text
Day-4 Target Architecture Blueprint
        |
        v
Initial Deployment Specification       <-- THIS DOCUMENT
        |
        +--> Homeowner App Spec
        +--> Technician App Spec
        +--> Operations App Spec
        +--> Contractor Portal Spec
        +--> Management Console Spec
        |
        +--> Domain Specifications
        +--> API/Event/Data Specifications
```

---

# 2. Initial Deployment Objective

The initial deployment must be production-capable enough to support:

1. Controlled homeowner onboarding.
2. Property Digital Twin creation.
3. Video-first diagnostic intake.
4. AI analysis with human review fallback.
5. Contractor/technician onboarding.
6. Matching and dispatch.
7. Technician scope validation.
8. Scope changes with customer approval.
9. Payment authorization/capture/payout flows.
10. Completion evidence.
11. Digital Twin updates.
12. Notifications.
13. Operations exception handling.
14. Growth/lifecycle foundations.
15. Audit, observability, and recovery.

The deployment should preserve clear Day-4 extraction seams without introducing unnecessary network complexity.

---

# 3. Initial Physical Topology

The recommended initial production topology is:

```text
                         INTERNET
                            |
                            v
+--------------------------------------------------+
|                  CLOUDFLARE                      |
| DNS | TLS | WAF | CDN | Turnstile | R2          |
+-------------------------+------------------------+
                          |
              +-----------+-----------+
              |           |           |
              v           v           v
       Homeowner PWA  Technician PWA  Operations Web
              \           |           /
               \          |          /
                +---------+---------+
                          |
                          v
+--------------------------------------------------+
|                    RAILWAY                       |
|                                                  |
|  +--------------------------------------------+  |
|  |               fixora-api                   |  |
|  |  13 domain modules + platform modules      |  |
|  +--------------------+-----------------------+  |
|                       |                          |
|        +--------------+--------------+           |
|        |                             |           |
|        v                             v           |
|   PostgreSQL                       Redis         |
|        |                             |           |
|        |                   +---------+---------+ |
|        |                   |                   | |
|        v                   v                   v |
|  fixora-worker       fixora-ai-worker     scheduler* |
+--------------------------------------------------+

* Scheduler may be logical within fixora-worker initially.
```

Recommended initial primary runtime resources:

| Resource | Platform | Purpose |
|---|---|---|
| `homeowner-pwa` | Railway behind Cloudflare | Mobile-first installable Homeowner PWA |
| `technician-pwa` | Railway behind Cloudflare | Mobile-first installable Technician PWA with offline-sync foundation |
| `operations-web` | Railway | Operations/admin experience |
| `fixora-api` | Railway | Transactional API and 13 domain modules |
| `fixora-worker` | Railway | General async work |
| `fixora-ai-worker` | Railway | AI/media processing |
| PostgreSQL | Railway | Transactional source of truth |
| Redis | Railway | BullMQ, short cache, locks, coordination |
| R2 | Cloudflare | Private media and document objects |
| Cloudflare edge | Cloudflare | DNS, TLS, WAF, CDN, Turnstile |

The Contractor Portal and Management Console may initially exist as protected route groups inside `operations-web` or as separate apps later. Their logical app boundaries should still be maintained in code.

---

# 4. Monorepo Structure

Claude should create a TypeScript monorepo with explicit application, domain, platform, contract, and documentation boundaries.

Recommended structure:

```text
/
├── apps/
│   ├── homeowner-pwa/
│   ├── technician-pwa/
│   ├── operations-web/
│   ├── api/
│   ├── worker/
│   └── ai-worker/
│
├── domains/
│   ├── customer-identity/
│   ├── home-intelligence/
│   ├── diagnosis-ai/
│   ├── marketplace-supply/
│   ├── marketplace-fulfillment/
│   ├── service-execution/
│   ├── commerce/
│   ├── trust-risk/
│   ├── engagement/
│   ├── growth/
│   ├── operations/
│   ├── intelligence/
│   └── ecosystem/
│
├── platform/
│   ├── auth/
│   ├── database/
│   ├── events/
│   ├── outbox/
│   ├── queues/
│   ├── audit/
│   ├── policy/
│   ├── idempotency/
│   ├── observability/
│   ├── storage/
│   ├── ai/
│   ├── payments/
│   ├── notifications/
│   ├── realtime/
│   ├── geospatial/
│   ├── config/
│   ├── feature-flags/
│   ├── business-settings/
│   ├── security/
│   └── errors/
│
├── contracts/
│   ├── api/
│   ├── events/
│   ├── schemas/
│   └── generated/
│
├── packages/
│   ├── ui/
│   ├── design-tokens/
│   ├── eslint-config/
│   ├── tsconfig/
│   ├── test-utils/
│   └── shared-types/
│
├── docs/
│   ├── architecture/
│   ├── domains/
│   ├── adr/
│   ├── flows/
│   ├── runbooks/
│   ├── api/
│   └── decisions/
│
├── CLAUDE.md
├── package.json
└── workspace configuration
```

---

# 5. Application Boundaries

## 5.1 `homeowner-pwa`

Form: **mobile-first installable Progressive Web App**.

Responsibilities:

- Authentication entry
- Household/property setup
- Digital Twin views
- Diagnostic intake
- Camera/video/photo capture
- Media upload
- Diagnosis/result display
- Booking
- Technician tracking
- Scope-change approval
- Payment UI
- Service history
- Maintenance/warranty views
- Reviews
- Communication preferences

Required PWA capabilities:

- Web App Manifest
- Service worker
- Installability
- Mobile-first responsive layout
- Controlled app-shell/static caching
- Camera/media permissions
- Direct signed upload to R2
- Push-ready architecture
- Version/update detection
- Safe recovery from stale cached assets
- Limited offline read/draft resilience

The Homeowner PWA is online-first. Financial operations, approvals, booking mutations, and other authoritative changes require server validation.

Must not contain business rules that belong in backend domains.

## 5.2 `technician-pwa`

Form: **mobile-first installable Progressive Web App with a future native-client seam**.

Responsibilities:

- Technician authentication/context
- Job offers
- Schedule
- Job detail
- Navigation/ETA handoff
- Arrival
- Diagnostic brief
- Technician findings
- Scope confirmation
- Scope changes
- Evidence capture
- Parts
- Completion
- Earnings/payout status
- Credential alerts

Required PWA capabilities:

- Web App Manifest
- Service worker
- Installability
- Mobile-first touch UI
- Camera/video/photo capture
- Location permission
- Current-job local cache
- Draft persistence
- Explicit offline mutation queue for approved operation types
- Stable client-generated operation IDs
- Reconnect synchronization
- Server-side idempotency
- Entity/version conflict detection
- Push-ready architecture
- App-version/update detection
- User-visible sync state

Offline-capable operations MUST be explicitly allowlisted. Safety-critical, payment, eligibility, final approval, and other fail-closed operations MUST be revalidated by the server before becoming authoritative.

The API must remain client-neutral so a future native technician client can consume the same contracts without backend redesign.

## 5.3 `operations-web`

Form: **desktop-first responsive web application**.

Responsibilities:

- Operations queues
- Unified search
- Customer/property timeline
- AI review
- Dispatch exceptions
- Credential review
- Payment exceptions
- Complaints/claims
- Manual overrides
- Market configuration
- Feature flags
- Policy administration where authorized
- Management functions

Highly privileged functions require stricter authorization and audit.

## 5.4 Contractor Portal

Form: **responsive web application**.

It may initially be a protected route group inside an internal web deployment, but code should preserve an explicit client boundary.

Responsibilities include contractor organization onboarding, technician roster, credentials, insurance, territories, availability, performance, and payout reporting.

## 5.5 Management Console

Form: **desktop-first privileged web application**.

It may initially be a protected route group inside `operations-web`, but its privileged management capabilities must remain separately authorized and auditable.

Responsibilities include market management, policy/configuration administration, feature flags, AI/model rollout controls, partner configuration, analytics, and access administration.

## 5.6 Shared client packages

Recommended packages:

```text
packages/
  ui/
  design-system/
  auth-client/
  api-client/
  pwa-core/
  offline-sync/
  media-capture/
  notifications-client/
  observability-client/
  validation/
  shared-types/
```

`pwa-core` should own shared manifest/service-worker/update conventions.

`offline-sync` should provide reusable primitives, but each application must explicitly declare which mutations are permitted offline.

## 5.7 Client state hierarchy

```text
Server/domain state        = authoritative
API query cache            = derived
PWA local cache            = derived
Offline draft              = user work-in-progress
Pending offline mutation   = uncommitted intent
```

The UI MUST distinguish pending/uncommitted work from server-confirmed state.

---

# 5A. PWA Runtime, Caching, Update, and Sync Standard

## 5A.1 Service worker policy

Service workers MAY cache:

- Versioned static assets
- App shell assets
- Explicitly safe public/static resources
- Selected authenticated read responses only where data classification and freshness policy allow

Service workers MUST NOT blindly cache:

- Payment responses
- Scope approvals
- Credential/eligibility decisions
- Policy decisions
- Sensitive media URLs
- Admin/operations mutations

## 5A.2 Cache strategy

Default strategies:

```text
Static versioned assets     -> cache-first
Navigation/app shell        -> network-first with safe fallback
Normal API queries          -> network-first
Selected low-risk reads     -> stale-while-revalidate only when explicitly approved
Mutations                   -> network/server authoritative
```

## 5A.3 PWA update strategy

Every deployed client build should expose:

```text
app_name
app_version
build_id
deployed_at
minimum_supported_api_contract
```

When a new service worker activates:

1. Detect incompatible or materially newer client version.
2. Avoid silently replacing the running client during an in-progress critical workflow.
3. Prompt or safely reload at a workflow boundary.
4. Clear incompatible caches by version.
5. Preserve allowed drafts/pending operations through explicit schema migration or fail-safe recovery.

## 5A.4 Offline mutation envelope

Allowed offline mutations should use an envelope similar to:

```json
{
  "operation_id": "uuid",
  "operation_type": "service.add_completion_evidence_metadata",
  "operation_version": 1,
  "entity_type": "WorkOrder",
  "entity_id": "uuid",
  "expected_entity_version": 12,
  "created_at": "ISO-8601",
  "payload": {}
}
```

The server must:

- Authenticate current user.
- Re-authorize the operation.
- Re-evaluate policy.
- Validate expected entity version.
- Apply idempotency using `operation_id`.
- Return committed/conflict/rejected status.

## 5A.5 Technician evidence while offline

Binary evidence may be staged locally only within browser/device capabilities and data-classification rules.

The client should maintain evidence metadata and upload status separately:

```text
CAPTURED_LOCAL
UPLOAD_PENDING
UPLOADING
UPLOADED
ATTACHED_TO_WORK_ORDER
FAILED
```

A local capture MUST NOT be represented as server-preserved evidence until upload and attachment are confirmed.

## 5A.6 Future native seam

The backend must not require:

- Service-worker-specific headers for business semantics
- Browser local-storage IDs as canonical IDs
- Browser-only authentication assumptions
- Browser-only media representations

A future native technician client should reuse:

- REST APIs
- Event/status contracts
- Idempotency model
- Media upload contract
- Authz model
- Offline operation envelope concepts

---

# 6. API Domain Modules

`fixora-api` should remain a modular monolith initially, with one top-level module per canonical domain.

```text
CustomerIdentityModule
HomeIntelligenceModule
DiagnosisAiModule
MarketplaceSupplyModule
MarketplaceFulfillmentModule
ServiceExecutionModule
CommerceModule
TrustRiskModule
EngagementModule
GrowthModule
OperationsModule
IntelligenceModule
EcosystemModule
```

Cross-cutting platform modules include:

```text
AuthPlatformModule
DatabasePlatformModule
EventPlatformModule
OutboxPlatformModule
QueuePlatformModule
AuditPlatformModule
PolicyPlatformModule
IdempotencyPlatformModule
ObservabilityPlatformModule
StoragePlatformModule
AiProviderPlatformModule
PaymentProviderPlatformModule
NotificationPlatformModule
FeatureFlagPlatformModule
GeospatialPlatformModule
```

---

# 7. Domain Dependency Rules

The following rules apply from the beginning.

1. Domain modules may call another domain only through public domain interfaces.
2. Domain modules may not import another domain's repository implementation.
3. Domain modules may not write another domain's tables.
4. Cross-domain reads should use:
   - domain interface,
   - explicit query facade,
   - or read projection.
5. Cross-domain state propagation should prefer events when immediate response is not required.
6. Circular dependencies are prohibited.
7. Architecture tests should fail CI if dependency rules are violated.

Example:

```text
Commerce
  MAY call:
    ServiceExecution.getApprovedScopeVersion()
    TrustRisk.getPaymentHoldStatus()

Commerce
  MUST NOT:
    import WorkOrderRepository
    UPDATE service.work_orders directly
```

---

# 8. PostgreSQL Physical Strategy

Initial deployment uses **one PostgreSQL cluster**.

This is a physical consolidation, not logical shared ownership.

Recommended logical schemas:

```text
identity
home
diagnosis
supply
fulfillment
service
commerce
risk
engagement
growth
operations
intelligence
ecosystem
platform
```

`platform` may own:

- outbox
- idempotency
- audit
- feature flags
- configuration metadata
- schema/version metadata

---

# 9. PostgreSQL Ownership Rules

Each schema has exactly one owning domain/module.

| Schema | Owner |
|---|---|
| `identity` | Customer & Identity |
| `home` | Home Intelligence |
| `diagnosis` | Diagnosis & AI |
| `supply` | Marketplace Supply |
| `fulfillment` | Marketplace Fulfillment |
| `service` | Service Execution |
| `commerce` | Commerce |
| `risk` | Trust & Risk |
| `engagement` | Engagement |
| `growth` | Growth |
| `operations` | Operations |
| `intelligence` | Intelligence |
| `ecosystem` | Ecosystem |
| `platform` | Shared platform infrastructure |

Repository code should be colocated with the owning domain.

---

# 10. Initial Core Tables

The detailed data architecture document will define columns and relationships. The initial deployment should reserve these conceptual tables.

## `identity`

```text
users
user_profiles
households
household_members
property_access_grants
roles
permissions
role_permissions
consents
terms_acceptances
communication_preferences
```

## `home`

```text
properties
property_addresses
markets
service_regions
communities
builders
floor_plans
property_systems
equipment
equipment_identifiers
warranties
maintenance_schedules
maintenance_records
service_history
property_observations
provenance_records
documents
```

## `diagnosis`

```text
diagnostic_cases
intake_answers
media_assets
transcripts
ai_analyses
ai_hypotheses
safety_findings
recommendations
human_reviews
preliminary_scopes
estimates
estimate_versions
model_versions
prompt_versions
rule_versions
```

## `supply`

```text
contractors
technicians
credentials
licenses
insurance_policies
background_checks
training_records
service_profiles
skills
technician_skills
service_zones
availability
job_preferences
```

## `fulfillment`

```text
service_requests
match_candidates
job_offers
assignments
appointments
dispatch_attempts
technician_operational_locations
eta_records
```

## `service`

```text
work_orders
technician_findings
scope_versions
scope_confirmations
scope_changes
work_tasks
installed_parts
completion_evidence
customer_signoffs
service_outcomes
```

## `commerce`

```text
payments
payment_authorizations
payment_captures
platform_fees
refunds
disputes
payouts
payout_adjustments
reconciliation_items
subscriptions
memberships
entitlements
provider_events
```

## `risk`

```text
policy_definitions
policy_versions
policy_scopes
policy_conditions
policy_decisions
risk_findings
incidents
complaints
claims
eligibility_blocks
fraud_signals
manual_overrides
```

## `engagement`

```text
notifications
message_templates
template_versions
conversations
messages
delivery_attempts
reviews
referrals
suppressions
```

## `growth`

```text
campaigns
campaign_versions
audience_definitions
segments
campaign_triggers
eligibility_rules
suppression_rules
offers
promotions
campaign_runs
campaign_recipients
attributions
lifecycle_states
```

## `operations`

```text
ops_cases
ops_queues
ops_assignments
ops_escalations
internal_notes
manual_actions
slas
runbook_references
```

## `intelligence`

```text
event_projections
metric_definitions
metric_values
experiments
experiment_assignments
model_evaluations
geospatial_cells
demand_forecasts
supply_forecasts
```

## `ecosystem`

```text
partners
partner_organizations
integrations
integration_credentials
external_identifiers
webhook_endpoints
webhook_deliveries
partner_entitlements
external_catalog_refs
```

## `platform`

```text
outbox_events
idempotency_records
audit_events
feature_flags
configuration_values
schema_versions
job_failures
```

---

# 11. PostgreSQL Data Design Rules

Claude must follow these rules:

- UUID or equivalent globally unique IDs for externally referenced entities.
- `created_at` and `updated_at` on mutable business entities.
- Explicit business timestamps such as `occurred_at`, `approved_at`, `completed_at`.
- Soft-delete only where business/legal semantics justify it.
- Do not use soft-delete as a universal default.
- Use immutable/version tables for scope, estimate, policy, prompt, and other historically important concepts.
- Sensitive encrypted fields should be identified explicitly.
- Cross-domain references use IDs but should avoid assuming permanent cross-schema foreign keys.
- Concurrency-sensitive entities include version/lock support.
- Store provider identifiers separately from internal IDs.
- Use database constraints for invariants that can be expressed safely at the owning-domain level.

---

# 12. Transaction Boundaries

Transactions should normally remain within one domain.

Examples that should be atomic:

```text
Accept Job Offer:
  mark offer ACCEPTED
  create assignment
  update service request
  write JOB_ACCEPTED outbox event
```

```text
Approve Scope Change:
  validate current scope version
  record customer approval
  advance scope state
  write SCOPE_CHANGE_APPROVED event
```

```text
Work Completed:
  validate required evidence
  update work order state
  record completion
  write WORK_COMPLETED event
```

Cross-domain workflows should not rely on giant transactions spanning unrelated schemas.

---

# 13. Transactional Outbox

`platform.outbox_events` is mandatory.

Recommended fields:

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

Processing:

```text
Domain transaction
    |
    +--> business state
    |
    +--> outbox row
         |
         v
fixora-worker
         |
         v
dispatch to relevant queue/consumer
```

The outbox worker must be idempotent.

---

# 14. Event Envelope

Every canonical event should conform to:

```json
{
  "event_id": "uuid",
  "event_type": "fixora.service_execution.work_completed",
  "event_version": 1,
  "aggregate_type": "WorkOrder",
  "aggregate_id": "uuid",
  "occurred_at": "ISO-8601",
  "recorded_at": "ISO-8601",
  "actor_type": "user",
  "actor_id": "uuid",
  "market_id": "uuid|null",
  "correlation_id": "uuid",
  "causation_id": "uuid|null",
  "payload": {},
  "metadata": {
    "producer": "service-execution",
    "schema": "fixora.service_execution.work_completed.v1"
  }
}
```

Field names follow the Day-4 Target Architecture section 13.1 and the Canonical Event Catalog sections 3 and 4; the machine-readable schema is `contracts/events/envelope.v1.schema.json` (FIX-EVT-001, owner decision D7, 2026-10-31).

---

# 15. Redis Responsibilities

Redis is an ephemeral platform dependency.

Approved initial uses:

- BullMQ queues
- Delayed jobs
- Retry coordination
- Rate limiting
- Short-lived cache
- Distributed locks
- Idempotent worker coordination where appropriate
- Temporary technician presence/status
- SSE/event fan-out assistance if useful
- Staff sign-in sessions of the Operations and Management applications, sealed and expiring with the session (ADR-0022)

Redis must not own:

- Payment truth
- Work-order truth
- Technician eligibility truth
- Consent truth
- Scope approval truth

Loss of Redis must be recoverable from PostgreSQL/R2/provider state.

---

# 16. Initial BullMQ Queue Topology

Start with a small number of physical queues.

Recommended:

```text
core-jobs
ai-media
notifications
payments
```

## `core-jobs`

Jobs:

- Outbox processing
- Maintenance recalculation
- Warranty-expiration checks
- Credential-expiration checks
- Analytics projections
- Integration retry
- Campaign evaluation initially
- Search projection updates later

## `ai-media`

Jobs:

- Media validation
- FFmpeg extraction
- Frame generation
- Audio extraction
- Transcription
- Multimodal analysis
- Structured result validation
- AI retries
- AI evaluation

## `notifications`

Jobs:

- Transactional email
- SMS
- Push later
- In-app delivery
- Delivery retry
- Critical failure escalation

## `payments`

Jobs:

- Deferred capture where applicable
- Reconciliation
- Payout processing
- Provider event processing
- Failed-payout retry

Payment jobs should be isolated earlier than other jobs because duplicate execution carries higher business risk.

---

# 17. Queue Naming Convention

Use:

```text
fixora:<environment>:<queue>
```

Examples:

```text
fixora:dev:core-jobs
fixora:staging:ai-media
fixora:prod:payments
```

Job names should identify business purpose:

```text
outbox.dispatch
media.extract-frames
diagnosis.run-analysis
notification.send-sms
commerce.reconcile-payment
commerce.release-payout
growth.evaluate-campaign
home.recalculate-maintenance
```

---

# 18. Queue Job Contract

Every job should include:

```text
job_id
job_type
job_version
correlation_id
causation_id
market_id
entity_reference
attempt_context
payload
```

Jobs must define:

- Idempotency key
- Retry policy
- Backoff
- Timeout
- Failure classification
- Dead-letter behavior
- Operations escalation requirement

---

# 19. Dead-Letter Strategy

BullMQ failed jobs should not disappear.

After configured attempts:

```text
FAILED
   |
   +--> persist job failure in PostgreSQL
   |
   +--> create OpsCase if operationally material
   |
   +--> retain correlation information
```

`platform.job_failures` should record:

```text
job_type
job_id
entity_type
entity_id
last_error_code
attempt_count
first_failed_at
last_failed_at
correlation_id
status
ops_case_id
```

---

# 20. R2 Storage Structure

Use private storage.

Recommended logical prefixes:

```text
diagnostics/
  {diagnostic_case_id}/
    original/
    frames/
    audio/
    processed/

properties/
  {property_id}/
    equipment/
    receipts/
    manuals/
    documents/

work-orders/
  {work_order_id}/
    before/
    after/
    scope-change/
    completion/

contractors/
  {contractor_id}/
    credentials/
    insurance/

technicians/
  {technician_id}/
    credentials/

claims/
  {claim_id}/
    evidence/

exports/
  privacy/
```

---

# 21. R2 Metadata Model

PostgreSQL should own metadata for every object.

Minimum fields:

```text
media_asset_id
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

The application should never rely on R2 object keys alone to authorize access.

---

# 22. R2 Upload Flow

Preferred upload sequence:

```text
Client
  |
POST /media/upload-request
  |
API authenticates/authorizes
  |
API creates MediaAsset metadata
  |
API returns short-lived signed upload target
  |
Client uploads directly to R2
  |
Client/API confirms upload
  |
MEDIA_UPLOADED event
  |
ai-media queue
```

The API should avoid proxying large video bodies unless a specific security requirement demands it.

---

# 23. Cloudflare Configuration

Initial Cloudflare responsibilities:

```text
DNS
TLS
WAF
CDN
Turnstile
R2
```

## 23.1 DNS layout

Illustrative:

```text
www.fixora.*
app.fixora.*          -> homeowner-pwa
tech.fixora.*         -> technician-pwa
ops.fixora.*          -> operations-web
api.fixora.*          -> fixora-api
```

Exact public domain naming is a later brand/domain decision.

## 23.2 WAF

Protect:

- Authentication endpoints
- API
- Upload initiation
- Operations surface
- Partner endpoints

Use stricter policy for operations/admin paths.

## 23.3 Turnstile

Suitable for:

- Signup abuse
- Password recovery abuse
- Public lead forms
- Suspicious unauthenticated flows

Do not indiscriminately add challenge friction inside authenticated service workflows.

## 23.4 CDN

Cache only safe public/static content.

Authenticated API responses should not be accidentally shared-cached.

## 23.5 R2

Private by default.

---

# 24. Railway Service Configuration

Each deployable should have a dedicated Railway service.

Recommended services:

```text
homeowner-pwa
technician-pwa
operations-web
fixora-api
fixora-worker
fixora-ai-worker
postgres
redis
```

A later dedicated `scheduler` service may be introduced if scheduled workload ownership becomes clearer.

---

# 25. Railway Networking

Principles:

- Only public-facing services should have public ingress.
- PostgreSQL and Redis should be reachable only from authorized Railway services.
- Workers do not require public ingress except health/admin endpoints if deliberately exposed through secure internal controls.
- API public traffic should pass through Cloudflare.
- Internal service-to-service traffic should use private/internal networking where available.
- Provider webhooks may reach the API through dedicated public webhook routes protected by signature validation.

---

# 26. API Ingress Paths

Recommended route namespaces:

```text
/api/v1/auth/*
/api/v1/home/*
/api/v1/diagnostics/*
/api/v1/supply/*
/api/v1/fulfillment/*
/api/v1/service/*
/api/v1/commerce/*
/api/v1/risk/*
/api/v1/engagement/*
/api/v1/growth/*
/api/v1/ops/*
/api/v1/ecosystem/*
```

Provider webhooks:

```text
/webhooks/payments/*
/webhooks/identity/*
/webhooks/messaging/*
/webhooks/integrations/*
```

Webhook handlers must validate signatures, deduplicate provider event IDs, and hand off nontrivial work asynchronously.

---

# 27. Authentication & Authorization

Authentication can be delegated to an identity provider.

Fixora owns:

- Internal user identity mapping
- Household relationships
- Roles
- Permissions
- Property access
- Technician/contractor organization membership
- Operations roles
- Business authorization

Authorization should occur server-side.

Frontend role checks are convenience only.

---

# 28. Initial Role Model

At minimum:

```text
HOMEOWNER
HOUSEHOLD_MEMBER
AUTHORIZED_PAYER

TECHNICIAN
CONTRACTOR_ADMIN

OPS_AGENT
AI_REVIEWER
FINANCE_OPERATOR
RISK_CLAIMS_OPERATOR

MARKET_ADMIN
PLATFORM_ADMIN
```

Permissions should be finer grained than role names.

---

# 29. Secrets Management

Secrets must not live in source control.

Categories:

```text
DATABASE_URL
REDIS_URL

AUTH_PROVIDER_SECRET

R2_ACCESS_KEY
R2_SECRET_KEY
R2_ACCOUNT_ID
R2_BUCKET

AI_PROVIDER_KEYS

PAYMENT_PROVIDER_SECRET
PAYMENT_WEBHOOK_SECRET

EMAIL_PROVIDER_SECRET
SMS_PROVIDER_SECRET

MAPS_PROVIDER_SECRET

OBSERVABILITY_DSN / API KEY
```

Rules:

- Separate secrets by environment.
- Rotate provider credentials.
- Do not expose server secrets to frontend bundles.
- Use least-privilege credentials where providers support them.
- Keep production secrets inaccessible to ordinary development workflows.

---

# 30. Configuration Management

Configuration should be typed and validated at startup.

Categories:

```text
runtime
database
redis
storage
auth
payments
ai
notifications
maps
security
feature flags
market defaults
```

Startup should fail fast for missing mandatory configuration.

Business policy values should not be hidden in environment variables if they require versioned business governance; those belong in the Policy system.

---

# 31. Environment Strategy

Required environments:

```text
development
staging
production
```

Optional:

```text
preview / ephemeral
```

## Development

Purpose:

- Local/branch engineering
- Synthetic/test data
- Sandbox provider accounts

## Staging

Purpose:

- Production-like validation
- Release candidate verification
- Integration testing
- Controlled internal demonstrations

## Production

Purpose:

- Real customers
- Real technicians
- Real payment/provider accounts
- Strict access

---

# 32. Environment Isolation

Each environment should have independent:

- PostgreSQL
- Redis
- R2 namespace/bucket strategy
- Secrets
- Payment credentials
- AI credentials where possible
- Messaging destinations
- Webhook endpoints
- Observability environment label

Production data must not be casually copied into development/staging.

If sanitized fixtures are needed, generate them intentionally.

---

# 33. Local Development Strategy

Claude should make the stack straightforward to run locally.

Recommended local dependencies:

```text
PostgreSQL
Redis
```

R2 should use:

- a test/sandbox R2 bucket,
- or an S3-compatible local adapter if the storage abstraction supports it.

External providers should have sandbox/fake adapters.

The system should support deterministic fake providers for:

- AI
- payments
- messaging
- maps/routing
- identity events

This is important for automated testing.

---

# 34. CI Pipeline

Every pull request should run:

```text
install
lint
format-check
typecheck
architecture tests
unit tests
integration tests
contract/schema validation
database migration validation
PWA manifest/service-worker validation
PWA offline-sync tests
build all affected apps
security/static checks as configured
```

No deploy if these fail.

---

# 35. Architecture Tests in CI

CI should verify:

- No forbidden cross-domain imports.
- No domain repository imported outside owning domain.
- No direct provider SDK use outside adapter packages.
- No domain tables accessed from another domain repository.
- Canonical events have registered schemas.
- Domain manifests exist and remain valid.
- Circular dependencies do not exist.

These tests are especially important when Claude is the primary code author.

---

# 36. CD / Deployment Strategy

Recommended sequence:

```text
merge to main
   |
CI
   |
build immutable artifact/image
   |
deploy staging
   |
migration check/apply
   |
smoke tests
   |
approval/gate
   |
deploy production
   |
post-deploy health checks
```

Production deployment should be reversible.

Feature flags should be preferred over emergency code branches for controlled rollout.

---

# 37. Database Migrations

Rules:

- Migrations are source-controlled.
- Each PR that changes persistence includes migration.
- Production migrations should favor backward-compatible expand/migrate/contract patterns.
- Avoid destructive changes in the same deployment that introduces new code.
- Large backfills run asynchronously.
- Migration execution must be observable.

Example:

```text
1. add nullable new column
2. deploy code writing old + new
3. backfill
4. switch reads
5. verify
6. later remove old field
```

---

# 38. Feature Flags

Use feature flags for rollout, not business-policy storage.

Examples:

```text
NEW_DIAGNOSTIC_FLOW
AI_MODEL_V2
AUTO_DISPATCH
LIVE_TECH_LOCATION
NEW_SCOPE_CHANGE_UI
```

Flags should support:

- Environment
- Market
- Trade
- User/technician cohort
- Percentage rollout

Where a third-party feature-flag service is not selected, initial flags can live in PostgreSQL with cached reads.

---

# 39. Policy Runtime

Policies should be versioned in PostgreSQL and evaluated through one platform interface.

Example:

```text
PolicyEngine.evaluate(
  policy = "technician_job_eligibility",
  context = {
    market_id,
    trade,
    technician_id,
    job_type,
    occurred_at
  }
)
```

Policy decisions should record:

```text
policy_version
inputs
decision
reason_codes
evaluated_at
```

---

# 40. Idempotency Platform

`platform.idempotency_records` should support externally retried operations.

Recommended fields:

```text
idempotency_key
operation
actor_id
request_hash
status
result_reference
created_at
expires_at
```

Mandatory initial uses:

- Job-offer acceptance
- Scope approval
- Payment authorize/capture
- Refund
- Provider webhook
- Payout release
- Campaign recipient send
- Important integration operations

---

# 41. Payment Provider Integration

Commerce depends on an internal interface.

Example:

```text
PaymentGateway
  createCustomerReference()
  authorize()
  adjustAuthorization()
  capture()
  refund()
  getPaymentStatus()

MarketplacePayoutProvider
  onboardPayee()
  getPayeeStatus()
  createPayout()
  getPayoutStatus()
```

The provider implementation is replaceable.

Provider webhook events should be persisted and deduplicated before processing.

Merchant-of-record and payout model remain founder decisions.

---

# 42. AI Provider Integration

AI platform interfaces:

```text
TranscriptionProvider
VisionProvider
MultimodalReasoningProvider
EmbeddingProvider
DocumentExtractionProvider
```

A higher-level orchestrator should expose business capabilities:

```text
AnalyzeDiagnosticEvidence
ExtractEquipmentIdentity
ClassifySafetySignal
GenerateCustomerExplanation
SummarizeTechnicianBrief
```

Claude must not put provider SDK calls directly inside controller or domain classes.

---

# 43. Notification Provider Integration

Platform interfaces:

```text
EmailProvider
SmsProvider
PushProvider
```

Engagement owns:

- Template version
- Recipient
- Channel
- Delivery status
- Retry
- Failure

Business domains publish events and do not call Twilio/SendGrid/etc. directly.

---

# 44. Geospatial Provider Integration

Define internal interfaces:

```text
Geocoder
RouteEstimator
EtaProvider
ServiceZoneEvaluator
```

Initial matching may use simple geospatial distance.

Future routing/provider improvements should not change domain contracts.

---

# 45. Observability Stack Requirements

A specific vendor can be chosen later, but initial implementation must support:

- Structured JSON logs
- Metrics
- Error tracking
- Request tracing/correlation
- Worker job tracing
- Provider latency/error metrics

Every deployable includes:

```text
service_name
service_version
environment
```

---

# 46. Required Log Context

Where applicable:

```text
request_id
correlation_id
causation_id

actor_id
market_id

property_id
diagnostic_case_id
service_request_id
work_order_id
technician_id
payment_id

operation
result
error_code
duration_ms
```

Do not log:

- Raw payment credentials
- Secrets
- Full credential documents
- Full medical-like/sensitive personal content
- Raw diagnostic video
- Unnecessary personal data

---

# 47. Metrics

Initial platform metrics:

## HTTP

- Request count
- Latency
- Error rate
- Status codes

## Worker

- Queue depth
- Oldest-job age
- Processing duration
- Retry count
- Failure count

## Database

- Connection utilization
- Query latency
- Slow queries
- Lock contention
- Storage growth

## Redis

- Memory
- Connection count
- Job backlog
- Evictions

## R2/media

- Upload success/failure
- Processing delay
- Object volume
- Egress/access failures

---

# 48. Business Health Metrics

Technical monitoring should include business workflow health.

Initial metrics:

```text
diagnostic cases stuck > threshold
AI failure rate
human review rate
safety escalation count

service requests waiting
no-tech-available count
job-offer acceptance rate

scope-change pending age

payment authorization failures
capture failures
payout failures

credential expirations
open claims
open complaints

notification critical failures
```

Thresholds are operational decisions and should be configurable.

---

# 49. Health Endpoints

Each deployable should expose:

```text
/health/live
/health/ready
```

Liveness:

- process is running

Readiness:

- critical dependencies required for serving traffic are usable

Workers should expose equivalent health signals.

---

# 50. Error Taxonomy

Use stable codes.

Categories:

```text
AUTH_*
VALIDATION_*
POLICY_*
CONFLICT_*
NOT_FOUND_*
PAYMENT_*
PROVIDER_*
AI_*
MEDIA_*
QUEUE_*
INTEGRATION_*
INTERNAL_*
```

Never force clients to parse English text to understand failure type.

---

# 51. Retry Rules

Retries should be explicit.

Retryable examples:

- Temporary provider timeout
- Rate limit
- Network failure
- Temporary storage issue

Non-retryable examples:

- Invalid payload
- Policy rejection
- Missing authorization
- Unsupported media type
- Permanent provider rejection

Backoff should use bounded exponential or provider-appropriate behavior.

---

# 52. Initial Real-Time Strategy

Do not deploy a complex WebSocket platform initially.

Use:

- HTTP request/response
- Polling for simple status
- SSE for selected status feeds

Candidate SSE streams:

```text
diagnostic case status
technician assignment status
work-order/scope status
ops queue updates
```

High-frequency technician location can be introduced later behind a dedicated real-time abstraction.

---

# 53. Search Strategy

Initial search can use PostgreSQL queries and indexes for operational needs.

Do not introduce a dedicated search engine until:

- Cross-domain search grows materially,
- fuzzy/全文 search requirements become important,
- search traffic burdens transactional DB.

Define a `SearchService` abstraction early so later indexing is possible.

---

# 54. Analytics Strategy

Initial:

```text
canonical events
  |
PostgreSQL projections
  |
operational dashboards
```

Later:

```text
event/change pipeline
  |
warehouse/lake
```

Do not make the operational API query a future warehouse synchronously.

---

# 55. Backup Strategy

## PostgreSQL

Production must have:

- Automated backups
- Point-in-time recovery if supported/selected
- Retention policy
- Periodic restore tests

A backup is not considered valid until restoration is tested.

## R2

Object storage strategy should account for:

- Accidental deletion
- Retention
- Lifecycle management
- Privacy deletion
- Evidence preservation where required

## Redis

Redis should be treated as reconstructible.

Business recovery must not depend on restoring Redis perfectly.

---

# 56. Recovery Objectives

Exact RPO/RTO values should be finalized before production launch.

Initial architecture target categories:

## Tier 1

Critical transactional data:

- Identity/access
- Work orders
- Payments
- Scope approvals
- Technician eligibility

Requires lowest acceptable RPO/RTO.

## Tier 2

Operationally important:

- Notifications
- Ops cases
- Campaign state
- AI processing state

Can tolerate modest delay if recoverable.

## Tier 3

Derived:

- Analytics projections
- Search indexes
- Recommendations

Can be rebuilt.

The production-readiness specification should assign numeric RPO/RTO.

---

# 57. Disaster Recovery Runbooks

At minimum create runbooks for:

- PostgreSQL unavailable
- PostgreSQL restore
- Redis unavailable
- Worker queue backlog
- R2 upload failure
- AI provider outage
- Payment provider outage
- Messaging provider outage
- Authentication provider outage
- Cloudflare issue
- Railway service outage
- Bad deployment rollback

---

# 58. Security Controls

Initial controls:

- TLS everywhere public
- Private DB/Redis
- Server-side authz
- Least-privilege service credentials
- Private R2
- Signed media access
- Webhook signature verification
- Rate limiting
- Turnstile for abuse-prone public flows
- Audit for sensitive actions
- Secrets out of source control
- Dependency scanning
- Basic secure headers
- Input validation

---

# 59. Operations/Admin Security

Operations access requires:

- Dedicated roles
- Strong authentication
- Shorter session policies where appropriate
- Audit of sensitive actions
- Reason capture for manual override
- No broad shared admin account
- Ability to revoke operator access quickly

High-impact actions should support additional confirmation or policy where appropriate.

---

# 60. Privacy & Retention Implementation

Initial platform must support:

- Consent history
- Preference history
- Media deletion state
- Account deletion request
- Data export workflow
- Suppression
- Retention classification per object/table
- Legal/claims hold concept

Exact retention durations remain policy/legal decisions.

---

# 61. Audit Implementation

`platform.audit_events` should capture:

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
ip/device context where appropriate
```

Audit data should not include excessive sensitive content.

---

# 62. Scheduler Strategy

Initially use one logical scheduler capability associated with `fixora-worker`.

Scheduled jobs include:

```text
credential expiration scan
warranty expiration scan
maintenance due scan
reconciliation
outbox cleanup/monitoring
retention tasks
campaign schedules
analytics rollups
```

If scheduling becomes complex, extract later.

---

# 63. Initial Cron/Scheduled Job Safety

Scheduled jobs must:

- Be idempotent
- Use leader/lock protection if duplicate scheduling is possible
- Track last successful execution
- Emit metrics
- Surface missed executions
- Avoid unbounded table scans

---

# 64. Initial Scaling Rules

## Web apps

Scale by concurrent HTTP traffic.

## API

Scale by request rate/latency.

Must remain stateless between requests except explicit external state.

## General worker

Scale by queue depth and oldest-job age.

## AI worker

Scale by:

- `ai-media` queue depth
- processing duration
- provider limits
- CPU/memory
- cost controls

## PostgreSQL

Scale vertically/read optimization before premature sharding.

## Redis

Scale based on memory/queue pressure.

---

# 65. AI Cost Guardrails

Track:

```text
model
use_case
requests
tokens/units
media duration
latency
cost
success
human review
final outcome agreement
```

Support:

- Per-use-case model selection
- Budget alerts
- Fallback model/provider
- Prompt version comparison
- Avoid repeated analysis of identical media without need

---

# 66. Media Processing Guardrails

Validate before expensive processing:

- File type
- Size
- Duration
- Basic corruption
- Ownership
- Malware/content checks where appropriate

Do not send obviously invalid content to expensive AI providers.

---

# 67. Initial Testing Pyramid

## Unit

Domain rules, state transitions, policy decisions, calculations.

## Integration

PostgreSQL repositories, Redis queues, R2 adapters, provider adapters.

## Contract

API schemas, event schemas, provider webhook schemas.

## End-to-end

Critical journeys:

1. Diagnose
2. Book/match
3. Technician execution
4. Scope change
5. Payment/payout
6. Digital Twin update

## Failure testing

- Duplicate webhook
- Duplicate job execution
- Provider timeout
- Queue retry
- stale scope version
- concurrent job acceptance
- failed R2 upload
- AI malformed output
- stale service worker/client build
- offline mutation replay
- offline mutation version conflict
- evidence captured locally but upload interrupted
- reconnect with expired authorization

---

# 68. Claude Implementation Rules

Before coding any feature, Claude must:

1. Read `CLAUDE.md`.
2. Read the Architecture Constitution.
3. Read the Day-4 Blueprint.
4. Read this Initial Deployment Specification.
5. Read relevant domain manifests.
6. Identify owning domain.
7. Identify schema/table ownership.
8. Identify state transition.
9. Identify sync calls.
10. Identify events.
11. Identify queue jobs.
12. Identify idempotency.
13. Identify policy checks.
14. Identify audit.
15. Identify failure mode.
16. Identify tests.

Claude must not invent unresolved business/legal thresholds.

---

# 69. Initial Build Order

The implementation sequence should be:

## Foundation

1. Monorepo
2. CI
3. Config
4. Logging/correlation
5. PostgreSQL
6. Redis/BullMQ
7. R2 adapter
8. Auth adapter
9. Outbox
10. Idempotency
11. Audit
12. Policy framework
13. Feature flags
14. Provider interfaces

## Foundational domains

15. Customer & Identity
16. Geography/market
17. Home Intelligence foundation
18. Trust/Risk policy foundation

## Vertical slices

19. Diagnosis
20. Technician supply/onboarding
21. Matching/dispatch
22. Service execution
23. Commerce
24. Learning/Digital Twin update
25. Engagement
26. Growth foundations
27. Ecosystem foundations

## Hardening

28. Operations queues
29. Observability dashboards
30. Backup/restore
31. Security review
32. Performance tests
33. Controlled paid-pilot readiness

---

# 70. Initial Service Extraction Seams

Code should be structured so these modules can later move first:

```text
Diagnosis/AI
Marketplace Fulfillment
Commerce
Growth
Intelligence
Ecosystem
```

For each:

- Use public interface
- Own repository
- Own schema
- Own events
- Avoid caller access to implementation
- Avoid shared mutable data structures
- Avoid direct cross-module SQL

That makes later extraction a deployment exercise rather than a domain redesign.

---

# 71. Day-1 Application-Specific Documentation to Create Next

After this platform-wide deployment specification, create separate app specifications.

## 71.1 Homeowner App Specification

Should define:

- Information architecture
- Routes
- Screen inventory
- Household/property onboarding
- Guided intake
- Video capture
- Diagnostic status/results
- Booking
- Tracking
- Scope approval
- Payment UI
- Digital Twin
- Maintenance/warranty
- Error/retry
- Accessibility
- Mobile behavior

## 71.2 Technician App Specification

Should define:

- Mobile navigation
- Job offers
- Schedule
- Arrival
- Offline/reconnect behavior
- Diagnostic brief
- Scope confirmation
- Scope changes
- Evidence capture
- Parts
- Completion
- Earnings
- Credential alerts

## 71.3 Operations App Specification

Should define:

- Queue model
- Search
- Unified case timeline
- AI review
- Dispatch exception handling
- Credential review
- Payment/payout issues
- Complaints/claims
- Service recovery
- Manual actions
- Audit UX

## 71.4 Contractor Portal Specification

Should define:

- Company onboarding
- Technician roster
- Credentials
- Insurance
- Territories
- Availability
- Performance
- Payout reporting

## 71.5 Management Console Specification

Should define:

- Market management
- Policy management
- Pricing/configuration
- Feature flags
- Model rollout
- Partner configuration
- Analytics
- Access control

These documents should be created after domain/API contracts begin stabilizing, but before full UI implementation.

---

# 72. Deliverables Claude Should Produce From This Specification

Before feature development, Claude should generate:

```text
repository skeleton
workspace configuration

application bootstraps
domain module skeletons

database schema/migration baseline
domain manifests

event envelope types
outbox repository/worker

queue definitions
job envelope types

R2 storage adapter

auth adapter interfaces
AI provider interfaces
payment provider interfaces
notification interfaces
geospatial interfaces

policy engine skeleton
idempotency middleware/service
audit service

structured logger
correlation middleware

health endpoints

CI workflows
architecture dependency tests

environment example files
runbooks skeleton
ADR directory
```

---

# 73. Definition of Initial Platform Complete

The infrastructure/platform foundation is complete when:

1. All six initial application/runtime codebases build.
2. Development and staging deploy successfully.
3. PostgreSQL schemas are migrated.
4. Redis queues work.
5. R2 signed upload works.
6. Outbox can reliably dispatch a test event.
7. Worker idempotency is demonstrated.
8. API has auth context.
9. Authorization framework works.
10. Audit records are generated.
11. Policy engine can evaluate a sample policy.
12. Feature flag resolution works.
13. Health/readiness endpoints work.
14. Correlation IDs span API -> outbox -> worker.
15. CI architecture tests reject a forbidden dependency.
16. Backups are configured.
17. A restore drill has been documented or executed before production.
18. Provider adapters have deterministic test implementations.
19. No production business feature depends on direct vendor SDK code.
20. The first vertical slice can be built without changing the architecture foundation.

---

# 74. Precise Initial Deployment Inventory

## Cloudflare

```text
1 account / organization context
DNS zones for Fixora domains
TLS
WAF rules
Turnstile
R2 private bucket(s)
CDN/static caching rules
```

## Railway

Application services:

```text
homeowner-pwa
technician-pwa
operations-web
fixora-api
fixora-worker
fixora-ai-worker
```

Data services:

```text
PostgreSQL
Redis
```

Logical scheduler:

```text
initially inside fixora-worker
```

Total initial Railway runtime/data resources:

```text
approximately 8 primary resources
```

This can be adjusted based on how Railway models managed Postgres/Redis in the final setup.

---

# 75. What Is Deliberately Deferred

Not part of the initial deployment unless evidence appears:

```text
Kafka
Kubernetes
service mesh
dedicated graph DB
dedicated search cluster
analytics warehouse
feature store
multi-region database
Durable Objects
full WebSocket platform
one database per domain
13 separately deployed domain services
```

Interfaces and extraction seams should exist; infrastructure should not.

---

# 76. Initial Deployment Architecture Decision Summary

The initial implementation should be understood as:

> **Multiple user-facing applications + one modular transactional API + one general worker + one specialized AI/media worker + PostgreSQL + Redis + private R2, all governed by Day-4 domain contracts and event architecture.**

This is intentionally more structured than a conventional MVP.

It is intentionally less operationally distributed than the mature Day-4 platform.

That balance is the central design decision.

---

# 77. Documentation Hierarchy After This Specification

Once this document is approved, the documentation sequence should be:

```text
1. Day-4 Target Architecture & Evolution Blueprint
2. Day-4-Compatible Initial Deployment Specification
3. Architecture Constitution / Claude Instructions
4. Domain Architecture Specifications (13)
5. Data Architecture Specification
6. Canonical Event Catalog & Event Architecture
7. API / Contract Specification
8. Security / Privacy / Trust Specification
9. AI Platform Specification
10. Observability / Operations Specification
11. App-Specific Specifications
    - Homeowner
    - Technician
    - Operations
    - Contractor
    - Management
12. End-to-End Sequence Specifications
13. Build Backlog / Implementation Plan
```

Some of documents 4-11 can be developed in parallel once this deployment specification is stable.

---

# 78. Final Instruction to Claude

Claude should interpret this deployment as:

> **Build a production-capable modular platform whose business boundaries already match the intended mature Fixora architecture. Do not prematurely distribute those boundaries into network services. Preserve extraction seams, data ownership, event contracts, policy governance, provenance, idempotency, auditability, observability, and human fallback from the first commit.**

The next architecture work should move into the detailed specifications underneath this deployment:

1. **13 Domain Architecture Specifications**
2. **Data Architecture Specification**
3. **Canonical Event Catalog**
4. **API/Contract Specification**
5. **App-specific specifications**

Those documents will provide the level of detail Claude needs to implement each domain and each application without improvising architecture.


---

# 2026-09-27 Build-System Alignment Amendment

The implementation baseline is now explicitly:

- **One Git monorepo** named `fixora`.
- **Five client deployables:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web and Management Web.
- **Three backend code deployables:** `fixora-api`, `fixora-worker`, `fixora-ai-worker`.
- **One primary Claude engineering project/workspace:** Fixora Platform Engineering.
- **Three physically separate Railway projects:** Development, Staging and Production.
- **Ten Railway services/resources per project:** five clients, API, worker, AI worker, PostgreSQL and Redis.
- **Thirteen logical backend domains remain modules of the initial modular monolith. They are not thirteen microservices.**
- Contractor Portal and Management Console are now first-class deployables rather than optional route groups inside Operations.
- Cloudflare remains the edge/storage platform for DNS, TLS, WAF, CDN, Turnstile and private R2.
- Repository/service extraction still requires an ADR and evidence.

This amendment changes physical packaging/deployment precision, not domain ownership, event semantics, data ownership, API principles or the Day-4 evolution model.

## Initial physical topology

```text
Cloudflare
  |
  +-- homeowner-web
  +-- technician-web
  +-- operations-web
  +-- contractor-web
  +-- management-web
  +-- R2
  |
Railway project per environment
  |
  +-- homeowner-web
  +-- technician-web
  +-- operations-web
  +-- contractor-web
  +-- management-web
  +-- fixora-api
  +-- fixora-worker
  +-- fixora-ai-worker
  +-- postgres
  +-- redis
```

The earlier allowance to place Contractor Portal or Management Console inside `operations-web` is superseded for the implementation baseline. They remain code-shared through monorepo packages, but deploy independently.

# Amendment 2026-11-28: the `ecosystem` table list (FIX-ECO-001)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and correction W10-C8 (founder round 24, 2026-11-27; outline G-10). The text above is unchanged and reads together with this note. The `ecosystem` list is built as: `partners`, `partner_organizations`, `integrations`, `integration_credential_refs` (in place of `integration_credentials`: the table holds a reference to a secret, never the credential, OD-W10-06 A), `external_identifiers`, `webhook_endpoints`, `webhook_deliveries`, `partner_entitlements`, `external_catalog_refs`, `sync_checkpoints` (added: the `SyncCheckpoint` entity of the Ecosystem specification section 3) and `aggregate_operations` (the domain's idempotency keys, as in every domain schema). Migration `0094_ecosystem-foundation.sql`, number allotted by the lead at merge.

# Amendment 2026-12-01: the Production release order and the bad-deployment rollback (FIX-DEP-008)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and correction W11-C10 (founder round 28, 2026-11-28; outline section 11, wording closed at planning). The text above is unchanged and reads together with this note.

- **Section 36, the order in Production.** Merge to `main`; CI (`checks`); Staging deploys the commit and its smoke check passes at it; the owner's recorded approval of that commit (`deploy/railway/promotions/production/`, checked by `scripts/railway/promote.mjs check`); a fresh backup; the API's pre-deploy migrates with a separate migration login; the API and the workers start only when the ledger holds every migration their build carries and none newer; the Production smoke check; post-deploy health checks. "Build immutable artifact/image" stays open as OD-W11-07: until it is decided, Production rebuilds the approved commit from source and the approval names that commit.
- **Section 36, Development and Staging.** They release every green `main` commit with no approval step and one database login (OD-DEP-002-03, OD-DEP-002-02; the recorded deviation OD-DEP-007-03).
- **Section 37, Production.** Migrations run as the migration login, which owns the schemas; the application login holds data privileges only and cannot run DDL (OD-W11-23 A). An older build never starts against a newer ledger, so a rollback across a migration is a roll-forward.
- **Section 57, "Bad deployment rollback".** The runbook is `deploy/railway/README.md`, section "Production promotion and rollback (FIX-DEP-008)", owner platform.

# Amendment 2026-12-01: the `growth` table list (FIX-GROW-001)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and the decisions of founder round 27 (2026-11-28). The text above is unchanged and reads together with this note. The `growth` list is built as: `campaigns`, `campaign_versions`, `audience_definitions`, `segments`, `campaign_triggers`, `eligibility_rules`, `suppression_rules`, `campaign_runs`, `campaign_recipients`, `attributions`, `lifecycle_states` and `aggregate_operations` (the domain's idempotency keys, as in every domain schema). `offers` and `promotions` are not created (OD-W9-08 A: no monetary offer), and no experiment table is created (OD-W9-11 A). Migration `0108_growth-foundation.sql`, number allotted by the lead at merge.

# Amendment 2026-12-01: the `ecosystem` table list (FIX-ECO-004)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), with the FIX-ECO-004 plan (`docs/implementation/FIX-ECO-004-plan.md`, decision D-14). The text above is unchanged and reads together with this note. The `ecosystem` list gains `attention_items`: an item needing a person, under OD-W10-14 A. Migration `0121_ecosystem-deliveries-and-attention.sql`; its number is a placeholder that the lead allots at merge. The six Ecosystem jobs run on an integration lane of their own inside `fixora-worker` (OD-W10-16 A), so no new deployable or queue is added.

# Amendment 2026-12-01: the `intelligence` table list (FIX-INT-001)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), the decisions of founder round 27 (2026-11-28) and the Wave 9 outline's A-5 (the domain specification is authoritative for its entities; the plans list the tables they create and this note records the difference). The text above is unchanged and reads together with this note. The `intelligence` list is built as: `event_projections`, `analytics_facts` (added: the `AnalyticsFact` entity of the Intelligence specification section 3), `metric_definitions`, `metric_values`, `metric_value_sources` (added: the canonical events a metric value counted, invariant 2), `experiments`, `experiment_assignments` (OD-W9-11 A: created, with no experiment able to run), `model_evaluations` and `aggregate_operations` (the domain's idempotency keys, as in every domain schema). `geospatial_cells`, `demand_forecasts` and `supply_forecasts` are not created (OD-W9-16 A), and neither is `feature_projections`, which the list above omits (OD-W9-16 A). Migration `0124_intelligence-foundation.sql`, number allotted by the lead at merge.

# Amendment 2026-12-25: `fixora-api` may hold an AI key for label reading (FIX-DIAG-013 step 3)

The recommended option, taken by the lead under the part-owner's standing instruction of 2026-12-24, not a separate answer. The text above is unchanged and reads together with this note. In section 29, `AI_PROVIDER_KEYS` stands for two keys that are never the same one: the diagnosis key, held by `fixora-ai-worker` only, and `LABEL_READING_PROVIDER_API_KEY`, held by `fixora-api` only. The reason, the options not taken (a private entry in `fixora-ai-worker`; the queue) and what must be true before a real key is placed (its own spend limit at the provider and its own off switch) are in ADR-0016, amendment of 2026-12-25. While label reading names a provider, `fixora-api` also needs `REDIS_URL`, for the rate limit of that one operation; while it names none, no environment gives it one. This is the design only: no environment has this key, and creating it, placing it, setting the limit and switching label reading on are the owners' own steps.
