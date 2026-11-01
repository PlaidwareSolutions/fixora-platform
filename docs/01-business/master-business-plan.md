# FIXORA

# Master Business Plan, Product Requirements & Implementation Roadmap

> **Markdown edition of the consolidated Fixora master document.**\
> Converted from the 31-page PDF while preserving its section order,
> terminology, OSC/RID/FD governance convention, requirements, roadmap,
> gates, KPIs, founder decisions, and appendices.

Consolidated partner blueprint for a video-first, trust-first home
maintenance platform

CORE PROMISE

See it. Scope it. Solve it. The camera becomes the first site visit. AI
accelerates triage and preliminary scoping; qualified professionals
retain final scope confirmation for professional work.

Document Basis Included

Original Partner Business Plan Vision, operating model, owner actions,
controlled MVP, payment model, supply strategy, launch gates,
defensibility and commercial case.

Owner Exhibit - Top 5 AI video-to-scope, property digital twin,
hyper-local density, builder-specific intelligence and Differentiators
trust-first recommendation engine.

Owner Exhibit - Risk & Mitigation AI/DIY risk, technician damage,
warranty/insurance guidance, payment/scope control, vetting and
misconduct controls.

Recommended Implementation Technology, data architecture, configurable
policy engine, application decomposition, state Decisions machines,
observability, phased delivery and deployment on Railway + Cloudflare.

Important governance convention: This document distinguishes
Owner-Stated Concept (OSC) from Recommended Implementation Decision
(RID). Numeric thresholds, legal/commercial positions and enforcement
rules from owner materials are treated as configurable policy proposals
until formally approved.

Target deployment: Railway.com + Cloudflare.com \| Consolidated
September 2026

### Document Map

Section Coverage

Part I Business Plan & Strategy

Part II Product Vision & Competitive Differentiation

Part III Risk, Trust & Policy Framework

Part IV Operating Model & Unit Economics

Part V Detailed Product & Software Requirements

Part VI Data, AI & Technical Architecture

Part VII Implementation Roadmap & Pilot

Part VIII KPIs, Gates & Founder Decisions

Appendix A Owner Exhibit - Top 5 Differentiators

Appendix B Owner Exhibit - Risk & Mitigation Summary

### How to read policy statements

OSC = directly stated or materially represented in owner-provided
materials. RID = implementation recommendation added to make the
business concept buildable, operable or measurable. FD = founder
decision still required. Where an OSC contains a numeric threshold, it
is initially implemented as configuration rather than hard-coded
behavior.

# 1. Business Plan & Strategy

## 1.1 Executive proposition

Fixora is a home-maintenance decision and fulfillment platform designed
to reduce the uncertainty, wasted travel and price friction that exist
between homeowners and local professionals. The original partner plan
frames the wedge as a short guided video that creates a preliminary
scope and estimate range and then routes the job for technician
confirmation. The platform wins when both sides save time and trust the
outcome. Source basis: OSC - Original Partner Business Plan, pp. 2-4.

### North Star

Vision: Every homeowner can understand a maintenance issue and reach the
right professional in minutes, not days. Mission: Combine guided video,
responsible AI and vetted local experts to make home maintenance
transparent, efficient and accountable. Operating principle: Fixora does
not replace the licensed trade; it clarifies the job and accelerates the
right response.

## 1.2 Market problem

Stakeholder Current friction Fixora response

Homeowner Fragmented directories, repetitive sales calls, Structured
intake, guided video, preliminary uncertain scope, slow dispatch and
price anxiety. scope/estimate, transparent technician validation and a
persistent home record.

Technician / Unpaid site visits, weak leads, route inefficiency,
Structured job brief, local matching, final say on Contractor incomplete
information and price disputes. confirmed scope, controlled change
approval and protected payment flow.

Fixora Operations Cold-start marketplace, safety exposure, quality
Narrow corridor launch, human review, policy variance and
exception-heavy fulfillment. controls, verified supply, command center
and measurable gates.

## 1.3 Expanded business model

The consolidated plan treats Fixora as six connected capabilities rather
than only a contractor marketplace:

-   Consumer home-maintenance platform: diagnosis support, transparent
    preliminary scope, booking, service tracking, payment and property
    history.
-   AI diagnostic platform: video, audio, intake, property context and
    trade rules transformed into structured decision support.
-   Managed technician marketplace: verified local professionals,
    service profiles, dispatch, scope confirmation, evidence and
    payouts.
-   Property intelligence platform: a living digital twin of systems,
    equipment, warranties, parts and service outcomes.
-   Hyper-local service network: neighborhood density designed to
    improve response time, utilization, fuel cost and customer
    experience.
-   B2B ecosystem: future HOA, builder, property-manager and
    supply-house partnerships supported by proven local operations and
    property intelligence.

## 1.4 Strategic flywheel

### Fixora flywheel

`More homes -> more video diagnoses -> more technician-confirmed outcomes -> richer property`
`records -> better scoping and estimates -> higher technician productivity -> better customer`
`experience -> greater neighborhood density -> stronger unit economics -> more homes.`

## 1.5 Geographic strategy

`OSC: Launch corridor -> Greater Houston -> Texas -> beyond. The partner plan repeatedly emphasizes winning`
the neighborhood before widening the map and launching one ZIP/trade
cluster at a time.

RID: Territory should be represented as configurable service zones with
measurable supply, demand, response-time and contribution thresholds.
Geographic expansion should require gate approval rather than simply
enabling new ZIP codes.

# 2. Business Formation, Governance & Partner

Operating System \## 2.1 Founder alignment before incorporation Area
Owner-stated requirement Implementation / operating implication

Ownership Member percentages, contributions, funding Execute
founder/operating agreements before expectations, vesting/repurchase and
departure material obligations accumulate. terms.

Authority Define who can sign, spend, change pricing, Create approval
matrix and named decision owners. approve releases, admit contractors
and lead incident response.

IP + confidentiality Assign code, designs, data models, brand assets IP
assignment and confidentiality clauses become and contractor work
product to Fixora. onboarding/procurement requirements.

Decision rhythm Regular founder operating review and formal Maintain
command-center decision log with owner, gate decisions. evidence, due
date and status.

## 2.2 Company setup workstream

-   Clear entity name, domain/app-store naming and trademark risk.
-   Form the entity and document governance; obtain EIN.
-   Dedicated banking, bookkeeping and approval controls.
-   Confirm tax/compliance obligations with qualified advisors.
-   Obtain broker assessment for general liability, cyber, technology
    E&O;, crime and umbrella needs. Source basis: OSC - Original Partner
    Business Plan, Owner Actions section. RID: Company formation, tax,
    insurance and legal positions are business workstreams and should
    not be encoded as application behavior until approved by
    counsel/CPA/broker. The software should support evidence,
    configuration and auditability.

# 3. Product Vision & Competitive Differentiation

## 3.1 The five owner-stated differentiators

# Differentiator Owner-stated concept Product requirement

01 AI Video-to-Scope The camera becomes the first site visit. Guided
capture, multimodal analysis, preliminary Diagnosis diagnosis/scope,
confidence, safety classification and technician-ready brief.

02 Property Digital Twin Every repair makes the home smarter Persistent
home identity, systems/equipment, for the future. service history,
warranty/parts provenance and maintenance reminders.

03 Hyper-Local Density Model Stay close. Respond fast. Territory zoning,
technician density, route-aware matching, response windows and density
analytics.

04 Builder-Specific Know the home before the pro arrives.
Builder/floor-plan/equipment knowledge, probable Intelligence parts,
expected layout and common failure patterns.

05 Trust-First Help the user make the right decision Safe low-risk
DIY/no-technician outcomes where Recommendation Engine even if it is not
a sale. policy allows; transparent rationale, disclaimers and
escalation.

## 3.2 Differentiator 1 - AI video-to-scope

OSC: Customer records a short guided video; AI performs first diagnosis;
contractor arrives informed. The owner exhibit positions this as faster
answers, fewer trips and a better first-time fix.

RID: The AI result must be a versioned structured object rather than
free-form prose. It should contain trade, component, suspected issue,
confidence, safety level, recommended action, preliminary parts/labor
and limitations. Professional work remains subject to technician
confirmation.

## 3.3 Differentiator 2 - Property Digital Twin

OSC: Builder/floor plan, HVAC units and systems, water heaters/panels,
past repairs, warranty history, parts installed/dates and maintenance
reminders become a living record.

RID: Establish the digital-twin schema in the early property phase even
if advanced intelligence arrives later. Every service event should
update the twin through provenance-aware records rather than overwriting
history.

## 3.4 Differentiator 3 - Hyper-local density

OSC: Sub-two-hour response, lower fuel costs, more jobs per day and
happier customers are presented as intended benefits. The original plan
says to control demand to match supply and expand only after local
health is demonstrated.

RID: Response targets such as 'sub-2-hour' should be configurable
service-level objectives, not promises hard-coded into customer copy
until the launch corridor proves them.

## 3.5 Differentiator 4 - Builder-specific intelligence

OSC: Home identity can include builder, build year, water heater,
plumbing type and HVAC brand; the system should use that context to
identify probable parts, expected layout and common failure patterns.

RID: Create curated Builder, Community, FloorPlan, EquipmentTemplate and
FailurePattern entities with provenance and confidence. Never infer a
home's installed equipment solely from builder defaults when direct
evidence exists.

## 3.6 Differentiator 5 - Trust-first recommendation

OSC: Fixora should be willing to tell a customer that a technician is
not needed, such as a low-risk reset scenario, when AI/policy supports
that conclusion.

RID: DIY/no-dispatch outcomes require an approved task catalog, safety
prerequisites, explicit limitations, confidence threshold, audit trail
and an easy escalation-to-pro option. High-risk categories must never be
routed into DIY guidance.

# 4. Risk, Trust & Configurable Policy Framework

## 4.1 Trust architecture

The original plan states that trust is the product, not a feature. The
owner risk exhibit adds five concrete exposure scenarios. The
consolidated design therefore treats safety, technician quality, payment
control, evidence and policy configuration as first-class platform
capabilities.

## 4.2 Owner-stated risk scenarios and controls

Risk area Exposure Owner-stated mitigation System requirement

AI diagnostic errors Wrong guidance causes AI is decision support, not
Safety rules engine, approved DIY catalog, & DIY injury injury or
property professional advice; high-risk risk classification, escalation,
damage. issues escalate; DIY only for disclaimer/version logging,
technician approved low-risk tasks; pro confirmation. confirms
professional scope.

Property damage / Technician causes Independent-contractor model
Credential/COI store, expiry monitoring, technician damage/injury; with
insurance/accountability; eligibility rules, incident/claim workflow,
misconduct negligent-referral verify license/insurance. contractor terms
acceptance. exposure.

Misguided warranty Advice leads to denied Advisory only; never coverage
Source/provenance display, limitation / insurance claim or out-of-pocket
determination; user verifies with language, warranty routing, no
definitive guidance cost. builder/insurer. coverage outcome.

Escrow holds / Homeowner refuses Controlled payments with proof
Versioned scope changes, in-app customer unapproved scope payment; tech
performs and change protocols. approval, completion evidence, sign-off
and creep extra work. payout-release rules.

Vetting failures / Theft/unprofessional Continuous vetting and
Background/license/insurance lifecycle, on-site misconduct behavior
creates performance standards. ratings/complaints/rework monitoring,
brand/legal exposure. suspension workflow.

## 4.3 Configurable policy principle

### Do not hard-code owner thresholds

Examples in the owner exhibit - including \$1M/\$2M liability insurance,
annual re-screening, a 24-hour review window, and auto-suspension for
serious complaints or a \<4.5-star average - are treated as OSC policy
proposals. They should be stored in an effective-dated policy
configuration layer and become enforced production rules only after
founder/legal/insurance approval.

## 4.4 Policy configuration requirements

-   Effective-dated policy versions by jurisdiction, trade and service
    zone.
-   Insurance minimums, required endorsements and expiration grace
    periods.
-   Credential/license requirements and verification cadence.
-   Background-check provider/status and re-screen cadence.
-   DIY task eligibility, excluded hazards and minimum confidence.
-   Human-review thresholds and safety escalation rules.
-   Scope-change approval and evidence requirements.
-   Customer review window and payout-release timing.
-   Quality thresholds, complaint severity and suspension/reactivation
    rules.
-   Refund authority, cancellation rules and payout holds.

## 4.5 Safety rule examples

Category Default behavior Reason

Suspected gas leak Stop normal workflow; urgent safety guidance;
Potential life-safety hazard. professional/emergency escalation.

Smoke/fire/electrical arcing Stop DIY; emergency/pro escalation.
Potential immediate hazard.

Active flooding Safety/containment guidance only where Property-damage
escalation. approved; rapid pro dispatch.

Possible structural instability No DIY diagnosis; professional
escalation. High consequence of false reassurance.

Low-risk reset / Eligible only if approved policy, confidence and
Supports trust-first no-sale outcome. user-serviceable task
prerequisites are satisfied.

# 5. Operating Model

## 5.1 End-to-end operating loop

### Operating loop

`Homeowner issue -> guided capture -> AI/rules -> human review when needed -> preliminary`
`scope/estimate -> customer intent -> local match -> technician validation -> customer approval of`
`final scope -> work -> evidence/sign-off -> payment/payout -> service history -> quality/AI learning.`

## 5.2 Product surfaces

Surface Primary user Core responsibility

Homeowner App Homeowner Property setup, issue intake, guided capture,
recommendations, preliminary estimate, booking, approvals, tracking,
payment, service history.

Technician App Technician Job brief, offer/accept, schedule, arrival,
scope validation/change, safety, evidence, completion and payout
visibility.

Contractor Portal Contractor admin Company onboarding, credentials,
insurance, technicians, territories, availability, minimum ticket,
training and payouts.

Operations Command Fixora operations AI review, safety, dispatch
exceptions, scope changes, support, refunds, Center disputes, claims,
contractor verification and manual fallback.

Management Console Founders/admin Marketplace health, economics, AI
quality, policy configuration, risk, coverage and gate readiness.

## 5.3 Technician supply strategy

OSC: Recruit through supply-house days, neighborhood proof and builder
trade networks. The value proposition is 'We send a job brief, not a
vague lead.' The original plan proposes a controlled pilot with no
upfront/lead fee, defined area, pre-scoped brief and clear scope/payout
terms.

-   Build CRM by trade, ZIP, reputation source, license status and
    service radius.
-   Founder outreach through calls, supply houses, builder introductions
    and neighborhood referrals.
-   Discovery on minimum ticket, preferred work, unavailable jobs, price
    drivers, parts, payout and support.
-   Verification -\> training -\> sandbox certification -\> activation
    -\> first-job monitoring -\> ongoing quality review.

## 5.4 Operations command center

Queue Purpose

AI Review Low-confidence, unsupported or policy-sensitive analysis.

Safety Review Potential hazards and escalation ownership.

Dispatch Exceptions No acceptance, capacity gaps, SLA risk.

Scope Changes Technician changes requiring customer approval.

Payment / Payout Exceptions Failures, holds, duplicate capture,
reconciliation.

Refunds / Disputes / Claims Service recovery and financial/risk
workflows.

Contractor Verification Credentials, insurance, background and training.

Queue Purpose

Privacy / Security Access/deletion requests, incidents and abuse.

# 6. Commercial Model & Unit-Economics

Framework \## 6.1 Commercial case OSC: The partner plan presents large
long-term revenue upside, including illustrative base and best cases,
but explicitly says to validate margin architecture first. It identifies
payment fees, support cost, claims reserves, CAC, refunds and working
capital as critical validation items.

RID: The financial model should be treated as scenario planning until
transaction-level pilot data validates conversion, average ticket, take
rate, variable support cost, refund/rework burden and acquisition cost.

## 6.2 Transaction economics

### Contribution per completed job

Fixora net revenue = platform fee / take-rate revenue + approved service
revenue Less variable costs = processor fees + AI/video processing +
messaging + variable support + refunds/rework allowance + claims reserve
allocation + incentives = Contribution margin before fixed operating
costs

## 6.3 Required unit-economics measures

Metric Definition / use

GMV Total customer charge volume processed through Fixora.

Net platform revenue Revenue retained by Fixora after contractor
pass-through treatment.

Effective take rate Net platform revenue / GMV.

Processor cost / job Payment processing and marketplace payout costs.

AI + media cost / case Inference, transcription, storage and video
processing.

Support minutes / job Human review, dispatch, service recovery and
payment support.

Refund + rework rate Direct quality/economic leakage.

Claims reserve / job Risk allowance based on observed claim
frequency/severity.

CAC Acquisition spend / activated or transacting customers, by channel.

Repeat rate Households returning for subsequent maintenance needs.

Contribution / job Revenue less job-variable costs.

Technician utilization Accepted/completed jobs per active supply
hour/day.

Route density Jobs per service zone/time window; key driver of
fulfillment efficiency.

## 6.4 Merchant-of-record and payment decision

FD: The original plan explicitly requires the founders to decide the
commercial model and merchant-of-record treatment before implementation.
Processor fees must be validated against total customer charge volume
versus Fixora revenue. This decision affects accounting, terms, refunds,
tax, chargebacks and payout design.

# 7. Go-to-Market & Growth Strategy

## 7.1 Pre-launch demand validation

-   Interview homeowners and technicians before broad launch.
-   Test guided capture usability, willingness to accept an estimate
    range and booking intent.
-   Recruit pilot homes through 1-2 communities, resident ambassadors
    and community partners.
-   Keep use cases focused enough to measure accuracy, safety and
    fulfillment.

## 7.2 Supply-led launch

The supply strategy should precede broad consumer acquisition. The
partner plan targets committed technicians across selected trades and
emphasizes controlled area coverage. Demand should be throttled where
supply quality or response capacity is insufficient.

## 7.3 Hyper-local density playbook

Stage Demand Supply Success signal

Seed Resident ambassadors, founder Founding technicians, supply Enough
verified supply to cover network, HOA/community outreach. houses,
builder trades. supported use cases.

Densify Referral, repeat use, local search, Add supply only where
utilization Shorter response, more community proof. and quality justify
it. jobs/tech/day, improving contribution.

Expand Adjacent communities with similar Replicate verified trade
coverage. Launch-corridor playbook repeats housing stock and route
patterns. without quality degradation.

Partner HOA, builder, property manager and Preferred/verified local
network. Lower CAC, stronger data moat and supply-house relationships.
recurring demand.

## 7.4 Trust-first marketing position

Marketing should emphasize clarity and trust rather than promising
perfect AI diagnosis. The strongest positioning from the owner materials
is that Fixora can help a customer reach the right decision even when
that decision is 'you do not need a technician.'

# 8. Detailed Product & Software Requirements

## 8.1 Identity, RBAC and audit

-   Roles: homeowner, technician, contractor admin, operations agent, AI
    reviewer, finance operator, risk/claims, platform admin and
    management.
-   Server-side authorization for every protected operation.
-   Least privilege and separation of duties for refunds, policy
    changes, payouts and credential overrides.
-   Immutable/append-oriented audit events for significant workflow,
    financial, policy and admin actions.
-   Support for consent records, terms acceptance and policy version
    acknowledgement.

## 8.2 Homeowner and property

-   Multiple properties per homeowner; address, type, builder, year
    built, community and floor plan when known.
-   Systems/equipment inventory: HVAC, plumbing, electrical, irrigation,
    appliances and future categories.
-   Manufacturer, model, serial, install date, warranty and
    evidence/provenance.
-   Service history, parts installed, dates, outcomes and maintenance
    reminders.
-   Privacy/consent controls for property intelligence and media.

## 8.3 Structured repair intake

-   Property, trade, problem category, description, onset, severity,
    equipment, prior repair, safety indicators and availability.
-   Photos/video and optional spoken context.
-   Dynamic questions by trade/problem and builder/property context.
-   Immediate deterministic safety checks before AI recommendations.

## 8.4 Guided video capture

-   Mobile-first camera capture with framing, steady-hold, slow-pan and
    context prompts.
-   Upload alternative, duration/size limits, compression, progress,
    retry/resume and media quality checks.
-   Consent before upload; secure direct upload to object storage.
-   Optional narration and transcription.
-   Metadata and provenance attached to each media asset.

## 8.5 AI diagnostic and recommendation engine

-   Frame extraction, audio/transcription, intake context,
    property/digital-twin context and trade rules.
-   Structured output: trade, component, suspected issue, confidence,
    safety, recommended action, preliminary parts/labor, estimate inputs
    and limitations.
-   Recommendation modes: professional service, human review,
    recapture/additional evidence, approved low-risk DIY/no-dispatch,
    urgent escalation.
-   Prompt/model/rule versioning, latency and cost tracking.
-   Historical AI output retained separately from technician-confirmed
    facts.

## 8.6 Human review

-   Review video, selected frames, transcript, AI result, safety flags,
    property context and estimate.

-   Approve, modify, reject, request better capture or escalate.

-   Reviewer changes become evaluation/training evidence.

-   Mandatory review for configured risk/confidence/unsupported
    conditions.

## 8.7 Estimate engine

-   Separate diagnosis, scope and estimate concepts.
-   Parts + labor + local pricing + minimum ticket/service fee +
    configured adjustments.
-   Versioned preliminary ranges with assumptions, source/provenance and
    limitations.
-   No final professional price commitment until technician-confirmed
    scope and required customer approval.

## 8.8 Contractor onboarding and eligibility

-   Company/identity, trade, licenses, insurance/COI, background-check
    status where applicable, references, service area and payment
    onboarding.
-   Service profile: trades, skills, ZIP/radius, schedule, minimum
    ticket, exclusions and availability.
-   Training and sandbox scenarios: job brief, safety stop, scope
    change, cancellation, payout test, escalation and sign-off.
-   Activation gate requires configured evidence, payment readiness,
    training and approved service profile.
-   Continuous eligibility engine reacts to credential expiry, policy
    violations and quality signals.

## 8.9 Matching and dispatch

-   Deterministic initial matching by trade, service zone, availability,
    distance, quality, workload and configured business rules.
-   Structured job offer with approximate location before acceptance and
    full customer/address data only when appropriate.
-   Offer expiration, response windows, sequential/batched offer
    strategies and manual dispatch fallback.
-   Territory density and SLA analytics.

## 8.10 Work order and scope control

-   Explicit work-order state machine; no arbitrary status strings.
-   Technician reviews case and confirms or changes
    diagnosis/materials/labor/price/safety.
-   Changed scope creates a versioned change request requiring in-app
    customer approval before extra work starts.
-   Completion evidence can include photos/video, notes and parts used.
-   Customer digital sign-off and review window are policy-driven.

## 8.11 Payments and payouts

-   Customer payment method, authorization, capture, receipt, refund and
    dispute.
-   Technician payment onboarding, verification, payout, holds, failed
    payout and history.
-   Fixora fee, contractor amount, processor fee, adjustments and
    reconciliation.
-   Failure-path testing: failed payment, duplicate capture, scope
    change, cancellation, refund, chargeback, payout failure and
    reconciliation exception.
-   Payment provider behind an abstraction; marketplace processor
    selection remains an implementation/commercial decision.

## 8.12 Warranty and insurance guidance

-   Advisory information only; never definitive coverage determination.
-   Display source, provenance, confidence/limitations and recommended
    verification route.
-   Route potentially warranty-eligible issues for user verification
    with builder/manufacturer/insurer.
-   Record warranty history and outcomes in the digital twin where
    consented.

## 8.13 Quality, incidents and claims

-   Ratings, complaints, rework, cancellations, scope variance and
    incident history.

-   Configurable quality thresholds and complaint severity.

-   Auto-hold/suspension only according to approved effective policy;
    manual override requires audit reason.

-   Claims intake, evidence, owner assignment, remediation and closure.

-   First-job monitoring and ongoing quality review.

## 8.14 Notifications

-   Event-driven email/SMS/in-app notifications; push later.
-   Events: media received, analysis ready, more information required,
    estimate ready, tech matched/accepted/arriving, scope approval,
    completion, payment/refund and review.
-   Template versioning, delivery status and retry.

# 9. Workflow State Models

## 9.1 Diagnostic Case

### Case states

`DRAFT -> SUBMITTED -> MEDIA_PROCESSING -> ANALYZING -> REVIEW_REQUIRED (when`
`applicable) -> PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION -> SERVICE_REQUESTED /`
DIY_RESOLVED / CLOSED / ESCALATED

## 9.2 Contractor onboarding

### Onboarding states

`INVITED -> PROFILE_STARTED -> IDENTITY_PENDING -> DOCUMENTS_PENDING ->`
`PAYMENT_PENDING -> TRAINING_PENDING -> SANDBOX_TEST -> REVIEW -> APPROVED -> ACTIVE`
-\> SUSPENDED / INACTIVE

## 9.3 Work order

### Work-order states

`CREATED -> MATCHING -> OFFERED -> ACCEPTED -> TECH_REVIEW -> SCOPE_CONFIRMED /`
`SCOPE_CHANGE_PENDING -> SCHEDULED -> EN_ROUTE -> ARRIVED -> IN_PROGRESS ->`
COMPLETED -\> CUSTOMER_REVIEW -\> CLOSED

## 9.4 Exception states

CANCELLED, NO_TECH_AVAILABLE, SAFETY_ESCALATED, PAYMENT_FAILED,
DISPUTED, REFUND_PENDING and CLAIM_OPEN should be represented explicitly
or through linked exception workflows.

## 9.5 Payment

### Payment states

`PAYMENT_METHOD_READY -> AUTHORIZATION_PENDING -> AUTHORIZED -> CAPTURE_PENDING ->`
`CAPTURED -> PARTIALLY_REFUNDED / REFUNDED / DISPUTED -> SETTLED`

## 9.6 Payout

### Payout states

`NOT_READY -> ELIGIBLE -> HOLD -> PENDING -> PAID / FAILED / REVERSED`

# 10. Core Data Model

Domain Core entities

Identity User, Role, Permission, Organization, Consent, TermsAcceptance,
AuditEvent

Property Property, Community, Builder, FloorPlan, PropertySystem,
Equipment, Warranty, Document

Diagnosis DiagnosticCase, IntakeAnswer, MediaAsset, Transcript,
AIAnalysis, SafetyFinding, Recommendation, HumanReview

Estimate Estimate, EstimateVersion, EstimateLine, PricingRule,
PriceSource

Supply Contractor, Technician, Credential, InsurancePolicy,
BackgroundCheck, ServiceProfile, ServiceZone, Availability,
TrainingRecord

Fulfillment WorkOrder, JobOffer, Appointment, ScopeConfirmation,
ScopeChange, CompletionEvidence, ServiceHistory

Payments Payment, Authorization, Capture, PlatformFee, Payout, Refund,
Dispute, ReconciliationItem

Risk/Quality Rating, Complaint, Incident, Claim, QualityMetric,
EligibilityDecision

Intelligence BuilderTemplate, EquipmentTemplate, FailurePattern,
PartCompatibility, ProvenanceRecord

Platform Notification, Event, PolicyDefinition, PolicyVersion,
FeatureFlag, ModelVersion, PromptVersion

## 10.1 Provenance and truth hierarchy

RID: The platform should distinguish observed facts, user-provided
facts, builder/template defaults, AI inferences and technician-confirmed
facts. Technician-confirmed service outcomes should not erase prior AI
hypotheses; both are retained so accuracy and variance can be measured.

## 10.2 Property Digital Twin hierarchy

### Digital twin

`Property -> Home identity -> Systems -> Equipment -> Warranties -> Service events -> Parts`
`installed -> Outcomes -> Maintenance reminders. Builder/floor-plan templates may pre-populate`
probable context but direct evidence takes precedence.

# 11. AI & Decision Architecture

## 11.1 Processing pipeline

### Multimodal decision pipeline

`Secure media upload -> media worker -> frame sampling + metadata -> optional audio`
`extraction/transcription -> intake + property context -> deterministic safety rules -> multimodal AI`
`-> structured result -> confidence/policy evaluation -> human review or recommendation ->`
technician-confirmed outcome.

## 11.2 AI guardrails

-   AI is decision support, not a substitute for required professional
    judgment.
-   Deterministic safety rules can override AI routing.
-   Unsupported or low-confidence results must not be converted into
    confident customer claims.
-   DIY is restricted to an approved policy catalog and prerequisites.
-   Warranty/insurance outputs remain advisory.
-   Model and prompt versions are recorded for every analysis.
-   Evaluation compares AI diagnosis/scope/estimate against
    technician-confirmed outcome and final price.

## 11.3 Evaluation dimensions

Dimension Measure

Recognition Correct trade/component/issue classification.

Calibration Whether confidence corresponds to observed correctness.

False reassurance High-risk or uncertain cases incorrectly treated as
safe/simple.

Scope variance Difference between preliminary and technician-confirmed
scope.

Estimate variance Difference between preliminary range and approved
final price.

Unsupported cases Rate and handling quality for cases outside
model/policy coverage.

Operational utility Whether the technician brief reduces diagnosis
time/travel and improves first-time fix.

Cost/latency AI + media cost and time to preliminary result.

# 12. Technology Architecture & Deployment

## 12.1 Recommended architecture (RID)

Start as a modular monolith with separately deployable web, API and
worker applications. This keeps domain boundaries explicit while
avoiding premature microservice complexity.

Layer Recommended implementation

Frontend Next.js + React + TypeScript; responsive/mobile-first homeowner
and technician experiences.

UI Tailwind CSS + accessible component system such as shadcn/ui.

API NestJS/TypeScript modular API with OpenAPI contracts.

Database PostgreSQL on Railway; Prisma ORM/migrations.

Async jobs Redis + BullMQ on Railway, or equivalent approved queue
abstraction.

Workers Railway worker services for media, AI, notifications and
background reconciliation.

Object storage Cloudflare R2 for private video, photos and documents via
signed URLs.

Edge/security Cloudflare DNS, CDN/WAF and Turnstile where appropriate.

Payments Marketplace payment provider behind PaymentService abstraction;
provider/MOR decision approved separately.

Observability Structured logs, request/run IDs, metrics, tracing/error
monitoring and audit events.

Notifications Provider abstractions for email/SMS; in-app event feed.

AI Provider abstraction supporting multimodal inference, transcription
and model/prompt versioning.

## 12.2 Deployment topology

### Cloudflare

DNS / CDN / WAF / Turnstile / private R2 media

### Railway

`Web/API deployment as selected -> PostgreSQL -> Redis/queue -> background workers ->`
integrations for AI, payments and notifications

## 12.3 Repository structure

/apps/web /apps/api /apps/worker /packages/database /packages/contracts
/packages/auth /packages/config /packages/ui /packages/ai
/packages/payments /packages/notifications /docs

## 12.4 Security and reliability

-   Environment/schema validation and no committed secrets.

-   Private R2 objects with signed, short-lived access.

-   Encryption in transit and appropriate encryption at rest.

-   Backups, restore testing, health/readiness endpoints and graceful
    worker retries.

-   Idempotency for payment, work-order and notification operations.

-   Data minimization, retention/deletion workflows and privacy request
    auditability.

-   Incident-response logging and named ownership.

# 13. Phased Implementation Roadmap

Pha Focus Deliverables Exit gate se

0 Specification & Canonical product spec, policy register, state
machines, data No production coding until decisions model, architecture,
open founder decisions. material commercial/safety ambiguities are
recorded.

1 Platform foundation Monorepo, environments, DB, auth/RBAC, audit,
queue, Secure skeleton deploys in CI/CD, observability,
Railway/Cloudflare foundations. dev/staging.

2 Homeowner + Accounts, properties, builder/community/floor-plan fields,
User can create/manage a home Property Twin systems/equipment,
consent/provenance. and its initial digital twin. foundation

3 Issue intake + Guided Dynamic intake, safety questions, camera
guidance, R2 Real mobile user can submit a Video signed uploads, media
worker/event. complete case.

4 AI Triage + Safety Frame/audio processing, structured AI,
deterministic safety, Cases produce auditable confidence, model/prompt
versioning. preliminary results without unsafe automation.

5 Human Review + Review console, estimate engine, approved DIY/no-tech
Controlled MVP decision loop Estimate + Trust route,
recapture/escalation. ready for internal/invited beta. Recommendation

6 Contractor Ecosystem Onboarding, credentials, insurance, service
profile, training, Verified supply can be policy-driven eligibility.
activated/deactivated correctly.

7 Dispatch + Work Matching, offers, appointments, technician brief,
status End-to-end service request can be Orders tracking, scope
confirmation/change. fulfilled with manual fallback.

8 Payments + Evidence Authorization/capture, payouts, scope approvals,
completion Controlled paid pilot can run with + Sign-off media,
sign-off, refunds/disputes/reconciliation. tested failure paths.

9 Command Center + Exception queues, claims, quality, funnel, unit
economics, Operations can manage pilot and Analytics density and gate
dashboard. measure Day-100 criteria.

10 Builder Intelligence + Templates, equipment patterns, parts/warranty
provenance, Confirmed data begins improving Digital Twin service-history
intelligence, maintenance reminders. future decisions. Expansion

11 Density Automation + High-confidence automation, route/density
optimization, Scale only after Day-200/300 Partnerships membership
experiments, HOA/builder/supply-house gates. support.

## 13.1 Build discipline

-   Each phase has a hard scope boundary and explicit acceptance
    criteria.
-   Do not silently resolve founder decisions in code; use documented
    defaults/configuration only where approved.
-   Workflow transitions are server validated and tested.
-   All significant administrative and financial actions are audited.
-   Every phase ends with lint, typecheck, unit/integration tests, build
    and deployment verification.
-   Manual fallback remains available until automation has evidence to
    replace it.

# 14. Pilot Strategy & Day-100 / 200 / 300 Gates

## 14.1 Release path

### Release progression

`Sandbox -> internal alpha -> invited homeowner beta -> controlled paid pilot -> corridor expansion`
-\> adjacent communities

## 14.2 Pre-launch

-   Validate homeowner and technician pain.
-   Design controlled MVP: guided capture, structured intake, human
    review, technician confirmation and job closure.
-   Recruit committed launch supply across approved trades.
-   Close legal, licensing, privacy, coverage, claims and
    contractor-agreement architecture.
-   Instrument upload, confidence, scope variance, acceptance, dispatch,
    completion, rework and repeat.
-   Set coverage, human-triage, payment and incident-ownership launch
    gates.

## 14.3 Day 1-100 - narrow trusted pilot

OSC objective: learning velocity, not geographic reach. Launch in 1-2
communities with concierge support, verified supply, human review for
low confidence, preliminary-estimate labels, privacy workflows and
weekly technician feedback.

### Day-100 gate

Repeatable intake + reliable acceptance + controlled scope variance + no
unresolved safety blockers.

## 14.4 Day 101-200 - repeatable playbook

OSC: Densify, automate high-confidence intake/updates while retaining
exception review, test membership/referral/take-rate acceptance, and
build the moat by capturing builder, floor plan, equipment and service
history with consent.

### Day-200 decision

Proceed only if contribution signal, route density, quality stability
and repeat use are strong enough to justify expansion. Review quality
weekly, release product biweekly and review cohort economics monthly.

## 14.5 Day 201-300 - earn the right to scale

OSC: Standardize onboarding/service recovery/claims/support, expand to
adjacent Houston communities matching housing stock and route patterns,
pursue HOA/builder/supply-house partnerships, and choose
bootstrap/strategic/venture funding based on validated economics.

### Day-300 definition of success

A repeatable local marketplace with dependable supply, trusted outcomes,
repeat demand and economics strong enough for the next geography.

# 15. KPI & Management Dashboard

## 15.1 Funnel

`Upload -> usable media -> AI confidence -> preliminary result -> estimate viewed -> service requested ->`
`technician offer -> acceptance -> scope confirmed -> completion -> customer sign-off -> payment -> repeat`
use.

## 15.2 KPI groups

Group KPIs

Demand Visitor/request conversion, video completion, estimate
acceptance, booking conversion, repeat rate, referral rate.

Supply Verified active techs, coverage by trade/zone, offer acceptance,
time to accept, jobs/tech/day, utilization.

Fulfillment Time to service, completion rate, cancellation,
no-tech-available, first-time fix, route density.

AI Confidence distribution, human-review rate, unsupported rate,
technician disagreement, scope variance, estimate variance,
false-reassurance events.

Trust/Quality Ratings, complaints, rework, refunds, claims, safety
incidents, credential compliance.

Economics GMV, net revenue, take rate, processor cost, AI/media cost,
support minutes/cost, CAC, refund/rework cost, contribution/job, runway.

Property moat Homes with system inventory, equipment identified,
builder/floor-plan coverage, service-history depth, warranty/parts
provenance.

Operations Queue aging, manual interventions, payment exceptions,
dispute/claim cycle time, incident closure.

## 15.3 Gate dashboard principle

No single vanity metric should trigger expansion. Gate decisions should
combine safety, quality, supply reliability, customer demand, route
density and contribution economics.

# 16. Founder Decision Register

Recorded decisions are in `docs/01-business/founder-decisions/`: FD-01 and
FD-14 were decided on 2026-11-01. The register below is unchanged.

ID Decision Timing Why it matters

FD-01 Launch corridor and initial Required before pilot Owner plan says
start narrow; exact corridor must be communities named.

FD-02 Initial trades and supported job types Required before Controls
data, safety, technician supply and test AI/MVP scope.

FD-03 AI confidence and human-review Required before beta Thresholds by
risk/trade; no silent Claude/model policy decision.

FD-04 Approved DIY/no-technician catalog Required before Define eligible
tasks, prerequisites, wording and trust-first prohibited hazards.
recommendations

FD-05 Contractor legal classification and Required before
Independent-contractor positioning requires counsel agreement model
supply activation review.

FD-06 License/credential requirements by Required before Policy varies;
software must enforce approved trade/jurisdiction activation
configuration.

FD-07 Insurance minimums / Additional Required before paid Owner exhibit
proposes \$1M/\$2M and Fixora as Insured requirement pilot Additional
Insured; broker/counsel approval required.

FD-08 Background checks and re-screen Required before paid Owner exhibit
proposes accredited checks and annual cadence pilot re-screening.

FD-09 Quality suspension thresholds Required before Owner exhibit
proposes serious-complaint suspension scaled supply and \<4.5 average;
implement as configurable policy.

FD-10 Customer review window and payout Required before Owner exhibit
proposes 24-hour review; release payments business/payment policy must
approve.

FD-11 Merchant of record / payment flow Required before Affects
accounting, tax, chargebacks and processor payment design.
implementation

FD-12 Take rate, minimum ticket, Required before paid Needed for unit
economics and customer/tech terms. cancellation/refund rules pilot

FD-13 Warranty/insurance advisory language Required before Must avoid
coverage determination. launch

FD-14 Data retention/deletion and media Required before beta
Property/media data is sensitive and long-lived. consent

FD-15 Support hours, escalation roster and Required before pilot
Original plan requires manual fallback/support roster. incident
ownership

FD-16 Day-100/200/300 quantitative Required before Owner plan gives
qualitative gates; partners should thresholds launch set measurable
thresholds.

FD-17 Funding path after Day 300 Later gate Bootstrap, strategic capital
or venture based on validated economics.

# 17. Source-to-Requirement Traceability

Source concept Where incorporated

Original vision/mission and 'camera becomes first Sections 1, 3, 11, 14
site visit'

Original owner actions/company formation Section 2

Controlled AI app, test categories and release Sections 4, 8, 11, 13, 14
path

Payment/payout platform Sections 6 and 8

Contractor outreach/onboarding Sections 5 and 8

Command center Section 5

Day 1-100 / 101-200 / 201-300 Section 14

Property digital twin moat Sections 3 and 10

Commercial case / margin validation Section 6

Top 5 differentiators exhibit Section 3 and detailed requirements

Risk & mitigation exhibit Section 4 and detailed requirements

Recommended Railway/Cloudflare architecture Sections 12-13; RID, not
owner-stated.

This master document intentionally preserves owner concepts while
separating recommended implementation choices. It should replace the
earlier standalone Fixora application-requirements PDF as the working
consolidated blueprint.

# Appendix A - Owner Exhibit: Top 5

Differentiators Included as a source exhibit for partner review and
traceability. The detailed requirements derived from it are consolidated
in Sections 3, 8, 10, 11 and 14.

# Appendix B - Owner Exhibit: Risk & Mitigation

Summary Included as a source exhibit for partner review and
traceability. Numeric thresholds shown in the exhibit remain
configurable policy proposals until formally approved.

# Appendix C - Recommended MVP Definition

### Controlled MVP

`Homeowner submits structured issue + guided video -> AI and safety rules analyze -> human`
`reviews when required -> preliminary scope/price range -> customer requests service -> Fixora`
`dispatches verified local technician -> technician validates final scope -> customer approves`
`changes -> work/evidence/sign-off -> payment and service history.`

This MVP deliberately preserves manual review and dispatch fallback. The
purpose is to validate whether the decision loop is accurate, safe,
useful to technicians and economically viable before automating the
marketplace.

### Questions the MVP must answer

-   Will homeowners record usable videos?
-   Can the system identify supported problems with calibrated
    confidence?
-   How often is human review required?
-   How much do preliminary scope and price vary from
    technician-confirmed outcomes?
-   Will technicians trust and act on the structured brief?
-   Does the brief reduce unpaid estimating and wasted travel?
-   Will homeowners book after receiving a transparent preliminary
    result?
-   What are AI/media, support, payment, refund/rework and acquisition
    costs per completed job?
-   Can Fixora maintain safety and quality while building local density?
