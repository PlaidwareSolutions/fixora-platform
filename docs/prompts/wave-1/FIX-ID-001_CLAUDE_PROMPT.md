# Claude Implementation Prompt - FIX-ID-001

IMPLEMENT **FIX-ID-001 - Customer & Identity: schema, aggregate and repository foundation**

Wave 1 sequence: **01/21**

## Dependencies

FIX-PLAT-004, FIX-PLAT-005, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-API-001, ADR-0012 Role vocabulary

Start only when every dependency is DONE on `main`, every `ADR-NNNN` dependency is Accepted on `main`, and the Wave 1 entry gates hold (`docs/execution/wave-1/execution-sequence.md`, "Entry Gates"). A frozen public contract is not enough for an ADR dependency.

This is the first requirement of the wave and runs alone: FIX-DATA-007, FIX-RISK-001 and FIX-HOME-001 wait for its merge, because it owns the migration layout and the system-actor registry they use.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (`docs/00-governance/architecture-constitution.md`)
3. Fixora Claude Engineering Operating Manual (`docs/00-governance/claude-engineering-operating-manual.md`)
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Fixora Claude Build System Reference
6. Fixora Repository & Workspace Specification
7. Wave 1 Execution Sequence (`docs/execution/wave-1/execution-sequence.md`), entry gates and stop rules
8. Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`)
9. Data Architecture Specification sections 5 to 11, 14, 15, 25, 27 and 29 (`docs/05-platform/data-architecture.md`)
10. ADR-0012 (R1 to R20, system-actor registry, Consequences for FIX-ID-001) and ADR-0011 (T1, T2, "Account closure", "Account deletion", OD-0011-2, OD-0011-3) in `docs/adr/`
11. FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`)
12. `platform/auth/README.md`, `platform/audit/README.md`, `platform/database/README.md`, `domains/README.md`
13. `docs/implementation/FIX-DATA-002-plan.md` (finding M2), `docs/implementation/FIX-DATA-003-plan.md` (finding T9), `docs/implementation/FIX-DEP-001-plan.md` (PostgreSQL 16 in CI, 18 on Railway)
- Authoritative requirement: `docs/requirements/wave-1/FIX-ID-001.md`
- Accepted ADRs: ADR-0012; ADR-0011 and ADR-0010 accepted through the same entry gate

## Objective

Create the `identity` schema, the Customer & Identity aggregates and their repositories, tested against real PostgreSQL, and map a verified provider identity to the canonical internal User id. Settle the domain migration layout and the repository test pattern that FIX-RISK-001 and FIX-HOME-001 reuse.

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
- This requirement owns three shared contracts: the domain migration layout (M2), the repository test pattern (T9) and the system-actor registry (ADR-0012). Document each where the later requirements will read it.
- No command, route, transition rule, event or `Authorizer` here (FIX-ID-002 to FIX-ID-005).
- Use only SQL valid on PostgreSQL 16 and 18. Never rename or reorder an applied migration.
- Seed only the two ADR-0012 R12 roles, `homeowner` (`customer`, `platform`) and `platform_admin` (`staff`, `platform`), with no permission links, and the household roles `owner` and `member` (ADR-0012 R20; OD-0012-1, decided by the founder on 2026-11-02). Add the columns ADR-0012's Consequences assign here: role kind and scope type, assignment scope id, permission resource type and recovery mark, grant grantee type.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-ID-001-identity-foundation` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH**. The requirement adds migrations and personal data, and changes the actor validation of the audit and outbox packages.
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-ID-001-plan.md` with the Operating Manual section 3 checklist, kept proportional (about 100 to 150 lines). Report:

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

- Domain migration layout (M2): one ledger, one deterministic order; effect on `pnpm db:validate`, the FIX-DEP-007 migration gate and the FIX-DATA-006 restore drill.
- Repository test pattern (T9): real PostgreSQL through `@fixora/platform-database/testing`, the fixture lifecycle, and running under `--concurrency=1`.
- Aggregate boundaries, and how household invitations and role assignments (missing from specification section 3) are modelled. Raise the specification amendment.
- The minimal profile fields, each with the Wave 1 flow that needs it.
- Consent-type keys for the five consents of FD-14 statement 1 as amended on 2026-11-02, the waitlist consent of OD-0011-3 included; its wording stays counsel's (FD-14 F-1).
- The repository erase operation that FD-14 statements 2 and 3 need, and proof that it leaves `platform.audit_events` untouched. Only the FIX-ID-004 deletion path calls it; `CloseAccount` never does.
- The system-actor registry: its path under `contracts/schemas/`, its schema, the `anonymous` entry and its contract test.
- The ADR-0012 `actor_type` enum change and the R2 to R5 actor checks: every file, example and fixture touched.
- Status of ADR-0012 OD-0012-2 and OD-0012-3 and of ADR-0011 OD-0011-2 at plan time (OD-0012-1 and OD-0011-3 were decided by the founder on 2026-11-02).

End the plan with a numbered decision list. Each item states the recommended option, the alternatives and what adopting it permits. Adopt the recommended option of every decision that stays inside the delegated boundary (operating model sections 2 step 3 and 6) and proceed. A decision that selects a vendor, invents a founder, legal or commercial value, meets an ADR trigger (Constitution section 31), or changes sequence, ownership, a deployable, infrastructure, spend or a security control is recorded as an open owner decision in the plan and the PR. Label the PR `needs-owner` and stop only the part that depends on it.

Obtain the fresh-context plan critiques of the HIGH tier (one per lens: feasibility, governance) and resolve them. Validate the plan against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus the minimum supporting work. Tests go alongside the code.

Update the migrations, the system-actor registry and its schema under `contracts/schemas/`, `platform/events` envelope schema and examples, `platform/audit` and `platform/outbox` validation, the domain manifest and README, `domains/README.md` and `platform/database/README.md`.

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
- `/security-review` (personal data, identity mapping, audit actor).

Resolve each finding or record why not. Then mark the PR ready with the section 5 body, and set the requirement row to `IMPLEMENTED / AWAITING MERGE`.

## Phase 4 - Completion Report

```text
Requirement: FIX-ID-001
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

After the merge: every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Reconcile on `docs/reconcile-after-FIX-ID-001` (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

Do not mark DONE unless the Definition of Done is satisfied. The feature branch never sets its own requirement to DONE.
