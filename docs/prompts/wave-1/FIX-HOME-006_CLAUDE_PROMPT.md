# Claude Implementation Prompt - FIX-HOME-006

IMPLEMENT **FIX-HOME-006 - Home Intelligence: geography, market model and out-of-area waitlist**

Wave 1 sequence: **11/21**

## Dependencies

FIX-HOME-001, FIX-HOME-002, FIX-ID-002, ADR-0011 Cross-domain call pattern

Start only when every dependency is DONE on `main` and the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: readiness proof green and merged (PR #145), ADR-0010 to ADR-0012 Accepted (PR #147), and the Wave 1 sequence merged (PR #146). An `ADR-NNNN` dependency is met only when that ADR's status is Accepted on `main`.

## Required Reading

1. `/CLAUDE.md`
2. Fixora Architecture Constitution, sections 13, 26 and 33
3. Fixora Claude Engineering Operating Manual
4. Claude-Led Engineering Operating Model (`docs/00-governance/claude-led-engineering-operating-model.md`)
5. FD-01 Launch Corridor and Initial Communities (`docs/01-business/founder-decisions/FD-01-launch-corridor.md`)
6. FD-14 Data Retention, Deletion and Media Consent, statement 2 and the "Waitlist entries" row
7. Home Intelligence Domain Specification, sections 3 and 11
8. Data Architecture Specification, sections 9, 15 and 23
9. Revised Roadmap sections 4.7 and C2; Initial Deployment Specification section 44 (geospatial ports)
10. FIX-HOME-001, FIX-HOME-002 and FIX-ID-002 records
- Authoritative requirement: `docs/requirements/wave-1/FIX-HOME-006.md`
- Relevant ADRs: ADR-0011 Cross-domain call pattern (the consent read and the geography query) and ADR-0012 Role vocabulary (`platform_admin`; R9: a `market` assignment grants nothing in Wave 1), both accepted on 2026-11-02; ADR-0010 PE-1 and PE-3 (country and state codes, the geography path)

## Objective

Add markets, service regions and communities to Home Intelligence as data, with ZIP-list coverage (FD-01 statement 6). Seed one placeholder market in Texas on America/Chicago with one placeholder region and community, empty coverage and the region closed. Add a ZIP-first serviceability check, the property's market reference, and a consent-gated waitlist for out-of-area homeowners (FD-01 statement 7; FD-14). Add privileged, audited, market-scoped commands to rename the placeholders, set coverage and open or close a region.

## Non-Negotiable Rules

- One monorepo; Home Intelligence is a module of the modular monolith, never a separate deployable.
- No new deployable, database, queue, vendor coupling or domain dependency unless the requirement explicitly calls for it.
- Write only schema `home` (plus `platform` outbox, audit and idempotency rows through their platform APIs). No cross-domain table write, no `@fixora/domain-*` import, no other domain's repository.
- Cross-domain interaction follows ADR-0011; permissions and actor types follow ADR-0012; policy evaluation follows ADR-0010.
- Authorization is server-side and deny by default. Client, cache and projection state is never authoritative.
- Do not invent founder, legal, commercial, retention, launch-market, vendor or AI thresholds. Record each as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, held as a governed placeholder (Architecture Constitution section 33).
- Invent no pilot community name and no ZIP code (FD-01 F-1, F-4). Seeded names read as placeholders; coverage is empty; the region is closed.
- The time zone is market data. `America/Chicago` appears only in the seed migration and tests, and a test enforces it.
- No geocoder, maps or address-validation vendor; the check is ZIP-first behind a Home Intelligence interface that the `ServiceZoneEvaluator` port can back later.
- Do not create an entity named `ServiceZone`; Marketplace & Supply owns that name.
- The waitlist consent is read through a Home Intelligence port backed by Customer & Identity's `GetEffectiveConsent` at decision time per ADR-0011, and fails closed. It is the fifth FD-14 consent type, decided by the founder on 2026-11-02 (OD-0011-3) and seeded by FIX-ID-001; joining fails closed only when the user has not granted it or the consent query fails. This requirement never writes consent. It is the first port of the wave, so it builds the manifest `ports` key and validator, the `kind: command` allowlist (only `trust-risk` `EvaluatePolicy`), `ARCH_DOMAIN_CYCLE` over the declared port graph, the decision pool and its settings (ADR-0011 P1 to P3), the port contract test pattern and the P1 pool-saturation integration test. It does not build the ADR-0011 R2 projection rule, which waits for the first projection.
- Land this requirement's `identity.Permission` and `RolePermission` rows through a Customer & Identity migration under ADR-0012 R11, reviewed as a Customer & Identity change.
- Do not refuse `CreateProperty` for an out-of-area address; whether to is an open founder decision.
- Waitlist data is the internal user id, the ZIP code and the market only. Demand evidence is aggregate only.
- Export one geography query (existence and full path: country code, state code, market, service region) on `src/contracts/public.ts`. The FIX-RISK-005 authoring routes read it in the API layer; bind no port for Trust & Risk (ADR-0011 S4).
- Add the property's geography (market reference and name, time zone, region and community when known) to the FIX-HOME-002 property and twin responses.
- Geography administration is `platform_admin` only in Wave 1.
- Material architecture change, or an ADR that proves insufficient: write an ADR proposal or amendment for the founder and stop only the affected part.

## Workflow

- Branch `req/FIX-HOME-006-home-geography-waitlist` from current `main`. Push it and open the draft PR before research, then keep its `fixora-now` status block current (operating model section 7).
- **Review tier: HIGH.** Personal data (waitlist), privileged authorization, migrations and seed data.
- Commit and push at every delivery point: plan written, implementation verified, review fixes. Commit subjects start with `FIX-HOME-006`.
- On the branch, set only this requirement's progress row: `IN PROGRESS`, then `IMPLEMENTED / AWAITING MERGE`.

## Phase 1 - Plan Before Code

Write `docs/implementation/FIX-HOME-006-plan.md` (Operating Manual section 3 checklist, about 100 to 150 lines). It ends with a numbered decision list; each item gives the recommended option, the alternatives and what adopting it permits. The list must cover:

1. whether ZIP coverage belongs to the service region (recommended) or the community
2. whether the property stores its region and community or derives them on read, and whether a coverage change re-resolves existing properties
3. the placeholder display names and the fixed seed identifiers
4. the permission keys, the proposed paths and the stable error codes, including the code that names the open consent decision
5. the wording of the specification amendment (sections 3, 7 and 8) and the manifest change
6. the founder decision OD-HOME-006-01 of 2026-11-02 on out-of-area property creation: allowed while waitlisted, with no policy
7. the decision-pool size and acquire timeout, with their rationale (ADR-0011 P3)

Adopt each recommended option that stays inside the delegated boundary (operating model section 2 step 3), and record the adoption in the plan and the PR body. An item outside it becomes an open owner decision: stop the part that depends on it and continue the rest.

The plan reports:

1. files and packages
2. owner and boundary
3. data and migrations
4. HTTP/OpenAPI
5. events and jobs
6. auth, authz and policy
7. idempotency and concurrency
8. audit and observability
9. failure behaviour and Ops fallback
10. client impact
11. tests
12. environment and deployment
13. ADR and open decisions

Validate the plan against the Architecture Constitution before editing code. A fresh-context critique runs on the plan (two critiques, one per lens, at tier HIGH; operating model section 3).

## Phase 2 - Implement

Implement only the geography model, the seed, the serviceability check, the property's market reference in `CreateProperty` and `UpdatePropertyAddress`, the waitlist, the privileged geography commands and queries, their routes and OpenAPI operations, the audit rows, the consent port and the shared port machinery and its checks, the Customer & Identity permission-row migration (ADR-0012 R11), the facade geography query, the geography fields on the property responses, the specification and manifest amendment, and the tests. Add no event, consumer, client code or market creation.

## Phase 3 - Verify

Run every applicable repository command at the final commit:

```text
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:architecture
pnpm test
pnpm test:integration
pnpm test:contract
pnpm db:validate
pnpm contracts:validate
pnpm events:validate
pnpm build
node scripts/progress-metrics.mjs --check
pnpm progress-site:build
```

`pnpm test:integration` needs `DATABASE_URL` (and `REDIS_URL` where a suite uses the queue). If a command does not exist or cannot run, say so explicitly. Never fabricate a passing result. Stage new files before the final run, because `pnpm secrets:scan` reads the git index.

## Phase 4 - Completion Report

```text
Requirement: FIX-HOME-006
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

Then:

1. Make the PR ready with the body template of operating model section 5.
2. Run the independent review at tier HIGH, plus `/code-review` and `/security-review`.
3. Merge under section 2 step 8 once CI is green on the head commit.
4. Reconcile and publish the progress report (section 7).
5. `domains/**`, `platform/**` and `contracts/**` are watched paths of every deployable (`deploy/railway/*.json`). After the merge, run `node scripts/railway/smoke.mjs` for Development and for Staging and post both outputs on the merged PR before the next requirement starts (owner decision OD-DEP-007-07).

Do not mark DONE unless the Definition of Done is satisfied. DONE is set by the reconciliation PR after merge, never by this branch.
