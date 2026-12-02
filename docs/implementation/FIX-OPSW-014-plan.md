# FIX-OPSW-014 plan: realtime queue refresh

Requirement: `docs/requirements/wave-8/FIX-OPSW-014.md`. Decision adopted: OD-W8-20 A (SSE notices, then an authoritative refetch; a reconnect always refetches; no polling interval). Review tier: HIGH. Rule R-1 applies (built and proven on stubs).

## 1. Facts verified in the code (base `main` at `c381632e`)

- F1: `@fixora/platform-realtime` and the pipeline's stream mode (`apps/api/src/http/stream.ts`, FIX-API-006) exist. A stream route declares `stream: { permission, resource, notifier }`, is authorised before any byte, starts with `sync`, sends `changed` per notice, a heartbeat comment, and ends at its lifetime. No stream is mounted anywhere yet.
- F2: The pipeline refuses to start when the router has a stream route and the three settings (`API_SSE_HEARTBEAT_MS`, `API_SSE_MAX_LIFETIME_MS`, `API_SSE_MAX_STREAMS`) are not all set (FIX-API-006 D9). No environment sets them; each environment's values are its owner's.
- F3: Every decision of a request, a stream's included, goes through `enforceStaffGrantStrength`: a staff grant allows only with the staff factors and session age.
- F4: The only notifier is process-local (FIX-API-006 D7). The API holds no Redis connection. Cases are also opened and linked by the intake in the worker, another process.
- F5: Every Operations command route is an idempotent POST, so its handler has `request.afterCommit`. Its answer carries the case summary (`id`, `ops_queue_id`, `version`).
- F6: The Operations screens read through `useRead` (`apps/operations/src/lib/use-read.ts`): on open, on visibility, on `online`, on Refresh; no timer. `@fixora/api-client` has no stream reader.

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The streams | Two routes: `GET /api/v1/manage/ops/queues/{queueId}/events` (key `ops-queue.read`, resource `ops-queue`) and `GET /api/v1/manage/ops/cases/{caseId}/events` (key `ops-case.read`, resource `ops-case`). The path id must be a lower-case uuid, else 404 | One stream for all of Operations (every screen would refetch on every change) |
| D-2 | Dormant where not configured | The two routes are mounted only when the process has the three stream settings. Without them the routes do not exist (404), the API starts as today, and the screen keeps its manual Refresh. No manifest is changed here; switching it on in an environment is setting the three values there (owner) | Mounting always (the API of every environment would refuse to start, F2); values invented here |
| D-3 | What is published | After the transaction of an Operations command commits: one notice for the case (`ops-case`, its id and new version) and one for its queue (`ops-queue`, its id, no version), when the case has a queue. Commands: create, assign, escalate, note, resolve, close, propose, authorize, execute; and once more when a manual action's execution result is recorded. A replayed answer publishes nothing. A notice carries the resource type, its id and a version only | Publishing from the domain (it holds no notifier; the route knows the commit) |
| D-4 | The notifier | One process-local notifier per API process, composed in the bootstrap and passed to the routes. A change made in another process (the worker's intake, another replica) sends no notice to this process's streams; it is seen at the next `sync` (every reconnect, and at the latest when the stream's lifetime ends), on Refresh, on focus and on `online`. Registered as G-OPSW-014-1 | Redis fan-out in this row (the API gains a Redis connection and a new failure mode; FIX-API-006 D7 defers it to its own change) |
| D-5 | The reader | `@fixora/api-client` gains `openStatusStream`: a fetch-based reader (the `Authorization` header, never a token in the URL, FIX-API-006 D8) that parses `sync` and `changed` events and reports how the stream ended: `ended` (the server closed it), `refused` (with the status), or `failed` | `EventSource` (cannot send the header) |
| D-6 | Reconnect without a timer | The screen's hook opens the stream after the first read answers. `changed`: read again. `sync` on a connection after the first: read again. `ended`: reconnect at once (the server ended it at its lifetime; the new connection re-authenticates and starts with `sync`). `failed`: no retry by time; the stream is opened again when the browser reports `online`, when the tab becomes visible, or on Refresh, each of which already reads again. `refused` 401: the credential is renewed once through the session controller, then reconnect; 404 (dormant) and 403: stop until the screen is opened again; 503 (capacity): as `failed` | A backoff interval (an invented figure, FIX-OPSW-001 D7) |
| D-7 | Nothing shown from a notice | A notice only triggers the read the screen already makes; what is shown is that read's answer. A confirmation in progress follows the existing re-read rules (FIX-OPSW-010 review M-1: a re-read that changes the case drops it) | Applying a notice's version to the screen |
| D-8 | Screens | The queue dashboard (the queue stream) and the case workspace (the case stream, which also re-reads its manual actions). A small status line says whether live refresh is on; when it is not, nothing changes from today | Dispatch and review workbenches (their records are other domains'; later rows) |
| D-9 | Reports and observability | Closed names only: `live_refresh_connected`, `live_refresh_lost`. The server logs a stream's end reason as today (FIX-API-006 D6) | Reporting each notice |

## 3. Gaps

- **G-OPSW-014-1 (lead).** Notices do not cross processes: a case the worker's intake opens or links reaches an open queue screen only at its next `sync`. What would close it: the Redis fan-out behind the same port (FIX-API-006 D7), with the API's Redis connection.
- **G-OPSW-014-2 (owner).** Live refresh is off in every environment until its three stream settings are set there (heartbeat below the edge's idle timeout, the stream lifetime, the most streams per process).

## 4. Tests and hand-break plan

- API unit: the routes exist only with the settings; a malformed id is 404; each command publishes after commit and a failed command publishes nothing; a replay publishes nothing.
- API integration (real pipeline over `node:http`, real authorizer): a staff member with the key opens a stream, receives `sync`, then `changed` after a command by another staff member; without the key 403, without a credential 401, one factor refused; a stream that missed a notice gets `sync` on reconnect; no notice holds anything but type, id and version.
- Client unit: the reader's parsing (split chunks, heartbeat comments, unknown events ignored), each end; the hook's rules of D-6 with a scripted stream.
- Browser on the stub: a change by another person appears without a click; a dropped stream recovers on reconnect with a re-read; a dormant server (404) leaves the screen as today.
- Hand breaks: 1. a `changed` event is applied without a read; 2. the reconnect `sync` does not read again; 3. a notice is published before the commit; 4. the routes are mounted without the settings; 5. a notice carries another field.
