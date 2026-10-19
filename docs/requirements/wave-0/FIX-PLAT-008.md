# FIX-PLAT-008 - Provider adapter conventions

**Status:** DONE

**Wave:** 0 - Platform Foundation  
**Sequence:** 18 of 41  
**Priority:** P0  
**Owner:** platform/adapters  
**Dependencies:** FIX-REPO-003  
**Required reading:** Architecture Constitution, Ecosystem Domain Specification

## Business Objective

Define provider adapter conventions and test fakes.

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

- [x] AC-01: A provider can be substituted without domain/controller SDK coupling.
- [x] AC-02: Architecture Constitution remains satisfied.
- [x] AC-03: A deliberate violation/failure relevant to this requirement is caught by automated validation/test.
- [x] AC-04: Applicable root CI/build checks are green.
- [x] AC-05: Config/contracts/manifests/docs are updated with no committed secret.
- [x] AC-06: Completion report records files, tests, config, security/observability and open decisions.

### Phase 2 acceptance evidence

See the implementation/verification report in `docs/implementation/FIX-PLAT-008-plan.md` §12 and
PR #50, merged as `4d83bd1abe5e9e619a5add6728f8b8892472cec4` on 2026-10-19 UTC
(2026-10-18 America/Chicago). Final-head run
[39200091660](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39200091660)
at `4ecb0e8bf054c0065dfc020274315c77717361ed` passed all
applicable root checks on pinned Node/pnpm: 147 adapter tests, 270 scanner tests, 18 architecture
assertions, existing workspace suites, 48 real PostgreSQL integration tests, builds and browser
bundle checks. Engineering-control run 39200091633 also passed at that same final head.
The merged main tree equals the tested final-head tree. Contract validation scripts absent
from this repository are disclosed, not treated as passing coverage. The existing database and
Claude worker remain unchanged; no vendor, deployment, new business port, schema or retry policy
is selected. This formal completion record is prepared from updated main after the actual
implementation merge, under the human's separate completion/progress authorization. The original
implementation branch did not claim merged completion. The progress report is reconciled from
main after this DONE record merges; no next requirement or Claude worker is authorized to start.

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

- [x] Acceptance criteria pass.
- [x] Applicable lint/typecheck/architecture/unit/integration/contract/migration/build checks pass.
- [x] Contracts/manifests/environment examples are current.
- [x] Security, observability and failure behavior are explicit.
- [x] No hidden architecture/commercial decision was introduced.
