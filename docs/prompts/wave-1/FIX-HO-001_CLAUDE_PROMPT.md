# Claude Implementation Prompt - FIX-HO-001

IMPLEMENT **FIX-HO-001 - Authentication and household entry**

Wave 1 sequence: **18/21**

## Dependencies

FIX-ID-002, FIX-ID-005, FIX-API-002, FIX-SEC-001, FIX-SEC-002, Identity provider founder round (OD-HO-001-04; Architecture Constitution section 33)

Do not start until every dependency is DONE on `main` and the identity provider founder round has been held with its choice recorded in an Accepted ADR (Wave 1 entry gate 5). Never select, name or assume a vendor yourself.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model
5. Fixora Repository & Workspace Specification
6. Client & Experience Architecture Standard
7. Homeowner App Specification
8. Customer & Identity Domain Specification
9. API & Contract Specification (sections 4 to 9, 12, 13, 24)
10. `platform/auth/README.md`, `packages/auth-client/README.md`, `packages/api-client/README.md`, `apps/homeowner/README.md`
11. `docs/implementation/FIX-API-002-plan.md` (owner decisions of 2026-10-31), `docs/implementation/FIX-PLAT-004-plan.md` (D-2, D-7), `docs/implementation/FIX-SEC-002-plan.md` (OD-SEC-002-08, -11, -12, -15)
12. FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`)
- Authoritative requirement: `docs/requirements/wave-1/FIX-HO-001.md`
- Accepted ADRs: ADR-0012 Role vocabulary; the ADR recording the identity provider choice

## Objective

Let a homeowner sign in through the chosen identity provider, be registered as a Fixora user, accept the terms and create or join a household. As the first web-app requirement that calls the API, choose the typed client generator and generate `@fixora/api-client`, give `@fixora/auth-client` its first API behind a port, and create the browser E2E harness (`tests/e2e`, Playwright) that FIX-HO-002, FIX-HO-003 and FIX-VS-001 reuse.

## Non-Negotiable Rules

- One monorepo; five clients and three backend deployables. No new deployable, database, queue or domain dependency.
- Thirteen domains are logical modules of one modular monolith. No cross-domain table write or repository/infrastructure import; state changes only through the owning domain's operations.
- Business authority stays server-side. Client, cache and query state are derived and non-authoritative; route guards grant nothing.
- Vendor SDKs only behind adapters; no vendor name outside its adapter.
- No secret in source control or a browser bundle; public configuration only through the `PUBLIC_*` path of `@fixora/platform-config`.
- Do not invent founder, legal or commercial values (Constitution section 33): no launch-market name, pilot community, ZIP code, retention duration, terms or consent wording, or vendor. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, keep a governed placeholder, and stop only the part that depends on it.
- ADR-0010, ADR-0011 and ADR-0012 are shared contracts. If one is insufficient, stop the affected part and propose an amendment for the founder; do not work around it.
- Material architecture change (Constitution section 31) -> ADR proposal; stop only the affected portion.
- Use only `@fixora/api-client` (generated from `contracts/api/openapi.yaml`); never hand-write a path, type or DTO, never parse an English error message.
- Every screen defines loading, empty, error, retry, conflict, access-denied, session-expired and offline states (Client Standard sections 8, 25, 26; template section 8, "Client/PWA Prompt").
- No service worker, Web App Manifest or offline mutation in Wave 1 (FIX-HO-018, FIX-HO-019); no client feature flag (no flag store in Wave 1, founder decision of 2026-11-02).
- `@fixora/platform-auth` stays server-only. The test provider is composed only in tests, never in a deployed bootstrap.
- Terms acceptance carries no consent; the FD-14 consents are separate choices and are not asked here (FD-14 statement 1). Terms and privacy text is a governed placeholder marked "not for release".
- No credential, token, idempotency key, email address or provider subject in a log, report, analytics event or URL.

## Phase 1 - Plan Before Code

Follow the Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`) section 2:

1. Confirm eligibility: every dependency DONE on `main`, every named ADR Accepted on `main`, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` met, including gate 5 (identity provider founder round). If one is not met, stop and report which.
2. Create `req/FIX-HO-001-auth-household-entry` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current at every step change (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-HO-001-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. State the review tier: **HIGH** (authentication, personal data, an external provider and new security headers).
4. The plan covers:
   - the Customer & Identity operations called, from `contracts/api/openapi.yaml`, with their permission (ADR-0012), idempotency and expected-version rules;
   - the routes and screens, their client state (Client Standard section 3 categories) and every async, error and conflict state;
   - the client generator: options, determinism, the staleness check in CI, and the new development dependency recorded for the owner (FIX-API-002 D2 precedent);
   - the `@fixora/auth-client` port and the location of the one adapter module that may import the provider's browser SDK, with the README boundary changes this needs;
   - the server-side provider adapter behind `AuthenticationProvider` (FIX-PLAT-008 conventions) and its configuration, or the requirement that delivered it (OD-HO-001-01);
   - the session mechanism and credential transport within the chosen provider's model; if it changes the API's `Authorization: Bearer` transport (FIX-PLAT-004 D-7), a server-side session, a backend-for-frontend or a cookie credential, write an ADR proposal and stop that part (OD-HO-001-02);
   - the CSP directive list and secure headers of the homeowner origin, cookie flags and CSRF protection if a cookie is used, `Cache-Control: no-store` on authenticated pages (the requirement mandates these controls; the directive list is an engineering decision shown to the owner on the PR); HSTS waits for OD-SEC-002-15;
   - Turnstile only if FIX-ID-002 bound a challenged route and OD-SEC-002-11 and -12 are decided;
   - the `PUBLIC_*` configuration keys and their delivery to the browser, and the owner actions per environment (provider tenant, redirect addresses, values);
   - correlation and client headers, the idempotency-key lifecycle per intent, the vendor-neutral client reporting port and the funnel event definitions;
   - the E2E harness under `tests/e2e`: the API composed with the test provider, real PostgreSQL, and its step in the existing CI job without a new job (`.github/workflows/ci.yml`, `scripts/check-ci-workflow.mjs`);
   - the household roles decided by the founder on 2026-11-02 (ADR-0012 R20: the creator is `owner`), no screening state (ADR-0011 OD-0011-1: no screening in Wave 1), and joining by invitation deferred to the wave that ships invitation sending (AC-05);
   - the test matrix mapped to AC-01 to AC-17, and the files and packages expected to change.
5. Validate the plan against the Architecture Constitution and the accepted ADRs.
6. End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption in the plan and the PR body. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, add the `needs-owner` label to the PR, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires (section 3), then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-HO-001`. Generate the client; do not hand-edit generated output. Update `apps/homeowner/README.md`, `apps/homeowner/.env.example` (names and comments only), `packages/api-client/README.md`, `packages/auth-client/README.md`, `packages/README.md` and `tests/README.md`. Set this requirement to `IN PROGRESS` in the progress report when implementation starts and to `IMPLEMENTED / AWAITING MERGE` when the PR is ready (Operating Manual section 24, branch rule). A missing Customer & Identity operation goes back to its owner as a change request; do not add API operations here.

## Phase 3 - Verify

Run every applicable root command at the final commit (operating model section 4). Stage new files first: `pnpm secrets:scan` (inside `pnpm lint`) reads the git index.

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration --concurrency=1      (needs DATABASE_URL and REDIS_URL)
pnpm test:contract
pnpm test:e2e
pnpm db:validate                           (needs DATABASE_URL)
pnpm contracts:validate
pnpm events:validate
pnpm build
pnpm bundles:check
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

If a command does not exist yet, or does not apply, state that explicitly with the reason. Never fabricate a passing result. Commit and push the verified state: it is a delivery point (CLAUDE.md, "Process"). Then run the review stack of operating model section 3 for the tier (reviewer lenses with a verifier per finding, `/code-review`, and `/security-review`), resolve or record every finding, convert the PR from draft with the section 5 body, and merge only under section 2 step 8. After the merge, run the smoke check on Development and Staging (`node scripts/railway/smoke.mjs`) before the next requirement starts (this PR touches `homeowner-web` and, with the provider adapter, `fixora-api`), then reconcile and publish (section 7).

## Phase 4 - Completion Report

```text
Requirement: FIX-HO-001 - Authentication and household entry
Status:
Review tier:
Implemented:
Files changed:
Migrations:
API/contracts:
Events/jobs:
Tests/results:                 (per acceptance criterion: test name and result)
Deployment/config:
Security/privacy:
Observability:
Open decisions:                (register ID, owner, what it blocks)
ADR created/needed:
Follow-ups:
Progress report:               updated for this requirement on the branch | not affected (reason) - Operating Manual section 24
```

The branch never marks the requirement DONE. DONE is set by the reconciliation after the merge, when the Definition of Done is satisfied on `main`.
