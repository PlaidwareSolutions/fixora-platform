# @fixora/worker

| Item            | Value                                                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory       | `apps/worker`                                                                                                                                                           |
| Railway service | `fixora-worker` (Deployment Manifest section 13)                                                                                                                        |
| Kind            | Node.js process, compiled with `tsc` to `dist/`; `pnpm --filter @fixora/worker start` runs `dist/main.js`                                                               |
| Purpose         | general asynchronous work: outbox dispatch (since FIX-EVT-003), scheduled jobs (since FIX-DATA-007: retention expiry), later notifications, reconciliation, projections |

Created by **FIX-REPO-002** as a buildable process skeleton; given its first real work by
**FIX-EVT-003**: the outbox dispatcher. **FIX-DATA-007** adds the scheduler and its first job, the
retention expiry.

## What runs here

`src/main.ts` starts `startWorker` (`src/bootstrap.ts`) and stops it on `SIGTERM` or `SIGINT`. The
bootstrap loads and validates the configuration through `@fixora/platform-config` (the `runtime`,
`database`, `redis`, `outbox`, `worker_health` and `retention_expiry` sections; a missing or malformed
variable refuses to start with the standard findings on standard error, never a value), checks the
retention registry against this worker's bindings (below; an invalid registry or binding refuses to
start the same way, codes and class ids only), creates the root logger from the runtime identity
with a standard-output sink, the database handle (asserting the fourteen-schema baseline and creating
no structure; migrations run before this process as a separate step), the queue connection BullMQ
requires and the event publisher, then runs the outbox dispatcher of `@fixora/platform-outbox` every
`OUTBOX_DISPATCH_POLL_INTERVAL_MS` until the signal aborts, and closes the publisher, the connection
and the database. Each tick claims due outbox rows, publishes them as BullMQ `event.dispatch` jobs on
their queue, marks them published or records the failure with back-off, and parks a row that exhausts
its attempts into `platform.job_failures`; see the outbox and queues package READMEs.

### Scheduled work: retention expiry (FIX-DATA-007)

Beside the dispatcher the bootstrap runs the minimal scheduler of `@fixora/platform-scheduler`
(Deployment Manifest section 18: scheduled jobs run in this worker; no cron framework, scheduler
service, queue or trigger endpoint) with one job, `retention-expiry` of
`@fixora/platform-retention`. It runs once as soon as the worker has started, then again
`RETENTION_EXPIRY_INTERVAL_MS` after the previous run ended. Each run takes the row lease of
`platform.scheduled_jobs` (twice `RETENTION_EXPIRY_RUN_BOUND_MS`), so only one replica runs it at a
time and another replica's tick is skipped and counted. For each active class of the retention
registry, in order, it deletes expired rows in batches of at most `RETENTION_EXPIRY_BATCH_SIZE`, one
transaction per batch with one audit record (`retention.expire`, actor `system` / `retention-expiry`,
counts only), within one budget of `RETENTION_EXPIRY_MAX_BATCHES_PER_RUN` batches shared fairly by
the classes, and stops between batches at the run bound or on the stop signal. A class that fails
rolls its batch back, opens a `platform.job_failures` record (`retention-expiry` / class id) and the
run continues; the next success resolves it. Start-up logs the active and the deferred classes; each
run logs one line and records its outcome, per-class counts and correlation in its run-state row.

`src/retention.ts` binds each active class to its owner's operation (`RETENTION_BINDINGS`):
`http-idempotency-key` to `HTTP_IDEMPOTENCY_RETENTION` of `@fixora/platform-idempotency`,
`delivered-outbox-event` and `resolved-job-failure` to `DELIVERED_OUTBOX_RETENTION` and
`RESOLVED_JOB_FAILURE_RETENTION` of `@fixora/platform-outbox`, and `consumer-dedupe-marker` and
`webhook-receipt-marker` to `CONSUMER_MARKER_RETENTION` and `WEBHOOK_RECEIPT_RETENTION` of
`@fixora/platform-idempotency`. The classes a domain owns are bound in
`src/bootstrap.ts`, the composition module: the Supply and Fulfillment operation keys and, since
2026-11-23, `identity-privacy-export` to `PRIVACY_EXPORT_RETENTION` of Customer & Identity (finished
privacy exports are marked expired after 7 days; the `privacy-export-cleanup` job then deletes their
files). The deferred classes
(such as `other-webhook-receipt-marker`) are bound to nothing and never run. A new class is
one registry entry and one binding here; the job and the scheduler do not change. The worker runs
`activeRetentionBindings(RETENTION_CLASSES, RETENTION_BINDINGS)`, which leaves out a binding whose
class the registry marks deferred, so stopping a class's expiry (the requirement's Ops Fallback) is
the reviewed registry change alone; a binding for an id the registry does not hold is still refused
at start-up.

### Scheduled work: policy effective dates (FIX-RISK-004)

The scheduler also runs `policy-effective-date-activation`, the Trust & Risk
`PolicyEffectiveDateActivation` job (`createPolicyEffectiveDateJob` of `@fixora/domain-trust-risk`;
ADR-0010 PE-16), `POLICY_EFFECTIVE_DATE_INTERVAL_MS` after its previous run ended, under its own lease
(twice `POLICY_EFFECTIVE_DATE_RUN_BOUND_MS`). Each run retires the `ACTIVE` policy versions whose
effective window has closed, one transaction each with its audit record and `POLICY_VERSION_RETIRED`,
as the system actor `trust-risk.policy-effective-date-activation`. It appends through an outbox the
bootstrap builds over `contracts/events`, loaded and validated once from the repository root before
anything opens. Housekeeping only: policy resolution reads the window, so a late run never makes an
expired version apply.

The dispatcher and the scheduler run side by side and the bootstrap waits for both: a failure of one
is logged, marks the private liveness probe stopped and does not stop the other. On `SIGTERM` the
dispatcher ends its tick, a retention run in progress finishes its current batch, records
`interrupted` and releases its lease, and only then are the handles closed. The stop never waits for a Redis that is away (G-PROD-004-6): see `endOnStop` in `platform/queues/README.md`. A consumer's job in progress is finished first; each of its statements may take `EVENT_CONSUMER_JOB_TIMEOUT_MS`, so that value is not an upper bound for the stop. The measured times are in the G-PROD-004-6 entry of `docs/execution/wave-11/founder-decisions-needed.md`. The windows (FD-14
statement 8) live only in the registry; no variable can disable a class or change a window.

Variables: `.env.example` names them (runtime, `DATABASE_URL`, `REDIS_URL`, the six
`OUTBOX_DISPATCH_*` settings, the four `RETENTION_EXPIRY_*` settings and the two
`POLICY_EFFECTIVE_DATE_*` settings, all required, none
defaulted; the two optional `WORKER_HEALTH_*` settings). Real values live in Railway service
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
Scheduled work (FIX-DATA-007) records `scheduler.ticks.skipped`, `scheduler.run.duration` and
`scheduler.last_success.age` per job, and `retention.rows.expired`, `retention.class.failures` and
`retention.overdue.oldest_age` per data class.
Since FIX-RISK-002 (D19) the worker also samples the Trust & Risk business-health gauge
`trust_risk.policy.placeholder_active` (`samplePolicyHealth` of `@fixora/domain-trust-risk`) on the
same interval, one sample at a time, drained before the database closes; a failed read is logged
and never stops the worker. The declared code policies (`src/policy-definitions.ts`, empty in
Wave 1, the same list as the API's) pass through `createDeclaredPolicies` before anything opens,
so an invalid entry stops the process (D7; ADR-0010 PE-17), and the start line counts them
(`declared_policies`).
Since G-ENG-005-3 it also samples Engagement's notices waiting for a person,
`engagement.notification.failed_final` and `engagement.notification.needs_person` with their
`.oldest_age`, by `channel` (`createEngagementWorkflowHealthSampler` of
`@fixora/domain-engagement/application`, over Engagement's own tables), the same way.
The table of metrics and the convention later domains follow are in the observability package README.

## Consumer runner (FIX-ID-004)

The worker runs a BullMQ consumer runner beside the dispatcher (`createEventJobWorker` of
`@fixora/platform-queues`; routing in `src/consumers.ts`). Each `event.dispatch` job is validated against
the loaded event contracts, then handed to every consumer registered for its type, each in its own
transaction under `consumeOnce`, with the event's correlation and the event as causation. A final
failure writes `platform.job_failures`; a job that is not a valid dispatched envelope, or is well formed but has no matching row in `platform.outbox_events` (same id, type, version, aggregate and payload), is recorded at once under `event-router` and never applied (Redis is not authoritative). If the failure record itself cannot be written the job is delayed and delivered again, never completed. A type no consumer handles completes with no effect.
Registered consumers: `customer-identity.property-created` (grants the household named in
`PROPERTY_CREATED` access, through the registered schema), the four Customer & Identity erasure consumers
(FIX-ID-006 Part B, ADR-0017: `customer-identity.deletion-due` records an erasure intent; `.deletion-cleared`,
`.deletion-vetoed` and `.deletion-reopened` apply Trust & Risk's decisions; the erasing pass is
owner-cued and unscheduled) and
`trust-risk.safety-escalated` (FIX-RISK-006: one risk finding per `SAFETY_ESCALATED` event, with its audit
row and `RISK_FINDING_CREATED`, in one Trust & Risk transaction).
`AccountDeletionWorkflow` runs on the in-process scheduler; while founder decision OD-0011-2 is
unresolved it publishes nothing and nothing is erased in any environment.
Metrics: `events.consumer.lag`, `events.consumer.failures`, `events.consumer.duplicates`,
`events.consumer.unknown_versions`. Configuration (required, no defaults):
`EVENT_CONSUMER_CONCURRENCY`, `EVENT_CONSUMER_MAX_ATTEMPTS`, `EVENT_CONSUMER_BACKOFF_BASE_MS`,
`EVENT_CONSUMER_BACKOFF_MAX_MS`, `EVENT_CONSUMER_JOB_TIMEOUT_MS`, `EVENT_CONSUMER_JOB_RETENTION_MS`,
`ACCOUNT_DELETION_INTERVAL_MS`, `ACCOUNT_DELETION_RUN_BOUND_MS`. Redis loss is reported by the
existing `/health/ready` Redis check.

### Scheduled work: redispatch of a lost job (FIX-EVT-003B)

Closes the limitation recorded by FIX-ID-004 (plan section 1.11, item N): a job lost from Redis after
the dispatcher marked its outbox row published. The scheduler job `event-redispatch` (every 60 s, run
bound 30 s, pages of 200; engineering constants, no variable) reads the published rows it still
watches (`redispatch_settled_at` null, migration `0022`). A row is owed to a registered consumer that
reads its version and has no `consumeOnce` marker and no open failure record. If a consumer is owed
and Redis no longer holds the job, the stored envelope is published again with the event id as job
id; consumers apply it under `consumeOnce`, so a redelivery of an applied event changes nothing. An
event on two queues is judged one queue at a time (G-OPS-004-7): the AI worker's half of the two
Diagnosis events is done when its finished marker exists (`remote-deliveries.ts`), and only the queue
whose half is owed gets the event again. A row is settled once nothing is owed. A row older than 30 days less the redelivery horizon (the figure
`assertRedeliveryHorizon` checks) is never resent: it is recorded under `job_failures`
(`event-redispatch`, `EVENT_REDISPATCH_EXPIRED`) for an operator check. Redis down: the run reports
`failed` and changes nothing. Log line `event redispatched` (event id, type, consumer, queue, correlation
id; never the payload); metrics `events.redispatch.redispatched`, `events.redispatch.expired`.
A row is deleted by the retention job 30 days after publication whether or not it was settled.

### Scheduled work: finished jobs leave Redis (G-PROD-005-1)

A finished job holds its whole event, the account id included, and may keep it for at most 30 days (owner
decision of 2026-12-24). BullMQ applies `EVENT_CONSUMER_JOB_RETENTION_MS` only when another job of the
queue finishes, so the scheduler job `finished-job-cleanup` (at start, then hourly; run bound 60 s;
engineering constants, no variable) removes from all four queues, the AI worker's included, the completed
and failed jobs that ended more than 29 days ago. The day between is room for a failed run. A job that has
not ended has no limit. Redis down: the run reports `failed` and the next one tries again. Failure records
(`platform.job_failures`) are not touched. The redispatch sweep goes by the consumer markers and the open
failure records, not by the finished job, so removing one makes it send nothing again that was applied or
has an open failure record.

### Scheduled work: monitoring of incoming payment reports (G-PROD-006-5)

Only with a payment provider, so in no environment today. Every 5 minutes `commerce-check-report-arrival` compares the
calls the provider accepted with the last report Fixora accepted. It asks the provider nothing. One record per kind stands
on the list of failed jobs (Operations app, Job failures):

| Job type                        | Code                      | Opened by                                                                           | Closes when                                                                                                 |
| ------------------------------- | ------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `commerce-check-report-arrival` | `PAYMENT_REPORTS_MISSING` | this job, after the wait                                                            | a report is accepted                                                                                        |
| `commerce-refused-reports`      | `PAYMENT_REPORTS_REFUSED` | `fixora-api`, at once, for a correctly signed report refused because of its content | none was refused for 3 days, as long as the provider sends one again, and a report was accepted within them |

`PAYMENT_REPORT_WAIT_MINUTES` is the wait: whole minutes, 10 to 4320, 60 when unset. 60 is a demo value until the owner
decides (OD-W11-22).

### Scheduled work: closing the records of failing browser sign-ins (G-PROD-006-4)

Every 5 minutes `browser-sign-in-closing` closes each `browser-sign-in-<app>` record that nothing renewed for 24 hours (a
demo value, OD-W11-22). `fixora-api` opens and renews them. Closing means that no report came, not that somebody saw a
sign-in work.

### Scheduled work: operator redelivery of one event to one consumer (G-PLAT-EVT-REDELIVER-1)

The sweep never resends an event to a consumer with an open failure record or past its cutoff. An
operator asks for that through the API (`requestEventRedelivery`, recorded in
`platform.event_redeliveries`); the scheduler job `event-redelivery` (run bound max(10 s, twice
`EVENT_CONSUMER_JOB_TIMEOUT_MS`), interval max(15 s, bound + 5 s), pages of 20; no variable of its own)
reads the pending requests oldest first, loads the stored envelope, re-checks its age (from the earlier
of when the event was recorded and published, against the consumer marker window less one hour; no
limit while the marker class is deferred) and calls the router's `redeliver(envelope, consumer)`, which validates the envelope and runs only that consumer
through the same `consumeOnce` path, here, without Redis, bounded by the consumer job timeout
(`FAILED` / `EVENT_CONSUMER_TIMEOUT`). One request's error never stops the others: a database failure
that can pass (`DATABASE_UNAVAILABLE`, `DATABASE_SERIALIZATION_FAILURE`,
`DATABASE_COMMIT_UNKNOWN`) leaves it pending for the next run; before delivery any other database error
finishes it `FAILED` with its code and an unreadable stored row `REFUSED` /
`EVENT_REDELIVERY_UNREADABLE`; after delivery the delivery's outcome is kept. Outcomes, each written to the request:
`DELIVERED`, `ALREADY_APPLIED` (both resolve the consumer's record; an open `event-redispatch` expiry
record is resolved once every reader of the version applied the event), `FAILED` with the code (the
record reopened at attempt 1) or `REFUSED` (`EVENT_REDELIVERY_CONSUMER_UNKNOWN`,
`EVENT_CONTRACT_VIOLATION`, `EVENT_REDELIVERY_EXPIRED`, `EVENT_REDELIVERY_EVENT_NOT_FOUND`,
`EVENT_REDELIVERY_UNREADABLE`). A failed
request is never retried by the job. Log line `event redelivery` (request and event ids, consumer,
correlation id, outcome, code; never the payload or the reason); metric
`events.redelivery.outcomes`. Runbook: `docs/runbooks/event-redelivery.md`.

## What is deliberately not here

- A public health endpoint: the worker has no public ingress (Deployment Manifest section 11). Its
  private health listener (FIX-OBS-001) starts only when `WORKER_HEALTH_PORT` and
  `WORKER_HEALTH_CHECK_TIMEOUT_MS` are set: `GET /health/live` is 200 while the process and its dispatch
  loop are up (a hung loop is not detected: that needs a tick-age bound no source defines); `GET /health/ready` is 200 when the database and Redis answer `ping`
  within the bound (single-flight checks), 503 with each check's outcome otherwise. The listener binds
  every interface, as private networking needs; nothing publishes its port. On Railway Development,
  FIX-DEP-001 (decision D9) checks `/health/ready` on this listener at deploy time, with `PORT` and
  `WORKER_HEALTH_PORT` both 8080 (`deploy/railway/development.json`); there is still no public domain.
- Scheduled jobs other than the retention expiry (Deployment Manifest section 18; reconciliation,
  campaigns and the rest of Initial Deployment Specification section 62), which arrive with their
  owners and reuse the scheduler, and the Operations case for a material failure (Initial Deployment
  Specification section 19).
- Expiry of webhook markers, raw media or audit records: those classes are deferred or not registered
  (see the retention package README). The only stored files this deployable deletes are privacy
  export files (the `privacy-export-cleanup` job).
- Anything of the AI worker: since FIX-DEP-001 it has a placeholder start-up of its own; its AI and media processing still has no owner.

## Tests

`pnpm --filter @fixora/worker test` proves the bootstrap refuses an incomplete configuration, a
retention setting out of bounds or a run bound not shorter than the interval, and an invalid retention
registry, binding or batch budget, each before opening anything, and (`bindings.test.ts`) that each
binding is the export the registry names in its owner package.
`DATABASE_URL=... REDIS_URL=... pnpm --filter @fixora/worker test:integration` is the smoke test: the real bootstrap against the dedicated test database (the bundled migration set
applied through the shared test administration) and a real Redis, two ticks over an empty outbox with
the workflow health sampled without failure, one retention run completed and recorded beside the
dispatcher, a clean stop on the signal, and no secret in any log record; and a stop that arrives
during a gated retention batch, which finishes the batch, records `interrupted` and clears the lease
before the worker closes. CI runs it with the other integration
suites one task at a time.

## Boundaries

- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- It imports domain public contracts, `platform/` capabilities and `packages/` only
  (Repository & Workspace Specification section 6). It never imports a domain repository or
  infrastructure implementation, never writes another domain's tables, and never imports a vendor
  SDK: BullMQ and the Redis client stay behind `@fixora/platform-queues`.
- Dependencies are declared only for what the process actually imports.
