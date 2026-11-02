# Claude Implementation Prompt - FIX-HO-002

IMPLEMENT **FIX-HO-002 - Property onboarding**

Wave 1 sequence: **19/21**

## Dependencies

FIX-HO-001, FIX-HOME-002, FIX-HOME-005, FIX-HOME-006

Do not start until every dependency is DONE on `main`. This requirement may run in parallel with FIX-HO-003 once FIX-HO-001 has merged; the two touch the same app, so agree file ownership in both plans before either implements.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model
5. Fixora Repository & Workspace Specification
6. Client & Experience Architecture Standard
7. Homeowner App Specification (section 7, "Onboard Home")
8. Home Intelligence Domain Specification
9. FD-01 (`docs/01-business/founder-decisions/FD-01-launch-corridor.md`) and FD-14 ("Waitlist entries")
10. `docs/requirements/wave-1/FIX-HO-001.md`, `FIX-HOME-002.md`, `FIX-HOME-005.md`, `FIX-HOME-006.md`
- Authoritative requirement: `docs/requirements/wave-1/FIX-HO-002.md`
- Accepted ADRs: ADR-0011 Cross-domain call pattern; ADR-0012 Role vocabulary

## Objective

Let a signed-in homeowner enter their address, learn from the server whether it is served (ZIP-first zone check), and either create the property and optionally record systems and equipment as user-provided facts, or join the waitlist for their area with a separate, withdrawable consent.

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
- The client holds no ZIP list, zone, market, community or time-zone constant; the zone decision comes only from the FIX-HOME-006 operation (FD-01; Constitution section 26).
- No pilot community name or ZIP code anywhere, including fixtures (FD-01 F-1, F-4); use the placeholder seed or fixture zones created through FIX-HOME-006 operations.
- The waitlist consent is separate, not pre-selected and not combined with terms or marketing (FD-14 statement 1); its wording is a governed placeholder until counsel review (FD-14 F-1).
- No device location request; no geocoder, map or address-validation vendor.
- No address, ZIP code or consent text in a log, report or analytics event.

## Phase 1 - Plan Before Code

Follow the Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`) section 2:

1. Confirm eligibility: every dependency DONE on `main`, every named ADR Accepted on `main`, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` met. If one is not met, stop and report which.
2. Create `req/FIX-HO-002-property-onboarding` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current at every step change (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-HO-002-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. State the review tier: **HIGH** (personal data (addresses) and consent).
4. The plan covers:
   - the operations called (Home Intelligence property creation and read, systems and equipment, the ZIP-only zone check, waitlist join and leave; Customer & Identity consent grant and withdrawal as separate calls, ADR-0011 T1), with permissions, idempotency and expected-version rules from the contract;
   - the routes and screens, including the equipment step as its own route usable for an existing property, and the agreement with FIX-HO-003 on which of the two adds the dashboard link;
   - every async, error, conflict and access-denied state, and the zone-check failure state that shows neither outcome;
   - the consent screen and the leave-waitlist path: consent through FIX-ID-002, join and leave through FIX-HOME-006, leaving does not withdraw consent; the waitlist consent is the fifth FD-14 type (OD-0011-3, decided 2026-11-02) with counsel's wording pending (a governed placeholder); an out-of-area homeowner may also create the property record (OD-HOME-006-01, decided 2026-11-02);
   - the bounded retry on a 404 for the new property before the access grant arrives, then the pending state (ADR-0011 option P-a), and the E2E composition with the worker and Redis;
   - the funnel event definitions (with `market_id` at most) and the reporting of failures;
   - the test matrix mapped to AC-01 to AC-14, the fixture strategy for zones, and the files expected to change.
5. Validate the plan against the Architecture Constitution and the accepted ADRs.
6. End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption in the plan and the PR body. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, add the `needs-owner` label to the PR, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires (section 3), then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-HO-002`. Reuse `@fixora/api-client`, `@fixora/auth-client` and the `tests/e2e` harness of FIX-HO-001; regenerate the client if the contract changed, never hand-edit it. Update `apps/homeowner/README.md` (routes, events, states). Set this requirement to `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`, in the progress report on the branch. A missing server operation goes back to the Home Intelligence owner; do not add API operations, migrations or zone data here.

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

If a command does not exist yet, or does not apply, state that explicitly with the reason. Never fabricate a passing result. Commit and push the verified state: it is a delivery point (CLAUDE.md, "Process"). Then run the review stack of operating model section 3 for the tier (reviewer lenses with a verifier per finding, `/code-review`, and `/security-review`), resolve or record every finding, convert the PR from draft with the section 5 body, and merge only under section 2 step 8. After the merge, run the smoke check on Development and Staging (`node scripts/railway/smoke.mjs`) before the next requirement starts (this PR touches `homeowner-web`), then reconcile and publish (section 7).

## Phase 4 - Completion Report

```text
Requirement: FIX-HO-002 - Property onboarding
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
