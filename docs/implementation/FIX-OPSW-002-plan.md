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
- **D-9 (analytics, OD-W8-26 A).** `queue_opened` (route, queue key category) and `case_take_submitted` and `case_take_refused` (refusal id) carry identifiers and categories only, never a subject id.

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

(Filled at delivery.)
