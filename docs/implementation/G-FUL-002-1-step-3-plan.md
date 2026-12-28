# G-FUL-002-1 step 3 - staff end a visit after the work has started

Status: plan written before the code. Review tier: HIGH.
Source: the proposal in #980, section "Order of work", step 3; statements 3 and 4 of the founder direction of 2026-12-28.

**In plain words.** A technician is working in a home and has to stop: an emergency, an unsafe place, an illness, a suspension. Today nobody can end that visit. After this step staff can. The money hold is not touched, nothing is charged, and a case tells staff that a person has to look at the job and its payment.

**Example.** Ali has started to repair a pipe and is hurt. A staff member ends the visit and confirms that the work had started. The job goes back to the dispatch list, a case appears in the queue "Service recovery", and the hold on Maria's card stays as it is.

## Built on

Step 1 (#1034) and step 2 (the fact "work had started"). Both are needed: the command is step 1's, and after staff close the work order only step 2 still knows that work was done. The branch contains both. Merge order: step 1, step 2, step 3.

## Choices

| # | Topic | Taken | Not taken |
| --- | --- | --- | --- |
| D-1 | The command | `EndVisitUnderWay` with one more input, `work_started_seen`. Work that has started is refused (`WORK_STARTED`) until the person sends it as `true` | A second command: the same writes twice |
| D-2 | What can follow | `REPLACE` (another technician) and `CLOSE` (the job ends), as in the proposal | `NEW_VISIT`, which waits for a later step |
| D-3 | Who may do it | Exactly step 1: the takeover's permission, a recent sign-in, no tie to the job. Nothing is easier because work has started | A new permission |
| D-4 | Completed work | Refused (`WORK_COMPLETED`) when the command can see it; a completion in the same instant is D-9. Service Execution now says "completed" as its own word | Ending it like started work: the company would lose a job it finished |
| D-5 | The hold | **Kept. Not released, not charged.** Neither this command nor the case touches it. "Recommended option taken under the part-owner's standing instruction": the founders have not said whether such a hold is ever released automatically | Releasing it |
| D-6 | Who tells staff | Service Execution, with one new event, `WORK_STOPPED_UNFINISHED`: work had started and its assignment ended before the work was completed. Operations opens a `SERVICE_RECOVERY` case about the work order | An event of Fulfillment: it cannot know about a start that commits a moment later |
| D-7 | When Service Execution looks | When a visit of the request is cancelled **and** when work starts. It reads its own work order and, through the existing port, whether the assignment has ended | Only one of the two: see the race below |
| D-8 | Once | One event of each kind for each work order, held by a durable operation key, whichever event arrives first or twice | One for each event received |
| D-9 | Work completed in the instant of the ending | A second event, `WORK_COMPLETED_IN_ENDED_VISIT`, and its own signal: work is completed, but its assignment ended by a takeover or a cancellation. The case then shows "work completed in ended visit": the work is finished and nobody else is to be sent | The same event with a cause: its name would say the opposite |
| D-10 | The staff list after the start | The published values of `work` and `step` stay. New fields say the new facts: `step_after_start` (`END_VISIT_WORK_STARTED` or null) and `work_completed` | New values in the two lists: the contract gate refuses them, because an older client may not know them (as FIX-OPSW-008, P-1). An older client shows started work without a step, which is safe |

## The race between the technician's commands and ending a visit

Two domains write, so both writes can commit in the same instant. A shared lock was considered and **not** taken: it would work only while both domains share one database, and it would tie the technician's command to the staff command.

It is closed in another way:

1. The command reads the state of the work at the start and again as its last step (step 1). A start or a completion that is committed by then refuses the ending.
2. Whatever is left is **always found**. Service Execution looks after the ending was committed, and once more after a start was committed.
   - **A start** that slips through: the later of the two readers sees both facts and reports the job as unfinished.
   - **A completion** that slips through: it had seen a live assignment and commits after the ending. The reader that follows the ending sees completed work and an assignment that ended for another reason, and reports the work as finished.
   - **A completion still not committed when that reader looks:** the reader sees started work, so the case says "unfinished". The case is there in time, and staff read the state of the work order before they act (`docs/runbooks/staff-script.md`).

This is also the alert that the review of step 1 asked for. "Alert" means a case in the queue and in its count on the staff home. Nobody is paged, as for every other case (G-OPS-004-10).

**One way in is not seen.** Today the API still lets the requester cancel a whole request while the visit is under way. That ends the assignment, keeps the visit as it was and publishes no event. #980 refuses it. Until #980 is on `main`, the list of work orders with an ended assignment shows such a job. A case appears as well only when the cancellation comes before the worker has read the start of the work, so staff must not count on it.

**A confirmed "stop" also opens a case.** When staff close a job whose work had started and was then stopped after a rejected change, the same case appears: somebody has to look at the payment there too.

## What happens to the money hold

- It stays as it is in Fixora. On `main` nothing releases a hold at all.
- **It ends by itself at the bank, after about 7 days** (ADR-0021). Fixora does nothing then, and no rule for it is decided (G-COM-006-1).
- **It cannot be charged after the visit ended:** Commerce refuses a charge for a job that was taken back or cancelled, unless the work was completed. So the hold only keeps the choice open for a few days. The lasting protection is the record: the approved scope and price, the tasks, the parts, the times and the photos stay.
- **#910 and #912 must not be merged before they read `workStart`.** They may free a hold only when it is `NOT_STARTED`.
- **Before real payments** Fixora needs a way to pay for part of the work. It is not built, and its rule and wording are not decided.

## Order of the release

**The worker before the API, in each environment**, as in `docs/runbooks/claim-withdrawal.md`. The new API lets staff end a visit after the start. The case that tells somebody comes from the consumers in `fixora-worker`; an older worker has none of them, and an event it does not know is not sent to them later. So the new `fixora-worker` must be live before the new `fixora-api`. Do not roll the worker back past this step while the API has it.

## What this step does not do

No fee, charge, refund or part payment. No text for the homeowner. No button on the staff screen: staff use the script. It does not close the work order: staff do that with the existing command, and a replacement is not possible before.

## Tests

- Fulfillment (PostgreSQL, the real outbox): both next steps with and without the confirmation, completed work, each tie, each fact that cannot be read, a completion that commits meanwhile, the list.
- Service Execution (PostgreSQL): both readers, both orders, two deliveries at once, a repeated delivery without its marker, a Fulfillment that cannot answer, work that ended by its own completion, and work that never started. A real completion that saw a live assignment and commits after the ending is reported as finished.
- Operations: the signal, one case for each work order, the timeline.
- API with real work orders: the visit ends after the start in every state of the work, staff close the work order, "started" is still known, and a replacement can be assigned.
- Worker: from the outbox to the case.
