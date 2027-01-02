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
| `fixora-api failed to start`, `fixora-worker failed to start` or `fixora-ai-worker failed to start` | service logs. For a refused setting the lines read `CONFIG_MISSING` or `CONFIG_INVALID` instead, each with the setting's name and never its value. The AI worker has no health check: this line and its deployment state are the only signs |
| `database migrations pending; not starting` | a worker waited 240 seconds for the release step and gave up: step 5 below |
| `database ledger is ahead of this build; not starting`, `DATABASE_MIGRATION_AHEAD` | Production: an older build was deployed over a newer database |
| `DATABASE_MIGRATION_DRIFT`, `DATABASE_MIGRATION_FAILED` or `DATABASE_MIGRATION_LOCKED` in the pre-deploy step | the deployment log of `fixora-api` |
| `DATABASE_COMMIT_UNKNOWN` in the pre-deploy step | the same log. The migration **may have been applied**: step 4 below |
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

1. **A function that can be switched off.** Three things to know first:
   - No function has a feature flag today, so there is none to switch off.
   - Once there is one, a second person has to approve the change.
   - A few functions have a switch in a service's variables (for example `DIAGNOSIS_PROCESSING`). Changing it
     redeploys that service, and the manifest in `deploy/railway/` has to say the same.

   On Production: **[owner]**.
2. **No new migration between the two commits:** in Railway's dashboard, roll each service that the release
   changed back to its previous deployment (Deployments, the menu of that deployment, Rollback), the web apps
   included. The command line can deploy an older commit too (`deploy/railway/README.md`), but whether
   that is the same as a Rollback is not established. Let nothing merge to `main` meanwhile: on Development and Staging
   the next green commit deploys over the rollback. There it is a live write, recorded with its commit
   and UTC time. On Production: **[owner]**.
3. **A migration lies between them:** never go back to the older build, and never change or remove a
   migration file. Repair it with a new commit, first on Staging. On Production the new commit needs its own
   approval record: **[owner]**. One more reason, once voice input is open (FIX-ID-010; closed today): after the
   first person has agreed to it, an older build that does not know this consent cannot read that person's consent
   history or build the copy of their data.
4. **The migration itself failed.** The failed file was undone as a whole; files of the same release that ran
   before it stay. With `DATABASE_COMMIT_UNKNOWN` nobody knows yet. Redeploy the **same** commit of
   `fixora-api`: its pre-deploy step runs `migrate --plan` with the right files, and applies only what is missing.
   Do not run the plan inside the API that still runs: it is the old build, does not know the new file, and may
   answer `DATABASE_MIGRATION_DRIFT` because the database is ahead of it. On Production: **[owner]**. Not every service is still the old one:

   | Service | What runs now |
   | --- | --- |
   | `fixora-api`, `fixora-worker` | the old release; the new one did not become healthy |
   | `fixora-ai-worker` | **nothing that works.** The old one is already gone, and the new one stops after 240 seconds. Diagnosis cases wait |
   | the five web apps | each deploys on its own and may already be the **new** one, in front of the old API |

   Read the error, repair the failed migration in a new commit and release that. Do not try to finish the
   migration in the database. If the repair takes long, the previous deployment of `fixora-ai-worker` and of the
   web apps can be redeployed as in step 2. In Production the older AI worker refuses to start when any file of the
   release was applied.
5. **`database migrations pending; not starting`:** see whether the release step of `fixora-api` finished later
   than the worker waited. If it finished, the worker needs the **same** commit again, not an older one: redeploy
   that commit for that worker (`deploy/railway/README.md`, "Gate timeout"), then run the smoke. The AI worker may
   have started by itself on one of its restarts; look first. If the release step failed, go to step 4. On
   Production: **[owner]**.
6. **Data was written wrongly by the bad release:** it is repaired by the owning domain's command or by a
   reviewed migration, never in the tables. Before anything is repaired, note which records are affected.
7. **The data is damaged and cannot be repaired:** **[owner]** decides about `postgresql-restore.md`. A
   restore also takes back every good change since the backup.

## Verification

- The smoke passes for the environment at the commit that should run now. After a rollback on Staging, name the
  older commit and say that it is meant:
  `node scripts/railway/smoke.mjs --environment staging --sha <older commit> --rolled-back`. Without the last
  option it refuses, because `main` deployed something newer. Production needs no option. Development has none:
  there the smoke cannot judge a rollback, so check the next three points by hand.
- `/health/ready` is 200 on `fixora-api` and `fixora-worker`, and `/health` on the five web apps. The AI worker
  has neither: its deployment is `SUCCESS`, and its logs show the start line and no `failed to start`.
- Each backend's start line carries that commit.
- The old worker has logged `fixora-worker stopped` or `fixora-ai-worker stopped`. Once the waiting time of
  `deploy/railway/README.md` is applied, it gets 45 seconds on Development and Staging, so it may still run for
  that long beside the new one. Without that line it was cut off: a job it held is delivered again by itself.
- The function that failed works again, tried once by a person.
- The outbox backlog falls back (`worker-queue-backlog.md`).

## Customers

**[owner]** decides whether customers are told, and what. A statement about lost or wrong records is worded
with counsel (OD-W11-14). No wording is fixed here.
