# FIX-TECH-012 - Phase 1 Plan and Implementation Record (technician: complete work)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-012.md` (Wave 5, sequence 13 of 23, P1; owner platform (client); app `apps/technician`). Review tier: **HIGH** for the server read of D-3 (a contract change to `GetCompletionEvidence` and a new optional method on the Service Execution policy port), **STANDARD** for the screen.
**Branch / worktree:** `req/FIX-TECH-012-complete-work`, `/Users/nawaz/projects/fixora-wt-tech012`, from `origin/main` at `6acb6c13` (FIX-TECH-010 merged).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set: the completion list's content (OD-W5-08) stays unsupplied and every test value is labelled test data.
**Server, contract, migration, permission, event:** three additive fields on an existing read (D-3): `can_complete_work`, `work_order_version` and `completion_check` on `CompletionEvidenceListResponse` (`GET /api/v1/technician/work-orders/{workOrderId}/evidence`, `getCompletionEvidence`), computed by `CompleteWork`'s own steps in its order with Trust & Risk's `previewPolicy` (nothing recorded). The Service Execution policy port gains an optional `preview` (the FIX-FUL-007 D-2 shape). No route, operation, permission, policy, event, migration or state is added. The E2E composition gains the real completion policy adapter and a control route that activates a FIXTURE completion version (test-only).

## 1. Understanding

The assigned technician opens `/jobs/:id/complete`, sees what completion needs and what is still missing as the server states it, completes the work, and sees the server's answer. Completion cannot be undone by the technician: the work order leaves `IN_PROGRESS` for `COMPLETED`, `WORK_COMPLETED` is published, and Marketplace Fulfillment's consumer ends the assignment, which closes the technician's access to the job's customer data (OD-W5-11 option A). The command exists (FIX-SVC-002 D-14, review M4; proved over HTTP by FIX-SVC-005). No read says whether completion would be accepted now or what is missing (F6), and D-3 adds that.

### 1.1 Facts from the code (base `6acb6c13`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **`completeWork`:** `POST /technician/work-orders/{id}/complete`, body exactly `{expected_version}`, `Idempotency-Key` required, permission `technician.work-order.progress`, errors: the command set plus `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` and `SERVICE_COMPLETION_CONDITIONS_NOT_MET` (both 422, not retryable). Answer 200 `WorkOrderCommandResponse` with the work order (`state` `COMPLETED`) | `apps/api/src/routes/service-execution.ts` (`technicianMove`); `openapi.yaml` | The screen sends the read's version and nothing else |
| F2 | **Check order of the command:** `asAssignedTechnician` (the actor is the work order's `ACTIVE` technician, the assignment is live: one 403), the operation claim, `expected_version` (409 `VERSION_CONFLICT`); then `moveTarget(..., 'completeWork')` (only `IN_PROGRESS`; else 409 `SERVICE_INVALID_STATE_TRANSITION`), before any decision is asked; then the evidence list; then `completionGate`: no policy port is `UNCONFIGURED`; `EvaluatePolicy` of `service.completion-evidence` with the verified counts per kind (no active version is `UNCONFIGURED`, any other failure 503 `SERVICE_PORT_UNAVAILABLE`); an answer about another policy is 503; `deny` with `*_EVIDENCE_SHORT` reasons is `NOT_MET` with `details.missing_kinds`, any other deny and `review` are `UNCONFIGURED`; `allow` reads the decided values (failure 503), parses the version label (failure 503) and builds the required minimums; then the domain rule `requireCompletionConditions` checks them again over the same evidence (an empty list is `UNCONFIGURED`, a shortfall `NOT_MET`) | `technician-commands.ts` `completeWorkCommand`, `completionGate`; `domain/state-machines/completion.ts` | D-3 runs the same steps in the same order |
| F3 | **What counts as evidence:** `UPLOADED`, `ACTIVE` (not being deleted) and verified (`countsAsEvidence`). The policy's context is the four counts and the work order id; its parameters are four minimums per kind; every minimum zero denies `CONDITIONS_EMPTY` | `completion.ts`; `policies/completion-evidence.ts` | The read states the server's counts, never the client's |
| F4 | **The decision is recorded:** `EvaluatePolicy` writes a Trust & Risk decision row (kept even when the command rolls back; FIX-SVC-005 m7). Trust & Risk also offers `previewPolicy`: the same checks, resolution and evaluation WITHOUT persistence, for a caller that gates nothing (ADR-0010 PE-22; FIX-RISK-002 D10; first used by FIX-FUL-007 D-2 behind an optional `preview?` on Fulfillment's port) | `domains/trust-risk/src/contracts/public.ts`; `marketplace-fulfillment/src/application/ports/policy.ts` | D-3 uses the preview, so reading the screen records no decision; the command stays the gate |
| F5 | **OD-W5-08 content:** option B is decided, the list's content has not arrived. In every deployed environment no version of `service.completion-evidence` is active, so completion refuses `UNCONFIGURED` today | `founder-decisions-needed.md` OD-W5-08; FIX-SVC-002 D-14 | The screen's normal state today is the fail-closed refusal (the requirement's precondition) |
| F6 | **`GetCompletionEvidence`** states `can_add_evidence` and `evidence_limits` (FIX-TECH-010 D-3) and nothing about completion. `GetWorkOrder` states the work order only. No read states whether `CompleteWork` would pass | `queries.ts` | D-3 |
| F7 | **After completion:** `WORK_COMPLETED` (payload ids, decision id, evidence ids, instant) through the outbox; Fulfillment's `fulfillment.work-completed` consumer ends the assignment (`WORK_COMPLETED` end reason), after which every Service Execution technician read and the brief route refuse with the one neutral 403 (FIX-SVC-004 D-10; FIX-SVC-002 D-23). The request stays `ASSIGNED` or `SCHEDULED`. Until the consumer runs, the reads still answer (G-TECH-012-1) | `FIX-SVC-004-plan.md` D-10; `queries.ts` `visibleWorkOrder` | "What happens next" is the server's: the answer's state, then the server's reads |
| F8 | **What follows for the homeowner:** OD-W5-09 option C: technician completion is the alpha's end state; the work order stays `COMPLETED`; sign-off is server-side only (a person at the homeowner's explicit instruction); no review window, no auto-close. The homeowner's status line shows the completed state (OD-W5-10 A, FIX-HO-011) | register OD-W5-09, OD-W5-10 | The screen says the work waits for the homeowner and promises no time, price or payment |
| F9 | **No checklist beyond evidence exists on the server:** OD-W5-08's governed list holds evidence minimums only; "no parts were used" has no record (G-TECH-011-2); work tasks have no read (G-TECH-011-4). None is a completion condition today | register | The checklist shown is the server's list of evidence minimums; nothing else is invented as a condition |
| F10 | **E2E composition:** Service Execution is composed with no policy port, so completion there always refuses `UNCONFIGURED`; the Trust & Risk facade allows decided values of the Fulfillment policies only. The Fulfillment consumers (`WORK_COMPLETED`'s among them) run in-process when a spec switches them on | `apps/api/src/test-support/e2e-server.ts` | The E2E composition gains the real adapter, the allowlist entry and a FIXTURE version route (test-only) |

### 1.2 Decisions the requirement depends on (Wave 5 register)

- **OD-W5-08 (decided B; content not supplied):** the screen states the server's list and the server's refusal. With no active version the screen shows the fail-closed refusal ("Fixora has not set up what completing a job needs yet"); it never says a person is looking at it, because a refused completion writes nothing (OD-W5-02 note of 2026-11-25). A waiver is not built (a person's recorded action, never the technician's).
- **OD-W5-09 (decided C with A's server side):** completion is the end state of the alpha; the screen shows no sign-off, no review window, no time.
- **OD-W5-11 (decided A):** access ends with the assignment, ended by Fulfillment from the event. The interim access period is none; the screen holds no customer data after the answer.
- **OD-W5-12 (decided A):** completion needs live server validation and is never queued. Nothing of this screen is kept on the device.
- **OD-SVC-002-02, OD-SVC-002-03:** the outcome codes and staff closure are not this screen's; the technician records no outcome.
- **G-TECH-011-2 to 4, G-TECH-010-1 to 4:** not closed here (F9); nothing on this screen depends on them.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route and entry | `/jobs/[requestId]/complete`, built only by a UUID-guarded `completePath`. **Entry:** "Complete the work" link on the scope screen, after the photos link, not while a send or re-read is in flight. **Links out:** the scope and photos screens of the same job and My jobs, below everything, only while nothing is in flight and the job is not completed | A link from My jobs (not asked) |
| D-2 | Finding the work order and reading | FIX-TECH-007's `findWorkOrder`, then `GetCompletionEvidence` (one read: the completion statement and its version; the evidence list is not shown here). **Not polled:** "Check with Fixora again" re-reads by hand (the statement changes by this person's own sends, a photo on the evidence screen, or a version activated by staff) | Polling; `GetWorkOrder` as well (it adds no statement the screen uses) |
| D-3 | **Server: what the evidence read states about completion (HIGH look)** | `CompletionEvidenceListResponse` gains two required fields. **`completion_check`:** `{status, missing_kinds, required_evidence}`, `status` one of `READY`, `NOT_NOW`, `CONDITIONS_UNCONFIGURED`, `CONDITIONS_NOT_MET`, `UNAVAILABLE`; `required_evidence` the governed minimums per kind with the server's own verified count (`{evidence_kind, minimum, verified_count}`); `missing_kinds` the kinds short of their minimum. **`can_complete_work`:** true exactly when the status is `READY`. **`work_order_version`:** the version the statement was computed for, from the same transaction (the `expected_version` the confirm sends; added during implementation so the screen needs no second read and the confirm state can name the exact version). Computed by a new `completionReadiness` beside `completionGate` that runs the command's own steps in its order (F2): the state rule (`moveTarget`) then the port, the policy, the decided values and the domain rule over the same evidence, each mapped to the status matching the command's answer (`SERVICE_INVALID_STATE_TRANSITION` -> `NOT_NOW`, `..._UNCONFIGURED` -> `CONDITIONS_UNCONFIGURED`, `..._NOT_MET` -> `CONDITIONS_NOT_MET`, `SERVICE_PORT_UNAVAILABLE` -> `UNAVAILABLE`). **The policy is previewed, not evaluated** (F4): no decision row, no audit row. The port gains an optional `preview`; absent, the status is `UNAVAILABLE` (fail closed, the FIX-FUL-007 shape). On a deny the decided minimums are stated when the values can be read (best effort, never a pass); on an allow they are required, as in the command. The actor checks are the read's own (`visibleWorkOrder` runs the command's technician and assignment checks); the version check passes by construction for the version the read states. True only for a technician viewer; staff `NOT_NOW` with no port call. Not a rule of the read: the command's answer stays final | A new read `GetCompletionReadiness` with a route and permission (more surface; the requirement names `GetCompletionEvidence`); `EvaluatePolicy` in the read (records a decision for every screen view); the client counting attached photos (a client rule) |
| D-4 | **The confirmation step** | Completion is consequential and cannot be undone by the technician, so the FIX-HO-012 precedent adopted on 2026-11-27 applies (the Client Experience Standard and the app specification say nothing against it): "Complete the work" opens an **in-place confirm state** (a labelled `section` with a heading naming the action) that says what follows; **nothing is sent until "Yes, complete the work"**; "Not now" closes it and returns focus to the button. The confirm state **closes by itself if what it names changes**: a re-read that names another work order, another work-order version, or `can_complete_work` no longer true closes it with a notice, and nothing is sent. Focus moves to the confirm heading on open and to the result on an answer | Sending on the first tap; a modal dialog (focus trap, the precedent is in-place) |
| D-5 | The send | One attempt per confirmed completion: an idempotency key made at the confirm tap, held in memory (a ref) with the body `{expected_version}` of the version the confirm named and the work order it was opened on. **Bound to its work order:** an answer naming another work order is not a confirmation. **"Try again"** re-sends the same key and body (a replay answers the stored outcome); offered only for an unknown or not-taken answer. **Leaving the screen** stops it: the request is aborted and no further step, state or report runs; a send already received may still complete at Fixora (stated). **Offline at the tap:** nothing is sent and it says so. Never queued (OD-W5-12 A) | A persisted intent in device storage (the screen keeps no job data on the device; a lost key on leaving is safe: a new attempt with a new key after a completion is refused by the version check) |
| D-6 | What is shown from what | **"Work completed. Fixora confirmed it."** only from a 200 answer whose work order is this attempt's and whose state is the server's `COMPLETED`; any other 200 is "may or may not". **What happens next** from that answer: the work waits for the homeowner, and this job's details close for you (OD-W5-09, OD-W5-11; no time, price or payment). The screen then shows no evidence list or other job data; "Check with Fixora again" re-reads, and the server decides what still shows (the neutral refusal once the assignment ended, F7). A refusal shows the server's reason by code; `CONDITIONS_NOT_MET` names the kinds the server named and re-reads | Showing the checklist after completion from the last read |
| D-7 | The checklist | "What completion needs", from `required_evidence` in the server's order: per kind the plain words (the FIX-TECH-010 words), "at least N", "Fixora holds M", and "Still needed" exactly for the kinds in `missing_kinds` ("Done" otherwise, only while the status is `READY` or `CONDITIONS_NOT_MET`). The screen never compares N and M itself. A link to the photos screen when a kind is missing | Parts "none" and tasks as checklist rows (not conditions, F9) |
| D-8 | Copy | No price, payment, earnings, review window or time (OD-W5-04, OD-W5-09). Each status in plain words (section 4). Every unknown outcome says "may or may not" | |
| D-9 | Accessibility and selectors | Its own polite live region `completion-live`; headings per region; links in a labelled `nav`; the confirm state is a labelled region whose heading takes focus; the result takes focus; axe on every state of both browser specs | |

None of D-1 to D-9 is a Constitution section 31 trigger. D-3 is three additive fields on an existing read under an existing permission inside one domain, and one optional method on the domain's own port implemented over an existing Trust & Risk facade method (the FIX-FUL-007 D-2 precedent: no ADR), with contract, tests and pins.

## 3. The outcome table (`settleCompletion` in `lib/completion.ts`)

| Answer | Outcome | Copy (gist) | Try again |
| --- | --- | --- | --- |
| 200, this work order, state `COMPLETED` | `completed` | "Work completed. Fixora confirmed it." + what happens next | |
| 200 otherwise | `unconfirmed` | "We could not confirm whether the work was completed" | same key |
| `SERVICE_COMPLETION_CONDITIONS_NOT_MET` | `not_met` (kinds) | "Fixora did not complete the work: it still needs ..." + re-read | no |
| `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` | `unconfigured` | "Fixora has not set up what completing a job needs yet" | no |
| 409 (version or state), stale | `changed` | "The job changed since this screen read it. Nothing was completed." + re-read | no |
| 403, 404 | `forbidden` | "Fixora did not let you complete this job" | no |
| key reused | `key_reused` | nothing was completed by this request | no |
| 400 | `invalid` | not accepted | no |
| 503 (`SERVICE_PORT_UNAVAILABLE` and others), rate limited, signed out, provider unavailable | `not_taken` | "Fixora could not take it right now. Nothing was completed." | same key |
| timeout, offline in flight, in progress, unreadable, `DATABASE_COMMIT_UNKNOWN` | `unconfirmed` | "may or may not" | same key |
| `API_ACTOR_NOT_REGISTERED` | `refused` | refused before any route | no |
| anything else | `failed` | "may or may not", with the support reference | same key |
| (offline at the tap) | `offline` | "You are offline, so nothing was sent" | |

## 4. Completability (rule 7)

| Server state (as the screen reads it) | What the screen shows and offers |
| --- | --- |
| No work order of the job in the person's lists | "Fixora lists no work order of this job for you." + Read again + links |
| `READY` (`can_complete_work` true) | The checklist (all done) + "Fixora says this job can be completed now." + "Complete the work" (opens the confirm state) |
| `CONDITIONS_NOT_MET` | The checklist with "Still needed" + "Fixora says this job cannot be completed yet: it still needs ..." + the photos link. No completion control |
| `CONDITIONS_UNCONFIGURED` | "Fixora has not set up what completing a job needs yet, so this job cannot be completed here. Contact your company or Fixora." No completion control (OD-W5-08 placeholder) |
| `NOT_NOW` | "Fixora does not offer completing this job right now. The scope screen shows where the job stands." No control |
| `UNAVAILABLE` | "Fixora could not check whether this job can be completed right now." + Check again. No control |
| Completed, assignment ended, suspended, foreign, unknown | The one neutral refusal: "This job is not available to you here." + Read again + links |
| An outage | The error state with the support reference and Try again; on a background re-read, the last view with a notice (and no control) |

## 5. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 Completion round-trips and publishes its event through the server | Browser, **unmocked** `tests/e2e/src/specs/tech-012-complete.spec.ts` (no `page.route`): the visit through the real Fulfillment routes, the work order by the real staff route, work started through the real routes, a FIXTURE completion version (test data: one after-work photo) activated through Trust & Risk's own commands, the photo attached through the real routes; the screen opened from the scope screen; the confirm state opens and NOTHING is sent (request count 0); "Not now" sends nothing; confirm sends exactly one `POST /complete`; "Work completed" only after the answer; the real read and the outbox rows of the request's correlation hold `WORK_COMPLETED` |
| AC-2 With evidence missing the server refuses and the screen explains what is missing | Unmocked: with the FIXTURE version active and no photo, the real read states `CONDITIONS_NOT_MET` with `AFTER` missing, the screen lists it as still needed and offers no completion control (no request sent). Unmocked: with no active version the screen shows the fail-closed refusal. Mocked: the command answering `NOT_MET` after a `READY` read (a photo removed in between) shows the kinds the server named. Domain integration and API integration (below) |
| AC-3 After completion the customer-data views close as the server decides | Unmocked: after completion with the Fulfillment consumers on and the outbox drained, the real Fulfillment row shows the assignment ended, the real evidence and brief reads answer 403, and the completion, scope and brief screens show their neutral refusals. Component: after a `completed` answer the screen renders no evidence list |
| D-3 server read | Domain integration `application.integration.test.ts`: the read states each status at the command's own step (before work `NOT_NOW`; no version `CONDITIONS_UNCONFIGURED`; short `CONDITIONS_NOT_MET` with kinds and counts; met `READY`), and in each case the command's answer agrees; a read records no decision; staff `NOT_NOW`; no `preview` on the port is `UNAVAILABLE`; a preview failure is `UNAVAILABLE`. API integration `service-completion-policy.integration.test.ts` (real Trust & Risk): the statement over HTTP at each step, no decision row from the reads. Existing `toEqual` reads updated |
| Rules (confirm, binding, unmount, one key, offline, outcome only from the answer) | Unit `lib/completion.test.ts` (allowlist parse, the outcome table, the body sent); component `components/completion.test.tsx` (each status, the confirm state, after-completion); source scans; mocked contract-guarded `tech-012-complete-states.spec.ts` (each status, the confirm closes when the read changes, a lost answer then Try again with the same key, offline at the tap, leaving during the send, a 200 that is not completed, 360 px) |

## 6. Open decisions and gaps

No founder decision is opened; nothing is invented. Registered in `docs/execution/wave-5/founder-decisions-needed.md` as lead gaps:

- **G-TECH-012-1:** between the completion and Fulfillment's `WORK_COMPLETED` consumer ending the assignment, the technician's reads of the job (Service Execution and the brief) still answer, so access does not end at the same instant as completion (OD-W5-11 A says it ends with completion). The screen itself shows no job data after the answer.
- **G-TECH-012-2:** the completion checklist holds evidence minimums only (OD-W5-08 option B as encoded by FIX-SVC-002 D-14); parts "none" (G-TECH-011-2) and work tasks (G-TECH-011-4) are not conditions and are not shown as such. If the founder's list names them, the policy shape and this screen change together.

## 7. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | A version of `service.completion-evidence` with the founder's content must be activated per environment before completion works for anyone (OD-W5-08); until then the screen shows the refusal | the lead / owner |
| H-2 | FIX-TECH-016 keeps completion out of the offline queue (OD-W5-12 A) | FIX-TECH-016 |
| H-3 | FIX-VS-005 can drive the screen with the test ids of `tech-012-complete.spec.ts` | FIX-VS-005 |

## 8. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. Review tier that applied: **HIGH** (D-3 changes a server read and the Service Execution policy port); the screen alone is STANDARD.

**Server (D-3; HIGH look).**
- **Rule:** `completionReadiness` in `domains/service-execution/src/application/commands/technician-commands.ts`, beside `completionGate`, which now shares its helpers (`verifiedCounts`, `completionContext`, `requiredEvidenceOf`, `versionNumberOf`, `shortKindsOf`; the command's behaviour is unchanged). Order: the state rule, the port, the preview, the policy name, the outcome, the decided values, the domain rule `requireCompletionConditions`.
- **Port:** `ServicePolicyPort.preview?` (`application/ports/policy.ts`); implemented in `apps/api/src/composition/service-execution.ts` over Trust & Risk `previewPolicy` (no decision row, no audit row).
- **Query:** `getCompletionEvidence` (`application/queries/queries.ts`) states `can_complete_work`, `work_order_version` and `completion_check`; staff get `NOT_NOW` with no port call.
- **Types:** `CompletionCheckDto`, `CompletionCheckStatus`, `CompletionRequirementDto` in `domain/aggregates/dto.ts`, exported from `contracts/public.ts`.
- **Contract:** `CompletionEvidenceListResponse` in `contracts/api/openapi.yaml` (three required fields); regenerated `contracts/generated/api/openapi.json` and `packages/api-client/src/generated/types.ts`. No route, operation, permission, policy, event, migration, state or manifest name is added (223 operations, unchanged).
- **E2E composition (test-only):** `apps/api/src/test-support/e2e-server.ts` composes the real completion policy adapter, allows the decided values of `service.completion-evidence`, and serves `POST /service/completion-policy` and `/service/completion-policy/retire` (a FIXTURE version, one after-work photo: test data, not OD-W5-08's list).
- **Specification amendments of 2026-11-27:** Service Execution specification (`GetCompletionEvidence` bullet), API and Contract Specification (section 14), Technician App Specification (section 5 and 11).
- **No migration** (the reserved numbers stay free).

**Client.**
- **New:** `lib/completion.ts` (allowlist read, the send with one key, the outcome table), `components/completion.tsx` (statement, checklist, confirm state, result), `app/jobs/[requestId]/complete/page.tsx`; tests `lib/completion.test.ts`, `components/completion.test.tsx`.
- **Changed:** `lib/routes.ts` (`completePath`), `components/scope.tsx` (the "Complete the work" link after the photos link, not while busy); tests `lib/routes.test.ts`, `components/scope.test.tsx`, `lib/source-scan.test.ts` (allowlist and the completion scans), `lib/evidence.test.ts` (the read's published keys).
- **Browser:** `tests/e2e/src/specs/tech-012-complete.spec.ts` (unmocked) and `tech-012-complete-states.spec.ts` (mocked, contract-guarded); harness `activateCompletionFixture`, `retireCompletionFixture`; `tech-010-evidence-states.spec.ts` mocked bodies carry the new required fields (review MAJOR-1).
- **Server tests:** `application.integration.test.ts` (four new cases), `application.test-support.ts` (the stand-in's preview), `apps/api` `service-completion-policy`, `service-routes` and `service-evidence-no-store` integration suites.
- **Docs:** this plan; the Wave 5 register (G-TECH-012-1, G-TECH-012-2); the requirement's note of 2026-11-27, status IN PROGRESS and the DoD tier line.

**Commits on the lane (oldest first):** `a148f976` plan; `1415ccd3` D-3 server; `a66eb18d` screen and `work_order_version`; `22cdf32e` browser proofs; `8b3cbaac` register, requirement, amendments; `f292a784` lint; `b58c7977` no-store suite and plan; `90490220` the B1 finding (spec waits for the new read); `d4ca93e8` merge of `main` (by the lead); `300536d2` review fix round; and the commit carrying this record.

**Pins (old -> new).**

| Pin | Old | New | Where |
| --- | --- | --- | --- |
| Published operations | 223 | 223 | `contracts:validate` |
| Technician app operation allowlist | 39 | 40 named operations | `completeWork` (`getCompletionEvidence` was already allowed) |
| `localStorage` allowlist | three files | three files | no completion file touches device storage |
| Migrations | 67 | 67 | `db:validate` (before the merge of `main`) |

**Lane environment.** PostgreSQL 16 on localhost:5432: `fixora_test_tech012` (integration), `fixora_test_tech012_e2e` (browser); Redis database 14; E2E ports 5520 (API), 5521 (control), 5522 (homeowner web), 5523 (storage), 5524 (homeowner web, provider), 5525 (technician web), 5526 (contractor web). Every integration and browser run took `/tmp/fixora-integration.lock`.

**Placeholders in force.** OD-W5-08: no completion version is active in any environment, so the screen shows the refusal (`CONDITIONS_UNCONFIGURED`) and nothing completes; the FIXTURE version exists only in the E2E composition and the test suites. OD-W5-09: no sign-off, window or time is shown. OD-W5-11: access ends with the assignment, through Fulfillment's consumer (G-TECH-012-1, the lead rules on the window). OD-W5-12: nothing is queued or kept on the device.

**Owner actions.** H-1: the founder's OD-W5-08 content, activated as a version of `service.completion-evidence` per environment (two people), before completion works for anyone.

### 8.1 Test evidence (first round, before the review)

| Suite | Result |
| --- | --- |
| `pnpm build` (55 tasks), `pnpm typecheck` (90), `pnpm lint` (92; one pre-existing homeowner warning), `pnpm format:check`, `pnpm test:architecture` (33 passed), `pnpm contracts:validate` (223 operations, artefacts current, baseline compared), `pnpm test:contract` (48 tasks), `pnpm events:validate` (182 / 111), `pnpm db:validate` (67 migrations), `check-planning-docs` (164 files) | all exit 0 |
| `pnpm test` (turbo 81 tasks) | exit 0. Technician 1018 passed, 1 todo; Service Execution unit 320; API unit 1040; `@fixora/api-client` 35 |
| `pnpm test:integration --concurrency=1` (database `fixora_test_tech012`, Redis 14) | first run exit 1: `service-evidence-no-store` (a `toEqual` of the read, fixed in `b58c7977`) and two `beforeAll` hook timeouts (`authorization-matrix`, `ho-004-intake`) under load; the three files then passed alone (21 tests) and the whole `@fixora/api` integration suite passed (79 files, 751 passed, 1 todo). Service Execution 18 files, 233 passed; every other package passed |
| Browser, `tech-012-complete.spec.ts` (unmocked) and `tech-012-complete-states.spec.ts` (mocked) | 4 and 10 passed |

### 8.2 Break-by-hand (committed tree first; each restored with `git checkout -- <the one file>`; the tree was clean after each)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S1 | the read evaluates the policy (records a decision) instead of previewing | domain integration "FIX-TECH-012 D-3: GetCompletionEvidence states what CompleteWork answers now, step by step, and records no decision". The `apps/api` suite run in the same break passed because it runs over the built domain package, which the break did not rebuild: not a valid result, recorded as such |
| S2 | the state step removed from the read | the same test and "FIX-TECH-010 D-3: GetCompletionEvidence states what the evidence commands accept now ..." |
| S3 | no preview answers READY | domain integration "FIX-TECH-012 D-3: without a preview, or with a policy port that fails, the read states UNAVAILABLE, never READY" |
| S4 | the domain-rule NOT_MET after a policy allow answers READY (review m3) | domain integration "FIX-TECH-012 review m3: a policy allow whose decided minimums the evidence does not meet ..." |
| C1 | a truthy non-boolean offers completion | unit "only the exact boolean true with READY and a usable version offers the completion" |
| C2 | the missing mark computed from the numbers | unit "the missing mark is the server word, never a comparison of the two numbers" |
| C3 | opening the confirm state sends | source scan "D-4: only the confirm handler starts an attempt ..." |
| C4 | Try again makes a new key | the same source scan |
| C5 | the offline check removed | source scan "nothing is sent while offline; leaving the screen aborts ..." |
| C6 | a 200 confirms whatever its state | unit "a 200 confirms only for this work order with the server word COMPLETED" |
| C7 | the confirm state not closed on a version or statement change | source scan "D-4 and D-5: a read closes a confirm state whose job changed ..." |
| C8 | the scope screen's completion link drawn while busy | component "FIX-TECH-012 D-1: offers the completion link after the photos link ..." and the links source scan |
| B1 | the confirm state not closed on a change (browser build, both checks) | mocked "D-4: a re-read that names another version closes ...". **Finding:** "D-4: a re-read that no longer allows completion ..." passed, because it asserted while the re-read was still in flight (the confirm state is hidden then). The spec now waits for the new read and the notice first (`90490220`); rerun under B1, both failed |
| B2 | opening the confirm state sends (browser build) | unmocked "AC-1 and AC-3: from the scope screen, confirm then complete sends one request ..." and six mocked cases |

## 9. Review fix round (independent review of draft PR #450: CHANGES REQUIRED)

| Item | Finding | Outcome |
| --- | --- | --- |
| MAJOR-1 | The mocked evidence bodies of `tech-010-evidence-states.spec.ts` lacked the three new required fields, so the contract check would fail | `evidenceBody` carries `can_complete_work: false`, `work_order_version: 1`, `completion_check` `NOT_NOW`. Every other mocked body of this read was searched (`tests/e2e/src`, `apps/*/src`): the only other mocked one is `tech-012-complete-states.spec.ts`, already complete; the unit bodies of `evidence.test.ts` are parser input, not served answers |
| MINOR-2 | After a failed background re-read a completion control could still be offered | The offer and `handlers.open` both require `!rereadFailed`. Component "review m2: after a failed background re-read ... no completion is offered"; mocked "review m2: a failed background re-read keeps the last view and offers no completion" |
| MINOR-3 | The domain-rule `NOT_MET` after a policy allow had no failing test | Domain integration "FIX-TECH-012 review m3: ..." with a stand-in that allows while its decided minimum is above the verified count; the read and the command both answer `CONDITIONS_NOT_MET` with `AFTER`. Broken by hand (S4): fails |
| MINOR-4 | A held attempt that was never sent survived a re-read that changed the version or the statement | `sentRef` marks an attempt as sent when the request goes out; a read that names another version or no longer allows completion drops a never-sent attempt (Try again gone, notice "confirm closed"). A sent attempt keeps its key (a replay answers its stored outcome). Mocked "review m4: a never-sent attempt (offline at the confirm) is dropped ..." |
| MINOR-1 | Section 8 missing | Written (this section and section 8); the requirement's DoD tier line aligned to HIGH |
| NOTE-1 | G-TECH-012-1 | Left as registered; the lead rules on it |

### 9.1 Evidence of the fix round

| Suite | Result |
| --- | --- |
| `pnpm build` (55 tasks), `pnpm --filter @fixora/api build:e2e`, `pnpm typecheck` (90), `pnpm lint` (92; the pre-existing homeowner warning), `pnpm format:check`, `pnpm contracts:validate` (223 operations, artefacts current, baseline compared) | all exit 0 |
| Unit: `@fixora/technician-web` (53 files, 1019 passed, 1 todo), `@fixora/domain-service-execution` (323 passed) | exit 0 |
| Integration under the mutex (database `fixora_test_tech012`, Redis 14): Service Execution suite (18 files, 238 passed); `apps/api` `service-completion-policy`, `service-routes`, `service-evidence-no-store` (3 files, 13 passed) | exit 0 |
| Browser, technician project, `tech-010` and `tech-012` specs, mocked and unmocked (`--no-deps`, database `fixora_test_tech012_e2e`, ports 5520 to 5526) | 36 passed, 0 failed |

Not run in this round: the whole-repository integration run, the rest of the technician browser project, the chromium and pwa projects, `test:architecture`, `test:contract`, `events:validate`, `db:validate` (none of the fix round's files is in their scope; all passed in the first round), anything deployed. No network use.
