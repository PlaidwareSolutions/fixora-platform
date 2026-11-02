# Claude Implementation Prompt - FIX-HOME-004

IMPLEMENT **FIX-HOME-004 - Home Intelligence: canonical events and consumers**

Wave 1 sequence: **12/21**

## Dependencies

FIX-HOME-002, FIX-HOME-006, FIX-EVT-001, FIX-EVT-002

Start only when every dependency is DONE on `main` and the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: readiness proof green and merged (PR #145), ADR-0010 to ADR-0012 Accepted (PR #147), and the Wave 1 sequence merged (PR #146). An `ADR-NNNN` dependency is met only when that ADR's status is Accepted on `main`. The envelope's `market_id` comes from FIX-HOME-006. This requirement owns the shared event-registry fields `pii_classification` and `retention_class`; FIX-ID-004 and FIX-RISK-004 reuse them.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution, sections 6 and 22
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Canonical Event Catalog, sections 3 to 10 and 24 to 26
6. `contracts/events/README.md` ("Registering an event")
7. Home Intelligence Domain Specification, sections 9 and 10
8. FD-14 statement 8 and the "Event registry `retention_class`" row
9. FIX-EVT-001, FIX-EVT-002, FIX-HOME-002 and FIX-HOME-006 records
- Authoritative requirement: `docs/requirements/wave-1/FIX-HOME-004.md`
- Relevant ADRs: ADR-0011 Cross-domain call pattern (T3, E1) and ADR-0012 Role vocabulary (actor types), both accepted on 2026-11-02

## Objective

Register `PROPERTY_CREATED`, `PROPERTY_UPDATED`, `PROPERTY_SYSTEM_ADDED`, `EQUIPMENT_ADDED`, `EQUIPMENT_IDENTIFIED`, `PROPERTY_FACT_DISPUTED` and `PROPERTY_FACT_SUPERSEDED` v1 with schemas and examples, and append each through the transactional outbox in the same transaction as its state change and audit row. The envelope carries the property aggregate, the `user` actor by internal id, the property's `market_id` and the request's correlation id. As the first Wave 1 registrar, add `pii_classification` and `retention_class` to the registry contract for every later registrar to reuse.

## Non-Negotiable Rules

- One monorepo; Home Intelligence is a module of the modular monolith, never a separate deployable.
- No new deployable, database, queue, vendor coupling or domain dependency unless the requirement explicitly calls for it.
- Write only schema `home` (plus `platform` outbox, audit and idempotency rows through their platform APIs). No cross-domain table write, no `@fixora/domain-*` import, no other domain's repository.
- Cross-domain interaction follows ADR-0011; permissions and actor types follow ADR-0012; policy evaluation follows ADR-0010.
- Authorization is server-side and deny by default. Client, cache and projection state is never authoritative.
- Do not invent founder, legal, commercial, retention, launch-market, vendor or AI thresholds. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, held as a governed placeholder (Architecture Constitution section 33).
- One effect, one event, in the command's transaction; an idempotent replay appends nothing.
- Payloads are facts, not rows: no address line, serial number, fact value, name, e-mail or phone.
- No new event type and no second version; archiving uses `PROPERTY_UPDATED`.
- No consumer. The worker consumer runner belongs to FIX-ID-004 (sequence 13); Home Intelligence's consumers of `CONSENT_WITHDRAWN` and account deletion are FIX-HOME-005's.
- Retention classes follow FD-14 and invent no duration.
- Material architecture change, or an ADR that proves insufficient: write an ADR proposal or amendment for the founder and stop only the affected part.

## Workflow

- Branch `req/FIX-HOME-004-home-events` from current `main`. Push it and open the draft PR before research, then keep its `fixora-now` status block current (operating model section 7).
- **Review tier: HIGH.** Event contracts classify personal data, and the registry contract is shared.
- Commit and push at every delivery point: plan written, implementation verified, review fixes. Commit subjects start with `FIX-HOME-004`.
- On the branch, set only this requirement's progress row: `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-HOME-004-plan.md` (Operating Manual section 3 checklist, about 100 to 150 lines). It ends with a numbered decision list; each item gives the recommended option, the alternatives and what adopting it permits. The list must cover:

1. the mapping of each command to its event, including the activation operation
2. the payload fields of each event
3. the definitions and value vocabulary of `pii_classification` and `retention_class` in the registry contract
4. whether any Development or Staging property created before this requirement needs a repair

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

Implement only the event contracts, the registry fields, the payload types in `@fixora/event-types`, the outbox appends in the existing handlers, and the producer, atomicity and correlation tests. Add no consumer, job or new event type.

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
Requirement: FIX-HOME-004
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
