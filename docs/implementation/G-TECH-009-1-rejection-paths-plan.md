# G-TECH-009-1 - Phase 1 Plan and Implementation Record (staff list of rejection paths awaiting a person's confirmation)

**Work item:** gap **G-TECH-009-1** of `docs/execution/wave-5/founder-decisions-needed.md` (a GATE before invited or real users and before FIX-VS-005; raised by the FIX-TECH-009 plan, F8, hand-off H-2). Not a catalog requirement: lead-owned follow-up work. Review tier **HIGH**.
**Branch / worktree:** `fix/service-rejection-paths-awaiting-confirmation`, `/Users/nawaz/projects/fixora-rejpaths`, stacked on `req/FIX-TECH-011-parts-recording` at `87775b10` (main plus FIX-TECH-011, pull request #433). Not pushed; no pull request.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, adopted and built at once. No founder, legal or commercial value is set.
**Authority:** OD-W5-06 option A (founder round 17: "the outcome after rejection is recorded by the technician and confirmed by a person"; a pending change surfaces to a person), OD-W5-02 option A (the audited staff script until the Operations surface of option B), FIX-SVC-005 D-10 (the sibling list `listPendingScopeChanges`) and D-11 (independence of the confirming person), FIX-SVC-002 review M3 (`RecordRejectionPathChoice`, `ConfirmRejectionPath`), FIX-TECH-009 F8 and H-2.
**Server, contract, migration, permission, event:** one staff read route and operation, `GET /api/v1/manage/unconfirmed-rejection-paths` (`listUnconfirmedRejectionPaths`, query `ListUnconfirmedRejectionPaths`), under the existing `work-order.staff-read`. No permission, policy, event, migration, state, table or client change. **No ADR:** an additive read inside one domain under an existing permission, the shape of a precedent.

## 1. Understanding

After the homeowner rejects a scope change, the work order waits in `CUSTOMER_REJECTED`. Its technician records the path (`RecordRejectionPathChoice`: `RESUME` on the last authorised scope, or `CANCEL`), and nothing moves until a person confirms it (`ConfirmRejectionPath`, `POST /api/v1/manage/work-orders/{id}/rejection-path/confirm`). Before this change no staff list showed such a work order, so a person found it only if someone told them its id. This change adds that list, built like the pending-change list.

### 1.1 Facts from the code (base `87775b10`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **The sibling** `listPendingScopeChanges`: `GET /api/v1/manage/pending-scope-changes`, permission `work-order.staff-read`, `audience: 'staff'` (two factors, staff session age), **not** a power action (FIX-SVC-005 D-10; the ADR-0014 test asserts a stale staff session reads it). One keyset page of `LIST_LIMIT` (50) read with `LIST_LIMIT + 1` rows, `after` is the last row's id and `next_after` is `null` on the last page; a malformed `after` is 400 `SERVICE_REQUEST_INVALID`, an unknown one an empty page. Oldest first (`requested_at, id`). Two set reads in one transaction (changes, then their work orders by `ANY`). Liveness per row is read through the ports **after** the transaction closed (`withLiveness`), and a failed or missing read is `UNKNOWN`. No organization filter (staff are platform people) and no viewer filter (the staff member who is the technician sees the rows too) | `queries.ts`, `scope-change-repository.ts`, `routes/service-execution.ts`, `application.ts` | Every point below follows it |
| F2 | **What `ConfirmRejectionPath` checks** (in order): the person is not the work order's own technician (`requireIndependentOf`, Supply's `ownerOfTechnician`; a row Supply does not know is refused); the operation claim; `expected_version`; the state is `CUSTOMER_REJECTED` (else 409 `SERVICE_INVALID_STATE_TRANSITION`); the latest decided change is a rejection (`rejectedChange`); a choice is recorded for that change (else 409 `SERVICE_PRECONDITION_NOT_MET`, `NO_REJECTION_PATH_CHOICE`); for `RESUME` the assignment is live (`requireLiveAssignment`); the confirmation is written only while `confirmed_at IS NULL` (the repository's `confirmRejectionPathChoice`, else `SERVICE_WRITE_CONFLICT`) | `staff-commands.ts`, `runtime.ts`, `work-order-repository.ts` | "Awaiting" is the per-work-order part of these facts (D-4); the per-viewer part (independence) stays the command's |
| F3 | `service.rejection_path_choices`: one row per rejected change (`UNIQUE (scope_change_id)`); `choice`, `chosen_at`, `scope_change_id` and the work order are fixed after insert by a trigger; the confirmation is written once. Index `(work_order_id, chosen_at)` | migration `0057` | A keyset on `(chosen_at, scope_change_id)` is stable: neither column can change |
| F4 | `GetRejectionPath` reads one work order by its id; nothing lists | `queries.ts` | The gap |
| F5 | The staff script `scripts/staff/staff-call.mjs` has **no per-operation allowlist for `/manage/` reads**: every operation under `/api/v1/manage/` and every non-streaming GET of the committed `contracts/generated/api/operations.json` is callable; only mutations outside `/manage/` are named (`EXTRA_MUTATIONS`) | `staff-call.mjs` `isAllowed` | The new list is callable through the script once the generated contract holds it, with no change to the script |
| F6 | No runbook documents `listPendingScopeChanges` for staff; `docs/runbooks/staff-script.md` is the runbook of the staff script itself, with a section per staff leg (review m3: the first round read it as general and kept the steps in this plan only) | `docs/runbooks/staff-script.md` | The steps are added to `staff-script.md` ("Rejection paths awaiting a person") and summarised in section 6; no new runbook file |
| F7 | A `RESUME` path whose assignment has ended cannot be confirmed (`requireLiveAssignment` refuses), and the recorded choice cannot be changed (the guard trigger of migration `0057`). No other command takes the work order out of `CUSTOMER_REJECTED`: OD-SVC-003-01 is decided option N (founder round 17, addendum of 2026-11-24: no general cancel; supersession only before `IN_PROGRESS`, and `SUPERSEDABLE_STATES` in `transitions.ts` holds no `CUSTOMER_REJECTED`). An existing server dead end, made visible here, not created here (review m1) | `staff-commands.ts`, migration `0057`, `transitions.ts` | Listed with liveness `FROZEN_ASSIGNMENT_ENDED`, never dropped; section 5 |
| F8 | **Whether an assignment can end while the work order waits in `CUSTOMER_REJECTED` (review m2).** Read from Marketplace Fulfillment: (a) **reachable today:** the homeowner's `CancelServiceRequest` is allowed from `ASSIGNED` and `SCHEDULED` (`CANCELLABLE_REQUEST`, `marketplace-fulfillment/src/domain/state-machines/transitions.ts` lines 82 to 89), the request stays `SCHEDULED` through the visit (no request state follows arrival), and the command ends the live assignment with `REQUEST_CANCELLED` whatever the appointment's state (`request-commands.ts`; it cancels only appointments not yet under way, but ends the assignment regardless); (b) the GAP-2 takeover is refused while a visit is `EN_ROUTE` or `ARRIVED` (`takeover-commands.ts`, `VISIT_UNDER_WAY`; OD-FUL-008-01, open), so it ends the assignment mid-visit only after the appointment left those states (`markNoShow` is the only exit from `ARRIVED`); (c) the `WORK_COMPLETED` consumer ends it only after completion, never in `CUSTOMER_REJECTED`; (d) a suspension or block does not end an assignment (the consumer withdraws candidacy and flags the assigned request), but a non-`ACTIVE` assignee is refused by every technician command | `transitions.ts`, `request-commands.ts`, `takeover-commands.ts`, `consumers.ts` | The frozen `RESUME` of F7 and the unrecorded case of section 5 are **reachable** (by a homeowner cancellation mid-visit), not only defensive |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route and names | `GET /api/v1/manage/unconfirmed-rejection-paths`, operation `listUnconfirmedRejectionPaths`, query `ListUnconfirmedRejectionPaths`: the sibling's shape (a plural noun phrase under `/manage`, `list...` operation id, no path id) | `/manage/work-orders?awaiting=...` (a filter language the API specification section 11 keeps closed); a sub-resource of `pending-scope-changes` (a rejected change is not pending) |
| D-2 | Permission and session | The sibling's `work-order.staff-read`, `audience: 'staff'` (two factors, staff session age). **No new permission key, no migration.** Not a power action: it is a read and its sibling is not one (FIX-SVC-005 D-10); the confirm route it leads to keeps its own rules (`work-order.rejection-path.confirm`) | `work-order.rejection-path.confirm` (a write key on a read; the sibling reads with the read key); a power action (no precedent for a staff read) |
| D-3 | Row content | `work_order_id`, `service_request_id`, `scope_change_id` (the rejected change), `choice` (`RESUME` or `CANCEL`), `chosen_at`, `work_order_version` (sent as `expected_version` to the confirm route) and the sibling's `liveness`. Nothing else: no user, technician row or assignment id, no work text, no price, no confirming person | The sibling's nested `work_order` and `scope_change` objects (they carry the work text-free DTOs but far more than a person needs to act; the brief names the fields); the choice id (the confirm route does not take it) |
| D-4 | "Awaiting" (lesson 7) | **One pure rule, called by the command and the list:** `rejectionPathAwaitingConfirmation(workOrder, scope, choice)` in `domain/state-machines/child-writes.ts` (beside `rejectedChange`) answers the recorded choice when the work order is `CUSTOMER_REJECTED`, the choice belongs to the latest decided change of its scope history and that change is a rejection, and the choice is not confirmed; else `undefined`. `ConfirmRejectionPath` now calls it (its state check stays first and answers as before; a missing, foreign or confirmed choice is `NO_REJECTION_PATH_CHOICE`, as a missing one was). The list's SQL selects candidates (`confirmed_at IS NULL` and the work order `CUSTOMER_REJECTED`) and the rule decides each one; a candidate the rule refuses is not awaiting and is not shown. No reachable state makes them differ: a work order leaves `CUSTOMER_REJECTED` only by confirmation, and a second rejection needs a new change, which needs `IN_PROGRESS` | The SQL alone (a second copy of the rule); loading each work order's history one at a time (per-row loads) |
| D-5 | Set queries | Three set reads in one transaction, none per row: the page of candidate choices joined to their work orders (`LIMIT LIST_LIMIT + 1`), then the work orders by `ANY`, then every scope change of those work orders by `ANY`. No other domain is called inside it | One query per work order |
| D-6 | Paging and order | The sibling's: one keyset page of `LIST_LIMIT` (50), oldest choice first by `(chosen_at, scope_change_id)`, `after` is the `scope_change_id` of the last row, `next_after` is that id while more candidates follow and `null` on the last page. `next_after` is computed from the candidate rows, so a candidate the rule refuses (D-4) never shortens what later pages reach. The cursor's own row is found whatever its state, so a row confirmed between two pages does not break the next page. A malformed `after` is 400 `SERVICE_REQUEST_INVALID`; an id naming no choice yields an empty page | Offset paging (API specification section 10); a `truncated` flag (the FIX-SVC-005 review m4 replaced it) |
| D-7 | Liveness | Read after the transaction closed, per row, through the ports, as the sibling does (a person's list, not polled by a screen). `AWAITING_PERSON`: the confirm command's per-work-order facts hold now. `FROZEN_ASSIGNMENT_ENDED`: the choice is `RESUME` and the assignment is no longer the work order's live one (the confirm would refuse, F7). `UNKNOWN`: the technician row's owner or the assignment could not be read now, or Supply does not know the row (no person can be proved independent, so the confirm would refuse everyone; the sibling's label for a missing owner). The assignment test is the command's own: `isLiveAssignmentOf`, extracted from `requireLiveAssignment`, which now calls it. A `CANCEL` path needs no assignment read | No liveness (a frozen row would look actionable); a per-viewer flag (the sibling has none) |
| D-8 | Independence (FIX-SVC-005 D-11) | The list shows every awaiting row to every staff caller, the work order's own technician included, as the sibling list does; the confirm command refuses that person with the non-participant answer, unchanged. A read of ids and states shows them nothing they could not read through `getRejectionPath` | Hiding the row from the technician-staff member (a per-viewer port read per row the sibling does not do; it would also hide nothing material) |
| D-9 | Organization filter | None, as the sibling: staff are platform people and the route is authorised by the platform key | Filtering by organization (no staff organization exists) |
| D-10 | Contract and docs | One OpenAPI operation and one schema (`UnconfirmedRejectionPathListResponse`), the generated artefacts and client types regenerated, the manifest query `ListUnconfirmedRejectionPaths` with a dated specification amendment (**Section 8, Query contract.**) | No amendment (the validator ties the manifest to the specification) |

## 3. Pinned inventories moved (old -> new, measured on this branch)

| Pin | Where | Old | New |
| --- | --- | ---: | ---: |
| API routes | `apps/api/src/bootstrap.integration.test.ts` | 222 | 223 |
| Published operations (`x-fixora` published set) | `apps/api/src/api.contract.test.ts` | 219 | 220 |
| Contract operations | `contracts:validate`, `operations.json` | 222 | 223 |
| Staff routes under `/manage` | `apps/api/src/staff-routes.test.ts` | 70 | 71 |
| Service Execution routes / of them under `/manage` | `apps/api/src/routes/service-execution.test.ts` | 33 / 7 | 34 / 8 |
| HTTP matrix rows (FIX-SVC-005) | `apps/api/src/service-matrix.integration.test.ts` | 33 | 34 |
| Application queries / command-level matrix queries | `application.contract.test.ts`, `authorization-matrix.integration.test.ts` | 12 | 13 |
| Repository methods | `transaction-required.test.ts` | 39 | 40 |
| Manifest queries (Service Execution) | `manifest.yaml` | 9 | 10 |

Unchanged: permission census, declared policies, retention classes, events (182 catalogued, 105 registered), system actors, technician routes (18), migrations, recent-sign-in routes (three). The task brief's starting figure of 222 published operations was the contract-operation count; the published-set pin measured 219 on the base.

## 4. Test matrix

| What | Test |
| --- | --- |
| The pure rule: awaiting only in `CUSTOMER_REJECTED`, only for the latest decided change when it is a rejection, never for a confirmed, foreign or missing choice, never when a later change was approved | `domains/service-execution/src/domain/state-machines/child-writes.test.ts` |
| The assignment test the confirm and the list share | `domains/service-execution/src/application/commands/live-assignment.test.ts` (new) |
| The command applies the shared rule: a choice confirmed out of band while the work order still waits is neither listed nor confirmed again | `rejection-paths.integration.test.ts` |
| The staff script can call the list and the confirm with no script change | `scripts/staff/staff-call.test.mjs` |
| Appears after the technician records; gone after confirmation (both paths); never for a pending, approved or merely rejected (no choice) change; ordering; paging across the bound; cursor stable when its row is confirmed; liveness (`AWAITING_PERSON`, `FROZEN_ASSIGNMENT_ENDED` for `RESUME` only, `UNKNOWN` on a port failure); no per-row SQL (statement count) | `domains/service-execution/src/application/commands/rejection-paths.integration.test.ts` (new) |
| The application inventory and the command-level matrix list the new query | `application.contract.test.ts`, `authorization-matrix.integration.test.ts` |
| HTTP: the matrix row (14 caller kinds, identical refusals byte for byte, staff only), the inventory, the ADR-0014 routine-staff check (a stale staff session reads it), the leak scan | `apps/api/src/service-matrix.integration.test.ts` |
| Journey over HTTP: the technician records the path; an independent staff member finds it through the list (every page) and confirms it with the row's `work_order_version`; it leaves the list; the staff member who is the technician sees the row and is refused at the confirm | `service-matrix.integration.test.ts`, D-10 block |
| Route table, staff routes, operation counts | `routes/service-execution.test.ts`, `staff-routes.test.ts`, `api.contract.test.ts`, `bootstrap.integration.test.ts`, `transaction-required.test.ts` |

## 5. Open decisions and what remains

No founder decision is opened. What remains under G-TECH-009-1 (the lead decides the gate after review):

- **No Operations screen.** OD-W5-02 option B (before invited users) is not built; the list is reachable through the staff route and the staff script only. **Nothing prompts a person to look**: no reminder, alert or time limit exists (none is decided; OD-W5-06 sets none).
- **A frozen `RESUME` path (F7, F8).** When the assignment ends after the technician chose `RESUME` (reachable: the homeowner cancels the request mid-visit, F8 (a)), nobody can confirm it and no command changes the choice; the work order stays in `CUSTOMER_REJECTED`, listed as `FROZEN_ASSIGNMENT_ENDED`. The dead end is the decided OD-SVC-003-01 option N (no general cancel) together with the immutable choice of migration `0057`; OD-W4-10 is cited only for how an assignment can end mid-visit. **Owner: the lead**, to put to the founder as a question (whether such a work order may be closed, and by whom). Cross-reference: the staff list of work orders frozen because their assignment ended, in the OD-W5-02 note of 2026-11-25 (option B), in the Wave 5 register.
- **A stuck work order with no recorded path is on no list (review m2).** If the assignment ends (F8 (a)), or the technician row stops being `ACTIVE` (F8 (d)), while the work order is `CUSTOMER_REJECTED` and before a path is recorded, `RecordRejectionPathChoice` refuses the technician (`asAssignedTechnician`: `technicianActorFor` and `requireLiveAssignment`, `context.ts`), so no path can ever be recorded; neither this list nor the pending list shows the work order. It belongs to the same frozen-work-order list of the OD-W5-02 note (option B); nothing is built here.
- **No index for this read (review note).** No index serves `confirmed_at IS NULL` or the global `(chosen_at, scope_change_id)` order (migration `0057` has `(work_order_id, chosen_at)` and the unique `scope_change_id` only, which serves the cursor's own lookup). Acceptable at pilot scale (one row per rejected change); when the table grows, a partial index on `(chosen_at, scope_change_id) WHERE confirmed_at IS NULL` is the remedy. No migration now.

## 6. Staff procedure (review m3: now also in `docs/runbooks/staff-script.md`, "Rejection paths awaiting a person")

In short, through the audited staff script, signed in as a staff member who is **not** the work order's technician; a named engineer polls the list during a controlled run, because nothing prompts a person (OD-W5-02 option A):

1. `node scripts/staff/staff-call.mjs call listUnconfirmedRejectionPaths --environment <development|staging>`; while `next_after` is not `null`, repeat with `--query after=<next_after>`. Rows are oldest first.
2. For a row with `liveness` `AWAITING_PERSON`, read it with `getRejectionPath --param workOrderId=<work_order_id>` if needed, then `call confirmRejectionPath --param workOrderId=<work_order_id> --body '{"expected_version": <work_order_version>}'`. A `409 VERSION_CONFLICT` means the work order changed: list again. A `403` (`AUTH_FORBIDDEN`, the one non-participant answer) means one of three things: the caller is the work order's technician (another person confirms), Marketplace Supply does not know the technician row (nobody can confirm), or the path is a `RESUME` whose assignment ended (nobody can confirm; section 5).
3. `FROZEN_ASSIGNMENT_ENDED`: do not confirm; it cannot succeed (section 5). `UNKNOWN`: a fact could not be read; list again later.
4. A confirmed row leaves the list.

## 7. Completion record

Built on `fix/service-rejection-paths-awaiting-confirmation` from `87775b10`, not pushed. Review tier HIGH is next; the reviewer reads D-4, D-6, D-7 and D-8.

### What changed

- **Domain** (`domains/service-execution`): `rejectionPathAwaitingConfirmation` (pure, `child-writes.ts`; `rejectedChange` now takes the changes only), called by `ConfirmRejectionPath` and by the list; `isLiveAssignmentOf` (`runtime.ts`), now the test inside `requireLiveAssignment`; `ScopeChangeRepository.listUnconfirmedRejectionPaths` (three set reads, keyset); the queries `listUnconfirmedRejectionPaths` (in the transaction) and `withRejectionPathLiveness` (after it); `UnconfirmedRejectionPathListDto` and `RejectionPathLiveness` (published types); the application entry; the manifest query `ListUnconfirmedRejectionPaths`.
- **API**: the route `GET /api/v1/manage/unconfirmed-rejection-paths` (`work-order.staff-read`, staff session rules, not a power action).
- **Contract**: one operation and one schema (`UnconfirmedRejectionPathListResponse`); generated artefacts and `@fixora/api-client` types regenerated.
- **Docs**: this record; the Service Execution specification amendment of 2026-11-25 (G-TECH-009-1); the Wave 5 register note under G-TECH-009-1 (the gate stays open for the lead).
- No migration, permission, policy, event, consumer, job, retention class or client change.

### Break-by-hand (committed tree first; each restored with `git checkout -- <the one file>`; the tree was clean after each)

**14 of 14 caught.** B14 was first not caught (no reachable state tells the shared rule from the raw choice); the test of the out-of-band confirmation was added and B14 re-run on the new commit, caught. That test binds the command's behaviour on a confirmed choice, not every clause of the rule (review m4); the structural test of the review round (B15, section 8) binds the call itself.

| # | Rule broken | Test that failed |
| ---: | --- | --- |
| B1 | A confirmed choice still awaits | `child-writes.test`: "no choice, a confirmed choice..." |
| B2 | The state is not checked | `child-writes.test`: "in every other state nothing awaits" |
| B3 | A choice for another change awaits | `child-writes.test`: "no choice, a confirmed choice, a choice for another change..." |
| B4 | The list never offers a next page | `rejection-paths.integration`: the paging test |
| B5 | The keyset cursor ignored | `rejection-paths.integration`: the cursor test and the paging test |
| B6 | Liveness ignores a `RESUME`'s assignment | `rejection-paths.integration`: the liveness test |
| B7 | Liveness freezes a `CANCEL` whose assignment ended | `rejection-paths.integration`: the liveness test |
| B8 | One statement per row (scope changes per work order) | `rejection-paths.integration`: the three-statement pin |
| B9 | Newest first | `rejection-paths.integration`: ordering |
| B10 | The live-assignment test ignores an ended assignment | `live-assignment.test` |
| B11 | The list reachable by the household key | `service-matrix.integration`: the row and the inventory |
| B12 | The list made a power action | `service-matrix.integration`: ADR-0014 decision 2 |
| B13 | A row names the technician row | `service-matrix.integration`: the leak scan and the journey |
| B14 | The confirm command skips the shared rule | `rejection-paths.integration`: the out-of-band confirmation (binds the command's behaviour on a confirmed choice) |

### Validation (head of this branch; local PostgreSQL 16 `fixora_rejpaths`, Redis database 6)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` / `pnpm build` | up to date / 54 of 54 tasks |
| `pnpm lint` / `format:check` / `typecheck` | 90 of 90 (no error) / clean / 88 of 88 |
| `pnpm test:architecture` | 31 passed |
| `pnpm run contracts:validate` | OK, 223 operations, artefacts current, baseline compared |
| `pnpm run test:contract` / `events:validate` | 47 of 47 tasks / OK, 182 catalogued, 105 registered (unchanged) |
| planning docs / `workspace:test` | OK (157 files) / 1447 passed |
| Unit | Service Execution 315 (25 files), `apps/api` 1032 (51 files), `api-client` 35, staff script 38 (`node --test scripts/staff/staff-call.test.mjs`) |
| Service Execution integration | 18 files, 228 tests (the new `rejection-paths` 6) |
| `apps/api` integration | `service-matrix`, `service-routes`, `service-completion-policy`, `bootstrap`, `staff-routes`: 5 files, 73 tests |

### Not run

Not run: the repository-wide `test:integration` and `test:e2e` (the brief forbids them); browser specs (no client change); PostgreSQL 18; `platform/database` integration (not touched); `apps/worker` integration (no worker change); `db:validate` (no migration); `bundles:check` (no client touched).

DONE only by the reconciliation after merge to `main`.

## 8. Review record (tier HIGH, one independent reviewer, 2026-11-25; draft pull request #434 at `b104e8d4`)

No Blocker, no Major, four Minors (documentation and test precision) and two notes; each checked against the code and the documents before the change.

| Item | Finding | Outcome |
| --- | --- | --- |
| m1 | The frozen `RESUME` tied to OD-W4-10 | Confirmed. F7, section 5 and the register now cite the decided OD-SVC-003-01 option N with the immutable choice (an existing dead end made visible); OD-W4-10 only for how an assignment ends mid-visit; owner the lead, as a question for the founder; cross-reference to the frozen-work-order list of the OD-W5-02 note |
| m2 | A rejected work order with no recorded path, once its assignment ended, is on no list; reachability unstated | Confirmed. F8 states from the code that an assignment can end mid-visit today (the homeowner's cancellation from `SCHEDULED`), what the takeover and suspension do; section 5 and the register's "Still open" name the unlisted case |
| m3 | The staff procedure lived only in the plan; the 403 reading incomplete | `docs/runbooks/staff-script.md` gains "Rejection paths awaiting a person" (operations and the script's flags, the polling engineer, OD-W5-02 option A); the OD-W5-02 note of the register points to it; the 403 names its three causes |
| m4 | The B14 claim overstated | Reworded ("binds the command's behaviour on a confirmed choice"); a structural source test (`shared-rules.test.ts`) asserts the confirm command and the list call `rejectionPathAwaitingConfirmation`, and the list and `requireLiveAssignment` call `isLiveAssignmentOf`; B15 |
| Note | No index for the read | Recorded in section 5; no migration |
| Note | The DTO `choice` typed `string` | Narrowed to `RejectionPath` (`'RESUME' \| 'CANCEL'`); no contract change (the schema's enum already said so) |

### 8.1 Break-by-hand of the review (committed tree first; restored with `git checkout -- <the one file>`)

| # | Rule broken | Test that failed |
| ---: | --- | --- |
| B15 | `ConfirmRejectionPath` no longer calls `rejectionPathAwaitingConfirmation` (the raw choice passed through) | `shared-rules.test`: the confirm command |

### 8.2 Evidence of the review round

On `8decf289` (the review fixes), local PostgreSQL 16 `fixora_rejpaths`: `pnpm build` 54 of 54 tasks; `pnpm lint`, `format:check` and `typecheck` clean (every task successful); planning docs OK (157 files); `workspace:test` 1447 passed; `contracts:validate` OK, 223 operations, artefacts current (the narrowed DTO type changes no contract); Service Execution unit 318 (26 files, the new `shared-rules.test` 3); `rejection-paths.integration` 6 of 6. B15 caught; the tree was clean after the restore. Not re-run in this round (untouched by it): `apps/api` unit and integration, the other Service Execution integration files, `test:architecture`, `test:contract`, `events:validate`.

**Later change (2026-12-26, G-FUL-002-1).** F8 (a) is no longer reachable: a homeowner's `CancelServiceRequest` is refused once the visit is on the way or arrived (`docs/implementation/G-FUL-002-1-plan.md`). Rows made before that keep their state.
