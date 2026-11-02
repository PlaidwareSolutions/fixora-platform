# Claude Implementation Prompt - FIX-VS-001

IMPLEMENT **FIX-VS-001 - Account + Property end-to-end**

Wave 1 sequence: **21/21**

## Dependencies

FIX-ID-001, FIX-HOME-001, FIX-ID-004, FIX-HOME-004, FIX-HOME-006, FIX-HO-002, FIX-HO-003, ADR-0011 Cross-domain call pattern

Do not start until every dependency is DONE on `main`, ADR-0011 is Accepted and the readiness proof suite of PR #145 passes on `main`. The Staging part (AC-14) also needs the identity provider founder round (OD-HO-001-04), its Accepted ADR and the owner decisions OD-VS-001-01, -02 and -03; the CI part does not wait for them. The waitlist join uses the fifth FD-14 consent type decided by the founder on 2026-11-02 (OD-0011-3).

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model
5. Fixora Repository & Workspace Specification
6. Wave 1 execution sequence (`docs/execution/wave-1/execution-sequence.md`: entry gates, exit gate, "Wave 2 Readiness")
7. The Wave 1 readiness proof (`docs/execution/wave-0/execution-sequence.md`, "Wave 1 Readiness Proof") and its suite from PR #145
8. Customer & Identity and Home Intelligence Domain Specifications
9. `apps/api/README.md`, `apps/worker/README.md`, `platform/outbox/README.md`, `platform/idempotency/README.md`
10. `scripts/railway/smoke.mjs` and `deploy/railway/README.md`
11. `docs/requirements/wave-1/FIX-HO-001.md` to `FIX-HO-003.md`, `FIX-ID-004.md`, `FIX-HOME-004.md`, `FIX-HOME-006.md`
- Authoritative requirement: `docs/requirements/wave-1/FIX-VS-001.md`
- Accepted ADRs: ADR-0010 Policy engine semantics; ADR-0011 Cross-domain call pattern; ADR-0012 Role vocabulary; the ADR recording the identity provider choice (Staging part)

## Objective

Prove the Account + Property journey end to end: browser sign-in, household, zone check, property creation with its audit and outbox rows in one transaction, dispatch and once-only consumption of `PROPERTY_CREATED` by Customer & Identity in the worker, and the dashboard, with one correlation identifier across every hop. Run it in CI with the test provider and on Staging with the chosen provider; the Staging run is the Wave 2 readiness evidence.

## Non-Negotiable Rules

- One monorepo; five clients and three backend deployables. No new deployable, database, queue or domain dependency.
- Thirteen domains are logical modules of one modular monolith. No cross-domain table write or repository/infrastructure import; state changes only through the owning domain's operations.
- Business authority stays server-side. Client, cache and query state are derived and non-authoritative; route guards grant nothing.
- Vendor SDKs only behind adapters; no vendor name outside its adapter.
- No secret in source control or a browser bundle; public configuration only through the `PUBLIC_*` path of `@fixora/platform-config`.
- Do not invent founder, legal or commercial values (Constitution section 33): no launch-market name, pilot community, ZIP code, retention duration, terms or consent wording, or vendor. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, keep a governed placeholder, and stop only the part that depends on it.
- ADR-0010, ADR-0011 and ADR-0012 are shared contracts. If one is insufficient, stop the affected part and propose an amendment for the founder; do not work around it.
- Material architecture change (Constitution section 31) -> ADR proposal; stop only the affected portion.
- No new feature, operation, event, migration or screen. A defect found on the path is fixed in the owning requirement's area with a regression test, never worked around in the slice.
- Assertions read rows read-only; fixtures are created through domain operations; the test never writes a domain table.
- The test provider is composed only in the CI test composition.
- No Railway, provider or database credential in GitHub; the Staging run is executed from the local machine, as the smoke check is.
- No pilot community name or ZIP code; use the placeholder seed (FD-01 F-1, F-4).

## Phase 1 - Plan Before Code

Follow the Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`) section 2:

1. Confirm eligibility: every dependency DONE on `main`, every named ADR Accepted on `main`, and the Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` met. If one is not met, stop and report which.
2. Create `req/FIX-VS-001-account-property-e2e` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current at every step change (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-VS-001-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. State the review tier: **HIGH** (authentication, personal data, a transaction spanning audit and outbox, and a run against a deployed environment).
4. The plan covers:
   - the hops of the journey and, for each, where the correlation identifier is read and how (response header, captured API log line, `platform.audit_events`, `platform.outbox_events`, job envelope, worker log line, processed marker);
   - whether the worker already logs a correlated per-event line at info (FIX-ID-004 or PR #145); if not, the minimal logging-only addition to the consumer runner;
   - the CI composition: API with the test provider, the worker with the dispatcher and the FIX-ID-004 consumer against CI Redis, the homeowner app, and the step in the existing CI job without a new job;
   - the fault injections: worker stopped, consumer failing once, fault before commit, event redelivery, HTTP retry with the same key;
   - how the run gets an open zone: fixture coverage in CI and synthetic, non-pilot coverage on Staging, both set by a `platform_admin` through the FIX-HOME-006 commands, with the Staging region closed again afterwards (OD-VS-001-03);
   - the measurement of the time from property creation to the access grant, and the client retry bound recorded from it (ADR-0011 option P-a);
   - the negative paths with their no-rows-written checks;
   - the Staging run: provider test identities (OD-VS-001-01), approval for synthetic records and the read-only check of audit and outbox rows (OD-VS-001-02), the Railway log reads, and the evidence posted on the PR;
   - the test matrix mapped to AC-01 to AC-17, and the files expected to change.
5. Validate the plan against the Architecture Constitution and the accepted ADRs.
6. End the plan with a numbered decision list (recommended option, alternatives, what adopting it permits). Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption in the plan and the PR body. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, add the `needs-owner` label to the PR, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires (section 3), then commit and push the plan.

## Phase 2 - Implement

Implement only the slice and its minimum supporting work (test composition, helpers, at most the correlated worker log line), tests beside the code, commit subjects starting with `FIX-VS-001`. Update `tests/README.md`. Set this requirement to `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`, in the progress report on the branch. If the Staging part is blocked by an open owner decision, deliver the CI part, record the block on the PR with the `needs-owner` label, and leave AC-14 unticked: the requirement is not DONE until AC-14 passes.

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

If a command does not exist yet, or does not apply, state that explicitly with the reason. Never fabricate a passing result. Commit and push the verified state: it is a delivery point (CLAUDE.md, "Process"). Then run the review stack of operating model section 3 for the tier (reviewer lenses with a verifier per finding, `/code-review`, and `/security-review`), resolve or record every finding, convert the PR from draft with the section 5 body, and merge only under section 2 step 8. After the merge, run the smoke check on Development and Staging (`node scripts/railway/smoke.mjs`) before the next requirement starts (AC-15 needs it at the commit of the Staging run), then reconcile and publish (section 7).

## Phase 4 - Completion Report

```text
Requirement: FIX-VS-001 - Account + Property end-to-end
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
