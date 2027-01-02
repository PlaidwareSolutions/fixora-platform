# @fixora/platform-queues

The Redis foundation of the Fixora backend deployables. Created by **FIX-DATA-005**; the thirteenth
package under `platform/`, in the directory the Repository & Workspace Specification gives the Redis
and BullMQ layer. Server-only. It fixes the one key namespace with its purposes, owners and TTL
rules, offers the `RedisStore` port with a cache and a lease-lock primitive over it, declares the
`REDIS_URL` configuration section and hides the Redis client behind the port. Redis holds queues,
short-lived caches and coordination only, never business truth (Constitution section 7; Data
Architecture section 19): every write through the port carries a TTL, and loss of Redis is
recoverable from PostgreSQL, R2 and provider state. Since **FIX-EVT-003** it also holds the BullMQ
topology: the four queue names, the `fixora:{environment}:queue` prefix, the connection BullMQ
requires and the event publisher the outbox dispatcher uses. No worker consumes a job yet.

| Item         | Value                                                                                                                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/queues` (Repository & Workspace Specification section 2; Initial Deployment Specification section 4)                                                                                                                                                                                                         |
| Entry points | `@fixora/platform-queues` (namespace, purposes, port, cache, lock, configuration, adapter, errors) and `@fixora/platform-queues/testing` (an in-memory store with a controllable clock, and a BullMQ queue harness under a run-specific prefix, both test-only)                                                        |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code                                                                                                                                                                                                        |
| Dependencies | `@fixora/platform-config` (the section and `SecretValue`), `@fixora/platform-errors`, `@fixora/platform-observability` (the connection-error log), `@fixora/shared-types`, `@fixora/event-types` (the envelope type); `ioredis` 5.11.1 and `bullmq` 6.3.16 (catalog, exact), each imported by its adapter modules only |
| Authority    | Architecture Constitution sections 7, 10, 14, 20, 22 and 23; Data Architecture Specification sections 19, 20 and 21; Initial Deployment Specification sections 15, 16 and 29; Deployment Manifest sections 2 and 7; the FIX-DATA-005 implementation record                                                             |

## The namespace

Every key is `fixora:{environment}:{purpose}:{entity}:{id}[:{version}]` (Data Architecture section
20), built by `redisKey(environment, { purpose, entity, id, version? })`. `environment` is the
runtime `APP_ENV`; `entity`, `id` and `version` are lower-case segments of letters, digits, `_`, `.`
and `-`, never containing `:`, at most 128 characters. `purpose` is one of the closed set in
`REDIS_PURPOSES`, each with its owner, its TTL rule and the statement that it is not authoritative:

| Purpose      | Owner                                                         | TTL               | Holds                                                                |
| ------------ | ------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------- |
| `queue`      | the dispatcher and worker requirements (BullMQ topology)      | managed by BullMQ | queue state under `fixora:{environment}:queue`                       |
| `cache`      | the capability that caches a derived value                    | required          | short-lived derived data                                             |
| `lock`       | the capability that coordinates a step                        | required          | single-instance leases, coordination only                            |
| `rate-limit` | FIX-SEC-002 (the rate limiter of `@fixora/platform-security`) | required          | request counters per fixed window, keyed by a digest of the identity |
| `presence`   | service execution                                             | required          | temporary technician presence and status                             |
| `session`    | FIX-SEC-005 Part 3c (the staff apps' sign-in layer, ADR-0022) | required          | staff sessions, sealed under a key only the cookie holds             |
| `fanout`     | the realtime capability                                       | required          | transient SSE fan-out assistance                                     |

The port refuses a key outside the namespace before any command, and every write carries an explicit
finite TTL; nothing lives in Redis without one. `redisKeyPrefix(environment, 'queue')` is the prefix
BullMQ is given, so its keys sit in the same namespace. BullMQ opens its own connection from `REDIS_URL`
with the options it requires (`maxRetriesPerRequest: null`); the store's connection serves the port's
commands and is not shared with it. No TTL or lease default exists in this package, and no upper
bound on a TTL is invented (a TTL is mandatory, its length is the caller's); the only size bound is
the 128-character key segment, an implementation safety limit. Lock tokens are unique per
acquisition (`randomUUID` by default): two holders with equal tokens could release each other.

## The port and the primitives

```ts
import { createCache, createLock, createRedisStore, redisSection } from '@fixora/platform-queues';

// Composed once by the deployable's bootstrap, after loading the server configuration:
const store = createRedisStore({ config: redisConfig, logger }); // redisConfig.REDIS_URL is a SecretValue

const profiles = createCache(store, {
  environment,
  entity: 'technician-profile',
  ttlMs: 30_000,
  version: 'v1',
});
await profiles.set('tech-42', JSON.stringify(profile)); // strings; serialisation is the caller's
const cached = await profiles.get('tech-42'); // null when absent or expired
await profiles.invalidate('tech-42');

const recalculation = createLock(store, {
  environment,
  entity: 'maintenance-recalculation',
  leaseMs: 60_000,
});
const lease = await recalculation.acquire('home-7');
if (lease.acquired) {
  try {
    // the step; the invariant it protects is still enforced by the database
  } finally {
    await lease.release(); // removes the lease only while this holder still owns it
  }
}
```

`RedisStore` has six commands: `get`, `setWithTtl(key, value, ttlMs, { onlyIfAbsent? })`,
`delete`, `deleteIfValue(key, value)` (atomic compare-and-delete), `incrementWithTtl(key, ttlMs)` and
`ping`, plus `close`. `incrementWithTtl` (added by **FIX-SEC-002**, decision D10) is the fixed-window
counter of the rate limiter in `@fixora/platform-security`: one Lua script through the client's
`eval` runs `INCR`, then `PEXPIRE` only while the key has no expiry (a new counter, or one written
without a TTL, which is repaired), and answers `{ count, ttlMs }` from the same atomic step. The
window is fixed by the first increment and never extended, and replicas sharing Redis count
together, with no get-then-set race. A value that is not an integer is a failed command
(`REDIS_COMMAND_FAILED`), as Redis answers it; the in-memory store behaves the same on its clock. The
cache is a derived, reconstructible copy: a miss is normal and the authoritative value is read from
PostgreSQL. The lock is a single-instance lease for coordination only, never a correctness mechanism
(Constitution section 10 item 6): the lease expires on its own, a holder that outlives it holds
nothing, a foreign release is a no-op, and whatever the step protects must still be enforced by the
database (uniqueness, expected version, a transaction).

## Configuration

`redisSection` declares exactly `REDIS_URL`: required, secret, a lower-case `redis://` or `rediss://`
(TLS) URL with a host, kept verbatim for the client and revealed only where the client is created.
The scheme is case-sensitive on purpose: the client enables TLS only for a URL starting with exactly
`rediss://`, so an upper-case variant is refused rather than connecting in plain text. The three
backend deployables compose it; no web client does. No pool, timeout, TLS or database-index variable
exists.

## Failure behaviour

| Cause                                                                                                                                | Effect                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| A key outside the namespace, no or non-integer TTL, a non-string value, a bad store                                                  | `TypeError` before any command                                                                            |
| Redis refused, timed out while connecting, closed the connection or exhausted the one retry; or the optional command timeout elapsed | `REDIS_UNAVAILABLE` (503, retryable); reconnection continues in the background with the client's back-off |
| Redis answered with a transient server condition (`LOADING`, `READONLY`, `BUSY`)                                                     | also `REDIS_COMMAND_FAILED`: on a single Railway instance these are not distinguished (recorded)          |
| A command after `close()`                                                                                                            | `TypeError` before any command: a closed store serves nothing and never hangs                             |
| Redis answered a command with an error                                                                                               | `REDIS_COMMAND_FAILED` (500, not retryable)                                                               |

No URL, key or value is ever in a message; the client error stays on `cause` and is never serialised.
The adapter logs each connection-level failure once, as a warning with the `REDIS_UNAVAILABLE`
description, through the `Logger` it is given (as the database package does), so an unreachable
Redis is diagnosable even while no command is in flight; commands themselves surface failures as
errors and write no log line. `createRedisStore` takes an optional `commandTimeoutMs` (no default):
without it a command on a half-open connection waits for its reply, so the bootstrap that wires
`ping()` as a readiness probe states the bound. Measured with the client's defaults (connect timeout
10 s, back-off `min(attempts * 50, 2000)` ms) and `maxRetriesPerRequest: 1`: a refused port rejects
in under 100 ms, an unreachable host after two connect timeouts (about 20 s), and a stalled but open
connection not at all without `commandTimeoutMs`.

## Tests

`pnpm --filter @fixora/platform-queues test` runs the unit suite over the in-memory store (a
controllable clock proves expiry) and a scripted client (the adapter's commands and error mapping).
`REDIS_URL=redis://... pnpm --filter @fixora/platform-queues test:integration` runs the real-Redis
proof: round trips, TTL expiry, compare-and-delete, lock contention and lease expiry, 200 concurrent
counter increments answering 1 to 200 exactly once under one expiry, a counter's window restart and
the repair of a counter without an expiry (FIX-SEC-002), an unreachable server. The suite writes only keys under its own run-specific entity and deletes exactly those; CI
provides a `redis:7` service.

`createTestQueueHarness({ connection, environment, logger, run })` on the testing entry lets a suite
outside this package see what the real publisher put on a queue without importing BullMQ: its
`createQueue` is handed to `createBullmqEventPublisher` so every queue lives under
`fixora:{environment}:queue:{run}`; `takeNext(queue)` takes one waiting job by hand through BullMQ's
manual-processing mode (no processor, no loop) and the job is then `complete`d or `release`d
unacknowledged, which BullMQ delivers again; `close()` obliterates the four approved queues under
the run prefix and `remainingKeys()` proves nothing is left. It is a test instrument for the Wave 1
readiness proof (`apps/api/src/readiness.integration.test.ts`), not a consumer runner.

## Lost-job lookup (FIX-EVT-003B)

`publisher.hasJob(envelope)` is a read-only lookup of the job whose id is the event id, in any state
(waiting, delayed, active, completed or failed within the retention): `false` means Redis lost it. A
Redis failure is `REDIS_UNAVAILABLE` or `REDIS_COMMAND_FAILED`, never `false`. `EVENT_REDISPATCH_EXPIRED`
is the code the worker records for a published row too old to resend.

`publisher.findFailedJob(envelope, queue)` answers how often a job that ended as failed was started, when it
ended and whether it was past the stall limit; `undefined` for a job in any other state. The sweep uses it to
record such a job when its own worker did not.

## The queue topology (FIX-EVT-003)

`QUEUE_NAMES` are the four physical queues of Initial Deployment Specification section 16
(`core-jobs`, `ai-media`, `notifications`, `payments`). `queuesFor(eventType)` is the routing table
(`EVENT_QUEUE_ROUTES`): every canonical event is published to `core-jobs`, and the two Diagnosis
events also to `ai-media`, one job on each queue (G-OPS-004-7). An event type that needs another
queue adds its entry, **keeps `core-jobs`** while a consumer of the main worker reads it, and gives
the new queue's reader a finished marker for the redispatch sweep (`apps/worker/src/remote-deliveries.ts`). `queuePrefix(environment)` is
`fixora:{environment}:queue`, the prefix every BullMQ queue is created with, so its keys sit in the
namespace above under the `queue` purpose (their lifetime is BullMQ's).

`createQueueConnection({ config, logger })` opens the connection BullMQ requires: its own `ioredis`
instance from `REDIS_URL` with `maxRetriesPerRequest: null`, which the store's connection
deliberately does not have; connection errors are logged once each, never with the URL.
`createBullmqEventPublisher({ connection, environment })` is the `EventPublisher` of
`@fixora/platform-outbox`: `publish(envelope)` adds one `event.dispatch` job with the envelope as
data and the event id as the job id to each queue the type routes to (or to the one queue named, for
the sweep), opening a queue on first use;
BullMQ ignores a job id it already holds, so the dispatcher's republish after an interrupted tick is
a no-op. A failure is `QUEUE_PUBLISH_FAILED` (QUEUE, 503, retryable) with the cause attached and
never serialised; the outbox row stays unpublished and is retried. `close()` closes the queues; the
bootstrap then closes the connection, which sends a graceful QUIT only when the connection is ready
and for a bounded time, and always ends with a hard disconnect, so a shutdown never waits on a
queue that cannot be reached (the store's connection closes the same way); after a hard disconnect of a
reconnecting client the Node.js process may take up to about two seconds to exit while the client
winds down. `endOnStop(signal)` (G-PROD-004-6) makes the same true for the consumers: BullMQ waits for its
own copies of the connection, and for ever when Redis is away. From the abort on Redis is asked
every quarter of a second. After eight checks in a row without an answer (about 2 seconds) the connection and
the copies are ended with one warning in the log, so everything that waits on them fails and the process
closes. Until then a lost connection is tried again, and while Redis answers nothing changes: jobs in flight
finish and are acknowledged. A process that runs a consumer calls it right after creating the
connection. BullMQ's own queue errors are reported through the structured logger as
`QUEUE_PUBLISH_FAILED` (never printed raw), and `isAvailable()` tells the dispatcher to skip a tick
while the connection is reconnecting, so an outage never burns a row's attempts. `createEventJobWorker(...)` (FIX-ID-004 D8) is the production consumer runner's BullMQ half and the only
place a BullMQ `Worker` is created: it takes `event.dispatch` jobs from `core-jobs`, passes each to `process(job)` with a 1-based `attempt` and a `final` flag, delays a failed attempt by `eventJobBackoffMs` (exponential from `backoffBaseMs`, capped at `backoffMaxMs`), bounds each attempt by `jobTimeoutMs` (a hung handler fails with `EVENT_CONSUMER_TIMEOUT` and counts as an attempt), calls `onExhausted` once after the last attempt and completes the job, delivers a job whose worker ended while it was in hand again three times and then, without running it, hands it to `onExhausted` with `EVENT_JOB_STALLED`; the job ends only when that has succeeded (`docs/implementation/queue-stall-limit-plan.md`), keeps finished jobs for `jobRetentionMs` (BullMQ applies this only when another job of the queue finishes; see the cleaner below), and stops on an aborted signal. Routing, `consumeOnce` and failure records live in the worker app (`apps/worker/src/consumers.ts`). No scheduler exists here.

`createQueueDepthReader({ connection, environment, logger })` (FIX-OBS-003) reads the depth of the
approved queues: `read()` returns BullMQ's `waiting`, `prioritized`, `waiting-children`, `active`, `delayed` and `failed` counts for each
queue in `QUEUE_NAMES` under the environment prefix, opening each queue once and keeping it until
`close()`, or until a read of it fails, when it is closed and opened afresh on the next read (a
BullMQ queue whose first connect failed keeps that failure); the connection stays the caller's. A failed or malformed reading is
`REDIS_COMMAND_FAILED` with the cause attached; queue errors are logged the same way. Read-only; no
threshold lives here.

`createFinishedJobCleaner({ connection, environment, logger })` (G-PROD-005-1) removes old finished
jobs: `clean(maxAgeMs, signal)` asks each queue in `QUEUE_NAMES` to drop the completed and failed jobs that ended
more than `maxAgeMs` ago, in batches of 1,000, and answers how many went. It works on a queue without
traffic or worker, where BullMQ's own retention never runs. Waiting, delayed and active jobs are never
touched. A failure is `REDIS_COMMAND_FAILED`; the age and the timing are the caller's
(`finished-job-cleanup` in `apps/worker`).

## Bounds

No queue, job, worker, dispatcher, rate limiter, presence or fan-out primitive; no business cache;
no retention, pool, timeout or isolation setting; no multi-node lock protocol. The namespace is
ready for each of them, and the requirement that first needs one builds it here.
