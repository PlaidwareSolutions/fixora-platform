# Claude Implementation Prompt - FIX-ID-002

IMPLEMENT **FIX-ID-002 - Customer & Identity: command/query application layer**

Wave 1 sequence: **08/21**

## Dependencies

FIX-ID-001, FIX-ID-003, FIX-API-003, FIX-API-004, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary

Start only when every dependency is DONE on `main`, every `ADR-NNNN` dependency is Accepted on `main`, and the Wave 1 entry gates hold (`docs/execution/wave-1/execution-sequence.md`, "Entry Gates"). A frozen public contract is not enough for an ADR dependency.

The commands call the FIX-ID-003 transitions and guards and do not re-implement them.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (`docs/00-governance/architecture-constitution.md`)
3. Fixora Claude Engineering Operating Manual (`docs/00-governance/claude-engineering-operating-manual.md`)
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Fixora Claude Build System Reference
6. Fixora Repository & Workspace Specification
7. Wave 1 Execution Sequence (`docs/execution/wave-1/execution-sequence.md`), entry gates and stop rules
8. Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`)
9. API & Contract Specification sections 3 to 9, 12, 13 and 33 (`docs/05-platform/api-contract-specification.md`)
10. ADR-0011 (T1 to T3, S1 to S6, R1, Wave 1 interactions, OD-0011-1) and ADR-0012 (R2 to R5, R10, R11, R16, R17, R19, R20), and the amendment of 2026-11-02 to the Customer & Identity specification (`ReinstateUser`)
11. FD-14 statements 1 to 3 and 8
12. `apps/api/README.md` (pipeline steps 5 to 9 and 14), `platform/auth/README.md`, `platform/audit/README.md`, `platform/idempotency/README.md`
13. `docs/implementation/FIX-SEC-002-plan.md` ("Deferred": first Turnstile flow, first rate-limited route)
14. The FIX-ID-001 and FIX-ID-003 implementation records
- Authoritative requirement: `docs/requirements/wave-1/FIX-ID-002.md`
- Accepted ADRs: ADR-0011, ADR-0012; ADR-0010 accepted through the same entry gate

## Objective

Expose the Customer & Identity commands and queries as authorised, idempotent, version-checked and audited application operations and `/api/v1` routes; publish the domain facade; and resolve the internal actor of every authenticated request.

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
- Every mutating route declares `idempotency: 'required'`; aggregate updates declare `concurrency: 'expected-version'`.
- Each route declares `access: { permission, resource }`; the pipeline calls `authorize` before it opens any transaction (ADR-0011 S5). Tests use the fake authoriser; the deployed API keeps `DENY_ALL_AUTHORIZER` until FIX-ID-005.
- Do not append events: the outbox refuses `pending` types until FIX-ID-004 registers them. Leave each command transaction ready for that append.
- `RegisterUser` invokes no screening policy and this requirement declares no port: the founder decided on 2026-11-02 that registration is not risk-screened in Wave 1 (ADR-0011 OD-0011-1).
- `ReinstateUser` (`SUSPENDED -> ACTIVE`, `platform_admin` only, reason required, audited) is in scope (OD-ID-003-02). Member removal is not: it is deferred to the wave that ships invitations.
- `CloseAccount` by a household's last owner promotes the earliest remaining member to `owner` in the same transaction (ADR-0012 R20). Only owners invite and revoke a property's access (OD-ID-005-01).
- Bind no Turnstile challenge or rate-limit bucket unless OD-SEC-002-11, -12 or -01 is decided first.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-ID-002-identity-application-layer` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH**. The requirement adds authenticated routes, personal data and account deletion.
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-ID-002-plan.md` with the Operating Manual section 3 checklist, kept proportional (about 100 to 150 lines). Report:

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

- The route paths beyond the four of API & Contract Specification section 13, and the surface (homeowner, operations or management) of each privileged command.
- Whether `RegisterUser` also creates the first household in the same transaction: this plan decides it (ADR-0011 "Account registration", ADR-0012 R13). The default is a separate `CreateHousehold` call; FIX-HO-001's flow follows this requirement's result.
- `resolveActor` wiring in the `apps/api` composition root; adding `actor_id` to the request context; whether `auth_subject` stays on the log line.
- Permission keys (`<resource>.<action>`, ADR-0012 R16) with each key's resource type and intended holders (R11, R17), DTOs and the HTTP mapping of the FIX-ID-003 domain codes.
- The ADR-0011 S5 `access` declaration on `defineRoute`: this is the first authenticated domain route, so this requirement builds it and closes finding Z-8.
- `CloseAccount` as a state change only: it erases nothing (ADR-0011, "Account closure"); deletion is FIX-ID-004's.
- The ADR-0011 T1 test helper and T2 architecture check, if no earlier Wave 1 requirement added them, and the `ARCH_DOMAIN_CROSS_IMPORT` rule (ADR-0011 S2), which this requirement owns as the first domain facade.
- The ADR-0012 R18 mark on the `CloseAccount` and `WithdrawConsent` permissions, and on no other. The `VerifyUser` system actor's registry entry is added by the provider-adapter requirement, not here.
- The pending-account limits (OD-ID-002-02), the invitation validity (OD-ID-002-01), invitation delivery (OD-ID-003-01), and when deletion happens (OD-0011-2): record the status of each and what stays fail-closed. The household roles, the last-owner closure case, the owner and member permissions and `ReinstateUser` were decided by the founder on 2026-11-02 (OD-0012-1, OD-ID-005-01, OD-ID-003-02).

End the plan with a numbered decision list. Each item states the recommended option, the alternatives and what adopting it permits. Adopt the recommended option of every decision that stays inside the delegated boundary (operating model sections 2 step 3 and 6) and proceed. A decision that selects a vendor, invents a founder, legal or commercial value, meets an ADR trigger (Constitution section 31), or changes sequence, ownership, a deployable, infrastructure, spend or a security control is recorded as an open owner decision in the plan and the PR. Label the PR `needs-owner` and stop only the part that depends on it.

Obtain the fresh-context plan critiques of the HIGH tier (one per lens: feasibility, governance) and resolve them. Validate the plan against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus the minimum supporting work. Tests go alongside the code.

Update `contracts/api/openapi.yaml`, the error catalog, `contracts/public.ts`, the domain manifest and README, `apps/api/README.md` and `contracts/api/README.md`.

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
- `/security-review` (authentication, authorisation, personal data, deletion).

Resolve each finding or record why not. Then mark the PR ready with the section 5 body, and set the requirement row to `IMPLEMENTED / AWAITING MERGE`.

## Phase 4 - Completion Report

```text
Requirement: FIX-ID-002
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

After the merge: every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Reconcile on `docs/reconcile-after-FIX-ID-002` (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

Do not mark DONE unless the Definition of Done is satisfied. The feature branch never sets its own requirement to DONE.
