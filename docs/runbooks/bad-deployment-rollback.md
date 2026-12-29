# Bad deployment rollback

**Owner:** platform (FIX-PROD-006, with FIX-DEP-007 and FIX-DEP-008). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`, section 8. **Applies to:** every environment; in Production
once FIX-DEP-003 exists. **Last drilled:** never (the Staging rehearsal is FIX-DEP-008 Part 2).
**Escalation:** the platform on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

This page says how to notice a bad release and which way back to take. The full procedures are in
`deploy/railway/README.md`: "A bad Staging deployment" for Development and Staging, "Production promotion
and rollback" for Production.

## Symptom

Something that worked stopped working soon after a release: errors on every page or in one function, a
service that does not start, or work that waits and is not done.

## Detection

| Signal | Where |
| --- | --- |
| The smoke fails or refuses to judge (exit 1 or 2) for the released commit | `node scripts/railway/smoke.mjs --environment <env> --sha <commit>`, run by hand after a release |
| The deployment of a service is `FAILED` or `CRASHED` at the released commit | Railway service view |
| `fixora-api failed to start` or `fixora-worker failed to start` with an `error_code` | service logs. A missing or invalid setting is named by its name only |
| `database migrations pending; not starting` | a worker that started before the release step was done |
| `database ledger is ahead of this build; not starting`, `DATABASE_MIGRATION_AHEAD` | Production: an older build was deployed over a newer database |
| `DATABASE_MIGRATION_DRIFT`, `DATABASE_MIGRATION_FAILED` or `DATABASE_MIGRATION_LOCKED` in the pre-deploy step | the deployment log of `fixora-api` |
| `api request` lines at level `error`, more than before the release | `fixora-api` logs |
| Alert | **none yet** (OD-W11-22: readiness and error rate) |

## First five minutes

1. Note the UTC start time, the commit that runs now and the commit that ran before it. On Production the
   approval record names both (`commit` and `rollback_to`).
2. Is it the release? If the trouble began before it, or the provider's status page shows an incident, use
   the guide for that instead (`railway-service-outage.md`, `postgresql-unavailable.md`,
   `cloudflare-issue.md`).
3. Is there a new file in `platform/database/migrations/` between the two commits? That decides the way back:
   `git diff --name-only <before> <now> -- platform/database/migrations`.
4. Stop further releases to that environment until this is settled.

## Steps

1. **A function that can be switched off:** switch it off. That is not a release, and it is the fastest way
   back. On Production: **[owner]**.
2. **No new migration between the two commits:** redeploy the previous deployment. On Development and Staging
   it is a live write, recorded with its commit and UTC time. On Production: **[owner]**.
3. **A migration lies between them:** never go back to the older build, and never change or remove a
   migration file. Repair it with a new commit, first on Staging. On Production the new commit needs its own
   approval record: **[owner]**.
4. **The migration itself failed:** the failed file was undone as a whole, and the old release still runs.
   Files of the same release that ran before it stay. Read the error, repair the failed migration in a new
   commit and release that. Do not try to finish the migration in the
   database.
5. **Data was written wrongly by the bad release:** it is repaired by the owning domain's command or by a
   reviewed migration, never in the tables. Before anything is repaired, note which records are affected.
6. **The data is damaged and cannot be repaired:** **[owner]** decides about `postgresql-restore.md`. A
   restore also takes back every good change since the backup.

## Verification

- The smoke passes for the environment at the commit that should run now.
- Every service's `/health/ready` is 200, and each backend's start line carries that commit.
- The function that failed works again, tried once by a person.
- The outbox backlog falls back (`worker-queue-backlog.md`).

## Customers

**[owner]** decides whether customers are told, and what. A statement about lost or wrong records is worded
with counsel (OD-W11-14). No wording is fixed here.
