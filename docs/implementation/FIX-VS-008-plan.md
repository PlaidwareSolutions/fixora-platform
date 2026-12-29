# FIX-VS-008 - Implementation Plan (Completion -> Digital Twin learning, Part 1)

**Requirement:** `docs/requirements/wave-7/FIX-VS-008.md` (Wave 7, sequence 13 of 19, P0; owner `home-intelligence`/`service-execution`). **Review tier: STANDARD** (operating model section 13.3; reasoning in section 1).
**Branch:** `req/FIX-VS-008` from `origin/main` `64fb44b8` (the #588 merge). Pull request #595 (branch `claude/project-thread-ftdmb7`).
**Delivery in two parts (as FIX-VS-001, FIX-VS-003, FIX-VS-004 and FIX-VS-010):** Part 1, the server-side proof in CI (this plan, built here). Part 2, the browser and Staging run with a forced failure (not built here; section 9 is its scope). **This branch sets the requirement `IN PROGRESS`; Part 1 does not complete it** (Part 2 does).
**Decision rule:** the owner removed the plan-approval gate and asked for recommended options as defaults (2026-12-01). No founder, legal or commercial value is set or invented. OD-W7-08 (founder, round 19: option A) and OD-W7-22 (lead-adopted: option A) are **decided**, so neither placeholder is in force; the values the run needs that are still open (the outcome code list, OD-SVC-002-02; a staff outcome route, OD-SVC-002-03) are replaced by declared test fixtures (D-2), never by an adopted value.

## 1. Tier

STANDARD, not HIGH and not LIGHT. Part 1 adds one integration suite, one test-support accessor and this plan: no route, command, consumer, job, migration, permission, event, policy definition or production behaviour changes, so section 13.3's HIGH triggers (authorization, audit, money, migrations, providers) are proved here but not changed. It is not LIGHT because it is the Wave 7 exit proof of a P0 row whose acceptance criteria are the suite itself, so one independent review pass is required (blockers and majors fixed), and each rule the suite claims to hold is broken by hand once (section 6), as FIX-VS-004 and FIX-VS-010 did.

## 2. Understanding (facts read on `origin/main` `64fb44b8`)

- **Dependencies.** FIX-SVC-004, FIX-HOME-004, FIX-HOME-008, FIX-SVC-008 and FIX-HO-015 are DONE. **FIX-VS-005 is READY (not DONE)**: as FIX-VS-004 ruling R1, Part 1 builds on its own synthetic jobs in CI; FIX-VS-005 Part 2 (a completed job on Staging) gates **Part 2**, not this part.
- **Decisions.** OD-W7-08 option A (record technician-confirmed facts, installed parts, the outcome and a history entry with provenance; compute nothing). OD-W7-22 option A (the technician is the fact's actor, source `TECHNICIAN_CONFIRMED`, the work order the source reference, the consumer the recording mechanism; "a technician-confirmed fact supersedes reported, template and inferred facts, never another technician-confirmed fact without a person"). G-HOME-008-1 remedy (a) is built (FIX-SVC-008: `PART_INSTALLED` v2 with the equipment id and identifiers, the consumer `home-intelligence.part-installed-equipment-facts`, `PROPERTY_FACT_CONFIRMED`). OD-W7-09 is OPEN with placeholder C (only the request's creator reads the history; enforced in `ListServiceHistory`).
- **What runs.** `fixora-worker` composes the five FIX-HOME-008 consumers (`home-intelligence.service-requested`, `.work-completed`, `.technician-finding-recorded`, `.part-installed`, `.service-outcome-recorded`) and the FIX-SVC-008 fact consumer. Each runs under `consumeOnce` in its own transaction after Service Execution committed; a throw is retried by the runner and, once the attempts are spent, recorded in `platform.job_failures` (`job_type` `event-consumer:<consumer>`, `job_id` the event id). The homeowner reads through `listServiceHistory` (FIX-HO-015), `getEquipment`, `getProvenanceHistory` and `getPropertyTwin`.
- **The interim fallback (OD-W7-19 option A) as built.** A `platform_admin` reads open failures through `GET /api/v1/manage/job-failures` (FIX-PLAT-009) and re-drives one consumer through `POST /api/v1/manage/event-redeliveries` (G-PLAT-EVT-REDELIVER-1: audited with the person and the reason; the worker's `event-redelivery` job runs it and resolves the failure record). This is the "recorded manual resolution" of the fourth acceptance criterion in CI.
- **No producer of AI facts.** No route or consumer writes an `AI_INFERRED` fact today (Diagnosis writes none to Home; W7-C9 defers AI-versus-outcome to Wave 9). The "earlier AI-inferred facts" of the requirement therefore exist only as fixtures (D-4).
- **The outcome.** `RecordServiceOutcome` is a staff command reachable from no route (OD-SVC-002-03 placeholder B) and refuses while no code list is configured (OD-SVC-002-02 placeholder). `SERVICE_OUTCOME_RECORDED` can only be produced in process (D-2).

**No route, event, migration, contract, permission, system actor or ADR is needed.** The suite needs one test-support accessor (D-2). No gap was found that would need any of them.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One suite `apps/api/src/vs-008-twin-learning.integration.test.ts` over `startIdentityApi` (real pipeline, real Customer & Identity `Authorizer`, real Fulfillment with the real policy adapter and candidate pool, real Service Execution with the real completion policy, real Home routes, the real staff platform-record and redelivery routes) and a REAL `fixora-worker` child process (`apps/api/src/test-support/worker-process.ts`) over real PostgreSQL and Redis. Runs under `pnpm test:integration`; no new package or CI job. Mirrors `vs-010-notifications.integration.test.ts` | A Home-package suite (no producing routes, no worker); a new `tests/*` package |
| D-2 | Producers | Every event comes from its producer's own command by its own actor, over HTTP: the reviewer publishes a result; the homeowner books (`SERVICE_REQUESTED`); the worker matches and offers; the technician accepts, schedules, arrives; the worker's Service Execution consumer creates the work order; the technician accepts, confirms the scope, starts, records findings (`TECHNICIAN_FINDING_RECORDED`) and parts, one fitted to the home's equipment (`PART_INSTALLED` v2), attaches the after photo and completes (`WORK_COMPLETED`). **One in-process producer:** `SERVICE_OUTCOME_RECORDED` comes from Service Execution's own `RecordServiceOutcome` run in the suite's process by a staff user (independent of the technician), because no route reaches the command (OD-SVC-002-03 placeholder B) and it refuses without a code list (OD-SVC-002-02); the suite composes a **fixture list** (`vs008.fixture-outcome-codes`: `VS008_FIXTURE_OUTCOME_A`, `_B`, opaque test codes, not a proposal). The harness gains `serviceExecution.application` (test-support only) to reach the command | Appending `SERVICE_OUTCOME_RECORDED` by hand (proves the consumer, not the command and its outbox sink); adding a staff route (outside Part 1; needs OD-SVC-002-03) |
| D-3 | Real versus fake | Real: everything in D-1 and the worker's dispatcher, BullMQ, consumer runner, the Fulfillment matching job, the Service Execution and Home consumers, the redelivery job. Fake (the harness's, as FIX-VS-004 and FIX-VS-010): Supply's service-area and evidence-store ports and step gate, the diagnosis safety check, the in-memory work-order evidence store. **Two fixtures in the database:** the AI-inferred facts (D-4) and the forced fault (D-7) | |
| D-4 | The earlier AI inference | An `AI_INFERRED` serial on each of two equipment items, written as Home's repository writes a fact (provenance, fact, identifier row; status `INFERRED`; no confidence, FD-03; actor the registered system actor `diagnosis.ai-worker`, because Home's repository refuses an unregistered system actor on load). Beside it, the homeowner's own model statement through the real `identifyEquipment` route (`USER_PROVIDED`, `REPORTED`) | A Diagnosis-to-Home AI producer (does not exist; W7-C9) |
| D-5 | Policy versions | The FIX-VS-010 D-4 set, authored, validated, approved and activated through Trust & Risk's commands by two actors (technician compliance, scheduling, booking blocks, matching, eligibility freshness, `service.completion-evidence` with one AFTER object). A confirmed scope needs a price (FIX-SVC-006); the fixture price never reaches Home, and the suite asserts no price field in the history | A default version |
| D-6 | Duplicate and out-of-order delivery | (a) **Redelivery through the real pipeline:** worker stopped, queue keys removed, the `PART_INSTALLED` and `WORK_COMPLETED` rows made due again, worker started: each Home consumer answers `duplicate`. (b) **Markers lost:** the same with the projection, fact and completion consumers' processed markers deleted: each handler runs again and answers `skipped` (its own key or ledger). Both leave every Home row, the ledger, the facts, the `PROPERTY_FACT_CONFIRMED` count and the audit count byte-identical. (c) **Out of order:** a second job's records are made with the worker stopped; the first finding, the first part and the first outcome are held back (`next_attempt_at` a day ahead) and released on observation: only once the completion, the superseding finding, the superseding outcome and the correcting part have been consumed, and the fact consumer has refused the correction once, are the held rows made due (`next_attempt_at = now()`). The worker runs with 8 consumer attempts and a 0.5 to 2 s backoff (about 11 s of retries; Staging runs 8 attempts from 1 s doubling to 60 s), so the correction, refused while its predecessor is unseen (FIX-SVC-008 D-9), is retried until the predecessor lands; the release follows its first failure, inside that window | One delivery only; an out-of-order proof inside the Home package only (FIX-HOME-008 and FIX-SVC-008 already have those) |
| D-7 | Forced projection failure | A third job; before completion a **fixture trigger** on `home.service_history_entries` refuses the insert for that one work order, so `home-intelligence.work-completed` throws on every attempt in the real worker. Asserted: at least 8 failed attempts in the worker log, then one open `platform.job_failures` row with `attempt_count` 8; the work order `COMPLETED` and every Service Execution row of it unchanged (fingerprint, with a detector control); the event published; the other consumers of the same event (`commerce.`, `engagement.`, `fulfillment.work-completed`) applied; the homeowner's history without the entry and the work order still listed as completed. **The interim fallback:** the platform admin lists the open failure (the homeowner, the technician and an `ops_agent` are refused 403), the cause is removed (the trigger dropped), the admin requests a redelivery of that one consumer with a reason (the others are refused 403), the worker's redelivery job delivers it, the failure record is resolved, the audit row names the admin and the reason, and the history shows the entry | Forcing a failure in production code (a production change); a fake handler in the worker (the child process is the real build) |
| D-8 | Authorization | Each actor acts through its own session. Cross-actor: a household member who did not book reads no entry (OD-W7-09 placeholder C); another household and the technician each get the refusal an unknown property gets, byte for byte, on the history, the equipment, the provenance and the twin reads (eight refusals, four unknown-property baselines); anonymous 401. Cross-property: an equipment item of the homeowner's other property is refused on a part (`SERVICE_REQUEST_INVALID` `['equipment_id']`, nothing written); the other property's history and twin show nothing of the job | Re-proving the FIX-HO-015 and FIX-SVC-008 matrices |
| D-9 | Nothing computed | Asserted: no price, amount, score, variance, quality or confidence field in the history read; no scoring, estimate variance, technician quality or maintenance recalculation exists to run (W7-C9) | |
| D-10 | Evidence | Every call is recorded by `step()`: number, scenario, step, actor, operation, HTTP status, outcome, time and the server's correlation id; worker and fixture steps too. The last test scans the worker output and the record for the synthetic make, model and serial values, the fixture address and every person's token, and writes JSON to `VS008_EVIDENCE_FILE` when set. `VS008_WORKER_LOG` (local diagnosis only) writes the worker's own log | A hand-written note |
| D-11 | Status | `IN PROGRESS` on this branch (`node scripts/reconcile.mjs --sync`); DONE only by the pull request that completes Part 2 | |

## 4. Acceptance criteria and invariants to tests

Suite: `apps/api/src/vs-008-twin-learning.integration.test.ts` (D-1).

| Criterion or rule | Test | Part |
| --- | --- | --- |
| CI run of the full chain passes | 1 (job A: findings, a fitted part, an unfitted part, completion, outcome; five consumers and the fact consumer applied; the homeowner reads history, equipment, provenance) | 1 |
| ... including duplicate delivery | 2 (redelivery as a new job: `duplicate`; markers lost: `skipped`; Home rows identical) | 1 |
| ... including out-of-order delivery | 3 (job B: completion before its first finding, superseding finding before the superseded, outcome correction before the original, a correcting part before its predecessor: the correction fails, retries, applies; the stored result equals the in-order result) | 1 |
| Every fact written from the job carries source, actor, observed time and status | 1 (projection rows: `source_type`, `actor_type`/`actor_id`, `observed_at`/`installed_at`/`completed_at`/`recorded_at`, `recorded_by`, status derived on read; equipment facts: `TECHNICIAN_CONFIRMED`, technician `user` actor, `work_order:<id>`, `observed_at` = `installed_at`, status) | 1 |
| Home invariant 2: AI-inferred facts never silently become confirmed | 1 (the inferred fact's own provenance unchanged, `AI_INFERRED`/`INFERRED`, category `INFERRED`; a successor carries the confirmation; the heat pump's inference, which job A did not touch, is still the one current `AI_INFERRED`/`INFERRED` fact after completion); 3 (row 0 of the lineage keeps its asserted status `INFERRED`) | 1 |
| Home invariant 3: technician-confirmed facts supersede but do not erase | 1 (inferred serial and reported model `SUPERSEDED`, successor linked, the old identifier row kept, the provenance read lists both); 3 (three-step lineage: inference, P1, P1's correction) | 1 |
| Home invariant 6 / section 17: failure never rolls back a completed repair | 4 (work order `COMPLETED`, Service Execution rows unchanged, detector control) and 1, 2, 3 (Service Execution fingerprint unchanged by the learning) | 1 in CI; again on Staging in Part 2 |
| Forced projection failure ... ends in a recorded manual resolution | 4 (open failure visible to the platform admin only; audited redelivery by a person; failure resolved; entry projected) | 1 in CI; **Part 2 on Staging** |
| Cross-actor and cross-property reads negative-tested | 1 (D-8) | 1 |
| Nothing computed, no price (W7-C9, W7-C10) | 1 (D-9) | 1 |
| No make, model, serial, address or token in logs or evidence | 5 | 1 |
| Staging run passes; the homeowner sees the history and the updated facts | not here (section 9) | 2 |
| Completion record lists the evidence and the Phase I items carried by W7-C9 | section 7 now; the completion record at Part 2 | 1 and 2 |

## 5. Open decisions (nothing invented)

| ID | State here |
| --- | --- |
| OD-W7-08 | Decided A (founder, round 19). Built as decided; nothing computed |
| OD-W7-22 | Lead-adopted A. Built as adopted (FIX-SVC-008 D-7, D-8) |
| OD-W7-09 | Open; placeholder C proved (only the request's creator reads the history) |
| OD-W7-19 | Option A; the CI fallback is the job-failure read plus the audited redelivery. No Operations case is opened for a consumer exhaustion (section 7, O-4) |
| OD-SVC-002-02, OD-SVC-002-03 | Open. The outcome leg uses a fixture list and the in-process command (D-2). **Part 2 cannot record an outcome on Staging until they are decided** (hand-off H-1) |
| OD-W7-14, G-HOME-008-2, OD-HOME-007-01 | Open; nothing purged, erased or exported |
| FIX-HOME-001 OI-1 | Open; a replaced value is kept as a superseded fact (proved in 1 and 3) |

## 6. Hand-breaks (run once each, then restored)

Each: a production rule changed, the package rebuilt (the worker and the suite run the built packages), the whole suite run, the rule restored with `git checkout` and rebuilt. Suite: 5 tests.

| Break | Rule changed | Tests red | Reading |
| --- | --- | --- | --- |
| B1 | Home invariants 2 and 3: a technician value over a current rank-0 fact (`INFERRED`, `REPORTED`) is planned as a new fact instead of a confirmation that supersedes it (`technician-confirmation.ts`) | 1, 2, 3 (the fact consumer failed `HOME_FACT_SOURCE_INVALID` on every attempt; test 1 timed out waiting for it) | caught: FIX-HOME-003's operation refuses a second current fact, so the twin keeps the inference current and the job's facts never land; the suite sees it as a learning that never completes |
| B2 | Provenance (Home invariant 1): the fact's observed time is the recording instant, not `installed_at` (`equipment-fact-consumer.ts`) | 1 (`expected { ... } to match object`: the confirmed serial's `observed_at`) | caught |
| B3 | Duplicate delivery: the fact consumer does not read its per-part ledger (`equipment-fact-consumer.ts`) | 2 (`expected 'failed' to be 'skipped'` on the lost-marker redelivery) | caught by test 2 only |
| B4 | Out of order: a correction whose predecessor is unseen is applied as a first part instead of waiting (`equipment-fact-consumer.ts`) | 3 (the predecessor then answered `skipped`; timed out waiting for it to apply) | caught by test 3 only |
| B5 | Cross-actor (OD-W7-09 placeholder C): `ListServiceHistory` is not filtered to the request's creator (`service-history-projection.ts`) | 1 (`expected [ { ... } ] to deeply equal []`: the household member who did not book read the entry) | caught |
| B6 | Forced failure reaches a person: an exhausted consumer delivery is not recorded in `platform.job_failures` (`apps/worker/src/consumers.ts`) | 4 (`timed out waiting for the exhausted failure record`) | caught by test 4 only |
| B7 | Review M-2 (test 3's out-of-order proof is forced by observation, not by a timer): the reviewed version (rows held `now() + 4 s` before the worker start) and the current version, each with a 5 s pause inserted before `w().start()` (a slow worker start) | old version: 3 (`expected 358 to be less than 324`: the completion was consumed after the first finding, the held rows were due before the worker ran); current version: none (5 of 5 passed) | the old timing proof was order-dependent; the current one is not. A test-only break (no production rule), recorded with the others |

6 of 6 production breaks caught (B7 is the test's own timing, above); each rule restored and the packages rebuilt (the tree is clean of every break). The rule "a learning failure never touches the work order" is structural (the consumers run in the worker, in their own transactions, after Service Execution committed, and write only `home` rows: the architecture suite); it has an in-suite detector control instead of a hand-break (test 4, last step: a changed work-order row changes the fingerprint; the edit is then undone and the fingerprint matches again).

## 7. Covered and not covered (for the completion record)

- **Consumers proved through the real worker:** `home-intelligence.service-requested`, `.technician-finding-recorded`, `.part-installed`, `.work-completed`, `.service-outcome-recorded`, `.part-installed-equipment-facts`. Duplicate and lost-marker redelivery: the part (both Home consumers) and completion consumers; the finding and outcome consumers' duplicates are FIX-HOME-008's domain proof (`service-history.integration.test.ts`).
- **Phase I items carried by W7-C9 (not Wave 7 evidence):** AI-versus-outcome evaluation (Wave 9 Intelligence), estimate variance (Commerce; OD-W2-06), technician quality (FD-09), maintenance recalculation (FIX-HOME-009, OD-W7-05). None is computed or proved here.

### Observations (no product bug found)

- **O-1 (out of order).** A correcting part delivered before its predecessor is refused and retried (FIX-SVC-008 D-9). It heals by itself only within the consumer's retry window (CI here about 11 s; Staging 8 attempts from 1 s doubling to 60 s, a few minutes); a predecessor later than that leaves the correction exhausted in `platform.job_failures`, and a person re-drives it through the redelivery route (D-7's path). As designed; recorded so the runbook names it.
- **O-2 (outcome).** No route records an outcome and no code list exists (OD-SVC-002-02, -03): in CI the outcome is the in-process command over a fixture list; in production no `SERVICE_OUTCOME_RECORDED` can occur yet, so the history shows no outcome until the owner decides.
- **O-3 (AI facts).** No producer writes AI-inferred facts; invariant 2 and 3 are proved over fixtures (D-4). When a producer exists, its facts take the same path (rank 0, superseded by a technician confirmation).
- **O-4 (who sees a projection failure).** Only a `platform_admin` reads `platform.job_failures` and requests a redelivery; an `ops_agent` is refused both. A consumer exhaustion opens no Operations case (`ops_case_id` null, asserted in test 4). OD-W7-19 option A names "the named engineer", so this matches; whether Operations should see learning failures is a lead question (Q-2 in the report).

## 8. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Part 2 needs an outcome on Staging: OD-SVC-002-02 (codes) and OD-SVC-002-03 (a staff route) decided, or Part 2 runs without the outcome leg and says so | owner, then Part 2 |
| H-2 | A runbook entry for the learning failures: read `GET /manage/job-failures?job_type=event-consumer:home-intelligence.<consumer>&status=open`, fix the cause, `POST /manage/event-redeliveries` with a reason; never edit a `home` row (FIX-HOME-008 D-8, FIX-SVC-008 H-3) | lead (runbook with FIX-ENG-005's) |
| H-3 | Staging jobs must be requested after the FIX-SVC-008 deploy (parts recorded before it have no ledger row; FIX-SVC-008 H-2) | Part 2 |

## 9. Part 2 scope (not built here)

1. **Preconditions:** FIX-VS-005 Part 2 DONE (a completed job on Staging), FIX-SVC-008 Part B (the technician screen's "Fitted to" choice) deployed, H-1 answered or the outcome leg dropped, Staging identities (a homeowner, a technician of FIX-VS-003 Part 2b, a `platform_admin` with the second factor), the FIX-VS-004 Part 2 policy versions.
2. **Browser run** (the FIX-VS-004 Part 2 browser set: desktop Chrome and a phone-width Chrome): the technician completes a job in the technician app, recording a finding and a part fitted to the home's equipment; the homeowner opens the service history (FIX-HO-015) and the equipment page (FIX-HO-003) and sees the entry and the technician-confirmed identifiers. Recorded with actor, time and outcome.
3. **Forced failure on Staging:** a second run where the projection is made to fail by an audited, reversible means the lead approves (OD-W7-19 option A: the named engineer; the CI trigger is a test fixture, not a Staging tool); the work order stays completed; the engineer reads the failure and re-drives the consumer through the redelivery route; the entry then appears for the homeowner.
4. Synthetic data only; no price shown; cleanup of the synthetic records.

## 10. Evidence

### Review round (2026-12-01)

One review pass on PR #595 (STANDARD tier); every finding fixed in the suite or this plan, no production file changed:

- **M-2 (flaky):** test 3 released the held first finding, part and outcome on a 4 s timer started before `w().start()`, so a slow start delivered them in order. Now they are held a day ahead and released only after the completion, the superseding finding, the superseding outcome and the correcting part were consumed and the fact consumer refused the correction once (D-6). Hand-break B7 shows the old version failing and the new one passing under the same slow start.
- **m-1:** test 1 asserts the heat pump's AI-inferred serial, untouched by job A, is still the single current `AI_INFERRED`/`INFERRED` fact; test 3 asserts row 0's asserted status `INFERRED`.
- **m-2:** the technician is now refused on the equipment, provenance and twin reads as well as the history (D-8). The count in this section follows the code: eight refusals plus four unknown-property baselines, twelve 404s.
- **m-3:** test 4 asserts `attempt_count` 8 on the `platform.job_failures` row and at least 8 failed attempts in the log.
- **m-4:** the other consumers of `WORK_COMPLETED` are named (`commerce.work-completed`, `engagement.work-completed`, `fulfillment.work-completed`). The projected outcome has no `source_type`: neither `SERVICE_OUTCOME_RECORDED` v1 nor `home.service_history_outcomes` (migration 0074) carries one, because a staff person records the outcome. Test 1 asserts that absence and the outcome's provenance: the staff actor, `source_event_id` the outcome event and `recorded_by` the consumer.
- **m-5:** the branch line names PR #595.
- **m-6:** test 4 undoes the detector control's `updated_at` edit and asserts the fingerprint matches again.

Re-run after the review (private PostgreSQL 16 on port 5471, private Redis 7 on port 6396, no snapshot; both removed afterwards): **5 of 5 passed in each of 4 consecutive runs** (46.8, 47.7, 49.7, 47.5 s). Evidence: **111 recorded steps** (setup 8; chain 40; duplicate 7; out of order 25; forced failure 31). HTTP answers: 49 x 200, 15 x 201, 1 x 202. Refusals: one 400, **twelve `404 HOME_PROPERTY_NOT_FOUND`**, one 401 and six 403. The twelve 404s are eight refusals (another household and the technician on history, equipment, provenance and twin) plus four unknown-property baselines they are compared against byte for byte. Status and correlation id are null on 26 steps. The first-round figures below are kept as they were recorded.

### First round

Run on `req/FIX-VS-008` against a private PostgreSQL 16 cluster (port 5448, database `fixora_test_vs008`) and a private Redis 7 (port 6394, no snapshot): the shared container Redis refuses writes (`MISCONF`), an environment fault unrelated to the repository. Both removed afterwards.

- `apps/api/src/vs-008-twin-learning.integration.test.ts`: **5 tests, 5 passed**, about 48 seconds (the real worker restarted for each match and each redelivery).
- The evidence table (`VS008_EVIDENCE_FILE`): **107 recorded steps** (setup 8; chain 37; duplicate 7; out of order 24; forced failure 31), each with actor, operation, status, outcome, time and correlation id (status and correlation id are null for worker, fixture and in-process steps: 25). HTTP answers: 49 x 200, 15 x 201, 1 x 202; refusals: one `400 SERVICE_REQUEST_INVALID` (another property's equipment on a part), nine `404 HOME_PROPERTY_NOT_FOUND` (another household on history, equipment, provenance and twin, the technician on history only, plus the unknown-property baselines; first-round text said "eight" and "the technician on ... equipment, provenance and twin", which the code did not do: review m-2), one `401` (anonymous), six `403 AUTH_FORBIDDEN` (homeowner, technician and ops agent on the job-failure read and on the redelivery request).
- Neighbouring suites (same database and Redis): `apps/api` `svc-008-equipment`, `home-service-history`, `event-redeliveries`, `platform-records`, `vs-010-notifications`, `home-queries`, `service-routes` with this suite: 8 files, 54 tests passed. `domains/home-intelligence` integration: 16 files, 273 passed. `apps/worker` `home-equipment-facts`, `home-service-history`, `redelivery`: 3 files, 13 passed.
- `@fixora/api` lint, typecheck, unit: green (70 files, 1501 tests). `tests/architecture` (`test:architecture`, run per package: turbo cannot spawn in this worktree, "Exec format error"): 39 files, 287 tests. `node --test scripts/*.test.mjs`: 362 tests, 361 pass, 0 fail (1 skipped). `prettier --check` on the touched files: clean. `node scripts/progress-metrics.mjs --check`: OK.
- **Production files changed: none.** Test-support only: `apps/api/src/test-support/identity-api.ts` exposes `serviceExecution.application` (D-2).

## 11. Part 2a: the local browser run in CI (2026-12-25)

**Scope:** the browser half of section 9 on the local stack, before Staging, after the FIX-VS-004, FIX-VS-005 and FIX-VS-010 Part 2a precedent: the real homeowner and technician screens, the real API and PostgreSQL, **no mocked server**. One product fix (11.3), test support, one spec and documentation; no route, contract, migration, permission, event or policy change. **Status stays `IN PROGRESS`**: Part 2b, Staging, follows (11.6). Tier: STANDARD (a screen changes what it shows).

### 11.1 Decisions

| ID | Decision | Alternatives rejected |
| --- | --- | --- |
| P2a-1 | One serial spec `tests/e2e/src/specs/vs-008-twin-learning.spec.ts` in the `chromium` project: one home with one furnace, two visits by two technicians, the homeowner on a desktop and on a phone | One spec per scenario (repeats the set-up) |
| P2a-2 | Booking, the finding, the scope, the part, the after-work photo, completing and the homeowner's sign-off are done on the screens. The visit time and the arrival go through the technician's routes: their screens are proved by FIX-VS-004 and FIX-VS-005 | Repeating those legs |
| P2a-3 | Stand-in: the six learning consumers of `fixora-worker`, built from the domain's own factories and fed by the in-process dispatcher (`POST /home/consumers {on}`; off by default) | A worker process (needs Redis in the browser job) |
| P2a-4 | Stand-in: the forced failure is one named consumer told to refuse after doing its work, so its transaction rolls back; three attempts without a pause, then the open failure record | A switch in production code |
| P2a-5 | Stand-in: `POST /home/redeliveries/run`, one run over the operator's pending requests. The real runner and job are Part 1's proof (test 4 there) | |
| P2a-6 | The fact that is not good enough is a second technician's different serial number for the same furnace: OD-W7-22 A, never over another technician's confirmation without a person. The test first proves that the learning ran and left the difference for a person (`home.equipment-fact.needs-person`), so "unchanged" cannot mean "not read yet" | A wait |
| P2a-7 | No outcome leg: no route records one (H-1), and the history says that none is recorded | |

### 11.2 Test matrix

| Test | What is asserted |
| --- | --- |
| 1 | Before the job the history is empty and the serial number is the homeowner's own word; the work on the screens; the history still empty before completion; the homeowner signs the work off |
| 2 (desktop, phone) | One visit with one finding and one part, each confirmed by the technician, no outcome, no price; the furnace shows one serial and one model, source "Confirmed by a technician"; the serial's history holds two statements, the replaced one marked and without the technician's number |
| 3 | Another homeowner and the technician are refused the history and the equipment (404); the other homeowner's screen shows the not-found state |
| 4 | A different serial from a second technician is not learned: nothing changes on either screen, and the difference is left for a person |
| 5 | The history write fails: the work stays completed, the visit is absent, one open failure; without the second factor 401, without the permission 403; asked too early `FAILED`, after the repair `DELIVERED` and the visit appears, asked again `ALREADY_APPLIED` and it is there once |

### 11.3 Findings

- **Product fault, fixed.** The history of a model or serial number showed the item's **current** number on every line. After a technician's confirmation, the homeowner's replaced statement read the technician's number under "Provided by you". The answer carries no value for an identifier fact, and the item carries only its current numbers. `factValueText` (`apps/homeowner/src/lib/property-dashboard/fact-detail.ts`) now answers the existing words "Not stated" for a replaced one; unit test in `fact-detail.test.ts`. FIX-HO-003 D4's rule stands for current facts.
- **Open (O-5).** The homeowner cannot read what the replaced number was: the contract returns `null` for the value of an identifier fact. Showing it, or wording this case better than "Not stated", needs a contract change and customer wording; neither is decided here.
- **Test faults, fixed.** The visit was sent with the wrong field names (this stopped every earlier run in the set-up); the equipment page says "Confirmed" and gives the source in the detail; the history screen reads the home first and stops at its 404; staff routes ask for the second factor before the permission (ADR-0014).

### 11.4 Hand-breaks (once each, then restored)

| Break | Rule changed | Result |
| --- | --- | --- |
| B1 | A replaced identifier fact shows the item's current number (the product fault itself, before its fix) | unit test red; test 2 red: the technician's number under "Provided by you" |
| B2 | A second technician's different value supersedes the confirmed one (`technician-confirmation.ts`) | test 4 red: `home.equipment-fact.confirm` instead of `needs-person` |
| B3 | A technician's value over the homeowner's word is dropped (the same file) | test 2 red: the homeowner's old serial number is still current |

### 11.5 Evidence (2026-12-25)

- The spec alone: 6 of 6 passed in each of five consecutive runs (24 to 42 seconds with the servers' start, on a busy machine).
- The whole CI browser part that holds it (part 2, `chromium` and `pwa`, shard 2 of 2): 271 of 271 passed in 4.0 minutes. The journey is about 20 seconds of that.

### 11.6 What is left (Part 2b, Staging)

Section 9 as written: a completed job on Staging (FIX-VS-005 Part 2b), Staging identities (a homeowner, a technician, a platform administrator with the second factor), the policy versions, an approved and reversible way to make one projection fail there, H-1 answered or the outcome leg dropped, the real worker over Redis, the evidence and the completion record. Until then the requirement is not DONE.

## 12. Repository proof completed (2026-12-25)

**Scope:** what can be proven of the acceptance criteria without Staging, read again against the code. Tests and documents only: no product file changes. Status stays `IN PROGRESS`.

### 12.1 What was missing in Part 1, and is now in the suite

The suite is `apps/api/src/vs-008-twin-learning.integration.test.ts`, now 7 tests. Tests 2 and 3 are extended, 5 and 6 are new, and the evidence test is number 7 (it was 5 in the sections above).

| Gap found | Now |
| --- | --- |
| Duplicate delivery ran through the whole chain for three of the six consumers | Test 2: all six, for every event of job A (nine deliveries), as a new job and with the processed markers lost |
| No duplicate **after** a correction | Test 3: the first finding, part and outcome of job B are delivered again after their corrections, with the markers lost; nothing goes back to the earlier value |
| Only the history consumer had been made to fail to the end | Test 5: the equipment facts. No fault is planted: a corrected part's first part arrives after the retries (O-1). The work order and the visit stand, eight attempts are recorded for a person, a redelivery asked too early is `FAILED` and leaves the record open, and after the first part arrives the redelivery is `DELIVERED`, audited with the person and the reason, and the record resolved. The technician, not that person, is the fact's actor |
| Provenance was asserted for job A only, in part by type and not by value | Test 6: every record the four jobs wrote (22 records, 7 equipment facts) carries the actor of its event, the observed time its own domain recorded, its source and its recorder; the homeowner's read gives each a status. A new `home` table that can hold a job's record fails the test until it is covered |

### 12.2 Hand-breaks (once each, then restored)

| Break | Rule changed | Tests red |
| --- | --- | --- |
| B8 | A projected finding's observed time is the recording instant (`service-history-projection.ts`) | 2, 3 and 6 (`expected ... to deeply equal`: the observed time) |
| B9 | A repeated record is reported as newly inserted (the same file) | 2 and 3 (`expected 'applied' to be 'skipped'`) |
| B10 | A failed redelivery resolves the failure record (`apps/worker/src/redelivery.ts`) | 5 (`expected 'resolved' to be 'open'`), and 6 because job D never finished. A first attempt at this break sat on a path a consumer failure does not take and turned nothing red; it was moved to the path that is used |

### 12.3 Acceptance criteria, read again

| Criterion | State | Evidence |
| --- | --- | --- |
| Full chain in CI, duplicate and out-of-order delivery | proven | tests 1, 2, 3 |
| Source, actor, observed time and status on every fact | proven | test 6 (and 1) |
| Staging run | waits for Staging (11.6) | |
| Forced failure and recorded manual resolution | proven in CI (tests 4, 5) and in the browser (11.2 test 5); section 4 also asks for it on Staging, so the box stays open | |
| Completion record | waits for the Staging run; the W7-C9 items are listed in section 7 | |

An outcome has no `source_type` (review m-4): its source is its event and its staff actor. No route records one yet (H-1), so in CI it comes from the in-process command.

### 12.4 Evidence

Private PostgreSQL 16 and Redis 7: 7 of 7 passed in about 85 seconds (52 before), 150 recorded steps.

## 13. Rehearsal: can a table lock make one projection fail? (2026-12-29, local database only)

**Question.** Section 9 item 3 needs an audited, reversible way to make one projection fail on Staging. The CI fixture (a trigger, D-7) is not a Staging tool. The idea: while a job completes, one database session holds a lock on `home.service_history_entries` that blocks writes and allows reads (`LOCK TABLE ... IN SHARE MODE`).

**Answer: it works on a local database. It is not approved, and it was not tried on Staging.**

How it was rehearsed: test 4 of `apps/api/src/vs-008-twin-learning.integration.test.ts`, with the lock in place of the trigger, the real built worker, private PostgreSQL 16 and Redis 7, and the event consumer values of `deploy/railway/staging.json` (8 attempts, 1 second doubling to 60, 30 seconds for each attempt). One run, passed. The changed test was not kept in the repository.

| Time from the lock | What happened |
| --- | --- |
| before | a control job of the same home was completed and learned |
| 0 s | the lock is held by a separate `psql` session, in an open transaction |
| 0.6 s | the technician completes the job; the work order is `COMPLETED` |
| to 364 s | `home-intelligence.work-completed` fails eight times: seven times `HOME_WRITE_REJECTED` (the lock wait ran out), the last time `EVENT_CONSUMER_TIMEOUT` |
| 364 s | one open failure record, 8 attempts, visible to the platform administrator only |
| while locked | the work order did not change; the other consumers of the same event finished; the homeowner could still read the service history, without the new entry |
| 364.5 s | the lock is released |
| 386 s | the administrator's redelivery is `DELIVERED`, the failure record is resolved, the entry appears for the homeowner |

**What to know before anyone uses it on Staging:**

- **It needs more than read access.** PostgreSQL refused this lock to a role that may only read the table, and gave it to a role that may write to it (tried on a separate table). The run sheets give the lead engineer read access only, so this would be extra access to grant.
- **It blocks every home, not one.** No service history entry of any home is written for about six and a half minutes. Another job completed in that time fails too and needs its own redelivery. So no other run may be going on.
- **No deploy during it.** A migration that changes this table would wait for the lock.
- **It ends by itself.** Closing the session releases the lock, and no row or table definition is changed. If the session drops early, the next attempt succeeds and there is no failure to show: start again with another job.
- **The database keeps no audit row of the lock.** The run record would have to name who took it, when, and when it was released.

**Open owner approvals:** the lock method itself, and the write access it needs for the session. Until both are given, the Staging half of the forced failure stays open. The alternative is that the owner accepts tests 4 and 5 as the proof of this leg, as was decided for one leg of FIX-VS-005 (G-VS-005-2b-1).
