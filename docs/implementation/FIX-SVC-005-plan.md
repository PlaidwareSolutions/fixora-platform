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
| D-5 | Enumeration resistance | Within a row every 403 compares **byte for byte** (status and the whole error block, the request ids of `meta` aside) with the stranger's answer, and an unknown id answers the same block as a foreign one. The only participant-visible 404 is an unknown scope-change id on the creator's own work order (FIX-SVC-002 m1, unchanged) | Status-only checks |
| D-6 | Policy versions (requirement step 2) | Through the REAL `completionEvidencePolicy` definition over a stand-in port that stamps versions: no active version, an unreadable source, a `review` outcome, an unknown deny reason, a malformed version string, values that cannot be read, a decision naming another policy (F-3) all refuse and write nothing; a version activated between two completions is recorded on the second only, the first keeps its own; the conditions used are the decided version's values, not a version activated after the decision | Real Trust & Risk only (its happy path is `service-completion-policy.integration`) |
| D-7 | Audit (requirement step 3) | Every state-changing command writes exactly one row of its own action (approve, reject, the confirmation, the instructed sign-off, the staff creation, the supersession, the consumers' needs-person rows); each row's summaries hold ids, states, versions and closed codes only; the work description, finding, task and part text, serial numbers and object keys never appear in any audit row; a refusal writes none; a replay writes no second row | Spot checks |
| D-8 | Failure shapes (requirement step 4) | For each port (Fulfillment assignment and request, Supply technicians, the policy port, the object store, the outcome list) and each shape (rejects, answers null, answers a fact that no longer matches the work order) on each command that uses it: the stable code of a table in the suite and nothing written. A port that never settles is not proved at command level (no per-port deadline exists; the FIX-FUL-005 O-4 and H-F5-1 position) | One shared refusal set |
| D-9 | Retry and duplicate delivery | Per command: the same operation id replayed changes nothing and appends no second event or audit row; the same id for another command is `SERVICE_IDEMPOTENCY_MISMATCH`. Over HTTP: the same `Idempotency-Key` replays the stored answer once, another body is refused. Consumers over **real PostgreSQL and Redis**: `TECHNICIAN_ASSIGNED` delivered by the dispatcher and BullMQ, re-enqueued as a new job, and handled again with its marker gone creates one work order and one `WORK_ORDER_CREATED`; a delivery whose Fulfillment read keeps failing is retried and exhausted, never acknowledged, and creates nothing | Domain only |
| D-10 | The OD-W5-02 fallback and "surfaces to a person" (H-7) | One staff list (F-4): `GET /api/v1/manage/pending-scope-changes` (`listPendingScopeChanges`, `work-order.staff-read`, not a power action), every pending scope change oldest first with its work order, ids, states and versions only (no work text), bounded at the house list bound with a `truncated` flag so a person knows more are waiting. No time limit and no reminder (none is decided). The forced-failure test over HTTP: a change nobody answers is listed for the person, who reaches the homeowner (OD-W5-07 option B), the homeowner decides through the same approve route, and the list no longer shows it; a rejection waits for the technician's recorded path and the person's confirmation; completion refused for unconfigured evidence waits in `IN_PROGRESS` with nothing forced; a suspended technician mid-job is refused and the work order waits | A reminder job (no window decided); an Operations screen (OD-W5-02 option B, before invited users) |
| D-11 | Independence (FIX-SVC-002 H-2, H-3) | F-1 and F-2: a person who is the work order's own technician (any Supply row of that user is the work order's technician, whatever its status) may not confirm the path after a rejection or record the homeowner's sign-off, and the request's creator who is the work order's own technician may not approve or reject its scope change; each is the non-participant answer (`AUTH_FORBIDDEN` over HTTP) and writes nothing. The homeowner case is registered as OD-SVC-005-01 with the refusal as its fail-closed placeholder | Allow and audit (a two-person check that one person can satisfy) |
| D-12 | Suspended but assigned (OD-W4-10; FIX-VS-004 GAP-1, GAP-2) | Not decided here. The matrix records the built interim (a non-ACTIVE assignee is refused on every technician route, FIX-SVC-002 D-13) as the founder's open input, and the forced-failure test shows the frozen work order waiting for a person | Deciding it |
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
| A forced failure reaches the interim fallback of OD-W5-02 | `service-matrix.integration.test.ts` "the OD-W5-02 fallback", `.../failures.integration.test.ts` (the consumer refusals recorded for a person), `apps/worker/src/service-delivery.integration.test.ts` |
| Note 2026-11-25: a pending change surfaces to a person; no time limit | `service-matrix.integration.test.ts` (the pending list in the forced-failure test), the domain query test in `failures.integration.test.ts` |
| Note 2026-11-25: the consumers' runtime contract instead of the jobs | `apps/worker/src/service-delivery.integration.test.ts` (duplicate, re-enqueued, marker-less, exhausted) |
| Each key rule broken by hand once | Section 7 |

## 5. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-SVC-005-01 (new)** | May the creator of a service request who is also the work order's assigned technician approve or reject that work order's scope change (a homeowner deciding extra work they will do themselves)? | Refused with the non-participant answer (F-2); nobody else may decide for them (OD-W5-05). Registered |
| OD-W5-02 (decided A then B) | The person's tool | Option A is the audited script over the commands, with the new pending list; what option B's Operations surface must carry before invited users is recorded in the register's dated note (the consumers' needs-person audit rows, refused completions, frozen work orders have no staff list yet) |
| OD-W4-10 (carried, open) | Suspended but assigned | Built interim: refused on every technician route (D-12) |
| OD-W5-06 (decided A) | No expiry, surfaces to a person | The pending list; no window, no reminder |
| OD-W5-08 (decided B; content open) | The governed completion list | Completion refuses `UNCONFIGURED` |

Nothing is invented.

## 6. Production changes (each forced by a proof or assigned by a hand-off)

| ID | Change | Why |
| --- | --- | --- |
| F-1 | `ConfirmRejectionPath` and `RecordCustomerSignoff` refuse a person who is the work order's own technician (`requireIndependentOf`, runtime) | Hand-offs FIX-SVC-002 H-2/H-3 asked for the independence row; the proof found it missing: the technician who chose the path could confirm it himself, and could sign off his own work for the homeowner, defeating the two-person rule OD-W5-06 option A and OD-W5-09 build on (the Fulfillment self-dispatch precedent, OD-SEC-H-S1-01) |
| F-2 | `ApproveScopeChange` and `RejectScopeChange` refuse the creator who is the work order's own technician | H-2; the proof found it allowed. Fail-closed placeholder of OD-SVC-005-01 |
| F-3 | `CompleteWork` refuses a policy decision that names another policy than the one it asked for (`SERVICE_PORT_UNAVAILABLE`, nothing written) | The unknown-answer proof: a foreign decision was accepted and its name written into the completion's audit row |
| F-4 | `listPendingScopeChanges`: one staff query, one repository read (`ScopeChangeRepository.listPendingScopeChanges`), one route, one OpenAPI operation and schema, the regenerated artefacts and client types, a dated specification amendment | The acceptance note of 2026-11-25 (H-7): the decided "surfaces to a person" had no carrier |

Completion record and evidence: section 8.

## 7. Break-by-hand table

Each key rule was broken once in the source by a scripted one-edit mutation; the named test ran (the domain package rebuilt first where an `apps/` suite reads it) and the file was restored; the tree was clean afterwards. **19 of 19 caught.** B5 was re-run after the status became a bind parameter (the state-literal rule of `sources.test.ts`).

| # | Rule broken | Test that failed |
| ---: | --- | --- |
| B1 | F-1: the person may be the work order's own technician (`requireIndependentOf` removed from `asStaff`) | `authorization-matrix.integration`: F-1 |
| B2 | F-2: the creator may be the work order's technician | `authorization-matrix.integration`: F-2 |
| B3 | F-3: an allow about another policy accepted | `policy-versions.integration`: "an allow about ANOTHER policy" |
| B4 | The pending list never says more are waiting | `failures.integration`: "bounded at 50" |
| B5 | The pending list shows decided changes | `failures.integration`: "every pending change is listed oldest first" |
| B6 | A route without a matrix row | `service-matrix.integration`: the inventory |
| B7 | A command without a matrix row | `authorization-matrix.integration`: the inventory |
| B8 | The non-participant refusal not mapped to the Authorizer's answer | `service-matrix.integration`: `getWorkOrderAsTechnician` row (colleague cell, byte-identical check) |
| B9 | A SUSPENDED assignee may act (OD-W4-10 built interim) | `service-matrix.integration`: suspended and displaced assignees |
| B10 | A displaced technician may act (live assignment unchecked) | `authorization-matrix.integration`: displaced technician |
| B11 | The approval writes no audit row | `audit.integration`: whole lifecycle |
| B12 | An audit row copies the work description | `audit.integration`: whole lifecycle (needle) |
| B13 | A replayed operation applies again | `failures.integration`: 13 of the 14 replay tests (the fourteenth was not examined further) |
| B14 | A failed Supply read during the independence check passes | `authorization-matrix.integration`: "a Supply read that fails" |
| B15 | The completion records a constant policy version | `policy-versions.integration`: changed version |
| B16 | The `TECHNICIAN_ASSIGNED` consumer acknowledges a Fulfillment outage | `apps/worker` `service-delivery.integration` (no `job_failures` row; times out waiting) |
| B17 | Approve and reject lose their recent sign-in | `service-matrix.integration`: ADR-0014 decision 2 |
| B18 | The staff sign-off is no longer a power action | `service-matrix.integration`: ADR-0014 decision 2 |
| B19 | The pending list is reachable by a household (not `work-order.staff-read`) | `service-matrix.integration`: `listPendingScopeChanges` row |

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

### Pins moved (old -> new, measured on this branch)

API routes (`bootstrap.integration`) 214 -> 215; published operations (`api.contract`) 211 -> 212; contract operations 214 -> 215; staff routes (`staff-routes.test`) 66 -> 67; Service Execution routes (`service-execution.test`) 31 -> 32, of them under `/manage` 6 -> 7; repository methods (`transaction-required.test`) 38 -> 39; application queries (`application.contract.test`) + `listPendingScopeChanges` (10 -> 11). Unchanged: permission census, declared policies, retention classes, events, system actors, technician routes (17), the architecture library's pins.

### Validation (local PostgreSQL 16 `fixora_test_svc005`, Redis database 6)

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
| Service Execution integration | 15 files, 197 tests (new: authorization matrix 26, policy versions 14, audit 3, failures 46) |
| `apps/api` integration | `service-matrix` 46 (new), `service-routes` 8, `service-completion-policy` 1, `vs-004-book-match-dispatch` 22, `bootstrap` 3 |
| `apps/worker` integration | `service-delivery` 1 (new) |
| Not run | repository-wide `test:integration` and `test:e2e`; PostgreSQL 18; other `apps/api` suites that use the shared harness (the harness was not changed); `platform/database` integration (no migration) |

### Acceptance criteria

- The matrix covers every route and every actor kind and fails when a row is missing: **met** (32 x 14 over HTTP, 18 commands and 11 queries x 9 kinds in the domain, both inventories two-way; B6, B7).
- No-policy, stale-policy and unknown-answer cases fail closed: **met** (nine refusal shapes, the changed and the stale version; B3, B15).
- Audit rows exist for each material action: **met** (one row per action across the lifecycle, the rejection path and the supersession; no sensitive text; B11, B12).
- A forced failure reaches the interim fallback of OD-W5-02: **met** for option A (the pending change listed and resolved through the homeowner's own route, a suspended technician's frozen work order, refused completion, the confirmed rejection path, the backfill; the consumers' refusals and exhaustion recorded). What option B must carry is in the register's dated note.
- Note 2026-11-25: a pending change surfaces to a person with no time limit: **met** (F-4). The consumers' runtime contract instead of the jobs: **met** (duplicate, re-enqueued, marker-less, exhausted over real Redis).
- Not proved: a dependency that never settles (no per-port deadline exists; the FIX-FUL-005 H-F5-1 position). A store whose signing throws a non-platform error answers a 500 (the real R2 store signs locally); recorded as an observation.

DONE only by the reconciliation after merge to `main`.
