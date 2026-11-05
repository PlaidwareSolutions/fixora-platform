# Claude Implementation Prompt - FIX-DIAG-006

IMPLEMENT **FIX-DIAG-006 - Diagnosis & AI: media processing jobs (Part B)**

Wave 2 sequence: **05/20**

## Dependencies

FIX-DIAG-002, FIX-DIAG-004, FIX-ID-004, FIX-EVT-004, FIX-DATA-004, FIX-DEP-005, FIX-PLAT-008

Do not start until every dependency is DONE on `main` and every named ADR is Accepted on `main`, and the Wave 2 entry gates of `docs/execution/wave-2/execution-sequence.md` hold. The owner has approved no early start; unless a decision record says otherwise, the Wave 1 exit gate (FIX-VS-001) is an entry gate. If one is not met, stop and report which.

**Start analysis:** CAN START on a fake provider once Part A (FIX-DIAG-004) has registered `MEDIA_UPLOADED` and `MEDIA_PROCESSING_COMPLETED`. FFmpeg in the worker image is a build change recorded for the owner. The owner has approved no early start.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Repository & Workspace Specification
6. Canonical Event Catalog sections 3 to 10, 14 and 24 to 26; Initial Deployment Specification sections 22, 42, 65 and 66; Diagnosis specification sections 9, 10, 16 and 17; `apps/ai-worker/README.md` ("What is deliberately not here"); `platform/queues`; `platform/storage`; `contracts/events/README.md`; FD-14 statements 5, 7 and 8; the FIX-DIAG-002 and FIX-DIAG-004 records (hand-offs H-2 and H-3); ADR-0011 (T3, E1); ADR-0012
7. `docs/execution/wave-2/execution-sequence.md` and `docs/execution/wave-2/founder-decisions-needed.md`
8. FD-01 and FD-14 (`docs/01-business/founder-decisions/`); ADR-0010 to ADR-0014
- Authoritative requirement: `docs/requirements/wave-2/FIX-DIAG-006.md`

## Objective

Run the media half of the Diagnosis pipeline as idempotent jobs in the AI worker: the consumer of `MEDIA_UPLOADED` and the jobs `ValidateMedia`, `ExtractFrames`, `ExtractAudio` and `TranscribeMedia` (the last on the provider port, with a fake), with validation before any expensive work and `MEDIA_PROCESSING_COMPLETED` published. IMPLEMENT ONLY THIS PART; the AI provider (FIX-DIAG-007) and retention and deletion (FIX-DIAG-008) are separate rows. Diagnosis photos are kept with the home record like key frames; the extracted audio track stays open (OD-DIAG-001-02).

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
2. Create `req/FIX-DIAG-006-<slug>` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-DIAG-006-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. Review tier: **HIGH**.
4. The plan covers the Primary Flow, the acceptance criteria mapped to tests, the files and packages expected to change, the shared-file ownership with any requirement running at the same time, and a numbered decision list (recommended option, alternatives, what adopting it permits).
5. Validate the plan against the Constitution and the accepted ADRs.
6. Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, label the PR `needs-owner`, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires, then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-DIAG-006`. Set the requirement to `IN PROGRESS` in the progress report when implementation starts and to `IMPLEMENTED / AWAITING MERGE` when the PR is ready (Operating Manual section 24).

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
Requirement: FIX-DIAG-006 - Diagnosis & AI: media processing jobs (Part B)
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
