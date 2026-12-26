# FIX-CON-009 - Implementation Plan (Job and performance report)

**Requirement:** `docs/requirements/wave-5/FIX-CON-009.md` (Wave 5, sequence 15, P1; owner `platform`). Review tier HIGH (a new authorised server read across two domains; the requirement file's STANDARD predates the server part).
**Branch:** `req/FIX-CON-009-job-reporting`, worktree `/Users/nawaz/projects/fixora-wt-con009`, from `origin/main` at `6acb6c13`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. No founder, legal or commercial value is set or invented.
**Binding sources:** OD-W5-15 (decided 2026-11-16, founder round 17, option A: counts and statuses of the organization's own assignments and completed work only; no rates, scores, rankings, comparisons or amounts; never another organization's data); Contractor App Specification sections 4 (`/contractor/jobs`), 7, 8 (assignments and jobs are Fulfillment and Service Execution reads) and 17 (organization-scoped, no unnecessary customer personal data); ADR-0011 (S2 facades, P1 decision pool, T2 no shared transaction), ADR-0012 (R9 organization resolved from the resource, R10 opaque role keys, R11 only Customer & Identity writes identity rows, R17 permission seeds); FIX-CON-008 plan (contractor app conventions); FIX-FUL-007 plan (the visit read model); FIX-SVC-002 and FIX-SVC-005 plans (the work-order reads).

**State:** Part 1 built (section 7) and merged (#453); Part 2 (the screen) built on `req/FIX-CON-009-part2-screen` (section "Part 2", P2-4). B-1 was ruled by the lead on 2026-11-27: option (1), the new key `contractor.job-report.read`, held by `contractor_admin` only, seeded by migration 0070 (`0070_identity-contractor-job-report-permission.sql`; built as the reserved 0076, renumbered 0068 by the lead, then 0070 when FIX-RISK-007 took 0068 and 0069). Staff are refused for now: a staff grant, if wanted, comes with the Wave 8 Operations work and is not decided here. Part 2 (the screen) waits for the lead.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Organization | A contractor company is the organization (`supply.contractors.id`, OD-SUP-001-02). Contractor routes resolve it from the path through Supply (`apps/api/src/routes/supply.ts`, `ofContractor`) |
| Technician to organization | `supply.technicians.contractor_id`; a person may hold technician rows in two companies, each row belongs to one (`apps/api/src/routes/supply.ts`, `ofOwnTechnician`). The Supply facade (`domains/marketplace-supply/src/application/queries/facade.ts`) has `contractorExists`, `technicianAffiliation`, `techniciansOfUser`, `techniciansForTrade`; **no "technician ids of a contractor" read**. The paged repository read `listTechniciansForContractor` exists behind `listTechnicians` |
| Assignments | `fulfillment.assignments` (migration 0041): `technician_id`, `assigned_at`, `ended_at`, and `end_reason` (0061, 0062: `REQUEST_CANCELLED`, `STAFF_TAKEOVER`, `WORK_COMPLETED`, `UNRECORDED`). No organization column. Partial index on `technician_id` where live only. The Fulfillment facade (`contracts/public.ts`) exports vocabularies and DTO types; **no count read** |
| Work orders | `service.work_orders` (0053): `technician_id`, `state` (15-state closed list), index `(technician_id, state)`. The Service Execution facade (`application/queries/facade.ts`) has only `getApprovedScopeVersion`; **no count read** |
| Projection | Specification section 8 names "read projections"; none exists. A projection table needs a migration (none reserved) and a consumer; not needed for counts at pilot scale (D-2) |
| Permissions | Every administrator key held by `contractor_admin` is also held by `platform_admin` (0030, 0032, 0039 `contractor.update`, 0040), except `contractor.agreement.accept` (0039). The organization authoriser grants a platform-scoped holder on any confirmed organization (`domains/customer-identity/src/application/queries/organization-authorizer.integration.test.ts`, "platform staff holding the key are allowed on any organization"). `technician.read` (the key FIX-CON-003 and FIX-CON-008 read under) is held by `contractor_admin` and `platform_admin`, not by `technician` and not by any household role. `apps/api/src/supply-matrix.integration.test.ts` row `listTechnicians` allows staff |
| Client | `apps/contractor/src/lib/routes.ts` `NAV` table, `offersSection`, `Protected`, `StateView`, `useLoad`, the funnel list in `lib/reporting.ts` pinned by `reporting.test.ts`, security headers in `lib/security-headers.ts` |

## 2. Parts

The server read is the larger half and carries the authorization; the requirement splits.

- **Part 1 (this pull request): the server read.** Owning-domain count reads in Supply, Fulfillment and Service Execution behind their facades, the composition in `apps/api`, one route, the permission (B-1), OpenAPI and generated client, domain integration, API integration, authorization matrix, contract tests.
- **Part 2 (next pull request): the screen** `/contractor/jobs` in `apps/contractor`, its unit tests and its browser specs (unmocked journey and a mocked states spec), on ports 5600 to 5606.

## 3. Decisions

| ID | Topic | Adopted | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Measures (OD-W5-15 A) | Organization level only. Assignments: live count, and ended counts by the closed `end_reason` list. Work orders: a count per work-order state, every state of the closed list present (zero when none). No per-technician row (a per-technician count is a comparison the founder did not grant), no rate, ratio, percentage, duration, score, rank, amount, address, name, homeowner, request or work-order identifier | Per-technician counts (comparison); "completion rate" (a rate); a job list (homeowner area data and identifiers are not counts) |
| D-2 | Where the counting happens | Each owner counts its own rows behind its facade, on the decision pool, in its own transaction (ADR-0011 S2, P1, T2): Supply `technicianIdsOfContractor(contractorId)` (every row, any status; Supply's read has no bound of its own), Fulfillment `countAssignmentsOfTechnicians(ids)`, Service Execution `countWorkOrdersOfTechnicians(ids)`. Both counts refuse a list of more than 1,000 technician rows with a `TypeError` (review m3: an engineering bound on the input, the 1,000 of the repositories' page limits, not a product value), so a larger company's report fails with 500 instead of showing a truncated count. The `apps/api` composition asks Supply first, then the two counts in parallel, and passes on nothing but what they return. No domain imports another; no table outside a domain's schema is read | One SQL join across `supply`, `fulfillment` and `service` (cross-domain read); a projection table (needs a migration and a consumer, none reserved) |
| D-3 | Point in time | A count is as of the read; the response carries `as_of` (server clock). The three reads are not one snapshot (three transactions); the response says so in its description and the screen calls it "about" nothing: it shows the time | One shared transaction (forbidden, T2) |
| D-4 | Route | `GET /api/v1/contractors/{contractorId}/job-report`, operation `getContractorJobReport`, organization resolved by `ofContractor` (R9). No query parameter, no paging (counts only), no date filter (no period is decided) | A period filter (invents a reporting window) |
| D-5 | Authorization | **Ruled by the lead 2026-11-27 (B-1 option (1)).** The brief requires that staff are refused. No existing organization-typed key is held by `contractor_admin` and not by `platform_admin` except `contractor.agreement.accept`, which means something else. Adopted: a new key `contractor.job-report.read`, `organization`-typed, held by `contractor_admin` only, declared by Marketplace Supply beside its other contractor keys and seeded by a Customer & Identity migration (R11, R17, as 0039 did for `contractor.agreement.accept`). Migration 0070 (`0070_identity-contractor-job-report-permission.sql`; built as 0076, final number 0070). A staff grant, if wanted, comes with the Wave 8 Operations work and is not decided here | (a) reuse `technician.read`: staff are allowed, as on `listTechnicians` (conflicts with the brief); (b) a second membership check in the route beside the authoriser (a second authorization mechanism outside the Authorizer, an ADR-0012 change); (c) reuse `contractor.agreement.accept` (wrong meaning) |
| D-6 | Refusals | Anonymous 401 `AUTH_REQUIRED`; a signed-in user with no role, a technician of the organization, an administrator or technician of another organization, a removed member, a homeowner (household roles hold no partner key) and staff: 403 `AUTH_FORBIDDEN`, the one answer for an unknown contractor id as well (no existence oracle). Proven by a matrix row in the style of `supply-matrix.integration.test.ts` | Distinct codes per refusal (an oracle) |
| D-7 | Failure | A failed owner read fails the request and no partial report and no zero is shown for an owner that did not answer (S6): a database outage answers 503 `DATABASE_UNAVAILABLE` (the pipeline's mapping of the owner's rejection); an owner answer out of contract (an unknown state or reason, a missing count, an id list over the bound) answers 500 `INTERNAL_UNEXPECTED` | A partial report |
| D-8 | Not changed | No event, no command, no write, no audit row (a read), no idempotency, no configuration key | |
| D-9 | Shared files | `domains/service-execution`: one NEW file `application/queries/organization-counts.ts` and one additive export statement in `contracts/public.ts` (plus its pin in `public.contract.test.ts` and a new integration test file); nothing in `queries.ts`, `child-writes.ts`, `dto.ts` or `contracts/application.ts` (FIX-TECH-012 is changing them). `domains/marketplace-fulfillment`: the count in the assignment repository and model, and a lookup in `contracts/application.ts` (Fulfillment's public entry exports vocabularies only, so its cross-domain reads are application lookups, as `assignmentContext`). `domains/marketplace-supply`: a repository read and a facade method; the key in `runtime.ts`. `contracts/api/openapi.yaml`, generated files and `apps/api` route registration: additive | |

## 4. Acceptance criteria and tests (Part 1)

| Criterion | Test |
| --- | --- |
| Counts only, own organization only | `apps/api/src/contractor-job-report.integration.test.ts`: two companies with assignments and work orders in several states; A's administrator reads exactly A's counts; B's rows never move A's numbers; the response's keys are pinned (no identifier, name, amount, rate) |
| Each owner counts its own rows | Domain integration tests in Supply, Fulfillment and Service Execution against PostgreSQL; the architecture suite (`pnpm test:architecture`) proves no cross-domain import |
| Refusals (D-6) | A matrix row for `getContractorJobReport` in the API authorization matrix, every deny run before the allow, nothing written |
| Every work-order state present | Unit test of the composition: a state missing from an owner's answer is zero, a state not in the closed list is refused |
| Owner failure (D-7) | API test with a failing owner read: the request fails (500 for the injected error), no data; composition unit tests for out-of-contract answers and the over-long list |
| Contract | `pnpm contracts:validate`, `pnpm test:contract` with the regenerated client |

Break by hand (each committed first, restored after): drop the organization filter in the Supply read; grant the key to `platform_admin` in the test seed; count all technicians' work orders.

## 5. Open decisions and gaps

- **B-1 (closed 2026-11-27).** The lead gave a migration number for the `contractor.job-report.read` seed (option (1); built as 0076, final number 0070); staff are refused for now, and a staff grant, if wanted, comes with the Wave 8 Operations work.
- **G-CON-009-1** (registered in `docs/execution/wave-5/founder-decisions-needed.md`). Specification section 8 calls the jobs reads "read projections". Counting live in the owners is adopted for the pilot (D-2); a projection is a later decision if volumes require it.
- No owner decision is opened: OD-W5-15 answers the measures.

## 6. Out of scope

Payout reports (Commerce, FIX-TECH-013 and later), any job list or job detail, any per-technician figure, any date range or period, exports.

## 7. Implementation record (Part 1)

**What existed:** the organization resolution through Supply (`ofContractor`), the authoriser with organization-typed keys, the paged roster read, the assignment and work-order tables with technician indexes. **What was added:**

| Area | Change |
| --- | --- |
| Migration | `platform/database/migrations/0070_identity-contractor-job-report-permission.sql`: the key, `organization`-typed, linked to `contractor_admin` only (the 0039 precedent) |
| Supply | `CONTRACTOR_JOB_REPORT_READ` in `application/commands/runtime.ts` and `SUPPLY_PERMISSIONS` (32 keys), exported from `contracts/application.ts`; `listTechnicianIdsOfContractor` (model, repository); facade `technicianIdsOfContractor` |
| Fulfillment | `AssignmentCounts` and `countAssignmentsOfTechnicians` (model, assignment repository: one grouped statement; an ended row with no stored reason is `UNRECORDED`); lookup `assignmentCountsOfTechnicians` in `contracts/application.ts` (rejects when composed without a database) |
| Service Execution | NEW `application/queries/organization-counts.ts` (`createServiceExecutionWorkOrderCounts`, every state present); one export statement in `contracts/public.ts` |
| API | NEW `composition/contractor-job-report.ts` (Supply first, then both counts with `Promise.all`; closed keys checked, an out-of-contract answer refused); NEW `routes/contractor-job-report.ts` (`getContractorJobReport`); `routes/index.ts` (`ApiDomains.contractorJobReport`); `bootstrap.ts` (decision pool); test harnesses `test-support/identity-api.ts` (switchable owner failures), `e2e-server.ts`, `domains.ts` |
| Contract | `contracts/api/openapi.yaml`: the path and `ContractorJobReportResponse`; regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*` |
| Pins | `apps/api/src/api.contract.test.ts` (221 operations), `domains/marketplace-supply/src/contracts/application.contract.test.ts` (32 keys), `apps/api/src/authorization-matrix.integration.test.ts` (contractor_admin keys), `domains/customer-identity/src/infrastructure/repositories/seeds.integration.test.ts` (140 keys, contractor_admin 19 links), `domains/service-execution/src/contracts/public.contract.test.ts` (runtime exports) |
| Docs | Dated amendments of 2026-11-27 in `docs/04-domains/04-marketplace-supply.md`, `05-marketplace-fulfillment.md`, `06-service-execution.md`; G-CON-009-1 in the Wave 5 register |

**Response** (`data`): `contractor_id`, `as_of`, `assignments.live`, `assignments.ended_by_reason` (the four closed reasons), `work_orders.by_state` (the fifteen closed states). Nothing else.

**Tests:** `domains/marketplace-supply/src/application/queries/technician-ids-of-contractor.integration.test.ts` (2), `domains/marketplace-fulfillment/src/infrastructure/repositories/assignment-counts.integration.test.ts` (3), `domains/service-execution/src/application/queries/organization-counts.integration.test.ts` (4), `apps/api/src/composition/contractor-job-report.test.ts` (4), `apps/api/src/contractor-job-report.integration.test.ts` (6: A's exact counts and no other field or id, B's own counts, an empty company, every refusal with the one 403 and nothing written (technician of A, administrator and technician of B, homeowner, no role, staff, removed administrator, unknown company; 401 anonymous; 400 malformed id), the seed held by `contractor_admin` only, each owner failure giving 500 with no data).

**Break by hand** (each committed first, restored after):

| Rule | Broken | Failed |
| --- | --- | --- |
| Supply names one company's rows | `WHERE contractor_id = $1` replaced by a tautology | both Supply facade tests; API "A's exact counts", "B's counts only", "empty company" |
| Fulfillment counts only the named rows | `technician_id = ANY($1)` replaced by a tautology | "live and ended by reason, only the named technicians" |
| Service Execution counts only the named rows | the same in `organization-counts.ts` | "every state of the closed list ... only the named technicians counted" |
| Staff refused | the migration's link extended to `platform_admin` | API "every refused caller gets the one answer" and "the key is seeded for contractor_admin only"; Identity seeds AC-06 |
| No partial report | the work-order count's rejection caught as zeros | composition "any owner rejecting rejects the whole report"; API "a failed owner read fails the request" |

**Migration number and the validator.** The migration was built as the reserved 0076. `db:validate` requires contiguous versions (`MIGRATION_VERSION_GAP`), and 0068 to 0075 were other lanes', so every local integration run before the review renamed the file to 0068 for the run and back after. On 2026-11-27 the lead merged `origin/main` into the branch (`59d4e3c0`) and renamed the file to 0068; after FIX-RISK-007 (#448) took 0068 and 0069 on main (`bd597d20`), the second merge of `origin/main` renamed it to its final number, 0070.

## 8. Review fix round (draft PR #453; review APPROVE WITH FIXES, no blocker or major)

| Finding | Fix |
| --- | --- |
| m1 | This record says the final number (built as 0076; 0068 at the review, 0070 after FIX-RISK-007 took 0068 and 0069); battery, commits and the Part 2 hand-off added below |
| m2 | `apps/api/src/routes/contractor-job-report.test.ts`: over `apiRoutes(stubApiDomains())`, `getContractorJobReport` is one GET route under the contractor path, keyed `contractor.job-report.read`, with an organization resolver and no staff session rules, and no other route uses the key. Broken by hand (the key swapped to `TECHNICIAN_READ`): both tests failed; restored |
| m3 | D-2 no longer claims a roster bound. Both counts refuse a list of more than 1,000 technician rows with a `TypeError` (`MAX_COUNTED_TECHNICIANS`, an engineering bound like the repositories' 1,000 page limit, not a product value); the composition passes the rejection on, so the report fails (500), never zeros. Tests: the review m3 cases in `organization-counts.integration.test.ts` and `assignment-counts.integration.test.ts` (1,001 refused, 1,000 accepted) and in `composition/contractor-job-report.test.ts`. Broken by hand (the bound multiplied by ten in both): both integration tests failed; restored. Recorded in G-CON-009-1's known limits |
| m4 | `docs/requirements/wave-5/FIX-CON-009.md`: Acceptance Criteria (Part 1 and Part 2 marked), Out of Scope and Open Decisions written from section 4 |
| n1 | D-7: a database outage answers 503 `DATABASE_UNAVAILABLE`; an out-of-contract answer 500 `INTERNAL_UNEXPECTED` |
| n2 | OpenAPI description: Supply first, then the two counts in parallel; regenerated |

## 9. Checks after the fix round (head after `690f8cca`, database `fixora_test_con009`, Redis database 6)

- Unit: `apps/api` 1,050 passed (54 files); `domain-marketplace-supply` 163 passed; `domain-marketplace-fulfillment` 333 passed; `domain-service-execution` 323 passed.
- Integration under the mutex: `organization-counts.integration.test.ts` 5 passed; `assignment-counts.integration.test.ts` 4 passed; `technician-ids-of-contractor.integration.test.ts` 2 passed; `contractor-job-report.integration.test.ts` with `supply-matrix.integration.test.ts` 64 passed.
- `pnpm test:architecture` 33 passed; `pnpm contracts:generate` OK (current); `pnpm contracts:validate` OK, 224 operations, baseline compared; `pnpm db:validate` OK, 68 migrations (0001..0068) at the time (0070 after the second merge, section 12); `pnpm typecheck` 90 of 90; `pnpm lint` 92 of 92 (one pre-existing homeowner-web warning); `pnpm format:check` exit 0.
- Not run in this round, as the lead asked: the whole-repository `pnpm test:integration`, `pnpm test` and the e2e project. Before the review (with the file renamed to 0068 for the run) the whole integration run was spoiled by `vertical-slice.integration.test.ts` timing out in its setup hook, which left the test database without its marker so later API suites refused to run; its cause was not found here and it does not touch this change. The whole `pnpm test` run then failed only on the migration gap (since resolved by the rename), the OpenAPI baseline against a newer `origin/main` (since merged by the lead), and one property test of `visit-allowance.test.ts` timing out under load (5 passed alone).

## 10. Commits

`b72b3bd7` plan; `5a717042` server read (owner counts, route, key, migration, contract); `9295458f` owner, composition and API tests, seed and matrix pins; `df04ff93` specification amendments and G-CON-009-1; `a4a07b11` plan record; `6c542dc3` Supply matrix sets the composed route aside; `59d4e3c0` the lead's merge of `origin/main` and the rename to 0068; `690f8cca` review fix round; and the commit carrying this section.

## 11. Hand-off to Part 2 (the screen; after the lead's go-ahead)

- Read `getContractorJobReport` through the generated client; show `assignments.live`, `assignments.ended_by_reason` and `work_orders.by_state` with closed label tables for the four reasons and fifteen states (a value outside the table shows a neutral "unknown status", never raw text), and `as_of` as the time the counts were read. No rate, total, percentage or comparison is derived on the client.
- A `NAV` row `Jobs` for `contractor_admin` only, read by `offersSection`; a technician-role person sees no entry and the forbidden state without a request; a server 403 renders the forbidden state; a 500 or 503 the error state with retry (no partial numbers).
- A funnel event `job_report_viewed` (name only), with the pinned list in `reporting.test.ts`.
- Browser specs on ports 5600 to 5606 and `fixora_test_con009_e2e`: an unmocked journey (an administrator sees the counts the server seeded) and a mocked states spec held to the contract (loading, empty company, error and retry, forbidden, technician role), each with axe.

## 12. Second merge of `origin/main` (FIX-RISK-007, #448, `bd597d20`)

FIX-RISK-007 took migrations 0068 and 0069, so this migration is renumbered to its final number, **0070** (`0070_identity-contractor-job-report-permission.sql`; built as 0076). Both sides kept in the conflicts: published operations 220 + 3 (incidents) + 1 (job report) = 224 (`apps/api/src/api.contract.test.ts`); identity permission keys 139 + 2 + 1 = 142, links `contractor_admin` 19 and `platform_admin` 85 (`seeds.integration.test.ts`); started routes 226 + 1 = 227 (`apps/api/src/bootstrap.integration.test.ts`, a pin the first merge missed); the bootstrap and the E2E server import both Service Execution entries. Checks after the merge: `contracts:validate` OK (227 operations), `db:validate` OK (70 migrations, 0001..0070), typecheck, lint, format:check, `test:architecture` 33; unit `apps/api` 1,066 and `customer-identity` 206; under the mutex `seeds.integration` 5, and `bootstrap.integration`, `contractor-job-report.integration`, `supply-matrix` and `authorization-matrix` all passing (74 with the bootstrap fix).

## Part 2. The screen (lane con009b)

**Branch:** `req/FIX-CON-009-part2-screen`, worktree `/Users/nawaz/projects/fixora-wt-con009b`, from `origin/main` at `918770fd` (Part 1 merged). Review tier STANDARD: presentation over the Part 1 read; no server, contract, permission, migration or configuration change.

### P2-1. Check before building

| Source | Finding |
| --- | --- |
| The read | `getContractorJobReport` is in the generated client (`packages/api-client/src/generated/operations.ts`, `types.ts` `ContractorJobReportResponse`); the client does not validate a response body against the schema, so the screen checks the body it renders |
| The E2E composition | `apps/api/src/test-support/e2e-server.ts` composes `contractorJobReport` with the real Supply, Fulfillment and Service Execution reads, so an unmocked journey reads the real route |
| Contractor app | Routes are unprefixed (`/technicians`, `/availability`); the specification's `/contractor/jobs` is "illustrative" (section 5), so the route is **`/jobs`**. `NAV` and `offersSection` in `lib/org-context.ts`; `useLoad` in `lib/use-server.ts` (a retry shows loading until its own answer, so an earlier answer is never shown after a failed re-read); `StateView`; views are tested with `renderToStaticMarkup` (no DOM test library) |
| Fixtures | `seedContractorAdmin` (an administrator of a fresh company over the real API); `seedVisit` makes a scheduled visit but in a company of its own (`seedOffers` creates one); the control endpoint `/fulfillment/offers` already takes any `contractor_id`. A work order is created by staff (`createWorkOrder`), as `tech-011-parts.spec.ts` does. `seedVisit` needs the scheduling fixture, which the `chromium` project's fail-closed specs need absent, so a live spec that uses it runs in the `technician` project (as `ho-011`/`ho-012` live specs do) |
| Precedent | FIX-CON-003/008 screens (gate from the menu table, forbidden without a request), FIX-TECH-011 specs (mocked bodies held to the contract by `checkMockedAnswer`; the journey unmocked) |

### P2-2. Decisions

| ID | Topic | Adopted | Alternatives rejected |
| --- | --- | --- | --- |
| P2-D1 | Route and entry | `/jobs`, `ROUTES.jobs`, a `NAV` row `Jobs` for `contractor_admin` only; the screen's gate is `offersSection(role, ROUTES.jobs)`, so a technician-role person sees no entry and the forbidden state without a request | `/contractor/jobs` (no other contractor route has the prefix) |
| P2-D2 | What is shown (OD-W5-15 A) | Two tables, organization level only: **Assignments** (live now; ended, one row per closed reason) and **Work orders by state** (one row per closed state), each row the label and the server's count, zero included, in the contract's order; and the time the counts were read (`as_of`, UTC, labelled). No total, sum, percentage, rate, comparison, ranking, chart, period, target or per-technician figure; no technician named; the copy says the counts are the company's as a whole, as Fixora holds them **Amended 2026-12-26:** the rows with work come first, each part in the contract's order; the rows at zero stay on the page behind one "Show all states" button; the time is in the viewer's own zone, named; the copy no longer says "as Fixora holds them" | A total row or a "completed share" (a rate, OD-W5-15); a chart (implies a performance reading) |
| P2-D3 | Labels | Closed label tables keyed by the OpenAPI enums (`lib/job-report.ts`), pinned to `contracts/generated/api/openapi.json` by a unit test (the FIX-CON-003 precedent): every key present, nothing else, distinct non-empty labels; plain names of the state, no wording that judges anyone | Raw codes; labels with meaning beyond the name |
| P2-D4 | A key from a newer server | A key outside the table with a valid count is a row of its own labelled "Unknown status" after the known rows (never dropped, never summed into another row, never shown raw) | Dropping it (hides a count); showing the raw key |
| P2-D5 | An answer out of contract | `readJobReport` (pure) accepts the body only if `contractor_id` is the company the screen asked for, `as_of` is a real instant, `live` and every count are non-negative integers and every closed key is present; otherwise the screen shows the unexpected state with a retry and nothing of the body (never zeros for a missing key) | Treating a missing key as zero (invents a count) |
| P2-D6 | States | `jobReportDisplay` (pure) maps the load to: loading; refused (a server 403: "The job report is not available", no hint of another company); failed (any other failure: the shared state view with its retry and support reference; this includes the 1,000-technician-row cap, which the server answers 500 like any out-of-contract owner answer, so the screen cannot tell it apart and shows the error, never zeros); unreadable (P2-D5); report. All zeros is a real answer: the tables are shown with their zeros and a status line says plainly the company has no assignments or work orders yet | A distinct cap message (needs a server code; not in the contract) |
| P2-D7 | Re-reading | A "Count again" button re-reads through `useLoad`'s retry; while it reads and after a failed re-read the earlier counts are gone (loading, then the answer or the error) **Amended 2026-12-26:** the button reads "Refresh" and the time line "Updated ...", as in the other apps | Keeping the old counts on screen beside an error |
| P2-D8 | Storage and reporting | Nothing cached or stored (component memory only; the source scan already forbids browser storage). Funnel name `job_report_viewed` (name only), pinned in `reporting.test.ts` | |
| P2-D9 | Harness | `seedOffers`/`seedVisit` gain an optional `contractorId` (default unchanged: a company of their own); the live spec `con-009-jobs-live.spec.ts` runs in the `technician` project (P2-1); the states spec `con-009-jobs-states.spec.ts` in `chromium`; `con-001` and `con-012` gain the new entry and screen | A new control endpoint (not needed) |

### P2-3. Acceptance criterion (Part 2) and tests

| Criterion | Test |
| --- | --- |
| Exactly the server's counts and statuses, the time they were read | Unit: `lib/job-report.test.ts` (label tables pinned to the contract; every row in order with its count; unknown key kept as its own row; out-of-contract bodies refused; `as_of` in UTC). View: `components/job-report.test.tsx` (table semantics, zero rows, no total/percentage words). Browser, unmocked: `con-009-jobs-live.spec.ts` (an administrator's screen equals the real route's answer for a company with a live assignment and a work order; a second company shows its own zeros) |
| Loading, empty, error, forbidden | Unit: `jobReportDisplay` cases. Browser, mocked and held to the contract: `con-009-jobs-states.spec.ts` (loading held open; all zeros with the empty line; 503 then retry; 500 (the cap) shows the error and no count; a failed "Count again" shows no earlier count; 403 "not available"; an unknown key from a newer server; an out-of-contract body), each with axe |
| A technician-role person sees no entry and the forbidden state without a request | Unit: `org-context.test.ts` (`offersSection`, `navFor`). Browser: both specs count requests to the report path (zero), and the live spec shows the real server refusing that technician (403) |

Break by hand (each committed first, restored after): a missing closed key read as zero; an unknown key dropped; the nav row offered to `technician`; the earlier counts kept after a failed re-read.

### P2-4. Implementation record (Part 2)

**What existed:** the Part 1 read and its generated client operation, the real job report route in the E2E composition, the contractor app's menu table, gate, `useLoad` and state view, the contract check of mocked bodies (`checkMockedAnswer`), `seedContractorAdmin` and `seedVisit`. **What was added:**

| Area | Change |
| --- | --- |
| Decisions | NEW `apps/contractor/src/lib/job-report.ts`: `END_REASON_LABEL` (4) and `WORK_ORDER_STATE_LABEL` (15), keyed by the OpenAPI enums in the contract's order; `readJobReport` (P2-D4, P2-D5: every closed key required, unknown keys kept as "Unknown status" rows, the company id, the instant and every count checked; `nothingYet`); `readAtText` (UTC, an impossible calendar date refused); `jobReportDisplay` (P2-D6) |
| Screen | NEW `apps/contractor/src/components/job-report.tsx` (`JobReportView`: two captioned tables with column and row headers; `JobReportRefused`; the container reading `getContractorJobReport` through `useLoad`, "Count again"; funnel `job_report_viewed`, error report `job_report_unreadable`); NEW `app/jobs/page.tsx` under `Protected`; `.counts` table styles in `globals.css` |
| Menu and route | `ROUTES.jobs` (`/jobs`); `NAV` row `Jobs` for `contractor_admin` only; `FUNNEL_EVENTS` gains `job_report_viewed` |
| Harness | `seedOffers` and `seedVisit` take an optional `contractorId` (default unchanged); `playwright.config.ts` runs `con-009-*-live` in the `technician` project and keeps it out of `chromium` |
| Specs | NEW `tests/e2e/src/specs/con-009-jobs-live.spec.ts` (unmocked: signed-out redirect with no call; the administrator reaches Jobs from the menu and the screen equals the real route's answer for a company with one live assignment and one created work order, one read; a fresh company's zeros with the plain line; the company's technician has no entry, is told it is not available, makes no report request, and the real route answers them 403 `AUTH_FORBIDDEN`). NEW `con-009-jobs-states.spec.ts` (mocked, every 2xx body held to the contract: held loading; all zeros; 503 then retry (two reads); the 500 of the bound with its reference and no count; a failed "Count again" with no earlier count; 403 "not available"; an unknown key (`deliberate`) as its own row; a missing key (`servesMalformedOnPurpose`) as an error; a technician-role member with no request), axe on each. `con-001` menu list and `con-012` baseline (the screen at 320 and 1280 px with 20 rows, and refused) gain the entry |
| Docs | Contractor App Specification amendment of 2026-11-27 (section 5, Jobs); `apps/contractor/README.md`; the requirement (Part 2 delivered, every criterion met); G-CON-009-1 (how the screen shows the bound's 500) |

**Tests:** `job-report.test.ts` 19, `job-report.test.tsx` 5, `org-context.test.ts` one new case (contractor app 237 in all); browser `con-009-jobs-states` 9, `con-009-jobs-live` 4, `con-001` and `con-012` passing with the new entry (47 in the chromium run of `con-009-jobs-states` and `con-012`; 18 with `con-001`).

**Break by hand** (each committed first, restored after):

| Rule | Broken | Failed |
| --- | --- | --- |
| A missing closed key is never a zero | a missing known key read as `0` in `rowsOf` | unit "refuses an answer with a closed key missing", "refuses a count from the prototype" |
| An unknown key is never dropped | the unknown-key loop skipped every key | unit "keeps a key from a newer server as its own unknown row", "refuses an unknown key with no count" |
| The entry is the administrator's only | the `Jobs` row offered to `technician` | unit "lists only entries that name the role", "offers the job report to the administrator only" |
| No earlier counts after a failed re-read | the last report kept in a ref and shown on a failure | browser "a failed \"Count again\" shows the error, and none of the earlier counts" |

**Not changed:** no server code, contract, permission, migration, event or configuration key. No founder, legal or commercial value; no new register entry. Review note n3 of Part 1 (for a one-technician company the company figure is in effect that person's figure) is unchanged by the screen, which adds no breakdown and names no one; it is OD-W5-15's grant as decided and is left to the lead.

### P2-5. Checks (head `e2ad9d23` plus this record; database `fixora_test_con009b`, Redis database 12, E2E on ports 5630 to 5636 and `fixora_test_con009b_e2e`)

- `pnpm build` exit 0 (55 tasks); `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:architecture`, `pnpm contracts:validate`, `pnpm test:contract`, `pnpm events:validate`, `pnpm db:validate` and `check-planning-docs.mjs` all exit 0.
- `pnpm test --continue`: 81 of 82 tasks; the one failure is `domain-marketplace-fulfillment`'s property test `visit-allowance.test.ts` timing out at 5 s under the full parallel run (the known one of section 9); the package alone passes 333 of 333. Contractor app 237 passed.
- `pnpm test:integration --concurrency=1 --continue` under the mutex: 56 of 57 tasks (api 812 passed and 1 todo, every domain and worker suite passing); `platform-database` failed in that run (`cannot drop schema commerce because other objects depend on it`, and two 5 s timeouts) and passed 57 of 57 when re-run alone under the mutex on a freshly created database. This part changes no server, migration or database code.
- Browser: `con-009-jobs-states` and `con-012` 47 passed, with `con-001` 18 passed (chromium); `con-009-jobs-live` 4 passed and, with `tech-020-my-jobs` (the default `seedOffers` path), 8 passed (technician project, `--no-deps`). The whole `pnpm test:e2e` was not run.

**Incident (dependency install).** Before the lane's own `pnpm install --frozen-lockfile --offline`, the first `pnpm exec vitest` in the fresh worktree (no `node_modules`) made pnpm 12 install the workspace on its own (finished in 4.9 s). The offline install that followed succeeded with the lockfile unchanged, so every package was in the local store, but whether that automatic install contacted the registry could not be confirmed. Later lanes run the offline install first.

### P2-6. Review fix round (PR #478; no blocker or major, three minors)

The lead's answers: note n3 needs no register entry; no distinct message for the 1,000-row bound; the automatic install is recorded above.

| Finding | Fix | Test |
| --- | --- | --- |
| MINOR-1 | The funnel report is one frozen constant `JOB_REPORT_VIEWED` (`lib/job-report.ts`: kind, name, route and nothing else), which the screen sends as is. The gate is a props-in `JobReportFrame` (`components/job-report.tsx`): a role the menu table does not offer the section gets the refusal and the body that reads the server is never mounted | `components/job-report.test.tsx`: the constant equals exactly the three fields and a spy reporter (`testServices`) delivers it unchanged; the source sends that constant and no inline funnel report; a technician-role view renders the refusal with no heading, no loading body and no read-time region, an administrator's view mounts the body. Browser `con-009-jobs-states`: the app's development console sink shows exactly one `{kind:'funnel', name:'job_report_viewed', route:'/jobs'}` after a load and a re-read |
| MINOR-2 | `JobReportFailed` always offers the retry (`alwaysRetry`), a 400 or 404 included, with the support reference when there is one | unit: validation, not found, unexpected, unavailable and conflict each offer "Try again"; browser: a 404 offers it |
| MINOR-3 | The read time is `Counted at <time dateTime="…">…</time>.` inside a polite live region (`ReadAt`) that stays mounted across loads: empty while counting or after a failure, filled when an answer arrives | unit: the static render shows the region with `role="status"`, `aria-live="polite"` and the `<time>` value, and the empty region while counting; browser: after "Count again" the same region (still connected) carries the new time and its `datetime` |

Broken by hand after the fixes (committed first, restored after): a `count` field added to `JOB_REPORT_VIEWED` failed the MINOR-1 unit test; `alwaysRetry` removed from `JobReportFailed` failed the MINOR-2 cases for validation and not found.

Checks of the round (after the lead's merge of `origin/main`): contractor unit suite 245 passed; contractor `typecheck`, `lint`, and the repository `format:check` exit 0; `pnpm build` and the E2E API build exit 0 after `pnpm install --frozen-lockfile --offline`; browser `con-009-jobs-states`, `con-001` and `con-012` 59 passed (chromium; the first run of the round failed two new or changed assertions of this spec, fixed in the spec), `con-009-jobs-live` 4 passed (technician project, `--no-deps`).
