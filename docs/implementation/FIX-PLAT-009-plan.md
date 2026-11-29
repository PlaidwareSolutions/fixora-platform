# FIX-PLAT-009 - Phase 1 Plan and Implementation Record (staff reads of platform records: audit events and job failures)

**Requirement:** `docs/requirements/wave-8/FIX-PLAT-009.md` (Wave 8, unnumbered row before sequence 18; approved with W8-C4, founder round 23). Review tier **HIGH** (staff authority, audit data, privacy, a permission migration, two read ports in platform packages every domain writes to).
**Branch / worktree:** `req/FIX-PLAT-009-staff-platform-reads`, `/Users/nawaz/projects/fixora-wt-plat009`, from `origin/main` at `597191de`. Not pushed; no pull request (the lead pushes).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, adopted and built at once. No founder, legal or commercial value is set: no retention period, no reveal rule, no new role.
**Authority:** OD-W8-08 option A (founder round 23: "Audit history is readable by administrators only, and every read is itself logged"); OD-W8-06 option A (founder round 23: identifiers, status and case facts by default; "addresses, contact details and photos only on an explicit reveal that is logged"); OD-W8-03 option B (`ops_agent` at platform scope, holding no audit read); OD-W5-02 option B and its note of 2026-11-25 (a staff read of `platform.job_failures`); outline G-3, H-4, W8-C4; Architecture Constitution sections 20 and 21; Operations Domain Specification section 15 ("Audit payloads summarize change without copying unnecessary sensitive content"); Data Architecture Specification section 14; ADR-0011 T1, S5, P1; ADR-0012 R11, R12, R16, R17; ADR-0014 decision 3 and its amendment of 2026-11-07 (the staff session rules); precedents: OD-SVC-003-02 (the audited staff list, `listEndedAssignmentWorkOrders`, keyset page, permission migration), FIX-RISK-007 D-9 (an audited staff read), FIX-EVT-003 (`platform.job_failures`, `readOpenJobFailures`), FIX-SEC-003 (the audit writer), FIX-ID-001 D14 (the test-only audit reader).

## 1. Understanding

`platform.audit_events` holds every privileged change of every domain and has no read in production code (the package is write-only by its own README). `platform.job_failures` holds the persistent failures of the outbox dispatcher, the event redispatch, the consumer router, the AI worker's processors and the retention expiry job, and no route shows it. FIX-OPSW-012 and FIX-MGMT-013 need the audit read; OD-W5-02 option B needs the read of exhausted jobs and deliveries. This requirement adds the two server reads and nothing else: no screen, no write, no event.

### 1.1 Facts from the code (base `597191de`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `platform.audit_events` has the twelve columns of Data Architecture section 14; only a primary key; UPDATE, DELETE and TRUNCATE are rejected by triggers | migration `0002_audit-events.sql` | A read needs indexes for its filters and order (section 2, D-9); no read can mutate a row even by mistake |
| F2 | `recordAuditEvent` checks `actor_type` against ADR-0012 and requires a uuid actor id; `action` is lowercase dotted tokens; `resource.type` a lowercase token, `resource.id` any non-blank text up to 256 characters without control characters; `reason` free text up to 1000 characters; `before`/`after` JSON summaries up to 16 KiB, "minimising the content is the caller's duty" | `platform/audit/src/record.ts` | `reason`, `before_summary` and `after_summary` are free text or caller-shaped JSON and may hold personal detail; `resource_id` is not checked for shape |
| F3 | The only audit reader is test-only (`@fixora/platform-audit/testing`, `readAuditEvents`, every column) and the shared lint preset refuses a `/testing` import outside test files | `platform/audit/src/testing.ts` | The staff read is a new root export with its own column list; the test reader is untouched |
| F4 | `platform.job_failures`: `id`, `job_type`, `job_id`, `entity_type`, `entity_id`, `last_error_code`, `attempt_count`, `first_failed_at`, `last_failed_at`, `correlation_id`, `status` (`open`/`resolved`), `ops_case_id`, `resolved_at`; "a stable error code, never a message with values"; one index on `last_failed_at` for open rows, one on `resolved_at` | migrations `0005`, `0011`; `platform/outbox/src/failures.ts` | The table holds no payload and no message; the read returns identifiers, codes, counts and times |
| F5 | Writers of `job_failures`: outbox dispatch (`job_id` the event id, entity the aggregate), the redispatch and consumer router (event id, aggregate), the AI worker (event id or queue job id, `DiagnosticCase`/`MediaAsset` entity), the retention expiry job (`job_id` a registry entry id such as `resolved-job-failure`, no entity) | `apps/worker/src/consumers.ts`, `redispatch.ts`, `apps/ai-worker/src/event-job.ts`, `analysis/processor.ts`, `media/processor.ts`, `platform/retention/src/expiry-job.ts`, `platform/outbox/src/dispatcher.ts` | `entity_type` is PascalCase or absent; `job_id` and `entity_id` are mostly uuids but not always (D-5) |
| F6 | Inbound request and correlation identifiers are uuids (others are replaced at the HTTP boundary); a worker's correlation is generated | `apps/api/src/http/identifiers.ts` | `request_id` and `correlation_id` of API rows are uuids |
| F7 | GET routes get no request transaction; an audited staff read opens its own transaction and writes its audit row there (`listWorkOrdersWithEndedAssignment`, FIX-RISK-007 D-9); a staff route is under `/api/v1/manage` and declares `staffAccess` (two factor kinds, the 8-hour staff session); an unknown keyset cursor yields an empty page | `apps/api/src/routes/service-execution.ts`, `apps/api/src/http/staff-access.ts`, OD-SVC-003-02 plan D-8, D-9 | The same shape here |
| F8 | A staff permission is a Customer & Identity migration (R11): an `identity.permissions` row bound to no resource type, linked to `platform_admin` only, `ON CONFLICT DO NOTHING` | `0077_identity-ended-assignment-close-permission.sql` | Migration `0084` (owner `customer-identity`) |
| F9 | `ops_agent` is not seeded on `main` (FIX-ID-009, a sibling lane, seeds it with the ADR-0012 amendment) | `platform/database/migrations/` | The refusal of `ops_agent` is proved by a test that creates the role in the test database when it is absent (D-7); the seed test proves no role but `platform_admin` holds either key, whatever roles exist |
| F10 | Migrations run inside a transaction; `CONCURRENTLY` is refused by the scanner | `platform/database/src/migrations/sql-scan.ts` | The indexes of `0083` are built with plain `CREATE INDEX` (D-9) |
| F11 | `db:validate` requires contiguous versions | `platform/database/src/migrations/validate.ts` | `0083`/`0084` leave a gap on this branch; local runs rename them to the next free numbers, never committed |

### 1.2 What a returned row may show (the privacy decision)

The requirement says "identifiers, actions and times by default; no personal detail beyond what the row already summarizes" (OD-W8-06 A) and "No secret or token appears in a returned row". OD-W8-08's option A text adds "reasons shown", while OD-W8-06 A, decided in the same round, puts personal detail behind an explicit, logged reveal, and FIX-RISK-012 D-13 marks reasons RESTRICTED. A free-text reason or a caller-shaped summary can hold an address, a phone number, a name or a pasted token, and no decision says which rows' reasons are safe or how a reveal of them works. So this requirement returns only fields whose shape proves they carry no free text, and withholds the rest (fail closed); the reveal is registered (OD-PLAT-009-01), not invented.

| Field | Audit read | Job failure read | Rule |
| --- | --- | --- | --- |
| Row id | `audit_id` | `job_failure_id` | uuid (database-generated) |
| Actor | `actor_type`, `actor_id` | - | `actor_type` one of `user`, `system`, `anonymous`; `actor_id` only when a uuid |
| Action / kind | `action` | `job_type`, `last_error_code` | only when the writer's own grammar holds (lowercase dotted tokens; the job-field token; a stable error code) |
| Subject | `resource_type`, `resource_id` | `entity_type`, `entity_id` | type: a code token; id: only when a uuid |
| Correlation | `request_id`, `correlation_id` | `correlation_id` | only when a uuid |
| Times | `occurred_at` | `first_failed_at`, `last_failed_at`, `resolved_at` | ISO 8601 UTC |
| State | - | `status`, `attempt_count`, `ops_case_id` | closed values; integer; uuid |
| Free text and summaries | **never selected**: `reason`, `before_summary`, `after_summary`; the row states only `reason_recorded`, `before_recorded`, `after_recorded` (booleans) | - (the table has none) | withheld until OD-PLAT-009-01 |
| Job id | - | `job_id` | only when a uuid |
| `withheld` | the names of the fields above returned as null because their stored value failed its rule | same | so a screen can say "not shown" rather than "none" |

The free-text columns are not in the SELECT list at all, so they never leave the database through this read (tested by the statement text and by a row whose reason and summaries hold an e-mail address, a phone number, a street address and a token-shaped string: none appears anywhere in the response body or in the read's own audit row).

## 2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| D-1 | **Read ports** | `@fixora/platform-audit` gains `listAuditEventPage(tx, query)` (new `read.ts`); `@fixora/platform-outbox` gains `listJobFailurePage(tx, query)` (`failures.ts`). Each takes the caller's `Transaction`, runs one SELECT with bind parameters only, reads `limit + 1` rows, applies the field rules of section 1.2 and returns frozen rows with `nextAfter`. The SELECT lists only the permitted columns plus `reason IS NOT NULL` style flags. Neither package authorises, audits or opens a transaction | A generic "select all columns, filter in the API" (free text would be read into the process); a read in `apps/api` naming `platform` tables directly (the owning package keeps its SQL) |
| D-2 | **Filters (audit)** | `resource_type` with `resource_id` (both or neither; the id a uuid), `actor_id` (uuid), `action` (exact, the writer's grammar), `occurred_from` (inclusive) and `occurred_before` (exclusive), ISO 8601 date-times with an offset, `from < before`; `after` (a uuid cursor). Every filter is exact; no text search | A free-text search over reasons (needs OD-PLAT-009-01 and OD-W8-19); prefix search on actions |
| D-3 | **Filters (job failures)** | `status` (`open` or `resolved`), `job_type` (the writer's job-field token), `entity_type` with `entity_id` (both or neither; the id a uuid), `failed_from`/`failed_before` on `last_failed_at`, `after` | Filtering by error code (not asked; can be added without a decision) |
| D-4 | **Order and paging** | Newest first: audit `(occurred_at DESC, audit_id DESC)`, job failures `(last_failed_at DESC, id DESC)`; one keyset page of 50 (`PLATFORM_READ_PAGE_LIMIT`, an implementation bound, the OD-SVC-003-02 `LIST_LIMIT`) read with 51; `after` is the last row's id, compared through a sub-select of that row's sort key; an id that names no row yields an empty page (F7). A row whose transaction began earlier but committed later may sort behind a cursor already passed, and a failure that fails again moves to the top: each poll starts from the first page (stated in the contract) | Offset paging (unbounded scans); a client-chosen page size (no need; can be added) |
| D-5 | **Identifier shape** | Only uuids are returned in identifier fields; any other stored value is returned as null and named in `withheld`. This withholds today the retention expiry job's registry-entry `job_id`, queue-assigned numeric job ids and the one non-uuid resource id (`risk_queue`/`risk-findings`): engineering gap **G-PLAT-009-1** (a list of code-shaped identifiers that may be shown) | Returning any identifier-looking text (a resource id is not shape-checked by the writer, F2, so it could be an e-mail address or a name) |
| D-6 | **Audit of each read (OD-W8-08 A)** | Every successful read writes one audit row in the read's own transaction, after the SELECT: actor the staff user (`user`, internal id), action `audit-event.list` or `job-failure.list`, no resource, `after` `{ filters, returned, more }` where `filters` holds only the validated filter values (uuids, codes, instants; no free text) and `returned` the row count. The page is returned only after that transaction commits: an audit insert that fails rolls the read back and the caller gets the database error, never the rows | Auditing after the response (a read could escape its record); auditing only the audit read (the requirement asks for both; the job-failure rows name subjects too) |
| D-7 | **Authorization** | Two permissions bound to no resource type: `audit-event.read` and `job-failure.read`, held by `platform_admin` only (OD-W8-08 A; `ops_agent` holds neither, OD-W8-03 B), declared in `apps/api` (`definePermission`, owner `FIX-PLAT-009`) and seeded by migration `0084` (owner `customer-identity`). Both routes declare `staffAccess` (two factor kinds, staff session age); neither is a power action (OD-HO-001-04 item 6 lists none; this does not extend the list). The pipeline authorises before the handler, so a refused principal reads nothing and writes no audit row | One key for both (the requirement names two reads; OD-W5-02 option B may later give `job-failure.read` to `ops_agent` without opening the audit history, which needs the founder); `ops_agent` holding the job-failure read now (not decided) |
| D-8 | **Routes** | `GET /api/v1/manage/audit` (`listAuditEvents`; the path API & Contract Specification section 18 already lists) and `GET /api/v1/manage/job-failures` (`listJobFailures`; new, recorded by a dated amendment of that section) in a new route module `apps/api/src/routes/platform-records.ts`, composed in `apps/api/src/composition/platform-records.ts` over the request pool (`database`, not the decision pool: no cross-domain call is made, ADR-0011 P1). Errors: `PLATFORM_RECORD_QUERY_INVALID` (400, VALIDATION, `details.fields` the malformed query parameters; an unknown query parameter is refused too) plus the pipeline's codes. No POST, PATCH, PUT or DELETE exists on either path (each answers 400 `API_METHOD_NOT_ALLOWED`, allowed `GET`) | A new plural path `/manage/audit-events` (the specification already names `/manage/audit`, and FIX-MGMT-013's screen is `/manage/audit`) |
| D-9 | **Indexes (migration `0083`, owner `platform`)** | `audit_events (occurred_at DESC, audit_id DESC)`, `audit_events (actor_id, occurred_at DESC, audit_id DESC)`, `audit_events (resource_type, resource_id, occurred_at DESC, audit_id DESC)`, `job_failures (last_failed_at DESC, id DESC)`. A plain `CREATE INDEX` takes a SHARE lock and holds new audit inserts for the build's duration, once, at deploy; the tables are small today (Staging: thousands of rows). The read itself takes only ACCESS SHARE (an ordinary SELECT) and never blocks the writer or the outbox; each statement is one index range scan bounded by 51 rows under the request deadline | No index (every filtered read a sequential scan of a table that grows forever until FD-14 retention); an action index (an action filter is served by the time index; add when measured) |
| D-10 | **ADR-0017 (erasure)** | The read returns no personal data of an erased person: only opaque uuids, codes and instants, which erasure keeps by design (ADR-0017 tombstones remove personal data in the owning domain; audit rows are append-only). Free text that might name a person is never selected (D-1) | - |
| D-11 | **Package descriptions** | `platform/audit` stops being "write-only": its README and `package.json` description say "append-only writes, and one staff read of identifiers"; the test reader is unchanged | - |

## 3. Test matrix (planned)

| Criterion | Test | Where |
| --- | --- | --- |
| AC-1: a `platform_admin` reads audit events and job failures, paged and filtered; each read writes an audit row | over the real pipeline, PostgreSQL and the real Customer & Identity `Authorizer`: 200 for both routes; each filter; ordering; paging across the bound with `next_after`; an unknown cursor an empty page; exactly one new audit row per read with actor, action and the validated filters; a read whose audit insert fails returns no rows and leaves no audit row | `apps/api/src/platform-records.integration.test.ts` (new) |
| AC-2: any other principal, including `ops_agent`, is refused | anonymous 401; a registered user with no role, a homeowner, a technician (organization role) and an `ops_agent` (platform-scope staff role created in the test database when FIX-ID-009 has not seeded it) each 403 `AUTH_FORBIDDEN` on both routes; a `platform_admin` signed in with one factor `AUTH_MULTI_FACTOR_REQUIRED`; none writes an audit row | same file |
| AC-3: no route writes, edits or deletes an audit row or a job failure | POST/PUT/PATCH/DELETE on both paths answer `API_METHOD_NOT_ALLOWED` (allowed `GET` only); `job_failures` unchanged and `audit_events` grown by exactly the read rows across the suite | same file; `routes/platform-records.test.ts` |
| Privacy: no secret, token, payment detail, address, contact detail or free text leaves | a seeded audit row whose reason and summaries hold an e-mail address, a phone number, a street address, a card-like number and a bearer-token-like string, and whose resource id is an e-mail address: none of those strings appears in the response body or in the read's audit row; `reason_recorded` etc. true; `resource_id` null and named in `withheld` | `platform-records.integration.test.ts`; `platform/audit/src/read.test.ts` (the statement selects no free-text column) |
| Field rules | every rule of section 1.2 over stubbed rows: non-uuid identifiers withheld, off-grammar codes withheld, flags, times | `platform/audit/src/read.test.ts`, `platform/outbox/src/failures-read.test.ts` |
| Ports over PostgreSQL | filters, order, keyset, bound, unknown cursor, the SELECT never mutates; append-only still holds | `platform/audit/src/read.integration.test.ts`, `platform/outbox/src/failures-read.integration.test.ts` |
| Query validation | each malformed parameter refused `PLATFORM_RECORD_QUERY_INVALID` with its field and nothing read or written | `routes/platform-records.test.ts` |
| Seed | the two keys exist bound to no resource type; only `platform_admin` holds them; counts | `domains/customer-identity/.../seeds.integration.test.ts`, `apps/api/src/authorization-matrix.integration.test.ts` |
| Contract | two operations, their error codes and statuses | `apps/api/src/api.contract.test.ts`, `contracts:validate` |
| Staff rules | both routes declare the staff rules, neither is a power action | `apps/api/src/staff-routes.test.ts` (pins) |

Break-by-hand (each committed first, restored after): (B1) select `reason` into the audit read; (B2) drop the read's audit insert; (B3) link `audit-event.read` to a role other than `platform_admin` in the migration; (B4) return non-uuid identifiers unchanged; (B5) drop `staffAccess` from one route.

## 4. Open decisions and gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`)

- **OD-PLAT-009-01 (founder; privacy):** whether and how a `platform_admin` may see an audit row's free-text reason and before/after summaries: OD-W8-08's option text says "reasons shown" while OD-W8-06 A puts personal detail behind an explicit logged reveal and reasons are RESTRICTED in places. Placeholder: never returned; the row states only whether each was recorded.
- **G-PLAT-009-1 (engineering):** identifiers that are codes, not uuids (the retention expiry job's registry entry ids, queue-assigned job ids, `risk-findings`) are withheld. A closed list of code-shaped identifiers that may be shown would restore them; no privacy decision is needed for registry codes, but the list must be written and tested.
- **Hand-off to FIX-ID-009:** when `ops_agent` is seeded, the AC-2 test stops creating the role and uses the seeded one; the seed test already proves it holds neither key.
- **Hand-off to FIX-OPSW-011 / OD-W5-02 option B:** if the owner wants `ops_agent` to see job failures, it is one link row in a migration (the keys are separate, D-7), after a decision.

## 5. Out of scope

The screens (FIX-OPSW-012, FIX-MGMT-013). A retention period for audit rows (FD-14, counsel and the owner). Resolving or retrying a job failure from a route. Any event, consumer, job or table. Any reveal of free text.

## 6. Implementation record

Built on `req/FIX-PLAT-009-staff-platform-reads` from `597191de`, not pushed. Every decision of section 2 was built as written, with one correction recorded below.

### What changed

- **`platform/audit`**: `read.ts` (new): `listAuditEventPage`, `AUDIT_READ_COLUMNS`, `PLATFORM_READ_PAGE_LIMIT`; root exports, README and package description (append-only, one staff read).
- **`platform/outbox`**: `failures-read.ts` (new): `listJobFailurePage`, `JOB_FAILURE_PAGE_LIMIT`; root exports and README.
- **`apps/api`**: `composition/platform-records.ts` (new: read plus the read's audit row in one transaction); `routes/platform-records.ts` (new: the two routes, the two permissions, `PLATFORM_RECORD_QUERY_INVALID`); `ApiDomains.platformRecords` composed in `bootstrap.ts`, `test-support/domains.ts`, `identity-api.ts` and `e2e-server.ts`; `@fixora/platform-audit` moved from dev to runtime dependencies (lockfile updated offline).
- **Migrations**: `0083_platform-record-read-indexes.sql` (owner `platform`), `0084_identity-platform-record-read-permissions.sql` (owner `customer-identity`).
- **Contract**: two operations and two schemas in `contracts/api/openapi.yaml`; generated artefacts and `@fixora/api-client` types regenerated.
- **Docs**: register entries OD-PLAT-009-01 and G-PLAT-009-1 (`docs/execution/wave-8/founder-decisions-needed.md`, section 5); dated amendments of the Data Architecture Specification (section 14) and the API & Contract Specification (section 18); the requirement's status IN PROGRESS.
- No event, consumer, job, table or client change.

### Correction against D-8

A wrong method on either path answers 400 `API_METHOD_NOT_ALLOWED` with `details.allowed` `["GET"]`, as the API defines that code (`apps/api/src/http/errors.ts`), not 405; the test asserts the code.

### Pinned inventories moved

| Pin | Where | Old | New |
| --- | --- | ---: | ---: |
| API routes | `apps/api/src/bootstrap.integration.test.ts` | 266 | 268 |
| Published operations | `apps/api/src/api.contract.test.ts` | 263 | 265 |
| Staff routes under `/manage` | `apps/api/src/staff-routes.test.ts` | 96 | 98 |
| Permission keys | `domains/customer-identity/.../seeds.integration.test.ts` | 160 | 162 |
| `platform_admin` links | same | 97 | 99 |
| Platform-role matrix | `apps/api/src/authorization-matrix.integration.test.ts` | + `audit-event.read`, `job-failure.read` for `platform_admin` | |

The founder power-action list (`POWER_ACTIONS`) is unchanged: neither route is a power action.

### Break-by-hand (each committed first, restored after)

| # | Mutation | Failed as expected |
| --- | --- | --- |
| B1 | `reason` added to `AUDIT_READ_COLUMNS` | `read.test.ts` "never selects reason or a summary as a value" |
| B2 | the audit read's `recordAuditEvent` removed | `platform-records.integration.test.ts`: both AC-1 audit tests and D-6 |
| B3 | `0084` also links both keys to `homeowner` | `authorization-matrix.integration.test.ts` AC-12 and `platform-records.integration.test.ts` AC-2 |
| B4 | a non-uuid `resource_id` returned unchanged | `read.test.ts` "an identifier that is not a uuid is withheld and named" |
| B5 | `staffAccess` removed from `listAuditEvents` | `staff-routes.test.ts`: the staff-rule declaration and the `listAuditEvents` session refusals |

### Review round (draft PR #497, no BLOCKER or MAJOR)

1. An inherited query name (`constructor`, `toString`, `__proto__`) was looked up on the rules object and answered 500: the query reader now accepts only the rules' own keys (`Object.hasOwn`) into a null-prototype object; such a name is an unknown parameter (`PLATFORM_RECORD_QUERY_INVALID`, field `query`), nothing read or written.
2. An impossible instant (`2026-02-30T00:00:00Z`, `T24:00:00Z`, an offset beyond `23:59`) rolled over silently: `isRealInstant` round-trips the fields through UTC and refuses any that changes.
3. Migration `0083` begins with `SET LOCAL lock_timeout = '5s'` (a form the scanner already recognises; the runner opens one transaction per file, so it bounds only this file): a deploy that cannot take the index lock fails instead of stalling audited requests.
4. A uuid filter accepts any case, as the presenters do, and is lower-cased before binding.

### Known limits

- `occurred_at` is the writer's transaction start, so a long-running writer transaction that commits after a reader has passed its time lands behind the cursor; each poll starts from the first page (D-4).
- An action-only filter and the job-failure filters other than time use the newest-first index and filter as they scan (no index leads with `action`, `status`, `job_type` or the entity); bounded by the page and fine at pilot volume. Add an index when measured.

### Migration numbering

`0083` and `0084` are the lane's reserved numbers; `main` ends at `0081`, so `db:validate` and four `platform-database` unit tests report `MIGRATION_VERSION_GAP` on the committed branch. Local runs renamed the two files to `0082`/`0083` (never committed); with that rename `db:validate` and every touched suite pass. The lead resolves the numbering at merge.

At merge (2026-11-29) the two migrations were renumbered to `0083` and `0084` to follow `main` (which ended at `0082`); statements above about a reserved-number gap describe the branch before that.
