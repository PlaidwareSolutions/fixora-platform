# FIX-PLAT-002 - Structured logging and correlation context

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 08 of 41  
**Priority:** P0  
**Owner:** platform/observability  
**Dependencies:** FIX-PLAT-001, FIX-PLAT-003  
**Required reading:** API & Contract Specification, Canonical Event Architecture

## Business Objective

Implement structured logging and correlation/causation context across HTTP and async boundaries.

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

- [x] AC-01: A test flow preserves correlation context.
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

**Implemented:** 2026-09-29 on branch `req/FIX-PLAT-002`, created from `main` commit `317d3e0`.
Phase 1 plan approved 2026-09-29 with amendments: decisions S-1 to S-16 as amended (S-5, S-6,
S-7, S-9, S-10, S-11 and S-14 changed at review, S-12 dropped) and the guardrails G1 to G7.
Implemented and verified on the branch on 2026-09-29 with the status IN_PROGRESS. The Phase 4
completion report was reviewed and approved on 2026-09-29, including the seven documented
implementation deviations; per S-16 the status was then transitioned to DONE and the boxes above
ticked after verifying each against the evidence, after that approval and before the ID-first
implementation commit, so the implementation commit carries the DONE record. At the moment this
record was prepared the implementation commit was still pending, as were the pull request and the
merge to `main`. The co-founder progress report is not updated on this branch and counts this
requirement only after merge, through the post-merge process of Operating Manual section 24; the
next eligible requirement is derived mechanically from merged-`main` evidence by the progress
tooling after that reconciliation, not asserted here.
**Evidence:** `docs/implementation/FIX-PLAT-002-plan.md` (approved decisions as amended and
guardrails, files, public API, log schema, correlation model, identity mapping, error integration,
redaction boundary, safety bounds, sink failure behaviour, commands and results, failure-path
evidence, deviations, unresolved findings, follow-ups).

| Criterion | Evidence                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| AC-01     | `flow.test.ts`: a simulated inbound request carrying a client journey, `createRequestContext`, `runWithContext`, nested `await`, timer and `extendContext` work, `continueCorrelation` into a carrier, and a separate worker unit; every API line carries `request_id` and `correlation_id`, the worker lines carry the same `correlation_id`, `causation_id` equal to the request's `request_id` and the job identifiers, an unrelated line between them carries no identifier, and two concurrent requests keep their own identifiers on every line; `async-context.test.ts` proves propagation through `await`, `setTimeout`, `setImmediate`, `queueMicrotask` and `Promise.all` and isolation between concurrent units; a live probe of the built output against the real stdout sink reproduced the flow in NDJSON |
| AC-02     | No service, database, queue, endpoint, event, job, vendor, transport, environment variable, policy threshold, feature flag, ownership change or ADR trigger; the package sits beneath the domains and imports none (`ARCH_FOUNDATION_DOMAIN_IMPORT` passes); no architecture-test rule, constant or allowlist changed; `@fixora/platform-config`, `@fixora/platform-errors` and `packages/observability` untouched; nothing wired; `no-console` respected |
| AC-03     | 69 tests including the negative paths of record section 2.6: a nested `SecretValue` never reveals, credential key names, `Bearer`/`Basic` values and URL user-info are redacted, an `AppError` cause, an original unknown-error message, class name and stack are never serialised, reserved structural fields cannot be overridden by a call, a binding or a context, a throwing sink and a throwing `onSinkError` hook cannot escape, hostile proxies, throwing getters and circular values cannot crash a log call, an oversized inbound identifier is refused and reported, an invalid context or binding fails fast; plus the live probe attempting the same leaks against the built output, not committed |
| AC-04     | `pnpm lint` (34 validator rules, 36 packages, 40 tasks), `format:check`, `typecheck` (38 tasks), `test` (220 tooling tests, 255 package tests), `test:architecture` (9 suite tests, 0 violations over 36 packages), `build` (34 tasks) exit 0; `pnpm install --frozen-lockfile` exit 0; `git diff --check` clean |
| AC-05     | Package README, `platform/README.md`, root README, `apps/api`, `apps/worker`, `apps/ai-worker` and `platform/errors` READMEs updated; canonical package snapshot 36; lockfile gains one importer and no external dependency; no environment template change (S-12 dropped); no `contracts/` artifact; no secret or credential anywhere |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                          |

Empty Turborepo runs (`test:integration`, `test:contract` and `test:e2e` execute only the upstream
builds) remain "0 tasks executed / not yet applicable". `db:validate`, `contracts:validate` and
`events:validate` are still undefined and owned by FIX-DATA-002, FIX-API-002 and FIX-EVT-001.

**Unresolved findings recorded, none resolved here:** the identity key names differ between
Day-4 section 38 and Initial Deployment Specification section 45 (V1; the specification's names
are used); `packages/observability` and `platform/observability` are two homes for observability,
the former reserved for FIX-OBS-002 (V3); the Master Requirements Catalog lists owner `platform`
and no dependency while this requirement states `platform/observability`, FIX-PLAT-001 and
FIX-PLAT-003 (V4); Workspace Specification section 6 is silent on the `platform -> platform` and
`platform -> packages` edges this package exercises at runtime (V5, extending R6 of FIX-PLAT-003);
the execution manifest cites requirement and prompt paths in a form that does not match the
repository layout (V6); the per-request field names differ between API & Contract Specification
section 29 and Initial Deployment Specification section 46 (V7, FIX-API-001); whether an inbound
identifier is trusted, normalised or replaced is unspecified and is FIX-API-001's (V8); how much
of an error's cause a server log may carry is unspecified, and by decision this logger emits none
of it (V9); the worker and AI-worker bootstrap remains unowned (V10); the progress checker is
stale on `main` by design between a merge and the next reconciliation (V11); R1, R2 and R9 of
FIX-PLAT-003 stay open; `@fixora/validation` remains unowned.
