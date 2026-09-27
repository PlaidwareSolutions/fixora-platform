# FIXORA

# Day-4 Target Architecture & Evolution Blueprint
## Highest-Level Technical Architecture Source of Truth

**Document role:** This blueprint is the authoritative, highest-level technical architecture for Fixora. All lower-level architecture, deployment specifications, domain specifications, API contracts, event contracts, data models, Claude instructions, ADRs, and implementation plans must conform to it unless a superseding Architecture Decision Record is explicitly approved.

**Architecture strategy:** **Day-4 capable, Day-1 operable.**

**Primary build model:** Claude / AI-assisted engineering under explicit architecture governance.

**Infrastructure constraint:** Railway.com + Cloudflare.com.

---

# 1. Authority, Scope, and Normative Language

This document establishes:

- The Day-4 target architecture.
- The permanent logical boundaries Fixora should preserve.
- The evolution path from the initial deployment to mature platform scale.
- The allowed relationship between domains, applications, platform capabilities, data stores, workers, events, and external systems.
- The technical principles Claude must preserve while implementing the product.

Normative words have the following meaning:

- **MUST** - required for architectural conformance.
- **MUST NOT** - prohibited unless a superseding ADR is approved.
- **SHOULD** - expected default; exceptions require justification.
- **MAY** - optional or maturity-dependent.
- **TARGET** - intended Day-4 state, not necessarily Day-1 deployment.

This document deliberately separates **logical architecture** from **physical deployment**.

A capability can exist logically from Day 1 while remaining co-deployed with other capabilities until scale or risk justifies extraction.

---

# 2. Architectural Thesis

Fixora is not merely a home-repair booking application.

At maturity, Fixora is a **Home Intelligence and Services Operating Platform** connecting:

```text
Homeowners
   |
Homes / Property Digital Twins
   |
AI Decision Intelligence
   |
Marketplace Demand <-> Marketplace Supply
   |
Technicians / Contractors
   |
Service Execution
   |
Payments / Payouts
   |
Parts / Manufacturers / Builders / HOAs / Partners
   |
Service Outcomes
   |
Home Intelligence
```

The strategic flywheel is:

```text
HOME INTELLIGENCE
      |
      v
DIAGNOSIS / RECOMMENDATION
      |
      v
SERVICE DEMAND
      |
      v
MARKETPLACE FULFILLMENT
      |
      v
SERVICE EXECUTION
      |
      v
CONFIRMED OUTCOMES
      |
      v
HOME INTELLIGENCE
      |
      +--------------------+
      |                    |
      v                    v
PREDICTIVE CARE      GROWTH / DEMAND
```

The architecture must support that flywheel without requiring a conceptual rewrite.

---

# 3. Architecture Principles

## 3.1 One authoritative owner per business entity

Every core entity MUST have exactly one owning domain.

Other domains MAY read through APIs, projections, replicated read models, or events.

Other domains MUST NOT directly mutate the owning domain's tables.

## 3.2 Domain boundaries are permanent; deployment boundaries are evolutionary

The 13 business domains are logical boundaries.

They are not automatically microservices.

A module can begin in the modular core and later become an independent service without changing its ownership model.

## 3.3 Business state is changed by domain operations

A workflow state MUST NOT be changed by arbitrary database updates.

State transitions MUST occur through named business operations that enforce authorization, policy, invariants, audit, and event publication.

## 3.4 Events are business contracts

Meaningful state changes MUST publish versioned canonical events.

Events are immutable facts, not commands disguised as facts.

## 3.5 Strong consistency is reserved for business invariants

Strong consistency is required where incorrect concurrency can cause material harm:

- Authorization
- Consent enforcement
- Technician eligibility
- Exclusive job acceptance
- Scope approval
- Payment state
- Payout eligibility
- Active policy / risk hold

Derived intelligence SHOULD generally use eventual consistency.

## 3.6 AI is evidence-based decision support

AI MUST NOT overwrite technician-confirmed truth.

AI output, human review, technician finding, and final outcome MUST remain distinguishable.

The AI platform MUST support `NOT_ENOUGH_EVIDENCE`.

## 3.7 Safety and trust override conversion

Safety-critical failures fail closed.

Fixora MAY recommend no service, monitoring, warranty escalation, manufacturer support, or approved low-risk DIY rather than forcing a marketplace transaction.

## 3.8 Human operations is part of the architecture

Automation failure MUST have an intentional fallback path for cases that can safely be resolved manually.

## 3.9 External vendors are replaceable

Provider-specific integrations MUST be behind adapters.

Fixora business logic MUST depend on Fixora interfaces, not vendor SDKs.

## 3.10 Day-4 concepts are implemented early; Day-4 operational complexity is activated when justified

Fixora SHOULD implement stable domain contracts, event contracts, policy abstractions, provenance, observability, idempotency, and provider abstractions from the beginning.

Fixora MUST NOT introduce distributed infrastructure solely because it appears in the Day-4 target architecture.

---

# 4. Day-4 Platform Context

The mature Fixora platform serves five primary constituencies.

## 4.1 Homeowners and households

Capabilities include:

- Household identity and access
- Multiple properties
- Problem diagnosis
- Home records
- Maintenance
- Warranties
- Booking
- Tracking
- Payments
- Reviews
- Membership
- Predictive recommendations

## 4.2 Technicians and contractors

Capabilities include:

- Onboarding
- Credentials
- Insurance
- Training
- Service profile
- Availability
- Job offers
- Routing
- Job execution
- Scope changes
- Evidence
- Earnings and payouts
- Quality history

## 4.3 Fixora Operations

Capabilities include:

- AI review
- Safety review
- Dispatch exceptions
- Customer support
- Payment exceptions
- Credential review
- Complaints
- Claims
- Service recovery
- Incident handling
- Manual overrides

## 4.4 Partners

Potential partner classes:

- Builders
- HOAs
- Property managers
- Manufacturers
- Supply houses
- Warranty-related organizations
- Data providers
- Enterprise partners

## 4.5 Internal intelligence and business teams

Capabilities include:

- Marketplace analytics
- AI quality
- Unit economics
- Growth
- Experimentation
- Market expansion
- Forecasting
- Risk monitoring

---

# 5. Day-4 Logical Architecture

```text
+-----------------------------------------------------------------------+
|                         CLOUDFLARE EDGE                               |
| DNS | WAF | TLS | CDN | Bot/Abuse Protection | Turnstile | R2        |
| Later: Workers | Durable Objects | Edge Realtime where justified      |
+-------------------------------+---------------------------------------+
                                |
                                v
+-----------------------------------------------------------------------+
|                         EXPERIENCE LAYER                              |
|                                                                       |
| Homeowner App | Technician App | Contractor Portal | Operations App   |
| Management Console | Partner/API Experiences                          |
+-------------------------------+---------------------------------------+
                                |
                                v
+-----------------------------------------------------------------------+
|                       API / EXPERIENCE PLATFORM                       |
| Auth Context | API Contracts | BFF concerns | Rate Limit | Errors     |
+-------------------------------+---------------------------------------+
                                |
            +-------------------+--------------------+
            |                                        |
            v                                        v
+---------------------------+          +-----------------------------+
|   CORE BUSINESS PLATFORMS |          |   CROSS-CUTTING PLATFORMS  |
|                           |          |                             |
| Customer Platform         |          | Trust & Risk Platform       |
| Home Intelligence         |          | Operations Platform         |
| AI Decision Platform      |          | Engagement Platform         |
| Marketplace Platform      |          | Growth Platform             |
| Service Platform          |          | Intelligence Platform       |
| Commerce Platform         |          | Ecosystem Platform          |
+------------+--------------+          +-------------+---------------+
             |                                           |
             +-------------------+-----------------------+
                                 |
                                 v
+-----------------------------------------------------------------------+
|                       SHARED PLATFORM SERVICES                        |
| Events | Outbox | Policy | Audit | Idempotency | Config | Flags      |
| Media | Search | Geospatial | Notifications | Realtime | Scheduling   |
| Client Sync | PWA Versioning | Offline Mutation Safety                |
| Provider Adapters | Observability | Secrets | Security Controls       |
+-------------------------------+---------------------------------------+
                                |
                                v
+-----------------------------------------------------------------------+
|                          DATA PLATFORM                                |
|                                                                       |
| Transactional Stores | R2 Object Store | Cache/Coordination          |
| Search Indexes | Analytical Store/Warehouse | Lake/Object Analytics   |
| Feature/Model Evaluation Data | Optional Knowledge Graph Projection   |
+-------------------------------+---------------------------------------+
                                |
                                v
+-----------------------------------------------------------------------+
|                       EXTERNAL ECOSYSTEM                              |
| Payment | Identity | Email/SMS/Push | AI Providers | Maps/Routing     |
| Credential/Background | Builders | Manufacturers | Supply Houses     |
| Warranty/Insurance Data | Weather | Other Partner APIs                |
+-----------------------------------------------------------------------+
```

This diagram is logical. Day-1 physical deployment intentionally co-locates many components.

---

# 6. The 13 Canonical Domains

These are permanent domain boundaries.

| # | Domain | Authoritative responsibility |
|---|---|---|
| 1 | Customer & Identity | Users, households, access, roles, consent, preferences |
| 2 | Home Intelligence | Properties, systems, equipment, warranties, maintenance, service history, provenance |
| 3 | Diagnosis & AI | Intake, media analysis, safety findings, AI hypotheses, recommendations, preliminary estimates |
| 4 | Marketplace Supply | Contractors, technicians, credentials, insurance, skills, availability |
| 5 | Marketplace Fulfillment | Service demand, matching, offers, assignment, scheduling, ETA, dispatch |
| 6 | Service Execution | Work orders, confirmed scope, scope changes, evidence, parts used, completion |
| 7 | Commerce | Payments, authorization, capture, fees, refunds, payouts, reconciliation, membership |
| 8 | Trust & Risk | Policy, eligibility blocks, complaints, incidents, claims, fraud signals, overrides |
| 9 | Engagement | Transactional communications, conversations, reviews, referrals |
| 10 | Growth & Demand Orchestration | Lifecycle, campaigns, segmentation, offers, attribution, capacity-driven demand |
| 11 | Operations | Ops cases, queues, assignments, notes, runbooks, manual actions |
| 12 | Intelligence Platform | Events, analytics, experiments, forecasts, geospatial intelligence, AI evaluation |
| 13 | Ecosystem Platform | Partner identities, integrations, external identifiers, webhooks, catalogs |

---

# 7. Day-4 Platform Boundaries

At Day 4, the 13 domains can be grouped into larger operational platforms.

## 7.1 Customer Platform

Contains primarily:

- Customer & Identity

Provides:

- Account identity
- Household model
- Access grants
- Consent
- Communication preferences
- Organization membership
- Authentication context integration

TARGET extraction rationale:

- Security
- High read volume
- Centralized authorization
- Multiple app surfaces

## 7.2 Home Intelligence Platform

Contains primarily:

- Home Intelligence

Provides:

- Property Digital Twin
- Equipment identity
- Maintenance
- Warranty
- Service history
- Property observations
- Builder/floor-plan intelligence
- Provenance
- Home timeline
- Future home-health model

TARGET strategic role:

This becomes one of Fixora's major defensible assets.

## 7.3 AI Decision Platform

Contains primarily:

- Diagnosis & AI

Uses:

- Home context
- Rules/policies
- Equipment knowledge
- Confirmed outcomes
- Approved technical content

Provides:

- Media analysis
- Structured diagnosis
- Safety findings
- Confidence
- Additional-evidence requests
- Recommendations
- Preliminary scope
- Estimate inputs
- Human-review routing
- Model evaluation artifacts

## 7.4 Marketplace Platform

Contains:

- Marketplace Supply
- Marketplace Fulfillment

Provides:

- Supply inventory
- Technician eligibility
- Availability
- Matching
- Ranking
- Job offers
- Dispatch
- Scheduling
- ETA
- Routing
- Capacity

Supply remains logically distinct from fulfillment even if they are co-deployed.

## 7.5 Service Platform

Contains:

- Service Execution

Provides:

- Work order
- Technician validation
- Scope versions
- Change orders
- Customer approvals
- Evidence
- Installed parts
- Completion
- Sign-off
- Outcome

## 7.6 Commerce Platform

Contains:

- Commerce

Provides:

- Payment state
- Authorization
- Capture
- Refund
- Dispute integration
- Platform fee
- Technician payout
- Holds
- Reconciliation
- Future membership/subscriptions

## 7.7 Trust Platform

Contains:

- Trust & Risk

Provides:

- Effective policy
- Eligibility rules
- Risk blocks
- Fraud signals
- Claims
- Complaints
- Incidents
- Overrides
- Enforcement

## 7.8 Engagement Platform

Contains:

- Engagement

Provides:

- Notifications
- Templates
- Conversations
- Delivery attempts
- Reviews
- Referrals

## 7.9 Growth Platform

Contains:

- Growth & Demand Orchestration

Provides:

- Lifecycle
- Audience
- Eligibility/suppression
- Offers
- Campaigns
- Capacity-driven demand generation
- Attribution
- Experiment-aware targeting

## 7.10 Operations Platform

Contains:

- Operations

Provides:

- Human review queues
- Exception handling
- Service recovery
- Support workflow
- Manual intervention
- Runbooks
- Operations audit

## 7.11 Data & Intelligence Platform

Contains:

- Intelligence Platform

Provides:

- Event ingestion
- Operational analytics
- Marketplace analytics
- Experiments
- Forecasts
- AI evaluation
- Data products
- Expansion intelligence
- ML features over time

## 7.12 Ecosystem Platform

Contains:

- Ecosystem Platform

Provides:

- Partner APIs
- Partner webhooks
- External identity mapping
- Manufacturer catalogs
- Builder data
- Supply-house data
- Future partner entitlements

---

# 8. Client & Experience Architecture

Fixora SHOULD treat the primary experiences as independent applications even when they share frontend packages. Client technology is a delivery concern; business truth remains server-side and client-neutral.

The approved experience targets are:

| Experience | Initial form | Day-4 direction |
|---|---|---|
| Homeowner | Mobile-first installable PWA | PWA remains default; native client only if evidence justifies it |
| Technician | Mobile-first installable PWA | Native-capable architecture; native iOS/Android may be introduced if field requirements justify it |
| Operations | Desktop-first responsive web application | Web |
| Contractor | Responsive web application | Web |
| Management | Desktop-first privileged web application | Web |

## 8.1 Homeowner PWA

Primary concerns:

- Household
- Home dashboard
- Diagnose
- Camera/video/photo capture
- Capture/upload
- Results
- Booking
- Technician tracking
- Scope approval
- Payments
- Service history
- Maintenance
- Warranties
- Reviews
- Membership

The Homeowner experience MUST be mobile-first and installable as a PWA.

It SHOULD support:

- Web App Manifest
- Service worker
- Controlled shell/static caching
- Safe update/version behavior
- Camera/media permissions
- Direct-to-R2 signed uploads
- Push-ready notification architecture
- Limited offline resilience for read-mostly experiences

The Homeowner PWA MUST NOT treat cached client state as authoritative business truth.

## 8.2 Technician PWA and native evolution seam

Primary concerns:

- Job offers
- Schedule
- Navigation/ETA
- Diagnostic brief
- Scope confirmation
- Scope change
- Evidence capture
- Parts
- Completion
- Earnings
- Credential alerts

The Technician experience MUST be mobile-first, installable as a PWA, and designed for unreliable-network conditions.

It SHOULD support:

- Web App Manifest and service worker
- Camera/video/photo evidence capture
- Location permissions
- Local job-context cache
- Offline-safe draft capture where appropriate
- Explicit offline mutation queue
- Idempotent synchronization after reconnect
- Conflict detection for stale scope/work-order state
- Push-ready architecture
- Clear update/version handling

The backend API and application contracts MUST remain client-neutral so a future native technician application can use the same domain APIs and contracts without redefining business logic.

A native client SHOULD be introduced only if field evidence shows PWA limitations materially affect background location, push reliability, offline durability, device integration, performance, or technician productivity.

## 8.3 Contractor portal

The Contractor Portal is a responsive web application.

Primary concerns:

- Organization profile
- Technician roster
- Credentials
- Insurance
- Service areas
- Availability
- Performance
- Payout reporting

It MAY initially share physical deployment with an internal web surface, but its logical client boundary SHOULD remain explicit.

## 8.4 Operations application

The Operations App is a desktop-first responsive web application.

Primary concerns:

- Queue-first workflow
- Search
- Unified timeline
- AI review
- Dispatch exceptions
- Payment exceptions
- Risk/claims
- Credential review
- Service recovery
- Manual actions
- Audit trail

Mobile access MAY support limited lookup, but primary workflows should optimize for desktop productivity.

## 8.5 Management console

The Management Console is a desktop-first privileged web application.

Primary concerns:

- Market configuration
- Policy configuration
- Feature flags
- Pricing rules
- Analytics
- Model rollouts
- Partner configuration
- Operations health

Highly privileged actions MUST use stronger authorization and audit controls.

## 8.6 Common client architecture rules

All clients MUST follow these rules:

1. Business rules and authoritative state live in backend domains, not in the client.
2. Client caches are projections and may be stale.
3. Offline mutations require stable client-generated operation IDs and server-side idempotency.
4. Service workers MUST NOT bypass authorization or policy checks.
5. Sensitive cached data MUST be minimized and protected according to its classification.
6. API contracts MUST not depend on browser-only concepts.
7. Authentication and authorization are distinct; UI hiding is not authorization.
8. Client analytics MUST not contain secrets or unnecessary sensitive data.
9. App version/build information SHOULD be attached to requests and telemetry.
10. PWA update behavior MUST prevent an old client from silently submitting incompatible mutations.

## 8.7 PWA offline and synchronization model

The default PWA model is **online-first with deliberate offline resilience**, not offline-first replication of the entire platform.

Homeowner PWA:

```text
Authoritative server state
        |
        v
Short-lived client cache
        |
        +--> limited read resilience
        +--> drafts where useful
```

Technician PWA:

```text
Authoritative server state
        |
        v
Current assigned-job context
        |
        +--> local draft/evidence metadata
        +--> explicit pending mutation queue
                    |
                    v
             reconnect / sync
                    |
                    v
        idempotency + version checks
```

Financial approvals, final scope approval, technician eligibility, policy decisions, and other fail-closed actions MUST require authoritative server validation.

---

# 9. Data Architecture - Target State

Fixora's Day-4 data architecture has five categories.

```text
1. Transactional System of Record
2. Unstructured / Media Object Storage
3. Operational Projections / Search / Cache
4. Analytical / Historical Data Platform
5. Intelligence / Model / Knowledge Projections
```

---

# 10. Transactional Data

Each authoritative domain owns its transactional records.

At early stages, domains MAY share one PostgreSQL cluster.

At later stages, a domain MAY move to an independent database if the extraction gate is satisfied.

Data ownership remains stable even when physical storage changes.

## 10.1 Transaction rules

- Domain transactions MUST protect local invariants.
- Cross-domain distributed transactions SHOULD be avoided.
- Cross-domain workflows SHOULD use events and explicit workflow state.
- Critical outbound events MUST use the transactional outbox.
- Optimistic or pessimistic concurrency MUST be used where exclusive actions require it.

## 10.2 Cross-domain references

A domain MAY store another domain's ID as a reference.

It MUST NOT rely on foreign-key access to another service database after extraction.

Therefore cross-domain relations SHOULD be designed as ID references, not as assumptions of permanent joins.

---

# 11. Property Digital Twin & Knowledge Architecture

The Digital Twin is not a simple property profile.

It is a versioned, provenance-aware representation of the home.

```text
PROPERTY
|
+-- Address / Geography
+-- Builder / Community / FloorPlan
+-- Property Systems
|   +-- HVAC
|   +-- Plumbing
|   +-- Electrical
|   +-- Roofing
|   +-- Irrigation
|   +-- Appliances
|   +-- Pool
|   +-- Solar
|   +-- Security
|
+-- Equipment
|   +-- Manufacturer
|   +-- Model
|   +-- Serial
|   +-- Install Date
|   +-- Warranty
|   +-- Expected Life
|   +-- Manuals/Documents
|
+-- Observations
+-- Diagnostics
+-- Maintenance
+-- Work Orders
+-- Installed Parts
+-- Service Outcomes
+-- Claims / relevant quality history
```

## 11.1 Provenance

Every material fact MUST record provenance.

Target source types:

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

## 11.2 Confidence and truth precedence

Fixora MUST distinguish:

- confirmed fact
- expected/template fact
- inferred fact
- historical fact
- disputed fact
- superseded fact

Technician-confirmed or documentary evidence can supersede weaker inference without deleting prior history.

## 11.3 Knowledge graph target

Day 4 MAY maintain a graph-optimized projection connecting:

```text
Homes
Builders
Floor Plans
Systems
Equipment
Models
Parts
Symptoms
Diagnoses
Failures
Repairs
Technicians
Outcomes
Warranties
```

This is a **projection**, not necessarily the transactional system of record.

A graph database MUST NOT be introduced before query needs justify it.

---

# 12. Object & Media Storage

Cloudflare R2 is the target private object-storage platform under the current infrastructure constraint.

Objects include:

- Diagnostic videos
- Photos
- Audio
- Completion evidence
- Equipment images
- Receipts
- Manuals
- Credential documents
- Insurance certificates
- Claim evidence

## 12.1 Media rules

- Objects MUST be private by default.
- Access MUST be authorized.
- Upload SHOULD use short-lived signed upload mechanisms.
- Delivery SHOULD use short-lived signed access or authenticated proxy patterns as appropriate.
- PostgreSQL stores metadata and object keys, not large binaries.
- Retention/deletion status MUST be represented in metadata.
- Sensitive media MUST NOT be placed in application logs.

---

# 13. Event Architecture

Canonical events are the backbone of Fixora's evolution.

## 13.1 Common event envelope

```text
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

## 13.2 Event categories

### Identity

```text
USER_REGISTERED
HOUSEHOLD_CREATED
CONSENT_GRANTED
CONSENT_WITHDRAWN
```

### Home

```text
PROPERTY_CREATED
EQUIPMENT_ADDED
EQUIPMENT_IDENTIFIED
WARRANTY_EXPIRING
MAINTENANCE_DUE
```

### Diagnosis

```text
CASE_CREATED
MEDIA_UPLOADED
AI_ANALYSIS_COMPLETED
SAFETY_ESCALATED
ESTIMATE_CREATED
```

### Marketplace

```text
SERVICE_REQUESTED
JOB_OFFERED
JOB_ACCEPTED
TECHNICIAN_ASSIGNED
APPOINTMENT_SCHEDULED
TECHNICIAN_EN_ROUTE
TECHNICIAN_ARRIVED
```

### Service

```text
SCOPE_CONFIRMED
SCOPE_CHANGE_REQUESTED
SCOPE_CHANGE_APPROVED
WORK_STARTED
PART_INSTALLED
WORK_COMPLETED
CUSTOMER_SIGNED_OFF
```

### Commerce

```text
PAYMENT_AUTHORIZED
PAYMENT_CAPTURED
REFUND_COMPLETED
PAYOUT_RELEASED
PAYOUT_PAID
```

### Trust

```text
COMPLAINT_OPENED
CLAIM_OPENED
RISK_BLOCK_CREATED
ENTITY_SUSPENDED
```

### Growth

```text
TECHNICIAN_CAPACITY_AVAILABLE
CAMPAIGN_SEND_REQUESTED
CAMPAIGN_CONVERTED
```

## 13.3 Delivery semantics

Fixora SHOULD design for **at-least-once delivery**.

Consumers MUST therefore be idempotent.

Exactly-once processing SHOULD NOT be assumed as a global infrastructure guarantee.

## 13.4 Ordering

Global event ordering is not required.

Where ordering matters, consumers SHOULD reason about ordering per aggregate or use monotonic version/state checks.

## 13.5 Transactional outbox

Critical domain state changes MUST write their event to an outbox in the same transaction.

---

# 14. Command, Query, Event Separation

Fixora should distinguish three interaction types.

## 14.1 Commands

Commands request a state change.

Examples:

```text
AcceptJobOffer
ApproveScopeChange
AuthorizePayment
SuspendTechnician
```

Commands can fail.

## 14.2 Queries

Queries retrieve current information.

Examples:

```text
GetPropertyContext
GetTechnicianEligibility
GetWorkOrder
```

Queries should not produce material business side effects.

## 14.3 Events

Events state that a business fact already happened.

Examples:

```text
JobOfferAccepted
WorkCompleted
PaymentCaptured
```

This distinction should be reflected in module interfaces and contracts.

---

# 15. API Architecture

## 15.1 Public application APIs

Fixora SHOULD expose stable versioned APIs to application clients.

Primary style:

- REST/HTTP for transactional operations and queries.
- SSE for selected low-frequency live status.
- WebSockets only when justified by high-frequency real-time use cases.

## 15.2 Internal APIs

Within the modular core, domains SHOULD call explicit service interfaces rather than another domain's repositories.

After extraction, those interfaces can become remote APIs without changing business ownership.

## 15.3 Partner APIs

Partner APIs MUST be separately versioned, authenticated, rate-limited, and entitled.

External partners MUST NOT receive direct database access.

## 15.4 Error model

APIs SHOULD use stable machine-readable error codes distinct from presentation text.

Examples:

```text
TECHNICIAN_NOT_ELIGIBLE
SCOPE_VERSION_CONFLICT
PAYMENT_AUTHORIZATION_FAILED
CONSENT_REQUIRED
POLICY_BLOCKED
```

---

# 16. Workflow Architecture

Long-running Fixora workflows cross domains.

Examples:

- Diagnosis
- Technician onboarding
- Booking and dispatch
- Work-order lifecycle
- Scope change
- Payment/payout
- Complaint/claim
- Campaign execution

## 16.1 Initial workflow model

Initially, workflow state can live in the owning domain and asynchronous steps can be driven by outbox events and jobs.

## 16.2 Day-4 orchestration target

If workflow volume and complexity justify it, Fixora MAY adopt a dedicated durable workflow/orchestration engine.

This is especially relevant for:

- Multi-step payment/payout flows
- Long-running claims
- Complex partner workflows
- Multi-stage campaign execution
- Durable AI/media pipelines

A workflow engine MUST NOT become the source of truth for domain-owned business entities.

---

# 17. AI Decision Platform

The Day-4 AI platform is a controlled decision system, not a direct LLM call layer.

```text
Evidence
  |
  +-- Intake
  +-- Video / Images / Audio
  +-- Property Twin
  +-- Equipment Identity
  +-- Service History
  +-- Builder / Manufacturer Knowledge
  +-- Policy / Safety Rules
  |
  v
AI ORCHESTRATION
  |
  +-- Media Processing
  +-- Transcription
  +-- Vision / Multimodal Analysis
  +-- Retrieval / Context Assembly
  +-- Structured Inference
  +-- Confidence
  +-- Safety Classification
  |
  v
DECISION ROUTING
  |
  +-- Result Ready
  +-- More Evidence Needed
  +-- Human Review
  +-- Safety Escalation
  +-- Unsupported
```

---

# 18. AI Provider Abstraction

Fixora SHOULD support provider independence.

Target interfaces:

```text
VisionModel
TranscriptionModel
ReasoningModel
EmbeddingModel
DocumentExtractionModel
```

Use-case interfaces SHOULD be more important than provider names:

```text
AnalyzeRepairEvidence
ExtractEquipmentIdentity
ClassifySafetyRisk
GenerateHomeownerExplanation
SummarizeCaseForTechnician
```

Provider selection MAY vary by:

- Capability
- Accuracy
- Latency
- Cost
- Privacy
- Availability
- Market/regulatory constraints

---

# 19. AI Governance

Every AI execution SHOULD be attributable to:

```text
provider
model
model_version
prompt_id
prompt_version
rule_version

input references
property_context_version

structured output
confidence
limitations

latency
usage/cost

human_review
human_override

technician_finding
final_outcome
```

## 19.1 Evaluation loop

```text
AI Prediction
     |
     v
Human Review
     |
     v
Technician Confirmation
     |
     v
Final Outcome
     |
     v
Evaluation Dataset
     |
     v
Model / Prompt / Rule Improvement
```

## 19.2 Safety

Deterministic safety policy MUST be capable of blocking normal routing.

AI SHOULD assist safety detection, but critical safeguards MUST NOT depend solely on generative-model confidence.

---

# 20. Marketplace Architecture

The Day-4 marketplace continuously balances:

```text
Demand
+ Supply
+ Skill
+ Eligibility
+ Geography
+ Availability
+ Route
+ Quality
+ Equipment Experience
+ Customer Preference
+ Expected Duration
+ Economics
```

## 20.1 Hard filters before ranking

Examples:

- Active technician
- Required trade/skill
- Credential validity
- Insurance validity
- Service-zone eligibility
- Policy restrictions
- Availability

Ranking MUST NOT override a hard eligibility block.

## 20.2 Ranking evolution

Day 1:

```text
rules / deterministic scoring
```

Later:

```text
rules
+ acceptance prediction
+ duration prediction
+ route efficiency
+ quality prediction
+ first-time-fix likelihood
```

ML ranking remains subordinate to policy and eligibility.

---

# 21. Hyper-Local Density Architecture

Geographic density is a first-class marketplace concept.

Metrics include:

- Jobs per ZIP / community / spatial cell
- Active technicians per area
- Jobs per technician per day
- Median drive time
- Utilization
- Time to service
- Demand/supply ratio
- Open capacity
- Repeat demand
- Contribution by geography

This intelligence supports:

- Market expansion
- Technician recruiting
- Capacity campaigns
- Neighborhood service days
- Route optimization

---

# 22. Real-Time Architecture

Not every live-looking feature requires the same architecture.

## 22.1 Low-frequency real-time

Suitable for SSE or polling:

- Diagnostic progress
- Assignment status
- Scope-change approval
- Operations queues

## 22.2 High-frequency real-time

May justify WebSockets / Durable Objects / specialized coordination:

- Live technician location
- High-frequency ETA
- Real-time dispatch
- Chat presence
- Dynamic supply map

## 22.3 Target rule

Introduce a dedicated real-time coordination layer only when concurrency and update frequency justify it.

---

# 23. Service Execution Architecture

Service Execution is the authoritative operational record of professional work.

```text
WorkOrder
  |
  v
Technician Review
  |
  v
Scope Confirmed
  |
  +------> Scope Change Requested
  |             |
  |             v
  |       Customer Approval
  |             |
  +-------------+
  |
  v
Work Started
  |
  v
Evidence / Parts / Findings
  |
  v
Work Completed
  |
  v
Customer Signoff / Review Policy
  |
  v
Closed
```

The AI's preliminary diagnosis and scope MUST remain separate from technician-confirmed scope.

---

# 24. Commerce Architecture

Commerce must behave like a financial system even when using an external processor.

## 24.1 Fixora records

Fixora SHOULD maintain immutable or ledger-like records for:

- Payment request
- Authorization
- Capture
- Refund
- Platform fee
- Technician amount
- Payout
- Adjustment
- Dispute reference
- Reconciliation item

## 24.2 Processor authority

The external payment provider is authoritative for processor-side settlement facts.

Fixora MUST reconcile its internal projection against provider state.

## 24.3 Idempotency

Every externally mutating payment operation MUST use idempotency.

## 24.4 Payout controls

Payout eligibility MAY depend on:

- Completion
- Customer sign-off/review window
- Claim/dispute state
- Risk hold
- Technician account status

Commercial timing and thresholds remain founder decisions unless explicitly approved.

---

# 25. Trust, Risk, and Policy Architecture

Policy should be evaluated centrally and versioned.

## 25.1 Policy hierarchy

```text
Global
  |
Country
  |
State / Jurisdiction
  |
Market
  |
Service Region
  |
Trade / Service Category
```

More specific applicable policy can override broader defaults.

## 25.2 Policy examples

- Credential requirements
- Insurance requirements
- DIY eligibility
- AI review threshold
- Payout hold
- Cancellation rule
- Complaint escalation
- Service-category restrictions
- Retention requirements

## 25.3 Manual overrides

Overrides MUST record:

- Actor
- Authorization
- Reason
- Before/after
- Timestamp
- Related policy
- Audit event

---

# 26. Growth & Demand Architecture

Growth is not an email-blast subsystem.

It is a marketplace-aware lifecycle orchestration capability.

Inputs can include:

- Maintenance due
- Warranty expiration
- Deferred diagnosis
- Open technician capacity
- Weather
- Equipment age
- Community density
- Customer lifecycle
- Service history
- Seasonal need

Growth decides:

```text
WHO
WHY
WHEN
```

Engagement decides:

```text
HOW
```

Before promotional delivery, current consent, communication preference, suppression, and frequency policy MUST be checked.

---

# 27. Neighborhood Demand Engine

One mature differentiator is capacity-aware demand creation.

```text
Technician has open capacity
        |
        v
Find relevant nearby homes
        |
        v
Check maintenance / deferred needs / equipment
        |
        v
Eligibility + suppression + economics
        |
        v
Offer useful service opportunity
        |
        v
Additional local booking
        |
        v
Higher route density
```

The objective is not message volume.

The objective is incremental useful service with positive customer and marketplace outcomes.

---

# 28. Engagement Architecture

Engagement owns delivery mechanics.

Channels may include:

- Email
- SMS
- Push
- In-app
- Customer-technician messaging

The platform SHOULD support:

- Template versioning
- Delivery status
- Retries
- Bounce/failure handling
- Preference enforcement
- Suppression
- Critical-notification escalation

A delivery failure MUST NOT roll back the underlying business transaction.

---

# 29. Operations Architecture

The Operations application is the human control plane for exceptions.

Primary queue types:

- AI review
- Safety
- Dispatch
- Scope change
- Payment/payout
- Credential
- Complaint
- Claim
- Privacy
- Critical communication failure
- Integration failure

## 29.1 Unified timeline

Operations SHOULD see a chronological timeline spanning:

- Customer
- Property
- Diagnosis
- AI result
- Human review
- Technician
- Appointment
- Scope
- Evidence
- Payments
- Messages
- Complaint/claim
- Overrides

## 29.2 Ownership

Operations owns the case and human workflow.

It does not become owner of the underlying business entities.

Manual actions invoke owning-domain operations.

---

# 30. Intelligence & Analytics Architecture

Transactional workloads and analytical workloads must be separable.

## 30.1 Early stage

Use:

- PostgreSQL projections
- Event-derived operational metrics
- Simple reporting

## 30.2 Growth stage

Introduce analytical storage/warehouse when:

- Large cohort queries burden transactional stores
- Long retention is needed
- Cross-domain historical analysis becomes important
- Marketplace forecasting grows
- AI evaluation datasets grow

## 30.3 Day-4 target

```text
Canonical Events
      |
      v
Event / Change Pipeline
      |
      +---------> Operational Projections
      |
      +---------> Analytics Warehouse
      |
      +---------> Object/Lake Historical Data
      |
      +---------> ML / Evaluation Datasets
```

Analytics MUST NOT mutate transactional truth.

---

# 31. Search Architecture

Fixora will eventually need cross-domain search.

Searchable concepts include:

- Customer
- Address
- Property
- Equipment
- Technician
- Contractor
- Work order
- Payment
- Serial number
- Part number
- Complaint
- Claim

Search SHOULD use derived indexes.

Search authorization MUST still enforce domain access rules.

Search indexes are eventually consistent and never authoritative.

---

# 32. Geospatial Architecture

Geospatial intelligence is a shared platform capability.

Target functions:

- Point-in-service-zone
- Nearby technicians
- Nearby opportunities
- Travel-time estimation
- Route optimization
- Density heat maps
- Market cells
- Supply gaps

The logical hierarchy is:

```text
Country
  |
State
  |
Market
  |
ServiceRegion
  |
Community
  |
GeoCell
```

A future spatial database extension or specialist service MAY be introduced when query volume justifies it.

---

# 33. Ecosystem Architecture

External integrations should use adapters and normalized internal models.

Potential integrations:

- Builder data
- HOA systems
- Manufacturer catalogs
- Warranty sources
- Supply houses
- Property management
- Weather
- Maps/routing
- Credential verification
- Background checks

## 33.1 Integration rules

- External source and external ID MUST be retained.
- Sync version/timestamp SHOULD be recorded.
- Integration failures SHOULD use retry/circuit-breaker patterns.
- External outages SHOULD NOT normally break core Fixora service fulfillment.
- Partner webhooks SHOULD use idempotency/deduplication.

---

# 34. Security Architecture

Security is cross-cutting and must be built into all domains.

## 34.1 Identity

Authentication may use a specialized provider.

Fixora owns authorization context and business permissions.

## 34.2 Authorization

Use role + resource relationship + policy where required.

Examples:

- Household member may view a property.
- Only authorized payer may approve a charge.
- Only assigned technician may edit a work order.
- Only authorized Ops role may force a transition.

## 34.3 Least privilege

Applications, workers, and integrations SHOULD have only required permissions.

## 34.4 Secrets

Secrets MUST remain outside source control.

Different environments MUST use independent secrets.

## 34.5 Sensitive data

Sensitive documents/media SHOULD use private storage and access logging where appropriate.

---

# 35. Privacy Architecture

Fixora should implement privacy as data lifecycle controls.

Capabilities include:

- Consent capture/history
- Purpose limitation
- Communication preference
- Retention policy
- Deletion workflow
- Export/access request
- Media deletion
- Partner data handling
- Audit trail

Location and media data SHOULD be retained only as long as justified by service, legal, quality, fraud, or product requirements.

Exact retention durations are policy/legal decisions and should remain configurable.

---

# 36. Audit Architecture

Sensitive business actions MUST be auditable.

Examples:

- Consent changes
- Role changes
- Credential approval
- Policy changes
- Model rollout
- Scope approval
- Refund
- Payout hold/release
- Technician suspension
- Ops override
- Claim resolution

Audit records SHOULD be append-oriented and protected against ordinary business mutation.

---

# 37. Configuration, Policy, and Feature Flags

These are three different concepts.

## 37.1 Configuration

Operational values:

- Service hours
- Provider endpoint
- Default timeout
- Market setting

## 37.2 Policy

Business/risk rules:

- Required insurance
- DIY eligibility
- Payout hold
- Cancellation rule

## 37.3 Feature flags

Release-control decisions:

```text
AUTO_DISPATCH Houston/Plumbing = ON
DIY_RECOMMENDATIONS Houston/Electrical = OFF
NEW_AI_MODEL MarketA = 10%
```

They MUST NOT be conflated.

---

# 38. Observability Architecture

Every application, worker, and future service should emit structured telemetry.

Core context:

```text
environment
service
version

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

## 38.1 Three pillars

Fixora SHOULD support:

- Structured logs
- Metrics
- Distributed traces

## 38.2 Business observability

Technical health alone is insufficient.

Track:

- Cases stuck in analysis
- Match failures
- Unaccepted offers
- Scope-change latency
- Payment failures
- Payout failures
- Credential expirations
- Claims
- AI review rate
- AI/technician disagreement

---

# 39. Reliability & Failure Model

Every capability should classify failure as one of three types.

## 39.1 Fail closed

Examples:

- Authorization
- Consent enforcement
- High-risk safety
- Technician eligibility
- Scope approval
- Payment state

## 39.2 Continue safely

Examples:

- Analytics
- Noncritical recommendation
- Campaign attribution
- Review request

## 39.3 Human fallback

Examples:

- AI uncertainty
- Matching failure
- Credential ambiguity
- Payment exception
- Scope dispute
- Claim

---

# 40. Retry & Dead-Letter Architecture

Async processing SHOULD define:

- Retryable errors
- Non-retryable errors
- Backoff
- Maximum attempts
- Idempotency behavior
- Dead-letter behavior
- Operations visibility

A dead-letter item should contain enough correlation context to reconstruct the business operation without exposing inappropriate sensitive data.

---

# 41. Multi-Market & Regional Architecture

Fixora MUST support regional variation from the data model forward.

Potentially variable by market:

- Trades offered
- Service categories
- Pricing
- Technician rules
- Insurance requirements
- Operating hours
- AI features
- Promotions
- SLA
- Partner availability
- Weather-based programs

Market configuration MUST NOT require source-code forks.

---

# 42. Multi-Region Target

Day 4 may require multiple infrastructure regions.

Possible target:

```text
Cloudflare Global Edge
       |
       +--> Region A application/data plane
       |
       +--> Region B application/data plane
       |
       +--> Region C application/data plane
```

Regionalization MAY be based on:

- Latency
- Data residency
- Disaster recovery
- Scale
- Operational isolation

Strongly consistent cross-region writes SHOULD be minimized.

Markets should preferably have clear operational ownership to reduce distributed transaction pressure.

---

# 43. Business Continuity & Disaster Recovery

The deployment specification derived from this blueprint must define:

- RPO
- RTO
- Database backup strategy
- Restore testing
- R2 durability/retention strategy
- Redis failure behavior
- Queue recovery
- Provider outage behavior
- Secrets recovery
- Runbooks

Critical business truth MUST survive worker/cache loss.

Redis MUST NOT be the only copy of authoritative state.

---

# 44. Environment Strategy

At minimum:

```text
development
staging
production
```

Potentially:

```text
preview / ephemeral environments
```

Environment isolation SHOULD include:

- Database
- R2 namespace/bucket strategy
- Secrets
- Payment credentials
- AI credentials
- Notification destinations
- Observability labels

Production data MUST NOT be casually copied into lower environments.

---

# 45. Railway Target Responsibilities

Under the current constraint, Railway is the primary application and transactional compute platform.

Target responsibilities:

- Web applications
- Core APIs
- Domain services when extracted
- Workers
- AI/media workers where appropriate
- PostgreSQL
- Redis
- Scheduled jobs
- Internal service networking

Railway is not treated as a reason to ignore logical service boundaries.

---

# 46. Cloudflare Target Responsibilities

Cloudflare is the edge, protection, and object/media layer.

Target responsibilities:

- DNS
- TLS
- WAF
- CDN
- Bot/abuse protection
- Turnstile
- R2
- Signed media-access patterns

Potential later responsibilities:

- Workers for selected edge workloads
- Durable Objects for justified real-time coordination
- Additional edge routing or transformation

Cloudflare capabilities should be adopted for explicit architectural value, not novelty.

---

# 47. Day-4 Target Deployable Landscape

The mature physical landscape may resemble:

```text
EXPERIENCE
---------
homeowner-pwa
technician-pwa
operations-web
contractor-web
management-web

CORE / PLATFORM SERVICES
------------------------
customer-service
home-intelligence-service
ai-decision-service
supply-service
fulfillment-service
service-execution-service
commerce-service
trust-risk-service
engagement-service
growth-service
operations-service
intelligence-service
ecosystem-service

SPECIALIZED WORKERS
-------------------
media-workers
ai-workers
notification-workers
payment-workers
growth-workers
integration-workers
analytics-workers
scheduler/workflow-workers

DATA
----
domain transactional databases as justified
Redis / coordination
R2
search indexes
analytics warehouse
historical object data
optional graph projection
```

This is a **target possibility**, not a mandate to create 13 services.

Actual extraction remains evidence-based.

---

# 48. Day-1-Compatible Physical Architecture

The initial deployment derived from this target SHOULD remain much simpler.

Recommended starting shape:

```text
Cloudflare
  |
  +-- homeowner-pwa
  +-- technician-pwa
  +-- operations-web
  |
  +-- private R2
  |
Railway
  |
  +-- fixora-api
  |     [13 domain modules]
  |
  +-- fixora-worker
  |
  +-- fixora-ai-worker
  |
  +-- PostgreSQL
  +-- Redis
```

Contractor and management surfaces MAY initially share another web deployment or be role-based routes based on implementation economics.

The next document will specify this initial deployment precisely.

---

# 49. Evolution Stage 1 - Controlled Launch

Business state:

- One controlled launch corridor
- Small trade set
- Human review/fallback
- Controlled paid pilot
- Limited technician network

Architecture:

- Separate experience apps
- Modular core API
- One transactional PostgreSQL cluster
- Redis/BullMQ or equivalent
- R2
- General worker
- AI/media worker
- Transactional outbox
- REST + polling/SSE

Primary objective:

Prove the trusted operating loop.

---

# 50. Evolution Stage 2 - Dense Local Marketplace

Business state:

- Proven local economics
- More communities
- Increasing technician density
- Larger job volume
- Growing automation

Likely architecture changes:

- AI workload becomes explicit platform/service
- Fulfillment begins independent scaling
- Notifications/growth may get separate workers
- Better ETA/location
- More mature event transport
- Read projections/caching mature
- More operational automation

No change is automatic.

Extraction occurs only when evidence justifies it.

---

# 51. Evolution Stage 3 - Multi-Market Platform

Business state:

- Multiple Texas markets or equivalent
- Independent supply pools
- Larger operations organization
- Stronger regional configuration

Architecture direction:

- Platform services begin separating
- Analytical warehouse emerges
- Search platform becomes important
- Real-time marketplace capabilities mature
- Event consumers grow
- Regional configuration becomes operationally central
- Some databases may separate by bounded context

---

# 52. Evolution Stage 4 - Intelligent Home Operating Platform

Business state:

- Large multi-region footprint
- Rich Property Digital Twin corpus
- Significant recurring maintenance usage
- Strong builder/manufacturer/HOA ecosystem
- Large confirmed outcome dataset
- Mature supply density

Architecture direction:

- Mature platform-service boundaries
- Advanced real-time marketplace
- Home Knowledge Graph projection where valuable
- Predictive models
- Demand/supply forecasting
- Model/feature platform
- Large analytical platform
- Partner API platform
- Proactive maintenance orchestration
- Regional infrastructure where justified

---

# 53. Extraction Gate

A module SHOULD become an independent service only when there is evidence for one or more of:

1. Independent scale
2. Failure isolation
3. Security/compliance isolation
4. Independent team ownership
5. Technology specialization
6. Release independence
7. Stable data boundary
8. Regional deployment need

A service extraction requires an ADR.

---

# 54. Likely Extraction Sequence

Expected early candidates:

1. **AI / Media Processing**
2. **Marketplace Fulfillment**
3. **Commerce**
4. **Growth & Demand Orchestration**
5. **Intelligence / Analytics**
6. **Ecosystem / Integrations**

Likely to remain in the core longer:

- Customer & Identity
- Home Intelligence
- Marketplace Supply
- Service Execution
- Trust & Risk
- Operations

This is a planning hypothesis, not a mandatory ordering.

---

# 55. Technology-Neutral Boundaries

This blueprint intentionally does not hardcode vendor choices where they are not yet required.

Examples:

- Search engine
- Analytics warehouse
- Workflow engine
- Graph database
- Observability vendor
- Authentication provider
- Payment provider
- AI providers
- Mapping/routing provider

The next deployment specification MAY select initial vendors while preserving these abstraction boundaries.

---

# 56. Claude Engineering Architecture

Claude should receive architecture as machine-readable constraints, not only prose.

Required repository artifacts:

```text
CLAUDE.md

/docs/architecture/
  ARCHITECTURE_CONSTITUTION.md
  DAY4_TARGET_ARCHITECTURE.md
  INITIAL_DEPLOYMENT.md
  EVENT_STANDARD.md
  AI_GOVERNANCE_STANDARD.md
  OBSERVABILITY_STANDARD.md
  SECURITY_STANDARD.md
  IMPLEMENTATION_GATES.md

/docs/adr/
  ADR-*.md

/domains/<domain>/
  domain.yaml
  README.md
  state-machines/
  events/
  contracts/
```

Architecture tests SHOULD enforce dependency rules.

---

# 57. Domain Manifest Contract

Every domain manifest SHOULD identify:

```text
domain
version
purpose

owns
operations

publishes
consumes

sync_dependencies

allowed_dependencies
forbidden_dependencies

consistency
failure_mode

data_classification

manual_fallback

observability

future_extraction
```

Claude MUST consult the manifest before changing domain dependencies.

---

# 58. Architecture Decision Records

An ADR is required for durable architecture changes such as:

- New service extraction
- New database technology
- New queue/event technology
- New workflow engine
- New search platform
- New AI provider strategy
- Major security model change
- New cross-domain dependency
- New regional deployment pattern

Claude MUST NOT silently override accepted ADRs.

---

# 59. Core End-to-End Journey 1 - Diagnose a Problem

```text
Homeowner App
    |
Create Diagnostic Case
    |
Identity authorization
    |
Home Intelligence context
    |
R2 signed upload
    |
MEDIA_UPLOADED event
    |
AI/Media Worker
    |
Safety Rules
    |
AI Analysis
    |
[High uncertainty?] ---> Operations Review
    |
Preliminary Recommendation / Scope / Estimate
    |
Result to Homeowner
```

Critical guarantees:

- Media private
- Analysis versioned
- Safety can block
- Human review available
- AI result preserves inputs/model/prompt/rules
- Event trail preserved

---

# 60. Core End-to-End Journey 2 - Book & Match Technician

```text
Customer Requests Service
        |
Payment / policy prerequisite as configured
        |
Fulfillment creates ServiceRequest
        |
Supply eligibility query
        |
Candidate generation
        |
Ranking
        |
JobOffer
        |
Technician Accepts
        |
Atomic assignment
        |
Appointment
        |
Notifications
```

Critical guarantees:

- Hard eligibility before ranking
- Exclusive acceptance protected against race
- Manual dispatch fallback
- All transitions audited/evented

---

# 61. Core End-to-End Journey 3 - Technician Performs Job

```text
Assigned Technician
       |
Diagnostic Brief
       |
Arrival
       |
Technician Finding
       |
Scope Confirmation
       |
Start Work
       |
Evidence / Parts
       |
Completion
```

Critical guarantees:

- AI and technician findings remain separate
- Only assigned/authorized technician can mutate work
- Completion evidence is durable
- Installed parts feed Home Intelligence

---

# 62. Core End-to-End Journey 4 - Scope Change & Payment Adjustment

```text
Technician Finds Additional Work
          |
Create ScopeChange vN
          |
Revised Price / Evidence
          |
Customer Review
          |
Approve / Reject
          |
Commerce adjusts authorization as required
          |
Service Execution resumes
```

Critical guarantees:

- No silent extra work
- Version conflict protection
- Customer approval tied to exact scope/version
- Payment operation idempotent
- Rejection leaves prior approved scope intact

---

# 63. Core End-to-End Journey 5 - Close, Pay, Learn

```text
Work Completed
      |
Customer Signoff / Policy Window
      |
Payment Capture
      |
Payout Eligibility
      |
Payout
      |
Digital Twin Update
      |
AI Outcome Evaluation
      |
Technician Quality Update
      |
Maintenance Recalculation
      |
Review Request
```

Critical guarantees:

- Financial state and service state remain distinct
- Learning/enrichment failures do not undo a completed job
- Payout holds can be policy-driven
- Outcome data retains provenance

---

# 64. Core End-to-End Journey 6 - Nearby-Technician Campaign

```text
Technician Capacity Available
       |
Growth receives event
       |
Find nearby relevant homes
       |
Maintenance / deferred need eligibility
       |
Current consent + suppression
       |
Economics / policy checks
       |
Create campaign recipients
       |
Engagement sends
       |
Booking attribution
       |
Marketplace density measurement
```

Critical guarantees:

- Growth does not bypass consent
- Recipient processing idempotent
- No mass duplicate send after restart
- Measure incremental completed service, not merely opens/clicks

---

# 65. Core End-to-End Journey 7 - Credential Expiration

```text
Credential Near Expiration
       |
Reminder
       |
Expiration Reached
       |
Policy evaluation
       |
Technician eligibility changes
       |
New offers blocked
       |
Existing assignments handled by explicit policy
       |
Ops case if ambiguity
```

Critical guarantee:

Expired required credentials cannot remain eligible due to stale projections.

---

# 66. Core End-to-End Journey 8 - Complaint / Claim

```text
Complaint Opened
       |
Trust/Risk Case
       |
Relevant work-order/evidence/payment timeline
       |
Investigation
       |
Possible payout hold / technician block
       |
Resolution
       |
Service recovery / refund / claim outcome
       |
Quality and policy feedback
```

Critical guarantees:

- Original evidence is preserved
- Sensitive access is controlled
- Manual decisions are audited
- Analytics learns from outcome without becoming transactional authority

---

# 67. Non-Functional Architecture Requirements

The detailed deployment specification must quantify these later, but the target architecture requires explicit treatment of:

## Availability

Critical customer/service workflows should degrade safely when noncritical subsystems fail.

## Performance

User-visible synchronous operations should avoid dependence on slow analytical or batch systems.

## Scalability

High-compute AI, matching, communications, growth, and analytics must be independently scalable over time.

## Security

Least privilege, private media, strong authz, safe secrets, audit.

## Privacy

Purpose limitation, consent, retention, deletion, access controls.

## Resilience

Idempotency, retries, outbox, dead letters, manual fallback.

## Maintainability

Stable domain contracts, architecture tests, ADRs, code ownership.

## Observability

Correlation, structured logs, metrics, traces, business health.

## Evolvability

Modules must be extractable without redefining domain ownership.

---

# 68. Source-of-Truth Hierarchy

When architectural documents conflict, the intended hierarchy is:

```text
1. Approved Founder / Legal / Commercial Decision
2. This Day-4 Target Architecture Blueprint
3. Approved ADRs that explicitly refine this blueprint
4. Day-4-Compatible Initial Deployment Specification
5. Domain Architecture Specifications
6. API / Event / Data / Security Specifications
7. Implementation plans
8. Code comments / local implementation notes
```

An ADR cannot silently contradict a founder/legal decision.

A lower-level document cannot contradict a higher-level document without explicit escalation.

---

# 69. Open Decisions Deliberately Not Resolved Here

This blueprint does not pretend to settle all business/vendor choices.

Founder / legal / commercial decisions still include:

- Merchant of record
- Payment provider
- Take rate
- Refund/cancellation policy
- Payout timing
- Insurance thresholds
- Background-check requirements
- Credential rules by trade/jurisdiction
- DIY catalog
- AI auto-approval thresholds
- Data-retention durations
- Launch markets/trades
- Membership pricing
- Claims/remediation policy

Technical vendor decisions still to be made in lower-level architecture include:

- Identity provider
- Observability vendor
- Search technology
- Analytics warehouse
- Workflow engine, if any
- Map/routing provider
- AI provider mix
- Payment provider
- Background/credential providers

These MUST remain configurable and adapter-driven until approved.

---

# 70. Architecture Governance

Architecture is a living product.

Required governance:

- Architecture Constitution
- ADR process
- Domain manifests
- Event catalog
- State-machine catalog
- Dependency tests
- Security review
- AI evaluation review
- Quarterly or milestone architecture review
- Explicit service-extraction review

Claude-generated changes must conform to the same governance.

---

# 71. Evolution Review Questions

At each architecture review, ask:

1. Which domain is experiencing scale that differs from the core?
2. Which failures are causing unacceptable blast radius?
3. Which teams need independent release ownership?
4. Which synchronous dependencies are creating latency or coupling?
5. Which event consumers are growing?
6. Which projections are burdening transactional storage?
7. Which real-time requirements are now real?
8. Which markets require regional isolation?
9. Which external integrations require stronger isolation?
10. Which architecture complexity can still be avoided?

---

# 72. Final Target Architecture Position

Fixora should be built as:

> **A domain-driven, event-capable, provenance-aware, policy-governed, AI-assisted home intelligence and services platform with explicit human fallback and an architecture that can evolve from a modular startup deployment into a multi-market distributed platform without redefining its business boundaries.**

The architectural destination is Day 4.

The operational starting point remains intentionally simpler.

The next document to derive from this blueprint is:

# **Fixora Day-4-Compatible Initial Deployment Specification**

That specification should convert this logical source of truth into exact deployable decisions for:

- Railway services
- Cloudflare configuration
- Web applications
- API/module layout
- Workers
- PostgreSQL schemas and ownership
- Redis/BullMQ topology
- R2 prefixes/access rules
- Networking
- Environments
- Secrets
- CI/CD
- Observability
- Backup/recovery
- Initial scaling
- Migration/extraction seams

That next document is the concrete technical specification Claude should use to create the first production-capable Fixora platform.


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
