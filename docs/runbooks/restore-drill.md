# Restore drill

**Owner:** recovery (FIX-DATA-006). **Tool:** `scripts/recovery/restore-drill.mjs`.
**Record:** `docs/implementation/FIX-DATA-006-plan.md` (D2 to D6, D12).

The drill proves that a PostgreSQL database of Fixora Development or Fixora Staging can be dumped,
restored and checked: "a backup is not considered valid until restoration is tested" (IDS section
55). It dumps the environment's own database and restores it into a **scratch database on the same
server**, compares the two, runs `migrate --plan` against the copy, drops it and prints one
evidence record. It never writes to the source database, moves no data between environments,
creates no service, proxy or public address and copies nothing to the operator's machine.

## Approval (OD-DATA-006-01, owner answer of 2026-11-01)

A **standing approval** covers, and only covers:

- the environments `development` and `staging` (the tool refuses every other name, `production`
  included);
- while they hold **synthetic data only**; it ends if real or production-derived data enters either
  environment, and is reviewed at FIX-PROD-001;
- the commands `run` and `cleanup` (`plan` runs nothing);
- databases that match `restore_drill_<12 digits>` **and** carry the drill marker
  (`COMMENT ON DATABASE ... IS 'fixora restore drill FIX-DATA-006'`);
- each run recorded in the drill log below, or in the implementation record's section 2.

Anything outside that scope (another environment, another database, a restore over a live
database) needs its own owner approval. If `railway ssh` needs an SSH key registered with Railway,
one may be registered for the drill (OD-DATA-006-01 b); it is an account-level credential that
reaches every project of the workspace, its private key stays in the operator's keychain or
`~/.ssh`, never the repository, and the owner removes it afterwards unless keeping it for later
drills. Its registration and removal are recorded.

**No pull request is merged to `main` while a live run on Staging is in progress:** Staging deploys
every `main` commit (OD-DEP-002-03).

## Production (FIX-PROD-001, preparation only)

**There is no way to run this against Production today.** The command line refuses `production` before
any call; the rules below are proven on throwaway containers and wait for the Railway calls, the
owner's decisions and the owner's approval of each step (`docs/implementation/FIX-PROD-001-plan.md`
section 4). The standing approval above does not cover Production.

A Production drill works on a **restored copy**, a service named `postgres-restored-<YYYYMMDDHHMM>`, and
never on the live service. It asks the live service, the application's own connection and the copy who
they are, and goes on only when what they answer fits: the copy carries the live server's identifier but
another server start, holds the same database and has no other user, the application is connected to the
live service, and no server follows the copy or keeps a place there, nor does the live one follow another:
what is written to a server is written to every server that follows it. Each connection must be that of the
service it is used for. The drill asks all of it again before the restore. What it cannot see is in the
plan, section 3. It needs a typed confirmation that names the copy. It drops only the
scratch database that carries its own run id; the copy itself is the owner's to remove.

**No cutover during a drill.** From the start of a drill until its scratch database is dropped, nobody points
the application, another service or a follower at the copy. After a cutover the copy is the live database,
and a drill under way would be working on it. The drill looks twice, not all the time.

A drill that passes shows that the backup can be restored and read. It never says the restore is
finished, because what happens to people erased after the backup is not decided (OD-DATA-006-05,
OD-ENG-004-02).

## How to run

```text
node scripts/recovery/restore-drill.mjs plan    --environment staging   # prints the steps, runs nothing
node scripts/recovery/restore-drill.mjs run     --environment staging   # the drill
node scripts/recovery/restore-drill.mjs cleanup --environment staging   # drops marked leftovers only
   [--api-workdir <path>]        fixora-api's image working directory (default /app)
   [--delivery stdin|argument]   how each remote script is sent (default stdin: sh -s;
                                 argument: one quoted command string, sh -c '<script>')
```

Every mode first checks the environment's manifest against the rules of `scripts/railway/rules.mjs`,
the cross-file ones included, before any CLI call, as `apply.mjs` does: a manifest holding another
environment's IDs is refused and never re-links a directory. `run` and `cleanup` then pass the link
guard of `scripts/railway/apply.mjs` in the environment's link directory (the repository root for
Development, `.railway-link/staging/` for Staging), so the CLI can only reach the manifest's project
and environment. Exit codes: 0 passed (or nothing left),
1 rehearsed and failed, 2 refused or inconclusive. Output is JSON lines.

| Step | Where                     | What                                                                                                                                                                                                                                                       |
| ---- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `postgres`, `fixora-api`  | Probe (`DRILL probe=ok`); `psql` present; `pg_dump` and `pg_restore` at the server's major (exactly on Railway; on the local and CI transport the runner's own tools when their major equals the server's, otherwise the same tools from the `postgres:<server major>` image through `docker run --rm --network host`, refused if docker is unavailable; a `tooling` line records the majors and the choice); no leftover drill database; no `fixora-api` or `fixora-worker` deployment in progress (`railway deployment list --json`); the deployed commit (`RAILWAY_GIT_COMMIT_SHA`); `fixora-api`'s `DATABASE_URL` present and parseable (never printed) |
| 2    | `postgres`                | `CREATE DATABASE restore_drill_<YYYYMMDDHHMM> TEMPLATE template0` (UTC) and the marker comment. If this step fails or its answer is lost, the drill lists the server for that name and reports it (`RESTORE_DRILL_STALE` if marked, `RESTORE_DRILL_TARGET` if not); it never drops it                                                                                                                                                            |
| 3    | `postgres`                | Exact row count of every table in the fourteen approved schemas and the source's `platform.schema_versions` rows; `pg_dump --format=custom --no-owner`, turned into SQL by `pg_restore --no-owner --exit-on-error --file=-` and run by one `psql` session on the copy, which checks the marker first and stops at the first error, timed; both again                                                                             |
| 4    | `postgres`                | The copy's `platform.schema_versions` (versions and checksums, exact) and every table's count, against the source as step 3 read it; the live source is not read again                                                                                                                                     |
| 5    | `fixora-api`              | `migrate --plan` against the copy (its `DATABASE_URL` rewritten inside the container, never printed): `up-to-date`, ledger present, nothing pending. The script prints `DRILL migrate_started=yes` just before `migrate --plan`; a failure before that line is inconclusive, and so is a container with `DATABASE_MIGRATION_URL`: `migrate` would read the database that names, not the copy                                                                                                       |
| 6    | `postgres`                | `DROP DATABASE ... WITH (FORCE)`, only if the name matches the pattern and the server confirms the marker in the same statement; always run once step 2 succeeded                                                                                        |
| 7    | operator                  | One evidence record                                                                                                                                                                                                                                        |

Every call has a 600-second timeout. Each remote script ends with its own `DRILL step=N rc=` line:
the exit status of `railway ssh` is never trusted.

## Codes

| Code                                   | Exit | Meaning and action                                                                                                                                      |
| -------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RESTORE_DRILL_ENVIRONMENT`            | 2    | Not `development` or `staging` (`production` is refused by name), the manifest's IDs are not set, or the manifest breaks a rule of `scripts/railway/rules.mjs` (another environment's IDs among them). Nothing ran.                                                                         |
| `RAILWAY_LINK_GUARD`                   | 2    | The existing link guard refused (the CLI is linked elsewhere). Nothing ran on the database. Fix the link (`apply.mjs plan --environment <name>`).          |
| `RESTORE_DRILL_TARGET`                 | 2    | A scratch name off the pattern or equal to the source's, a database without the marker at a drop, or a copy step 2 created without the marker. Nothing was dropped. An unmarked one is the owner's. |
| `RESTORE_DRILL_CONFIRMATION`           | 2    | Production only: the typed confirmation is missing or is for another copy, run or step. Nothing ran. |
| `RESTORE_DRILL_LIVE`                   | 2    | Production only: the target is, or could be, the live database, or the servers cannot be told apart. Nothing was restored; a refusal at step 3 comes after the scratch database was created, which is then dropped, unless the same reason also stops the drop: then it stays, `scratch_dropped` is `false`, and `cleanup` works only once the reason is gone. Do not work around it: find out which server the name leads to. |
| `RESTORE_DRILL_STALE`                  | 2    | A drill database from an earlier run exists, step 2 failed after the server created and marked the copy, or a drop did not complete. Run `cleanup`.                                                                  |
| `RESTORE_DRILL_TOOLING`                | 2    | A client tool missing; `pg_dump` or `pg_restore` of another major than the server's on Railway, or on the local transport with docker unavailable; or `fixora-api` lacks its working directory, node, pnpm or a parseable `DATABASE_URL`.                                |
| `RESTORE_DRILL_DEPLOYING`              | 2    | A deployment is in progress, or its state cannot be read. Wait, then run again.                                                                         |
| `RESTORE_DRILL_INCONCLUSIVE`           | 2    | A probe, `rc` line or plan line missing, a timeout, a dump or restore that did not complete, the source's counts or ledger changed during the dump, or step 5 failed before `migrate --plan` started. Run again.           |
| `RESTORE_DRILL_MISMATCH`               | 1    | The copy's ledger or a table's row count differs from the source as step 3 read it. Run once more first: a row written and removed again while the dump ran is not seen by the before-and-after reads. A mismatch that repeats is real: investigate before relying on any restore.                            |
| `RESTORE_DRILL_MIGRATION`              | 1    | `migrate --plan` reports drift, a pending migration or no ledger on the copy, or exits non-zero.                                                        |

## Evidence record

One JSON line per run (`"event": "evidence"`): environment, transport, the drill's repository commit
and the deployed `fixora-api` commit, start and end (UTC), scratch database, PostgreSQL major, each
step's duration, the **logical restore duration, not an RTO measurement** (a `pg_restore` into a
scratch database on the same server, not a volume-backup or PITR restore, a redeploy or a cutover),
the ledger versions, the tables and rows compared, the `migrate --plan` result, whether the copy was
dropped, and the outcome. No value is compared against a target, because none exists
(OD-DATA-006-03). It never holds a connection string, password, host name or row content.

## CI rehearsal

`pnpm test:integration:recovery` runs the same steps through the local transport against CI's
PostgreSQL 16 (after `pnpm test:integration --concurrency=4`, in the same CI step). It creates its
own synthetic source database, proves a passing restore and, each with a deliberate violation on
the real server, `RESTORE_DRILL_MISMATCH`, `RESTORE_DRILL_MIGRATION`, `RESTORE_DRILL_STALE` and
cleanup's `RESTORE_DRILL_TARGET`, and drops everything it created. It needs `DATABASE_URL` and the
built database package. The runner's PostgreSQL client tools may be a newer major than CI's
server (16), and `pg_restore` 17 and later writes `SET transaction_timeout`, which a 16 server
rejects; so when a client major differs from the server's, the local transport runs `pg_dump`,
`pg_restore` and `psql` from the `postgres:<server major>` image (the image CI's service already pulled)
through `docker run --rm --network host`, the connection passed as `PG*` variable names only, never
values on a command line, and refuses with `RESTORE_DRILL_TOOLING` when docker is unavailable. The
first test prints the `tooling` line (server and client majors, `direct`, `docker postgres:<N>` or
`refused`) as a test diagnostic. The other codes (`RESTORE_DRILL_ENVIRONMENT`, `RESTORE_DRILL_TOOLING`,
`RESTORE_DRILL_DEPLOYING`, `RESTORE_DRILL_INCONCLUSIVE`, the link guard's refusal) and the Railway
transport are proven only by `scripts/recovery/restore-drill.test.mjs`, against an in-memory server
and CLI (`pnpm workspace:test`). The same command also runs `production-restore.integration.mjs`: PostgreSQL
containers of its own, one playing the live service with its two logins, one its physical copy and one
that follows the copy, for `RESTORE_DRILL_LIVE`.

## Drill log

Each live `run` or `cleanup` is recorded here: date and time (UTC), environment, command, drill
commit, deployed commit, outcome and code, logical restore duration, tables and rows compared, and
whether the copy was dropped.

| Date (UTC) | Environment | Command | Drill commit | Deployed commit | Outcome | Notes |
| ---------- | ----------- | ------- | ------------ | --------------- | ------- | ----- |
| 2026-11-01 23:00 | staging | run | `cf09750` | `0ee4da6` | passed | the first live run; all six steps; scratch dropped |
| 2026-11-01 23:00 | development | run | `cf09750` | `21dea1b` | refused, `RESTORE_DRILL_INCONCLUSIVE` | step 2: the `DRILL step=2 rc=` line never arrived over `railway ssh` (78 s); `cleanup` then found 0 scratch databases |
| 2026-11-01 23:02 | staging | run | `cf09750` | unknown | refused, `RESTORE_DRILL_INCONCLUSIVE` | step 1: the probe line never arrived (transport); nothing created |
| 2026-11-01 23:02 | development | run | `cf09750` | `21dea1b` | passed | `restore_drill_202611012302`, PostgreSQL 18, logical restore 280 ms, ledger 0001 to 0005, 5 tables and 5 rows compared, `migrate --plan` up to date, scratch dropped |
| 2026-11-01 23:03 | staging | run | `cf09750` | unknown | refused, `RESTORE_DRILL_INCONCLUSIVE` | step 1: the probe line never arrived (transport); nothing created |
| 2026-11-01 23:04 | staging | run | `cf09750` | `0ee4da6` | passed | `restore_drill_202611012304`, PostgreSQL 18, logical restore 165 ms, ledger 0001 to 0005, 5 tables and 5 rows compared, `migrate --plan` up to date, scratch dropped |
| 2026-11-01 23:05 | development, staging | cleanup | `cf09750` | n/a | clean | 0 scratch databases in each (one earlier development `cleanup` refused at the probe, transport) |
