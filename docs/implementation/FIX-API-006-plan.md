# FIX-API-006 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-API-006.md` (SSE foundation for selected status streams; Wave 0, sequence 29 of 41, P0; owner `api/realtime`; dependencies FIX-API-001 and FIX-PLAT-005, both DONE).
**Branch and PR:** `req/FIX-API-006-sse`, from `main` `714fec9` (after the FIX-API-005 reconciliation, pull request #98).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Some screens benefit from being told that a status changed: diagnostic progress, technician assignment, work-order or scope status, an operations queue (Day-4 sections 15.1 and 22.1; Initial Deployment Specification section 52; API & Contract Specification section 21). Server-sent events (SSE) are the approved transport for these low-frequency streams; WebSockets and a dedicated realtime layer are deferred until a high-frequency need justifies them. The rule that shapes everything is that a stream is a convenience projection, never the truth: "SSE is a convenience projection. On reconnect client refetches authoritative resource." (API section 21); "Realtime transport MUST NOT become business truth. Reconnect requires fetching authoritative state." (Client & Experience Standard section 20); and AC-01, "Reconnect does not make SSE authoritative".

No stream is selected yet. Every source lists candidates (`GET /api/v1/<resource>/{id}/events`), each owned by a Wave 1+ domain, and the requirement needs no business endpoint. Like the webhook framework, this requirement therefore delivers the authorised, reusable foundation and mounts no stream.

What exists: the `node:http` pipeline with a request deadline that bounds authentication, body and handler (FIX-API-001), which a long-lived response cannot live under; server-side `authorize` with declared permissions and resource references (FIX-PLAT-005), stateless, so a grant checked at connect does not see a later revocation; the Redis key purpose `fanout`, owned by "the realtime capability", non-authoritative and TTL-bound (FIX-DATA-005), but no pub/sub port and no Redis in the API. What is missing: a streaming route mode, an exception to the deadline that still bounds the connect phase, the wire format, the reconnect semantics, a bound on how long a stream outlives its authorisation, shutdown of open streams, and the contract treatment of `text/event-stream`.

Not decided anywhere and not invented here: which streams go live and when (each owning domain's requirement); the values of a heartbeat interval, a maximum stream lifetime and a connection cap (made per-environment settings with no defaults, section 1.2 D9); cross-replica fan-out through Redis (deferred behind a port, D7); a browser credential mechanism other than the `Authorization` header (D8); cross-origin access (FIX-SEC-002).

Sources read: Constitution sections 3, 6, 10, 16 and 31; Day-4 sections 10, 15 and 22; the Initial Deployment Specification sections on Redis (1030), API scaling (2394) and realtime (52); the API & Contract Specification sections 2, 4, 6, 7, 21, 24 and 28; the Client & Experience Standard sections 2, 5, 20 and 25 and the five app specifications' realtime sections; the Data Architecture section on Redis; the canonical event catalog; the Master Requirements Catalog; the Build System Reference and Operating Manual (no SSE rule); the FIX-API-001 to FIX-API-005, FIX-PLAT-005 and FIX-DATA-005 records; `apps/api`, `platform/auth`, `platform/queues`, `platform/api-contract`, `tests/architecture`.

One difference between sources is recorded: the Master Requirements Catalog (authority 10) lists FIX-API-006 with owner `platform` and no dependencies, while the requirement (authority 11) names owner `api/realtime` and two dependencies; the catalog states that "Dependencies are refined in detailed requirements", so both are satisfied by a platform package served through the API.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Placement | A new package `platform/realtime` (`@fixora/platform-realtime`, the canonical tree's `platform/realtime/`, browser-safe library preset, no I/O): the status notice, the two event names, the SSE wire formatting and the `StatusNotifier` port with a process-local implementation. The HTTP part lives in `apps/api/src/http`; the contract part in `@fixora/platform-api-contract`. No migration, no event, no queue, no deployable, no vendor, no Redis in the API. Adopted |
| D2 | Route declaration | A stream route declares `stream: { permission, resource, open }`: an authenticated GET under `/api/v1` whose path ends in `/events` (section 21's convention), with no body, idempotency or concurrency. `permission` is a `definePermission` definition and `resource(request)` names the `{ type, id }` the stream shows, so authorisation is structural: the pipeline calls `authorize` before the stream opens and no stream route can skip it (deny by default; it closes FIX-PLAT-005 finding Z-8 for streams). `defineRoute` and `createRouter` refuse anything else. `HEAD` on a stream route is `API_METHOD_NOT_ALLOWED`. Adopted |
| D3 | Connect phase | Authentication, `authorize` and the capacity check run under the existing request deadline, before any byte is written; a refusal is the standard error envelope (401, 403, 404 as the authoriser decides, 503). Only an opened stream leaves the deadline. A process at its stream cap answers `API_STREAM_CAPACITY` (503, retryable). Adopted |
| D4 | Wire format and reconnect (AC-01) | `200`, `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no`, the correlation headers. The first event is always `sync` (`{ resource }`): fetch the authoritative resource now. Later events are `changed` (`{ resource, version? }`): refetch it. A notice never carries state. No event ids and no replay: `Last-Event-ID` is ignored, and every connect, a reconnect included, starts with `sync`, so a missed notice can never be mistaken for "nothing changed". A comment line keeps an idle stream open. Adopted |
| D5 | Lifetime and re-authorisation | A stream ends after the configured maximum lifetime; the client reconnects, which re-authenticates, re-authorises and starts with `sync`. That bounds how long a revoked grant or an expired credential keeps a stream. Adopted |
| D6 | Backpressure, shutdown, logging | A write the socket cannot take (Node's buffer full) ends the stream instead of buffering without bound; the client reconnects and refetches. The listener tracks its open streams and the server's `close` ends them at once, so shutdown converges. One log line per stream when it ends, `duration_ms` its lifetime and `stream: client-closed | lifetime | shutdown | slow-consumer | failed`; never a notice, a token or the URL. Adopted |
| D7 | Fan-out | `StatusNotifier` (`publish(notice)`, `subscribe(resource, listener)`) is the port the owning domain's command publishes through after its transaction commits. The implementation composed now is process-local: a notice reaches the streams of the instance that published it. Cross-instance fan-out through Redis (purpose `fanout`) arrives behind the same port with the first stream whose publisher runs elsewhere (the worker, another replica); until then a missed notice is corrected at the next reconnect at the latest, because the stream is a hint and `sync` starts every connection. Adopted |
| D8 | Credentials | The stream is authenticated by the same `Authorization` header as every route; clients read it with a fetch-based stream reader, as a native client would. No token in the URL (it would reach logs, proxies and history) and no cookie (no session mechanism exists). A plain browser `EventSource`, which cannot send the header, is unsupported until a session mechanism exists; that is the first client requirement's question. Cross-origin access is FIX-SEC-002's. Adopted |
| D9 | Settings | Three optional `api` settings with no defaults: `API_SSE_HEARTBEAT_MS`, `API_SSE_MAX_LIFETIME_MS`, `API_SSE_MAX_STREAMS` (per process). A deployable whose router has a stream route refuses to start unless all three are set; no environment needs them while no stream is mounted. Each environment states its values (the heartbeat stays below the edge's idle timeout). None is a founder, legal or commercial threshold, and none is invented here. Adopted |
| D10 | Contract | A stream operation is a GET marked `x-fixora-stream: sse`, under `/api/v1` and ending in `/events`, with the bearer scheme, whose 200 response is exactly `text/event-stream` and which declares 401, 403 and 503. The operation summary gains `stream`, and the API's contract test requires it to equal the route option. No stream operation is published yet. Adopted |
| D11 | Tests | Unit: the notice and wire formatting; the notifier (publish, unsubscribe, isolation of a failing listener); the route refusals; over `node:http`, a stream refused before any byte without a credential, without the grant, at capacity and on `HEAD`; an opened stream sending `sync` first, then `changed` for its resource only, heartbeats, ending at its lifetime, on client close, on a full buffer and at shutdown; a reconnect with `Last-Event-ID` getting `sync` and no replay (AC-01); the startup refusal without settings; the log line; the contract rule. Adopted |

Boundary check: no vendor, no founder, legal or commercial threshold, no section 31 trigger (no new deployable, database, queue technology, domain ownership or cross-domain write; the new package is the platform capability the canonical tree already names), no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/realtime` (package files, `src/{index,notice,wire,notifier}.ts`, tests, README); `apps/api/src/http/stream.ts` (the stream runtime), `stream.test.ts`. Modified: `apps/api/src/http/{router,pipeline,server,errors,request-log}.ts`, `src/config.ts`, `src/bootstrap.ts`, `.env.example`, `package.json`, `README.md`; `platform/api-contract/src/rules.ts` with tests, `contracts/api/README.md`; `apps/api/src/api.contract.test.ts`; the workspace package lists (`scripts/validate-workspace.packages.test.mjs`, `platform/README.md`); the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
GET /api/v1/<resource>/:id/events   Authorization: Bearer ...   (route stream { permission, resource, open })
  under the request deadline: authenticate -> authorize(permission, resource) -> capacity
  -> 200 text/event-stream                       (the deadline is cleared; the lifetime timer starts)
     event: sync     data: {"resource":{"type":"work_order","id":"..."}}   -> client GETs the resource
     : keep-alive                                 (every API_SSE_HEARTBEAT_MS)
     event: changed  data: {"resource":{...},"version":8}                  -> client GETs it again
  ends: lifetime | client-closed | shutdown | slow-consumer | failed   -> client reconnects -> sync
publisher (owning domain, after commit): notifier.publish({ resource, version })
```

### 1.5 Size and risks

Target about 1,500 lines, roughly half tests. Risks: a stream outlives its authorisation until its lifetime ends, which is the reason for D5 and is stated in the README; a process-local notifier misses notices published by another instance until cross-instance fan-out exists (D7), which the `sync`-on-connect rule makes safe but not timely; an edge or proxy that buffers responses would delay notices, which `X-Accel-Buffering: no` and `no-store` address and the first deployed stream verifies.

## 2. Phase 2 implementation record

Appended after the implementation is verified.
