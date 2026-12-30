# G-FUL-002-1 - Proposal: staff help to stop a job after the technician has set out

**Status: proposal, built in part.** Steps 1, 2 and 3 (staff end a visit under way) are built, and step 4 is pull request #980 itself. The rest is not built. Sections 1 and 2 describe the time before those steps. It follows the founder direction of 2026-12-28: staff-assisted cancellation after dispatch, protected pay once work starts, a way out of every case, nobody stranded. It extends [the plan of pull request #980](G-FUL-002-1-plan.md).
**Review tier when built:** HIGH for almost every part.
**Not decided here:** any amount, any fee, any refund rule, any customer-facing legal wording. Items marked *(proposal)* are engineering's and need a yes.

## 1. In plain words

- **Before the technician sets out**, nothing changes: the homeowner cancels for free.
- **After that**, the homeowner contacts Fixora and a staff member stops the visit. Staff choose what happens next: close the job, send somebody else, or plan a new visit.
- **Today staff cannot do this.** Once a technician is on the way, no Fixora screen or staff command can stop the visit. A technician who is suspended or deactivated on the way leaves the homeowner stuck, and neither can be lifted. For a deactivated technician nobody at Fixora is even told.
- **Once work has started**, staff can still stop the job, but Fixora must not by itself free the card hold or charge the card. A person looks at the money, but cannot charge anything yet: that part is not built (5.3). **It must exist before the first real payment.**
- **No fee is charged** until amounts and wording are approved.

**Example.** Ali is on his way to Maria's home and is suspended. Today Maria waits and nobody can help. With this proposal a staff member ends Ali's visit with the reason "technician suspended", Maria gives new times, and staff assign Sam. Ali's visit stays in the history as it was.

## 2. What happens today

Checked in the code, on this branch with `main` at `efc856d6b` merged in. "Main" is the code without #980; "with #980" is this branch. The numbers in brackets point to the evidence in section 2.2.

### 2.1 Every state

**The card hold is the same in every row: nothing frees it today** [1]. A hold can exist from the moment the technician has confirmed scope and price and the homeowner has asked for it. It stays until staff charge it or the bank lets it lapse. Charging is refused once the job was taken back or its work order was cancelled [2].

| # | State | Who can cancel or replace, and how | What happens to visit, assignment, work order | A way out? |
| --- | --- | --- | --- | --- |
| 1 | Looking for a technician, offered, or waiting for staff | Homeowner: `CancelServiceRequest`. Staff: matching, offer, escalate, `AssignTechnician` | Offers are withdrawn. No visit, assignment or work order of this round | **Partly.** Staff cannot close it, also when no technician exists or the homeowner cannot be reached [3] |
| 2 | Assigned, no visit planned | Homeowner: `CancelServiceRequest`. Staff: `TakeOverServiceRequest`. Technician: nothing hands the job back | Assignment ends. The work order stays open until staff close it or a replacement supersedes it | Yes |
| 3 | Visit planned or confirmed | As 2. Homeowner or technician can also cancel or move only the visit | As 2, and the visit becomes `CANCELLED` | Yes |
| 4 | Assigned, the last visit was cancelled | As 2. The same technician may plan again | Request stays `SCHEDULED`, assignment stays live | Yes, but **no list shows it** [4] |
| 5 | Visit confirmed, its time is over, nobody came | As 3 | Nothing changes by itself. "No-show" exists as a state but no command sets it [5] | Yes, but **nobody is told** |
| 5a | Any of 2 to 5, technician **deactivated** | As 2. The company's own administrator can deactivate a technician, and no event says so [15] | As 2 | Yes, but **nobody is told**: the job is on no list |
| 6 | **On the way**, technician active | Technician: only "arrived". Staff: nobody. Homeowner on main: by API only, no screen; with #980: nobody | On main the homeowner's call closes the request and leaves the visit "on the way" for good | **None before arrival** [6] |
| 7 | **On the way**, technician suspended or deactivated | Nobody. On main only the homeowner's API call | The technician cannot press "arrived". Suspended: on the staff list, with nothing to press. Deactivated: on no list [15] | **STRANDED** [6] [7] |
| 8 | **Arrived, work not started**, technician active (also: homeowner not at home, or changed their mind) | Technician: only start the work. Staff: nobody | Nothing ends the visit | **STRANDED unless the work is done** [6] |
| 9 | **Arrived, work not started**, technician suspended or deactivated | Nobody | As 7 | **STRANDED** |
| 10 | **Work under way**, technician active | Technician: complete, or ask for a change. Homeowner: only answer a change | No general stop | **STRANDED if either side wants to stop** and no change was rejected |
| 11 | **Work under way**, technician suspended or deactivated | Nobody | Work order stays `IN_PROGRESS`; staff close refuses, the assignment is live [8] | **STRANDED** |
| 12 | Change waits for the homeowner's answer | Homeowner: approve or reject. No time limit (OD-W5-06) | If the technician is not active, the answer helps nobody | **STRANDED** if the technician is not active, or if the homeowner is the technician (OD-SVC-005-01) |
| 13 | Change rejected, technician no longer active before choosing a path | Nobody | Only the technician may record the path | **STRANDED** |
| 13a | **Change approved** (`CUSTOMER_APPROVED`), technician no longer active before going on | Nobody | Only the technician may go on with the work | **STRANDED** |
| 14 | **Change rejected, "stop" chosen and confirmed by staff.** The work had always started: a change exists only during work | Nobody. On main only the homeowner's API call | Work order `CANCELLED`, but the visit stays "arrived", the assignment stays live and the request stays `SCHEDULED` [9]. **It is on no list** | **STRANDED.** New finding: #980 also closes the only exit of this one |
| 15 | Assignment ended, work order still open | Staff: `CloseWorkOrderAfterAssignmentEnded`, or a replacement supersedes it before the work starts | Work order becomes `CANCELLED` | Yes. Nothing prompts anyone |
| 16 | **The homeowner's times are over**, after a takeover or without one (also rows 1, 2 and 4) | Homeowner: cancel and book again | Staff can assign somebody, but no visit can be planned: times are stored only at booking and no command adds new ones [10] | **STRANDED as a request** |
| 17 | Work completed | Homeowner on main: by API still "cancels" a finished job; with #980: refused | Assignment ended `WORK_COMPLETED`; visit stays "arrived", request stays `SCHEDULED`. The job can be charged | Nobody waits. The request has no "done" state |
| 18 | Older requests cancelled while a visit was under way | Staff close the work order (15) | The visit stays "on the way" or "arrived" on a closed request | The visit row never ends |

**Ten rows are stranded:** 7 to 13a (the visit cannot be ended), 14 (the work order ended, the visit did not) and 16 (no new times). One command opens 7 to 14, a second one opens 16. **Three more are unseen:** 4, 5 and 5a have a way out, but no list shows them. A deactivated technician and row 14 are on no list either.

### 2.2 Evidence

`F` is `domains/marketplace-fulfillment/src`, `S` is `domains/service-execution/src`, `C` is `domains/commerce/src`.

| Ref | Fact | Where |
| --- | --- | --- |
| 1 | The only payment states and moves; none frees a hold | `C/domain/state-machines/transitions.ts:58-70`. The release is in #910 and #912, not on `main` |
| 2 | A charge asks for an approved price; a job taken back, or a cancelled or closed work order, refuses it | `C/application/commands/runtime.ts:219-222`, `:293-305`; `assignment-standing.ts:34-49` |
| 3 | "Unfulfilled" is a state with no command; the one cancel route is the homeowner's and checks that they made the request | `F/domain/state-machines/transitions.ts:103`; `F/application/commands/request-commands.ts:450`; `apps/api/src/routes/fulfillment.ts:700-703` |
| 4 | The staff list holds requests to place and those whose technician was suspended or blocked | `F/application/queries/queries.ts:205-234` |
| 5 | The no-show move is in the table and in a pure function; no command calls it and it announces no event | `F/domain/state-machines/transitions.ts:128`; `appointment-operations.ts:312`; `F/application/commands/outbox-sink.ts:85` |
| 6 | From "on the way" and "arrived" there is no cancel move; the takeover refuses; so does the cancellation with #980 | `F/domain/state-machines/transitions.ts:122-129`; `takeover-commands.ts:142`; `request-commands.ts:467`; tests `takeover.integration.test.ts:367`, `:452` |
| 7 | A technician who is not active is refused at every step; a suspension has no way back | `F/application/commands/appointment-commands.ts:117-122`; `domains/marketplace-supply/src/domain/state-machines/transitions.ts:80-82` (OD-SUP-003-02) |
| 8 | Every work step needs an active technician and a live assignment; the staff close needs an ended one | `S/application/commands/context.ts:56-77`; `S/domain/state-machines/work-order-operations.ts:658` |
| 9 | Confirming "stop" moves the work order only. The event `WORK_ORDER_CANCELLED` is read by the Operations timeline, not by Fulfillment | `S/application/commands/staff-commands.ts:463-518`; the domain manifests |
| 10 | The homeowner's times are written once, at booking; every planned visit is checked against them; moving a visit needs one that is still planned | `request-commands.ts:261` (the only caller); `appointment-commands.ts:314`, `:334-341`, `:412-428` |
| 11 | A replacement supersedes the old work order only before the work started; later it is refused until staff close the old one | `S/application/commands/staff-commands.ts:142-187` |
| 12 | A charge must equal the latest hold and the latest approved price; a hold can only rise | `C/domain/state-machines/payment-operations.ts:364`, `:491-505` |
| 13 | Nobody but staff opens an incident, it changes nothing else, and it is refused while no reason list is approved | `domains/trust-risk/src/application/commands/open-incident.ts:45-69` |
| 14 | `dispatch.assign` is held by `platform_admin` and `ops_agent`; the staff close and incidents by `platform_admin` only | migrations `0048`, `0102`, `0077`, `0069` |
| 15 | A technician is deactivated by the company's administrator or by staff, and no event is published. Fulfillment marks an assigned job only for a suspension or a block | `domains/marketplace-supply/src/application/commands/technician-commands.ts:551-556`; `F/application/commands/consumers.ts:260-290`; recorded as OD-FUL-008-03 |
| 16 | One live payment for each work order, not for each request | `migrations/0071`, index `payments_live_work_order_key` |

## 3. The target

### 3.1 One staff command: `EndVisitUnderWay` *(proposal)*

Owned by Marketplace Fulfillment. It ends one visit that is on the way or has arrived, and says what happens next, in one transaction.

| Input | Meaning |
| --- | --- |
| request, visit, `expected_version` | What the person saw. If it changed, the answer is `VERSION_CONFLICT` |
| `next_step` | `CLOSE`: the job ends. `REPLACE`: another technician. `NEW_VISIT`: the same technician comes again |
| `reason_code` | From the closed list in 3.3 |
| `work_started_seen` | The person confirms that they know the work has started. Needed only then |

| Next step | Visit | Assignment | Request | Work order (Service Execution, separately) |
| --- | --- | --- | --- | --- |
| `CLOSE` | `CANCELLED`, or `NO_SHOW` | Ended, `REQUEST_CANCELLED` | `CANCELLED` | Staff close it with today's command |
| `REPLACE` | the same | Ended, `STAFF_TAKEOVER` | `MANUAL_DISPATCH` | Superseded by the replacement; if work had started, staff close it first |
| `NEW_VISIT` | the same | Stays | Stays `SCHEDULED` | Stays |

- **No new state, and at first no new end reason.** Fulfillment has a closed list (`REQUEST_CANCELLED`, `STAFF_TAKEOVER`, `WORK_COMPLETED`), also in a database check. The real reason (no-show, unsafe) goes into the decision and audit rows. The price: `REQUEST_CANCELLED` then means "the request was cancelled", by the homeowner or by staff, and its description must say so.
- **If an owner wants an own end reason for a no-show or a safety stop,** Commerce must learn it first. It reads an end reason that it does not know as "unknown", and then neither charges nor frees anything (`assignment-standing.ts:38-44`).
- The times "set out" and "arrived" stay on the visit.
- **It is not a general cancel of a work order.** OD-SVC-003-01 stands: a work order still ends only after its assignment ended.
- `CLOSE` also works in rows 1 to 5, when a homeowner calls and cannot do it alone. It is free there, as if they had pressed it. **This is a new power of staff, so an owner is asked (Q7a).**
- It refuses a completed job (`WORK_COMPLETED`), and it also accepts a visit left open on an older closed request (row 18).

### 3.2 Who may do it *(proposal)*

- Permission `dispatch.assign`, as for the takeover. No new permission.
- Two factors and a sign-in from the last 15 minutes, as for the takeover.
- **An independent person:** not the technician of the job or a technician of the same company, not the person who asked for the job, not a member of that household. The takeover does not check this today; it should get the same rule.
- If independence cannot be read, the command refuses and can be tried again. **One exemption:** a safety reason goes through and the record says `INDEPENDENCE_NOT_CHECKED`. Somebody known not to be independent is always refused. This is the rule of #1026.
- **Every use of an exemption goes on a list for a second, independent person.** That covers this one and "work state not known" (section 4, rule 2). They look at it afterwards; nobody waits for them.
- **What the check does not see yet:** somebody who works for the contractor company without being one of its technicians, for example its administrator. The check must read the company's members too.
- **No tie to the next company either.** Whoever ended the visit must be independent of the company that is assigned next. Otherwise another person assigns. Without this a person could move a job to their own company.
- **Two readings of the direction, both open to the owners.** It says "allow staff-assisted cancellation". *Engineering's reading, used here:* after dispatch only staff can cancel, at the homeowner's request. *The wider reading:* the homeowner may still cancel alone, and staff can help. Under the wider one #980 is taken back before the work starts, and the homeowner's cancellation must end the visit too (question Q7).
- An AI support agent never runs it. It collects the facts and hands over to a person.

### 3.3 Reasons *(proposal, provisional until an owner approves the list)*

`HOMEOWNER_ASKED_TO_STOP`, `HOMEOWNER_NOT_HOME`, `TECHNICIAN_SUSPENDED`, `TECHNICIAN_CANNOT_CONTINUE`, `TECHNICIAN_DID_NOT_COME`, `EMERGENCY_ON_SITE`, `SAFETY_CONCERN`, `RECORDED_IN_ERROR`.

Codes only, never free text. `HOMEOWNER_NOT_HOME` and `TECHNICIAN_DID_NOT_COME` set the visit to `NO_SHOW`, only after its time began; before that it becomes `CANCELLED` with the same reason. Both come with step 7 of section 7. **Step 1 uses none of these eight:** it takes only the takeover reasons that were adopted in founder round 34 (`ASSIGNED_TECHNICIAN_SUSPENDED`, `TECHNICIAN_UNAVAILABLE`, `TECHNICIAN_DECLINED_LATE`, `CUSTOMER_REQUEST`, `SCHEDULE_AT_RISK`, `SAFETY_CONCERN`). The new ones wait for Q4. A reason records what happened. It punishes nobody and charges nothing.

### 3.4 Each case

| Case | Staff do | What the homeowner sees | What the technician sees | Then |
| --- | --- | --- | --- | --- |
| Homeowner wants to stop, technician on the way or arrived, **no work yet** | `CLOSE` | "Contact Fixora to stop this visit", then: the visit was stopped, no fee | The visit was stopped; the address is gone | Staff close the work order. Hold: section 5 |
| Homeowner wants to stop **after work started** | First look at the job. The screen says, before `CLOSE`, that no charge is possible afterwards (5.3). `CLOSE` only with `work_started_seen` | The job was stopped; Fixora is looking at the payment; nothing was charged | The job was stopped; recorded work and parts stay | A case for a person about the money. No automatic step |
| Technician **suspended or deactivated**, on the way or on site | `REPLACE`, or `CLOSE` if the homeowner prefers | The technician cannot come or continue. Never why | The visit is no longer theirs (as today after a takeover) | New times, then assign |
| Technician **cancels or cannot continue** | `REPLACE`. Before setting out the technician cancels the visit alone, as today | As above | A message that it was recorded | As above. Row 4 must appear on the staff list |
| Technician **did not come** | `REPLACE` or `NEW_VISIT`. Never set out: today's takeover also works | The visit did not happen; no fee | Recorded as a no-show | A list for staff shows visits whose time is over (row 5) |
| **Homeowner not at home** | `NEW_VISIT` or `CLOSE`. One staff member hears both sides first | We could not meet you. Choose new times | Recorded | New times. No fee today |
| **Emergency or safety incident** | People first: nobody waits for Fixora. Then `CLOSE` or `REPLACE`, reason `EMERGENCY_ON_SITE` or `SAFETY_CONCERN`, and an incident | Neutral text; the wording waits for counsel | Neutral text | Ending the visit **must not depend on the incident**: today no incident can be recorded until a reason list is approved. Nor may it wait for a check that is down. **During work this path exists only after step 3** |
| **Change rejected, "stop" confirmed** (row 14) | `CLOSE` or `REPLACE` | The job was stopped | The job was stopped | Work order is over already |
| **Assignment ended, work order open** (row 15) | Staff close, as today | Nothing new | No access, as today | Put on the staff home, so that somebody looks |
| **Staff member made a mistake** | An ended visit is never reopened. After `REPLACE`: assign the same technician again. After `CLOSE`: the homeowner books again from the same result | The correction | The new assignment | The wrong entry stays; the new one names it. A freed hold does not come back: the homeowner is asked again |

### 3.5 New times: `ProvideNewTimes` *(proposal)*

Without it, `REPLACE` often leads straight to row 16: the visit was today, so the homeowner's times are over.

- The homeowner gives new times on the request while no visit is planned. Staff may enter them when the homeowner tells them.
- The booking rules for times apply. Older times stay in the history, marked as replaced.
- If the homeowner gives none, the request stays with staff on their list, and staff can close it.

## 4. Rules for the build

1. **Each domain writes only its own rows.** Fulfillment ends the visit, assignment and request. Service Execution closes its work order. Commerce decides about its hold. No step writes for another.
2. **Has the work started?** Fulfillment does not know and gets no new query to Service Execution. The API route reads it from Service Execution and hands it to the command, as the incident route does. If it cannot be read, the command refuses and can be tried again. **For a safety reason "not known" never holds a person in the home:** the visit ends, the record says `WORK_STATE_NOT_CHECKED`, the card hold is kept as if work had started, and the case goes on the list for a second person. A race cannot cost money: Commerce asks Service Execution itself.
3. **Events go through the outbox in the same transaction.** Used again: `APPOINTMENT_CANCELLED`, `MANUAL_DISPATCH_REQUIRED`. New, later: `APPOINTMENT_NO_SHOW` and `SERVICE_REQUEST_CANCELLED` (reserved in the specification, no producer today). No event carries the reason, a name or an address.
4. **Repeats.** The same key answers the same result and writes nothing.
5. **Races.** Every command here writes the request row first, under the version it read.

| At the same moment | Result |
| --- | --- |
| Technician sets out or arrives | One wins. If the technician wins, staff get `VERSION_CONFLICT`, look again and send again |
| Homeowner cancels before the technician sets out | One wins, as #980 proves |
| Technician starts the work | Both can succeed. The work order is then "under way" with an ended assignment: staff can close it, and Commerce sees that work started |
| Technician completes the work | Both can succeed. The completion stands and stays payable (`assignment-standing.ts:40-43`). The screen reads the work order again before a replacement is assigned: a completed work order blocks a new one, so staff use `CLOSE` |
| Staff press charge | Nothing here touches a payment. A charge already sent stands; #911 tells a person |

6. **History is kept.** Nothing is deleted or rewritten. Each use adds a decision row and an audit row: who, when, the reason, the next step, before and after, whether work had started, whether independence was checked.
7. **Privacy.** The homeowner never reads that a technician was suspended. The technician never reads the homeowner's reason. A technician whose assignment ended loses address and case at once, as today.
8. **No automatic consequence.** An incident, a suspension or a passed time never ends a visit by itself. It puts the job on a list.

## 5. Money: nothing is decided

### 5.1 Safe behaviour until amounts are approved

| Situation | Hold | Charge | Who decides |
| --- | --- | --- | --- |
| Stopped before the technician set out | Freed whole, with nothing charged, once #910 and #912 are live. Until then it lapses at the bank | None | Nobody has to |
| **Stopped after setting out, before work started** | *(proposal)* The same, as long as no fee is approved. The direction promises the release only before "on the way"; the answer of 2026-12-24 covers every job cancelled before the charge | None | Nobody has to. Once a fee is approved, this row must be decided again (Q6, Q8) |
| Stopped after work started, or nobody can tell (row 14 always) | **Kept. Never freed by itself** | **Never charged by itself, and today not by a person either:** Commerce refuses it | A person, with a case. Until step 12 they can at most keep the hold, or free it once step 5 exists |
| Completed first | Kept | Staff press charge, as today | A person |

**The limit.** A hold is not a guarantee. A bank lets it lapse, after about 7 days by ADR-0021, and after the stop Commerce refuses the charge (evidence 2). So the hold only keeps the choice open for a few days. The lasting protection is the record: approved scope and price, tasks, parts, times and photos stay.

**Real payments are blocked until step 12.** After a stop during work every charge is refused, so "a person decides" is empty: work that was done cannot be paid at all. With test money that is acceptable. With real money it is not, and staff must read it on the screen before they press `CLOSE`.

**Two holds on one card.** `REPLACE` leads to a new work order, and the limit is one live payment for each work order (evidence 16). So the replacement can place a second hold while the first is still there. The first must be freed, or a person must have looked at it, before the second is asked for. If work had started the first one is kept, and the homeowner must be told that both can show on the card. This belongs to step 5.

### 5.2 #910 and #912 must change before they merge

**This is the most important conflict.** #910 frees the hold when a job ended "before the work was completed" (`hold-release.ts`, `readJobEnd`, at `bfa98814c`), and #912 does that every five minutes without a person. A job stopped **in the middle of the work** would lose its hold automatically. That contradicts "once work starts, protect payment". The owner's answer of 2026-12-24 (free the whole hold, by itself) did not mention work already done.

**The trace is lost.** When staff close a work order that was under way, its state goes from `IN_PROGRESS` to `CANCELLED`. The payments part reads only the state, so it can no longer see that work had started. Nor does the event `WORK_ORDER_CANCELLED` say it. So Service Execution must keep that fact (step 2), and **both #910 and #912 wait for it**.

**Change:** free the hold by itself only if Service Execution says that the work never started. Started or not known: keep it and tell a person. Row 14 would lose its hold this way as soon as #912 is live, without anything from this proposal.

### 5.3 Paying for part of the work

Not possible today, in any order. A charge must equal the full approved price that is on hold (evidence 12), so neither half the price nor a new lower price after the hold can be charged. It waits for:

- **OD-COM-001-01**: may a charge be lower than the hold?
- **OD-COM-003-02**: an approved change at an equal or lower price.
- **OD-W6-06** and **OD-W6-12**: the rule and the customer's agreement (counsel).

**Proposed basis when decided:** only work under an approved scope, only recorded tasks and installed parts, never more than the approved price. A price has at most two lines, labor and materials, and the total. Tasks and installed parts are recorded (a text, the time, a quantity for parts), but **not how much of the labor was done, nor what a part costs**. Only a technician who may still act can record them. So a person must name the share and the homeowner must see it.

### 5.4 Where fees would attach

| | Dispatch fee | Diagnostic fee |
| --- | --- | --- |
| Policy name *(proposal)* | `commerce.dispatch-fee` | `commerce.diagnostic-fee` |
| Fact it would need | The technician had set out | The technician had arrived and recorded a finding; the work had not started |
| Reasons that could lead to it *(proposal)* | `HOMEOWNER_ASKED_TO_STOP`, `HOMEOWNER_NOT_HOME` | the same |
| Reasons that never lead to it *(proposal, Q5; not decided)* | Everything on the technician's or Fixora's side, emergency, safety, an error | the same |
| Amount | **(Placeholder). None is named** | **(Placeholder). None is named** |

- Versioned policies with amount, currency and a `placeholder` mark, set by trade and market. The pattern is `service.minimum-job-price`: a marked version is refused in Production.
- **No active version means no fee**, in every environment.
- **Even with an amount a fee could not be collected yet.** The card is held only after scope and price are confirmed, so there is often no hold when a technician is on the way. The customer has not agreed to a fee. And a charge must equal an approved price.
- Open as well: who receives the fee (the contractor is the seller, FD-11), and Fixora's share of it.

## 6. Pull request #980

**The rule stays, and it merges after steps 1 and 3 of section 7, which are built.** Recommended option, confirmed by the part-owner on 2026-12-28 (Q7).

| | |
| --- | --- |
| Why the rule is right | It closes a gap in how work that was done is paid. In engineering's reading staff help after dispatch, so the homeowner's own cancellation ends there |
| Why not alone | It removes the only exit of rows 7, 9, 11, 13, 13a and 14 while staff have none. The direction says: never leave a customer stranded |
| What waiting costs | Little. No real payment exists, and there are no real customers. **It must be merged before the beta. A working contact (RG-20) and the staff screens (step 9) are conditions of the beta too** |
| What stays | The refusal, its code, the race proof, all tests |
| What changes | The answer tells the homeowner to contact Fixora. The plan names row 14. Option C of round 21, which this nearly is, was not chosen then; the reading was confirmed on 2026-12-28 (Q7). **The support page has no working contact yet (RG-20).** "Contact Fixora" helps nobody until it has one |

## 7. Implementation plan

Small pull requests, in this order. Migration numbers are the next free ones when each branch joins `main`.

| Step | What | Tier | Files | Migration or contract | Waits for | Can start now? |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **The smallest safe part.** `EndVisitUnderWay` with `REPLACE`, only **before work started**, and `CLOSE` only for row 14. Takeover reasons of round 34 only. Both safety exemptions and their list. A staff list with row 14 and with every live assignment whose technician is not active, deactivated included | HIGH | Fulfillment: `transitions.ts`, `appointment-operations.ts`, a new command file, queries; API route and composition; `staff-script.md`; specification amendment | One new staff route and one staff read. No migration, no event | #1024 (the household check); #781 on `main` first (the API contract). OD-FUL-008-01: engineering's reading of statement 4 | **Yes** |
| 1b | `CLOSE` before work started, also for rows 1 to 5; the eight reasons; the independence rule for today's takeover and for the assignment after it | HIGH | As 1 | Fields in the same route | 1; **Q4** (reasons), Q7a (answered yes on 2026-12-28), **Q8** | The homeowner's own cancel button is in #980; the staff close is built in its own pull request (`docs/implementation/G-FUL-002-1-close-before-work-plan.md`) |
| 2 | Service Execution keeps when work started, also after the work order is cancelled, and answers it in `GetApprovedScopeVersion` | HIGH | Service Execution work order, facade; Commerce port type only | One column. Older rows: known from their state, else "not known" | nothing | **Yes** |
| 3 | **Urgent.** Step 1 also **after work started**, with `work_started_seen` and a case for a person. **Until it is built, an emergency during work has no path at all** | HIGH | As 1; a new Operations consumer that opens the case | Field in the same contract, **and an event** that the consumer reads: today nothing tells Operations | 1, 2; **Q2** | After 1, 2 and the answer |
| 4 | **#980** as it is, with the new answer text | HIGH | This branch | None | 1, 3 (built); Q7 confirmed | Ready |
| 5 | The hold is freed by itself only if the work never started (5.2); no second hold beside an old one (5.1) | HIGH | #910 and #912: `hold-release.ts`, `ended-jobs.ts`, both compositions, ADR-0023 | No more than #910 has | 2; **Q1**, **Q8** and **F-2** of #1028; best after #869 and #781 | After 2 and the answers |
| 6 | `ProvideNewTimes` | HIGH | Fulfillment windows, one homeowner and one staff route | Mark replaced times: one column | nothing | **Yes** |
| 7 | `NEW_VISIT` and no-shows; `StartWork` also checks that this visit has arrived | HIGH | Fulfillment, Service Execution | New event `APPOINTMENT_NO_SHOW` | 1b, 6; **Q4** | After 1b and 6 |
| 8 | More staff lists: visit time over, homeowner's times over (rows 1, 2, 4), no visit planned, ended assignment with an open work order | STANDARD | Fulfillment and Service Execution reads, staff home | Added fields | 1 | **Yes** |
| 9 | Operations screens for 1, 3, 6, 7. Today's screen says that no operation can help | STANDARD | `apps/operations` dispatch | None | 1, 3, 6 | After 1 |
| 10 | Homeowner and technician screens and notices | HIGH (a new event) | `apps/homeowner`, `apps/technician`, Engagement | `SERVICE_REQUEST_CANCELLED` | 1; wording from counsel, marked (Placeholder) until then | After 1 |
| 11 | Fee policies without amounts | HIGH | Commerce policies | Policy definitions | Owners: section 9 | No |
| 12 | Pay for part of the work. **Blocks real payments** | HIGH | Commerce | To be planned | OD-COM-001-01, OD-COM-003-02, OD-W6-06; 2, 5 | No |

**Between steps 3 and 5 no hold is at risk:** `main` has no release at all. **#912 must not go live before step 5 is in it.**

**Why #980 needs only 1 and 3:** after `REPLACE` the request waits for staff again, and there the homeowner can cancel for free alone.

**Other pull requests.** #869 and #781 were approved by the outside review and are on their way into `main`; this plan builds on `main` after them. They were still open when this was written. Until both are in, a step that touches Commerce or the API contract file waits with its merge, so that neither needs another commit. #911 tells a person about a charge on a job taken back; it fits and needs no change. #1026 is only the pattern for the safety exemption. The specification of Fulfillment is changed by #1024 and by step 1: whichever is second keeps both texts.

**Tests, for steps 1, 3, 6 and 7.** Every row of section 2.1 as a case, on a real database; nothing written on every refusal; both orders of each race in section 4; the same key twice; a stale version; each kind of person who is not independent, and facts that cannot be read, with and without a safety reason; the old visit unchanged except for its state; the event carries no reason; the whole way "suspended on the way, ended, new times, another technician, work done, charged". For step 5: started, not started and not known, in the news and in the regular check. Each guard is broken once by hand to see its test fail.

## 8. Conflicts with recorded decisions

| # | Direction of 2026-12-28 | Recorded | Proposed answer |
| --- | --- | --- | --- |
| 1 | Once work starts, protect payment | 2026-12-24 and ADR-0023 RH-1, RH-3: the whole hold is freed by itself when a job is cancelled before the charge | Narrow it to jobs whose work never started (5.2) |
| 2 | Staff-assisted cancellation after dispatch | OD-FUL-008-01 refuses the takeover of a visit under way; OD-W4-10 leaves the time after dispatch open | Answered by section 3: options A and B together, one command |
| 3 | The same | 2026-12-26, answer 5: after "on the way" it "stays as it is today" | The later direction replaces that sentence. No fee stays |
| 4 | The same | Founder round 21, OD-SVC-003-02: "the homeowner cannot cancel once the technician has arrived" was offered as option C and not chosen; #980 nearly does it | The chosen answer (staff close) stays and is used again. The homeowner asks staff |
| 5 | The same | OD-SVC-003-01: no general cancel of a work order | Kept (3.1) |
| 6 | Nobody stranded | OD-SVC-004-01 (Z-48 in the pilot checklist), recommended option B: the person who confirms "stop" then takes the job over or asks the homeowner to cancel | **Does not work:** the takeover refuses an arrived visit, and with #980 the cancellation does too. Step 1 gives the way |
| 6a | The same | G-SVC-003-05-1: a work order whose technician is suspended waits until a person ends the assignment by a takeover or the homeowner's cancellation | **Does not work once the technician has set out** (rows 7, 9, 11, 13, 13a). Steps 1 and 3 give the way |
| 7 | Release holds on a free cancellation | Decided 2026-12-24; not on `main` | #910 and #912, after step 5. No screen lets a homeowner cancel a whole job either |
| 8 | Dispatch and diagnostic fees | OD-W6-03: the card is held only after scope and price are confirmed. The record of 2026-12-26 speaks of a payment "on hold" before the technician sets out | A fee needs its own decision on when the card is held |
| 9 | Pay for authorized work | OD-COM-001-01: only the exact approved price can be charged | Owner's answer needed (5.3) |
| 10 | Safety paths | OD-W5-14: an incident has no automatic consequence, and none can be recorded without an approved reason list | Ending the visit does not depend on it. The list is needed before beta |
| 11 | Suspension paths | OD-SUP-003-02: a suspension cannot be lifted | Unchanged; so an exit without the technician is required |

## 9. Questions for the owners and counsel

| # | Question | Recommended |
| --- | --- | --- |
| Q1 | If a job stops after work started, does the hold wait for a person instead of being freed by itself? | **Yes** |
| Q2 | May staff stop a job in the middle of the work when the homeowner asks? | **Yes**, one independent person with a reason |
| Q3 | May a homeowner be charged less than the approved price for work done in part? (counsel) | **Yes**, only for approved and recorded work, after the homeowner has seen the amount |
| Q4 | Are the eight reasons in 3.3 right? | **Yes, as a provisional list** |
| Q5 | May a fee ever follow from a technician's, Fixora's or a safety reason? | **No** |
| Q6 | When is the card held for a dispatch fee, and what does the customer agree to? (counsel) | **Decide together with the amounts.** Until then no fee |
| Q7 | After dispatch, may only staff cancel, or also the homeowner alone until the work starts? | **Only staff, at the homeowner's request.** Confirmed by the part-owner on 2026-12-28 |
| Q7a | May staff close a job **before** dispatch too, when the homeowner asks and cannot do it alone? Today they cannot; this is a new power | **Yes**, free, one independent person, recorded. Recommended option taken under the part-owner's standing instruction, 2026-12-28: after recorded contact attempts; how many, and how long to wait, is a configurable placeholder |
| Q8 | Stopped after setting out, before the work: is the whole hold freed while no fee is approved? | **Yes** |

## 10. What was checked, and how

- **Read in the code:** every state, move, refusal, route, permission and payment rule in section 2, and the release rule in #910 and #912 at the heads `bfa98814c` and `7580e36e4`.
- **Read in tests, not run again for this proposal:** the refusals on a real database. The unit tests of Fulfillment pass on the merged branch.
- **Known from documents only:** how long a bank keeps a hold (ADR-0021), what counsel was asked, and what #1024 and #1026 do beyond their descriptions.
