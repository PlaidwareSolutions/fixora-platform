# FIX-VS-010 - Implementation Plan (Transactional engagement/notifications, Part 1)

**Requirement:** `docs/requirements/wave-7/FIX-VS-010.md` (Wave 7, sequence 18 of 19, P0; owner `engagement`). **Review tier: STANDARD** (operating model section 13.3; reasoning in section 1).
**Branch:** `req/FIX-VS-010` from `origin/main` `815f005d` (the #561 merge, which carries G-ENG-005-3, the failed-notification gauges).
**Delivery in two parts (as FIX-VS-001, FIX-VS-003 and FIX-VS-004):** Part 1, the server-side proof in CI (this plan, built here). Part 2, the browser and Staging run with a forced failure (not built here; section 8 is its checklist). **The requirement remains not DONE (READY on `main`) after Part 1 merges**; this branch changes no `Status` line and not the progress report.
**Decision rule:** the owner removed the plan-approval gate and asked for recommended options as defaults (2026-12-01). No founder, legal or commercial value is set or invented. Every policy VERSION in the proof is a test fixture authored through Trust & Risk's own commands (the FIX-VS-004 and FIX-FUL-009 shapes); quiet hours (OD-W7-10), counsel's consent answers (OD-W7-12) and the email provider (OD-W7-15) stay open with their fail-closed placeholders, and email stays switched off.

## 1. Tier

STANDARD, not HIGH and not LIGHT. Part 1 adds one integration suite and this plan: no route, command, consumer, job, migration, permission, event, policy definition or production behaviour changes, so section 13.3's HIGH triggers (authorization, audit, money, migrations, providers) are proved here but not changed. It is not LIGHT because it is the Wave 7 exit proof of a P0 row whose acceptance criteria are the suite itself, so one independent review pass is required (blockers and majors fixed), and each rule the suite claims to hold is broken by hand once (section 6), as FIX-VS-004 did.

## 2. Understanding (facts read on `origin/main` `815f005d`)

- Every dependency is DONE: FIX-ENG-001 to 006, FIX-HO-017, FIX-SVC-004, FIX-FUL-004, FIX-DIAG-004, FIX-ID-008.
- **Catalogue (OD-W7-18 option A, lead-adopted):** six homeowner in-app notices, `DIAGNOSTIC_RESULT_READY` (Diagnosis), `TECHNICIAN_ASSIGNED` and `APPOINTMENT_SCHEDULED` (Fulfillment), `SCOPE_CHANGE_REQUESTED` and `WORK_COMPLETED` (Service Execution), all under topic `service_updates`; `PRIVACY_EXPORT_READY` (Customer & Identity) under `account_notices`. One FIX-ENG-004 consumer per notice in `fixora-worker`; the recipient is read from the owning domain on the decision pool.
- **Channels (OD-W7-03 B):** in-app is the only channel switched on (`SWITCHED_ON_CHANNELS = ['in_app']`, FIX-HO-017 Part 2); email is built (FIX-ENG-006) and stays off (no provider, OD-W7-15; counsel, OD-W7-12; quiet hours, OD-W7-10). **The channel proved is in-app.**
- **Consent (OD-ENG-002-01, lead-adopted):** for a transactional topic on in-app, Customer & Identity answers `NOT_REQUIRED` (no consent record is required or claimed) only for an `ACTIVE` account holding `notification.read`; otherwise `NOT_GRANTED` or `UNDECIDED`, which Engagement reads as refused. The preference defaults to off (`NOT_SET`, OD-W7-12 placeholder). So "consent withdrawn" for an in-app transactional notice means the person's own preference switched off, or the account losing the basis (no longer able to read notices); a marketing consent has no transactional effect and nothing marketing is sent.
- **Recheck:** the consumer creates a notice only for a person who can read in-app notices now (consent half); `SendNotification` rechecks consent and preference before the move into `SENT` (invariant 2). A withheld first send is marked once and never retried (OD-ENG-003-01 placeholder C).
- **Failure:** the in-app channel records its own answer and does not fail in practice, so a forced failure needs a channel stand-in (the FIX-ENG-005 precedent): the send through Engagement's own `sendMessage`, then `recordDeliveryStatus` with a failing answer. `RetryDelivery` decides `FAILED_PERMANENT` as `FAILED_FINAL` (escalated, `NOTIFICATION_FAILED` with `final: true, escalate: true`, audit `engagement.notification.failed-final`); an `UNKNOWN` answer never becomes success and is flagged for a person (`NEEDS_PERSON`, audit `engagement.notification.needs-person`).
- **A person:** since FIX-OPS-004 Part A1 the `fixora-worker` Operations case intake opens a `NOTIFICATION_FAILURE` case for every `NOTIFICATION_FAILED` with `escalate: true`, and an `ops_agent` (OD-W8-03 B) can list, read, assign, note, resolve and close it through the FIX-OPS-002 routes. G-ENG-005-3 samples `engagement.notification.failed_final` and `.needs_person` (cumulative counts: the rise is the signal).
- **The real worker:** `apps/api/src/test-support/worker-process.ts` runs the built `fixora-worker` (dispatcher, BullMQ publisher, consumer runner with every consumer, scheduler) over the suite's PostgreSQL and Redis. Its scheduler runs every job once at start, then every minute, so a restart is how a suite asks for a run now (FIX-FUL-009 `kick`).

No route, migration, contract, event, permission, system actor or ADR is needed.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One suite `apps/api/src/vs-010-notifications.integration.test.ts` over `startIdentityApi` (real pipeline, real Customer & Identity `Authorizer`, real Engagement inbox and preference routes, real Fulfillment with the real policy adapter and candidate pool, real Service Execution with the real completion policy, real Operations routes) and a real `fixora-worker` child process over real PostgreSQL and Redis. Runs under `pnpm test:integration`; no new package or CI job | A worker-package suite (no producing routes, no inbox, no Operations routes); a new `tests/*` package |
| D-2 | Producers | Each notice comes from its producer's own command on its own route, by its own actor: the reviewer concludes a held case (`DIAGNOSTIC_RESULT_READY`); the technician accepts the offer the worker's automatic matching made (`TECHNICIAN_ASSIGNED`) and schedules the visit (`APPOINTMENT_SCHEDULED`); the work order the worker's Service Execution consumer created is accepted, scoped and started, and the technician requests a priced change (`SCOPE_CHANGE_REQUESTED`), which the homeowner approves; the technician completes it under an active completion-evidence version (`WORK_COMPLETED`). **One stand-in:** `PRIVACY_EXPORT_READY` is appended to the real outbox in Customer & Identity's registered shape, as its assembly actor, over a seeded export request, because the real assembly needs the R2 export storage the CI worker does not compose (the FIX-ENG-004 worker suite does the same; FIX-ID-006 Part C proves the assembly's publication) | Appending every event by hand (proves the consumers, not the slice) |
| D-3 | Real versus fake | Real: everything in D-1 and the worker's dispatcher, BullMQ, consumer runner, Engagement consumers, `SendNotification` and `RetryDelivery` (both run by the worker's scheduler), Service Execution consumer, Operations case intake. Fake (the harness's, as FIX-VS-004 and FIX-FUL-009): Supply's service-area and evidence-store ports and step gate, the diagnosis safety check, the in-memory work-order evidence store. **The channel failure is a stand-in** (D-7) | |
| D-4 | Policy versions | Fixture versions authored, validated, approved and activated through Trust & Risk's commands by two actors: technician compliance (one opaque code), scheduling, booking blocks, matching, eligibility freshness (the FIX-FUL-009 values), and `service.completion-evidence` with one AFTER object (the FIX-SVC-002 review M4 test value; OD-W5-08 supplies no list) | A default version |
| D-5 | Time | The worker keeps the wall clock; nothing time-based is proved (OD-W7-10 open: no reminder, no digest, no quiet hours). `RetryDelivery`'s backoff is not waited out: a permanent failure is decided at once, and the transient retry is FIX-ENG-005's proof | Waiting out the one-minute backoff in the worker |
| D-6 | Exactly once | (a) every event gives one notice (source-event key) whose `NOTIFICATION_CREATED` names the event as its cause; (b) **redelivery through the real pipeline:** the worker stopped, its queue keys removed, the `WORK_COMPLETED` row made due again, the worker started: the dispatcher republishes, the consumer answers `duplicate`; (c) **marker lost:** the same, with Engagement's processed marker for that event also deleted: the consumer runs again and creates nothing (the source-event key); one notice, one `NOTIFICATION_CREATED`, one `NOTIFICATION_SENT` | One delivery only |
| D-7 | Forced failure | A notice made by a real `DIAGNOSTIC_RESULT_READY` (a further case concluded by the reviewer) is sent through Engagement's own `sendMessage` and the stand-in channel answers `FAILED_PERMANENT` through `recordDeliveryStatus`; the real worker's `RetryDelivery` ends it `FAILED_FINAL`. A second notice answers `UNKNOWN` and stays `SENT`, flagged. Asserted: the business fact (the case row, its outbox rows) unchanged; the notice never reaches the inbox; `NOTIFICATION_FAILED` final and escalated; the audit row; the G-ENG-005-3 gauges read before and after through `createEngagementWorkflowHealthSampler`, the sampler `fixora-worker` runs, over the same tables (in the suite's process: the child worker exports its telemetry to its debug log, which runs at `info`), each count risen by one on `IN_APP` and none on `EMAIL` (never asserted as a level); a detector control then changes one case row and the fingerprint tells it apart; the `NOTIFICATION_FAILURE` case opened by the real worker; an `ops_agent` takes it, notes, resolves and closes it through the routes, each step audited with actor and time (**the recorded manual resolution** of the acceptance criteria); the homeowner and the technician are refused on the case routes; nothing is resent | Forcing a failure inside the in-app channel (a production change) |
| D-8 | Refusal | (a) **Preference recheck at delivery:** the homeowner switches `service_updates` off after the producer's commit and before the send: the notice is created, withheld once (`engagement.notification.withheld`), never sent, never listed; switching on again does not resend it (OD-ENG-003-01 placeholder C); the next notice is delivered. (b) **Consent half:** a second person's `PRIVACY_EXPORT_READY` notice is created while they can read notices; they lose the homeowner role before the send (**a fixture**: the role revocation is written by SQL, as the FIX-ENG-002 engagement-routes and engagement-matrix suites do, because the route that removes a role is a two-person power action outside this proof): withheld; their next one is not created at all (`RECIPIENT_CANNOT_READ`). (c) Nothing is sent on `EMAIL` and nothing marketing exists | |
| D-9 | Authorization | Each actor acts through its own session. Cross-actor reads: another homeowner's inbox never lists the notices; their mark-read of one is refused exactly like an unknown id (`AUTH_FORBIDDEN`, byte-identical error); the technician's inbox lists none; anonymous answers 401; the Operations routes refuse the homeowner and the technician | Re-proving the FIX-ENG-002 matrix |
| D-10 | Evidence | Every step is recorded by `step()`: number, scenario, step, actor, operation, HTTP status, outcome, time and the server's correlation id. The last test prints the table for the completion record and writes JSON to `VS010_EVIDENCE_FILE` when set. Synthetic data only (the Wave 1 fixture address, fixture ZIPs, opaque codes) | A hand-written note |
| D-11 | Status | Remains not DONE (READY on `main`) until Part 2 completes it; the progress report is the coordinator's | |

## 4. Acceptance criteria to tests

| Criterion | Test (suite D-1) | Part |
| --- | --- | --- |
| CI run of every catalogue notice passes | 1 (all six notices: producer, recipient, one notice, delivered, consent basis `NOT_REQUIRED`, inbox order, cross-actor) | 1 |
| ... including consent withdrawal | 3a (preference off at delivery), 3b (the consent basis lost at delivery; no notice at creation) | 1 |
| ... and duplicate delivery | 2 (redelivery through the real dispatcher and BullMQ; marker lost) | 1 |
| Forced delivery failure leaves the business record unchanged and ends in a recorded manual resolution | 4 (permanent failure, `UNKNOWN` answer, gauges, Operations case resolved by a person) | 1 in CI; **again on Staging in Part 2** |
| Staging run passes in the browsers the plan names | not here (section 8) | 2 |
| Completion record lists the channels proved, the consumers handed on and any notice not covered | section 7 now; the completion record at Part 2 | 1 and 2 |

## 5. Open decisions (nothing invented)

| ID | State here |
| --- | --- |
| OD-W7-03 | Decided B; email off. Only in-app is proved |
| OD-W7-10 | Open: no time-based send is proved or claimed |
| OD-W7-12, OD-ENG-002-01 | In-app basis `NOT_REQUIRED` as built; counsel's answer may add a consent record |
| OD-W7-18 | Option A as built (six notices); technician notices deferred |
| OD-W7-19 | Option A; since FIX-OPS-004 Part A1 the person works the Operations case. G-ENG-005-1 (no command records a resolution ON the notice) stays open: the case resolution is the record, the notice stays `FAILED_FINAL`, the gauges stay cumulative |
| OD-ENG-002-02 | Not enforced (topics can be switched off while a job is open) |
| OD-ENG-003-01 | Placeholder C: a withheld notice is never retried (proved in 3a) |

## 6. Hand-breaks (run once each, then restored)

Each: a production rule changed, the package rebuilt (the worker runs the built packages), the suite run, the rule restored and rebuilt. Suite: 6 tests.

| Break | Rule changed | Tests red | Reading |
| --- | --- | --- | --- |
| B1 | Engagement delivery rule: the preference check never refuses (`delivery-rules.ts`) | 3a (`expected 'DELIVERED' to be 'QUEUED'`) | a notice switched off after the producer's commit is sent: caught. Test 4 also went red in that run on the Operations audit order (two rows of one transaction, one instant): a flaw in the suite, fixed (the two intake rows are compared as a set) |
| B6 | Engagement delivery rule: the consent check never refuses | 3b (`expected [] to have a length of 1`: no withheld row, the notice was sent) | a person without the in-app basis is told: caught |
| B2 | Engagement consumer: a replay past the platform marker makes a second notice instead of answering the existing one (`consumers.ts`) | 2 (`expected 'applied' to be 'skipped'`) | the marker-lost redelivery tells the homeowner twice: caught by test 2 only |
| B3 | Operations intake: a `NOTIFICATION_FAILED` with `escalate: true` opens no case (`case-signals.ts`) | 4 (`timed out waiting for the Operations case`) | the final failure no longer reaches a person: caught |

A first, cruder B2 (the consumer keyed every notice by a fresh id) turned all six tests red, so it showed nothing about test 2 alone; it was replaced by the B2 above. Invariant 3 (the failure never touches the business record) is structural (the consumer and jobs run in the worker after the producer's commit and write only `engagement` rows); it has an in-suite detector control instead of a hand-break (test 4, last step).

## 7. Covered and not covered (for the completion record)

- **Channels proved:** in-app. Email: built and off (FIX-ENG-006 proves it refuses without a switch-on record).
- **Consumers handed on:** payment notices (Wave 6, `PAYMENT_CAPTURED`/`PAYOUT_FAILED` are `pending` with no producer, W7-C10); campaign sends (FIX-VS-011, Wave 9, `CAMPAIGN_SEND_REQUESTED` `pending`).
- **Provider ambiguity:** an `UNKNOWN` answer reaches no Operations case, by design: it is flagged by the `engagement.notification.needs-person` audit row and the `needs_person` gauge only (no event is catalogued for it, FIX-ENG-004 D-5; OD-W7-19 option A's metric leg). Only a final failure opens a `NOTIFICATION_FAILURE` case.
- **Notices:** all six catalogue notices are covered in CI; `PRIVACY_EXPORT_READY` from a producer stand-in (D-2). Technician notices are outside the catalogue (OD-W7-18 option A).

## 8. Part 2 checklist (not built here)

**The run sheet is `docs/runbooks/vs-010-staging-run.md` (2026-12-31).** It replaces the list below where they differ: the failure is made with the drill of section 12, two wordings are needed instead of six, and no second administrator.

**Proposed Part 2a, the local browser run in CI (as FIX-VS-004 Part 2a; not built here).** No browser spec is built in Part 1: the requirement's browsers are Part 2's, and the E2E composition (`apps/api/src/test-support/e2e-server.ts`) runs no Engagement consumer and no send job today (FIX-HO-017's live inbox spec delivers through a control route, not from a producer). Part 2a needs test-support only, no product change: the Engagement consumers composed as `fixora-worker` composes them (contact facts and recipients on the decision pool) behind a control switch, as the Fulfillment consumers are (`POST /fulfillment/consumers`), and a control route that runs `SendNotification` once. Its spec: the homeowner switches service notices on in the preferences screen, a reviewer concludes a case (or a technician accepts an offer in the technician app), the dispatcher hands the event to the consumer, the send runs, and the homeowner sees the notice in the inbox; then switches the topic off in the screen and the next notice does not appear.

1. Staging identities (a homeowner, a technician, an `ops_agent` with the second factor), the Staging technician of FIX-VS-003 Part 2b and the policy versions of FIX-VS-004 Part 2.
2. The homeowner switches `service_updates` on in the preferences screen (FIX-HO-017), a technician acts on Staging (accepts and schedules, or completes a job), and the notice appears in the homeowner's inbox in the browsers the run sheet names (the FIX-VS-004 Part 2 set: desktop Chrome and a phone-width Chrome). Recorded with actor, time and outcome.
3. A preference switched off in the screen stops the next notice.
4. The forced failure on Staging: the audited script of OD-W7-19 option A (a named engineer) answers one notice's attempt `FAILED_PERMANENT` through Engagement's commands (the stand-in of D-7, since in-app does not fail); the Staging worker ends it `FAILED_FINAL`; the `engagement.notification.failed_final` gauge rises in the Staging metrics; the `ops_agent` resolves the `NOTIFICATION_FAILURE` case in the Operations app; the business record is unchanged.
5. With email still off, no external address is used; if the owner switches email on first (OD-W7-12, OD-W7-15), the run uses test addresses and the provider's test mode only.
6. Cleanup of the synthetic records; nothing real retained.

**Owner and lead inputs Part 2 needs:** Staging identities and the ops agent; whether OD-W7-12/OD-W7-15 switch email on before the run (otherwise in-app only); the browsers (the plan proposes the FIX-VS-004 set).

## 9. Evidence

Run on `req/FIX-VS-010` against PostgreSQL 16 and Redis 7 (a Redis of the suite's own: the shared container Redis refused writes, `MISCONF` on its snapshot directory, an environment fault unrelated to the repository).

- `apps/api/src/vs-010-notifications.integration.test.ts`: 6 tests, 6 passed, about 45 seconds (the real worker restarted twelve times).
- The evidence table (`VS010_EVIDENCE_FILE`): 79 recorded steps, each with actor, operation, status, outcome, time and correlation id (status and correlation id are null for steps inside the `publishedCase` helper and for worker and fixture steps). Summary: 10 setup steps (six templates by the platform admin; both people switch their topics on through the real route); the journey's 16 calls by the reviewer, the homeowner and the technician (14 of them producing commands), every one 2xx; six notices delivered to the homeowner, each with `NOTIFICATION_CREATED` caused by its producer's event and `NOTIFICATION_SENT` with consent basis `NOT_REQUIRED`; three cross-actor refusals `403 AUTH_FORBIDDEN`, byte-identical to an unknown id, and anonymous `401`; redelivery `duplicate`, marker lost `skipped`; two withheld sends (one preference, one consent basis) and one notice never created; one `FAILED_FINAL` (`FAILURE_PERMANENT`, escalated) and one `UNKNOWN` answer flagged, gauges `failed_final{IN_APP}` and `needs_person{IN_APP}` each up by one; the `NOTIFICATION_FAILURE` case listed, read, assigned, noted, resolved and closed by the `ops_agent`, the homeowner and the technician refused `403`.
- `@fixora/api` lint, typecheck and unit tests: green (66 files, 1410 tests). `tests/architecture`: 39 files, 287 tests. `node --test "scripts/**/*.test.mjs"`: 1562 of 1564 pass, the one failure the known Railway spend report-write permission test.
- No production file changed.

### Review fix round (independent review, 2026-12-01: no blocker or major)

- Minor 1: tests 3a, 3b and 4 act between two send runs of the worker, whose interval is a constant of its composition (no variable lengthens it); each now asserts that less than 45 seconds passed since the last send run before the run it relies on, so a slow runner fails with that message instead of racing.
- Minor 2: the role revocation of 3b is declared a fixture (D-8).
- Minor 3: two withheld sends, not three.
- Minor 4: "remains not DONE (READY on `main`)".
- Minor 5: the steps inside `publishedCase` record no status (null) instead of a hard-coded 200.
- Minor 6: the leak scan covers every person's token (homeowner, other homeowner, technician, ops agent) in the worker output and in the evidence record, and the fixture street line in both.
- Minor 7: the `UNKNOWN` observation is carried into section 7 (the completion record's list).

### Observations (no product gap; recorded for the completion record)

- An `UNKNOWN` answer (provider ambiguity) is flagged by an audit row and the `needs_person` gauge only: no event is catalogued for it, so no Operations case opens (FIX-ENG-004 D-5, as designed; OD-W7-19 option A's metric leg covers it). The final failure is the one that opens a case.
- The person's resolution is recorded on the Operations case, not on the notice: the notice stays `FAILED_FINAL` and the gauges stay cumulative (G-ENG-005-1, open; its follow-up under G-ENG-005-3).

## 10. Part 2a: the local browser run in CI (2026-12-24)

**Scope:** the "Proposed Part 2a" of section 8, on `req/FIX-VS-010-2a-browser-run` from `origin/main` `ec0b8b7cf`, after the FIX-VS-004 and FIX-VS-005 Part 2a precedent: the real homeowner and technician screens on the local stack, **no mocked server**, before the Staging run. Test support, one spec and documentation only: no route, contract, migration, permission, event, policy definition or product behaviour changes. **Status stays `IN PROGRESS`**: Part 2b (section 8 items 1 to 6, Staging) follows. Tier: LIGHT by section 13.3 (tests only); each rule the spec claims is still broken by hand once (10.4).

### 10.1 Decisions

| ID | Decision | Alternatives rejected |
| --- | --- | --- |
| P2a-1 | One serial spec `tests/e2e/src/specs/vs-010-notifications.spec.ts` in the `chromium` project (`vs-` sorts last; no config change). One homeowner, three jobs, each with its own technician in the technician app; a second homeowner; an operations agent | One spec per scenario (repeats the set-up) |
| P2a-2 | The producing action is the technician's own tap: **accept** (`TECHNICIAN_ASSIGNED`) and **set the visit time** (`APPOINTMENT_SCHEDULED`), the pair section 8 item 2 names. The other four notices stay Part 1's proof | Completing a job (a much longer journey, FIX-VS-005's own proof, through the same consumer and send path) |
| P2a-3 | Stand-in S1, `seedOffers`: the request, the technician and the open offer (FIX-TECH-003's fixture). Booking and matching are FIX-VS-004's proof | |
| P2a-4 | Stand-in S2, `POST /engagement/consumers {on}` (new, test-only, off by default): the Engagement worker built with the domain's own `createEngagementWorker` and wired as `apps/worker/src/engagement-composition.ts` wires it (contact facts and recipients on the decision pool, in-app only, no email channel), and the Operations case intake, fed by the in-process dispatcher. The wiring is repeated, not imported: an application is never a dependency (`REPO_APP_AS_DEPENDENCY`), so the worker's own composition stays proved by Part 1 | A worker process (needs Redis in the browser job) |
| P2a-5 | Stand-in S3, `POST /engagement/jobs/run {job: send or retry}` (new, test-only): one run of the real `SendNotification` or `RetryDelivery` job in place of the worker's one-minute schedule. The spec therefore sees the notice queued and absent from the inbox before the run, and never waits on a clock | Delivering through `POST /engagement/notices` (creates its own notice, no producer) |
| P2a-6 | Stand-in S4, `POST /engagement/channel-answer` (new, test-only): the D-7 channel stand-in, since in-app does not fail: the send through Engagement's own `sendMessage`, then a permanent failure through `recordDeliveryStatus` | Failing the in-app channel itself (a production change) |
| P2a-7 | `GET /engagement/rows?source_event_id=` (new, test-only, read-only): the notices one event made (ids, type, channel, state, withheld reason, attempts; never an address or words), so each tap's correlation id leads to its event and to its notice | |
| P2a-8 | The forced failure is included, although section 8's proposed text does not list it: it needs only S4 and proves on the screens that the inbox stays clean and the job stands. The person is a real `ops_agent`: the role is proposed by one platform administrator and approved by another through the real routes, and the case is worked through the real routes. The Operations app's own screen, the gauge and Staging remain Part 2b (section 8 item 4) | Leaving it to Staging only |
| P2a-9 | The homeowner's choice is made on the preferences screen, never through a route call | |

### 10.2 Test matrix

| Test | What is asserted |
| --- | --- |
| 1 | The preferences screen shows service updates off by default; the homeowner switches it on there; the inbox is empty |
| 2 | The technician accepts and sets the visit time on the screens; each tap's event makes exactly one queued in-app notice; the inbox is still empty before the send run; after it, the homeowner sees both, in the server's order and words, with the count; Open leads to the request; a further send run adds nothing; another homeowner's inbox is empty in the browser and the technician's is empty |
| 3 | Switched off on the screen, the next accept is withheld (`PREFERENCE_NOT_ENABLED`) and absent from the inbox, while the request page shows the technician assigned; switched on again it is not resent, and the next notice arrives |
| 4 | A permanent failure ends `FAILED_FINAL`, is absent from the inbox and is not resent; the request, its assignment and both people's screens are as before; one `NOTIFICATION_FAILURE` case is taken, noted, resolved and closed by the agent, the homeowner refused; the same job's next notice arrives |


### 10.3 Findings

- No production code, migration, contract, permission or owner decision was needed, and no product gap was found.
- A withheld notice is kept from being resent by two independent rules (10.4, B4): the send job does not list it, and the send's operation id is derived from the notice, so a second send answers unchanged.

### 10.4 Hand-breaks (once each, then restored)

Each: the rule changed, its package (or the E2E composition) rebuilt, the spec run, the rule restored and rebuilt. The spec is serial, so the tests after a red one do not run.

| Break | Rule changed | Result |
| --- | --- | --- |
| B1 | Engagement's delivery rule never refuses on the preference (`delivery-rules.ts`) | test 3 red: the switched-off notice is delivered |
| B2 | The inbox also lists queued notices (`notification-repository.ts`) | test 2 red: shown before it was sent |
| B3 | The inbox is not limited to its recipient (the same file) | test 2 red on the screen: the other homeowner's inbox is not empty |
| B4 | The send job lists withheld notices again (the same file) | **still green**: the second rule holds (10.3) |
| B4b | B4 and a fresh operation id for each send (`jobs.ts`) | test 3 red: the withheld notice is resent after switching on |
| B5 | A permanent failure is retried (`delivery-rules.ts`) | test 4 red: not `FAILED_FINAL` |
| B6 | Operations opens no case for a final failure (`case-signals.ts`) | test 4 red: no case |
| B7 | The failing delivery also ends the job's assignment (written into the channel stand-in, since no production path does this) | test 4 red: `live_assignments` 0, not 1. A first attempt wrote an invalid value, failed in the stand-in and proved nothing; it was redone |

### 10.5 Completion record (Part 2a)

Files: the spec; `apps/api/src/test-support/e2e-server.ts`; `tests/e2e/src/harness/engagement-fixtures.ts` and `index.ts`; `tests/e2e/README.md`; `scripts/exit-journey-no-mock.test.mjs` (names the spec); this section.

Run on the branch with its own PostgreSQL 16, its own ports and the pinned Chromium:

- The spec alone: green on its first run, then six consecutive runs, each 4 passed in about 10 s.
- `chromium`, every `vs-*` and `ho-017-*` spec in one run: 55 passed. `technician` with `--no-deps`, `ful-006`, `ful-008`, `tech-003` (accept and decline), `tech-012`, `tech-020` (my jobs) and `ho-014` (completion): 43 passed.
- Lint and typecheck of `@fixora/api` and `@fixora/e2e-tests`, `@fixora/api` unit tests, root lint, Prettier, workspace validation, workspace tests, architecture tests, the secrets scan and the conflict-marker check: green.
- Not run: the rest of the `chromium` and `technician` projects, `pwa` and `technician-pwa`, the integration suites, CI, anything on Staging.

**Proved here:** on real screens, a technician's accept and visit time reach the homeowner's inbox through the real outbox, consumer and send job; the preference set on the screen decides the next notice; a final failure leaves the job as it was and is closed by a person. **Not proved here:** the worker process, Redis and the schedule (S2, S3; Part 1 proves them in CI), the other four notices on a screen, a real channel failure (S4), the Operations app's screens, the gauges, real sign-in, a phone-width browser, and everything on Staging. All of that which section 8 lists stays with **Part 2b**.

## 11. Repository proof over the catalogue itself (2026-12-25)

Read again against the code on `main`: what criteria 1 and 3 still lacked without Staging. Tier **STANDARD**, as Part 1 (section 1): the diff is tests and documents only, but it is the exit proof of a P0 row and ticks a criterion. No product file, route, contract, migration, permission or wording changes. Status stays `IN PROGRESS`.

### 11.1 What was missing

| Criterion | Gap found | Now, in `apps/api/src/vs-010-notifications.integration.test.ts` |
| --- | --- | --- |
| 1, every catalogue notice | The six notices were a list copied into the suite, so a seventh would have gone unproved in silence | The list is Engagement's `NOTIFICATION_CATALOGUE`. Test 0 holds each entry's event, record type, topic and channels, and the worker's notice consumers, to the proof; a new notice, a new channel or another record type fails it. Tests 1 to 4 each run every entry |
| 1, real producer | `PRIVACY_EXPORT_READY` was appended by the test (D-2) | The homeowner asks on the real route and Customer & Identity's own assembly job builds the copy and announces it, over a memory store. Still fixtures: the three other domains' section files |
| 1, duplicate delivery | `WORK_COMPLETED` only | Test 2: every notice's event, once through the real dispatcher and BullMQ and once with the processed marker lost |
| 1, withdrawal | Preference: `DIAGNOSTIC_RESULT_READY` only. Consent basis: `PRIVACY_EXPORT_READY` only | Tests 3a and 3b: every notice, created and unsent when the homeowner switches both topics off, or loses the right to read notices; each withheld once, never resent. After the loss, a new event creates no notice |
| 3, forced failure | `DIAGNOSTIC_RESULT_READY` only; the record's status and version compared | Test 4: every notice fails for good; the whole business record behind each (case, request and assignment, appointment, scope change and versions, work order, data copy) and its events are the same before the failure and after the resolution; each reaches its own Operations case, worked to closure by a person |

For tests 3a, 3b and 4 a second diagnostic result stands for the first, whose notice an earlier send run may already have delivered.

### 11.2 Broken by hand

One rule at a time, then restored and rebuilt. C2 to C5 break it for one notice the older suite did not try.

| Break | Rule changed | Tests red |
| --- | --- | --- |
| C1 | A seventh entry in `NOTIFICATION_CATALOGUE`, with no proof | 0 (the catalogue and the proof differ), and 1 to 4 (`the journey produces no WORK_PAUSED: prove it here`) |
| C2 | The preference is ignored for `PRIVACY_EXPORT_READY` only | 3a (`expected 'DELIVERED' to be 'QUEUED'`); 4 followed, because 3a stopped with the topics off |
| C3 | The consent basis is ignored for `SCOPE_CHANGE_REQUESTED` only | 3b |
| C4 | A replay of `TECHNICIAN_ASSIGNED` past the marker makes a second notice | 2 |
| C5 | A failed delivery touches the assignment (written in the stand-in, since no production path does it) | 4 |

### 11.3 Not covered here

- **Staging:** criterion 2, and the Staging half of criterion 3 (section 8 item 4). Criterion 3 stays open for it.
- **Payment notices:** the catalogue holds none. Commerce now publishes `PAYMENT_CAPTURED` and `PAYOUT_FAILED` (FIX-COM-004), and Engagement records both as not consumed because no notice exists (`ENGAGEMENT_CONSUMERS_NOT_BUILT`; OD-W7-18 option A). Adding one is an owner decision with customer wording; when it is added, test 0 fails until it is proved.
- **Wording:** no template is part of the product; staff write each one. Until a template exists for a notice, its event is recorded for a person and the homeowner is not told (`ENGAGEMENT_TEMPLATE_NOT_CONFIGURED`). The six wordings are needed on Staging before the run (since 2026-12-31 the run needs two of them; see the run sheet).
- **An unknown answer** still reaches a person through the audit row and the gauge only (section 7), and a resolution is recorded on the Operations case, not on the notice (G-ENG-005-1).
- **Transient failures to the end of their retries** are proved in the domain (`failures.integration.test.ts`), not through the worker process: the wait is minutes.

### 11.4 Checks

- The suite: 7 of 7, about 65 seconds, on the restored code and again after joining the latest `main`.
- `@fixora/api` unit tests 1836 of 1836; its types and lint clean.
- Not run: the full API integration suite (CI runs it), the browser suites (no file of theirs changed), Staging.

## 12. Design: the audited failure script for Staging (2026-12-29; built 2026-12-31, section 12.1)

**Now built (2026-12-31); section 12.1. Accepted under the part-owner's standing instruction of 2026-12-31, recommended option taken; not a separate answer of a part-owner.**

**Why.** Section 8 item 4 needs one notice that fails for good on Staging. An in-app notice never fails by itself, and no route or script can make one fail today. This is a proposal for the lead and the owner. It is a deployable change and its own HIGH row.

**What it does.** A named engineer makes **one** notice of **one** synthetic homeowner fail. Everything after that is the product as deployed: the worker's `RetryDelivery` ends the notice `FAILED_FINAL`, `NOTIFICATION_FAILED` is published, the Operations case opens, and an `ops_agent` resolves it.

| Part | Proposal |
| --- | --- |
| Entry | One staff route, called with `scripts/staff/staff-call.mjs`: `failNotificationForDrill`, body `recipient_user_id`, `notification_type`, `related_record_id`, `reason`. No database access from a laptop |
| Effect | In one transaction, through Engagement's own commands only: `SendMessage` on the `QUEUED` notice, then `RecordDeliveryStatus` with `FAILED_PERMANENT`. No table edit, no new state |
| Audit | The two commands write their usual rows under a new registered system actor. A third row in the same transaction names the staff user, the reason and the notice. The script's own audit file has its two lines |
| Who | A new permission held by `platform_admin`; two factors and a sign-in from the last 15 minutes |
| Where | Off by default. A setting switches it on and holds the allowed recipients' ids. The API **refuses to start** when it is set with `APP_ENV=production`. While it is off the route answers 404 |
| Limits | One notice for each call. In-app only. The recipient must be on the allowed list. Never a promotional notice |

**The race.** The worker sends every `QUEUED` notice within a minute. So the engineer starts the script **before** the technician acts. Until the notice exists the route answers "not there yet" and changes nothing; the script asks again every second, for two minutes at most. If the worker sends the notice first, the state machine or the version check refuses the call, nothing changes, and the next notice is used.

**What it does not prove.** A real channel that fails: the answer is a stand-in, as D-7 in CI. The run record says so.

**Proof when built.** The setting refused in Production; off means 404; a recipient not on the list, an `ops_agent`, a homeowner and an old sign-in refused; the worker winning the race changes nothing; both commands or neither; one audit row that names the person; the business record unchanged. Each rule is broken by hand once.

**Considered and not chosen.** A failure switch inside the send job: it puts a test path into the worker's normal delivery. A program that holds the database credentials: no staff authorization and more access than needed.

**The two approvals this needs.** (1) A route that makes a notice fail, on Staging only. (2) The new permission (ADR-0012 amendment). Both are accepted under the part-owner's standing instruction of 2026-12-31, recommended option taken. The Staging half of criterion 3 stays open until the run.

### 12.1 Built (2026-12-31)

HIGH tier. Nothing is switched on: no manifest holds the setting, and switching the drill on at Staging is a separate, later step. Where the build differs from the design:

| Point | Design | Built | Why |
| --- | --- | --- | --- |
| Reason | `reason`, words | `reason_code`, a code (letters, digits, underscore) | Audit rows hold closed values only, so no personal detail can be typed into one |
| Setting | A list of recipients | `ENGAGEMENT_DELIVERY_DRILL_RECIPIENT`: one user id; a list or a wildcard does not start | One run needs one customer |
| Production | The API refuses to start | Also refused on every call by the command, and by the manifest check. The environments are a list of what is allowed | Code and setting each refuse alone |
| "Not there yet" | No notice yet | `ENGAGEMENT_DELIVERY_DRILL_NOT_READY` (409) also when the notice was sent already, never queued, or withheld | Only a `QUEUED` notice is looked for. The answer does not say which |
| Withheld | Not described | Refused, and the withheld mark is rolled back with the rest | The worker's own next run decides it, as without the drill |
| More than one match | Not described | Refused | One call, one notice |
| Own notices | Not described | Refused | Nobody makes their own message fail |

**The script.** `staff-call.mjs` has `--repeat-on ENGAGEMENT_DELIVERY_DRILL_NOT_READY --repeat-for <seconds>`: the same call, once a second, under one idempotency key, for at most 120 seconds. It is refused for every other call and code, because another change could then go through later on a state the operator never saw (`docs/runbooks/staff-script.md`).

**Permission rows.** `notification.delivery-drill` and its link to `platform_admin` are reference rows, so the Production database gets them as well. The route cannot act there.

**Migration number.** 0201, the next free one. Versions follow each other without a gap.

**Not checked.** Whether the named customer also holds a staff role: no cheap read of another domain answers it. The single named id is the limit.

**Not covered.** A real email or text provider that fails; and the Staging run itself. Criterion 3 stays open, and the requirement stays in progress.

**Broken by hand.** One rule at a time, then restored. Each turned a test red: the environment asked on every call (D1) and at the start (D2); the named customer only (D3); not one's own (D4); not promotional (D5); one match only (D6); withheld (D7); the version (D8); the person's audit row (D9); the record bound in the search (D10); withheld notices not looked for (D11); the Production manifest (D12); the setting's form (D13); the script repeats for one code only (D14) and stops when a pass is not recorded (D15); a recent sign-in (D16); `platform_admin` only (D17); the option for this one call only (D18).
