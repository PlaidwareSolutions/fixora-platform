# FIX-DATA-007 - Retention registry and scheduled expiry job

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 02 of 21  
**Priority:** P0  
**Owner:** data  
**Participating domains:** none in Wave 1. Diagnosis & AI registers raw diagnosis media in Wave 2 (FD-14 statement 5); later domains register their own data classes the same way.  
**Client applications:** none  
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-API-003, FIX-EVT-003, FIX-ID-001, ADR-0012 Role vocabulary  
**Required reading:** FD-14 Data Retention, Deletion and Media Consent (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), Data Architecture Specification (sections 9, 12, 13, 25), Initial Deployment Specification (sections 60, 62, 63), Deployment Manifest (section 18), ADR-0012 Role vocabulary (the system-actor registry; accepted on 2026-11-02), `apps/worker/README.md`, `platform/idempotency/README.md`, the FIX-API-003, FIX-EVT-003, FIX-EVT-004 and FIX-DATA-006 implementation records

## Business Objective

Make the technical retention windows of FD-14 statement 8 real. Today nothing expires: HTTP idempotency keys are kept "unlimited for now" (`docs/implementation/FIX-API-003-plan.md` decision D6), delivered outbox rows and resolved failure records are never removed, and `expires_at` is null on every row of `platform.idempotency_records`. FD-14 statement 8 sets the windows and supersedes D6; follow-up F-2 asks for one clean-up requirement. This is it.

The requirement delivers two things:

1. A **retention registry**: one source-controlled list of data classes, each with its owner, its window, the decision that set the window, its classification and the owner's expiry operation. A later class, such as raw diagnosis media at one year (FD-14 statement 5, Wave 2), is added by registering it, with no change to the job.
2. A **scheduled expiry job** in `fixora-worker` that runs each active class's expiry operation on an interval, in bounded batches, with lock protection, run records, audit, metrics and failure visibility (Initial Deployment Specification sections 62 and 63; Deployment Manifest section 18).

The first class registered is HTTP idempotency keys at 30 days. Delivered outbox rows (30 days after delivery) and resolved job failure records (one year) are registered in the same requirement, because FD-14 F-2 assigns them to it and their windows are decided. Consumer and webhook duplicate-check markers are registered as deferred, because FD-14 makes their 30 days conditional on a redelivery horizon no source has yet bounded.

The worker has no scheduler and no consumer runner (`apps/worker/README.md`, "What is deliberately not here"). FIX-DATA-007 owns the minimal scheduler it needs. It does not build the consumer runner, which belongs to FIX-ID-004.

## User / Actor

- **System actor `retention-expiry`** (ADR-0012, system-actor registry, `kind: job`): the actor of every audit record the job writes. It is not a principal and does not pass through `authorize`.
- **Operator / engineering lead:** reads the run records, metrics, logs and failure records; changes a window only through a reviewed change to the registry that cites a founder decision.

## Preconditions

- The Wave 1 entry gates in `docs/execution/wave-1/execution-sequence.md` hold, including gate 3: ADR-0012 is accepted. This requirement writes the system actor `retention-expiry`, which ADR-0012 assigns to it.
- FIX-ID-001 is DONE: it created the system-actor registry (path, schema and the `anonymous` entry) and the actor checks in `recordAuditEvent` and `outbox.append`, and it fixed the migration layout. This requirement appends only its `retention-expiry` entry.
- FIX-DATA-002 (migration layout and ledger), FIX-DATA-003 (transactions), FIX-API-003 (HTTP idempotency store) and FIX-EVT-003 (dispatcher, `platform.job_failures`, the worker process) are DONE on `main`.
- FD-14 is DECIDED (2026-11-01). Its statement 8 is the only source of the windows used here.
- No new deployable, database, queue technology or domain ownership is introduced.

## Trigger

- **Build:** begins when this requirement reaches sequence position 02, FIX-ID-001 has merged and the entry gates hold. It may then run alongside the first requirements of lanes B and C (execution sequence, "Parallel Lanes").
- **Runtime:** the scheduler fires the expiry job every configured interval while `fixora-worker` runs, and once shortly after start.

## Primary Flow

1. The worker loads and validates its configuration, including the scheduler section. A missing or malformed variable refuses start-up, as for the outbox settings.
2. The worker validates the retention registry at start-up. An invalid registry refuses start-up (Business Rules below).
3. On each tick the scheduler takes the job's lock. If another replica holds it, the tick is skipped and counted, not queued.
4. The job records a run start in the run-state record with a new correlation identifier.
5. For each active class, in registry order, the job calls the owner's expiry operation with the cutoff (database clock minus the class window), the batch size and the `retention-expiry` actor.
6. The owner's operation deletes at most one batch of rows past the cutoff, in one transaction, using an index. In the same transaction it writes one audit record with the class, the cutoff, the window, the source decision and the count deleted. It never writes an identifier, key or payload of a deleted row to the audit record or the log.
7. The job repeats step 5 for the class until a batch deletes fewer rows than the batch size or the per-run batch limit is reached. Rows left over wait for the next run and show in the overdue metric.
8. The job records the run's outcome, per-class counts and duration in the run-state record, emits metrics, logs one summary line, and releases the lock.

## Alternative Flows

- **Nothing to expire:** the run deletes nothing, writes no audit record, and still records a successful run.
- **Per-run batch limit reached:** the run ends successfully with rows left; the overdue metric shows them and the next run continues.
- **Lock held by another replica:** the tick is skipped; the skip is counted and logged at debug.
- **Deferred class:** listed in the registry with its reason and blocking decision; the job never calls an operation for it and reports it as deferred at start-up.
- **Stop signal during a run:** the job finishes the batch in progress, does not start another, records the run as interrupted and releases the lock before the worker closes its handles.
- **Idempotent HTTP request whose stored record is past `expires_at` but not yet deleted:** handled as a first request; the stale record is replaced in the same transaction. The window does not depend on when the job last ran.

## Failure Flows

- **Database unavailable or a statement fails:** the batch's transaction rolls back with its audit record. The run records the class as failed with the stable error code, opens or updates a `platform.job_failures` record for the job, and continues with the next class. The next successful run resolves the failure record.
- **One class fails:** other classes still run. The run outcome is `partial`.
- **Invalid registry or configuration:** the worker refuses to start with the standard findings, never a value, as for the existing sections.
- **An expiry operation is called by any actor other than `retention-expiry`:** it refuses before any statement (ADR-0012, "System-actor registry": the operation names the system actors that may invoke it).
- **Run exceeds its bound:** no new batch starts after the bound; the run records `interrupted`. The bound is a configured value, not a code constant.
- **Repeated failure:** visible through the open failure record, the failure counter and the age of the last successful run. No alert threshold is set here (Open Decisions).

## Owned / Referenced Entities

Owned by the platform data capability (this requirement):

- The retention registry and its validation.
- The scheduler loop and the expiry job in `fixora-worker`.
- A run-state record per scheduled job in the `platform` schema (table name a Phase 1 decision): job name, last start, last successful end, last outcome, per-class counts, correlation identifier.

Referenced, owned by Wave 0 platform packages and changed only through their own code:

- `platform.idempotency_records` (`@fixora/platform-idempotency`, FIX-EVT-004, FIX-API-003, FIX-API-005).
- `platform.outbox_events` (`@fixora/platform-outbox`, FIX-EVT-002, FIX-EVT-003).
- `platform.job_failures` (`@fixora/platform-outbox`, FIX-EVT-003).
- `platform.audit_events` (`@fixora/platform-audit`, FIX-SEC-003): written, never expired.
- The system-actor registry (ADR-0012, under `contracts/schemas/`): the `retention-expiry` entry.

## State Transitions

No business state machine. Infrastructure states:

- **Run:** `running` -> `succeeded` | `partial` | `failed` | `interrupted`. Only one run per job holds the lock at a time.
- **Registry class:** `active` or `deferred`. A class moves from `deferred` to `active` only by a reviewed registry change that names the decision which satisfied its condition.
- **Job failure record of the job:** `open` on a failed class, `resolved` on the next success; `resolved_at` is set on resolution and cleared if it reopens.
- **HTTP idempotency record:** gains `expires_at` = `created_at` + 30 days when written; deleted after it.

## Business Rules / Invariants

- Every active class cites the founder decision that sets its window (FD-14 statement and line). A class without a decided window cannot be active. No window is a code constant outside the registry, and no window comes from an environment variable.
- The windows registered by this requirement are exactly FD-14 statement 8:
  - HTTP idempotency keys: 30 days from creation. Supersedes FIX-API-003 D6 ("unlimited for now").
  - Delivered outbox rows: 30 days after `published_at`. Unpublished and parked rows never expire, whatever their age ("do not delete failed events to clear a queue", migration `0005`).
  - Resolved job failure records: one year after resolution. Open records never expire.
  - Consumer duplicate-check markers (`event-consumer:*`) and webhook receipt markers (`webhook:*`): deferred. FD-14 sets 30 days only "provided the dispatcher's redelivery horizon is shorter: a marker must outlive the last possible redelivery of its event". No horizon is bounded today, so these rows keep `expires_at` null and are never deleted by this requirement.
- The job never deletes a row itself. Each class's expiry operation belongs to the package or domain that owns the table, so no cross-domain or cross-package table write happens (Constitution section 3; no repository import across owners).
- A class whose data can be under a legal or claim hold checks the hold inside its own expiry operation. FD-14 names a hold only for raw diagnosis media (statement 5). The job provides no hold mechanism; hold mechanics are Trust & Risk's (FD-14 F-6, FIX-RISK-001).
- Deletion is idempotent: running a class twice with the same cutoff deletes nothing the second time. Correctness never depends on the lock or on timing (Constitution section 10.6).
- Every scan is index-bounded and every batch is size-bounded (Initial Deployment Specification section 63).
- `platform.audit_events` is never expired (FD-14 statement 3; retention period open as F-3).
- Redis is not used for any record of what was deleted or when.

## Policy Decisions

- The windows are founder decisions (FD-14 statement 8), recorded once in the registry with their source. They are not Trust & Risk policies and not configuration. Changing a window needs a founder decision and a reviewed registry change.
- Operational values (interval, batch size, per-run batch limit, run bound) are required configuration with no default, like the six `OUTBOX_DISPATCH_*` settings. They are engineering values, not founder thresholds.
- "One year" and "30 days" are read in UTC by the database clock. Whether "one year" is a calendar year or 365 days is a Phase 1 engineering reading, recorded in the plan.
- Missed-execution and backlog alert thresholds are not set here (Initial Deployment Specification section 48; observability package convention: "No threshold in code").

## Authorization

- **Actor:** system actor `retention-expiry` (ADR-0012 R4 and the system-actor registry).
- **Permission:** none; no principal and no `authorize` call. Each expiry operation names the system actors allowed to invoke it, which is only `retention-expiry`.
- **Resource relationship:** none; the job acts on platform technical records.
- **Negative cases:** an expiry operation invoked with another system actor, a `user` actor or an `anonymous` actor is refused before any statement. No HTTP route, admin endpoint or manual trigger is added; the worker has no public ingress.

## API Contracts

- **Method/path:** none added or changed.
- **Request / Response / Errors:** unchanged.
- **Idempotency:** the stored-key window changes from unlimited to 30 days. Where the API contract and the idempotency package README describe idempotent behaviour, they state that a key is honoured for 30 days from its first use (FD-14 statement 8), after which the same key is treated as new. No path, schema or error code changes; `pnpm contracts:validate` stays green.
- **Expected version/concurrency:** not applicable.

## Events Published

- **Event:** none. Expiring technical records states no business fact; no canonical event is registered or published.
- **Outbox required:** no.

## Events Consumed

- **Event:** none. The consumer runner is FIX-ID-004's.

## Background Jobs

- **Job:** `retention-expiry` (name a Phase 1 decision), run by the minimal scheduler in `fixora-worker`.
- **Scheduler scope:** one in-process interval loop that runs registered scheduled jobs, with lock protection, run records, metrics and clean shutdown. It is not a cron framework, not a separate service (a dedicated scheduler service needs operational evidence and an ADR: Deployment Manifest section 18; Constitution section 31) and not a BullMQ queue. It runs alongside the dispatcher loop and the health sampler; a failure in one does not stop the others.
- **Queue:** none. The job runs in-process; BullMQ is not used.
- **Retry:** a failed class is retried on the next run; no in-run retry.
- **Timeout:** a configured run bound; no new batch starts after it.
- **Dead-letter/Ops:** a failed class opens or updates a `platform.job_failures` record (job type and job id naming the job and class; exact values a Phase 1 decision), resolved on the next success. The Operations case for a material failure arrives with the Operations domain.

## Data Changes

- **Owner schema:** `platform`. Migrations follow the layout FIX-ID-001 decided (finding M2), numbered after the latest migration on `main`. FIX-DATA-007 does not define the layout.
- **Tables:**
  - A new run-state table for scheduled jobs.
  - `platform.job_failures`: add `resolved_at timestamptz` (expand only). Rows already resolved are backfilled with the migration time, so none expires earlier than one year after the migration.
  - `platform.outbox_events`: no column change. The immutability trigger is unchanged; `DELETE` is already permitted.
  - `platform.idempotency_records`: no column change. `@fixora/platform-idempotency` sets `expires_at` on every new `http:` record. Existing `http:` rows with a null `expires_at` are brought under the window (by migration backfill or by the class operation; Phase 1 decides, keeping one source for the 30 days).
- **Indexes:** a partial index on `outbox_events (published_at) WHERE published_at IS NOT NULL`; a partial index on `job_failures (resolved_at) WHERE status = 'resolved'`; the existing `idempotency_records_expires_idx` serves HTTP keys. Locking risk of each `CREATE INDEX` on the current table sizes is stated in the plan.
- **Backfill:** as above; no destructive same-deploy change. The migration validates with `pnpm db:validate` and runs on PostgreSQL 16 in CI; nothing in it is specific to a PostgreSQL major (Railway runs 18, `docs/implementation/FIX-DEP-001-plan.md`).
- **Retention/classification:** each class records its Data Architecture section 9 classification in the registry; Phase 1 proposes them (for example, HTTP records and outbox payloads may hold customer data and are at least CONFIDENTIAL). The run-state table holds counts and times only, INTERNAL. Its own retention is a registry entry or recorded as a gap with a reason.

## R2 Objects

- **Prefix / Classification / Upload/read authorization:** none in this requirement.
- **Retention:** raw diagnosis media (one year after the job closes, FD-14 statement 5) is registered in Wave 2 by its owning domain, through its own operation and the storage adapter. The storage adapter never deletes today (`docs/implementation/FIX-DATA-006-plan.md` D9); adding deletion is that Wave 2 requirement's work.

## Redis Usage

- **Queue/cache/lock only:** none required. If Phase 1 chooses the lease lock of `@fixora/platform-queues` (FIX-DATA-005) for duplicate-run protection rather than a PostgreSQL lock, it uses the `lock` purpose of the namespace scheme with a TTL longer than the run bound.
- **TTL:** set by the run bound if a lease is used.
- **Authoritative?** No. Losing Redis never loses a run record or causes a wrong deletion.

## Idempotency

- Re-running a class with the same cutoff deletes nothing more. A run interrupted after some batches leaves a consistent state: each committed batch carries its audit record, and the next run continues.
- HTTP idempotency semantics under the window: a request reusing a key within 30 days is replayed or refused exactly as FIX-API-003 defines; after 30 days, or once the record is past `expires_at`, the same key starts a new operation.

## Concurrency

- At most one run of the job at a time across worker replicas (Initial Deployment Specification section 63, "leader/lock protection"). Mechanism (PostgreSQL advisory or row lock, or the Redis lease lock) is a Phase 1 decision; correctness does not depend on it.
- Deletion skips rows locked by an in-flight transaction (for example `FOR UPDATE SKIP LOCKED` in the batch selection), so the job never waits on, or deletes from under, an idempotent request, a dispatch tick or an operator retry in progress.
- The HTTP store's replacement of an expired record runs under the same advisory lock FIX-API-003 already takes for that key.

## Audit Requirements

- One `platform.audit_events` record per committed batch that deleted at least one row, in the same transaction as the deletion: `actor_type` `system`, `actor_id` the `retention-expiry` registry UUID, an action naming retention expiry, `resource_type` the data class, and a summary of the count, cutoff, window and source decision. No key, identifier, payload or personal data of a deleted row.
- Runs that delete nothing write no audit record; the run-state record covers them.
- Audit records are never expired by this job (FD-14 F-3 open).

## Observability

- **Logs:** one info line per run (job, outcome, per-class counts, duration, correlation identifier); one warning per failed class with the stable error code; start-up lists active and deferred classes. No row content, key or identifier.
- **Metrics** (names final in Phase 1, following the observability package convention, bounded labels only):
  - counter of rows expired, labelled by data class;
  - counter of class failures, labelled by data class and error code;
  - counter of skipped ticks (lock held);
  - run duration;
  - gauge of time since the last successful run;
  - gauge of the age of the oldest overdue row per class (index-served).
- **Trace/correlation:** each run has its own correlation identifier, written to the run-state record, the audit records and the logs.
- **Business health:** missed executions are visible through the run-state record and the last-success gauge (Initial Deployment Specification section 63). Telemetry reaches the `debug` log until a vendor is chosen, as for the existing worker metrics.

## Security / Privacy

- Shortens how long stored response bodies and identities in HTTP records are kept: the privacy gap recorded by FIX-API-003 (`platform/idempotency/README.md`, "Data kept") is closed for new and existing records. The README and the FIX-API-003 caveat are updated.
- Delivered outbox payloads are removed 30 days after delivery.
- No secret is read beyond the existing database (and, if chosen, Redis) connection. No new credential.
- Expired rows can survive in database backups and come back after a restore. Because expiry is time-based, the next run removes them again, so these classes need no deletion log. Backups in general stay under OD-DATA-006-05 (Open Decisions).
- Account deletion (FD-14 statement 2) is not implemented here; it belongs to Customer & Identity and Home Intelligence.

## Offline Behavior

Not applicable; no client.

## Realtime Behavior

Not applicable; no stream or notice.

## Ops Fallback

- A failed class is visible as an open failure record, a failure count and a growing last-success age; the operator fixes the cause and the next run catches up in bounded batches.
- No direct-database deletion by an operator; a manual run, if ever needed, is a redeploy or restart of the worker, which runs the job once at start.
- Stopping expiry for a class is a reviewed registry change marking it deferred with a reason, or a rollback. There is no environment switch that silently disables a founder-decided retention.

## Feature Flags

None. No database-backed flag store exists in Wave 1, and a flag must not replace a retention obligation (Constitution section 13).

## Acceptance Criteria

- [x] AC-01: The registry lists HTTP idempotency keys (30 days), delivered outbox rows (30 days after delivery) and resolved job failure records (one year) as active, each with owner, FD-14 statement 8 as source, classification and expiry operation; consumer and webhook markers are listed as deferred with their condition and blocking decision.
- [x] AC-02: The worker refuses to start, with a finding and no value, when the registry has a duplicate class, an active class without a cited decision or operation, a non-positive window, or a deferred class without a reason (unit tests per case).
- [x] AC-03: The worker refuses to start when a scheduler variable is missing or malformed; `.env.example`, `apps/worker/.env.example` and `deploy/railway/development.json` and `staging.json` name the new variables with no secret.
- [x] AC-04: Against PostgreSQL, an `http:` record older than 30 days is deleted; one younger is kept; consumer (`event-consumer:*`) and webhook (`webhook:*`) records of any age are kept with `expires_at` still null.
- [x] AC-05: Every new HTTP idempotency record has `expires_at` = `created_at` + 30 days, and existing `http:` records with a null `expires_at` come under the same window, with the 30 days defined in one place.
- [x] AC-06: An idempotent request whose stored record is past `expires_at` but not yet deleted runs as a first request and replaces the record; within the window, replay and conflict behave exactly as before (FIX-API-003 tests still pass).
- [x] AC-07: A published outbox row older than 30 days after `published_at` is deleted; a younger one is kept; unpublished and parked rows of any age are kept.
- [x] AC-08: A resolved failure record older than one year after `resolved_at` is deleted; an open one of any age is kept; `retryParked` sets `resolved_at`, and a reopened record clears it.
- [x] AC-09: Each committed batch that deletes rows writes exactly one audit record in the same transaction, with actor `system` / `retention-expiry` and counts only; a failed batch leaves neither deletions nor audit; a run that deletes nothing writes no audit record.
- [x] AC-10: No batch deletes more than the configured batch size and no run exceeds the configured batch limit; leftover rows are deleted by the next run and show in the overdue metric meanwhile.
- [x] AC-11: Two worker instances against one database never run the job concurrently; the second skips and counts the skip; deleting the same rows twice changes nothing.
- [x] AC-12: A failing class records `partial`, opens or updates a `platform.job_failures` record and does not stop the other classes; the next successful run resolves the record.
- [x] AC-13: An expiry operation called with any actor other than `retention-expiry` is refused before any statement.
- [x] AC-14: The run-state record holds start, end, outcome, per-class counts and correlation for every run; the metrics listed under Observability are emitted with bounded labels only; no log line or audit record contains a key, identifier or payload of a deleted row.
- [x] AC-15: The worker smoke test runs the dispatcher and the scheduler together and stops both cleanly on the signal; a stop during a run finishes the current batch, records `interrupted` and releases the lock.
- [x] AC-16: Adding a test-only data class to the registry makes the job expire it with no change to the job or scheduler code.
- [x] AC-17: Migrations apply after `0005`, pass `pnpm db:validate`, and leave the outbox immutability and audit append-only triggers unchanged (existing tests pass).
- [x] AC-18: `platform/idempotency/README.md`, `apps/worker/README.md`, `platform/outbox/README.md` and the API contract text state the windows; FIX-API-003 D6's "unlimited" is recorded as superseded by FD-14 statement 8; FD-14 F-2 is recorded as delivered except the deferred markers.
- [x] AC-19: Applicable root checks are green and the completion report records files, tests, configuration, security and observability evidence and the open decisions below.

## Unit Tests

- Registry validation: each refusal of AC-02, and an accepted registry.
- Cutoff computation per class and the UTC reading of the windows.
- Scheduler: interval, run at start, no overlapping runs in one process, skip on held lock, stop on signal, run bound.
- Configuration section: refusal on each missing or malformed variable.
- Expiry operation actor check (AC-13).
- Metric names and labels stay within the bounded sets.

## Integration Tests

Against the dedicated test PostgreSQL (and Redis only if a Redis lease is chosen), one suite at a time as CI runs them:

- AC-04 to AC-12 and AC-16 with rows inserted at controlled ages relative to the database clock.
- The FIX-API-003 idempotency suite with expiry (AC-06).
- The worker bootstrap smoke test with the scheduler (AC-15).
- Migration application and ledger (AC-17).

## Contract Tests

- The registry is consistent: unique class identifiers, every active window traced to FD-14 statement 8, deferred classes carry their reason.
- The system-actor registry holds `retention-expiry` with a fixed UUID and `kind: job` (ADR-0012 contract tests).
- `pnpm contracts:validate` and `pnpm events:validate` unchanged and green.

## E2E Tests

None in CI beyond the worker smoke test. After merge, the smoke check of `scripts/railway/smoke.mjs` runs for Development and Staging (operating model section 7), because `apps/worker` is a deployable.

## Failure Tests

- Database failure during a batch: rollback with its audit record, failure record opened, other classes run, next run resolves (AC-12).
- Statement failure inside one class's operation does not leave a committed partial batch.
- Invalid registry and invalid configuration refuse start-up (AC-02, AC-03).
- A wrong actor is refused (AC-13).
- Unpublished, parked, open-failure, consumer-marker and webhook-marker rows survive a run at any age (AC-04, AC-07, AC-08).

## Out of Scope

- The consumer runner and consumer-side failure records (FIX-ID-004).
- Expiry of consumer and webhook markers until their redelivery horizon is bounded.
- Raw diagnosis media and any R2 deletion (Wave 2, FD-14 statement 5).
- Account deletion, privacy export and the identity-link erasure (Customer & Identity, Home Intelligence; FD-14 statements 2 and 3).
- Legal and claim hold mechanics (FIX-RISK-001 to 005, FD-14 F-6). Every Wave 1 class is a `platform` technical record, not domain data that can be held, so no Wave 1 class asks the Trust & Risk hold query. A later class over domain data asks it first (ADR-0011, "Retention expiry"), and the requirement that registers it depends on the hold query.
- Policy decision records and versions: nothing in `risk` is purged until OD-0010-2 is decided (ADR-0010 Consequences).
- Audit record retention or purge (FD-14 F-3).
- Retention of property documents, other media classes, observability data and device data (FD-14 F-4).
- Backup retention and post-restore deletion (OD-DATA-006-05).
- Alert thresholds and routing; a telemetry vendor.
- A general cron framework, a scheduler service, an operator trigger endpoint, a database-backed feature-flag store.
- Event registry `retention_class` values (each owning domain as it registers events).

## Open Decisions

Founder, legal and vendor items this requirement meets. None blocks the requirement; each blocks only what is named.

| ID | Decision | Owner | Blocks |
|---|---|---|---|
| FD-14 consequences table, "Consumer and webhook dedupe markers"; open decision recorded in the FIX-EVT-004 implementation record | The redelivery horizon a consumer marker must outlive. FD-14 grants 30 days only if the horizon is shorter. Nothing bounds it today: the consumer runner, whose attempts and retries set it, does not exist yet. The outbox dispatcher does not resend a row once it is published, so the runner sets the horizon | Engineering: FIX-ID-004 states the horizon and activates the class by a registry change | Activating the consumer-marker class |
| FD-14 consequences table; no webhook provider chosen (Constitution section 33; FD-11 open, as the FIX-API-005 record notes) | The provider's redelivery horizon for webhook receipt markers | The requirement that binds the first webhook provider | Activating the webhook-marker class |
| FD-14 F-3 | Legal minimum retention of audit records | Founder with counsel and a CPA | Any audit expiry (none here; audit rows written by this job are kept) |
| FD-14 F-6 | When a legal or claim hold applies | Founder with counsel; mechanics in FIX-RISK-001 to 005 | Classes whose data can be held (raw media, Wave 2); none registered here |
| OD-DATA-006-05 | How long backup copies may live and what must happen after a restore | Founder with counsel (new FD-14 follow-up), before beta or production | Nothing here: time-based expiry re-applies itself after a restore |
| OD-DATA-007-01 (IDS section 48; observability package convention) | Missed-run and overdue alert thresholds and routing | Owner (operational decision) | Alerts only; metrics are emitted without thresholds |
| OD-DATA-007-03 | A dated F-2 status line on the FD-14 record | Founder | Nothing |

The system-actor registry is FIX-ID-001's shared contract (ADR-0012: "created by FIX-ID-001"). This requirement appends the `retention-expiry` entry and changes nothing else in it.

No hold dependency: this requirement registers no class that can be held (Out of Scope), so it asks no hold query and does not depend on FIX-RISK-002 (ADR-0011, "Retention expiry" and Consequences). The requirement that registers the first holdable class adds the hold check and takes that dependency.

Delegated to Phase 1 (engineering, recorded in the plan's decision list): package placement of the registry and scheduler (a new `platform/` package or an existing one), the run-state table name and columns, the lock mechanism, the job and class names, the metric names, the variable names and their Development and Staging values, the backfill mechanism for existing `http:` rows, and the reading of "one year".

## Definition of Done

- [x] Acceptance criteria pass, each mapped to a test or evidence in the plan record.
- [x] Architecture rules satisfied: no cross-package or cross-domain table write; no window outside the registry; no vendor; no new deployable, database or queue.
- [x] Migrations tested and validated (`pnpm db:validate`, integration suite).
- [x] Contracts updated: idempotency window text, system-actor registry entry, environment examples and Railway manifests.
- [x] Applicable lint, format, typecheck, architecture, unit, integration, contract, migration and build checks pass on the PR head commit.
- [x] Observability added: run records, metrics, logs, failure records.
- [x] Failure and Ops behaviour implemented and tested.
- [x] Docs updated: package READMEs, `apps/worker/README.md`, `platform/README.md`, `docs/implementation/FIX-DATA-007-plan.md` with decisions and evidence.
- [ ] Progress report updated on the branch and republished after merge; smoke check passed on Development and Staging after merge. Not yet proven: the report row is updated on the branch (IMPLEMENTED / AWAITING MERGE), but the republish and the smoke check (ledger `0011` on Development and Staging) can only happen after the merge, in the reconciliation.
- [x] No hidden architecture, founder, legal or commercial decision was introduced.
