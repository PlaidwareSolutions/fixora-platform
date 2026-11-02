# Claude Implementation Prompt - FIX-ID-004

IMPLEMENT **FIX-ID-004 - Customer & Identity: canonical events and consumers**

Wave 1 sequence: **13/21**

## Dependencies

FIX-ID-002, FIX-HOME-004, FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004

Start only when every dependency is DONE on `main`, every `ADR-NNNN` dependency is Accepted on `main`, and the Wave 1 entry gates hold (`docs/execution/wave-1/execution-sequence.md`, "Entry Gates"). A frozen public contract is not enough for an ADR dependency.

The system-actor registry is FIX-ID-001's; append one entry per consumer and one for `AccountDeletionWorkflow`. The hold query of FIX-RISK-002 is read through a declared port before any deletion.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution (`docs/00-governance/architecture-constitution.md`)
3. Fixora Claude Engineering Operating Manual (`docs/00-governance/claude-engineering-operating-manual.md`)
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. Fixora Claude Build System Reference
6. Fixora Repository & Workspace Specification
7. Wave 1 Execution Sequence (`docs/execution/wave-1/execution-sequence.md`), entry gates and stop rules
8. Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`)
9. Canonical Event Catalog sections 3, 12, 24 and 29 (`docs/05-platform/canonical-event-catalog.md`); `contracts/events/README.md`
10. `platform/outbox/README.md`, `platform/idempotency/README.md`, `platform/queues/README.md`, `platform/observability/README.md`, `apps/worker/README.md` ("What is deliberately not here")
11. ADR-0011 (T1, T3, E1, Wave 1 interactions) and ADR-0012 (R2, R4, R14, system-actor registry); ADR-0011 "Account deletion", sub-decision P-a and OD-0011-2
12. FD-14 statements 2, 3 and 8 and the consequences table
13. `docs/implementation/FIX-EVT-003-plan.md`, `docs/implementation/FIX-EVT-004-plan.md` (decision D4)
14. The FIX-HOME-004 implementation record (`PROPERTY_CREATED` v1)
- Authoritative requirement: `docs/requirements/wave-1/FIX-ID-004.md`
- Accepted ADRs: ADR-0011, ADR-0012; ADR-0010 accepted through the same entry gate

## Objective

Register the Customer & Identity events, write each through the outbox in its command's transaction, and run the first Wave 1 consumer (`PROPERTY_CREATED` to `GrantPropertyAccess`) on a production consumer runner in the worker under `consumeOnce`.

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
- The consumer runner is a shared Wave 1 contract owned here. BullMQ is imported only inside `platform/queues`.
- Payloads carry identifiers only. A consumer reads another domain's event through its registered schema, never its package.
- Consumer effects stay inside the consumer transaction. No external side effect, so no lease protocol.
- Each consumer writes as its registered `system` actor; none passes through `authorize`.

## Delivery Workflow

Follow the Claude-Led Engineering Operating Model, section 2:

1. Create `req/FIX-ID-004-identity-events` from current `main`, push it and open its **draft PR** before research. Keep the `fixora-now` status block in the PR description current at every step change (`node scripts/progress-site/now.mjs`).
2. On the branch only, set the requirement's own row of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` to `IN PROGRESS`, naming the branch. Nothing else in the report changes on a feature branch.
3. Review tier: **HIGH**. The requirement changes the worker deployable, adds a queue consumer, and publishes events about personal data.
4. Commit and push at every delivery point: plan written, implementation verified. Commit subjects start with the requirement ID.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-ID-004-plan.md` with the Operating Manual section 3 checklist, kept proportional (about 100 to 150 lines). Report:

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

- The runner design inside `platform/queues` (PR #145, merged at `5070b33`, delivered only a test-only queue harness), its configuration keys, attempts, back-off and timeout.
- Payload schemas, `pii_classification` and `retention_class` per event (FD-14 statement 8).
- The two new events: `USER_REINSTATED`, written by `ReinstateUser` (specification amendment of 2026-11-02, OD-ID-003-02), and the household-role event for the ADR-0012 R20 promotion when a last owner closes their account (its name fixed here, for example `HOUSEHOLD_OWNER_PROMOTED`; the Engagement domain notifies the promoted member once a messaging channel exists, and nothing consumes it in Wave 1).
- The search showing no non-test producer of `consent_granted`, before tightening `consent_type`.
- The redelivery horizon set by this runner and the dispatcher, which decides whether consumer markers may expire at 30 days; if it is shorter, activate the deferred marker class in the FIX-DATA-007 retention registry.
- A `PROPERTY_CREATED` naming a closed household: the grant is written and is inert (ADR-0011 option P-a); never refuse a well-formed event.
- The account-deletion path: the deletion event's name, `AccountDeletionWorkflow` with the OD-0011-2 delay as a governed placeholder (it deletes and publishes nothing until decided), the hold-query port, and the Identity deletion consumer.
- The system-actor registry entries for `customer-identity.property-created`, `customer-identity.account-deleted` and the workflow.

End the plan with a numbered decision list. Each item states the recommended option, the alternatives and what adopting it permits. Adopt the recommended option of every decision that stays inside the delegated boundary (operating model sections 2 step 3 and 6) and proceed. A decision that selects a vendor, invents a founder, legal or commercial value, meets an ADR trigger (Constitution section 31), or changes sequence, ownership, a deployable, infrastructure, spend or a security control is recorded as an open owner decision in the plan and the PR. Label the PR `needs-owner` and stop only the part that depends on it.

Obtain the fresh-context plan critiques of the HIGH tier (one per lens: feasibility, governance) and resolve them. Validate the plan against the Architecture Constitution before editing.

## Phase 2 - Implement

Implement only this requirement plus the minimum supporting work. Tests go alongside the code.

Update `contracts/events/` (schemas, examples, `registry.json`), `docs/05-platform/canonical-event-registry.yaml`, `docs/05-platform/canonical-event-catalog.md` and section 9 of `docs/04-domains/01-customer-identity.md` (adding `USER_REINSTATED` and the promotion event), the system-actor registry, `apps/worker` configuration and README, `platform/queues/README.md` and the domain manifest.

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
- `/security-review` (worker deployable, queue consumer, event payloads).

Resolve each finding or record why not. Then mark the PR ready with the section 5 body, and set the requirement row to `IMPLEMENTED / AWAITING MERGE`.

## Phase 4 - Completion Report

```text
Requirement: FIX-ID-004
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

After the merge: every deployable watches `/domains/**`, `/platform/**` and `/contracts/**` (`deploy/railway/development.json`), so run `node scripts/railway/smoke.mjs` for Development and Staging and post both outputs on the merged PR (OD-DEP-007-07). A failed or ambiguous result stops new work until fixed or reverted. Reconcile on `docs/reconcile-after-FIX-ID-004` (operating model section 7; Operating Manual section 24), including `docs/execution/wave-1/backlog.md`, before the next requirement starts.

Do not mark DONE unless the Definition of Done is satisfied. The feature branch never sets its own requirement to DONE.
