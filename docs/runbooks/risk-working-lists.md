# Working lists for complaints and incidents (Development and Staging only)

**Owner:** trust-risk. **Decision:** the owner, 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-working-risk-lists.md`), on OD-W6-15 and OD-W5-14: the two lists below are approved **for Development and Staging**; Production stays refused until counsel has reviewed them. **Status: DRAFT. Nothing here has been run; no version of these lists exists in any environment.** **Script:** `scripts/staff/staff-call.mjs` ([Staff script](staff-script.md)).

## What this is and is not

- `trust-risk.complaint-categories` and `trust-risk.incident-reasons` hold the closed lists that today refuse every `OpenComplaint` (`COMPLAINT_CATEGORIES_NOT_APPROVED`) and `OpenIncident` (`INCIDENT_REASONS_NOT_APPROVED`). These lists let staff work complaints and incidents with meaningful codes in Development and Staging, and prove the Operations screens (FIX-OPSW-009) against a real server.
- They were drafted by the engineering lead without legal input. They are **not** the lists the founder and counsel approve for Production (founder round 17); counsel may change any code. The meanings below are a reading aid; the system stores the code only.
- A record made under one of these lists keeps its code for good (complaints and incidents are append only).
- They replace the need for the TEST complaint and incident lists of [TEST lists](risk-test-lists.md); the TEST claim outcome list there is unchanged (no working outcome list is approved).

## Production does not receive these versions

- Unlike a `TEST_` value, nothing in the server refuses these codes in Production. What keeps them out is procedure: the staff script has no production target (`--environment` accepts `development` and `staging` only), each environment has its own database, and the owner's decision limits these lists to Development and Staging.
- Never copy these bodies into a Production run sheet before counsel's review is recorded as a founder decision.

## The lists

Complaint categories (`trust-risk.complaint-categories`, `categoryCodes`):

| Code | Meaning (reading aid) |
| --- | --- |
| `LATE_OR_NO_SHOW` | arrived late or did not come |
| `WORK_QUALITY` | the work was done poorly |
| `INCOMPLETE_WORK` | the job was left unfinished |
| `UNPROFESSIONAL_CONDUCT` | rude or inappropriate behaviour |
| `SITE_LEFT_UNCLEAN` | mess or debris left behind |
| `PRICE_OR_SCOPE_DISPUTE` | disagreement about price or what was agreed |
| `POOR_COMMUNICATION` | no updates or unreachable |
| `OTHER` | none of the above |

Incident reasons (`trust-risk.incident-reasons`, `reasonCodes`):

| Code | Meaning (reading aid) |
| --- | --- |
| `PROPERTY_DAMAGE` | damage to the home or belongings |
| `PERSONAL_INJURY` | anyone hurt during the visit |
| `WATER_DAMAGE` | leak or flooding caused during service |
| `FIRE_OR_ELECTRICAL_EVENT` | fire, shock or electrical fault |
| `GAS_LEAK` | gas smell or leak |
| `SAFETY_HAZARD_FOUND` | a dangerous condition found on site |
| `THEFT_OR_LOSS_REPORTED` | something reported missing |
| `THREAT_OR_HARASSMENT` | threats or harassment by or toward anyone on site |

Each list is one version at the global scope (`"scope": {}`), which is the scope the two commands read.

## Who does each step

As [TEST lists](risk-test-lists.md) "Who does each step": a staff member creates and validates; a second staff member approves (on Staging always; on Development unless the creator is the sole holder of `policy-version.approve`); the owner, or a staff member the owner names, activates. Approve and activate are power actions: sign in again within the 15 minutes before each. Never put a session value in a command, a file or a ticket.

## The commands (one per step)

Replace `<env>` with `development` or `staging`. Run every mutation with `--dry-run` first and read the printed body. Each answer carries `policy_version_id` and `version`; the next step's `expected_version` is the `version` of the last answer. After no answer, repeat the same command with the `--idempotency-key` the script printed.

### Complaint categories

```sh
node scripts/staff/staff-call.mjs call createPolicyVersion --environment <env> \
  --param policyName=trust-risk.complaint-categories \
  --body '{"scope": {}, "values": {"categoryCodes": ["LATE_OR_NO_SHOW", "WORK_QUALITY", "INCOMPLETE_WORK", "UNPROFESSIONAL_CONDUCT", "SITE_LEFT_UNCLEAN", "PRICE_OR_SCOPE_DISPUTE", "POOR_COMMUNICATION", "OTHER"]}}'
node scripts/staff/staff-call.mjs call validatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> --body '{"expected_version": <n>}'
# the approver (a second staff member):
node scripts/staff/staff-call.mjs call approvePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Working complaint category list for Development and Staging (owner decision 2026-12-02); not reviewed by counsel"}'
# the owner:
node scripts/staff/staff-call.mjs call activatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Activate the working complaint category list (owner decision 2026-12-02)"}'
```

### Incident reasons

```sh
node scripts/staff/staff-call.mjs call createPolicyVersion --environment <env> \
  --param policyName=trust-risk.incident-reasons \
  --body '{"scope": {}, "values": {"reasonCodes": ["PROPERTY_DAMAGE", "PERSONAL_INJURY", "WATER_DAMAGE", "FIRE_OR_ELECTRICAL_EVENT", "GAS_LEAK", "SAFETY_HAZARD_FOUND", "THEFT_OR_LOSS_REPORTED", "THREAT_OR_HARASSMENT"]}}'
node scripts/staff/staff-call.mjs call validatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> --body '{"expected_version": <n>}'
# the approver (a second staff member):
node scripts/staff/staff-call.mjs call approvePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Working incident reason list for Development and Staging (owner decision 2026-12-02); not reviewed by counsel"}'
# the owner:
node scripts/staff/staff-call.mjs call activatePolicyVersion --environment <env> \
  --param versionId=<policy_version_id> \
  --body '{"expected_version": <n>, "reason": "Activate the working incident reason list (owner decision 2026-12-02)"}'
```

## Changing or ending a list

A changed list is a new version (create, validate, approve, activate); activating it closes the earlier open-ended version at the same scope (PE-16). To end a list, retire its version as [TEST lists](risk-test-lists.md) "Retiring a TEST list" shows. Neither changes the records already made.

## Evidence

Keep the script's `intent` and `outcome` lines of each step (`~/.local/state/fixora-staff/audit-<env>.jsonl`) with the run record.
