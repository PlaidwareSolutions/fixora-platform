# Claude Implementation Prompt - FIX-ID-005

IMPLEMENT **FIX-ID-005 - Customer & Identity: authorization, policy, audit and failure tests**

Wave 1 sequence: **15/21**

## Dependencies

FIX-ID-002, FIX-ID-004, FIX-RISK-002, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary

Start only when every dependency is DONE on `main`, every `ADR-NNNN` dependency is Accepted on `main`, and the Wave 1 entry gates hold (`docs/execution/wave-1/execution-sequence.md`, "Entry Gates"). A frozen public contract is not enough for an ADR dependency.

The tests assert that no outbox row is written on denial (FIX-ID-004) and implement the ADR-0011 and ADR-0012 Verification cases.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (`docs/00-governance/architecture-constitution.md`)
3. Fixora Claude Engineering Operating Manual (`docs/00-governance/claude-engineering-operating-manual.md`)
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Fixora Claude Build System Reference
6. Fixora Repository & Workspace Specification
7. Wave 1 Execution Sequence (`docs/execution/wave-1/execution-sequence.md`), entry gates and stop rules
8. Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`)
9. Architecture Constitution sections 16, 20, 21, 23 and 29
10. Day-4 Target Architecture section 34 (`docs/02-architecture/day4-target-architecture.md`)
11. `platform/auth/README.md` ("Authorisation"), `platform/audit/README.md`
12. ADR-0012 (R1 to R20, Verification), ADR-0011 (S5, S6, R2, Verification), ADR-0010 (PE-8 to PE-11, PE-19, PE-22, PE-24, PE-25, and OD-0010-1, decided by the founder on 2026-11-02)
13. The progress report findings Z-5, Z-6, Z-7, Z-8, Z-11 and S-8 (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`)
14. The FIX-ID-001 to FIX-ID-004 implementation records
- Authoritative requirement: `docs/requirements/wave-1/FIX-ID-005.md`
- Accepted ADRs: ADR-0010, ADR-0011, ADR-0012

## Objective

Implement the Customer & Identity `Authorizer` from current `identity` data, compose it in `apps/api`, define and test the authorization matrix and the 404 rule, and prove audit coverage and the fail-closed paths.

## Non-Negotiable Rules

- One monorepo; the 13 domains stay logical modules of the modular monolith.
- No new deployable, database, queue technology or domain dependency unless the requirement calls for it.
- Customer & Identity writes only the `identity` schema, plus `platform` outbox, audit and idempotency rows through their platform packages (ADR-0011 T1).
- Never import another `@fixora/domain-*` package or another domain's repository; reach another domain only through a port wired in the composition root or a registered event (ADR-0011 S2, E1).
- State changes only through the owning operations; controllers never set a status field.
- Critical state and its event commit together through the transactional outbox; consumers are idempotent.
- Authorization is server-side and deny by default; handlers check declared permissions, never role names (ADR-0012 R16).
- Audit and events name a person only by the internal User id, never a provider subject, e-mail address or phone number (FD-14 statement 3; ADR-0012 R3).
- Redis, caches and client state are never authoritative; no access, role or consent answer is cached.
- Vendor SDKs stay behind adapters. Name no identity provider: the vendor is chosen in a founder round before FIX-HO-001 (OD-HO-001-04; Constitution section 33). Work against `platform/auth` and its test provider.
- Do not invent founder, legal or commercial values: retention beyond FD-14, terms or privacy text, household roles beyond `owner` and `member` (ADR-0012 R20), consent types beyond the five of FD-14 as amended on 2026-11-02, consent wording (FD-14 F-1), when deletion happens (OD-0011-2), screening criteria, invitation validity. Record each as an open decision with its register ID and what it blocks, and stop only that part.
- A material architecture change, or a finding that ADR-0010, ADR-0011 or ADR-0012 is insufficient, means an ADR proposal or amendment for the founder. Stop only the affected part (execution sequence, "Stop Rules").
- This is a security control. Deny by default, no cache, no allow-all switch, no bypass.
- Seed only matrix rows with a source. A business-choice cell denies until the owner decides it.
- Declare no Customer & Identity policy and no `EvaluatePolicy` port: the founder decided on 2026-11-02 that registration is not risk-screened in Wave 1 (ADR-0011 OD-0011-1). Export the sole-holder facade query that the FIX-RISK-005 approval route needs (requirement step 9; ADR-0010 PE-19, OD-0010-1).
- The household cells follow OD-ID-005-01, decided by the founder on 2026-11-02: only owners invite, revoke a property's access or close the household's grants; members view and edit property details. `ReinstateUser` is `platform_admin` only.
- Permissions declared by other domains are granted by the ADR-0012 R11 mechanism: Customer & Identity migrations or commands, landed by the declaring requirement or a FIX-ID follow-up. No import of their packages, and no other domain writes `identity`.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-ID-005-identity-authorization` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH**. The requirement implements the platform authorisation control for every route.
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-ID-005-plan.md` with the Operating Manual section 3 checklist, kept proportional (about 100 to 150 lines). Report:

1. files/packages;
2. owner/boundary (aggregate, schema, ports);
3. data/migrations;
4. HTTP/OpenAPI;
5. events/jobs;
6. auth/authz/policy;
7. idempotency/concurrency;
8. audit/observability;
9. failure behavior and Ops fallback;
10. tests, mapped to each acceptance criterion;
11. environment/deployment (configuration, smoke check);
12. ADR/open decisions, with register IDs.

Settle these points in the plan:

- The `Authorizer` query design, its indexes and query plans, and its latency.
- The authorization matrix, one row per permission, with the source of each cell (OD-ID-005-01 for the household cells); any cell no source or decision settles is raised with a register ID and denies.
- Which other domains' permission rows exist at this merge (ADR-0012 R11, requirement step 4), checked by the step 8 test.
- The 404 versus 403 rule and the not-found code used.
- How the end of a membership at account closure, and a household left with no member, are denied on the next request (AC-19, ADR-0012 R20).
- Wave 1 resolves `platform` scope only: a `market` or `organization` assignment grants nothing (ADR-0012 R9).
- The ADR-0012 architecture rule as its Verification defines it, and the API composition integration test (every authorized permission has a matching `identity.Permission` row; every `RolePermission` names a declared key).
- The shared port contract suite run against both the fake and the real `Authorizer`.
- That no Customer & Identity policy is declared (OD-0011-1, decided 2026-11-02), and the shape of the sole-holder facade query.

End the plan with a numbered decision list. Each item states the recommended option, the alternatives and what adopting it permits. Adopt the recommended option of every decision that stays inside the delegated boundary (operating model sections 2 step 3 and 6) and proceed. A decision that selects a vendor, invents a founder, legal or commercial value, meets an ADR trigger (Constitution section 31), or changes sequence, ownership, a deployable, infrastructure, spend or a security control is recorded as an open owner decision in the plan and the PR. Label the PR `needs-owner` and stop only the part that depends on it.

Obtain the fresh-context plan critiques of the HIGH tier (one per lens: feasibility, governance) and resolve them. Validate the plan against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus the minimum supporting work. Tests go alongside the code.

Update the `apps/api` bootstrap composition, the matrix seeds, the OpenAPI responses, the architecture rule, `platform/auth/README.md` ("Boundaries"), `apps/api/README.md` and the domain README.

## Phase 3 - Verify

Run every applicable repository command at the final commit, with `DATABASE_URL` (and `REDIS_URL` where a suite needs it) for the integration suites:

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration --concurrency=1
pnpm test:contract
pnpm db:validate
pnpm contracts:validate
pnpm events:validate
pnpm build
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

Stage new files before the final local run: `pnpm secrets:scan` reads the git index. `--check` is expected to report the branch-local mismatch for this requirement; state that. If a command does not exist, state it explicitly. Never fabricate a passing result.

Then run the review stack of operating model section 3:

- a fresh-context reviewer with three or more lenses chosen for this requirement, and an adversarial verifier per finding;
- `/code-review`;
- `/security-review` (mandatory: authorisation control).

Resolve each finding or record why not. Then mark the PR ready with the section 5 body, and set the requirement row to `IMPLEMENTED / AWAITING MERGE`.

## Phase 4 - Completion Report

```text
Requirement: FIX-ID-005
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

Merge under operating model section 2 step 8: the engineering lead merges once CI is green on the exact head commit and the review stack is recorded. A PR that needs an ADR accepted, or changes a governance document or the sequence, waits for the owner.

After the merge: every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Reconcile on `docs/reconcile-after-FIX-ID-005` (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

Do not mark DONE unless the Definition of Done is satisfied. The feature branch never sets its own requirement to DONE.
