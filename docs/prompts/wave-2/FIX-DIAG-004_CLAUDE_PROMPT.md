# Claude Implementation Prompt - FIX-DIAG-004

IMPLEMENT **FIX-DIAG-004 - Diagnosis & AI: canonical events and consumers**

Wave 2 sequence: **04/20**

## Dependencies

FIX-DIAG-002, FIX-ID-004, FIX-HOME-004, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004, FIX-RISK-002 (Part A). Parts B to D have their own rows and dependencies (FIX-DIAG-006, FIX-DIAG-007, FIX-DIAG-008).

Do not start until every dependency is DONE on `main` and every named ADR is Accepted on `main`, and the Wave 2 entry gates of `docs/execution/wave-2/execution-sequence.md` hold. The owner has approved no early start; unless a decision record says otherwise, the Wave 1 exit gate (FIX-VS-001) is an entry gate. If one is not met, stop and report which.

**Start analysis:** PART A (this row, events and the property consumers) CAN START before the Wave 1 exit gate, after FIX-DIAG-002 merges: FIX-ID-004 and FIX-HOME-004 are DONE, so the consumer runner and the Home event contracts exist. PART B (FIX-DIAG-006, media jobs) CAN START on a fake provider. PART C (AI provider adapter) CANNOT START until the AI vendor is chosen (OD-W2-01) and its ADR accepted. PART D (retention and deletion) CANNOT START until OD-W2-11 (hold protocol) is decided.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Repository & Workspace Specification
6. Canonical Event Catalog sections 3 to 10, 14 and 24 to 26; Initial Deployment Specification sections 22, 42, 65 and 66; `apps/ai-worker/README.md` ("What is deliberately not here"); `platform/retention/README.md`; `platform/queues`; `contracts/events/README.md`; FD-14 statements 5, 7 and 8; FIX-HOME-004 and FIX-ID-004 records; ADR-0011 (T3, E1, "Account deletion", "Retention expiry")
7. `docs/execution/wave-2/execution-sequence.md` and `docs/execution/wave-2/founder-decisions-needed.md`
8. FD-01 and FD-14 (`docs/01-business/founder-decisions/`); ADR-0010 to ADR-0014
- Authoritative requirement: `docs/requirements/wave-2/FIX-DIAG-004.md`

## Objective

Publish Diagnosis's material state changes as registered canonical events through the outbox, consume the events it needs, and run the media and AI pipeline as idempotent jobs in the AI worker, with raw-media retention and deletion. This is the largest Wave 2 requirement: the catalog row says "events and consumers", but specification section 16 puts all eight jobs here too and no other row owns them. It is therefore delivered as four catalog rows, each its own pull request: this row is Part A (events and the property consumers); Part B is FIX-DIAG-006 (media jobs), Part C FIX-DIAG-007 (AI provider), Part D FIX-DIAG-008 (retention and deletion). IMPLEMENT ONLY THE PART YOU ARE ASKED FOR; this row is DONE when Part A is. Diagnosis photos are kept with the home record like key frames and deleted with personal media on account deletion; the extracted audio track stays open (OD-DIAG-001-02).

## Non-Negotiable Rules

- One monorepo; five clients and three backend deployables. No new deployable, database, queue or domain dependency. A new service or a self-hosted model needs an ADR.
- Thirteen domains are logical modules. No cross-domain table write or repository/infrastructure import; state changes only through the owning domain's operations (ADR-0011).
- Authority, policy and consent are server-side; client, cache and projections are non-authoritative.
- Vendor SDKs only behind adapters; no vendor name outside its adapter. Never select, name or assume an AI, screening or payment vendor.
- Do not invent founder, legal or commercial values (Constitution section 33): no safety threshold, hazard list, DIY rule, media limit, retention period, consent or disclaimer wording, trade list, price, pilot community or ZIP code. Record each as an open decision with its register ID (`OD-W2-nn`, FD-xx, OD-xxx), keep a governed placeholder marked "not for release", and stop only the part that depends on it.
- AI is decision support: a provider timeout, malformed output or unsupported content is never a diagnosis; safety and access fail closed; with no active safety policy the outcome is human review.
- AI analysis, human review and technician finding are distinct records; every AI result records provider, model, prompt, rule and property-context versions.
- Raw media and credentials are private in R2; signed access is short-lived; no media, transcript, signed link, object key, credential, token or personal data in a log, event, analytics record or URL.
- Critical events use the transactional outbox; consumers are idempotent (`consumeOnce`).
- ADR-0010 to ADR-0014 are shared contracts. If one is insufficient, stop the affected part and propose an amendment for the founder.
- Material architecture change (Constitution section 31) means an ADR proposal; stop only the affected portion.
- Do not edit specifications or the catalog: write proposed amendments in the plan.

## Phase 1 - Plan Before Code

Follow operating model section 2:

1. Confirm eligibility as above.
2. Create `req/FIX-DIAG-004-<slug>` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-DIAG-004-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. Review tier: **HIGH**.
4. The plan covers the Primary Flow, the acceptance criteria mapped to tests, the files and packages expected to change, the shared-file ownership with any requirement running at the same time, and a numbered decision list (recommended option, alternatives, what adopting it permits).
5. Validate the plan against the Constitution and the accepted ADRs.
6. Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, label the PR `needs-owner`, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires, then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-DIAG-004`. Set the requirement to `IN PROGRESS` in the progress report when implementation starts and to `IMPLEMENTED / AWAITING MERGE` when the PR is ready (Operating Manual section 24).

## Phase 3 - Verify

Run every applicable root command at the final commit (operating model section 4), staging new files first so `pnpm secrets:scan` sees them:

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration --concurrency=1      (needs DATABASE_URL and REDIS_URL)
pnpm test:contract
pnpm test:e2e                              (client requirements)
pnpm db:validate                           (needs DATABASE_URL)
pnpm contracts:validate
pnpm events:validate
pnpm build
pnpm bundles:check
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

If a command does not exist or does not apply, say so with the reason; never fabricate a pass. Commit and push the verified state. Run the review stack for the tier (operating model section 3), resolve or record every finding, and merge only under section 2 step 8. After a merge that touches a deployable's watched paths, run the smoke check (`node scripts/railway/smoke.mjs`) for Development and Staging, once per batch.

## Phase 4 - Completion Report

```text
Requirement: FIX-DIAG-004 - Diagnosis & AI: canonical events and consumers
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
Proposed specification or catalog amendments:
Follow-ups:
Progress report:               updated for this requirement on the branch | not affected (reason)
```

The branch never marks the requirement DONE. DONE is set by the reconciliation after the merge.
