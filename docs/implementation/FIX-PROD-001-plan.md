# FIX-PROD-001 - Plan and Implementation Record (Production backup restore drill)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-001.md` (Wave 11, sequence 04 of 9, P0; owner
platform (recovery)).
**Branch:** Part 1 `req/FIX-PROD-001-restore-guards`.
**Review tier:** HIGH (destructive data operation).
**Start (lead):** the lead allowed Part 1 before the dependencies are DONE (FIX-DEP-003, FIX-DEP-008,
OD-W11-05), as for FIX-PROD-002, because it is preparation only. **The requirement is IN PROGRESS after
Part 1 merges, not DONE.**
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
| R-3 | How the copy is told apart from the live database | Four reads that change nothing: the live service, the application's own connection, the copy, the live service again. The copy must have the live server's system identifier (it is a copy of it) and another server start. The application must be connected to the live service. The copy must have stopped recovering and have no other user | By the service's name (after a cutover the copy is the live one); by the system identifier alone (a copy has the same one) |
| R-4 | Doubt | Whatever cannot be read, is read twice differently or does not fit is refused with `RESTORE_DRILL_LIVE`, before anything is created | A warning |
| R-5 | A name that leads elsewhere after the proof | Every script that writes checks the server again, in the same database session, before its first write | One check at the start |
| R-6 | Confirmation | A typed sentence that names the copy; for a cleanup also the run. One sentence fits one step (`RESTORE_DRILL_CONFIRMATION`). It guards against a slip; the owner's approval of each step (OD-W11-16) is separate and still needed | A yes or a flag |
| R-7 | What may be dropped | Only the scratch database whose marker carries this run's id, 32 random hexadecimal digits. The restored copy itself is never removed by the tool: that is the owner's step | Every database that carries a drill marker |
| R-8 | Production over Railway | Refused. The command line refuses `production` before any call, as before; only the local transport accepts it, and only from the tests | Building the live calls now, with no Production to try them on |
| R-9 | Erased people | A Production drill can pass, and its record then says `restore_finished: false` and names OD-DATA-006-05, OD-ENG-004-02 and FIX-PROD-005. The requirement lists this gap and does not close it here; the tool must not hide it | Failing every drill until the rule exists (the restore could then never be measured); saying nothing |
| R-10 | Numbers | `docs/05-platform/production-readiness-specification.md`, each "Not set" with the decision it waits for | Proposed values |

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
- Between a check and the write after it, in one session, the server cannot change. A dump and restore
  is a program of its own in the same script: it starts right after the check, and by the same address.
- Row counts and the migration ledger are compared, not every value of every row.
- The drill's own time is that of a dump and restore on the copy. The RTO input is the provider's
  restore, which the operator times (Part 2).

## 4. Part 2, before the first live run

1. The Railway calls for Production, in their own reviewed pull request (tier HIGH). They have to:
   reach the copy by its service; ask the application's **own** connection who it is connected to; and in
   step 5 point `DATABASE_MIGRATION_URL` as well as `DATABASE_URL` at the scratch database, because
   `migrate --plan` prefers the first and would otherwise read the live database.
2. The owner's decisions: Production exists (OD-W11-03), backups and point-in-time recovery
   (OD-W11-05), who may touch Production (OD-W11-15), and the approval of each step (OD-W11-16).
3. The run before the first real person's data is in Production, or with the owner's approval of each
   step.
4. The measured times go to section 4 of the specification; the owner then sets the numbers.
5. The owner removes the restored copy.

## 5. Standing approval of the test environments (AC-4)

Reviewed on 2026-12-28 for its scope: it stays as it is, Development and Staging only, while they hold
synthetic data only. Part 1 changes nothing in what the drill does there. It does not cover Production,
and nothing here extends it. The owner has not been asked to renew it, so AC-4 stays open.

## 6. Proof

Local, 2026-12-28. "Containers" are two PostgreSQL 16 servers: a live one and its physical copy.

| Suite | Result |
| --- | --- |
| `restore-drill.test.mjs` (no database) | 119 of 119, of which 25 are the Production rules |
| `production-restore.integration.mjs` (containers) | 7 of 7 |
| `restore-drill.integration.mjs` (existing drill, one server) | 9 of 9 |

Each guard was removed by hand once, and tests failed each time:

| Guard removed | Failing tests |
| --- | --- |
| The target is the live server | 1, and 1 with containers |
| A server does not say who it is | 1 |
| The live server is the same before and after | 1 |
| The application is connected to the live service | 2, and 1 with containers |
| The target is a copy of the live server | 1 |
| The target is the copy's own database | 1 |
| The copy has stopped recovering | 1 |
| Nothing else uses the copy | 1, and 1 with containers |
| The service has the name of a restored copy | 3 |
| The confirmation (removed) | 4 |
| The confirmation (any text accepted) | 3 |
| The server is checked again in each script that writes | 2, and 2 with containers |
| The marker carries the run | 1 |
| The proof before a cleanup | 1 |
| Production on the local transport only | 1 |
| The open rule for erased people | 2 |

## 7. Changed expectations in existing tests

`runCleanup` now has to be told its environment and refuses without one; the two places that called it
in tests pass it. No other expectation changed. The existing refusal of `production` on the command
line is as it was, and so are its tests.

## 8. Acceptance criteria

| AC | After Part 1 |
| --- | --- |
| 1 A Production backup is restored and checked | Open (Part 2) |
| 2 The time is recorded; the recovery section exists | The section exists with "Not set"; the time is open (Part 2) |
| 3 The drill refuses an in-place restore and any target not marked scratch (tested) | Met for the tool as it is; read again in Part 2, when the Railway calls exist |
| 4 The standing approval is reviewed and its outcome recorded | Open (section 5) |
