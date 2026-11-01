# @fixora/worker

| Item            | Value                                                                                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Directory       | `apps/worker`                                                                                                                    |
| Railway service | `fixora-worker` (Deployment Manifest section 13)                                                                                 |
| Kind            | Node.js process, compiled with `tsc` to `dist/`; `pnpm --filter @fixora/worker start` runs `dist/main.js`                        |
| Purpose         | general asynchronous work: outbox dispatch (since FIX-EVT-003), later notifications, reconciliation, scheduled jobs, projections |

Created by **FIX-REPO-002** as a buildable process skeleton; given its first real work by
**FIX-EVT-003**: the outbox dispatcher.

## What runs here

`src/main.ts` starts `startWorker` (`src/bootstrap.ts`) and stops it on `SIGTERM` or `SIGINT`. The
bootstrap loads and validates the configuration through `@fixora/platform-config` (the `runtime`,
`database`, `redis` and `outbox` sections; a missing or malformed variable refuses to start with the
standard findings on standard error, never a value), creates the root logger from the runtime identity
with a standard-output sink, the database handle (asserting the fourteen-schema baseline and creating
no structure; migrations run before this process as a separate step), the queue connection BullMQ
requires and the event publisher, then runs the outbox dispatcher of `@fixora/platform-outbox` every
`OUTBOX_DISPATCH_POLL_INTERVAL_MS` until the signal aborts, and closes the publisher, the connection
and the database. Each tick claims due outbox rows, publishes them as BullMQ `event.dispatch` jobs on
their queue, marks them published or records the failure with back-off, and parks a row that exhausts
its attempts into `platform.job_failures`; see the outbox and queues package READMEs.

Variables: `.env.example` names them (runtime, `DATABASE_URL`, `REDIS_URL` and the six
`OUTBOX_DISPATCH_*` settings, all required, none defaulted). Real values live in Railway service
configuration per environment and in an untracked `.env` locally.

Telemetry (FIX-OBS-002): every dispatch tick records `outbox.dispatch.published`,
`outbox.dispatch.failed` and `outbox.dispatch.parked`, sent to the log at `debug` until a vendor is
selected. Workflow health (FIX-OBS-003): each tick also records `outbox.dispatch.latency` per published
row, and a sampler, on its own timer at the same poll interval so a failed tick does not stop it,
records the gauges `outbox.backlog.pending`, `outbox.backlog.parked`,
`outbox.backlog.oldest_age`, `jobs.failures.open` and `queue.jobs{queue,state}`. The outbox read and
the queue read are independent: each runs once at a time and is bounded by
`OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS`, and the queue read is skipped as `REDIS_UNAVAILABLE` while the
connection reconnects. A failed read still records the other, is logged once when it starts failing
and once on recovery, and never stops dispatch; shutdown waits, at most that bound, for running reads
before closing anything. With several worker replicas each reports the same shared levels under
the same identity, so a backend reads them as one series.
The table of metrics and the convention later domains follow are in the observability package README.

## What is deliberately not here

- The consumer runner: a BullMQ worker that routes `event.dispatch` jobs to registered consumers under
  `consumeOnce` (`@fixora/platform-idempotency`), with its own attempts, back-off and failure records.
  It arrives with the first requirement that registers a consumer.
- A public health endpoint: the worker has no public ingress (Deployment Manifest section 11). Its
  private health listener (FIX-OBS-001) starts only when `WORKER_HEALTH_PORT` and
  `WORKER_HEALTH_CHECK_TIMEOUT_MS` are set: `GET /health/live` is 200 while the process and its dispatch
  loop are up (a hung loop is not detected: that needs a tick-age bound no source defines); `GET /health/ready` is 200 when the database and Redis answer `ping`
  within the bound (single-flight checks), 503 with each check's outcome otherwise. The listener binds
  every interface, as private networking needs; nothing publishes its port. On Railway Development,
  FIX-DEP-001 (decision D9) checks `/health/ready` on this listener at deploy time, with `PORT` and
  `WORKER_HEALTH_PORT` both 8080 (`deploy/railway/development.json`); there is still no public domain.
- Scheduled work (Deployment Manifest section 18) and the Operations case for a material failure
  (Initial Deployment Specification section 19), which arrive with their owners.
- Anything of the AI worker: since FIX-DEP-001 it has a placeholder start-up of its own; its AI and media processing still has no owner.

## Tests

`pnpm --filter @fixora/worker test` proves the bootstrap refuses an incomplete configuration before
opening anything. `DATABASE_URL=... REDIS_URL=... pnpm --filter @fixora/worker test:integration` is
the smoke test: the real bootstrap against the dedicated test database (migrations 0003 and 0005
applied through the shared test administration) and a real Redis, two ticks over an empty outbox with
the workflow health sampled without failure, a clean stop on the signal, and no secret in any log
record. CI runs it with the other integration
suites one task at a time.

## Boundaries

- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- It imports domain public contracts, `platform/` capabilities and `packages/` only
  (Repository & Workspace Specification section 6). It never imports a domain repository or
  infrastructure implementation, never writes another domain's tables, and never imports a vendor
  SDK: BullMQ and the Redis client stay behind `@fixora/platform-queues`.
- Dependencies are declared only for what the process actually imports.
