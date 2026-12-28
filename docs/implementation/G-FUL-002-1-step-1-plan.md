# G-FUL-002-1 step 1 - staff end a visit that nobody else can end

**In plain words.** A technician is on the way or at the door and cannot go on, for example because they were suspended. Today nobody can end that visit, and the homeowner waits. This step gives staff one command for it and one list that shows such jobs. Nobody pays anything because of it.

Step 1 of the proposal in #980. Review tier: HIGH. The behaviour is written in the amendment "G-FUL-002-1 step 1" of `docs/04-domains/05-marketplace-fulfillment.md`; this file holds the choices and the limits.

## Choices

| # | Topic | Taken | Not taken |
| --- | --- | --- | --- |
| D-1 | Authority | An engineering reading of statement 4 of the founder direction of 2026-12-28, "recommended option taken under the part-owner's standing instruction"; noted at OD-FUL-008-01 | Waiting for OD-W4-10, which stays open for no-shows and costs |
| D-2 | A new command | `EndVisitUnderWay`, so that the takeover behaves exactly as before; both share the same writes | A wider takeover: its existing callers would meet new checks and new effects |
| D-3 | Has the work started? | Service Execution says so in four words; the API route reads it and hands it over (ADR-0011 S4) | A port from Fulfillment to Service Execution, which would close a cycle |
| D-4 | A cancelled work order | "Not known", unless staff confirmed the "stop" of a rejected change | "Not started": the row no longer shows whether work had begun (step 2 of the proposal) |
| D-5 | Independence | OD-SVC-003-04, and any member of the technician's company | The household only |
| D-6 | A check that cannot be made | Refused and retryable. Only `REPLACE` for `SAFETY_CONCERN` goes on, and the missing check is recorded and listed | Always refused (a person in danger would wait for a database); never refused |
| D-7 | Where the missing check is kept | A row in `dispatch_attempts`, beside the decision and the audit row: append only, no migration | A new table |
| D-8 | The staff list | Its own read, asking Supply and Service Execution each time (OD-FUL-008-03, the visibility of option B) | More rows in `ListOpenDispatchExceptions`, whose reader would then wait for two more domains |
| D-9 | Reasons | The takeover's list of round 34 item 4 | The eight new reasons of the proposal, which wait for the owners |

## Limits, on purpose

- **After the work started there is no path in this step.** That is step 3 (`G-FUL-002-1-step-3-plan.md`), which adds `step_after_start` beside the list's `NO_STEP_YET`.
- **The start of the work and the ending can commit in the same moment.** They are writes of two domains. The command reads the state of the work again as its last step, which leaves one instant. In that instant both stand; the work order is on the list of work orders whose assignment ended, and staff close it. `apps/api/src/end-visit.integration.test.ts` shows it.
- **A money hold that exists stays where it is.** This step does not free it. It cannot be charged after the visit ended, unless the work was completed. When another technician takes the job, a second hold can follow while the first still blocks money on the homeowner's card, until the first one lapses. The later steps that free holds (#910, #912) must not free one when the work had started or when nobody can tell; step 2 keeps that fact.
- **After `REPLACE` the homeowner's own times may be over.** Nobody can add new times to the request. The homeowner then cancels it and books again.
- **Before real payments** three things must exist: step 3 (an ending after the start), the rule about the hold, and an alert to staff when work starts on a visit that has ended.
- An unchecked ending stays on the list. Marking it as looked at is a later step.
- The rules about who may act on a job are looked at for the neighbouring commands in step 1b.
- The staff screen does not offer the command yet. Staff use the script (`docs/runbooks/staff-script.md`).
- The list looks at no more than 1,000 live jobs and shows 50. When there are more, it says `MORE_JOBS`.

## Order of merging

After #781, because both change the API contract file. #1024 changes the same specification, manifest and test of the port graph; whichever comes second keeps both texts.

## Tests

- `end-visit.integration.test.ts` in Fulfillment (PostgreSQL, the real outbox): every starting state, each tie, each fact that cannot be read, with and without the safety reason and for both next steps, the fact's name in the log, both write orders against setting out, arriving, a second staff member and the homeowner's cancellation, a repeated call, and the list.
- `end-visit.integration.test.ts` in the API: real work orders, moved by their own routes: before and after the start of the work, a start committed before and right after the ending, a confirmed stop, a suspended and a deactivated technician.
- `visit-work.integration.test.ts` (Service Execution) and `facade.integration.test.ts` (Supply): the two reads.
- The route matrix: both routes against all 13 kinds of caller.
