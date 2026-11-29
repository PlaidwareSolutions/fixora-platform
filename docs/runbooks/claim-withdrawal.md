# Withdrawing a claim opened in error

**Owner:** trust-risk (FIX-RISK-009 withdrawal; founder round 25, OD-RISK-009-04 option A; founder round 31, OD-RISK-009-05 option A). **Implementation record:** `docs/implementation/FIX-RISK-009-withdrawal-plan.md`.

## Deploy order (read before the Part B release)

- The withdrawal shipped in two merges. **Part A** taught Commerce's `commerce.claim-closed` consumer to read `CLAIM_CLOSED` versions 1 and 2. **Part B** makes Trust & Risk publish version 2 for every close and adds the withdrawal.
- **Part B must not be deployed to an environment before Part A's `fixora-worker` is live there.** A worker that does not list version 2 records each version 2 `CLAIM_CLOSED` as a contract violation (`event-consumer:commerce.claim-closed`, `EVENT_CONTRACT_VIOLATION`), and its redispatch sweep then marks the row settled. No automatic or operator path redelivers a settled row (gap G-RISK-009-3), so that claim's payout hold would stay in place.
- Check before the Part B release, per environment: the running `fixora-worker` build contains Part A (its commit is an ancestor of the deployed worker commit). If the worker cannot be confirmed, do not release Part B there.
- If a version 2 `CLAIM_CLOSED` was nevertheless refused by an old worker: do not edit any table. Record the event id and ask engineering; the remedy is G-RISK-009-3's.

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
