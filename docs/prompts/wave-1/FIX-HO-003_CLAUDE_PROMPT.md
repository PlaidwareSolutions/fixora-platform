# Claude Implementation Prompt - FIX-HO-003

IMPLEMENT **FIX-HO-003 - Property dashboard / Digital Twin**

Wave 1 sequence: **20/21**

## Dependencies

FIX-HO-001, FIX-HOME-002, FIX-HOME-005

Do not start until every dependency is DONE on `main`. This requirement may run in parallel with FIX-HO-002 once FIX-HO-001 has merged; agree file ownership in both plans before either implements.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model
5. Fixora Repository & Workspace Specification
6. Client & Experience Architecture Standard
7. Homeowner App Specification
8. Home Intelligence Domain Specification (sections 5, 6, 8)
9. Architecture Constitution section 8 (provenance) and the revised roadmap's Phase C exit gate (`docs/02-architecture/revised-roadmap.md`, section 9)
10. `docs/requirements/wave-1/FIX-HO-001.md`, `FIX-HOME-002.md`, `FIX-HOME-005.md`
- Authoritative requirement: `docs/requirements/wave-1/FIX-HO-003.md`
- Accepted ADRs: ADR-0011 Cross-domain call pattern; ADR-0012 Role vocabulary

## Objective

Show the homeowner a read-only view of their Property Digital Twin: address, market and community, systems and equipment, and for every fact its provenance (user-provided, inferred, template-derived, confirmed; disputed or superseded), its time and its confidence, so that an inferred fact is never presented as confirmed.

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
- Read-only: no mutation, no fact dispute or correction, no equipment editing (the FIX-HO-002 equipment step owns adding).
- Provenance comes from the server; the client never derives or upgrades it, and an unknown value falls back to "other source", never to confirmed (Constitution section 8).
- Times render in the time zone the server data names; no time-zone literal.
- No warranty coverage statement and no document is shown (FD-13 and FD-14 F-4 stay open).
- Cached property data is dropped on 403, 404 and sign-out.

## Phase 1 - Plan Before Code

Follow the Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`) section 2:

1. Confirm eligibility: every dependency DONE on `main`, every named ADR Accepted on `main`, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` met. If one is not met, stop and report which.
2. Create `req/FIX-HO-003-property-dashboard` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current at every step change (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-HO-003-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. State the review tier: **STANDARD** (read-only presentation of server data; raise to HIGH if the plan finds personal-data handling beyond the in-memory query cache).
4. The plan covers:
   - the Home Intelligence queries called and the provenance and status enumerations they return;
   - the label for every provenance category and status the server returns, with the "other source" fallback; the client maps no source type to a category itself; and the accessibility of the labels (text, not colour alone);
   - the bounded retry on a 404 for a just-created property, then the pending state (ADR-0011 option P-a), and the E2E composition with the worker and Redis;
   - the routes (`/property`, `/property/equipment`, the property picker, fact detail), their states and the query-cache invalidation rules;
   - the agreement with FIX-HO-002 on the link to the equipment step;
   - the funnel event definitions and failure reporting;
   - the test matrix mapped to AC-01 to AC-12, the fixture strategy for facts of each provenance (domain operations or the domain's own fixtures only), and the files expected to change.
5. Validate the plan against the Architecture Constitution and the accepted ADRs.
6. End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption in the plan and the PR body. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, add the `needs-owner` label to the PR, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires (section 3), then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-HO-003`. Reuse `@fixora/api-client`, `@fixora/auth-client` and the `tests/e2e` harness of FIX-HO-001. Update `apps/homeowner/README.md` (routes, events, states). Set this requirement to `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`, in the progress report on the branch. A missing query or enumeration goes back to the Home Intelligence owner.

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

If a command does not exist yet, or does not apply, state that explicitly with the reason. Never fabricate a passing result. Commit and push the verified state: it is a delivery point (CLAUDE.md, "Process"). Then run the review stack of operating model section 3 for the tier (reviewer lenses with a verifier per finding, `/code-review`), resolve or record every finding, convert the PR from draft with the section 5 body, and merge only under section 2 step 8. After the merge, run the smoke check on Development and Staging (`node scripts/railway/smoke.mjs`) before the next requirement starts (this PR touches `homeowner-web`), then reconcile and publish (section 7).

## Phase 4 - Completion Report

```text
Requirement: FIX-HO-003 - Property dashboard / Digital Twin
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
