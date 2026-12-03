# FIX-INT-002 - Implementation Record

**Requirement:** `docs/requirements/wave-9/FIX-INT-002.md` (READY; IN PROGRESS on this branch). Wave 9, sequence 06 of 16, P0, owner `intelligence`. Review tier **STANDARD** (operating model section 13): staff-only commands and queries over existing tables, one permission seed migration (no table, no column), no event, no job, no provider call, and no new personal-data store.
**Branch:** the builder worktree branch, on `lane5-int003` at `ad3f2eeb` (`main` plus FIX-INT-001 as migration `0113` and FIX-INT-003). The new migration is provisionally `0114`; the lead renumbers it at merge. Not pushed; no pull request (the lead pushes).
**Decisions that bind (not reopened):** founder round 27 (2026-11-28): OD-W9-11 A (no live experiment), OD-W9-13 A (metric list adopted, values only), OD-W9-16 A (no forecasts), and the OD-W9-14 and OD-W9-15 placeholders (no consent reader, no minimum group size: every count withheld). OD-W8-24 A (power actions). FIX-INT-001 D-1 to D-24, FIX-INT-003 D-1 to D-12, and lead items G-INT-001-1 and G-INT-001-2.
**Edits:** `domains/intelligence/src/application/**` (new: three commands, four queries, runtime, permissions, application suite), `src/contracts/application.ts` (new `./application` entry), the metric catalogue, the suppression rule, DTOs and application errors in `src/domain/**` (+ tests), `listValueSummaries` in the metric repository, the boundary scan's application allowlist; migration `0114_identity-intelligence-permissions.sql`; `apps/api` (routes, composition, bootstrap, harnesses, route, contract and integration tests, pins); `contracts/api/openapi.yaml` and the generated artefacts; the customer-identity seed pins and the `ops_agent` forbidden prefix; the retention registry's blocker text for the key class (D-14); `turbo.json` (the event registry as a test input); dated amendments in `docs/04-domains/12-intelligence.md` and `docs/05-platform/api-contract-specification.md`; two register entries; the domain README; the requirement status line; this plan. No `docs/progress/**`.

## 1. Check before building (facts read on the branch)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-INT-001: repositories over `intelligence.*` take the caller's `Transaction`; `metric_definitions` are append-only numbered versions; values carry their projection and definition; no minimum group size is stored (D-14, D-24). FIX-INT-003: minted changes (`markStale`, `startRebuild`), `servedAsCurrent`, `stageRecordFor`, `SERVABLE_PROJECTION_STATE`; derived rows are deletable only while `REBUILDING`. FIX-ID-005 / R11: permissions are seeded by a Customer & Identity migration. FIX-API-003/004: `idempotency: 'required'`, `concurrency: 'expected-version'` |
| Specification sections 7, 8, 13 to 18 | Commands `DefineMetric`, `RecordExperiment`, `AssignExperimentVariant`, `RecordModelEvaluation`, `RebuildProjection`, two forecasts; queries `GetMetric`, `GetDashboardProjection`, `GetGeoDensity`, `GetModelEvaluation`, `GetExperimentAssignment`, two forecasts; "purpose-built DTOs"; section 18: structured fields only, minimise PII |
| Register | OD-W9-13 A: five candidate metrics "values only"; OD-W9-15: "No count, rate or density is shown at any level until the owner names the minimum"; OD-W9-14: evaluation needs the AI training and evaluation consent, no reader exists; OD-W9-11 A and G-INT-001-2: no experiment can run, no variant list |
| Precedents | FIX-PLAT-010 (staff routes, power actions, permission migration, `POWER_ACTIONS` with the founder told, OD-PLAT-010-01), FIX-OPS-002 (domain `./application` entry, lockfile hand-edit), FIX-HOME-006 (waitlist counts withheld under OD-W8-11) |
| Claude prompt | None for Wave 9; the requirement, specification, register and precedents are the inputs |

## 2. Specification section 24 decision list

| Item | For FIX-INT-002 |
| --- | --- |
| aggregate | `MetricDefinition`, `EventProjection`, `MetricValue` (read), `ModelEvaluation` |
| command/query | `DefineMetric`, `RebuildProjection`, `RecordModelEvaluation` (no route); `GetMetric`, `GetGeoDensity`, `GetDashboardProjection`, `GetModelEvaluation` |
| state transition | `RebuildProjection` only, through FIX-INT-003's operations (D-5) |
| invariants | 1 (reads change nothing elsewhere), 3 (every value names its version), 5 (stages through `stageRecordFor`), 6 (rebuild clears derived rows) |
| authorization | Four platform keys, `platform_admin` only, staff session rules (D-10) |
| policy | None evaluated; OD-W9-15 and OD-W9-14 placeholders fail closed (D-6) |
| persistence owner | `intelligence`; seed rows by Customer & Identity (`0130`) |
| sync dependencies | None called (ADR-0011 P1) |
| published events | None (FIX-INT-004) |
| consumed events | None |
| idempotency | HTTP idempotency (FIX-API-003) on both POSTs; no domain operation key (D-14) |
| audit | DefineMetric, RebuildProjection and every GetModelEvaluation (actor, reason, versions) |
| failure behavior | Stable codes; refusals write nothing; a lost race is `INTELLIGENCE_WRITE_CONFLICT` |
| tests | Section 5 |

## 3. Routes

All under `/api/v1/manage/analytics`, staff session rules (two factor kinds, staff session age).

| Method | Path | Operation | Permission | Notes |
| --- | --- | --- | --- | --- |
| GET | `/metrics/{metricKey}` | `getAnalyticsMetric` | `analytics.read` | `definition_version`, `limit` 1 to 100 (50) |
| GET | `/metrics/{metricKey}/geo-density` | `getAnalyticsGeoDensity` | `analytics.read` | service region only |
| POST | `/metrics/{metricKey}/versions` | `defineAnalyticsMetric` | `analytics-metric.define` | power action, idempotent, 201 |
| GET | `/projections/{projectionKey}` | `getAnalyticsDashboardProjection` | `analytics.read` | values only while `CURRENT` |
| POST | `/projections/{projectionKey}/rebuild` | `rebuildAnalyticsProjection` | `analytics-projection.rebuild` | idempotent, `expected_version`, 200 |
| GET | `/model-evaluations/{evaluationId}` | `getModelEvaluation` | `analytics-evaluation.read` | audited |

## 4. Decision list

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | A domain `./application` composition root (`composeIntelligenceApplication`) importable only from `apps/`; commands take the route's transaction, queries open their own read transaction; `minimumGroupSize` is a required own property (null or a whole number from 1), so no composition forgets it | Routes calling repositories | FIX-INT-004 composes the same application in the worker |
| D-2 | Commands in scope | `DefineMetric`, `RebuildProjection`, `RecordModelEvaluation`. Not built: `RecordExperiment`, `AssignExperimentVariant`, `GetExperimentAssignment` (OD-W9-11 A, G-INT-001-2: every path would refuse), forecasts (OD-W9-16 A) | Building experiment commands that always refuse | |
| D-3 | Metric catalogue (OD-W9-13 A) | Five event-count metrics in code, version 1, values only: `SAFETY_ESCALATIONS` (count of `diagnosis_ai.safety_escalated`), `HUMAN_REVIEW_RATE` (`human_review_requested` / `ai_analysis_completed`), `MANUAL_DISPATCHES` (count of `marketplace_fulfillment.manual_dispatch_required`), `JOB_OFFER_ACCEPTANCE_RATE` (`job_accepted` / `job_offered`), `BOOKING_CONVERSION_RATE` (`service_requested` / `diagnostic_result_ready`). Every event is in the registry (`metric-catalog.test.ts`). No household metric (G-INT-001-1), no backlog gauge (FIX-OBS-003's), no payload-derived metric, no money | Metrics from payload fields; repeat or referral rates | FIX-INT-004 computes them |
| D-4 | DefineMetric | The definition is the catalogue's, never the request's (closed body: `expected_version`, `reason`). `expected_version` is the newest defined version, absent only for the first; a missing or stale one is `VERSION_CONFLICT` (`details.current_version`); no later catalogue version is `INTELLIGENCE_METRIC_UP_TO_DATE`. The repository numbers the version; a mismatch is `INTELLIGENCE_WRITE_CONFLICT`. A staff **power action** (OD-INT-002-01, told under OD-W8-24 A) | Definitions taken from the body | |
| D-5 | RebuildProjection | Under the version read: `CURRENT -> STALE -> REBUILDING` (`markStale`, then `startRebuild`) or `STALE -> REBUILDING`, then `clearFacts` and `clearMetricValues`, in one transaction, audited; `PENDING` and `REBUILDING` are the machine's refusal. Not a power action (re-derives the same content) | A separate MarkStale route | FIX-INT-004's rebuild job completes it |
| D-6 | Suppression and consent | `MINIMUM_GROUP_SIZE = null`: every value is `WITHHELD` (`MINIMUM_GROUP_SIZE_UNDECIDED`). The primary rule built for later: a value is shown only when each of its counts reaches N (a ratio: both terms), else `BELOW_MINIMUM_GROUP_SIZE`. Naming N alone is **not sufficient** (review M-2): complement (9 of 10 at N = 5 reveals a group of 1) and differencing (a market total minus the shown regions reveals a withheld region) need complement and secondary suppression, which is OD-INT-002-02; until it is answered everything stays withheld. `RecordModelEvaluation` (system, no route) reads the consent live before every write; no reader, a throw or another answer is `UNVERIFIED`, `NOT_GRANTED` refused; the API binds none | Showing counts above an assumed N | The row recording N changes one constant, only after G-INT-002-1 and OD-INT-002-02 are answered |
| D-7 | Non-current projections | A value whose projection fails `servedAsCurrent` is withheld `PROJECTION_NOT_CURRENT`; the dashboard lists values only while `CURRENT` and states `served_as_current` | Serving stale values with a flag | |
| D-8 | DTOs | Purpose-built, snake case, ISO instants; every count a `{status, ...}` value; reads carry `minimum_group_size` and `has_more`; one page, newest period first | Persistence rows | |
| D-9 | No person, no free text | No DTO carries `subject_user_id`, the diagnostic case id (a direct join key to one household's case; review M-1), source event ids, media, text, contact data, an address or anything below a service region; `intelligence-contract.test.ts` walks every published answer schema (forbidden names; every string uuid, date-time, enum or pattern) | | |
| D-10 | Authorization | Four keys, `platform_admin` only (OD-W9-06 shape), seeded by `0130` (owner Customer & Identity, R11); `ops_agent` holds none (forbidden prefix `analytics`); the evaluation read has its own key (person-adjacent data) | One key for all | |
| D-11 | Reasons and audit | A reason (1 to 1000 characters, no control character) on both commands, kept in the audit row only; every GetModelEvaluation read is audited; a log line carries the operation and the Intelligence aggregate id only, never a user, subject, case, reason or source event id (the log-needle test) | | |
| D-12 | Errors | Owner FIX-INT-002: `INTELLIGENCE_REQUEST_INVALID` (400, `details.fields`), `INTELLIGENCE_METRIC_NOT_IN_CATALOG` (404), `INTELLIGENCE_METRIC_UP_TO_DATE` (409), `INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED` (422 POLICY, `details.reason`) | | |
| D-13 | Boundary | The application layer may import `platform-audit`, `platform-auth`, `platform-observability` (`boundary.test.ts`, with a probe); no other domain | | |
| D-14 | Domain operation keys | FIX-INT-002 writes none (HTTP idempotency covers the staff commands), so the key class `intelligence-aggregate-operation` is activated by FIX-INT-004 with the first consumer that writes one; the registry blocker, its pin, the README and the repository comment say so | Activating a job over a table nothing writes | FIX-INT-004 |

## 5. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| Each command and query in scope implemented and tested against real PostgreSQL | `domains/intelligence/src/application/commands/application.integration.test.ts` (14 tests: define, the deterministic race, refusals writing nothing, the reads, rebuild, consent gate, evaluation read, log needle); `apps/api/src/intelligence-routes.integration.test.ts` (7 tests over HTTP) |
| A small group is withheld on every count and density read (boundary) | `suppression.test.ts`; the application suite (null N and N = 5); `intelligence-routes.integration.test.ts` (withheld by default on metric, geo density and dashboard; at N, below N, stale) |
| No route returns media, free text or contact data (contract test) | `apps/api/src/intelligence-contract.test.ts` (six answers walked, plus a live probe) |
| Routes in the OpenAPI contract with authorization negative tests | `api.contract.test.ts`, `staff-routes.test.ts`, `routes/intelligence.test.ts`; `intelligence-routes.integration.test.ts` (anonymous, no role, homeowner, ops_agent on all six; one factor; old sign-in on DefineMetric only); `authorization-matrix.integration.test.ts`, `home-permissions.integration.test.ts`, customer-identity `seeds.integration.test.ts` |
| DefineMetric and RebuildProjection audited (actor, reason, version) | The application suite and `intelligence-routes.integration.test.ts` |

## 6. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W9-15 | N not named | Every count withheld (D-6) |
| OD-W9-14 | No consent reader | Every evaluation write refused `UNVERIFIED` (D-6) |
| OD-W9-11 A, G-INT-001-2 | No live experiment, no variant list | Experiment commands not built (D-2) |
| OD-W9-16 A | No forecasts | Not built |
| **OD-INT-002-01 (new)** | DefineMetric a power action | Adopted A under OD-W8-24 A, founder told |
| **G-INT-002-1 (new, lead item)** | Event counts versus households for N | Every count withheld |
| **OD-INT-002-02 (new, owner; ask)** | Complement and secondary (differencing) suppression before any value is shown | Every count withheld (N null) |

Registered in `docs/execution/wave-9/founder-decisions-needed.md` section 6.

## 7. Hand-offs

- **FIX-INT-004 (rebuild race):** every writer of facts or metric values locks the projection `FOR SHARE` (or writes under its version) in its transaction, so a fact cannot land after a rebuild's delete and survive into the rebuilt content (review minor 6).
- **GetModelEvaluation** returns one evaluation by id only; no route lists evaluations yet (a later Management row adds the list). The DTO carries no diagnostic case id (review M-1).
- **FIX-INT-004:** compose `RecordModelEvaluation` in the worker with a consent reader once OD-W9-14 is answered; complete rebuilds (`completeRebuild` at the source head); compute values for the D-3 catalogue; activate `intelligence-aggregate-operation` with the first consumer that writes a key (D-14).
- **The row that records N:** change `MINIMUM_GROUP_SIZE` and its pin in `apps/api/src/composition/intelligence.test.ts`; answer G-INT-002-1 and OD-INT-002-02 first (complement and secondary suppression are not built).
- **The lead:** renumber `0114` (done at merge: `0130`, after `0128` and `0129` landed on main); tell the founder OD-INT-002-01.

## 8. Break-by-hand record

Each rule broken once by a scripted one-edit mutation (`int2-break.py` in the builder scratchpad), the named suite run, the file restored. **11 of 11 caught.** B5 first ran against the API suite, which reads the domain's built `dist` and so cannot see a source mutation; it was rerun against the domain suite and caught there.

| # | Rule | Mutation | Test that failed |
| --- | --- | --- | --- |
| B1 | OD-W9-15: no N, nothing shown | null N returns SHOWN | `suppression.test.ts` |
| B2 | The N boundary | `count < N - 1` | `suppression.test.ts` |
| B3 | D-7: not current never served | `servedAsCurrent` skipped | `application.integration.test.ts` |
| B4 | OD-W9-14: no reader, no write | missing reader returns | `application.integration.test.ts` |
| B5 | D-4: the catalogue decides the version | `catalogEntry(key, 1)` | `application.integration.test.ts` |
| B6 | D-4: absent expected version only first | `current !== 0` made `current < 0` | `application.integration.test.ts` |
| B7 | D-5 / invariant 6: rebuild clears values | `clearMetricValues` removed | `application.integration.test.ts` |
| B8 | OD-INT-002-01: power action | `power: false` | `routes/intelligence.test.ts`, `staff-routes.test.ts` |
| B9 | D-10: evaluation read has its own key | `ANALYTICS_READ` | `routes/intelligence.test.ts` |
| B10 | D-10: `platform_admin` only | links seeded to `ops_agent` | `authorization-matrix.integration.test.ts` |
| B11 | OD-W9-15: geo density per region only | `serviceRegionOnly: false` | `application.integration.test.ts` |

## 9. Validation (real numbers)

Run on 2026-12-01 in the builder worktree, Node 24.21.0, PostgreSQL 16 (`fixora_test_int2`), Redis db 12.

| Gate | Result |
| --- | --- |
| `domains/intelligence` lint, typecheck, build | clean |
| `domains/intelligence` unit | 20 files, 185 tests passed |
| `domains/intelligence` contract | 1 file, 4 tests passed |
| `domains/intelligence` integration | 7 files, 63 tests passed |
| `apps/api` lint, typecheck | clean |
| `apps/api` unit | 72 files, 1451 tests passed |
| `apps/api` integration (targeted) | `intelligence-routes`, `authorization-matrix`, `home-permissions`, `bootstrap`: 4 files, 22 tests passed |
| customer-identity `seeds.integration.test.ts` | 6 tests passed (pins updated) |
| `platform/retention`, `api-client`, customer-identity unit | passed (9, 3, 21 files) |
| `pnpm test:architecture` (architecture-tests) | 38 files, 287 tests passed |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `pnpm run contracts:validate` | OK, 324 operations, baseline compared |
| `pnpm run events:validate` | OK, 184 event types, 135 contracts (unchanged) |
| `pnpm run db:validate` | OK, 114 migrations (0001..0114) |
| `pnpm run workspace:test` | 1564 tests, 1561 passed, 3 failed: the progress reconciliation (FIX-INT-002 and FIX-INT-003 IN PROGRESS, `docs/progress/**` not edited by a builder), the system-actor registry compared with the local `origin/main` ref (`09dee75e`, which differs from this branch's base; no actor or event registry file is changed here) and the unwritable-report refusal (environment: run as root, so the write succeeds); none touches a file of this change. The manifest transcription test failed once on the first wording of the specification amendment (a `**Section 7, ...**` bullet reads as an added command) and passes after the rewording |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (250 files) |
| `pnpm format:check` | all files pass |
| Break-by-hand | 11 of 11 (section 8); tree restored |

## 10. Review record (tier STANDARD)

Independent review on 2026-12-01 of head `75b4faac`: approve with fixes, no blocker. Every ruling applied in one fix-round commit (no migration change, nothing renumbered, `main` not merged).

| Finding | Ruling | Applied |
| --- | --- | --- |
| M-1 GetModelEvaluation returned `diagnostic_case_id`, a direct join key to one household's case | Drop it | Removed from `ModelEvaluationView`, `evaluationView`, `ModelEvaluationResponse` (artefacts regenerated); `case` added to the contract walk's forbidden names; the application suite asserts the case id is absent. No route lists evaluations yet (a later Management row adds the list) |
| M-2 "Each count reaches N" is not sufficient once N is named (complement, differencing) | Register and reword, no code | OD-INT-002-02 (owner; ask) in the register, section 6, placeholder: everything stays withheld; D-6, both specification amendments and the `suppression.ts` comment reworded |
| m-1 The flattened displayed value does not say a WITHHELD value carries no count | Describe it; keep the flat object (`response-schema.ts` has no `oneOf`) | Field descriptions in `AnalyticsDisplayedValue` |
| m-2 The walk let an untyped node or an array without items pass | Flag both, with a probe | `intelligence-contract.test.ts` (new probe test) |
| m-3 The log needle covered DefineMetric only | Add RecordModelEvaluation and GetModelEvaluation with a needle subject, case and reason | Application suite: no user, subject, case, reason or source event id in any log line (the Intelligence aggregate id is the log context by design; D-11 reworded) |
| m-4 The negative loop missed partner actors | Add them | Technician and contractor admin (organization-scoped, with membership) refused 403 on all six routes |
| m-5 No geo-density region below N | Add it | Second API suite: a region at N shown, one below N withheld, a market-only value not listed |
| m-6 A FIX-INT-004 writer could land a fact after a rebuild's delete | Hand-off | Section 7 and `FIX-INT-004.md` "Hand-offs carried in": writers lock the projection `FOR SHARE` or write under its version |
| m-7 D-14 not carried into FIX-INT-004 | Add it (D-14 upheld) | `FIX-INT-004.md` "Hand-offs carried in" |
| m-8 Status | Stays IN PROGRESS; the lead sets DONE in the pull request | Unchanged |

Found while applying: the routes suite's "no count is published" check searched the body for `500`, which a random id or instant can contain (it failed once on this run); it now checks that no `"numerator":` key is published at all.

Gates after the round:

| Gate | Result |
| --- | --- |
| `domains/intelligence` lint, typecheck | clean |
| `domains/intelligence` unit / contract / integration | 20 files, 185 tests / 4 tests / 7 files, 63 tests passed |
| `apps/api` lint, typecheck | clean |
| `apps/api` unit | 72 files, 1452 tests passed |
| `apps/api` integration (`intelligence-routes`, `authorization-matrix`) | 2 files, 15 tests passed (`intelligence-routes`: 8) |
| `pnpm run contracts:validate` | OK, 324 operations, artefacts current, baseline compared |
| `pnpm format:check` | all files pass |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (250 files) |
| `scripts/validate-workspace.domains.test.mjs` (the manifest transcription) | 29 of 29 passed |

## At merge (2026-12-01)

Re-applied onto `main` after #570 (FIX-INT-001, migration `0124`), #597 (FIX-GROW-002, migrations `0126` and `0127`) and #601 (FIX-INT-003), together with the other lanes merged since (Ecosystem, Commerce and others). The migration `0114_identity-intelligence-permissions.sql` is renumbered `0128_identity-intelligence-permissions.sql` (a file rename and its header line); its content is unchanged. The retention registry pin keeps `main`'s `growth-aggregate-operation` blocker (FIX-GROW-004) and this plan's D-14 (`intelligence-aggregate-operation` waits for FIX-INT-004).

Merged with `main` again on 2026-12-02: `main` took `0128` and `0129` meanwhile, so the permissions migration is now `0130_identity-intelligence-permissions.sql`.

## Amendment 2026-12-02 (OD-W9-15 and G-INT-002-1 decided)

The statements above that `MINIMUM_GROUP_SIZE` is `null` and every count is withheld are history. The owner named 10 and applied it to event counts, rounded to tens; the rules are in `docs/implementation/OD-W9-15-minimum-group-size-record.md`.
