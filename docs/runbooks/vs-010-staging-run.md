# The notification run on Staging (FIX-VS-010 Part 2 run sheet)

**Owner:** engagement (FIX-VS-010). **Plan:** `docs/implementation/FIX-VS-010-plan.md`, sections 8, 11 and 12. **Tool:** [Staff script](staff-script.md). **How a job is booked and offered:** [Dispatch run on Staging](dispatch-staging-run.md), phases 3 to 7. **Rehearsals:** `tests/e2e/src/specs/vs-010-notifications.spec.ts` (the same order on screens, on the local stack) and `apps/api/src/delivery-drill.integration.test.ts` (the drill).

> **Status: not run.** Written on 2026-12-31 from the code; nothing here has been tried on Staging. On the same day legs 1 to 3 and the drill's "off" answer of the closing were walked in this order on the local stack, with matching on and the drill called with the staff script's own code; the cancelling was tried on a separate job. The local test server stood in for the worker's one-minute schedule, for the two switches and for the sign-in. The run record at the end is empty and is filled in only from the run itself.

It proves the Staging half of the Wave 7 exit gate: a technician acts, and the homeowner reads it in the app; a preference that is switched off stops the next notice; a notice that fails for good leaves the job as it was, and a person closes it.

**What it does not prove.** Only the notices in the app. Email is off, and no provider is called. **The failure is made on purpose** by a drill, because a notice in the app does not fail by itself. The record says so.

## Who does what

| Name here | Does |
| --- | --- |
| Lead engineer | sets and clears, at the owner's yes, the two variables of this run (matching in B8, the drill in leg 3), hands over the ids, reads Staging's database and logs (read only), writes the record |
| Staff A | `platform_admin` with an authenticator, in the staff script: writes the wordings, starts the drill. **Not the Homeowner's account:** the drill refuses a notice of one's own |
| Agent | an `ops_agent` with an authenticator, in the Operations app: closes the case |
| Homeowner | synthetic, with a home that is served |
| Technician | synthetic and active, with free times on the days that are booked |

The steps of legs 1 to 3 need no second administrator. The preparation does in two cases: when one of the four dispatch rules is not active (phase 2 of the dispatch run: one administrator writes a rule, another approves it), and when Agent does not have the role yet.

## Before the session

| # | What | How to check |
| --- | --- | --- |
| B1 | Staging runs a commit with migration `0201`. **Nothing is merged to `main` during the session** | the deployment list; `node scripts/railway/smoke.mjs --environment staging` |
| B2 | The staff sites are reachable for Agent (OD-W8-13, FIX-SEC-005) | Agent signs in |
| B3 | The four variables of the [campaign run](vs-011-staging-run.md) are not set on `fixora-worker`. With them the worker skips older events for good | its start line does not say "FIXTURE composition" |
| B4 | The two wordings exist (table below). No screen writes them | the lead reads `engagement.template_versions` |
| B5 | Agent's role | Agent sees "Notification failures" among the queues |
| B6 | No case is open in "Notification failures" | the same page. An old one: write it down |
| B7 | Two requests of the Homeowner can be booked and offered to the Technician: J1 and J2 | the dispatch run's phases 3 to 6; the four dispatch rules are active (if not: its phase 2) |
| B8 | A booked request is offered. Matching is **off** on Staging unless a session switches it on: at the owner's yes the lead sets `FULFILLMENT_MATCHING_ENABLED` to `true` on `fixora-worker` of **Staging only**, after the rules are active | the worker's start line says `fulfillment_matching: true`. If it cannot be switched on: Staff A offers J1 and J2 by hand (dispatch run, phase 5, "Fallback") |

**The wordings (Staff A, once, each with a sign-in from the last 15 minutes).** `createMessageTemplateVersion`, one body each. 201 is right. A key that has a version already also needs `expected_version`; leave it alone when its text is good.

```
{"template_key": "TECHNICIAN_ASSIGNED", "channel": "IN_APP", "subject": "A technician is assigned", "body": "A technician took your request. Open it to see more. (Placeholder)"}
{"template_key": "APPOINTMENT_SCHEDULED", "channel": "IN_APP", "subject": "Your visit time is set", "body": "The time of your visit is set. Open it to see more. (Placeholder)"}
```

**Two things that look like a fault and are none.** Publishing the results for J1 and J2 announces `DIAGNOSTIC_RESULT_READY`; without a wording for it the worker writes one audit row "needs a person" for each, and no notice. And J2 may be booked from the same result as J1: while J1 is open the page asks, press "Ask for another one as well".

## The run

Write down the time and the outcome of every row. The worker sends once a minute, so allow two minutes before a notice counts as missing.

### 1. A technician acts and the homeowner is told

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Homeowner | **Notification preferences**: "Service updates" for "In this app": "Switch on", "Confirm" | "Fixora recorded Service updates as on." |
| 2 | Homeowner | book J1; wait until it is offered | the Technician has the offer |
| 3 | Technician | open the offer, "Accept this job" | "Accepted. Fixora confirmed it." |
| 4 | Homeowner | within two minutes open **Notifications**, in desktop Chrome and in Chrome on a phone (or at phone width) | "A technician is assigned", **once**, in both |
| 5 | Homeowner | open it | it leads to the request, "A technician is assigned" |

### 2. Switched off means switched off

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Homeowner | "Service updates": "Switch off", "Confirm"; reload | still off |
| 2 | Technician | **My jobs**, J1, "Set the visit time", choose, "Send this visit time" | "Visit time set. Fixora confirmed it." |
| 3 | Homeowner | after two minutes open **Notifications**, then the request, in both browsers | no new notice in either; the request shows the visit time |
| 4 | Lead | the notice's row (evidence, below) | `QUEUED`, withheld for `PREFERENCE_NOT_ENABLED`, no attempt |
| 5 | Homeowner | switch "Service updates" on again; after two minutes open **Notifications** in both browsers | still only the notice of leg 1: what was held back is not sent later |

### 3. A notice that fails for good, and a person who closes it

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Lead | at the owner's yes: `ENGAGEMENT_DELIVERY_DRILL_RECIPIENT` = the Homeowner's user id, on `fixora-api` of **Staging only**; wait for the deployment | the API is ready |
| 2 | Homeowner | book J2; wait until it is offered. The Technician does **not** accept yet | the lead hands J2's request id to Staff A |
| 3 | Lead | read J2 (evidence, below) | |
| 4 | Staff A | sign in again, then the command below; answer `yes` | it asks once a second: `ENGAGEMENT_DELIVERY_DRILL_NOT_READY` |
| 5 | Technician | **while it asks**, accept J2 | "Accepted. Fixora confirmed it." |
| 6 | Staff A | wait for the end | 200, `state` is `FAILED`. Write down `notification_id` |
| 7 | Lead | after two minutes: the notice, its one attempt, J2 again | `FAILED_FINAL`, one attempt. J2 is `ASSIGNED` to the Technician, changed by the acceptance only |
| 8 | Homeowner | **Notifications**, then J2's page | no notice about J2; the page says "A technician is assigned" |
| 9 | Agent | Operations, "Notification failures": open the one new case | "About" shows "Notification" and the first eight characters of row 6's `notification_id` |
| 10 | Agent | "Take the case"; "Add an internal note": `Checked: the request page shows the assigned technician.`; "Resolve"; "Close". Each one takes two presses: "Review and confirm: ...", then "Confirm: ..." | the case is closed and leaves the queue. No manual action is offered for it |
| 11 | Technician | set J2's visit time | done |
| 12 | Homeowner | after two minutes open **Notifications** | "Your visit time is set", once: one failure does not stop the next notice |

```
node scripts/staff/staff-call.mjs call failNotificationForDrill --environment staging \
  --body '{"recipient_user_id": "<Homeowner>", "notification_type": "TECHNICIAN_ASSIGNED", "related_record_id": "<request id of J2>", "reason_code": "VS_010_STAGING_RUN"}' \
  --repeat-on ENGAGEMENT_DELIVERY_DRILL_NOT_READY --repeat-for 120 --audit-file <file>
```

**When row 6 is not a 200:**

| What the script shows | What it means | Do |
| --- | --- | --- |
| still `ENGAGEMENT_DELIVERY_DRILL_NOT_READY` after 120 seconds | no notice waits. The drill changed nothing. The lead looks which it is: J2 not accepted yet; the notice sent already; or a notice withheld or never made (service updates are off, or the wording is missing) | not accepted: rows 4 and 5 again. Sent: as in the next row. Withheld or never made: put that right first, then as in the next row |
| `VERSION_CONFLICT` (409), at once | the worker sent the notice between the drill's look and its write. The drill changed nothing | J2 cannot be used for the drill any more: cancel it, book another and start at row 2 |
| no answer, or the connection broke | **unknown:** the failure may have been made | send the same command again with `--idempotency-key` and the key that the script printed; one that was carried out answers the same 200. No new command and no cancelling of J2 before that is clear |
| `ENGAGEMENT_DELIVERY_DRILL_REFUSED` (422) | it names its reason, for example the wrong customer. Nothing was changed | put the reason right |

### 4. Closing (also when the session stops early)

1. The lead clears `ENGAGEMENT_DELIVERY_DRILL_RECIPIENT` and waits for the deployment. Staff A **signs in again** (the route needs a sign-in from the last 15 minutes) and sends the command once more, without the two `--repeat` options: 404 `ENGAGEMENT_DELIVERY_DRILL_OFF`.
2. The lead sets `FULFILLMENT_MATCHING_ENABLED` back to `false` on `fixora-worker` at once; its start line says `fulfillment_matching: false`. The dispatch rules go back as the dispatch run's phase 12 says, when no offer is open any more and no other run needs them.
3. `apply.mjs verify` reports no difference for `fixora-api` **and** for `fixora-worker`.
4. The Homeowner cancels J1 and J2, unless another run uses them: on each request's page "Cancel", **"The whole request"** ("Only this visit" leaves the request open), a reason, "Cancel the whole request". The page says "This request was cancelled". Before a visit time is set the first button is "Cancel this request", and it asks for the reason at once.
5. Agent's role ends when no other run needs it. Everyone signs out.

Nothing is deleted. The requests, the notices and the case stay as synthetic records; list them.

## Evidence the lead records

Read only. Ids and states, never a name, an address or a wording.

- **Each notice**, by the Homeowner's id and the time of the run:

  ```sql
  SELECT n.id, n.notification_type, n.related_record_id, n.state, n.withheld_reason, n.source_event_id,
         n.created_at, n.state_changed_at,
         (SELECT count(*) FROM engagement.delivery_attempts a WHERE a.notification_id = n.id) AS attempts
    FROM engagement.notifications n
   WHERE n.recipient_user_id = '<Homeowner>' AND n.created_at >= '<start of the run, UTC>'
   ORDER BY n.created_at;
  ```

- **The business record**, in row 3 and again in row 7 of leg 3. The acceptance changes J2; the failure must not. So in row 7 `state_changed_at` is the moment of the acceptance, earlier than the notice's `FAILED_FINAL`, and there is one live assignment:

  ```sql
  SELECT r.id, r.state, r.version, r.state_changed_at,
         (SELECT count(*) FROM fulfillment.assignments a WHERE a.service_request_id = r.id AND a.ended_at IS NULL) AS live_assignments
    FROM fulfillment.service_requests r WHERE r.id = '<request id of J2>';
  ```

- **The drill:** the audit rows of the notice. One names Staff A, the action `engagement.notification.delivery-drill` and the reason code.
- **The case:** exactly one, about the notice of row 6; its steps with Agent as the actor; the correlation ids.
- **The gauge** `engagement.notification.failed_final`. Until a vendor is chosen, metrics reach the `debug` log only, and Staging does not log at that level. If it cannot be read, the record says **not seen on Staging**, and the row of the notice is the proof of the state. Do not write that the gauge rose.

## What the session allows

| Open acceptance criterion | Evidence |
| --- | --- |
| Staging run passes in the browsers the plan names | legs 1 and 2, in desktop Chrome and Chrome at a phone's width |
| Forced delivery failure leaves the business record unchanged and ends in a recorded manual resolution | leg 3 complete |
| Completion record lists the channels proved, the consumers handed on and any notice not yet covered | the table below, filled in |

The requirement is set DONE only by the pull request that lands the completed record.

## Run record

**Empty: not run.** Roles, not names. No secret and no personal data.

The completed record contains this sentence: "The delivery failure was made on purpose with the drill of plan section 12; no real channel failed."

| Step | Who (role) | Time (UTC) | Outcome | Record id | Correlation id |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

| Notice (in the app) | On Staging | In CI |
| --- | --- | --- |
| `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED` | not run | yes |
| `DIAGNOSTIC_RESULT_READY`, `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED` | not in this run | yes |
| `PRIVACY_EXPORT_READY` | not in this run | yes, from a stand-in for the producer |
| `REQUEST_CLOSED_BEFORE_WORK`, `HOMEOWNER_QUESTION_ASKED` | not in this run | yes |
| `PAYEE_SETUP_REQUESTED` (to a company's administrators) | not in this run | yes, in `payee-setup-notices.integration.test.ts` |

- **Channels:** in the app only. Email is built and off. There is no text message.
- **Handed on:** notices about payments (none is in the catalogue); campaign messages (FIX-VS-011); notices to technicians (outside the catalogue, OD-W7-18).
- Commit on Staging: not run
- Drill switched on from and to (UTC): not run
- Matching switched on from and to (UTC): not run
- Browsers and widths: not run
- Result: not run
