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

## Known limits

- `AssignTechnician` still accepts such a request. Refusing would change a command: see the follow-up.
- Nobody is notified. Staff read it when they open the list or the request, the homeowner when they open the page.
- Staff can still ask the homeowner in the app if Fixora should keep looking. The page then shows that question beside the note.
- Where work had started before the request came back to a person, the server refuses the close although the homeowner asked, as before.

## Follow-up, not built here

- `AssignTechnician` refuses when no time of the homeowner is left. It is a change of behaviour of a command and needs its own decision, with the question to the homeowner above.

## Tests

- `assigned-times-passed.integration.test.ts` (Fulfillment, PostgreSQL): a request in MANUAL_DISPATCH with one time still ahead, one millisecond before the end, at the end, several times, and no time at all; the reason kept beside the fact; a takeover, and a second assignment.
- `fulfillment-visit-read.integration.test.ts` (API): the field for the requester and a member. The contract holds the optional field on the staff read.
- Operations: `dispatch-workbench.test.tsx`; browser: `dispatch.spec.ts` (after a takeover, after a reload, in the list). Homeowner app: `booking-views.test.tsx`; browser: `ho-009-tracking.spec.ts`.
