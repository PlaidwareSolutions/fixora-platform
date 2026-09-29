# Fixora Development Plan and Progress Report

**Audience:** Fixora founders and co-founders. Written to be read without software-engineering background; technical terms are explained by their business significance.

| Report identity | |
|---|---|
| Last updated | 2026-09-29 |
| Authoritative view | The copy of this file on the `main` branch. It reports **merged** work only. A copy on any other branch describes that branch and may be ahead of what is merged. |
| As of `main` commit | `fdf81db79a9fdca26495fd2533cc167b435b2a8b` |
| Prepared on | branch `docs/reconcile-after-FIX-PLAT-003`, created from that same `main` commit. This copy is the post-merge reconciliation required by Operating Manual section 24 after pull request #15: it describes `main` at that commit and counts only merged work |
| Evidence | Requirement files and implementation records on `main`, git history, the Master Requirements Catalog, the Wave 0 execution sequence. Factual counts are reproduced by `node scripts/progress-metrics.mjs` and checked by `node scripts/progress-metrics.mjs --check`. |

This report is a **derived management view**. It never decides architecture, requirements, sequencing, domain ownership, commercial policy, legal matters or security policy. Where it disagrees with an authoritative document, the authoritative document wins and this report is corrected.

<!-- progress-metrics
main_sha: fdf81db79a9fdca26495fd2533cc167b435b2a8b
catalog_total: 208
wave_totals: 0=41,1=23,2=6,3=22,4=11,5=21,6=8,7=14,8=32,9=15,10=6,11=9
wave_0_done: 7
total_done: 7
done: FIX-PLAT-001,FIX-PLAT-003,FIX-REPO-001,FIX-REPO-002,FIX-REPO-003,FIX-REPO-004,FIX-REPO-005
in_progress: none
awaiting_merge: none
blocked: none
next: FIX-PLAT-002
last_completed: FIX-PLAT-003
-->

---

## 1. Executive Development Dashboard

Statuses use four values only. **DONE** means merged into `main`. **IN PROGRESS** means a requirement is being implemented, including work finished on a branch but not yet merged. **NOT STARTED** means no implementation has begun. **BLOCKED** means implementation is stopped pending a decision or dependency. Progress is shown as merged requirements over total requirements; there are no percentage estimates.

| Area / Wave | Status | Progress | Current Focus | Next Milestone |
|---|---|---|---|---|
| Architecture & Planning | DONE, baseline | governance and specifications on `main` | none; governance continues through implementation and Architecture Decision Records | first ADR when a material decision arises |
| Wave 0: Platform Foundation | IN PROGRESS | 7 / 41 DONE | monorepo, shared tooling, the eight application workspaces, the thirteen domain skeletons, the architecture boundary tests, typed configuration and the stable error taxonomy merged; nothing in implementation | FIX-PLAT-002, structured logging and correlation context |
| Wave 1: Identity, Property, Policy | NOT STARTED | 0 / 23 | none | detailed requirements after Wave 0 exit gate |
| Wave 2: Diagnosis | NOT STARTED | 0 / 6 | none | after Wave 1 |
| Wave 3: Supply and Technician Onboarding | NOT STARTED | 0 / 22 | none | after Wave 2 |
| Wave 4: Booking, Matching, Dispatch | NOT STARTED | 0 / 11 | none | after Wave 3 |
| Wave 5: Service Execution and Scope Change | NOT STARTED | 0 / 21 | none | after Wave 4 |
| Wave 6: Commerce | NOT STARTED | 0 / 8 | none | after Wave 5; needs founder payment decisions |
| Wave 7: Completion, Digital Twin Learning, Engagement | NOT STARTED | 0 / 14 | none | after Wave 6 |
| Wave 8: Operations Hardening | NOT STARTED | 0 / 32 | none | after Wave 7 |
| Wave 9: Growth and Intelligence | NOT STARTED | 0 / 15 | none | after Wave 8 |
| Wave 10: Ecosystem | NOT STARTED | 0 / 6 | none | after Wave 9 |
| Wave 11: Production Hardening and Controlled Paid Pilot | NOT STARTED | 0 / 9 | none | production environment and paid pilot readiness |

"Architecture & Planning: DONE, baseline" means the documents that govern the build are approved and on `main`, and the architecture-closure gate defined in the Build System Reference has been met. Architecture is not frozen: it evolves through implementation evidence and formal Architecture Decision Records, so this row can reopen.

## 2. Current Development Snapshot

| Item | Value |
|---|---|
| Current wave | Wave 0, Platform Foundation |
| Last completed requirement | FIX-PLAT-003, stable error taxonomy and error middleware, merged 2026-09-29 through pull request #15; the implementation commit carried the DONE record, so no separate closure was needed |
| Current requirement | None actively in implementation. FIX-PLAT-003 is merged; FIX-PLAT-002 begins after this reconciliation is merged, per the post-merge freshness rule |
| Next requirement | FIX-PLAT-002, structured logging and correlation context; its dependencies FIX-PLAT-001 and FIX-PLAT-003 are DONE. It is sequence position 08, the third of the platform capabilities |
| Architecture strategy | Modular monolith: one backend deployment containing thirteen permanent business domains, designed so any domain can later become its own service if evidence justifies it |
| Client strategy | Five web applications; the homeowner and technician apps are installable web apps (PWA-first), so customers and technicians reach Fixora from a link, QR code or search result without an app store |
| Deployment strategy | Railway hosting with three separate environments (development, staging, production), each running ten services; Cloudflare provides the public edge, security and private file storage |
| Production status | Not deployed. No development, staging or production environment has been created yet |
| Current blockers | None |
| Founder decisions required now | None required for current Wave 0 work. 17 register decisions remain open; see section 15 for which become actionable next |

## 3. Recent and Upcoming Requirements

| Requirement | What it delivers | Wave | Status | Evidence |
|---|---|---|---|---|
| FIX-REPO-001 | The single code repository and pinned toolchain everything else builds on | 0 | DONE | merged via pull request #1 on 2026-09-27; implementation record on `main` |
| FIX-REPO-003 | Shared engineering standards: strict TypeScript, lint rules, test utilities, eleven shared packages | 0 | DONE | merged via pull request #2 on 2026-09-27; implementation record on `main` |
| FIX-REPO-002 | The eight deployable applications as buildable skeletons: five web apps, API, worker, AI worker | 0 | DONE | merged via pull request #5 on 2026-09-28; implementation record on `main` |
| FIX-REPO-004 | Skeletons and manifests for the thirteen business domains | 0 | DONE | merged via pull request #8 on 2026-09-28; requirement status closed to DONE on `main` via pull request #9 the same day; implementation record on `main` |
| FIX-REPO-005 | Automated tests that enforce the domain boundaries | 0 | DONE | merged via pull request #11 on 2026-09-28; implementation record on `main` |
| FIX-PLAT-001 | Typed configuration: the system refuses to start with missing or malformed settings | 0 | DONE | merged via pull request #13 on 2026-09-29; implementation record on `main` |
| FIX-PLAT-003 | A stable error vocabulary: every failure is reported in one machine-readable form | 0 | DONE | merged via pull request #15 on 2026-09-29; implementation record on `main` |
| FIX-PLAT-002 | Structured logging and correlation: every log line carries the identifiers needed to trace a customer problem end to end | 0 | NOT STARTED | sequence position 08; next in sequence, both dependencies complete |
| FIX-DATA-001 | The PostgreSQL system of record with its approved logical schemas | 0 | NOT STARTED | sequence position 09; depends on FIX-PLAT-001 |

---

## 4. Executive Summary

Fixora is being built as a home-maintenance decision and fulfilment platform: a homeowner records a short guided video, receives a preliminary scope and estimate range, and is routed to a vetted local professional who confirms the work. The engineering plan is organised as 208 numbered requirements across twelve waves, from platform foundation (Wave 0) to a controlled paid pilot (Wave 11). Implementation formally started on 2026-09-27 after the architecture and governance documents were approved.

As of this report, 7 of the 41 Wave 0 requirements are complete and merged: the code repository with its pinned toolchain, the shared engineering standards and packages, the eight deployable applications as buildable skeletons, the thirteen business-domain skeletons with their manifests, the automated architecture tests that enforce the domain boundaries, typed, fail-fast configuration for every deployable, and a stable, machine-readable error vocabulary with the standard API error body. The repository-structure group of Wave 0 is complete and the platform-capability group is under way. No requirement is in implementation; the next in sequence is FIX-PLAT-002, structured logging and correlation context, the third of the platform capabilities. Nothing is deployed yet and no customer-facing capability exists. There are no blockers. Seventeen founder decisions listed in the business plan's Founder Decision Register remain open; none is required for the current foundation work, but several need attention before Wave 1 and Wave 2 design begins.

The strategy is deliberate: build the permanent structure of the business first, with boundaries, contracts and automated checks that prevent later rework, while keeping the running system as simple as a disciplined startup needs. Every requirement passes through a planned, reviewed and verified process, and completion is only reported here once the work is merged into the main line of the repository.

## 5. Product Vision

**What Fixora is.** A platform that helps a homeowner understand a maintenance problem and reach the right professional in minutes rather than days, and that makes each home smarter over time. At maturity the architecture documents describe a "Home Intelligence and Services Operating Platform" connecting homeowners, their homes, AI decision support, a local marketplace of technicians and contractors, service execution, payments and an ecosystem of parts, manufacturers, builders and partners.

**The five differentiators** stated by the owners and carried into the product requirements:

| Differentiator | In practice |
|---|---|
| AI video-to-scope | The camera becomes the first site visit: guided capture, AI analysis, a preliminary scope with confidence and safety classification, and a brief a technician can act on |
| Property Digital Twin | Every repair makes the home smarter: a persistent record of the home's systems, equipment, history, warranty and parts provenance |
| Hyper-local density | Stay close, respond fast: territory zoning, technician density and route-aware matching |
| Builder-specific intelligence | Know the home before the professional arrives: builder, floor-plan and equipment knowledge |
| Trust-first recommendation | Help the user make the right decision even when it is not a sale: safe do-it-yourself or no-technician outcomes where policy allows, with transparent rationale |

**The flywheel.** Home intelligence improves diagnosis, diagnosis creates well-qualified demand, the marketplace fulfils it, execution produces confirmed outcomes, and confirmed outcomes feed back into home intelligence, predictive care and growth.

**The operating principle.** Fixora does not replace the licensed trade; it clarifies the job and accelerates the right response. Safety and trust rules override conversion optimisation, and AI is decision support with human review, never unrestricted authority.

## 6. Development Strategy

**Day-4 capable, Day-1 operable.** "Day 1" to "Day 4" describe maturity stages, not dates: a controlled launch, a proven dense local marketplace, a multi-market platform, and an intelligent home operating platform. The strategy is to design the permanent structure now, meaning domain boundaries, data ownership, event contracts, policy handling and security rules, while deploying only the infrastructure the business needs today. The practical significance: Fixora avoids a costly rewrite when it grows, without paying for distributed-system complexity before demand justifies it. Moving from one stage to the next is triggered by evidence such as volume, latency or market count, never by the calendar.

**Requirement-driven, one at a time.** Work is broken into permanently numbered requirements. Each is planned, reviewed by the founder, implemented, verified with automated checks, reported with evidence, and merged. Claude, an AI coding agent, performs the engineering inside this governance; the architecture documents, not the agent, decide the design. Material changes require an Architecture Decision Record.

**Twelve waves.** Wave 0 builds the platform foundation. Waves 1 to 7 build the business capabilities as vertical slices that each complete a real customer journey: identity and the home record, diagnosis, supply, booking and dispatch, service execution, commerce, completion and learning. Waves 8 to 10 harden operations and add growth, intelligence and ecosystem. Wave 11 prepares production and the controlled paid pilot.

**Controlled launch.** The business plan sequences the market entry as sandbox, internal alpha, invited homeowner beta, controlled paid pilot, then corridor expansion, with quantitative gates at Day 100, Day 200 and Day 300. Engineering waves feed that path; they are not the same numbering as the business plan's phases (see the glossary in the appendix).

## 7. Product and Application Surfaces

Five customer- and staff-facing applications and three backend services, all in one code repository so a single change can update a customer screen, the backend rule and the tests together.

| Application | Primary user | Purpose | Form |
|---|---|---|---|
| Homeowner app | Homeowners | Property setup, issue intake, guided video, recommendations, estimate, booking, approvals, tracking, payment, service history | Installable web app (PWA), mobile-first |
| Technician app | Technicians | Job brief, offers, schedule, arrival, scope validation and changes, safety, evidence, completion, payout visibility | Installable web app (PWA), mobile-first, works through poor connectivity |
| Contractor portal | Contractor administrators | Company onboarding, credentials, insurance, technicians, territories, availability, payouts | Responsive web |
| Operations command centre | Fixora operations staff | AI review, safety, dispatch exceptions, scope changes, support, refunds, disputes, claims, verification, manual fallback | Desktop web, restricted access |
| Management console | Founders and administrators | Marketplace health, economics, AI quality, policy configuration, risk, coverage, gate readiness | Desktop web, highly restricted |

| Backend service | Purpose |
|---|---|
| API | The single backend that hosts all thirteen business domains and every business rule |
| Worker | Background work: notifications, reconciliation, scheduled jobs, reliable event delivery |
| AI worker | Media processing and AI analysis, kept separate because its workload is heavier and different |

**Why PWA-first.** An installable web app opens from a link, a QR code on a flyer or a search result, with no app-store download or approval cycle. Homeowners can start the intake at the moment of need, and technicians receive a field tool that can be installed to the home screen and keeps working through poor connectivity. The backend contracts are kept neutral so native mobile apps can be added later without redesign.

## 8. Platform Architecture

**Modular monolith with thirteen domains.** The backend runs as one deployed API, which is simpler and cheaper to operate and debug at this stage. Inside it, thirteen business domains are permanent ownership boundaries: each owns its data and rules, and no domain may reach into another's database or internals. The thirteen domains exist in the repository as buildable skeleton packages with manifests (FIX-REPO-004), and automated architecture tests enforce these boundaries across every source file whenever the repository's architecture gate runs (FIX-REPO-005). Because the boundaries exist from the start, any domain can later be extracted into its own service when evidence such as independent scaling or team ownership justifies it, without redesigning the business logic.

| Domain | Owns |
|---|---|
| Customer & Identity | Users, households, access, roles, consent, preferences |
| Home Intelligence | Properties, systems, equipment, warranties, maintenance, service history, provenance |
| Diagnosis & AI | Intake, media analysis, safety findings, AI hypotheses, recommendations, preliminary estimates |
| Marketplace Supply | Contractors, technicians, credentials, insurance, skills, availability |
| Marketplace Fulfillment | Service demand, matching, offers, assignment, scheduling, dispatch |
| Service Execution | Work orders, confirmed scope, scope changes, evidence, completion |
| Commerce | Payments, capture, fees, refunds, payouts, reconciliation, membership |
| Trust & Risk | Policy, eligibility blocks, complaints, incidents, claims, fraud signals, overrides |
| Engagement | Transactional communications, conversations, reviews, referrals |
| Growth & Demand Orchestration | Lifecycle, campaigns, segmentation, offers, attribution |
| Operations | Ops cases, queues, assignments, manual actions |
| Intelligence Platform | Analytics, experiments, forecasts, geospatial intelligence, AI evaluation |
| Ecosystem Platform | Partner identities, integrations, external identifiers, webhooks, catalogues |

**Other structural commitments.** PostgreSQL is the single system of record. Important business state changes publish versioned events through a transactional outbox, which guarantees that a record and its notification cannot get out of step. Retries never create duplicate business effects. Third-party providers (payments, identity, AI, maps, messaging) sit behind adapters so a vendor can be replaced without touching business logic, which also keeps the still-open vendor decisions from blocking the build. Business thresholds that founders have not yet decided are held as configurable policy, never hard-coded. Every deployable is designed to read its settings through one typed, fail-fast configuration package (FIX-PLAT-001): a process refuses to start when a required setting is missing or malformed, secret values are redacted unless deliberately revealed, and the settings a browser may see are kept structurally apart from server settings; the start-up calls that use it arrive with the requirements that own each process. Every failure is reported through one stable, machine-readable error vocabulary (FIX-PLAT-003): each application error is declared once by the requirement that owns it, with a fixed code, an explicit category, an HTTP status, whether a retry may help and a fixed public message; any unexpected failure collapses to one internal fallback that reveals nothing about its cause; and the error body a client receives has exactly the shape the API & Contract Specification defines. The request handler that applies it arrives with the requirement that creates the API server.

**Hosting.** Railway runs the applications, database and cache in three physically separate projects for development, staging and production. Cloudflare provides DNS, TLS, web-application firewall, content delivery, bot protection and private object storage for photos, videos and documents, which are never publicly accessible.

**Deliberately not built yet.** Thirteen separate databases, dozens of microservices, Kubernetes, a service mesh, Kafka, a graph database, multi-region active databases, a feature store or a distributed workflow engine. The documents call these "operational commitments, not architecture quality badges"; they are added only when evidence demands.

## 9. Full Development Roadmap: Wave 0 through Wave 11

| Wave | Scope | Requirements | Status | What the business gets |
|---|---|---|---|---|
| 0 | Platform Foundation | 41 | IN PROGRESS, 7 / 41 DONE | The engineering base: repository, standards, eight applications, thirteen domain skeletons, configuration, errors, logging, database, security, authentication and authorisation, audit, policy, feature flags, events and outbox, API foundations, health checks, observability, continuous integration, development and staging environments, backup drills |
| 1 | Identity + Property + Policy | 23 | NOT STARTED, 0 / 23 | Accounts, households, consent, the first version of the Property Digital Twin, geography and market model, and the policy engine that keeps founder thresholds configurable |
| 2 | Diagnosis | 6 | NOT STARTED, 0 / 6 | Guided video intake, AI-assisted preliminary scope and safety classification with human review |
| 3 | Supply / Technician Onboarding | 22 | NOT STARTED, 0 / 22 | Contractor and technician onboarding, credentials, insurance, skills, availability and eligibility |
| 4 | Booking / Matching / Dispatch | 11 | NOT STARTED, 0 / 11 | Service requests, matching, offers, assignment and scheduling |
| 5 | Service Execution / Scope Change | 21 | NOT STARTED, 0 / 21 | Work orders, on-site scope confirmation, customer-approved scope changes, evidence and completion |
| 6 | Commerce | 8 | NOT STARTED, 0 / 8 | Payment authorisation and capture, refunds, payouts and reconciliation; requires the open founder payment decisions |
| 7 | Completion / Digital Twin Learning / Engagement | 14 | NOT STARTED, 0 / 14 | Confirmed outcomes updating the home record, notifications, reviews and referrals |
| 8 | Operations Hardening | 32 | NOT STARTED, 0 / 32 | Exception queues, claims, quality management, manual fallback and the operations console at depth |
| 9 | Growth + Intelligence | 15 | NOT STARTED, 0 / 15 | Lifecycle campaigns, demand orchestration, analytics and experimentation |
| 10 | Ecosystem | 6 | NOT STARTED, 0 / 6 | Partner integrations, external identifiers, catalogues |
| 11 | Production Hardening / Controlled Paid Pilot | 9 | NOT STARTED, 0 / 9 | The production environment, security and performance hardening, paid-pilot readiness checklist |

Requirement counts come from the Master Requirements Catalog, which holds 208 items. Detailed requirement files exist today only for Wave 0; later waves receive detailed requirements before they begin, in line with catalog governance. Waves normally run in order, and a later wave may start early only when its dependencies are satisfied and the architecture is stable.

## 10. Current Wave Detail: Wave 0, Platform Foundation

The Wave 0 exit gate requires: one deterministic repository; five clients and three backend deployables that build; thirteen domain modules with architecture tests; typed configuration, errors, logging, correlation, authentication, authorisation, audit, policy, feature flags and provider adapters; PostgreSQL schemas, Redis and private object storage; event registry, outbox and idempotent consumers; API, OpenAPI, idempotency, concurrency, webhook and streaming foundations; health and telemetry; continuous-integration gates; development and staging environments on Railway with Cloudflare routing; a staging deployment and smoke flow; and a backup and restore drill.

| Seq | Requirement | Title | Status |
|---:|---|---|---|
| 01 | FIX-REPO-001 | Initialize pnpm/Turborepo monorepo | DONE |
| 02 | FIX-REPO-003 | Create shared packages and TypeScript configuration | DONE |
| 03 | FIX-REPO-002 | Create eight deployable app workspaces | DONE |
| 04 | FIX-REPO-004 | Implement domain package skeletons and manifests | DONE |
| 05 | FIX-REPO-005 | Implement architecture dependency tests | DONE |
| 06 | FIX-PLAT-001 | Typed configuration and environment validation | DONE |
| 07 | FIX-PLAT-003 | Stable error taxonomy and error middleware | DONE |
| 08 | FIX-PLAT-002 | Structured logging and correlation context | NOT STARTED |
| 09 | FIX-DATA-001 | Provision PostgreSQL and logical schemas | NOT STARTED |
| 10 | FIX-DATA-002 | Migration framework and validation | NOT STARTED |
| 11 | FIX-DATA-003 | Repository transaction foundation | NOT STARTED |
| 12 | FIX-SEC-001 | Secret management and browser-bundle guardrails | NOT STARTED |
| 13 | FIX-PLAT-004 | Authentication provider abstraction and auth context | NOT STARTED |
| 14 | FIX-PLAT-005 | Authorization/permission framework | NOT STARTED |
| 15 | FIX-SEC-003 | Audit event foundation | NOT STARTED |
| 16 | FIX-PLAT-006 | Policy engine foundation | NOT STARTED |
| 17 | FIX-PLAT-007 | Feature flag foundation | NOT STARTED |
| 18 | FIX-PLAT-008 | Provider adapter conventions | NOT STARTED |
| 19 | FIX-EVT-001 | Canonical event registry and schema validation | NOT STARTED |
| 20 | FIX-EVT-002 | Transactional outbox | NOT STARTED |
| 21 | FIX-EVT-004 | Consumer idempotency/dedupe foundation | NOT STARTED |
| 22 | FIX-DATA-005 | Redis namespace/cache/lock foundation | NOT STARTED |
| 23 | FIX-EVT-003 | Outbox dispatcher and retry visibility | NOT STARTED |
| 24 | FIX-API-001 | API server and /api/v1 routing foundation | NOT STARTED |
| 25 | FIX-API-002 | OpenAPI contract pipeline | NOT STARTED |
| 26 | FIX-API-003 | Idempotency middleware/store | NOT STARTED |
| 27 | FIX-API-004 | Optimistic concurrency/version conflict standard | NOT STARTED |
| 28 | FIX-API-005 | Inbound webhook verification/dedupe framework | NOT STARTED |
| 29 | FIX-API-006 | SSE foundation for selected status streams | NOT STARTED |
| 30 | FIX-DATA-004 | R2 private object metadata and signed access | NOT STARTED |
| 31 | FIX-OBS-001 | Health/live/readiness endpoints | NOT STARTED |
| 32 | FIX-OBS-002 | Metrics/error tracking/tracing abstraction | NOT STARTED |
| 33 | FIX-OBS-003 | Business workflow health metrics foundation | NOT STARTED |
| 34 | FIX-SEC-002 | WAF/rate-limit/Turnstile baseline | NOT STARTED |
| 35 | FIX-DEP-006 | CI pipeline and protected main branch | NOT STARTED |
| 36 | FIX-DEP-001 | Create Railway Development project and ten resources | NOT STARTED |
| 37 | FIX-DEP-004 | Configure Cloudflare DNS/TLS/WAF routing | NOT STARTED |
| 38 | FIX-DEP-005 | Configure environment-isolated private R2 | NOT STARTED |
| 39 | FIX-DEP-002 | Create Railway Staging project and ten resources | NOT STARTED |
| 40 | FIX-DEP-007 | CD staging promotion and smoke checks | NOT STARTED |
| 41 | FIX-DATA-006 | Backup/restore runbook and restore drill framework | NOT STARTED |

Wave 0 ends with a synthetic proof that a request travels through authentication, a database transaction, audit, the outbox, a worker and correlated logs and metrics, without any homeowner feature having been built. That proof is the "Wave 1 readiness" gate.

## 11. Completed Work

**FIX-REPO-001, initialize the monorepo (merged 2026-09-27, pull request #1).** Established the single code repository with a pinned toolchain: the Node.js runtime, the pnpm package manager and Turborepo build orchestrator are fixed to exact versions, so every developer and every future automated build gets identical results. Created the approved folder structure for applications, domains, platform capabilities, contracts, shared packages and tests, each with rules for what may depend on what. Added a validator that fails the build if the structure or the pins are broken, with tests that prove it catches deliberate violations. Business significance: reproducible builds and enforced structure from day one, which protects the boundaries the whole strategy relies on.

**FIX-REPO-003, shared packages and TypeScript configuration (merged 2026-09-27, pull request #2).** Added the shared engineering standards every part of Fixora will use: strict TypeScript compiler settings, shared lint rules that reject unsafe patterns and boundary violations, test utilities, and a small library of shared types. Created the eleven shared packages the workspace specification names, four with working content and seven as buildable skeletons whose substance is owned by later requirements. Established a single-version policy for external libraries. Business significance: consistency and quality controls that make the coming waves faster and safer, and package boundaries that prevent one team's shortcut from leaking into another's code.

**FIX-REPO-002, the eight deployable application workspaces (merged 2026-09-28, pull request #5).** Created the five web applications (homeowner, technician, contractor, operations, management) and the three backend services (API, worker, AI worker) as buildable skeletons in the approved folder structure, each consuming the shared standards from FIX-REPO-003. Added the shared TypeScript and lint presets the web clients need, and extended the structural validator so the repository accepts exactly the eight approved deployables: no workspace may depend on an application, a ninth application is rejected automatically, and every application carries its environment template. All eight build independently, and each new check was proven with a deliberate violation. No server, database, queue, business domain or vendor integration was introduced; those belong to later requirements. Business significance: every customer, staff and backend surface now has a real build target for the requirements that follow, and the shape of the product's deployable footprint is enforced by automation rather than by convention.

**FIX-REPO-004, domain package skeletons and manifests (merged 2026-09-28, pull request #8; status closed on `main` through pull request #9).** Created the thirteen business domains of the Architecture Constitution as buildable skeleton packages, one per domain, each with the same internal layer layout, a closed public boundary that exposes only two contract entry points, and a machine-readable manifest transcribed from that domain's architecture specification: what it owns, the events it publishes and consumes, its commands, queries and background jobs, and its dependency and observability statements. Manifests are transcriptions of the approved specifications, never a source of business truth; nothing was inferred or invented. Extended the structural validator with eleven domain rules so the repository accepts exactly the thirteen approved domains, rejects any dependency between domain packages, and checks every manifest against the approved domain table and the canonical event registry; a small dependency-free reader parses the manifests. Every new rule was proven with a deliberate violation, and a deep import into a domain's internals fails compilation and lint. No entity, database schema, endpoint, event emission, job, vendor integration or business threshold was introduced; the domains remain logical modules of the future API process, and the architecture tests that enforce the boundaries at depth belong to FIX-REPO-005. Business significance: the permanent ownership boundaries of the business now exist in code and are enforced by automation before any business logic is written, so later work cannot blur who owns what. Findings recorded by the requirement and not resolved by it are listed in Appendix C: the domain specifications describe mutual dependencies between three pairs of domains, which the Constitution forbids; how domain modules will call one another's public interfaces is undecided; one event consumed by the fulfilment specification is published by no domain and is absent from the event registry; and the catalog's owner and dependency metadata for this requirement disagree with its requirement file.

**FIX-REPO-005, architecture dependency tests (merged 2026-09-28, pull request #11).** Turned the repository's architecture check, `pnpm test:architecture`, from a command that executed nothing into a real, executable gate. A new test-only workspace package, `@fixora/architecture-tests`, reads every source file in the repository with the pinned TypeScript compiler, with no third-party analysis tool added, and fails with a stable violation code when any file breaks the dependency and ownership rules the Architecture Constitution and the Repository & Workspace Specification already define: no reaching into another domain's internals, no circular dependency between domains, no third-party library inside a domain (a governed allowlist that starts empty and grows only through the owning requirement), no platform or shared package depending on a domain, no web client touching the database layer, and no relative import escaping its package. The gate also runs the structural validator built by FIX-REPO-001 to FIX-REPO-004 and refuses to pass if any file cannot be analysed. Each rule cites the section that authorises it; no new dependency policy was invented. Every rule was proven with a deliberate violation in permanent tests, and a temporary live probe of six forbidden imports made the repository command fail with the expected codes before being removed. No service, database, endpoint, event, job, vendor integration, secret or business threshold was introduced, and no Architecture Decision Record was created. The command runs locally and through the build orchestrator today; wiring it into the continuous-integration pipeline so it runs automatically on every pull request belongs to FIX-DEP-006. Business significance: the domain boundaries the strategy relies on are now enforced by an automated gate rather than by review discipline, so a change that blurs ownership fails the gate whenever it is run, and will fail automatically before merge once the pipeline is wired. Findings recorded by the requirement and not resolved by it are listed in Appendix C: how domain modules will call one another's public interfaces, including the three mutually dependent specification pairs recorded by FIX-REPO-004, remains an unresolved architecture decision outside this requirement; the workspace specification's allowed-dependency list does not mention shared packages as a domain dependency, which the tests allow following the FIX-REPO-003 package documentation and which is recorded as a specification ambiguity; and the catalog's owner and dependency metadata for this requirement disagree with its requirement file.

**FIX-PLAT-001, typed configuration and environment validation (merged 2026-09-29, pull request #13).** Created the first platform capability package, `@fixora/platform-config`, which gives every deployable typed, fail-fast configuration: a process declares the settings it needs, reads them from its environment at start-up, and refuses to start with one aggregated error when any required setting is missing or malformed, so a configuration mistake surfaces at deployment time rather than in front of a customer. Server configuration and the configuration a browser may receive are two structurally separate entry points: a public setting must carry the `PUBLIC_` prefix, can never be marked secret, and no server setting can pass through the public path; `PUBLIC_*` is the canonical naming for browser-visible runtime settings. Secret values are wrapped so that logging, printing or serialising them shows only a redaction, and the value is obtained only through an explicit `reveal()` call; this is defence in depth, and the rule that secrets are never logged stands. Failures carry one of seven stable `CONFIG_*` start-up codes, and the start-up summary a process can log names which settings are set, defaulted or absent without ever containing a value. Four server runtime settings (`APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`) and one public setting (`PUBLIC_APP_ENV`) are declared, all required with no defaults, and the environment templates of the repository and the eight deployables now name them with comments and empty values only. Proven by 52 tests including the negative paths, and by removed live probes of the built output. No process calls the package yet: start-up wiring belongs to the requirements that own each process; no Railway or Cloudflare configuration, and no database, cache, storage, authentication, provider, feature-flag or business-policy setting was added; no architecture-test exception or allowlist entry was created; and no Architecture Decision Record was needed. Business significance: from now on every capability added to the platform declares its settings in one validated place, and a deployment with a missing or wrong setting fails immediately and explicitly instead of running in a broken state. Findings recorded by the requirement and not resolved by it are listed in Appendix C: the workspace specification names neither a platform-to-shared-package dependency nor a platform package naming convention; the deployment manifest's `PUBLIC_*` naming differs from the build-time substitution Next.js performs, which the templates say must not be relied on; the worker and AI-worker start-up remains unowned; the guard against a browser bundle importing server configuration belongs to FIX-SEC-001; `@fixora/validation` remains unowned; and the catalog's owner and dependency metadata for this requirement disagree with its requirement file.

**FIX-PLAT-003, stable error taxonomy and error middleware (merged 2026-09-29, pull request #15).** Created the second platform capability package, `@fixora/platform-errors`, which gives every deployable one stable, machine-readable vocabulary for application errors and the standard error body the API returns. An error is declared once, by the requirement that owns it, with a fixed code, an explicit category from a closed set of twelve, an HTTP status from a closed set of ten, whether a retry may help, a fixed public message and the owning requirement; the declaration is validated and frozen, so the same failure always looks the same to a client, an operator or a monitoring tool. The category is a declared property and is never inferred from the spelling of the code, because the authoritative documents name example codes both with and without a category-like prefix. One error class carries an occurrence, with the client-visible detail data kept apart from the internal cause. Declarations are composed into catalogs that reject two different definitions for one code, so a code can never mean two things. A framework-neutral translator turns any thrown value into a status and the error body that API & Contract Specification section 6 defines, `{ error: { code, message, retryable, details? }, meta: { request_id, correlation_id } }`; the request and correlation identifiers are supplied by the caller and refused when missing or blank, and nothing else on the caller's metadata reaches the body. Every unexpected or unknown failure, whatever was thrown, collapses to one built-in `INTERNAL_UNEXPECTED` fallback whose body never contains the original message, the cause, the stack or the class name, so internals cannot leak to a client and a client cannot fingerprint the server; the original stays attached for the server-side log. The detail data is explicitly client-visible, and the package documents what must never be placed in it. A mistaken declaration fails when the module loads, with one of seven stable `TAXONOMY_*` codes listing every finding. Proven by 47 tests including the negative paths, and by removed live probes of the built output. No HTTP framework was selected and nothing is wired: the request handler that applies the translator belongs to FIX-API-001, the identifiers and the logging of the normalised error belong to FIX-API-001 and FIX-PLAT-002, and no endpoint, event, job, vendor integration, environment variable, contract artifact or business policy was introduced. The package is the first platform capability to depend at runtime on a shared package, `@fixora/shared-types`, for the JSON type of the detail data; the architecture gate passes with no exception or allowlist change, and no Architecture Decision Record was needed. Business significance: from now on every failure Fixora reports, to a customer, a technician, an operator or a monitoring tool, uses one vocabulary with a stable meaning, and an unexpected failure can never expose internal detail to a client. Findings recorded by the requirement and not resolved by it are listed in Appendix C: the authoritative documents present the twelve categories as code prefixes while their own example codes carry none; no category obviously covers rate limiting or client-version gating; the standard error body carries the code but not the category, so how browser clients obtain category meaning is open; the workspace specification is silent on the platform-to-shared-package dependency this package now exercises; the worker and AI-worker start-up remains unowned; `@fixora/validation` remains unowned; and the catalog's owner and dependency metadata for this requirement disagree with its requirement file.

## 12. Current Development

No requirement is actively in implementation. FIX-PLAT-003, stable error taxonomy and error middleware, was merged into `main` on 2026-09-29 through pull request #15 and is DONE: its implementation commit `26e269c` is reachable from `main`, and its requirement status reads DONE on `main`. The implementation commit itself carried the DONE record, so no separate closure pull request was needed. It is the last completed requirement and the second of the platform capabilities (sequence position 07). The next requirement, FIX-PLAT-002, structured logging and correlation context (sequence position 08), begins after this reconciliation is merged, as the post-merge freshness rule of Operating Manual section 24 requires. Its dependencies, FIX-PLAT-001 and FIX-PLAT-003, are DONE.

## 13. Upcoming Work

| Order | Requirement | What it delivers | Why it matters |
|---|---|---|---|
| Next | FIX-PLAT-002 | Structured logging and correlation context | Every log line carries the identifiers needed to trace a customer problem end to end, across HTTP and background-work boundaries, and the errors FIX-PLAT-003 normalises reach that log with their code and cause; its dependencies FIX-PLAT-001 and FIX-PLAT-003 are DONE |
| Then | FIX-DATA-001 to FIX-DATA-003 | Database provisioning, migrations, transactions | The system of record and safe schema evolution |
| Then | FIX-SEC-001 | Secret management and browser-bundle guardrails | Secret and environment conventions with automated leakage guardrails, including the guard that stops a browser bundle importing server configuration |

The full order is the Wave 0 execution sequence in section 10.

## 14. Key Architecture and Product Decisions

| Decision | What it means in practice | Source |
|---|---|---|
| Day-4 capable, Day-1 operable | Permanent boundaries and contracts now; infrastructure only when demand justifies it; no planned rewrite | Revised Roadmap, Architecture Constitution |
| One monorepo | Every change to a screen, rule, event, database and test happens together and is reviewed together | Constitution section 28 |
| Thirteen domains in a modular monolith | One backend to operate; permanent ownership boundaries; extraction to services only with evidence and an ADR | Constitution sections 3 and 4 |
| Five clients plus three backend services | Contractor and management surfaces are separate applications with their own security posture, not hidden inside the operations tool | 2026-09-27 amendment |
| PWA-first for homeowners and technicians | Entry from link, QR code or search without an app store; technician tool resilient to poor connectivity; native apps possible later without backend redesign | Client & Experience Standard, Constitution section 17 |
| Railway plus Cloudflare | Three isolated environments; managed hosting rather than self-run infrastructure; private media storage with signed, time-limited access | Constitution section 27 |
| PostgreSQL as the system of record | One transactional source of truth; caches, search and analytics are derived and never authoritative | Constitution section 7 |
| Transactional outbox and idempotency | Business records and their notifications cannot diverge; retries never double-charge or double-book | Constitution sections 6 and 10 |
| Vendor adapters | Payments, identity, AI, maps and messaging providers are replaceable; open vendor decisions do not block the build | Constitution section 14 |
| AI as decision support with human fallback | AI may say "insufficient evidence" or "human review required"; safety never relies on model confidence alone | Constitution sections 11 and 12 |
| Founder thresholds held as configurable policy | No take rate, refund rule, insurance minimum or AI threshold is hard-coded before founders decide | Constitution sections 13 and 33 |
| Compiled shared packages, TypeScript 6, pinned toolchain | Engineering conventions approved with FIX-REPO-003; upgrades happen as controlled updates | FIX-REPO-003 implementation record |
| Applications are deployables, never dependencies | The eight applications expose nothing importable and no workspace may depend on one; Next.js is the client baseline set by the workspace specification; the backend skeletons stay framework-neutral until FIX-API-001 | FIX-REPO-002 implementation record |
| Domain manifests are transcriptions, never business truth | Each domain's manifest restates its approved specification field by field; nothing is inferred or invented, no domain package depends on another, and discrepancies found in the specifications are recorded rather than repaired inside a requirement | FIX-REPO-004 implementation record |
| Architecture boundaries are enforced by an executable gate | `pnpm test:architecture` reads every source file with the pinned TypeScript compiler and fails with a stable violation code on any forbidden import, circular domain dependency or structural fault; the rules encode only what the approved sources already state, the third-party allowlist for domains starts empty and grows only through the owning requirement, and how domain modules call one another remains undecided pending an Architecture Decision Record | FIX-REPO-005 implementation record |
| Typed, fail-fast configuration with server and public separation | Every deployable declares the settings it needs and refuses to start when one is missing or malformed; `PUBLIC_*` is the only naming that may reach a browser and can never be a secret; secret values are redacted everywhere except an explicit reveal, and secrets are still never logged; every later capability declares its own settings through the same package rather than reading the environment directly | FIX-PLAT-001 implementation record |
| One stable error vocabulary with an explicit category and a framework-neutral translator | Every application error is declared once by its owning requirement with a fixed code, category, status, retryability and public message; the category is declared, never inferred from the spelling of the code; two definitions can never share a code; any unknown failure becomes one internal fallback that exposes nothing; the error body is exactly the API specification's; no HTTP framework was selected, so the request handler and the request and correlation identifiers arrive with FIX-API-001 and FIX-PLAT-002 | FIX-PLAT-003 implementation record |

## 15. Founder Decisions Required

**Summary.** The business plan's Founder Decision Register lists 17 decisions. All 17 are open: no decision record exists in the repository. **None blocks current work**, because Wave 0 is engineering foundation and the architecture holds every founder threshold as configurable policy. **None is required for Wave 0**, so "founder decisions required now" is zero. The decisions below become relevant as waves approach; the register's own timing column is authoritative.

**Becoming actionable next.** Wave 1 introduces identity, consent and the property record, and Wave 2 introduces diagnosis. Before those designs begin, the following would remove ambiguity: FD-01 launch corridor, FD-02 initial trades and job types, FD-03 AI confidence and human-review policy, FD-04 the approved do-it-yourself catalogue, and FD-14 data retention, deletion and media consent. Wave 3 supply onboarding depends on FD-05 to FD-09. Wave 6 commerce cannot be designed without FD-10, FD-11 and FD-12.

| ID | Decision | Register timing | Earliest wave affected | Status |
|---|---|---|---|---|
| FD-01 | Launch corridor and initial communities | Required before pilot | Wave 1 (market model) | OPEN |
| FD-02 | Initial trades and supported job types | Required before MVP and AI scope test | Wave 2 | OPEN |
| FD-03 | AI confidence and human-review policy | Required before beta | Wave 2 | OPEN |
| FD-04 | Approved DIY and no-technician catalogue | Required before trust-first recommendations | Wave 2 | OPEN |
| FD-05 | Contractor legal classification and agreement model | Required before supply activation | Wave 3 | OPEN |
| FD-06 | Licence and credential requirements by trade and jurisdiction | Required before activation | Wave 3 | OPEN |
| FD-07 | Insurance minimums and Additional Insured requirement | Required before paid pilot | Wave 3 | OPEN |
| FD-08 | Background checks and re-screen cadence | Required before paid pilot | Wave 3 | OPEN |
| FD-09 | Quality suspension thresholds | Required before scaled supply | Wave 3 | OPEN |
| FD-10 | Customer review window and payout release | Required before payments | Wave 6 | OPEN |
| FD-11 | Merchant of record and payment flow | Required before payment design | Wave 6 | OPEN |
| FD-12 | Take rate, minimum ticket, cancellation and refund rules | Required before paid pilot | Wave 6 | OPEN |
| FD-13 | Warranty and insurance advisory language | Required before launch | Wave 7 | OPEN |
| FD-14 | Data retention, deletion and media consent | Required before beta | Wave 1 | OPEN |
| FD-15 | Support hours, escalation roster and incident ownership | Required before pilot | Wave 8 | OPEN |
| FD-16 | Day-100, 200 and 300 quantitative thresholds | Required before launch | Wave 11 | OPEN |
| FD-17 | Funding path after Day 300 | Later gate | after pilot | OPEN |

The "earliest wave affected" column is an engineering reading of where each decision first shapes a design; it does not change the register's timing. Technical vendor selections (identity provider, observability vendor, payment provider, AI provider mix, maps, search, analytics warehouse) also remain open and are deliberately abstracted so they do not block implementation.

## 16. Risks, Blockers and Dependencies

**Blockers.** None.

**Risks and dependencies, with current handling.**
- **Open commercial decisions gate Wave 6.** Payment design cannot proceed without merchant of record, take rate and payout rules (FD-10 to FD-12). Handling: held as configurable policy; decisions needed before Wave 6 design.
- **Open vendor selections.** Identity, observability, payments and AI providers are unchosen. Handling: adapter architecture keeps them replaceable; each is selected when its requirement arrives.
- **External accounts needed mid-Wave 0.** Railway and Cloudflare accounts and access are required from sequence position 36 (FIX-DEP-001) onward. Handling: none needed yet; flag before position 35.
- **Single sequential implementation stream.** Requirements proceed one at a time with founder review between them; throughput depends on review cadence. Handling: controlled parallelism is permitted once shared contracts are stable, per the execution sequence.
- **Domain specifications name mutual dependencies.** Three pairs of domain specifications describe each other as synchronous dependencies (Service Execution with Marketplace Fulfillment, Service Execution with Commerce, Customer & Identity with Trust & Risk), which the Architecture Constitution forbids, and one event the fulfilment specification consumes is published by no domain and is absent from the event registry. Handling: recorded by FIX-REPO-004 without resolving; no domain package depends on another. FIX-REPO-005 did not decide how domain modules call one another and created no Architecture Decision Record: its tests permit an import of another domain's public entry points and reject cycles while the package-level ban stays, and the wiring model remains an unresolved architecture decision for an Architecture Decision Record through the owning work. The event gap belongs to specification and registry governance. No effect on current work.
- **Architecture gate not yet automatic on pull requests.** `pnpm test:architecture` is a real gate since FIX-REPO-005, but no continuous-integration pipeline runs it yet; until FIX-DEP-006 (sequence position 35) wires it in, a boundary violation is caught when the command is run rather than automatically before merge. Handling: the command is part of the verification every requirement runs before review; CI wiring stays with FIX-DEP-006.
- **Configuration exists but no process reads it yet.** `@fixora/platform-config` is merged and the environment templates name the settings each deployable requires, but no deployable calls it at start-up. Handling: the API's start-up call belongs to FIX-API-001 (sequence position 24); the worker and AI-worker start-up has no owning requirement, a gap recorded since FIX-REPO-002; the five web clients gain their call, and browser delivery of public settings, with the first client requirement that consumes a public value; the guard that stops a browser bundle importing server configuration belongs to FIX-SEC-001 (sequence position 12). No effect on current work.
- **Error taxonomy exists but nothing applies it yet.** `@fixora/platform-errors` is merged, but no request handler translates errors into responses, no logger records the normalised error and no worker classifies failures with it. Handling: the API's request handler belongs to FIX-API-001 (sequence position 24); the request and correlation identifiers and the logging of the normalised error belong to FIX-API-001 and FIX-PLAT-002 (sequence position 08); recording the error code of a failed background job belongs to FIX-EVT-003 (sequence position 23); the worker and AI-worker start-up remains unowned. The standard error body carries the code but not the category, so how browser clients obtain category meaning is open (FIX-API-002 and specification governance). No effect on current work.
- **Documentation gaps recorded, not yet repaired.** The catalog's status column is not maintained, lists no dependencies for FIX-REPO-002, FIX-REPO-004, FIX-REPO-005, FIX-PLAT-001 or FIX-PLAT-003, and names a different owner for FIX-REPO-004, FIX-REPO-005, FIX-PLAT-001 and FIX-PLAT-003 than their requirement files; the workspace specification's allowed-dependency list does not mention shared packages as a domain dependency, and names neither a platform-to-shared-package dependency, which `@fixora/platform-errors` now exercises at runtime, nor a platform package naming convention; the deployment manifest's `PUBLIC_*` naming for browser-visible settings differs from the build-time substitution Next.js performs; the specifications present the twelve error categories as code prefixes while their own example codes carry none, no category obviously covers rate limiting or client-version gating, and the standard error body carries no category; `@fixora/validation` has no owning requirement; no requirement owns the worker and AI-worker process bootstrap; the Wave 0 start guide references old file names; some architecture documents still show the pre-amendment three-client topology; the progress checker's exact-SHA rule fails on `main` immediately after any merge. Handling: documented in the appendix; none affects current work.
- **Toolchain transitions.** Node.js 26 becomes long-term-support on 2026-10-28 and TypeScript 7 awaits ecosystem support. Handling: controlled dependency updates; no architectural effect.

## 17. Development Metrics

All figures are reproduced by `node scripts/progress-metrics.mjs` against `main` unless marked as an engineering detail read from the repository.

| Metric | Value | Source |
|---|---|---|
| Catalog requirements, total | 208 | Master Requirements Catalog |
| Requirements DONE (merged) | 7 | requirement status on `main` plus reachable implementation commit |
| Requirements IN PROGRESS | 0 | nothing in implementation or awaiting merge |
| Requirements NOT STARTED | 201 | remainder |
| Requirements BLOCKED | 0 | no blocked status recorded |
| Wave 0 progress | 7 / 41 DONE, 0 IN PROGRESS, 34 NOT STARTED | Wave 0 requirement files on `main` |
| Wave 0 sequence position | 7 of 41 steps complete (positions 01 to 07); step 08 is next | Wave 0 execution sequence |
| Detailed requirement files written | 41 of 208, all Wave 0 | docs/requirements |
| Architecture Decision Records | 0 | docs/adr; FIX-REPO-005, FIX-PLAT-001 and FIX-PLAT-003 created none |
| Railway environments provisioned | 0 of 3 | FIX-DEP-001, FIX-DEP-002 not started; FIX-DEP-003 in Wave 11 |
| Deployable applications buildable | 8 of 8 | FIX-REPO-002 implementation record: each of the eight builds independently |
| Domain modules scaffolded | 13 of 13 | FIX-REPO-004 implementation record: thirteen buildable skeleton packages with manifests; their boundaries are enforced by the architecture tests of FIX-REPO-005 |
| Shared packages created (engineering detail) | 11 of 11 | FIX-REPO-003 implementation record |
| Platform capability packages (engineering detail) | 2. `@fixora/platform-config` (typed configuration): 7 stable `CONFIG_*` start-up error codes; 5 required runtime settings (4 server, 1 public) with no defaults; 52 unit and negative tests; 9 environment templates populated (repository root and the eight deployables); not yet called by any process. `@fixora/platform-errors` (application errors and the API error body): 12 closed error categories and 10 permitted error statuses; 1 built-in error definition, `INTERNAL_UNEXPECTED`; 7 stable `TAXONOMY_*` definition-time codes; 17 runtime exports; 47 unit, type-level and negative tests; 1 runtime dependency on a shared package (`@fixora/shared-types`), the first such edge in the repository; not yet applied by any request handler, logger or worker | FIX-PLAT-001 and FIX-PLAT-003 implementation records; `platform/README.md` lists the remaining capabilities as not yet created, each with its owning requirement |
| Architecture boundary gate (engineering detail) | 8 stable violation codes (6 import rules, the structural-validator bridge, the fail-closed scan); 9 repository-wide suite tests; 59 unit and fixture tests; 0 violations at the cited `main` commit; not yet run by a continuous-integration pipeline (FIX-DEP-006) | `@fixora/architecture-tests` under `tests/architecture`; `pnpm test:architecture` at the cited `main` commit |
| Automated repository checks (engineering detail) | 415 tests (220 tooling, 186 package including the 59 architecture unit and fixture tests, the 52 configuration tests and the 47 error-taxonomy tests, 9 architecture suite) across 35 workspace packages; 34 structural validator rules | `pnpm test`, `pnpm test:architecture` and `pnpm lint` at the cited `main` commit |

The catalog's own status column reads PLANNED for every entry, including the seven merged requirements, so it is not used for progress. Progress derives from the requirement files' status fields on `main` combined with git history.

## 18. Progress Change Log

Meaningful milestones, roadmap changes, blockers and founder decisions only. Dates are merge or commit dates on `main`.

| Date | Entry |
|---|---|
| 2026-09-27 | Architecture, governance, requirements catalog and Wave 0 requirements and prompts committed as the implementation baseline. Architecture-closure gate met; implementation formally started |
| 2026-09-27 | FIX-REPO-001 merged (pull request #1): monorepo, pinned toolchain, folder skeleton, structural validator |
| 2026-09-27 | FIX-REPO-003 merged (pull request #2): shared TypeScript and lint standards, test utilities, eleven shared packages. Governance gap recorded: `@fixora/validation` has no owning requirement |
| 2026-09-27 | Co-founder development plan and progress report merged (pull request #3): this report, its maintenance rule (Operating Manual section 24) and the `progress-metrics` checker are now on `main`. Governance milestone only; no numbered requirement was implemented and no requirement status changed |
| 2026-09-28 | FIX-REPO-002 merged (pull request #5): the eight deployable application workspaces as buildable skeletons, the client TypeScript and lint presets, and validator rules that hold the deployable footprint at exactly eight. Wave 0 stands at 3 / 41. This report reconciled to the resulting `main` evidence, commit `e94903f`, per Operating Manual section 24; gaps recorded by FIX-REPO-002 remain open in Appendix C |
| 2026-09-28 | Co-founder progress website generator merged (pull request #7): `scripts/progress-site` renders this report into a private, read-only website behind Cloudflare Access, and Operating Manual section 24 gains a "Published view" subsection. Governance tooling only; no numbered requirement was implemented and no requirement status changed |
| 2026-09-28 | FIX-REPO-004 merged (pull request #8): the thirteen domain package skeletons with manifests transcribed from the domain specifications, eleven validator rules that hold the domain set, boundaries and manifests, and a dependency-free manifest reader. The implementation commit carried the requirement status IN_PROGRESS; the status was closed to DONE on `main` through pull request #9 the same day, and FIX-REPO-004 counts as DONE from that merge. Wave 0 stands at 4 / 41. This report reconciled to the resulting `main` evidence, commit `aeb8611`, per Operating Manual section 24; findings recorded by FIX-REPO-004 remain open in Appendix C |
| 2026-09-28 | FIX-REPO-005 merged (pull request #11): the architecture dependency tests. `pnpm test:architecture` becomes an executable gate backed by the test-only package `@fixora/architecture-tests`, which scans every source file and fails with one of eight stable violation codes on a forbidden import, a circular domain dependency, an unanalysable file or a structural-validator finding; proven by fixture tests and a removed live probe. The implementation commit carried the DONE record, so no closure pull request was needed. No Architecture Decision Record was created and inter-domain wiring stays unresolved; CI wiring stays with FIX-DEP-006. Wave 0 stands at 5 / 41 and the repository-structure group (positions 01 to 05) is complete. This report reconciled to the resulting `main` evidence, commit `446eaf7`, per Operating Manual section 24; findings recorded by FIX-REPO-004 remain open in Appendix C, and FIX-REPO-005 adds one specification ambiguity there |
| 2026-09-29 | FIX-PLAT-001 merged (pull request #13): typed configuration and environment validation. The first platform capability package, `@fixora/platform-config`, gives every deployable typed, fail-fast configuration with server and public settings structurally separated, seven stable `CONFIG_*` start-up error codes, redacted secret values with an explicit reveal, value-free start-up summaries, and five required runtime settings named in the nine environment templates. The implementation commit carried the DONE record, so no closure pull request was needed. No process calls it yet, no Railway or Cloudflare configuration was added, and no Architecture Decision Record was created. Wave 0 stands at 6 / 41 and the platform-capability group (positions 06 onward) has begun. This report reconciled to the resulting `main` evidence, commit `4a93cea`, per Operating Manual section 24; findings recorded by FIX-REPO-004 and FIX-REPO-005 remain open in Appendix C, and FIX-PLAT-001 adds two specification findings there and extends the catalog rows |
| 2026-09-29 | FIX-PLAT-003 merged (pull request #15): stable error taxonomy and error middleware. The second platform capability package, `@fixora/platform-errors`, gives every deployable one stable, machine-readable error vocabulary: validated, frozen error definitions with a fixed code, an explicit category from a closed set of twelve, a status from a closed set of ten, retryability and a fixed public message; one error class; catalogs that reject two definitions for one code; a framework-neutral translation of any thrown value into a status and the standard error body of the API & Contract Specification, with the request and correlation identifiers supplied by the caller; and one built-in `INTERNAL_UNEXPECTED` fallback that exposes nothing about an unknown failure. The implementation commit carried the DONE record, so no closure pull request was needed. No HTTP framework was selected and nothing is wired (FIX-API-001), no Architecture Decision Record was created and no architecture-test exception was added, although the package is the first to exercise a runtime platform-to-shared-package dependency. Wave 0 stands at 7 / 41. This report reconciled to the resulting `main` evidence, commit `fdf81db`, per Operating Manual section 24; findings recorded by FIX-REPO-004, FIX-REPO-005 and FIX-PLAT-001 remain open in Appendix C, and FIX-PLAT-003 adds three specification findings there and extends the catalog, dependency and bootstrap rows |

---

## Appendix A. Glossary and Vocabulary Map

| Term | Meaning for founders |
|---|---|
| Requirement (FIX-…) | The smallest unit of planned work, with a permanent ID, acceptance criteria and a definition of done |
| Wave | An engineering grouping of requirements (0 to 11) in build order. Not the same as the business plan's Phases 0 to 11, which describe product milestones; for example business Phase 1 "platform foundation" corresponds to engineering Wave 0 |
| Day 1 to Day 4 | Architecture maturity stages (controlled launch, dense local marketplace, multi-market platform, intelligent home operating platform), not calendar days |
| Day 100 / 200 / 300 | Business pilot gates from the business plan, measured after launch |
| Merged / on main | The work has been reviewed and accepted into the main line of the repository; the only state this report counts as DONE |
| ADR | Architecture Decision Record: the formal document required before any material architecture change |
| Modular monolith | One deployed backend containing separate, boundary-enforced business domains |
| PWA | Progressive web app: a website that can be installed like an app and keeps working with poor connectivity |
| Transactional outbox | A pattern guaranteeing a saved business record and the message announcing it succeed or fail together |
| Idempotency | Repeating the same action, for example after a network retry, has no additional effect |

## Appendix B. Status Rules and Report Maintenance

- **DONE** requires two pieces of evidence on `main`: the requirement file's status reads DONE, and an implementation commit for that requirement is reachable in `main`'s history. Merge-commit messages are never relied on.
- **Lifecycle:** NOT STARTED → IN PROGRESS → IMPLEMENTED / AWAITING MERGE → DONE after merge. The last two collapse to IN PROGRESS and DONE on the executive dashboard.
- A feature branch may update this report to describe its own requirement as IN PROGRESS or IMPLEMENTED / AWAITING MERGE. It may never mark itself DONE.
- Immediately after a requirement's pull request is merged and before the next requirement begins, the report on `main` is reconciled: the merged requirement becomes DONE, Last Completed and Next are updated, counts and the change log are updated, and the "as of" commit is recorded. The check `node scripts/progress-metrics.mjs --check` fails when the report disagrees with the evidence.
- This report never changes an authoritative document to make itself agree. Discrepancies are surfaced in section 16 and the appendix below.
- A private, read-only website is rendered from this report by `scripts/progress-site` (Operating Manual section 24, "Published view"). It is derived presentation only: the Markdown on `main` remains the single source of truth, and publishing changes no status or count.

## Appendix C. Known Documentation Gaps (recorded, not repaired here)

| Gap | Effect | Owner of the fix |
|---|---|---|
| Master Requirements Catalog status column reads PLANNED for all 208 entries, including seven merged requirements | Catalog cannot be used for progress; this report derives status from requirement files and git | Requirements governance; decide whether the column is maintained |
| `@fixora/validation` has no owning requirement in the catalog or Wave 0 sequence | Skeleton exists; substantive implementation deferred. `@fixora/platform-config` (FIX-PLAT-001) validates configuration only and `@fixora/platform-errors` (FIX-PLAT-003) validates error definitions only; neither fills this gap | Requirements process |
| `docs/execution/wave-0/START_HERE.md` references file names that do not exist under those names | Minor onboarding confusion | Documentation maintenance |
| Some architecture documents still describe three web clients; the 2026-09-27 amendment sets five deployables | Readers must apply the amendment | Architecture documentation |
| Master Requirements Catalog lists no dependencies for FIX-REPO-002, FIX-REPO-004, FIX-REPO-005, FIX-PLAT-001 or FIX-PLAT-003 while their requirement files and the Wave 0 sequence name FIX-REPO-001 and FIX-REPO-003 for the first two, FIX-REPO-004 for the third and FIX-REPO-003 for the fourth and the fifth | Catalog metadata only; sequencing follows the requirement file | Requirements governance |
| Master Requirements Catalog lists owner `platform` for FIX-REPO-004 and FIX-REPO-005 while their requirement files state `repository`, and owner `platform` for FIX-PLAT-001 and FIX-PLAT-003 while their requirement files state `platform/config` and `platform/errors` | Catalog metadata only; no effect on sequencing or on code ownership | Requirements governance |
| Three pairs of domain specifications name each other as synchronous dependencies (Service Execution and Marketplace Fulfillment, Service Execution and Commerce, Customer & Identity and Trust & Risk), while Constitution section 30 and Initial Deployment Specification section 7 prohibit circular domain dependencies | No package-level dependency between domains exists; how public-interface calls between domain modules are wired is undecided. Ports resolved by a composition root in the API is a candidate, not an approved decision. Recorded by FIX-REPO-004, not resolved; FIX-REPO-005 did not decide it and created no ADR. Its tests permit an import of another domain's public entry points and reject cycles, while the validator's package-level ban stays | An Architecture Decision Record through the owning work, if resolving the wiring model meets the Constitution's ADR criteria |
| The Marketplace Fulfillment specification consumes the event `SERVICE_REQUEST_CANCELLED`, which no specification publishes and the canonical event registry does not contain | Not transcribed into the fulfilment manifest; no publisher invented; no registry change. Recorded by FIX-REPO-004, not resolved | Specification and event-registry governance |
| Repository & Workspace Specification section 6 lists `domain -> platform abstractions` among the allowed dependencies but not `domain -> packages`, while the FIX-REPO-003 package documentation treats the shared packages as consumable by domains | The architecture tests allow a domain to import shared `packages/*` entry points, following the package documentation; nothing else was inferred and no specification was changed. Recorded by FIX-REPO-005 as a specification ambiguity, not resolved | Specification governance |
| Repository & Workspace Specification section 6 names neither `platform -> packages` as an allowed dependency nor a naming convention for platform packages | `@fixora/platform-config` has no runtime dependency on the shared packages; `@fixora/platform-errors` depends at runtime on `@fixora/shared-types` for its JSON type rather than duplicating it, the first runtime `platform -> packages` edge in the repository, which the architecture tests permit without any exception or allowlist change; `platform/README.md` records `@fixora/platform-<dir>` as the convention set by the first platform package. Recorded by FIX-PLAT-001 and FIX-PLAT-003, not resolved | Specification governance |
| The Railway + Cloudflare Deployment Manifest section 9 names browser-visible settings `PUBLIC_*`, while Next.js substitutes only `NEXT_PUBLIC_*` variables into browser code at build time | `PUBLIC_*` is the canonical convention: public settings are runtime configuration read by the server process, and the templates and package documentation state that build-time substitution must not be relied on. No browser delivery of public settings exists yet, and no automated rule yet prevents a web client from importing the server entry point. Recorded by FIX-PLAT-001, not resolved | FIX-SEC-001 for the browser-bundle guardrails; the first client requirement that consumes a public value for delivery |
| The API & Contract Specification section 6, the Initial Deployment Specification section 50 and the Client & Experience Architecture Standard section 8 present the twelve error categories as code prefixes (`AUTH_*` to `INTERNAL_*`), while the authoritative example codes (`SCOPE_VERSION_CONFLICT`, `CONSENT_REQUIRED`, `TECHNICIAN_NOT_ELIGIBLE`, `CLIENT_VERSION_UNSUPPORTED`) carry no such prefix | Every error definition carries an explicit category that is never inferred from the spelling of the code, so both forms stay representable; which form new codes take is not decided. Recorded by FIX-PLAT-003 as finding R1, not resolved | Specification governance |
| No error category obviously covers rate limiting (status 429 in API & Contract Specification section 7) or client-version gating | The closed set of twelve categories was implemented as specified and no category was invented. Recorded by FIX-PLAT-003 as finding R2, not resolved | Specification governance; FIX-SEC-002 for the rate-limit baseline |
| The standard error body of API & Contract Specification section 6 carries the error code but not its category, so a browser client that needs category semantics needs the definitions themselves | The error body was reproduced exactly as specified and no field was added; how category meaning reaches clients, for example through the generated API client package, is not decided. Recorded by FIX-PLAT-003 as finding R9, not resolved | Specification governance; FIX-API-002 |
| The workspace validator reads the canonical event registry from `docs/05-platform/canonical-event-registry.yaml` until FIX-EVT-001 creates the contracts registry | Transitional input location, repointed when the contracts registry exists | FIX-EVT-001 |
| No Wave 0 requirement explicitly owns the worker and AI-worker process bootstrap (start script, queue consumer loop, shutdown); FIX-EVT-003, FIX-DATA-005 and FIX-OBS-001 each add a piece | The two worker skeletons have no start script until an owner is assigned; their environment templates (FIX-PLAT-001) name the configuration start-up call as unowned rather than assigning it; FIX-PLAT-003 left the gap unchanged and unowned | Requirements process |
| `node scripts/progress-metrics.mjs --check` compares the report's `main` SHA with the current tip of `main`, so the copy on `main` is stale immediately after any merge, including a reconciliation merge itself (pull request #4 left `main` at `c4c74b7` while the merged report cited `758c5e8`; pull request #5 left it at `e94903f` while the merged report cited `c4c74b7`; pull requests #6 to #9 left it at `aeb8611` while the merged report cited `e94903f`; pull requests #10 and #11 left it at `446eaf7` while the merged report cited `aeb8611`; pull requests #12 and #13 left it at `4a93cea` while the merged report cited `446eaf7`; pull requests #14 and #15 left it at `fdf81db` while the merged report cited `4a93cea`) | The check fails on `main` between a merge and the next reconciliation. A reconciliation cites the `main` commit whose evidence it reconciled, and no pull request is raised solely to replace that SHA with the reconciliation merge's own SHA, which would loop forever. Recorded by FIX-REPO-002, not repaired | Reporting governance, Operating Manual section 24 |
