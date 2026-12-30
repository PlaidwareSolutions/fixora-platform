# The service execution run on Staging (FIX-VS-005 and FIX-VS-006 Part 2b run sheet)

**Owner:** service-execution (FIX-VS-005, FIX-VS-006). **Plans:** `docs/implementation/FIX-VS-005-plan.md` and `docs/implementation/FIX-VS-006-plan.md`, sections 8 and 10.6. **Tools:** [Staff script](staff-script.md). **Starts from:** phases 0 to 8 of the [Dispatch run on Staging](dispatch-staging-run.md) (a technician who has arrived). **Rehearsal:** `tests/e2e/src/specs/vs-005-006-service-execution.spec.ts` runs the same journey on the local stack.

> **Status: DRAFT, not run.** Written on 2026-12-24 and checked row by row on 2026-12-28 against `main` at `efc856d6b`. On that commit the whole sheet was walked through once on a local stack, with the real screens and the real staff routes. Nothing here has been tried on Staging, and Staging was not asked for this version: whatever only Staging can answer is marked **unknown** below. Corrected on 2026-12-29 from the code: see the end.

One joint session. It proves the Wave 5 exit gate on Staging: a technician does a whole job, the homeowner approves one change to it and declines another, and a problem the software cannot settle reaches a person who settles it. Every person, home and company in it is synthetic.

## Who does what

| Name here | Does | Needs |
| --- | --- | --- |
| Runner | presses every button on the Homeowner and Technician screens | the two test accounts, a phone for the Technician |
| Staff A | the named engineer (OD-W5-02): reads the staff lists, confirms a path, writes the policy version | `platform_admin`, authenticator enrolled |
| Staff B | approves, activates and retires the policy version. **A different staff account from Staff A's**: the author cannot approve. On Staging one person may hold both (N1) | `platform_admin`, authenticator enrolled |
| Lead engineer | hands over each command with its ids, reads Staging's logs and database (read only), writes the run record | read access to Staging on Railway |

No session, code, secret or one-time link goes into chat, a ticket or the run record.

## What is needed before the session

In plain words: one or two people of the group sign in with the two staff accounts, one person plays the homeowner and the technician, and the lead engineer watches. Allow about two hours, spread over two days (step 1 below says why). **Ready** means the repository or an earlier run record shows it. **Unknown** means only a look at Staging can tell. **Missing** means the session cannot be completed without it.

**Missing today, so do these first:**

1. **Confirm that the technician app on Staging can take photos (N8).** The setting is in the repository now; whether the running app has it is unknown. Without it phase 5 row 6 stops, and no job can be completed with a photo. **The session does not start until this is confirmed.**
2. **Staff B's sign-in is not confirmed, and both staff sign-ins need the identity project's id and secret (N1, N3).** Only the group holds these.

**Accounts and people** (roles only; no names in this public repository)

| # | What | State | How to check | Only the group can give it |
| --- | --- | --- | --- | --- |
| N1 | Staff A and Staff B: two separate staff accounts, each `platform_admin` with an authenticator of its own. The server refuses the author of a policy version as its approver, so one account is not enough. **In this run one person may hold both and sign in with them in turn: on Staging only; the live site needs two people** (answer 1 of the owner record of 2026-12-26, `docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`; that it means this run is engineering's reading there) | Staff A chosen; **missing:** Staff B's confirmed login | each runs `staff-sign-in.mjs --environment staging`, then `getCurrentUserContext` with the staff script | **yes** |
| N2 | A Runner with a phone and a computer, and a lead engineer | Runner chosen 2026-12-24 | ask | **yes** |
| N3 | The Staging identity project's id and secret, typed by Staff A and Staff B at the hidden prompts of the sign-in helper | **missing** for this session: nobody has said it is at hand | the helper signs in | **yes** |
| N4 | The Homeowner's test account and its mailbox (sign-in codes), with a home in the pilot area | unknown: it worked on 2026-11-26 | sign in; open the home | **yes** (the mailbox) |
| N5 | The Technician's test account and its mailbox: the **second** technician of the first run (the first one is suspended for good), **or a new one**. If the second technician's mailbox is not at hand, onboard a new synthetic technician first, with the [Onboarding run](onboarding-staging-run.md) (about an hour) | unknown: active on 2026-11-26, a fixture record may have run out since, and the mailbox may not be at hand | sign in; Staff A: `getTechnicianEligibility`, `technicianId` | **yes** (the mailbox) |
| N6 | Optional: a second member of the Homeowner's household, to show that a member can neither answer a change nor read a price | unknown | the household page | **yes** (the mailbox). Without it: only shown by the local tests, and recorded so |

The Homeowner and the Technician must be two **separate accounts** that share **no** household: the server does not offer a job to a technician of the same household. Their addresses may be two aliases of one mailbox, as in the onboarding run. Use a separate browser profile for each person.

**Access and settings** (names only, never values)

| # | What | State | How to check | Only the group can give it |
| --- | --- | --- | --- | --- |
| N7 | The lead can read Staging's logs and database (read only), and can change `FULFILLMENT_MATCHING_ENABLED` on `fixora-worker` for the session | unknown | the lead opens the Staging project | **yes** |
| N8 | `PUBLIC_STORAGE_ORIGIN` on `technician-web`. It is in `deploy/railway/staging.json` now. Without it the photo page says "Photo upload is not available yet." | in the repository; the **live value is unknown** | the live value equals the manifest; the technician's photo page offers "Take a photo" | no: the lead applies the manifest if the live value is missing |
| N9 | The file store accepts uploads from the technician app's address | unknown: the rule is derived from the addresses of the apps | `node scripts/cloudflare/r2.mjs verify --environment staging`; it reads only, and needs `CLOUDFLARE_R2_API_TOKEN`, which the owner holds | **yes** (the token) |
| N10 | `SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES` and `SERVICE_EVIDENCE_MAX_SIZE_BYTES` on `fixora-api` | ready in the manifest | the lead compares the live names with the manifest | no |
| N11 | `DIAGNOSIS_PROCESSING` is `on` on `fixora-ai-worker`: without it no case reaches a person | ready in the manifest | the start line of the service | no |
| N12 | `FULFILLMENT_MATCHING_ENABLED` is `false` before the session. The lead turns it on in phase 2 of the dispatch run and off at the end | ready in the manifest | the start line of `fixora-worker` | no |
| N13 | `main` is green, Staging runs it, and **nothing is merged to `main` during the session**: every merge reaches Staging by itself and restarts the services | to do on the day | `node scripts/railway/smoke.mjs --environment staging`; the deployment list; the CI run of that commit | the pause of merging: **yes** |

**Policy versions** (Staff A: `listPolicies`). Write down the id, the scope and the **values** of every version of these policies that is ACTIVE before the session. A retired version does not come back; the lead decides at closing whether one with the same values is made again.

| # | Must be so | State | If it is not |
| --- | --- | --- | --- |
| N14 | the five `supply.onboarding.<step>.staff-attestation` and `trust-risk.technician-compliance` are ACTIVE | unknown: the record of 2026-11-26 does not say | create, validate, approve and activate them again ([Onboarding run on Staging](onboarding-staging-run.md)) |
| N15 | `fulfillment.scheduling`, `fulfillment.booking-blocks`, `fulfillment.matching`, `fulfillment.eligibility-freshness`: none ACTIVE at the start | ready: retired on 2026-11-26 | phase 2 of the dispatch run makes them. **`fulfillment.scheduling` must stay ACTIVE while any offer is open** (#1019): without it no offer can be accepted |
| N16 | `service.completion-evidence`: **none** ACTIVE | unknown | Staff B retires it, or phase 5 cannot show the refusal |
| N17 | `service.minimum-job-price`: one ACTIVE, to see the block work; without one no minimum applies (G-SVC-006-1) | unknown | Staff A creates and validates it with body `{"scope": {}, "values": {"minimumAmountMinor": 5000, "currency": "USD", "placeholder": true}}`; Staff B approves and activates it with the reason "Placeholder: a sample minimum, not an approved amount (OD-W6-05)" |

**Count these before matching is switched on** (the lead, read only)

| # | Count | Expected | Why |
| --- | --- | --- | --- |
| N18 | offers still open although their time is over: `SELECT count(*) FROM fulfillment.job_offers WHERE state = 'OFFERED' AND expires_at < now();` | 0. Unknown today; every offer of the first run was answered or expired | before #1016 one failed request could stop the expiry of all offers. The corrected job then ends the old ones together, and with matching on each of those requests moves on at once |
| N19 | requests that wait: `SELECT state, count(*) FROM fulfillment.service_requests WHERE state IN ('CREATED', 'MATCHING', 'OFFERING', 'MANUAL_DISPATCH') GROUP BY state;` | none in the first three | with matching on, the worker takes up **every** such request, not only J. If there are any, the lead writes them down first; staff read `listOpenDispatchExceptions` |
| N20 | open entries of `listRefusedCompletions`, `listPendingScopeChanges` and `listUnconfirmedRejectionPaths` | write the number down | so that the new entry of this run is recognised |

**Decided already:** gap G-VS-005-2b-1 below (option A, 2026-12-24), the sign-in helper for Staging (2026-12-24), and that no real photo list exists (OD-W5-08), so phase 5 uses the test value.

**The next free step for the group:** N1, N3 and a date. **For the lead:** N8, N9, then N7 and the counts.

### Two steps no screen offers

Found while this sheet was written; both concern the forced failure of FIX-VS-005 section 8 item 4.

- **G-VS-005-2b-1: a homeowner cannot cancel a request in the middle of the work.** (Since G-FUL-002-1 the API refuses it as well, so options B and C below no longer make a stranded work order. Staff can end the visit: `endVisitUnderWay`.) Since #980 the homeowner's request page offers to cancel the whole request, but only until the technician is on the way; after that neither the page nor the API does it, and the staff script refuses `cancelServiceRequest`. So a stranded work order cannot be made on Staging through any supported path. Options for the owner: (A) accept the server-side proof (`apps/api/src/vs-005-service-execution.integration.test.ts`, test 7) for this one leg, and let phase 5 below stand as the Staging forced failure; (B) let the staff script send this one call with the synthetic homeowner's own session; (C) build a cancel button first, as a new requirement. **Decided 2026-12-24 (a part-owner): A.** Phase 5 already ends in a recorded manual resolution, which is what the acceptance criterion asks.
- **G-VS-005-2b-2: the refusal for a missing completion rule leaves a record only when the confirmation is already open.** Rehearsed locally on 2026-12-28, in both orders:

  | Order | What happened |
  | --- | --- |
  | confirmation open, rule retired, "Yes, complete the work" pressed | The confirmation stays open: it did not close when the page was hidden and shown again, nor when the connection dropped and came back, nor after 20 seconds. The server refuses (422 `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`), the screen says "Fixora did not complete the work", the job stays `IN_PROGRESS`, and `listRefusedCompletions` has one entry, `NO_ACTIVE_VERSION` |
  | confirmation open, rule retired, then "Check with Fixora again" pressed | The confirmation closes: "The job changed since you opened the confirmation, so it was closed and nothing was sent." Nothing was sent, so **no record is made** |
  | rule retired first, page opened (or reloaded) after | No completion button. No record |

  So the order of phase 5 works, as long as nobody reloads between rows 7 and 9.

## The run

**Do not start without photo upload (N8).** Before phase 1, and before any policy version is made, the lead confirms that `PUBLIC_STORAGE_ORIGIN` is live on `technician-web` and that N9 passes. Otherwise choose another day.

**If the session stops for any reason, at any row, do phase 7 before anyone signs out.** Otherwise the test versions stay ACTIVE and automatic matching stays on. This holds for the phases of the dispatch run too.

**Wait for the sentence with "Fixora confirmed it" (or "Fixora recorded it") before you leave a page.** A page left while it still says "Recording ..." may not have saved.

For every row record: who, the time (UTC), what the screen or script said, and the correlation id.

### 1. Reach an arrived technician

Run phases 0 to 8 of the [dispatch run](dispatch-staging-run.md) for one request, **J**. Stop when the Homeowner sees "Your technician has arrived". **This takes two days (G-FUL-007-1):** the technician can say "on the way" only on the calendar day of the visit, which is at the earliest the day after the booking; the work (this sheet) follows on that second day. Keep J's request id. Do not run its phases 9 to 12.

Then, before any work: Staff A runs `listWorkOrdersForServiceRequestAsStaff`, `requestId` = J. Expected: exactly one work order, made by the worker. Keep `<workOrderId>`.

### 2. Accept, findings and the dropped connection (Technician, on the phone)

| # | Do | Expected |
| --- | --- | --- |
| 1 | Open the job, then **Findings** | the box "AI hypothesis: not a finding" is apart from the findings. No AI runs on Staging, so it may say "The AI hypothesis is not available to you." |
| 2 | "Accept this job and start your review" | "Job accepted and your review started. Fixora confirmed it." |
| 3 | Type a finding, "Save finding" | "Finding saved. Fixora confirmed it." |
| 4 | Turn on **airplane mode**. Type a second finding, "Save finding" | "Kept on this device, not sent yet" |
| 5 | Close the tab. Turn airplane mode off. Open the app, sign in, open **Sync** | "Finding saved. Fixora confirmed it.", nothing waiting |
| 6 | Open **Findings** | both findings, each **once** |
| 7 | Homeowner: open the request | "Your technician has not confirmed the work yet"; no finding is shown yet |

Run phases 2 to 6 on a slow connection (the browser's 3G setting, or a weak signal) where the phone allows it, and record which was used.

### 3. The scope, the price and the start

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | **Scope**: describe the work, labor `49.99`, "Confirm the scope of work", then "Yes, confirm this scope and price" | refused: "This price is too low for this job", "The lowest total Fixora accepts for this job is $50.00. Nothing was saved. ..."; the words and the amount are still there. **Only with N17 active; otherwise skip this row, or 49.99 becomes the price of the job** |
| 2 | Technician | change the labor to `125.50`, "Confirm the scope of work", check the total, confirm | "Scope confirmed. Fixora confirmed it." |
| 3 | Homeowner | open the scope page | "Version 1" and the words |
| 4 | Technician | "Start work" | "Work started. Fixora confirmed it." |
| 5 | Homeowner | open the request | "Work in progress" |

The price is test data. The price pages carry a line that the price wording is a placeholder; that is expected. No payment happens anywhere in this run: **do not open "Payment for this work"** on the Homeowner's page.

### 4. Two changes to the job (FIX-VS-006)

**The first change is approved.**

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | "Request a change to the scope": add the extra work, labor `145.50`, "Request this change and price", confirm | "Change requested. Fixora recorded it." and "Waiting for the homeowner's decision" |
| 2 | Homeowner | open the change in **two tabs** | both show $125.50, $145.50 and "Approving this change raises the total by $20.00." |
| 3 | Homeowner, tab 1 | "Approve the change", then "Yes, approve the change". If asked to sign in again, do so: the answer needs a recent sign-in | "Fixora recorded your approval of the change." |
| 4 | Homeowner, tab 2 (**not** reloaded) | "Decline the change", then "Yes, decline the change" | "Nothing was recorded from this answer. The change had already been answered, perhaps by an earlier answer of yours, or it had changed."; the page then shows "Work in progress" and no buttons; the approval stands |
| 5 | Staff A | `getWorkOrderAsStaff`, `workOrderId` | `IN_PROGRESS`: the conflict changed nothing |
| 6 | Technician | refresh | "Approved by the homeowner", "Current scope: version 2" |
| 7 | Technician | **Tasks**: write what was done, "Record the task" | "Task recorded. Fixora confirmed it." |

Optional, with N6: before row 3 the household member opens the same page. Expected: no price and no buttons to answer.

**The second change waits, then is declined.**

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 8 | Technician | request a second change, labor `480` | "Waiting for the homeowner's decision" |
| 9 | Staff A | `listPendingScopeChanges` | this work order, `AWAITING_HOMEOWNER`: the unanswered change reached a person |
| 10 | Homeowner | "Decline the change", confirm | "Fixora recorded that you declined the change." |
| 11 | Technician | refresh; choose "Continue the work under the current approved scope", "Record your choice" | "A person at Fixora has not confirmed it yet" |
| 12 | Staff A | `listUnconfirmedRejectionPaths` | this work order, `RESUME`, `AWAITING_PERSON` |
| 13 | Staff A | `getWorkOrderAsStaff` for the version, then `confirmRejectionPath`, `workOrderId`, body `{"expected_version": <version>}` | 200 |
| 14 | Technician | refresh | "Fixora confirmed it"; still version 2 |

Do **not** choose to stop the work at row 11: what then ends the technician's assignment is undecided (OD-SVC-004-01).

### 5. The forced failure: a job that cannot be completed

`service.completion-evidence` says which photos a finished job needs. The owner's real list does not exist (OD-W5-08), so this uses the **test value** of the automated proofs, one after-work photo, and retires it at the end.

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | **Parts**: record one part | "Part recorded. Fixora confirmed it." |
| 2 | Technician | open the completion page | "Fixora has not set up what completing a job needs yet ..."; no completion button |
| 3 | Staff A | `createPolicyVersion`, `policyName` = `service.completion-evidence`, body `{"scope": {}, "values": {"minimumBeforeCount": 0, "minimumAfterCount": 1, "minimumScopeChangeCount": 0, "minimumCompletionCount": 0}}`; then `validatePolicyVersion` | 201 `DRAFT`, then `VALIDATED`. Keep the version id and the version number of each answer |
| 4 | Staff B | `approvePolicyVersion`, then `activatePolicyVersion` (reason "Fixture for the FIX-VS-005 Staging run") | ACTIVE. (Staff A approving their own version is refused `POLICY_APPROVAL_SEPARATION_REQUIRED`.) **Staff B stays signed in: rows 8 and 11 and phase 7 each need a sign-in within 15 minutes; sign in again when asked** |
| 5 | Technician | reload the completion page | "Still needed: photos of after work."; no completion button |
| 6 | Technician | add one **After** photo of something neutral, with no person, address or document in it | "Photo attached. Fixora confirmed it." (Needs N8; if the page says "Photo upload is not available yet.", the job cannot be completed: stop, and **do phase 7 before anyone signs out**) |
| 7 | Technician | open the completion page, press "Complete the work", and **stop at the confirmation**. Do not reload, leave the page or press "Check with Fixora again" until row 9 | "Complete the work on this job?" |
| 8 | Staff B | `retirePolicyVersion` (reason "Forced failure of the FIX-VS-005 Staging run") | RETIRED |
| 9 | Technician | "Yes, complete the work" | "Fixora did not complete the work", "... Nothing was completed."; the button is gone |
| 10 | Staff A | `listRefusedCompletions` | this work order, `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`, basis `NO_ACTIVE_VERSION`: **the failure reached a person** |
| 11 | Staff A, Staff B | create, validate, approve and activate a **new** version, as rows 3 and 4 | ACTIVE: **the person resolved it** |

The entry of row 10 stays on the list for good and later shows the work order as `COMPLETED`; that is expected.

If the phone reloaded the page by itself between rows 7 and 9, the confirmation and the button are gone, and nothing was sent. No record exists then. Do row 11 first, then rows 7 to 10 once more, then row 11 again; the photo is still attached. If it happens again, record it and treat this leg as not proven on Staging (G-VS-005-2b-2).

### 6. Completion, and the end of the technician's access

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | reload, "Complete the work", confirm | "Work completed. Fixora confirmed it." |
| 2 | Homeowner | open the request, then the completed work | "The work is recorded as complete"; both findings and the part, kept apart from the AI result. **Do not press "Sign off" or "Report a problem"**: they belong to a later wave |
| 3 | Technician, a minute later | open the job's findings, scope and brief again | "The findings of this job are not available to you", "The scope of this job is not available to you", "This brief is not available to you"; none of the customer's words are shown |
| 4 | Technician | **My jobs** | J is gone. (Jobs of the first run may still be listed) |

### 7. Closing

Also when the session stopped early: do every step that applies, in this order. Staff B needs a sign-in within 15 minutes for each retirement.

1. The lead sets `FULFILLMENT_MATCHING_ENABLED` back to `false` on `fixora-worker` and waits until the worker is back.
2. Wait until no offer is open: the lead counts `SELECT count(*) FROM fulfillment.job_offers WHERE state = 'OFFERED';` until it is 0. The Technician can decline an open offer; otherwise it ends by itself, after two hours at most.
3. Staff B retires the four `fulfillment.*` versions of this run, then **every** `service.completion-evidence` version this run made and still ACTIVE (there may be more than one), and the `service.minimum-job-price` version if this run made it. For the six versions of N14, and for any version that was ACTIVE before the session and was changed or retired for it, the lead decides from the values written down at the start (N14 to N17).
4. **Check:** Staff A runs `listPolicies`: no version made by this run is ACTIVE, except one the lead decided to keep in step 3 (write down which). The lead reads the worker's start line: `fulfillment_matching: false`. Both go into the run record.
5. Everyone signs out; `exit` each staff shell, which ends its session.
6. The synthetic records stay. List them in the run record.

## Evidence the lead records

- The table rows above, with actor, time, outcome and correlation id, and the staff audit-file lines.
- For each hop, the audit row and the outbox event: `work_order_accepted`, `technician_finding_recorded` (twice), `scope_confirmed`, `work_started`, `scope_change_requested` (twice), `scope_change_approved`, `scope_change_rejected`, `work_task_completed`, `part_installed`, `completion_evidence_attached`, `work_completed`.
- **Only Staging proves these:** the worker made the work order and ended the assignment over Redis, and Commerce received `scope_change_approved` and applied nothing.
- The gaps for later waves: no payment (Wave 6), notifications and sign-off (Wave 7).

## What the session allows to be set DONE

Only these two of Wave 5 are open. FIX-VS-005 first, FIX-VS-006 second, because the second depends on the first. Each is set DONE only by the pull request that lands its run record.

**FIX-VS-005, technician completes a job**

| Acceptance criterion | Evidence |
| --- | --- |
| CI run of the full journey passes | the CI run of the commit Staging ran, with `vs-005-006-service-execution.spec.ts` in it |
| Staging run passes in both browsers | phases 2, 3, 5 and 6 with every row filled in: the Homeowner in Chrome on a computer, the Technician in Chrome on the phone; the outbox events of the list above; the airplane-mode rows |
| Forced failure reaches the fallback and ends in a recorded manual resolution | phase 5 rows 8 to 11: the `listRefusedCompletions` entry, then Staff A's and Staff B's new version, with the audit lines. The other leg (a cancelled request) is the server-side proof, by the decision of 2026-12-24 |
| Completion with evidence missing is refused on Staging | phase 5 row 5: the text, no completion button, the work order still `IN_PROGRESS`. **This is the screen's refusal; the server's own is proven in CI only**, because the screen sends nothing. The record must say so |
| Completion ends the assignment and the technician's access | phase 6 rows 3 and 4, and the assignment's end read in the database |
| The completion record lists evidence, fallback and gaps | the run record itself |

**FIX-VS-006, homeowner approves or rejects a scope change**

| Acceptance criterion | Evidence |
| --- | --- |
| CI passes for approval, rejection, stale conflict and concurrent approval | the same CI run; the concurrent approval is a server test (`apps/api/src/vs-006-scope-change.integration.test.ts`) |
| Staging run passes in both browsers for both outcomes | phase 4, rows 1 to 7 and 8 to 14 |
| Forced failure reaches the fallback | phase 4 row 9 (the unanswered change on Staff A's list) and rows 12 and 13 (the path a person confirms) |
| The approval event exists with its audit record; nothing applies a payment adjustment | the `scope_change_approved` outbox row, its audit row, and the Commerce consumer's log line with nothing written |
| The record says how the payment half of the gate is carried | one sentence in the run record (W5-C6) |

Not covered: FIX-VS-010 (notifications) and every other requirement with a Staging run of its own. Nothing here allows them to be set DONE.

## Changes when these merge

Nothing below is on `main` on 2026-12-29. When one merges before the session, change the named rows. Merged since the first version of this list, and worked into the sheets: #980, #1024 and #1026.

| Pull request | What changes here |
| --- | --- |
| #959, #990 | Look, menu, notices and "My jobs" of the technician app: finished jobs are listed by month, so phase 6 row 4 needs new words |
| #986 | Phase 5 row 5 reads "Still needed: after work photos." |
| #989 | Each job page has a step line, and a photo is shown before it is sent: phase 5 row 6 gets one more press |
| #991 | The placeholder line of the price pages becomes a short "(Placeholder)" |
| #1002, #1010, #1017 | Late or unreadable answers and a replaced visit time: re-read phase 2 rows 4 to 6 and the dispatch run's phases 7 and 8 |
| #937, #940, #944 | Offer cards, the visits page and choosing the visit time (dispatch run, phases 6 to 8) |

## Corrected on 2026-12-28

- The table "Before the session" became "What is needed before the session", with the state of each item. New in it: the missing photo setting of the technician app, the pause of merging, the counts, and that the first technician cannot be used.
- Phase 2 row 1: with no AI on Staging the AI box may be empty.
- Phase 3: a new first row shows the minimum price at work; before, the sheet asked for the version and never tried it.
- Phase 4 rows 4 and 11, phase 5 rows 3, 4, 7 and 9, phase 6 row 3: the exact words of the screens and answers.
- Phase 5: the order of G-VS-005-2b-2 was rehearsed and holds; what to do if the page reloads is new.
- Phase 6 row 2: the completed-work page now offers "Sign off" and "Report a problem"; leave them.
- Phase 7: the closing order (matching off, no open offer, then retire), a check at the end, and the rule that it is done whenever the session stops.
- The dispatch run, phases 0 to 8: its own list is at its top.

## Corrected on 2026-12-29

From the code only; not rehearsed again and not tried on Staging.

- N1 and Staff B: two staff accounts, which one person may hold in this run (owner record of 2026-12-26, answer 1). The sheet asked for two different people. The server's rule is unchanged. Write in the run record whether one person or two held them.
- N8: the photo setting is in the repository now, so its state is "live value unknown" instead of "missing".
- N5: a newly onboarded technician may be used when the first run's mailbox is not at hand.
- The people: separate accounts and no shared household are what the server checks; two aliases of one mailbox are fine.
- G-VS-005-2b-1: the homeowner's page can cancel a request until the technician is on the way (#980).
- Phase 2 row 7: the words the homeowner reads.
- The list of open pull requests: #980, #1024 and #1026 are merged. The person who reviews the case must be independent of the Homeowner's household.
