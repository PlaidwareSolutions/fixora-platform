# FIX-DATA-002 - Migration framework and validation

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 10 of 41  
**Priority:** P0  
**Owner:** data  
**Dependencies:** FIX-DATA-001  
**Required reading:** Data Architecture Specification

## Business Objective

Establish source-controlled migrations and validation.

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

- [x] AC-01: Fresh migration apply and validation run from root commands.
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

**Implemented:** 2026-09-29 on branch `req/FIX-DATA-002`, created from `main` commit `2c7e4c7`.
Phase 1 plan approved 2026-09-29 with decisions S-1 to S-20 as amended and the additional
implementation guardrails recorded in `docs/implementation/FIX-DATA-002-plan.md` section 1.3.
Implemented on the branch on 2026-09-29 with the status IN_PROGRESS; verified (Phase 3) on
2026-09-29 with the status IN_PROGRESS. The Phase 4 completion report was reviewed and approved by
the human reviewer on 2026-09-30, including the nine documented deviations of the implementation
record section 2.8. Per S-19 the status was then transitioned to DONE, with the boxes above ticked
after verifying each against the evidence, after that approval and before the ID-first
implementation commit `FIX-DATA-002 ...`, so the implementation commit carries the DONE record.
At the time of this record the implementation commit SHA, the push, the pull request and the
merge to `main` are pending, and the post-merge progress reconciliation of Operating Manual
section 24 is pending. The co-founder progress report is not updated on this branch and counts
this requirement only after merge.
**Evidence:** `docs/implementation/FIX-DATA-002-plan.md` (approved decisions and amendments,
files, public API, migration architecture, `0001`, ledger, lock, file policy, validation rules,
logging, security, test safety, commands and results, CLI probes, deviations, findings,
hand-offs).

| Criterion | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-01     | `pnpm db:validate` (static, exit 0, `1 migration (0001..0001)`) and `pnpm db:migrate` (applies `0001_approved-schema-baseline.sql` to a fresh PostgreSQL 16.14: fourteen approved schemas, one `platform.schema_versions` row with the file's SHA-256; a rerun is a no-op; `pnpm db:migrate -- --plan` is non-mutating) run from the root commands, proven by the CLI probes and the 15-test real-PostgreSQL suite                                                    |
| AC-02     | No service, ORM, query builder, migration framework, dependency, table beyond the ledger, role, grant, extension, index, trigger, function, policy, endpoint, event, job, ownership change or ADR trigger; migrations are source-controlled plain SQL under the `platform/database` boundary; the fourteen schemas keep their owners; the architecture suite passes with 0 violations and its rules, allowlist and constants are untouched; secrets stay `SecretValue` to the driver boundary |
| AC-03     | 216 new unit tests and 15 integration tests including the negative paths: an invalid set (gap, duplicate, forbidden, destructive, unqualified, `public`, unapproved, unclassified, unterminated) is `DATABASE_MIGRATION_INVALID` and never connects; an edited applied file, a ledger ahead, a corrupted checksum and a ledger gap are `DATABASE_MIGRATION_DRIFT` with nothing applied; a held lock is `DATABASE_MIGRATION_LOCKED` with nothing changed; a failing migration is rolled back with no ledger row; an unreachable server is `DATABASE_UNAVAILABLE`; absent configuration fails closed value-free; no log carries the URL, user-info, SQL body or driver text; unmarked cleanup is refused |
| AC-04     | `pnpm lint` (34 rules, 37 packages, 42 tasks), `format:check`, `typecheck` (40), `test` (220 tooling, 511 package), `test:architecture` (9, 0 violations), `db:validate`, `build` (35), `workspace:test` (220), `DATABASE_URL=... pnpm test:integration` (24), `git diff --check` all exit 0; `pnpm install --frozen-lockfile` exit 0 with the lockfile unchanged                                                                                                    |
| AC-05     | Root scripts and Turborepo tasks added; the validator's required root-script set extended; package, platform, root, three app and tests READMEs updated; no `.env.example`, catalog, lockfile or workspace change; no secret or credential anywhere; the co-founder report, catalog and specifications untouched                                                                                                                                              |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                                                                                                                                                                                                                                                                                                                                                                             |

Empty Turborepo runs (`test:contract`, `test:e2e`) remain "0 tasks executed / not yet applicable".
`contracts:validate` and `events:validate` are still undefined and owned by FIX-API-002 and
FIX-EVT-001.

**Unresolved findings recorded, none resolved here:** M1 to M13 of the implementation record
(ledger and file contracts recorded, domain migration layout unresolved, catalog metadata,
runtime identity of the migration process, rollback versus drift, non-transactional DDL,
destructive and DML restrictions as conservative current safeguards, the migration credential,
the shared test database, other `platform` tables without an owner, ledger timestamps only, SQL
formatting, deployment ordering); D1 to D11, R1, R2, R9, V1 to V11 and every earlier finding
unchanged. Hand-offs: FIX-DATA-003 owns transactions, typed access and repositories; the owners of
the `platform` tables add migrations `0002` onwards; FIX-DEP-006 wires `db:validate` and the
integration suite into CI; FIX-DEP-007 wires `db:migrate -- --plan` and `db:migrate` into the
release; FIX-DEP-008 owns the rollback interplay.
