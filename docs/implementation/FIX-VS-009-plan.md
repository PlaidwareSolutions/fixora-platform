# FIX-VS-009 - Implementation Plan (Operations exception handling, Part 1)

**Requirement:** `docs/requirements/wave-8/FIX-VS-009.md` (Wave 8, sequence 24 of 30, P0; owner `operations`). **Review tier: HIGH** (section 1).
**Branch:** `claude/project-thread-jha3lg-b` from `origin/main` (2026-12-02).
**Delivery in two parts (as FIX-VS-003 to FIX-VS-005):** Part 1, the server-side proof in CI against real PostgreSQL and Redis. It is built in two steps on this branch but **merges whole** (operating model section 13.5): step 1a proves every leg the merged code can carry; step 1b adds the resolution legs of the three named sources once FIX-OPS-006 (manual actions with recorded input; row added by pull request #645, decision record `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-ops-002-4-manual-action-input.md`) merges. The pull request opens when step 1b is built. Part 2, the browser and Staging run behind Cloudflare Access (section 8 is its checklist; it needs FIX-SEC-005 Part 3, FIX-OPSW-006 and the OD-W8-13 owner actions). **The requirement stays IN PROGRESS after Part 1**; Part 2 sets DONE.
**Decision rule:** the owner's standing rule (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible). No founder, legal or commercial value is set or invented; every policy version in the proof is a test fixture authored through Trust & Risk's own commands by two staff members (OD-W8-04 B; the FIX-VS-004 shapes).
**Dependencies (the FIX-VS-004 R1 reading):** the requirement's precondition "every dependency is DONE" gates Part 2 and DONE, not Part 1. Part 1 builds now under the parallel-lanes decision of 2026-12-01 (operating model section 13) because it proves only merged code: FIX-OPS-004 Part A1 (the intake; Part A2, `TimelineProjection`, is not merged), FIX-OPS-002 Part 2 (the manual actions), and, for step 1b, FIX-OPS-006. FIX-OPS-004, FIX-OPSW-006, FIX-SEC-005 and FIX-OPS-006 must be DONE before Part 2.

## 1. Tier

HIGH. Unlike FIX-VS-005 (STANDARD, one domain's own journey), this slice proves one domain's staff changing other domains' records through a manual action. Part 1 adds integration suites and this plan only (no route, command, consumer, migration, permission or event), but the slice proves staff authority over other domains' records through a manual action, a section 13.3 HIGH trigger (authorization and audit across domains). Three review lenses: authorization and duty, exactly-once and failure semantics, evidence and data hygiene.

## 2. Understanding (facts read on `main`, 2026-12-02)

- **Intake (FIX-OPS-004 Part A1, merged):** the worker's Operations case intake consumes `MANUAL_DISPATCH_REQUIRED` (kind `DISPATCH`, subject `SERVICE_REQUEST`), `CREDENTIAL_REJECTED` and `CREDENTIAL_EXPIRED` (kind `CREDENTIAL`, subject `TECHNICIAN` or `CONTRACTOR`), `NOTIFICATION_FAILED` with `escalate` (kind `NOTIFICATION_FAILURE`, subject `NOTIFICATION`) and `SAFETY_ESCALATED` (kind `SAFETY`). One case per subject and kind (OD-W8-14 A); every signal is recorded; the case is routed to its queue in the creating transaction (`QueueRouting`). `apps/worker/src/operations-intake.integration.test.ts` proves each signal from an appended envelope; FIX-VS-010 test 4 already proves `NOTIFICATION_FAILED` from the real worker through to an `ops_agent` resolving the case; nothing proves the dispatch and credential sources from their producers' commands.
- **Manual actions (FIX-OPS-002 Part 2, merged):** three kinds with ports: `DISPATCH_TAKEOVER` (Fulfillment `takeOverServiceRequest`, `SERVICE_REQUEST`, only from `ASSIGNED` or `SCHEDULED`), `REJECTION_PATH_CONFIRM` and `WORK_ORDER_STAFF_CLOSE` (Service Execution, `WORK_ORDER`). Propose, authorize, execute; the claim (`EXECUTING`) commits before the port call; `APPLIED` -> `SUCCEEDED`, a non-retryable owning refusal -> `REJECTED` with the owning code; a timeout or unknown answer leaves it `EXECUTING` (`MANUAL_ACTION_PORT_TIMEOUT_MS`). `ops_agent` holds the three keys (founder round 34); execute also needs the owning key and a recent sign-in.
- **Gap found while planning (decided 2026-12-02, G-OPS-002-4 A):** the three named sources are resolved by commands that need input (Fulfillment `assignTechnician` names a technician; Supply `verifyCredential` / `rejectCredential` take a decision; a failed notice needs a re-send). No kind carries input, so no manual action can resolve them today. FIX-OPS-006 adds them; FIX-VS-009 depends on it.
- **Setup:** the worker runs from `apps/worker/dist` (`pnpm build` first); the dispatch source needs the FIX-VS-004 fixtures (policies, property, diagnostic case, a region with no coverage).
- **Test harness:** `startIdentityApi` composes the real Operations routes with the real ports (`switchablePorts`: each port replaceable per kind and counted, FIX-OPS-005 D-9) and an optional port timeout.

## 3. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One suite `apps/api/src/vs-009-operations-exceptions.integration.test.ts` over `startIdentityApi` (real pipeline, real `Authorizer`, real Fulfillment, Supply, Engagement and Operations applications) and a real `fixora-worker` child process over real PostgreSQL and Redis (the FIX-VS-005 shape), under `pnpm test:integration` | A worker-only suite (no staff routes) |
| D-2 | Sources from real producers | `MANUAL_DISPATCH_REQUIRED`: the staff matching route on a request with no eligible candidate (reason `NO_ELIGIBLE_CANDIDATE`, the FIX-VS-004 fixtures with a service region no technician covers). `CREDENTIAL_REJECTED`: a technician submits a credential, an `ops_agent` (not the submitter) starts verification and rejects it through the Supply staff routes. `NOTIFICATION_FAILED` with `escalate`: the FIX-VS-010 test 4 path (email off, in-app only; the channel stand-in records `FAILED_PERMANENT` as the `engagement.send-notification` actor, the worker's `RetryDelivery` ends the notice `FAILED_FINAL` with `escalate: true`); the stand-in is a named exception to "the producer's own command", as in FIX-VS-010. The first failure (`escalate: false`) is skipped by the intake (`NO_PERSON_NEEDED`) | Envelopes appended by the test (already proved by FIX-OPS-004); the worker matching job (needs `FULFILLMENT_MATCHING_ENABLED` and the wired matching harness for no gain) |
| D-3 | One case per source | Each source opens exactly one case in its queue, with one signal record and one `OPS_CASE_CREATED`. The correlation id is the producing request's for the route-produced sources (dispatch, credential) and the worker job's for `RetryDelivery` (notification); each reaches the case's audit and outbox rows | |
| D-4 | Duplicates | Redelivery through the real pipeline (the FIX-VS-005 D-7 technique): the same event as a new job and with the processed marker deleted (the intake answers `ALREADY_RECORDED`): one case, no second `OPS_CASE_CREATED`. A second failure of the same subject: a second credential of the same technician rejected (one `CREDENTIAL` case, two signal records). Not for the notification (`FAILED_FINAL` is terminal; one notice escalates once) nor the dispatch (needs an assign then a takeover; deferred to step 1b, where the assign exists) | One delivery only |
| D-5 | A person takes the case | An `ops_agent` (synthetic) assigns the case to themselves through `POST /manage/ops/cases/{caseId}/assignment` with `expected_version` and `assignee_user_id`; the case moves `OPEN -> ASSIGNED`, audited | |
| D-6 | Refused action (Part 1a) | On the `DISPATCH` case: `DISPATCH_TAKEOVER` proposed, authorized and executed against the request, which is in `MANUAL_DISPATCH` (not `ASSIGNED` or `SCHEDULED`): Fulfillment refuses `409 FULFILLMENT_INVALID_STATE_TRANSITION` (non-retryable), the action is `REJECTED` with that code, the reason taken from `STAFF_TAKEOVER_REASONS`, the request row and its version are unchanged, no Fulfillment event, the case stays open and shows the refused action in its history | A fake refusing port (would not prove the owning rule) |
| D-7 | Timeout (Part 1a) | The `DISPATCH_TAKEOVER` port replaced through the harness's `operationsPorts.override(kind, port)` by one that never answers, with `operationsManualActionPortTimeoutMs` short: the action stays `EXECUTING`, the error-level log `operations manual action awaits reconciliation` is asserted in the API's memory sink (the unresolved counter is not observable: the harness passes no telemetry), nothing in Fulfillment changes; restoring the port does not resume it (a person reconciles, G-OPS-003-3). FIX-OPS-005 D-9 (d) proves the timeout on a fake target; this leg adds a real `MANUAL_DISPATCH` request | Wiring telemetry into the harness (a harness change for one counter) |
| D-8 | Forced failure of the owning command | D-6 is the forced failure on the slice's own case (acceptance criterion 3); Part 1b adds a credential decision refused because the credential moved between proposal and execution (`VERSION_CONFLICT`, record unchanged) | A database fault (proves the platform, not the rule) |
| D-9 | Resolution legs (step 1b, after FIX-OPS-006) | `DISPATCH`: a `DISPATCH_ASSIGN` action (input `assignee_technician_id`, a reason from Fulfillment's dispatch escalation list) naming an eligible technician; the request assigned through Fulfillment's own command; the case resolved. `CREDENTIAL`: a `CREDENTIAL_VERIFY` or `CREDENTIAL_REJECT` action (target `CREDENTIAL`, input `credential_version`) through Supply's own command; the case resolved. `NOTIFICATION_FAILURE`: **no re-send kind exists** (OD-W7-19 A stands; gap G-OPS-006-1, raised by FIX-OPS-006): the case is resolved by the person with a recorded reason and no action, as FIX-VS-010 test 4 does; the completion record names G-OPS-006-1. Each action audited in both domains, the owning event once | Resolving the dispatch and credential cases without an action (would not meet the exit gate) |
| D-10 | Authorization | Each actor through its own session. Negative: a homeowner, a technician and a contractor administrator on the case and action routes (403, nothing written); a stale sign-in on execute (401 `AUTH_RECENT_SIGN_IN_REQUIRED`, the FIX-OPS-005 not-recent session). The "without the owning key" case needs a `WORK_ORDER` target (`ops_agent` lacks `work-order.rejection-path.confirm`) and is already proved by FIX-OPS-002 Part 2; it is not repeated here | A fixture role (a test-only role would prove the fixture, not the product) |
| D-11 | No table edits | The only rows the suite writes directly are the synthetic identities and their platform role assignments (the harness's `activeUser` and role helpers, as every staff suite; the identity domain has no staff-onboarding command in CI); policy versions are authored by Trust & Risk commands by two staff members; the redelivery fault injection of D-4 (deleting the processed marker, making the outbox row due again) is a named test-only edit, as in FIX-VS-005; every state change after setup is a command through a route or the worker; a final check compares each touched record's audit trail with its commands | |
| D-12 | Evidence | Every step recorded by `act()` or `note()` (number, scenario, step, actor, operation, status, code, outcome, time, correlation id), printed by the last test and written to `VS009_EVIDENCE_FILE` when set (the FIX-VS-005 D-10 shape); each step's correlation id is also asserted in the API's request log line (the harness's memory sink) | |
| D-13 | Status | Part 1's pull request moves the requirement from READY to IN PROGRESS. Part 2's pull request sets `**Status:** DONE` in its own diff, writes the ledger row "completed by pull request #N" and runs `node scripts/reconcile.mjs --sync` (owner decision 2026-11-29, which supersedes the requirement's "DONE only by the reconciliation after merge") | |

## 4. Acceptance criteria to tests

| Criterion | Test | Part |
| --- | --- | --- |
| CI run of every confirmed source passes, including duplicate delivery and a refused action | D-2 to D-7 for the three sources (intake, duplicates, take, refused takeover, timeout); D-9 resolutions | 1a and 1b |
| Staging run through the Operations screens with real sign-in behind Cloudflare Access | not here (section 8) | 2 |
| A forced failure of the owning command leaves the record unchanged and the action `FAILED` or `REJECTED`, visible to the person | D-6 (and D-8 in 1b); the history read shows it | 1a, 1b, again in 2 |
| Completion record lists sources proved, sources handed on, staff-script legs retired | section 7 now; the record at Part 2 | 1 and 2 |

## 5. Open decisions and gaps (nothing invented)

| ID | State here |
| --- | --- |
| OD-W8-04 | Duties as built (`STANDARD` for the three kinds); FIX-OPS-006 sets the new kinds' duties from OD-W8-04 and OD-W8-17 |
| OD-W8-13 | Owner actions for Staging (hostname, Cloudflare Access, allow-lists): Part 2 only |
| OD-W8-14 | Decided A: one case per subject and kind (D-4 proves it) |
| OD-W8-27 | Part 2: no staff-script step for legs whose screens exist |
| G-OPS-002-4 | Decided A (2026-12-02): FIX-OPS-006; Part 1b waits for it |
| OD-W8-04 B | Policy-version approval is a two-person duty: the fixtures are authored and approved by two staff members |
| G-OPS-002-5 | Decided B (founder round 34): `ops_agent` holds propose, authorize and execute; the basis of D-5 and D-10 |
| G-OPS-006-1 | No notice re-send kind (OD-W7-19 A stands): a `NOTIFICATION_FAILURE` case resolves without an action (D-9) |
| G-OPS-003-3 | A timed-out action waits for a person (D-7 proves it stays `EXECUTING`) |

## 6. Test matrix (Part 1a)

| # | Scenario | Expectation |
| --- | --- | --- |
| 1 | Matching finds no candidate | `MANUAL_DISPATCH_REQUIRED` once; one `DISPATCH` case in its queue |
| 2 | Staff rejects a credential | `CREDENTIAL_REJECTED` once; one `CREDENTIAL` case |
| 3 | A notice ends `FAILED_FINAL` (the FIX-VS-010 stand-in) | first failure skipped (`NO_PERSON_NEEDED`); `NOTIFICATION_FAILED` with `escalate` once; one `NOTIFICATION_FAILURE` case |
| 4 | Each event redelivered (new job; marker deleted); a second credential of the same technician rejected | one case each; the second credential's signal on the same case; no second `OPS_CASE_CREATED` |
| 5 | `ops_agent` takes each case | `ASSIGNED`, audited |
| 6 | Takeover on the `MANUAL_DISPATCH` request | `REJECTED` with `FULFILLMENT_INVALID_STATE_TRANSITION`; request and version unchanged; no Fulfillment event; case open; `GET /manage/ops/cases/{caseId}/manual-actions` shows it |
| 7 | Takeover port never answers | `EXECUTING`; the reconciliation log line; nothing changed |
| 8 | Negative actors (D-10) | refused, nothing written |
| 9 | Evidence table | every step has a correlation id; the API log line, the cases' audit and outbox rows carry it |

## 7. Sources proved and handed on (completion record draft)

- Proved in Part 1 (once 1b lands): `MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `NOTIFICATION_FAILED`. Intake-only in Part 1a: the three, plus the refused and timed-out action legs.
- Handed on: payment and claim exceptions (FIX-OPSW-008, 009; Wave 6 producers), `SAFETY_ESCALATED` (a safety case has no resolving manual action in Wave 8).
- Staff-script legs retired (hand-offs carried in): W3-C4 and W4-C3 (the interim script paths recorded as the Operations fallback of Waves 3 and 4) are replaced by the `DISPATCH` and `CREDENTIAL` legs (a matching failure and a credential rejection resolved by a person through a manual action); Diagnosis specification section 25 item 11 ("Ops fallback exists") is met by the case and manual-action path once a diagnosis-side source has one (`HUMAN_REVIEW_REQUESTED` has no resolving kind in Wave 8: handed on and named in the completion record). The full list is confirmed at Part 2 (OD-W8-27).

## 8. Part 2 checklist (Staging; for the owner session)

1. Owner actions OD-W8-13 done (hostname, Cloudflare Access, allow-lists); FIX-SEC-005 Part 3 live.
2. Synthetic Staging identities: a homeowner, a technician with a credential to reject, an `ops_agent` with two factors, a second staff member where a duty needs one.
3. Each Part 1 scenario through the Operations screens (queue dashboard, case, manual action) with real sign-in; no staff-script step where a screen exists.
4. A forced failure of the owning command, visible to the person on the action history.
5. `QueueRouting` and `TimelineProjection` on Staging (requirement, Background Jobs): the case routed to its queue and the case's steps on the unified timeline; `TimelineProjection` is FIX-OPS-004 Part A2, its gate.
6. Evidence: correlation ids through the API log, the audit and outbox rows. The run sheet (`docs/runbooks/vs-009-staging-run.md`) is a Part 2 deliverable: steps, identities and the clean-up of the test data.

## 9. Completion record

Filled in when Part 1 is built whole. Step 1a built on 2026-12-02 (`apps/api/src/vs-009-operations-exceptions.integration.test.ts`, 9 tests, section 6 rows 1 to 9, passing locally). Build notes for the record:

- The technician role holds no `credential.submit`: the company's contractor administrator submits the credential for the technician; an `ops_agent` (not the submitter) starts verification and rejects it.
- The `ops_agent` runs the staff matching route (it holds `dispatch.match`). No technician is onboarded to ACTIVE and the company has no service zone, so matching answers `NO_ELIGIBLE_CANDIDATE`.
- The worker log names a skip without its reason: the suite asserts `skipped` and that no case, signal or event was written, for both `ALREADY_RECORDED` and `NO_PERSON_NEEDED`.
- The takeover reason is `TECHNICIAN_UNAVAILABLE` (from `STAFF_TAKEOVER_REASONS`); the stale-sign-in check uses a third takeover, executed afterwards with a recent sign-in so no action is left `AUTHORIZED`.
- Direct writes: the synthetic identities and role assignments, the trade reference row (as FIX-VS-004) and the D-4 fault injection. No harness or product change.
