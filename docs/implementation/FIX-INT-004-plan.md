# FIX-INT-004 - Implementation Record (Intelligence Platform: canonical events and consumers)

**Requirement:** `docs/requirements/wave-9/FIX-INT-004.md` (READY). Wave 9, sequence 08 of 16, P0, owner `intelligence`.
**Review tier:** **HIGH** (consented AI evaluation data of people, an ADR-0017 erasure participant, new system actors).
**Binding:** founder round 27 (OD-W9-14 A with its two fail-closed placeholders; OD-W9-11 A; OD-W9-13 A; OD-W9-16 A; OD-W9-21 A; OD-W9-24 A); OD-W9-15 undecided (every count withheld); FIX-INT-001 D-1 to D-24 and its review hand-offs (a) to (d); FIX-INT-003 D-1 to D-12 and its hand-off; FIX-INT-002 D-1 to D-14 and section 7; the FIX-ENG-004 and FIX-GROW-004 house pattern (strict payloads, the outbox in the state change's transaction, `consumeOnce`, registered actors, `deferred.test.ts`, the ADR-0017 participant that follows the account's intent); ADR-0010, ADR-0011, ADR-0012 (R4, R7), ADR-0016, ADR-0017; FD-14 statements 1 to 3 and 8.

## 1. Check before building (facts read on `origin/main` at `fcc2a3e8`)

| Source | Finding |
| --- | --- |
| Registry | The seven Intelligence events are `pending`. The eight event types the metric list counts (FIX-INT-002 D-3) are `registered`, INTERNAL except `SERVICE_REQUESTED` (CONFIDENTIAL). The evaluation loop's events are registered: `DIAGNOSTIC_CASE_CREATED`, `AI_ANALYSIS_COMPLETED`, `HUMAN_REVIEW_COMPLETED`, `SERVICE_REQUESTED`, `WORK_ORDER_CREATED`, `TECHNICIAN_FINDING_RECORDED`, `SERVICE_OUTCOME_RECORDED`. Commerce events are now registered, but no metric of the OD-W9-13 A list counts one |
| `DIAGNOSTIC_RESULT_READY` v1 | No model, prompt or rule version, and no person. Its `source_type` may be `HUMAN_REVIEWED`: it is the published result, not always the AI's own answer |
| `AI_ANALYSIS_COMPLETED` v1 | Carries `analysis_id`, `outcome` (five closed values) and the `model_version_id`, `prompt_version_id`, `rule_version_id` record ids. No finding, hypothesis or confidence (the catalog forbids them) |
| Person and chain | Only `DIAGNOSTIC_CASE_CREATED` names the case's person (`created_by_user_id`). The technician finding and the outcome name a work order only; `WORK_ORDER_CREATED` names its service request and `SERVICE_REQUESTED` its diagnostic case |
| `TECHNICIAN_FINDING_RECORDED` v1 | No finding code (the catalog forbids finding content): only that a technician-confirmed finding exists |
| Consent | `getEffectiveConsent` (Customer & Identity public facade) answers the account-scope status of each consent type; `ai_training_evaluation` is one. `CONSENT_WITHDRAWN` carries `user_id`, `consent_type`, `scope` |
| Source of a rebuild | Published outbox rows are kept 30 days (FD-14 statement 8). `@fixora/platform-outbox` has no paged read of published events by type |
| FIX-INT-002 | `RebuildProjection` (staff) moves to `REBUILDING` and deletes the projection's facts and values. `RecordModelEvaluation` reads consent live and refuses without a reader; no reader and no outbox are composed |
| Retention | Nine deferred `intelligence` classes; `intelligence-aggregate-operation` waits for "the first consumer that writes a domain operation key" |
| Erasure | `erasure-coverage.contract.test.ts` lists `intelligence` as `exempt` until this row; the runbook forbids activating erasure before it |
| Claude prompt | None for Wave 9 |

Nothing stops the work. **No ADR:** no technology, deployable, queue or vendor; the erasure participant follows ADR-0017 as FIX-ENG-004 D-12 and FIX-GROW-004 D-7 do; the port graph stays acyclic (Intelligence reads Customer & Identity's consent facade; nothing calls Intelligence).

## 2. Scope

| Built | Not built (reason pinned by `domains/intelligence/src/contracts/deferred.test.ts`) |
| --- | --- |
| **Events published (2, v1):** `MODEL_EVALUATION_RECORDED`, `PROJECTION_REBUILT` | `EXPERIMENT_STARTED`, `EXPERIMENT_ASSIGNED`, `EXPERIMENT_COMPLETED` (OD-W9-11 A: no experiment can run); `DEMAND_FORECAST_GENERATED`, `SUPPLY_FORECAST_GENERATED` (OD-W9-16 A). Each stays `pending` |
| **Consumers (20):** eight projection consumers (`ProjectCanonicalEvents`); seven evaluation consumers (`EvaluateModels`); `CONSENT_WITHDRAWN`; the four ADR-0017 consumers | Growth, Commerce, Engagement, Supply, Home, Trust & Risk, Operations and Ecosystem events: no metric of the OD-W9-13 A list counts them (G-INT-004-4) |
| **Jobs (2 scheduled + 1 pass):** `ComputeMetrics`, `RebuildAnalyticsProjection`; the erasure hard-delete pass (exposed, not scheduled) | `AssignExperiment` (OD-W9-11 A); `GenerateForecasts` (OD-W9-16 A) |
| The consent reader and the outbox composed in `fixora-worker`; the erasure participant; one platform read of published events for the rebuild | Per-region values (G-INT-004-3); a durable event source beyond 30 days (G-INT-004-1); activating `intelligence-aggregate-operation` (D-13) |

## 3. Consumed events (the amendment to specification section 10; outline G-17)

Chosen from `registered` events only. "Kept" is everything Intelligence stores from the event.

| Event | PII | Used for | Minimal fields kept |
| --- | --- | --- | --- |
| `SAFETY_ESCALATED`, `HUMAN_REVIEW_REQUESTED`, `MANUAL_DISPATCH_REQUIRED`, `JOB_ACCEPTED`, `JOB_OFFERED`, `DIAGNOSTIC_RESULT_READY` | INTERNAL | A fact for the metric list | event id, event constant, `occurred_at`, the envelope's `market_id`. Nothing of the payload |
| `AI_ANALYSIS_COMPLETED` | INTERNAL | A fact; the prediction stage of a consented case | The fact as above. For a consented case: outcome, the three version ids, event id, instant |
| `SERVICE_REQUESTED` | CONFIDENTIAL | A fact; the chain link of a consented case | The fact as above (not the requester, not the region). For a consented case: service request id, case id |
| `DIAGNOSTIC_CASE_CREATED` | INTERNAL | The case link of a consenting person | Only when the consent is granted: case id, `created_by_user_id`, event id |
| `HUMAN_REVIEW_COMPLETED` | INTERNAL | The human-review stage | outcome, event id, instant (never the reviewer) |
| `WORK_ORDER_CREATED` | INTERNAL | The chain link of a consented case | work order id, event id (never the technician) |
| `TECHNICIAN_FINDING_RECORDED` | INTERNAL | The technician stage | `source_type`, event id, instant |
| `SERVICE_OUTCOME_RECORDED` | INTERNAL | The final-outcome stage | `outcome_code`, event id, instant |
| `CONSENT_WITHDRAWN` | CONFIDENTIAL | Deletes the person's evaluation records (consent type `ai_training_evaluation` only) | Nothing |
| `USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED`, `TRUST_RISK_DELETION_VETOED` | INTERNAL | The ADR-0017 participant | The tombstone: user id, account intent id, phase, instants |

## 4. Events published (version 1, strict)

Producer `intelligence`, `market_id` `null`, every field required, `additionalProperties: false`, retention class `delivered-outbox-event`. Never a person, a diagnostic case id (FIX-INT-002 review M-1), a source event id, a code of a stage, media or text.

| Event | Written in the transaction of | Payload | PII |
| --- | --- | --- | --- |
| `MODEL_EVALUATION_RECORDED` | `RecordModelEvaluation`, once per stage written | `model_evaluation_id`, `stage` (the four stages), `model_version_id`, `prompt_version_id`, `rule_version_id` (the prediction's, nullable), `recorded_at` | CONFIDENTIAL (the record's existence is consent evidence of a person, by an Intelligence id) |
| `PROJECTION_REBUILT` | The `REBUILDING -> CURRENT` move | `event_projection_id`, `projection_key`, `rebuilt_at` | INTERNAL |

A first build (`PENDING -> CURRENT`) publishes nothing: section 9 names no event for it.

## 5. Decisions

Each stays inside the delegated boundary; the lead may overturn any.

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | One projection | `OPERATIONAL_EVENT_COUNTS`: one fact per consumed event of the metric list (fact type = the event constant). Created idempotently by the first consumer or job that needs it | One projection per metric (the same event would be stored once per metric that counts it) |
| D-2 | `ProjectCanonicalEvents` | Eight consumers under the platform consumer runner, one per event type (`intelligence.project-<event>`). Each locks the projection `FOR SHARE` (FIX-INT-002 hand-off), passes `derivedFact` and records the fact, idempotent per projection, fact type and source event. A consumer never moves the watermark | One scheduled job polling the outbox (a second delivery path beside the runner) |
| D-3 | The watermark | Moved only by the two jobs, under the projection's version: the rebuild job in source order while it replays (FIX-INT-003 hand-off: never ahead of a gap), `ComputeMetrics` to the newest fact while `CURRENT` | The consumers moving it (events arrive in any order; a compare-and-set per event makes every concurrent delivery a conflict) |
| D-4 | `ComputeMetrics` | Scheduled. For the `CURRENT` projection, under a lock that excludes the consumers: for each stored definition version of the metric list, each closed UTC day and each market (the envelope's `market_id`, or none), count the facts of the version's numerator and denominator events and record the value with every counted event as a source (`metricValueFor`). A period is closed once it ended more than the settle margin ago (an engineering setting, default 6 hours). A ratio whose denominator counted nothing has no value (the schema refuses a zero denominator). Values are per market only (G-INT-004-3) | Open periods (a value is written once and never overwritten: FIX-INT-001 section 6 item 2) |
| D-5 | Staleness | `ComputeMetrics` marks the projection `STALE` (`markStale`, audited) when a fact exists in a computed period that the period's value did not count: an event that arrived after the value was written. Exact and clock-free (it compares the value's sources with the facts). An erasure deletes a fact and its value source together, so it never reads as stale. A stale projection is not served (FIX-INT-002 D-7) until staff run `RebuildProjection` | Recomputing in place (a stored value is immutable); comparing instants (a transaction's start time can precede a value it missed) |
| D-6 | `RebuildAnalyticsProjection` and its source (built with one deviation, section 11: recorded rows, not only published ones) | Scheduled. For a `PENDING` or `REBUILDING` projection: replay the published events of the eight types from a `CanonicalEventSource` port in source order (`occurred_at`, event id), a page per transaction, recording each fact and moving the watermark to the page's last event; when the watermark is the source head read in the same transaction and every closed period has its values, `completeBuild` or `completeRebuild`, audited, with `PROJECTION_REBUILT` for a rebuild. The port is composed in `fixora-worker` over a new `@fixora/platform-outbox` read (`readPublishedEventsOfTypes`, `readNewestPublishedEventOfTypes`). The requirement's "shadow, swap when complete" is the `REBUILDING` state of FIX-INT-003: not served until complete. **A rebuild re-derives only what the outbox still holds (30 days): older facts and values are lost by a rebuild** (G-INT-004-1, FIX-INT-001 review m-6) | A second table set as a shadow (FIX-INT-003 already decided the machine); keeping the facts across a rebuild (a wrongly derived fact would never be corrected; FIX-INT-002 D-5 clears them) |
| D-7 | The prediction is `AI_ANALYSIS_COMPLETED` (the evaluation id as built: section 11) | The requirement asks to choose between a Diagnosis read and a new event version for the model, prompt and rule versions. Neither: the registered `AI_ANALYSIS_COMPLETED` already carries them, and it is the AI's own answer. `DIAGNOSTIC_RESULT_READY` may be the human-reviewed result, and using it as the prediction would merge two stages (invariant 5). The evaluation id is derived from the analysis id, so a review naming the analysis finds it without a stored index. Classification and confidence stay `null` (no event carries them) | A Diagnosis port (a new synchronous dependency, against section 11); a v2 of `DIAGNOSTIC_RESULT_READY` (another domain's contract, for data an existing event has) |
| D-8 | Who is evaluated | The case's person is `created_by_user_id` of `DIAGNOSTIC_CASE_CREATED`. That consumer reads the consent live and writes a link (case, person) **only when it is granted**; every later consumer finds the case through its link, and `RecordModelEvaluation` reads the consent live again before every write (OD-W9-14: judged at evaluation time). So a case counts only if the consent was granted when the case was created **and** at each write: stricter than either reading of OD-W9-14 (ii), and nothing about a person who did not consent is stored (G-INT-004-2) | A link for every case (stores person-to-case links of people who did not consent) |
| D-9 | The chain to the work order | `SERVICE_REQUESTED` links its service request and `WORK_ORDER_CREATED` its work order to the case, each only when the parent link exists and the consent is still granted. The technician finding and the outcome attach to the case's newest prediction not later than them. A correction (`supersedes_*` set) is skipped: a stage is written once | A staging table of every event (person-adjacent rows for people who did not consent) |
| D-10 | Stage codes (FIX-INT-001 review b) | The prediction and review outcomes are mapped from Diagnosis & AI's five closed outcomes; the technician stage is `TECHNICIAN_CONFIRMED` (the only value the contract has); the final outcome is the event's `outcome_code` (Service Execution's governed list; the registered schema is the closed shape). Anything else is a contract fault (`TypeError`), never stored. The technician's finding content is in no event, so the record cannot say whether the technician agreed with the AI (G-INT-004-5) | Free codes |
| D-11 | Ordering and duplicates | The platform marker (`consumeOnce`) plus idempotency by key: a fact per source event, a link per reference, an evaluation per prediction event, a stage once. Out of order: an event whose predecessor (link or prediction) is absent is **skipped and writes nothing** (the predecessor may never come: the person did not consent). A stage that arrives before its prediction is therefore lost, never misattributed. A consent read that fails (a throw, another answer) is rethrown, so the runner retries and nothing is written meanwhile | Retrying an event whose predecessor is absent (it cannot be told from a case that is not allowed, and would fail every such event) |
| D-12 | Withdrawal (OD-W9-14 placeholder) and the race (FIX-INT-001 review c) | `intelligence.consent-withdrawn`, for consent type `ai_training_evaluation` on any scope: deletes the person's evaluations and links, and the facts and value sources of the canonical events those rows named (FIX-INT-001 review a); metric values stay as de-identified counts. Audited with counts, never the person. Every evaluation writer and this consumer first take a transaction lock on the person (`pg_advisory_xact_lock`, the Operations and Customer & Identity precedent) and the writer reads the consent after it, so a write cannot land after the deletion | A withdrawal tombstone (a second person-linked row; the lock and the live read already close the race) |
| D-13 | Erasure (ADR-0017; OD-W9-21 A placeholder) | As FIX-GROW-004 D-7: `intelligence.erasure_intents` follows the **account's** intent. `USER_DELETION_DUE` opens it, `ACCOUNT_ERASURE_REQUESTED` links it, Trust & Risk's clearance or veto for `source_domain = customer-identity` is stored, and `runErasureHardDeletePass` (exposed, **not scheduled**: the runbook gate) deletes, for a tombstone cleared and past its window, what the withdrawal deletes plus the person's experiment assignments. From the moment a tombstone exists no link or evaluation is written for the person. A hold therefore always wins over an erasure; the withdrawal deletion is immediate because the founder decided it so (OD-W9-14). Facts of events that name the person only in their producer's payload are not findable by person here; they stop being linkable when their outbox row expires (30 days) and the account's internal id is anonymous after Customer & Identity's erasure (FD-14 statement 3) (G-INT-004-6) | Deleting on `USER_DELETION_DUE` (check-then-act, ADR-0017); an index of person per fact (stores a person against every counted event to make erasure possible) |
| D-14 | Operation keys and retention | No command of this requirement writes a key in `intelligence.aggregate_operations`: every write is idempotent by its own key (D-11). `intelligence-aggregate-operation` stays deferred, its blocker now "the first command that writes a key". Two new deferred classes: `intelligence-evaluation-link` (CONFIDENTIAL) and `intelligence-erasure-intent` (CONFIDENTIAL). The reasons of the classes whose FIX-INT-004 path was "not built yet" are updated | Writing keys only so the class has rows to expire |
| D-15 | Composition | `createIntelligenceWorker` in the domain's `./application` entry: required `outbox`, `evaluationConsent`, `eventSource`. `apps/worker/src/intelligence-composition.ts` builds the consent reader over `createCustomerIdentityFacade` on the decision pool and the event source over the platform read. `composeIntelligenceApplication` (the API) is unchanged in behaviour: it composes neither, so `RecordModelEvaluation` still refuses there | An optional outbox in the worker (a composition could drop events) |
| D-16 | System actors (ADR-0012 R4, R7) | One registry version, fifteen entries. Consumers: `intelligence.evaluation-case-created`, `intelligence.evaluation-prediction`, `intelligence.evaluation-human-review`, `intelligence.evaluation-service-requested`, `intelligence.evaluation-work-order-created`, `intelligence.evaluation-technician-finding`, `intelligence.evaluation-service-outcome`, `intelligence.consent-withdrawn`, `intelligence.deletion-due`, `intelligence.erasure-requested`, `intelligence.deletion-cleared`, `intelligence.deletion-vetoed`. Jobs: `intelligence.compute-metrics`, `intelligence.rebuild-analytics-projection`, `intelligence.erasure-hard-delete`. The eight projection consumers need none: they write no audit row and no event | One shared actor (audit could not tell a job from a consumer) |
| D-17 | Jobs runtime (section 16; OD-W9-24 A) | Section 6 | - |
| D-18 | Specification and manifest | A dated amendment of `12-intelligence.md` (sections 9, 10, 16, 17), written as clarifications so no new command is parsed; the manifest's `consumes` lists section 3 | - |

None of D-1 to D-18 is a Constitution section 31 trigger.

## 6. Jobs runtime (section 16)

| Job | Idempotency | Retry, timeout, backoff | Terminal failure | Ops fallback (OD-W9-24 A) |
| --- | --- | --- | --- | --- |
| `ProjectCanonicalEvents` (8 consumers) | marker; one fact per source event | the consumer runner's attempts, back-off and job bound | recorded in `platform.job_failures` per consumer; nothing written | the failure record and the operator's redelivery; the late fact then marks the projection stale (D-5) |
| `EvaluateModels` (7 consumers) | marker; link per reference, evaluation per prediction event, stage once | as above; an unverified consent is retried | as above | as above; a lost stage is never misattributed |
| `ComputeMetrics` | one value per version, period and market | next run (interval 5 min, bound 45 s) | a contract fault ends the run `partial` with its code | the scheduler's run record; a stale projection waits for staff |
| `RebuildAnalyticsProjection` | facts idempotent; the watermark by compare-and-set; completion only at the head | next run resumes from the watermark | a source that refuses ends the run `partial`; the projection stays not served | the run record; the projection's state on the Management screen |
| Erasure pass (exposed, not scheduled) | tombstone phase under a row lock, re-read before acting | one tombstone per transaction | rolled back and retained | the pass summary (runbook) |

A consumer or job runs in a transaction of its own, after the producer's commit, on `intelligence` tables only: no producer transaction can wait on or fail with it (section 17).

## 7. Data changes

One expand-only migration (`_intelligence-evaluation-links-and-erasure.sql`, the next free number at merge): `intelligence.evaluation_links` (kind, reference id, case id, person, source event, consent-read instant; unique per kind and reference; append only, row DELETE admitted, TRUNCATE refused) and `intelligence.erasure_intents` (the FIX-GROW-004 table and guards). No existing table or guard changes.

## 8. Test matrix

All paths under `domains/intelligence/src/` unless named.

| Criterion | Test |
| --- | --- |
| A rebuild from the same events yields the same projection and metric values | `application/commands/jobs.integration.test.ts` (build, compute, rebuild through the staff command and the job, facts and values compared; completion only at the head; a late fact marks stale) |
| Each consumer tested for duplicate and out-of-order delivery | `application/commands/jobs.integration.test.ts` (the projection consumers), `evaluation-consumers.integration.test.ts`, `erasure.integration.test.ts` |
| An evaluation keeps the four stages separable and is created only for allowed cases, including a withdrawn consent | `evaluation-consumers.integration.test.ts` (four stages from four events; no consent, no link; a consent withdrawn between stages; the withdrawal deletes records, links, facts and sources; the lock) |
| A failing consumer or job does not affect any producer's transaction | `jobs.integration.test.ts` (a refusing, malformed or disordered source rolls back only the step's own transaction) and `infrastructure/repositories/boundary.test.ts` (no source names another schema, so no consumer or job can take a producer's row or lock); each delivery runs after the producer's commit under the platform runner |
| Erasure removes person-linked rows | `erasure.integration.test.ts` (the full run, a veto, a window not passed, the re-sweep, out of order) |
| Events registered and written with their state change | `application/commands/intelligence-events.test.ts`, the consumer and job suites; `events:validate` |
| Not built, with reasons | `contracts/deferred.test.ts` |
| Platform read | `platform/outbox` unit and integration tests |
| Composition | `apps/worker/src/intelligence-composition.test.ts`, `intelligence-worker.integration.test.ts` (the real consent ledger, outbox and source) and the worker bootstrap suite (the consumers, the jobs, the pass not scheduled) |

Each key rule is broken by hand once (section 11).

## 9. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | `MODEL_EVALUATION_RECORDED` and the audited `GetModelEvaluation` are the evaluation evidence | FIX-MGMT-007 |
| H-2 | Schedule `runErasureHardDeletePass` with the other passes at the runbook step | The owner's activation of account erasure |
| H-3 | The authorization, PII and rebuild batteries | FIX-INT-005 |

## 10. Open decisions and lead items

Registered in `docs/execution/wave-9/founder-decisions-needed.md`.

| Id | What | Fails closed meanwhile | Recommended default |
| --- | --- | --- | --- |
| OD-W9-14 (i), (ii) | De-identified retention needs counsel; consent time not asked | A withdrawal deletes; consent read at every write | Unchanged |
| OD-W9-15, OD-INT-002-02 | Minimum group size | Every count withheld | Unchanged |
| **G-INT-004-1 (new)** | A rebuild re-derives only the 30 days the outbox holds | Staff rebuild is audited with a reason; older history is lost by it | A durable event source with OD-W9-12 |
| **G-INT-004-2 (new)** | A case counts only if consent was granted at case creation and at each write | Fewer evaluations, never one without consent | Keep; relaxing needs a Diagnosis read of the case's person |
| **G-INT-004-3 (new)** | Values are per market only: one of the eight events names a service region | `GetGeoDensity` lists nothing | Decide which events must carry a region |
| **G-INT-004-4 (new)** | No campaign, payment or notification metric in the OD-W9-13 A list | Those events are not consumed | The owner or lead extends the list (a new definition version) |
| **G-INT-004-5 (new)** | No event carries the technician's finding content | The technician stage records only that a finding exists | A coded agreement field, decided with Service Execution |
| **G-INT-004-6 (new)** | Facts are not findable by person | They unlink when the outbox row expires (30 days) | Keep |

## 11. Break-by-hand, validation and review

### Deviations from the plan as written

| Where | Planned | Built | Why |
| --- | --- | --- | --- |
| D-6 | The rebuild replays **published** outbox rows | It replays every **recorded** (committed) row of the eight types, published or not (`readRecordedEventsOfTypes`, `readNewestRecordedEventOfTypes` in `@fixora/platform-outbox`) | A row is committed before the dispatcher marks it published. Reading only published rows lets a rebuild complete "at the head" while a committed event is still unpublished; the consumer then delivers it into a period already computed and the fresh projection is marked stale at once. A recorded row is the source of truth of the fact. |
| D-6 | - | No outbox index serves the replay order (`occurred_at`, id, by type); the read is bounded by its page size | Adding an index to `platform.outbox_events` for one reader is a platform change of its own; volumes are small while the product is in alpha. Registered with G-INT-004-1 |
| D-11 | An evaluation per prediction event | Also: a second event naming an analysis that already has an `ANALYSIS` link is skipped before the write | An analysis is evaluated once; found by the duplicate suite |
| D-7 | The evaluation id is derived from the analysis id | The evaluation id is random; an `ANALYSIS` link (analysis id, the prediction event) lets a review naming the analysis find its evaluation | Review M-2: a derived id let anyone holding `AI_ANALYSIS_COMPLETED` join `MODEL_EVALUATION_RECORDED` and the logs back to the case |
| D-9 | A chain link whenever the parent link exists | A service request made by someone other than the case's person is not linked | Review m-11: only the case's person consented |
| D-12 | The person's lock alone | `deletePersonRecords` also takes the projection's lock, shared | Review M-1 (a): a value source a job had written and not committed would survive the delete |
| Section 8 | A separate `projection-consumers.integration.test.ts` and `application.contract.test.ts` | The projection consumers are proved in `jobs.integration.test.ts` (the projection is one row, so the consumers and the jobs are one story); the composition is proved in the worker suites | One fixture, no duplicated setup |

### Break-by-hand (each change made, the named suite run, the change reverted)

| Rule broken | Change | Caught by |
| --- | --- | --- |
| No link without consent (D-8) | `recordLink` skips `requireEvaluationConsent` | `evaluation-consumers.integration.test.ts` (4 tests) |
| Completion only at the head (invariant 6) | The `atHead` check removed | `jobs.integration.test.ts` (2 tests) |
| A late event marks stale (D-5) | The stale branch never taken | `jobs.integration.test.ts` |
| A withdrawal deletes the facts (D-12) | `deletePersonRecords` keeps the facts | `evaluation-consumers.integration.test.ts` |
| A veto wins (ADR-0017) | A clearance accepted over a veto | `erasure.integration.test.ts` (2 tests) |
| No write after a tombstone (D-13) | The tombstone check removed | `erasure.integration.test.ts` |
| No person in a payload (section 4) | The person added to `MODEL_EVALUATION_RECORDED` | `intelligence-events.test.ts` (2 tests) |
| A rebuild is announced (section 4) | The outbox append removed | `jobs.integration.test.ts` |

| The person's lock (D-12) | `deletePersonRecords` does not take it | `evaluation-consumers.integration.test.ts` (the lock test) |

Honest limit: the pass's re-read of a tombstone under its row lock (a veto landing between the list and the delete) is not driven by a test; the veto-before-the-pass case is.

### Independent review (HIGH tier, 2026-12-02)

Verdict: approve with fixes; no blocker, 3 major, 10 minor. Applied: M-1 (a) the projection lock in the person delete; M-2 the random evaluation id and the `ANALYSIS` link; M-3 the lock test; m-4 a review dated before its prediction is skipped; m-5 a period is 24 hours in SQL as in code; m-6 a real value source in the withdrawal test; m-7 the log test covers every id of every loop; m-9 the re-sweep is audited and its failures counted apart; m-11 the other-requester skip; m-12 each predecessor-absent skip is logged by consumer and reason; m-13 the two column comments. Registered, not built: M-1 (b), (c) and m-10 under G-INT-004-6; m-8 as G-INT-004-7.

Ops fallback for a lost stage (m-12): the log line `intelligence evaluation event skipped` (consumer, reason; no id) counts them; a stage skipped because its predecessor was still retrying is not recovered by redelivery of the predecessor, only by the operator's redelivery of the skipped event after it.

### Validation

Recorded in the pull request.
