# FIXORA
# Master Requirements Catalog

**Status:** Baseline catalog before detailed Wave 0 requirement generation  
**Total catalog items:** 272  
**Permanent ID rule:** Published IDs are never reused.

# 1. Purpose

This catalog is the implementation index connecting architecture to buildable requirements. Catalog rows are intentionally concise. Before implementation, each item receives a detailed requirement file using the standard Requirement Contract.

# 2. Waves

| Wave | Scope |
|---:|---|
| 0 | Platform Foundation |
| 1 | Identity + Property + Policy |
| 2 | Diagnosis |
| 3 | Supply / Technician Onboarding |
| 4 | Booking / Matching / Dispatch |
| 5 | Service Execution / Scope Change |
| 6 | Commerce |
| 7 | Completion / Digital Twin Learning / Engagement |
| 8 | Operations Hardening |
| 9 | Growth + Intelligence |
| 10 | Ecosystem |
| 11 | Production Hardening / Controlled Paid Pilot |
| 12 | Low-Typing Input (label reading and voice) |

# 3. Requirement Catalog

| ID | Title | Category | Wave | Owner | Client(s) | Dependencies | Priority |
|---|---|---|---:|---|---|---|---|
| `FIX-REPO-001` | Initialize pnpm/Turborepo monorepo | Repository | 0 | platform | - | - | P0 |
| `FIX-REPO-002` | Create eight deployable app workspaces | Repository | 0 | platform | - | - | P0 |
| `FIX-REPO-003` | Create shared packages and TypeScript configuration | Repository | 0 | platform | - | - | P0 |
| `FIX-REPO-004` | Implement domain package skeletons and manifests | Repository | 0 | platform | - | - | P0 |
| `FIX-REPO-005` | Implement architecture dependency tests | Repository | 0 | platform | - | - | P0 |
| `FIX-PLAT-001` | Typed configuration and environment validation | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-002` | Structured logging and correlation context | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-003` | Stable error taxonomy and error middleware | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-004` | Authentication provider abstraction and auth context | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-005` | Authorization/permission framework | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-006` | Policy engine foundation | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-007` | Feature flag foundation | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-008` | Provider adapter conventions | Platform | 0 | platform | - | - | P0 |
| `FIX-PLAT-010` | Feature flag store and governed write path (W9-C4) | Platform | 9 | platform | - | FIX-PLAT-007, FIX-DATA-002, FIX-DATA-003, FIX-SEC-003, FIX-ID-005, FIX-API-003, FIX-API-004 | P1 |
| `FIX-PLAT-009` | Staff reads of platform records: audit events and job failures (W8-C4) | Platform | 8 | platform | - | FIX-SEC-003, FIX-EVT-003, FIX-ID-005 | P1 |
| `FIX-PLAT-011` | Worker: non-production fixture composition for the FIX-VS-011 Staging run | Platform | 9 | platform | - | FIX-GROW-004, FIX-GROW-005, FIX-ENG-007, FIX-EVT-003B, FIX-DEP-007 | P0 |
| `FIX-DATA-001` | Provision PostgreSQL and logical schemas | Data | 0 | platform | - | - | P0 |
| `FIX-DATA-002` | Migration framework and validation | Data | 0 | platform | - | - | P0 |
| `FIX-DATA-003` | Repository transaction foundation | Data | 0 | platform | - | - | P0 |
| `FIX-DATA-004` | R2 private object metadata and signed access | Data | 0 | platform | - | - | P0 |
| `FIX-DATA-005` | Redis namespace/cache/lock foundation | Data | 0 | platform | - | - | P0 |
| `FIX-DATA-006` | Backup/restore runbook and restore drill framework | Data | 0 | platform | - | - | P0 |
| `FIX-DATA-007` | Retention registry and scheduled expiry job | Data | 1 | platform | - | FIX-DATA-002,FIX-DATA-003,FIX-API-003,FIX-EVT-003,FIX-ID-001 | P0 |
| `FIX-EVT-001` | Canonical event registry and schema validation | Events | 0 | platform | - | - | P0 |
| `FIX-EVT-002` | Transactional outbox | Events | 0 | platform | - | - | P0 |
| `FIX-EVT-003` | Outbox dispatcher and retry visibility | Events | 0 | platform | - | - | P0 |
| `FIX-EVT-003B` | Events: redispatch of a job lost from Redis after publication | Events | 2 | platform | - | FIX-EVT-003,FIX-ID-004 | P0 |
| `FIX-EVT-004` | Consumer idempotency/dedupe foundation | Events | 0 | platform | - | - | P0 |
| `FIX-API-001` | API server and /api/v1 routing foundation | API | 0 | platform | - | - | P0 |
| `FIX-API-002` | OpenAPI contract pipeline | API | 0 | platform | - | - | P0 |
| `FIX-API-003` | Idempotency middleware/store | API | 0 | platform | - | - | P0 |
| `FIX-API-004` | Optimistic concurrency/version conflict standard | API | 0 | platform | - | - | P0 |
| `FIX-API-005` | Inbound webhook verification/dedupe framework | API | 0 | platform | - | - | P0 |
| `FIX-API-006` | SSE foundation for selected status streams | API | 0 | platform | - | - | P0 |
| `FIX-OBS-001` | Health/live/readiness endpoints | Observability | 0 | platform | - | - | P0 |
| `FIX-OBS-002` | Metrics/error tracking/tracing abstraction | Observability | 0 | platform | - | - | P0 |
| `FIX-OBS-003` | Business workflow health metrics foundation | Observability | 0 | platform | - | - | P0 |
| `FIX-SEC-001` | Secret management and browser-bundle guardrails | Security | 0 | platform | - | - | P0 |
| `FIX-SEC-002` | WAF/rate-limit/Turnstile baseline | Security | 0 | platform | - | - | P0 |
| `FIX-SEC-003` | Audit event foundation | Security | 0 | platform | - | - | P0 |
| `FIX-SEC-004` | Staff sign-in hardening: multi-factor, session age and backend-for-frontend | Security | 2 | platform | Operations | FIX-HO-001,FIX-ID-005,FIX-SEC-002,FIX-OPSW-001,FIX-OPSW-005 | P0 |
| `FIX-SEC-005` | Staff session backend-for-frontend and edge access for both staff applications (W8-C3) | Security | 8 | platform | Operations/Management | FIX-SEC-004, FIX-OPSW-001, FIX-OPSW-005 | P0 |
| `FIX-DEP-001` | Create Railway Development project and ten resources | Deployment | 0 | platform | - | - | P0 |
| `FIX-DEP-002` | Create Railway Staging project and ten resources | Deployment | 0 | platform | - | - | P0 |
| `FIX-DEP-003` | Create Railway Production project and ten resources | Deployment | 11 | platform | - | FIX-DEP-001, FIX-DEP-002, FIX-DEP-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-001, FIX-SEC-002, FIX-DATA-006 | P0 |
| `FIX-DEP-004` | Configure Cloudflare DNS/TLS/WAF routing | Deployment | 0 | platform | - | - | P0 |
| `FIX-DEP-005` | Configure environment-isolated private R2 | Deployment | 0 | platform | - | - | P0 |
| `FIX-DEP-006` | CI pipeline and protected main branch | Deployment | 0 | platform | - | - | P0 |
| `FIX-DEP-007` | CD staging promotion and smoke checks | Deployment | 0 | platform | - | - | P0 |
| `FIX-DEP-008` | Production promotion/rollback process | Deployment | 11 | platform | - | FIX-DEP-007, FIX-DATA-002, FIX-OBS-001 | P0 |
| `FIX-ID-001` | Customer & Identity: schema, aggregate and repository foundation | Domain | 1 | customer-identity | - | - | P0 |
| `FIX-ID-002` | Customer & Identity: command/query application layer | Domain | 1 | customer-identity | - | FIX-ID-001 | P0 |
| `FIX-ID-003` | Customer & Identity: state-machine and invariant enforcement | Domain | 1 | customer-identity | - | FIX-ID-001 | P0 |
| `FIX-ID-004` | Customer & Identity: canonical events and consumers | Domain | 1 | customer-identity | - | FIX-ID-002,FIX-EVT-002 | P0 |
| `FIX-ID-005` | Customer & Identity: authorization, policy, audit and failure tests | Domain | 1 | customer-identity | - | FIX-ID-002 | P0 |
| `FIX-ID-006` | Customer & Identity: homeowner privacy controls and data export | Domain | 2 | customer-identity | Homeowner | FIX-ID-004,FIX-ID-005,FIX-HOME-005,FIX-HO-001,FIX-DIAG-004,FIX-DIAG-008,FIX-DATA-007,FIX-RISK-002 | P0 |
| `FIX-ID-007` | Customer & Identity: organization membership, partner roles and invitations (W3-C1) | Domain | 3 | customer-identity | - | FIX-ID-002,FIX-ID-003,FIX-ID-004,FIX-ID-005,FIX-SUP-001 | P0 |
| `FIX-ID-008` | Customer & Identity: contact addresses for delivery | Domain | 7 | customer-identity | - | FIX-ID-002, FIX-ID-004, FIX-ID-005, FIX-ID-006 | P1 |
| `FIX-ID-009` | Customer & Identity: staff administration reads and the Wave 8 staff roles (W8-C5) | Domain | 8 | customer-identity | - | FIX-ID-002, FIX-ID-005, FIX-SEC-004 | P0 |
| `FIX-HOME-001` | Home Intelligence: schema, aggregate and repository foundation | Domain | 1 | home-intelligence | - | - | P0 |
| `FIX-HOME-002` | Home Intelligence: command/query application layer | Domain | 1 | home-intelligence | - | FIX-HOME-001 | P0 |
| `FIX-HOME-003` | Home Intelligence: state-machine and invariant enforcement | Domain | 1 | home-intelligence | - | FIX-HOME-001 | P0 |
| `FIX-HOME-004` | Home Intelligence: canonical events and consumers | Domain | 1 | home-intelligence | - | FIX-HOME-002,FIX-EVT-002 | P0 |
| `FIX-HOME-005` | Home Intelligence: authorization, policy, audit and failure tests | Domain | 1 | home-intelligence | - | FIX-HOME-002 | P0 |
| `FIX-HOME-006` | Home Intelligence: geography, market model and out-of-area waitlist | Domain | 1 | home-intelligence | - | FIX-HOME-001,FIX-HOME-002,FIX-ID-002 | P0 |
| `FIX-HOME-007` | Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B) | Domain | 2 | home-intelligence | - | FIX-HOME-005,FIX-ID-004,FIX-RISK-002 | P0 |
| `FIX-HOME-008` | Home Intelligence: completed-work learning consumers, service history and installed-part projections | Domain | 7 | home-intelligence | - | FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005, FIX-EVT-004, FIX-SVC-004 | P0 |
| `FIX-HOME-009` | Home Intelligence: warranty and maintenance records | Domain | 7 | home-intelligence | - | FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005 | P1 |
| `FIX-DIAG-001` | Diagnosis & AI: schema, aggregate and repository foundation | Domain | 2 | diagnosis-ai | - | FIX-SEC-003,FIX-DATA-002,FIX-DATA-003,FIX-DATA-004,FIX-ID-001 | P0 |
| `FIX-DIAG-002` | Diagnosis & AI: command/query application layer | Domain | 2 | diagnosis-ai | - | FIX-DIAG-001,FIX-DIAG-003,FIX-ID-002,FIX-HOME-002,FIX-RISK-002,FIX-API-003,FIX-API-004,FIX-DATA-004 | P0 |
| `FIX-DIAG-003` | Diagnosis & AI: state-machine and invariant enforcement | Domain | 2 | diagnosis-ai | - | FIX-DIAG-001 | P0 |
| `FIX-DIAG-004` | Diagnosis & AI: canonical events and consumers | Domain | 2 | diagnosis-ai | - | FIX-DIAG-002,FIX-ID-004,FIX-HOME-004,FIX-EVT-001,FIX-EVT-002,FIX-EVT-004,FIX-RISK-002 | P0 |
| `FIX-DIAG-005` | Diagnosis & AI: authorization, policy, audit and failure tests | Domain | 2 | diagnosis-ai | - | FIX-DIAG-002,FIX-DIAG-004,FIX-ID-005,FIX-RISK-002,FIX-RISK-006 | P0 |
| `FIX-DIAG-006` | Diagnosis & AI: media processing jobs | Domain | 2 | diagnosis-ai | - | FIX-DIAG-002,FIX-DIAG-004,FIX-ID-004,FIX-EVT-004,FIX-DATA-004,FIX-DEP-005,FIX-PLAT-008 | P0 |
| `FIX-DIAG-007` | Diagnosis & AI: AI provider adapters and orchestrator | Domain | 2 | diagnosis-ai | - | FIX-DIAG-006,FIX-DIAG-004,FIX-PLAT-008,FIX-RISK-002 | P0 |
| `FIX-DIAG-008` | Diagnosis & AI: raw-media retention and deletion | Domain | 2 | diagnosis-ai | - | FIX-DIAG-004,FIX-DIAG-006,FIX-ID-004,FIX-DATA-007,FIX-DATA-004,FIX-RISK-002 | P0 |
| `FIX-DIAG-009` | Diagnosis & AI: case processing on Staging without an AI provider | Domain | 4 | diagnosis-ai | - | FIX-DIAG-006, FIX-DIAG-007, FIX-VS-002, FIX-EVT-003, FIX-DATA-004, FIX-DEP-007 | P0 |
| `FIX-DIAG-010` | Diagnosis & AI: the reviewer names the bookable trade on a published result | Domain | 4 | diagnosis-ai | - | FIX-DIAG-005, FIX-DIAG-007, FIX-SUP-006 | P0 |
| `FIX-DIAG-011` | Diagnosis & AI: version registration and AI rollout record (W9-C5) | Domain | 9 | diagnosis-ai | - | FIX-DIAG-002, FIX-DIAG-005, FIX-DIAG-007, FIX-ID-005, FIX-SEC-003 | P1 |
| `FIX-DIAG-012` | Diagnosis & AI: AI provider cost record and its staff read | Domain | 9 | diagnosis-ai | - | FIX-DIAG-002, FIX-DIAG-005, FIX-DIAG-007, FIX-DIAG-011, FIX-ID-005, FIX-SEC-003 | P1 |
| `FIX-SUP-001` | Marketplace Supply: schema, aggregate and repository foundation | Domain | 3 | marketplace-supply | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0012 | P0 |
| `FIX-SUP-002` | Marketplace Supply: command/query application layer | Domain | 3 | marketplace-supply | - | FIX-SUP-001, FIX-SUP-003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-HOME-006, FIX-API-003, FIX-API-004, ADR-0011, ADR-0012 | P0 |
| `FIX-SUP-003` | Marketplace Supply: state-machine and invariant enforcement | Domain | 3 | marketplace-supply | - | FIX-SUP-001 | P0 |
| `FIX-SUP-004` | Marketplace Supply: canonical events and consumers | Domain | 3 | marketplace-supply | - | FIX-SUP-002, FIX-ID-004, FIX-RISK-004, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004 | P0 |
| `FIX-SUP-005` | Marketplace Supply: authorization, policy, audit and failure tests | Domain | 3 | marketplace-supply | - | FIX-SUP-002, FIX-SUP-004, FIX-ID-005, FIX-RISK-010, FIX-RISK-013 | P0 |
| `FIX-SUP-006` | Marketplace Supply: operability for dispatch (trades and skills, staff skill change, the technician's own availability) | Domain | 4 | marketplace-supply | - | FIX-SUP-002, FIX-SUP-004, FIX-SUP-005, FIX-ID-005, FIX-TECH-004 | P0 |
| `FIX-SUP-007` | Marketplace Supply: reviewer reads and trade and skill retirement (W8-C6) | Domain | 8 | marketplace-supply | - | FIX-SUP-002, FIX-SUP-004, FIX-SUP-006, FIX-DIAG-010 | P0 |
| `FIX-FUL-001` | Marketplace Fulfillment: schema, aggregate and repository foundation | Domain | 4 | marketplace-fulfillment | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012, FIX-SUP-001, FIX-SUP-002, FIX-SUP-003, FIX-SUP-004, FIX-SUP-005 | P0 |
| `FIX-FUL-002` | Marketplace Fulfillment: command/query application layer | Domain | 4 | marketplace-fulfillment | - | FIX-FUL-001, FIX-FUL-003, FIX-SUP-005, FIX-RISK-002, FIX-RISK-010, FIX-HOME-006, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012 | P0 |
| `FIX-FUL-003` | Marketplace Fulfillment: state-machine and invariant enforcement | Domain | 4 | marketplace-fulfillment | - | FIX-FUL-001 | P0 |
| `FIX-FUL-004` | Marketplace Fulfillment: canonical events and consumers | Domain | 4 | marketplace-fulfillment | - | FIX-FUL-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-DIAG-004, FIX-SUP-004, FIX-RISK-004 | P0 |
| `FIX-FUL-005` | Marketplace Fulfillment: authorization, policy, audit and failure tests | Domain | 4 | marketplace-fulfillment | - | FIX-FUL-002, FIX-FUL-004, FIX-SUP-005, FIX-RISK-010, FIX-ID-005 | P0 |
| `FIX-FUL-006` | Marketplace Fulfillment: booking from a published result (the booking offer) | Domain | 4 | marketplace-fulfillment | Homeowner | FIX-FUL-002, FIX-FUL-005, FIX-HO-008, FIX-HOME-006, FIX-DIAG-010, FIX-SUP-006 | P0 |
| `FIX-FUL-007` | Marketplace Fulfillment: the visit read model (allowed actions, the request's appointment, the technician's jobs) | Domain | 4 | marketplace-fulfillment | Homeowner | FIX-FUL-002, FIX-FUL-003, FIX-FUL-005, FIX-HO-009, FIX-HO-010, FIX-TECH-004, FIX-TECH-005 | P0 |
| `FIX-FUL-008` | Marketplace Fulfillment: the suspended-assignee rule and the staff takeover (GAP-1, GAP-2) | Domain | 4 | marketplace-fulfillment | - | FIX-FUL-005, FIX-FUL-007, FIX-TECH-006 | P0 |
| `FIX-FUL-009` | Marketplace Fulfillment: automatic matching in the worker | Domain | 4 | marketplace-fulfillment | - | FIX-FUL-004, FIX-FUL-005, FIX-SUP-006 | P0 |
| `FIX-SVC-001` | Service Execution: schema, aggregate and repository foundation | Domain | 5 | service-execution | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 | P0 |
| `FIX-SVC-002` | Service Execution: command/query application layer | Domain | 5 | service-execution | - | FIX-SVC-001, FIX-SVC-003, FIX-FUL-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014 | P0 |
| `FIX-SVC-003` | Service Execution: state-machine and invariant enforcement | Domain | 5 | service-execution | - | FIX-SVC-001 | P0 |
| `FIX-SVC-004` | Service Execution: canonical events and consumers | Domain | 5 | service-execution | - | FIX-SVC-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-FUL-004 | P0 |
| `FIX-SVC-005` | Service Execution: authorization, policy, audit and failure tests | Domain | 5 | service-execution | - | FIX-SVC-002, FIX-SVC-004, FIX-ID-005, FIX-RISK-002 | P0 |
| `FIX-SVC-006` | Service Execution: price on the technician-confirmed scope version (W6-C4) | Domain | 6 | service-execution | - | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | P0 |
| `FIX-SVC-007` | Service Execution: staff reads of needs-person records and of refused completions (W8-C8) | Domain | 8 | service-execution | - | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-FUL-008 | P1 |
| `FIX-SVC-008` | Service Execution: equipment identifiers on an installed part, and the technician-confirmed equipment facts they teach the Digital Twin | Domain | 7 | service-execution | Technician | FIX-HOME-008, FIX-TECH-011, FIX-SVC-004, FIX-SVC-002, FIX-TECH-006 | P0 |
| `FIX-COM-001` | Commerce: schema, aggregate and repository foundation | Domain | 6 | commerce | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 | P0 |
| `FIX-COM-002` | Commerce: command/query application layer | Domain | 6 | commerce | - | FIX-COM-001, FIX-COM-003, FIX-COM-006, FIX-SVC-006, FIX-SVC-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014 | P0 |
| `FIX-COM-003` | Commerce: state-machine and invariant enforcement | Domain | 6 | commerce | - | FIX-COM-001 | P0 |
| `FIX-COM-004` | Commerce: canonical events and consumers | Domain | 6 | commerce | - | FIX-COM-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-API-005, FIX-SVC-004, FIX-RISK-009, FIX-RISK-010 | P0 |
| `FIX-COM-005` | Commerce: authorization, policy, audit and failure tests | Domain | 6 | commerce | - | FIX-COM-002, FIX-COM-004, FIX-ID-005, FIX-RISK-002 | P0 |
| `FIX-COM-006` | Payments: provider port, scripted fake and webhook ingress (W6-C3) | Platform | 6 | platform | - | FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007 | P0 |
| `FIX-RISK-001` | Trust & Risk: schema, aggregate and repository foundation | Domain | 1 | trust-risk | - | - | P0 |
| `FIX-RISK-002` | Trust & Risk: command/query application layer | Domain | 1 | trust-risk | - | FIX-RISK-001 | P0 |
| `FIX-RISK-003` | Trust & Risk: state-machine and invariant enforcement | Domain | 1 | trust-risk | - | FIX-RISK-001 | P0 |
| `FIX-RISK-004` | Trust & Risk: canonical events and consumers | Domain | 1 | trust-risk | - | FIX-RISK-002,FIX-EVT-002 | P0 |
| `FIX-RISK-005` | Trust & Risk: authorization, policy, audit and failure tests | Domain | 1 | trust-risk | - | FIX-RISK-002 | P0 |
| `FIX-RISK-006` | Trust & Risk: risk findings | Domain | 2 | trust-risk | - | FIX-RISK-002,FIX-RISK-004,FIX-DIAG-004 | P1 |
| `FIX-RISK-007` | Trust & Risk: incidents | Domain | 5 | trust-risk | - | FIX-RISK-002, FIX-RISK-004, FIX-SVC-004 | P1 |
| `FIX-RISK-008` | Trust & Risk: complaints | Domain | 6 | trust-risk | - | FIX-RISK-002, FIX-RISK-004, FIX-SVC-004 | P1 |
| `FIX-RISK-009` | Trust & Risk: claims | Domain | 6 | trust-risk | - | FIX-RISK-002, FIX-RISK-004, FIX-RISK-007, FIX-SVC-004 | P0 |
| `FIX-RISK-010` | Trust & Risk: eligibility blocks | Domain | 3 | trust-risk | - | FIX-RISK-002, FIX-RISK-004, FIX-SUP-004 | P0 |
| `FIX-RISK-011` | Trust & Risk: fraud signals | Domain | 6 | trust-risk | - | FIX-RISK-002, FIX-RISK-004, FIX-COM-004 | P1 |
| `FIX-RISK-012` | Trust & Risk: manual overrides | Domain | 3 | trust-risk | - | FIX-RISK-010, FIX-RISK-013, ADR-0014 | P1 |
| `FIX-RISK-013` | Trust & Risk: compliance decisions | Domain | 3 | trust-risk | - | FIX-RISK-002, FIX-RISK-010, FIX-SUP-004 | P0 |
| `FIX-RISK-014` | Trust & Risk: staff routes for eligibility blocks, override history, policy version lists and the policy preview (W8-C7) | Domain | 8 | trust-risk | - | FIX-RISK-005, FIX-RISK-010, FIX-RISK-012, FIX-ID-005 | P0 |
| `FIX-ENG-001` | Engagement: schema, aggregate and repository foundation | Domain | 7 | engagement | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 | P0 |
| `FIX-ENG-002` | Engagement: command/query application layer | Domain | 7 | engagement | - | FIX-ENG-001, FIX-ENG-003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012 | P0 |
| `FIX-ENG-003` | Engagement: state-machine and invariant enforcement | Domain | 7 | engagement | - | FIX-ENG-001 | P0 |
| `FIX-ENG-004` | Engagement: canonical events and consumers | Domain | 7 | engagement | - | FIX-ENG-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-ID-006, FIX-DIAG-004, FIX-FUL-004, FIX-SVC-004 | P0 |
| `FIX-ENG-005` | Engagement: authorization, policy, audit and failure tests | Domain | 7 | engagement | - | FIX-ENG-002, FIX-ENG-004, FIX-ID-005, FIX-RISK-002 | P0 |
| `FIX-ENG-006` | Engagement: delivery channels, provider adapters and delivery webhooks | Domain | 7 | engagement | - | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-PLAT-008, FIX-API-005, FIX-SEC-001, FIX-ID-008 | P1 |
| `FIX-ENG-007` | Engagement: promotional delivery from Growth (W9-C6) | Domain | 9 | engagement | - | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ENG-006, FIX-ID-002, FIX-ID-008, FIX-HO-017, FIX-GROW-004 | P0 |
| `FIX-ENG-008` | Engagement: referrals (W9-C7) | Domain | 9 | engagement | - | FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ID-005, FIX-GROW-004 | P1 |
| `FIX-GROW-001` | Growth & Demand Orchestration: schema, aggregate and repository foundation | Domain | 9 | growth | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001 | P0 |
| `FIX-GROW-002` | Growth & Demand Orchestration: command/query application layer | Domain | 9 | growth | - | FIX-GROW-001, FIX-GROW-003, FIX-ID-002, FIX-ID-005, FIX-HOME-002, FIX-HOME-006, FIX-RISK-002, FIX-PLAT-006, FIX-API-003, FIX-API-004, FIX-PLAT-008 | P0 |
| `FIX-GROW-003` | Growth & Demand Orchestration: state-machine and invariant enforcement | Domain | 9 | growth | - | FIX-GROW-001 | P0 |
| `FIX-GROW-004` | Growth & Demand Orchestration: canonical events and consumers | Domain | 9 | growth | - | FIX-GROW-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-SVC-004, FIX-ENG-004 | P0 |
| `FIX-GROW-005` | Growth & Demand Orchestration: authorization, policy, audit and failure tests | Domain | 9 | growth | - | FIX-GROW-002, FIX-GROW-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-003 | P0 |
| `FIX-GROW-006` | Growth & Demand Orchestration: a failed campaign run opens an Operations case | Domain | 9 | growth | Operations | FIX-GROW-004, FIX-OPS-002, FIX-OPS-004 | P0 |
| `FIX-OPS-001` | Operations: schema, aggregate and repository foundation | Domain | 8 | operations | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001 | P0 |
| `FIX-OPS-002` | Operations: command/query application layer | Domain | 8 | operations | - | FIX-OPS-001, FIX-OPS-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008 | P0 |
| `FIX-OPS-003` | Operations: state-machine and invariant enforcement | Domain | 8 | operations | - | FIX-OPS-001 | P0 |
| `FIX-OPS-004` | Operations: canonical events and consumers | Domain | 8 | operations | - | FIX-OPS-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-DIAG-004, FIX-FUL-004, FIX-SUP-004, FIX-ENG-004, FIX-COM-004, FIX-RISK-009 | P0 |
| `FIX-OPS-005` | Operations: authorization, policy, audit and failure tests | Domain | 8 | operations | - | FIX-OPS-002, FIX-OPS-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-004 | P0 |
| `FIX-OPS-006` | Operations: manual actions with recorded input | Domain | 8 | operations | Operations | FIX-OPS-002, FIX-OPS-003, FIX-OPS-004, FIX-OPS-005, FIX-OPSW-011, FIX-FUL-005, FIX-FUL-008, FIX-SUP-004, FIX-SUP-007, FIX-ENG-004 | P0 |
| `FIX-INT-001` | Intelligence Platform: schema, aggregate and repository foundation | Domain | 9 | intelligence | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001 | P0 |
| `FIX-INT-002` | Intelligence Platform: command/query application layer | Domain | 9 | intelligence | - | FIX-INT-001, FIX-INT-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004 | P0 |
| `FIX-INT-003` | Intelligence Platform: state-machine and invariant enforcement | Domain | 9 | intelligence | - | FIX-INT-001 | P0 |
| `FIX-INT-004` | Intelligence Platform: canonical events and consumers | Domain | 9 | intelligence | - | FIX-INT-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-002, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-FUL-004, FIX-SVC-004, FIX-ENG-004, FIX-GROW-004 | P0 |
| `FIX-INT-005` | Intelligence Platform: authorization, policy, audit and failure tests | Domain | 9 | intelligence | - | FIX-INT-002, FIX-INT-004, FIX-ID-005, FIX-RISK-002 | P0 |
| `FIX-INT-006` | Intelligence Platform: model evaluation agreement read | Domain | 9 | intelligence | - | FIX-INT-002, FIX-INT-004, FIX-INT-005, FIX-ID-005 | P1 |
| `FIX-ECO-001` | Ecosystem Platform: schema, aggregate and repository foundation | Domain | 10 | ecosystem | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-001, FIX-SEC-003, ADR-0011, ADR-0017 | P0 |
| `FIX-ECO-002` | Ecosystem Platform: command/query application layer | Domain | 10 | ecosystem | - | FIX-ECO-001, FIX-ECO-003, FIX-ECO-006, FIX-PLAT-005, FIX-PLAT-006, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014 | P0 |
| `FIX-ECO-003` | Ecosystem Platform: state-machine and invariant enforcement | Domain | 10 | ecosystem | - | FIX-ECO-001 | P0 |
| `FIX-ECO-004` | Ecosystem Platform: canonical events and consumers | Domain | 10 | ecosystem | - | FIX-ECO-002, FIX-ECO-006, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004 | P0 |
| `FIX-ECO-005` | Ecosystem Platform: authorization, policy, audit and failure tests | Domain | 10 | ecosystem | - | FIX-ECO-002, FIX-ECO-004, FIX-ECO-006, FIX-ID-005, FIX-RISK-002 | P0 |
| `FIX-ECO-006` | Integrations: partner port, scripted fake partner, inbound webhook ingress and signed outbound transport (W10-C3) | Platform | 10 | platform | - | FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007, FIX-SEC-001 | P0 |
| `FIX-VS-001` | Account + Property end-to-end | Vertical Slice | 1 | customer-identity/home-intelligence | Homeowner | FIX-ID-001,FIX-HOME-001 | P0 |
| `FIX-VS-002` | Video-first Diagnose end-to-end | Vertical Slice | 2 | diagnosis-ai | Homeowner/Ops | FIX-DIAG-001,FIX-DIAG-002,FIX-DIAG-003,FIX-DIAG-004,FIX-DIAG-005,FIX-DIAG-006,FIX-DIAG-007,FIX-DIAG-008,FIX-RISK-006,FIX-HO-004,FIX-HO-005,FIX-HO-006,FIX-HO-007,FIX-ID-006,FIX-HOME-007,FIX-EVT-003B,FIX-VS-001,FIX-DATA-004 | P0 |
| `FIX-VS-003` | Technician onboarding end-to-end | Vertical Slice | 3 | marketplace-supply | Technician/Contractor/Ops | FIX-SUP-001, FIX-SUP-002, FIX-SUP-003, FIX-SUP-004, FIX-SUP-005, FIX-RISK-010, FIX-RISK-012, FIX-RISK-013, FIX-CON-001, FIX-CON-002, FIX-CON-003, FIX-CON-004, FIX-CON-005, FIX-CON-006, FIX-CON-007, FIX-TECH-001, FIX-ID-007 | P0 |
| `FIX-VS-004` | Book + Match + Dispatch end-to-end | Vertical Slice | 4 | marketplace-fulfillment | Homeowner/Technician/Ops | FIX-FUL-001, FIX-FUL-002, FIX-FUL-003, FIX-FUL-004, FIX-FUL-005, FIX-HO-008, FIX-HO-009, FIX-HO-010, FIX-TECH-002, FIX-TECH-003, FIX-TECH-004, FIX-TECH-005, FIX-TECH-006, FIX-VS-003, FIX-VS-002, FIX-DIAG-009, FIX-DIAG-010, FIX-SUP-006, FIX-FUL-006, FIX-FUL-007, FIX-FUL-008, FIX-FUL-009, FIX-TECH-020 | P0 |
| `FIX-VS-005` | Service execution end-to-end | Vertical Slice | 5 | service-execution | Homeowner/Technician/Ops | FIX-SVC-001, FIX-SVC-002, FIX-SVC-003, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-TECH-012, FIX-TECH-016, FIX-TECH-017, FIX-TECH-022, FIX-HO-011, FIX-VS-004 | P0 |
| `FIX-VS-006` | Scope change approval end-to-end | Vertical Slice | 5 | service-execution | Homeowner/Technician/Ops | FIX-VS-005, FIX-TECH-009, FIX-HO-012, FIX-HO-022 | P0 |
| `FIX-VS-007` | Payment + payout foundation end-to-end | Vertical Slice | 6 | commerce | Homeowner/Technician/Ops | FIX-COM-001, FIX-COM-002, FIX-COM-003, FIX-COM-004, FIX-COM-005, FIX-COM-006, FIX-SVC-006, FIX-RISK-009, FIX-HO-013, FIX-TECH-013, FIX-TECH-021, FIX-CON-010, FIX-VS-006 | P0 |
| `FIX-VS-008` | Completion -> Digital Twin learning | Vertical Slice | 7 | home-intelligence/service-execution | Homeowner/Technician | FIX-VS-005, FIX-SVC-004, FIX-HOME-004, FIX-HOME-008, FIX-SVC-008, FIX-HO-015 | P0 |
| `FIX-VS-009` | Operations exception handling | Vertical Slice | 8 | operations | Operations | FIX-OPS-001, FIX-OPS-002, FIX-OPS-003, FIX-OPS-004, FIX-OPS-005, FIX-OPSW-002, FIX-OPSW-006, FIX-OPSW-010, FIX-OPSW-011, FIX-OPS-006, FIX-SEC-005 | P0 |
| `FIX-VS-010` | Transactional engagement/notifications | Vertical Slice | 7 | engagement | Homeowner | FIX-ENG-001, FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ENG-005, FIX-ENG-006, FIX-ID-008, FIX-HO-017, FIX-SVC-004, FIX-FUL-004, FIX-DIAG-004 | P0 |
| `FIX-VS-011` | Lifecycle growth campaign | Vertical Slice | 9 | growth | Homeowner/Management | FIX-GROW-001, FIX-GROW-002, FIX-GROW-003, FIX-GROW-004, FIX-GROW-005, FIX-ENG-005, FIX-ENG-006, FIX-ENG-007, FIX-ID-008, FIX-HO-017, FIX-MGMT-010, FIX-GROW-006, FIX-PLAT-011 | P0 |
| `FIX-VS-012` | Partner integration/webhook flow | Vertical Slice | 10 | ecosystem | Management | FIX-ECO-001, FIX-ECO-002, FIX-ECO-003, FIX-ECO-004, FIX-ECO-005, FIX-ECO-006, FIX-MGMT-009, FIX-VS-004 | P0 |
| `FIX-HO-001` | Authentication and household entry | Client | 1 | platform | Homeowner | - | P0 |
| `FIX-HO-002` | Property onboarding | Client | 1 | platform | Homeowner | - | P0 |
| `FIX-HO-003` | Property dashboard / Digital Twin | Client | 1 | platform | Homeowner | - | P0 |
| `FIX-HO-004` | Start diagnostic intake | Client | 2 | platform | Homeowner | FIX-HO-001,FIX-HO-003,FIX-DIAG-002,FIX-DIAG-005,FIX-HOME-005 | P0 |
| `FIX-HO-005` | Guided video capture and upload | Client | 2 | platform | Homeowner | FIX-HO-004,FIX-DIAG-002,FIX-DIAG-004,FIX-DATA-004,FIX-DEP-005,FIX-DEP-007,FIX-SEC-002 | P0 |
| `FIX-HO-006` | Diagnostic processing status | Client | 2 | platform | Homeowner | FIX-HO-005,FIX-DIAG-002,FIX-DIAG-004,FIX-API-006 | P1 |
| `FIX-HO-007` | Diagnostic result and safety guidance | Client | 2 | platform | Homeowner | FIX-HO-006,FIX-DIAG-002,FIX-DIAG-005,FIX-RISK-006 | P1 |
| `FIX-HO-008` | Create service request / booking | Client | 4 | platform | Homeowner | FIX-FUL-002, FIX-FUL-004, FIX-FUL-005, FIX-HO-007, FIX-DIAG-005, FIX-HOME-006 | P1 |
| `FIX-HO-009` | Assignment and appointment tracking | Client | 4 | platform | Homeowner | FIX-HO-008, FIX-FUL-002, FIX-FUL-004 | P1 |
| `FIX-HO-010` | Technician ETA/status | Client | 4 | platform | Homeowner | FIX-HO-009, FIX-TECH-005, FIX-FUL-004, FIX-API-006 | P1 |
| `FIX-HO-011` | Current scope review | Client | 5 | platform | Homeowner | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-HO-009, FIX-TECH-008 | P1 |
| `FIX-HO-012` | Scope-change approval/rejection | Client | 5 | platform | Homeowner | FIX-HO-011, FIX-TECH-009, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-ID-005, ADR-0014 | P1 |
| `FIX-HO-013` | Payment authorization/status | Client | 6 | platform | Homeowner | FIX-HO-001, FIX-HO-011, FIX-HO-012, FIX-COM-002, FIX-COM-004, FIX-COM-005, FIX-COM-006, FIX-SEC-002, ADR-0013, ADR-0014 | P1 |
| `FIX-HO-014` | Completion/signoff | Client | 7 | platform | Homeowner | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-012, FIX-HO-011, FIX-ID-005, ADR-0014, FIX-ENG-002, FIX-ENG-005 | P1 |
| `FIX-HO-015` | Service history | Client | 7 | platform | Homeowner | FIX-HOME-008, FIX-HO-003, FIX-ID-005 | P1 |
| `FIX-HO-016` | Maintenance and warranty center | Client | 7 | platform | Homeowner | FIX-HOME-009, FIX-HO-003 | P1 |
| `FIX-HO-017` | Notifications/preferences | Client | 7 | platform | Homeowner | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ID-002, FIX-HO-001 | P1 |
| `FIX-HO-018` | PWA install/update behavior | Client | 7 | platform | Homeowner | FIX-HO-001 | P1 |
| `FIX-HO-019` | Offline/read-only resilience | Client | 7 | platform | Homeowner | FIX-HO-018, FIX-HO-003, FIX-HO-015 | P1 |
| `FIX-HO-020` | Accessibility and analytics baseline | Client | 7 | platform | Homeowner | FIX-HO-014, FIX-HO-015, FIX-HO-016, FIX-HO-017, FIX-HO-018, FIX-HO-019, FIX-OBS-002 | P1 |
| `FIX-HO-021` | Password sign-up, email verification, password reset and passkey registration | Client | 2 | platform | Homeowner | FIX-HO-001,FIX-ID-005,FIX-SEC-002 | P0 |
| `FIX-HO-022` | Homeowner: the price of a scope change on the change page | Client | 6 | platform | Homeowner | FIX-HO-012, FIX-SVC-006, FIX-TECH-021 | P0 |
| `FIX-TECH-001` | Authentication and technician context | Client | 3 | platform | Technician | FIX-HO-001, FIX-SUP-002, FIX-ID-005, FIX-ID-007, ADR-0013, ADR-0014 | P0 |
| `FIX-TECH-002` | Job-offer inbox | Client | 4 | platform | Technician | FIX-FUL-001, FIX-FUL-002, FIX-FUL-003, FIX-FUL-004, FIX-FUL-005, FIX-SUP-005, FIX-TECH-001 | P0 |
| `FIX-TECH-003` | Job-offer accept/decline | Client | 4 | platform | Technician | FIX-FUL-002, FIX-FUL-004, FIX-TECH-002 | P0 |
| `FIX-TECH-004` | Schedule and appointment detail | Client | 4 | platform | Technician | FIX-FUL-002, FIX-FUL-004, FIX-TECH-002, FIX-TECH-003 | P0 |
| `FIX-TECH-005` | En-route/arrival workflow | Client | 4 | platform | Technician | FIX-TECH-004, FIX-FUL-002, FIX-FUL-003, FIX-FUL-004 | P0 |
| `FIX-TECH-006` | Technician diagnostic brief | Client | 4 | platform | Technician | FIX-TECH-003, FIX-FUL-002, FIX-DIAG-002, FIX-DIAG-005, FIX-HOME-002, FIX-HO-007 | P1 |
| `FIX-TECH-007` | Record findings | Client | 5 | platform | Technician | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-005, FIX-TECH-006 | P1 |
| `FIX-TECH-008` | Confirm scope | Client | 5 | platform | Technician | FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | P1 |
| `FIX-TECH-009` | Request scope change | Client | 5 | platform | Technician | FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | P1 |
| `FIX-TECH-010` | Evidence capture/upload | Client | 5 | platform | Technician | FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-DATA-004, FIX-DEP-005, FIX-SEC-002 | P1 |
| `FIX-TECH-011` | Parts recording | Client | 5 | platform | Technician | FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | P1 |
| `FIX-TECH-012` | Complete work | Client | 5 | platform | Technician | FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | P1 |
| `FIX-TECH-013` | Earnings/payout status | Client | 6 | platform | Technician | FIX-TECH-001, FIX-TECH-012, FIX-COM-002, FIX-COM-004, FIX-COM-005 | P1 |
| `FIX-TECH-014` | Credential alerts | Client | 5 | platform | Technician | FIX-TECH-001, FIX-SUP-002, FIX-SUP-004, FIX-RISK-010 | P1 |
| `FIX-TECH-015` | PWA install/update behavior | Client | 5 | platform | Technician | FIX-TECH-001, FIX-HO-001, FIX-TECH-016 | P1 |
| `FIX-TECH-016` | Offline mutation queue | Client | 5 | platform | Technician | FIX-TECH-001, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-010, FIX-TECH-012, FIX-API-003, FIX-API-004 | P1 |
| `FIX-TECH-017` | Reconnect/conflict Sync Center | Client | 5 | platform | Technician | FIX-TECH-016 | P1 |
| `FIX-TECH-018` | Location/ETA permission behavior | Client | 5 | platform | Technician | FIX-TECH-005, FIX-TECH-016 | P1 |
| `FIX-TECH-019` | Accessibility and field observability | Client | 5 | platform | Technician | FIX-TECH-007, FIX-TECH-008, FIX-TECH-009, FIX-TECH-010, FIX-TECH-011, FIX-TECH-012, FIX-TECH-014, FIX-TECH-015, FIX-TECH-016, FIX-TECH-017, FIX-TECH-018, FIX-OBS-002 | P1 |
| `FIX-TECH-020` | Technician: my jobs and setting the visit time | Client | 4 | platform | Technician | FIX-FUL-007, FIX-TECH-003, FIX-TECH-004 | P0 |
| `FIX-TECH-021` | Technician: price entry on the confirmed scope and on a scope change | Client | 6 | platform | Technician | FIX-TECH-008, FIX-TECH-009, FIX-SVC-006 | P0 |
| `FIX-TECH-022` | Technician: record a work task | Client | 5 | platform | Technician | FIX-TECH-008, FIX-TECH-009, FIX-TECH-011, FIX-TECH-016, FIX-SVC-002, FIX-SVC-003, FIX-SVC-004, FIX-SVC-005 | P0 |
| `FIX-OPSW-001` | Authentication/role-gated shell | Client | 2 | platform | Operations | FIX-HO-001,FIX-ID-005,FIX-SEC-002 | P0 |
| `FIX-OPSW-002` | Queue dashboard | Client | 8 | platform | Operations | FIX-OPSW-001, FIX-OPS-002, FIX-OPS-004, FIX-OPS-005 | P0 |
| `FIX-OPSW-003` | Unified operational search | Client | 8 | platform | Operations | FIX-OPS-002, FIX-OPS-005, FIX-ID-009 | P0 |
| `FIX-OPSW-004` | Customer/property/service timeline | Client | 8 | platform | Operations | FIX-OPS-004, FIX-OPS-005, FIX-OPSW-010 | P0 |
| `FIX-OPSW-005` | AI review queue/workbench | Client | 2 | platform | Operations | FIX-OPSW-001,FIX-DIAG-002,FIX-DIAG-004,FIX-DIAG-005 | P0 |
| `FIX-OPSW-006` | Dispatch exception workbench | Client | 8 | platform | Operations | FIX-OPSW-001, FIX-FUL-002, FIX-FUL-005, FIX-FUL-007, FIX-FUL-008, FIX-SEC-004, FIX-OPS-002 | P1 |
| `FIX-OPSW-007` | Credential review workbench | Client | 8 | platform | Operations | FIX-OPSW-001, FIX-SUP-002, FIX-SUP-005, FIX-RISK-012, FIX-SEC-004, FIX-SUP-007, FIX-RISK-014 | P1 |
| `FIX-OPSW-008` | Payment/payout exception workbench | Client | 8 | platform | Operations | FIX-COM-002, FIX-COM-004, FIX-COM-005, FIX-OPS-004, FIX-OPSW-011 | P1 |
| `FIX-OPSW-009` | Complaint/claim workbench | Client | 8 | platform | Operations | FIX-RISK-007, FIX-RISK-008, FIX-RISK-009, FIX-OPS-004, FIX-OPSW-010 | P1 |
| `FIX-OPSW-010` | Ops case notes/assignment/escalation | Client | 8 | platform | Operations | FIX-OPS-002, FIX-OPS-003, FIX-OPS-005, FIX-OPSW-002 | P1 |
| `FIX-OPSW-011` | Authorized manual actions | Client | 8 | platform | Operations | FIX-OPS-002, FIX-OPS-005, FIX-OPSW-010, FIX-FUL-008, FIX-SVC-007 | P1 |
| `FIX-OPSW-012` | Audit history UX | Client | 8 | platform | Operations | FIX-PLAT-009, FIX-OPS-002, FIX-OPSW-011 | P1 |
| `FIX-OPSW-013` | SLA-at-risk visibility | Client | 8 | platform | Operations | FIX-OPS-004, FIX-OPSW-002 | P1 |
| `FIX-OPSW-014` | Realtime queue refresh | Client | 8 | platform | Operations | FIX-API-006, FIX-OPS-004, FIX-OPSW-002 | P1 |
| `FIX-OPSW-015` | Accessibility/security baseline | Client | 8 | platform | Operations | FIX-OPSW-002, FIX-OPSW-003, FIX-OPSW-004, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-010, FIX-OPSW-011, FIX-OPSW-012, FIX-OPSW-013, FIX-OPSW-014, FIX-SEC-005, FIX-OBS-002 | P1 |
| `FIX-CON-001` | Contractor authentication/org context | Client | 3 | platform | Contractor | FIX-HO-001, FIX-SUP-002, FIX-ID-005, FIX-ID-007, ADR-0013 | P0 |
| `FIX-CON-002` | Company profile/onboarding | Client | 3 | platform | Contractor | FIX-CON-001, FIX-SUP-002 | P0 |
| `FIX-CON-003` | Technician roster | Client | 3 | platform | Contractor | FIX-CON-001, FIX-SUP-002 | P0 |
| `FIX-CON-004` | Invite/remove technician | Client | 3 | platform | Contractor | FIX-CON-003, FIX-SUP-002, FIX-ID-007 | P0 |
| `FIX-CON-005` | Credential/license management | Client | 3 | platform | Contractor | FIX-CON-001, FIX-SUP-002, FIX-DATA-004, FIX-RISK-013 | P0 |
| `FIX-CON-006` | Insurance management | Client | 3 | platform | Contractor | FIX-CON-001, FIX-SUP-002, FIX-DATA-004, FIX-RISK-013 | P1 |
| `FIX-CON-007` | Territories/service zones | Client | 3 | platform | Contractor | FIX-CON-001, FIX-SUP-002, FIX-HOME-006 | P1 |
| `FIX-CON-008` | Availability overview | Client | 3 | platform | Contractor | FIX-CON-001, FIX-SUP-002 | P1 |
| `FIX-CON-009` | Job/performance reporting | Client | 5 | platform | Contractor | FIX-CON-001, FIX-CON-003, FIX-FUL-002, FIX-FUL-004, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | P1 |
| `FIX-CON-010` | Earnings/payout reporting | Client | 6 | platform | Contractor | FIX-CON-001, FIX-CON-003, FIX-CON-009, FIX-COM-002, FIX-COM-004, FIX-COM-005 | P1 |
| `FIX-CON-011` | Contractor user/role management | Client | 3 | platform | Contractor | FIX-CON-001, FIX-ID-005, FIX-ID-007 | P1 |
| `FIX-CON-012` | Responsive/accessibility baseline | Client | 3 | platform | Contractor | all FIX-CON screens | P1 |
| `FIX-CON-013` | Contractor: start and follow the company's payment setup | Client | 6 | platform | Contractor | FIX-CON-001, FIX-CON-011, FIX-COM-002, FIX-COM-006, FIX-OPSW-008 | P1 |
| `FIX-MGMT-001` | Privileged authentication/session shell | Client | 8 | platform | Management | FIX-OPSW-001, FIX-SEC-002, FIX-SEC-004, FIX-ID-005 | P0 |
| `FIX-MGMT-002` | Market/service-region management | Client | 8 | platform | Management | FIX-MGMT-001, FIX-HOME-006 | P0 |
| `FIX-MGMT-003` | Trade/service category configuration | Client | 8 | platform | Management | FIX-MGMT-001, FIX-SUP-006, FIX-SUP-007 | P0 |
| `FIX-MGMT-004` | Policy version management | Client | 8 | platform | Management | FIX-MGMT-001, FIX-RISK-005, FIX-RISK-014 | P0 |
| `FIX-MGMT-005` | Policy validate/activate/retire | Client | 8 | platform | Management | FIX-MGMT-004, FIX-RISK-005, FIX-RISK-014 | P0 |
| `FIX-MGMT-006` | Feature flag management | Client | 9 | platform | Management | FIX-MGMT-001, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005, FIX-PLAT-007, FIX-PLAT-010 | P1 |
| `FIX-MGMT-007` | AI/model rollout management | Client | 9 | platform | Management | FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005, FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-INT-002, FIX-INT-004, FIX-INT-006 | P1 |
| `FIX-MGMT-008` | Pricing/configuration administration | Client | 9 | platform | Management | FIX-MGMT-001, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-014, FIX-SEC-005 | P1 |
| `FIX-MGMT-009` | Partner/integration administration | Client | 10 | platform | Management | FIX-ECO-002, FIX-ECO-005, FIX-MGMT-001, FIX-SEC-004, ADR-0014, ADR-0015 | P1 |
| `FIX-MGMT-010` | Campaign/growth configuration | Client | 9 | platform | Management | FIX-MGMT-001, FIX-GROW-002, FIX-GROW-005 | P1 |
| `FIX-MGMT-011` | Analytics/marketplace-health dashboards | Client | 9 | platform | Management | FIX-MGMT-001, FIX-INT-002, FIX-INT-005, FIX-OBS-003 | P1 |
| `FIX-MGMT-012` | Access/role administration | Client | 8 | platform | Management | FIX-MGMT-001, FIX-ID-009 | P1 |
| `FIX-MGMT-013` | Audit/change history | Client | 8 | platform | Management | FIX-MGMT-001, FIX-PLAT-009 | P1 |
| `FIX-MGMT-014` | Rollback/confirmation UX | Client | 8 | platform | Management | FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-005, FIX-MGMT-012 | P1 |
| `FIX-MGMT-015` | Privileged security baseline | Client | 8 | platform | Management | FIX-MGMT-001, FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-012, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005, FIX-OBS-002 | P1 |
| `FIX-PROD-001` | Production backup restore drill | Production Hardening | 11 | platform | - | FIX-DEP-003, FIX-DEP-008, FIX-DATA-006 | P0 |
| `FIX-PROD-002` | Security threat-model review and remediation | Production Hardening | 11 | platform | - | FIX-SEC-001, FIX-SEC-002, FIX-SEC-003, FIX-SEC-004, FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008, FIX-VS-010, FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011, FIX-SVC-007, FIX-OPSW-008 | P0 |
| `FIX-PROD-003` | Load/performance baseline for critical journeys | Production Hardening | 11 | platform | - | FIX-OBS-002, FIX-DEP-002, FIX-VS-002, FIX-VS-004, FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008 | P0 |
| `FIX-PROD-004` | Failure drills for AI/payment/messaging/R2/Redis/Postgres | Production Hardening | 11 | platform | - | FIX-PROD-006, FIX-PROD-001, FIX-DATA-006, FIX-EVT-003B, FIX-DEP-005, FIX-DIAG-007, FIX-COM-006, FIX-ENG-006 | P0 |
| `FIX-PROD-005` | Privacy export/deletion operational test | Production Hardening | 11 | platform | - | FIX-ID-006, FIX-DIAG-008, FIX-HOME-005, FIX-ENG-004, FIX-PROD-001 | P0 |
| `FIX-PROD-006` | Operational runbooks and escalation ownership | Production Hardening | 11 | platform | - | FIX-DATA-006, FIX-OBS-002, FIX-OBS-003, FIX-EVT-003B, FIX-HO-001, FIX-DIAG-007, FIX-COM-006, FIX-ENG-006, FIX-DEP-008 | P0 |
| `FIX-PROD-007` | Paid-pilot readiness checklist | Production Hardening | 11 | platform | - | FIX-DEP-003, FIX-DEP-008, FIX-PROD-001, FIX-PROD-002, FIX-PROD-003, FIX-PROD-004, FIX-PROD-005, FIX-PROD-006, FIX-PROD-008, FIX-VS-007, FIX-VS-008, FIX-VS-010, FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011, FIX-SVC-007, FIX-OPSW-008 | P0 |
| `FIX-PROD-008` | Production activation: release gates, live providers and approved content, one switch at a time (W11-C5) | Production Hardening | 11 | platform | - | FIX-SEC-001, FIX-SEC-002, FIX-SEC-003, FIX-SEC-004, FIX-PROD-002 | P0 |
| `FIX-DIAG-013` | Diagnosis & AI: read make, model and serial number from an equipment label photo | Domain | 12 | diagnosis-ai | - | FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-DATA-004, FIX-ID-005, FIX-API-003 | P1 |
| `FIX-HO-023` | Homeowner: photograph an equipment label instead of typing it | Client | 12 | platform | Homeowner | FIX-DIAG-013, FIX-HO-002, FIX-HO-003, FIX-HO-005, FIX-HOME-002 | P1 |
| `FIX-TECH-023` | Technician: photograph a part or equipment label instead of typing it | Client | 12 | platform | Technician | FIX-DIAG-013, FIX-TECH-011, FIX-TECH-016, FIX-SVC-008 | P1 |
| `FIX-ID-010` | Customer & Identity: consent to voice input for homeowners and technicians | Domain | 12 | customer-identity | - | FIX-ID-002, FIX-ID-004, FIX-ID-005 | P1 |
| `FIX-PLAT-012` | Speech-to-text for forms: provider port, vendor adapter and dictation route | Platform | 12 | platform | - | FIX-PLAT-008, FIX-DIAG-006, FIX-SEC-001, FIX-SEC-002, FIX-API-003, FIX-ID-010 | P1 |
| `FIX-DIAG-014` | Diagnosis & AI: turn a dictated note into proposed form values | Domain | 12 | diagnosis-ai | - | FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-PLAT-012 | P1 |
| `FIX-TECH-024` | Technician: speak findings, tasks, parts and scope instead of typing | Client | 12 | platform | Technician | FIX-PLAT-012, FIX-DIAG-014, FIX-ID-010, FIX-TECH-007, FIX-TECH-008, FIX-TECH-009, FIX-TECH-011, FIX-TECH-016, FIX-TECH-022 | P1 |
| `FIX-HO-024` | Homeowner: speak the problem description and notes instead of typing | Client | 12 | platform | Homeowner | FIX-PLAT-012, FIX-ID-010, FIX-HO-004, FIX-HO-014, FIX-HO-016 | P1 |
| `FIX-VS-013` | Label reading and voice input end-to-end | Vertical Slice | 12 | diagnosis-ai/platform | Homeowner/Technician | FIX-DIAG-013, FIX-HO-023, FIX-TECH-023, FIX-ID-010, FIX-PLAT-012, FIX-DIAG-014, FIX-TECH-024, FIX-HO-024 | P1 |

# 4. Catalog Governance

- A catalog row becomes implementable only after a detailed requirement file exists.
- Dependencies are refined in detailed requirements.
- `P0` means foundational/critical for the wave; `P1` means required but may sequence behind the wave's core.
- New requirements receive new IDs; never renumber existing rows.
- Splitting a requirement creates new child IDs or new IDs with traceability.
- Completed requirements remain in the catalog.
- 2026-11-04 (owner-approved, Wave 2 plan): 6 rows added (FIX-DIAG-006, FIX-DIAG-007, FIX-DIAG-008, FIX-HOME-007, FIX-EVT-003B, FIX-HO-021; 219 to 225); FIX-OPSW-001 and FIX-OPSW-005 moved from Wave 8 to Wave 2; the Wave 2 dependency columns now carry the specification-derived dependencies (FIX identifiers). No ID was reused or renumbered.
- 2026-11-07 (owner-approved, founder decision round 7, item 1): 2 rows added (FIX-SEC-004, Wave 2, staff sign-in hardening; FIX-ID-007, Wave 3, the Identity organization row W3-C1; 225 to 227). Wave totals are now `0=41,1=21,2=21,3=26,4=11,5=22,6=11,7=14,8=30,9=15,10=6,11=9`. No other row changed; W3-C2 to W3-C5 remain proposals. No ID was reused or renumbered.
- 2026-11-23 (owner-approved, founder round 18, OD-W6-01): 2 Wave 6 rows added (FIX-COM-006, the payments provider port, W6-C3; FIX-SVC-006, the price on the technician-confirmed scope version, W6-C4; 227 to 229, Wave 6 from 12 to 14); the Wave 6 dependency columns now carry the real dependencies (W6-C1) and the claims cycle is reversed (W6-C2).
- 2026-11-23 (owner-approved, founder round 19, OD-W7-01): 4 Wave 7 rows added (FIX-ID-008, FIX-HOME-008, FIX-HOME-009, FIX-ENG-006; corrections W7-C5 to W7-C8; 229 to 233, Wave 7 from 14 to 18); the Wave 7 dependency columns now carry the real dependencies (W7-C1 to W7-C4) and FIX-VS-010's clients read Homeowner (W7-C4). No ID was reused or renumbered.
- 2026-11-24 (owner-approved, founder round 20, D-1 of `docs/execution/wave-4/exit-readiness-plan.md`): 8 Wave 4 rows added to close the Wave 4 exit through the real screens (FIX-DIAG-009, FIX-DIAG-010, FIX-SUP-006, FIX-FUL-006, FIX-FUL-007, FIX-FUL-008, FIX-FUL-009, FIX-TECH-020; 233 to 241, Wave 4 from 14 to 22); FIX-VS-004's dependency column gains the eight rows and its Part 2a (the local two-browser journey) is recorded in its requirement file. No ID was reused or renumbered.
- 2026-11-26 (owner-approved by the merge of this change, founder round 21, gap G-TECH-008-1): 1 Wave 6 row added (FIX-TECH-021, the technician's price entry on the confirmed scope and on a scope change; 241 to 242, Wave 6 from 14 to 15); FIX-VS-007's dependency column gains it. No ID was reused or renumbered.
- 2026-11-27 (owner-approved, founder round 24, OD-W10-01): 1 Wave 10 row added (FIX-ECO-006, the integrations partner port, scripted fake partner, webhook ingress and signed outbound transport, W10-C3; 242 to 243); FIX-MGMT-009 moved from Wave 9 to Wave 10 (W10-C4; Wave 10 from 6 to 8, Wave 9 from 15 to 14); the Wave 10 dependency columns and FIX-MGMT-009's now carry the real dependencies (W10-C1, W10-C2). W10-C5 does not apply (OD-W10-05 A): no FIX-HOME-010. No ID was reused or renumbered.
- 2026-11-27 (owner-approved, founder round 23, OD-W8-01): 6 Wave 8 rows added (FIX-SEC-005, the staff session backend-for-frontend and edge access, W8-C3, taking FIX-SEC-004 Part 4 with AC-11, AC-12 and AC-14; FIX-PLAT-009, W8-C4; FIX-ID-009, W8-C5; FIX-SUP-007, W8-C6; FIX-RISK-014, W8-C7; FIX-SVC-007, W8-C8; 242 to 248); FIX-MGMT-010 and FIX-MGMT-011 moved from Wave 8 to Wave 9 (W8-C9, W8-C10; Wave 8 from 30 to 34, Wave 9 from 15 to 17); the Wave 8 dependency columns now carry the real dependencies as FIX identifiers (W8-C1; ADRs, decisions and `live:` gates stay in the sequence). No ID was reused or renumbered.
- 2026-11-27 (owner-approved by the merge of this change, owner question round of 2026-11-27, `docs/01-business/founder-decisions/founder-round-22.md`, gap G-HOME-008-1): 1 Wave 7 row added (FIX-SVC-008, equipment identifiers on an installed part and the technician-confirmed equipment facts they teach the Digital Twin, carrying FIX-HOME-008 Part 2; correction W7-C12; 248 to 249, Wave 7 from 18 to 19); FIX-VS-008's dependency column gains it. No ID was reused or renumbered.
- 2026-11-28 (owner-approved, founder round 27, OD-W9-01): 4 Wave 9 rows added (FIX-PLAT-010, the feature-flag store and governed write path, W9-C4, reversing for Wave 9 the owner's 2026-11-02 rule that kept a database-backed flag store out of Wave 1; FIX-DIAG-011, version registration and the AI rollout record, W9-C5; FIX-ENG-007, promotional delivery from Growth, W9-C6; FIX-ENG-008, referrals, W9-C7, OD-W9-09 B; 248 to 252, Wave 9 from 17 to 21), each priority the highest of the rows that depend on it (FIX-ENG-008 has no dependant and keeps P1); the Wave 9 dependency columns now carry the real dependencies as FIX identifiers (W9-C1 to W9-C3; ADRs, decisions, `live:` gates and the named follow-up FIX-GROW-004 Part B stay in the sequence). FIX-MGMT-008 stays in Wave 9, held until a price list exists (W9-C9, OD-W9-19). FIX-MGMT-009 (to Wave 10, round 24) and FIX-MGMT-010 and 011 (to Wave 9, round 23) are moved by their own waves' changes and are not edited here. No ID was reused or renumbered.
- 2026-11-28 (owner-approved, founder round 28, OD-W11-01): 1 Wave 11 row added (FIX-PROD-008, Production activation: each production refusal R-2 to R-6, R-8 to R-12 and R-15 lifted by its own reviewed change once its decision record exists, W11-C5; 248 to 249, Wave 11 from 9 to 10), P0, the priority of FIX-PROD-007, which depends on it; the Wave 11 dependency columns now carry the real dependencies as FIX identifiers (W11-C1), counting a named part's entries (`application half:`, `payment and messaging:`, `Production rollback:`, `sign-off:`, `closing:`) and leaving `live:` gates, ADRs and decisions in the sequence. No Production, account or key is created by this change. No ID was reused or renumbered.
- 2026-12-02 (owner-approved, decision card on gap G-P2a-1, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-1-work-task-screen.md`): 1 Wave 5 row added (FIX-TECH-022, the technician records a work task; 255 to 256, Wave 5 from 23 to 24), P0, the priority of FIX-VS-005, which depends on it; FIX-VS-005's dependency column gains it. No ID was reused or renumbered.
- 2026-12-02 (owner's standing rule, engineering recommendation A on gap G-OPS-002-4, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-ops-002-4-manual-action-input.md`): 1 Wave 8 row added (FIX-OPS-006, manual actions with recorded input; 256 to 257, Wave 8 from 34 to 35), P0, the priority of FIX-VS-009, which depends on it; FIX-VS-009's dependency column gains it. No ID was reused or renumbered.
- 2026-12-02 (owner-approved, the recommended option of the decision card on gap G-P2a-2 under the owner's standing rule, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-2-change-price.md`): 1 Wave 6 row added (FIX-HO-022, the price of a scope change on the homeowner's change page; 257 to 258, Wave 6 from 15 to 16), P0, the priority of FIX-VS-006, which depends on it; FIX-VS-006's dependency column gains it. No ID was reused or renumbered.
- 2026-12-02 (owner's standing rule, engineering recommendation on gap G-MGMT-007-1, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`): 2 Wave 9 rows added (FIX-DIAG-012, the AI provider cost record and its staff read; FIX-INT-006, the model evaluation agreement read; 258 to 260, Wave 9 from 20 to 22), P1, the priority of FIX-MGMT-007, which depends on both; FIX-MGMT-007's dependency column gains them. No ID was reused or renumbered.
- 2026-12-02 (owner's standing rule, engineering recommendation A on gaps G-VS-011-3 and G-VS-011-7 of the FIX-VS-011 plan, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-3-run-failure-case.md` and `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-7-worker-fixture-composition.md`): 2 Wave 9 rows added (FIX-GROW-006, a failed campaign run opens an Operations case, OD-W9-24 A; FIX-PLAT-011, a non-production fixture composition of `fixora-worker` for the FIX-VS-011 Staging run, refused in production; 260 to 262, Wave 9 from 22 to 24), P0, the priority of FIX-VS-011, which depends on both for its Part 2; FIX-VS-011's dependency column gains them. No ID was reused or renumbered.
- 2026-12-23 (owner, `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`): 9 rows added as the new Wave 12, Low-Typing Input (FIX-DIAG-013, FIX-HO-023, FIX-TECH-023, FIX-ID-010, FIX-PLAT-012, FIX-DIAG-014, FIX-TECH-024, FIX-HO-024, FIX-VS-013; 262 to 271), P1: reading equipment labels and voice input for homeowners and technicians. No row of Waves 0 to 11 depends on them. No ID was reused or renumbered.
- 2026-12-30 (owner decision of 2026-12-24, statement 1, `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`: "Each item needs a requirement of its own"; the row and its wave are the recommended option taken under the part-owner's standing instruction): 1 Wave 6 row added (FIX-CON-013, a contractor company starts and follows its own payment setup, OD-W6-21 option B; 271 to 272, Wave 6 from 16 to 17), P1. No row depends on it. No ID was reused or renumbered.

# 5. Implementation Order

Within a wave:

```text
shared contract/foundation
-> domain foundation
-> API/event/data contracts
-> client implementation
-> vertical-slice E2E
-> failure/operations validation
```

# 6. Architecture Closure

The catalog plus the repository/deployment/manual/templates establishes the implementation control plane. Detailed Wave 0 requirements/prompts are the next artifact and mark formal implementation start.
