# FIX-INT-005 - Implementation Record (Intelligence Platform: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-9/FIX-INT-005.md` (READY; completed by this pull request). Wave 9, sequence 11 of 16, P0, owner `intelligence`. Review tier **HIGH** (privacy of derived data, authorization, consent).
**Branch:** `claude/project-thread-34vzjk-int005`, stacked on FIX-INT-004 (pull request #643); it merges after #643.
**A proving requirement** (the FIX-ENG-005, FIX-FUL-005, FIX-SVC-005 and FIX-GROW-005 shape): the deliverable is test evidence. One production change, for the one question the review raised (section 6): `RebuildProjection` becomes a staff power action. No migration or event change.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W9-14 A (a withdrawal deletes; the consent is read live), OD-W9-15 (no minimum group size named: every count withheld), OD-W9-24 A (failure fallback before Operations; for a job, as built: the run's result and one warning, section 5), OD-W9-06 shape (only `platform_admin` holds an analytics key), FIX-INT-002 D-1 to D-13, FIX-INT-004 D-1 to D-18, hand-off H-3 of the FIX-INT-004 plan, the FIX-ENG-005 house pattern.

## 1. Check before building (facts read on the branch)

| Source | Finding |
| --- | --- |
| Routes | `apps/api/src/routes/intelligence.ts` declares **6** staff routes under `/api/v1/manage/analytics`; keys `analytics.read` (3 reads), `analytics-evaluation.read`, `analytics-metric.define`, `analytics-projection.rebuild`, none resource-typed; one power action when read (`defineAnalyticsMetric`, OD-INT-002-01); two since this requirement (section 6) |
| Commands | `application.commands` exposes **3**: two staff (`userActor`): `defineMetric`, `rebuildProjection`; one system (`systemActor`): `recordModelEvaluation` |
| Consumers | **20** (FIX-INT-004): eight projection, seven of the evaluation loop, the consent withdrawal, four of account erasure |
| Jobs | 2 on the core scheduler (`intelligence-compute-metrics`, `intelligence-rebuild-analytics-projection`), each in a loop of its own (FIX-DATA-007); the erasure pass is exposed, not scheduled |
| Audit | 15 action literals in `src/` |
| Already proved | The static and live column scans (FIX-INT-001 D-14), the answer-shape walk of the published routes (`intelligence-contract.test.ts`), the small-group boundary at N-1 and N at domain and HTTP level (FIX-INT-002), the erasure protocol (FIX-INT-004). This requirement does not repeat them; section 5 names them where a criterion rests on them |

No ADR, no migration, no new route, event or data. One answer code added to one published operation (section 6).

## 2. Decisions (all lead-adopted)

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the tests live | HTTP matrix in `apps/api/src/intelligence-matrix.integration.test.ts` (real pipeline, real `Authorizer`, migrated seeds). Domain batteries over real PostgreSQL with a scripted consent read and canonical event source and the real outbox: `rebuild-battery`, `delivery-battery`, `authorization-audit`, `isolation` (`domains/intelligence/src/application/commands/`). The import rule in `boundary.test.ts` | One file |
| D-2 | Actor kinds over HTTP | 10: anonymous, homeowner, technician (partner role only), contractor administrator (partner role only), no role, operations agent, staff (`platform_admin`, two factors, young session, recent sign-in), staff one factor, staff session too old, staff not recent. "System" is not an HTTP caller; it is covered at command level (D-6) | Fewer kinds |
| D-3 | Two-way inventories | HTTP rows equal `intelligenceRoutes(...)` by operation id, permission, method, path prefix, power flag and the staff session rules; command rows equal the keys of `application.commands`; consumer rows equal the worker's twenty consumers; audit literals equal a source scan of `src/` | A count only |
| D-4 | Nothing written | A fingerprint: an md5 of the ordered rows of every `intelligence` base table (read from `information_schema`, so a new table joins it) and the audit row ids of the given actors, read through the platform reader (a domain names no `platform` table in SQL). The outbox is not in the fingerprint (the platform reader reads it by aggregate only), so where an announcement could be written twice the suites also count the announcements of the aggregate (`delivery-battery`, review M-4). The HTTP suite also counts the `intelligence.%` audit rows and the `fixora.intelligence.%` outbox rows | Counts of one table |
| D-5 | One refusal answer | Within a row every 403 (status, code, message, `content-type`, `cache-control`, `idempotency-replayed`) is one answer, and an unknown metric key, projection key or evaluation id answers it too: a refused caller cannot learn what exists | Status only |
| D-6 | Command-level matrix | Each staff command refuses a registered system actor, a system actor by key, a user with no id, a malformed id, an id under another field, an unknown type, a bare id, no actor and `null`, by the command's own check (asserted by its message, so a later layer's refusal does not count) and writes nothing. `recordModelEvaluation` refuses every non-system actor the same way; an unregistered system actor cannot announce (the outbox refuses its event) and the record rolls back; the registered consumer actor is then recorded | Staff only |
| D-7 | Rebuild equality (step 3) | Against an **oracle**: `expectedValues` computes the values of every listed metric from the canonical events alone, with other code than the jobs (per metric, closed UTC day and market). The stored facts must equal the source's events, each once; the stored values must equal the oracle; the projection must be `CURRENT` at the source head. "Drop and rebuild" additionally proves the drop (no fact and no value left, no row id surviving) and equality to the build before it. Sixty events: eight types, five closed days and one open day, two markets and no market | Comparing two runs of the same code only |
| D-8 | Rebuild racing new events | Events recorded while a rebuild runs: ahead of the watermark and delivered; ahead and only recorded at the source; behind the watermark and delivered; one at the same instant as a replayed one; five consumers started while a step of the job holds the projection lock (gated on the step's source read: none lands until it commits, all are counted at completion); one recorded between a step's page read and its head read (invariant 6); a run cut after every step; three runs at once; a source that refuses mid-way. Each ends with every event counted exactly once and one announcement per rebuild | The staff race only |
| D-9 | Duplicate delivery | All twenty consumers: the row's event is first shown to do its work (the fingerprint changes), then delivered again (`duplicate`), then handed to the handler with no marker (`skipped`), the fingerprint unchanged each time; three deliveries at once of a fresh event of the same kind give one `applied` and two `duplicate`; two handlers at once with no marker between them give one `applied`; each writes exactly what one delivery writes (the same row, audit and announcement counts, also held after the redelivery and the unmarked run) | Projection consumers only |
| D-10 | Consent (step 5) | For each of the seven consumers of the loop, at the moment of its own write: a consent no longer granted (`skipped`), one that cannot be read and an answer that is not `GRANTED` (both rejected for the runner's retry) write nothing; the person was asked. Granted again, the unverifiable cases do their work on the runner's retry; the `NOT_GRANTED` event was marked as handled and is not evaluated later (by design: no retroactive evaluation, G-INT-004-2). A withdrawal removes every id of the person and the case from every table, and the remaining and fresh events of the same case write nothing | One shared case |
| D-11 | Nothing personal kept (step 2) | Every payload of a whole loop and an erasure protocol carries an email address, a phone number, a street address, a note, a media object key and a name: none of the values or their keys is in any `intelligence` row, audit row of an Intelligence actor, announced event or log line. The needles sit in fields no consumer reads, so they prove no payload is kept whole; the ids prove the rest: the envelope's actor is the person, as in a real event, and the person's id is held by `model_evaluations`, `evaluation_links` and `erasure_intents` only, by no audit row, event or log line; the staff reviewer's id is kept nowhere. The scan's patterns and the pinned column list are shown to report columns added by hand (three by name, one by type, all five by the pinned list), inside a transaction that is rolled back | Reading the code |
| D-12 | Audit (step 6) | `DefineMetric` and `RebuildProjection`: one row each with the actor, the reason, the resource and both versions; the reason is in no `intelligence` table; refused attempts leave no row; a request that fails after the command keeps neither the row nor the definition (one transaction). The 15 action literals are pinned | Spot checks |
| D-13 | Failure isolation (step 4) | (a) While the rebuild job waits on a source that does not answer, its transaction and projection lock held: every relation lock of the waiting backend is on an `intelligence` relation or a catalog, none stronger than a row-level mode, and it holds no advisory lock; a stand-in service job on the same scheduler keeps its 200 ms interval (this shows the loops are independent, not a lock: the stand-in writes a table of its own); what waits is Intelligence's own consumer, which lands when the job lets go. Proved with the scripted source; the composed source reads the outbox table in the job's transaction, which adds an `ACCESS SHARE` lock there that no outbox write waits on. (b) A full table (PostgreSQL `disk_full`, raised by a trigger for the test): the consumer delivery fails unmarked, the job run ends `partial`, the service stand-in commits throughout; space back, both succeed. (c) A consumer failing on a malformed event writes nothing, leaves no lock, and the next event applies. A consumer is never in its producer's transaction (FIX-INT-004 D-2; `bootstrap.integration.test.ts`) | Asserting it by reading code |
| D-14 | Invariant 1 | `boundary.test.ts` scans every source and test file (imports, dynamic imports, `require` and mocked modules): no import of a `@fixora/domain-*` package (the `/application` command surface included), none by a relative path that leaves `src/`, and `package.json` declares no other domain. The workspace architecture suite holds the same rule across packages | The existing allow-list scan only (it let a relative escape through) |
| D-15 | Break by hand | Each key rule broken once in the source, the named suite run, the file restored (section 9) | |

## 3. HTTP matrix (6 routes x 10 kinds, real `Authorizer`)

Allowed: `staff` and `staffNotRecent` on the four reads; `staff` only on the two commands, `defineAnalyticsMetric` and `rebuildAnalyticsProjection` (power actions; the second since this requirement, G-INT-005-3). Denied: anonymous 401 `AUTH_REQUIRED`; staff one factor 401 `AUTH_MULTI_FACTOR_REQUIRED`; staff too old 401 `AUTH_SESSION_TOO_OLD`; staff not recent on a power action 401 `AUTH_RECENT_SIGN_IN_REQUIRED`; every other kind 403 `AUTH_FORBIDDEN` (the operations agent included). **10 allowed cells, 50 denied cells**; the suite fails if either count changes. An allowed cell is shown by its answer: 200 with the asked metric or the `REBUILDING` projection, or the handler's own refusal (409 up to date for a metric already at the catalogue's only version; 404 for an evaluation id that does not exist), which a refused caller never reaches.

## 4. Acceptance criteria mapped to tests

| Criterion | Proof |
| --- | --- |
| The authorization matrix is complete and every refused cell is tested | `intelligence-matrix.integration.test.ts` (inventory, 6 rows, cell counts); `authorization-audit.integration.test.ts` (command rows equal the command keys) |
| The PII scan passes and fails when a forbidden column or field is added by hand | `delivery-battery` (the needle run; the hand-added columns); the standing scans `forbidden-columns.test.ts`, `schema.integration.test.ts` and `intelligence-contract.test.ts` (its walk is shown to find a free-text field and a person); break B-10 |
| Rebuild equality and failure isolation are tested | `rebuild-battery.integration.test.ts`; `isolation.integration.test.ts` |
| Step 2, small-group suppression at the boundary of OD-W9-15 | FIX-INT-002: `suppression.test.ts`, `application.integration.test.ts` and `intelligence-routes.integration.test.ts` (as composed on `main` every count is withheld; with a suite-composed minimum a count at N is shown and one below is not). Not repeated |
| Step 5, consent | `delivery-battery` (D-10); FIX-INT-004 `evaluation-consumers.integration.test.ts` for the person's lock and the tombstone |
| Step 6, audit | `authorization-audit.integration.test.ts` |
| Invariant 1 | `boundary.test.ts` (D-14) |
| Duplicate-delivery battery; job failure and retry; a rebuild racing new events | `delivery-battery`; `rebuild-battery` (a refusing source, a cut run, three runs at once) and `isolation` (a full table) |

## 5. Open decisions

OD-W9-14 (A, placeholder proved: a withdrawal deletes), OD-W9-15 (undecided: every count withheld, proved by FIX-INT-002), OD-W9-24 (A; as built for a job: a failing step ends the run `partial` with its code in the scheduler's run result and one warning naming the job and the code, asserted in `rebuild-battery`; no audit row is written and no `OpsCase` is opened by Intelligence). Nothing invented: the settle margin, page size, minimum group size and every id are test fixtures.

## 6. Production changes

- **`RebuildProjection` is a staff power action** (`apps/api/src/routes/intelligence.ts`, `power: true`; review M-2, G-INT-005-3). A rebuild deletes every fact and value and re-derives only what the event source still holds (30 days, G-INT-004-1), so it now needs a sign-in within 15 minutes, as `DefineMetric` does. Adopted by the lead under the owner's standing rule and OD-W8-24 A (2026-12-02), reported to the owner, whose list it is. With it: `POWER_ACTIONS` and its pin, the route table test, the FIX-INT-002 routes suite (an old sign-in is now refused on the rebuild), the published contract (`AUTH_RECENT_SIGN_IN_REQUIRED` added to the operation's answers; `contracts:validate` passes, no generated client changes), the API contract specification and the domain specification amendment. No screen calls the route yet (FIX-MGMT-011).
- One comment: the header of `jobs.ts` said a job step is bounded by "the database statement timeout"; none is set (review M-1, G-INT-005-2).

## 7. Gaps registered (Wave 9 register)

- **G-INT-005-1** A canonical event recorded at the source behind the rebuild's watermark (its producer committed after the replay had passed its instant) is not replayed: the replay reads forward only. The rebuild completes at the head one fact short. The event's own delivery (every recorded event gets one from the outbox dispatcher) records the fact, and `ComputeMetrics` then marks the projection `STALE` if the day was already computed, so staff rebuild. Proved as built in `rebuild-battery`. The fact is missing for good only if that delivery fails for good; a stalled rebuild (G-INT-005-2) is one way to get there.
- **G-INT-005-2** Nothing bounds a rebuild step that waits on its source: the run bound is checked between steps and no statement timeout is set for a job. No service path waits on it (D-13), but Intelligence's own projection consumers do (under the consumer runner's lock timeout, so they fail and retry), and so do a consent withdrawal and the erasure pass (they lock the projection `SHARE`, FIX-INT-004 review M-1). Recommended: a statement timeout on job steps, set by the scheduler.
- **G-INT-005-3** `RebuildProjection` was not a staff power action. Adopted and built here (section 6); registered so the owner sees the list grown by one.

## 8. Findings

One (review M-2, section 6). Observations: a staff command given a registered system actor's id as a user id is also refused by the audit writer (`ACTOR_USER_REGISTERED`), a second layer behind the command's own check; the head check of a rebuild is held twice, by the job and by the domain operation `completeRebuild`; a seeded-role check holds the allowed kinds to the migrated seeds (only `platform_admin` holds an `analytics` key). Not covered as actor kinds: a revoked `platform_admin` and a suspended user (the pipeline's own suites, `authorization-matrix.integration.test.ts`).

## 9. Break-by-hand table

| # | Rule broken (source) | Suite | Result |
| --- | --- | --- | --- |
| B-1 | `rebuildAnalyticsProjection` authorised on `analytics.read` (`routes/intelligence.ts`) | `intelligence-matrix` | the inventory failed |
| B-2 | `defineAnalyticsMetric` no longer a power action (`routes/intelligence.ts`) | `intelligence-matrix` | 2 failed |
| B-2b | `rebuildAnalyticsProjection` no longer a power action (`routes/intelligence.ts`) | `intelligence-matrix` | 3 failed |
| B-3 | The staff rebuild keeps the stored values (`projection-commands.ts`) | `rebuild-battery` | 6 failed |
| B-4 | A rebuild completes without the head check (`jobs.ts`; and with the domain check of `projection-operations.ts` removed too) | `rebuild-battery` | the invariant 6 test failed in both forms |
| B-5 | A ratio counts its numerator as its denominator (`jobs.ts`) | `rebuild-battery` | the oracle failed from the first test |
| B-6 | An open day is computed (`jobs.ts`) | `rebuild-battery` | the oracle failed from the first test |
| B-7 | An answer that is not `GRANTED` is read as granted (`evaluation-commands.ts`) | `delivery-battery` | all 7 consent rows failed |
| B-8 | `NOT_GRANTED` is not refused (`evaluation-commands.ts`) | `delivery-battery` | the consent rows failed |
| B-9 | A link is audited again on a redelivery past the marker (`evaluation-consumers.ts`) | `delivery-battery` | the 3 link consumers' rows failed |
| B-10 | The link audit row carries the person (`evaluation-consumers.ts`) | `delivery-battery` | the needle test failed |
| B-11 | The withdrawal keeps the links (`person-records.ts`) | `delivery-battery` | the withdrawal test failed |
| B-12 | The `DefineMetric` audit row loses its reason (`metric-commands.ts`) | `authorization-audit` | step 6 failed |
| B-13 | A staff command accepts a system actor (`runtime.ts`) | `authorization-audit` | both staff rows failed |
| B-14 | The rebuild step locks a table outside `intelligence` (`jobs.ts`) | `isolation` | 2 failed |
| B-15 | A source imports another domain's command surface (`projection-consumers.ts`) | `boundary.test.ts` | 2 failed |
| B-16 | A new audit action is added unlisted (`metric-commands.ts`) | `authorization-audit` | the inventory failed |
| B-17 | A prediction is announced again on a redelivery past the marker (`evaluation-commands.ts`; the reviewer's mutation) | `delivery-battery` | the prediction consumer's row failed (it passed before the review fix M-4) |

B-4 and B-13 passed on the first draft of the suites (a second layer held the rule each time: the domain operation, the audit writer). The suites were tightened until the break of the layer under test fails by itself: a one-step worker for B-4, the command's own message for B-13. Every file was restored after its run (`git status` clean of source changes).

## 10. Completion record

### What changed

- Tests: `apps/api/src/intelligence-matrix.integration.test.ts`; `domains/intelligence/src/application/commands/rebuild-battery.integration.test.ts`, `delivery-battery.integration.test.ts`, `authorization-audit.integration.test.ts`, `isolation.integration.test.ts`, `battery.test-support.ts`; `domains/intelligence/src/infrastructure/repositories/boundary.test.ts` (the invariant 1 block).
- Docs: this record; the requirement set DONE; the Wave 9 register (G-INT-005-1, G-INT-005-2); the progress ledger row.

### Independent review (HIGH, 2026-12-02)

An independent reviewer read the requirement, this record, the suites and the code under test, ran the suites and mutated the source twice. Approve with fixes: no blocker, six majors, nine minors. All addressed:

| Finding | Resolution |
| --- | --- |
| M-1 the record said the statement timeout bounds a stuck rebuild step; none is set for a job | Record, register (G-INT-005-2) and the `jobs.ts` comment corrected; the fix is a hand-off to the scheduler |
| M-2 the matrix pinned `RebuildProjection` as not a power action while G-INT-004-1 called it one | Made a power action (section 6), adopted under the standing rule and registered as G-INT-005-3 for the owner; the matrix row flipped (10 allowed, 50 refused); B-2b |
| M-3 the lock inventory describes the scripted source, and the tick count cannot fail for a lock reason | D-13 and the suite header say so; lock modes and advisory locks are now asserted; the composed source's read lock on the outbox table is named |
| M-4 the fingerprint cannot see the outbox: a prediction announced again on a redelivery passed | The announcement count is asserted after the redelivery and the unmarked run; a concurrent unmarked pair added for every consumer; B-17 |
| M-5 the record claimed the DONE status and ledger row before they were in the diff | Set in the completing commit with the pull request number |
| M-6 "Ops fallback per OD-W9-24" was stated three ways and not asserted | One statement (section 5); the warning and its fields are asserted in the failure test |
| m-7 the racing test's conditional branches never ran | Gated on the step's source read: no consumer lands while the step holds the lock, all are counted at completion; the branches are gone |
| m-8 the needles could only catch a payload kept whole; the envelope actor and the reviewer were not searched | The envelope's actor is the person; the reviewer's id is searched everywhere; D-11 says what the needles prove |
| m-9 the hand-added-column test counted rows | It names the columns the pinned list does not hold |
| m-10 the HTTP answer scan ran on empty answers | A stored value and a stored evaluation are read; the subject and case ids are asserted absent |
| m-11 D-10 overstated "granted again" for `NOT_GRANTED` | Reworded: that event is marked and not evaluated later, by design |
| m-12 the allowed kinds were not tied to the seeds | A seed check: only `platform_admin` holds an `analytics` key |
| m-13 wall-clock bounds and a run cap that a longer metric list would trip | The cap is generous; the tick bound stays (at least 5 of about 10 in 2 s) |
| m-14 the import scan missed `require` and mocked modules | Added, with probes |
| m-15 G-INT-005-1 accurate | The stall of G-INT-005-2 named as one way to its "never delivered" branch |

### Validation

Recorded in the pull request.
