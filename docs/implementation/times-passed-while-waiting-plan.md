# The homeowner's times have passed while a request waits for a person - plan and implementation record

**Work item:** the first follow-up of `docs/implementation/assigned-times-passed-plan.md`; not a catalog row, no `**Status:**` to set. Review tier **STANDARD**: two reads and their screens. No command, state, event, permission, money rule or migration changes.
**Decision rule:** lead decision under the part-owner's standing instruction to take the recommended option. It is not an answer of the owner to this question. No founder, legal or commercial value is set.
**Authority:** founder direction 2026-12-28, statement 4; specification `docs/04-domains/05-marketplace-fulfillment.md` section 8; `docs/03-apps/client-experience-standard.md`.

## Problem

Staff and the homeowner are told that the times are over while a technician has the job. Once staff take it over, it waits in MANUAL_DISPATCH with the reason of the takeover, and the fact is gone: after a reload, for a colleague, and after a takeover through a case. Assigning somebody then leads straight back. A request that came to a person for another reason, and whose times ran out there, never said it at all.

## What NO_WINDOWS covers

It is the recorded reason when the automation hands a request to a person because no arrival window fits any more, or because there is no time at all. It stays as it is. It cannot say this fact:

- it is written once, at the hand-over, so it is not there for a takeover, nor for times that ran out while the request waited;
- it is given before the last time ends, when a visit no longer fits. "No technician can set a visit" is said only once every time has ended.

## Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The rule | the one that is there, in the same query: the last of the homeowner's times ended at or before now, by the server's clock. For a request in MANUAL_DISPATCH nothing else is asked, because no technician and no visit is on it | a second rule beside it |
| D-2 | How staff read it | the same optional field as the homeowner's, `times_passed: true`, beside the recorded reason, in every state where the rule holds. One name for one fact; ASSIGNED_TIMES_PASSED stays the reason why a job with a technician is listed | a new reason in place of STAFF_TAKEOVER or NO_ELIGIBLE_CANDIDATE: why the request came to a person would be lost |
| D-3 | The staff page | the notice stands by the assign form for as long as the field is sent, with the text of the message after a takeover. That message now only points to it, so it is not said twice. The list names the fact beside the reason | hiding or blocking the form: the server still accepts the command |
| D-4 | The homeowner's page | the note and the way on of the assigned job, for who may cancel and for who may not. "No technician is booked yet" gives way to it, because nobody can be booked any more | the same page as before, which reads as if waiting helps |
| D-5 | What cancelling costs | nothing is said in this state. The sentence of the assigned job speaks of "your technician", and the cancel form of a request without a technician has no sentence about cost | a new sentence about money |
| D-6 | The place in the staff list | unchanged. These requests wait for a person like every other in MANUAL_DISPATCH: the homeowner may ask to close, and nobody else has them. Giving way in a full list is for jobs that are listed for their times alone | the lowest place for them too: a request taken over by staff would be hidden again, which was the fault just corrected |
| D-7 | When the homeowner's page says it in this state | only when the read of the work orders, which the page makes anyway, says now that no work was ever started: none is listed, or every one listed is in a state before the start. While it loads, after a failed or refused read, and with one that is started, completed or cancelled, the earlier text stays. A cancelled one counts as "may have started", because its state no longer tells | the note for every request under the rule: a visit can be ended after the work began, or in the instant in which it was completed, and "cancel it and send a new one" is wrong then |
| D-8 | The question if Fixora should keep looking | Operations shows a sentence in place of the form while the times are over. The homeowner's page shows neither the question nor the thank-you while the note stands, also for a question asked earlier. Nobody is left without a way on: the homeowner can cancel with a question open, and staff who record the wish to close end the question with it. Wherever the note does not stand, the question does. The server still accepts both commands | keeping an old question answerable with other words: its one answer is "keep looking", which cannot help any more |
| D-9 | The same with a technician on the request (ASSIGNED, SCHEDULED) | the note stays, because the fact is true: the times have passed and no visit is booked. Unless the read of the work orders says now that no work was ever started, it leaves out the advice to start again and the sentence that cancelling is free, and names support instead. What started work costs is not decided, so the note may not promise it | no note at all, as in D-7: an ordinary second technician, whose predecessor's work order is cancelled, would lose all of it; or the two sentences kept beside a cancelled work order: staff also close started work that way |

## Known limits

- `AssignTechnician` still accepts such a request. Refusing would change a command: see the follow-up.
- Nobody is notified. Staff read it when they open the list or the request, the homeowner when they open the page.
- Where work had started or was completed before the request came back to a person, the server refuses the close although the homeowner asked, as before. The staff page and the runbook say so.
- The staff fact does not tell whether work was started; the staff page shows the work orders, to an account that may see them.
- Since `docs/implementation/homeowner-work-start-plan.md` a cancelled work order counts as "may have started" (D-7, D-9) only when the server does not say that its work was never started. That stays so for an old one of which it was not recorded. Its homeowner gets no note while the request waits for a person, and the shorter note with a second technician.
- The cancel form of a request with a technician still says that cancelling is free, as before this work, also when work on it was started for an earlier technician. It is a sentence about money and is left for its own decision. Settled since: `docs/implementation/G-FUL-002-1-cancel-after-ended-visit-plan.md`.
- Where the note gives way to D-7, a homeowner who answers an open question is still thanked with "We keep your request open and go on looking".
- The staff list holds 50 requests, oldest first. Old ones in MANUAL_DISPATCH whose homeowner never answers stay in it, and enough of them hide newer ones. No rule closes them: when a request may be closed because the homeowner cannot be reached is not decided.

## Follow-up, not built here

- `AssignTechnician` refuses when no time of the homeowner is left. It is a change of behaviour of a command and needs its own decision, together with `AskHomeowner`, which also still accepts such a request.
- Done: the homeowner's read of the work orders sends the stored start of the work, see `docs/implementation/homeowner-work-start-plan.md`.

## Tests

- `assigned-times-passed.integration.test.ts` (Fulfillment, PostgreSQL): a request in MANUAL_DISPATCH with one time still ahead, one millisecond before the end, at the end, several times, and no time at all; the reason kept beside the fact; a takeover, and a second assignment; the read behind the list holds jobs only, never a request that waits for a person.
- `fulfillment-visit-read.integration.test.ts` (API): the field for the requester and a member. The contract holds the optional field on the staff read.
- Operations: `dispatch-workbench.test.tsx`; browser: `dispatch.spec.ts` (after a takeover, after a reload, in the list). Homeowner app: `booking-views.test.tsx`, `read.test.ts`; browser: `ho-009-tracking.spec.ts` (work started, completed, cancelled, a read that fails, is refused or still loads; the question and the thank-you).
