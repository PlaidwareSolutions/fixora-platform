# Claude Implementation Prompt - FIX-HO-021

IMPLEMENT **FIX-HO-021 - Password sign-up, email verification, password reset and passkey registration**

Wave 2 sequence: **12/20**

## Dependencies

FIX-HO-001, FIX-ID-005, FIX-SEC-002

Do not start until every dependency is DONE on `main` and every named ADR is Accepted on `main`, and the Wave 2 entry gates of `docs/execution/wave-2/execution-sequence.md` hold. The owner has approved no early start; unless a decision record says otherwise, the Wave 1 exit gate (FIX-VS-001) is an entry gate. If one is not met, stop and report which.

**Start analysis:** CAN START as soon as FIX-HO-001 is DONE on `main` (it is, 2026-11-04); it needs a free implementation slot and, if another requirement is editing `apps/homeowner`, a recorded file-ownership agreement. Live Stytch checks wait for the owner's sealed variables (OD-HO-001-03) and the dashboard settings of OD-HO-021-02. It is delivered before the first invited users.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Repository & Workspace Specification
6. FIX-HO-001 requirement and its dated notes of 2026-11-04; `docs/implementation/FIX-HO-001-plan.md` sections 2.7 to 2.10; `apps/homeowner/src/lib/sign-in-provider.ts`; `packages/auth-client/README.md`; OD-HO-001-04 (`docs/01-business/founder-decisions/`); Homeowner App Specification (sections 5, 7, 10, 11, 14, 16 to 22); Client & Experience Architecture Standard (sections 3 to 8, 15 to 17, 21 to 26); Customer & Identity Domain Specification (registration, verification)
7. `docs/execution/wave-2/execution-sequence.md` and `docs/execution/wave-2/founder-decisions-needed.md`
8. FD-01 and FD-14 (`docs/01-business/founder-decisions/`); ADR-0010 to ADR-0014
- Authoritative requirement: `docs/requirements/wave-2/FIX-HO-021.md`

## Objective

Let a homeowner create an account with an email address and a password, prove the email address, reset a forgotten password and register a passkey, so that every sign-in method the founder decided on is usable before the first invited users. The problem to solve, from FIX-HO-001: a password created in the provider's SDK has an unverified email, so an account can stick at `/account/pending`; `Manage user data` is off in Stytch and may need turning on; the `HOMEOWNER_OFFERED` configuration brings the hidden buttons back; Google and Apple need provider credentials, and Apple needs a paid developer account, which stays a spend decision (OD-HO-021-01). The design is left to your plan.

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
2. Create `req/FIX-HO-021-<slug>` from current `main`, push it, open its draft PR at once and keep its `fixora-now` block current (`node scripts/progress-site/now.mjs`).
3. Write `docs/implementation/FIX-HO-021-plan.md` with the Operating Manual section 3 checklist, proportional to the requirement. Review tier: **HIGH** (authentication; run `/security-review`).
4. The plan covers the Primary Flow, the acceptance criteria mapped to tests, the files and packages expected to change, the shared-file ownership with any requirement running at the same time, and a numbered decision list (recommended option, alternatives, what adopting it permits).
5. Validate the plan against the Constitution and the accepted ADRs.
6. Adopt every recommendation inside the delegated boundary (operating model section 6) and record the adoption. A decision that selects a vendor, sets a founder, legal or commercial value, meets an ADR trigger, or changes sequence, ownership, a deployable, infrastructure, spend or a security control is an open owner decision: record it, label the PR `needs-owner`, stop that part and continue the rest.
7. Get the fresh-context plan critique the tier requires, then commit and push the plan.

## Phase 2 - Implement

Implement only this requirement plus minimum supporting code, tests beside the code, commit subjects starting with `FIX-HO-021`. Set the requirement to `IN PROGRESS` in the progress report when implementation starts and to `IMPLEMENTED / AWAITING MERGE` when the PR is ready (Operating Manual section 24).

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
Requirement: FIX-HO-021 - Password sign-up, email verification, password reset and passkey registration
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
