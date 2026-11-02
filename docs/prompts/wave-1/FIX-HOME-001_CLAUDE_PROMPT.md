# Claude Implementation Prompt - FIX-HOME-001

IMPLEMENT **FIX-HOME-001 - Home Intelligence: schema, aggregate and repository foundation**

Wave 1 sequence: **04/21**

## Dependencies

FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001

Start only when every dependency is DONE on `main` and the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: readiness proof green and merged (PR #145), ADR-0010 to ADR-0012 Accepted (PR #147), and the Wave 1 sequence merged (PR #146). An `ADR-NNNN` dependency is met only when that ADR's status is Accepted on `main`. FIX-ID-001 fixes the domain migration layout and the repository test pattern. Reuse them; never define a second one.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution, sections 3, 5, 7, 8 and 33
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`)
6. Data Architecture Specification, sections 3 to 11, 15 and 25
7. FD-14 Data Retention, Deletion and Media Consent (`docs/01-business/founder-decisions/FD-14-retention-consent.md`)
8. FIX-ID-001 implementation record (`docs/implementation/FIX-ID-001-plan.md`)
9. Revised Roadmap Phase C: "C3. Property Digital Twin foundation" and "Exit gate"
- Authoritative requirement: `docs/requirements/wave-1/FIX-HOME-001.md`
- Relevant ADRs: ADR-0012 Role vocabulary (actor types in provenance), accepted on 2026-11-02

## Objective

Create the `home` schema foundation: the Property aggregate with Address, PropertySystem, Equipment and EquipmentIdentifier, and facts with Data Architecture section 8 provenance. Add repository interfaces and PostgreSQL implementations tested against real PostgreSQL. User-provided, inferred, template-derived and confirmed facts must be distinguishable, and facts must stay with the house.

## Non-Negotiable Rules

- One monorepo; Home Intelligence is a module of the modular monolith, never a separate deployable.
- No new deployable, database, queue, vendor coupling or domain dependency unless the requirement explicitly calls for it.
- Write only schema `home` (plus `platform` outbox, audit and idempotency rows through their platform APIs). No cross-domain table write, no `@fixora/domain-*` import, no other domain's repository.
- Cross-domain interaction follows ADR-0011; permissions and actor types follow ADR-0012; policy evaluation follows ADR-0010.
- Authorization is server-side and deny by default. Client, cache and projection state is never authoritative.
- Do not invent founder, legal, commercial, retention, launch-market, vendor or AI thresholds. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, held as a governed placeholder (Architecture Constitution section 33).
- No personal contact data or provider subject in `home`. Actors are internal identifiers only (FD-14 statement 3).
- Provenance is append-only. Facts are never attached to a user or household.
- No foreign key leaves `home`; repositories are never exported from `src/contracts/public.ts`.
- Leave the deferred entities (geography, warranty, document, maintenance, observation, builder, floor plan) alone.
- Material architecture change, or an ADR that proves insufficient: write an ADR proposal or amendment for the founder and stop only the affected part.

## Workflow

- Branch `req/FIX-HOME-001-home-foundation` from current `main`. Push it and open the draft PR before research, then keep its `fixora-now` status block current (operating model section 7).
- **Review tier: HIGH.** The requirement adds migrations and stores CONFIDENTIAL property data.
- Commit and push at every delivery point: plan written, implementation verified, review fixes. Commit subjects start with `FIX-HOME-001`.
- On the branch, set only this requirement's progress row: `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-HOME-001-plan.md` (Operating Manual section 3 checklist, about 100 to 150 lines). It ends with a numbered decision list; each item gives the recommended option, the alternatives and what adopting it permits. The list must cover:

1. whether a fact's value and its provenance share one row
2. whether the database refuses `DELETE` of a provenance row as well as `UPDATE`
3. whether earlier addresses are kept as history
4. the reference lists for system and equipment categories (data seeded by migration, not FD-02)
5. the spelling of fact statuses and the mapping to the four Phase C categories
6. table, column and index names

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

Implement only this requirement plus the minimum supporting code: migrations, domain types, repository interfaces and implementations, integration tests, manifest and README. Add no command, route, event, authorization or geography.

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
Requirement: FIX-HOME-001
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
