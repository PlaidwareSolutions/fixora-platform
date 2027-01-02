# FIX-OPS-002 - Implementation Record (Part 1: queues, cases and their reads)

**Requirement:** `docs/requirements/wave-8/FIX-OPS-002.md` (READY; IN PROGRESS on this branch). Wave 8, sequence 03 of 30, P0, owner `operations`. Review tier HIGH: staff authority (eight new permission keys and eleven staff routes), RESTRICTED note text on a read, a Customer & Identity permission migration.
**Branch:** `req/FIX-OPS-002-queue-case-commands`, worktree `/Users/nawaz/projects/fixora-wt-ops002`, cut from `origin/train/3-base` at `8843a1fc`. Not pushed (the lead pushes).
**Decisions that bind (not reopened):** founder round 23 (2026-11-27): OD-W8-03 B (`ops_agent` beside `platform_admin`, seeded by FIX-ID-009, not here; until then every new Operations permission is held by `platform_admin` only), OD-W8-04 B (a second person only for policy version approval and staff role changes), OD-W8-05 B (age only), OD-W8-06 A, OD-W8-07 A (free-text notes, staff only), OD-W8-14 A (one case per subject and kind, no duplicates). Lead-adopted at the recommended option: OD-W8-15 A (one queue per case kind; routing assigns a queue only; a person takes or is assigned a case), OD-W8-17 A, OD-W8-24 A. Rounds 22 and 31 add nothing for this part.
**Migrations:** `0100_identity-operations-permissions.sql` (owner `customer-identity`) and `0101_operations-case-queues.sql` (owner `operations`), from the lane's reserved `0100` to `0104`.

## 0. The split (Part 1 of 2)

The requirement is two pull requests, not one. Its manual-action half cannot be built on this train:

1. **FIX-OPS-003 is not built.** The requirement names it as a dependency ("FIX-OPS-001 and FIX-OPS-003 are DONE"); it is READY with no branch and no lane. It owns the `ManualAction` machine (where `REJECTED` may be reached from), the OD-W8-04 second-person check over `proposed_by_user_id` and `authorized_by_user_id`, and the rule on a proposal landing on a moved case. `AuthorizeManualAction` and `ExecuteManualAction` are those rules applied, so building them first would decide FIX-OPS-003's questions in the wrong row.
2. **The ports.** Each manual-action kind needs its own declared port into an owning domain (Fulfillment, Supply, Trust & Risk, Service Execution), each a new edge in the pinned port graph and a composition adapter: five domains' review surfaces in one pull request on top of the case layer.

**Part 1 (this branch):** `CreateOpsCase`, `AssignOpsCase`, `EscalateOpsCase`, `AddInternalNote`, `ResolveOpsCase`, `CloseOpsCase`; `ListOpsQueues` (with its per-queue page), `GetOpsCase`, `GetSLAStatus`, `GetManualActionHistory` (read only: empty until Part 2 writes a row); the eight permission keys and their seed; the queues; eleven routes under `/api/v1/manage/ops`; the contract.

**Part 2 (after FIX-OPS-003 merges):** `ProposeManualAction`, `AuthorizeManualAction`, `ExecuteManualAction`; the closed list of manual-action kinds and reason codes (OD-W8-17), one declared port per kind (the dispatch takeover and assign, credential decisions, the eligibility override, the rejection-path confirm, the staff close of PR #462, and the stranded-review hand-over once Diagnosis builds it); the "what will change" summary (an expand migration if needed, FIX-OPS-001 D-8); the claim before the port call; port refusal to `REJECTED`, timeout or unknown to `EXECUTING`; the manual-action permissions and the OD-W8-24 power-action list for execute; the declarations of `GetUnifiedTimeline` and `SearchOperationalEntities` (filled by FIX-OPS-004 and FIX-OPSW-003). The acceptance criteria "a manual action can only call its declared port" and "a port refusal leaves the action `REJECTED`, a timeout `EXECUTING`" are Part 2's. Registered as **G-OPS-002-1** (section 6).

## 1. Facts read in code (train head `8843a1fc`)

| Item | Finding |
| --- | --- |
| Foundation | `domains/operations`: five repositories (`src/infrastructure/repositories/`), type-only public contract, `./application` entry with the held report only. Every case child (assignment, its end, escalation, note) compares and bumps the case version; `startAssignment` refuses a second current assignment before any statement (`OPERATIONS_CASE_ALREADY_ASSIGNED`); `reassign` ends and starts under one version; `saveCase` is a compare-and-set that moves `state_changed_at` only on a state change |
| Tables | `0095_operations-foundation.sql`: eight tables, every one refusing DELETE and TRUNCATE; `ops_queues` immutable, none seeded (D-10: "FIX-OPS-002 creates the queues"); `slas` refuses every row (`slas_target_undecided_check`); `ops_escalations.reason_code` NOT NULL, opaque, no list |
| Machines | `OPS_CASE_STATES` and `MANUAL_ACTION_STATES` only; no transition function exists (FIX-OPS-003) |
| Migrations | the train ends at `0099`; this lane holds `0100` to `0104` |
| Staff routes | `apps/api/src/http/staff-access.ts` (`staffAccess`, two factors, staff session age; `powerAction` adds a sign-in within 15 minutes); pins in `apps/api/src/pins/` (`FIXORA_UPDATE_PINS=1`) |
| Route shape | `apps/api/src/routes/engagement.ts` (FIX-ENG-002): `defineRoute` with `access`, `idempotency: 'required'`, `serializationRetries: 2`, `concurrency: 'expected-version'`; commands take `request.transaction`; GET queries open their own transaction |
| Permission seed | `0084_identity-platform-record-read-permissions.sql` (platform keys, no resource type, `platform_admin` only) |
| Identity facade | no "does this user hold key K" read for another domain (`domains/customer-identity/src/contracts/public.ts`) |
| Isolation | requests run at PostgreSQL's default (read committed); the facade has no isolation option, so a read-then-insert rule needs a lock (`pg_advisory_xact_lock`, used by four domains) |

## 2. Specification section 24 list (Part 1)

| Item | For Part 1 |
| --- | --- |
| aggregate | `OpsCase` (root with assignments, escalations, notes); `OpsQueue` (read, seeded); `ManualAction` (read only) |
| command/query | the six case commands; the four queries and the per-queue page (D-2) |
| state transition | the interim case moves of D-4 (one pure function each; FIX-OPS-003 replaces the table) |
| invariants | 1 (the subject is a reference; nothing copied), 5 (every command authorizes the actor's own key; an assignment grants nothing, D-8); 2, 3, 6 are Part 2's |
| authorization | eight platform keys, `platform_admin` only (D-6); the staff rules on every route; no power action (D-7) |
| policy | none (ADR-0010: Operations evaluates none of its own in Wave 8; no case command is policy-governed in another domain) |
| persistence owner | `operations`; the seed rows of `identity` by migration `0100` (R11) |
| sync dependencies | none (no port in Part 1; D-9) |
| published events | none (FIX-OPS-004 attaches the outbox rows) |
| consumed events | none |
| idempotency | FIX-API-003 on every POST; no domain operation table (D-10) |
| audit | one row per command (D-11); never note text |
| failure behavior | stable codes (D-12); a refusal writes nothing |
| tests | section 5 |

## 3. Routes

All under `/api/v1/manage/ops`, `auth: 'authenticated'`, the staff rules, none a power action.

| Method and path | Operation | Command or query | Key | Versioned |
| --- | --- | --- | --- | --- |
| GET `/queues` | `listOpsQueues` | ListOpsQueues | `ops-queue.read` | |
| GET `/queues/{queueId}/cases` | `listOpsQueueCases` | ListOpsQueues (per-queue page) | `ops-queue.read` | |
| POST `/cases` | `createOpsCase` | CreateOpsCase | `ops-case.create` | no (a creation) |
| GET `/cases/{caseId}` | `getOpsCase` | GetOpsCase | `ops-case.read` | |
| GET `/cases/{caseId}/sla-status` | `getOpsCaseSlaStatus` | GetSLAStatus | `ops-case.read` | |
| GET `/cases/{caseId}/manual-actions` | `getOpsCaseManualActions` | GetManualActionHistory | `ops-case.read` | |
| POST `/cases/{caseId}/assignment` | `assignOpsCase` | AssignOpsCase | `ops-case.assign` | yes |
| POST `/cases/{caseId}/escalations` | `escalateOpsCase` | EscalateOpsCase | `ops-case.escalate` | yes |
| POST `/cases/{caseId}/notes` | `addOpsCaseNote` | AddInternalNote | `ops-case.note.add` | yes |
| POST `/cases/{caseId}/resolution` | `resolveOpsCase` | ResolveOpsCase | `ops-case.resolve` | yes |
| POST `/cases/{caseId}/closure` | `closeOpsCase` | CloseOpsCase | `ops-case.close` | yes |

## 4. Decision list

Each decision stays inside the delegated boundary (sequencing, evidence, process and product mechanics adopted at the recommended option). The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Split | Part 1 and Part 2 as section 0 | One pull request with manual actions (decides FIX-OPS-003's rules; five ports); stop until FIX-OPS-003 lands (the case layer does not need its manual-action half) |
| D-2 | The per-queue page | `ListOpsQueues` answers every queue with its count of cases not `CLOSED` and the `opened_at` of the oldest of them (OD-W8-05 B: "the oldest per queue"); `listOpsQueueCases` answers one queue's cases not `CLOSED`, oldest first, `limit` 1 to 100 (default 50) with `has_more` (FIX-OPSW-002 needs the list; section 8 names the queue read only, so it is the same query's page, not a new query). No cursor: the queue's oldest work is what staff take first; a cursor arrives when a screen needs one | A free list of every case; a cursor now |
| D-3 | Case kinds, queues and subject types (OD-W8-15 A) | A closed catalogue in `domain/value-objects/catalogue.ts`, one queue per kind, the queue key equal to the kind: `DISPATCH` (`SERVICE_REQUEST`), `CREDENTIAL` (`TECHNICIAN`), `SERVICE_RECOVERY` (`WORK_ORDER`, `SERVICE_REQUEST`), `NOTIFICATION_FAILURE` (`NOTIFICATION`), `SAFETY` (`DIAGNOSTIC_CASE`, `WORK_ORDER`), `COMPLAINT_CLAIM` (`COMPLAINT`, `CLAIM`): the kinds OD-W8-15 A lists whose producers are merged (outline section 2). **`PAYMENT` waits** for Commerce's failure events (FIX-COM-004), an expand migration then. Every subject type is a record kind of its owning domain, never a fact about a person (no "suspended technician", no "unsafe property"): the FIX-OPS-001 hand-off. The six queues are seeded by migration `0101` (operations-owned, `ON CONFLICT DO NOTHING`); a test holds the seeded keys equal to the catalogue. FIX-OPS-004 may add subject types to a kind | A queue created on the first case (the queue list is empty until then); every kind of the decision now, `PAYMENT` included (no producer exists) |
| D-4 | Case moves before FIX-OPS-003 (G-OPS-002-2) | A pure module, `domain/state-machines/case-moves.ts`, one named function per command, each answering the next state or `OPERATIONS_CASE_MOVE_NOT_ALLOWED` (409). Drawn arrows used as drawn: `OPEN -> ASSIGNED` (assign), `RESOLVED -> CLOSED` (close). Interim arrows, recorded by a dated specification amendment (W8-C14) and replaced by FIX-OPS-003 when it reads the drawing: **assign** in `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER`, `ESCALATED` is a reassignment with the state unchanged (not a move); **escalate** from `OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER` to `ESCALATED` (the drawing hangs `ESCALATED` off the main line without naming its source); **resolve** from `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER`, `ESCALATED` (the drawing has `WAITING_* -> RESOLVED`, but no section 7 command reaches a waiting state, so without these a case could never be resolved); a note in every state but `CLOSED`. Refused: anything on a `CLOSED` case, assign and escalate on `RESOLVED`, resolve on `OPEN` (no one took it), escalate on `ESCALATED`, close on anything but `RESOLVED`. No command moves to `IN_PROGRESS` or a waiting state (no section 7 command names one; FIX-OPS-003 and FIX-OPSW-010) | Waiting for FIX-OPS-003 (the case layer is the base of sequences 13 to 15); drawn arrows only (resolve unreachable) |
| D-5 | One case per subject and kind (OD-W8-14 A) | `CreateOpsCase` takes a transaction-scoped advisory lock on (kind, subject type, subject id), then refuses with `OPERATIONS_CASE_DUPLICATE` (409, `details.case_id` the existing case) while a case of that kind and subject exists that is not `CLOSED`. Whether a repeat signal links to the open case or a closed case lets a new one open stays FIX-OPS-004's (FIX-OPS-001 D-4); this is the stricter reading, held by the command; FIX-OPS-004's unique index replaces the lock | A unique index now (decides FIX-OPS-004's rule); no check (two cases for one subject) |
| D-6 | Permissions (ADR-0012 R11, R16, R17; OD-W8-03 B) | Eight platform keys, no resource type, no R18 mark, owner `operations`, held by `platform_admin` only (migration `0100`): `ops-queue.read`, `ops-case.read` (the case, its children with note text, its age and its manual-action history), `ops-case.create`, `ops-case.assign`, `ops-case.escalate`, `ops-case.note.add`, `ops-case.resolve`, `ops-case.close`. `ops_agent` holds them once FIX-ID-009 seeds it (OD-W8-03 B lists cases and queues for it). Note text is under `ops-case.read`: OD-W8-07 A is "staff only", and only staff roles hold the key | One key for every write (no least privilege for FIX-ID-009 to grant); a separate note-read key (no source asks for a narrower reader than staff) |
| D-7 | Power actions (OD-W8-24 A) | None of the eleven: no case command changes another person's access, money, eligibility or a governed value. `POWER_ACTIONS` unchanged; Part 2's execute is the candidate | Every write a power action (a fresh sign-in for a note) |
| D-8 | Assignment (invariant 5; OD-W8-15 A) | `AssignOpsCase` takes `assignee_user_id`; equal to the actor it is a take. It records who assigned. The assignee is not checked to hold any key: no Customer & Identity read exists for it (section 1), and invariant 5 means the assignment gives them nothing; every later command authorizes its own caller (a test proves an assignee without keys is refused). A screen picks staff from FIX-ID-009's staff read. Registered as **G-OPS-002-3** | A new Customer & Identity facade method (another domain's change) |
| D-9 | Subject existence | `CreateOpsCase` does not ask the owning domain whether the subject exists: that needs one port per subject type (Part 2's port work, and FIX-OPS-004 creates cases from events whose subjects exist). The subject is a bare reference (invariant 1); the audit row names the case, not the subject | A port per subject type now |
| D-10 | Idempotency | Every POST is `idempotency: 'required'` with two serialization retries; a replay with the same key and body returns the stored answer (FIX-API-003). No domain operation table (FIX-OPS-001 D-15): the route mints the new ids once per handler run and the stored answer carries them | A domain operation table |
| D-11 | Audit (Constitution section 21; specification section 15) | One `platform.audit_events` row per command in its transaction: actor (the user), action `operations.case.created` / `.assigned` / `.escalated` / `.note-added` / `.resolved` / `.closed`, resource `{ ops_case, id }`, `before` and `after` with state and version, and the child's id where one is written (`assignment_id`, `escalation_id`, `note_id`), the escalation's reason code. Never note text, the subject id or the assignee in a summary beyond the assignment id (request and correlation ids come from the request context) | The subject in the audit row (copies a reference to a person into a second schema) |
| D-12 | Errors (owner `FIX-OPS-002`) | `OPERATIONS_REQUEST_INVALID` (400, `details.fields`), `OPERATIONS_CASE_KIND_UNKNOWN` (400), `OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED` (400), `OPERATIONS_ESCALATION_REASON_UNKNOWN` (400), `OPERATIONS_CASE_MOVE_NOT_ALLOWED` (409, `details.state`), `OPERATIONS_CASE_DUPLICATE` (409, `details.case_id`), `OPERATIONS_QUEUE_NOT_FOUND` (404); with FIX-OPS-001's `OPERATIONS_CASE_NOT_FOUND`, `OPERATIONS_CASE_ALREADY_ASSIGNED`, `OPERATIONS_WRITE_CONFLICT`, `OPERATIONS_WRITE_REJECTED` and `VERSION_CONFLICT` | |
| D-13 | Escalation reasons (OD-OPS-002-01, new) | The reason is a closed code; **no list exists** (round 21 left the close reasons' list to the founder; an escalation's reasons are the same kind of value). The command takes its list from the composition (as Service Execution's `closeReasons`), **empty on `main`**: every escalation is refused with `OPERATIONS_ESCALATION_REASON_UNKNOWN` until the owner names the list. Tests compose their own list | A provisional list (invented); free text (the column is a code) |
| D-14 | Expected versions (FIX-OPS-001 hand-off) | Every case command after the creation carries `expected_version` (the case's) and passes it to every repository write: assign (`startAssignment` or `reassign`, then `saveCase` for `OPEN -> ASSIGNED` at the bumped version), escalate (`recordEscalation`, then `saveCase`), note (`addNote`), resolve and close (`saveCase`). A stale version is `VERSION_CONFLICT` and writes nothing. A reassignment to the current assignee is refused (`OPERATIONS_CASE_ALREADY_ASSIGNED`): nothing would change | |
| D-15 | DTOs (section 8) | Purpose-built, snake_case, in `domain/aggregates/dto.ts`, exported as types from `contracts/public.ts`: `OpsQueueView`, `OpsCaseSummary`, `OpsCaseView` (case, current assignment, assignment history, escalations, notes), `OpsCaseSlaStatus` (`opened_at`, `measured_at`, `age_seconds`; no target field: OD-W8-05 B), `ManualActionView` | Repository records on the wire |
| D-16 | Observability | `observed()` counts `operations.commands` by operation, result and error code and logs the aggregate context (`operationsLogContext`): never a user id, subject id or note text. A test proves a note's text reaches no log line, audit row or error | |
| D-17 | The proposal and the case version (FIX-OPS-001 hand-off) | Part 2's (`ProposeManualAction` is not built here) | |
| D-18 | Composition | `composeOperationsApplication({ database, logger, telemetry, escalationReasons })` in the `./application` entry; `apps/api` composes it with `escalationReasons: []` and mounts `operationsRoutes` (`apps/api/src/routes/operations.ts`). No cross-domain call, so no new port edge | |

## 5. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| Every Part 1 command and query exists, is in the OpenAPI contract with its permission and error codes, and is mounted under `/api/v1/manage/` | `apps/api/src/api.contract.test.ts` (routes equal the contract; error codes); `apps/api/src/staff-routes.test.ts` (the staff-route pin, the staff rules); `apps/api/src/staff-routes.integration.test.ts` (staff-only keys only under `/manage`) |
| Assigning a case to a person who lacks a permission does not let them act | `apps/api/src/operations-routes.integration.test.ts` ("an assignee who holds no key is refused every command") |
| Expected versions on every child write; a second current assignment refused; reassign | `domains/operations/src/application/commands/case-commands.integration.test.ts` |
| One case per subject and kind | `case-commands.integration` (a duplicate refused; two concurrent creates, one wins) |
| Queues, kinds, subject types | `catalogue.test.ts`; `case-commands.integration` (the seeded queues equal the catalogue) |
| Interim case moves | `case-moves.test.ts` (every state times every command, the table read from the module and compared with a literal table in the test) |
| Note text never in an audit or a log | `case-commands.integration` ("note text reaches no audit row and no log line") |
| No SLA write; age only | `case-commands.integration` (`GetSLAStatus` answers age from `opened_at`, no target) |
| Escalation refused while no reason list exists | `case-commands.integration` (composition with the empty list) and the route suite |
| Permission seed | `apps/api/src/home-permissions.integration.test.ts`, `authorization-matrix.integration.test.ts`, `seeds.integration.test.ts` (census pins) |

Each key rule is broken by hand once (section 8).

## 6. Open decisions and gaps

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **G-OPS-002-1 (new)** | Part 2 (manual actions and their ports) waits for FIX-OPS-003 | No manual action can be proposed; `GetManualActionHistory` answers an empty list |
| **G-OPS-002-2 (new)** | The case moves are interim until FIX-OPS-003 | Only the moves of D-4; no move into `IN_PROGRESS` or a waiting state |
| **G-OPS-002-3 (new)** | The assignee is not checked to be staff | Assignment grants nothing (invariant 5); every command authorizes its caller |
| **OD-OPS-002-01 (new)** | The closed list of escalation reasons (owner) | Every escalation refused |
| OD-W8-03 (decided B) | `ops_agent` | Every key held by `platform_admin` only until FIX-ID-009 |
| OD-W8-05 (decided B) | Age only | `GetSLAStatus` answers age; no target |
| OD-W8-14 (decided A) | One case per subject and kind | D-5 |
| OD-W8-17 (adopted A) | Manual-action kinds | Part 2; no kind exists |

Nothing is invented.

**Observations for FIX-OPS-003 (HIGH review, 2026-11-30; recorded under G-OPS-002-2).** (a) A case nobody took can be resolved through `OPEN -> ESCALATED -> RESOLVED` (resolve refuses `OPEN` only); unreachable while every escalation is refused (OD-OPS-002-01). (b) `ResolveOpsCase` and `CloseOpsCase` never end the current assignment, so a `CLOSED` case keeps a current one; whether closing ends it is FIX-OPS-003's to decide.

## 7. Out of scope

Events and consumers (FIX-OPS-004); the authorization matrix and failure battery (FIX-OPS-005); screens (FIX-OPSW rows); Part 2 (section 0).

## 8. Break-by-hand record

Each rule was broken once by a scripted one-edit mutation of the named file on a committed tree, the named suite was run (integration suites through the shared slot script, local PostgreSQL 16, database `fixora_test_ops002`), and the file was restored; `git status` was clean after every run. **18 of 18 caught**, each a failed assertion. Two were first missed and the tests were strengthened before the break was redone: A4 (no test pinned which key each route authorises: `apps/api/src/routes/operations.test.ts` added) and I3 (the three-way concurrent create did not race reliably: a deterministic test now holds the subject lock in one transaction and proves the command waits on it).

| # | Rule broken | Suite that failed |
| --- | --- | --- |
| U1 | Assign allowed on a `RESOLVED` case | `case-moves.test` |
| U2 | Escalate allowed on an `ESCALATED` case | `case-moves.test` |
| U3 | Resolve allowed on an `OPEN` case | `case-moves.test` |
| U4 | A `PAYMENT` kind added to the catalogue (no queue seeded) | `catalogue.test` |
| U5 | A subject type naming a fact about a person | `catalogue.test` |
| I1 | The escalation reason list not checked | `case-commands.integration` |
| I2 | A second case per subject and kind allowed | `case-commands.integration` |
| I3 | No subject lock in `CreateOpsCase` | `case-commands.integration` ("waits on the subject lock") |
| I4 | Note text put in the audit row | `case-commands.integration` |
| I5 | Reassigning the current assignee not refused | `case-commands.integration` |
| I6 | The expected version not compared before the rules | `case-commands.integration` |
| I7 | `GetOpsCase` not audited | `case-commands.integration` |
| I8 | The queue page lists `CLOSED` cases | `case-commands.integration` |
| I9 | The queue counts include `CLOSED` cases | `case-commands.integration` |
| A1 | An Operations route without the staff rules | `apps/api` `staff-routes.test` |
| A2 | `closeOpsCase` not versioned | `apps/api` `api.contract.test` |
| A3 | `platform_admin` not linked to `ops-case.close` (migration `0100`) | `apps/api` `authorization-matrix.integration` |
| A4 | The close route on the resolve key | `apps/api` `routes/operations.test` |

**HIGH review fix round (2026-11-30): 6 of 6 caught**, each a failed assertion, on the committed fix-round head (domain integration suites through the slot script):

| # | Rule broken | Suite that failed |
| --- | --- | --- |
| R1a | The bootstrap composes `['OTHER']` instead of `ESCALATION_REASONS` | `apps/api` `operations-composition.test` |
| R1b | The harness default is `['OTHER']` | `apps/api` `operations-composition.test` |
| R1c | `ESCALATION_REASONS` not empty | `catalogue.test` |
| R2 | `GetOpsCase` audited only when the case has notes | `case-commands.integration` ("fresh case") |
| R3 | `current_assignment` omitted when there is none | `case-commands.integration` ("fresh case") |
| R4 | The subject lock taken at session level (`pg_advisory_lock`) | `case-commands.integration` ("released when the create commits") |

The api route suite's fresh-case test covers R2 and R3 over HTTP too (every answer is checked against the contract's response schema by the harness); it was not re-broken there, because the api reads the domain's build.

## 9. Validation (real numbers)

On the branch head, local PostgreSQL 16 (`fixora_test_ops002`), Redis database 15. Only filtered runs (the lane rule); CI is the full gate.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | the two importer edits (`domains/operations`: `platform-auth` added, `platform-observability` moved to dependencies; `apps/api`: `domain-operations`) made by hand, as FIX-OPS-001 did (the offline install cannot resolve); the lockfile then passed the supply-chain check locally. The two new workspace links were made by hand in the local `node_modules` |
| `turbo run typecheck lint test test:contract` filtered to `domain-operations`, `api`, `worker`, `api-client`, `platform-database`, `domain-customer-identity` (`--concurrency=2`) | 60 of 60 tasks successful: `api` 1362 unit (after the route-table test) and 7 contract, `worker` 102, `api-client` 39, `platform-database` 407, `domain-customer-identity` 215 and 9, `domain-operations` 122 unit and 7 contract |
| `pnpm format:check` | all files pass |
| `pnpm --filter @fixora/architecture-tests run test`; `pnpm test:architecture` | 251 passed; 42 of 42 tasks |
| `node --test scripts/*.test.mjs` | 240 passed |
| `pnpm contracts:generate`; `contracts:validate` | regenerated (`contracts/generated/api/*`, `packages/api-client/src/generated/*`); OK, 297 operations (was 286), generated artefacts current, baseline compared |
| `events:validate` | OK, 184 catalogued event types, 130 registered contracts, unchanged |
| `db:validate` | OK, 101 migrations (0001..0101) |
| `check-planning-docs.mjs` | OK (220 files) |
| Domain integration (`domains/operations`, real PostgreSQL) | 6 files, 62 tests passed |
| `apps/api` integration: `operations-routes`, `bootstrap`, `staff-routes`, `home-permissions`, `authorization-matrix`, `platform-records` | 6 files, 38 tests passed |
| `domains/customer-identity` `seeds.integration` | 5 passed (pins updated with `FIXORA_UPDATE_PINS=1`) |
| `platform/database` `migrations-gate.integration` | 11 passed |
| Not run | the repository-wide `pnpm test:integration` and browser suites (no client change); PostgreSQL 18 (CI) |

**Count pins (old to new):** API routes 286 to 297 (`apps/api/src/pins/routes.txt`); published operations 286 to 297 (the unpublished list unchanged); staff routes 111 to 122 (`apps/api/src/pins/staff-routes.txt`); `POWER_ACTIONS` unchanged; permission keys 166 to 174 and role-permission links 165 to 173 (Customer & Identity seed pins; the authorization matrix and the permission-row census list the eight keys); tables unchanged (no table); retention classes unchanged; system actors unchanged (none needed); migrations 99 to 101, contiguous.

## 10. Completion

Part 1 built. Review tier HIGH (staff authority, RESTRICTED note text on a read, a Customer & Identity permission migration). DONE only by the reconciliation after merge to `main`, and only once Part 2 lands (G-OPS-002-1). The migration numbers `0100` and `0101` are the lane's reservation; the lead renumbers at merge (file names and header lines only; the domain sources name the queue migration by its slug). After merge, the two migrations apply on Development and Staging before the API starts; no Railway variable, event or provider is added. Owner actions: none; the owner is asked for the escalation reasons (OD-OPS-002-01).

---

# Part 2: manual actions and their ports (2026-12-01)

**Branch:** `claude/project-thread-fid5kg`, cut from `main` at `2fc62d22` (FIX-OPS-003 and FIX-OPS-004 Part A1 merged). Review tier HIGH: staff authority (three permission keys, a power action, the owning-permission check), a synchronous cross-domain command (an ADR-0011 amendment), a Customer & Identity permission migration.
**Decisions that bind:** OD-W8-03 B, OD-W8-04 B, OD-W8-17 A, OD-W8-24 A (round 23 and the lead's adoptions); FIX-OPS-003 D-6 to D-10, D-14 (the machine, the duty check, the answer classes). Owner standing rule of 2026-11-30 and 2026-12-01: engineering's recommended option adopted and reported.
**Migration:** `identity-operations-manual-action-permissions` (owner `customer-identity`), numbered `0105` on this branch; renumbered to the next free number on `main` before merge (the coordinator dropped reserved blocks on 2026-12-01).

## 11. Facts read in code (`main` at `2fc62d22`)

| Item | Finding |
| --- | --- |
| Machine | `manual-action-machine.ts`: `proposeAction`, `authorizeAction` (the duty check with `signedInRecently`), `startExecution` (answers the one `OwningDomainCall`), `executionAnswerStep`, `record*`; every operation re-checks the kind, record type and case state |
| Kinds | `MANUAL_ACTION_KINDS` empty; `ManualActionKindDeclaration` names domain, operation, record type, duty |
| Schema | `operations.manual_actions` holds kind, target, reason and the steps; no column for further input; `execution_operation_id` unique |
| Owning commands | Fulfillment `takeOverServiceRequest` (operation id, reason, a required expected version; idempotent by its operation record); Service Execution `confirmRejectionPath` and `closeWorkOrderAfterAssignmentEnded` (operation id, optional expected version; the close checks its own reason list); `assignTechnician`, the credential decisions and `overrideEligibilityBlock` need further input |
| Owning routes | the takeover: `dispatch.assign`, a power action; the confirm: `work-order.rejection-path.confirm`; the close: `work-order.ended-assignment.close` |
| Synchronous commands | ADR-0011 S3 allows `EvaluatePolicy` only; the validator's `PORT_COMMAND_ALLOWLIST` is provider-wide |
| After-commit | the pipeline runs `afterCommit` hooks after the response, only for an applied result, never on a replay (FIX-COM-002's provider call uses it) |

## 12. Decision list (Part 2)

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-19 | Scope | The three commands, three kinds with ports, three routes, three keys; the requirement completes with this part, the remaining kinds a later row (G-OPS-002-4) | Holding the row until every OD-W8-17 kind exists (needs a migration and a screen) |
| D-20 | A proposal and the case version (FIX-OPS-001 hand-off; FIX-OPS-003 D-14) | Every proposal serves a case: the route is `POST /cases/{caseId}/manual-actions` with the case's `expected_version`; the command compares it, then saves the case at that version with its state unchanged (the version moves) before inserting the action, in one transaction. A proposal on a moved case is `VERSION_CONFLICT` and writes nothing | A proposal without a case (no anchor for the version; no history read finds it) |
| D-21 | The kinds (OD-W8-17 A) | `DISPATCH_TAKEOVER` (Fulfillment `takeOverServiceRequest`, `SERVICE_REQUEST`), `REJECTION_PATH_CONFIRM` (Service Execution `confirmRejectionPath`, `WORK_ORDER`), `WORK_ORDER_STAFF_CLOSE` (Service Execution `closeWorkOrderAfterAssignmentEnded`, `WORK_ORDER`; the proposal's reason is the close reason, checked by Service Execution); each duty `STANDARD` (one person with a recorded reason). The others wait for a recorded-input column (G-OPS-002-4) | Declaring every listed kind with input passed at execution (the authorizer would not see what runs) |
| D-22 | A kind with no port | `composeOperationsApplication` takes `manualActionPorts` by kind; the usable kinds are the declared kinds with a port; a port for an undeclared kind, or a port that is not a function, is a `TypeError` at composition. A kind without a port is `OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN` at every step | A refusing port (a proposal could be made and never run) |
| D-23 | The claim before the call | `ExecuteManualAction` saves `AUTHORIZED -> EXECUTING` with a fresh `execution_operation_id` and audits it, in the route's transaction, and answers the call; the route makes the call in `afterCommit`, so no port runs before the claim committed and no connection is held while it runs (ADR-0011 P1). The route answers `202` with the action `EXECUTING`. A replay of the same key answers the stored `202` and calls nothing (no `afterReplay`). The ports call each owning application in its own transaction on the request pool, the operation id = `execution_operation_id`. The takeover's expected version is read from Fulfillment's own query just before the call (the proposal fixes the request, not a version of it); a change in between is Fulfillment's `VERSION_CONFLICT`, a refusal | Calling the port in the request transaction (half of a business effect inside another domain's rollback); a stored target version (an expand migration for one kind; the takeover's own state rules already decide) |
| D-24 | The answer (FIX-OPS-003 D-9, D-10; section 17) | The port answers `APPLIED` when the owning command returned, `REFUSED` (outcome = the owning code) when it threw a non-retryable 4xx `AppError` inside its transaction, and rethrows anything else. `completeManualActionExecution` waits at most `MANUAL_ACTION_PORT_TIMEOUT_MS` (10 s, a technical setting, ADR-0011 P3), then records the step `executionAnswerStep` names in a transaction of its own with an audit row; an unresolved answer writes nothing, counts `unresolved` and logs at error level for a person (G-OPS-003-3). Before calling, it reads the action by its operation id in a short transaction of its own and calls only while it is `EXECUTING`, with the kind, target and reason the stored row holds (the review's M1: a late or repeated completion never calls). It never throws. No adapter answers `FAILED`. **Amended 2027-01-01 (G-COM-005-62):** one case does: a lock was not free in time. Each try was rolled back by the database, so the adapter asks again with the same key inside the 10 s, and answers `FAILED` when the last try is rolled back too; the finish is recorded with the longer limit for a lock | Treating a 5xx as `FAILED` (the commit may have happened) |
| D-25 | Keys (ADR-0012 R11, R16, R17) | `ops-manual-action.propose`, `.authorize`, `.execute`; platform keys, no resource type, no R18 mark; `platform_admin` only (G-OPS-002-5) | `ops_agent` now (widens a role without the owner) |
| D-26 | The owning permission (invariant 5) | The execute route also authorises the kind's owning route permission (`MANUAL_ACTION_OWNING_PERMISSIONS`, held in the composition module `routes/index.ts` and passed to the route module so that it reaches only Operations' entry (ADR-0011 T1; the ports are composed in `bootstrap.ts` for the same reason): `dispatch.assign`, `work-order.rejection-path.confirm`, `work-order.ended-assignment.close`) in its `resource` step, before any transaction: first its own key (a caller without it learns nothing of the action), then reads the action's kind (`getManualAction`, its own read transaction), then the owning key. A test holds the map equal to the declared kinds | Trusting the Operations key alone (an agent could run a command its role cannot) |
| D-27 | `signedInRecently` | The authorize route computes it from the session with the platform's recent-authentication rule (15 minutes, clock skew), fail closed; the command passes only an exact `true` | A body field |
| D-28 | Power actions (OD-W8-24 A) | `executeOpsManualAction` is a staff power action (added to `POWER_ACTIONS`); propose and authorize are not (they change nothing outside Operations; the duty check reads the sign-in itself for the duties that need it) | Every manual-action route a power action |

ADR-0011 is amended in this change (the S3 manual-action exception; consumer-scoped allowlist, `scripts/validate-workspace.mjs`), and the specification by a dated note (2026-12-01). The manifest declares the three ports. No event is published (the requirement; G-OPS-004-2).

## 13. Routes (Part 2)

| Method and path | Operation | Key | Versioned | Power |
| --- | --- | --- | --- | --- |
| POST `/cases/{caseId}/manual-actions` | `proposeOpsManualAction` | `ops-manual-action.propose` | the case | no |
| POST `/manual-actions/{actionId}/authorization` | `authorizeOpsManualAction` | `ops-manual-action.authorize` | the action | no |
| POST `/manual-actions/{actionId}/execution` | `executeOpsManualAction` (202) | `ops-manual-action.execute` and the kind's owning key | the action | yes |

## 14. Acceptance criteria mapped to tests (Part 2)

| Criterion | Test |
| --- | --- |
| Every command in scope exists, in the contract with its permission and codes, under `/manage` | `apps/api` `api.contract.test`, `staff-routes.test` (pins, `POWER_ACTIONS`), `routes/operations.test` |
| A manual action can only call its declared port; a kind with no port is refused | `manual-action-commands.integration` ("a kind calls only its own port"; "a kind with no port ... is refused"; composition errors); `invariants.test` (the literal kinds) |
| A port refusal leaves the action `REJECTED`, a timeout `EXECUTING`, the owning record unchanged | `manual-action-commands.integration` (refusal, `FAILED`, timeout, thrown error, malformed answers); `apps/api` `operations-manual-actions.integration` (the real takeover port refusing an unknown request: `REJECTED`, nothing in Fulfillment) |
| The claim before the call; a second execution never calls | `manual-action-commands.integration` (no call until the claim committed; a second execution refused); the API replay test |
| A proposal on a moved case writes nothing (D-20) | `manual-action-commands.integration` |
| Separation of duties with `signedInRecently` | `manual-action-commands.integration` (an override duty: only an exact `true`) |
| Owning permission and power action | `operations-manual-actions.integration` (D-26 403 with nothing written; D-28 stale sign-in) |
| Keys seeded | `authorization-matrix.integration` (the platform_admin list); the customer-identity seed census |
| The ports are Operations-only commands | `scripts/validate-workspace.domains.test.mjs` (the allowlist; another domain declaring one is refused) |

## 15. Open decisions and gaps (Part 2)

G-OPS-002-4 (kinds needing input), G-OPS-002-5 (`ops_agent` and the keys); G-OPS-002-1 closed; G-OPS-003-3 narrowed; G-OPS-004-2 unchanged (register section 14). Owner-only values: none named.

## 16. Review (HIGH, independent reviewer, 2026-12-01)

No blocker. Checked and held: the order of the execute's checks (its own key, the read, the owning key, all before any transaction, after the staff factor, age and power checks); the owning routes are staff routes with no resource scope, so the execute is at least as strict as each; the claim before the call (hooks collected per attempt, reset on a serialization retry, run only for an applied result); each owning command dedupes on the operation id; a 4xx escapes only after its transaction rolled back; logs carry the kind and code only; the ADR amendment is consumer-scoped and enforced.

| Finding | Resolution |
| --- | --- |
| M1: the completion called the port before checking the action was still `EXECUTING`, and trusted the call object | Fixed: the stored claim is read first (D-24); a second completion calls nothing; a forged call object runs the stored target (`manual-action-commands.integration`) |
| M2: a claim that commits but whose call never runs (deadline or process stop) stays `EXECUTING` with no log | Recorded under G-OPS-003-3 (register section 14): found only by reading actions `EXECUTING` longer than the port timeout; no `afterReplay` (it would allow a second call) |
| Minor 1: the real adapters were barely tested | `apps/api` `bootstrap-manual-actions.test` (each command once, in its own transaction, with the operation id and the version read; a non-retryable 4xx is `REFUSED`; a retryable 409, a 503 and a non-`AppError` are rethrown) |
| Minor 2: the takeover's version read was not a declared port | `DispatchTakeoverRequestRead` (`GetServiceRequest`, a query) declared in the manifest |
| Minor 3: a timed-out call may still hold a connection while the recording transaction opens another | Accepted and recorded: bounded by the port timeout and the pool; the recording transaction is one read and at most one write |
| Minor 4: the audit rows did not name the target | `target_id` added to the `proposed` and `execution-started` rows (the requirement's audit line names the target; an opaque id) |
| Nits: `signedInRecently` reads the wall clock; the takeover's version is read at the call | Kept: the platform rule reads the wall clock and STANDARD duties ignore it; D-23 records the second |

## 17. Break-by-hand record (Part 2)

Each rule broken once by a one-edit mutation, the named suite run (local PostgreSQL 16, `fixora_test`), the file restored. **5 of 5 caught.**

| # | Rule broken | Suite that failed |
| --- | --- | --- |
| P1 | The validator's consumer scope removed (any domain may declare the three commands) | `scripts/validate-workspace.domains.test.mjs` (another consumer refused) |
| P2 | The authorize passes `Boolean(signedInRecently)` instead of an exact `true` | `manual-action-commands.integration` (override duty) |
| P3 | The owning map names the confirm key for the staff close | `apps/api` `routes/operations.test` (D-26 map) |
| P4 | The completion's stored-state check reduced to "the action exists" | `manual-action-commands.integration` (a second completion calls nothing) |
| P5 | The adapter's refusal ignores `retryable` | `apps/api` `bootstrap-manual-actions.test` (a retryable 409 rethrown) |

## 18. Validation (Part 2, real numbers)

| Check | Result |
| --- | --- |
| `turbo run lint typecheck test` filtered to `domain-operations`, `api`, `worker`, `api-client`, `domain-customer-identity` | all tasks successful: `domain-operations` 358, `api` 1395, `worker` 102, `api-client` 39, `domain-customer-identity` 217 |
| `pnpm format:check`; `node --test scripts/*.test.mjs`; `architecture-tests` unit and `test:architecture` | pass; 304 passed; 251 passed (the port-graph pin lists the four new edges) and 36 passed (ARCH_ROUTE_SINGLE_APPLICATION: first CI run caught the route and port modules reaching three domains; moved to composition modules) |
| `db:validate`; `contracts:validate`; `events:validate`; `check-planning-docs.mjs`; `validate-workspace.mjs` | OK 105 migrations; OK 309 operations, generated artefacts current; OK 184 event types, unchanged; OK; OK |
| Domain integration `manual-action-commands.integration` | 15 passed |
| `apps/api` integration `operations-manual-actions.integration` | 6 passed |
| Customer & Identity `seeds.integration` | passed (pins updated with `FIXORA_UPDATE_PINS=1`) |
| Not run locally | the repository-wide integration and browser suites (CI is the gate); PostgreSQL 18 |

**Count pins:** API routes and published operations +3; staff routes +3; `POWER_ACTIONS` +1 (`executeOpsManualAction`); permission keys +3 and role-permission links +3 (`platform_admin`); tables unchanged; one migration.

## 19. Completion

FIX-OPS-002 completes with this part (D-19; the remaining kinds are G-OPS-002-4). After merge, the permission migration applies on Development and Staging before the API starts; no variable, event or provider is added. Live use waits for OD-W8-13. Owner actions: none required; G-OPS-002-5 asks whether `ops_agent` holds the keys.
