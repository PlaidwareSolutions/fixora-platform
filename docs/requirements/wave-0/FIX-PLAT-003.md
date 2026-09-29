# FIX-PLAT-003 - Stable error taxonomy and error middleware

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 07 of 41  
**Priority:** P0  
**Owner:** platform/errors  
**Dependencies:** FIX-REPO-003  
**Required reading:** API & Contract Specification

## Business Objective

Implement stable application errors and standard API error envelope.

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

- [x] AC-01: Known errors map deterministically without leaking internals.
- [x] AC-02: Architecture Constitution remains satisfied.
- [x] AC-03: A deliberate violation/failure relevant to this requirement is caught by automated validation/test.
- [x] AC-04: Applicable root CI/build checks are green.
- [x] AC-05: Config/contracts/manifests/docs are updated with no committed secret.
- [x] AC-06: Completion report records files, tests, config, security/observability and open decisions.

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

## Implementation Record

**Implemented:** 2026-09-29 on branch `req/FIX-PLAT-003`, created from `main` commit `2c81727`.
Phase 1 plan approved 2026-09-29 with decisions S-1 to S-13 as amended (S-3 changed to an explicit
`category` property; S-4 and S-10 qualified) and the additional guardrails G1 to G7. Implemented
and verified on the branch on 2026-09-29 with the status IN_PROGRESS. The Phase 4 completion report
was reviewed and approved on 2026-09-29; per S-13 the status was then transitioned to DONE and the
boxes above ticked after that approval and before the ID-first implementation commit, so the
implementation commit carries the DONE record. At the moment this record was prepared the
implementation commit was still pending, as were the pull request and the merge to `main`. The
co-founder progress report is not updated on this branch and counts this requirement only after
merge, through the post-merge process of Operating Manual section 24.
**Evidence:** `docs/implementation/FIX-PLAT-003-plan.md` (approved decisions and guardrails,
files, public API and taxonomy model, dependency graph, commands and results, failure-path
evidence, deviations, unresolved findings, follow-ups).

| Criterion | Evidence                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| AC-01     | A definition fixes code, category, status, retryability and message for every occurrence (`defineError` returns a frozen definition; `AppError` takes all five from it and accepts no per-occurrence message). Eleven kinds of unknown thrown value, including an `Error` whose message carries a credential-looking connection string and a Proxy whose prototype trap throws, normalise to one identical `INTERNAL_UNEXPECTED` body; `JSON.stringify` of an `AppError` yields the public body only, never `cause`, the stack, the original message, the class name, the owner or the category; the envelope is reproduced literally from API & Contract Specification section 6. In tests and in live probes of the built output |
| AC-02     | No service, database, queue, endpoint, event, job, vendor SDK, provider or policy code, feature flag, environment variable, ownership change or ADR trigger; the package sits beneath the domains and imports none (`ARCH_FOUNDATION_DOMAIN_IMPORT` passes); no architecture-test rule, constant or allowlist changed; no HTTP framework selected; FIX-PLAT-001 untouched |
| AC-03     | 47 tests including the negative paths of record section 2.6: malformed codes, an unknown category, an unsupported status, a non-boolean retryable, blank message and owner, every field wrong at once, duplicate and forged catalog entries, non-JSON `details` at compile time, a per-occurrence message at compile time, blank or missing metadata refused before any envelope, extra metadata keys never copied, near-miss envelopes rejected, frozen results; plus seven live probes, not committed |
| AC-04     | `pnpm lint` (34 rules, 35 packages, 37 tasks), `format:check`, `typecheck` (35 tasks), `test` (220 tooling tests, 186 package tests), `test:architecture` (9 suite tests, 0 violations), `build` (33 tasks) exit 0; `pnpm install --frozen-lockfile` exit 0; `git diff --check` clean |
| AC-05     | Package README, `platform/README.md`, `apps/api/README.md` and the root README updated; canonical package snapshot 35; lockfile gains one importer and one workspace link, no external dependency; no `contracts/` artifact (FIX-API-002); no environment template change; no secret or credential anywhere |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                          |

Empty Turborepo runs (`test:integration`, `test:contract` and `test:e2e` execute only the upstream
`@fixora/test-utils` and `@fixora/shared-types` builds) remain "0 tasks executed / not yet
applicable". `db:validate`, `contracts:validate` and `events:validate` are still undefined and
owned by FIX-DATA-002, FIX-API-002 and FIX-EVT-001.

**Unresolved findings recorded, none resolved here:** the authoritative sources present the
twelve categories as code prefixes while their own examples carry none (R1; the explicit
`category` property keeps both representable); no category obviously covers rate limiting or
client-version gating (R2); the section 6 envelope carries no category, so how browser clients
obtain category semantics is open (R9, FIX-API-002 and specification governance); HTTP wiring and
framework selection are FIX-API-001 and identifier generation is FIX-API-001 and FIX-PLAT-002; the
Master Requirements Catalog lists owner `platform` and no dependency while this requirement states
`platform/errors` and FIX-REPO-003; Workspace Specification section 6 is silent on the
`platform -> packages` edge this package now exercises at runtime; the worker and AI-worker
bootstrap remains unowned; `@fixora/validation` remains unowned.
