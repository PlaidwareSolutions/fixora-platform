# The service execution run on Staging (FIX-VS-005 and FIX-VS-006 Part 2b run sheet)

**Owner:** service-execution (FIX-VS-005, FIX-VS-006). **Plans:** `docs/implementation/FIX-VS-005-plan.md` and `docs/implementation/FIX-VS-006-plan.md`, sections 8 and 10.6. **Tools:** [Staff script](staff-script.md). **Starts from:** phases 0 to 8 of the [Dispatch run on Staging](dispatch-staging-run.md) (a technician who has arrived). **Rehearsal:** `tests/e2e/src/specs/vs-005-006-service-execution.spec.ts` runs the same journey on the local stack.

> **Status: DRAFT, not run.** Written on 2026-12-24 from the two checklists, the local journey and the code on `main` at `bdf1018e4`. Nothing here has been tried on Staging. Section "Before the session" lists what must be settled first.

One joint session. It proves the Wave 5 exit gate on Staging: a technician does a whole job, the homeowner approves one change to it and declines another, and a problem the software cannot settle reaches a person who settles it. Every person, home and company in it is synthetic.

## Who does what

| Name here | Does | Needs |
| --- | --- | --- |
| Runner | presses every button on the Homeowner and Technician screens | the two test accounts, a phone for the Technician |
| Staff A | the named engineer (OD-W5-02): reads the staff lists, confirms a path, writes the policy version | `platform_admin`, authenticator enrolled |
| Staff B | approves, activates and retires the policy version. **A different person from Staff A**: the author cannot approve on Staging | `platform_admin`, authenticator enrolled |
| Lead engineer | hands over each command with its ids, reads Staging's logs and database (read only), writes the run record | read access to Staging on Railway |

No session, code, secret or one-time link goes into chat, a ticket or the run record.

## Before the session

| # | Must be true | How to check |
| --- | --- | --- |
| P1 | The owner has said who runs the session and who Staff A and Staff B are | Runner and Staff A named 2026-12-24 (a part-owner takes both); Staff B is chosen but their login is not confirmed |
| P2 | The owner has approved a staff sign-in for the Staging script | `staff-sign-in.mjs --environment staging` is on `main`; see [Staff script](staff-script.md), "Before a run" |
| P3 | `main` is green and Staging runs it | `node scripts/railway/smoke.mjs --environment staging`; the deployment list |
| P4 | The dispatch run's own preconditions hold (its section "Before the session"), with a technician who is **not** the one its phase 11 suspended for good | Staff A: `getTechnicianEligibility`, `technicianId` |
| P5 | The dispatch run's fixture policy versions are ACTIVE again (its phase 12 retired them) | Staff A: `listPolicies` |
| P6 | **No** version of `service.completion-evidence` is ACTIVE | Staff A: `listPolicies` |
| P7 | Gap G-VS-005-2b-1 (below) is answered | answered 2026-12-24: option A |
| P8 | The local rehearsal passed on the commit Staging runs | the CI run of that commit |
| P9 | A version of `service.minimum-job-price` is ACTIVE, to see the block work; without one no minimum applies (G-SVC-006-1) | Staff A: `listPolicies`. If none: Staff A creates and validates it with body `{"scope": {}, "values": {"minimumAmountMinor": 5000, "currency": "USD", "placeholder": true}}`, Staff B approves and activates it with the reason "Placeholder: a sample minimum, not an approved amount (OD-W6-05)" |

### Two steps no screen offers

Found while this sheet was written, by reading the code; both concern the forced failure of FIX-VS-005 section 8 item 4.

- **G-VS-005-2b-1: nobody can cancel a request in the middle of the work.** (Since G-FUL-002-1 the API refuses it as well, so options B and C below no longer make a stranded work order.) `cancelServiceRequest` exists in the API, but no homeowner screen calls it (the source scans of `apps/homeowner/src/lib/booking` and `lib/tracking` name it), and the staff script refuses it. So a stranded work order cannot be made on Staging through any supported path. Options for the owner: (A) accept the server-side proof (`apps/api/src/vs-005-service-execution.integration.test.ts`, test 7) for this one leg, and let phase 5 below stand as the Staging forced failure; (B) let the staff script send this one call with the synthetic homeowner's own session; (C) build a cancel button first, as a new requirement. **Decided 2026-12-24 (a part-owner): A.** Phase 5 already ends in a recorded manual resolution, which is what the acceptance criterion asks.
- **G-VS-005-2b-2: the refusal for a missing completion rule leaves no record when the screen is opened after the rule is gone.** The screen then hides the button, so nothing is sent. Phase 5 gets the record by opening the confirmation first and retiring the version second. This order has not been rehearsed.

## The run

For every row record: who, the time (UTC), what the screen or script said, and the correlation id.

### 1. Reach an arrived technician

Run phases 0 to 8 of the [dispatch run](dispatch-staging-run.md) for one request, **J**. Stop when the Homeowner sees "Your technician has arrived". Keep J's request id. Do not run its phases 9 to 12.

Then, before any work: Staff A runs `listWorkOrdersForServiceRequestAsStaff`, `requestId` = J. Expected: exactly one work order, made by the worker. Keep `<workOrderId>`.

### 2. Accept, findings and the dropped connection (Technician, on the phone)

| # | Do | Expected |
| --- | --- | --- |
| 1 | Open the job, then **Findings** | "AI hypothesis: not a finding" is shown apart from the findings |
| 2 | "Accept this job and start your review" | "Job accepted and your review started. Fixora confirmed it." |
| 3 | Type a finding, "Save finding" | "Finding saved. Fixora confirmed it." |
| 4 | Turn on **airplane mode**. Type a second finding, "Save finding" | "Kept on this device, not sent yet" |
| 5 | Close the tab. Turn airplane mode off. Open the app, sign in, open **Sync** | "Finding saved. Fixora confirmed it.", nothing waiting |
| 6 | Open **Findings** | both findings, each **once** |
| 7 | Homeowner: open the request | "The scope of work is not confirmed"; no finding is shown yet |

Run phases 2 to 6 on a slow connection (the browser's 3G setting, or a weak signal) where the phone allows it, and record which was used.

### 3. The scope, the price and the start

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | **Scope**: describe the work, labor `125.50`, "Confirm the scope of work", check the total, confirm | "Scope confirmed. Fixora confirmed it." |
| 2 | Homeowner | open the scope page | "Version 1" and the words |
| 3 | Technician | "Start work" | "Work started. Fixora confirmed it." |
| 4 | Homeowner | open the request | "Work in progress" |

The price is test data. No payment happens anywhere in this run.

### 4. Two changes to the job (FIX-VS-006)

**The first change is approved.**

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | "Request a change to the scope": add the extra work, labor `145.50`, "Request this change and price", confirm | "Change requested. Fixora recorded it." and "Waiting for the homeowner's decision" |
| 2 | Homeowner | open the change in **two tabs** | both show $125.50, $145.50 and "Approving this change raises the total by $20.00." |
| 3 | Homeowner, tab 1 | "Approve the change", then "Yes, approve the change". If asked to sign in again, do so: the answer needs a recent sign-in | "Fixora recorded your approval of the change." |
| 4 | Homeowner, tab 2 (**not** reloaded) | "Decline the change", then "Yes, decline the change" | refused as out of date; the page reads the change again; the approval stands |
| 5 | Staff A | `getWorkOrderAsStaff`, `workOrderId` | `IN_PROGRESS`: the conflict changed nothing |
| 6 | Technician | refresh | "Approved by the homeowner", "Current scope: version 2" |
| 7 | Technician | **Tasks**: write what was done, "Record the task" | "Task recorded. Fixora confirmed it." |

**The second change waits, then is declined.**

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 8 | Technician | request a second change, labor `480` | "Waiting for the homeowner's decision" |
| 9 | Staff A | `listPendingScopeChanges` | this work order, `AWAITING_HOMEOWNER`: the unanswered change reached a person |
| 10 | Homeowner | "Decline the change", confirm | "Fixora recorded that you declined the change." |
| 11 | Technician | refresh; choose to continue under the last approved scope, "Record your choice" | "A person at Fixora has not confirmed it yet" |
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
| 3 | Staff A | `createPolicyVersion`, `policyName` = `service.completion-evidence`, body `{"scope": {}, "values": {"minimumBeforeCount": 0, "minimumAfterCount": 1, "minimumScopeChangeCount": 0, "minimumCompletionCount": 0}}`; then `validatePolicyVersion` | created and validated |
| 4 | Staff B | `approvePolicyVersion`, then `activatePolicyVersion` (reason "Fixture for the FIX-VS-005 Staging run") | ACTIVE |
| 5 | Technician | reload the completion page | "Still needed: photos of after work."; no completion button |
| 6 | Technician | add one **After** photo of something neutral, with no person, address or document in it | "Photo attached. Fixora confirmed it." |
| 7 | Technician | open the completion page, press "Complete the work", and **stop at the confirmation** | "Complete the work on this job?" |
| 8 | Staff B | `retirePolicyVersion` (reason "Forced failure of the FIX-VS-005 Staging run") | RETIRED |
| 9 | Technician | confirm | "Fixora did not complete the work" |
| 10 | Staff A | `listRefusedCompletions` | this work order, `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`, basis `NO_ACTIVE_VERSION`: **the failure reached a person** |
| 11 | Staff A, Staff B | create, validate, approve and activate a **new** version, as rows 3 and 4 | ACTIVE: **the person resolved it** |

If the screen withdraws the confirmation at row 9 by itself, record that, and treat the leg as not proven on Staging (G-VS-005-2b-2).

### 6. Completion, and the end of the technician's access

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Technician | reload, "Complete the work", confirm | "Work completed. Fixora confirmed it." |
| 2 | Homeowner | open the request, then the completed work | "The work is recorded as complete"; both findings and the part, kept apart from the AI result |
| 3 | Technician, a minute later | open the job's findings, scope and brief again | refused; none of the customer's words are shown |
| 4 | Technician | **My jobs** | J is gone |

### 7. Closing

1. Staff B retires the `service.completion-evidence` version, the `service.minimum-job-price` version if this run made it, and the dispatch run's fixture versions (its phase 12).
2. The lead restores every Staging variable the dispatch run changed (its phase 12).
3. Everyone signs out; `exit` each staff shell, which ends its session.
4. The synthetic records stay. List them in the run record.

## Evidence the lead records

- The table rows above, with actor, time, outcome and correlation id, and the staff audit-file lines.
- For each hop, the audit row and the outbox event: `work_order_accepted`, `technician_finding_recorded` (twice), `scope_confirmed`, `work_started`, `scope_change_requested` (twice), `scope_change_approved`, `scope_change_rejected`, `work_task_completed`, `part_installed`, `completion_evidence_attached`, `work_completed`.
- **Only Staging proves these:** the worker made the work order and ended the assignment over Redis, and Commerce received `scope_change_approved` and applied nothing.
- The gaps for later waves: no payment (Wave 6), notifications and sign-off (Wave 7).

FIX-VS-005 is completed first and FIX-VS-006 second, because the second depends on the first. Each is set DONE only by the pull request that lands its run record.
