# TEST lists for incidents, complaints and claims (Development and Staging only)

**Owner:** trust-risk (FIX-RISK-009 plan section 12, R25-5 and R25-6). **Decision:** founder round 25 (2026-11-28) on OD-W5-14, OD-W6-15 and OD-W6-16: until counsel and the broker supply the real lists, clearly labelled TEST lists are activated **by the owner, in Development and Staging only**. **Status: DRAFT. Nothing here has been run; no TEST version exists in any environment.** **Script:** `scripts/staff/staff-call.mjs` ([Staff script](staff-script.md)).

## What this is and is not

- Three policies hold the closed lists that today refuse every request: `trust-risk.incident-reasons` (`OpenIncident`, `INCIDENT_REASONS_NOT_APPROVED`), `trust-risk.complaint-categories` (`OpenComplaint`, `COMPLAINT_CATEGORIES_NOT_APPROVED`) and `trust-risk.claim-outcomes` (`DecideClaim`, `CLAIM_OUTCOMES_NOT_APPROVED`). A TEST list lets staff exercise those flows end to end in Development and Staging.
- Every code below begins `TEST_`, is generic and carries **no legal or business meaning**. None is a proposal for the real list, which is the founder's with counsel (and, for claims, the broker).
- A record made under a TEST list keeps its TEST code for good (incidents, complaints and claims are append only). Treat every such record as test data.

## Production never receives these versions

- **What prevents it in the system today.** The approval (`approvePolicyVersion`) and the activation (`activatePolicyVersion`) of a policy version each refuse any version holding a value or list entry that begins `TEST_` (after leading white space, in any letter case) unless the server's configured `APP_ENV` is exactly `development` or `staging`: in Production, and in any other or missing value, the answer is `422 POLICY_TEST_VALUES_NOT_PERMITTED` and nothing is written (FIX-RISK-009 plan R25-6). The environment comes from the deployment's configuration, never from the request. Nothing else activates a version (the scheduled effective-date job only retires), so a TEST list cannot be activated in Production. Since G-SVC-006-1 the same refusal stops a version marked `placeholder: true` and, in a policy with that mark, one with a value that waits for a decision.
- **Also:** the staff script has no production target (`--environment` accepts `development` and `staging` only), and each environment has its own database, so a version created in Staging does not exist in Production.
- Never copy these bodies into a Production run sheet.

## The proposed TEST values

| Policy | Parameter | Proposed TEST codes |
| --- | --- | --- |
| `trust-risk.incident-reasons` | `reasonCodes` | `TEST_INCIDENT_REASON_A`, `TEST_INCIDENT_REASON_B`, `TEST_INCIDENT_REASON_C` |
| `trust-risk.complaint-categories` | `categoryCodes` | `TEST_COMPLAINT_CATEGORY_A`, `TEST_COMPLAINT_CATEGORY_B`, `TEST_COMPLAINT_CATEGORY_C` |
| `trust-risk.claim-outcomes` | `outcomeCodes` | `TEST_CLAIM_OUTCOME_A`, `TEST_CLAIM_OUTCOME_B`, `TEST_CLAIM_OUTCOME_C` |

Each list is one version at the global scope (`"scope": {}`), which is the scope the three commands read.

## Who does each step

- **Creator** (`createPolicyVersion`, `validatePolicyVersion`): a staff member (`platform_admin`), signed in with both factors.
- **Approver** (`approvePolicyVersion`): **on Staging, always a second staff member, not the creator** (`POLICY_APPROVAL_SEPARATION_REQUIRED` otherwise; ADR-0010 PE-19). **On Development**, a second staff member as well, unless the creator is the sole active holder of `policy-version.approve` (OD-0010-1: the creator may then approve with a reason, and the audit row marks the self-approval).
- **Activator and retirer** (`activatePolicyVersion`, `retirePolicyVersion`): the owner, or a staff member the owner names.
- `approvePolicyVersion`, `activatePolicyVersion` and `retirePolicyVersion` are **power actions**: sign in again within the 15 minutes before each, or the API answers `AUTH_RECENT_SIGN_IN_REQUIRED`.
- Hand the session to the terminal as [Staff script](staff-script.md) "Before a run" says (`read -rs S`, then `FIXORA_STAFF_SESSION="$S"` in front of each command, or the script's hidden prompt). **Never put a session value in a command, a file or a ticket.** The commands below assume the variable is supplied that way.

## The commands (one per step)

Replace `<env>` with `development` or `staging`. Run every mutation with `--dry-run` first and read the printed body. Each answer carries `policy_version_id` and `version`; the next step's `expected_version` is the `version` of the last answer (read it again with `getPolicyVersion` if unsure). After no answer, repeat the same command with the `--idempotency-key` the script printed.

### Incident reasons

```sh
node scripts/staff/staff-call.mjs call createPolicyVersion --environment <env> \
  --param policyName=trust-risk.incident-reasons \
  --body '{"scope": {}, "values": {"reasonCodes": ["TEST_INCIDENT_REASON_A", "TEST_INCIDENT_REASON_B", "TEST_INCIDENT_REASON_C"]}}'
node scripts/staff/staff-call.mjs call validatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> --body '{"expected_version": <n>}'
# the approver (a second staff member; see "Who does each step"):
node scripts/staff/staff-call.mjs call approvePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "TEST list for Development and Staging only (founder round 25); not the real reason list"}'
# the owner:
node scripts/staff/staff-call.mjs call activatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Activate the TEST incident reason list (founder round 25)"}'
```

### Complaint categories

```sh
node scripts/staff/staff-call.mjs call createPolicyVersion --environment <env> \
  --param policyName=trust-risk.complaint-categories \
  --body '{"scope": {}, "values": {"categoryCodes": ["TEST_COMPLAINT_CATEGORY_A", "TEST_COMPLAINT_CATEGORY_B", "TEST_COMPLAINT_CATEGORY_C"]}}'
node scripts/staff/staff-call.mjs call validatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> --body '{"expected_version": <n>}'
node scripts/staff/staff-call.mjs call approvePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "TEST list for Development and Staging only (founder round 25); not the real category list"}'
node scripts/staff/staff-call.mjs call activatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Activate the TEST complaint category list (founder round 25)"}'
```

### Claim outcomes

```sh
node scripts/staff/staff-call.mjs call createPolicyVersion --environment <env> \
  --param policyName=trust-risk.claim-outcomes \
  --body '{"scope": {}, "values": {"outcomeCodes": ["TEST_CLAIM_OUTCOME_A", "TEST_CLAIM_OUTCOME_B", "TEST_CLAIM_OUTCOME_C"]}}'
node scripts/staff/staff-call.mjs call validatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> --body '{"expected_version": <n>}'
node scripts/staff/staff-call.mjs call approvePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "TEST list for Development and Staging only (founder round 25); not the real outcome list"}'
node scripts/staff/staff-call.mjs call activatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Activate the TEST claim outcome list (founder round 25)"}'
```

A decided claim then closes only after remediation, and closing publishes `CLAIM_CLOSED` (Commerce releases that claim's payout hold once FIX-COM-004 is deployed). With an active claim outcome list, one person may open and decide the same claim in Development and Staging (OD-RISK-009-03).

## Retiring a TEST list

When the real list is approved, or when the owner ends the test, retire the TEST version (one command per version; read its `version` first):

```sh
node scripts/staff/staff-call.mjs call getPolicyVersion --environment <env> --param versionId=<policy_version_id>
node scripts/staff/staff-call.mjs call retirePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Retire the TEST list (founder round 25)"}'
```

Retiring stops new requests from using the codes; it does not change the records already made with them. Activating the real list later closes an open-ended TEST version at the same scope by itself (PE-16), but retire it explicitly so the history says why it ended.

## Evidence

Keep the script's `intent` and `outcome` lines of each step (`~/.local/state/fixora-staff/audit-<env>.jsonl`) with the run record, as [Staff script](staff-script.md) "The record" says.
