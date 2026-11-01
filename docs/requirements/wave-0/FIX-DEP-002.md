# FIX-DEP-002 - Create Railway Staging project and ten resources

**Status:** READY  
**Wave:** 0 - Platform Foundation  
**Sequence:** 39 of 41  
**Priority:** P0  
**Owner:** deployment  
**Dependencies:** FIX-DEP-001, FIX-DEP-005  
**Required reading:** Railway + Cloudflare Deployment Manifest

## Business Objective

Create isolated Railway Staging topology matching Development.

This foundation must be reusable by later business requirements without introducing unapproved product, legal, commercial or distributed-systems decisions.

## Preconditions

- Listed dependencies are complete or their public contract is explicitly frozen.
- Claude has the Architecture Constitution, Build System Reference and Engineering Operating Manual.
- No new repository, deployable, database, queue technology or domain ownership is introduced unless this requirement explicitly calls for it.

## Trigger

Begin when this requirement reaches its sequence position and prerequisite checks are green.

## Primary Flow

1. Read required sources and this requirement.
2. Produce the pre-code plan required by the Engineering Operating Manual.
3. Identify files/packages, contracts, configuration and tests.
4. Implement the smallest coherent foundation.
5. Add automated validation and a relevant failure-path test.
6. Run all applicable repository checks.
7. Update manifests/contracts/environment examples where affected.
8. Report completion evidence and ADR/open-decision needs.

## Alternative Flows

- If a library/vendor is not fixed, prefer an interface and test fake. Make a concrete selection only when Wave 0 is explicitly responsible for it.
- If a choice materially constrains future architecture, document it through ADR.

## Failure Flows

- Material architecture conflict: stop the affected portion and raise it.
- Destructive migration, secret exposure or unsafe production action: fail closed.
- External dependency unavailable: surface explicit failure; never convert ambiguity to success.

## Owned / Referenced Entities

No business aggregate is created merely by this foundation. Any platform record introduced is owned by the platform capability named above.

## State Transitions

No business state-machine transition is introduced. Infrastructure lifecycle states must be explicit when retry/failure exists.

## Business Rules / Invariants

- One authoritative owner per business entity.
- No cross-domain table writes or repository/infrastructure imports.
- 13 domains remain logical modules in the initial modular monolith.
- Redis/cache/service-worker state is not authoritative.
- Vendor SDKs stay behind adapters.
- Secrets never enter source control/browser bundles.
- Do not hardcode unresolved founder/legal/commercial thresholds.

**Hand-off from FIX-DEP-004 (owner-confirmed 2026-11-01, OD-DEP-004-07):** this requirement adds
`deploy/cloudflare/staging.json` and the Staging custom domains (FIX-DEP-004 D1 and its OD-07); the
Staging routing proof is FIX-DEP-007's. The Staging hostnames are `fixora-staging-<role>.nawazcoded.me`
under the temporary zone (owner's answer of 2026-11-01), bound under the owner's Staging acceptance
OD-DEP-002-01 (option A, 2026-11-01), which holds while Staging holds synthetic data only. See
`docs/implementation/FIX-DEP-002-plan.md` D7 and D8.

## Policy Decisions

Do not invent policy thresholds. Use version-aware policy/configuration interfaces when relevant.

## Authorization

Any HTTP/admin/privileged surface introduced must deny by default and enforce server-side authorization.

## API Contracts

If an externally observable HTTP contract is introduced or changed, keep it under `/api/v1`, use the standard error envelope and update OpenAPI. Otherwise no business endpoint is required.

## Events Published / Consumed

Use only registered canonical events with the standard envelope. Critical state-change events use the transactional outbox. Consumers are idempotent under at-least-once delivery.

## Background Jobs

Use `fixora-worker` for general async work and `fixora-ai-worker` only for AI/media specialization. BullMQ/Redis coordination is non-authoritative.

## Data Changes

All changes are source-controlled. Platform tables belong in `platform`; business schemas remain domain-owned. Use expand/migrate/contract for changes requiring deployment compatibility.

## R2 Objects

Objects are private by default. Signed access is authorized by the API; no permanent public URL is business authority.

**Hand-off from FIX-DEP-005 (owner-confirmed 2026-11-01, OD-DEP-005-06 option A):** the Staging R2
bucket `fixora-staging-private`, its configuration `deploy/cloudflare/r2/staging.json` and its
bucket-scoped runtime token are created by FIX-DEP-005, ahead of this requirement, so that the
two-way isolation from Development is proven there (its AC-01). This requirement adopts that bucket and file
rather than creating another; no R2 key reaches the Staging Railway environment until a service
composes the storage section (OD-DEP-005-05). FIX-DEP-007 carries the Staging signed-upload smoke.
See `docs/implementation/FIX-DEP-005-plan.md` D1 and D10.

## Redis Usage

Only BullMQ, short-lived cache, locks and ephemeral coordination. Define namespace/TTL/ownership.

## Idempotency and Concurrency

Externally retryable mutations/async effects require stable dedupe/idempotency. Concurrent mutations use transactions, uniqueness, locks or expected-version semantics deliberately.

## Audit Requirements

Privileged/security/material configuration changes are auditable. Telemetry does not replace audit.

## Observability

Include structured failure information and service/environment/version context. Async work exposes backlog/retry/failure visibility.

## Security / Privacy

Least privilege, input validation, secret separation and data minimization are mandatory. Do not log tokens, credentials or unnecessary sensitive content.

## Offline / Realtime

No offline business authority is introduced. Realtime transport is derived; reconnect must allow authoritative refetch.

## Ops Fallback

Unrecoverable foundation failures must be observable/diagnosable. No direct-database operational bypass.

## Acceptance Criteria

- [ ] AC-01: Staging shares no secrets/data with Development.
- [ ] AC-02: Architecture Constitution remains satisfied.
- [ ] AC-03: A deliberate violation/failure relevant to this requirement is caught by automated validation/test.
- [ ] AC-04: Applicable root CI/build checks are green.
- [ ] AC-05: Config/contracts/manifests/docs are updated with no committed secret.
- [ ] AC-06: Completion report records files, tests, config, security/observability and open decisions.

## Test Requirements

- Unit: pure validation/error/adapter behavior introduced here.
- Integration: real infrastructure boundary where practical.
- Contract: OpenAPI/event/config/schema contracts when affected.
- E2E: lightweight smoke only when this creates a deployable/cross-process foundation.
- Failure: at least one meaningful negative path.

## Out of Scope

- Wave 1+ business journeys.
- Production Railway project creation (`FIX-DEP-003`, Wave 11).
- Thirteen microservices.
- Unapproved infrastructure.
- Final commercial/risk thresholds.

## Open Decisions

Only implementation choices genuinely delegated to Wave 0 may be decided. Material deviations require ADR.

## Definition of Done

- [ ] Acceptance criteria pass.
- [ ] Applicable lint/typecheck/architecture/unit/integration/contract/migration/build checks pass.
- [ ] Contracts/manifests/environment examples are current.
- [ ] Security, observability and failure behavior are explicit.
- [ ] No hidden architecture/commercial decision was introduced.
