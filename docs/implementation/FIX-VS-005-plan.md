# FIX-VS-005 - Implementation Plan (Service execution end to end, Part 1)

**Requirement:** `docs/requirements/wave-5/FIX-VS-005.md` (Wave 5, sequence 22 of 23, P0; owner `service-execution`). **Review tier: STANDARD** (operating model section 13.3; reasoning in section 1).
**Branch:** `claude/project-thread-0pipx8` from `origin/main` `64fb44b8` (the #588 merge).
**Delivery in two parts (as FIX-VS-001, FIX-VS-003, FIX-VS-004 and FIX-VS-010):** Part 1, the server-side proof in CI (this plan, built here). Part 2, the browser and Staging run with a forced failure (not built here; section 8 is its checklist). **The requirement is IN PROGRESS, not DONE, after Part 1 merges** (the status gate refuses READY once its implementation commit is on `main`); Part 2 sets DONE.
**Decision rule:** the owner removed the plan-approval gate and asked for recommended options as defaults (2026-12-01). No founder, legal or commercial value is set or invented. Every policy VERSION in the proof is a test fixture authored through Trust & Risk's own commands (the FIX-VS-004 and FIX-VS-010 shapes); the completion-evidence values are the FIX-SVC-002 review M4 test values (OD-W5-08 supplies no list); the close reasons are the provisional list every deployable composes (OD-SVC-003-03 option D, founder round 25); the one amount is a fixture price (section 5, G-VS-005-1).

## 1. Tier

STANDARD, not HIGH and not LIGHT. Part 1 adds one integration suite and this plan: no route, command, consumer, job, migration, permission, event, policy definition or production behaviour changes, so section 13.3's HIGH triggers (authorization, audit, money, migrations, providers) are proved here but not changed. It is not LIGHT because it is the Phase G exit proof of a P0 row whose acceptance criteria are the suite itself, so one independent review pass is required, and four rules the suite claims to hold were broken by hand once each (section 6).

## 2. Understanding (facts read on `origin/main` `64fb44b8`)

- Every Service Execution dependency is DONE (FIX-SVC-001 to 005, FIX-TECH-007 to 017, FIX-HO-011, FIX-VS-004); FIX-SVC-007 (staff reads of needs-person records and refused completions) and FIX-TECH-021 (the required price) are on `main`.
- **Work-order creation:** the real `fixora-worker` consumer `service-execution.technician-assigned` (FIX-SVC-004 D-7) creates the work order from `TECHNICIAN_ASSIGNED`, as its registered system actor, caused by the event; the staff route `POST /manage/work-orders` (OD-W5-02) returns that same one work order unchanged.
- **Chain:** `CREATED -accept-> TECH_REVIEW` (accept and begin review in one command) `-confirmScope-> SCOPE_CONFIRMED`, then the visit moves already due for the live appointment run inside `ConfirmScope` (`SCHEDULED`, `EN_ROUTE`, `ARRIVED`), `-startWork-> IN_PROGRESS -completeWork-> COMPLETED`. Tasks and parts are recorded in `IN_PROGRESS`; evidence is requested, uploaded to the storage key `work-orders/{id}/{kind}/{evidence}` and attached (`SERVICE_EVIDENCE_NOT_UPLOADED` before the object exists).
- **Scope confirmation is the technician's** (the homeowner decides only a scope change, which is FIX-VS-006). Since FIX-TECH-021 D-1 (OD-SVC-006-02 option B) every scope version carries a price: `confirmScope` without one answers `409 SERVICE_PRECONDITION_NOT_MET` (`PRICE_REQUIRED`); `confirmScopeV2` takes it.
- **Completion (OD-W5-08):** the production adapter over a real Trust & Risk facade evaluates `service.completion-evidence`; with no active version `422 SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` and one refused-completion record (FIX-SVC-007 D-4, basis `NO_ACTIVE_VERSION`), listed by `GET /manage/refused-completions`; with a version and too little evidence `422 SERVICE_COMPLETION_CONDITIONS_NOT_MET` with `missing_kinds`, a Trust & Risk deny decision and no refusal record. The domain rule re-checks the decided conditions (defence in depth).
- **Assignment end (OD-W5-11 option A):** the worker's `fulfillment.work-completed` consumer ends the assignment with `WORK_COMPLETED` (FIX-SVC-004 D-10). It publishes no event (the Fulfillment catalogue's `NO_EVENT`); its trace is the assignment row and one claimed operation `EndAssignmentOnCompletion`. Every technician route reads the live assignment, so the former assignee's reads fail like a stranger's.
- **AI hypothesis versus finding:** the technician brief is `label: PRELIMINARY, technician_confirmed: false`; a finding is `source_type: TECHNICIAN_CONFIRMED` (the only value) on Service Execution's own table; the household reads findings only once the work is completed (FIX-HO-014 D-2).
- **A person (OD-W5-02 option A):** the named engineer uses only the staff routes: the refused-completion and needs-person lists (FIX-SVC-007), the pending scope changes, the stranded work orders `GET /manage/ended-assignment-work-orders` and the audited close `POST /manage/work-orders/{id}/close-after-assignment-ended` (OD-SVC-003-02 and 003-05 option A). The reason is a code of the provisional closed list `PROVISIONAL_CLOSE_REASONS` (OD-SVC-003-03 option D, founder round 25: `service.work-order-close-reasons`, version `provisional-2026-11-28`, five codes), which `bootstrap.ts` composes in every environment; the suite composes the same value.

No route, migration, contract, event, permission, system actor or ADR is needed.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One suite `apps/api/src/vs-005-service-execution.integration.test.ts` over `startIdentityApi` (real pipeline, real Customer & Identity `Authorizer`, real Fulfillment with the real policy adapter and candidate pool, real Service Execution with the real completion policy, real object-store contract over the harness's in-memory store) and a real `fixora-worker` child process over real PostgreSQL and Redis. Runs under `pnpm test:integration`; no new package or CI job. Setup copied from FIX-VS-004 (inline there), no test-support change | A worker-package suite (no routes); extracting the FIX-VS-004 setup (would touch that suite) |
| D-2 | Reaching an arrived technician | The FIX-VS-004 path, compact: the homeowner books from the published result, the engineer runs start-matching, generate-candidates and offer, the offered technician accepts, schedules, marks en route and arrived, each through its own session | Seeding Fulfillment rows (the slice would not be end to end) |
| D-3 | Real versus fake | Real: everything in D-1, the worker's dispatcher, BullMQ, consumer runner, the Service Execution and Fulfillment consumers. Fake (the harness's, as FIX-VS-004 and FIX-VS-010): Supply's service-area and evidence-store ports and step gate, the diagnosis safety check, the in-memory object store (the client's upload is a `put` on the storage contract's key) | |
| D-4 | Policy versions | Fixture versions authored, validated, approved and activated through Trust & Risk's commands by two actors: technician compliance (one opaque code), matching, scheduling, booking blocks, eligibility freshness (the FIX-VS-004 values), and, only after the fail-closed proof, `service.completion-evidence` with one AFTER object (FIX-SVC-002 review M4 test values) | A default version |
| D-5 | Price | One fixture price (`LABOR` 125.50 USD, the FIX-VS-010 test value) on `confirmScopeV2`, because the product refuses an unpriced scope (G-VS-005-1). Test 8c pins that the amount appears only in the scope answers and the `SCOPE_CONFIRMED` payload, that a part with a price field is refused (`400 SERVICE_REQUEST_INVALID`), and that no Commerce payment or event exists | Sending no price (the journey cannot reach completion) |
| D-6 | Concurrency | Two `confirmScopeV2` and two `completeWork` at once with one version: exactly one wins, the loser answers exactly `409 VERSION_CONFLICT` (deterministic: both carry the same `expected_version`, so whichever runs second, serialized or overlapping, holds a stale version); one scope version, one confirmation, one price, one completion, one event each. The completion retry answers `409 SERVICE_INVALID_STATE_TRANSITION` or, once the worker has ended the assignment, `403 AUTH_FORBIDDEN`; both are asserted to write nothing | One call |
| D-7 | Exactly once | Redelivery through the real pipeline (the FIX-VS-010 technique): the worker stopped, its queue keys removed, the outbox row made due again, the worker started. `WORK_COMPLETED` (`fulfillment.work-completed`) and `TECHNICIAN_ASSIGNED` (`service-execution.technician-assigned`), each as a new job (`duplicate`) and with the processed marker deleted (`skipped`): the assignment is ended once, one work order, no needs-person record | One delivery only |
| D-8 | Forced failure | Two failures automation cannot resolve, each reaching the named engineer through the staff routes: (a) completion with no active completion-evidence version (fail closed): refused, one refusal record listed for staff only; the engineer's routes offer no way past it: the staff sign-off is refused by the state machine (`409 SERVICE_INVALID_STATE_TRANSITION`, no edge out of `IN_PROGRESS`), the technician's completion route refuses the staff caller because it holds no technician identity (`403`), and the stranded close refuses the live, still-assigned work order (`409 SERVICE_PRECONDITION_NOT_MET`, OD-SVC-003-05 option A); nothing is written; the resolution is a version activated through Trust & Risk by two people, after which the technician completes. (b) A second request cancelled by the homeowner during the work: the assignment ends `REQUEST_CANCELLED`, no completion will ever end the job, the work order waits `IN_PROGRESS`; it appears on the stranded list with the provisional reason codes; the homeowner and technician are refused on the close; the engineer closes it with `HOMEOWNER_CANCELLED_MID_VISIT` (`CANCELLED`), audited with actor, reason, request id, list name `service.work-order-close-reasons` and version `provisional-2026-11-28` | Forcing a consumer refusal with a stand-in port (FIX-SVC-007's proof; observation O-2) |
| D-9 | Authorization | Each actor through its own session. Cross-actor: other homeowner, stranger, the assignee on the homeowner route, colleague, other company's technician, homeowner on the technician route, anonymous; refusals byte-identical per route; same-actor forbidden versus unknown id identical (8f) | Re-proving the FIX-SVC-005 matrix |
| D-10 | Evidence | Every step recorded by `act()` or `note()`: number, scenario, step, actor, operation, status, code, outcome, time, correlation id. The last test prints the table and writes JSON to `VS005_EVIDENCE_FILE` when set. 8a maps each successful hop's correlation id to exactly its events by that user; the consumers' work is attributed to their registered system actors. Synthetic data only | A hand-written note |
| D-11 | Status | IN PROGRESS on `main` until Part 2 completes it | |

## 4. Acceptance criteria to tests

| Criterion | Test (suite D-1) | Part |
| --- | --- | --- |
| CI run of the full journey passes | 2a to 2g (work order, accept, finding, scope, start, task, part, evidence, completion; the homeowner reads each state) with 3, 2c (4a), 2g (4b), 6 | 1 |
| Staging run passes in both browsers | not here (section 8) | 2 |
| Forced-failure run reaches the fallback and ends in a recorded manual resolution | 2e and 7 (D-8) | 1 in CI; **again on Staging in Part 2** |
| Completion with evidence missing is refused | 3 (exact code, no service row, event or refusal record; one Trust & Risk deny) and 2e (no version at all) | 1; Staging in Part 2 |
| Completion ends the assignment and the technician's customer-data access (OD-W5-11 A) | 5 (brief, equipment, visit, work order, scope, findings, parts, evidence refused with the other company's technician's bytes; a write refused; the job gone from the list; the homeowner still reads) | 1 |
| Completion record lists evidence, fallback path and gaps for later waves | section 7 now; the completion record at Part 2 | 1 and 2 |
| Business rules: finding apart from the AI hypothesis; test data only; no price | 2b (brief and diagnosis case unchanged by the finding, the finding never in the brief), 8d, 8c with G-VS-005-1 | 1 |

## 5. Open decisions and gaps (nothing invented)

| ID | State here |
| --- | --- |
| OD-W5-02 | Option A as built: the named engineer uses only the staff routes; option B (Operations surface) is due before invited users. Nothing notifies the engineer: the lists are polled (`docs/runbooks/staff-script.md`) |
| OD-W5-08 | Decided B; no list supplied. CI proves the unconfigured refusal and a fixture version; Staging needs the founder's list or proves the refusal (requirement precondition) |
| OD-W5-11 | Option A as built (assignment ends at completion; access ends with it). The retention period stays deferred |
| OD-SVC-003-03 | Decided option D (founder round 25): the provisional closed list, composed in every environment; the suite closes with one of its codes. The founder's final list may replace it (a new version label) |
| **G-VS-005-1** (lead, for the owner) | **The requirement's rule "No price, payment or amount appears anywhere in the run" predates OD-SVC-006-02 option B (founder round 21, applied by FIX-TECH-021): every scope must now carry a price, so no run can reach completion without one.** The suite sends one fixture price and proves there is no payment and no other amount (D-5, 8c). **Adopted provisionally 2026-12-01** (the lead, under the owner's standing rule to take the recommended option): the requirement now reads "no payment, and no amount other than the technician's scope price, which is test data"; the owner may revisit it |

## 6. Hand-breaks (run once each, then restored)

Each: a production rule changed, the packages rebuilt with `turbo run build --filter=@fixora/api... --filter=@fixora/worker...` (the worker runs the built packages), the suite run, the file restored with `git checkout` and rebuilt. Suite: 19 tests.

| Break | Rule changed | Tests red | Reading |
| --- | --- | --- | --- |
| B1 | Service Execution `countsAsEvidence`: an evidence slot counts without an uploaded, verified object (`completion.ts`) | 2f (`expected true to be false`: completion offered before the object existed); 8a by cascade | evidence that never reached the store would satisfy completion: caught |
| B2 | Fulfillment `fulfillment.work-completed` consumer returns `skipped` without ending the assignment (`consumers.ts`) | 5 (`timed out waiting for the WORK_COMPLETED consumer to end the assignment`), 8a (no `EndAssignmentOnCompletion` operation), 8b (fewer refusals) | the OD-W5-11 hand-off not happening: caught. Test 6 stays green (a skipping consumer also changes nothing on redelivery) |
| B3 | Service Execution technician reads ignore the live assignment (`requireLiveAssignment` removed from `visibleWorkOrder`, `queries.ts`) | 5 only (`getWorkOrderAsTechnician` answered 200 with the work order to the former assignee) | customer data after the assignment ended: caught by test 5 alone |
| B4 | FIX-SVC-007 refused-completion record never written (`refused-completion.ts`) | 2e (`expected [ { n: 0 } ] to deeply equal [ { n: 1 } ]`); later tests by cascade (2e stops before the activation) | a fail-closed refusal that reaches no person: caught |

A first B1 broke only the domain re-check (`requireCompletionConditions` never refuses): every test stayed green, because the Trust & Risk decision refuses first with the same code (defence in depth); it was replaced by the B1 above, which both layers share.

## 7. Covered and not covered (for the completion record)

- **Covered in CI:** the journey from an arrived technician to completion and the assignment end; fail-closed completion; evidence missing; two concurrency races; redelivery of both consumers' events (new job and lost marker); cross-actor refusals and enumeration resistance; a forced failure that a person resolves through staff routes, audited; correlation of every hop to its events and actor; no address, finding text or token in any log, worker output or the evidence record.
- **Fallback path used:** OD-W5-02 option A (staff routes; the refused-completion list, the stranded list and the audited close).
- **Gaps for later waves:** notifications of completion (Wave 7, FIX-VS-010 proves `WORK_COMPLETED` in-app); payment (Wave 6; no payment is created in this run); the sign-off screen (Wave 7; the server sign-off is FIX-HO-014's); scope-change approval (FIX-VS-006); the Operations workbench (Wave 8, OD-W5-02 option B).
- **Observations (no product change made):**
  - O-2: the two needs-person records (`CREATION_NEEDS_PERSON`, `VISIT_NOT_REACHED`) are not reachable by any route sequence: `SERVICE_OPEN_WORK_ORDER_EXISTS` needs a work order in `IN_PROGRESS` whose assignment was taken over, and the takeover is refused while the visit is under way (`VISIT_UNDER_WAY`); `VISIT_NOT_REACHED` needs an arrival event with no reached live appointment. FIX-SVC-007 proves both with a port stand-in; 8d asserts the slice left none.
  - O-3: the stranded close takes its reason from the provisional list of OD-SVC-003-03 option D, which every environment composes, so the Staging run can close with the same code; the domain's fail-closed refusal with no list (`SERVICE_CLOSE_REASONS_UNCONFIGURED`) is not reachable in any deployable and is not part of this proof (FIX-SVC-005's matrix covers it).
  - O-4: a refused completion has no "resolved" mark: the record stays as history after the technician completes (2g asserts one record); the resolution is the activated version and the completion. Option B's Operations surface would carry a resolution.
  - O-5: the assignment end publishes no event and writes no audit row (Fulfillment `NO_EVENT`); its trace is the assignment row (`ended_at`, `end_reason`) and the consumer's claimed operation (8a).

## 8. Part 2 checklist (not built here)

1. Staging identities (a homeowner, two technicians of two companies, the named engineer with the second factor), the arrived technician of FIX-VS-004 Part 2, the policy versions of FIX-VS-004 Part 2, and either the founder's completion-evidence list (OD-W5-08) or the recorded unconfigured refusal.
2. The technician app completes the journey on a throttled connection (accept, finding, scope with price, start, task, part, evidence upload, completion), including the offline queue and Sync Center; the homeowner browser reads each state. Browsers: the FIX-VS-004 Part 2 set (desktop Chrome and a phone-width Chrome) unless the lead names others.
3. Completion with evidence missing is refused on Staging.
4. The forced-failure run: completion refused with no version, reaching the named engineer's list; and a request cancelled mid-work, whose stranded work order the engineer closes with a code of the provisional list (OD-SVC-003-03 option D). Each recorded with actor, time and outcome.
5. After completion the technician app shows no customer data for the job.
6. Cleanup of the synthetic records; nothing real retained.

**Owner and lead inputs Part 2 needs:** the OD-W5-08 list (or acceptance of the refusal proof), the named engineer.

## 9. Evidence

Run on `claude/project-thread-0pipx8` against PostgreSQL 16 and Redis 7.

- `apps/api/src/vs-005-service-execution.integration.test.ts`: 19 tests, 19 passed, seven green runs of about 30 seconds each (five before and two after the hand-breaks), then four more after the review fix round (tests about 24 seconds; the real worker restarted four times).
- The evidence table (`VS005_EVIDENCE_FILE`): about 130 recorded steps (the count varies by a few with the worker's timing; one run: 54 successful calls, 61 refusals (each with its exact code and a correlation id with no outbox row), 15 worker, fixture and governance steps). Actors: homeowner, other homeowner, stranger, anonymous, four technicians of two companies, the named engineer, Trust & Risk's two people, the worker's two consumers.
- `@fixora/api` lint and typecheck green on the new file; `tests/architecture` suite: 36 tests passed.
- No production file changed.

## 10. Part 2 addendum: Part 2a, the local two-browser journey (built 2026-12-01)

**Scope:** the FIX-VS-004 Part 2a precedent (founder round 20, D-1 and D-12; FIX-VS-004 plan section 9): the journey of section 8 in the real homeowner and technician screens on the local stack, **no mocked server**, before the Staging run. Built together with FIX-VS-006 Part 2a as one spec on `req/FIX-VS-005-006-part2a`, on top of `6a4a3aced`. Proof work only: no route, contract, migration, permission, event, policy definition or product behaviour changes. **Status stays `IN PROGRESS`**: Part 2b (Staging) follows.

### 10.1 Understanding (facts read on `5030683d7`)

- The E2E composition (`apps/api/src/test-support/e2e-server.ts`) runs the real Service Execution application and routes, the real completion policy adapter over Trust & Risk, the loopback object store and the Fulfillment consumers behind a switch (FIX-VS-004 P2a-5). It composed **no Service Execution consumer** (FIX-SVC-004 H-9): every earlier screen spec creates the work order through the staff route `POST /manage/work-orders`.
- Every screen of the journey exists and has its own unmocked spec: findings (`tech-007`), scope (`tech-008`), scope change (`tech-009`), evidence (`tech-010`), parts (`tech-011`), completion (`tech-012`), the offline queue and Sync Center (`tech-016`, `tech-017`), and the homeowner's work status, scope, change and completion pages (`ho-011`, `ho-012`, `ho-014` live specs).
- **No technician screen records a work task** (the technician app has no task screen; `recordWorkTask` is a route only). See 10.4.
- The homeowner's screens show no price by design (FIX-HO-011/012/014 allowlists), so the scope price (G-VS-005-1) is visible only to the technician.

### 10.2 Decisions (recommended options adopted)

| ID | Decision | Alternatives rejected |
| --- | --- | --- |
| P2a-1 | One serial spec for both requirements, `tests/e2e/src/specs/vs-005-006-service-execution.spec.ts`, seven tests on ONE work order (the two journeys share it: the scope changes need started work, completion ends it). Contexts: one Homeowner (the request's creator) in the homeowner app, one Technician in the technician app; the named engineer as a staff principal on the real `/manage` routes | Two specs (the scope changes would need a second visit and repeat the first half) |
| P2a-2 | It runs in the `chromium` project after `vs-004` (`vs-` sorts last), no config change; it retires the completion-evidence and scheduling fixtures and switches both consumer sets off in `afterAll` | The `technician` project (needs a config entry; `vs-004` set the precedent) |
| P2a-3 | Named stand-in S1, `seedVisit`: the request, offer and technician seeded through the control server, then accept and visit time through the real routes. Booking, matching and dispatch are FIX-VS-004's proof | Re-running the FIX-VS-004 booking (doubles the run, proves nothing new here) |
| P2a-4 | Named stand-in S2, `POST /service/consumers` (new, test-only): the worker's Service Execution consumers, composed as `fixora-worker` composes them (`createServiceWorker` with the outbox and a Fulfillment lookup port on the decision pool), fed by the in-process dispatcher, off by default; switched on with the Fulfillment consumers for this journey, so the work order comes from `TECHNICIAN_ASSIGNED` and the assignment ends on `WORK_COMPLETED` as on Staging | The staff route for the work order (would not show the worker's creation) |
| P2a-5 | Named stand-in S3: the completion-evidence version is the control fixture (one after-work photo, the FIX-SVC-002 review M4 test value, not OD-W5-08's list), activated only after the fail-closed refusal has been shown and listed for the engineer | Activating it first (would skip the forced failure) |
| P2a-6 | Named stand-in S4: the task through the real technician route under the technician's own token (no screen exists, 10.4) | Skipping the task |
| P2a-7 | Throttle and offline: the findings leg runs on Chromium's own network emulation (DevTools protocol, 300 ms latency, 1.5 Mbit/s down, 750 kbit/s up); the second finding is saved offline (`context.setOffline`), the tab closes, the device comes back on the throttled link, the sign-in replays it once and the Sync Center lists it confirmed. The rest of the journey runs unthrottled (a whole throttled run is Part 2b's) | Throttling every step (5 s waits become flaky; adds nothing the leg does not show) |
| P2a-8 | The fixture price is entered on the scope screen (labor 125.50 USD; G-VS-005-1 as amended provisionally); the homeowner's pages are asserted to show no amount | |

### 10.3 Test matrix (section 8 items to tests)

| Item of section 8 | Test (title begins) | What the people see, asserted |
| --- | --- | --- |
| 2 the arrived technician; the work order | "1." | the homeowner's `listWorkOrdersOfRequest` lists one `CREATED` work order made by the consumer; the engineer's `createWorkOrder` answers 200 with the same id and no event (OD-W5-02 fallback); Technician "Marked en route. Fixora confirmed it.", "Marked arrived. Fixora confirmed it."; Homeowner card `enroute`, then `arrived` with "The scope of work is not confirmed" |
| 2 accept, finding, offline queue, Sync Center (throttled) | "2." | "Job accepted and your review started.", "AI hypothesis: not a finding" beside, never containing, the finding; a double tap saves ONE finding; offline: "Kept on this device, not sent yet", no request sent; after the tab closes and the sign-in, ONE replay, Sync Center "Finding saved. Fixora confirmed it.", nothing waiting; both findings `TECHNICIAN_CONFIRMED`; the homeowner's findings read 403 before completion (FIX-HO-014 D-2) |
| 2 scope with price, start | "3." | the review shows "$125.50"; "Scope confirmed. Fixora confirmed it."; the server's V1 price 12550 USD; Homeowner "The scope of work is confirmed" (arrived card kept), scope page "Version 1" with the words and no amount; "Work started."; Homeowner "Work in progress", the arrived card gone |
| 2 task | "4." (with FIX-VS-006) | S4: `recordWorkTask` under the approved V2, 200, `work_task_completed`; under the superseded V1 409 `SERVICE_SCOPE_APPROVAL_REQUIRED` |
| 2 part, evidence, completion | "6." | "Part recorded. Fixora confirmed it."; the photo from the screen through the upload slot, the loopback store and the attach, "Photo attached. Fixora confirmed it."; "Work completed. Fixora confirmed it." with one POST; Homeowner "The work is recorded as complete", the completion page lists both findings and the part, labelled apart from the diagnosis, no amount |
| 3 completion with evidence missing refused | "6." | with the version active and no photo: the screen "Still needed: photos of after work." and no completion control; the direct call 422 `SERVICE_COMPLETION_CONDITIONS_NOT_MET`, still `IN_PROGRESS` |
| 4 forced failure (no version) reaches a person | "6." | the screen `CONDITIONS_UNCONFIGURED`, no completion control; the direct call 422 `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`; the engineer's `GET /manage/refused-completions` lists it (`NO_ACTIVE_VERSION`) |
| 5 no customer data after completion | "7." | the assignment ends (`live_assignments` 0, the consumer); every technician read of the work order 403; scope, findings, completion and brief screens refuse ("The findings of this job are not available to you", `brief_unavailable`); no finding, scope or part words on the page; My jobs no longer lists the job |
| correlation per hop | every test that writes | each hop's correlation id (the browser's answer header, a staff or route answer's `meta`) read back through `/rows/by-correlation`; the table is printed at the end (10.5) |

### 10.4 Findings (product gaps, not fixed here)

- **G-P2a-1: no technician screen records a work task** (decided 2026-12-02: new row FIX-TECH-022, built in pull request #631; Part 2b uses the screen, item 6 of 10.6). The route `recordWorkTask` exists (FIX-SVC-003) and Part 1 proves it; no technician-app screen calls it (the app's job screens are brief, findings, scope, scope change, parts, evidence, complete and visit time). Section 8 item 2 ("task" in the technician app) cannot be met on the screens; the journey uses the route (S4). For the owner: accept the route (the audited script) as the Staging evidence of the task, or ask for a task screen before Part 2b.
- No other step needed code: every other item of section 8 ran on the real screens and staff routes.

### 10.5 Completion record (Part 2a)

Files: the spec `tests/e2e/src/specs/vs-005-006-service-execution.spec.ts`; test-support only in `apps/api/src/test-support/e2e-server.ts` (the Service Execution worker composed and the `POST /service/consumers` switch); harness `tests/e2e/src/harness/fulfillment-fixtures.ts` (`setServiceConsumers`) and `index.ts`; `tests/e2e/README.md`; `scripts/exit-journey-no-mock.test.mjs` (the spec is named among the exit-journey specs); this section and FIX-VS-006 plan section 10. No pinned count moves; no production file changed.

Evidence on the branch (own database `fixora_vs006`, own ports; the web apps and `apps/api/dist/e2e` rebuilt; Chromium at `/opt/pw-browsers/chromium` through a scratch config, because the container lacks the pinned Playwright's own build; CI installs it):

- The journey alone, `--project=chromium`, `--trace off`: the first two runs failed on two assertions of the spec itself (the rejection-path record answers 201, not 200; the findings screen's refusal state has no `findings-absent` test id); fixed in the spec. Then six consecutive runs, each 7 passed in about 26 s (27 s wall).
- With `vs-001`, `vs-003` and `vs-004` in one `chromium` run (the local order; CI shards `chromium` in parts, so there the specs may run on different parts): 26 passed (51 s).
- The hops of one run: `technician_en_route`, `technician_arrived` (Fulfillment); `work_order_accepted`, `technician_finding_recorded` (throttled), `technician_finding_recorded` (offline replay), `scope_confirmed`, `work_started`, `scope_change_requested`, `scope_change_approved` (homeowner), `work_task_completed` (route), `scope_change_requested`, `scope_change_rejected` (homeowner), the path record and the engineer's confirm (no event), `part_installed`, `completion_evidence_attached`, `work_completed`; the engineer's `createWorkOrder` on the existing work order left no event.
- `eslint` and `tsc` on `tests/e2e` and on `apps/api` (`tsconfig.json` and `tsconfig.e2e.json`), `prettier --check` on every touched file, the no-mock scan (21 passed), `tests/architecture` (36 passed): all green.
- Review fix round (independent review approved with minors): each double-tap count now waits until the network is idle, so a late duplicate POST would be caught; the no-customer-words check runs on every refused screen; the price pattern is `125.50` and `145.50`, not bare numbers. Then three more runs, each 7 passed in about 30 s.
- Not run: the whole `chromium` and `technician` projects, CI (its first run of this spec), anything on Staging.

### 10.6 Part 2b checklist: what only Staging can prove (for the owner session)

1. Real Stytch sessions for the homeowner and technician, the named engineer through the audited script (`scripts/staff/staff-call.mjs`, second factor, recent sign-in), on the FIX-VS-004 Part 2 browser set (desktop Chrome and a phone-width Chrome).
2. The work order created by the Staging worker's `service-execution.technician-assigned` consumer over Redis, and the assignment ended by `fulfillment.work-completed` over Redis (here both are fed in process, S2).
3. The whole technician journey on a throttled connection on the phone-width browser, and a real dropped connection (airplane mode) for the offline queue and the Sync Center (here: Chromium emulation on the findings leg, P2a-7).
4. OD-W5-08: the founder's completion-evidence list activated through the approval flow, or the run proves the unconfigured refusal (here a fixture, S3); either way the refusal reaching `GET /manage/refused-completions`.
5. The second forced failure of section 8 item 4, not in Part 2a: a request cancelled mid-work, its stranded work order on `GET /manage/ended-assignment-work-orders`, closed by the engineer with a code of the provisional list.
6. The task: G-P2a-1 decided by the owner on 2026-12-02 (a new requirement row); FIX-TECH-022 (pull request #631) adds the technician's task screen `/jobs/{id}/tasks`, linked from the scope screen. On Staging the task is recorded on that screen under the approved V2 (`work_task_completed`, listed newest first), not through the route; the refusal under the superseded V1 stays a route call (the screen only ever sends the scope version the server names). Test ids for the run: `scope-tasks-link`, `task-description`, `record-task`, `task-result`, `task-text` (FIX-TECH-022 plan, hand-off H-1).
7. Each step recorded with actor, time and outcome; cleanup of the synthetic records.
