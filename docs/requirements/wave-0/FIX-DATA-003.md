# FIX-DATA-003 - Repository transaction foundation

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 11 of 41  
**Priority:** P0  
**Owner:** data  
**Dependencies:** FIX-DATA-002, FIX-REPO-004  
**Required reading:** Data Architecture Specification, Architecture Constitution

## Business Objective

Implement transaction/repository infrastructure for atomic state + outbox + audit.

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

- [x] AC-01: Commit/rollback is atomic across those records.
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

**Implemented:** 2026-09-30 on branch `req/FIX-DATA-003`, created from `main` commit `a559191`.
Phase 1 plan approved 2026-09-30 with decisions S1 to S18 as amended by the human reviewer
(amendments A to P) and recorded in `docs/implementation/FIX-DATA-003-plan.md` section 1.3.
Implemented on the branch on 2026-09-30 with the status IN_PROGRESS; verified (Phase 3) on
2026-09-30 with the status IN_PROGRESS; the Phase 4 completion report was returned on 2026-09-30
with the status IN_PROGRESS. The human reviewer approved that report on 2026-09-30, including the
seven documented deviations of the implementation record section 2.8. Per S18 the status was then
transitioned to DONE, with the boxes above ticked after verifying each against the existing
Phase 3 evidence, only after that approval and before the ID-first implementation commit
`FIX-DATA-003 implement repository transaction foundation`, so the implementation commit carries
the DONE record. At the time of this record the implementation commit has not yet occurred, and
the push, the pull request, the merge to `main` and the post-merge progress reconciliation of
Operating Manual section 24 are pending. The co-founder progress report is not updated on this
branch and counts this requirement only after merge.
**Evidence:** `docs/implementation/FIX-DATA-003-plan.md` (approved decisions and amendments,
files, public API, transaction protocol, explicit qualification, parameter and JSON model, error
definitions and mappings, commit-unknown semantics, seam changes, repository convention,
architecture rule and its limits, logging and security, integration-test safety, commands and
results, live probes, deviations, findings, hand-offs).

| Criterion | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01     | `Database.transaction(fn)` runs one unit of work on one pooled connection: `BEGIN`, `SET LOCAL search_path = ''`, the callback's statements, then `COMMIT` or `ROLLBACK`. Against a real PostgreSQL 16.14 the transaction suite proved that a domain row (`service` probe table) and a platform row (`platform` probe table) commit together and the callback's value returns, that a throwing callback rolls both back with the thrown value propagated unchanged, that a swallowed statement failure is never committed, that a deadlock yields one retryable failure and one commit, and that two transactions contending with `FOR UPDATE` both commit in lock order |
| AC-02     | No new package, dependency, table, migration, service, ORM, query builder, role, grant, policy, endpoint, event, job, ownership change, environment variable or ADR trigger; `pnpm-lock.yaml` and `pnpm-workspace.yaml` unchanged; migrations `0001`, the runner and the CLI untouched; the public API exposes no pool, client, connection, driver, fake, standalone query or repository; repositories stay domain-private by convention; the architecture suite passes with 0 violations and gains `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`, a static guard; secrets stay `SecretValue` to the driver boundary and are refused as parameters |
| AC-03     | 85 new unit tests and 17 real-PostgreSQL tests including the negative paths: a swallowed statement failure is rolled back and thrown instead of committed; a `COMMIT` whose reply never arrives is `DATABASE_COMMIT_UNKNOWN`, not retryable, with the connection discarded; a `COMMIT` the server answers with `ROLLBACK` is a failure; an escaped `Transaction` is a `TypeError` that touches no connection; an unqualified table name fails; a unique violation, a deadlock, an aborted transaction, a dead connection and an unreachable server map to their codes with no key value, SQL, parameter, URL or driver text anywhere; objects and a `SecretValue` are refused as parameters and inside `jsonParam`; a foreign-schema repository fixture fails `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` and a live probe in a real domain failed the root command; an unmarked schema refuses probe-table creation and cleanup |
| AC-04     | `pnpm install --frozen-lockfile` (exit 0, lockfile unchanged), `pnpm lint` (34 rules, 37 packages, 42 tasks), `format:check`, `typecheck` (40 tasks), `test` (220 tooling, 606 package), `test:architecture` (10 tests, 0 violations), `db:validate` (1 migration), `build` (35 tasks), `workspace:test` (220), `DATABASE_URL=... pnpm test:integration` (41 tests: 9, 15, 17) and `git diff --check` exit 0; without `DATABASE_URL` the three suites fail closed (exit 1, 41 skipped) |
| AC-05     | No configuration, template, Turborepo, CI, Railway, deployment or bootstrap change; package description, package README, `platform/README.md`, root README, `domains/README.md`, `tests/README.md`, `tests/architecture/README.md` and the three backend app READMEs updated; the validator and its snapshot untouched; no secret or credential anywhere; the co-founder report, catalog and specifications untouched |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Empty Turborepo runs (`test:contract`, `test:e2e`) remain "0 test tasks executed / not yet
applicable" (the tasks reported are upstream builds). `contracts:validate` and `events:validate`
are still undefined and owned by FIX-API-002 and FIX-EVT-001.

**Unresolved findings recorded, none resolved here beyond the stated extent:** T1 to T11 of the
implementation record (catalog metadata, the enforcement-timing wording, isolation level, nesting
and savepoints, a non-transactional read, SQL from applications and platform packages and a
`Transaction` in a public contract, database-level role enforcement, the inherited driver type
parsing, a public test double, statement metrics and post-commit hooks, the DATA-001 suite and a
leftover probe sequence); D3 recorded as resolved only to the extent of the merged DATA-001 and
DATA-002 decisions plus this requirement's query and transaction choice; M2 not resolved; D1 to
D11, M1 to M13, R1, R2, R9, V1 to V11 and every earlier finding unchanged. Hand-offs: FIX-ID-001
and the domain foundations implement the first repositories on this foundation and decide M2 and
the test-double question; FIX-EVT-002, FIX-SEC-003, FIX-API-003 and FIX-PLAT-006 add their
`platform` tables as migrations `0002` onwards and write them through the same `Transaction`;
FIX-API-004 builds the expected-version convention on `rowCount`; FIX-OBS-002 owns statement
metrics; FIX-API-001 and the worker bootstrap owner open and close the handle.
