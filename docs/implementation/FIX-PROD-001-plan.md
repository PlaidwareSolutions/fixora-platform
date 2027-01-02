# FIX-PROD-001 - Plan and Implementation Record (Production backup restore drill)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-001.md` (Wave 11, sequence 04 of 9, P0; owner
platform (recovery)).
**Branch:** Part 1 `req/FIX-PROD-001-restore-guards`.
**Review tier:** HIGH (destructive data operation).
**Start (lead):** the lead allowed Part 1 before the dependencies are DONE (FIX-DEP-003, FIX-DEP-008,
OD-W11-05), as for FIX-PROD-002, because it is preparation only. **The requirement is IN PROGRESS after
Part 1 merges, not DONE.**
**Brought up to date:** 2027-01-01, on main of that day (section 9).
**Contact with hosted systems in Part 1:** none. Everything ran on throwaway containers on one machine.
**Delivery in parts.** Part 1: the rules of a Production drill in the existing tool, proven locally; the
recovery section with every number "Not set"; the runbooks. Part 2, after the owner created Production and
switched backups on: the Railway calls of a Production drill, one live drill at the owner's cue, the
measured times.

## 1. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| R-1 | Tool | The existing drill is extended (`scripts/recovery/restore-drill.mjs`), with the Production rules in `production-restore-rules.mjs` | A second tool |
| R-2 | Where the scratch database is made | On the **restored copy**, a service of its own named `postgres-restored-<YYYYMMDDHHMM>`. Never on the live service. This is stricter than the requirement's "Data Changes", which allows it inside the live PostgreSQL service | A scratch database on the live server: a slip there reaches real data |
| R-3 | How the copy is told apart from the live database | Four reads that change nothing: the live service, the application's own connection, the copy, the live service again. The copy must have the live server's system identifier (it is a copy of it) and another server start. The application must be connected to the live service. The copy must have stopped recovering and have no other user. Neither server may follow the other: no server follows the copy, the copy keeps no physical replication slot (the place of a follower that may be away), and the live one follows none. Every connection carries the name of the service it reaches, and the three must be the confirmed copy, `postgres` and `fixora-api`. The whole proof is made before the first write and again before the restore (2027-01-01) | By the service's name (after a cutover the copy is the live one); by the system identifier alone (a copy has the same one) |
| R-4 | Doubt | Whatever cannot be read, is read twice differently or does not fit is refused with `RESTORE_DRILL_LIVE`, before anything is created | A warning |
| R-5 | A name that leads elsewhere, or a follower that appears, after the proof | Every database session that writes checks the server and its followers again before its first write. The restore is one such session: `pg_restore` only turns the dump into SQL, and one `psql` session on the scratch database runs it, after it has checked the server **and** the marker of this run. A script for a Production run cannot be built without the proven server | One check at the start |
| R-6 | Confirmation | A typed sentence that names the copy; for a cleanup also the run. One sentence fits one step (`RESTORE_DRILL_CONFIRMATION`). It guards against a slip; the owner's approval of each step (OD-W11-16) is separate and still needed | A yes or a flag |
| R-7 | What may be dropped | Only the scratch database whose marker carries this run's id, 32 random hexadecimal digits. The restored copy itself is never removed by the tool: that is the owner's step | Every database that carries a drill marker |
| R-8 | Production over Railway | Refused. The command line refuses `production` before any call, as before; only the local transport accepts it, and only from the tests | Building the live calls now, with no Production to try them on |
| R-9 | Erased people | A Production drill can pass, and its record then says `restore_finished: false` and names OD-DATA-006-05, OD-ENG-004-02 and FIX-PROD-005. The requirement lists this gap and does not close it here; the tool must not hide it | Failing every drill until the rule exists (the restore could then never be measured); saying nothing |
| R-10 | Numbers | `docs/05-platform/production-readiness-specification.md`, each "Not set" with the decision it waits for | Proposed values |
| R-11 | `migrate --plan` in step 5 | On `fixora-api` the step stops (inconclusive) when the container has `DATABASE_MIGRATION_URL`, for every environment | Going on: `migrate` prefers that address (FIX-DEP-008 D-2), so it would read the live database, find it up to date and pass that off as the copy's answer |

## 2. What the owner has to know before deciding OD-W11-05

- **The rules above need a restore into a service of its own.** By the runbook
  (`docs/runbooks/postgresql-restore.md`), the provider's ordinary backup restores in place only, over the
  same service; only point-in-time recovery makes a second service. So with option B of OD-W11-05
  (backups on, point-in-time recovery off) there is no restore of a Production backup that this drill
  accepts, and AC-1 could not be met this way. Before real data exists the owner could approve an
  in-place restore as its own step; this tool would still refuse it.
- A second service is an eleventh one, which needs an ADR and the owner.

## 3. Limits

- That the provider's copy keeps the system identifier is taken from how PostgreSQL copies work and
  was proven with `pg_basebackup`, not with the provider. If it does not, the drill refuses: it fails
  closed, and R-3 is looked at again in Part 2.
- Reading the identifier and the sessions needs the rights the drill has today (the database's
  administrator, inside the container). With fewer rights it refuses.
- Only the services named as live and the application are asked. That the workers use the same database is
  not asked; a worker that is connected to the copy at that moment is seen as another user.
- Whether the copy still sends its log files to the store the live server's point-in-time recovery reads
  from cannot be seen here. Any write on such a copy, also the scratch database, would reach that store.
- Between a check and the write after it, in one session, the server cannot change. That holds for the
  restore too, whatever its size: `psql` reads the SQL as it arrives, never connects again by itself
  when it reads a script, and stops at the first error (tested with a large table, and with a session
  that the server ends in the middle).
- **A follower that is away and has no replication slot cannot be seen.** Nothing on the copy knows of
  it. When it comes back it receives what was written to the copy, the scratch database included. If it
  were the live server, the drill would refuse, because the live server then follows another one.
- The name of the service on a connection is as good as the program that makes the connection. In the
  tests the test says it; in Part 2 it has to be the service the call really goes to (section 4).
- Row counts and the migration ledger are compared, not every value of every row.
- The drill's own time is that of a dump and restore on the copy. The RTO input is the provider's
  restore, which the operator times (Part 2).

## 4. Part 2, before the first live run

1. The Railway calls for Production, in their own reviewed pull request (tier HIGH). They have to:
   reach the copy by its service, and take the name on each connection from the service the call goes to
   (the name and the `railway ssh` target keep coming from one variable);
   ask the **running application** who it is connected to, over the connection it uses, never a setting that
   somebody typed or copied; connect to PostgreSQL directly, inside the container, never through a
   pooler: one that hands out a connection for each transaction could send the check to one server and
   the write to another; and in
   step 5 point `DATABASE_MIGRATION_URL` as well as `DATABASE_URL` at the scratch database: Production
   has both (`deploy/railway/production.json`), and until then the step stops there (R-11).
   They also check first, before anything is created, that `pg_dump`, `pg_restore` and `psql` in the
   container are at least 16.10, 17.6 or 18.0, and refuse otherwise. The dump passes through `psql`, and
   older ones do not write or know `\restrict`, which keeps text in a dump from being run as a `psql`
   command (PostgreSQL release notes of 16.10 and 17.6, CVE-2025-8714).
2. The owner's decisions: Production exists (OD-W11-03), backups and point-in-time recovery
   (OD-W11-05), who may touch Production (OD-W11-15), and the approval of each step (OD-W11-16).
3. The run before the first real person's data is in Production, or with the owner's approval of each
   step.
4. The measured times go to section 4 of the specification; the owner then sets the numbers.
5. The owner removes the restored copy.
6. How a restored database is migrated while `fixora-api` and the workers stay stopped. Only the release step
   of `fixora-api` has the migration login, and a release that migrates also starts the API. The runbook
   names this for FIX-PROD-001 (`docs/runbooks/postgresql-restore.md`, "In Production"). It is not solved
   here.
7. Before the copy is written to: the provider's answer on whether the copy keeps sending its log files to
   the live server's recovery store (section 3).
8. The record calls a restore finished once the rule for erased people is decided. What was sent or charged
   after the backup (specification section 3) has to be added to that condition before the rule is set.

## 5. Standing approval of the test environments (AC-4)

Reviewed on 2026-12-28 for its scope: it stays as it is, Development and Staging only, while they hold
synthetic data only. Part 1 changes one thing there: step 5 stops when `fixora-api` has a migration login
(R-11), which neither environment declares today. It does not cover Production,
and nothing here extends it. The owner has not been asked to renew it, so AC-4 stays open.
Whether the data is still synthetic only is the owner's to confirm.

## 6. Proof

Local, 2027-01-01, on main of that day (201 migrations up to `0201`). "Containers" are PostgreSQL 16
servers: a live one with the two Production logins (the application is asked over its own, which owns
nothing), its physical copy, and for some tests a third that follows the copy. The container suite also
passed once with PostgreSQL 18, which Railway runs (14 of 14); CI runs 16.

| Suite | Result |
| --- | --- |
| `restore-drill.test.mjs` (no database) | 128 of 128 |
| `production-restore.integration.mjs` (containers) | 14 of 14 |
| `restore-drill.integration.mjs` (existing drill, one server) | 9 of 9 |

Each guard was removed by hand once, and tests failed each time:

| Guard removed | Failing tests |
| --- | --- |
| The target is the live server | 1, and 1 with containers |
| A server does not say who it is | 1 |
| The live server is the same before and after | 1 |
| The application is connected to the live service | 3, and 1 with containers |
| The live server follows no other | 3 |
| The target is a copy of the live server | 1 |
| The target is the copy's own database | 1 |
| The copy has stopped recovering | 1 |
| No server follows the copy | 2, and 1 with containers |
| The copy keeps no replication slot | 2, and 2 with containers |
| Nothing else uses the copy | 1, and 1 with containers |
| The name on the connection: the copy, the live service, the application | 1 each |
| The service has the name of a restored copy | 2 |
| The confirmation (removed) | 4 |
| The confirmation (any text accepted) | 3 |
| The server is checked again in each script that writes | 2, and 3 with containers |
| Its followers are checked again there | 1, and 1 with containers |
| A Production marker needs a proven server | 1 |
| The session that restores checks the server | 1, and 1 with containers |
| The session that restores checks the marker | 2, and 1 with containers |
| The restore stops at the first error | 1, and 2 with containers |
| The proof is made again before the restore | 2, and 1 with containers |
| The copy is still the same server then | 1 |
| The marker carries the run (the same for every run) | 2 with containers |
| The proof before a cleanup | 1 |
| Production on the local transport only | 1 |
| The open rule for erased people | 2 |
| Step 5 stops at a migration login | 1 |

## 7. Changed expectations in existing tests

`runCleanup` now has to be told its environment and refuses without one; the two places that called it
in tests pass it. No other expectation changed. The existing refusal of `production` on the command
line is as it was, and so are its tests.

## 8. Acceptance criteria

| AC | After Part 1 |
| --- | --- |
| 1 A Production backup is restored and checked | Open (Part 2) |
| 2 The time is recorded; the recovery section exists | The section exists with "Not set"; the time is open (Part 2) |
| 3 The drill refuses an in-place restore and any target not marked scratch (tested) | Open, and not ticked: the rules are written and tested on containers, but no drill of Production exists yet that could keep or break them. Read again with Part 2 |
| 4 The standing approval is reviewed and its outcome recorded | Open (section 5) |

## 9. Brought up to date on 2027-01-01

- **The proof asks about replication:** neither server may follow the other (R-3).
- **Step 5** no longer reads another database without saying so (R-11).
- **The stand-in for the live server** has the two logins main gained with FIX-DEP-008. The application's
  own login may read who the server is; no right has to be added for that.
- **Main wrote the steps of a restore in the meantime** (`docs/runbooks/postgresql-restore.md`, FIX-PROD-006)
  and measured what a restore does to an erasure (FIX-PROD-005, plan section 13). The specification's
  section 3 and section 4 above say so. Nothing on main does what this branch does: the recovery
  scripts there had not changed.
- **After the review of the same day.** The restore runs in one checked session, and the connections say
  which service they reach (R-3, R-5). Replication slots and a follower that appears later are refused, the
  proof is made again before the restore, and a missing connection is refused like any other doubt. What
  Part 2 has to do for each of these is in section 4. Acceptance criterion 3 is open again.
