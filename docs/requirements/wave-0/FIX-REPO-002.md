# FIX-REPO-002 - Create eight deployable app workspaces

**Status:** DONE
**Wave:** 0 - Platform Foundation  
**Sequence:** 03 of 41  
**Priority:** P0  
**Owner:** repository  
**Dependencies:** FIX-REPO-001, FIX-REPO-003  
**Required reading:** Repository & Workspace Specification, Initial Deployment Specification

## Business Objective

Create five client and three backend application workspaces as buildable skeletons.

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

- [x] AC-01: All eight deployables build independently.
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

**Implemented:** 2026-09-27 on branch `req/FIX-REPO-002-create-app-workspaces`, created from
`main` commit `c4c74b7`. Review approved and closure pass completed 2026-09-28; status DONE. Not yet
committed or merged: the co-founder report shows IMPLEMENTED / AWAITING MERGE until the implementation
commit is reachable from `main`.
**Evidence:** `docs/implementation/FIX-REPO-002-plan.md` (approved plan and review decisions,
dependency graph, commands, results, failure-path evidence, deviations, follow-ups).

| Criterion | Evidence                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| AC-01     | Eight filtered Turborepo builds each exit 0; `pnpm build` runs 17 build tasks (five `next build`, twelve `tsc`) |
| AC-02     | Exactly the eight deployables of Constitution section 27; no service, database, queue, domain, event, API, vendor SDK or secret; clients hold no business state; a ninth deployable is rejected automatically |
| AC-03     | 15 validator tests (one deliberate violation per new rule), 3 tsconfig preset tests, 2 ESLint preset tests, seven live CLI demonstrations exiting 1 |
| AC-04     | build 17 tasks, typecheck 18 tasks, lint 19 packages plus root, format check clean, 66 tooling tests and 28 package tests pass, `git diff --check` clean |
| AC-05     | pnpm catalog, lockfile, ignore file, READMEs and eight header-only `.env.example` templates; catalog YAML and deployment manifest untouched; no secret or variable name |
| AC-06     | Completion record in the implementation record                                                             |

Empty Turborepo runs (`test:architecture`, `test:integration`, `test:contract`, `test:e2e`) remain
"0 tasks executed / not yet applicable". `db:*`, `contracts:validate` and `events:validate` are
still undefined and owned by FIX-DATA-002, FIX-API-002 and FIX-EVT-001.

**Gaps recorded at completion, none resolved here:** no Wave 0 requirement explicitly owns the
worker and AI-worker process bootstrap; the Master Requirements Catalog lists no dependencies for
this requirement; the progress checker's exact-SHA rule fails on `main` immediately after any merge
(pre-existing, independent of this requirement). The Node.js API framework remains a FIX-API-001
selection; the `apps/api` skeleton is framework-neutral.
