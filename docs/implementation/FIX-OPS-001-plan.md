# FIX-OPS-001 - Implementation Record

**Requirement:** `docs/requirements/wave-8/FIX-OPS-001.md` (READY; IN PROGRESS on this branch). Wave 8, sequence 01 of 30, P0, owner `operations`. Review tier HIGH: a migration, RESTRICTED staff notes, manual-action records that later carry staff authority, and a retention registry change.
**Branch:** `req/FIX-OPS-001-operations-foundation`, worktree `/Users/nawaz/projects/fixora-wt-ops001`, from `origin/main` at `8350113b` (after `55a7b7fc`, founder round 23). Not pushed; no pull request yet (the lead pushes).
**Decisions that bind (not reopened):** founder round 23 (2026-11-27, `docs/01-business/founder-decisions/founder-round-23.md`): OD-W8-01 and OD-W8-02 A (the wave is open; group 1 may start), OD-W8-03 B (`ops_agent` at platform scope beside `platform_admin`, seeded by FIX-ID-009; nothing here), OD-W8-04 B (a second person only for policy version approval and staff role changes; money follows OD-W6-08 unchanged), OD-W8-05 B (age only: no SLA target, no reminder), OD-W8-07 A (free-text internal notes, staff only, never shown to customers, deferred retention class; the privacy-export question waits for counsel), OD-W8-12 A (a deferred retention class for every `operations` table; Operations joins the ADR-0017 participant contract; no period). Lead-adopted at the recommended option: OD-W8-15 A (one queue per case kind, routing assigns a queue only), OD-W8-17 A (a closed list of manual-action kinds, each one owning-domain command; execute with an idempotency key; an ambiguous answer stays `EXECUTING`). ADR-0011, ADR-0012 and ADR-0017 Accepted.
**Edits:** `domains/operations/**`; one migration (`0090`, reserved by the lead; the lead renumbers at merge); the bundled-migration lists (`platform/database/src/testing.ts`); the retention registry (`platform/retention`: registry, contract test, README); the worker start-up pin that lists deferred classes (`apps/worker/src/bootstrap.integration.test.ts`); `turbo.json` (one task entry); `pnpm-lock.yaml` (the domain importer, by hand: the offline install cannot resolve); the requirement status line; one engineering gap in the Wave 8 register; one precondition line in `docs/runbooks/account-erasure.md`; a dated amendment note in the Operations specification. Not touched: `apps/api/**` (no route), `contracts/**` (no operation, no event), the permission seed, `docs/progress/**`.

## 1. Check before building (facts read on `main` at `8350113b`)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-DATA-002, 003, 007, FIX-SEC-003, FIX-ID-001 DONE; ADR-0011, ADR-0012, ADR-0017 Accepted |
| The schema | `operations` is created empty by `0001_approved-schema-baseline.sql` (line 21) and is an approved schema owned by `operations` (`platform/database/src/schemas.ts`, lines 32 and 55). Every pinned schema list already names it; none changes |
| The stub | `domains/operations` holds `manifest.yaml` (the specification's boundary), the README, `package.json` with lint, typecheck and build only, the `library.json` preset and base lint, `src/contracts/public.ts` and `events.ts` (both `export {}`), `.gitkeep` in `application/`, `domain/`, `infrastructure/`. No migration, code or test |
| Table names | Initial Deployment Specification, section on `operations`: `ops_cases`, `ops_queues`, `ops_assignments`, `ops_escalations`, `internal_notes`, `manual_actions`, `slas`, `runbook_references`. Used as written |
| Columns | No source gives columns: the Data Architecture Specification states only general rules (sections 5, 6, 7, 9, 10, 13, 22). Every column below is an engineering choice the lead can overturn; a column no source needs is omitted (D-14) |
| Specification section 5 | `OpsCase`: `OPEN, ASSIGNED, IN_PROGRESS, WAITING_EXTERNAL, WAITING_CUSTOMER, RESOLVED, CLOSED, ESCALATED` (eight). `ManualAction`: `PROPOSED, AUTHORIZED, EXECUTING, SUCCEEDED, FAILED, REJECTED` (six), the branch to `FAILED / REJECTED` drawn under `EXECUTING`. The moves are FIX-OPS-003's |
| Precedent | FIX-ENG-001 (`docs/implementation/FIX-ENG-001-plan.md`, migration `0059`) and FIX-SVC-001: versioned roots saved by compare-and-set, every child written under the root's expected version, domain-private repositories taking the caller's `Transaction`, a type-only public contract with no DTO, guard triggers, `~ '\S'` on free text, named constraints each with a named test, a deferred retention class per table, a boundary scan of the SQL text, a break-by-hand record |
| Idempotency | The requirement: "no idempotency table of its own (FIX-API-003 stores keys)". Unlike FIX-ENG-001 there is no `aggregate_operations` table (D-15) |
| Migration numbering | `main` ends at `0081`. This lane holds `0090` to `0092`; `db:validate` refuses a gap (`MIGRATION_VERSION_GAP`), so local validation runs with uncommitted, empty stand-ins `0082` to `0089` (section 9). The lead renumbers at merge |
| Claude prompt | None exists for Wave 8. The requirement, the specification, the register and the precedents are the inputs |

Nothing stops the work. No ADR is needed: the schema is approved, no technology or vendor is added, the layout follows ADR-0011 (no cross-domain table reference) and ADR-0012 R8 (no role, permission or membership stored in a domain).

## 2. Specification section 24 decision list

| Item | For FIX-OPS-001 |
| --- | --- |
| aggregate | `OpsCase` (root `ops_cases`; children `ops_assignments`, `ops_escalations`, `internal_notes`); `ManualAction` (`manual_actions`); `OpsQueue` (`ops_queues`, immutable); `RunbookReference` (`runbook_references`); `SLA` (`slas`, refuses every row while OD-W8-05 holds) (D-1) |
| command/query | None. Repositories only; commands and queries are FIX-OPS-002 |
| state transition | None. The eight case states and six action states are named CHECKs (D-3); the manual action's steps are held coherent by the schema (D-8); the moves are FIX-OPS-003's |
| invariants | Shaped, not enforced as state logic: 1 by D-2 (references only, no copied state), 3 by D-8 (actor, reason, authorization and result columns, each written once), 5 by D-5 (no permission or role column on an assignment). 2, 4 and 6 are FIX-OPS-002 and 003 |
| authorization | None: no route |
| policy | None evaluated; no policy value or threshold stored (D-9, D-14) |
| persistence owner | `operations`, schema `operations`, migration `0095` (built as `0090`, numbered `0089`, renumbered `0095` at the batch merge of 2026-11-29, D-23) |
| sync dependencies | None called. Subjects, targets and staff users are bare references (D-2) |
| published events | None (FIX-OPS-004). `events.ts` stays empty |
| consumed events | None (FIX-OPS-004) |
| idempotency | No table (D-15); the manual action's `execution_operation_id` is the stable operation id the execute step sends to the owning command, unique (D-8) |
| audit | None written by a repository; commands audit (FIX-OPS-002) |
| failure behavior | Stable errors (D-18); every write the database refuses is a named conflict or a rejected write; nothing is deleted (D-12) |
| tests | Section 5 |

## 3. Primary flow mapped to work

| Flow step | Work |
| --- | --- |
| 1 migration | `platform/database/migrations/0095_operations-foundation.sql` (built as `0090`, D-23), `-- owner: operations`: the eight tables of specification section 3 |
| 2 references | Subject, target and user columns are bare uuids with a type code where the kind of record varies; no foreign key leaves the schema (D-2) |
| 3 aggregates and repositories | `domains/operations/src/domain/aggregates/model.ts` (types and repository interfaces) and `src/infrastructure/repositories/`: five repository objects (D-1), each method taking the caller's `Transaction` |
| 4 retention | Eight deferred classes in `platform/retention/src/registry.ts`, one per table (D-13) |
| 5 tests | Repository and schema suites against real PostgreSQL (section 5) |
| contract, manifest, README | `contracts/public.ts` exports the closed vocabularies only (no DTO: FIX-OPS-002 publishes what its queries return); `events.ts` stays empty; `manifest.yaml` keeps the specification's boundary; README rewritten for the foundation |

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Aggregates and repositories | **OpsCase** is the root of `ops_cases`, with `ops_assignments`, `ops_escalations` and `internal_notes` as children (the requirement's grouping): a child is written only under the case's expected version, which the write compares and bumps in the same transaction, so two staff acting on the same case cannot both act on a version they did not see (section 7: "validates actor, policy and current state"). **ManualAction** is its own root (it has its own machine and its own concurrency: `ExecuteManualAction` must claim the action before calling the port, FIX-OPS-002), linked to a case by an optional in-schema foreign key without bumping it. **OpsQueue** is an immutable reference record (no mutable column any source names; no version). **RunbookReference** is a versioned root (its document may be repointed). **SLA** is its own entity whose table refuses every row (D-9). Five repository objects: `opsCaseRepository`, `manualActionRepository`, `opsQueueRepository`, `runbookReferenceRepository`, `slaRepository` | One repository per table (section 4 says organise around aggregates); notes as their own root (a note racing a close would land on a closed case unseen) | FIX-OPS-002 loads one root per command; FIX-OPS-003 saves a state under a version |
| D-2 | Cross-schema references (ADR-0011; invariant 1) | A case's subject is `subject_type` (an opaque upper-case code, no list seeded) and `subject_id` (a bare uuid): a diagnostic case, a service request, a technician, a work order, a notification or a payment, by reference only. A manual action's target is `target_type` and `target_id` the same way. Staff users (`assignee_user_id`, `assigned_by_user_id`, `escalated_by_user_id`, `author_user_id`, `proposed_by_user_id`, `authorized_by_user_id`) are bare Customer & Identity user ids. **No column copies another domain's state** (no subject status, no address, no amount). The migration names no other schema; a test reads `pg_constraint`, and `db:validate`'s owner rule refuses any cross-schema reference | Foreign keys into another schema; a closed subject-type list now (the kinds of OD-W8-14 are FIX-OPS-004's, each as its producer exists) | Service extraction (Data Architecture section 10) |
| D-3 | State vocabularies | `ops_cases.state` holds the eight values of section 5; `manual_actions.state` the six. A unit test parses section 5 of the specification and holds each list equal to its machine; the schema suite holds each list equal to its CHECK. No transition rule or trigger on moves (FIX-OPS-003) | A legal-edge trigger now | FIX-OPS-003 builds the machines |
| D-4 | `OpsCase` | Root with `version`: `case_kind` (opaque code; the kinds and their queues are OD-W8-14 and OD-W8-15 as FIX-OPS-002 and 004 build them), `subject_type`, `subject_id`, `ops_queue_id` (nullable, in-schema foreign key: routing assigns a queue and may route again, OD-W8-15), `state` (default `OPEN`), `state_changed_at`, `opened_at` (the business time a case opened, the base of "age only", OD-W8-05). Identity columns (`id`, kind, subject, `opened_at`, `created_at`) fixed after insert by a guard. **No "one case per subject and kind" key yet**: OD-W8-14 A says "one case per subject and kind, no duplicates", but whether a closed or resolved case lets a new one open, and whether a repeat signal links to the open one, is FIX-OPS-004's rule ("creates or links"). The lookup index `(subject_type, subject_id, case_kind)` is here; the unique rule is FIX-OPS-004's expand migration (section 7). No resolution or close timestamp, no priority, no title, no market (no source names them; the audit rows of FIX-OPS-002 record each step) | A partial unique key on open cases now (decides FIX-OPS-004's rule) | FIX-OPS-002 `CreateOpsCase`; FIX-OPS-004 consumers |
| D-5 | `OpsAssignment` (invariant 5) | Child of the case: `assignee_user_id`, `assigned_by_user_id` (the person who assigned; equal to the assignee when a person takes a case, OD-W8-15), `assigned_at`, `ended_at` (written once, not before `assigned_at`). **At most one current assignment per case**: the partial unique index `ops_assignments_current_key (ops_case_id) WHERE ended_at IS NULL`, a typed conflict. A reassignment ends the current one and starts another: history is kept, nothing overwritten. **No role, permission, scope or grant column**: queue assignment grants nothing beyond the actor's role (invariant 5); the staff role is Customer & Identity's (ADR-0012 R8) | Assignee as a column of the case (loses history); a permission column | FIX-OPS-002 `AssignOpsCase` |
| D-6 | `OpsEscalation` | Append-only child: `escalated_by_user_id`, `reason_code` (opaque code, no list seeded), `escalated_at`. UPDATE, DELETE and TRUNCATE refused. No target person or queue column (no source names where an escalation goes; FIX-OPS-002 and 003 decide) | A target column now | FIX-OPS-002 `EscalateOpsCase` |
| D-7 | `InternalNote` (OD-W8-07 A; RESTRICTED) | Append-only child: `author_user_id`, `body_text` (free text, 1 to 4000 code points, at least one non-whitespace character, no control character but tab, line feed and carriage return), `written_at`. **Classification RESTRICTED** (the requirement's rule). **No index on `body_text`** and no search vector until OD-W8-06 and OD-W8-07 say so (the requirement; a test lists every index column). **No edit and no delete (interim, fail-closed):** OD-W8-07 decides free text, staff only; it does not say a note may be edited, and an edit would rewrite what a staff member said about a person; a correction is a later note. Never logged (D-19), never in an event payload or an audit payload (handed to FIX-OPS-002 and 004). Whether notes go into a privacy export is counsel's (OD-W8-07, OD-W8-12 annex): nothing here exports them | Editable notes; a closed list of note reasons (OD-W8-07 B, not chosen) | FIX-OPS-002 `AddInternalNote`; FIX-OPSW-010 |
| D-8 | `ManualAction` (invariants 2, 3; OD-W8-04, OD-W8-17) | Root with `version`: `ops_case_id` (optional, in-schema foreign key), `action_kind` (opaque code: the closed list of OD-W8-17 is FIX-OPS-002's; its placeholder "no kind exists" is the command's refusal), `target_type`, `target_id`, `reason_code` (the recorded reason, OD-W8-04 and OD-W8-17: "the reason code"), `proposed_by_user_id`, `proposed_at`, `state` (default `PROPOSED`), `state_changed_at`; then each later step in columns **written once**: `authorized_by_user_id` with `authorized_at`; `execution_operation_id` (the stable operation id the execute step sends to the owning command, OD-W8-17 "execute with an idempotency key"; **unique**) with `execution_started_at`; `outcome_code` (opaque, the owning domain's answer) and `finished_at`. "No update removes an earlier step" (the requirement) is held by the guard trigger: a step column once set is never changed or cleared, and a finished action's state and outcome are fixed. **Step coherence is held by named CHECKs, read from the drawn machine only:** an execution needs an authorization (`AUTHORIZED -> EXECUTING`); `PROPOSED` has no later step, `AUTHORIZED` no execution and no finish, `EXECUTING` an execution and no finish, `SUCCEEDED` and `FAILED` an execution and a finish (both drawn from `EXECUTING`), `REJECTED` a finish (where `REJECTED` may be reached from is FIX-OPS-003's: the schema allows it with or without an authorization or an execution); every step's instant is finite and not before the step it follows. **An ambiguous answer stays `EXECUTING`** (OD-W8-17): nothing in the schema forces a finish. **No second-person CHECK**: OD-W8-04 makes it depend on the kind (policy version approval and staff role changes only), which is FIX-OPS-003's pure rule; the schema records both people so the rule can be checked and audited. **No money column** (OD-W6-08 unchanged; Wave 8 adds no money rule). No free-text column; the "what will change" summary of OD-W8-17 is FIX-OPS-002's, by an expand migration in the form its plan decides. No rejecting-person column (no drawn arrow has a person reject; FIX-OPS-003 adds one if it draws it) | A steps child table (the requirement and the deployment specification list eight tables; write-once columns hold the same history); a CHECK `authorized_by <> proposed_by` (forbids the one-person kinds) | FIX-OPS-002 propose, authorize, execute; FIX-OPS-003 the machine and the OD-W8-04 rule |
| D-9 | `SLA` (OD-W8-05 B) | The table exists (the requirement's eight entities) with `id`, `ops_queue_id` (in-schema foreign key) and `created_at`, and **refuses every row**: the named CHECK `slas_target_undecided_check CHECK (false)`. OD-W8-05's placeholder is "No SLA target exists": a row of this table would be a target, and a target column would hold an invented number. The expand migration that records the FD-15 values (as governed configuration, ADR-0010, or as columns, as its plan decides) adds the target columns and drops exactly that CHECK. The repository reads only (`listSlasForQueue`, always empty today). Caution for the FD-15 row: the targets may well live in governed configuration (ADR-0010, as OD-W8-05's mechanism note says) rather than in this table, in which case `slas` stays a pointer to that configuration or is dropped by that row; nothing here presumes the shape | Target columns now, empty (a shape the founder has not decided); no table at all (the requirement names eight) | FIX-OPS-002 `GetSLAStatus` (age only); FIX-OPS-004 `SLAMonitor` computes nothing |
| D-10 | `OpsQueue` (OD-W8-15 A) | `queue_key` (an opaque upper-case code, unique), `created_at`. Immutable once created (UPDATE, DELETE, TRUNCATE refused). **No row is seeded**: the requirement leaves seed rows to "FIX-OPS-002 commands or a plan-named reference migration, decided at planning under OD-W8-15". Decided: **FIX-OPS-002**, because the queues follow the case kinds "as producers exist" and the kinds are named there; this row seeds nothing. No display name (wording is a later screen's), no case-kind column (the kind-to-queue map is the routing rule, FIX-OPS-002 and 004) | A reference migration now (names kinds this row does not decide) | FIX-OPS-002 creates the queues |
| D-11 | `RunbookReference` | Versioned root: `runbook_key` (opaque code, unique, fixed), `document_path` (a repository path of the form `docs/runbooks/<kebab-name>.md`, at most 200: runbooks live in the repository, so no external link can be stored), `ops_queue_id` (optional, in-schema foreign key: the queue it serves). The path and the queue move only by compare-and-set | A free URL (an open link field staff screens would render) | FIX-OPS-002 and FIX-OPSW screens link a runbook |
| D-12 | No deletion while OD-W8-12 is open; erasure is a separate path | Every one of the eight tables refuses DELETE and TRUNCATE (the roots and `ops_assignments` by `operations.reject_delete()`, the append-only tables by `operations.reject_append_only_change()`). OD-W8-12 A says Operations joins the ADR-0017 participant contract; **no Wave 8 row names that participant** (FIX-OPS-004 consumes failure signals, not `USER_DELETION_DUE`). Registered as **G-OPS-001-1** (section 6). The consequence, stated plainly: if account erasure is activated before that participant exists, Operations keeps rows keyed by the erased user's id (a staff member's or a subject's), and a note's free text may name a person, which no erasure by user id can find. So `docs/runbooks/account-erasure.md` gains one line before its last switch: do not activate erasure for real users before the Operations participant exists. The OD-W8-12 placeholder already holds that no real person's data is in `operations` while every account is a test account. The integration harness drops the schema and never deletes rows | Weakening the guards now (no erasure path exists to use them) | The participant row; the OD-W8-12 period |
| D-13 | Retention (OD-W8-12 A) | Eight **deferred** classes in `platform/retention`, one per table, owner `@fixora/domain-operations`, blocked by `OD-W8-12 period (founder with counsel; FD-14 follow-up F-4)`, each with the table's classification and its own reason ending in the OD-W8-12 placeholder ("never purged automatically"). A domain test holds every `operations` table to exactly one class | No registration; an active class (no period exists) | A reviewed registry change activates each class |
| D-14 | Columns deliberately absent | No money, amount, fee or payment (OD-W6-08); no address, email, phone or contact (OD-W8-06: identifiers and case facts by default, detail only on a logged reveal from the owning domain); no role, permission, scope or grant (ADR-0012 R8, invariant 5); no target, threshold, deadline, due time, priority or SLA number (OD-W8-05; Constitution section 13 rule 6); no retention period or expiry (OD-W8-12); no copied subject state (invariant 1); no search vector (D-7); no display wording. The schema suite scans every column name against these words | Columns "for later" | Each arrives as an expand migration with its decision |
| D-15 | Idempotency | **No table** (the requirement: "no idempotency table of its own (FIX-API-003 stores keys)"). HTTP retries are FIX-API-003's store; FIX-OPS-004's consumers use `consumeOnce` (FIX-EVT-004); the execute step's call to the owning command carries `execution_operation_id` (D-8). If FIX-OPS-002 needs a domain operation key beyond these, it adds one by an expand migration and its own retention class | An `aggregate_operations` table as FIX-ENG-001 | |
| D-16 | Version columns | `version` on `ops_cases`, `manual_actions`, `runbook_references` only (a test holds the list). A stale save is `VERSION_CONFLICT` (409) from `versionedUpdate`; `state_changed_at` moves only when the state does | Version on every table | The expected-version step of the command shape (section 7) |
| D-17 | Classification (Data Architecture section 9) | Table comments: `ops_queues`, `slas`, `runbook_references` INTERNAL (keys and paths); `ops_cases`, `ops_assignments`, `ops_escalations`, `manual_actions` CONFIDENTIAL (customer and service context by reference; who acted on it); `internal_notes` RESTRICTED. Column comments mark each user and subject reference and the note text; a test requires both | | Logging, export and access rules |
| D-18 | Errors | `OPERATIONS_CASE_NOT_FOUND`, `OPERATIONS_MANUAL_ACTION_NOT_FOUND`, `OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND`, `OPERATIONS_ASSIGNMENT_NOT_FOUND` (404), `OPERATIONS_CASE_ALREADY_ASSIGNED` (409, `ops_assignments_current_key`), `OPERATIONS_WRITE_CONFLICT` (409: a named unique key or a written-once guard), `OPERATIONS_WRITE_REJECTED` (500). Version conflicts use `VERSION_CONFLICT`. Owner `FIX-OPS-001`; no error carries `details` | | FIX-OPS-002 lists them in the API contract |
| D-19 | Observability | Repositories take no logger. `operationsLogContext(aggregateType, id)` for the commands (domain `operations`, aggregate type, aggregate id; never a user id, a subject id or note text). A test proves that neither a successful statement nor a refused one (PostgreSQL quotes the failing row in its detail) puts note text into a log record | A logger in repositories | |
| D-20 | Boundary guard and dependencies | A unit test reads every non-test source under `src/`: no SQL names another schema, every `FROM/INTO/UPDATE/JOIN` table is `operations.*`, no `search_path` change, and the only imports are own modules, `node:crypto`, `platform-database`, `platform-errors` and `shared-types` (the runtime dependencies; `platform-config`, `platform-observability`, `platform-retention` and `test-utils` are dev dependencies). Probe tests show the scanner reports each violation | Convention | A new cross-schema statement fails a test |
| D-21 | Free text, codes and the engineering literals | Note `body_text` 1 to 4000 code points (FIX-ENG-001 D-21: the largest free-text bound in the repository, the Diagnosis human-review `notes`); `document_path` at most 200 (FIX-SVC-001 D-22's short-identifier bound); codes match `^[A-Z][A-Z0-9_]{0,63}$` (every opaque code since `0041`). Storage bounds, not product rules. Enforced by named CHECKs and the same checks in the repository | Unbounded text | FIX-OPS-002 validates the same bounds at the edge |
| D-22 | Package preset | Moves from `library.json` and base lint to `node` (FIX-ENG-001 D-22); test scripts and three vitest configs copied from Engagement; one `turbo.json` test entry so the vocabulary test reruns when the specification or the round-23 record changes | | |
| D-23 | Migration number | Built as `0090` (reserved by the lead; `0082` to `0089` then belonged to other lanes), with local stand-ins never committed (section 9). **Numbered `0089` at the stacking merge (2026-11-28)**, after FIX-ECO-001's branch brought the set contiguous to `0088`: the file name, its first header line, the two bundled-list comments in `platform/database/src/testing.ts` (the `0089` blocks first, newest first) and the domain README changed. The domain sources name the migration by its slug (`operations-foundation`), not its number | Taking another lane's number | |
| D-24 | Permissions | No permission, role or grant is added; the identity seed census is unchanged (OD-W8-03's permissions are FIX-OPS-002's) | | Authorization is FIX-OPS-002 |

## 5. Acceptance criteria mapped to tests

All domain tests are under `domains/operations/src`.

| Criterion | Test |
| --- | --- |
| AC-1 The migration applies and validates, touches only `operations`, no foreign key into another schema | `pnpm run db:validate` (the owner rule; stand-ins as section 9); every integration suite applies the bundled set to a clean database; `platform/database` `migrations-gate.integration.test.ts` (bundled lists equal the catalogue); `schema.integration.test.ts` (eight tables, exact columns, no foreign key crossing a schema, no column naming D-14's words) |
| AC-2 Each repository round-trips its aggregate against real PostgreSQL, including a version conflict | `ops-case-repository.integration.test.ts` (case, assignment, escalation, note; every child under the case's version; a stale case save and a stale child write are `VERSION_CONFLICT` and write nothing; a race, exactly one wins), `manual-action-repository.integration.test.ts` (every step; stale save; written-once guards; step coherence), `queue-runbook-sla.integration.test.ts` (queue create and read; runbook repoint and stale save; SLA refused). The two immutable records (queue, SLA) have no version, so no version conflict applies to them (D-1, D-9). `transaction-required.test.ts` (every method refuses a call outside a transaction) |
| AC-3 Every table is in the retention registry with a deferred class | `retention.test.ts`; `platform/retention` `registry.contract.test.ts` |
| AC-4 The architecture suite passes: no import of another domain's repository or infrastructure | `pnpm test:architecture`; `boundary.test.ts` (imports and SQL text); `public.contract.test.ts` (no repository or persistence type exported; events entry empty) |
| Invariant 5 shape (assignment grants nothing) | `schema.integration` (no role, permission or scope column); `ops-case-repository.integration` (one current assignment) |
| Manual-action steps never removed (requirement rule) | `manual-action-repository.integration` (each step column refused when rewritten or cleared; a finished action's state fixed) |
| Notes RESTRICTED, unindexed (requirement rule) | `schema.integration` (classification; no index names `body_text`); log-needle test |
| No SLA target (OD-W8-05) | `queue-runbook-sla.integration` (an insert is refused by `slas_target_undecided_check`) |
| Section 5 vocabularies | `vocabulary.test` (parsed from the specification); `schema.integration` (equal to the CHECKs) |

Break-by-hand: each rule in section 8 is broken once by a one-edit mutation, the named suite is run and must fail, and the file is restored.

## 6. Open decisions and gaps

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W8-05 (decided B; FD-15 values open) | Age only | `slas` refuses every row (D-9); no target column |
| OD-W8-06 (decided A; search keys need a named permission) | What staff may see | No contact, address or copied subject column (D-14); no free-text index (D-7) |
| OD-W8-07 (decided A; privacy export open with counsel) | Internal notes | Notes are free text, staff only, RESTRICTED, append only, deferred class; nothing exports them |
| OD-W8-12 (decided A; no period) | Retention of operations records | Eight deferred classes; DELETE refused (D-12, D-13) |
| OD-W8-14 (decided A) | One case per subject and kind | Lookup index only; the unique rule is FIX-OPS-004's (D-4) |
| OD-W8-15 (lead-adopted A) | Queues | No queue seeded; FIX-OPS-002 creates them (D-10) |
| OD-W8-17 (lead-adopted A) | Manual-action kinds | `action_kind` opaque, no list (D-8); FIX-OPS-002 refuses every kind until its list exists |
| **G-OPS-001-1 (new)** | No Wave 8 row owns the Operations ADR-0017 erasure participant and the Operations section of a privacy export, though OD-W8-12 A says Operations joins the participant contract; a note's free text may name a person | Nothing is erased; the runbook precondition line (D-12); no real person's data while every account is a test account. Registered in `docs/execution/wave-8/founder-decisions-needed.md` |

Nothing is invented.

## 7. Plan critique and hand-offs

1. Every child write bumps the case version (D-1). Two staff adding notes at once: one gets `VERSION_CONFLICT` and retries after a re-read. This is the price of "validates current state" on a note; FIX-OPS-002 may retry a note once on a conflict when the case state it read still permits it.
2. A second current assignment is refused by `ops_assignments_current_key`. A unique violation aborts the PostgreSQL transaction, so FIX-OPS-002 ends the current assignment before starting the next in the same transaction; the repository offers `reassign` (end and start under one version) for that.
3. Hand-offs, not built here:
   - **FIX-OPS-003:** the two machines; where `REJECTED` may be reached from and whether a person rejecting needs a column (D-8); the OD-W8-04 second-person rule over `proposed_by_user_id` and `authorized_by_user_id`; a reopen arrow, if any.
   - **FIX-OPS-002:** commands and queries over these repositories, each passing the expected root version; the queues (D-10); the closed list of manual-action kinds and reason codes and the "what will change" summary (D-8); `subject_type` and `target_type` held to a catalogue that never names another domain's sensitive fact by its type; note text never in an audit payload; publishing the DTOs; a domain operation key only if needed (D-15).
   - **FIX-OPS-004:** the "one case per subject and kind" unique rule (D-4); events whose payloads never carry note text; `SLAMonitor` computing nothing while `slas` is empty.
   - **The owner of G-OPS-001-1:** the erasure participant, with the expand migration that relaxes exactly the guards it needs under ADR-0017, and the privacy-export section once counsel answers OD-W8-07.
     *Note 2026-11-29 (founder round 31):* the reporting half is built (`operations.erasure-held-report`; `docs/implementation/FIX-OPS-001-erasure-report-plan.md`): one `account-erasure.held` audit row per account intent and generation, nothing erased. The erasure half and the export section stay with this hand-off.
   - **The requirement that records the FD-15 values:** drops `slas_target_undecided_check` and adds the target shape.
   - **The requirement that records OD-W8-12's period:** activates the eight classes.

## 8. Break-by-hand record

Each rule was broken once by hand (a scripted one-edit mutation of the named file), the named suite was run on local PostgreSQL 16 against `fixora_test_ops001` (integration runs through the shared slot script), it failed, and the file was restored (the tree matched the committed content afterwards). **42 of 42 caught.** The first round reported 40: rows 38 and 39 were missed because the domain test reads `@fixora/platform-retention` from its build, so the runner now rebuilds that package before each unit run; and rows 7, 19 and 20 were discarded and redone, because their first mutation (a row trigger made `BEFORE TRUNCATE`) broke the migration itself rather than the rule. Each catch was checked to be an assertion failure, not a set-up error. Row 23 is refused one gate earlier, by `db:validate` (the owner rule), as FIX-ENG-001 row 33 was.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | Current-assignment unique index made non-unique | `ops-case-repository.integration` |
| 2 | Case guard no longer fixes subject_id | `ops-case-repository.integration` |
| 3 | Assignment end rewritable (ended_fixed guard removed) | `ops-case-repository.integration` |
| 4 | Internal notes UPDATE allowed (append-only on DELETE only) | `ops-case-repository.integration` |
| 5 | Note bound widened to 5000 | `ops-case-repository.integration` |
| 6 | Whitespace-only note allowed (no ~ \S) | `ops-case-repository.integration` |
| 7 | Escalations UPDATE allowed (append-only on DELETE only) | `ops-case-repository.integration` |
| 8 | Execution without authorization allowed | `manual-action-repository.integration` |
| 9 | AUTHORIZED without an authorization allowed | `manual-action-repository.integration` |
| 10 | Authorizer rewritable (steps guard misses authorized_by_user_id) | `manual-action-repository.integration` |
| 11 | Finished action state changeable | `manual-action-repository.integration` |
| 12 | Execution operation id not unique | `manual-action-repository.integration` |
| 13 | Manual-action reason code rewritable | `manual-action-repository.integration` |
| 14 | Outcome without a finish allowed | `manual-action-repository.integration` |
| 15 | REOPENED added to the case states | `schema.integration` |
| 16 | SLA rows allowed (undecided CHECK removed) | `queue-runbook-sla.integration` |
| 17 | Runbook path may be any link | `queue-runbook-sla.integration` |
| 18 | Queue UPDATE allowed | `queue-runbook-sla.integration` |
| 19 | Manual action DELETE allowed (row trigger removed) | `manual-action-repository.integration` |
| 20 | Case DELETE allowed (row trigger removed) | `ops-case-repository.integration` |
| 21 | Note text indexed | `schema.integration` |
| 22 | A version column on queues | `schema.integration` |
| 23 | A foreign key into service.work_orders | `db:validate` |
| 24 | Notes classified CONFIDENTIAL | `schema.integration` |
| 25 | An email column on cases | `schema.integration` |
| 26 | Runbook key rewritable | `queue-runbook-sla.integration` |
| 27 | Case TRUNCATE allowed | `schema.integration` |
| 28 | Note added without the case compare-and-set | `ops-case-repository.integration` |
| 29 | Second assignment no longer refused before a statement | `ops-case-repository.integration` |
| 30 | End no longer checks the assignment is the current one | `ops-case-repository.integration` |
| 31 | Case save ignores the version | `ops-case-repository.integration` |
| 32 | Manual-action save ignores the version | `manual-action-repository.integration` |
| 33 | Typed assignment conflict mapping removed | `sql` |
| 34 | REOPENED added to OPS_CASE_STATES | `vocabulary` |
| 35 | A repository exported from public.ts | `public.contract` |
| 36 | Transaction check dropped from listNotes | `transaction-required` |
| 37 | A repository statement reads another schema | `boundary` |
| 38 | Retention class of notes lowered to CONFIDENTIAL | `retention` |
| 39 | Operations classes blocked by another decision | `retention` |
| 40 | Whitespace-only note allowed by isNoteText | `checks` |
| 41 | Reassign does not bump the case version | `ops-case-repository.integration` |
| 42 | Escalation recorded without the case compare-and-set | `ops-case-repository.integration` |

**Review round (2026-11-28): 5 of 5 caught**, each a failed assertion, on the branch head after merging `origin/main` (the migration renamed to `0083` for the runs and renamed back):

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| R11 | `PROPOSED` may carry a finish (its `finished_at IS NULL` clause removed) | `manual-action-repository.integration` |
| R11b | `AUTHORIZED` may carry a finish | `manual-action-repository.integration` |
| R11c | `EXECUTING` may carry a finish | `manual-action-repository.integration` |
| R25 | `MAX_NOTE_LENGTH` widened to 5000 | `checks` |
| R-imp | Import scan back to `from '...'` only (side-effect and dynamic imports unseen) | `boundary` |

Not broken by hand: the log-needle test (it passes only while no repository logs note text, which it asserts).

## 9. Validation (real numbers)

On the branch head, local PostgreSQL 16 (`fixora_test_ops001`), Redis database 6. **Numbering stand-ins:** `0082` to `0089` are other lanes' numbers and do not exist on this branch, and `db:validate` refuses a gap, so every check that reads the migration set ran with eight local, uncommitted stand-ins (`008N_local-stand-in.sql`, owner `home-intelligence`, each re-stating the `home.warranties` table comment word for word: a no-op), deleted afterwards. On the branch alone `db:validate` refuses the gap until the lead renumbers `0090`.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | lockfile up to date (the domain importer edited by hand, mirroring Engagement's) |
| `pnpm build` (run before the owner's no-whole-repo rule) | 55 of 55 tasks successful |
| `pnpm typecheck` | 91 of 91 tasks successful |
| `pnpm lint` | 93 of 93 tasks successful; one pre-existing warning in `homeowner-web`, untouched |
| `pnpm format:check` | all files pass |
| `pnpm test:architecture` | 34 tests passed |
| `pnpm test` | workspace 1449 of 1449; turbo 82 of 83 tasks, the one failure a 5-second timeout in `domain-marketplace-fulfillment`'s property test under machine load (untouched package); that package rerun alone: 333 of 333 |
| `pnpm test:contract` | 50 of 50 tasks successful |
| `pnpm run db:validate` | OK, 90 migrations (0001..0090), with the stand-ins |
| `pnpm run contracts:validate` | OK, 266 operations, unchanged |
| `pnpm run events:validate` | OK, 182 catalogued event types, 119 registered contracts, unchanged |
| `check-planning-docs.mjs` | OK (180 files) |
| Domain unit / contract | 9 files, 59 tests passed |
| Domain integration (real PostgreSQL) | 4 files, 40 tests passed |
| `platform/retention` unit / contract | 7 files, 61 tests / 1 file, 4 tests passed |
| `platform/database` `migrations-gate.integration` | 10 tests passed (bundled lists equal the catalogue) |
| `apps/worker` `bootstrap.integration` | 7 tests passed (the deferred-class pin) |
| Not run | the repository-wide `pnpm test:integration` (CI is the full gate, by the lead's rule); PostgreSQL 18 (CI) |

**Review round checks (2026-11-28, filtered runs only, after merging `origin/main`; migration renamed to `0083` for the database runs and renamed back):** `@fixora/domain-operations` typecheck, lint and unit (9 files, 59 tests); `@fixora/platform-database` typecheck, lint, unit (24 files, 403 tests) and `db:validate` (OK, 83 migrations); domain integration (4 files, 40 tests); `migrations-gate.integration` (10 tests); `check-planning-docs.mjs` (OK, 185 files); prettier on every changed file.

## 10. Completion

Built under founder round 23. Review tier HIGH. DONE only by the reconciliation after merge to `main`. **Renumbered `0095` at the batch merge of 2026-11-29 (after `0094`).** **Numbered `0089` at the stacking merge onto FIX-ECO-001 (2026-11-28; D-23); if the merge order changes again, the same places move.** Migration `0089` then applies on Development and Staging before the workers start; the domain sources name it by slug); migration then applies on Development and Staging before the workers start; the worker logs eight more deferred classes at start-up. No route, Railway variable, permission, event or provider.
