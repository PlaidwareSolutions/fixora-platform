# Staff script (the audited API client)

**Owner:** platform (built under FIX-VS-003 Part 2b). **Decisions:** OD-W2-05 (case review in the alpha: an audited script or API client run by a named engineer), OD-W3-11 (the same for onboarding decisions), OD-W4-01 option A (the interim dispatch fallback). **Script:** `scripts/staff/staff-call.mjs`. **Related:** [Staff second factor](staff-second-factor.md), [Diagnosis review](diagnosis-review.md).

This is the committed script those decisions name. It is for the internal alpha and the Staging proofs. It is **not** the staff surface: the Operations application stays the way staff work before any invited user (rule R-1, `apps/operations/README.md`).

## What it does and does not do

- It sends **one** staff operation of the API contract per run, as the staff member who is signed in, and appends one line to a local audit file.
- It may call every operation under `/api/v1/manage/`, every plain read, and two named mutations (`inviteToOrganization`, `revokeOrganizationInvitation`). `node scripts/staff/staff-call.mjs list` prints them. Anything else is refused.
- It targets Development or Staging only, at the API host of `deploy/cloudflare/<environment>.json`. There is no production target and no host option.
- It grants nothing. The API decides every call: the role, two factors, a session no older than 8 hours, and for power actions a sign-in within 15 minutes ([Staff second factor](staff-second-factor.md)). The API's audit row, with the actor's internal id, is the authoritative record; the local file is run evidence.
- It never signs in, never sees a sign-in code, and never prints or stores the session.

## Before a run

1. **Be a staff identity.** A `platform_admin` assignment with an authenticator enrolled. A fresh environment has no first administrator: the first one is created by the owner-approved bootstrap, never by this script.
2. **Sign in yourself, with both factors**, in the Operations console. On Staging the console has no public host yet (OD-SEC-002-06, OD-SEC-002-07 open), so it is run locally over https and the owner decides, for that session only, whether its origin is added to the Staging API's allowed origins; the origin is removed when the session ends. Never add an `http://localhost` origin, and never change a deployed service's `APP_ENV`.
3. **Hand the session to your own terminal, not to anyone else.** In the browser's developer tools, copy the value of the `stytch_session` cookie of the console's origin. Then, in the terminal that will run the script:

   ```sh
   read -rs FIXORA_STAFF_SESSION && export FIXORA_STAFF_SESSION   # paste, press Enter; nothing is shown
   ```

   Or leave the variable unset and paste it at the script's hidden prompt on each call. Never put it on a command line, in a file, in a chat or in a ticket. `unset FIXORA_STAFF_SESSION` when the run ends, and sign out in the console.

## Running a call

```sh
node scripts/staff/staff-call.mjs describe approveTechnician      # the parameters and the body schema
node scripts/staff/staff-call.mjs call approveTechnician --environment staging \
  --param technicianId=<id> --body '{"expected_version": 4}' --dry-run   # prints the request, sends nothing
node scripts/staff/staff-call.mjs call approveTechnician --environment staging \
  --param technicianId=<id> --body '{"expected_version": 4}'
```

The script prints the request, reads `GET /api/v1/me` and prints the **actor** (your internal user id), asks you to type `yes` for a mutation, sends it, and prints the status, the error code and the answer. Exit code 0 is a 2xx answer, 1 a refusal by the API or no answer, 2 a refusal by the script before anything was sent.

- **Versions.** Most decisions carry `expected_version`: the version of the record you last read. Read it first (`getTechnician`, `getCredential`, `getPolicyVersion`); each answer carries the next one.
- **No answer.** The outcome of a mutation is then unknown. Repeat the same call with the `--idempotency-key` the script printed: the API replays the stored result or applies it once.
- **Refusals you will meet.** `AUTH_MULTI_FACTOR_REQUIRED` (the session has one factor), `AUTH_SESSION_TOO_OLD` (sign in again; power actions need a sign-in within 15 minutes), `AUTH_FORBIDDEN` (no staff role), and the domain's own fail-closed codes.
- **Bodies with personal data** go in a file (`--body-file`), not on the command line.

## The record

One JSON line per call that was sent, in `~/.local/state/fixora-staff/audit-<environment>.jsonl` (private to your user; `--audit-file` names another path): time, environment, actor id, operation, path, the body's key names and SHA-256, the idempotency key, the correlation id, the status and the error code. It holds no session, no body value and no answer body. Attach the lines of a run to its evidence, and use the correlation id to find the API log line, the audit row and the outbox row of each step.

## The staff legs of the exit proofs

The ids below come from the answers of earlier steps or from the contractor and technician screens. Each line is one `call`.

**Onboarding (FIX-VS-003 Part 2b, plan section 7.1).**

| Step | Operation | Parameters and body |
| --- | --- | --- |
| Create the company | `createContractor` | body `{"legal_name": "..."}` (a synthetic name) |
| Invite its first administrator | `inviteToOrganization` | `organizationId`; body `{"role_keys": ["contractor_admin"]}` |
| Find the records | `listTechnicianCredentials`, `listContractorCredentials` | `technicianId`, `contractorId` |
| Verify each record | `startCredentialVerification`, then `verifyCredential` | `credentialId`; body `{"expected_version": n}` |
| Confirm the steps | `confirmOnboardingStep` | `technicianId`, `step` (`identity`, `documents`, `training`, `sandbox`); body `{"expected_version": n}` |
| Confirm payment readiness | `confirmPaymentReadiness` | `technicianId`; body `{"expected_version": n, "reason_code": "..."}` |
| Approve, then activate | `approveTechnician`, `activateTechnician` | `technicianId`; body `{"expected_version": n}` |
| Read eligibility | `getTechnicianEligibility` | `technicianId` |
| Clear a block (a second staff member) | `overrideEligibilityBlock` | `blockId`; body `{"clear_reason_code": "MANUAL_STAFF_CLEAR", "reason": "..."}` |

On Staging as shipped the fail-closed answers are the expected ones: `SUPPLY_STEP_GATE_UNDETERMINED` with no step policy, `NO_ACTIVE_REQUIREMENTS` and `SUPPLY_NOT_ELIGIBLE` with no compliance version. A fixture policy is authored through the policy operations (`createPolicyVersion`, `validatePolicyVersion`, `approvePolicyVersion`, `activatePolicyVersion`, and `retirePolicyVersion` afterwards) by **two different staff members** (the author cannot approve on Staging), labelled as a fixture, with opaque codes and no real value.

**Open for the Staging run, not solved by this script:** no API operation places a staff block (the local journey uses its test control server), so the manual fallback leg needs either a block the system creates itself or a decision on how a fixture block is placed; and the fixture policy bodies for the step gates and the compliance version are written with the run sheet, from the policies' own schemas.

**Dispatch (FIX-VS-004 Part 2, plan section 8; OD-W4-01 option A).** `startMatching`, `generateMatchCandidates`, `getMatchCandidates`, `offerJob`, `listOpenDispatchExceptions`, `escalateManualDispatch` and `assignTechnician` (body `{"assignee_technician_id": "..."}`), each with `requestId`.

**Case review (OD-W2-05).** The steps of [Diagnosis review](diagnosis-review.md): `listHeldCases`, `routeHeldCaseToReview`, `listHumanReviewQueue`, `getDiagnosticEvidence`, `startHumanReview`, `closeWithSafetyGuidance`, `concludeHeldCaseWithResult`.
