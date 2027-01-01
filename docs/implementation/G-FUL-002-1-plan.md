# G-FUL-002-1 - Phase 1 plan: a whole request cannot be cancelled once the technician is on the way

**Work item:** a gap found by G-HO-009-1 (pull request #976, gap 5; OD-W4-10). Not a catalog requirement. Review tier **HIGH** (it ends an assignment and stops new charges).
**Branch:** `req/request-cancel-after-setting-out`, from `origin/main` at `4768fcf9f`.
**Recommended option, confirmed by the part-owner on 2026-12-28: once the technician is on the way, only staff can cancel.** It was first taken on 2026-12-26 under the part-owner's standing instruction. The owner's answer 5 of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`) says that cancelling is free until the technician is on the way. The cost of a cancellation after that is not decided.

> **Read this first (2026-12-28).** The founder directed that staff help with a cancellation after dispatch and that no customer or job is left stranded. Staff can do that now: `endVisitUnderWay` (steps 1 and 3 of [the proposal](G-FUL-002-1-staff-cancellation-proposal.md)) ends a visit on the way, arrived, or with the work started. Both dead ends that this rule would have made have that exit, each with a test (D-7).

## What was wrong

| # | Fact | Where |
| --- | --- | --- |
| F-1 | `CancelServiceRequest` reads no visit. It ends the live assignment (`REQUEST_CANCELLED`) and skips a visit that is on the way or has arrived, so the visit stays as it was on a closed request | `domains/marketplace-fulfillment/src/application/commands/request-commands.ts`, `transitions.ts` (`CANCELLABLE_REQUEST`) |
| F-2 | Effect in the middle of the work: the technician can no longer act on the job, and Commerce refuses a new hold and a new charge (G-COM-002-22), so work that was done could not be charged | `domains/commerce/src/application/commands/assignment-standing.ts` |
| F-3 | After the work the request stays `ASSIGNED` or `SCHEDULED` with its visit `ARRIVED` (FIX-SVC-004 H-5), so it could be cancelled then too. The payment was still possible | `payment-after-completion.integration.test.ts` |
| F-4 | The visit alone is already refused from "on the way" on: it has no cancel move (FIX-FUL-003 D-5) | `transitions.ts` |
| F-5 | One route cancels a request: the homeowner's `POST /service-requests/{requestId}/cancel`. No staff route does. The staff takeover already refuses a visit under way. No screen offers the cancellation | `apps/api/src/routes/fulfillment.ts` |

## The rule

| # | Decision | Why |
| --- | --- | --- |
| D-1 | A request with a visit `EN_ROUTE` or `ARRIVED` cannot be cancelled: `409 FULFILLMENT_PRECONDITION_NOT_MET` with `details.precondition` `VISIT_UNDER_WAY`, the code the staff takeover answers. Nothing is written | Same fact, same word. No new error code |
| D-2 | Every visit of the request counts, not only one of the live assignment | After the work the assignment has ended and the visit stays `ARRIVED`, so this one rule covers "after the work". A takeover cannot leave such a visit behind: it refuses too |
| D-3 | Every earlier state stays as it is: free, with the reason recorded | The owner's answer |
| D-4 | The request's own state is judged first, so a closed request answers as before | No change for a caller who cancels twice |
| D-5 | Setting out and cancelling at the same moment: both write the request row first under the version they read, so one wins and the other gets `VERSION_CONFLICT` (or, if it reads later, the refusal above). The visit's own version is a second guard | The existing claim; no new lock |
| D-6 | The same key sent again answers what was stored; a cancellation accepted earlier stays accepted | The platform's idempotency, unchanged |
| D-7 | The refusal says who can go on: `details.next_step` is `CONTACT_FIXORA`. Staff then use `endVisitUnderWay`. Two cases had no exit but the homeowner's cancellation: a technician suspended on the way or after arriving (`REPLACE`, after which the homeowner may cancel again), and a "stop" that staff confirmed after a rejected change (`CLOSE`). Both are on `listVisitsForStaff` | Never leave a customer or work order stranded (statement 4 of the direction) |
| D-8 | **The homeowner's page offers "Cancel this request"** while no technician is assigned, so also after staff ended a visit (step 1b). The server says so with the request (`allowed_actions.cancel.reason_codes`, an added field): only to the person who made it, and only when the command would accept it, because both ask one function (`homeownerCancellation`). With a technician assigned, the visit's own card stayed the only offer until D-9 **Later (2026-12-29):** where the visit can be cancelled too, see the note at D-9 (recommended option taken under the part-owner's standing instruction, 2026-12-29; layout only) | Nobody waits for a job they no longer want. The screen never offers what the server refuses |
| D-9 | **Also with a technician assigned and with a visit planned** (follow-up of the review). "Cancel this request" stands below the visit's card, which still cancels the visit only. Before the person confirms, the page says that the visit, the technician's assignment and the request all end, and that nothing is charged **Later (2026-12-29):** the page has one "Cancel" that asks "What do you want to cancel?", with "Only this visit" and "The whole request"; each choice opens its own form as before. Where only one of them is allowed the page goes straight to it; where neither is, it says what to do instead. Commands, rules, reasons, terms and the sentence about the charge are unchanged (recommended option taken under the part-owner's standing instruction, 2026-12-29; layout only) | The founder direction promises a free cancellation until "on the way", and the server already allowed it. Before this no screen offered it |
| D-10 | **A refusal stays on the page** with the way to Fixora and the focus, also when the request read again has moved on, until the person leaves it. When the choice goes away while the person is making it, the page says so | A request is refused because it moved on, so the page that reads it again must not take the answer away |
| D-11 | **The page agrees with itself.** Once the visit is under way or its work has started, the card at the top no longer says "scheduled" and points to the visit below. A refused cancellation of a request that changed says that only a person at Fixora can stop the visit, when it is under way. When somebody else cancels the request while the form is open, the page takes the focus to its heading | The state of the request stays SCHEDULED to its end, so its words alone mislead |

No fee, no money movement, no migration, no event, no permission.

## What this changes for others (an owner should know)

- **The record of 2026-12-26 says that what follows once the technician is on the way "stays as it is today, without a fee".** "Today" the API cancelled the whole request at any time, which nobody had looked at when that line was written. This rule changes that one behaviour and takes no fee. Confirmed on 2026-12-28.
- **Founder round 21 looked at this case.** For a homeowner who cancels during the visit, OD-SVC-003-02 listed "(C) The homeowner cannot cancel once the technician has arrived" and the owner chose "(A) Staff close the work order". That close stays built and works for every assignment that has ended. But this rule means that a homeowner can no longer cause the case. Confirmed on 2026-12-28: only staff cancel then.
- **A visit under way whose technician was suspended ends by staff**, not by the homeowner (D-7). There is still no no-show command.
- The provisional close reason `HOMEOWNER_CANCELLED_MID_VISIT` stays for older rows.

## Tests

Refused on the way, arrived, and after the work, with nothing written; allowed with no visit, scheduled and confirmed; the race with setting out in both directions, exactly one winner; the same key again, before and after the visit starts; the owner's rule at the API with the real Commerce: no hold is blocked and the finished job is still paid. Tests that reached a stranded work order through a cancellation during the visit now set that state directly.

## Open

- **Before the beta:** a working support contact (RG-20), because "contact Fixora" helps nobody without one; and the staff screens (step 9 of the proposal). Until then staff use `docs/runbooks/staff-script.md`.
- **A homeowner who cannot be reached:** before the work starts staff can end the visit, but only the homeowner can close the job. Staff may do it for them after recorded contact attempts (Q7a of the proposal, answered yes on 2026-12-28); built as its own pull request (`docs/implementation/G-FUL-002-1-close-before-work-plan.md`).
- **The homeowner's times are over** after a long wait: no command adds new times (step 6 of the proposal). The homeowner can cancel and send a new request.
- **The work order of a job cancelled before the technician sets out.** If the technician had accepted one already, it is on the staff list of work orders with an ended assignment, and staff close it there, as after every ended assignment.
- **The hold on the card.** Built for test money (#910 and #912): the whole hold is freed by itself when the job ended before any work was started. When work was started and not completed, staff decide (FIX-COM-005 box 4, #1075). It runs in an environment once `docs/runbooks/card-hold-release.md` was followed there. The screen of this step says nothing about the card.
- **Owner, with counsel:** what a cancellation costs from "on the way" on (OD-W4-10, OD-W6-06), and no-shows.
