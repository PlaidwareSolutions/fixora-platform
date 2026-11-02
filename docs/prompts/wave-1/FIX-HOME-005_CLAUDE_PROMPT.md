# Claude Implementation Prompt - FIX-HOME-005

IMPLEMENT **FIX-HOME-005 - Home Intelligence: authorization, policy, audit and failure tests**

Wave 1 sequence: **16/21**

## Dependencies

FIX-HOME-002, FIX-HOME-004, FIX-HOME-006, FIX-ID-004, FIX-ID-005, FIX-RISK-002, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary

Start only when every dependency is DONE on `main` and the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: readiness proof green and merged (PR #145), ADR-0010 to ADR-0012 Accepted (PR #147), and the Wave 1 sequence merged (PR #146). An `ADR-NNNN` dependency is met only when that ADR's status is Accepted on `main`. The matrix runs against the FIX-ID-005 `Authorizer`. The two consumers need the FIX-ID-004 runner and events, and the FIX-RISK-002 hold query.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution, sections 10, 13, 20, 21, 23 and 29
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Home Intelligence Domain Specification, sections 6, 14, 15, 17, 18 and 22
6. API & Contract Specification, section 30
7. `platform/auth/README.md`, `platform/policy/README.md` and `platform/audit/src/index.ts`
8. FIX-HOME-002, FIX-HOME-004, FIX-HOME-006, FIX-ID-004, FIX-ID-005 and FIX-RISK-002 records; ADR-0011 "Waitlist" and "Account deletion" rows
- Authoritative requirement: `docs/requirements/wave-1/FIX-HOME-005.md`
- Relevant ADRs: ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern and ADR-0012 Role vocabulary, all accepted on 2026-11-02

## Objective

Prove that every Home Intelligence route denies by default and fails closed before the homeowner screens are built: 401 anonymous, 403 without the permission (nothing written), 404 for a hidden property or another user's waitlist entry; a `market` assignment grants nothing in Wave 1 (ADR-0012 R9). Audit every material action exactly once with internal actor ids and no sensitive content. Apply policy only where a decided Wave 1 policy exists, through Trust & Risk. Show that no failure becomes a partial write. Fix every gap the tests expose in the owning code. Add the two Home Intelligence consumers that delete a user's waitlist entries on `CONSENT_WITHDRAWN` and on the Identity account-deletion event, after asking the Trust & Risk hold query (FD-14 statement 2; ADR-0011).

## Non-Negotiable Rules

- One monorepo; Home Intelligence is a module of the modular monolith, never a separate deployable.
- No new deployable, database, queue, vendor coupling or domain dependency unless the requirement explicitly calls for it.
- Write only schema `home` (plus `platform` outbox, audit and idempotency rows through their platform APIs). No cross-domain table write, no `@fixora/domain-*` import, no other domain's repository.
- Cross-domain interaction follows ADR-0011; permissions and actor types follow ADR-0012; policy evaluation follows ADR-0010.
- Authorization is server-side and deny by default. Client, cache and projection state is never authoritative.
- Do not invent founder, legal, commercial, retention, launch-market, vendor or AI thresholds. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, held as a governed placeholder (Architecture Constitution section 33).
- Write the authorization matrix, the audit inventory, the policy applicability review and the failure inventory in the plan before writing tests.
- No speculative policy: no Wave 1 Home Intelligence command evaluates a policy. The founder decided on 2026-11-02 that an out-of-area homeowner may create their property record while waitlisted (OD-HOME-006-01), so this requirement declares no policy and no `EvaluatePolicy` port; a later policy would follow ADR-0010, with a `deny` mapped to a Home Intelligence code (PE-10).
- Each negative case asserts that no `home`, audit, outbox or idempotency row was written.
- Authorization denials are security log events, not audit rows; a flag never branches authorization.
- Material architecture change, or an ADR that proves insufficient: write an ADR proposal or amendment for the founder and stop only the affected part.

## Workflow

- Branch `req/FIX-HOME-005-home-authz-audit-failure` from current `main`. Push it and open the draft PR before research, then keep its `fixora-now` status block current (operating model section 7).
- **Review tier: HIGH.** Authorization, audit and personal data.
- Commit and push at every delivery point: plan written, implementation verified, review fixes. Commit subjects start with `FIX-HOME-005`.
- On the branch, set only this requirement's progress row: `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-HOME-005-plan.md` (Operating Manual section 3 checklist, about 100 to 150 lines). It ends with a numbered decision list; each item gives the recommended option, the alternatives and what adopting it permits. The list must cover:

1. the authorization matrix: every route against every actor kind, with the expected status and code
2. the audit inventory: every material action and its audit fields
3. the policy applicability review: each Wave 1 command and whether a decided policy governs it
4. which test enforces that every route declares a permission (architecture suite or route contract test)
5. the failure inventory and how each dependency is made unavailable in tests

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

Implement the tests and fix the gaps they expose in the owning Home Intelligence code. Add the missing negative responses to `contracts/api/openapi.yaml`, and the policy evaluation only where a decided policy exists. Add the two consumers with their system-actor registry entries, the hold-query port and the specification section 10 amendment. Add no new route or command.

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
Requirement: FIX-HOME-005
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
