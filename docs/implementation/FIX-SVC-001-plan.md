# FIX-SVC-001 - Implementation Record

**Requirement:** `docs/requirements/wave-5/FIX-SVC-001.md` (READY; IN PROGRESS on this branch). Review tier HIGH: a migration, RESTRICTED evidence metadata, homeowner approval and sign-off records, and a retention registry change.
**Branch:** `req/FIX-SVC-001-service-foundation`, worktree `/Users/nawaz/projects/fixora-svc001`, from `main` at `4965a9af`. Not pushed; no pull request yet.
**Early start:** the owner approved on 2026-11-23 the early start of lane A (FIX-SVC-001 onward) before FIX-VS-004 Part 2, recorded as `docs/01-business/founder-decisions/founder-round-17.md` "Addendum 2026-11-23 (owner)" and referenced from entry gate 1 of `docs/execution/wave-5/execution-sequence.md`; FIX-VS-005 still cannot start before FIX-VS-004 is DONE. The founder approved the sequence and decided OD-W5-01 to OD-W5-16 in round 17 (2026-11-16).
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; FD-14 statement 8 (idempotency keys 30 days); OD-W5-04 option A (no amount, price or payment field in Wave 5); OD-W5-11 option A (work-order records kept under a deferred retention class until founder and counsel name a period; nothing purged by a job).
**Edits:** `domains/service-execution/**`, one migration, the bundled-migration lists (`platform/database/src/testing.ts`), one upgrade case in `platform/database/src/migrations-gate.integration.test.ts`, the retention registry (`platform/retention`: registry, contract test, README) and the worker start-up pin that lists deferred classes (`apps/worker/src/bootstrap.integration.test.ts`), `turbo.json` (one task entry), `pnpm-lock.yaml`, the requirement status line, one sentence in the execution sequence and one new entry in the Wave 5 founder register. The specification, the manifest's declared boundary, `contracts/**`, `apps/api/**`, the permission seed and `docs/progress/**` are not touched.

## 1. Check before building (facts read on `main` at `4965a9af`)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-DATA-002, 003, 004, FIX-SEC-003, FIX-ID-001 DONE (progress report `done:` list); ADR-0011 and ADR-0012 Accepted. FIX-FUL-001 to 005 DONE: the Fulfillment assignment and appointment facts this domain references exist |
| The schema | `service` is created empty by migration `0001` and is an approved schema owned by `service-execution` (`platform/database/src/schemas.ts`, Data Architecture section 3). Every pinned schema list (`schemas.ts`, `schemas.test.ts`, `scripts/validate-workspace.mjs` and its domains test, `scripts/recovery/restore-drill-rules.mjs`) already names `service` and `service-execution`; none changes |
| The stub | `domains/service-execution` holds `manifest.yaml` (the boundary transcribed from the specification), the README, `package.json` with lint, typecheck and build only, the `library.json` preset and base lint, `src/contracts/public.ts` and `events.ts` (both `export {}`), `.gitkeep` in `application/`, `domain/`, `infrastructure/`. No migration, code or test |
| Precedent | FIX-FUL-001 (`docs/implementation/FIX-FUL-001-plan.md`, migration `0041`) and FIX-SUP-001 (migration `0029`): aggregates with a version saved by compare-and-set, domain-private repositories that take the caller's `Transaction`, a type-only public contract, a schema suite pinning exact columns, guard triggers, an idempotency-key table, a boundary scan of the SQL text and a break-by-hand record |
| Specification section 3 | Eleven entities. None has columns in any source: the Data Architecture Specification "defines exact columns" only through its general rules (sections 5 to 10, 15 to 17, 25). Every column below is an engineering choice the lead can overturn, and a column no source needs is omitted (D-15) |
| Specification section 5 | `WorkOrder` states plus the scope-change branch: 15 values. No machine for any other entity. Moves are FIX-SVC-003's |
| Claude prompt | None exists for Wave 5 (`docs/prompts/` holds waves 0 to 2). The requirement, the specification and the precedents are the inputs |
| Open decisions | OD-W5-04 (no price column) and OD-W5-11 (retention class) are named by the requirement and are decided: both are applied as D-15 and D-14. One new value is missing and is registered: OD-SVC-001-01 (section 6) |

Nothing stops the work. No ADR is needed: the schema is approved, no technology is added, and the layout follows ADR-0011 (no cross-domain table reference) and ADR-0012 R8 (no role, permission or membership stored in a domain).

## 2. Specification section 24 decision list

| Item | For FIX-SVC-001 |
| --- | --- |
| aggregate | Three roots: `WorkOrder` (with its finding, scope, task, part, completion, sign-off and outcome children), `ScopeChange`, `CompletionEvidence` (D-1) |
| command/query | None. Repositories only; commands and queries are FIX-SVC-002 |
| state transition | None. The 15 states are a named CHECK (D-4); the repository writes the state it is given |
| invariants | Shaped, not enforced as state logic: 1 by D-6, 2 by D-7, 4 by D-8 and D-17, 6 by D-5 and D-10; OD-W5-06's one pending change per work order is a database rule (D-8). 3 and 5 are FIX-SVC-003 and FIX-SVC-002 (OD-W5-03, OD-W5-08) |
| authorization | None: no route |
| policy | None evaluated; no policy value stored (D-15) |
| persistence owner | `service-execution`, schema `service`, migration `0053` |
| sync dependencies | None called. Fulfillment, Identity, Supply and Home ids are bare references (D-3) |
| published events | None (FIX-SVC-004). `events.ts` stays empty |
| consumed events | None (FIX-SVC-004). `UNIQUE (assignment_id)` makes the later `TECHNICIAN_ASSIGNED` consumer idempotent by constraint (D-2) |
| idempotency | `service.aggregate_operations` (D-16) |
| audit | None written by a repository; commands audit (FIX-SVC-002, FIX-SVC-005) |
| failure behavior | Stable errors (D-19); every write refused by the database is a named conflict or a rejected write; nothing is deleted (D-12) |
| tests | Section 5 |

## 3. Primary flow mapped to work

| Flow step | Work |
| --- | --- |
| 1 plan | This record |
| 2 migration | `platform/database/migrations/0053_service-foundation.sql`, owner `service-execution`: eleven entity tables plus `aggregate_operations` |
| 3 repositories | `domains/service-execution/src/infrastructure/repositories/`: four repository objects (D-1), each method taking the caller's `Transaction` |
| 4 retention | Twelve deferred classes in `platform/retention/src/registry.ts`, one per table (D-14) |
| contract, manifest, README | `contracts/public.ts` exports the closed vocabularies only (the DTOs stay internal until FIX-SVC-002, review m13); `events.ts` stays empty; `manifest.yaml` unchanged (it already declares the schema and the eleven entities); README rewritten for the foundation |

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Aggregates and repositories | Three roots carry `version` and are saved by compare-and-set. **WorkOrder** (root `work_orders`; children `technician_findings`, `scope_versions`, `scope_confirmations`, `work_tasks`, `installed_parts`, `technician_completions`, `customer_signoffs`, `service_outcomes`). **ScopeChange** (`scope_changes`): approve and reject race each other and a stale approval must conflict (invariant 4). **CompletionEvidence** (`completion_evidence`): its upload lifecycle moves asynchronously from the work (validation job, client confirmation). Four repository objects: `workOrderRepository` (root and every child), `scopeChangeRepository`, `completionEvidenceRepository`, `operationRepository` | One repository per table (specification section 4 says organise around aggregates); one root for everything (an evidence confirmation would conflict with every technician write) | FIX-SVC-002 loads one root per command; FIX-SVC-003 saves a state under a version |
| D-2 | Work-order reference key (outline A-1, G-11) | A work order has its own uuid `id` and references exactly one Fulfillment assignment: `assignment_id` NOT NULL with `work_orders_assignment_key UNIQUE (assignment_id)`, plus `service_request_id` and `technician_id` copied from it (indexed). One work order per assignment, so a replayed creation conflicts instead of duplicating. A request may have several work orders over its life (a reassignment is a new assignment). The three ids are fixed after insert. Who creates the work order and when (consumer of `TECHNICIAN_ASSIGNED` or a call) and which id the clients carry are FIX-SVC-002 and FIX-SVC-004's | Keyed by service request (a reassigned request would need a reopen of a closed record); no unique key (a retried creation duplicates) | Either creation path; `/work-orders/{id}` routes |
| D-3 | Cross-schema ids | `service_request_id`, `assignment_id`, `technician_id`, every `*_technician_id`, `signed_off_by_user_id`, `decided_by_user_id`, `uploaded_by`, `recorded_by_actor_id` are bare uuids; the migration names no other schema; a test reads `pg_constraint`. No property, requester, diagnostic-case or appointment id is copied: the commands read them through the Fulfillment port when they need them (G-8 is FIX-SVC-003's) | Foreign keys into `fulfillment`; copying the requester and property (more customer data in a second schema) | Service extraction (Data Architecture section 10) |
| D-4 | State vocabulary | `work_orders.state` holds the 15 values of specification section 5 (both blocks) as `work_orders_state_check`; a unit test parses section 5 and holds the list equal to it. `CANCELLED` is a value; no transition, no trigger on moves (FIX-SVC-003) | A legal-edge trigger now | FIX-SVC-003 builds the machine |
| D-5 | History tables | `technician_findings`, `scope_versions`, `scope_confirmations`, `work_tasks`, `installed_parts`, `technician_completions`, `customer_signoffs`, `service_outcomes` are append-only: UPDATE, DELETE and TRUNCATE are refused by `service.reject_append_only_change()`. A correction of a finding, a part or an outcome is a new row naming the row it supersedes (`supersedes_*_id`, same work order by composite key, at most once by a unique key, never itself), the provenance rule of Data Architecture section 8 | Updatable rows with an audit trail elsewhere | Invariant 6 and the Home Intelligence feed read a linear history |
| D-6 | `TechnicianFinding` (invariant 1) | `source_type` is fixed to `TECHNICIAN_CONFIRMED` by a CHECK (the Data Architecture section 8 source type), the author is held equal to the work order's technician by the composite foreign key `(work_order_id, technician_id)` to `work_orders (id, technician_id)`, and `description` is the technician's own text (CONFIDENTIAL, column comment). The table cannot hold an AI hypothesis: the preliminary diagnosis stays in `diagnosis` and is read by port | A `source_type` vocabulary including `AI_INFERRED` | FIX-TECH-007 records findings |
| D-7 | `ScopeVersion` and `ScopeConfirmation` (invariant 2), and every child write (review M2) | A scope version is immutable: `version_number` (from 1, unique per work order, taken in the insert as the next number), `based_on_scope_version_id` (null exactly for number 1, same work order), `work_description` (the work authorised, OD-W5-04: no amount), `authored_by_technician_id` held equal to the work order's technician. A confirmation names one scope version of the same work order (`scope_confirmations_scope_version_key`: confirmed at most once) and the confirming technician. **Every child write** (finding, scope version, confirmation, task, part, completion, sign-off, outcome) takes `(workOrderId, expectedVersion, input)`, compares and bumps the work-order version in the same transaction (the FIX-FUL-001 D-15 child-under-root pattern) and returns the row with the new `workOrderVersion`: a child races with the state moves of its work order, so it is written only under the version the command read. A stale version is `VERSION_CONFLICT` and writes nothing; an unknown work order is `SERVICE_WORK_ORDER_NOT_FOUND` | Only scope writes under the version (the first draft: a finding or part could land after a concurrent completion or cancel, review M2); a mutable "current scope" row | FIX-TECH-008 confirms; FIX-HO-011 reads history; FIX-TECH-016 replays with an expected version |
| D-8 | `ScopeChange` (invariants 3 and 4; OD-W5-06 decided, option A) | Root with `version`. `base_scope_version_id` and `proposed_scope_version_id` (distinct, both of the same work order; a proposed version belongs to one change by `scope_changes_proposed_key`), `requested_by_technician_id` (held equal), `requested_at`, `status` in `PENDING`, `APPROVED`, `REJECTED` (the outcomes of the section 5 branch and the section 9 events), `decided_by_user_id` and `decided_at` present exactly when decided, not before the request. A decided change is fixed (trigger). `decideScopeChange` is a compare-and-set on the change's version, so a stale approval is `VERSION_CONFLICT` and writes nothing. **One pending change per work order** (OD-W5-06 option A, round 17): the partial unique index `scope_changes_one_pending_per_work_order_key` on `(work_order_id) WHERE status = 'PENDING'`; a second request is the typed `SERVICE_SCOPE_CHANGE_PENDING` (409) and writes nothing; once the pending change is decided a new one may be requested. **No expiry and no automatic outcome** (option A), so there is no expired or withdrawn value. **No reason column:** the decision text (founder register line 77) names none; "reasons are recorded" appears only in the placeholder that applied before the decision (line 83). The outcome after a rejection (resume or cancel) is recorded by the technician and confirmed by a person: a work-order fact for FIX-SVC-002 and FIX-SVC-003, not a scope-change column (section 7). Who may decide (OD-W5-05) is FIX-SVC-002 | No pending rule in the schema (the first draft wrongly read OD-W5-06 as open, review M1); a `WITHDRAWN` or `EXPIRED` value | FIX-TECH-009, FIX-HO-012 |
| D-9 | `WorkTask` | Append-only record of a performed task: `scope_version_id` NOT NULL (the scope it was performed under, same work order: makes invariant 3 checkable afterwards), `description`, `performed_by_technician_id` (held equal), `completed_at`. No planned-task or checklist column: the checklist is OD-W5-08's governed configuration | A mutable task with a status vocabulary no source defines | FIX-TECH-011 and 012 record tasks; a planned-task expand migration if OD-W5-08 needs one |
| D-10 | `InstalledPart` (invariant 6, outline A-7) | Append-only: optional `work_task_id` (same work order), `description`, optional `manufacturer`, `model_number`, `serial_number` (CONFIDENTIAL; the equipment record stays in Home Intelligence and is fed asynchronously), `quantity` (>= 1), `installed_by_technician_id` (held equal), `installed_at`, `supersedes_installed_part_id`. No price, cost or warranty column | An equipment foreign key into `home` | FIX-TECH-011; the `HomeIntelligenceProjection` job of FIX-SVC-004 |
| D-11 | Completion, sign-off, outcome (outline A-9, OD-W5-09) | `technician_completions`: one per work order (`technician_completions_work_order_key`), the completing technician held equal, `completed_at`. `customer_signoffs`: one per work order (`customer_signoffs_work_order_key`), naming the technician completion it signs off (same work order), `signed_off_by_user_id`, `signed_off_at`, and **`recorded_by_user_id`** (nullable): OD-W5-09 lets a person record the sign-off solely at the homeowner's explicit instruction through an audited path, so the record itself keeps who entered it; it is null when the homeowner signed and is never the signer (`customer_signoffs_recorded_by_check`). The audit row of that path is FIX-SVC-002's. No accept/dispute vocabulary. `service_outcomes`: append-only, opaque `outcome_code` (no list seeded), optional `summary`, `recorded_by_actor_id` (no actor kind: A-9), `recorded_at`, supersedes chain. Evidence or checklist conditions for completion are not columns (OD-W5-08) | Audit-only for a staff-recorded sign-off (the record would not say it was not the homeowner's own act); several completions per work order | FIX-TECH-012, the audited staff path of FIX-SVC-002, the Wave 7 sign-off screen |
| D-12 | No deletion of work-order records | Every one of the eleven entity tables refuses DELETE and TRUNCATE (`service.reject_delete()` on the three roots, the append-only guard on the rest). `service.aggregate_operations` is the one exception, by design: it has no delete guard because FIX-SVC-004's expiry operation removes keys 30 days old (FD-14 statement 8). Identity columns of the roots are fixed after insert by guard triggers. The integration harness drops the schema and never deletes rows | Relying on the repository | OD-W5-11: nothing is deleted until a period and an ADR-0017 path exist |
| D-13 | `CompletionEvidence` object metadata (Data Architecture sections 16 and 17) | The FIX-SUP-001 `evidence_objects` shape: `evidence_kind` in `BEFORE`, `AFTER`, `SCOPE_CHANGE`, `COMPLETION` (the four `work-orders/{work_order_id}/...` prefixes of section 16); `object_key` unique and held by a CHECK to `work-orders/{work_order_id}/{kind}/{name}`; `owner_domain` fixed to `service-execution`; `bucket`, `content_type`, `size_bytes` (> 0), `checksum`; `classification` fixed to `RESTRICTED`; `retention_policy` fixed to the placeholder `SERVICE_RETENTION_UNDECIDED`; `deletion_status`, `uploaded_by`, `uploaded_at`, `verified_at`, `processing_status`. The repository checks the key with the same structure as the CHECK (prefix, then a name of 1 to 200 safe characters), so the caller gets a TypeError rather than a rejected write. A guard fixes the identity, writes `uploaded_at`, `verified_at` and `checksum` once, never returns processing to `PENDING_UPLOAD` and never brings a deleted object back. **No size or type limit** (OD-SVC-001-01): no upload path exists here | A generic media table shared with Diagnosis (cross-domain ownership) | FIX-TECH-010 issues uploads once the limits are named |
| D-14 | Retention (OD-W5-11, FD-14 statement 8) | Twelve **deferred** classes in `platform/retention`, one per `service` table (`service-work-order`, ..., `service-aggregate-operation`), owner `@fixora/domain-service-execution`, with each table's classification. The eleven entity classes are blocked by OD-W5-11's period (founder with counsel, FD-14 F-4). The idempotency-key class has a decided window (FD-14 statement 8, 30 days) but stays dark until FIX-SVC-004 exports its expiry operation and the worker binds it (as `identity-privacy-export` was until its activation on 2026-11-23: decided but dark); its activation is FIX-SVC-004's hand-off (section 7). A domain test holds every `service` table to exactly one registered class | No registration (the FIX-FUL-001 D-13 pending list; the requirement asks for the classes now); an active idempotency class now (needs an operation and a worker binding: FIX-SVC-004 scope) | A reviewed registry change activates each class |
| D-15 | Columns deliberately absent | No price, amount, fee, cost, payment, estimate or currency (OD-W5-04); no address or location (OD-W4-09, OD-W4-05); no role, permission or membership (ADR-0012 R8); no reminder period, retention duration or file limit (OD-W5-07, 09, 11, OD-SVC-001-01); no expiry, window or reason on a scope change (OD-W5-06 option A sets none, D-8); no checklist or evidence condition (OD-W5-08); no policy value (ADR-0010). The schema suite scans every column name against these words | Columns "for later" | Each arrives as an expand migration with its decision |
| D-16 | Idempotency key | `service.aggregate_operations (aggregate_type, aggregate_id, operation_id)` primary key with `command`, `recorded_at`; `aggregate_type` in `WorkOrder`, `ScopeChange`, `CompletionEvidence`. `recordOperation` inserts `ON CONFLICT DO NOTHING` and says whether it recorded; `commandOf` reads the earlier command. The HTTP store stays FIX-API-003's | One table per aggregate | FIX-SVC-002 replays safely; the FIX-TECH-016 offline operation id |
| D-17 | Version columns | `version` on `work_orders`, `scope_changes`, `completion_evidence` only (a test holds the list). A stale save is `VERSION_CONFLICT` (409) from `versionedUpdate`; `state_changed_at` and `status_changed_at` move only when the state does | Version on every table | The expected-version step of the command shape (specification section 7) |
| D-18 | Classification | Table comments (Data Architecture section 9): `completion_evidence` RESTRICTED (work media, specification section 18); `scope_confirmations`, `technician_completions`, `aggregate_operations` INTERNAL (ids and instants only); every other table CONFIDENTIAL (home and customer work content, homeowner decisions). Column comments mark each free-text column, the serial number, the object key and the homeowner id as CONFIDENTIAL or RESTRICTED. A test requires both | | Review by query; logging and export rules |
| D-19 | Errors | `SERVICE_WORK_ORDER_NOT_FOUND`, `SERVICE_SCOPE_CHANGE_NOT_FOUND`, `SERVICE_COMPLETION_EVIDENCE_NOT_FOUND` (404), `SERVICE_SCOPE_CHANGE_PENDING` (409: a second pending change, OD-W5-06), `SERVICE_WRITE_CONFLICT` (409: a named unique key, such as a second work order for an assignment, a second confirmation of a version, a second completion or sign-off, a version number already taken), `SERVICE_WRITE_REJECTED` (500). Version conflicts use `VERSION_CONFLICT`. Owner `FIX-SVC-001`; no error carries `details` | | FIX-SVC-002 lists them in the API contract |
| D-20 | Observability | Repositories take no logger. `serviceLogContext(aggregateType, id)` for the commands (domain `service-execution`, aggregate type, aggregate id; never a user id or free text). A test proves that neither a successful statement nor a refused one (PostgreSQL quotes the failing row in its detail) puts finding text or a serial number into a log record | A logger in repositories | |
| D-21 | Boundary guard and dependencies | A unit test reads every non-test source under `src/`: no SQL names another schema, every `FROM/INTO/UPDATE/JOIN` table is `service.*`, no `search_path` change, and the only imports are own modules, `node:crypto`, `platform-database`, `platform-errors` and `shared-types` (the runtime dependencies; `platform-observability`, `platform-config`, `platform-retention` and `test-utils` are dev dependencies, used by tests only). Probe tests show the scanner reports each violation | Convention | A new cross-schema statement fails a test |
| D-22 | Free text and codes | Free text is 1 to 4000 code points, short identifiers (manufacturer, model, serial) 1 to 200, with at least one non-whitespace character (`~ '\S'`, the rule of migrations 0006 and 0010) and no control character other than tab, line feed and carriage return; enforced by named CHECKs and the same checks in the repository. 4000 is the largest free-text bound already in the repository, the Diagnosis human-review `notes` (`maxLength: 4000` in `contracts/api/openapi.yaml`), and a technician's finding or scope is that kind of narrative; the Trust & Risk reasons (1000) are short justifications. These are storage bounds, not product rules. `outcome_code` matches `^[A-Z][A-Z0-9_]{0,63}$`; no list is seeded | Unbounded text | FIX-SVC-002 validates the same bounds at the edge |
| D-23 | Package preset | Moves from `library.json` and base lint to `node` (FIX-SUP-001 D-22, FIX-FUL-001 D-22); test scripts and three vitest configs copied from Fulfillment; one `turbo.json` test entry so the vocabulary test reruns when the specification changes | | |
| D-24 | Migration number | `0053`, the next number on `main` after `0052`. If another migration lands first, rename the file, its first header line, the bundled-list comments in `platform/database/src/testing.ts`, the README and the plan | | |
| D-25 | Permissions | No permission, role or grant is added, so the identity seed census is unchanged | | Authorization is FIX-SVC-002 and 005 |
| D-26 | Wave 4 data upgrade (AC-1) | `migrations-gate.integration.test.ts` gains one case: on empty schemas, every bundled file below `_service-foundation.sql` is applied, a Wave 4 Fulfillment aggregate (request, admission, offer, assignment, appointment) is written by raw SQL, the rest is applied, the plan finds nothing pending and no drift, the Fulfillment rows read back unchanged and the `service` tables exist and are empty | Proving only the clean case | |

## 5. Acceptance criteria mapped to tests

All domain tests are under `domains/service-execution/src`.

| Criterion | Test |
| --- | --- |
| AC-1 The migration applies and rolls forward on a clean database and on one with Wave 4 data | `pnpm run db:validate`; every integration suite applies the bundled set to a clean database; `platform/database` `migrations-gate.integration.test.ts` (bundled lists equal the catalogue; the D-26 upgrade case with Wave 4 data). Expand only: no drop, no rewrite |
| AC-2 Repositories exist for each aggregate and are tested against real PostgreSQL | `infrastructure/repositories/work-order-repository.integration.test.ts`, `scope-change-repository.integration.test.ts`, `completion-evidence-repository.integration.test.ts` (each child of the work order, every guard, compare-and-set, races), `schema.integration.test.ts` (twelve tables, exact columns, vocabularies equal their CHECKs, no cross-schema key, comments), `transaction-required.test.ts` (every method of every repository refuses a call outside a transaction) |
| AC-3 Manifest and architecture dependency tests pass; no cross-domain repository import | `pnpm test:architecture`; `boundary.test.ts` (imports and SQL text); `public.contract.test.ts` (no repository or persistence type exported); `scripts/validate-workspace.*` through `pnpm lint` and `workspace:validate` |
| AC-4 No client, route or event exists | `public.contract.test.ts` (the events entry exports nothing; the runtime exports are the vocabularies only; no DTO is published); `pnpm run contracts:validate` and `pnpm run events:validate` unchanged; no file under `apps/**` or `contracts/**` changes |
| Invariant 1 shape | `work-order-repository.integration` (a finding with another source type or another technician is refused) |
| Invariants 2 and 6 shape (immutable history) | `work-order-repository.integration` (UPDATE, DELETE, TRUNCATE refused on every history table; supersedes chain linear and same work order) |
| Invariant 4 shape (stale approval conflicts) | `scope-change-repository.integration` (a stale `decideScopeChange` is `VERSION_CONFLICT` and writes nothing; two racing decisions, exactly one wins; a decided change is fixed) |
| OD-W5-06 one pending change per work order | `scope-change-repository.integration` (a second pending change is `SERVICE_SCOPE_CHANGE_PENDING`; after a decision a new one is accepted); `sql.test` (the typed 409) |
| Every child under the work-order version (review M2) | `work-order-repository.integration` (each child kind bumps the version and at a stale version is `VERSION_CONFLICT`, writing nothing; a child racing a state move, exactly one wins) |
| No price or payment column (OD-W5-04) | `schema.integration` over every column name |
| Retention class per table (OD-W5-11) | `retention.test.ts` (every `service` table in the migration has exactly one deferred class); `platform/retention` `registry.contract.test.ts` |

Break-by-hand: each rule in section 8 is broken once by a one-edit mutation, the named suite is run and must fail, and the file is restored.

## 6. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W5-04 (decided, option A) | No amount, price or payment field | Applied: D-15, pinned by the schema suite |
| OD-W5-11 (decided, option A; period open) | Work-order records kept under a deferred class until founder and counsel name a period | Applied: D-14. Twelve deferred classes, nothing bound, nothing deleted; DELETE refused by the database (D-12) |
| OD-W5-06 (decided, option A) | No expiry and no automatic outcome; one pending change per work order; the outcome after rejection recorded by the technician and confirmed by a person | Applied: D-8 (the partial unique index and `SERVICE_SCOPE_CHANGE_PENDING`); the after-rejection path is a hand-off (section 7) |
| OD-W5-09 (decided, option C with A's server side) | A person may record sign-off solely at the homeowner's explicit instruction through an audited path | Applied: D-11 (`recorded_by_user_id`); the audited path is FIX-SVC-002's |
| OD-W5-05, 08 (decided in round 17; values open) | Who approves; completion conditions | Shaped only: no column holds a rule (D-9, D-11, D-15) |
| **OD-SVC-001-01 (new)** | Which file types and what maximum size a technician may upload as work-order evidence (before, after, scope-change, completion) | No upload path exists in FIX-SVC-001; the table stores only a positive size and a well-formed type. FIX-TECH-010 (and FIX-SVC-002's `AttachCompletionEvidence`) must refuse to issue an upload link with a stable code until the founder names the limits. Registered in `docs/execution/wave-5/founder-decisions-needed.md` |

**OD-SVC-001-01 was decided on 2026-11-23, after this plan was written** (founder, adopting the lead's recommendation; register entry in `docs/execution/wave-5/founder-decisions-needed.md`): JPEG, PNG and HEIC images, 20 MB each, no video or PDF in Wave 5, set per environment as configuration. FIX-SVC-001 is unchanged by it; FIX-SVC-002 and FIX-TECH-010 read the values and still refuse while they are unset.

Nothing is invented.

## 7. Plan critique and hand-offs

1. D-2 keeps one work order per assignment, with the technician fixed. The lead adopted the following product mechanics for it (review M3; they are not founder values, and FIX-SVC-002, 003 and 004 carry them out):
   - (a) a reassignment creates a new work order for the new assignment;
   - (b) the superseded work order is closed by a transition FIX-SVC-003 defines from the specification's states: the candidate is `CANCELLED` (specification section 5). The specification gives `CANCELLED` an entering edge only from `CUSTOMER_REJECTED`, so the edge from the other states is outline A-2's open question for FIX-SVC-003 to source, not to invent; no new state is needed, so no open decision is registered;
   - (c) at most one non-terminal work order per service request is enforced by FIX-SVC-003 (state logic, or an expand migration with a partial index), not by this schema;
   - (d) findings and scope do not carry over automatically to the new work order.
   Existing Wave 4 assignments on Development and Staging have no work order: creating one for an already-assigned request (a backfill path or the `TECHNICIAN_ASSIGNED` consumer catching up) belongs to FIX-SVC-002 and FIX-SVC-004.
2. D-8 enforces OD-W5-06's one pending change per work order in the database. The path after a rejection (resume on the last approved scope or cancel, recorded by the technician and confirmed by a person) is owned by **FIX-SVC-002** (the commands that record and confirm it), with FIX-SVC-003 defining the `CUSTOMER_REJECTED` to `IN_PROGRESS` or `CANCELLED` edges and FIX-TECH-009 and FIX-HO-012 the screens.
3. D-7 numbers versions in the insert under the work-order compare-and-set; the unique key catches a writer that skips it. Tested with racers.
4. D-11 makes completion and sign-off one per work order. A reopen path (dispute, Wave 8) is an expand migration.
5. The supersedes chains (D-5) cannot void a row with nothing to replace it; a voiding record is FIX-SVC-002's if OD-W5-09 or a dispute needs one.
6. Two writes still surface as `SERVICE_WRITE_REJECTED` (500) by design of the schema: a first scope version that names a `basedOn`, and a scope change whose versions are of another work order. The FIX-SVC-002 commands load the root and validate first (or map the named constraints) so a client never sees a 500 for them. A child of an unknown work order is now `SERVICE_WORK_ORDER_NOT_FOUND` (the version check runs first, review M2).
7. Hand-offs, not built here:
   - **FIX-SVC-003:** the `WorkOrder` machine and scope branch; whether a scope version must be based on the latest one; whether a task or part may name a scope version that is not the current approved one (invariant 3); how `WorkOrder` relates to the Fulfillment appointment (G-8); item 1 (b) and (c); the after-rejection edges (item 2).
   - **FIX-SVC-002:** the commands and queries over these repositories, each passing the expected work-order version to every child write; creation of the work order (A-1), including already-assigned Wave 4 requests (item 1); the client key (G-11); the list queries (A-3); actor and authorization checks, the recent sign-in of ADR-0014 for approval and sign-off (OD-W5-05); the audited staff path for a sign-off recorded for the homeowner (OD-W5-09, `recorded_by_user_id`); the after-rejection path (item 2); the validation of item 6; the evidence upload flow, refused until OD-SVC-001-01 is decided; publishing the DTOs, kept internal until then (review m13).
   - **FIX-SVC-004 (must acknowledge in its plan):** the events and consumers (the `TECHNICIAN_ASSIGNED` consumer and the catch-up of item 1), and **activating `service-aggregate-operation`**: export the expiry operation, bind it in `apps/worker`, and turn the deferred class active with FD-14 statement 8's 30 days. The domain's `retention.test.ts` pins the class as deferred today; it cannot detect FIX-SVC-004 never activating it, so the obligation lives here.
   - **The requirement that records OD-W5-11's period:** activates the eleven entity classes with an ADR-0017 deletion path.

## 8. Break-by-hand record

Each rule was broken once by hand (a scripted one-edit mutation of the named file), the named suite was run on local PostgreSQL 16 against `fixora_test_svc001`, it failed, and the file was restored (the tree matched the content before the round afterwards). **46 of 46 caught**, rerun in full after the review round on the revised suites (rows 42 to 46 are the review's new rules; rows 7 and 36 were re-anchored because the review fixes changed the text they mutate). Two rows needed a note: row 31 is refused one gate earlier, by `db:validate` (`MIGRATION_FOREIGN_SCHEMA_REFERENCE`); the suite's `beforeAll` also fails, so the schema test's cross-schema check stays a second line behind the validator. Row 40 was first run as a rename of the class id, which the domain test does not see (that rename is caught by `platform/retention` `registry.contract.test.ts`, which pins the ids); it was rerun as a change of the class's table and caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | One work order per assignment key removed | `work-order-repository.integration` |
| 2 | Work-order identity guard removed (assignment) | `work-order-repository.integration` |
| 3 | Work-order DELETE guard removed | `work-order-repository.integration` |
| 4 | `AI_INFERRED` allowed as a finding source (invariant 1) | `work-order-repository.integration` |
| 5 | Finding author no longer held to the work-order technician | `work-order-repository.integration` |
| 6 | Finding superseded twice (supersedes key removed) | `work-order-repository.integration` |
| 7 | Finding text bound widened to 5000 | `work-order-repository.integration` |
| 8 | Scope-version append-only trigger removed (invariant 2) | `work-order-repository.integration` |
| 9 | Scope-version lineage CHECK removed | `work-order-repository.integration` |
| 10 | Scope-version number key removed | `work-order-repository.integration` |
| 11 | Scope version appended without the work-order compare-and-set | `work-order-repository.integration` |
| 12 | Scope version confirmed twice | `work-order-repository.integration` |
| 13 | Work task under another order's scope version | `work-order-repository.integration` |
| 14 | Part superseded twice | `work-order-repository.integration` |
| 15 | Zero quantity allowed | `work-order-repository.integration` |
| 16 | Second technician completion allowed | `work-order-repository.integration` |
| 17 | Sign-off of another order's completion | `work-order-repository.integration` |
| 18 | Outcome TRUNCATE guard removed | `schema.integration` |
| 19 | Work-order save ignores the version | `work-order-repository.integration` |
| 20 | A decided scope change may be decided again (invariant 4) | `scope-change-repository.integration` |
| 21 | A proposed version in two changes | `scope-change-repository.integration` |
| 22 | Base equal to proposed allowed | `scope-change-repository.integration` |
| 23 | A decision before the request allowed | `scope-change-repository.integration` |
| 24 | Scope-change decision ignores the version (stale approval, invariant 4) | `scope-change-repository.integration` |
| 25 | `WITHDRAWN` added to the scope-change statuses (OD-W5-06) | `schema.integration` |
| 26 | Evidence object key no longer held to its work order and kind | `completion-evidence-repository.integration` |
| 27 | Evidence upload facts rewritable | `completion-evidence-repository.integration` |
| 28 | Evidence processing may go back | `completion-evidence-repository.integration` |
| 29 | A deleted object may come back | `completion-evidence-repository.integration` |
| 30 | Evidence classification may be lowered at insert | `completion-evidence-repository.integration` |
| 31 | A foreign key into `fulfillment` | `db:validate` and the suite set-up (see above) |
| 32 | A `price_amount` column on scope versions (OD-W5-04) | `schema.integration` |
| 33 | Serial-number classification comment removed | `schema.integration` |
| 34 | A version column on a history table | `schema.integration` |
| 35 | A state added to `WORK_ORDER_STATES` | `vocabulary.test` |
| 36 | A repository exported from `public.ts` | `public.contract` |
| 37 | Transaction check dropped from `listFindings` | `transaction-required.test` |
| 38 | A repository statement reads another schema | `boundary.test` |
| 39 | Work-order DTO leaks the technician id | `dto.test` |
| 40 | Retention class of `service.service_outcomes` pointed elsewhere | `retention.test` |
| 41 | Evidence retention class lowered to CONFIDENTIAL | `retention.test` |
| 42 | One-pending-change index made non-unique (OD-W5-06) | `scope-change-repository.integration` |
| 43 | A finding appended without the work-order compare-and-set (review M2) | `work-order-repository.integration` |
| 44 | The signer may be named as the recorder (OD-W5-09) | `work-order-repository.integration` |
| 45 | Whitespace-only finding text allowed in the CHECK (review m9) | `work-order-repository.integration` |
| 46 | Pending-change typed error mapping removed | `sql.test` |

Not broken by hand: the log-needle test (it passes only while no repository logs row content, which it asserts); the D-26 upgrade case (it is an end-to-end proof, not a single rule).

## 9. Validation (real numbers)

Rerun after the review round, on the branch head, with local PostgreSQL 16 (`fixora_test_svc001`) and Redis database 11:

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | up to date (the lockfile importer for the domain was edited by hand: offline resolution cannot run `pnpm install` without the network) |
| `pnpm build` | 53 of 53 tasks successful |
| `pnpm lint` (workspace validator, secrets scan, root lint, every package) | 86 of 86 tasks successful; one pre-existing warning in `homeowner-web`, untouched |
| `pnpm format:check` | all files pass |
| `pnpm typecheck` | 84 of 84 tasks successful |
| `pnpm test:architecture` | 27 tests passed |
| `pnpm run db:validate` | OK, 53 migrations (0001..0053) |
| `pnpm run contracts:validate` | OK, 170 operations, unchanged |
| `pnpm run events:validate` | OK, 180 catalogued event types, 88 registered contracts, unchanged |
| `check-planning-docs.mjs` | OK (132 files) |
| Domain unit / contract | 10 files, 62 tests / 1 file, 5 tests passed |
| Domain integration (real PostgreSQL) | 4 files, 50 tests passed |
| `platform/database` unit / integration | 24 files, 402 tests / 6 files, 55 tests passed (the D-26 case included; run alone) |
| `platform/retention` unit / contract | 7 files, 61 tests / 1 file, 4 tests passed |
| `apps/worker` unit / `bootstrap.integration` | 12 files, 85 tests / 1 file, 4 tests passed |
| Workspace validator tests (`scripts/validate-workspace.domains` and `.packages`) | 42 passed |
| Other registry readers (`fulfillment` boundary, `idempotency` retention, `retention` event registry) | 8, 11 and 3 tests passed |
| Not run | the repository-wide `pnpm test:integration` and `pnpm test:e2e` (another battery shares the machine; CI runs them); the rest of `apps/worker` integration; PostgreSQL 18 (CI runs it) |

## 10. Completion

Built under the owner's early start of lane A (2026-11-23). Review tier HIGH and a security review are next; the reviewer reads section 4 (D-2, D-8, D-13 and D-14 are the judgment calls) and section 7. DONE only by the reconciliation after merge to `main`. After merge: migration `0053` applies on Development and Staging before the workers start, so the smoke ledger moves to 0053; the worker logs twelve more deferred classes at start-up. No route, no Railway variable, no permission, no event.

## Review record (tier HIGH, one independent reviewer, 2026-11-23)

No Blocker; three Majors and minors. Each citation was checked against the source before any change.

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | OD-W5-06 is decided (option A), not open | Confirmed (founder register line 77). D-8: partial unique index `scope_changes_one_pending_per_work_order_key`, typed `SERVICE_SCOPE_CHANGE_PENDING` (409), tests (a second pending change refused; after a decision a new one accepted; another order independent), every text corrected (plan D-8, D-15, sections 2, 6, 7; repository header; migration and vocabulary comments). **No reason column added:** the citation's "reasons are recorded" is in the placeholder (line 83) that applied before the decision; the decision text names no reason, so the schema test's `reason` exclusion stays. The after-rejection outcome is a hand-off (section 7 item 2) |
| M2 | Child writes outside the work order's concurrency control | Fixed (D-7): every child write takes the expected work-order version, compares and bumps it in the same transaction and returns the new version; tests for a stale version of each child kind and a child racing a state move; repository comment, README and plan corrected |
| M3 | D-2 hand-offs | Recorded in section 7 item 1 as lead-adopted mechanics: a reassignment makes a new work order; the superseded one is closed through `CANCELLED` (a specification section 5 state; its entering edge from other states is outline A-2 for FIX-SVC-003, so no OD-SVC-001-02); one non-terminal work order per request is FIX-SVC-003's; nothing carries over; Wave 4 assignments on Development and Staging have no work order and their creation is FIX-SVC-002 and 004's |
| m4 | OD-W5-09 staff-recorded sign-off | Column, not audit-only: `customer_signoffs.recorded_by_user_id` (nullable, CONFIDENTIAL comment, never the signer by CHECK), tested. The decision lets a person record the homeowner's sign-off, so the record itself must say it was not the homeowner's own act; the audit row stays FIX-SVC-002's. (The round-17 line is 27, not 32) |
| m5 | Owner of the after-rejection path | FIX-SVC-002, with FIX-SVC-003's edges and the FIX-TECH-009 and FIX-HO-012 screens (section 7 item 2) |
| m8 | `aggregate_operations` is deletable | Migration header, D-12 and README now say so |
| m9 | Free text needs a non-whitespace character | `~ '\S'` on every free-text and identifier CHECK and in `isText`; tested |
| m10 | Literal limits | (a) the repository checks the object key with the CHECK's structure (prefix and a 1-to-200 name), replacing the 1024 length check; tested at 200 and 201. (b) Citation partly wrong: 4000 is not the first bound of its size, since the API contract already caps the Diagnosis human-review `notes` at 4000; kept and aligned with it, D-22 says why and that it is a storage bound |
| m11 | 500s for a parented first version and an unknown work order | Section 7 item 6; the unknown work order is now 404 through M2 |
| m12 | `platform-observability` only used by tests | Moved to dev dependencies; lockfile; D-21 |
| m13 | DTOs published early | Removed from `contracts/public.ts`, kept internal; the contract test holds that no DTO is published |
| m14 | The owner's early start as a record of its own | No single-owner-decision precedent fits, so "Addendum 2026-11-23 (owner)" was added to `founder-round-17.md`; entry gate 1 references it and the duplicated FIX-VS-005 clause is gone |
| m15 | Constraints no test named | Technician keys on tasks, parts and confirmations; a part under another order's task; cross-order supersede for parts and outcomes; the three self-supersede CHECKs named exactly; bucket, media type and checksum CHECKs; every TRUNCATE assertion now names the table's own trigger (CASCADE fires the named table's trigger first) |
| m16 | This record | Added |

