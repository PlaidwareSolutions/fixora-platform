# FIX-SEC-001 - Secret management and browser-bundle guardrails

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 12 of 41  
**Priority:** P0  
**Owner:** security  
**Dependencies:** FIX-PLAT-001  
**Required reading:** Deployment Manifest

## Business Objective

Create secret/environment conventions and automated leakage guardrails.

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

- [x] AC-01: Representative committed/browser secret leakage is rejected.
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

**Implemented:** 2026-10-01 on branch `req/FIX-SEC-001`, created from `main` commit `4352120`.
Phase 1 plan approved 2026-09-30 with amendments A to V. Implemented and verified on the branch on
2026-10-01 with the status IN_PROGRESS. The Phase 4 completion report was reviewed and approved on
2026-10-01, with deviation D-1 (the runtime assembly of credential-shaped fixtures in 14 platform
test files) explicitly approved; the status was then transitioned to DONE and the boxes above
ticked after that review and before the ID-first implementation commit, so the implementation
commit carries the DONE record. The commit, the pull request and the merge to `main` are pending.
The co-founder progress report is not updated on this branch; it counts this requirement only
after merge, through the post-merge process of Operating Manual section 24.
**Evidence:** `docs/implementation/FIX-SEC-001-plan.md` (approved decisions and amendments, files,
scanner, browser model and bundle-check design, commands and results, failure-path evidence, live
probes, deviations, unresolved findings, follow-ups).

| Criterion | Evidence                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| AC-01     | Committed leakage: `pnpm secrets:scan` rejects a tracked `.env` or key file, a template value or `NEXT_PUBLIC_` key, a private-key block, a credential-bearing connection URL and nine provider token formats, in temporary git repositories per code, with path, line and pattern name and never the value. Browser leakage: `ARCH_BROWSER_SERVER_IMPORT` rejects a browser-bound module importing the server configuration entry, the database package, a Node-preset package or a Node.js built-in, directly, transitively and through a `'use server'` module; `ARCH_BROWSER_ENV_READ` rejects `process.env`; `ARCH_CLIENT_BUILD_TIME_ENV` rejects `NEXT_PUBLIC_` keys and a `next.config` `env` property; `pnpm bundles:check` rejects server key names, `NEXT_PUBLIC_` and credential material in built output. Two live probes in `apps/homeowner` were rejected by the suite and by the bundle check and fully removed |
| AC-02     | No service, database, queue, endpoint, event, job, dependency, vendor SDK, provider field, policy threshold, feature flag, ownership change or ADR trigger; the rules enforce Constitution sections 14.6, 20.5 and 30; `pnpm test:architecture` passes with 13 tests and 0 violations; secrets stay in runtime configuration |
| AC-03     | 35 tooling tests and 38 architecture tests with a deliberate violation for every `SECRET_*`, `ARCH_BROWSER_*`, `ARCH_CLIENT_BUILD_TIME_ENV` and `BUNDLE_*` code, plus fail-closed cases: no git, an unreadable indexed file, missing build output, an unmappable import (`ARCH_SCAN_FAILED`) |
| AC-04     | `pnpm install --frozen-lockfile`, `lint` (42 tasks, scanner included), `format:check`, `typecheck` (40 tasks), `test` (255 tooling, 644 package tests), `test:architecture` (13 tests), `db:validate` (1 migration), `turbo run build --force` (35 tasks), `bundles:check` (5 clients), `workspace:test`, `secrets:scan`, `progress-site:test` (126) and `git diff --check` all exit 0 |
| AC-05     | `.env.example` header and nine READMEs updated; the eight app templates untouched; `package.json` gains `secrets:scan` and `bundles:check`; the validator's root-script list gains both; `turbo.json`, the lockfile, the workspace manifest and every catalog pin unchanged; no secret, token or credential anywhere; every credential-shaped fixture assembled at runtime |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                          |

Empty Turborepo runs (`test:contract` and `test:e2e` execute only upstream builds) remain "0 tasks
executed / not yet applicable"; the existing PostgreSQL integration suite was not applicable to
this implementation (no runtime database code changed) and was not run, because its safety contract
requires a dedicated scratch PostgreSQL named by `DATABASE_URL`, which was not available; without
one it fails closed with exit 1, and no passing result is claimed; `contracts:validate` and
`events:validate` are still undefined and owned by FIX-API-002 and FIX-EVT-001.

**Unresolved findings recorded, none resolved beyond the stated extent:** the catalog lists owner
`platform` and no dependency while this requirement states `security` and FIX-PLAT-001; the
browser import gate and the `NEXT_PUBLIC_*` enforcement handed over by FIX-PLAT-001 are resolved to
the extent of static analysis and post-build inspection, with documented limits; a value a server
component passes to a client component as a prop, an inlined build-time value without its key name,
third-party packages and git history are outside what the guardrails see; a dedicated migration
credential and per-schema database roles (findings M8, D4, T7) are documented as deployment
responsibilities and not provisioned, their recorded owners unchanged; third-party scanner
selection and CI wiring (FIX-DEP-006) remain outside delivered scope; the scanner reads the git
index, so unstaged files are scanned only once they are staged or committed; the worker and
AI-worker bootstrap and `@fixora/validation` remain unowned.
