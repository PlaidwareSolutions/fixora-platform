# Claude Implementation Prompt - FIX-HOME-002

IMPLEMENT **FIX-HOME-002 - Home Intelligence: command/query application layer**

Wave 1 sequence: **10/21**

## Dependencies

FIX-HOME-001, FIX-HOME-003, FIX-ID-002, FIX-API-003, FIX-API-004, ADR-0011 Cross-domain call pattern

Start only when every dependency is DONE on `main` and the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: readiness proof green and merged (PR #145), ADR-0010 to ADR-0012 Accepted (PR #147), and the Wave 1 sequence merged (PR #146). An `ADR-NNNN` dependency is met only when that ADR's status is Accepted on `main`. The commands call the FIX-HOME-003 transitions. Routes declare `access` as FIX-ID-002 built it (ADR-0011 S5) and are tested with the fake authorizer; the real `Authorizer` arrives with FIX-ID-005 and FIX-HOME-005 re-runs the matrix against it. Declare no policy and say so.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution, sections 5, 9, 10, 16, 20 and 21
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Home Intelligence Domain Specification, sections 7, 8, 11, 13 and 15
6. API & Contract Specification, sections 9, 12, 13 and 26 to 30
7. `apps/api/README.md` (pipeline steps 8 and 9: idempotency and versioned commands)
8. FD-14 statement 8 (idempotency keys kept 30 days)
9. FIX-HOME-001, FIX-HOME-003 and FIX-ID-002 records
- Authoritative requirement: `docs/requirements/wave-1/FIX-HOME-002.md`
- Relevant ADRs: ADR-0011 Cross-domain call pattern and ADR-0012 Role vocabulary, both accepted on 2026-11-02

## Objective

Expose the Wave 1 Home Intelligence commands (`CreateProperty`, `UpdatePropertyAddress`, the activation operation if FIX-HOME-003 adopted one, `AddPropertySystem`, `AddEquipment`, `IdentifyEquipment`, `DisputePropertyFact`, `SupersedePropertyFact`, `ArchiveProperty`) and queries (`GetProperty`, `GetPropertyTwin`, `ListEquipment`, `GetEquipment`, `GetProvenanceHistory`, and the by-ids read behind the composed property list) through `/api/v1`. Every command is idempotent, version-checked on an existing property, authorized server-side through the composed `Authorizer`, and audited in its transaction.

## Non-Negotiable Rules

- One monorepo; Home Intelligence is a module of the modular monolith, never a separate deployable.
- No new deployable, database, queue, vendor coupling or domain dependency unless the requirement explicitly calls for it.
- Write only schema `home` (plus `platform` outbox, audit and idempotency rows through their platform APIs). No cross-domain table write, no `@fixora/domain-*` import, no other domain's repository.
- Cross-domain interaction follows ADR-0011; permissions and actor types follow ADR-0012; policy evaluation follows ADR-0010.
- Authorization is server-side and deny by default. Client, cache and projection state is never authoritative.
- Do not invent founder, legal, commercial, retention, launch-market, vendor or AI thresholds. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, held as a governed placeholder (Architecture Constitution section 33).
- Property access is decided by Customer & Identity per ADR-0011. Home Intelligence code never reads `identity`, never caches a grant and does not hold the `Authorizer`.
- A hidden or ungranted property answers 404, the same as an unknown id.
- Every `POST` is `idempotency: 'required'`; every command on an existing property is `concurrency: 'expected-version'`.
- No event in this requirement (FIX-HOME-004), no `ConfirmPropertyFact` route, no policy call (FIX-HOME-005), no rate-limit bucket (OD-SEC-002-01, -08 to -10 are open).
- No address line, serial number or fact value in a log, an error detail or an audit summary.
- Material architecture change, or an ADR that proves insufficient: write an ADR proposal or amendment for the founder and stop only the affected part.

## Workflow

- Branch `req/FIX-HOME-002-home-application-layer` from current `main`. Push it and open the draft PR before research, then keep its `fixora-now` status block current (operating model section 7).
- **Review tier: HIGH.** The requirement adds authorization and handles CONFIDENTIAL property data.
- Commit and push at every delivery point: plan written, implementation verified, review fixes. Commit subjects start with `FIX-HOME-002`.
- On the branch, set only this requirement's progress row: `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-HOME-002-plan.md` (Operating Manual section 3 checklist, about 100 to 150 lines). It ends with a numbered decision list; each item gives the recommended option, the alternatives and what adopting it permits. The list must cover:

1. the permission keys, in the ADR-0012 form, with each key's resource type and intended holders, and the Customer & Identity migration that lands their rows (ADR-0012 R11)
2. the paths not listed in API & Contract Specification section 13
3. the stable error codes and the request and response DTOs
4. whether `UpdatePropertyAddress` on a `DRAFT` property also activates it
5. the list of audited actions and their summary fields

Adopt each recommended option that stays inside the delegated boundary (operating model section 2 step 3), and record the adoption in the plan and the PR body. An item outside it becomes an open owner decision: stop the part that depends on it and continue the rest.

The plan reports:

1. files and packages
2. owner and boundary
3. data and migrations
4. HTTP/OpenAPI
5. events and jobs
6. auth, authz and policy
7. idempotency and concurrency
8. audit and observability
9. failure behaviour and Ops fallback
10. client impact
11. tests
12. environment and deployment
13. ADR and open decisions

Validate the plan against the Architecture Constitution before editing code. A fresh-context critique runs on the plan (two critiques, one per lens, at tier HIGH; operating model section 3).

## Phase 2 - Implement

Implement only the in-scope commands and queries, their routes in `apps/api/src/routes/index.ts`, their operations in `contracts/api/openapi.yaml`, the composed property list, the permission declarations and the Customer & Identity migration that lands their rows (ADR-0012 R11), the audit rows and the tests. Add no event, geography, policy hook or client code.

## Phase 3 - Verify

Run every applicable repository command at the final commit:

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration
pnpm test:contract
pnpm db:validate
pnpm contracts:validate
pnpm events:validate
pnpm build
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

`pnpm test:integration` needs `DATABASE_URL` (and `REDIS_URL` where a suite uses the queue). If a command does not exist or cannot run, say so explicitly. Never fabricate a passing result. Stage new files before the final run, because `pnpm secrets:scan` reads the git index.

## Phase 4 - Completion Report

```text
Requirement: FIX-HOME-002
Status:
Implemented:
Files changed:
Migrations:
API/contracts:
Events/jobs:
Tests/results:
Deployment/config:
Security/privacy:
Observability:
Open decisions:
ADR created/needed:
Follow-ups:
Progress report: updated | not affected (reason) - see Operating Manual section 24
```

Then:

1. Make the PR ready with the body template of operating model section 5.
2. Run the independent review at tier HIGH, plus `/code-review` and `/security-review`.
3. Merge under section 2 step 8 once CI is green on the head commit.
4. Reconcile and publish the progress report (section 7).
5. `domains/**`, `platform/**` and `contracts/**` are watched paths of every deployable (`deploy/railway/*.json`). After the merge, run `node scripts/railway/smoke.mjs` for Development and for Staging and post both outputs on the merged PR before the next requirement starts (owner decision OD-DEP-007-07).

Do not mark DONE unless the Definition of Done is satisfied. DONE is set by the reconciliation PR after merge, never by this branch.
