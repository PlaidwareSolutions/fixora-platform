# FIX-SVC-003 - Implementation Record

**Requirement:** `docs/requirements/wave-5/FIX-SVC-003.md` (READY; IN PROGRESS on this branch). Review tier HIGH: it decides which state moves exist, enforces invariants 1 to 6, and decides how the work order relates to the Fulfillment appointment (outline G-8).
**Branch:** `req/FIX-SVC-003-service-state-machine`, worktree `/Users/nawaz/projects/fixora-svc003`, from `main` at `918baf44` (FIX-SVC-001 merged). Not pushed; no pull request yet.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; OD-W5-03 option A (every change to a confirmed scope needs the homeowner's approval; technician confirmation always required; nothing auto-approved); OD-W5-04 option A (no amount, price or payment field in Wave 5); OD-W5-06 option A (no expiry, no automatic outcome; one pending change per work order; the outcome after rejection is recorded by the technician and confirmed by a person); OD-W5-08 option B (one versioned governed list; a waiver is a person's recorded manual action; content not yet supplied); OD-W5-09 option C with A's server side (sign-off recordable by a person solely at the homeowner's explicit instruction; no window, no auto-close); OD-W5-11 option A (nothing deleted). OD-SVC-001-01 (evidence types and size) is not this requirement's concern. For awareness only, not built: the founder decided on 2026-11-23 for Wave 6 that the technician will enter a price in the confirmed scope; no price field or transition is added here.
**Edits:** `domains/service-execution/**` (the rules, their tests, one typed conflict mapping, README), one expand-only migration (`0054`), `turbo.json` (two test inputs), the requirement status line, this plan, one new entry in the Wave 5 founder register. No contract, no manifest change, no route, no event, no `apps/**`, no `docs/progress/**`.

## 1. Check before building (facts read on `main` at `918baf44`)

| Step | Finding |
| --- | --- |
| Dependency | FIX-SVC-001 merged (`918baf44`): migration `0053`, the 15 `WorkOrder` states pinned to specification section 5 by a parsing test, `ScopeChange` statuses `PENDING`/`APPROVED`/`REJECTED`, evidence processing `PENDING_UPLOAD`/`UPLOADED`/`REJECTED` and deletion `ACTIVE`/`DELETION_PENDING`/`DELETED`, four repositories with compare-and-set saves, every child write under the work-order version, the one-pending-change partial unique index |
| Specification section 5 | One `WorkOrder` chain of 11 states and a scope-change branch: `IN_PROGRESS -> SCOPE_CHANGE_PENDING -> CUSTOMER_APPROVED -> IN_PROGRESS` and `SCOPE_CHANGE_PENDING -> CUSTOMER_REJECTED -> IN_PROGRESS/CANCELLED`. 16 edges in all. No machine for `ScopeChange` or `CompletionEvidence`; `CANCELLED` has one entering edge |
| Specification section 6 | Invariants 1 to 6 |
| Specification section 7 | 15 commands; eight enter or leave a state (`AcceptWorkOrder`, `ConfirmScope`, `RequestScopeChange`, `ApproveScopeChange`, `RejectScopeChange`, `StartWork`, `CompleteWork`, `CloseWorkOrder`). Eight edges have no command: `ACCEPTED -> TECH_REVIEW`, `SCOPE_CONFIRMED -> SCHEDULED`, `SCHEDULED -> EN_ROUTE`, `EN_ROUTE -> ARRIVED`, `COMPLETED -> CUSTOMER_REVIEW`, `CUSTOMER_APPROVED -> IN_PROGRESS`, `CUSTOMER_REJECTED -> IN_PROGRESS`, `CUSTOMER_REJECTED -> CANCELLED` (outline A-2) |
| Precedents | FIX-FUL-003 (`docs/implementation/FIX-FUL-003-plan.md`): tables in `transitions.ts`, pure operations returning `{ change, transition }`, a `machines.test.ts` driving every (state, operation) pair through the real operation, `plan-table.test.ts`, `sources.test.ts`, **no migration and no transition service** (FUL-002 wires the operations). FIX-SUP-003: the same tables plus a transition service (`run*(tx, request)`) and policy-decision inputs (step gates) |
| FIX-SVC-001 hand-offs (plan section 7) | (1b) a superseded work order is closed through `CANCELLED`, whose entry from states other than `CUSTOMER_REJECTED` is A-2's open question; (1c) at most one non-terminal work order per service request is this requirement's; (2) the after-rejection edges; (7) whether a scope version must be based on the latest one; whether a task or part may name a scope version that is not the current approved one (invariant 3); the relation to the appointment (G-8). Every child write takes the work order's expected version (D-7) |
| Fulfillment boundary | The appointment machine (`05-marketplace-fulfillment.md` section 5) owns `SCHEDULED`, `CONFIRMED`, `EN_ROUTE`, `ARRIVED`; the Wave 4 slice schedules an appointment at assignment, before any technician review (G-8). Service Execution consumes `TECHNICIAN_ARRIVED`, not `TECHNICIAN_EN_ROUTE` (section 10) |
| Claude prompt | None for Wave 5. The requirement, the specification and the precedents are the inputs |

Nothing stops the work: every specification edge can be built from a decided source. The one gap that needs the founder (cancelling a work order from any state but `CUSTOMER_REJECTED`) is refused until decided (OD-SVC-003-01, section 7); the machine does not depend on it.

## 2. Specification section 24 decision list

| Item | For FIX-SVC-003 |
| --- | --- |
| aggregate | `WorkOrder`, `ScopeChange`, `CompletionEvidence` (FIX-SVC-001 D-1) |
| command/query | None. Pure operations the FIX-SVC-002 commands call |
| state transition | Section 3: 16 work-order rows (exactly the specification's edges), 2 scope-change rows, 2 evidence rows |
| invariants | Section 5: each of 1 to 6 as a pure rule, plus the database where a race exists |
| authorization | None (FIX-SVC-005). Operations take an actor only where an invariant needs it (D-9) |
| policy | None evaluated. Completion conditions (OD-W5-08) are an input (D-7) |
| persistence owner | `service-execution`; one expand migration `0054` (D-11) |
| sync dependencies | None called. The Fulfillment appointment state is an input (D-3) |
| published events | None. Each operation returns `TransitionRecord`s for FIX-SVC-004's outbox |
| consumed events | None (FIX-SVC-004 calls the visit moves from `TECHNICIAN_ARRIVED`) |
| idempotency | Unchanged: `service.aggregate_operations` (FIX-SVC-001 D-16), used by FIX-SVC-002 |
| audit | None written; transition records carry closed values and ids for FIX-SVC-002's audit |
| failure behavior | Stable refusals (D-13); every unknown fails closed |
| tests | Section 6 |

## 3. Transition tables

The code tables are `domains/service-execution/src/domain/state-machines/transitions.ts`; `plan-table.test.ts` reads these rows and the code and fails when they differ. `machines.test.ts` parses specification section 5 itself and holds the work-order (from, to) pairs **equal** to the specification's arrows: no edge is added or left out. A pair not listed is refused with `SERVICE_INVALID_STATE_TRANSITION`.

### WorkOrder

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `CREATED` | `acceptWorkOrder` | `ACCEPTED` | Section 5 chain; section 7 `AcceptWorkOrder` |
| `ACCEPTED` | `beginTechnicianReview` | `TECH_REVIEW` | Section 5 chain; no command (A-2) |
| `TECH_REVIEW` | `confirmScope` | `SCOPE_CONFIRMED` | Section 5 chain; `ConfirmScope`; OD-W5-03 |
| `SCOPE_CONFIRMED` | `recordVisitScheduled` | `SCHEDULED` | Section 5 chain; no command; G-8 (D-3) |
| `SCHEDULED` | `recordTechnicianEnRoute` | `EN_ROUTE` | Section 5 chain; no command; G-8 (D-3) |
| `EN_ROUTE` | `recordTechnicianArrived` | `ARRIVED` | Section 5 chain; section 10 `TECHNICIAN_ARRIVED`; G-8 (D-3) |
| `ARRIVED` | `startWork` | `IN_PROGRESS` | Section 5 chain; `StartWork` |
| `IN_PROGRESS` | `completeWork` | `COMPLETED` | Section 5 chain; `CompleteWork`; invariant 5 |
| `COMPLETED` | `openCustomerReview` | `CUSTOMER_REVIEW` | Section 5 chain; no command; OD-W5-09 (no trigger in the alpha) |
| `CUSTOMER_REVIEW` | `closeWorkOrder` | `CLOSED` | Section 5 chain; `CloseWorkOrder` |
| `IN_PROGRESS` | `requestScopeChange` | `SCOPE_CHANGE_PENDING` | Section 5 branch; `RequestScopeChange`; OD-W5-06 |
| `SCOPE_CHANGE_PENDING` | `approveScopeChange` | `CUSTOMER_APPROVED` | Section 5 branch; `ApproveScopeChange`; invariants 2, 4 |
| `SCOPE_CHANGE_PENDING` | `rejectScopeChange` | `CUSTOMER_REJECTED` | Section 5 branch; `RejectScopeChange` |
| `CUSTOMER_APPROVED` | `resumeApprovedWork` | `IN_PROGRESS` | Section 5 branch; no command |
| `CUSTOMER_REJECTED` | `resumeAfterRejection` | `IN_PROGRESS` | Section 5 branch; OD-W5-06 (technician records, a person confirms) |
| `CUSTOMER_REJECTED` | `cancelAfterRejection` | `CANCELLED` | Section 5 branch; OD-W5-06 (technician records, a person confirms) |

`CLOSED` and `CANCELLED` are terminal. `COMPLETED` is not terminal, but under OD-W5-09 nothing triggers `openCustomerReview` in the alpha: the work order stays `COMPLETED`.

### ScopeChange

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `PENDING` | `approveScopeChange` | `APPROVED` | Section 5 branch (`CUSTOMER_APPROVED`); FIX-SVC-001 D-8 |
| `PENDING` | `rejectScopeChange` | `REJECTED` | Section 5 branch (`CUSTOMER_REJECTED`); FIX-SVC-001 D-8 |

A change is created `PENDING` (by `requestScopeChange`). `APPROVED` and `REJECTED` are terminal (the database fixes a decided change). No withdrawal and no expiry: OD-W5-06 option A ("a pending change stays pending and surfaces to a person"). Each row runs in the same operation as the work-order row of the same name, which returns both changes.

### CompletionEvidence

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `PENDING_UPLOAD` | `confirmEvidenceUpload` | `UPLOADED` | Data Architecture section 18 (metadata row, signed upload, confirmation); the Diagnosis media precedent |
| `PENDING_UPLOAD` | `rejectEvidenceUpload` | `REJECTED` | Data Architecture section 18; the Diagnosis precedent (a mismatching or abandoned upload) |

The machine is over `processing_status`. `UPLOADED` and `REJECTED` are terminal (D-10). The deletion status has no operation at all: OD-W5-11 keeps every record and no ADR-0017 path exists, so no rule writes `deletion_status`.

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them; each is an expand-only change.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-FUL-003 shape: pure functions of the loaded aggregate and explicit inputs, each returning the change to save under the version it read (the FIX-SVC-001 compare-and-set) and one `TransitionRecord` per aggregate moved (aggregate, operation, id, version read, from, to: closed values and ids only), or throwing having written nothing. No clock (`now`-like instants are inputs), no database, no import beyond `@fixora/platform-errors` and own modules (`sources.test.ts`) | Methods on aggregate classes; operations that save | FIX-SVC-002 loads, calls, saves in one transaction; FIX-SVC-004 publishes from the records |
| D-2 | No transition service | Not built: the closest precedent (FIX-FUL-003, the lane A order repeated) has none, and FIX-SVC-002 owns the command shape of section 7 (idempotency record, expected version, policy, audit). The integration suite composes the operations with the repositories itself, as FIX-FUL-003's did | A FIX-SUP-003-style `run*(tx, request)` service (it would fix the command shape before FIX-SVC-002 plans it) | FIX-SVC-002 adds the seam it needs |
| D-3 | Work order and appointment (G-8, A-1) | **Fulfillment stays the authority for the visit; the work order follows it.** `recordVisitScheduled`, `recordTechnicianEnRoute` and `recordTechnicianArrived` take a `VisitFact` (`assignmentId`, the Fulfillment appointment state read through the port) and move only when the visit has reached that point: `SCHEDULED` needs the appointment in `SCHEDULED`, `CONFIRMED`, `EN_ROUTE` or `ARRIVED`; `EN_ROUTE` needs `EN_ROUTE` or `ARRIVED`; `ARRIVED` needs `ARRIVED`. Any other appointment state (`UNSCHEDULED`, `RESCHEDULED`, `CANCELLED`, `NO_SHOW`, unknown) refuses with `VISIT_NOT_REACHED`; a fact of another assignment is the caller's `TypeError`. Because a fact satisfies every earlier step, a work order whose appointment ran ahead (the Wave 4 slice schedules at assignment; a technician may already be on site while the work order is in `TECH_REVIEW`) catches up one move at a time, each with its own record, as soon as its scope is confirmed. So no `TECHNICIAN_EN_ROUTE` consumer is needed: the `TECHNICIAN_ARRIVED` consumer runs the three moves in order. The specification chain is kept as written (no skipped state) | The work order owning visit progress itself (two sources of truth); skipping `SCHEDULED`/`EN_ROUTE` (changes section 5) | FIX-SVC-002 calls `recordVisitScheduled` after `confirmScope`; FIX-SVC-004's consumer calls the three |
| D-4 | Internal moves without a command (A-2) | `beginTechnicianReview`, the three visit moves, `openCustomerReview` and `resumeApprovedWork` are legal moves with no command; their triggers are FIX-SVC-002's and FIX-SVC-004's. `resumeAfterRejection` and `cancelAfterRejection` implement OD-W5-06: each takes the technician's recorded choice (`chosenBy`, the work order's technician) **and** the confirming person (`confirmedBy`, a `PERSON` actor); both are required. Where the technician's choice is held until the person confirms is FIX-SVC-002's (no column exists, FIX-SVC-001 D-8) | A one-actor resume; automatic resume after approval in the rules | Hand-offs section 8 |
| D-5 | `CANCELLED` from other states (FIX-SVC-001 hand-off 1b, A-2) | **Refused.** No source says who may cancel a work order, from which states or until when (OD-W5-06 asked and option A did not answer it). The only `CANCELLED` row is the specification's. Consequence, stated plainly: until the founder decides, a reassigned request cannot get a new work order while the old one is open (D-6), and a work order whose visit is cancelled or a no-show stays where it is and reaches a person (OD-W5-02 placeholder: "waits in its current state with a recorded reason"). OD-SVC-003-01 | A staff cancel from every state (invents who and when) | One row per decided state |
| D-6 | One non-terminal work order per service request (hand-off 1c) | Two layers: `prepareWorkOrder` refuses with `SERVICE_OPEN_WORK_ORDER_EXISTS` when any supplied work order of the request is not `CLOSED` or `CANCELLED`; **and** migration `0054` adds the partial unique index `work_orders_one_open_per_service_request_key` on `(service_request_id) WHERE state NOT IN ('CLOSED', 'CANCELLED')`, mapped by the repository to the same typed 409. The rule is check-then-act on its own; the index decides a race (two creations for one request commit at most one). Terminal is exactly the machine's terminal set (a test holds the index text to it) | Rule only (racy); a unique key on the request (a request could never have a second work order after cancellation) | The reassignment path once OD-SVC-003-01 is decided |
| D-7 | Completion conditions (invariant 5, OD-W5-08) | `completeWork` takes `conditions: CompletionConditions | null`, the governed configuration FIX-SVC-002 reads (shape `{ policyName, policyVersion, requiredEvidence: [{ kind, minimum }] }`), and the work order's evidence. Missing, malformed, empty, duplicated kinds or holes (the FIX-SUP-003 M1 lesson) are `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` (422, `details.ops_review` true: completion reaches a person, OD-W5-08 placeholder). Otherwise each kind needs at least `minimum` objects of this work order that are `UPLOADED`, `ACTIVE` and verified; a shortfall is `SERVICE_COMPLETION_CONDITIONS_NOT_MET` (422, `details.missing_kinds`). No list content, no checklist item and no waiver is invented: the shape carries evidence counts only (the only condition the schema can check: FIX-SVC-001 D-9 has no checklist column), and a waiver needs the audited manual path of FIX-SVC-002 (section 8). The applied policy name and version are returned for audit | Completion allowed when nothing is configured; a checklist shape with no store | The list arrives as configuration (OD-W5-08) |
| D-8 | Current authorised scope (invariants 2, 3, 4; hand-off 7) | `authorisedScopeVersion(versions, confirmations, changes)`: the authorised set is the confirmed version plus the proposed version of every `APPROVED` change; the current one is the highest-numbered. A rejected proposal is never authorised, so after rejection work resumes on the last approved scope. **Basis rule:** a scope version appended in `TECH_REVIEW` (a draft before confirmation) is based on the latest version (null for the first); one appended in `IN_PROGRESS` (a proposal) is based on the current authorised version. `confirmScope` confirms the latest version only; `requestScopeChange` proposes the latest version, based on the authorised one. Anything else is `SERVICE_SCOPE_VERSION_STALE` | Any earlier version as a basis (FIX-SVC-001 allows it; history would branch) | Linear scope history; FIX-HO-011 shows one current scope |
| D-9 | Actors | `{ kind: 'TECHNICIAN', technicianId }` or `{ kind: 'PERSON', userId }`, already authenticated by the caller. Technician operations (`acceptWorkOrder`, `confirmScope`, `startWork`, `requestScopeChange`, `completeWork`, and the finding, scope-version, task and part writes) require the work order's own technician (`SERVICE_ACTOR_NOT_PERMITTED` otherwise; invariant 1 and OD-W5-03 "technician confirmation"). Decisions (`approveScopeChange`, `rejectScopeChange`) and the confirmation after rejection require a `PERSON`; **who** that person may be (OD-W5-05: the request's creator) is FIX-SVC-002's and FIX-SVC-005's authorization. No role, permission or membership is named (ADR-0012 R8) | Roles in the domain | |
| D-10 | Evidence machine | Over `processing_status`: `confirmEvidenceUpload` (`PENDING_UPLOAD -> UPLOADED`, writes `uploadedAt` and `verifiedAt` together, the Diagnosis precedent: the server confirms by verifying the stored object, and an optional checksum) and `rejectEvidenceUpload` (`PENDING_UPLOAD -> REJECTED`). A verified object is not rejected (the Diagnosis `DIAGNOSIS_MEDIA_VERIFIED` rule): `UPLOADED` is terminal. **Deletion has no operation** (OD-W5-11). `prepareEvidence` (the metadata row) is allowed only while the technician is on site and work is not complete (`ARRIVED`, `IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED`, `CUSTOMER_REJECTED`) | `UPLOADED -> REJECTED` for the validation job (no source yet) | FIX-SVC-004 adds a row with its source if `CompletionEvidenceValidation` must reject a verified object |
| D-11 | Migration | `0054_service-open-work-order.sql`: one partial unique index, nothing else. Expand only; valid on PostgreSQL 16 and 18. **No trigger on legal edges**, as FIX-FUL-001 D-4, FIX-SVC-001 D-4 and FIX-FUL-003 D-2 and D-19: the repositories are domain-private, so the rules' outputs are the only writer, and a state-edge trigger would duplicate the table in SQL | A legal-edge trigger | A later expand migration if the lead wants one |
| D-12 | Child writes by state (invariants 3 and 6; hand-off "child writes take the expected version") | Each `prepare*` returns the input for the repository plus `expectedVersion: workOrder.version`, and refuses (`SERVICE_WRITE_NOT_ALLOWED_IN_STATE`, `details.record` and `details.state`) outside: finding `TECH_REVIEW`, `IN_PROGRESS`; scope version `TECH_REVIEW` (draft), `IN_PROGRESS` (proposal); task and part `IN_PROGRESS` only; outcome `COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED`; sign-off `CUSTOMER_REVIEW` only; evidence D-10. A confirmation and a technician completion are written only by `confirmScope` and `completeWork`. While a change is pending, or after a rejection before the person confirms the path, no task or part is recorded: the machine is not `IN_PROGRESS` (invariant 3, fail closed). A correction (`supersedes*`) must name an existing row of the same work order that nothing supersedes yet (invariant 6; the database also holds it) | Tasks under the base scope while a change is pending (needs a source; refused) | FIX-SVC-002 passes `expectedVersion` to every child write |
| D-13 | Errors | Nine codes, owner `FIX-SVC-003`, list `SERVICE_RULE_ERRORS`: `SERVICE_INVALID_STATE_TRANSITION` (409; `details` aggregate, from, operation), `SERVICE_PRECONDITION_NOT_MET` (409; `details.precondition`, one of a closed list), `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` (409), `SERVICE_ACTOR_NOT_PERMITTED` (403), `SERVICE_SCOPE_VERSION_STALE` (409; invariant 4), `SERVICE_SCOPE_APPROVAL_REQUIRED` (409; invariant 3), `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` (422; `ops_review`), `SERVICE_COMPLETION_CONDITIONS_NOT_MET` (422; `missing_kinds`), `SERVICE_OPEN_WORK_ORDER_EXISTS` (409). A second pending change reuses FIX-SVC-001's `SERVICE_SCOPE_CHANGE_PENDING`. Messages are fixed text; `details` hold closed values only. A malformed argument is a `TypeError` | | FIX-SVC-002 lists them in the API contract |
| D-14 | Stale approval (invariant 4) | `approveScopeChange` and `rejectScopeChange` take the change version **and** the proposed scope version id the person saw. Either differing from the loaded change, or the change's base no longer being the current authorised scope, is `SERVICE_SCOPE_VERSION_STALE` and nothing is written; the decision carries the version the person saw, so the repository compare-and-set refuses a race (`VERSION_CONFLICT`) even after the rule passed | Comparing only the loaded version (a stale screen would pass) | FIX-HO-012 sends both |
| D-15 | Observability | The rules log and count nothing (FIX-FUL-003 D-15): FIX-SVC-002 owns the command counters. A refusal carries no id and no free text | | |
| D-16 | Package and Turbo | `turbo.json` adds this plan and the Fulfillment specification (read by a test for the appointment states of D-3) to the domain's test inputs, so a change re-runs the tests instead of replaying them from the cache (FIX-SUP-003 M6) | | |

## 5. Invariants and where each is enforced

| Invariant | Pure rule (this requirement) | Repository / database (FIX-SVC-001 unless marked) |
| --- | --- | --- |
| 1 Technician finding distinct from AI diagnosis | `prepareFinding`: only the work order's own technician (a `PERSON` or another technician is refused), only in `TECH_REVIEW`/`IN_PROGRESS`; the input has no diagnosis or source field, the source type is fixed | `source_type` CHECK `TECHNICIAN_CONFIRMED`; author held equal by composite key (D-6) |
| 2 Approved scope references an immutable version | `confirmScope` and `approveScopeChange` name a scope version of this work order from the loaded list (the latest, D-8) | Scope versions append-only; confirmation unique per version; proposed version unique per change |
| 3 No extra work without current approval | `prepareWorkTask` refuses a scope version other than the current authorised one (`SERVICE_SCOPE_APPROVAL_REQUIRED`); tasks and parts only in `IN_PROGRESS` (D-12); `requestScopeChange` creates the change `PENDING`, no path auto-approves (OD-W5-03); `startWork` is reachable only after `confirmScope` | Task names a scope version of the same order |
| 4 Stale approval conflicts | `approveScopeChange`/`rejectScopeChange` (D-14) | `decideScopeChange` compare-and-set; a decided change is fixed |
| 5 Completion needs configured evidence | `completeWork` (D-7) | One technician completion per work order |
| 6 Parts and outcome append-only | `prepareInstalledPart`, `prepareServiceOutcome`, `prepareFinding`: a correction names an existing, not yet superseded row of the same work order | Append-only triggers; supersedes keys; no delete |
| One pending change (OD-W5-06) | `requestScopeChange` refuses while any change is `PENDING` (`SERVICE_SCOPE_CHANGE_PENDING`) | Partial unique index (FIX-SVC-001) |
| One open work order per request (hand-off 1c) | `prepareWorkOrder` (D-6) | Partial unique index **`0054`** (this requirement) |
| Concurrency (AC-3) | Every change carries the version read | Compare-and-set on all three roots; child writes bump the work-order version; the two partial unique indexes |

## 6. Acceptance criteria mapped to tests

All tests are under `domains/service-execution/src`.

| Criterion | Test |
| --- | --- |
| AC-1 Every legal transition has an operation and a passing test; every illegal one is refused | `domain/state-machines/machines.test.ts`: the specification arrows parsed from section 5 equal the table's (from, to) pairs; every (state, operation) pair of all three machines driven through the real operation (16 x 15 work order, 2 x 3 scope change, 2 x 3 evidence), legal exactly where a row exists; every (from, to) state pair asserted legal or refused; terminal and initial states; `plan-table.test.ts` |
| AC-2 Each of invariants 1 to 6 has a test that fails when the rule is removed | `invariants.test.ts` (one `describe` per invariant), plus `work-order-operations.test.ts`, `child-writes.test.ts`, `completion.test.ts`; break-by-hand record section 10 |
| AC-3 Concurrency-sensitive transitions are protected | `infrastructure/repositories/state-machine-rules.integration.test.ts` on real PostgreSQL: approve racing reject (exactly one wins), two scope-change requests (exactly one), a stale approval refused with nothing written, two work orders for one request (exactly one, then a new one after the first is cancelled), a child write racing a state move; the full path from `CREATED` to `CLOSED` and to `CANCELLED` through the operations and the repositories |
| No status set outside an operation | `sources.test.ts`: no state literal assigned outside `state-machines/`, inside only `transitions.ts` names a target; no import beyond `@fixora/platform-errors`; no environment or global; no price word (OD-W5-04) |
| Visit facts (D-3) | `work-order-operations.test.ts` (every appointment state for each visit move); `machines.test.ts` reads the Fulfillment specification's appointment states |
| The index (D-6) | `schema.integration.test.ts` (index text) and the integration suite; `sql.test.ts` (typed mapping) |

## 7. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W5-03 (decided, A) | Every change needs approval; technician confirmation always | Applied: no auto-approve path; `confirmScope` by the work order's technician |
| OD-W5-04 (decided, A) | No price field | Applied: no price field or input; `sources.test.ts` scans for price words |
| OD-W5-06 (decided, A) | No expiry; one pending; technician records and a person confirms after rejection | Applied: no withdraw or expire row; D-4 and the pending check |
| OD-W5-08 (decided, B; content open) | One governed list | D-7: completion refused with `ops_review` until the list is supplied |
| OD-W5-09 (decided, C with A's server side; window and unsigned closure open) | Sign-off by the homeowner or recorded at their instruction | `closeWorkOrder` requires a recorded sign-off; closing an unsigned work order is not offered (the "what closes a work order nobody signs off" part stays open); `openCustomerReview` has no trigger |
| OD-W5-02 (decided, A then B) | The audited script calls only commands | Nothing here bypasses an operation |
| **OD-SVC-003-01 (new)** | Who may cancel a work order, from which states and until when, other than after a rejected scope change; and whether a reassignment closes the superseded work order through `CANCELLED` | Only `CUSTOMER_REJECTED -> CANCELLED` exists. Every other cancel is `SERVICE_INVALID_STATE_TRANSITION`; a reassigned request gets no new work order while the old one is open (`SERVICE_OPEN_WORK_ORDER_EXISTS`); the stuck work order reaches a person through the OD-W5-02 path. Registered in `docs/execution/wave-5/founder-decisions-needed.md` with options and a recommendation |

Nothing is invented.

## 8. Hand-offs

- **FIX-SVC-002 (commands):** add the repository read of every work order of a service request (no such method exists in FIX-SVC-001) and pass it to `prepareWorkOrder`; load the work order first, then its children, and call one operation per command; save the scope-change decision and the work-order change in **one** transaction (approve, reject); append the proposal version, then call `requestScopeChange` with the work order at its bumped version, in one transaction; pass every `prepare*` result's `expectedVersion` to the child write; call `recordVisitScheduled` after `confirmScope` when the Fulfillment port says the appointment is scheduled; decide the triggers of the internal moves (`beginTechnicianReview` inside `AcceptWorkOrder` or on opening the brief; `resumeApprovedWork` after approval); hold the technician's after-rejection choice (audit row or an expand migration) until the person confirms, then call `resumeAfterRejection` or `cancelAfterRejection` with both actors; read the OD-W5-08 configuration and pass it to `completeWork` (null until supplied); build the waiver as a person's recorded manual action if OD-W5-08's waiver is wired (not modelled here); authorize who the deciding `PERSON` may be (OD-W5-05) and who records outcomes (A-9); map `VERSION_CONFLICT` from a racing decision to the same answer as `SERVICE_SCOPE_VERSION_STALE` for the homeowner.
- **FIX-SVC-004 (events and consumers):** publish from the `TransitionRecord`s; the `TECHNICIAN_ARRIVED` consumer runs `recordVisitScheduled`, `recordTechnicianEnRoute` and `recordTechnicianArrived` in order with the fact it carries, skipping the ones already done (each refuses with `SERVICE_INVALID_STATE_TRANSITION` once passed); `CompletionEvidenceValidation` needs a new evidence row with a source if it must reject a verified object (D-10).
- **FIX-SVC-005 (authorization and failure battery):** the actor checks here are identity equality only; the authorization matrix (who may approve, confirm after rejection, record a sign-off at the homeowner's instruction) is its own.
- **The requirement that decides OD-SVC-003-01:** adds the cancel rows and the reassignment closure; the index of D-6 needs no change.

## 9. Validation (real numbers)

Run on the branch head with local PostgreSQL 16 (`fixora_test_svc003`, created fresh) and Redis database 12:

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | lockfile up to date (no dependency change) |
| `pnpm build` | 53 of 53 tasks successful |
| `pnpm lint` | 86 of 86 tasks successful; one pre-existing warning in `homeowner-web`, untouched |
| `pnpm format:check` | all files pass |
| `pnpm typecheck` | 84 of 84 tasks successful |
| `pnpm test:architecture` | 27 tests passed |
| `pnpm run db:validate` | OK, 54 migrations (0001..0054) |
| `pnpm run contracts:validate` | OK, 171 operations, unchanged by this branch |
| `pnpm run events:validate` | OK, 180 catalogued event types, 88 registered contracts, unchanged |
| `check-planning-docs.mjs` | OK (133 files) |
| `pnpm run workspace:test` | 1396 tests passed |
| Domain unit / contract | 19 files, 180 tests (was 10 files, 62) / 1 file, 5 tests passed |
| Domain integration (real PostgreSQL) | 5 files, 57 tests passed (the new `state-machine-rules.integration.test.ts`: 7 tests, races run 5 rounds each) |
| `platform/database` unit / integration | 24 files, 402 tests / 6 files, 55 tests passed (integration run once, alone, at the end) |
| Not run | the repository-wide `pnpm test:integration` and `pnpm test:e2e` (another lane shares the cluster; CI runs them); PostgreSQL 18 (CI runs it) |

**Pre-existing flake found, not changed (FIX-SVC-001's test):** `work-order-repository.integration.test.ts` "a save moves the state under the version ..." failed 2 times in 5 local runs with `expected 1795510487442 to be greater than 1795510487442`: it creates and saves a work order in two transactions and asserts `state_changed_at` strictly increased, but `now()` is the transaction start and the JavaScript `Date` keeps milliseconds only, so two transactions in the same millisecond compare equal. Nothing in this branch touches that path (migration `0054` adds only an index). The fix (assert the save's instant is not earlier, or compare the raw `timestamptz` text) belongs to the FIX-SVC-001 owner; reported to the lead.

## 10. Break-by-hand record

Each rule was broken once by a scripted one-edit mutation of the named file, the named suite was run (integration on local PostgreSQL 16 against `fixora_test_svc003`), and the file was restored; the tree matched its pre-round content afterwards. **37 of 37 caught.** The first round caught 34: two mutations did not apply because Prettier had reflowed their target lines (re-pointed at the formatted text, both caught), and one was missed: "any evidence that is not rejected counts" survived because the pending-upload fixture had no verification instant, so the verified check masked the status check. Two cases were added to `completion.test.ts` (a pending and a rejected object with both instants written, which the schema allows) and the mutation is now caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | Row `CUSTOMER_REJECTED -> CANCELLED` removed | `machines`, `plan-table` |
| 2 | Invented row `IN_PROGRESS -> CANCELLED` (OD-SVC-003-01) | `machines` (no longer equal to the specification arrows) |
| 3 | `CANCELLED` no longer terminal | `machines` |
| 4 | Arrival accepted on an `EN_ROUTE` appointment (D-3) | `machines`, `work-order-operations` |
| 5 | Tasks allowed while a change is pending (invariant 3) | `invariants`, `child-writes` |
| 6 | Finding author not checked (invariant 1) | `invariants` |
| 7 | Confirmation of an older version (invariant 2) | `invariants` |
| 8 | Scope-version basis not checked (D-8) | `invariants` |
| 9 | Task scope version not checked (invariant 3) | `invariants` |
| 10 | A pending proposal counts as authorised (invariant 3) | `invariants` |
| 11 | Decision ignores the change version seen (invariant 4) | `invariants` |
| 12 | Decision ignores the proposed version seen (invariant 4) | `invariants` |
| 13 | Decision ignores a moved base scope (invariant 4) | `invariants` |
| 14 | Unverified or pending evidence counts (invariant 5) | `completion` (after the test fix) |
| 15 | An empty configuration passes (OD-W5-08) | `completion` |
| 16 | Minimums ignored (invariant 5) | `invariants`, `completion` |
| 17 | No configuration passes (OD-W5-08) | `invariants`, `completion` |
| 18 | A row superseded twice (invariant 6) | `invariants` |
| 19 | Superseding an unknown row (invariant 6) | `invariants` |
| 20 | Second pending change allowed by the rule (OD-W5-06) | `invariants` |
| 21 | Open-work-order rule removed (D-6) | `invariants` |
| 22 | Open-work-order index made non-unique (migration `0054`) | `state-machine-rules.integration` |
| 23 | Index treats `COMPLETED` as closed | `machines` (index list held to the terminal set) |
| 24 | Typed mapping of the index removed | `sql` |
| 25 | Confirmation after rejection by anyone (OD-W5-06) | `work-order-operations` |
| 26 | A technician may decide a scope change | `invariants` |
| 27 | Closure without a sign-off (OD-W5-09) | `work-order-operations` |
| 28 | A visit fact of another assignment accepted | `work-order-operations` |
| 29 | A verified evidence object may be rejected (D-10) | `machines`, `evidence-operations` |
| 30 | The recorder may be the signer (OD-W5-09) | `child-writes` |
| 31 | A child write's expected version is not the version read | `invariants`, `child-writes` |
| 32 | A state literal in a repository | `sources` |
| 33 | A price field in a rule (OD-W5-04) | `sources` |
| 34 | A plan row changed | `plan-table` |
| 35 | An arrow removed from specification section 5 | `machines` |
| 36 | `requestScopeChange` actor not checked | `work-order-operations` |
| 37 | A refused pair turned into a silent move (`moveTarget`) | `machines` |

Not broken by hand: the decision carrying the loaded change version instead of the one the person saw (an equivalent mutant: the rule refuses unless the two are equal, so the values cannot differ after it); the race tests' loser codes (they accept any of the named refusals by design).

## 11. Completion

Built in the Wave 5 lane A sequence-02 slot under the owner's early start (2026-11-23). Review tier HIGH is next; the reviewer reads section 4 (D-3, D-5, D-6, D-7, D-8 and D-12 are the judgment calls), section 7 (OD-SVC-003-01) and section 8. DONE only by the reconciliation after merge to `main`. After merge: migration `0054` applies on Development and Staging before the workers start (an index on an empty table), so the smoke ledger moves to 0054. No route, no Railway variable, no permission, no event, no contract change.
