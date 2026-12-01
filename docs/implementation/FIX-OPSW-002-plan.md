# FIX-OPSW-002 - Phase 1 Plan and Implementation Record (Queue dashboard)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-002.md` (Wave 8, sequence 13 of 30, P0; owner platform; client Operations; dependencies FIX-OPSW-001, FIX-OPS-002, FIX-OPS-004 Part A, FIX-OPS-005). Review tier **HIGH** (staff authority, protected data). `/security-review` before ready.
**Branch:** `claude/project-thread-fid5kg`, from `main` after #571.
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set. There is no SLA target, no "at risk" mark and no age band (OD-W8-05 B: age only).
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs; no staff member uses real data before FIX-SEC-005 and its live proof); OD-W8-15 A (one queue per case kind; the AI review queue is a tile); OD-W8-05 B (age only); OD-W8-26 A (section 15 event names, identifiers and categories only; axe plus a recorded keyboard pass); OD-W8-03 B with founder round 34 (`ops_agent` holds the case and queue keys); FIX-OPSW-001 D7 (read again on visibility, online and session change; no timer).

## 1. Split

- **Part 1, server (Operations, additive, no migration).** Two read extensions the screens need, in this lane's own domain:
  - `listOpsQueueCases` accepts `state`, `assignee` and `order`, filtered and sorted by the server;
  - `listOpsQueues` answers `my_case_count` per queue for the caller.

  No new route, permission, table, index or event is added. The current-assignment index of 0095 already serves the filter.
- **Part 2, client (`apps/operations`).** `/ops` becomes queue-first, and `/ops/queues/:id` is added, with a "Take" action (`assignOpsCase` to oneself).

Both land in one pull request (one requirement, one completion), Part 1 first in the commit order.

## 2. Facts verified in the code (base `d3fe6e33`)

- F1: `listOpsQueueCases` returns a queue's cases that are not CLOSED, oldest `opened_at` first, with `has_more`; it accepts only `limit` (1 to 100, default 50). There is no cursor.
- F2: `listOpsQueues` returns per queue `open_case_count` and `oldest_opened_at` (not CLOSED). Every queue is listed, one per case kind.
- F3: `OpsCaseSummary` carries no assignee. A case holds at most one current assignment (`ops_assignments`, `ended_at IS NULL`, unique index `ops_assignments_current_key`; index `ops_assignments_assignee_current_idx` on the assignee).
- F4: `assignOpsCase` with the caller's own id is a take. OPEN moves to ASSIGNED, and another open state is a reassignment. Assigning the current assignee again is refused 409 `OPERATIONS_ASSIGNMENT_UNCHANGED` (it carries `expected_version`). Permission `ops-case.assign`.
- F5: the shell exposes `userId` and the server's permission list (`useShell`); `/api/v1/me` is the source.
- F6: `/ops/cases/:id` (FIX-OPSW-010) does not exist yet.
- F7: the AI review queue read is `listHumanReviewQueue` (FIX-OPSW-005, `diagnostic.review.read`).

## 3. Decisions

- **D-1 (server filters).** `listOpsQueueCases` takes three optional query parameters:
  - `state`: one of the seven states other than CLOSED (CLOSED is refused 400);
  - `assignee`: `me` (the caller's current assignment) or `unassigned` (no current assignment);
  - `order`: `oldest` (default, `opened_at, id`) or `newest` (`opened_at DESC, id DESC`).

  Any other value is refused 400 `OPERATIONS_REQUEST_INVALID` naming the field. "me" resolves on the server from the authenticated actor and never from a client-sent id, so a person cannot list another person's cases.
- **D-2 (my cases).** `listOpsQueues` adds `my_case_count`: the caller's cases that are not CLOSED and hold the caller's current assignment, per queue. The home shows "My cases" as the queues where that count is above 0. Each links to `/ops/queues/:id?assignee=me`. No new route.
- **D-3 (home).** `/ops` shows the following, each only when the person's permission list holds the read's key (presentation only, ADR-0012 R19):
  - the queue table (queue name from a closed label map, open count, the oldest case's opened time and age in whole hours or days; no colour, no target);
  - "My cases";
  - the AI review tile: one link with the count the server returned, at most what the read returns, and "50 or more" when the read hits its bound;
  - the existing links.

  The counts are the server's own on every load and refetch; nothing is summed or cached on the client.
- **D-4 (queue page).** `/ops/queues/:id`: the server's page for the filters in the URL (`state`, `assignee`, `order`), which are mirrored to the query string so a reload or a shared link reads the same. Only the server's values are offered. There is no client-side filter or sort. The page states "showing the first N" when `has_more` is true; there is no paging (G-OPSW-002-1).
- **D-5 (take).** A "Take" button per row, shown only when the list holds `ops-case.assign` and the case is not RESOLVED. It names what will change ("assign case X to you") and asks for confirmation. It sends `assignOpsCase` with `assignee_user_id` set to the shell's `userId` and the row's `version`, with one `Idempotency-Key` per submission (the drafts store) and a correlation id. On success the page reads again. A refusal has its own text: version conflict reads again; already yours; case not found reads again; forbidden; the session refusals use the shell's states. Assigning to another person is FIX-OPSW-010 (it needs the staff picker of G-OPS-002-3 A).
- **D-6 (online-required).** Offline or a stale read switches every Take off until a read answers again (amendment A-43), as the dispatch screens do. Reads run on open, on visibility, when back online and on Refresh. There is no timer (OD-W8-20).
- **D-7 (case reference).** A row shows the case's short reference, kind, subject type, state, opened time and age, and the last change. It links nowhere until FIX-OPSW-010 adds `/ops/cases/:id` (hand-off H-1). The subject id is shown as a short reference only.
- **D-8 (gates).** The home's queue sections need `ops-queue.read`, and the queue page mounts only for it (`QueuesOnly`). The entry permission set is unchanged (both seeded staff roles already pass the gate).
- **D-9 (analytics, OD-W8-26 A).** `queue_opened` and `case_take_submitted` and `case_take_refused` carry identifiers and categories only, never a subject id (as built: section 9.2).

## 4. Acceptance criteria to tests

| Criterion | Test |
| --- | --- |
| Shows only what the server returns for the signed-in staff member | home and queue component tests render exactly the stubbed answers; the server tests for `assignee=me` prove the filter reads the authenticated actor (a second agent's case is not listed) |
| Counts reconcile with the server on every load and refetch | component test: a refetch replaces every count with the new answer; API integration: `open_case_count` and `my_case_count` equal the rows in the database after takes |
| No threshold or target the founder has not named | a source scan in the component tests: no colour class, "overdue", "at risk", "SLA" or "target" in the new components |
| Filter and sort server-side | domain and API integration tests for each `state`, `assignee` and `order` value, and the 400 refusals |
| Take | component test (confirmation, body, idempotency key reuse on retry, refusal texts, off while offline); API integration (take by an agent, `my_case_count` moves) |

## 5. Open decisions and gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`, section 17)

- **G-OPSW-002-1 (lead).** A queue page shows at most 100 cases, with no cursor. Placeholder: "showing the first N" and a filter to narrow. Recommendation: a keyset cursor when a queue first exceeds 100 open cases.
- OD-W8-05 stays open (no target), and OD-W8-15 A is applied.

## 6. Count pins

The OpenAPI operation count and the Operations route inventory are unchanged (14 routes). The response schemas `OpsQueueListResponse` and `OpsQueueCasePageResponse` gain fields, and the query parameters are added to one route.

## 7. Hand-break plan

Each break is made from a committed state and restored with `git checkout`:
1. `assignee=me` reads a client-sent id instead of the actor;
2. the `state` filter ignores its value;
3. `order=newest` keeps oldest first;
4. CLOSED accepted as a filter;
5. `my_case_count` counts ended assignments;
6. Take shown without `ops-case.assign`;
7. Take sends without confirmation;
8. Take stays on while offline;
9. a refetch keeps an old count;
10. the queue page sorts on the client.

## 8. Hand-offs

- H-1 to FIX-OPSW-010: each row links to `/ops/cases/:id` once it exists, and assigning to another person lands there.
- H-2 to FIX-OPSW-013: any SLA mark waits for OD-W8-05.
- H-3 to FIX-OPSW-014: realtime refresh.

## 9. Implementation record

Delivered in one pull request, Part 1 first in the commit order.

### 9.1 What was built

- **Part 1, server (Operations).**
  - `listOpsQueueCases` takes `state`, `assignee` and `order` as query parameters, each checked by the query (`QUEUE_CASE_STATE_FILTERS`, `QUEUE_CASE_ASSIGNEE_FILTERS`, `QUEUE_CASE_ORDERS`) and refused 400 `OPERATIONS_REQUEST_INVALID` naming the field. A parameter named twice or any other name is refused by the route as before.
  - `assignee=me` is the authenticated actor: the route passes `actingUser(request)` and the query turns `me` into that user's id. No request field can name another person.
  - The repository filters in SQL (`EXISTS` / `NOT EXISTS` on the current assignment, `ended_at IS NULL`), orders `opened_at, id` or both descending, and asserts its inputs.
  - `listOpsQueues` answers `my_case_count` per queue: `count(*) FILTER (WHERE EXISTS current assignment to the caller)` in the same statement as the open count, so the two always come from one snapshot.
  - The application contract's two queries now take the viewer (`listOpsQueues(viewer)`, `listOpsQueueCases(viewer, queueId, options)`).
  - OpenAPI: three enum query parameters and `my_case_count` (required); the client is regenerated. No migration, route, permission or event is added.
- **Part 2, client (`apps/operations`).**
  - The home (`OperationsHome`) shows, for `ops-queue.read`, "My cases" (queues with `my_case_count > 0`, each linking to `?assignee=me`) and the queue table (label, open count, oldest opened time, age in whole hours under two days, then whole days). For `diagnostic.review.read` the AI review link carries the count the review read returned, and says "100 or more" at the read's per-status bound (F7 corrected below).
  - `/ops/queues/:id` (`QueuesOnly`, `ops-queue.read`) shows the server's page for the URL's filters, a "Showing the first N" line when `has_more`, and Take per row.
  - The filters are links rather than form controls: the source scan forbids `router.replace` and `location` writes, and a link is client navigation that keeps the query string as the single source. Every href goes through the same allowlist (`filtersFrom`), so a value the server does not accept never reaches the URL or the request.
  - Take: shown only when the list holds `ops-case.assign`, the shell names the user, and the case is not RESOLVED or CLOSED (`takeContextFor`, `takeable`). `ConfirmButton` states "Assign case X to you. If another person holds it, it moves to you." and confirms; the body is `{ assignee_user_id: <shell userId>, expected_version: <row version> }` with one `Idempotency-Key` per submission (`submitCommand`, scope `queue-<id>:take:<case>`). Success reads the page again. Refusals have their own text (`lib/queues/refusals.ts`); `refetch` refusals read again.
  - Offline or a stale read switch Take off (`staleLists`), and coming back online reads again (D-6).
  - The dispatch screens' repeatable read (`useRead`, `useRefreshTriggers`) moved unchanged to `lib/use-read.ts`, generic over the refusal type with the error report name passed in (dispatch keeps `dispatch_load_failed`). The dispatch call helpers are exported as `readCall` and `submitCommand` with a refusal mapper; dispatch passes its own. The home's review count uses the AI review screens' own `readQueue`.
  - The server-side forwarder (`FORWARDED_OPERATION_IDS`) gains `listOpsQueues`, `listOpsQueueCases` and `assignOpsCase`.

### 9.2 Corrections to the plan

- F4: the refusal for assigning the current assignee again is `OPERATIONS_CASE_ALREADY_ASSIGNED` (409), not `OPERATIONS_ASSIGNMENT_UNCHANGED`. The same code answers the rare race on the current-assignment unique index, so its text does not claim the case is yours ("Usually it is already yours; if someone took it at the same moment, it is theirs.").
- F7: `listHumanReviewQueue` lists up to 100 reviews per status (REQUESTED and IN_PROGRESS), not 50. The tile says "100 or more open" from 100.
- D-4: filters are links (above), not selects.
- D-6: Take is also off while a read is in flight, and a filter change mounts a new page (no rows of the previous filter remain), after the review (M-2).
- Hand break 1: carried out as "`me` matches any current assignment" (a server-side break). A client-sent id cannot reach the query at all: the route refuses `assignee=<uuid>` and `assignee_user_id=` with 400, proved by the API integration test.
- D-9: the take's reports use the shared action runner: `case_take_submitted` with state `take:ok`, and `case_take_refused` with state `take:refused` or `take:failed` and the correlation id. `queue_opened` carries the route only (the queue key is not known until the read answers). `queue_load_failed` (route `/ops/queues`), and on the home `queue_list_load_failed` and `review_count_load_failed` (route `/ops`), report a failed read with the refusal id. No subject or case id is reported.

### 9.3 Tests

- Domain integration (`case-commands.integration.test.ts`): each filter value; `me` for two different viewers; a case taken by the agent and then by another person is not the agent's (ended assignment); `newest` is the exact reverse of `oldest`; `my_case_count` per viewer and never above the open count; the 400 refusals for CLOSED, a lower-case state, a user id as assignee, `ME` and an unknown order, each naming its field.
- API integration (`operations-routes.integration.test.ts`): `assignee=me` returns the caller's cases only, for an ops_agent and a platform_admin; `my_case_count` equals a direct count in the database; the five refusals including `assignee_user_id=` as a query parameter and a repeated `assignee`.
- App unit (`lib/queues/*.test.ts`, `components/queues/queues.test.tsx`): the URL allowlist and round trip; age and labels; the request each call sends (query, body, key, bearer); key reuse on a retry and a new key for another case; every refusal's id, effect and text (never the server's); the home sections render exactly the answer and a refetch replaces every count; "My cases"; the tile and its bound; Take only with the key and never on RESOLVED; Take disabled while stale; the server's order kept; the page gate; a source scan for "overdue", "at risk", "SLA", "target" and colour words.
- Contract (`seed.contract.test.ts`): both keys declared without a resource type, granted to platform_admin (0100) and ops_agent (0102) only, in no household cell; the three operations at their paths. The page-gate scan includes `ops/queues`; the operation scan and the forwarder list include the three calls.
- Browser (`e2e/specs/queues.spec.ts`, stateful stub `e2e/queue-stub.ts`): home counts and a refresh; filters sent and mirrored, server order, a disallowed value never sent; Take with its statement, body, key and re-read; a lost race (version conflict) and an already-assigned refusal; offline. axe on the home and the queue page. Three consecutive green runs.

### 9.4 Hand breaks (each made from a committed state, then restored)

| # | Break | Failed |
| --- | --- | --- |
| 1 | `me` matches any current assignment | domain integration |
| 2 | the `state` filter ignores its value | domain integration |
| 3 | `order=newest` keeps oldest first | domain integration |
| 4 | CLOSED accepted as a filter | domain integration |
| 5 | `my_case_count` counts ended assignments | domain integration |
| 6 | Take offered without `ops-case.assign` | app unit |
| 7 | Take sends without confirmation | browser |
| 8 | Take stays on while offline | browser |
| 9 | a refetch keeps the old counts | browser |
| 10 | the queue page sorts on the client | app unit (after the fixture was given distinct `opened_at` values; it first passed because every fixture case shared one time) |

