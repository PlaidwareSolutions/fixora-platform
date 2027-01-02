# PostgreSQL restore (with Redis)

**Owner:** recovery (FIX-DATA-006). **Record:** `docs/implementation/FIX-DATA-006-plan.md` (D1, D8, D10).
**Applies to:** every environment. In Production every step is the owner's, and none can be run yet: it
waits for FIX-DEP-003 (the Production project) and for FIX-PROD-001 (the Production backup restore drill);
see "In Production". **Last drilled:** only path C into a scratch copy beside the database, on Development and
Staging, 2026-11-01, five small tables (the drill log of `restore-drill.md`). A provider backup and a restore of
a live database were never drilled, in any environment (FIX-PROD-001). **Escalation:** the platform on-call role; person not named (FD-15,
OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6:
destructive data operations, new infrastructure, accepting data loss).

This runbook says what restoring the PostgreSQL system of record means for Fixora, which paths
exist, what must happen after any restore, and which steps need the owner. It is rehearsed by the
restore drill (`docs/runbooks/restore-drill.md`).

## Symptom

The database runs, but what it holds is damaged, missing or older than it should be; or it does not start any
more and its volume is lost. A database that only does not answer is `postgresql-unavailable.md`: nothing is
restored for that.

## Detection

| Signal | Where |
| --- | --- |
| The database does not start, and its own log names damaged files or a missing volume | the `postgres` service's log in Railway |
| A backend refuses to start with `DATABASE_SCHEMA_MISSING`: a schema that every database has is not there | service logs |
| `DATABASE_MIGRATION_DRIFT` although nobody released: the list of applied migrations was changed or belongs to another build | `migrate --plan`, or the pre-deploy step of `fixora-api` |
| Staff or customers report records that were there and are gone | Operations; check first that they were not deleted as asked (`account-erasure.md`) |
| Alert | **none yet** (OD-W11-22: also for a backup that failed). Damage that no service reads is found by people only |

## First five minutes

1. Note the UTC time now, and the last time at which the data was known to be right. That decides which backup
   is of use.
2. Make sure it is not a bad release: `bad-deployment-rollback.md`. Restoring does not repair a release.
3. **[owner]** Decide whether the services are stopped, so that nothing more is written on top of the damage.
4. Do not restart, recreate or empty the database or its volume. It may be the only copy left.

## Current posture (owner answers of 2026-11-01)

| Item                                      | Position                                                                                                                                                                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider backups, point-in-time recovery  | **None** in Development or Staging (OD-DATA-006-02). Both hold synthetic data that the migrations can rebuild. Declared in each manifest's `recovery` block and held by the rule `RAILWAY_RECOVERY`; `verify` does not read it live.     |
| "Backups are configured" (IDS item 16)    | Met at Production (OD-DATA-006-02): FIX-DEP-003 and FIX-PROD-001.                                                                                                                                                                        |
| RPO, RTO, backup frequency and retention  | **Not set.** Set in the production-readiness specification (`docs/05-platform/production-readiness-specification.md`) from the restore times FIX-PROD-001 measures (OD-DATA-006-03). The drill's logical restore duration is context, not an RTO measurement. No step here compares against a target. |
| Backup encryption                         | Nothing accepted; decided when backups are turned on and a provider source for their encryption exists (OD-DATA-006-06).                                                                                                                 |
| Deleted data surviving in backups         | Open: the founder adds an FD-14 follow-up before beta (OD-DATA-006-05). See "Open gap" below.                                                                                                                                            |

## Rules that hold for every restore

- **Staging holds synthetic data only.** Never restore into Staging a backup or dump that did not
  come from Staging itself. A restore of a non-synthetic backup into Staging ends the owner's
  acceptances OD-DEP-002-01 and OD-DEP-002-02 (`deploy/railway/README.md`).
- **Nothing crosses environments.** No dump or backup moves between Development and Staging, and none
  is copied to an operator's machine.
- **No new resource without the owner.** Each project has exactly ten services (FIX-DEP-001 D2); an
  eleventh is reported by `verify` as `RAILWAY_SERVICE_SET`. No TCP proxy on `postgres` or `redis`
  (FIX-DEP-001 D3), ever, not even to restore.
- **Template orphans.** `scripts/railway/apply.mjs` adopts and renames any service called `postgres`
  or `postgres-<digits>`, in any letter case, that the manifest does not manage (`templateOrphans`).
  A restored or sibling service therefore keeps the form `postgres-restored-<YYYYMMDDHHMM>`, and
  `apply` is not run while it exists.

## Steps: the three restore paths

### A. Railway volume-backup restore (not available: no backups are configured)

Restores a backup of the `postgres` service's volume **in place**, on the same service, in the same
project and environment only. Railway stages the restore and applies it on the next deployment of
the service; the replaced volume is kept, unmounted.

1. **[owner]** Approve the restore: it replaces the live database's data with the backup's.
2. **[owner]** Turning backups on first chooses a schedule, and with it Railway's fixed retention (6,
   27 or 89 days): a retention decision, and spend. It amends `RAILWAY_RECOVERY` under its own
   decision ID.
3. **[owner]** Stop `fixora-api`, `fixora-worker` and `fixora-ai-worker`, before anything is restored.
4. Restore from the service's Backups tab; deploy the staged change.
5. Run "After any restore" below.
6. **[owner]** Deleting the old, unmounted volume.

### B. Point-in-time recovery (not available; needs the owner and an ADR)

Restores into a **sibling service** (`<source>-restored-<stamp>`) with a manual cutover. It adds an
eleventh service (`RAILWAY_SERVICE_SET`) and a Railway storage bucket, a new kind of infrastructure.

1. **[owner]** An ADR and the owner's approval before PITR is enabled anywhere (OD-DATA-006-02).
2. **[owner]** The restore into the sibling. The live database goes on meanwhile.
3. Run steps 2 and 3 of "After any restore" against the sibling.
4. **[owner]** Stop `fixora-api`, `fixora-worker` and `fixora-ai-worker`, before the cutover: what they
   still write to the old database would be lost.
5. **[owner]** The cutover of `DATABASE_URL`, then "After any restore" from step 4 on.
6. **[owner]** The later removal of either service.

### C. Logical dump and restore (the drill's path)

`pg_dump --format=custom --no-owner` of the environment's own database piped to
`pg_restore --no-owner --exit-on-error` into a database on the **same server**, inside the
`postgres` container (`railway ssh --service postgres`), with the container's own PostgreSQL tools
(the client major must equal the server's: Railway runs 18, CI 16, the Mac's tools 16). This is
what `scripts/recovery/restore-drill.mjs run` does with a scratch database, and it proves the dump,
the restore and the checks after it. Restoring a dump **over** a live database is not a step of this
runbook: it is **[owner]**, as any in-place restore is.

### In Production

Path A or B, chosen by the owner (OD-W11-05: whether backups and point-in-time recovery are on). Neither is
on, because Production does not exist. Until FIX-PROD-001 has restored one Production backup into a copy
beside the live database, no Production backup counts as proven. Then, in this order:

1. **[owner]** Approve the restore, and with it the loss of everything written since the backup.
2. **[owner]** Stop `fixora-api`, `fixora-worker` and `fixora-ai-worker`: before the restore over the live
   database, or before the cutover to a copy.
3. **[owner]** Restore. Where the provider can make a copy beside the live database, use that and compare it
   first; restoring over the live database is the last resort.
4. "After any restore", in its order. The three services stay stopped until step 6 there: a service that runs writes, and shows people data that should be gone.

**Not solved yet (FIX-PROD-001 has to show it before Production is used).** Steps 2 and 3 there need the
migration login while the three services are stopped. Only the pre-deploy step of `fixora-api` has that login, and a
deployment of `fixora-api` that migrates also starts the API. There is no tried way to migrate alone.
Development and Staging have the same problem. They hold synthetic data only, so there `fixora-api` may run for
these two steps.

Nothing of Production is copied to another environment or to somebody's computer.

## After any restore

In this order. No backend service is started before step 6.

1. `fixora-api`, `fixora-worker` and `fixora-ai-worker` were stopped before the restore or the cutover; check
   that they still are.
2. `migrate --plan` against the restored database (with the release's migration credential once
   FIX-DEP-007 sets it; today `fixora-api`'s single `DATABASE_URL`, OD-DEP-002-02):
   `pnpm --filter @fixora/platform-database db:migrate --plan`. Read its
   `operation: "database.migrate.plan"` log line: `up-to-date`, `ledger_present: true` and
   `pending_count: 0` means the restored database matches the code. Drift (`DATABASE_MIGRATION_DRIFT`,
   exit 1) means the database is ahead of the code or its ledger was altered: stop.
3. **[owner]** Only if migrations are pending (a backup taken before the last release), run
   `pnpm --filter @fixora/platform-database db:migrate`. Applying migrations to a restored live database needs
   the owner.
4. **[owner]** What the backup brought back, or no longer knows, is settled before anything runs, and the owner
   then agrees in writing that the services may write again:
   - people and media erased after the backup are back ("Open gap" below; `account-erasure.md`, "After a
     restore"), and a hold placed after it is gone;
   - an email or a payment request that went out after the backup may no longer be known to the database, so the
     worker could ask for it a second time. No procedure for this exists yet.
5. Redis: follow the section below. It is empty before a worker starts, so that no job from after the backup
   meets the older database. This signs staff out of the Operations and Management apps wherever those have
   `REDIS_URL`: they sign in again.
6. Redeploy `fixora-api`, `fixora-worker` and `fixora-ai-worker`: each asserts the schema baseline at
   start (`assertSchemas`) and refuses to start on a database without it. The pre-deploy of `fixora-api` applies
   whatever is still pending, so step 3 comes first.
7. The smoke for the environment, then "Verification".
8. Record what was done, when (UTC) and from which backup, in the environment's implementation
   record; the record in git is the audit trail (Constitution section 19.5).

## Verification

- `migrate --plan` answers `up-to-date`, and every backend starts on the restored database.
- `/health/ready` is 200 on the API and the worker, and the smoke passes for the environment.
- The newest records in the restored database are from just before the backup, not older.
- The outbox backlog falls back (`worker-queue-backlog.md`).

## Customers

What was entered after the backup is lost: bookings, messages, approvals. **[owner]** decides who is told and
how; what is said about lost records is worded with counsel (OD-W11-14). Payments made in that time are still
known to the payment provider and must not be charged again. **How they are found and compared with a restored
database is not written or built**: `payment-provider-outage.md` covers a provider that does not answer, not a
database that forgot. This has to exist before a database with real payments is restored.

## Open gap: deletions made after the restore point

A restore brings back everything the backup holds, including data deleted after it was taken:
personal data and media (FD-14 statement 2), the erased link that makes anonymous audit rows
identifiable again (statement 3) and raw diagnosis media past its one-year deletion (statement 5).
No deletion log survives a restore today, so those deletions cannot be re-applied. This is a gap,
not a step: the founder adds an FD-14 follow-up on how long backup copies may live and what must
happen after a restore (OD-DATA-006-05), and FIX-PROD-005 (Wave 11) tests post-restore deletion.
Until then no backup of real personal data exists, because no environment holds any.

**Until that rule is decided and applied, no restore is finished.** A restored database that passed every
check above may be read for a drill; it does not serve people. The drill's Production record says so
(`restore_finished: false`), and what each open item waits for is in
`docs/05-platform/production-readiness-specification.md` section 3.

## Redis: rebuilt, never restored

Redis holds queues, short-lived cache, locks and coordination only, never authoritative state
(Constitution; Deployment Manifest). It has no backup and is never restored.

- After a restore or a Redis loss, Redis is rebuilt empty. The outbox dispatcher republishes every
  row of `platform.outbox_events` that is not `published_at`, with the event id as the BullMQ job id,
  and consumers are idempotent with their markers in PostgreSQL (`platform.idempotency_records`), so
  a replay is safe when only Redis was lost. After a restored database the newer markers are gone as well:
  step 4 of "After any restore".
- A job already accepted by BullMQ (`published_at` set) but not yet consumed is lost with Redis. The
  worker's redispatch sweep sends its event again from PostgreSQL within about a minute
  (FIX-EVT-003B, which closed finding DATA6-1); one past the sweep's cutoff is recorded for a person
  (`event-redelivery.md`).
- **[owner]** Flushing or recreating a live Redis is a destructive step: `apply` never deletes
  (FIX-DEP-001 D2).
- Redis that does not answer is `redis-unavailable.md`.

## Hand-offs

FIX-PROD-001 reuses the drill against a provider backup and measures the RTO input; FIX-PROD-004
owns the failure drills; FIX-PROD-005 the privacy deletion test after a restore; FIX-DEP-007 and finding M8: when the migration credential and the
release order change, the drill's step 5 and step 2 of "After any restore" move with them.
