# Claude Implementation Prompt - FIX-HOME-003

IMPLEMENT **FIX-HOME-003 - Home Intelligence: state-machine and invariant enforcement**

Wave 1 sequence: **07/21**

## Dependencies

FIX-HOME-001

Start only when every dependency is DONE on `main` and the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: readiness proof green and merged (PR #145), ADR-0010 to ADR-0012 Accepted (PR #147), and the Wave 1 sequence merged (PR #146). An `ADR-NNNN` dependency is met only when that ADR's status is Accepted on `main`.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution, sections 5, 8 and 29
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Home Intelligence Domain Specification, sections 5, 6 and 22
6. Data Architecture Specification, section 8
7. FIX-HOME-001 requirement and implementation record
- Authoritative requirement: `docs/requirements/wave-1/FIX-HOME-003.md`
- Relevant ADRs: ADR-0012 Role vocabulary (actor types), accepted on 2026-11-02

## Objective

Enforce the Property lifecycle (`DRAFT -> ACTIVE -> ARCHIVED`) and the fact lifecycle and provenance invariants as explicit, tested domain operations. AI inference never silently becomes confirmed truth, a confirmation supersedes without erasing, a homeowner's statement never reads as confirmed, and an archived property refuses mutation.

## Non-Negotiable Rules

- One monorepo; Home Intelligence is a module of the modular monolith, never a separate deployable.
- No new deployable, database, queue, vendor coupling or domain dependency unless the requirement explicitly calls for it.
- Write only schema `home` (plus `platform` outbox, audit and idempotency rows through their platform APIs). No cross-domain table write, no `@fixora/domain-*` import, no other domain's repository.
- Cross-domain interaction follows ADR-0011; permissions and actor types follow ADR-0012; policy evaluation follows ADR-0010.
- Authorization is server-side and deny by default. Client, cache and projection state is never authoritative.
- Do not invent founder, legal, commercial, retention, launch-market, vendor or AI thresholds. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, held as a governed placeholder (Architecture Constitution section 33).
- Every transition is a named domain operation with a test; no code sets a status field directly (Constitution section 5).
- The domain layer checks no permission and branches on no role name (ADR-0012); it enforces only the actor-type rule that a `system` or `anonymous` actor never confirms a fact.
- No automatic confirmation and no confidence threshold (FD-03).
- A specification amendment (for example an explicit activation operation) goes into the specification first, then the manifest, and is named in the PR body.
- Material architecture change, or an ADR that proves insufficient: write an ADR proposal or amendment for the founder and stop only the affected part.

## Workflow

- Branch `req/FIX-HOME-003-home-state-machines` from current `main`. Push it and open the draft PR before research, then keep its `fixora-now` status block current (operating model section 7).
- **Review tier: HIGH.** CONFIDENTIAL property data, and a migration if the plan needs one.
- Commit and push at every delivery point: plan written, implementation verified, review fixes. Commit subjects start with `FIX-HOME-003`.
- On the branch, set only this requirement's progress row: `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-HOME-003-plan.md` (Operating Manual section 3 checklist, about 100 to 150 lines). It ends with a numbered decision list; each item gives the recommended option, the alternatives and what adopting it permits. The list must cover:

1. how `DRAFT -> ACTIVE` is triggered (recommended: an explicit activation operation added to the specification and manifest)
2. whether `DRAFT -> ARCHIVED` is allowed
3. the initial status of a `USER_PROVIDED` fact, which must read neither as confirmed nor as inferred or template
4. whether `DISPUTED` counts as current for the one-current-fact invariant, and how that invariant is enforced
5. the stable error codes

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

Implement only the transitions and invariants, their persistence through the FIX-HOME-001 repositories, the exhaustive transition-table tests, and any adopted specification and manifest amendment. Add no command, route, event, audit or permission.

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
Requirement: FIX-HOME-003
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
2. Run the independent review at tier HIGH, plus `/code-review`.
3. Merge under section 2 step 8 once CI is green on the head commit.
4. Reconcile and publish the progress report (section 7).
5. `domains/**`, `platform/**` and `contracts/**` are watched paths of every deployable (`deploy/railway/*.json`). After the merge, run `node scripts/railway/smoke.mjs` for Development and for Staging and post both outputs on the merged PR before the next requirement starts (owner decision OD-DEP-007-07).

Do not mark DONE unless the Definition of Done is satisfied. DONE is set by the reconciliation PR after merge, never by this branch.
