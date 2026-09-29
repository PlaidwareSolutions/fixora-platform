# FIX-REPO-005 - Implement architecture dependency tests

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 05 of 41  
**Priority:** P0  
**Owner:** repository  
**Dependencies:** FIX-REPO-004  
**Required reading:** Architecture Constitution, Repository & Workspace Specification

## Business Objective

Enforce domain ownership/import rules with architecture tests.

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

- [x] AC-01: A deliberate forbidden cross-domain import fails CI.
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

**Implemented:** 2026-09-28 on branch `req/FIX-REPO-005-architecture-dependency-tests`, created
from `main` commit `ab83bd4`. Phase 1 plan approved 2026-09-28 with decisions D1 to D11 and four
guardrails. Implemented and verified on the branch on 2026-09-28. The Phase 4 completion report
was reviewed and approved on 2026-09-28; per decision D10 the status was then transitioned to DONE
and the boxes above ticked after that review and before the ID-first implementation commit, so the
implementation commit carries the DONE record. Merge to `main` through a pull request is pending.
The co-founder progress report is not updated on this branch and counts this requirement only
after merge, through the post-merge process of Operating Manual section 24.
**Evidence:** `docs/implementation/FIX-REPO-005-plan.md` (approved decisions and guardrails, rule
set, files, dependency graph, commands and results, failure-path evidence, deviations, unresolved
findings, follow-ups).

| Criterion | Evidence                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| AC-01     | `pnpm test:architecture` runs `@fixora/architecture-tests` against the whole repository and exits 1 on any violation. Live probe: six deliberate forbidden imports (a domain repository imported from another domain, a domain `src/` path from an app, a domain from a shared package, a third-party module in a domain, a domain cycle, a relative escape) made the root command exit 1 with the codes `ARCH_DOMAIN_INTERNAL_IMPORT`, `ARCH_DOMAIN_CYCLE`, `ARCH_DOMAIN_EXTERNAL_IMPORT`, `ARCH_FOUNDATION_DOMAIN_IMPORT`, `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`; a package.json dependency between domains failed as `ARCH_WORKSPACE_INVALID`. CI itself is FIX-DEP-006, which wires this command as the gate |
| AC-02     | Every rule cites Constitution sections 3, 14, 23 or 30, Workspace Specification sections 4, 6, 10 or 14, or Deployment Specification sections 7 and 35; no policy beyond them is encoded (allowlist empty, inter-domain wiring left unresolved outside this requirement, ambiguity recorded). No service, database, queue, endpoint, event, job, vendor SDK, secret, ownership change or threshold; the thirteen domains remain logical modules |
| AC-03     | 59 unit and fixture tests: one clean and at least one violating temporary workspace per rule, cycle shapes, every scan-failure path, validator bridge failure modes; plus the live probe above, fully removed and verified with git |
| AC-04     | `pnpm lint` (34 rules, 33 packages, 34 tasks), `format:check`, `typecheck` (32 tasks), `test` (220 tooling tests, 87 package tests), `test:architecture` (9 suite tests), `build` (31 tasks) exit 0; `git diff --check` clean |
| AC-05     | `turbo.json` task, lockfile (one importer, no external change), root, `tests/` and `domains/` READMEs, package README, canonical package snapshot test updated; no catalog pin, environment variable or secret; architecture documents, requirements catalog and canonical event registry untouched |
| AC-06     | Completion record in the implementation record and the Phase 4 completion report                          |

Empty Turborepo runs (`test:integration`, `test:contract` and `test:e2e` execute only an upstream
build) remain "0 tasks executed / not yet applicable". `db:*`, `contracts:validate` and
`events:validate` are still undefined and owned by FIX-DATA-002, FIX-API-002 and FIX-EVT-001.

**Unresolved findings recorded, none resolved here:** how domain modules call one another's public
interfaces, including the cyclic synchronous dependencies of three domain specification pairs,
remains an unresolved architecture decision outside FIX-REPO-005. No ADR was created by this
requirement; if resolving the wiring model meets the Architecture Constitution's ADR criteria, it
must be handled through that process by the owning work. The suite permits public entry-point
imports per Workspace Specification section 6 and rejects cycles, while the validator's
package-level ban stays. Section 6 does not list
`domain -> packages`; the suite allows it per the FIX-REPO-003 package documentation. Cross-domain
table access, provider SDKs in applications, browser-bundle secrets and event-schema registration
belong to FIX-DATA-003, FIX-PLAT-008 with FIX-API-001, FIX-SEC-001 and FIX-EVT-001. The Master
Requirements Catalog lists owner `platform` and no dependencies while this requirement states
`repository` and FIX-REPO-004.
