# FIX-PLAT-001 - Typed configuration and environment validation

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 06 of 41  
**Priority:** P0  
**Owner:** platform/config  
**Dependencies:** FIX-REPO-003  
**Required reading:** Data Architecture, API & Contract Specification

## Business Objective

Implement typed fail-fast configuration with server/public separation.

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

- [x] AC-01: Missing required config fails safely and browser config cannot contain server secrets.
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

**Implemented:** 2026-09-29 on branch `req/FIX-PLAT-001`, created from `main` commit `99b268a`.
Phase 1 plan approved 2026-09-29 with decisions S-1 to S-8 and guardrails G1 to G8. Implemented and
verified on the branch on 2026-09-29 with the status IN_PROGRESS. The Phase 4 completion report was
reviewed and approved on 2026-09-29; per S-8 the status was then transitioned to DONE and the boxes
above ticked after that review and before the ID-first implementation commit, so the implementation
commit carries the DONE record. Merge to `main` through a pull request is pending. The co-founder
progress report is not updated on this branch and counts this requirement only after merge, through
the post-merge process of Operating Manual section 24.
**Evidence:** `docs/implementation/FIX-PLAT-001-plan.md` (approved decisions and guardrails,
files, public API, dependency graph, commands and results, failure-path evidence, deviations,
unresolved findings, follow-ups).

| Criterion | Evidence                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| AC-01     | `loadServerConfig({ source: {} })` throws one `ConfigError` naming all four missing runtime keys (`CONFIG_MISSING`), in tests and in a live probe of the built output; a public section cannot declare a key without the `PUBLIC_` prefix (`CONFIG_PUBLIC_KEY_PREFIX`) or a secret field (`CONFIG_PUBLIC_SECRET`), at compile time and at runtime; `loadPublicConfig` emits only declared `PUBLIC_*` keys, so `DATABASE_URL`, `AUTH_PROVIDER_SECRET`, `SERVICE_NAME` and `APP_ENV` present in the same source never appear in the public configuration; the `/public` entry point exports no server API (exact export list asserted) |
| AC-02     | No service, database, queue, endpoint, event, job, vendor SDK, provider field, policy threshold, feature flag, ownership change or ADR trigger; the package sits beneath the domains and imports none (`ARCH_FOUNDATION_DOMAIN_IMPORT` passes); secrets stay in runtime configuration, redacted, never in a browser bundle; configuration, policy and flags remain distinct (Constitution sections 13, 14, 20, 23) |
| AC-03     | 52 tests including the negative paths of record section 2.6: every missing key reported together, empty string as missing, malformed values with the expected shape and never the value, a malformed secret never echoed, public-prefix and public-secret rejection, server-section `PUBLIC_` rejection, duplicate section and key, frozen results; plus three live probes, fully removed |
| AC-04     | `pnpm lint` (34 rules, 34 packages, 35 tasks), `format:check`, `typecheck` (33 tasks), `test` (220 tooling tests, 139 package tests), `test:architecture` (9 suite tests, 0 violations), `build` (32 tasks) exit 0; `pnpm install --frozen-lockfile` exit 0; `git diff --check` clean |
| AC-05     | Nine `.env.example` templates name `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` and `PUBLIC_APP_ENV` with comments and empty assignments; package, platform, apps, root and eight per-app READMEs updated; canonical package snapshot 34; lockfile gains one importer and no external dependency; no catalog pin, secret or credential anywhere |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                          |

Empty Turborepo runs (`test:integration`, `test:contract` and `test:e2e` execute only an upstream
build) remain "0 tasks executed / not yet applicable". `db:validate`, `contracts:validate` and
`events:validate` are still undefined and owned by FIX-DATA-002, FIX-API-002 and FIX-EVT-001.

**Unresolved findings recorded, none resolved here:** the startup call sites belong to FIX-API-001
(`fixora-api`), to the unowned worker and AI-worker bootstrap gap recorded by FIX-REPO-002, and to
the client requirement that first consumes a public value (which also owns browser delivery); the
browser import gate for the server entry belongs to FIX-SEC-001; Next.js still inlines
`NEXT_PUBLIC_*` at build time, which the templates say must not be relied on; the Workspace
Specification section 6 lists neither `platform -> packages` nor a platform package naming
convention (the package has no runtime dependency on `packages/*`; `@fixora/platform-<dir>` is
recorded in `platform/README.md`); the Master Requirements Catalog lists owner `platform` and no
dependency while this requirement states `platform/config` and FIX-REPO-003; `@fixora/validation`
remains unowned; `turbo.json` declares no environment variable because no build task reads one.
