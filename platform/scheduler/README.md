# @fixora/platform-scheduler

The minimal job scheduler of the Fixora worker deployables, delivered by **FIX-DATA-007** for its retention expiry job (decisions D7, D8 and D15 of `docs/implementation/FIX-DATA-007-plan.md`). It runs a small, fixed set of jobs inside an existing worker process: no cron framework, no scheduler service, no queue, no Redis, no trigger endpoint (Initial Deployment Specification sections 62 and 63; Deployment Manifest section 18).

Server-only. Nothing here knows what a job does: a job is a name, an interval, a run bound and a `run` function.

## The job contract

```ts
interface ScheduledJob {
  name: string; // lower-case kebab-case, at most 64 characters
  intervalMs: number; // from the end of one run to the start of the next, 1 to 2^31 - 1
  runBoundMs: number; // how long one run may take; the lease lasts twice this
  run(context: JobRunContext): Promise<JobRunResult>;
}
```

A run is given `context.signal` (aborts when the scheduler stops), `context.correlationId` (fresh for every run), `context.runBoundMs` and `context.boundReached()`. A job checks the signal and the bound **between** its units of work, finishes the unit in progress, and returns `interrupted`. It resolves with `{ outcome, summary }`: `outcome` is `succeeded`, `partial`, `failed` or `interrupted`; `summary` is JSON with counts and stable codes only, never a key, identifier or payload of the work done. A job that rejects, or resolves with anything else, is recorded `failed` with the stable code of the error (`AppError.code`, otherwise `UNKNOWN`), never its message.

## The loop

`createScheduler({ database, logger, telemetry, jobs }).run(signal)`:

- runs every job as soon as it is called, then each again `intervalMs` after its **previous run ended**, so one process never runs a job twice at once and a long run delays the next instead of piling up;
- on each tick, takes the job's lease (below). When another instance holds it, the tick is **skipped**, counted in `scheduler.ticks.skipped` and logged at `debug`; when the lease cannot be read (the database is down), the tick is skipped and logged at `error`;
- runs the job inside `runWithContext` with a fresh correlation id and the `job` name, so every log line, metric and audit record of the run carries that correlation;
- records the outcome, the summary and the end in the job's run-state row and releases the lease by its token, then logs one `scheduled job finished` line (job, outcome, duration, summary; `info`, or `warn` for `partial` and `failed`);
- never rejects: a failing job, a failing run-state write and a failing log or telemetry call are each contained, and the loop goes on;
- on abort: starts no new tick; a run in progress is given the signal, finishes its unit of work and is recorded (normally `interrupted`); `run` resolves only after every lease has been released, so a bootstrap closes its handles after it.

`scheduler.tick(name)` runs one tick of one job outside the loop (tests).

## Run state and the lease (decision D7)

`platform.scheduled_jobs` (migration `0011_platform-retention.sql`, owner `platform`) holds one row per job: `job_name` (kebab-case CHECK), `lease_token` and `lease_expires_at` (null together), `last_started_at`, `last_finished_at`, `last_succeeded_at`, `last_outcome` (`running`, `succeeded`, `partial`, `failed`, `interrupted`), `last_summary` (jsonb) and `last_correlation_id`.

- **Acquire** (`acquireJobLease`): insert the row if absent (`ON CONFLICT DO NOTHING`), then one conditional `UPDATE` that sets a fresh token, `lease_expires_at = now() + 2 x runBoundMs`, `last_started_at`, `last_outcome = 'running'` and the correlation, only `WHERE lease_expires_at IS NULL OR lease_expires_at <= now()`. One row back means acquired. Two instances racing for the row serialise on it, and the second re-checks the condition after the first commits, so exactly one runs.
- **Finish** (`finishJobRun`): one `UPDATE ... WHERE lease_token = $token` that records the outcome, summary and `last_finished_at`, moves `last_succeeded_at` only on `succeeded`, and clears the lease. A run whose lease expired and was taken by another instance writes nothing (`recorded: false`).
- The lease is a row, not a held lock: no pooled connection is pinned for a run, a Redis outage cannot stop a job, and a crashed run frees the job when its lease expires (twice the run bound). A crashed run's row stays `running` until the next acquisition overwrites it; the age of `last_succeeded_at` shows it.
- Correctness never depends on the lease alone: the retention job's operations are idempotent and skip locked rows.

The times are on the database clock. `readJobRunState(tx, name)` returns the whole row for an operator or a test.

### Retention of the run-state table (decision D15)

`platform.scheduled_jobs` is **not** a retention class: it holds one row per scheduled job, overwritten on every run, so it cannot grow. Its summaries hold counts and stable codes only. FIX-DATA-007 records this as the reason it has no registry entry.

## Metrics (decision D11)

| Name                         | Kind      | Unit | Labels           | Meaning                                                                                                |
| ---------------------------- | --------- | ---- | ---------------- | ------------------------------------------------------------------------------------------------------ |
| `scheduler.ticks.skipped`    | counter   | `1`  | `job`            | ticks that did not run because another instance held the lease                                         |
| `scheduler.run.duration`     | histogram | `ms` | `job`, `outcome` | duration of one run                                                                                    |
| `scheduler.last_success.age` | gauge     | `ms` | `job`            | time since the last succeeded run, read from the row on every tick of every instance; absent until one |

Labels are closed sets: a registered job name and one of the four outcomes. No threshold lives in code; alerting on a missed run or a stale success is an operational decision (OD-DATA-007-01). Until a telemetry vendor is chosen the records reach the `debug` log (FIX-OBS-002).

## Boundaries

- No schedule expression, calendar or time of day: an interval from the end of the previous run.
- No retry inside a tick: the next tick is the retry.
- No job-specific state: a job keeps what it needs in its own tables (the retention job uses `platform.job_failures` for its failing classes).
- Composition lives in the deployable: `fixora-worker` creates the scheduler beside the outbox dispatcher and waits for both on shutdown (`apps/worker/src/bootstrap.ts`). It runs two jobs: `retention-expiry` (FIX-DATA-007) and, since FIX-RISK-004, `policy-effective-date-activation` of Trust & Risk, each under its own lease row.
