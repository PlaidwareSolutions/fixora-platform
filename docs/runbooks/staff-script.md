# Staff script (the audited API client)

**Owner:** platform (built under FIX-VS-003 Part 2b). **Decisions:** OD-W2-05 (case review in the alpha: an audited script or API client run by a named engineer), OD-W3-11 (the same for onboarding decisions), OD-W4-01 option A (the interim dispatch fallback). **Script:** `scripts/staff/staff-call.mjs`. **Related:** [Staff second factor](staff-second-factor.md), [Diagnosis review](diagnosis-review.md).

This is the committed script those decisions name. It is for the internal alpha and the Staging proofs. It is **not** the staff surface: the Operations application stays the way staff work before any invited user (rule R-1, `apps/operations/README.md`).

## What it does and does not do

- It sends **one** staff operation of the API contract per run, as the staff member who is signed in, and appends one line to a local audit file.
- It may call every operation under `/api/v1/manage/`, every plain read, and four named mutations: two staff ones (`inviteToOrganization`, `revokeOrganizationInvitation`) and the technician's own two profile steps (`createTechnicianProfile`, `submitTechnicianProfile`; see "The technician's own two steps" below). `node scripts/staff/staff-call.mjs list` prints them. Anything else is refused.
- It targets Development or Staging only, at the API host of `deploy/cloudflare/<environment>.json`. There is no production target and no host option.
- It grants nothing. The API decides every call: the role, two factors, a session no older than 8 hours, and for power actions a sign-in within 15 minutes ([Staff second factor](staff-second-factor.md)). The API's audit row, with the actor's internal id, is the authoritative record; the local file is run evidence.
- It never signs in, never sees a sign-in code, and never prints or stores the session (signing in is `staff-sign-in.mjs`, a separate helper for Development and Staging; see "Before a run").

## Before a run

1. **Be a staff identity.** A `platform_admin` assignment with an authenticator enrolled. A fresh environment has no first administrator: the first one is created by the owner-approved bootstrap, never by this script.
2. **Sign in yourself, with both factors, from your own terminal.** The Operations console cannot hand you a session: since FIX-SEC-005 Part 1 its browser holds only an HttpOnly `__Host-fixora-ops` cookie, a key to a session kept on the console's server, so there is nothing to copy from the browser (an earlier version of this step said to copy `stytch_session`; that no longer works). For **Development**, use the sign-in helper, which does the console's own sign-in (the login-only email code, then the authenticator code on the same session) at the identity provider and puts the session in the environment of a child process only:

   ```sh
   node scripts/staff/staff-sign-in.mjs --environment development
   ```

   It asks, at the terminal: the Stytch **test** project id (`project-test-...`), the project secret (hidden), your staff work email, the email code (hidden) and the authenticator code (hidden). The project id and secret are the Development project's, from the Stytch dashboard (the owner holds them; they are the values the API and the console use). Nothing is read from an argument or a file and nothing is written. It then starts your shell with `FIXORA_STAFF_SESSION` set for that shell only (the Stytch keys are removed from its environment); run the staff script there. `exit` ends the shell and the helper revokes the session at the provider. To run a single call instead: `node scripts/staff/staff-sign-in.mjs --environment development -- call listPolicies --environment development`. The helper refuses Production, and any project id that is not a test project; it never enrols an authenticator (that stays in the console, [Staff second factor](staff-second-factor.md)). It does not touch the console, the Cloudflare Access check or the API's allowed origins, so none of those blocks it. A power action still needs a sign-in in the last 15 minutes: sign in again when the API answers `AUTH_RECENT_SIGN_IN_REQUIRED`.

   For **Staging**, use the same helper with `--environment staging`, approved by a part-owner on 2026-12-24. Give it the Staging project's id and secret: Staging uses the provider's test tier too (`STYTCH_ENV` is `test`), so the helper still accepts only a `project-test-...` id and the vendor's test host, and refuses a live project and Production. A command after `--` must name the environment signed in to, or it is refused before anything is asked; in the shell form the staff script refuses a call to another environment. The helper cannot check that the project id is that environment's own, so check it as you type it. The other route, the console run locally over https, needs its origin added to the Staging API's allowed origins, which the owner decides for that session only (the origin is removed when the session ends; OD-SEC-002-06 and -07 open). Never add an `http://localhost` origin, and never change a deployed service's `APP_ENV`.
3. **Do not paste a session anywhere else.** With the helper you do not type a session value. If you hold one by another route, set it for one command only, never on a command line, in a file, in a chat or in a ticket:

   ```sh
   read -rs S   # paste, press Enter; nothing is shown. Not exported: other programs of this shell never see it
   FIXORA_STAFF_SESSION="$S" node scripts/staff/staff-call.mjs call ...
   ```

   Or set nothing and paste it at the script's hidden prompt on each call (paste only after `Staff session (hidden):` appears; anything typed earlier is echoed by the terminal). `unset S` when the run ends. A session value is the whole session, valid until it ends, not a short-lived token.

## Running a call

```sh
node scripts/staff/staff-call.mjs describe approveTechnician      # the parameters and the body schema
node scripts/staff/staff-call.mjs call approveTechnician --environment staging \
  --param technicianId=<id> --body '{"expected_version": 4}' --dry-run   # prints the request, sends nothing
node scripts/staff/staff-call.mjs call approveTechnician --environment staging \
  --param technicianId=<id> --body '{"expected_version": 4}'
```

The script prints the request, reads `GET /api/v1/me` and prints the **actor** (your internal user id), asks you to type `yes` for a mutation, writes the intent to the record, sends it, and prints the status, the error code and the answer. Exit code 0 is a 2xx answer that was recorded, 1 a refusal by the API, no answer, or an outcome that could not be recorded, 2 a refusal by the script before anything was sent.

- **Versions.** Most decisions carry `expected_version`: the version of the record you last read. Read it first (`getTechnician`, `getCredential`, `getPolicyVersion`); each answer carries the next one.
- **No answer.** The outcome of a mutation is then unknown. Repeat the same call with the `--idempotency-key` the script printed: the API replays the stored result or applies it once.
- **Asking again until the notice is there.** For `failNotificationForDrill` only: `--repeat-on ENGAGEMENT_DELIVERY_DRILL_NOT_READY --repeat-for <1..120>` sends the same call again once a second, under the same idempotency key, while the API says that the notice is not there yet. You confirm once. It stops at any other answer, at no answer, when a line of the record cannot be written, and when the seconds are over. Each pass writes its own two lines. The script refuses the option for every other call and every other code.
- **Refusals you will meet.** `AUTH_MULTI_FACTOR_REQUIRED` (the session has one factor), `AUTH_SESSION_TOO_OLD` (the session is older than 8 hours: sign in again), `AUTH_RECENT_SIGN_IN_REQUIRED` (a power action, such as approving or activating a policy version or clearing a block, needs a sign-in within 15 minutes), `AUTH_FORBIDDEN` (no staff role), and the domain's own fail-closed codes.
- **Bodies with personal data** go in a file (`--body-file`), not on the command line.

**Reason codes (founder round 34 item 4).** These calls take only a code from the owner's approved list. The server refuses any other code with 400 (`FULFILLMENT_REQUEST_INVALID` or `SUPPLY_REQUEST_INVALID`, naming `reason_code`):

- `escalateManualDispatch`: `NO_ELIGIBLE_TECHNICIAN`, `TECHNICIAN_UNRESPONSIVE`, `CUSTOMER_SCHEDULING_CONFLICT`, `OUTSIDE_SERVICE_AREA`, `SAFETY_CONCERN`.
- `takeOverServiceRequest`: `ASSIGNED_TECHNICIAN_SUSPENDED`, `TECHNICIAN_UNAVAILABLE`, `TECHNICIAN_DECLINED_LATE`, `CUSTOMER_REQUEST`, `SCHEDULE_AT_RISK`, `SAFETY_CONCERN`.
- `rejectCredential`: `DOCUMENT_UNREADABLE`, `DOCUMENT_EXPIRED`, `NAME_MISMATCH`, `WRONG_DOCUMENT_TYPE`, `NOT_VERIFIABLE_WITH_ISSUER`.
- `confirmPaymentReadiness`: `PAYEE_DETAILS_VERIFIED`.
- `rejectTechnician`: `REQUIREMENTS_NOT_MET`, `BACKGROUND_CHECK_NOT_CLEARED`, `APPLICATION_INCOMPLETE`, `OUTSIDE_LAUNCH_AREA`.
- `suspendTechnician`: `CREDENTIAL_EXPIRED`, `INSURANCE_LAPSED`, `SAFETY_INCIDENT_UNDER_REVIEW`, `COMPLAINT_UNDER_REVIEW`, `CONTRACTOR_REQUEST`.

The other reason-taking calls keep the pattern check only.

## The record

Two JSON lines per call, in `~/.local/state/fixora-staff/audit-<environment>.jsonl` (private to your user; `--audit-file` names another path): an `intent` line written before the request leaves and an `outcome` line after it. Each has the time, environment, actor id, operation, path, the body's key names and SHA-256, the idempotency key and the correlation id; the outcome adds the status and the error code. If the intent cannot be written, nothing is sent. An intent with no outcome (the run was interrupted) means the outcome is unknown: repeat the call with that line's idempotency key. If the outcome cannot be written after sending, the script says so and prints the line; keep it with the run evidence. The record holds no session, no body value and no answer body. The body hash is unsalted, so treat the file as internal: a small body (a version number, a known id) can be recovered from its hash. The script cannot call `findUsersByEmail` or `revealUserContactDetails` today (FIX-ID-009; non-idempotent POSTs, which it refuses); their bodies, an email address or a reason, would otherwise be hashed unsalted here and could be guessed back (G-ID-009-2). Attach the lines of a run to its evidence, and use the correlation id to find the API log line, the audit row and the outbox row of each step.

## The staff legs of the exit proofs

The ids below come from the answers of earlier steps or from the contractor and technician screens. Each line is one `call`.

**Onboarding (FIX-VS-003 Part 2b, plan section 7.1).**

> **Screen built (FIX-OPSW-007).** The Operations app's credential screens (`/ops/credentials`) carry every leg of the table below, the staff block, a reviewed technician's skills and the staff fallback for a technician's availability. Until they are live on Staging and have passed their part of FIX-VS-009, the script stays the current path for every leg (OD-W8-27 A; rule R-1). Creating a trade or a skill is on the Management app's trades screen, and the technician's own two steps are on the technician application. The [exceptions run](vs-009-staging-run.md) uses these screens, not the script.

| Step | Operation | Parameters and body |
| --- | --- | --- |
| Create the company | `createContractor` | body `{"legal_name": "..."}` (a synthetic name) |
| Invite its first administrator | `inviteToOrganization` | `organizationId` (the `data.id` that `createContractor` answered); body `{"role_keys": ["contractor_admin"]}`. Needs a sign-in within 15 minutes. The answer's `acceptance_link` is a **one-time secret** shown once (a replay does not return it): a path to open on the contractor application's origin. Hand it to the invitee directly and keep it out of chat, tickets and the run evidence |
| Find the records | `listTechnicianCredentials`, `listContractorCredentials` | `technicianId`, `contractorId` |
| Verify each record | `startCredentialVerification`, then `verifyCredential` | `credentialId`; body `{"expected_version": n}` |
| Confirm the steps | `confirmOnboardingStep` | `technicianId`, `step` (`identity`, `documents`, `training`, `sandbox`); body `{"expected_version": n}` |
| Confirm payment readiness | `confirmPaymentReadiness` | `technicianId`; body `{"expected_version": n, "reason_code": "PAYEE_DETAILS_VERIFIED"}` (the approved list, founder round 34 item 4; any other code is refused 400 `SUPPLY_REQUEST_INVALID`) |
| Approve, then activate | `approveTechnician`, `activateTechnician` | `technicianId`; body `{"expected_version": n}` |
| Read eligibility | `getTechnicianEligibility` | `technicianId` |
| Clear a block (a staff member independent of the company, never one of its members) | `overrideEligibilityBlock` | `blockId`; body `{"clear_reason_code": "MANUAL_STAFF_CLEAR", "reason": "..."}` |

**The technician's own two steps.** Since FIX-VS-003 section 7.5 the technician application's home screen starts and submits the technician's profile ("Start your technician profile", then "Submit profile for review"); that screen is the normal path, for the Staging proof too. The script path below stays only as a fallback, for example when the technician application cannot be reached in a run: the synthetic technician then sends those two calls with this script and **their own** session (the actor line must show the technician's user id). A staff-only session is refused with `AUTH_FORBIDDEN`, because staff roles hold no technician-self permission. The technician signs in on the technician application and the `stytch_session` cookie of that origin is handed to the terminal as in "Before a run"; `FIXORA_STAFF_SESSION` carries the technician's session for these calls. The sequence:

1. The first version comes from a staff session: `getTechnician` with `technicianId` (the technician cannot read the record before claiming it).
2. With the technician's session: `createTechnicianProfile`, `technicianId`, body `{"expected_version": n}`. The answer carries the next version. This call claims the invited slot for whoever sends it, and any technician member of the same company could send it, so check the actor line before typing `yes`.
3. With the technician's session: `submitTechnicianProfile`, `technicianId`, body `{"expected_version": n}`. Only the technician who claimed the slot is accepted. `getMyTechnician` (`contractorId`) reads the version again if needed.

Use a separate `--audit-file` for the technician's calls so their lines are not mixed into the staff record. This is for synthetic identities in the proofs only: a real technician uses the screen (FIX-VS-003 plan, section 7.5; the gap was recorded in section 7.4). The screen learns the slot from `listClaimableTechnicians` (`contractorId`), which the technician may call; the fallback can use the same read for the first version instead of a staff `getTechnician`.

On Staging as shipped the fail-closed answers are the expected ones: `SUPPLY_STEP_GATE_UNDETERMINED` with no step policy, `NO_ACTIVE_REQUIREMENTS` and `SUPPLY_NOT_ELIGIBLE` with no compliance version. A fixture policy is authored through the policy operations (`createPolicyVersion`, `validatePolicyVersion`, `approvePolicyVersion`, `activatePolicyVersion`, and `retirePolicyVersion` afterwards) by **two different staff members** (the author cannot approve on Staging), labelled as a fixture, with opaque codes and no real value.

**Open for the Staging run, not solved by this script:** since FIX-RISK-014 the staff route `createEligibilityBlock` (`POST /api/v1/manage/eligibility-blocks`, a power action with a reason; one ACTIVE staff block per subject) places a staff block, and the script may call it like any staff route once that change is deployed; the leg moves to the credential screen only under OD-W8-27 A (FIX-OPSW-007). Until then the local journey still uses its test control server; and the fixture policy bodies for the step gates and the compliance version are written with the run sheet, from the policies' own schemas.

**Trades, skills and a reviewed technician's skills (FIX-SUP-006; exit-readiness plan D-5, founder round 20).** Trades and skills are data that staff enter in each environment (Development and Staging now, Production at its own time); no migration seeds them and nobody writes them by SQL. A code is opaque and upper case (`^[A-Z][A-Z0-9_]{0,63}$`), is never renamed (a renamed trade is a new code) and is never deleted. The three create and revise calls are **power actions**: sign in again within the last 15 minutes before them, or the API answers `AUTH_RECENT_SIGN_IN_REQUIRED`.

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| See what exists | `listTradesWithSkills` | none | every trade in code order, each with its skills (`id`, code) |
| Create a trade | `createTrade` | body `{"trade_code": "HVAC"}` | 201 with the trade's `id`. A code that exists already is `409 SUPPLY_WRITE_CONFLICT` and writes nothing: read `listTradesWithSkills` instead of creating again. After no answer, repeat with the printed `--idempotency-key` (a new key for the same code is the conflict) |
| Create the trade's skill | `createSkill` | `tradeId` (the trade's `id`); body `{"skill_code": "HVAC_SERVICE"}` | 201 with the skill's `id`. An unknown trade is `422 SUPPLY_REFERENCE_UNKNOWN`; a code the trade holds already is `409 SUPPLY_WRITE_CONFLICT` |
| Give a technician in review or later its skills | `reviseTechnicianSkills` | `technicianId`; body `{"expected_version": n, "skill_ids": ["<skill id>", ...], "reason_code": "PILOT_TRADE_ONBOARDING"}`. `skill_ids` is the **complete** set (it replaces the set); read the current set and version first with `getTechnicianSkills` (`technicianId`) | 200 with the technician at the next version. Refused `SUPPLY_SELF_APPROVAL_REFUSED` when you belong to the technician's company or are the technician (invariant 4, as for an approval: ask a staff member independent of the company), `SUPPLY_DECIDER_SCOPE_UNKNOWN` when Identity cannot read your memberships, `SUPPLY_INVALID_STATE_TRANSITION` before review (the company's administrator sets skills then) or after rejection or deactivation, `VERSION_CONFLICT` on a stale version. The reason code is a short upper-case token naming why; no free text |

> **Screen in progress (FIX-MGMT-003, on stubs only).** The Management app's trades screen (`/manage/trades`) carries the list, create and retire legs above. Until it is live on Staging and rule R-1 is lifted, the script stays the current path.

**Caution: a code cannot be corrected.** There is no rename and no delete. A mistyped code stays for good and appears in the contractor's trade options (gap G-SUP-006-1; a retire flag comes with the Wave 8 trade screen). So: read `listTradesWithSkills` first; run every create with `--dry-run` and read the printed body; type the codes exactly as written in the table (upper case, underscore, no spaces).

The pilot trades are HVAC, plumbing and electrical (founder round 20, D-2a). The values staff enter, the same in every environment:

| Trade | `trade_code` | First skill, `skill_code` |
| --- | --- | --- |
| HVAC | `HVAC` | `HVAC_SERVICE` |
| Plumbing | `PLUMBING` | `PLUMBING_SERVICE` |
| Electrical | `ELECTRICAL` | `ELECTRICAL_SERVICE` |

Per-trade licence, credential and insurance requirements are counsel's (OD-W3-02, OD-W3-03) and are not entered here. A technician's own **availability** is set by the technician on the Availability page of the technician application (`getMyAvailability` and `setMyAvailability`, the technician's own routes, OD-W4-11); the script does not send `setMyAvailability`. Staff read it with `getTechnicianAvailability` (`technicianId`). The company's administrator only reads it (OD-W4-11 A). The audited staff fallback, only when the technician cannot use the page, is `overrideTechnicianAvailability` (`technicianId`, under `/api/v1/manage/technicians/{technicianId}/availability`), body `{"expected_version": n, "windows": [{"starts_at": "...", "ends_at": "..."}], "reason_code": "TECHNICIAN_CANNOT_USE_APP"}` (the complete list, UTC). The reason is required and one of `TECHNICIAN_REQUEST`, `CONTRACTOR_REQUEST`, `TECHNICIAN_CANNOT_USE_APP`, `TECHNICIAN_UNREACHABLE`, `TIMES_ENTERED_IN_ERROR`; without it the answer is `400 SUPPLY_REQUEST_INVALID` and nothing is written. The audit record keeps the times before and after, and the reason. It is refused `SUPPLY_SELF_APPROVAL_REFUSED` when you belong to the technician's company or are the technician (ask a staff member independent of the company), and `SUPPLY_DECIDER_SCOPE_UNKNOWN` when Identity cannot read your memberships.

> **Screen built (FIX-OPSW-006).** The [exceptions run](vs-009-staging-run.md) uses it, not the script. The Operations app's dispatch screens (`/ops/dispatch`) carry the dispatch legs below and the takeover. Until they are live on Staging and have passed their part of FIX-VS-009, the script stays the current path for every leg (OD-W8-27 A; rule R-1). A request the open exceptions do not list (for example an `ASSIGNED` request whose technician is still active) is opened on the screen by its identifier (G-OPSW-006-2, closed 2026-12-24).

**Dispatch (FIX-VS-004 Part 2, plan section 8; OD-W4-01 option A).** `startMatching`, `generateMatchCandidates`, `getMatchCandidates`, `offerJob`, `listOpenDispatchExceptions`, `escalateManualDispatch` and `assignTechnician` (body `{"assignee_technician_id": "..."}`), each with `requestId`. The session's order, bodies and the steps this script cannot send (booking, scheduling, en route and arrived) are in [Dispatch run on Staging](dispatch-staging-run.md).

**Taking over a request that has a technician (FIX-FUL-008; founder round 17, GAP-2).** When a request in `ASSIGNED` or `SCHEDULED` must go to another technician (its technician was suspended or blocked and `listOpenDispatchExceptions` lists it, or a person decides so), staff take it over and then assign. The takeover is a **power action**: sign in again within the last 15 minutes.

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| Read the version | `getDispatchRequest` | `requestId` | the request's `state` and `version`, whether or not `listOpenDispatchExceptions` lists it |
| Take over | `takeOverServiceRequest` | `requestId`; body `{"expected_version": n, "reason_code": "ASSIGNED_TECHNICIAN_SUSPENDED"}` (a closed upper-case code, never free text) | 200: the request in `MANUAL_DISPATCH`, the ended assignment (`end_reason` `STAFF_TAKEOVER`) and the ids of the visits it cancelled; the open offers are withdrawn and the technician can no longer see or act on the job. `409 VERSION_CONFLICT`: read again. `409 FULFILLMENT_INVALID_STATE_TRANSITION`: the request is not `ASSIGNED` or `SCHEDULED`. `409 FULFILLMENT_PRECONDITION_NOT_MET` (`VISIT_UNDER_WAY`): the technician is already on the way or has arrived; the takeover is refused and nothing changed; end the visit with `endVisitUnderWay` (below) |
| Assign another technician | `assignTechnician` | `requestId`; body `{"assignee_technician_id": "..."}` | 200, `ASSIGNED`; eligibility is checked again, never waived |

Run the takeover with `--dry-run` first and read the printed body: it cannot be undone (the ended assignment stays ended; the request is assigned again, not restored).

**Ending a visit that nobody else can end (G-FUL-002-1 step 1).** For a technician who is on the way or has arrived and cannot go on, and for a job that staff stopped while its visit stayed open. **Nothing prompts anyone**: during a controlled run the named engineer polls the list. Ending a visit is a **power action**: sign in again within the last 15 minutes. Do it only as a person with no tie to the job: not its homeowner or household, not its technician, and not anybody of that technician's company. **If somebody is in danger, call the emergency services first; this command calls nobody.**

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| List the jobs | `listVisitsForStaff` | none | `visits`: `service_request_id`, `version`, `visit_state`, `technician_active`, `work`, `work_completed`, `step` and `step_after_start`. `step` says what to do: `TAKE_OVER` (`takeOverServiceRequest`), `END_VISIT_REPLACE` or `END_VISIT_CLOSE` (next row), `READ_AGAIN` (the work could not be read, or was just completed, `work_completed`: list again later), `NO_STEP_YET` with `step_after_start` `END_VISIT_WORK_STARTED` (the work has started: read "After the work started" below, then the next row). `not_read` names what is missing from this answer; when it is not empty, list again later. A job whose technician is active is not listed: read its version with `getDispatchRequest` |
| End the visit | `endVisitUnderWay` | `requestId`; body `{"expected_version": n, "next_step": "REPLACE", "reason_code": "TECHNICIAN_UNAVAILABLE"}`. `REPLACE`: another technician is needed. `CLOSE`: the job ends; only after the confirmed stop of a rejected change, or after the work started. When the work has started, add `"work_started_seen": true`. The reason is one of the takeover's | 200: the visit is cancelled and the assignment has ended; the request is in `MANUAL_DISPATCH` (`REPLACE`: go on with `assignTechnician`) or `CANCELLED` (`CLOSE`). `409 VERSION_CONFLICT`: read again. `409 FULFILLMENT_PRECONDITION_NOT_MET`: `VISIT_NOT_UNDER_WAY` (use the takeover), `WORK_STARTED` (the work has started: read "After the work started" below, then send `work_started_seen`), `WORK_COMPLETED` (the work is finished: nothing to end), `STOP_CONFIRMED` (use `CLOSE`), `STOP_NOT_CONFIRMED` (use `confirmRejectionPath` first). `403 FULFILLMENT_ACTOR_NOT_PERMITTED`: you have a tie to the job, another person does it. `503 FULFILLMENT_PORT_UNAVAILABLE`: a check could not be made, try again; with `SAFETY_CONCERN` and `REPLACE` the visit ends anyway and `not_checked` names the missing check (`CLOSE` never ends without its checks). **Before you assign anybody**, when the visit was `ARRIVED` or `not_checked` names `WORK_STATE_NOT_CHECKED`: read `listWorkOrdersForServiceRequestAsStaff` (`listEndedAssignmentWorkOrders` never shows completed work). If the work order is in `IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED` or `CUSTOMER_REJECTED`, the technician had begun: go on with "After the work started" below, and assign nobody before the old work order is closed. If it is in `COMPLETED`, `CUSTOMER_REVIEW` or `CLOSED`, **the work is finished: assign nobody**, and record it for the lead |
| Look at what was not checked | `listVisitsForStaff` | none; by **another person** than the one who ended it (`ended_by_you` is `false`) | `ended_not_checked`: read the request (`getDispatchRequest`) and its work orders (`listWorkOrdersForServiceRequestAsStaff`), and record what you found for the lead. An entry stays on the list: marking it as done is not built yet |

**The homeowner wants to cancel and the technician is already on the way.** They cannot do it themselves: the app's server answers `VISIT_UNDER_WAY` with `next_step` `CONTACT_FIXORA`, and you are that next step. Read the version (`getDispatchRequest`) and end the visit (`endVisitUnderWay`). `CLOSE` ends the whole job once the work has started, or after the confirmed stop of a rejected change. Before the work starts only `REPLACE` is possible: the visit ends, and the request waits for a technician until the homeowner cancels it, which they may do again then. They do it on the page of the request, with "Cancel this request": ask them to, and assign nobody meanwhile. If they cannot do it alone, close it for them ("Closing a job before its work starts" below). Afterwards close its work order, if there is one (`listEndedAssignmentWorkOrders`, `closeWorkOrderAfterAssignmentEnded`). No fee is taken.

```sh
node scripts/staff/staff-call.mjs call listVisitsForStaff --environment development
node scripts/staff/staff-call.mjs call endVisitUnderWay --environment development --dry-run \
  --param requestId=<service_request_id> \
  --body '{"expected_version": <n>, "next_step": "REPLACE", "reason_code": "<code>"}'
```

**After the work started (G-FUL-002-1 step 3).** For a technician who has begun and cannot finish: an emergency, an unsafe place, an illness, a suspension. In this order:

1. **Before you end the visit, settle two things with the homeowner:** do they still want the job done, and are the times they gave when they booked still ahead? No staff answer shows those times while a visit is booked, so ask the homeowner. If they do not want it, or the times are over or nearly so, use `CLOSE`. After `REPLACE` only the next technician's work leads to an end of the request, and without a time still ahead no visit can be set. If you cannot reach the homeowner, ask the lead before you choose `REPLACE`; when somebody is not safe, end the visit first. Then end the visit with `"work_started_seen": true`. `REPLACE`: another technician finishes the job. `CLOSE`: the job ends, whatever the times are.
2. Read the work order: `listWorkOrdersForServiceRequestAsStaff`. **If it is completed after all, the work is finished: assign nobody, close nothing, and record it for the lead.** That happens when the technician completed the work in the instant in which you ended the visit.
3. Otherwise close the old work order: `listEndedAssignmentWorkOrders`, then `closeWorkOrderAfterAssignmentEnded` (the table on stranded work orders below). Its record of what was done stays.
4. Only then, after `REPLACE`: `assignTechnician`.
5. A case appears in the queue `SERVICE_RECOVERY` (kind of the case; subject: the work order). It also appears when a technician started in the instant in which the visit was ended. Its timeline says which: "Work stopped unfinished", or "Work completed in ended visit" (the work is finished: send nobody else). Read the state of the work order before you act. Take it, look at the job and its payment, and write what you found.

**Release order:** this needs the new `fixora-worker` live in the environment before the new `fixora-api`; without that worker no case appears (`docs/implementation/G-FUL-002-1-step-3-plan.md`).

**The money hold is kept.** Ending the visit does not free it and does not charge it, and after the ending Fixora cannot charge it, unless the work was completed. The bank lets it lapse by itself after about 7 days. Nobody promises the homeowner anything about the payment: what is owed for started work is not decided yet. Record it for the lead.

No fee, hold or refund follows from it. After `REPLACE` the homeowner's own times may be over: then `assignTechnician` works, but no visit can be planned. If no work was started, the homeowner cancels and books again. If work was started, record it for the lead: no step ends such a request yet.

**Closing a job before its work starts (G-FUL-002-1, Q7a).** For a homeowner who asks for it and cannot do it alone, and for one who cannot be reached. The request must be in `MANUAL_DISPATCH`: when it still has a technician, first use the takeover or end the visit with `REPLACE`. Do it only as a person with no tie to the job. On the screen: the request's page under "Dispatch exceptions" records a try and closes the request when the homeowner asked. Closing for one who cannot be reached is in this script only, and refused until its rule is approved.

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| Write down each try, right after it | `recordHomeownerContact` | `requestId`; body `{"channel": "PHONE", "outcome": "NOT_REACHED"}`. `channel`: `PHONE`, `TEXT_MESSAGE` or `EMAIL`. `outcome`: `NOT_REACHED`, `ASKED_TO_CLOSE` or `WANTS_TO_GO_ON`. Never a number, an address or a note | 200: the request with its new `version`, and `homeowner_contacts`, the tries so far. `409 FULFILLMENT_PRECONDITION_NOT_MET` (`REQUEST_NOT_MANUAL_DISPATCH`): take the technician off the job first. `403 FULFILLMENT_ACTOR_NOT_PERMITTED`: another person does it |
| Ask in the app if they still want the work | `askHomeowner` | `requestId`; body `{}`. **Not once work on the request was started:** the question cannot be answered with a "no" then. Read `listWorkOrdersForServiceRequestAsStaff` first and talk to them instead. The homeowner sees one fixed question on their page of the request. They also get a notice in the app, when its template (`HOMEOWNER_QUESTION_ASKED`, in-app) is active and they switched service updates on. The notice only says that there is an update, not that a question waits. Nothing goes out by email or text message, so it helps only when they open the app | 200: the request, and `homeowner_question`. Read the answer with `getDispatchRequest`: `answered_at`, and `homeowner_wish` says what they want. A "no" cancels the request by itself. No answer is no try and closes nothing. `409 FULFILLMENT_PRECONDITION_NOT_MET`: `QUESTION_OPEN` (a question already waits), `QUESTION_WORDING_NOT_SET` (Production: the words are not approved yet), `REQUEST_NOT_MANUAL_DISPATCH` |
| Close the job | `closeServiceRequestBeforeWork` (a **power action**: sign in within the last 15 minutes) | `requestId`; body `{"expected_version": n, "reason_code": "HOMEOWNER_NOT_REACHED"}` or `"HOMEOWNER_ASKED"` | 200: the request is `CANCELLED` and its page tells the homeowner that Fixora closed it and why. They get a notice too when its template is active and they did not switch such notices off. `409 VERSION_CONFLICT`: somebody wrote down another try; read it first (`getDispatchRequest`). `409 FULFILLMENT_PRECONDITION_NOT_MET`: `CONTACT_ATTEMPTS_TOO_FEW` (try again later: tries too close together count as one), `CONTACT_ATTEMPTS_TOO_RECENT` (wait), `CONTACT_RULE_NOT_SET` (no approved rule says how many tries are enough: nobody can close for this reason yet), `HOMEOWNER_DID_NOT_ASK` (the last talk you wrote down was not a wish to close), `QUESTION_OPEN` (they were asked in the app and have not answered; when they tell you again to close it, write that talk down first), `WORK_STARTED` or `WORK_COMPLETED` (the work has begun: this is not the way). `503`: a check could not be made, try again |

It cannot be undone: the homeowner sends a new request. Then close its work order, if there is one (`listEndedAssignmentWorkOrders`, `closeWorkOrderAfterAssignmentEnded`). No fee is taken, and the hold on the card is not touched. **Release order:** the new `fixora-worker` before the new `fixora-api`, or no notice is made. The notice also needs an active template (`REQUEST_CLOSED_BEFORE_WORK`, in-app) and the homeowner's notice settings to allow it; without them only the page of the request tells it.

**Release order for the notice of `askHomeowner` (G-ID-009-4, part 2): the new `fixora-worker` before the new `fixora-api`.** Check that the new worker runs before the new API goes live. When one deploy brings both at once, nobody presses "Ask the customer in the app" until it is finished. Then look at the open `event-router` records once. **If the API goes first:**

- The question itself works. It stands on the homeowner's page of the request, and the answer is kept.
- The old worker does not know the event and refuses it. No notice is made and the staff timeline has no entry. It leaves an open failure record: `job_type` `event-router`, `last_error_code` `EVENT_CONTRACT_VIOLATION`, `job_id` the event id. Other events are not affected.
- Do not count on a repair by the new worker: the old one marks the event as finished with, normally within a minute.
- To repair: bring the new worker live. Then, for each such record, follow `event-redelivery.md` from step 1b, once for each consumer: `engagement.homeowner-question-asked` (the notice) and `ops-timeline.marketplace_fulfillment.homeowner_question_asked` (the timeline). Leave out the notice when `getDispatchRequest` no longer shows the question as open. It works until 30 days less one hour after the event was recorded. The `event-router` record stays open afterwards; that is known (G-PLAT-EVT-ROUTER-1).

Rolling the worker back below this version, with the new API still live, has the same effect. Roll the API back first.

**Rejection paths awaiting a person (G-TECH-009-1; OD-W5-06 option A, OD-W5-02 option A).** After the homeowner rejects a scope change, the work order's technician records the path (resume on the last approved scope, or cancel) and the work order waits until a person confirms it. **Nothing prompts anyone**: during a controlled run the named engineer polls this list (no reminder or time limit is decided). Confirm only as a staff member who is **not** the work order's technician; the confirmation is not a power action.

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| List what waits | `listUnconfirmedRejectionPaths` | none; while `next_after` is not `null`, repeat with `--query after=<next_after>` | rows oldest first: `work_order_id`, `service_request_id`, `scope_change_id`, `choice`, `chosen_at`, `work_order_version`, `liveness`. Act only on `AWAITING_PERSON`. `FROZEN_ASSIGNMENT_ENDED` (a resume whose assignment ended) cannot be confirmed; it is closed through the stranded list below (`closeWorkOrderAfterAssignmentEnded`, once the reasons exist). `UNKNOWN`: a fact could not be read, or Marketplace Supply does not know the technician row; list again later |
| Read one (optional) | `getRejectionPath` | `workOrderId` | the work order's state and the recorded path |
| Confirm | `confirmRejectionPath` | `workOrderId`; body `{"expected_version": n}` with the row's `work_order_version` | 200: the work order back `IN_PROGRESS` (resume) or `CANCELLED` (cancel); it leaves the list. `409 VERSION_CONFLICT`: list again. `403 AUTH_FORBIDDEN`: you are not independent of the job, by the rule of the staff close below (another person confirms), Supply does not know the row, or a resume whose assignment ended (nobody can confirm: use the staff close below). `503 SERVICE_PORT_UNAVAILABLE`: a fact could not be read; try again later |

A work order whose assignment ended while it waited, before its technician recorded a path, is on no list (this one or `listPendingScopeChanges`); it is on the stranded list below (since OD-SVC-003-02).

**Work orders stranded after their assignment ended (OD-SVC-003-02, founder round 21; widened by founder round 25: OD-SVC-003-03 to 05; OD-W5-02 option A).** When Fulfillment ends a work order's assignment before the work is completed (for example a homeowner who cancelled the request during the visit, which the API refuses since G-FUL-002-1 of 2026-12-26), no other operation moves the work order. A person independent of the job closes it as `CANCELLED` with a reason, from any state before completion (`CREATED` to `ARRIVED`, `IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED`, `CUSTOMER_REJECTED`). **Nothing prompts anyone**: during a controlled run the named engineer polls this list. Close only as a staff member who is **not** the work order's technician, **not** the homeowner who made the request, **not** an owner or member of that home's household, and who neither holds a technician row at that technician's company nor is a member of that company (an owner or office staff; checked by the system since 2026-12-30, OD-SVC-003-04). The close is not a power action. The reason is a code of the **provisional** list (founder round 25; it stays provisional until the owner approves a final one): `HOMEOWNER_CANCELLED_MID_VISIT`, `TECHNICIAN_COULD_NOT_CONTINUE`, `DUPLICATE_WORK_ORDER`, `OPENED_IN_ERROR`, `OTHER`. Nothing the work order recorded is deleted; a scope change pending on it stays pending and leaves the pending-change list. No fee or refund follows (none is decided).

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| List what is stranded | `listEndedAssignmentWorkOrders` | none; while `next_after` is not `null`, repeat with `--query after=<next_after>` (a page can show few or no rows: live assignments are not shown, so follow `next_after` to the end). **Start each poll from the first page** (no `after`): a page after a row you closed can end the walk early | `reason_codes` (the codes the close accepts now) and rows oldest entry into their current state first: `work_order_id`, `service_request_id`, `work_order_version`, `state`, `state_changed_at`, `rejected_at` (the same instant as `state_changed_at`), `recorded_path` (`RESUME` frozen, or `null`), `assignment_ended_at`, `assignment_end_reason`, `status`. Act only on `CLOSABLE`. `UNKNOWN`: a fact could not be read, or Supply does not know the technician row or Fulfillment the request; list again later. Each list call writes an audit row naming you |
| Close one | `closeWorkOrderAfterAssignmentEnded` | `workOrderId`; body `{"expected_version": n, "reason_code": "<one of reason_codes>"}` with the row's `work_order_version` | 200: the work order `CANCELLED`; it leaves the list. `409 VERSION_CONFLICT`: list again. `409 SERVICE_PRECONDITION_NOT_MET` (`ASSIGNMENT_NOT_ENDED`, or `REJECTION_PATH_AWAITING_CONFIRMATION`: confirm the recorded cancel with `confirmRejectionPath` instead). `409 SERVICE_INVALID_STATE_TRANSITION`: the work order is completed or already over. `422 SERVICE_CLOSE_REASONS_UNCONFIGURED`: the code is not on the list. `403 AUTH_FORBIDDEN`: you are not independent of the job (the technician, the request's creator, an owner or member of the home's household, a holder of any technician row at that company, or a member of that company), Supply does not know the technician row, or Fulfillment does not know the request. `503 SERVICE_PORT_UNAVAILABLE`: a fact could not be read; try again later |

```sh
node scripts/staff/staff-call.mjs call listEndedAssignmentWorkOrders --environment development
node scripts/staff/staff-call.mjs call closeWorkOrderAfterAssignmentEnded --environment development \
  --param workOrderId=<work_order_id> --body '{"expected_version": <n>, "reason_code": "<code>"}'
```

A work order whose assignment is still live while its technician is no longer `ACTIVE` is not on this list and cannot be closed (G-SVC-003-05-1); it is on `listVisitsForStaff`, which names the step that ends the assignment.

**Records a person must look at (FIX-SVC-007; OD-W5-02 option B).** Two read-only lists. **Nothing prompts anyone**: during a controlled run the named engineer polls both (no reminder or age limit is decided). Neither changes anything; a person resolves each record through the existing Service Execution commands above, never by editing a table. Each page read writes an audit row naming you. Neither is a power action.

| Step | Operation | Parameters and body | Answer |
| --- | --- | --- | --- |
| Needs-person records | `listNeedsPersonRecords` | none; while `next_after` is not `null`, repeat with `--query after=<next_after>` | rows oldest first: `record_id`, `kind`, `error_code`, `service_request_id`, `work_order_id`, `work_order_state`, `source_event_id`, `recorded_at`. `CREATION_NEEDS_PERSON` with `SERVICE_OPEN_WORK_ORDER_EXISTS`: the request's earlier work order is still open in or after `IN_PROGRESS`, so the new assignment has no work order (record it for the lead); with `SERVICE_ASSIGNMENT_NOT_FOUND`: Fulfillment did not know the assignment (no staff route states the assignment: read `assignment_id` of the record from `service.needs_person_records`, read only, then `createWorkOrder` if Fulfillment knows it). `VISIT_NOT_REACHED`: an arrival the live appointment no longer shows (a reschedule or a no-show); read the work order and its appointment |
| Refused completions | `listRefusedCompletions` | none; paged the same way | rows oldest first: `record_id`, `work_order_id`, `service_request_id`, `work_order_version`, `work_order_state`, `refusal_code`, `basis`, `policy_decision_id`, `attempted_at`, `recorded_at`. `basis` says why: `NO_ACTIVE_VERSION` (no completion policy version is active: the owner's OD-W5-08 values), `POLICY_OUTCOME_NOT_DECIDED`, `DENY_WITHOUT_SHORTFALL`, `CONDITIONS_INVALID` (the active version cannot be used) or `POLICY_NOT_COMPOSED` (a deployment fault). The completion stays refused until the cause is fixed; record each for the lead |

```sh
node scripts/staff/staff-call.mjs call listNeedsPersonRecords --environment development
node scripts/staff/staff-call.mjs call listRefusedCompletions --environment development
```

Records written before this list existed (before FIX-SVC-007 merged) are audit rows only and are not listed.

**Owner review of staff accounts (founder round 33, OD-ID-009-02 point 3).** At an interval set by the owner (not yet named; registered as OD-ID-009-03), the owner, or a `platform_admin` reading for the owner, reads who holds a staff role and what changed since the last review, through the staff reads of FIX-ID-009. Read-only; nothing is changed by the review itself.

| Step | Operation | Parameters | What to check |
| --- | --- | --- | --- |
| Staff accounts | `listRoleAssignments` | `--query role_key=platform_admin`, then `--query role_key=ops_agent`; while `next_after` is not `null`, repeat with `--query after=<next_after>` | each active holder is a person the owner expects to hold that role, with one account each (two accounts of one person defeat the second-person rule; software cannot tell) |
| Ended grants | `listRoleAssignments` | `--query include_revoked=true` | revocations since the last review are expected |
| Account status | `getUser` | `--param userId=<user_id>` of each holder | the account is `ACTIVE`; a holder who left is suspended or closed and the role revoked through a proposal and a second person |
| Pending changes | `listRoleChangeRequests` | `--query status=PROPOSED` | no proposal is left waiting without a reason the owner knows |

```sh
node scripts/staff/staff-call.mjs call listRoleAssignments --environment staging --query role_key=platform_admin
node scripts/staff/staff-call.mjs call listRoleChangeRequests --environment staging --query status=PROPOSED
```

Any change the review asks for goes through `proposeRoleChange` and a second administrator's `approveRoleChange`. The review needs no contact details; do not use `revealUserContactDetails` for it.

**Redelivering an event to one consumer (G-PLAT-EVT-REDELIVER-1).** `requestEventRedelivery` (body `{"event_id": "...", "consumer": "...", "reason": "..."}`, a power action, `platform_admin` only) and `getEventRedelivery` (`redeliveryId`) are staff routes under `/api/v1/manage/`, so the script may call them; the steps, refusals and outcomes are in `docs/runbooks/event-redelivery.md`. The reason is hashed unsalted in the local record like every body: write no personal data in it.

**Starting a parked event again (G-PROD-006-2).** `restartParkedEvent` (body `{"event_id": "...", "reason": "..."}`, the same right and power action) is a staff route too; the steps are in the same runbook, and the same rule holds for the reason.

**Revealing contact details (founder round 33, OD-ID-009-02 point 2).** This script cannot call `revealUserContactDetails` (nor `findUsersByEmail`): both are POSTs that take no idempotency key, so the script refuses them, and their bodies (a reason, an email address) would land in the local record as an unsalted hash (G-ID-009-2). As built the reveal has no caller: no Operations or Management screen calls it. Its first caller must send a reason and handle `AUTH_RECENT_SIGN_IN_REQUIRED` (a power action: a sign-in within 15 minutes). G-ID-009-2 must be fixed (write `body_sha256` as `null` for these two operations, or use a keyed HMAC) before this script is ever opened to them.

## Payments and payouts

**OD-W6-08: a named engineer, test money only.** `platform_admin` only, two factors, a sign-in within 15 minutes for every call that changes something, and a reason that is kept in the audit record. No provider is connected in any environment today, so a call that needs one answers `COMMERCE_PROVIDER_NOT_CONFIGURED`. When something went wrong, read [Payment provider outage](payment-provider-outage.md), [Payment dispute item](payment-dispute-item.md) and [Card hold release](card-hold-release.md) first: they say **which** command is right. This list only says what each one is called.

> **Screen in progress (FIX-OPSW-008).** The Operations app's payment pages (`/ops/payments`) offer the same commands with the words that explain them. Until they are live on Staging and rule R-1 is lifted, the script stays the current path.

Every mutation takes `expected_version` (from `getPaymentAsStaff`, `getPayoutAsStaff` or, for an item, the list it is in) and, unless the table says otherwise, a `reason`. No name, address, card number or provider key belongs in a reason. `describe <operation>` prints the whole body.

| What | Operation | Parameters and the rest of the body |
| --- | --- | --- |
| See a payment, a payout, the open items | `getPaymentAsStaff`, `getPayoutAsStaff`, `listReconciliationItems` | `paymentId`; `payoutId`; none |
| See what the provider sent and Fixora could not read | `listUnreadableProviderEvents` | `reconciliationItemId` |
| Charge finished work | `capturePaymentV2` | `paymentId`. Not `capturePayment`: that is the old form without a reason |
| Charge again after a decline; look whether a charge worked | `retryDeclinedCapture`; `checkCaptureAgain` | `paymentId` |
| Refund | `refundPayment` | `paymentId`; `amount` (`{"amount_minor": 1000, "currency": "USD"}` is $10.00) |
| Send a declined refund again; withdraw one that was never sent | `retryDeclinedRefund`; `withdrawUnsentRefund` | `paymentId`, `refundId` |
| Write down that a refund the provider did not pay out was given back another way; confirm it; take it back | `proposeRefundOutside`; `confirmRefundOutside`; `withdrawRefundOutside` | `paymentId`, `refundId`, the last two `recordId`; the first takes `amount`, `given_back_on` and `reference`. Another person confirms. **Fixora sends no money for it** |
| Settle a request that is unclear | `reconcilePayment` | `paymentId`; `operation_id`, `action`: `READ` asks the provider, `CONFIRM` and `CONFIRM_NOT_TAKEN` record what a read showed (`provider_read_id`; mostly by a second person), `SEND_AGAIN` sends the same request once more |
| Ask the provider about the disputes of a payment | `checkPaymentDisputes` | `paymentId` |
| Decide a hold that waits for a person | `getKeptHoldOptions`; `proposeKeptHoldCharge`, `confirmKeptHoldCharge`, `withdrawKeptHoldCharge`; `freeKeptHold` | `paymentId`; the proposal takes `amount`, `charged_for` and `evidence`, the next two `decision_id`. Another person confirms |
| Close an item | `resolveReconciliationItem`; for one that matches no payment `resolveUnmatchedReconciliationItem` | `reconciliationItemId`, the first also `paymentId`. **Closing moves no money and corrects no record.** Close it only when what it tells of is settled |
| End an item that says that money may be in the wrong place, and that no command settles (`OUTSIDE_NEEDS_TWO`) | `settleReconciliationItemOutside` | `reconciliationItemId`; `action`: `STATE` with a `finding` (the list in the contract), then `CONFIRM` by another person who had no part in that money, with the `statement_id`; `WITHDRAW` by the one who stated it. **It moves no money and corrects no record.** Whoever asked for that money, sent it once more or confirmed what became of it may state it and never confirms it (`OWN_ACT`), so plan with three people, better four. If nobody is left, or when somebody has to bear a loss, leave the item open and tell the commerce lead |
| See how far a company's payment setup is | `getPayeeSetup` | `organizationId`. It names no account number |
| Check whether a payout may go out | `evaluatePayoutEligibility` | `payoutId`; no reason |
| Release a payout | `releasePayout` | `payoutId` |
| Settle a payout that is unclear | `reconcilePayout` | `payoutId`; `operation_id`, `action` `READ` or `CONFIRM` (`provider_read_id`; by a second person) |
| Pay out again | `repeatPayoutRelease` (the same request once more, another person), `retryFailedPayout` (the provider said it failed), `startPayoutAgain` (the request was refused and never arrived) | `payoutId`. The staff view of the payout says in `way_out` which one is open |

**Never try the next command because one was refused.** The refusal says why, and the money may have moved. After no answer, repeat the same call with the printed `--idempotency-key`, never with a new one.

**The script refuses four payment calls**, because they take no idempotency key: `startPayeeOnboarding`, `renewPayeeOnboardingAddress`, `recoverCustomerRecord` and `recoverPayeeAccount`. They are made in the Operations app: the first two on the company's page, `recoverCustomerRecord` on the payment's page and `recoverPayeeAccount` in the list of payments.

**A request for a company's payment setup tells its administrators (FIX-CON-013 Part 3).** Each request, by the company or by staff, makes one notice in the app for every administrator of that company, when the template `PAYEE_SETUP_REQUESTED` (in-app) is active. They read it in the Contractor app under Notifications, from where it leads to the payouts page. Somebody who administers two companies sees no page of that app yet: tell them yourself, or point them to the notifications of the Homeowner app. **Release order: the new `fixora-worker` before the new `fixora-api`.** If the API goes first, or the worker is rolled back alone, the setup itself works and no notice is made. The failure record and its repair are those described under "Release order for the notice of `askHomeowner`" above, for the one consumer `engagement.payee-setup-requested`.

## Other calls

**Case review (OD-W2-05).** The steps of [Diagnosis review](diagnosis-review.md): `listHeldCases`, `routeHeldCaseToReview`, `listHumanReviewQueue`, `getDiagnosticEvidence`, `startHumanReview`, `closeWithSafetyGuidance`, `concludeHeldCaseWithResult`.
