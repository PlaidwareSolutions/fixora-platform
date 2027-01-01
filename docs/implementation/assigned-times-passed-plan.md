# A job with a technician whose times have passed - plan and implementation record

**Work item:** a gap after acceptance; not a catalog row, no `**Status:**` to set. Review tier **STANDARD**: two reads and their screens. No command, state, event, permission, money rule or migration changes.
**Decision rule:** lead decision under the part-owner's standing instruction to take the recommended option. It is not an answer of the owner to this question. No founder, legal or commercial value is set.
**Authority:** founder direction 2026-12-28, statement 4 ("Never leave a customer or work order stranded"); specification `docs/04-domains/05-marketplace-fulfillment.md` section 8; `docs/03-apps/client-experience-standard.md`.

## Problem

A technician took the job and every time the homeowner gave is over before a visit was set, or the visit was cancelled and the times ran out. No visit can be set any more, and nobody is told:

- Before a technician is assigned, such a request goes to a person (`NO_WINDOWS`). After that no job and no event looks at the times.
- Staff do not see it. The plan of FIX-FUL-002 (section 4) put every assigned request without a visit on the exceptions list; its Part B left that out, because no visit is the normal state right after acceptance, and handed it on. "All times have passed" is the test that was missing.
- The homeowner reads that a visit time will appear, which cannot happen.

## Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The rule | the request is ASSIGNED or SCHEDULED, its assignment is live, that assignment has no open visit, and the last of the homeowner's times ended at or before now. One query in Fulfillment, by the server's clock, asked by all three reads | a rule in each app, or by the clock of a device |
| D-2 | When a visit no longer fits but the time has not ended | not listed until the time ends. This reads no scheduling policy; the delay is at most the length of one visit window | the scheduling policy inside a list read |
| D-3 | How staff learn it | a further source of `ListOpenDispatchExceptions`, with the reason `ASSIGNED_TIMES_PASSED`; `GetDispatchRequest` gives the same one. Worked out when read: a visit, a takeover or a cancellation ends it by itself | a timed sweep with a new event and a system actor, for the same result |
| D-4 | A technician who may not do the job any more as well | that reason is shown: a takeover answers both | two reasons for one row |
| D-5 | How the homeowner learns it | one optional field of their own read, `times_passed: true`, for everyone who may read the request. The page says what to do: who may cancel is told to cancel and send a new request, the others who can | new times on the same request (OD-FUL-007-01, option A). That is the better end, as its own requirement: it needs a command, kept versions of the times and a notice. This rule then stays as the safety net |
| D-6 | What cancelling costs | the sentence the page already shows in the cancel form of the same request, word for word (`CANCEL_FREE`) | a new sentence about money |
| D-7 | The technician's page | says that staff can see the job. It ships with the staff list or after it, never before | the text alone, which would not be true |

**Checked first:** after the whole request is cancelled, the same diagnosis can be booked again with other times, and the earlier request need not be named. The one exception is a diagnosis its owner closed.

## Known limits

- The staff list shows 50 rows, oldest first. Jobs of this kind take places in it until somebody acts.
- Nobody is notified: staff see it when they open the list, the homeowner when they open the page. How soon staff must act is not decided (FD-15).
- Staff cannot close such a request unless the homeowner asked. After a takeover it waits in manual dispatch, where it could be assigned again although no visit can be set. The runbook says not to.
- The technician's page compares the times with the clock of the device, so its text can appear early or late by the error of that clock.

## Tests

- `assigned-times-passed.integration.test.ts` (Fulfillment, PostgreSQL): one millisecond before the end and at the end; several times; a visit that stands, is over, or was cancelled; takeover; cancellation; a technician who may not do the job.
- `fulfillment-visit-read.integration.test.ts` (API): the field for the requester and a member, and its absence. `fulfillment-booking-offer.integration.test.ts`: cancelled, then booked again.
- Homeowner app: `booking-views.test.tsx`, `request-view.test.ts`, `request-steps.test.ts`; browser: `ho-009-tracking.spec.ts`. Operations: `dispatch-workbench.test.tsx`.
