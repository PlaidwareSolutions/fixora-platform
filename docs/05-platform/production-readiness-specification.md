# Fixora Production Readiness Specification

**Status:** DRAFT, recovery section only (FIX-PROD-001, W11-C4). Production does not exist yet
(OD-W11-03).
**Who fills it:** every number below is the owner's (OD-W11-05), several with counsel. Engineering
writes the measured times and never a target. "Not set" means that no value is decided; no program,
alert or runbook may use a value in its place.
**Record:** `docs/implementation/FIX-PROD-001-plan.md`.

## 1. Recovery objectives (Initial Deployment Specification section 56)

RPO: how much data may be lost. RTO: how fast the service must be back.

| Tier | What it holds | RPO | RTO | Waits for |
| --- | --- | --- | --- | --- |
| 1 | Identity and access, work orders, payments, scope approvals, technician eligibility | Not set | Not set | OD-W11-05 (OD-DATA-006-03), after the measurement in section 4 |
| 2 | Notifications, Operations cases, campaign state, AI processing state | Not set | Not set | OD-W11-05 (OD-DATA-006-03), after the measurement in section 4 |
| 3 | Analytics projections, search indexes, recommendations | Not set | Not set | OD-W11-05 (OD-DATA-006-03). Can be rebuilt from tiers 1 and 2 |

All three tiers are in one PostgreSQL database today, so one restore brings all of them back to the
same moment. A different number per tier would need a different way to protect or restore that tier.

Redis is in no tier: it is rebuilt empty, never restored (`docs/runbooks/postgresql-restore.md`).

## 2. Protection

| Item | Value | Waits for |
| --- | --- | --- |
| Automatic PostgreSQL backups in Production | Not set (on or off) | OD-W11-05, question P4 |
| Point-in-time recovery in Production | Not set (on or off) | OD-W11-05, question P4; it adds a service and a storage bucket, so also an ADR |
| How often a backup is taken | Not set | OD-W11-05, question V1 |
| How long a backup is kept | Not set | OD-W11-05, question V1, together with OD-DATA-006-05 |
| How often a restore is tested | Not set | OD-W11-05, question V1 |
| Encryption of backups | Not set: nothing is accepted | OD-DATA-006-06 (in OD-W11-05), with the provider's own statement |
| Protection of stored files (R2) against deletion by mistake | Not set | OD-DATA-006-04 (in OD-W11-05); the options are in `docs/runbooks/r2-deletion-and-recovery.md`. No real file is stored before |

## 3. People erased after the backup was taken

A restore brings back what was erased after the backup. A person whose request is in the backup is erased
again by the normal steps. A person whose request is newer is back, and nothing erases them until they
ask again; a hold placed after the backup is gone with it (shown with made-up data, FIX-PROD-005 plan
section 13).

| Item | Value | Waits for |
| --- | --- | --- |
| How long a backup may still hold an erased person's data | Not set | OD-DATA-006-05, counsel (OD-W11-14) |
| What must happen to erased people after a restore, and before the restored database is used | Not set | OD-DATA-006-05, counsel (OD-W11-14); built and tested by FIX-PROD-005 |
| Who was erased and what was put on hold since the backup: where those two lists are kept, and for how long | Not set | OD-DATA-006-05, counsel (OD-W11-14) |
| What a hold on a job keeps while its person is erased, so that erasing again keeps the same | Not set | OD-ENG-004-02, owner with counsel |

What left Fixora after the backup is forgotten as well: an email that was sent, a payment that was
requested. No procedure exists that finds these and compares them with the restored database
(`docs/runbooks/postgresql-restore.md`, "Customers"). It has to exist before a database with real payments
is restored.

**Rule until these are decided: no restore is called finished.** A drill may show that a backup can be
restored and read. It does not show that the restored database may serve people, and the tool says so
in every record of a Production drill (`restore_finished: false`).

## 4. Measurements

Filled from real restores of a Production backup only. A local rehearsal or the logical drill on a test
environment is not a measurement of the RTO.

| Date (UTC) | Provider restore, start to ready | Checks after it | Age of the backup when restored | Record |
| --- | --- | --- | --- | --- |
| None yet | | | | |

## 5. Other sections

Not written. They belong to the requirements that own them and are added here only by a decision.
