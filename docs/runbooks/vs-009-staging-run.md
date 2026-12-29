# The exceptions run on Staging (FIX-VS-009 Part 2 run sheet)

**Owner:** operations (FIX-VS-009). **Plan:** `docs/implementation/FIX-VS-009-plan.md`, sections 6 to 9. **Homeowner journey used:** [Dispatch run on Staging](dispatch-staging-run.md). **Rehearsal:** `apps/api/src/vs-009-operations-exceptions.integration.test.ts` and `vs-009-other-sources.integration.test.ts` (every source), and `tests/e2e/src/specs/vs-009-operations-exceptions.spec.ts` (the refused action on the real Operations screen).

> **Status: not run.** Written on 2026-12-29 from the code; nothing here has been tried on Staging. The run record at the end is empty and is filled in only from the run itself.

It proves the exit gate of Wave 8 on Staging: something fails in Fixora, one case reaches a person, and that person finishes it on the Operations screens. **Where a screen exists, the staff script is not used** (OD-W8-27). Every person, home and company is synthetic. No payment is made.

## Open preconditions

The session does not start while P1 or P2 is open. None of these is approved by this sheet.

| # | What | State on 2026-12-29 |
| --- | --- | --- |
| P1 | The staff hosts are live behind Cloudflare Access and both staff members can sign in (OD-W8-13, FIX-SEC-005, [Staff hosts](staff-edge-access.md)) | open until its live proof is recorded |
| P2 | **Owner approval: may one person hold both staff identities in this run?** The answer of 2026-12-26 is recorded for the Wave 5 run only (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`). Without an approval for this run, two different people are needed | **open, not approved** |
| P3 | A way to make one notice fail on Staging (FIX-VS-010 plan, section 8 item 4). Without it, leg E is proved in CI only, and the record says so | open: not built |
| P4 | The [campaign run](vs-011-staging-run.md), for leg F | not run |
| P5 | **Owner approval of ADR-0022** (staff sessions in Redis): its status is "Proposed", and every staff sign-in of this run relies on it | **open, not approved** |

The session may run while P3, P4 or P5 is open; the record then names what is open. The server's rule does not change: a step that needs two staff identities needs two, whoever holds them.

## Who does what

| Name here | Does |
| --- | --- |
| Staff A | `platform_admin` with an authenticator: proposes Agent's role, authors the policy versions |
| Staff B | another `platform_admin` identity with an authenticator: approves the role and the policy versions |
| Agent | an `ops_agent` with an authenticator: works every case on the Operations screens. Not a member of the technician's company |
| Homeowner, Technician, Administrator | as in the dispatch run |
| Lead engineer | reads Staging's logs and database (read only) and writes the run record |

A separate browser profile for each person. Agent may not be Staff A or Staff B: the run must show that the `ops_agent` role is enough.

## Before the session

| # | What | How to check |
| --- | --- | --- |
| B1 | The deployed `fixora-api`, `fixora-worker` and `fixora-ai-worker` run the commit named in the record | the deployment list; `node scripts/railway/smoke.mjs --environment staging` |
| B2 | Agent holds `ops_agent`: Staff A proposes it on the Management **Access** page, Staff B approves it there | Agent opens Operations and sees "Queues" |
| B3 | Everything phases 0 to 3 of the dispatch run need | its own list |
| B4 | The Technician has two spare credentials that nothing depends on, both submitted and not decided: K1 and K2. The Administrator submits them in the contractor application | the technician's page under **Credential review** (`/ops/credentials`) |
| B5 | For leg D only: one more credential, K3, whose expiry date is the next day, verified before the session. It expires at 00:00 UTC and the hourly scan then finds it, so leg D is finished the next day. **Its expiry blocks its technician**, whatever type it is, until a person clears the block: use a technician no other run needs that day | the same page |
| B6 | How many cases are open in each queue | write the counts down |

K1 and K2 are of a type the technician's compliance rule does **not** require, otherwise the technician stops being eligible for leg A.

**Time.** With `leadDays` 1, a booked block must start at least 24 hours after the booking. Leg A2 needs only an accepted job, not a visit day.

## The run

For every case: write down the case id, its queue, the correlation id, and the time of each step.

### A. No technician can be found (`MANUAL_DISPATCH_REQUIRED`)

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Homeowner | book request F for a day on which the Technician has set no availability | "Looking for a technician" |
| 2 | Lead | wait for the worker's matching run | `NO_ELIGIBLE_CANDIDATE`; F is in manual dispatch |
| 3 | Agent | open **Operations**, the dispatch queue | one case about F, not two |
| 4 | Agent | "Take the case" | the case is under "My cases" |
| 5 | Technician | add availability that covers F's block | "Saved. Fixora confirmed it." |
| 6 | Agent | on the case, "Propose a manual action": "Assign a technician", the technician's reference, reason `NO_ELIGIBLE_TECHNICIAN`; "Review and confirm", then "Confirm: ..." | "Proposed: waiting to be authorized." |
| 7 | Agent | authorize, then execute. Executing needs a sign-in from the last 15 minutes | "Succeeded: the owning domain applied it." |
| 8 | Homeowner | open the request | a technician is assigned |
| 9 | Agent | add a note, "Resolve", then "Close" | the case leaves the queue |

Agent proposes, authorizes and executes alone: for a dispatch or credential action the rule asks for one person and a recorded reason, not for a second person (OD-W8-04).

### A2. The owning domain refuses (the forced failure)

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Homeowner | book request R for another day without availability | a second case, as A |
| 2 | Agent | take the case; propose "Take over dispatch", reason `TECHNICIAN_UNAVAILABLE`, for R, which is **already** in manual dispatch | "Proposed: waiting to be authorized." |
| 3 | Agent | authorize and execute | "Rejected by the owning domain. Nothing was changed." with `FULFILLMENT_INVALID_STATE_TRANSITION` |
| 4 | Agent | reload the page | the refusal is still in the action history |
| 5 | Lead | read R before row 2 and after row 3 | same state and same version |
| 6 | Homeowner | cancel R on its page | the request is cancelled |
| 7 | Agent | note, resolve, close | done |

`FAILED` cannot be reached through a real owning domain, and a time-out cannot be forced on Staging. Both are proved in CI only; the record says so.

### B. A person rejects a credential (`CREDENTIAL_REJECTED`)

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 1 | Agent | **Credential review**, the technician, K1: start verifying, then reject with `DOCUMENT_UNREADABLE` | K1 is rejected |
| 2 | Agent | open the credential queue | one case about the technician |
| 3 | Agent | on the technician's page start verifying K2 and read its new version. Take the case; propose "Reject a credential" for K2 with that version and `NOT_VERIFIABLE_WITH_ISSUER`; authorize; execute | "Succeeded: the owning domain applied it." The second rejection is a further signal on the **same** case, not a new case |
| 4 | Agent | propose the same action for K2 again; authorize; execute | "Rejected by the owning domain. Nothing was changed." |
| 5 | Agent | note, resolve, close | done |

"Verify a credential" is not offered as a manual action, because no approved list of reasons exists for it (G-OPS-006-3). CI proves it.

### C. A safety answer (`SAFETY_ESCALATED`)

The Homeowner starts a diagnosis with synthetic wording that the safety check escalates. Agent takes the case, finds that no manual action is offered for it, adds a note, resolves and closes. Do this leg only if the lead has a wording that is known to escalate on Staging; otherwise CI is the proof and the record says so.

### D. A credential expires (`CREDENTIAL_EXPIRED`), the next day

After 00:00 UTC and the next hourly scan, K3 has expired and one case about its technician is open. The technician is blocked. A staff member with a sign-in from the last 15 minutes, who is not a member of the company, clears the block on the technician's page ("Clear block ..."). Agent then takes the case, notes, resolves and closes. The Lead checks that the technician is eligible again.

### E. A notice that fails for good (`NOTIFICATION_FAILED`)

Only when P3 is closed: the steps are in the FIX-VS-010 plan. Otherwise not run.

### F. A campaign that stops (`CAMPAIGN_RUN_FAILED`)

It is leg 1 of the [campaign run](vs-011-staging-run.md), rows 7 to 9. Copy the case id into this record.

### G. The timeline

For the case of leg A: Agent opens the case and reads its timeline. The request, the matching failure, the assignment and the case's own steps are there, in order. The Lead writes down the worker's log lines for the case's queue (`QueueRouting`) and for the timeline (`TimelineProjection`).

## Closing (also when the session stops early)

1. The Homeowner cancels F, if it is not used for another run. The Technician removes the availability added in leg A.
2. Do the dispatch run's own closing.
3. Staff A proposes the end of Agent's `ops_agent` role and Staff B approves it, unless the next run needs it.
4. No case of this run is open: compare with B6.
5. Everyone signs out.

Nothing is deleted from the database. The cases, requests and credentials stay as synthetic records of the run; list them in the record.

## Evidence the lead records

- For each case: the event in the outbox, the case, each action's audit rows with the actor, the owning domain's audit row under the **same correlation id**, and the API log line.
- That each event made exactly one case.
- The browser and width used.

## What the session allows

| Open acceptance criterion | Evidence |
| --- | --- |
| Staging run passes through the Operations screens with real sign-in behind Cloudflare Access | legs A, A2, B and G complete, on the staff host |
| Completion record lists the sources proved, the sources handed on and the staff-script legs retired | the two tables below, filled in |

The requirement is set DONE only by the pull request that lands the completed record.

## Run record

**Empty: not run.** Roles, not names. No secret and no personal data.

| Step | Who (role) | Time (UTC) | Outcome | Case id | Correlation id |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

| Source | Proved on Staging | Proved in CI |
| --- | --- | --- |
| `MANUAL_DISPATCH_REQUIRED` | not run | yes |
| `CREDENTIAL_REJECTED` | not run | yes |
| `CREDENTIAL_EXPIRED` | not run | yes |
| `CAMPAIGN_RUN_FAILED` | not run | yes |
| `NOTIFICATION_FAILED` | not run | yes |
| `SAFETY_ESCALATED` | not run | yes |
| `PAYMENT_CAPTURE_FAILED`, `PAYOUT_FAILED` | handed on to FIX-OPSW-008 | no |
| `CLAIM_OPENED` | handed on to FIX-OPSW-009 | no |

| Staff-script leg | Replaced by the screen | Retired |
| --- | --- | --- |
| dispatch: escalate, assign, take over | Dispatch exceptions (`/ops/dispatch`), or a manual action on the case | not yet |
| credentials: verify, reject | Credential review (`/ops/credentials`) | not yet |

- Commit on Staging: not run
- Who held the two staff identities (one person or two), and the approval if one: not run
- Result: not run
