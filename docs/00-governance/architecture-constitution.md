# FIXORA
# Architecture Constitution
## Non-Negotiable Engineering Rules for the Fixora Platform

**Status:** Authoritative architecture governance document  
**Strategy:** Day-4 capable, Day-1 operable  
**Scope:** All Fixora applications, domains, platform services, workers, contracts, data stores, integrations, AI workflows, operations tooling, and future extracted services.

---

# 1. Purpose

This Constitution defines the architectural rules that all Fixora implementation work must obey.

It is intentionally shorter and more authoritative than the detailed architecture specifications. When local implementation convenience conflicts with this Constitution, the Constitution wins unless an approved ADR explicitly changes the rule.

Claude Code, human engineers, contractors, and future teams MUST treat these rules as implementation constraints rather than suggestions.

# 2. Architectural Principle

> **Design and implement for Day 4; deploy and operate only the Day-4 components that provide value today.**

Also:

> **Day-4 capable, Day-1 operable.**

This means Fixora should establish durable domain, data, event, API, security, policy, audit, and client boundaries early while avoiding unnecessary physical distribution.

Logical boundaries are established now. Physical service extraction happens only when evidence justifies it.

# 3. Domain Ownership

1. Every authoritative business entity MUST have exactly one owning domain.
2. Only the owning domain may directly write its authoritative persistence.
3. Another domain MUST NOT write the owning domain's tables.
4. Another domain MUST NOT import the owning domain's repository or infrastructure implementation.
5. Cross-domain interaction MUST occur through an approved public application interface, API, or canonical event.
6. Read projections MAY combine data from multiple domains, but projections are derived and MUST NOT become an alternate system of record.
7. Domain ownership does not change merely because multiple domains are physically deployed inside the same process.

# 4. Domain and Deployment Boundaries

The approved logical domains are:

1. Customer & Identity
2. Home Intelligence
3. Diagnosis & AI
4. Marketplace Supply
5. Marketplace Fulfillment
6. Service Execution
7. Commerce
8. Trust & Risk
9. Engagement
10. Growth & Demand Orchestration
11. Operations
12. Intelligence Platform
13. Ecosystem Platform

These are architectural ownership boundaries.

They are **not thirteen initial microservices**.

Initial implementation uses a modular backend architecture with the domains physically consolidated where operationally sensible.

A domain may be extracted into an independently deployed service only when there is evidence such as:

- independent scaling pressure;
- failure-isolation need;
- materially different security/compliance boundary;
- independent team ownership;
- technology specialization;
- independent release cadence;
- stable data boundary;
- regional deployment requirement.

Service extraction MUST be documented through an ADR.

# 5. State Changes

1. Authoritative state changes MUST happen through explicit domain/application operations.
2. Controllers, UI code, workers, and operations tools MUST NOT mutate domain tables directly.
3. Important business workflows MUST have explicit state models or state machines.
4. A transition MUST validate current state and required invariants.
5. Illegal transitions MUST fail explicitly.
6. Forced or exceptional transitions MUST still invoke the owning domain and MUST be auditable.
7. Historical/versioned facts MUST NOT be silently overwritten when the architecture requires provenance or history.

# 6. Events

1. Meaningful business state changes SHOULD publish a canonical event when other capabilities need to react.
2. Canonical events are business contracts, not internal log messages.
3. Event names describe facts that already happened.
4. Event schemas MUST be versioned.
5. Critical domain state + event publication MUST use a transactional outbox or an equivalent atomic pattern.
6. Delivery semantics are **at least once**.
7. Consumers MUST be idempotent.
8. Fixora MUST NOT depend on global exactly-once delivery.
9. Fixora MUST NOT depend on global event ordering.
10. Per-aggregate ordering/version information SHOULD be used where workflow correctness requires it.
11. Correlation and causation context SHOULD propagate across asynchronous boundaries.

# 7. Data

1. PostgreSQL is the initial authoritative transactional system of record.
2. Domain persistence ownership MUST remain explicit even when domains share a physical PostgreSQL cluster.
3. Redis MUST NOT become authoritative business storage.
4. Search indexes, caches, read models, analytics tables, and client caches are derived.
5. Object storage does not replace transactional ownership of object metadata and authorization.
6. Schema migrations MUST be source controlled.
7. Deployment-compatible changes SHOULD follow expand -> migrate -> contract.
8. Destructive data changes require explicit operational planning.
9. Historical/versioned records SHOULD preserve provenance and supersession rather than erasing history.
10. Analytics and intelligence systems MUST NOT write authoritative transactional truth.

# 8. Property Digital Twin and Provenance

Property facts MUST distinguish provenance and confidence.

Approved provenance concepts include:

- USER_PROVIDED
- DOCUMENT_EXTRACTED
- BUILDER_TEMPLATE
- MANUFACTURER_DATA
- PARTNER_DATA
- AI_INFERRED
- HUMAN_REVIEWED
- TECHNICIAN_CONFIRMED
- SYSTEM_DERIVED

The system MUST distinguish concepts such as:

- confirmed;
- expected/template;
- inferred;
- historical;
- disputed;
- superseded.

AI inference MUST NOT silently become technician-confirmed or human-confirmed truth.

# 9. API Contracts

1. Public/client API contracts MUST be versioned.
2. API design SHOULD expose business operations rather than generic CRUD for state-machine transitions.
3. Externally observable contracts MUST be documented in OpenAPI or the approved contract format.
4. Clients MUST NOT depend on English error messages for program behavior.
5. Stable machine-readable error codes MUST be used.
6. Retryable external mutations MUST define idempotency behavior.
7. Concurrency-sensitive mutations MUST define expected-version or equivalent conflict behavior.
8. Browser-only assumptions MUST NOT leak into core backend contracts.
9. APIs MUST remain usable by future native clients without redesigning the backend.

# 10. Idempotency and Concurrency

1. Financial mutations MUST be idempotent.
2. Offline replayable technician mutations MUST be idempotent.
3. Provider webhooks MUST be deduplicated.
4. Important integration mutations MUST be safe under retry.
5. Concurrency-sensitive workflows such as assignment, scope approval, payment, credential decisions, and policy-sensitive state changes MUST explicitly protect against stale updates.
6. Timing assumptions MUST NOT be used as a correctness mechanism.
7. Duplicate delivery MUST NOT create duplicate business effects.

# 11. AI and Automation

1. AI is an evidence-based decision-support capability, not unrestricted authority.
2. AI output MUST preserve provider/model/prompt/rule/context/output/confidence metadata where relevant.
3. AI inference MUST remain distinguishable from human or technician confirmation.
4. Safety decisions MUST NOT rely solely on model confidence.
5. AI MUST be allowed to return insufficient evidence / unsupported / human review required.
6. Provider-specific AI SDKs MUST be behind adapters.
7. AI failure MUST NOT corrupt transactional state.
8. Human review/fallback MUST exist where architecture identifies uncertainty, safety, matching, claims, scope, payment, or other high-impact conditions.
9. Fixora MUST NOT silently convert provider timeout or malformed output into a valid AI result.

# 12. Safety and Trust

1. Safety and trust rules override conversion optimization.
2. Safety-critical conditions MUST fail closed where specified.
3. Hard eligibility rules MUST run before recommendation/ranking.
4. AI/ML ranking MUST NOT override licensing, credential, insurance, policy, geographic, or other hard eligibility requirements.
5. Overrides MUST record actor, authority, reason, affected state, and audit evidence.
6. Policy decisions MUST be reproducible from the policy/version/context that produced them.

# 13. Policy vs Configuration vs Feature Flags

Policy, configuration, and feature flags are different concepts.

**Policy** determines whether an action is permitted, required, blocked, or subject to conditions.

**Configuration** provides operational values.

**Feature flags** control rollout/availability of software behavior.

Rules:

1. Feature flags MUST NOT replace authorization.
2. Feature flags MUST NOT replace consent.
3. Feature flags MUST NOT replace safety policy.
4. Business policy SHOULD be versioned.
5. Policy thresholds MUST NOT be scattered as code constants.
6. Unapproved founder/legal/commercial thresholds MUST remain explicit unresolved decisions or governed placeholders.

# 14. Vendor Isolation

1. Provider SDKs MUST NOT be imported into domain entities, aggregates, or domain policy.
2. Provider calls SHOULD be made through adapters/ports.
3. External provider identifiers SHOULD be treated as integration metadata, not primary internal identity.
4. Provider replacement SHOULD NOT require rewriting core domain logic.
5. Webhook payloads MUST be normalized before affecting domain workflows.
6. Secrets MUST remain in deployment/runtime configuration, not source code.

# 15. Payments and Commerce

1. External payment providers are authoritative for external settlement facts.
2. Fixora owns its internal payment/payout workflow state and ledger-like operational records.
3. Payment state MUST NOT be inferred from browser success alone.
4. Provider webhooks MUST be verified and deduplicated.
5. Financial actions MUST be idempotent.
6. Payment, refund, dispute, payout, and adjustment states MUST remain explicit.
7. Operations staff MUST NOT directly set captured/paid settlement truth through database edits.
8. Unapproved merchant-of-record, payout timing, fee, take-rate, cancellation, refund, or claims rules MUST NOT be invented in implementation.

# 16. Client Authority

```text
Server/domain state        = authoritative
API query cache            = derived
PWA local cache            = derived
Offline draft              = uncommitted user work
Pending offline mutation   = uncommitted intent
Analytics state            = derived
```

Clients MUST distinguish uncommitted/pending state from server-confirmed state.

Client-side validation improves UX but does not replace backend validation.

Authentication does not equal authorization.

# 17. PWA Rules

Homeowner and Technician applications begin as PWAs.

1. Business rules remain server-side.
2. Client caches MAY be stale.
3. Service workers MUST NOT bypass authentication, authorization, policy, or audit.
4. Offline mutations MUST use stable operation IDs when replay is possible.
5. Server-side replay MUST reauthenticate, reauthorize, reevaluate applicable policy, and enforce version/conflict rules.
6. Sensitive data cached locally MUST be minimized and protected.
7. Sensitive media MUST NOT be indefinitely retained in client caches.
8. Client software version/build SHOULD be attached to requests/telemetry.
9. PWA update behavior MUST prevent stale incompatible clients from silently submitting unsafe mutations.
10. Core backend APIs MUST remain client-neutral for possible future native apps.

Technician offline intent SHOULD follow an envelope including concepts such as:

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

Possible server outcomes include:

- committed;
- conflict;
- rejected.

# 18. Offline Technician Evidence

Offline evidence handling MUST preserve explicit lifecycle state, for example:

```text
CAPTURED_LOCAL
UPLOAD_PENDING
UPLOADING
UPLOADED
ATTACHED_TO_WORK_ORDER
FAILED
```

A local file is not equivalent to durable uploaded evidence.

An uploaded object is not equivalent to evidence attached to the authoritative work order.

# 19. Operations

1. Operations is part of the system architecture, not an afterthought.
2. Human intervention MUST occur through authorized application/domain operations.
3. Operations tooling MUST NOT bypass owning-domain invariants through direct database writes.
4. Queue assignment does not automatically grant domain authority.
5. High-impact manual actions MUST be auditable.
6. Automation failures that need human handling SHOULD become durable operational work.
7. Unified timelines may aggregate derived data but are not new systems of record.

# 20. Security and Privacy

1. Authentication provider selection MAY be specialized, but Fixora owns business authorization.
2. Authorization MUST be enforced server-side.
3. Sensitive media and documents MUST be private by default.
4. Signed URLs MUST be scoped and time limited.
5. Secrets MUST NOT be committed or exposed to browser bundles.
6. Privileged applications MUST use stronger controls where appropriate.
7. Logs, analytics, and telemetry MUST avoid unnecessary sensitive content.
8. Data classification and retention MUST be explicit.
9. Privacy export/deletion MUST respect domain ownership and legal/retention constraints.
10. Security controls at Cloudflare do not replace application authorization.

# 21. Audit

Material or privileged actions SHOULD record:

- actor type/id;
- request/correlation identifiers;
- action;
- target;
- reason where applicable;
- before/after or relevant version references;
- policy/version context when relevant;
- timestamp;
- source application/service.

Audit records MUST be append-oriented and MUST NOT be casually mutable.

# 22. Observability

Every deployable MUST expose enough telemetry to answer:

- Is it healthy?
- Is it ready?
- What failed?
- How long did it take?
- Which request/workflow caused it?
- Is there a queue/backlog?
- Is an integration degraded?
- Is human intervention required?

Correlation context SHOULD span:

```text
client -> API -> transaction -> outbox -> worker -> provider/integration
```

Logs alone are not sufficient for critical asynchronous backlog detection.

# 23. Reliability and Failure Semantics

Fail closed for conditions such as:

- authentication/authorization;
- consent where required;
- high-risk safety;
- hard eligibility;
- scope approval;
- critical financial actions.

Continue safely for non-authoritative or recoverable capabilities such as:

- analytics;
- noncritical recommendation;
- attribution;
- review requests.

Use human fallback for conditions such as:

- AI uncertainty;
- matching exceptions;
- credential exceptions;
- payment exceptions;
- scope disputes;
- claims/complaints.

Ambiguous external outcomes MUST remain ambiguous until reconciled.

Examples:

- payment timeout != captured;
- AI timeout != diagnosis;
- job-offer race != assignment;
- signed upload URL issued != upload completed;
- notification queued != delivered.

# 24. Growth and Engagement

Growth determines concepts such as WHO / WHY / WHEN.

Engagement owns delivery mechanics such as HOW.

Promotional delivery MUST recheck applicable consent, preference, suppression, and frequency policy immediately before delivery.

An LLM MUST NOT independently decide whom Fixora is legally or operationally allowed to contact.

# 25. Search and Analytics

1. Search is derived and eventually consistent.
2. Search MUST NOT become authoritative business truth.
3. Analytics MUST NOT mutate transactional truth.
4. Analytical data SHOULD preserve source/event references for traceability.
5. Metric definitions SHOULD be versioned when semantics matter.
6. Experiment assignments SHOULD be deterministic where required.

# 26. Geospatial Data

Fixora MAY use concepts such as:

- country;
- state;
- market;
- service region;
- community;
- geocell.

Geospatial projections MAY support matching, density, routing, analytics, and campaigns, but eligibility and authoritative service boundaries remain policy/domain-owned.

# 27. Deployment Baseline

Initial code deployables:

```text
homeowner-web
technician-web
operations-web
contractor-web
management-web
fixora-api
fixora-worker
fixora-ai-worker
```

Infrastructure resources:

```text
PostgreSQL
Redis
Cloudflare R2
```

Railway projects:

```text
Fixora Development
Fixora Staging
Fixora Production
```

Cloudflare provides edge capabilities such as DNS, TLS, WAF, CDN, Turnstile, and R2.

# 28. Repository Baseline

Use one monorepo.

Five client applications plus three backend deployables live in the same repository.

The monorepo enables atomic vertical changes across:

- client;
- API;
- domain;
- event;
- migration;
- tests;
- documentation.

Repository splitting requires an ADR and evidence.

# 29. Testing Business Invariants

Tests MUST verify architecture and business correctness, not only happy-path code coverage.

Where applicable include:

- state-machine tests;
- invariant tests;
- authorization-negative tests;
- policy tests;
- idempotency tests;
- concurrency tests;
- event/outbox tests;
- duplicate-consumer tests;
- API contract tests;
- migration tests;
- failure/retry tests;
- end-to-end journey tests.

# 30. Architecture Tests

CI SHOULD enforce rules such as:

- no forbidden cross-domain imports;
- no direct cross-domain repositories;
- no provider SDKs in domain/application layers where prohibited;
- no unregistered canonical event contracts;
- no circular domain dependencies;
- no accidental browser import of server-only secrets/modules;
- no undocumented architecture boundary bypass.

# 31. ADR Rule

An ADR is required for material changes such as:

- creating a new service;
- adding a new database technology;
- adding a new queue/event technology;
- changing domain ownership;
- splitting repositories;
- changing the event-delivery model;
- introducing a workflow engine;
- introducing a dedicated search/graph/warehouse technology;
- changing regional deployment architecture;
- material security/auth architecture changes;
- materially breaking API/event version strategy.

Implementation code MUST NOT silently make these decisions.

# 32. Source-of-Truth Hierarchy

When artifacts conflict, apply this hierarchy:

1. Founder/legal/commercial approved decisions.
2. Architecture Constitution.
3. Day-4 Target Architecture.
4. Approved ADRs that explicitly supersede prior architecture.
5. Initial Deployment Specification.
6. Client & Experience Architecture Standard.
7. Domain Architecture Specifications.
8. Data / Event / API / Security / Operations standards.
9. Application Specifications.
10. Master Requirements Catalog.
11. Detailed Requirement.
12. Claude Implementation Prompt.
13. Code comments and local notes.

A lower-level artifact MUST NOT silently override a higher-level artifact.

# 33. Explicitly Unresolved Decisions

Until approved, implementation MUST NOT invent final values/choices for matters such as:

- merchant of record;
- payment provider;
- take rate;
- refund/cancellation policy;
- payout timing;
- insurance requirements;
- background-check requirements;
- trade credential thresholds;
- DIY eligibility thresholds;
- AI auto-approval thresholds;
- retention durations;
- initial launch markets/trades;
- membership pricing/benefits;
- claims/remediation policy;
- final identity provider;
- final observability provider;
- final warehouse/search/workflow providers.

The architecture SHOULD preserve replaceability where these choices remain open.

# 34. Claude Rule

> **No code may violate this Architecture Constitution.**

Claude MUST implement approved requirements inside approved architecture.

If a requirement appears to require violating this Constitution, Claude MUST surface the conflict and propose an ADR or requirement correction rather than silently changing the architecture.
