# Withdrawing a claim opened in error

**Owner:** trust-risk (FIX-RISK-009 withdrawal; founder round 25, OD-RISK-009-04 option A; founder round 31, OD-RISK-009-05 option A). **Implementation record:** `docs/implementation/FIX-RISK-009-withdrawal-plan.md`.

## Deploy order (read before the Part B release)

- The withdrawal shipped in two merges. **Part A** taught Commerce's `commerce.claim-closed` consumer to read `CLAIM_CLOSED` versions 1 and 2. **Part B** makes Trust & Risk publish version 2 for every close and adds the withdrawal.
- **Part B must not be deployed to an environment before Part A's `fixora-worker` is live there.** A worker that does not list version 2 records each version 2 `CLAIM_CLOSED` as a contract violation (`event-consumer:commerce.claim-closed`, `EVENT_CONTRACT_VIOLATION`), and its redispatch sweep then marks the row settled. No automatic path redelivers it; only the operator's redelivery command does, by hand, after Part A is live (`docs/runbooks/event-redelivery.md`, G-PLAT-EVT-REDELIVER-1), and until then that claim's payout hold stays in place.
- **The check, per environment, before the Part B release.** Read the commit of the running `fixora-worker` deployment the way the smoke check does (`scripts/railway/smoke.mjs`, `readDeploymentList` and `activeDeployment`): from the environment's link directory, with the project and environment ids of `deploy/railway/<environment>.json` (`project.id`, `environment.id`),

  ```sh
  railway deployment list --service fixora-worker --project <project.id> \
    --environment <environment.id> --limit 20 --json
  ```

  and take the newest entry in a current state (`SUCCESS`, `SLEEPING` or `CRASHED`, `CURRENT_DEPLOYMENT` at `scripts/railway/smoke.mjs:167`; a `CRASHED` worker is not live, so treat it as a failed check); its commit is `meta.commitHash` (`deploymentEntries`, `smoke.mjs:454-468`). Then, in the repository, with `<part-a>` the commit that merged Part A into the deployed branch:

  ```sh
  git merge-base --is-ancestor <part-a> <meta.commitHash> && echo "Part A is live"
  ```

  The check passes only on exit code 0. If the deployment list cannot be read, no entry is current, or the check fails, Part B is not released there.
- **The lead's train launch refuses Part B until this check has passed in each environment it deploys to** (Development and Staging today; Production when it exists).
- **Once Part B is live in an environment, never roll `fixora-worker` back past Part A there.** A worker without Part A refuses version 2, and what it refuses is not redelivered (below).
- If a version 2 `CLAIM_CLOSED` was nevertheless refused (an old worker, or a delivery that exhausted its retries): do not edit any table. Once a worker that reads version 2 is live, redeliver the event to `commerce.claim-closed` with the operator's redelivery command (`docs/runbooks/event-redelivery.md`, G-PLAT-EVT-REDELIVER-1): the event id is the `job_id` of the open `event-consumer:commerce.claim-closed` record. Until it reads `DELIVERED` or `ALREADY_APPLIED`, that claim's payout hold stays in place. An event 30 days less one hour old or older cannot be redelivered by it: record the event id and ask engineering. No payout reads a hold yet.

## Withdrawing a claim

- **Who:** a staff member holding `risk.claim.progress` (`platform_admin` today), signed in within the last 15 minutes. In Production the person who opened the claim may not withdraw it (`CLAIM_WITHDRAWAL_SEPARATION_REQUIRED`); in Development and Staging one person may do both.
- **When:** only while the claim is `OPEN` or `EVIDENCE_GATHERING`. A claim in `REVIEW` or later is refused (`CLAIM_TRANSITION_INVALID`).
- **What happens:** the claim moves to `CLOSED` with no outcome; one audit row `risk.claim.withdraw` names who did it with the fixed reason `WITHDRAWN_IN_ERROR`; `CLAIM_CLOSED` version 2 is published and Commerce releases the claim's payout hold. No reason text is taken.
- **Command** (the audited staff script, `docs/runbooks/staff-script.md`):

```sh
node scripts/staff/staff-call.mjs call getClaim --environment <env> --param claimId=<claim_id>
node scripts/staff/staff-call.mjs call withdrawClaim --environment <env> \
  --param claimId=<claim_id> --body '{"expected_version": <version from getClaim>}'
```

A `VERSION_CONFLICT` means the claim changed since it was read: read it again and decide again.
