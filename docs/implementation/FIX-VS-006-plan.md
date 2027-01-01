# FIX-VS-006 - Implementation Plan (Scope change approval end to end, Part 1)

**Requirement:** `docs/requirements/wave-5/FIX-VS-006.md` (Wave 5, sequence 23 of 23, P0; owner `service-execution`). **Review tier: STANDARD** (operating model section 13.3; reasoning in section 1).
**Branch:** `req/FIX-VS-006-part1`, on the FIX-VS-005 Part 1 branch (`f632b606`, which merges `origin/main` `eb40a1f9`).
**Delivery in two parts (as FIX-VS-005):** Part 1, the server-side proof in CI (this plan, built here). Part 2, the browser and Staging run with a forced failure (not built here; section 8 is its checklist). **The requirement is IN PROGRESS on `main` after Part 1 merges and DONE only when Part 2 completes it**: this branch sets `**Status:** IN PROGRESS` (the status gate of `scripts/progress-metrics.mjs` refuses READY once a FIX-VS-006 commit is on `main`) and runs `node scripts/reconcile.mjs --sync`; it never marks the requirement DONE.
**Decision rule:** the owner removed the plan-approval gate and asked for recommended options as defaults (2026-12-01). No founder, legal or commercial value is set or invented. Every policy VERSION in the proof is a test fixture authored through Trust & Risk's own commands (the FIX-VS-004 values); the two prices are the FIX-SVC-006 suite's test totals (section 5, G-VS-005-1).

## 1. Tier

STANDARD, not HIGH and not LIGHT. Part 1 adds one integration suite and this plan: no route, command, consumer, job, migration, permission, event, policy definition or production behaviour changes, so section 13.3's HIGH triggers (authorization, audit, money) are proved here but not changed. It is not LIGHT because it is the Phase G exit proof of a P0 row whose acceptance criteria are the suite itself, so one independent review pass is required, and four rules the suite claims to hold were broken by hand once each (section 6).

## 2. Understanding (facts read on the branch)

- Every dependency is on `main`: FIX-TECH-009 (the technician's request and the rejection path), FIX-HO-012 (the homeowner's approval status and decision), FIX-SVC-002/003 (the commands and the state machine), FIX-SVC-005 F-4 (the pending-change staff list), G-TECH-009-1 (the unconfirmed-rejection-path staff list), FIX-TECH-021 (the required price). FIX-VS-005 is on this branch, not yet DONE (requirement precondition; Part 2's concern).
- **Chain:** `IN_PROGRESS -requestScopeChange-> SCOPE_CHANGE_PENDING`; then `-approveScopeChange-> CUSTOMER_APPROVED -resumeApprovedWork-> IN_PROGRESS` in ONE transaction (FIX-SVC-002 D-8), or `-rejectScopeChange-> CUSTOMER_REJECTED`, where the technician records `RESUME` or `CANCEL` (`POST /technician/work-orders/{id}/rejection-path`) and a person confirms (`POST /manage/work-orders/{id}/rejection-path/confirm`): `RESUME -> IN_PROGRESS` under the last authorised scope, `CANCEL -> CANCELLED` (OD-W5-06 option A).
- **Request:** `requestScopeChangeV2` appends the proposed version (V2, based on the authorised V1, with its price) and the `PENDING` change in one transaction; a second while one is pending is `409 SERVICE_SCOPE_CHANGE_PENDING`; the retired unpriced route is `409 SERVICE_PRECONDITION_NOT_MET` (`PRICE_REQUIRED`).
- **Decision (OD-W5-05 option A):** `POST /work-orders/{id}/scope-changes/{changeId}/approve|reject` with `expected_version` (the CHANGE's version) and `proposed_scope_version_id`; only the request's creator, with a recent sign-in (route `recent`); invariant 4: another change version or proposed version, or a base that is no longer the authorised scope, is `409 SERVICE_SCOPE_VERSION_STALE`; the work order and the change are each compare-and-set (`VERSION_CONFLICT`); one audit row (`work-order.scope-change.approve|reject`, with change id, version and decision).
- **Invariant 3:** a task is written only in `IN_PROGRESS` (`409 SERVICE_WRITE_NOT_ALLOWED_IN_STATE` while pending or rejected) and only under the current authorised version (`409 SERVICE_SCOPE_APPROVAL_REQUIRED`); a part naming a task of a superseded version is refused the same way.
- **Invariant 2:** `service.scope_versions` is append only (database trigger); an approved change names its proposed version.
- **Events:** `SCOPE_CHANGE_REQUESTED` v1, `SCOPE_CHANGE_APPROVED` **v2** (with `approved_total`, FIX-SVC-006), `SCOPE_CHANGE_REJECTED` v1 (no amount). The rejection-path record and confirm publish nothing. The worker composes Commerce's `commerce.scope-change-approved` consumer, which applies nothing in Wave 5 (`nothingToApply`, answers `skipped`).
- **Background job:** `StaleScopeChangeReminder` is not built: `SERVICE_JOBS_NOT_BUILT.StaleScopeChangeReminder` in `domains/service-execution/src/application/commands/deferred.ts` (OD-W5-06 option A, no expiry, no automatic outcome; `STALE_SCOPE_CHANGE_AFTER` is `unresolved('OD-W5-06')`), held to the manifest's `jobs` by `deferred.test.ts`, and the worker schedules no Service Execution job. That registration is the proof that no reminder exists; the suite proves the behaviour (2c: after delivery the change stays PENDING with no other event).
- **A person (OD-W5-02 option A):** `GET /manage/pending-scope-changes` (rows with `liveness` `AWAITING_HOMEOWNER` and three frozen values) and `GET /manage/unconfirmed-rejection-paths` (`AWAITING_PERSON`), staff read key; nothing notifies the engineer (polled, `docs/runbooks/staff-script.md`).

No route, migration, contract, event, permission, system actor or ADR is needed.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One suite `apps/api/src/vs-006-scope-change.integration.test.ts` over `startIdentityApi` (real pipeline, real Customer & Identity `Authorizer`, real Fulfillment with the real policy adapter and candidate pool, real Service Execution) and a real `fixora-worker` child process over real PostgreSQL and Redis. Setup copied from FIX-VS-005 (not refactored); no test-support change | A worker-package suite (no routes) |
| D-2 | Reaching work in progress | The FIX-VS-004 path, compact, twice (one work order per outcome): book, start-matching, generate-candidates, offer, accept, schedule, en route, arrive; then the worker's consumer creates the work order; accept, `confirmScopeV2` with the price, start, one task under V1 | Seeding rows (not end to end) |
| D-3 | Real versus fake | Real: everything in D-1, the dispatcher, BullMQ, the consumer runner, the Service Execution and Commerce consumers. Fake (the harness's): Supply's service-area and evidence ports, the step gate | |
| D-4 | Policy versions | Fixture versions through Trust & Risk's commands by two actors (technician compliance, matching, scheduling, booking blocks, eligibility freshness: FIX-VS-004 values). No completion policy (no completion in this slice) | |
| D-5 | Prices | V1 `LABOR` 125.50 USD, V2 `LABOR` 145.50 USD (the FIX-SVC-006 suite's totals) because the product refuses an unpriced scope (G-VS-005-1, cited, not re-raised). 5c pins where amounts appear | Sending no price (refused) |
| D-6 | Concurrency | Two approvals with the same change version. Without help the result depends on timing (a second request that starts after the first committed reads `IN_PROGRESS` and gets `SERVICE_INVALID_STATE_TRANSITION`), so the suite makes the overlap certain: it holds the work order row (`FOR NO KEY UPDATE`, which lets the commands' foreign-key checks pass) until `pg_stat_activity` shows BOTH requests waiting on the compare-and-set `UPDATE service.work_orders` and in the holder's own blocking chain (its `pg_backend_pid()`, read inside its transaction, followed through `pg_blocking_pids`: the first waiter waits on the holder, the second on the first waiter's tuple lock), so the worker child's sessions are never counted; then it releases. A holder that fails rejects at once (`Promise.race([isHeld, holder])`) instead of hanging. Exactly one `200` and exactly `409 VERSION_CONFLICT`; one `APPROVED` row, one event, one audit row. The sequential retry is asserted separately: exactly `409 SERVICE_INVALID_STATE_TRANSITION` (approve again, reject after approve) | Accepting either code |
| D-7 | Stale version | Approve with `expected_version + 1`, approve naming V1 as the proposal, reject with a stale version, and reject naming V1 on the second work order: each exactly `409 SERVICE_SCOPE_VERSION_STALE` with an unchanged fingerprint (work order, versions, changes, paths, tasks, parts, outbox, audit) | |
| D-8 | Unanswered change and rejection outcome | (a) After the worker has published `SCOPE_CHANGE_REQUESTED`, the change is still `PENDING`, has no other event, and is on the pending list as `AWAITING_HOMEOWNER` (OD-W5-06 A: no reminder, no expiry). (b) The rejection outcome OD-W5-06 decides: the technician records `RESUME`, the path is on the unconfirmed list as `AWAITING_PERSON`, the named engineer confirms, the work resumes under V1 and V2 stays refused. `CANCEL` is not exercised (O-3) | |
| D-9 | Authorization | Each actor through its own session. Non-entitled homeowners: a member of the creator's household (reads the change, `can_approve` false, decision refused) and another household; also the assignee, a colleague, another company's technician, a stranger: refusals `403 AUTH_FORBIDDEN`, byte-identical per route; a sign-in an hour old `401 AUTH_RECENT_SIGN_IN_REQUIRED`; anonymous `401 AUTH_REQUIRED`; the creator's unknown change id `404 SERVICE_SCOPE_CHANGE_NOT_FOUND`; same-actor forbidden versus unknown work order identical (5f); the staff lists refuse the homeowner and the technician | Re-proving the FIX-SVC-005 matrix |
| D-10 | Audit and the Commerce event | Request, approve, reject, path record and path confirm each leave exactly one audit row naming the actor; the decision's row carries the hop's correlation id. `SCOPE_CHANGE_APPROVED` v2 by the homeowner with `approved_total`; the real worker delivers it to `commerce.scope-change-approved`, outcome `skipped`; no Commerce payment or event | |
| D-11 | Evidence | Every step recorded by `act()` or `note()` (number, scenario, step, actor, operation, status, code, outcome, time, correlation id); the last test prints the table and writes JSON to `VS006_EVIDENCE_FILE` when set. 5a maps each successful hop's correlation id to exactly its events by that user; 5b: no refusal left an event or a work-order audit row. Synthetic data only | |
| D-12 | Status | IN PROGRESS on `main` after Part 1 (set in this branch, reconciled with `--sync`); DONE at Part 2, in the pull request that completes it | READY (refused by the status gate once a FIX-VS-006 commit is on `main`) |

## 4. Acceptance criteria to tests

| Criterion | Test | Part |
| --- | --- | --- |
| CI run passes for approval, rejection, stale conflict and concurrent approval | 2a (request), 2f + 2g (approval, resumed work), 3a to 3d (rejection, path, resume), 2e + 3a (stale), 2f (concurrent) | 1 |
| Business rule: no extra work without a current valid approval | 2b (pending: tasks and a part), 3b (rejected: tasks and a part before the path; a task after the path is recorded but before a person confirms it), 2g + 3d (`SERVICE_SCOPE_APPROVAL_REQUIRED` under a superseded or rejected version) | 1 |
| Business rule: every approved scope references an immutable version | 2g (the change names V2; versions with their prices and price lines byte-identical to before the approval; an UPDATE and a DELETE of the version and an UPDATE of its price line refused by the store: `DATABASE_CONSTRAINT_VIOLATION` whose cause is SQLSTATE 23514 on the `_append_only` constraint) | 1 |
| Business rule: test data; no price or payment | 5c with G-VS-005-1, 5d | 1 |
| Authorization: own sessions; non-entitled homeowner and colleague technician negative-tested | 2a, 2c, 2d, 3a, 3b, 3c, 5f | 1 |
| The approval event exists with its audit record; nothing in Wave 5 applies a payment adjustment | 2h, 3a, 3c, 5c | 1 |
| Background job: the stale reminder behaves as OD-W5-06 decides (off) | `deferred.ts` registration (section 2) and 2c | 1 |
| Staging run passes in both browsers for both outcomes | not here (section 8) | 2 |
| Forced-failure run reaches the fallback | 2c and 3c reach the named engineer's lists in CI; **the Staging run is Part 2** | 1 in CI; 2 |
| Completion record states how the payment-adjustment half is carried (W5-C6) | section 7 now; the completion record at Part 2 | 1 and 2 |

**The fourth box on 2027-01-01 (the case for a reviewer; the box stays unticked).** "The approval event exists with
its audit record; nothing in Wave 5 applies a payment adjustment."

- **For ticking it:** test 2h reads the one audit row of the approval and `SCOPE_CHANGE_APPROVED` with its approved
  total, and waits until the real worker has given the event to Commerce, whose consumer answers `skipped`; 2h and 5c
  find no Commerce payment and no Commerce event for the two jobs. All 20 tests passed in CI run 52978685468 on `main`
  at `a69a60279`.
- **Against ticking it now:** section 8, item 5, reads the same facts again on Staging. The sentence says "in Wave 5",
  and Commerce has been built since: `skipped` is the answer for a job without a payment. On a job with a payment the
  adjustment is FIX-VS-007's.
- **To decide:** whether the CI proof is enough for this box, or the Staging reading is part of it.

## 5. Open decisions and gaps (nothing invented)

| ID | State here |
| --- | --- |
| OD-W5-02 | Option A as built: the named engineer uses the two staff lists and the confirm route; nothing notifies the engineer (polled). Option B (Operations surface) due before invited users |
| OD-W5-03 | Decided A: every change needs the homeowner's approval; nothing auto-approves (2c) |
| OD-W5-04 (W5-C6) | Decided A, amended in part by round 18 (technician-confirmed prices). The payment-adjustment half is Wave 6 (FIX-VS-007); here Commerce receives the approval event and applies nothing (2h) |
| OD-W5-05 | Decided A: the creator only, recent sign-in (2d) |
| OD-W5-06 | Decided A: no expiry, no reminder, one pending change, the path recorded by the technician and confirmed by a person (2a, 2c, 3b, 3c) |
| OD-SVC-004-01 | Open: nothing ends the assignment after a confirmed `CANCEL`; not exercised (O-3) |
| OD-SVC-005-01 | Not exercised: no actor here is both the request's creator and its technician (the `FROZEN_CREATOR_IS_TECHNICIAN` row); FIX-SVC-005's matrix proves the refusal |
| **G-VS-005-1** (lead, for the owner; cited, not re-raised) | The requirement's "no price" rule predates OD-SVC-006-02 option B (FIX-TECH-021): every scope version, the changed one included, must carry a price. The suite sends two fixture prices; 5c proves the amounts appear only in the scope answers (`confirmScopeV2`, `requestScopeChangeV2`, the current-scope, history and approval-status reads), in `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (v2 `approved_total`), are only the fixture values, and that no payment exists. The amendment adopted provisionally on 2026-12-01 (FIX-VS-005 plan) applies here, and the requirement's rule is amended the same way |

## 6. Hand-breaks (run once each, then restored)

Each: a production rule changed, the packages rebuilt with `turbo run build --filter=@fixora/api... --filter=@fixora/worker...`, the suite run, the file restored with `git checkout` and rebuilt. Suite: 20 tests.

| Break | Rule changed | Tests red | Reading |
| --- | --- | --- | --- |
| H1 | `prepareWorkTask` no longer checks the task's version is the authorised one (`child-writes.ts`) | 2g and 3d (`expected [ 200, undefined ] to deeply equal [ 409, 'SERVICE_SCOPE_APPROVAL_REQUIRED' ]`: work under the superseded V1 and under the rejected V2 accepted); 5a, 5b by cascade | extra work without a current approval: caught |
| H2 | the decision's invariant-4 check keeps only the base test (change version and proposed version not compared, `work-order-operations.ts`) | 2e (the stale change version answered `409 VERSION_CONFLICT` instead of `SERVICE_SCOPE_VERSION_STALE`; the decision naming V1 then approved), 3a (the reject naming V1 answered `200`); 2f to 3d and 5a, 5b, 6 by cascade | a decision on a version the homeowner did not see: caught. The change's own compare-and-set still refuses a stale CHANGE version (defence in depth, O-2); nothing else refuses a stale PROPOSED version |
| H3 | the decision writes no audit row (`homeowner-commands.ts`) | 2f (`expected [] to have a length of 1`), 2h, 3a (`expected [] to deeply equal [ { … } ]`); 5b by cascade | an approval or rejection with no audit trail: caught |
| H4 | the pending-change staff list returns no rows (`queries.ts`) | 2c (`expected [] to deeply equal [ ObjectContaining{…} ]`); 5b by cascade (2c stops before its refusals) | an unanswered change that reaches no person: caught |

After restoring, two more green runs.

## 7. Covered and not covered (for the completion record)

- **Covered in CI:** request, approval and resumed work; request, rejection, the recorded path confirmed by a person and resumed work; extra work refused while pending, after a rejection and under a superseded or rejected version; four stale-version decisions; two overlapping approvals; immutability of the approved version; the audit trail of every request, decision and path; `SCOPE_CHANGE_APPROVED` v2 delivered by the real worker to Commerce, which applies nothing; no payment; cross-actor refusals and enumeration resistance; correlation of every successful hop to its events and actor; no address, change text or token in any log, worker output or the evidence record.
- **Fallback path used:** OD-W5-02 option A (the pending-change and unconfirmed-rejection-path staff lists, the confirm route).
- **How the payment-adjustment half is carried (W5-C6):** Wave 6, FIX-VS-007. This slice proves only that the approval event exists with its approved total and its audit row, and that Commerce's consumer applies nothing.
- **Gaps for later waves:** notifications of a pending change (Wave 7); the Operations workbench (Wave 8, OD-W5-02 option B); a reminder or expiry (OD-W5-06 option B, not decided).
- **Observations (no product change made):**
  - O-1: two approvals that do not overlap answer `SERVICE_INVALID_STATE_TRANSITION` to the second, two that overlap answer `VERSION_CONFLICT`; both write nothing. The suite proves each deterministically (D-6). A client must treat both as "re-read".
  - O-2: H2 shows the stale CHANGE version has a second layer (the change's compare-and-set) but the stale PROPOSED version has only the domain rule; a candidate for review, not a defect (the domain rule holds and is tested).
  - O-3: the `CANCEL` path after a rejection is not run here (`service-matrix.integration.test.ts` and the domain's `rejection-paths.integration.test.ts` prove it); with OD-SVC-004-01 open, a confirmed cancel leaves the assignment live.
  - O-4: the household member is refused by the `Authorizer` (no decision key), so this suite does not reach the command's own creator check; a co-owner who did not make the request (the case it guards) is proved by `service-routes.integration.test.ts`. Part 2 may add a co-owner.
  - O-5: a work order frozen in `CUSTOMER_REJECTED` with no recorded path is on neither staff list (register note under OD-W5-02); not exercised.

## 8. Part 2 checklist (not built here)

1. Staging identities (the creator homeowner, a household member, another household, two technicians of two companies, the named engineer with the second factor), the arrived technician of FIX-VS-004 Part 2 and its policy versions; FIX-VS-005 DONE (precondition).
2. Technician and homeowner browsers complete the cycle in both outcomes: request with price, the homeowner sees both prices and approves (recent sign-in) and the work resumes; request, reject, the technician records the path, the engineer confirms, the work resumes on the last approved scope. Browsers: the FIX-VS-005 Part 2 set unless the lead names others.
3. A stale-version decision in the homeowner browser (a second tab) conflicts and the screen re-reads.
4. The forced-failure run ending in the OD-W5-02 interim fallback: an unanswered change found by the named engineer on `GET /manage/pending-scope-changes`, and a conflict (two decisions, or a stale one) after which the engineer reads the state from the staff routes; each recorded with actor, time and outcome.
5. The approval event and its audit row read on Staging; no payment adjustment applied.
6. Cleanup of the synthetic records; nothing real retained.

**Owner and lead inputs Part 2 needs:** the named engineer, OD-SVC-004-01 if the `CANCEL` path is to be run.

## 9. Evidence

Run on `req/FIX-VS-006-part1` against PostgreSQL (database `fixora_vs006`) and Redis (database 5).

- `apps/api/src/vs-006-scope-change.integration.test.ts`: 20 tests, 20 passed; three green runs before the hand-breaks, two after, and three after the review fix round (about 23 seconds each, tests about 16 seconds).
- The evidence table (`VS006_EVIDENCE_FILE`): 112 recorded steps per run after the fix round (110 before it): 43 successful calls, 60 refusals (each with its exact code and a correlation id with no outbox or work-order audit row), 9 worker, fixture and governance steps. Actors: the homeowner (and the same person with an hour-old sign-in), a household member, another homeowner, a stranger, anonymous, four technicians of two companies, the named engineer, Trust & Risk's two people, the worker's dispatcher and its Service Execution and Commerce consumers.
- `@fixora/api` lint and typecheck green on the new file; prettier clean on both files; `tests/architecture` suite: 36 tests passed.
- No production file changed.

## 10. Part 2 addendum: Part 2a, the local two-browser journey (built 2026-12-01)

**Scope:** the FIX-VS-004 Part 2a precedent (founder round 20, D-1 and D-12): the cycle of section 8 in the real homeowner and technician screens on the local stack, **no mocked server**, before the Staging run. Built with FIX-VS-005 Part 2a as ONE spec on one work order; the shared understanding, decisions (P2a-1 to P2a-8), stand-ins (S1 to S4), files and runs are FIX-VS-005 plan section 10. Proof work only: no route, contract, migration, permission, event, policy definition or product behaviour changes. **Status stays `IN PROGRESS`**: Part 2b (Staging) follows.

### 10.1 Understanding (facts read on `5030683d7`)

- The technician's change screen (`tech-009`) requests a priced change, shows its status, and records the rejection path; the homeowner's change page (`ho-012`) shows the base and proposed words and lets only the request's creator answer, with a recent sign-in; the work status card on the request page follows the server's state (OD-W5-10 A).
- The homeowner's change page shows **no price**: its read goes through an allowlist of id, number, words and instant (FIX-HO-012), although `getCustomerApprovalStatus` serves `base_price` and `proposed_price`. See 10.4.
- The engineer's steps are staff routes only (OD-W5-02 option A): `GET /manage/pending-scope-changes`, `GET /manage/unconfirmed-rejection-paths`, `POST /manage/work-orders/{id}/rejection-path/confirm`.

### 10.2 Test matrix (section 8 items to tests of `vs-005-006-service-execution.spec.ts`)

| Item of section 8 | Test (title begins) | What the people see, asserted |
| --- | --- | --- |
| 2 approved: request with price, approve, resume | "4." | the Technician requests from the scope-change screen (labor 145.50, test data): "Change requested. Fixora recorded it.", "Waiting for the homeowner's decision"; while it waits a task is 409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`; Homeowner "A change to the scope of work is waiting for an answer", the change page shows the base and proposed words, Approve, then "Fixora recorded your approval of the change." (`scope_change_approved`, audit `work-order.scope-change.approve`); Homeowner "Work in progress"; Technician "Approved by the homeowner", "Current scope: version 2", the server's V2 price 14550 USD, `IN_PROGRESS` |
| invariant 3 on the screens' work order | "4." | a task naming the superseded V1 is 409 `SERVICE_SCOPE_APPROVAL_REQUIRED`; under V2 it is recorded (S4, the route) |
| 2 rejected: request, reject, path, engineer confirms, resume | "5." | a second change from the screen; the engineer's pending list holds it (`SCOPE_CHANGE_PENDING`, `AWAITING_HOMEOWNER`); Homeowner declines on the change page: "Fixora recorded that you declined the change." (`scope_change_rejected`, audit `work-order.scope-change.reject`), "The change to the scope of work was declined"; Technician "Rejected by the homeowner", records "continue" on the screen ("Your choice is recorded."; no event), "A person at Fixora has not confirmed it yet", `CUSTOMER_REJECTED`; the engineer's list holds it (`RESUME`, `AWAITING_PERSON`) and the engineer confirms (no event); Technician "Fixora confirmed it"; the current scope stays V2 (the last approved), `IN_PROGRESS`; Homeowner "Work in progress" |
| 4 an unanswered change found by the engineer | "5." | the pending list above, read while the change waited |
| 5 the approval event and its audit row; no payment applied | "4." | the approval hop's correlation id leads to `scope_change_approved` and the audit action; the Commerce consumer is not composed locally (Part 1 2h proves it applies nothing) |
| the work completes after both outcomes | "6.", "7." (FIX-VS-005) | completion on the screen, then no customer data for the technician |

### 10.3 Not in Part 2a (proven elsewhere, or Staging's)

- Item 3, a stale decision from a second homeowner tab: proven on the real server by `ho-012-scope-change-live.spec.ts` AC-2 (the conflict writes nothing, the page re-reads); not repeated here. Part 2b runs it in two tabs on Staging.
- The household member and another household (negative cases): `ho-012-scope-change-live.spec.ts` AC-1 and Part 1; Part 2b with the Staging identities.
- The `CANCEL` path: OD-SVC-004-01 open (O-3).

### 10.4 Findings (not fixed here)

- **G-P2a-2: the homeowner never sees a price on the change page.** Section 8 item 2 reads "the homeowner sees both prices and approves". Since G-VS-005-1 (adopted provisionally 2026-12-01) every scope version, the changed one included, carries the technician's price, and the server serves both prices to the creator (`getCustomerApprovalStatus`), but the FIX-HO-012 screen drops them by design (no price was decided for the homeowner when it was built). The journey asserts the page shows no amount. For the owner: either item 2 drops "both prices" (the homeowner approves the words; the prices stay test data the technician sees), or a homeowner price display is decided and built before Part 2b. Nothing invented here. **Decided 2026-12-02** (the recommended option under the owner's standing rule, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-2-change-price.md`): FIX-HO-022 shows both prices and the change between them on the homeowner's page; the journey now asserts them there and in the confirm state of the approval, in place of "shows no amount".
- G-P2a-1 (FIX-VS-005 plan 10.4): no task screen; the task after the approval and the refused one under V1 go through the route. Decided 2026-12-02: FIX-TECH-022 (pull request #631) adds the task screen; on Staging (Part 2b) the task after the approval is recorded on it under V2, and the refusal under V1 stays a route call (the screen sends only the scope version the server names).

### 10.5 Completion record (Part 2a)

As FIX-VS-005 plan section 10.5: the same spec and files, six consecutive green runs of 7 tests (about 26 s each), 26 passed together with `vs-001`, `vs-003` and `vs-004`; lint, typecheck, prettier, the no-mock scan and `tests/architecture` green. The hops of this requirement in one run: `scope_change_requested` (technician), `scope_change_approved` (homeowner), `work_task_completed` (route), `scope_change_requested` (technician), `scope_change_rejected` (homeowner), the path record and the engineer's confirm (no event). CI is the spec's first run outside this container.

### 10.6 Part 2b checklist: what only Staging can prove (for the owner session)

1. Real Stytch sessions; the approval and the rejection by the request's creator with a real recent sign-in (the step-up after 15 minutes on Staging, as `ho-012` AC-4 shows locally); the engineer through the audited script with the second factor.
2. `SCOPE_CHANGE_APPROVED` v2 delivered by the Staging worker to Commerce's `commerce.scope-change-approved` consumer over Redis, applying nothing (the local stack composes no Commerce consumer); the audit rows read on Staging.
3. Item 3: two homeowner tabs, one stale decision, the conflict and the re-read.
4. Item 4: the unanswered change left waiting long enough to be found by the engineer's polling (`docs/runbooks/staff-script.md`), and a conflict after which the engineer reads the state from the staff routes; each recorded with actor, time and outcome.
5. G-P2a-2: decided 2026-12-02, built by FIX-HO-022; on Staging the creator reads both prices and the change on the page before approving, and a household member reads none.
6. Cleanup of the synthetic records; nothing real retained.
