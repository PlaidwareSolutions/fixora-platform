# FIX-SVC-005 - Implementation Record (Service Execution: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-5/FIX-SVC-005.md` (READY; IN PROGRESS on this branch), including its acceptance note of 2026-11-25 handed on by FIX-SVC-004 (H-7). Wave 5, sequence 05 of 23, P0, owner `service-execution`. Review tier **HIGH**: it is the evidence that puts technicians and homeowners on the Service Execution endpoints, and it changes who may approve, confirm and record a sign-off.
**Branch / worktree:** `req/FIX-SVC-005-service-proofs`, `/Users/nawaz/projects/fixora-svc005`, from `origin/main` at `7a9fdf89` (FIX-SVC-001 to 004 merged). Not pushed; no pull request.
**A proving requirement** (the FIX-FUL-005 and FIX-SUP-005 shape): the deliverable is test evidence. A source change is made only where a proof finds a real defect or a hand-off assigns one; each is listed in section 6 with its reason.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once, marked **lead-adopted**. The lead may overturn any decision in review.
**Binding:** FIX-SVC-002 (D-13, D-18, D-23, D-24; hand-offs H-2 and H-3 name this requirement), FIX-SVC-004 (D-7, D-8, D-11, section 5, hand-off H-7 and the dated acceptance note), FIX-FUL-005 (the house pattern: two-way inventories, the nothing-written fingerprint, per-shape failure codes, audit assertions, duplicate delivery over real Redis), ADR-0010 (PE-22), ADR-0011 (S4 to S6), ADR-0012, ADR-0014. Founder round 17: OD-W5-02 option A for the internal alpha and B before invited users; OD-W5-05 option A; OD-W5-06 option A; OD-W5-08 option B (content not supplied); OD-W5-09 option C with A's server side. OD-SVC-003-01 option N (2026-11-24).

## 1. Check before building (facts read on the branch at `7a9fdf89`)

| Source | Finding |
| --- | --- |
| Routes | `apps/api/src/routes/service-execution.ts` declares **31** routes: 17 technician (6 reads including the contractor list, 11 commands), 8 homeowner (6 reads, approve, reject), 6 staff (`createWorkOrder`, two reads, `recordCustomerSignoff` as a power action, `getRejectionPath`, `confirmRejectionPath`). Every non-participant refusal is mapped to the Authorizer's `AUTH_FORBIDDEN` (FIX-SVC-002 D-18) |
| Commands and queries | `application.commands` exposes 18 commands (the 15 of section 7, the evidence upload request and the two rejection-path commands); `RecordServiceOutcome` and `CloseWorkOrder` have no route (OD-SVC-002-03); `application.queries` exposes 10 queries |
| Permissions | Migration 0056: four technician keys (organization-typed), `work-order.read` and `scope-change.decide` (property-typed, household), four platform keys held by `platform_admin`. `platform_admin` is the only staff role; `contractor_admin` holds no Service Execution key |
| Policy | One declared policy, `service.completion-evidence`, evaluated by `CompleteWork` through the policy port; `completionGate` reads the decision's own version's values. It does **not** check that the decision names the policy it asked for (section 6, F-3) |
| Independence (FIX-SVC-002 H-2, H-3) | `ConfirmRejectionPath` and `RecordCustomerSignoff` accept any `platform_admin`, including a person who is the work order's own technician; `ApproveScopeChange` and `RejectScopeChange` accept the request's creator even when that user is the work order's own technician. The sign-off refuses only `RECORDER_IS_SIGNER` (section 6, F-1, F-2) |
| "Surfaces to a person" (H-7) | Staff can read a work order by id and the work orders of a request by request id. Nothing lists the work orders whose scope change is pending, so a person cannot find them without already knowing the request (section 6, F-4) |
| Jobs | None of the four section 16 jobs exists in Wave 5 (FIX-SVC-004 D-11); what runs is the two consumers (`TECHNICIAN_ASSIGNED`, `TECHNICIAN_ARRIVED`) in `fixora-worker` |
| Existing proofs | `service-routes.integration` (allow and refuse basics), `service-completion-policy.integration` (real Trust & Risk), the domain command, review, concurrency, events and consumer suites. No suite crosses every route with every actor kind, none holds an inventory, none fingerprints a denial, none drives the consumers over a real queue |
| Claude prompt | None for Wave 5 |

Nothing stops the work. **No ADR**: no technology, deployable, port rule or boundary change. **No migration**: the new staff list reuses `work-order.staff-read`.

## 2. Decisions

| ID | Topic | Adopted option (**lead-adopted**) | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Where the tests live | The HTTP matrix, staff hardening, leak scan, independence over HTTP and the OD-W5-02 forced-failure path in `apps/api` (the only place with the real pipeline, `Authorizer` and Identity seeds). The command-level actor matrix, policy versions, audit and failure battery in the domain package over real PostgreSQL with stand-in ports. The queue-delivered duplicate battery in `apps/worker` over real Redis | One file |
| D-2 | Actor kinds (requirement step 1) | 14 kinds: anonymous; stranger (signed in, no role); **owner** (the request's creator); **co-owner** (household owner who did not make the request); **member** (household member); **other homeowner**; **tech** (the assignee, ACTIVE row); **colleague** (technician of the same company with an ACTIVE row of their own); **other technician** (another company); **contractor admin** of the assignee's company; **admin of another company**; **staff** (`platform_admin`, two factors, young session); **staff with one factor**; **staff with an old session**. Beyond the cross product: a suspended technician row, a displaced technician (assignment ended), a suspended account, an ended membership, the staff member who is the technician, a stale sign-in on the recent-sign-in routes | Fewer kinds |
| D-3 | Two-way inventories | HTTP: the matrix rows equal the route table's operation ids and permission keys exactly (`serviceExecutionRoutes(stub)`), and the staff rows are exactly the `/manage/` ones; a 33rd route without a row, or a row for a vanished route, fails. Domain: every key of `application.commands` and `application.queries` has a command-level row and every row names an existing key; the unrouted ones (`recordServiceOutcome`, `closeWorkOrder`) are named | A count only |
| D-4 | Nothing written | A fingerprint of the fixture's own records: the work order, every `service` child row of it (findings, scope versions, confirmations, changes, tasks, parts, evidence, completion, sign-off, outcome, rejection-path choice), the operation keys of the work order and its children, the audit rows of the work order and its assignment, the outbox events of the work order and its children, and the request's work-order count. Equal before and after every deny sweep | Table-wide counts |
| D-5 | Enumeration resistance (**review m5**) | Within a row every 403 compares **byte for byte** (status, the whole error block with the request ids of `meta` aside, and the headers a caller can read the difference in: `content-type`, `cache-control`, the absence of `idempotency-replayed`) with one reference answer, and an unknown id answers the same. The suspended-account and ended-membership cells are exact (that same answer). **Not checked:** the unknown-id comparison is skipped for staff rows (staff are told `SERVICE_WORK_ORDER_NOT_FOUND`, FIX-SVC-002) and for nested ids (an unknown scope-change or evidence id of a participant's own work order is the participant's own 404 or `..._NOT_FOUND`, FIX-SVC-002 m1; the contractor id of the list route is the Authorizer's). The only participant-visible 404 is an unknown scope-change id on the creator's own work order | Status-only checks |
| D-6 | Policy versions (requirement step 2) | Through the REAL `completionEvidencePolicy` definition over a stand-in port that stamps versions: no active version, an unreadable source, a `review` outcome, an unknown deny reason, a malformed version string, values that cannot be read, a decision naming another policy (F-3) all refuse and write nothing; a version activated between two completions is recorded on the second only, the first keeps its own; the conditions used are the decided version's values, not a version activated after the decision | Real Trust & Risk only (its happy path is `service-completion-policy.integration`) |
| D-7 | Audit (requirement step 3) | Every state-changing command writes exactly one row of its own action (approve, reject, the confirmation, the instructed sign-off, the staff creation, the supersession, the consumers' needs-person rows); each row's summaries hold ids, states, versions and closed codes only; the work description, finding, task and part text, serial numbers and object keys never appear in any audit row; a refusal writes none; a replay writes no second row | Spot checks |
| D-8 | Failure shapes (requirement step 4) | For each port (Fulfillment assignment and request, Supply technicians, the policy port, the object store, the outcome list) and each shape (rejects, answers null, answers a fact that no longer matches the work order) on each command that uses it: the stable code of a table in the suite and nothing written. A port that never settles is not proved at command level (no per-port deadline exists; the FIX-FUL-005 O-4 and H-F5-1 position) | One shared refusal set |
| D-9 | Retry and duplicate delivery (**review m2, m3**) | Per command: the same operation id replayed changes nothing and appends no second event or audit row; the same id for another command is `SERVICE_IDEMPOTENCY_MISMATCH`. `completeWork`, `closeWorkOrder` and `requestCompletionEvidenceUpload` are replayed too. `requestCompletionEvidenceUpload` and `attachCompletionEvidence` are held by the evidence row (the operation id is the evidence id; an `UPLOADED` row answers unchanged), not by an operation key, so break B13 cannot reach them: the attach replay test is the one that survived B13, and it proves replay safety, not the key. Over HTTP: the same `Idempotency-Key` replays the stored answer once, another body is refused. Consumers over **real PostgreSQL and Redis**: `TECHNICIAN_ASSIGNED` delivered by the dispatcher and BullMQ, re-enqueued as a new job, and a third time by calling the handler directly with the marker gone (not through the queue): one work order and one `WORK_ORDER_CREATED`; a delivery whose Fulfillment read keeps failing is retried, exhausted and recorded in `platform.job_failures`, never acknowledged; `TECHNICIAN_ARRIVED` delivered through the queue applies the due visit moves once and its re-enqueued copy is a duplicate. The consumers' needs-person audit rows (`work-order.creation-needs-person`, `work-order.visit-not-reached`) are proved by the existing `domains/service-execution/src/application/commands/consumers.integration.test.ts` (FIX-SVC-004), not by this requirement's suites | Domain only |
| D-10 | The OD-W5-02 fallback and "surfaces to a person" (H-7; **review m4**) | One staff list (F-4): `GET /api/v1/manage/pending-scope-changes` (`listPendingScopeChanges`, `work-order.staff-read`, not a power action), every pending scope change oldest first with its work order, ids, states and versions only (no work text), one keyset page of the house bound with `next_after` (the `after` query parameter, the FIX-FUL-007 shape), so older frozen rows cannot hide newer ones. Each row carries `liveness`: `AWAITING_HOMEOWNER`, `FROZEN_ASSIGNMENT_ENDED`, `FROZEN_CREATOR_IS_TECHNICIAN` (OD-SVC-005-01) or `UNKNOWN` (a fact unreadable now), read through the ports after the read transaction closed. No time limit and no reminder (none is decided), and **nothing prompts a person to look**: the named engineer polls the list until the Operations surface exists. The forced-failure test over HTTP: a change nobody answers is listed for the person, who reaches the homeowner (OD-W5-07 option B), the homeowner decides through the same approve route, and the list no longer shows it; a rejection waits for the technician's recorded path and the person's confirmation; completion refused for unconfigured evidence waits in `IN_PROGRESS` with nothing forced; a suspended technician mid-job is refused and the work order waits | A reminder job (no window decided); an Operations screen (OD-W5-02 option B, before invited users) |
| D-11 | Independence (FIX-SVC-002 H-2, H-3; **corrected in review M1**) | F-1 and F-2 decide on the work order's OWN technician row: the Supply facade's `technicianAffiliation` (the user of a row, whatever its status) through a new port operation `ServiceTechnicianPort.ownerOfTechnician` (manifest port `TechnicianAffiliation` on Marketplace Supply `GetTechnician`). The actor who owns that row may not confirm the path after a rejection, record the homeowner's sign-off, outcome or closure, or, as the request's creator, approve or reject its scope change; a row Supply does not know cannot be proved independent and is refused; a row no user has claimed is nobody's. Each refusal is the non-participant answer (`AUTH_FORBIDDEN` over HTTP) and writes nothing; a failed read is `SERVICE_PORT_UNAVAILABLE` (503, retryable). The first round read `techniciansOfUser`, whose Supply query returns only `ACTIVE` and `SUSPENDED` rows, so an `INACTIVE` row passed as a second person. The homeowner case is OD-SVC-005-01 | Allow and audit (a two-person check that one person can satisfy); the user's rows (status-filtered) |
| D-12 | Suspended but assigned (OD-W4-10 in part; FIX-VS-004 GAP-1 and GAP-2; **corrected in review M2**) | GAP-1 and GAP-2 were decided by founder round 17 and built by FIX-FUL-008. The refusal of a non-`ACTIVE` assignee on every Service Execution technician route is round 17's GAP-1 applied by FIX-SVC-002 D-13; the matrix proves it, and the forced-failure test shows the frozen work order waiting for a person. Open under OD-W4-10 are only cancellation, no-show and unfulfilled requests, and OD-FUL-008-01 | Calling it undecided (the first round's wording, wrong) |
| D-13 | Break by hand | Each key rule broken once in the source, the named suite run, the file restored; section 7 | |

None of D-1 to D-13 is a Constitution section 31 trigger.

## 3. Matrix inventory (HTTP, real `Authorizer`)

Allowed set per route; every other kind of D-2 is denied (401 anonymous, the staff session codes on staff routes for the weak staff sessions, otherwise the one `AUTH_FORBIDDEN` block) and leaves the fingerprint unchanged. An allowed call is a success where the domain can succeed with what the harness composes (no completion policy, no outcome list), or the specified refusal after authorization passed.

| Routes | Key | Allowed | Allowed answer |
| --- | --- | --- | --- |
| `listMyWorkOrders` (the assignee's contractor in the path) | `technician.work-order.read` | tech, colleague | 200 |
| the five technician reads | `technician.work-order.read` | tech | 200 |
| accept, start, complete, rejection path | `technician.work-order.progress` | tech | 200 / 200 / 422 `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` / 201 |
| findings, tasks, parts, evidence request, attach | `technician.work-order.record` | tech | 200 / 200 / 200 / 201 / 200 |
| confirm scope, request scope change | `technician.work-order.scope` | tech | 200 / 201 |
| the request list and the five homeowner reads | `work-order.read` | owner, co-owner, member | 200 |
| approve, reject | `scope-change.decide` (+ recent sign-in) | owner | 200 |
| `createWorkOrder` | `work-order.create` | staff | 201 |
| `getWorkOrderAsStaff`, `listWorkOrdersForServiceRequestAsStaff`, `getRejectionPath`, `listPendingScopeChanges` | `work-order.staff-read` | staff | 200 |
| `recordCustomerSignoff` (power action) | `work-order.homeowner-instruction` | staff | 409 `SERVICE_INVALID_STATE_TRANSITION` (nothing completes without the governed list) |
| `confirmRejectionPath` | `work-order.rejection-path.confirm` | staff | 200 |

## 4. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| The matrix covers every route and every actor kind and fails when a row is missing | `apps/api/src/service-matrix.integration.test.ts` (32 routes x 14 kinds, the route inventory) and `domains/service-execution/src/application/commands/authorization-matrix.integration.test.ts` (every command and query x the command-level kinds, the application inventory) |
| No-policy, stale-policy and unknown-answer cases fail closed | `.../policy-versions.integration.test.ts` |
| Audit rows exist for each material action | `.../audit.integration.test.ts`, and the HTTP matrix's fallback test (rows of the staff steps with the signed-in person) |
| A forced failure reaches the interim fallback of OD-W5-02 | `service-matrix.integration.test.ts` "the OD-W5-02 fallback"; the consumers' refusals recorded for a person: the existing `consumers.integration.test.ts` (FIX-SVC-004); exhaustion: `apps/worker/src/service-delivery.integration.test.ts` |
| Note 2026-11-25: a pending change surfaces to a person; no time limit | `service-matrix.integration.test.ts` (the pending list in the forced-failure test), the domain query test in `failures.integration.test.ts` |
| Note 2026-11-25: the consumers' runtime contract instead of the jobs | `apps/worker/src/service-delivery.integration.test.ts` (`TECHNICIAN_ASSIGNED`: duplicate, re-enqueued, marker-less by a direct handler call, exhausted; `TECHNICIAN_ARRIVED`: applied once and a re-enqueued duplicate) |
| Each key rule broken by hand once | Section 7 |

## 5. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-SVC-005-01 (new)** | May the creator of a service request who is also the work order's assigned technician approve or reject that work order's scope change (a homeowner deciding extra work they will do themselves)? | Refused with the non-participant answer (F-2). **Nobody can decide that change**: nobody else may decide for the creator (OD-W5-05), the work order stays in `SCOPE_CHANGE_PENDING` and no operation resolves it; the pending list shows it as `FROZEN_CREATOR_IS_TECHNICIAN`. Registered |
| OD-W5-02 (decided A then B) | The person's tool | Option A is the audited script over the commands, with the new pending list; what option B's Operations surface must carry before invited users is recorded in the register's dated note (the consumers' needs-person audit rows, refused completions, frozen work orders have no staff list yet) |
| OD-W4-10 (GAP-1 and GAP-2 decided in round 17; the rest open) | Cancellation, no-show, unfulfilled requests; OD-FUL-008-01 | Not touched here; GAP-1 on these routes is FIX-SVC-002 D-13, proved (D-12) |
| OD-W5-06 (decided A) | No expiry, surfaces to a person | The pending list; no window, no reminder |
| OD-W5-08 (decided B; content open) | The governed completion list | Completion refuses `UNCONFIGURED` |

Nothing is invented.

## 6. Production changes (each forced by a proof or assigned by a hand-off)

| ID | Change | Why |
| --- | --- | --- |
| F-1 | `ConfirmRejectionPath` and `RecordCustomerSignoff` refuse a person who is the work order's own technician (`requireIndependentOf`, runtime) | Hand-offs FIX-SVC-002 H-2/H-3 asked for the independence row; the proof found it missing: the technician who chose the path could confirm it himself, and could sign off his own work for the homeowner, defeating the two-person rule OD-W5-06 option A and OD-W5-09 build on (the Fulfillment self-dispatch precedent, OD-SEC-H-S1-01) |
| F-2 | `ApproveScopeChange` and `RejectScopeChange` refuse the creator who is the work order's own technician | H-2; the proof found it allowed. Fail-closed placeholder of OD-SVC-005-01 |
| F-3 | `CompleteWork` refuses a policy decision that names another policy than the one it asked for (`SERVICE_PORT_UNAVAILABLE`, nothing written) | The unknown-answer proof: a foreign decision was accepted and its name written into the completion's audit row |
| F-4 | `listPendingScopeChanges`: one staff query, one repository read (`ScopeChangeRepository.listPendingScopeChanges`, a keyset page), the liveness of each row read after the transaction (review m4), one route with the `after` query parameter, one OpenAPI operation and schema, the regenerated artefacts and client types, a dated specification amendment | The acceptance note of 2026-11-25 (H-7): the decided "surfaces to a person" had no carrier |
| F-5 | `ServiceTechnicianPort.ownerOfTechnician` over Supply's `technicianAffiliation`; `requireIndependentOf` decides on the work order's own row (review M1); the manifest declares the port `TechnicianAffiliation` | The first round's check read status-filtered rows: an `INACTIVE` row passed |
| F-6 | A store that cannot sign or answer (a `PROVIDER_*` failure or any other) is the typed retryable `SERVICE_STORAGE_UNAVAILABLE` (503) on the upload request and the attach (review m1); the code was already published on both routes, so no contract change | A non-platform failure answered a 500 |
| F-3 note | The foreign-policy refusal also logs at error level with `ops_review: true` (a wiring fault no retry cures) | Review note |

Completion record and evidence: section 8.

### Availability dependency added (review m6)

Every staff command (confirm path, sign-off, outcome, closure) and every homeowner decision (approve, reject) now reads Marketplace Supply (`ownerOfTechnician`) before it writes. A Supply outage is therefore `SERVICE_PORT_UNAVAILABLE` (503, retryable) on approve, reject and the OD-W5-02 fallback actions, replays included (the read comes before the operation claim, so a replay answers 503 too, not its stored result, while Supply is down; an HTTP replay of a stored response is answered by the idempotency layer before the command runs). Fail closed, as ADR-0011 S6 requires.

### Audit of policy-driven blocks (review m7; specification section 15)

A completion the policy denies (`SERVICE_COMPLETION_CONDITIONS_NOT_MET`) is recorded as a Trust & Risk decision (`risk.policy_decisions`, outcome `deny`, the reason codes), which the refused command's rollback does not remove: `apps/api/src/service-completion-policy.integration.test.ts` asserts the one deny row. A completion refused because no version is active (`POLICY_UNRESOLVED`, answered as `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`) leaves **no record anywhere** (no decision, no audit row; the command rolls back): the same test asserts no decision exists for it. That gap is in the OD-W5-02 option B note of the register.

## 7. Break-by-hand table

Each key rule was broken once in the source by a scripted one-edit mutation; the named test ran (the domain package rebuilt first where an `apps/` suite reads it) and the file was restored; the tree was clean afterwards. **23 of 23 caught**, all re-run on the review head (B3, B4, B14 with edits re-targeted at the changed code; B20 to B23 are the review round's).

| # | Rule broken | Test that failed |
| ---: | --- | --- |
| B1 | F-1: the person may be the work order's own technician (`requireIndependentOf` removed from `asStaff`) | `authorization-matrix.integration`: F-1 |
| B2 | F-2: the creator may be the work order's technician | `authorization-matrix.integration`: F-2 |
| B3 | F-3: an allow about another policy accepted | `policy-versions.integration`: "an allow about ANOTHER policy" |
| B4 | The pending list never offers a next page | `failures.integration`: the keyset cursor test |
| B5 | The pending list shows decided changes | `failures.integration`: "every pending change is listed oldest first" |
| B6 | A route without a matrix row | `service-matrix.integration`: the inventory |
| B7 | A command without a matrix row | `authorization-matrix.integration`: the inventory |
| B8 | The non-participant refusal not mapped to the Authorizer's answer | `service-matrix.integration`: `getWorkOrderAsTechnician` row (colleague cell, byte-identical check) |
| B9 | A SUSPENDED assignee may act (round 17 GAP-1 as FIX-SVC-002 D-13 applies it) | `service-matrix.integration`: suspended and displaced assignees |
| B10 | A displaced technician may act (live assignment unchecked) | `authorization-matrix.integration`: displaced technician |
| B11 | The approval writes no audit row | `audit.integration`: whole lifecycle |
| B12 | An audit row copies the work description | `audit.integration`: whole lifecycle (needle) |
| B13 | A replayed operation applies again (`claimOperation` always claims) | `failures.integration`: 14 of the 15 replay tests failed; the survivor is `attachCompletionEvidence`, whose replay is held by the evidence row's `UPLOADED` state before any operation key is read (D-9), so no break of the key can reach it |
| B14 | A failed Supply read during the independence check passes | `authorization-matrix.integration`: "a Supply read that fails" |
| B15 | The completion records a constant policy version | `policy-versions.integration`: changed version |
| B16 | The `TECHNICIAN_ASSIGNED` consumer acknowledges a Fulfillment outage | `apps/worker` `service-delivery.integration` (no `job_failures` row; times out waiting) |
| B17 | Approve and reject lose their recent sign-in | `service-matrix.integration`: ADR-0014 decision 2 |
| B18 | The staff sign-off is no longer a power action | `service-matrix.integration`: ADR-0014 decision 2 |
| B19 | The pending list is reachable by a household (not `work-order.staff-read`) | `service-matrix.integration`: `listPendingScopeChanges` row |
| B20 | Review M1: the independence check ignores who owns the work order's row | `authorization-matrix.integration`: F-1 (every Supply status) |
| B21 | Review m1: an inspect failure escapes untyped | `failures.integration`: both "the store cannot be inspected" rows |
| B22 | Review m4: an ended assignment listed as awaiting the homeowner | `failures.integration`: the pending-list liveness test |
| B23 | Review m4: the keyset cursor ignored | `failures.integration`: the keyset cursor test |

Evidence that F-1, F-2 and F-4 were real: the domain matrix was run on the unchanged source first and failed exactly on them (`confirmRejectionPath`, `recordCustomerSignoff`, `recordServiceOutcome` and `closeWorkOrder` admitted the work order's own technician; the creator-technician approved; the list did not exist); F-3 is shown by B3.

## 8. Completion record

Built on `req/FIX-SVC-005-service-proofs` from `7a9fdf89`, not pushed. Review tier HIGH is next; the reviewer reads D-10, D-11 and section 6.

### What changed

- **Domain** (`domains/service-execution`): `requireIndependentOf` (runtime) called by `asStaff` (confirm path, sign-off, outcome, closure) and by the homeowner decision (F-1, F-2); the policy-name check in `completionGate` (F-3); `ScopeChangeRepository.listPendingScopeChanges`, the `listPendingScopeChanges` query, `PendingScopeChangeListDto` (published as a type) and the application entry (F-4). Tests: `proving.test-support.ts` and four suites (`authorization-matrix`, `policy-versions`, `audit`, `failures`); `application.test-support.ts` takes an optional policy port.
- **API**: the `listPendingScopeChanges` route (`GET /api/v1/manage/pending-scope-changes`, `work-order.staff-read`, staff session rules, not a power action); `service-matrix.integration.test.ts`.
- **Worker**: `service-delivery.integration.test.ts` (real Redis).
- **Contract**: one operation and one schema (`PendingScopeChangeListResponse`) in `contracts/api/openapi.yaml`; generated artefacts and `@fixora/api-client` types regenerated (215 operations).
- **Docs**: this record; the specification amendment of 2026-11-25 (FIX-SVC-005); the Wave 5 register (OD-SVC-005-01, the dated note under OD-W5-02, the OD-W4-10 reference); the requirement status IN PROGRESS.
- No migration, permission, event, consumer, job or retention class.

### Pins moved (old -> new, measured on the review head, origin/main merged)

API routes (`bootstrap.integration`) 214 -> 215; published operations (`api.contract`) 211 -> 212; contract operations 214 -> 215; staff routes (`staff-routes.test`) 66 -> 67; Service Execution routes (`service-execution.test`) 31 -> 32, of them under `/manage` 6 -> 7; repository methods (`transaction-required.test`) 38 -> 39; application queries (`application.contract.test`) 10 -> 11; declared ports of `domain-cycle.test.ts` (the architecture library) + `domains/service-execution TechnicianAffiliation marketplace-supply` (review M1). Unchanged: permission census, declared policies, retention classes, events, system actors, technician routes (17), published error codes.

### Validation (review head; local PostgreSQL 16 `fixora_test_svc005`, Redis database 6)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | up to date |
| `pnpm build` / `lint` / `format:check` / `typecheck` | 54/54; 89/89 (the one pre-existing `homeowner-web` warning); clean; 87/87 |
| `pnpm test:architecture` | 31 passed |
| `pnpm run contracts:validate` | OK, 215 operations, artefacts current, baseline compared |
| `pnpm run test:contract` | 46/46 tasks |
| `pnpm run events:validate` | OK, 180 catalogued, 103 registered (unchanged) |
| `pnpm run db:validate` | OK, 62 migrations (none added) |
| `pnpm run workspace:test` | 1445 passed |
| planning docs | OK (150 files) |
| whole unit step (`turbo run test --concurrency=1`) | 78/78 tasks; Service Execution 268, `apps/api` 1005, `apps/worker` 94, `api-client` 35, architecture library 219 |
| Service Execution integration | 15 files, 202 tests (authorization matrix 27, policy versions 14, audit 3, failures 50) |
| `apps/api` integration | `service-matrix` 47, `service-routes` 8, `service-completion-policy` 1, `vs-004-book-match-dispatch` 22, `bootstrap` 3 |
| `apps/worker` integration | `service-delivery` 1 (both consumers) |
| Not run | repository-wide `test:integration` and `test:e2e`; PostgreSQL 18; Marketplace Supply unit and integration (the facade was not changed: the port reads its existing `technicianAffiliation`); other `apps/api` suites on the shared harness (the harness was not changed) |

### Acceptance criteria

- The matrix covers every route and every actor kind and fails when a row is missing: **met** (32 x 14 over HTTP, 18 commands and 11 queries x 9 kinds in the domain, both inventories two-way; B6, B7). The unknown-id comparison is skipped for staff rows and nested ids (D-5).
- No-policy, stale-policy and unknown-answer cases fail closed: **met** (nine refusal shapes, the changed and the stale version; B3, B15).
- Audit rows exist for each material action: **met** for the commands (one row per action, no sensitive text; B11, B12). A policy deny is recorded by Trust & Risk; a refusal with no active version leaves no record (section 6, m7; carried to OD-W5-02 option B).
- A forced failure reaches the interim fallback of OD-W5-02: **findable by a person** under option A (the pending change listed and resolved through the homeowner's own route, a suspended technician's frozen work order, refused completion, the confirmed rejection path, the backfill; the consumers' refusals in `consumers.integration` and their exhaustion in `job_failures`). Nothing prompts the person to look; what option B must carry is in the register's dated note.
- Note 2026-11-25: a pending change surfaces to a person with no time limit: **findable by a person** (F-4, paged, liveness per row). The consumers' runtime contract instead of the jobs: proved for both consumers over real Redis.
- Not proved: a dependency that never settles (no per-port deadline exists; the FIX-FUL-005 H-F5-1 position); the F-3 error-level log line is not asserted by a test.

DONE only by the reconciliation after merge to `main`.

## Review record (tier HIGH, one independent reviewer, 2026-11-25)

No Blocker, two Majors, seven Minors; verdict mergeable after fixes. The lead pushed the branch as draft PR #421 with `origin/main` merged (`8f4a0e01`). Each item was checked before the change.

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | F-1/F-2 read `techniciansOfUser`, whose Supply query returns only `ACTIVE` and `SUSPENDED` rows: an `INACTIVE` row passed as the second person | Confirmed. New port operation `ServiceTechnicianPort.ownerOfTechnician` over Supply's `technicianAffiliation` (any status), manifest port `TechnicianAffiliation` (`GetTechnician`), the domain-cycle pin + 1; `requireIndependentOf` refuses when the work order's own row belongs to the actor, and refuses a row Supply does not know; a port failure is 503. Tests: every Supply status (13) in the domain F-1 loop, `INACTIVE`/`SUSPENDED` in F-2, an unknown row refused and an unclaimed row independent; `INACTIVE`/`SUSPENDED` in the HTTP F-1 and F-2 tests; the adapter's unit test. B20 |
| M2 | OD-W4-10 GAP-1 and GAP-2 called open | Confirmed (founder round 17). D-12, section 5, the HTTP test name and the register's section 3 entry corrected: the Service Execution refusal is round 17 GAP-1 applied by FIX-SVC-002 D-13; open are only cancellation, no-show, unfulfilled requests and OD-FUL-008-01 |
| m1 | Store failures untyped; the fake threw a plain error | Confirmed. Every signing or inspect failure is `SERVICE_STORAGE_UNAVAILABLE` (503, retryable; already published on both routes, no contract change). The domain fake throws the provider failure the R2 store throws (same definition, `PROVIDER_UNAVAILABLE`) and a plain error; four rows pin the code; an HTTP test pins the published 503. B21 |
| m2 | Citations; Redis test only for one consumer | The needs-person evidence is cited to the existing `consumers.integration`; the Redis test adds `TECHNICIAN_ARRIVED` through the queue (applied once, re-enqueued duplicate); D-9 says the marker-less delivery calls the handler directly |
| m3 | Replay survivor of B13 unnamed; three commands not replayed | The survivor is `attachCompletionEvidence` (held by the evidence row's state, not a key; D-9). Replays added for `completeWork`, `closeWorkOrder` and `requestCompletionEvidenceUpload` |
| m4 | The pending list could not tell actionable from frozen rows and older rows could hide newer | `liveness` per row (read after the transaction), a keyset cursor (`after` / `next_after`, the FIX-FUL-007 shape) replacing `truncated`; the plan says "findable by a person"; the OD-W5-02 note says nothing prompts a person. B4, B22, B23 |
| m5 | Matrix answers compared on status and body only; two inexact cells | Headers compared too (`content-type`, `cache-control`, `idempotency-replayed`); the suspended-account and ended-membership cells are exact (every cell measured one answer, so no split was needed) |
| m6 | New availability dependency unrecorded | Section 6, "Availability dependency added" |
| m7 | Policy-driven blocks | Section 6, "Audit of policy-driven blocks", with the deny row asserted in `service-completion-policy.integration`; the no-version gap in the OD-W5-02 note |
| Notes | F-3 log; OD-SVC-005-01 placeholder; skipped unknown-id checks; the one new route | F-3 logs at error level with `ops_review: true`; the placeholder says a creator-technician's change can be decided by nobody and stays `SCOPE_CHANGE_PENDING`; D-5 names the skipped checks; a dated scope note in the requirement allows the one route |

