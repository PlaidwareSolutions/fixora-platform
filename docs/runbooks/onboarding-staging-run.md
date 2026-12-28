# The onboarding run on Staging (FIX-VS-003 Part 2b run sheet)

**Owner:** platform (FIX-VS-003). **Plan:** `docs/implementation/FIX-VS-003-plan.md` sections 7.1, 7.3 and 7.4. **Tool:** [Staff script](staff-script.md). **Related:** [Staff second factor](staff-second-factor.md).

One joint session of about an hour, the owner and Claude. It proves the technician onboarding journey on Staging with real sign-in and real staff decisions, and closes Wave 3. Every identity, company and record in it is synthetic.

## Who does what

- **The owner** signs in as each person, reads sign-in codes and authenticator codes, pastes each session into their own terminal, and runs every `staff-call` command. No session, code or one-time link is pasted into chat.
- **Claude** hands over each command with its ids filled in, reads Staging's logs and database (read-only) for the evidence, changes the one Staging variable below at the owner's yes, and writes the run record.

## The people

| Name here | Identity | Used for |
| --- | --- | --- |
| Staff A | the first staff identity (`platform_admin`, authenticator enrolled) | authors policy versions; onboarding decisions |
| Staff B | the second staff identity (`platform_admin`, authenticator enrolled) | approves and activates policy versions; clears the block |
| Administrator | a synthetic `kfnawaz+fx…` address | the company's administrator, in the contractor application |
| Technician | a synthetic `kfnawaz+fx…` address with no Fixora account yet | the invitee, in the technician application |

Two browser profiles (or one normal and one private window) keep Staff A and Staff B apart. Approving, activating, retiring and clearing a block each need a sign-in within the last 15 minutes: sign in again when the API answers `AUTH_RECENT_SIGN_IN_REQUIRED`.

## Before the session

1. **The owner's yes, for this session only:** Claude adds `https://localhost:3003` to the Staging API's allowed origins so the Operations console, run locally over https, can sign staff in. It is removed at the end (step 9). Never an `http://localhost` origin, never a change of `APP_ENV`.
2. `main` is green and the last smoke passed on Staging.
3. Each terminal that will run the script: `read -rs S`, paste the session cookie, Enter. Staff A, Staff B and the Technician each use their own terminal and their own `--audit-file` (for example `~/.local/state/fixora-staff/run-vs003-staff-a.jsonl`).

Every command below is `FIXORA_STAFF_SESSION="$S" node scripts/staff/staff-call.mjs call <operation> --environment staging ...`. `describe <operation>` prints the parameters and the body. Each answer carries the `version` the next call on the same record needs.

## The run

### 1. Fail-closed first (Staff A)

Nothing is prepared yet, so Staging must refuse. `listPolicies` shows no active version. These refusals are collected at steps 5 and 6: `SUPPLY_STEP_GATE_UNDETERMINED`, `NO_ACTIVE_REQUIREMENTS`, `SUPPLY_NOT_ELIGIBLE`.

### 2. The service region (Staff A)

Staging has one region, closed, with no ZIP codes.

| Call | Parameters and body |
| --- | --- |
| `listMarkets` | read the region id and its version |
| `updateServiceRegionCoverage` | `serviceRegionId`; body `{"expected_version": n, "postal_codes": ["77406", "77407"]}` (the pilot ZIP codes of FD-01) |
| `openServiceRegion` | `serviceRegionId`; body from `describe` |

The region stays open after the run: the Wave 4 run and the cofounder's testing need it.

### 3. The company and its people

| Who | Step |
| --- | --- |
| Staff A | `createContractor`, body `{"legal_name": "Fixture Onboarding Co (synthetic)"}`; keep `data.id` |
| Staff A | `inviteToOrganization`, `organizationId`, body `{"role_keys": ["contractor_admin"], "invited_email": "…"}`, the address the administrator signs in with (use `--body-file`). The answer's `acceptance_link` is a one-time secret: open it yourself, keep it out of chat |
| Administrator | opens the link on the contractor application (`fixora-staging-contractor.nawazcoded.me`), signs in by email code, accepts |
| Administrator | invites the technician on the Technicians screen, by the address the technician signs in with; copies the one-time link |
| Technician | opens the link on the technician application (`fixora-staging-technician.nawazcoded.me`), signs in by email code, registers and accepts on one click |

### 4. The technician's profile (no screen yet; plan section 7.4)

| Who | Call | Parameters and body |
| --- | --- | --- |
| Staff A | `getTechnician` | `technicianId`; read `version` |
| Technician | `createTechnicianProfile` | `technicianId`; body `{"expected_version": n}`. Check the actor line is the technician before typing `yes` |
| Technician | `submitTechnicianProfile` | `technicianId`; body `{"expected_version": n}` |

### 5. Agreement, records, documents, zone (Administrator, in the contractor application)

1. Accept the interim agreement `INTERIM-2026-11`.
2. On the technician's screen, submit a licence record: code `FIXTURE_TRADE_LICENCE`, number `FIXTURE-0001`, issuer `Fixture Authority`, jurisdiction `US-TX`, expiry `2035-01-01`. Upload a small PDF. The screen says the document is received and not reviewed.
3. On Insurance, record: code `FIXTURE_LIABILITY_RECORD`, carrier `Fixture Carrier`, policy `FIXTURE-0001`, start `2026-01-01`, expiry `2035-01-01`. Upload a PDF.
4. On the technician's screen, submit a third record for the fallback leg: code `FIXTURE_SHORT_LIVED`, expiry **tomorrow's date in UTC**. Upload a PDF.
5. On Service zones, confirm a zone in the open region.

If an upload is refused or the screen says upload is not available, record which and go on (checklist item 2).

Then Staff A reads `getTechnicianEligibility`: not eligible, `NO_ACTIVE_REQUIREMENTS`.

### 6. Staff decisions with the gates closed, then opened

**Verify the three records (Staff A).** `listTechnicianCredentials` and `listContractorCredentials` for the ids and versions; for each: `startCredentialVerification`, then `verifyCredential`, body `{"expected_version": n}`.

**The gate is closed (Staff A).** `confirmOnboardingStep`, `technicianId`, `step=identity`, body `{"expected_version": n}` answers 422 `SUPPLY_STEP_GATE_UNDETERMINED`. Record it.

**Open the five step gates (Staff A authors, Staff B approves and activates).** For each of `supply.onboarding.identity.staff-attestation`, `…documents…`, `…training…`, `…sandbox…`, `…approval…`:

| Who | Call | Parameters and body |
| --- | --- | --- |
| Staff A | `createPolicyVersion` | `policyName`; body `{"scope": {}, "values": {"staffAttestationAccepted": true}}` |
| Staff A | `validatePolicyVersion` | `versionId`; body `{"expected_version": n}` |
| Staff B | `approvePolicyVersion` | `versionId`; body `{"expected_version": n, "reason": "Fixture for the FIX-VS-003 Staging run"}` |
| Staff B | `activatePolicyVersion` | `versionId`; same body shape |

Once, as a check: Staff A tries `approvePolicyVersion` on a version Staff A authored and is refused.

**Confirm and approve (Staff B, who authored none of the technician's records).** `confirmOnboardingStep` for `identity`, then `documents`; `confirmPaymentReadiness` with body `{"expected_version": n, "reason_code": "PAYEE_DETAILS_VERIFIED"}` (the only approved code, founder round 34); `confirmOnboardingStep` for `training`, then `sandbox`; `approveTechnician`. The contractor screen shows the records as Verified and the status Approved.

### 7. Activation

1. Staff B: `activateTechnician` answers 422 `SUPPLY_NOT_ELIGIBLE` (no compliance version). Record it.
2. The compliance fixture, same four calls as above on `trust-risk.technician-compliance`, Staff A authoring and Staff B approving: body `{"scope": {}, "values": {"requiredCredentialCodes": ["FIXTURE_TRADE_LICENCE", "FIXTURE_LIABILITY_RECORD"], "requiredSkillIds": []}}`. `FIXTURE_SHORT_LIVED` is deliberately not in the list.
3. Staff B: `getTechnicianEligibility` is eligible; `activateTechnician` answers 200. Claude traces that call's correlation id through the API log, the audit row, the outbox row and the worker's consumer line.

### 8. The manual fallback (may finish after the session)

The short-lived record expires at 00:00 UTC. The hourly scan then expires it and Trust & Risk places a block: the technician is no longer eligible and the contractor screen follows. No API lists blocks yet, so Claude reads the block id from Staging's database (read-only) and hands it over. A staff member with a fresh sign-in sends `overrideEligibilityBlock`, `blockId`, body `{"clear_reason_code": "MANUAL_STAFF_CLEAR", "reason": "Fixture block of the FIX-VS-003 Staging run"}`; eligibility returns. If 00:00 UTC falls outside the session, this is one more five-minute sitting, and the run record gives both times.

### 9. Closing

1. Staff B retires the six fixture versions: `retirePolicyVersion`, `versionId`, body `{"expected_version": n, "reason": "End of the FIX-VS-003 Staging run"}`. `listPolicies` shows none active; a step confirmation is `SUPPLY_STEP_GATE_UNDETERMINED` again. (If the Wave 4 run follows directly, retire after it instead and say so in the record.)
2. Claude removes `https://localhost:3003` from the Staging API's allowed origins and verifies the configuration.
3. Sign out everywhere; `unset S` in every terminal.
4. The synthetic company, technician and records stay, marked synthetic by their names; nothing is deleted (OD-W3-09 is unset).

## Evidence Claude records

The audit-file lines of every call; for each hop one correlation id through the API log, the audit row, the outbox row and, where a consumer exists, the worker log; the fail-closed answers of steps 1, 6 and 7; the Staging values of the invitation lifetime, the evidence limits and the agreement source (checklist item 10); the two private objects in storage and that neither is publicly readable; the times of the fallback leg. The record goes into plan section 7 and the reconciliation that marks FIX-VS-003 DONE.

## Known limits of this run

- The technician's profile steps and every staff decision have no screen; they go through the script.
- No route places or lists a block; the fallback uses a block the system creates and an id read from the database.
- The fixture policy values are not founder values. For real technicians in the pilot a staff confirmation may satisfy identity, documents and approval (OD-W3-15, decided 2026-11-23); each environment still needs its own approved policy versions.
