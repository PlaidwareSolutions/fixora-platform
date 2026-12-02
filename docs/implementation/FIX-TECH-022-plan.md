# FIX-TECH-022 - Phase 1 Plan and Implementation Record (technician: record a work task)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-022.md` (Wave 5, sequence 22 of 24, P0; owner platform (client), with service-execution for the read; app `apps/technician`). Review tier **STANDARD** (presentation), with a **HIGH** look at the server read of D-3, as FIX-TECH-011.
**Origin:** gap G-P2a-1 (`docs/implementation/FIX-VS-005-plan.md` section 10.4) and the earlier G-TECH-011-4 (`docs/implementation/FIX-TECH-011-plan.md` section 6, hand-off H-1), decided by the owner on 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-1-work-task-screen.md`).
**Decision rule:** the owner's standing rule (recommended option on every decision). No founder, legal or commercial value is set.
**Server, contract, migration, permission, event:** one new read route and operation (D-3): `GET /api/v1/technician/work-orders/{workOrderId}/tasks` (`getWorkTasksAsTechnician`, query `GetWorkTasks`), under the existing `technician.work-order.read`. No permission, policy, event, migration or state is added or changed. No ADR: an additive read under an existing permission inside one domain, exactly FIX-TECH-011 D-3's ruling.

## 1. Understanding

The assigned technician records a work task they performed on `/jobs/:id/tasks`, under the current customer-approved scope version (invariant 3), and sees the tasks already recorded. The write side exists: `RecordWorkTask` (`POST /api/v1/technician/work-orders/{workOrderId}/tasks`, FIX-SVC-002). The read side does not, for anyone (F3), and D-3 builds it on FIX-TECH-011 D-3's pattern.

### 1.1 Facts from the code (base `main` at `e2456d49`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **`RecordWorkTask` body:** `{expected_version, scope_version_id, description (1..4000), completed_at (date-time)}`; `Idempotency-Key` required; permission `technician.work-order.record`. Answer: 200 `WorkOrderCommandResponse` with `work_task`. Check order as every Wave 5 technician command: actor (one 403), live assignment, claim, `expected_version` (409 `VERSION_CONFLICT`), body (400 naming the field), then `prepareWorkTask` | `technician-commands.ts` `recordWorkTaskCommand`; route `recordWorkTask`; `WorkTaskRequest` | The form is exactly these fields. `completed_at` is the device clock fixed at the tap, as `installed_at` in FIX-TECH-011 D-4 |
| F2 | `prepareWorkTask`: only in `IN_PROGRESS` (`CHILD_WRITE_STATES.workTask`, else 409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`); `scope_version_id` must be the id of `authorisedScopeVersion(scope)` (else 409 `SERVICE_SCOPE_APPROVAL_REQUIRED`). No supersession: tasks are append-only, with no correction | `child-writes.ts`, `scope.ts` | The read states `can_record_task` and the scope version a task is recorded under now, both by running `prepareWorkTask` itself (lesson 7). No "correct" control |
| F3 | No read of work tasks exists. `listWorkTasks` (one set query, ordered) is called only inside the commands | `work-order-repository.ts`, `queries.ts` | D-3 |
| F4 | `WorkTaskResponse` is `{id, work_order_id, scope_version_id, description, completed_at}`: no performer, no money | `openapi.yaml` | The list shows the words, the time and nothing else |
| F5 | Offline (OD-W5-12 A): only findings are queued (FIX-TECH-016); parts are not | `lib/offline-*.ts`, FIX-TECH-016 plan | D-7: tasks are not queued |
| F6 | The parts screen's `work_task_id` is optional and the parts form offers no task picker (FIX-TECH-011 D-9) | `parts.tsx` | Left as it is (section 6, G-TECH-022-1) |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route and entry | `/jobs/[requestId]/tasks`, built only by a UUID-guarded `tasksPath`. **Entry:** "Tasks done on this job" on the scope screen, beside "Parts used on this job", drawn only while nothing is in flight. **Links out:** the scope, the parts and My jobs, below everything, only while nothing is in flight | A My jobs link |
| D-2 | Finding the work order | FIX-TECH-007's `findWorkOrder`, then the read of D-3. Not polled; "Read the tasks again" re-reads by hand | Polling |
| D-3 | **Server: the task read (HIGH look)** | Route `GET /technician/work-orders/{workOrderId}/tasks`, operation `getWorkTasksAsTechnician`, query `GetWorkTasks`, in the shared technician read table (actor, live assignment, byte-identical non-participant refusal). Response `WorkTasksResponse`, all required: `work_order_id`, `tasks` (every `WorkTaskResponse`, repository order), `work_order_version`, `can_record_task`, `scope_version_id` (the version a task would be recorded under now; `null` exactly when `can_record_task` is false). **Options:** a pure `workTaskWriteOptions(workOrder, scope)` beside `installedPartWriteOptions`; it runs `prepareWorkTask` itself with the authorised version; only `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` and `SERVICE_SCOPE_APPROVAL_REQUIRED` answer "no task now", anything else propagates. **Household:** refused like a stranger (no household task view is asked; the homeowner's completed-work view is FIX-HO-014's and stays as built). **Staff:** no staff route; inside the domain a staff viewer gets the tasks with `can_record_task: false` | Fields on another read (findings, parts, scope); a client-only list |
| D-4 | The form | One field, "Task done" (required, 1..4000 code points through `textProblem`). The scope version is not typed or chosen: it is the server's `scope_version_id`, and the screen says the task is recorded under the scope Fixora holds as approved now. **Completed time:** the device clock, fixed at the tap in the stored intent; the screen says so | A time picker; a version picker |
| D-5 | The list | "Tasks recorded on this job", every task newest first, as the requirement's Primary Flow says (the server lists oldest first, by completed time then id, so the client reverses it): words and completed time (UTC with the label), words in `task-text`. With none: "No tasks are recorded on this job." No edit or correction (append-only, F2) | Editing in place |
| D-6 | Idempotency and the persisted intent | A fifth kind of the job intent store: `task-intents.ts` (`fixora.technician.task-intents.v1`, action `record`, the exact body), with every FIX-TECH-008 D-6 rule unchanged (owner-bound, written at the tap before the send, resent unchanged only by "Check with Fixora" or "Try again", resolved only on a definitive answer, cleared at every sign-out, 30 days, "Forget it on this device"). Registered wherever the part store is: the sign-out cleanup in `app-context.tsx`, the PWA local-state inventory and the Sync Center's kept sends | Sharing another screen's store |
| D-7 | Offline | Not queued (OD-W5-12 A, as parts). A tap while offline stores and sends nothing; the words stay | A queue |
| D-8 | No money | No price, cost or amount is read, shown, stored or sent (OD-W5-04; F4) | |
| D-9 | Copy and completability (rule 7) | FIX-TECH-011 D-10, word for word where it fits: "Nothing was saved" only where the answer proves it; every unknown outcome "may or may not"; after any answer the tasks are read again and no control is offered until that read applies (`read-gate.ts`); a failed background re-read keeps the last view with a notice | |
| D-10 | Accessibility and selectors | Its own polite live region `tasks-live`; the result takes focus on every replaced state; server words in `.part-text` (the shared class); axe on every state; the page joins FIX-TECH-019's baseline table and the abandonment signal (`useHoldsUnsent`) | |

## 3. The settle table (`lib/tasks.ts`)

| Server answer | State | Copy (gist) |
| --- | --- | --- |
| 200 | `saved` | "Task recorded. Fixora confirmed it." The form empties; the list is read again |
| 403, 404 | `forbidden` | "Fixora did not let you record this task." Nothing was saved |
| 409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` | `not_now` | "Tasks cannot be recorded on this job right now." Nothing was saved |
| 409 `SERVICE_SCOPE_APPROVAL_REQUIRED`, `VERSION_CONFLICT`, any other conflict | `changed` | "The job changed, so this request saved nothing" |
| `SERVICE_IDEMPOTENCY_MISMATCH`, a reused key | `key_reused` | "This request saved nothing" |
| 400 | `invalid` | Names the fields (`completed_at` as "the time it was recorded", `scope_version_id` as "the scope it was recorded under") |
| 503, rate limited, session expired, provider unavailable | `not_delivered` | "It was not saved." "Try again" |
| timeout, offline in flight, in progress, unreadable, `DATABASE_COMMIT_UNKNOWN` | `unconfirmed` | "It may or may not have been saved." "Check with Fixora" |
| `API_ACTOR_NOT_REGISTERED` | `refused` | Nothing was saved; the key is resolved |
| anything else | `failed` | Unknown: the key is kept, with the support reference |
| (offline at the tap) | `offline` | Nothing is stored or sent; the words are kept |

## 4. Completability (rule 7)

| Server state | What the screen shows and offers |
| --- | --- |
| No work order of the job in the person's lists | The `absent` statement + Read again + links |
| Not `IN_PROGRESS`, or no approved scope version | The list (read-only) + "Fixora does not offer recording a task on this job right now. The scope screen shows where the job stands." + any typed words, kept. Chosen from `can_record_task` alone |
| `IN_PROGRESS` with an approved version | The form |
| Completed, ended, suspended, foreign, unknown | The one neutral refusal (the read answers 403 alike) |
| An outage | The error state with the support reference and "Try again"; on a background re-read, the last view with the notice |

## 5. Test matrix mapped to the acceptance criteria

| Acceptance criterion | Tests |
| --- | --- |
| AC-1 a task round-trips under the current approved version | Browser, unmocked `tests/e2e/src/specs/tech-022-tasks.spec.ts`: the real visit, scope confirmed and work started on the scope screen, the task screen opened from it, an empty task refused on the page, a double tap records ONE task (one POST, one key), the list equals the real `getWorkTasksAsTechnician`, the stored `scope_version_id` is the read's, the device keeps nothing. Unit `tasks.test.ts`, component `tasks.test.tsx` |
| AC-2 the list is the server's | Unit (allowlist parse; a task naming another work order or an unreadable row makes the whole answer unreadable); component per state |
| AC-3 offered only when the server says so; a refusal saves nothing | Domain unit `child-writes.test.ts`: the state cross-product (every state x scope histories) answers exactly as `prepareWorkTask`; a defect propagates. Mocked browser `tech-022-tasks-states.spec.ts`: closed state, refusals, a lost send then the check with the same key and body, offline |
| AC-4 another technician cannot record or read | Domain `application.integration.test.ts` (list, version, options, staff false) and `authorization-matrix.integration.test.ts` (the query in every per-viewer row); API `service-routes.integration.test.ts` (non-participants get the stranger's exact refusal) and `service-matrix.integration.test.ts` |
| AC-5 navigation and accessibility | The scope screen's link (component and browser); the FIX-TECH-019 baseline table gains the page |
| AC-6 the journey can use the screen | Hand-off H-1 to FIX-VS-005 / 006 Part 2b with the test ids |

## 6. Gaps

- **G-TECH-022-1:** the parts form still offers no task to link a part to (`work_task_id` stays optional and unset from the app). The requirement leaves it to the plan; not built here, to keep this row the task screen only.
- **G-TECH-011-4** is closed by this requirement.

## 7. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | FIX-VS-005 and FIX-VS-006 Part 2b record the task on this screen (test ids: `scope-tasks-link`, `task-description`, `record-task`, `task-result`, `task`, `task-text`, `tasks-empty`, `tasks-closed`) instead of the route | Verification lane |

## 8. Completion record

Built on 2026-12-02 (UTC) in two parts on one branch: Part 1, the server read `GetWorkTasks` (D-3) with its route, contract and tests; Part 2, the task screen in `apps/technician` with its intent store, Sync Center, local-state, critical-page, telemetry and accessibility registrations.

- Acceptance criteria: AC-1, AC-2 and AC-5 by the unmocked journey `tests/e2e/src/specs/tech-022-tasks.spec.ts` (one POST under the approved scope version, listed as the server holds it); AC-3 by the same file (before work starts nothing is offered) and by `tech-022-tasks-states.spec.ts` (each refusal saves nothing and keeps the words; a lost send resends the same key and body; offline stores and sends nothing); AC-4 by the unmocked other-technician test and the byte-identical HTTP refusals in `service-routes.integration.test.ts`; AC-6 (accessibility and navigation) by the FIX-TECH-019 baseline row and the scope-screen link; AC-7 (Part 2b can use it) by hand-off H-1.
- Tests: domain cross-product of `workTaskWriteOptions` against the `prepareWorkTask` oracle (mutation-checked); domain and API authorization matrices; technician unit suite 1744 passed; browser specs 13 passed for this requirement and 134 passed for the neighbouring technician specs; tsc and eslint clean.
- Independent review (STANDARD, HIGH look at D-3), one pass: blockers B-1 (API inventory count 45 to 46) and B-2 (formatting on three files) fixed; major M-1 (no test drove the screen's stateful paths) fixed by the mocked states spec; minor m-1 (order) fixed, the list is newest first as the requirement says and D-5 records it; minor m-2 is this record. D-3 found sound.
- Deferred, named: G-TECH-022-1 (choosing a task when recording a part).
