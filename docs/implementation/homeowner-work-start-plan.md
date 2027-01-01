# The homeowner's list of work orders says whether work was ever started - plan and implementation record

**Work item:** the later item of `docs/implementation/times-passed-while-waiting-plan.md` (D-7, D-9); not a catalog row, no `**Status:**` to set. Review tier **STANDARD**: one optional field on one read and the page that reads it. No command, state, event, permission, money rule or migration changes.
**Decision rule:** lead decision under the part-owner's standing instruction to take the recommended option. It is not an answer of the owner to this question. No founder, legal or commercial value is set.
**Authority:** specification `docs/04-domains/06-service-execution.md` sections 5 and 8 and its amendment for `work_start` (G-FUL-002-1 step 2); `docs/03-apps/client-experience-standard.md`.

## Problem

When the homeowner's times have passed, their page advises "cancel and send a new request" only if no work was ever started. It read that from the states alone. A work order that gave way to a second technician is CANCELLED, and so is started work that staff closed, so every cancelled one counted as "may have started". An ordinary second technician's homeowner lost that advice.

## What was checked first

| Question | Answer |
| --- | --- |
| Who writes `service.work_orders.work_start` | the database trigger of migration 0164, on every insert and update, from the state. No statement can write another value, and STARTED never goes back |
| A work order superseded by a second assignment | it can be superseded only before IN_PROGRESS: NOT_STARTED |
| Closed by staff, or cancelled after a rejected change | the value from before the close: NOT_STARTED from a state before the start, STARTED from any later one |
| A visit ended with REPLACE | the work order does not move then, so its value stays as it was |
| Work started in the instant in which the visit was ended | the start and its value are one write: once the state is there, STARTED is there |
| Rows from before the column | every state but CANCELLED tells. A cancelled one is STARTED when a task, part or scope change is recorded on it, else NOT_KNOWN. It never holds a guess |

`work-start.integration.test.ts` holds the trigger and the fill, and `work-order-cancelled.integration.test.ts` every way into CANCELLED.

## Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Which answers carry it | only the homeowner's list, `listWorkOrdersForServiceRequest`, with a response type of its own. The staff list, the technician's list and every command keep the shared one unchanged | the field on the shared type: it would go to every answer that names a work order, and one reader needs it |
| D-2 | Who may know it | everybody who may read that list: the household. They read the state of each work order there already, which says it until the work order is cancelled. The field adds no technician, time, reason or note | the requester alone: a member reads the same page and the same note |
| D-3 | Optional | the contract does not require it, so an answer without it is still valid | required: a page would refuse the answer of an older server |
| D-4 | The page | "no work was ever started" when every work order says NOT_STARTED and its state does not contradict it, or when none is listed. Anything else is no. For a work order without the field the state decides as before, so with an older server nothing changes | reading NOT_KNOWN as not started |

## Known limits

- A cancelled work order from before the column, without recorded work, stays NOT_KNOWN. Its homeowner gets the shorter note, or none while the request waits for a person, as before.
- Staff read the list without the field. Their page says that a cancelled work order does not tell whether work had started, and to ask the lead first.
- What the cancel form says about cost is not changed here.

## Release order

Any. An older page ignores the field; a newer page reads the states while the server does not send it.

## Tests

- Service Execution: `dto.test.ts`; `application.integration.test.ts` (the staff and technician lists do not carry the field); `work-order-cancelled.integration.test.ts` (every way into CANCELLED, through the homeowner's list).
- API: `service-routes.integration.test.ts` (the homeowner's answer and the staff's, over HTTP and held to the contract).
- Homeowner app: `read.test.ts`; browser: `ho-009-tracking.spec.ts`.
