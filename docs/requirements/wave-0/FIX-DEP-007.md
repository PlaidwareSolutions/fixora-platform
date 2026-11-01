# FIX-DEP-007 - CD staging promotion and smoke checks

**Status:** IN_PROGRESS  
**Wave:** 0 - Platform Foundation  
**Sequence:** 40 of 41  
**Priority:** P0  
**Owner:** cd  
**Dependencies:** FIX-DEP-002, FIX-DEP-004, FIX-DEP-006, FIX-OBS-001  
**Required reading:** Deployment Manifest, Claude Engineering Operating Manual

## Business Objective

Implement Staging promotion/deployment and smoke checks.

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

**Hand-offs to this requirement (owner-confirmed, recorded by FIX-DEP-002 D10):**

- **Staging routing proof** (from FIX-DEP-004 D1, OD-DEP-004-07 confirmed 2026-11-01): the bound
  Staging hosts `fixora-staging-<role>.nawazcoded.me` route only to their intended services over TLS,
  proven by FIX-DEP-002's binding and smoked here.
- **Staging signed-upload smoke** (from FIX-DEP-005 D1, OD-DEP-005-06 option A, 2026-11-01): a
  signed upload to `fixora-staging-private` through the Staging API, once a service composes the
  storage section (Deployment Manifest DoD "R2 signed upload works").
- **Release order and the release pre-deploy step** (finding M13, from FIX-DEP-001 D8): the order of
  migrations, API and workers on a release, replacing the `fixora-api` pre-deploy migration
  bootstrap that Development and Staging run as a non-production interim.

**Deploy trigger in force until this requirement sets its own** (FIX-DEP-002 D6, proposed there and
answered by the owner as OD-DEP-002-03 on 2026-11-01): Staging redeploys every `main` commit once CI
passes, as Development does, and each redeploy runs the pre-deploy migrations against Staging. This
requirement may replace it with promotion.

**How this requirement resolves them** (`docs/implementation/FIX-DEP-007-plan.md`; the owner's
answers of 2026-11-01, "recommended on all"):

- Deploy trigger: kept; promotion is that path (D1).
- Release order and the release pre-deploy step: the `fixora-api` pre-deploy step stays the
  Development and Staging release step (OD-DEP-007-01 (a)), gated on the worker side by the
  migration gate `Database.awaitMigrations` (D4); the single database login is extended for
  Development and Staging until FIX-DEP-008 delivers the separate migration credential, and no
  later than the first Production release (OD-DEP-007-01 (b)), and only while Staging holds
  synthetic data: the acceptance ends if production-derived or real personal data enters Staging, a
  restore of a non-synthetic backup included (FIX-DATA-006's restore drill relies on the same
  acceptance). The web clients redeploying with
  the API is a recorded deviation for the test environments (OD-DEP-007-03). Written in
  `deploy/railway/README.md`.
- Staging routing proof: check (4) of `scripts/railway/smoke.mjs`; its live output is the closure
  evidence (D11).
- Staging signed-upload smoke: assigned by the owner to FIX-HO-005 (Guided video capture and upload,
  Wave 1), which adds the upload check to the smoke (OD-DEP-007-04); FIX-DEP-002 section 2.2's
  bucket-level `r2.mjs prove` result stands as interim evidence.

**Closure:** this file merges at `IN_PROGRESS` with AC-01 open; a closure pull request carrying the
post-merge smoke output for Staging and Development sets DONE and ticks AC-01 (D11).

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

- [ ] AC-01: Mainline build deploys to Staging with safe migration ordering and smoke proof.
- [x] AC-02: Architecture Constitution remains satisfied.
- [x] AC-03: A deliberate violation/failure relevant to this requirement is caught by automated validation/test.
- [ ] AC-04: Applicable root CI/build checks are green.
- [x] AC-05: Config/contracts/manifests/docs are updated with no committed secret.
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
