# FIXORA
# Claude Build System Reference
## Repository, Claude, Deployment and Requirements Operating Model

**Status:** Authoritative implementation operating model  
**Date:** 2026-09-27  
**Architecture principle:** Day-4 capable, Day-1 operable  
**Purpose:** Convert the approved Fixora architecture into a repeatable build system for Claude Code/AI coding agents.

---

# 1. Executive Decision

Fixora will begin implementation with:

| Concern | Decision |
|---|---|
| Git repositories | **1 monorepo** |
| User-facing clients | **5** |
| Backend code deployables | **3** |
| Total code deployables | **8** |
| Primary Claude engineering project/workspace | **1** |
| Railway projects | **3: Development, Staging, Production** |
| Railway services/resources per project | **10** |
| Total Railway service/resource instances across three projects | **30** |
| Cloudflare | **1 platform/account configuration with environment-separated routes, storage and controls** |
| Backend architecture | **13 logical domains in an initial modular monolith, not 13 microservices** |

The build system separates **logical architecture** from **physical deployment**. Domain boundaries are permanent architectural contracts. Service/repository boundaries may evolve only when evidence justifies extraction.

# 2. One Monorepo

The repository is `fixora`.

```text
fixora/
├── apps/
│   ├── homeowner/
│   ├── technician/
│   ├── operations/
│   ├── contractor/
│   ├── management/
│   ├── api/
│   ├── worker/
│   └── ai-worker/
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
├── platform/
├── contracts/
├── packages/
├── docs/
├── tests/
├── scripts/
├── CLAUDE.md
└── package.json
```

## Why one repository

Fixora's valuable work crosses client, API, domain, event and test boundaries. A scope-change feature may change Service Execution, Commerce, Homeowner PWA, Technician PWA, Operations Web, event schemas and tests in one coherent change. A monorepo lets Claude see and validate the complete contract.

Five clients do **not** imply five repositories. Thirteen domains do **not** imply thirteen services.

Repository extraction requires an ADR and evidence such as independent scaling, security/compliance isolation, team ownership, technology specialization, release independence or regional requirements.

# 3. Eight Code Deployables

## Client deployables

1. `apps/homeowner` - mobile-first installable PWA.
2. `apps/technician` - mobile-first installable PWA with future native seam.
3. `apps/operations` - desktop-first internal web application.
4. `apps/contractor` - responsive contractor administration web application.
5. `apps/management` - desktop-first privileged management web application.

## Backend deployables

6. `apps/api` - stateless transactional/query API hosting the 13 domain modules.
7. `apps/worker` - general asynchronous jobs, outbox, notifications, reconciliation, scheduled work and projections.
8. `apps/ai-worker` - specialized media/AI processing, FFmpeg, transcription, vision/multimodal inference and AI evaluation.

PostgreSQL and Redis are infrastructure resources, not application repositories.

# 4. One Primary Claude Engineering Project

Use one primary Claude engineering project/workspace:

**Fixora Platform Engineering**

It is rooted at the monorepo and governed by the same architecture.

Claude may run multiple bounded sessions/agents concurrently, for example Homeowner, Technician, Diagnosis, Commerce, Infrastructure and Testing, but they operate against the same repository contracts.

Do not create independent Claude projects that are allowed to invent conflicting architecture.

# 5. Claude Context Hierarchy

Claude reads the smallest authoritative set needed for the current requirement.

```text
CLAUDE.md
-> Architecture Constitution
-> Day-4 Target Architecture
-> Initial Deployment Specification
-> Client & Experience Architecture Standard
-> relevant App Specification
-> relevant Domain Specification(s)
-> Data Architecture
-> Canonical Event Catalog
-> API & Contract Specification
-> relevant ADRs
-> requirement file
-> implementation prompt
```

Claude should not ingest every Fixora document for every task. Requirement metadata identifies the required context.

# 6. Three Railway Projects

Create physically separate Railway projects:

```text
Fixora Development
Fixora Staging
Fixora Production
```

Project-level isolation is intentional for production blast radius, credentials, environment configuration, operational permissions and safer deployment.

# 7. Ten Railway Services/Resources per Environment

Each Railway project contains:

```text
homeowner-web
technician-web
operations-web
contractor-web
management-web
fixora-api
fixora-worker
fixora-ai-worker
postgres
redis
```

Across three environments this produces 30 deployed service/resource instances, but only eight code deployables.

# 8. Why Contractor and Management Are Separate Deployables

Earlier architecture allowed Contractor and Management to share protected routes in Operations. The implementation baseline now makes them first-class deployables because their specifications and security profiles are distinct.

Benefits include independent:

- Cloudflare policies.
- Authentication/session posture.
- Content Security Policy.
- Access restrictions.
- Deployment cadence.
- Monitoring.
- Rate limits.
- Privileged management controls.

They remain in the same monorepo.

# 9. Cloudflare Role

Cloudflare remains the edge/platform layer:

```text
Internet
  -> Cloudflare DNS/TLS/WAF/CDN/Turnstile
  -> five web clients + API on Railway

Private media/documents/evidence
  -> Cloudflare R2
  -> signed access authorized by Fixora API
```

Cloudflare configuration is environment-aware. Production controls are stricter than development/staging.

# 10. Do Not Create 13 Microservices

The 13 domains initially execute inside `fixora-api` as a modular monolith.

```text
fixora-api
├── CustomerIdentityModule
├── HomeIntelligenceModule
├── DiagnosisAiModule
├── MarketplaceSupplyModule
├── MarketplaceFulfillmentModule
├── ServiceExecutionModule
├── CommerceModule
├── TrustRiskModule
├── EngagementModule
├── GrowthModule
├── OperationsModule
├── IntelligenceModule
└── EcosystemModule
```

Each domain owns its schema/repositories/contracts/events. Physical co-location does not permit cross-domain repository access or table writes.

# 11. Requirement Is the Unit of Development

Claude does not receive broad instructions such as "build Fixora" or "build diagnosis."

Every buildable item receives a permanent requirement ID.

Namespaces:

```text
FIX-PLAT-*   platform foundation
FIX-REPO-*   repository/workspace
FIX-DEP-*    deployment/infrastructure
FIX-DATA-*   data platform
FIX-EVT-*    events
FIX-API-*    API/contracts
FIX-SEC-*    security/privacy
FIX-OBS-*    observability/operations
FIX-ID-*     customer & identity
FIX-HOME-*   home intelligence
FIX-DIAG-*   diagnosis & AI
FIX-SUP-*    marketplace supply
FIX-FUL-*    fulfillment
FIX-SVC-*    service execution
FIX-COM-*    commerce
FIX-RISK-*   trust & risk
FIX-ENG-*    engagement
FIX-GROW-*   growth
FIX-OPS-*    operations
FIX-INT-*    intelligence
FIX-ECO-*    ecosystem
FIX-HO-*     homeowner client
FIX-TECH-*   technician client
FIX-OPSW-*   operations client
FIX-CON-*    contractor client
FIX-MGMT-*   management client
FIX-VS-*     vertical slices
```

IDs are never reused after publication.

# 12. Requirement Contract

Every implementation requirement contains:

```text
Requirement ID
Title
Status
Wave
Priority
Business Objective
User / Actor
Owning Domain
Participating Domains
Client Applications
Dependencies
Preconditions
Trigger
Primary Flow
Alternative Flows
Failure Flows
Entities
State Transitions
Business Rules / Invariants
Policy Decisions
Authorization
API Contracts
Events Published
Events Consumed
Background Jobs
Data Changes
R2 Objects
Redis Usage
Idempotency
Concurrency
Audit Requirements
Observability
Security / Privacy
Offline Behavior
Realtime Behavior
Ops Fallback
Feature Flags
Acceptance Criteria
Unit Tests
Integration Tests
Contract Tests
E2E Tests
Failure Tests
Out of Scope
Open Decisions
Definition of Done
Required Reading
```

The requirement says **what must be true**. The implementation prompt says **how Claude must approach building it**.

# 13. Claude Implementation Prompt Contract

A standard prompt names exactly one requirement or a tightly bounded set.

Claude must first:

1. Read required context.
2. Identify owner/aggregate.
3. Identify state transitions.
4. Identify persistence changes.
5. Identify API changes.
6. Identify events.
7. Identify authorization/policy.
8. Identify idempotency/concurrency.
9. Identify failure/Ops behavior.
10. Identify tests.
11. Produce an implementation plan.
12. Validate the plan against the Architecture Constitution.
13. Implement.
14. Run required checks.
15. Update contracts/docs.
16. Report changes, tests, unresolved decisions and ADR needs.

Claude must not invent unresolved legal/commercial thresholds.

# 14. Four Requirement Layers

## Layer 1 - Platform Foundation

Repository, CI/CD, config, logging, correlation, PostgreSQL, Redis/BullMQ, R2, authentication adapter, authorization, outbox, events, idempotency, audit, policy, feature flags, provider adapters, observability, health/readiness, backup/recovery.

## Layer 2 - Domain Foundations

For all 13 domains: schema, entities, repositories, commands, queries, state machines, events, policy hooks, audit and tests.

## Layer 3 - Vertical Business Journeys

Initial vertical slices:

1. Account + Property.
2. Diagnose.
3. Technician Onboarding.
4. Book + Match.
5. Service Execution.
6. Scope Change.
7. Payment.
8. Completion + Digital Twin Learning.
9. Operations Exception Handling.
10. Engagement / Notifications.
11. Growth.
12. Ecosystem.

## Layer 4 - App UX Requirements

Each of the five clients receives route/screen/workflow requirements tied back to domain/API requirements.

# 15. Implementation Waves

The catalog is sequenced into waves.

```text
Wave 0 - Platform Foundation
Wave 1 - Identity + Property + Policy foundations
Wave 2 - Diagnosis vertical slice
Wave 3 - Supply / technician onboarding
Wave 4 - Booking, matching and dispatch
Wave 5 - Service execution + scope changes
Wave 6 - Commerce/payments/payout foundations
Wave 7 - Completion, Digital Twin learning and engagement
Wave 8 - Operations hardening
Wave 9 - Growth + intelligence
Wave 10 - Ecosystem + advanced capabilities
Wave 11 - Production hardening / controlled paid pilot
Wave 12 - Low-typing input: label reading and voice (added 2026-12-23; never holds the pilot)
```

A later wave may begin early only when dependencies are satisfied and architecture remains stable.

# 16. Branch and Change Strategy

Prefer one requirement per branch/change set:

```text
req/FIX-DIAG-002-diagnostic-media-upload
```

A requirement may span multiple apps/packages but remains one coherent contract.

Commit subjects MUST begin with the requirement ID (requirement-ID-first).
`scripts/progress-metrics.mjs` relies on this to recognise implementation commits; see Operating
Manual section 15 and the Repository & Workspace Specification, section 13.

Example:

```text
FIX-DIAG-002 add signed diagnostic media upload flow
```

# 17. Architecture Gate Before Code

Before coding, Claude answers:

```text
Who owns the data?
What aggregate changes?
What state transition occurs?
Which policy applies?
Which actor is authorized?
What is synchronous?
What is asynchronous?
What event is emitted?
What happens on retry?
What happens on duplicate?
What happens on concurrency conflict?
What is audited?
What is observable?
What happens when automation fails?
```

If the answer requires changing architecture, Claude creates an ADR proposal rather than silently changing the design.

# 18. Definition of Done Gate

A requirement is not done merely because the UI works.

Where applicable it must include:

- Ownership respected.
- Migration applied/tested.
- API/OpenAPI updated.
- Event schema/registry updated.
- State transition tests.
- Authorization negative tests.
- Policy tests.
- Idempotency/concurrency tests.
- Audit.
- Correlation/observability.
- Failure/Ops fallback.
- Client behavior.
- Accessibility.
- Offline/retry behavior for PWA flows.
- Unit/integration/contract/E2E/failure tests.
- CI green.
- Documentation updated.

# 19. Parallel Claude Work

Parallel agents are allowed when requirements do not contend for the same unresolved contracts.

Safe example:

```text
Agent A: repository foundation
Agent B: CI architecture checks
Agent C: client design-system skeleton
```

Unsafe example:

```text
Agent A invents scope API
Agent B independently invents scope API
Agent C independently invents scope event
```

Shared contracts are defined first, then implementation parallelizes.

# 20. Source-of-Truth Order

When documents conflict:

1. Founder/legal/commercial approved decisions.
2. Day-4 Target Architecture.
3. Approved ADRs that explicitly supersede prior architecture.
4. Initial Deployment Specification.
5. Client & Experience Architecture Standard.
6. Domain Architecture Specifications.
7. Data/Event/API/Security/Operations standards.
8. App Specifications.
9. Master Requirements Catalog.
10. Individual requirement.
11. Implementation prompt.
12. Code comments/local notes.

An implementation prompt cannot override architecture.

# 21. Architecture Closure Point

Architecture is considered sufficiently defined to start implementation when:

- Repository/workspace specification is approved.
- Deployment manifest is approved.
- Claude operating manual is approved.
- Master requirement catalog exists.
- Requirement/prompt templates exist.
- Wave 0 requirements are generated.
- Wave 0 prompts are generated.

After this point, new architecture work should normally be driven by a concrete requirement, ADR, production evidence or unresolved decision.

# 22. First Implementation Objective

The first objective is **not** a polished Homeowner screen.

It is a repository that can prove the architecture:

```text
monorepo builds
-> CI enforces boundaries
-> five clients build
-> API/worker/AI worker build
-> Postgres/Redis connect
-> R2 signed upload works
-> auth context works
-> outbox works
-> idempotency works
-> audit works
-> policy sample works
-> health/readiness works
-> correlation crosses API -> outbox -> worker
-> dev/staging deploy
```

Only then should the first business vertical slice be allowed to establish the normal implementation pattern.

# 23. Final Build-System Rule

**Claude generates code inside an architecture-controlled requirements system. Claude does not become the architecture system.**

The permanent operating loop is:

```text
Architecture
  -> Requirement Catalog
  -> Requirement
  -> Implementation Prompt
  -> Claude Plan
  -> Architecture Gate
  -> Code + Migration + Contracts
  -> Tests
  -> Deployment
  -> Observability / Evidence
  -> Requirement Done or ADR / Follow-up
```
