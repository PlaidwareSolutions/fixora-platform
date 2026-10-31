# FIXORA

# Revised Product & Architecture Roadmap

## Day-4 Capable, Day-1 Operable

**Purpose:** Revise the Fixora delivery roadmap so the platform is
deliberately designed for the mature Day-4 vision from the beginning,
while only deploying and operating the complexity justified at each
stage.

**Primary build agent:** Claude / AI-assisted engineering.

**Infrastructure constraint:** Railway.com + Cloudflare.com.

**Core strategy:**

> **Design and implement for Day 4. Deploy and operate only the Day-4
> components that provide value today.**

This roadmap replaces a narrow "build Day 1 now and redesign later"
approach with a **Day-4-capable architecture implemented through staged
activation**.

------------------------------------------------------------------------

# 1. Why the Roadmap Is Changing

The original implementation direction correctly avoided premature
microservices and proposed a modular monolith with separate workers.
That remains a sound deployment strategy.

What changes is the **design target**.

Fixora should not build an MVP that assumes it will later be
re-architected. Instead, it should define its mature domain model, event
model, policy model, Digital Twin, AI governance, regional model,
observability conventions, provider abstractions, and repository
boundaries now.

The guiding distinction is:

``` text
BUILD DAY-4 CONCEPTS NOW
but
DO NOT DEPLOY DAY-4 INFRASTRUCTURE UNTIL NEEDED
```

Claude can generate a large amount of code quickly. The limiting factor
is not code generation; it is whether the resulting system is
understandable, testable, observable, secure, and operationally
manageable.

Therefore:

-   Invest heavily now in **boundaries, contracts, data ownership,
    invariants, event standards, state machines, policy, provenance, AI
    governance, observability, and architecture tests**.
-   Delay infrastructure whose only purpose is distributed-system scale
    that does not yet exist.
-   Preserve clean extraction seams so modules can later become services
    without domain redesign.

------------------------------------------------------------------------

# 2. Target Outcome

The intended progression is:

``` text
Business Capability Blueprint
        ↓
13-Domain Architecture
        ↓
Day-4 Target Architecture
        ↓
Day-4-Compatible Initial Deployment
        ↓
Vertical-Slice Implementation
        ↓
Measured Architecture Evolution
```

Fixora should reach launch with:

1.  A mature **logical architecture**.
2.  A deliberately simpler **physical deployment**.
3.  Machine-readable constraints that Claude and CI can enforce.
4.  Clear criteria for when a module should become an independent
    service.
5.  No need for a major conceptual rewrite as the business grows.

------------------------------------------------------------------------

# 3. The Architecture Philosophy

## 3.1 Design the domain like a large platform

Fixora should explicitly model:

-   Customer & Identity
-   Home Intelligence
-   Diagnosis & AI
-   Marketplace Supply
-   Marketplace Fulfillment
-   Service Execution
-   Commerce
-   Trust & Risk
-   Engagement
-   Growth & Demand Orchestration
-   Operations
-   Intelligence Platform
-   Ecosystem Platform

These remain the 13 primary domains.

## 3.2 Implement the first version like a disciplined startup

Do not automatically turn 13 domains into 13 network services.

Initially, most domains remain independently structured modules inside
the core API, with separate workers only where workload characteristics
already justify it.

## 3.3 Optimize for extraction, not distribution

A module should be structured so it **can** become a service.

That does not mean it **must** become a service today.

## 3.4 Shared infrastructure does not mean shared ownership

One PostgreSQL cluster is acceptable initially.

Cross-domain table mutation is not.

One queue system is acceptable initially.

Unversioned, ad-hoc events are not.

One API deployment is acceptable initially.

Circular module dependencies are not.

------------------------------------------------------------------------

# 4. What We Should Build for Day 4 Immediately

The following capabilities are worth implementing correctly from the
beginning because changing them later is expensive.

## 4.1 Domain ownership

Every significant business entity must have exactly one owning domain.

Example:

``` text
Payment          -> Commerce
WorkOrder        -> Service Execution
Equipment        -> Home Intelligence
Technician       -> Marketplace Supply
Campaign         -> Growth
```

Other domains consume information through interfaces, projections, or
events.

They do not directly write another domain's tables.

## 4.2 Explicit state machines

Important workflows must use explicit states and controlled transitions
rather than free-form status fields.

Examples:

-   Diagnostic Case
-   Media Processing
-   Contractor Onboarding
-   Technician Eligibility
-   Job Offer
-   Appointment
-   Work Order
-   Scope Change
-   Payment
-   Payout
-   Complaint
-   Claim
-   Campaign
-   Integration/Webhook

State transitions should be server-validated, audited, and tested.

## 4.3 Canonical events

All externally meaningful state changes should create stable, versioned
business events.

Examples:

``` text
fixora.property.created.v1
fixora.diagnostic.analysis.completed.v1
fixora.marketplace.job.accepted.v1
fixora.service.scope.changed.v1
fixora.commerce.payment.captured.v1
fixora.home.equipment.replaced.v1
```

A common event envelope should contain:

``` text
event_id
event_type
event_version

aggregate_type
aggregate_id

occurred_at

actor
market_id

correlation_id
causation_id

payload
metadata
```

## 4.4 Transactional outbox

Critical state changes and their corresponding business events should
commit atomically.

Example:

``` text
BEGIN

work_order.status = COMPLETED
insert outbox_event(WORK_COMPLETED)

COMMIT
```

A worker publishes/processes the event afterward.

This prevents database state from changing without its corresponding
event being preserved.

## 4.5 Idempotency

Idempotency must be a platform-level capability for:

-   Job acceptance
-   Scope approval
-   Payment authorization
-   Payment capture
-   Refunds
-   Payout actions
-   Provider webhooks
-   Worker jobs
-   Integration calls
-   Campaign recipient processing

## 4.6 Policy engine

Do not scatter business/risk rules throughout application code.

Policies should be explicit, versioned, effective-dated, and scoped.

Potential scopes:

``` text
global
country
state
market
service region
trade
service category
```

Policy examples include:

-   Technician insurance requirements
-   Credential requirements
-   DIY eligibility
-   Human-review thresholds
-   Payout holds
-   Customer review windows
-   Cancellation rules
-   Quality suspension thresholds

Owner-stated numeric values remain configurable until formally approved.

## 4.7 Regional and market model

Fixora must not encode "Houston" as an assumption.

Model:

``` text
Country
State
Market
ServiceRegion
Community
GeoCell
Property
```

Initially the data may only contain one launch market, but the
architecture should support many.

Regional configuration can eventually govern:

-   Policies
-   Technician supply
-   Pricing
-   Service categories
-   Operating hours
-   Promotions
-   Partner relationships
-   Weather logic
-   SLA targets

## 4.8 Property Digital Twin

The Digital Twin should be treated as a foundational data product from
the beginning.

``` text
Property
├── Builder
├── Community
├── FloorPlan
├── Systems
├── Equipment
├── Warranties
├── Documents
├── Observations
├── Maintenance
├── Diagnostics
├── WorkOrders
├── InstalledParts
└── ServiceHistory
```

Do not postpone the schema until "later intelligence."

## 4.9 Provenance model

Every material property fact should identify how Fixora knows it.

Minimum provenance categories:

``` text
USER_PROVIDED
DOCUMENT_EXTRACTED
BUILDER_TEMPLATE
MANUFACTURER_DATA
AI_INFERRED
HUMAN_REVIEWED
TECHNICIAN_CONFIRMED
SYSTEM_DERIVED
```

A builder default must not silently become a confirmed property fact.

## 4.10 AI governance

Every AI result should record enough information to evaluate and
reproduce the decision context:

``` text
provider
model
model_version

prompt_id
prompt_version
rule_version

input references
property-context version

output
confidence

latency
usage
cost

human review
human override

technician finding
final outcome
```

AI output must remain separate from technician-confirmed facts.

## 4.11 Provider abstractions

External vendors should be behind interfaces from the beginning.

Examples:

``` text
VisionModel
TranscriptionModel
ReasoningModel
EmbeddingModel

PaymentGateway
MarketplacePayoutProvider

EmailProvider
SmsProvider
PushProvider

MediaStorage

GeoService
RouteService
EtaService

IdentityProvider
CredentialVerificationProvider
```

Fixora business logic must not be littered with provider-specific code.

## 4.12 Observability and traceability

Every request, event, and background job should support correlation
context.

Where applicable:

``` text
request_id
correlation_id
causation_id

user_id
property_id
diagnostic_case_id
work_order_id
technician_id
market_id
```

A production incident should be reconstructable end to end.

## 4.13 Human fallback

Automation failure should create an operational path, not a dead end.

``` text
AUTOMATION FAILED
        ↓
     OPS CASE
        ↓
HUMAN RESOLUTION
```

This applies to uncertain AI, matching failure, credential ambiguity,
payment exceptions, disputes, and claims.

------------------------------------------------------------------------

# 5. What We Should Not Build Yet

The mature architecture can be designed now without deploying
unnecessary infrastructure.

Do not introduce the following solely because a future diagram may
contain them:

-   13 separate databases
-   20-40 independently deployed microservices
-   Kubernetes
-   Service mesh
-   Kafka merely for "event-driven architecture"
-   Dedicated graph database solely because the conceptual model is a
    graph
-   Multi-region active/active transactional databases
-   Full ML feature store
-   Full in-house model-training platform
-   Complex distributed workflow engine without demonstrated need
-   High-frequency real-time infrastructure before location/chat
    workloads require it

These are operational commitments, not architecture quality badges.

Claude can generate distributed code quickly, but it cannot remove the
inherent failure modes of distributed systems.

------------------------------------------------------------------------

# 6. Revised Development Strategy

The roadmap now has two dimensions:

1.  **Target architecture maturity** - design toward Day 4.
2.  **Operational activation** - activate only what the business
    currently needs.

The implementation should therefore be driven by **vertical business
slices**, not by trying to finish every domain independently.

------------------------------------------------------------------------

# 7. Phase A - Architecture Foundation & Constitution

## Objective

Define the rules that every Claude-generated implementation must follow.

## Deliverables

### A1. Architecture Constitution

A concise, enforceable set of non-negotiable architecture rules.

### A2. Domain registry

A canonical list of the 13 domains and their responsibilities.

### A3. Domain manifests

Each domain receives a machine-readable manifest describing:

-   Entities owned
-   Operations owned
-   APIs exposed
-   Events published
-   Events consumed
-   Allowed dependencies
-   Forbidden dependencies
-   Data sensitivity
-   Consistency class
-   Failure mode
-   Expected future extraction characteristics

### A4. Architecture Decision Record process

Use ADRs for durable architectural decisions.

Examples:

-   ADR-001 Modular monolith with extractable modules
-   ADR-002 PostgreSQL as initial transactional store
-   ADR-003 Transactional outbox
-   ADR-004 Redis/BullMQ initial async transport
-   ADR-005 Cloudflare R2 for private media
-   ADR-006 Provider adapter pattern
-   ADR-007 REST + SSE initial interaction model
-   ADR-008 AI outputs separated from confirmed facts
-   ADR-009 Regional hierarchy
-   ADR-010 Policy engine

### A5. Dependency rules

Define allowed module directions and prohibit circular coupling.

### A6. Architecture tests

CI should fail when forbidden dependencies are introduced.

## B1. Client/PWA foundation

Before full feature implementation:

- Define Web App Manifest conventions.
- Define service-worker lifecycle and cache-versioning strategy.
- Build shared `pwa-core`.
- Build shared API client with request/build/correlation metadata.
- Build offline operation envelope and server idempotency integration.
- Define allowlisted offline mutations.
- Build technician reconnect/sync primitives.
- Define evidence upload state machine.
- Validate camera/media and location permission flows.
- Define push-notification abstraction without making push mandatory for launch.
- Add automated PWA installability, stale-client, replay, and conflict tests.
- Preserve a client-neutral API seam for future native technician applications.

## Exit gate

No production feature work begins until the architecture rules, domain
registry, repository boundaries, and CI enforcement approach are
documented.

------------------------------------------------------------------------

# 8. Phase B - Day-4-Compatible Repository & Platform Skeleton

## Objective

Create the repository structure Claude will use for all implementation
work.

The experience architecture is now explicit:

``` text
Homeowner    -> mobile-first installable PWA
Technician   -> mobile-first installable PWA with future native seam
Operations   -> desktop-first web app
Contractor   -> responsive web app
Management   -> desktop-first privileged web app
```

PWA capability is part of the platform foundation, not a late UI enhancement. Phase B therefore includes shared service-worker conventions, manifest conventions, client versioning, safe cache rules, offline mutation primitives, reconnect synchronization, and client-neutral API contracts.

## Recommended structure

``` text
/apps
  homeowner-pwa
  technician-pwa
  operations-web
  api
  worker
  ai-worker

/domains
  customer-identity
  home-intelligence
  diagnosis-ai
  marketplace-supply
  marketplace-fulfillment
  service-execution
  commerce
  trust-risk
  engagement
  growth
  operations
  intelligence
  ecosystem

/platform
  auth
  database
  events
  outbox
  queues
  audit
  policy
  idempotency
  observability
  storage
  ai
  payments
  notifications
  realtime
  geospatial
  configuration
  feature-flags

/contracts
  api
  events
  schemas

/packages
  ui
  design-system
  auth-client
  api-client
  pwa-core
  offline-sync
  media-capture
  observability-client

/docs
  architecture
  adr
  domains
  flows
  runbooks
```

The exact workspace implementation can use a TypeScript monorepo tool,
but the logical boundaries above should remain.

## Platform skeleton capabilities

-   Environment configuration
-   Database access and migrations
-   Authentication integration
-   Authorization framework
-   Audit events
-   Transactional outbox
-   Queue abstraction
-   Idempotency
-   Structured logging
-   Correlation IDs
-   Health/readiness
-   Error taxonomy
-   Feature flags
-   Policy framework
-   R2 abstraction
-   AI provider abstraction
-   Payment abstraction
-   Notification abstraction
-   Testing harness

## Exit gate

All applications deploy to development/staging and can execute one
trivial end-to-end request with tracing and an outbox event.

------------------------------------------------------------------------

# 9. Phase C - Foundation Data Models

## Objective

Implement the Day-4-capable foundational models before feature-heavy
vertical slices.

## C1. Identity and household

Implement:

-   User
-   Household
-   Membership
-   Roles/permissions
-   Property-access grants
-   Consent
-   Communication preferences
-   Terms acceptance

## C2. Geography

Implement:

-   Country
-   State
-   Market
-   ServiceRegion
-   Community
-   GeoCell or appropriate spatial representation

## C3. Property Digital Twin foundation

Implement:

-   Property
-   Builder
-   Community
-   FloorPlan
-   PropertySystem
-   Equipment
-   EquipmentIdentifier
-   Warranty
-   Document
-   Observation
-   ProvenanceRecord

## C4. Policy foundation

Implement:

-   PolicyDefinition
-   PolicyVersion
-   PolicyScope
-   PolicyCondition
-   PolicyDecision

## C5. Platform history

Implement:

-   AuditEvent
-   OutboxEvent
-   IdempotencyRecord
-   FeatureFlag
-   ModelVersion
-   PromptVersion

## Exit gate

A homeowner can create a household and property, add equipment, and
Fixora can clearly distinguish user-provided, inferred,
template-derived, and confirmed facts.

------------------------------------------------------------------------

# 10. Phase D - Vertical Slice 1: Diagnose a Problem

## Business journey

``` text
Homeowner
→ Property
→ Issue Intake
→ Guided Capture
→ Media Upload
→ Safety Screening
→ AI Analysis
→ Human Review when required
→ Recommendation
→ Preliminary Scope
→ Preliminary Estimate
```

## Domains exercised

-   Customer & Identity
-   Home Intelligence
-   Diagnosis & AI
-   Trust & Risk
-   Operations
-   Intelligence Platform

## Required Day-4 architecture features

-   R2 private media
-   Media metadata
-   AI provider abstraction
-   Prompt/model versioning
-   Safety policy evaluation
-   Provenance-aware property context
-   Human-review queue
-   Structured AI result
-   Canonical events
-   Outbox
-   Correlation IDs

## Exit gate

An invited real user can submit an issue from a mobile browser and
receive an auditable preliminary result with no unsafe automation.

------------------------------------------------------------------------

# 11. Phase E - Vertical Slice 2: Technician Supply & Qualification

## Business journey

``` text
Contractor invited
→ Profile
→ Technician
→ Credentials
→ Insurance
→ Payment readiness
→ Training
→ Service profile
→ Availability
→ Eligibility
→ Activation
```

## Domains exercised

-   Marketplace Supply
-   Trust & Risk
-   Commerce
-   Operations
-   Engagement

## Required architecture features

-   Versioned credential evidence
-   Policy-driven eligibility
-   Expiration handling
-   Provider adapters
-   Manual verification fallback
-   Audit trail

## Exit gate

Fixora can determine whether a technician may receive a specific job at
a specific point in time.

------------------------------------------------------------------------

# 12. Phase F - Vertical Slice 3: Book, Match & Dispatch

## Business journey

``` text
Customer accepts service route
→ Service Request
→ Candidate generation
→ Eligibility filter
→ Ranking
→ Job Offer
→ Technician Accepts
→ Appointment
→ En Route
→ ETA
→ Arrival
```

## Domains exercised

-   Marketplace Fulfillment
-   Marketplace Supply
-   Service Execution
-   Trust & Risk
-   Engagement
-   Operations
-   Intelligence

## Initial implementation

Matching can remain deterministic.

Real-time can initially use REST + polling/SSE.

Technician location can remain limited and purpose-specific.

## Exit gate

Fixora can fulfill a real job with automated matching and a manual
Operations fallback.

------------------------------------------------------------------------

# 13. Phase G - Vertical Slice 4: Technician Performs Work

## Business journey

``` text
Technician reviews diagnostic brief
→ Confirms diagnosis
→ Confirms scope

or

→ Proposes scope change
→ Customer reviews
→ Customer approves
→ Work begins

→ Evidence
→ Parts used
→ Completion
→ Customer sign-off
```

## Domains exercised

-   Service Execution
-   Diagnosis & AI
-   Home Intelligence
-   Commerce
-   Trust & Risk
-   Operations

## Non-negotiable invariant

Professional work does not receive final scope/price commitment solely
from the AI result.

Technician confirmation remains required according to approved policy.

## Exit gate

Scope changes are versioned, approved, auditable, and tied to payment
adjustments.

------------------------------------------------------------------------

# 14. Phase H - Vertical Slice 5: Payments, Payouts & Closure

## Business journey

``` text
Payment authorization
→ Scope-adjusted authorization where required
→ Work completed
→ Customer sign-off / review policy
→ Capture
→ Platform economics
→ Payout eligibility
→ Payout
→ Reconciliation
```

## Required architecture

-   Provider-independent payment interfaces
-   Idempotency
-   Immutable transaction records
-   Webhook deduplication
-   Reconciliation jobs
-   Risk/payout holds
-   Operations exception flow

## Exit gate

Controlled paid pilot can complete transaction, refund, scope-change,
failed-payment, failed-payout, and reconciliation scenarios.

------------------------------------------------------------------------

# 15. Phase I - Vertical Slice 6: Close the Learning Loop

## Business journey

``` text
Job closes
→ Technician-confirmed findings retained
→ Parts recorded
→ Service outcome recorded
→ Digital Twin updated
→ AI prediction compared to outcome
→ Estimate variance measured
→ Technician quality updated
→ Maintenance schedule recalculated
```

## Strategic reason

This is the point where Fixora begins accumulating its own defensible
home-maintenance intelligence.

## Exit gate

Every completed professional job leaves behind structured,
provenance-aware learning data.

------------------------------------------------------------------------

# 16. Phase J - Growth & Demand Orchestration

## Business objective

Move from passive demand capture to intelligent, trust-first lifecycle
engagement.

## Initial capabilities

-   Maintenance reminders
-   Warranty reminders
-   Deferred-case re-engagement
-   Referral flows
-   Seasonal maintenance
-   Basic lifecycle state

## Advanced capabilities

-   Nearby-technician campaigns
-   Technician capacity campaigns
-   Neighborhood service days
-   Weather-triggered campaigns
-   Post-event inspections
-   Equipment-age outreach
-   Predictive maintenance
-   Builder/HOA programs

## Architecture requirements

Growth determines:

``` text
WHO
WHY
WHEN
```

Engagement determines:

``` text
HOW
```

Immediately before promotional delivery, the platform must check current
consent, preferences, suppression, and frequency policy.

## Exit gate

Campaigns are measurable by incremental completed work, customer
satisfaction, route density, and contribution - not merely clicks.

------------------------------------------------------------------------

# 17. Phase K - Ecosystem & Property Intelligence Expansion

## Capabilities

-   Builder templates
-   Manufacturer catalogs
-   Equipment intelligence
-   Parts compatibility
-   Supply-house integration
-   HOA programs
-   Property-manager integrations
-   Partner APIs/webhooks
-   Warranty-related integrations

## Design rule

External systems remain behind adapters.

Fixora transactional domains do not directly depend on partner
databases.

## Exit gate

Partner integration failure cannot normally prevent core Fixora service
fulfillment.

------------------------------------------------------------------------

# 18. Phase L - Advanced Marketplace Intelligence

Activate only after useful operational data exists.

Capabilities can include:

-   Route optimization
-   Acceptance prediction
-   Duration prediction
-   Capacity forecasting
-   Demand forecasting
-   Supply-shortage detection
-   Dynamic neighborhood density planning
-   More advanced matching/ranking
-   Technician opportunity alerts
-   Open-capacity recovery

The policy and hard-eligibility layers must remain authoritative even
when ML ranking is introduced.

------------------------------------------------------------------------

# 19. Phase M - Predictive Home Intelligence

Capabilities:

-   Home Health
-   Equipment lifecycle modeling
-   Predictive maintenance
-   Failure-pattern intelligence
-   Home Timeline
-   Warranty lifecycle
-   Replacement planning
-   Home Maintenance Autopilot

Example:

``` text
Maintenance due
+ homeowner preference
+ trusted technician
+ nearby route
+ available appointment
→ proactive recommendation
```

The mature product moves from:

``` text
Tell Fixora when something breaks
```

toward:

``` text
Fixora helps manage the health of the home
```

------------------------------------------------------------------------

# 20. Deployment Strategy: Day-4 Capable, Day-1 Operable

A more ambitious logical design does **not** require immediate
microservices.

## Initial application surfaces

Because homeowner, technician, and operations experiences are materially
different, structure them as separate applications from the beginning:

``` text
homeowner-pwa      # mobile-first, installable, online-first
technician-pwa     # mobile-first, installable, offline-resilient
operations-web     # desktop-first
```

The Contractor Portal and Management Console remain separate logical
applications. They may initially share an internal web deployment if that
reduces operational overhead.

The Homeowner PWA should emphasize low-friction entry, camera/media capture,
installability, safe caching, and push readiness.

The Technician PWA requires stronger field resilience: current-job cache,
draft persistence, explicit offline mutation queues, reconnect synchronization,
idempotency, version-conflict handling, and a backend contract that can later
support a native mobile client without redesign.

All client caches remain non-authoritative. Fail-closed actions require current
server validation.

They may share design-system, API-client, PWA-core, offline-sync, media-capture,
observability, and contract packages.

## Initial backend deployments

``` text
api
worker
ai-worker
```

Potentially add a dedicated scheduler if the chosen queue/runtime design
warrants it.

## Initial data/infrastructure

``` text
Railway PostgreSQL
Railway Redis
Cloudflare R2
Cloudflare DNS/CDN/WAF/Turnstile
```

## Logical architecture

The core API contains the 13 domain modules.

Workers process background and AI/media workloads.

This is a **Day-4-compatible deployment**, not a Day-4 distributed
deployment.

------------------------------------------------------------------------

# 21. When to Extract a Module Into a Service

Service extraction must be evidence-based.

A module becomes a candidate when one or more of these conditions are
materially true:

## Independent scale

The workload must scale differently from the core API.

## Failure isolation

Its failures should not affect critical transactions.

## Security/compliance isolation

A separate boundary materially reduces risk or simplifies controls.

## Team ownership

A dedicated team needs independent release ownership.

## Technology specialization

The workload benefits from a different runtime, language, storage, or
deployment profile.

## Release independence

Core deployment coupling materially slows delivery.

## Stable data boundary

Ownership and contracts are mature enough to distribute safely.

Likely extraction candidates:

1.  Diagnosis / AI
2.  Commerce
3.  Marketplace Fulfillment
4.  Growth & Demand Orchestration
5.  Intelligence Platform
6.  Ecosystem Platform

Do not extract merely because something is a separate domain.

------------------------------------------------------------------------

# 22. Architecture Maturity Stages

"Day 1, Day 2, Day 3, Day 4" should describe maturity, not literal time.

## Day 1 - Controlled launch

Architecture:

-   Separate user applications
-   Modular API
-   General worker
-   AI worker
-   PostgreSQL
-   Redis
-   R2
-   Transactional outbox
-   Human fallback

Business target:

Prove the complete trusted operating loop.

## Day 2 - Proven dense local marketplace

Possible changes:

-   AI becomes a more explicit service boundary
-   Fulfillment may separate
-   Growth workers scale independently
-   Event transport matures
-   Better routing/location
-   More operational automation

## Day 3 - Multi-market platform

Possible platform boundaries:

-   Customer Platform
-   Home Intelligence Platform
-   AI Decision Platform
-   Marketplace Platform
-   Service Platform
-   Commerce Platform
-   Trust Platform
-   Growth Platform
-   Data & Intelligence Platform

Geography becomes a strong partition/configuration concern.

## Day 4 - Intelligent home operating platform

Mature characteristics:

-   Home Knowledge Graph
-   Predictive Home Intelligence
-   Rich marketplace orchestration
-   Real-time location/dispatch
-   Advanced recommendation/ranking
-   Mature data/ML platform
-   Ecosystem APIs
-   Autonomous maintenance proposals
-   Regional/national scale

------------------------------------------------------------------------

# 23. Transition Triggers

Do not migrate architectures because a calendar date arrived.

## Day 1 -\> Day 2 triggers

Examples:

-   AI workload materially competes with other processing
-   Matching volume or latency becomes significant
-   Technician location/ETA becomes operationally important
-   Worker queues need independent scaling
-   Campaign processing becomes large
-   Human operations bottlenecks show repeatable automation
    opportunities
-   Local marketplace economics and quality are proven

## Day 2 -\> Day 3 triggers

Examples:

-   Multiple independent markets
-   Large regional supply pools
-   Independent engineering ownership
-   Database workload isolation becomes necessary
-   Real-time dispatch becomes critical
-   Event consumer count grows significantly
-   Analytics requires warehouse architecture

## Day 3 -\> Day 4 triggers

Examples:

-   Large multi-region operation
-   Large property/equipment corpus
-   Sufficient confirmed outcome data for predictive models
-   Mature recurring maintenance behavior
-   Meaningful builder/manufacturer/HOA ecosystem
-   Predictive/autonomous orchestration demonstrates economic and
    customer value

------------------------------------------------------------------------

# 24. Claude-Specific Engineering Strategy

Using Claude changes the importance of documentation.

Because code can be generated quickly, architecture rules must be made
**machine-consumable and testable**.

Do not rely only on prose.

Claude should be given:

1.  `CLAUDE.md`
2.  Architecture Constitution
3.  Domain manifests
4.  ADRs
5.  Canonical event standard
6.  API contracts
7.  State-machine definitions
8.  Data ownership matrix
9.  Test and Definition-of-Done rules
10. Dependency architecture tests

------------------------------------------------------------------------

# 25. Architecture Constitution

The following rules should become non-negotiable.

1.  Every business entity has exactly one owning domain.
2.  Cross-domain table writes are prohibited.
3.  Domain state changes occur only through domain operations.
4.  Every externally meaningful state change emits a canonical event.
5.  Events are immutable and versioned.
6.  Financial operations are idempotent.
7.  AI output never overwrites technician-confirmed truth.
8.  Every inferred property fact records provenance.
9.  Policies are versioned configuration rather than scattered
    constants.
10. External vendors are accessed through adapters.
11. Async consumers must be idempotent.
12. Important events use the transactional outbox.
13. Operations overrides require actor, reason, authorization, and audit
    event.
14. Analytics cannot mutate transactional state.
15. Growth cannot bypass consent/suppression.
16. Safety-critical failures fail closed.
17. Automation failures have human fallback.
18. Domain modules may not directly access another domain's
    repositories/tables.
19. Every material workflow has an explicit state machine.
20. Every request/job/event carries correlation context.
21. No service extraction without an ADR and evidence-based rationale.
22. No new infrastructure dependency without an owner, operational
    purpose, failure model, and rollback path.
23. Sensitive media remains private by default.
24. AI/provider calls cannot be embedded directly in controllers or
    domain entities.
25. Tests must verify business invariants, not only happy-path HTTP
    responses.

------------------------------------------------------------------------

# 26. Domain Manifest Standard

Each domain should maintain a machine-readable manifest.

Example:

``` yaml
domain: commerce
version: 1

owns:
  - Payment
  - Authorization
  - Capture
  - Refund
  - Payout
  - ReconciliationItem

operations:
  - authorize_payment
  - capture_payment
  - refund_payment
  - release_payout

publishes:
  - PAYMENT_AUTHORIZED
  - PAYMENT_CAPTURED
  - REFUND_COMPLETED
  - PAYOUT_RELEASED

consumes:
  - SCOPE_CHANGE_APPROVED
  - WORK_COMPLETED
  - CUSTOMER_SIGNED_OFF

allowed_dependencies:
  - service-execution
  - trust-risk
  - customer-identity

forbidden_dependencies:
  - growth
  - intelligence

consistency:
  default: strong

failure_mode:
  default: fail_closed

future_extraction:
  candidate: true
  reasons:
    - security
    - audit
    - independent_scale
```

Claude must consult the domain manifest before adding dependencies.

------------------------------------------------------------------------

# 27. ADR Standard

Every durable architectural choice should be documented.

ADR format:

``` text
Title
Status
Date

Context

Decision

Alternatives considered

Consequences

Migration / rollback considerations

Related domains
Related events
Related policies
```

Claude should not silently change an accepted ADR.

A conflicting implementation should either conform or propose a
superseding ADR for human approval.

------------------------------------------------------------------------

# 28. Canonical Event Standard

All domain events should use the common envelope.

Recommended fields:

``` text
event_id
event_type
event_version

aggregate_type
aggregate_id

occurred_at
recorded_at

actor_type
actor_id

market_id

correlation_id
causation_id

payload
metadata
```

Rules:

-   Event names describe business facts in past tense.
-   Events are immutable.
-   Payload schemas are versioned.
-   Breaking changes require a new version.
-   Consumers must be idempotent.
-   Event publication for critical state changes uses the outbox.
-   Analytics events must not be confused with authoritative business
    events.

------------------------------------------------------------------------

# 29. AI Governance Standard

Claude-generated AI workflows must preserve:

-   Model/provider abstraction
-   Prompt versioning
-   Rule versioning
-   Structured outputs
-   Confidence
-   Safety classification
-   Limitations
-   Input references
-   Property-context version
-   Human-review outcome
-   Technician-confirmed outcome
-   Latency
-   Usage/cost where available

AI must be able to return:

``` text
NOT_ENOUGH_EVIDENCE
```

rather than invent certainty.

Safety policy can override AI recommendation routing.

------------------------------------------------------------------------

# 30. Observability Standard

Every service/application/worker should emit structured telemetry.

Minimum fields:

``` text
timestamp
level
service
environment

request_id
correlation_id
causation_id

actor_id

market_id
property_id
diagnostic_case_id
work_order_id
technician_id

operation
duration_ms
result
error_code
```

No sensitive video, secrets, payment credentials, or unnecessary
personal information should be written to logs.

------------------------------------------------------------------------

# 31. Definition of Done for Claude-Generated Work

A feature is not complete merely because code compiles.

Minimum completion criteria:

1.  Domain ownership is correct.
2.  State transitions are explicit.
3.  Authorization is enforced server-side.
4.  Relevant policy is evaluated.
5.  Events are defined and versioned.
6.  Outbox is used where required.
7.  Async handlers are idempotent.
8.  Audit behavior exists for sensitive actions.
9.  Structured logs/correlation exist.
10. Unit tests cover business rules.
11. Integration tests cover persistence and interactions.
12. Failure paths are tested.
13. No forbidden domain dependency is introduced.
14. API contract is documented.
15. Migration is included.
16. Feature is deployable in development/staging.
17. Manual fallback exists where required.
18. Documentation/domain manifest is updated.
19. Security/privacy review points are addressed.
20. Build, lint, typecheck, and test suite pass.

------------------------------------------------------------------------

# 32. Claude Work Protocol

Claude should be instructed to work in small, reviewable increments.

For every feature:

``` text
1. Read CLAUDE.md
2. Read Architecture Constitution
3. Read relevant domain manifest(s)
4. Read applicable ADR(s)
5. Identify owning domain
6. Identify invariants and state transition
7. Identify sync dependencies
8. Identify events
9. Identify failure handling
10. Propose implementation plan
11. Implement
12. Add tests
13. Update contracts/docs/manifests
14. Run architecture/lint/typecheck/tests
15. Report what changed and unresolved decisions
```

Claude must not silently make a founder/legal/commercial decision.

When encountering an unresolved decision, it should create or update an
explicit decision record rather than invent policy.

------------------------------------------------------------------------

# 33. Build Sequence for Claude

The recommended code sequence is:

``` text
Architecture foundation
↓
Repository/platform skeleton
↓
Identity + Geography + Digital Twin + Policy
↓
Diagnose vertical slice
↓
Supply qualification vertical slice
↓
Book/match/dispatch vertical slice
↓
Service execution vertical slice
↓
Commerce vertical slice
↓
Close learning loop
↓
Growth/lifecycle
↓
Ecosystem
↓
Advanced marketplace intelligence
↓
Predictive/autonomous home intelligence
```

This sequence maximizes end-to-end learning while preserving the mature
architecture.

------------------------------------------------------------------------

# 34. Documentation Set to Create Next

The next architecture exercise should produce a formal document set
rather than one giant document.

## A. Fixora Day-4 Target Architecture & Evolution Blueprint

Defines:

-   Day-4 logical architecture
-   Platform boundaries
-   Data architecture
-   Event architecture
-   AI architecture
-   Digital Twin / Knowledge architecture
-   Marketplace architecture
-   Growth architecture
-   Security/trust architecture
-   Regional architecture
-   Infrastructure evolution
-   Day 1 -\> Day 4 migration model

## B. Day-4-Compatible Initial Deployment Specification

Defines:

-   Applications
-   Railway services
-   Cloudflare components
-   PostgreSQL
-   Redis/queues
-   R2
-   Networking
-   environments
-   deployment topology
-   scaling
-   backups/recovery
-   secrets
-   observability

## C. Domain Architecture Specifications

One document per domain:

-   Ownership
-   Entity model
-   invariants
-   state machines
-   APIs
-   commands
-   events
-   dependencies
-   failure modes
-   privacy/security
-   scale/extraction characteristics

## D. Data Architecture Specification

-   PostgreSQL schemas
-   table ownership
-   keys
-   cross-domain references
-   migration strategy
-   provenance
-   audit
-   retention
-   partitioning strategy
-   future analytical replication

## E. Event Architecture Specification

-   canonical envelope
-   event catalog
-   schema registry convention
-   outbox
-   delivery
-   retries
-   dead letters
-   ordering
-   idempotency
-   correlation/causation

## F. AI Platform Specification

-   AI use cases
-   provider abstraction
-   model registry
-   prompts
-   safety
-   evaluation
-   human review
-   outcome comparison
-   latency/cost controls
-   future model routing

## G. API & Contract Specification

-   public APIs
-   internal interfaces
-   partner APIs
-   versioning
-   authentication
-   authorization
-   error model
-   idempotency

## H. Security, Privacy & Trust Specification

-   RBAC
-   consent
-   sensitive media
-   credential evidence
-   encryption
-   retention/deletion
-   payment boundaries
-   audit
-   admin overrides
-   incident response

## I. Observability & Operations Specification

-   logs
-   metrics
-   traces
-   correlation
-   alerts
-   dashboards
-   ops queues
-   runbooks
-   manual fallback

## J. Repository & Engineering Standards

-   monorepo layout
-   dependency rules
-   naming
-   testing
-   migrations
-   feature flags
-   CI/CD
-   coding-agent protocol

## K. End-to-End Sequence Specifications

At minimum:

1.  Diagnose a problem
2.  Book/match technician
3.  Technician travel/arrival
4.  Scope confirmation/change
5.  Payment/capture/payout
6.  Completion and Digital Twin update
7.  Nearby-technician campaign
8.  Warranty-expiration campaign
9.  Complaint/claim
10. Credential expiration/suspension

------------------------------------------------------------------------

# 35. How This Roadmap Should Be Used

This document is the **delivery roadmap and engineering governance
layer**.

It does not replace the detailed architecture documents.

It tells Claude and human reviewers:

-   What architectural destination to preserve
-   What order to build in
-   What complexity to activate now
-   What infrastructure to defer
-   What rules cannot be violated
-   What evidence triggers future extraction
-   What documentation must exist before implementation changes

The next step is to produce the **Fixora Day-4 Target Architecture &
Evolution Blueprint**, followed by the **Day-4-Compatible Initial
Deployment Specification**.

Those two documents become the architectural source of truth for the
Claude-driven build.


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

## Implementation transition

The roadmap now treats the following as the final architecture-to-build gate:

1. Repository & Workspace Specification.
2. Railway + Cloudflare Deployment Manifest.
3. Claude Engineering Operating Manual.
4. Master Requirements Catalog.
5. Requirement + Claude Prompt Templates.
6. Wave 0 detailed requirements/prompts.

After these are approved, implementation formally begins. New architecture work should be requirement- or ADR-driven.
