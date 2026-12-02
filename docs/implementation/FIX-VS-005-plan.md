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
