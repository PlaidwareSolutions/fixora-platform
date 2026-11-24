# FIX-SVC-002 - Implementation Record

**Requirement:** `docs/requirements/wave-5/FIX-SVC-002.md` (READY; IN PROGRESS on this branch). Wave 5, sequence 03 of 23, P0, owner `service-execution`. Review tier HIGH: authorization of homeowner approval and staff-recorded sign-off, invariants 3 to 5 at the command layer, an upload path for RESTRICTED evidence, a permission migration and a new specification edge (OD-SVC-003-01).
**Branch:** `req/FIX-SVC-002-service-application`, worktree `/Users/nawaz/projects/fixora-svc002`, from `origin/main` at `04f36b36` (FIX-SVC-001 and FIX-SVC-003 merged). Not pushed; no pull request.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once. The lead may overturn any decision in review.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 and ADR-0014 Accepted; OD-W5-03 option A (every change to a confirmed scope needs the homeowner's approval; technician confirmation always required; nothing auto-approved); OD-W5-04 option A (no amount, price or payment field; Wave 6's FIX-SVC-006 is not built here); OD-W5-05 option A (only the request's creator approves or rejects, with a recent sign-in under ADR-0014; every other actor gets the non-participant answer); OD-W5-06 option A (one pending change, no expiry, no automatic outcome; after a rejection the technician records the path and a person confirms it); OD-W5-08 option B (one governed list, content not supplied: completion refuses until it is); OD-W5-09 option C with A's server side (sign-off, outcome and closure server-side only, recordable by a person solely at the homeowner's explicit instruction through an audited path; no window, no auto-close); OD-W5-11 option A (records kept; the assignment ends at technician completion through Fulfillment, never a Fulfillment table write); OD-SVC-001-01 (decided 2026-11-23: JPEG, PNG, HEIC, 20,971,520 bytes each, per environment as configuration); **OD-SVC-003-01 option N (decided 2026-11-24, this branch records it)**.

## 1. Check before building (facts read on `origin/main` at `04f36b36`)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-SVC-001 (migration `0053`, four repositories, every child write under the work-order version, the one-pending-change index) and FIX-SVC-003 (pure operations, transition tables, `dueVisitMoves`, migration `0054`'s one-open-work-order index) are merged. FIX-FUL-002 (Fulfillment application, `lookups`, technician identity through Supply), FIX-API-003 (idempotency keys), FIX-API-004 (`expected_version`), FIX-DATA-004 (`ObjectStore`, `verifyUpload`, scoped keys), FIX-ID-005 / ADR-0014 (`recentAuthentication`, staff session rules) are DONE |
| Application layer | `domains/service-execution/src/application/` is empty (`.gitkeep`); `contracts/public.ts` exports vocabularies only; `contracts/events.ts` is empty; no route, permission, port or audit exists for the domain |
| Fulfillment boundary | Fulfillment exposes `lookups.requestFacts` (property, requester) and technician lookups, each in its own transaction on the request pool. Nothing reads an assignment by id with its end and live appointment: one additive lookup is needed (D-12) |
| GAP-2 | Decided in round 17 but not built: no Fulfillment edge ends an assignment by staff takeover yet. Today only `CancelServiceRequest` ends one (and then no new assignment can follow). The supersession built here keys on the fact "the old assignment has ended and a new one exists for the same request", which is exactly GAP-2 followed by `assignTechnician` and nothing else |
| Storage | The Diagnosis object store is composed when the five storage keys are set (FIX-VS-002); Supply reuses it (#386) with its own two limit keys. Work-order evidence follows #386 exactly (D-17) |
| Claude prompt | None for Wave 5; the requirement, the specification (with its 2026-11-24 amendment), the two earlier plans and the FIX-FUL-002 and FIX-SUP-002 precedents are the inputs |
| Split (W5-C8) | Not split: the rules (FIX-SVC-003) and repositories (FIX-SVC-001) already exist, so the two halves share one runtime, one route module and one permission migration; a split would land the same files twice |

Nothing stops the work. No ADR: no technology, no new deployable, no change to ADR-0011's port rules (the ports below are depth 1 and acyclic: Service Execution reads Fulfillment and Supply; neither reads Service Execution).

## 2. Specification section 24 decision list

| Item | For FIX-SVC-002 |
| --- | --- |
| aggregate | `WorkOrder` (with its children), `ScopeChange`, `CompletionEvidence` (FIX-SVC-001 D-1) |
| command/query | Section 3 (15 commands of section 7 plus the evidence upload request) and section 4 (7 queries of section 8 plus the A-3 list queries) |
| state transition | Through the FIX-SVC-003 operations only, plus the new `supersedeWorkOrder` (D-3, OD-SVC-003-01 option N) |
| invariants | 1 to 6 by the FIX-SVC-003 rules, called with loaded state; 4 also by the version the homeowner saw (D-9); 5 by the governed configuration port (D-14) |
| authorization | Route `access` before any transaction (ADR-0011 S5), then the command's identity check (section 6) |
| policy | No `EvaluatePolicy` call: OD-W5-03 needs no threshold, and OD-W5-08's list arrives as governed configuration through a port (D-14) |
| persistence owner | `service-execution`; the only migration is `0055` (Customer & Identity's permission rows, ADR-0012 R11) |
| sync dependencies | Fulfillment (assignment, live appointment, requester; D-12) and Supply (technician rows and status; D-13), on the decision pool; Storage (D-17) |
| published events | None (FIX-SVC-004). Every state-changing command hands its `TransitionRecord`s to the pending sink (D-20) |
| consumed events | None (FIX-SVC-004); `CreateWorkOrder` is the command its `TECHNICIAN_ASSIGNED` consumer will call (hand-off H-1) |
| idempotency | `Idempotency-Key` on every POST (FIX-API-003); a fresh `operationId` per handler run recorded in `service.aggregate_operations`; natural idempotency where a key exists (D-6) |
| audit | One `platform.audit_events` row per state-changing command, ids and closed codes only (D-19) |
| failure behavior | Stable codes (section 5); every port failure is the retryable `SERVICE_PORT_UNAVAILABLE`, never a pass (ADR-0011 S6); missing configuration refuses (D-14, D-15, D-17) |
| tests | Section 8 |

## 3. Commands

Every command: authenticated actor from the route (never a body field), the route's permission already checked; load the aggregate; compare `expected_version` (FIX-API-004) where the route declares it; claim the operation id; call the FIX-SVC-003 operation; save the root, then each child under the version the save returned; hand the transition records to the sink; write one audit row; return a purpose-built result. Every refusal propagates and rolls the request transaction back.

| Command (spec section 7) | Actor | Route | What it runs, in one transaction |
| --- | --- | --- | --- |
| `CreateWorkOrder` | staff (`work-order.create`) now; the FIX-SVC-004 consumer later (H-1) | `POST /manage/work-orders` | Reads the assignment through the Fulfillment port (must exist and be live), lists every work order of the request (new repository read, hand-off from FIX-SVC-003), **supersedes** each open one whose assignment has ended and that is before `IN_PROGRESS` (D-3), then `prepareWorkOrder` and insert. An existing work order for the assignment is returned unchanged (D-6). Also the backfill path for Wave 4 requests already assigned (D-4) |
| `AcceptWorkOrder` | the assigned technician | `POST /technician/work-orders/{id}/accept` | `acceptWorkOrder` then `beginTechnicianReview` (D-5) |
| `RecordTechnicianFinding` | the assigned technician | `POST .../findings` | `prepareFinding`, `appendFinding` |
| `ConfirmScope` | the assigned technician | `POST .../scope/confirm` | Appends the scope version (based on the latest, computed server-side, D-7), `confirmScope`, the confirmation, then the visit moves `dueVisitMoves` returns for the live appointment read through the Fulfillment port, each under the version the previous save returned (FIX-SVC-003 hand-off) |
| `RequestScopeChange` | the assigned technician | `POST .../scope-changes` | Appends the proposal (based on the authorised version, computed server-side), then `requestScopeChange` with the work order at its bumped version, then the change row (FIX-SVC-003 hand-off) |
| `ApproveScopeChange` | the request's creator, recent sign-in (OD-W5-05) | `POST /work-orders/{id}/scope-changes/{changeId}/approve` | `approveScopeChange` with the change version and proposed version the homeowner saw; the decision and the work-order move in one transaction; then `resumeApprovedWork` (D-8) |
| `RejectScopeChange` | as approve | `.../reject` | `rejectScopeChange`; the work order waits in `CUSTOMER_REJECTED` until the path is recorded and confirmed (D-24) |
| `StartWork` | the assigned technician | `POST .../start` | `startWork` |
| `RecordWorkTask` | the assigned technician | `POST .../tasks` | `prepareWorkTask` under the current authorised version the client names |
| `RecordInstalledPart` | the assigned technician | `POST .../parts` | `prepareInstalledPart`; a task is optional (D-10) |
| `AttachCompletionEvidence` (two steps, D-17) | the assigned technician | `POST .../evidence` (request a signed link) and `POST .../evidence/{evidenceId}/attach` (the server verifies the stored object, then `confirmEvidenceUpload`) | Limits from configuration (OD-SVC-001-01); no limits, no store: refused |
| `CompleteWork` | the assigned technician | `POST .../complete` | Evaluates `service.completion-evidence` through Trust & Risk (D-14, review M4), `completeWork` with the decided version's conditions, the technician completion with the decision id |
| `RecordCustomerSignoff` | a person at the homeowner's explicit instruction (`work-order.homeowner-instruction`; a staff power action, D-11) | `POST /manage/work-orders/{id}/customer-signoff` | requires a cited instruction (reference text, when given); `openCustomerReview` first (the FIX-SVC-003 hand-off m1), then `prepareCustomerSignoff` with the creator (read through Fulfillment) as signer at the instruction's instant and the staff user as recorder (D-11) |
| `RecordServiceOutcome` | no route (review M5; OD-SVC-002-03) | - | built and tested server-side only (OD-W5-09: "built and tested server-side only"); `prepareServiceOutcome`; the code must be on the governed list, which does not exist yet: refused (D-15, OD-SVC-002-02) |
| `CloseWorkOrder` | no route (review M5; OD-SVC-002-03) | - | built and tested server-side only; `closeWorkOrder` (needs the recorded sign-off) |
| `RecordRejectionPathChoice` (amendment, review M3) | the assigned technician | `POST /technician/work-orders/{id}/rejection-path` | `prepareRejectionPathChoice`: RESUME or CANCEL, once per rejected change, while `CUSTOMER_REJECTED` (D-24) |
| `ConfirmRejectionPath` (amendment, review M3) | a person (`work-order.rejection-path.confirm`) | `POST /manage/work-orders/{id}/rejection-path/confirm` | `resumeAfterRejection` (assignment must be live) or `cancelAfterRejection` with both actors, and the confirmation written once, one transaction (D-24) |

The internal moves with no command of their own (specification amendment of 2026-11-24) are triggered as follows: `beginTechnicianReview` inside `AcceptWorkOrder`; the three visit moves inside `ConfirmScope` (and by FIX-SVC-004's `TECHNICIAN_ARRIVED` consumer); `openCustomerReview` inside the audited sign-off path only; `resumeApprovedWork` inside `ApproveScopeChange`; `resumeAfterRejection` and `cancelAfterRejection` inside `ConfirmRejectionPath` (D-24); `supersedeWorkOrder` inside `CreateWorkOrder`.

## 4. Queries (purpose-built DTOs; each read in its own transaction)

| Query (spec section 8) | Technician (assignee) | Homeowner (property grant; creator or household) | Staff |
| --- | --- | --- | --- |
| `GetWorkOrder` | `GET /technician/work-orders/{id}` | `GET /work-orders/{id}` | `GET /manage/work-orders/{id}` |
| `GetCurrentScope` | `GET /technician/work-orders/{id}/scope` | `GET /work-orders/{id}/scope` | - |
| `GetScopeHistory` | `GET /technician/work-orders/{id}/scope-history` | `GET /work-orders/{id}/scope-history` | - |
| `GetTechnicianFindings` | `GET /technician/work-orders/{id}/findings` | - (OD-W5-10: the homeowner sees a status, not the technician's notes) | - |
| `GetCompletionEvidence` | `GET /technician/work-orders/{id}/evidence` | - (OD-W5-10: homeowner-visible evidence is a separate privacy decision) | - |
| `GetServiceOutcome` | - | `GET /work-orders/{id}/outcome` | - |
| `GetCustomerApprovalStatus` | - (the technician reads `GetScopeHistory`) | `GET /work-orders/{id}/approval-status` | - |
| A-3 `ListMyWorkOrders` | `GET /technician/contractors/{contractorId}/work-orders` (review m2) | - | - |
| `GetRejectionPath` (review M3) | - | - | `GET /manage/work-orders/{id}/rejection-path` |
| A-3 `ListWorkOrdersForServiceRequest` | - | `GET /service-requests/{requestId}/work-orders` | `GET /manage/service-requests/{requestId}/work-orders` |

DTOs carry no assignment, technician, user, actor id, bucket or object key, no price (OD-W5-04) and no free text a viewer should not see; each has a key-allowlist test. The two list queries are added to specification section 8 by the dated amendment (wording in section 10 of this record; worded so the workspace validator does not read them as manifest names, as FIX-FUL-002 did with its list queries).

## 5. Error codes (stable, new, owner `FIX-SVC-002`)

FIX-SVC-001's six and FIX-SVC-003's nine stay. New: `SERVICE_REQUEST_INVALID` (400, `details.fields`), `SERVICE_IDEMPOTENCY_MISMATCH` (409), `SERVICE_PORT_UNAVAILABLE` (503, retryable), `SERVICE_ASSIGNMENT_NOT_FOUND` (404), `SERVICE_ASSIGNMENT_ENDED` (409), `SERVICE_STORAGE_UNAVAILABLE` (503, retryable), `SERVICE_EVIDENCE_LIMITS_NOT_SET` (422), `SERVICE_EVIDENCE_LIMIT_EXCEEDED` (422), `SERVICE_EVIDENCE_NOT_PENDING` (409), `SERVICE_EVIDENCE_NOT_UPLOADED` (409), `SERVICE_EVIDENCE_MISMATCH` (422, `details.fields`), `SERVICE_OUTCOME_CODES_UNCONFIGURED` (422, `details.ops_review`). `VERSION_CONFLICT` (409) is the platform's. Mapping: `SERVICE_ACTOR_NOT_PERMITTED` and an unknown or foreign work order answer one byte-identical non-participant refusal (D-18).

## 6. Authorization: permission keys and who holds them (migration `0055`, owner `customer-identity`)

| Key | Resource type | Held by | Routes |
| --- | --- | --- | --- |
| `technician.work-order.read` | organization (the assignee's contractor, resolved from the work order) | role `technician` | the six technician reads |
| `technician.work-order.progress` | organization | `technician` | accept, start, complete |
| `technician.work-order.record` | organization | `technician` | findings, tasks, parts, evidence request and attach |
| `technician.work-order.scope` | organization | `technician` | confirm scope, request scope change |
| `work-order.read` | property (the request's property) | household `owner` and `member` | the homeowner reads |
| `scope-change.decide` | property | household `owner`; the command narrows it to the request's creator (OD-W5-05) | approve, reject (`recentAuthentication`, ADR-0014 decision 2) |
| `work-order.create` | platform | `platform_admin` | `POST /manage/work-orders` |
| `work-order.homeowner-instruction` | platform | `platform_admin` | sign-off only (the outcome and close routes were removed in the review round, M5) |
| `work-order.rejection-path.confirm` | platform | `platform_admin` | confirm the recorded path after a rejection (review M3) |
| `work-order.staff-read` | platform | `platform_admin` | the two staff reads |

Staff routes are under `/api/v1/manage` with the staff session rules (H-S1 wrapper). The staff sign-off is a power action (a sign-in within 15 minutes): the founder's power-action list does not name it, and the lead applied the stricter rule (fail closed) pending the owner's word (review M5); it is added to the pinned list in `staff-routes.test.ts` with that note. The technician routes declare no session age, as FIX-FUL-002 Part B's (the 12-hour rule is the `technician.self.*` surface's). After the route's grant, every technician command re-checks that the work order's technician is one of the caller's **ACTIVE** Supply rows (D-13); every homeowner decision re-checks that the caller is the request's creator. Census after `0055`: 129 permission keys; `platform_admin` 77 links, `technician` 17, `homeowner` 18 (unchanged; property keys are household-linked).

## 7. Decision list

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Shape | The FIX-FUL-002 shape: `application/commands` (runtime, one module per family), `application/queries`, `application/ports`, `contracts/application.ts` (the `./application` entry, importable from `apps/` only), a composition in `apps/api`, one route module | A transition service in the domain |
| D-2 | No split (W5-C8) | One branch; see section 1 | Two parts |
| D-3 | OD-SVC-003-01 option N (**narrowed in review M2**: the predicate is interim, see the review record) | `supersedeWorkOrder(workOrder, { assignment, reassignment })` in `work-order-operations.ts`: legal from `CREATED`, `ACCEPTED`, `TECH_REVIEW`, `SCOPE_CONFIRMED`, `SCHEDULED`, `EN_ROUTE`, `ARRIVED` to `CANCELLED` (seven rows); the fact must be the work order's own assignment (`TypeError` otherwise) and must carry an end instant (`SERVICE_PRECONDITION_NOT_MET`, `ASSIGNMENT_NOT_ENDED` otherwise); no actor (it is a consequence of a Fulfillment fact, not anyone's choice; the command's caller is audited). `CreateWorkOrder` runs it only for an open work order of the **same request** whose assignment ended, while creating the work order of the request's **new live assignment**: so it fires exactly after GAP-2 plus `assignTechnician`. `IN_PROGRESS` and later stay refused: `SERVICE_OPEN_WORK_ORDER_EXISTS` reaches a person through OD-W5-02. Specification amendment (section 10 of this record) with a parseable `text` block; the arrow test reads it | An actor-chosen cancel (option A, not decided); cancelling when the old assignment ended without a new one (not the decided trigger) |
| D-4 | Already-assigned Wave 4 requests (FIX-SVC-001 hand-off 1) | The staff `CreateWorkOrder` route is the backfill: the audited script (OD-W5-02) calls it per live assignment. FIX-SVC-004's consumer catch-up is H-1 | A migration backfill (cross-schema read) |
| D-5 | `beginTechnicianReview` trigger | Inside `AcceptWorkOrder`, same transaction, two records | A brief-opened trigger (the brief is Fulfillment's route) |
| D-6 | Idempotency | HTTP: `Idempotency-Key` on every POST. Domain: a fresh `operationId` per handler run claimed in `service.aggregate_operations` (`SERVICE_IDEMPOTENCY_MISMATCH` for another command); a replayed run returns the aggregate unchanged. `CreateWorkOrder` is also idempotent by `UNIQUE (assignment_id)`. Evidence upload: the operation id is the evidence id (Supply precedent) | One key table per command |
| D-7 | Scope versions | The client sends only the work description; the server computes `basedOn` (the latest in `TECH_REVIEW`; the authorised one in `IN_PROGRESS`) and passes it to `prepareScopeVersion`. This closes the FIX-SVC-001 item 6 cases: a first version with a `basedOn`, or a change naming another work order's versions, cannot be expressed by a client, and `assertScopeHistory` refuses foreign rows | A draft-scope command (no specification source) |
| D-8 | `resumeApprovedWork` trigger | Inside `ApproveScopeChange` (the hand-off's option); `CUSTOMER_APPROVED` is passed through in one transaction with three records | Waiting for a technician action (an extra command no source names) |
| D-9 | Stale approval (invariant 4) | The body carries `expected_version` (the change version seen) and `proposed_scope_version_id`; `SERVICE_SCOPE_VERSION_STALE` and a racing `VERSION_CONFLICT` both answer 409 and write nothing; two concurrent approvals commit one | Comparing only the loaded row |
| D-10 | Must a part name a task? | No: optional, as FIX-SVC-003 D-12 allows (a task-less part is only possible in `IN_PROGRESS`) | Mandatory task (no source) |
| D-11 | Audited sign-off path (OD-W5-09; **revised in review M5**) | Staff route, a staff power action (recent sign-in within 15 minutes: the founder's list does not name it; the lead applied the stricter rule pending the owner's word). Body `{ expected_version, instruction_reference, instruction_received_at }`: the person cites the homeowner's explicit instruction (who gave it, how, any reference; free text of 1 to 1000 code points, the audit reason bound) and when it was given (not in the future, not before the technician completion); the signer is the request's creator read through Fulfillment, signed off at the instruction's instant; the recorder the staff user (`RECORDER_IS_SIGNER` if equal); `openCustomerReview` then the sign-off, one transaction; audit row `work-order.signoff.recorded-for-homeowner` with the reference as its reason and the instant and `instructed_by: REQUEST_CREATOR` in its summary. The staff OUTCOME and CLOSE routes are removed (OD-W5-09 grants a person the sign-off only); the commands stay unrouted, built and tested server-side as OD-W5-09 says, pending OD-SVC-002-03. No homeowner sign-off route in Wave 5 (FIX-HO-014 is Wave 7) | A constant audit reason (the first round) |
| D-12 | Fulfillment port | `ServiceFulfillmentPort`: `assignment(assignmentId)` -> `{ assignmentId, serviceRequestId, technicianId, endedAt, liveAppointment: { appointmentId, state } | null }` and `request(serviceRequestId)` -> `{ propertyId, requesterUserId }`. Composed in `apps/api` over one additive Fulfillment lookup (`assignmentContext`) and the existing `requestFacts`, each in its own transaction on the decision pool (ADR-0011 P1). Live appointment: the newest appointment of the assignment not `RESCHEDULED` | A Fulfillment table read (forbidden) |
| D-13 | Technician identity and OD-W4-10 / GAP-1 | `ServiceTechnicianPort.techniciansOfUser(userId)` -> rows with status, over the Supply facade. A technician command acts only when the work order's technician is one of the caller's rows **and** that row is `ACTIVE`: a suspended or removed assignee is refused with the non-participant answer (OD-W4-10 open: fail closed; GAP-1's rule for the visit) | ACTIVE-or-SUSPENDED (Fulfillment's shared rule) |
| D-14 | Completion conditions (OD-W5-08; **revised in review M4**) | A declared policy `service.completion-evidence` (`src/policies/completion-evidence.ts`; ADR-0010 PE-17, PE-22, PE-25; the Supply step-policy precedent): parameters `minimumBeforeCount`, `minimumAfterCount`, `minimumScopeChangeCount`, `minimumCompletionCount` (integers; OD-W5-08 option B decides one list for all trades of required evidence, nothing else is encoded); context = the work order id and the verified evidence counts per kind; reasons `CONDITIONS_MET`, one `*_EVIDENCE_SHORT` per kind, `CONDITIONS_EMPTY` (every minimum zero is not a list), `VALUES_INVALID`. `CompleteWork` evaluates it through the policy port (Trust & Risk `EvaluatePolicy`) after the state check; no active version, `review`, empty or invalid: `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` (`ops_review`, today's behaviour); a shortfall: `NOT_MET` with the kinds; allow: the decided version's values (read with `readDecidedPolicyValues`, allowlisted) become the conditions the FIX-SVC-003 rule checks again; the decision id is stored on `service.technician_completions.policy_decision_id` (migration 0058) and in the audit row with the policy name and version. Declared in `apps/api` and `apps/worker` (and the e2e server); snapshot entry and committed context schema. Values only from an approved, activated version per environment. The waiver is not built (H-5). The evaluation follows the operation claim, the idempotency claim ADR-0011 S3 exempts (the FIX-FUL-002 F7 reading) | A constant list; the untyped configuration port of the first round (no PE-22 decision record) |
| D-15 | Outcome codes | `ServiceOutcomeCodesPort.current()` returns `null` in production; `RecordServiceOutcome` refuses `SERVICE_OUTCOME_CODES_UNCONFIGURED` until the founder names the list (OD-SVC-002-02). The repository's grammar check stays | Any grammar-valid code (an invented open vocabulary) |
| D-16 | Assignment end at completion (OD-W5-11, G-9) | Not done here: ADR-0011 T1 forbids writing two schemas in one transaction and Fulfillment exposes no command for it; FIX-SVC-004 ends it from `WORK_COMPLETED` (H-1) | A Fulfillment table write |
| D-17 | Evidence upload (OD-SVC-001-01) | Config `SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES` and `SERVICE_EVIDENCE_MAX_SIZE_BYTES` in `apps/api` (both or neither, the #386 rules mirrored in `scripts/railway/rules.mjs`), manifests carry `image/jpeg,image/png,image/heic` and `20971520` on `fixora-api` in Development and Staging. The store is the Diagnosis one (composed when the five storage keys are set). Key `work-orders/{id}/{kind}/{evidenceId}`. The link lives 900 seconds (the Supply constant). **File count (OD-SVC-002-01, open):** no total is applied; the one structural guard is that a work order holds at most one unconfirmed upload: a new request abandons the earlier unconfirmed one (`rejectEvidenceUpload`, the FIX-SVC-003 row for an abandoned upload). Confirmation verifies the stored object (size and type) before `confirmEvidenceUpload` | A number of open slots (an invented value) |
| D-18 | Non-participant answer (**corrected in review m1**: the first round's "one byte-identical 403" was false over HTTP, because the Authorizer answers `AUTH_FORBIDDEN` and the commands answered `SERVICE_ACTOR_NOT_PERMITTED`) | Inside the domain every non-participant case (unknown or foreign work order, another technician, a non-ACTIVE row, an ended assignment, a homeowner decision by anyone but the creator, a rule's actor refusal) is `SERVICE_ACTOR_NOT_PERMITTED`; the route layer maps it to exactly the Authorizer's refusal (`new AppError(AUTH_FORBIDDEN)`: same status, code, message, no details), and no route publishes `SERVICE_ACTOR_NOT_PERMITTED`. The upload request checks the participant before any input, configuration or storage refusal. A state refusal is only reachable after the participant check passed (FIX-SVC-003 m5b). An unknown and a foreign evidence id (or scope-change id) of a participant's own work order answer alike (`..._NOT_FOUND`). Tested over HTTP by comparing status and error block | 404 for unknown (existence oracle) |
| D-23 | Live assignment (review M1) | Every technician command, query, upload request and attach, every homeowner decision, and the RESUME confirmation read the work order's assignment through the Fulfillment port before the first write and refuse as a non-participant once it ended (or no longer names the work order's technician and request). The homeowner's own reads stay allowed after the end (their history); a displaced technician reads nothing (OD-W4-09's after-access period is open: refuse). A displaced technician's StartWork racing the new work order's creation never wins (tested, five rounds) | Trusting the Supply row alone (an ended assignment kept its technician able to act) |
| D-24 | The path after a rejection (review M3; OD-W5-06 option A) | Migration 0058 adds `service.rejection_path_choices` (RESUME or CANCEL, one per rejected change, chooser held to the work order's technician and the change to the same work order by composite keys; identity and choice fixed, the confirmation written once; never deleted; INTERNAL, the confirmer column CONFIDENTIAL; one deferred retention class `service-rejection-path-choice`). `RecordRejectionPathChoice` (technician, `technician.work-order.progress`) writes it under the work-order version; `ConfirmRejectionPath` (a person, `work-order.rejection-path.confirm`) runs `resumeAfterRejection` (assignment must be live) or `cancelAfterRejection` with both actors and writes the confirmation, one transaction; `GetRejectionPath` lets the person read what they confirm. Both commands are specification section 7 amendment names and manifest entries. A person cannot overrule the technician's choice here (not decided) | An audit row as the store (not readable by the domain) |
| D-25 | Migration numbering | `0055` (Identity permissions; the review round added `work-order.rejection-path.confirm`) and `0058` (service; 0056 and 0057 are reserved for other lanes: local, uncommitted stand-ins keep `db:validate` contiguous). If renumbered at merge, see the review record for every place the number appears | |
| D-19 | Audit | Every state-changing command writes one row: actor, action (`work-order.<verb>`), resource `work_order:<id>`, before/after state and version, closed codes; no text, no object key | Audit only privileged commands (the homeowner decision is an approval: specification section 15) |
| D-20 | Events seam | `TransitionSink` port; the composition uses `PENDING_TRANSITION_SINK` (writes nothing, counts `service.transitions_unpublished`); a test pins it; FIX-SVC-004 replaces it with the outbox writer (FIX-FUL-002 G-1/G-2) | Routes held back until FIX-SVC-004 |
| D-21 | Serialization | Every POST opts in to the pipeline's bounded `serializationRetries: 2` (FIX-FUL-002 ruling 4) | Client retry only |
| D-22 | Boundary scan | The domain's import allowlist grows by the platform packages the application needs (`platform-audit`, `platform-auth`, `platform-observability`, `platform-storage`, `platform-adapters` type); the SQL scan is unchanged and now also scans `application/` | |

## 8. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| Each command and query exists with an explicit DTO and a stable error code | `application/commands/application.integration.test.ts` (every command on real PostgreSQL), `application/queries/dto.test.ts` (key allowlists), `contracts/application.contract.test.ts` (the exported command, query and error lists), `apps/api` `api.contract.test.ts` |
| Stale approval returns a conflict and writes nothing | `application.integration` (stale change version, stale proposed version, moved base) |
| Extra work needing approval cannot start without a current approval | `application.integration` (task under a pending proposal refused; after approval accepted) |
| Completion with conditions unmet or none configured is refused | `application.integration` (null port: `UNCONFIGURED`; fixture list short: `NOT_MET`; met: `COMPLETED`) |
| Same idempotency key returns the prior result; two concurrent approvals produce one | `application.integration` (replayed operation id; operation id of another command), `concurrency.integration.test.ts` (two approvals, approve racing reject, five rounds) |
| OpenAPI updated and drift check passes | `pnpm contracts:validate`, `apps/api` `api.contract.test.ts` |
| OD-SVC-003-01 option N | `machines.test.ts` (spec arrows including the amendment block), `plan-table.test.ts`, `work-order-operations.test.ts`, `application.integration` (supersede on reassignment; `IN_PROGRESS` stays refused) |
| Every route's allow and refuse basics | `apps/api/src/service-routes.integration.test.ts` (real pipeline, fake authorizer grants: each route allowed for its holder and refused without the key; non-participant identical bodies; recent sign-in on approve) |

## 9. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-SVC-002-01 (new)** | How many evidence files a work order may hold (OD-SVC-001-01 left it to this plan) | No total is applied and none is invented; the one structural guard is one unconfirmed upload per work order (D-17). Registered |
| **OD-SVC-002-02 (new)** | The closed list of service outcome codes a person may record (A-9, OD-W5-09) | `RecordServiceOutcome` refuses `SERVICE_OUTCOME_CODES_UNCONFIGURED`; closure does not need an outcome. Registered |
| **OD-SVC-002-03 (new, review M5)** | May staff record the outcome and close a work order on the homeowner's behalf, and what must the record cite? | No staff route records an outcome or closes; the commands exist server-side only (OD-W5-09). Registered |
| OD-W5-08 (decided B; content open) | The governed completion list | `service.completion-evidence` declared; no active version, completion refuses `UNCONFIGURED` (D-14) |
| OD-W4-10 (carried, open in part) | Suspended assignee | ACTIVE only (D-13) |
| OD-W5-02 (decided) | The person's tool is the audited script calling these commands | Staff routes only call commands |
| OD-SVC-003-01 (**decided 2026-11-24, option N**) | Supersession on reassignment | Built (D-3) |

Nothing is invented.

## 10. Specification amendment wording (added to `docs/04-domains/06-service-execution.md`)

See the "Amendment 2026-11-24: FIX-SVC-002" section of the specification: the supersession edge (OD-SVC-003-01 option N) with its `text` block, the triggers of the moves with no command, and the two list queries.

### WorkOrder supersession (OD-SVC-003-01 option N)

The rows `plan-table.test.ts` holds equal to the code, beside the FIX-SVC-003 plan's sixteen.

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `CREATED` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |
| `ACCEPTED` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |
| `TECH_REVIEW` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |
| `SCOPE_CONFIRMED` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |
| `SCHEDULED` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |
| `EN_ROUTE` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |
| `ARRIVED` | `supersedeWorkOrder` | `CANCELLED` | OD-SVC-003-01 option N |

## 11. Hand-offs

### From the FIX-SVC-001 and FIX-SVC-003 plans (each implemented or re-handed off)

| Hand-off | Outcome |
| --- | --- |
| Repository read of every work order of a request, fed to `prepareWorkOrder` | Built: `listWorkOrdersForServiceRequest` |
| Decision and work-order change in one transaction (approve, reject) | Built |
| Proposal version, then the request, in one transaction | Built |
| Each child write's expected version | Built: every `prepare*` result's `expectedVersion` |
| After `confirmScope`, the due visit moves with the live appointment through the Fulfillment port, same transaction | Built |
| Triggers for moves with no command | Built (section 3), except the after-rejection pair (next row) |
| Store the technician's after-rejection choice until a person confirms; call `resumeAfterRejection` / `cancelAfterRejection` with both actors | **Built in the review round (M3, D-24)**: migration 0058, `RecordRejectionPathChoice`, `ConfirmRejectionPath`, `GetRejectionPath`. (The first round re-handed it off for want of a migration number; the lead allotted 0058) |
| Pass the OD-W5-08 configuration to `completeWork` (null until it exists) | Built as a declared policy evaluated through Trust & Risk (D-14, review M4); no active version refuses |
| Audited staff sign-off running `openCustomerReview` first | Built (D-11) |
| Map `SERVICE_ACTOR_NOT_PERMITTED` and state refusals to the non-participant answer | Built (D-18) |
| Validate a first scope version with a `basedOn`, and a scope change pointing at another work order's versions | Built by construction (D-7) |
| Whether a part must name a task | Decided: no (D-10) |
| Creation for already-assigned Wave 4 requests | Built for the script (D-4); the consumer catch-up is H-1 |
| Publish the DTOs | Built: the query DTO types join `contracts/public.ts` |
| Who records outcomes (A-9) | A person at the homeowner's instruction; list open (D-15) |
| Evidence upload refused until OD-SVC-001-01 is decided | Decided; wired as configuration (D-17) |

### To later requirements

- **H-1 FIX-SVC-004:** the `TECHNICIAN_ASSIGNED` consumer calls `createWorkOrder` (needs a registered system actor admitted by the command; today only a user actor is accepted) and treats `SERVICE_OPEN_WORK_ORDER_EXISTS` as "record for a person, acknowledge" (OD-W5-02); its catch-up creates work orders for live Wave 4 assignments; the outbox writer replaces `PENDING_TRANSITION_SINK` (flip the pin); end the assignment from `WORK_COMPLETED` (OD-W5-11, D-16); the `TECHNICIAN_ARRIVED` consumer runs `dueVisitMoves` as the FIX-SVC-003 hand-off says; activate `service-aggregate-operation` retention.
- **H-2 FIX-SVC-005:** the full authorization and failure matrix over these 31 routes; the "approver is not the technician's own user" independence row.
- **H-3 the after-rejection path:** built in the review round (D-24). Whether a person may overrule the technician's recorded path (rather than only confirm it) is not decided; FIX-SVC-005 tests the confirmer is not the technician's own user.
- **H-6 evidence (review m3):** (a) an abandoned slot keeps its `REJECTED` row with key and bucket, so a cleanup can find an object uploaded to it; the cleanup belongs with the R2 lifecycle work (no deletion now, OD-W5-11); (b) the signed upload link is part of the idempotent answer stored for 30 days, exactly as the Diagnosis (`requestMediaUpload`) and Supply (`requestCredentialEvidenceUpload`) upload routes do (the review's citation that those precedents avoid it is not right: both are `idempotency: 'required'` and store the answer); the link expires within 900 seconds; redacting links from stored answers is a platform change for all three routes (FIX-API-003 owner); (c) done; (d) the content type is the client's declaration bound into the signature and compared on attach; no content sniffing exists (as Supply); (e) no signed READ link exists: who may view work-order evidence is undecided (OD-W5-10 keeps the homeowner's view a separate privacy decision; FIX-TECH-010 and FIX-HO-011 ask).
- **H-7 FIX-HO-011 (review m7):** household members (not only the creator) read the technician-written scope text through `work-order.read`; OD-W5-10 does not explicitly decide whether members see it. FIX-HO-011 confirms it with the owner before showing it to members.
- **H-4 whoever builds the GAP-2 Fulfillment edge (review M2):** Fulfillment stores no reason when an assignment ends (migration 0041 says so), so the supersession uses an INTERIM predicate: the old assignment ended AND the request's current live assignment is a different one of the same request made at or after that end, on a request that is not closed (`CANCELLED`, `UNFULFILLED`). The GAP-2 builder must expose the end reason (an additive field on `assignmentContext`) and narrow `supersedeWorkOrder` and `CreateWorkOrder` to the takeover reason, the founder's words. **Closed by FIX-FUL-008 (2026-11-24):** Fulfillment stores and exposes the end reason (`assignmentContext.endReason`; `REQUEST_CANCELLED`, `STAFF_TAKEOVER`, `UNRECORDED`), the port carries it, `supersedeWorkOrder` refuses any end but `STAFF_TAKEOVER` (`ASSIGNMENT_NOT_TAKEN_OVER`) and `CreateWorkOrder` asks the pure rule instead of a copy of the predicate (`docs/implementation/FIX-FUL-008-plan.md` D-11); the specification amendment no longer says interim.
- **H-5 OD-W5-08 content and waiver:** the governed list arrives as configuration behind `CompletionConditionsPort`; the waiver (a person's recorded manual action) is built with it.
- **Client requirements:** FIX-TECH-007 to 012 use the technician routes; FIX-HO-011 and FIX-HO-012 the homeowner routes (approve and reject need a recent sign-in, ADR-0014); FIX-HO-014 (Wave 7) adds the homeowner's own sign-off route.

## 12. Completion record

Built on `req/FIX-SVC-002-service-application` from `04f36b36`, not pushed. Review tier HIGH and a security review are next; the reviewer reads section 7 (D-3, D-11, D-13, D-17 and D-18 are the judgment calls), section 9 and section 11 (H-3).

### What changed

- **Domain** (`domains/service-execution`): `supersedeWorkOrder` and its seven table rows (OD-SVC-003-01 option N); the application layer (`src/application/commands`, `queries`, `ports`), the `./application` entry, the DTO types published on `.`, twelve `SERVICE_*` application codes, two repository reads (`listWorkOrdersForServiceRequest`, `listWorkOrdersForTechnicians`), the boundary allowlist widened (D-22); the spec-arrow test now also parses the dated amendments' `text` blocks (23 edges), the plan-table test reads this record's supersession table, the machine driver test covers 15 x 17 pairs (23 legal). The 0054 terminal-state tie test needed no change: the terminal set is unchanged.
- **Fulfillment** (additive, D-12): `lookups.assignmentContext` and its integration test.
- **Identity seed**: migration `0055_identity-service-execution-permissions.sql`; census 128 keys, `platform_admin` 76 links, `technician` 17; the API authorization matrix.
- **API**: `src/routes/service-execution.ts` (30 routes), `src/composition/service-execution.ts`, the bootstrap (a Fulfillment instance on the decision pool for the port), `SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES` and `SERVICE_EVIDENCE_MAX_SIZE_BYTES` (config, `.env.example`, README), the test harnesses (`identity-api`, `e2e-server`, `domains` stub), pinned counts (routes 171 -> 201, published operations 168 -> 198, staff routes 54 -> 60, the homeowner recent-sign-in list gains `approveScopeChange` and `rejectScopeChange`; the founder's power-action list is unchanged).
- **Contract**: 30 operations and 27 schemas in `contracts/api/openapi.yaml`; generated artefacts and `@fixora/api-client` types regenerated (201 operations).
- **Deployment manifests**: `deploy/railway/development.json` and `staging.json` carry `SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES=image/jpeg,image/png,image/heic` and `SERVICE_EVIDENCE_MAX_SIZE_BYTES=20971520` on `fixora-api`; `scripts/railway/rules.mjs` holds the pair together (mirror of `limitPairFrom`). **Seal-then-apply:** neither value is secret; the storage keys already exist on `fixora-api` in both environments; after merge the owner (or the lead with the owner's go) applies the two variables with the manifest tool and redeploys `fixora-api`, as #386 did. Until then uploads refuse with `SERVICE_EVIDENCE_LIMITS_NOT_SET`.
- **Docs**: this record; the specification amendment of 2026-11-24 (FIX-SVC-002); the founder register (OD-SVC-003-01 decided, OD-SVC-002-01 and 02 registered, section 1 summary); the round-17 addendum of 2026-11-24; the requirement status IN PROGRESS; both READMEs.

### Validation (real numbers, local PostgreSQL 16 `fixora_test_svc002`, Redis database 13)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | up to date (lockfile importers edited by hand: offline) |
| `pnpm build` | 53 of 53 tasks |
| `pnpm lint` | 87 of 87 tasks; the one pre-existing `homeowner-web` warning |
| `pnpm format:check` | clean |
| `pnpm typecheck` | 85 of 85 tasks |
| `pnpm test:architecture` | 27 passed |
| `pnpm run db:validate` | OK, 55 migrations (0001..0055) |
| `pnpm run contracts:validate` | OK, 201 operations, artefacts current, baseline compared |
| `pnpm run test:contract` | 43 of 43 tasks |
| `pnpm run events:validate` | OK, 180 catalogued types, 88 registered contracts (unchanged) |
| `check-planning-docs.mjs` | OK (135 files) |
| `pnpm run workspace:test` | 1398 passed |
| Service Execution unit / contract / integration | 21 files 212 tests / 2 files 11 tests / 7 files 76 tests (19 of them FIX-SVC-002's command and race suites) |
| Fulfillment unit / contract / Part B integration | 290 / 41 / 34 (the lookup test included) |
| `apps/api` unit / contract | 48 files 937 tests / 7 tests |
| `apps/api` targeted integration | `service-routes`, `authorization-matrix`, `staff-routes`, `bootstrap`, `fulfillment-part-b-access`, `identity-authorization`, `api-client`: 7 files, 44 tests passed |
| Customer & Identity seeds census | 5 passed |
| `platform/database` unit | 402 passed |
| `platform/database` integration | run once at the end: one file (`migrations.integration.test.ts`, its fresh-database cases) failed 10 tests while the other lanes shared the cluster; that file alone, re-run immediately, passed 15 of 15. Not re-run in full, as instructed |
| Not run | repository-wide `pnpm test:integration` and `pnpm test:e2e`; PostgreSQL 18; `railway apply.mjs plan` (it reads the live Railway project, so it was not called) |

### Break-by-hand record

Each rule was broken once by a scripted one-edit mutation, the named suite was run and the file restored (the tree was clean afterwards). **29 of 30 caught**; one equivalent mutant.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | Supersession allowed from `IN_PROGRESS` | `machines` |
| 2 | Supersession with a live assignment | `work-order-operations` |
| 3 | `CreateWorkOrder` supersedes a work order whose assignment is live | `application.integration` |
| 4 | A `SUSPENDED` assignee may act (OD-W4-10, D-13) | `application.integration` |
| 5 | Anyone may decide a scope change (OD-W5-05) | `application.integration` |
| 6 | Approval does not resume work (D-8) | `application.integration` |
| 7 | `ConfirmScope` skips the due visit moves | `application.integration` |
| 8 | Completion with no governed list passes (OD-W5-08) | `application.integration` |
| 9 | Evidence size limit ignored (OD-SVC-001-01) | `application.integration` |
| 10 | Evidence attached without verifying the object | `application.integration` |
| 11 | An earlier unconfirmed upload not abandoned (D-17) | `application.integration` |
| 12 | Outcome recorded with no list (OD-SVC-002-02) | `application.integration` |
| 13 | `expected_version` not compared | `application.integration` |
| 14 | An operation id reused for another command | `application.integration` |
| 15 | Homeowner reads findings (OD-W5-10) | `application.integration` |
| 16 | A non-pending default sink (D-20) | `application.contract` |
| 17 | A DTO leaks the technician id | `dto.test` |
| 18 | The application imports another domain | `boundary.test` |
| 19 | An amendment arrow removed from the specification | `machines` |
| 20 | A supersession row missing from this record | `plan-table` |
| 21 | Approve loses its recent sign-in | `service-execution.test`, `staff-routes.test` |
| 22 | Creation route not a staff route | `service-execution.test` |
| 23 | Partial `SERVICE_EVIDENCE_*` accepted by the config | `config.test` |
| 24 | Partial set accepted by the Railway rules | `manifest.test.mjs` |
| 25 | A manifest value differs from the decided 20,971,520 | `manifest.test.mjs` |
| 26 | The live appointment includes a `RESCHEDULED` one | **not caught: equivalent mutant.** A reschedule always creates the replacement after the retired row, so the newest row is never `RESCHEDULED` in any reachable state; the filter is defensive |
| 27 | The decision uses the loaded change version, not the one seen (invariant 4) | `application.integration` |
| 28 | A technician grant dropped from migration `0055` | `authorization-matrix.integration` |
| 29 | A second pending request answered as a state refusal | `application.integration` |
| 30 | An unknown work order resolves to a real property (oracle) | `service-routes.integration` |

DONE only by the reconciliation after merge to `main`. After merge: migration `0055` applies on Development and Staging (reference rows only), the smoke ledger moves to 0055, and the two `SERVICE_EVIDENCE_*` variables are applied to `fixora-api` (above).

## Review record (tier HIGH with security review, one independent reviewer, 2026-11-24)

No Blocker; five Majors and eight minors; verdict "not mergeable as is". Each cited fact was checked before any change; one citation was not right (m3 (b), below). Lead rulings applied where the reviewer asked for one.

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | No command checked that the assignment is still live | Confirmed. `requireLiveAssignment` (runtime): every technician command, the upload request and attach, every technician read, every homeowner decision and the RESUME confirmation read the assignment through the Fulfillment port before the first write and refuse as a non-participant once it ended (D-23). The homeowner's reads stay allowed; a displaced technician reads nothing (OD-W4-09 open: refuse). Tests per family and the displaced-technician StartWork race against the new work order (five rounds; StartWork never wins) |
| M2 | Option N's predicate wider than the founder's words | Confirmed: Fulfillment stores no end reason (migration 0041: "No end reason is stored"). Interim predicate per the ruling: the old assignment ended AND the request's current live assignment is a different one of the same request made at or after that end; a closed request (`CANCELLED`, `UNFULFILLED`) takes no work order. `assignmentContext` gained `assignedAt` and `serviceRequestState` (additive, read only). In the pure rule (`NOT_REASSIGNED`), the command, the specification amendment (marked interim) and hand-off H-4 to the GAP-2 builder; the "with no change here" sentence is gone. Tested against the real Fulfillment lookup (route suite) and the fake port |
| M3 | `CUSTOMER_REJECTED` stuck | Built (D-24): migration 0058, two commands (section 7 amendment names, manifest entries), three routes, `work-order.rejection-path.confirm` in 0055, audit rows, named-constraint tests, retention class |
| M4 | ADR-0010 PE-22 | Built (D-14): declared `service.completion-evidence`, evaluated through Trust & Risk, decision id stored on `technician_completions.policy_decision_id` (0058) and audited; declared in `apps/api`, `apps/worker` and the e2e server; snapshot entry, committed context schema, `declared_policies` 11 -> 12 in both bootstrap suites; a real-Trust-&-Risk route suite (no active version refuses; an activated version allows once met) |
| M5 | Staff outcome and close beyond OD-W5-09 | Routes removed (their key `work-order.homeowner-instruction` stays: the sign-off uses it; no key was removed). The two commands stay unrouted, built and tested server-side as OD-W5-09 says ("sign-off, outcome and closure are built and tested server-side only"), which the requirement's acceptance criterion (each section 7 command exists) also needs. OD-SVC-002-03 registered. The sign-off requires a cited instruction (reference, when) audited as the reason, and is a staff power action: the founder's power-action list did not name it; the lead applied the stricter rule (fail closed) pending the owner's word |
| m1 | "Byte-identical 403" false over HTTP | Confirmed. Route layer maps `SERVICE_ACTOR_NOT_PERMITTED` to `AUTH_FORBIDDEN`; no route publishes the former; the upload request checks the participant first. HTTP tests compare status and error block for an unknown id, another company's technician, a same-company colleague, a non-ACTIVE assignee, an ended assignment (accept and upload), a household member, a co-owner who is not the creator, another household; foreign vs unknown evidence id answer alike. Scope-change id: an unknown change of the creator's own work order is a 404 to the creator only (a participant) |
| m2 | List authorised in one organization, data from all | Confirmed. `GET /technician/contractors/{contractorId}/work-orders`, authorised in that contractor (existence confirmed through Supply), returning only work orders of the caller's ACTIVE rows there. Tested with a technician in two companies |
| m3 | Evidence | (a) the abandoned slot keeps its `REJECTED` row with key and bucket; cleanup handed off (H-6). (b) **Citation not right:** the Diagnosis (`requestMediaUpload`) and Supply (`requestCredentialEvidenceUpload`) upload routes are both `idempotency: 'required'` and store their answer, signed link included, in the idempotency record; neither redacts. This route therefore follows them; the link expires within 900 seconds; redaction for all three is handed off (H-6). (c) limits before the store (tested). (d), (e) stated and handed off |
| m4 | Reads inside the transaction | ConfirmScope now reads the Fulfillment fact in `asAssignedTechnician`, before the operation claim (the plan's claim is now true); the attach inspect is bounded by the request's deadline signal (`request.signal`) |
| m5 | Lists | The request list is bounded in SQL (`LIMIT`); the technician list stays newest-50 with no cursor, as FIX-FUL-002's technician lists, recorded in the query |
| m6 | Harness suites | Run: every `apps/api` suite that uses `startIdentityApi` (61 files) plus `bootstrap.integration` (completion record) |
| m7 | Members reading scope text | Hand-off H-7 to FIX-HO-011 |
| m8 | This record | Added |

**Every place the number 0058 appears:** the file name `platform/database/migrations/0058_service-rejection-path-and-completion-decision.sql`, its first header line, and this record (D-24, D-25, the review record). Every other mention names the migration without its number, so a renumber is a file rename and a header edit (and this record). Local, uncommitted stand-ins `0056_standin-reserved-lane-one.sql` and `0057_standin-reserved-lane-two.sql` (listed in `.git/info/exclude`) keep `db:validate` contiguous on this machine; CI on this branch alone would report `MIGRATION_VERSION_GAP` until the other lanes merge or the lead renumbers.

### Review round: validation and break-by-hand (2026-11-24)

Re-run on the review head with local PostgreSQL 16 (`fixora_test_svc002`), Redis database 13 and the two uncommitted migration stand-ins: install up to date; build 53/53; lint 87/87; format clean; typecheck 85/85; `test:architecture` 27 passed; `db:validate` OK, 58 migrations (0055 and 0058 real, 0056 and 0057 local stand-ins); `contracts:validate` OK, 202 operations; `test:contract` 43/43 tasks; `events:validate` 180 / 88 unchanged; planning docs OK (135 files); `workspace:test` 1398 passed. Unit: Service Execution 220 (contract 12), Fulfillment 290, `apps/api` 942 (contract 7), `apps/worker` 86, `platform/database` 402, `platform/retention` 61 (contract 4), Customer & Identity 206, Trust & Risk 813 (contract 65). Integration: Service Execution 8 files 87 tests; Fulfillment Part B 34; identity seeds 5; `apps/worker` bootstrap 4; `apps/api`: every suite using `startIdentityApi` (61 files, `fulfillment-matrix` included) plus `bootstrap.integration`, one run: 61 of 62 files passed, 602 tests passed, 2 expected fail, 1 todo, 1 failed (`home-permissions.integration`: its permission-row census did not name the Service Execution keys, a first-round omission; fixed, the file re-run alone 5 of 5). `platform/database` integration, one run at the end: 5 of 6 files, 54 of 55 (the `migrations-gate` upgrade case pinned the `service` table count at 12; 0058 makes 13; pin updated, the file re-run alone 8 of 8).

**Pins changed in the review round:** routes 201 -> 202 (`bootstrap.integration`), published operations 198 -> 199 (`api.contract`), staff routes 60 (unchanged in count; outcome and close replaced by the two rejection-path staff routes), power actions + `recordCustomerSignoff`, technician routes 16 -> 17, identity census 128 -> 129 keys and `platform_admin` 76 -> 77, `declared_policies` 11 -> 12 (API and worker), deferred retention classes + `service-rejection-path-choice` (worker bootstrap, retention contract and README), service tables 12 -> 13 (schema suite, `retention.test`, `migrations-gate`), repository methods 33 -> 36, application commands 16 -> 18, queries 9 -> 10, permissions 9 -> 10, Trust & Risk context-schema directory + 1, policy snapshot + 1 entry, Home permission-row census + the Service Execution keys.

**Break-by-hand, round 2:** 28 rows (26 new for the review rules, two first-round rows whose code changed re-run). 27 caught at first; one missed: "the instruction reference is optional" (the domain suite only sent a blank and an over-long reference; the route suite, not in that row's command, caught a missing one). A missing-reference case was added to `review.integration` and the row then caught: **28 of 28**. Rows: M1 live assignment removed from technician commands, the homeowner decision, the evidence steps, technician reads, and an ended assignment read as live; M2 pure rule and command accepting an assignment made before the end, a closed request taking a work order; M3 RESUME confirmed after the end, a second choice allowed by the rule and by 0058, a confirmation rewritable, the path recordable in progress, confirmation not moving the work order; M4 an empty version allowing, the decision id not stored, a deny read as allow, the policy changed after its snapshot, the worker not declaring it; M5 optional reference, no power action, a constant audit reason; m1 no `AUTH_FORBIDDEN` mapping, input checked before the participant; m2 the list ignoring the contractor; m3 (c) storage refused before configuration; round-1 rows 3 and 8 re-run. Not broken by hand: the attach inspect's cancellation (no test can observe it without a slow store) and the SQL page bound of the request list (no fixture of more than 50 work orders).

**Renumbered at merge (lead, 2026-11-24).** FIX-COM-001 was ready first and merged with migration `0055`, so this requirement's migrations merged as `0056_identity-service-execution-permissions.sql` and `0057_service-rejection-path-and-completion-decision.sql`. The files, their header lines, the test comments and the permissions comment changed with it. Lines above that say `0055` and `0058`, and the stand-ins used for local validation, describe the branch before that rename.

