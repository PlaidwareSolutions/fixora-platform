# G-FUL-007-1 - "on the way" on the day of the visit

**In plain words.** A technician could press "I'm on my way" for a visit a week ahead. From that moment the homeowner can no longer move or cancel anything, and only staff can help. Now the server accepts the tap from the start of the visit's own day, and refuses it before.

Found by walking the applications on real data. Review tier: HIGH (server rule). The behaviour is written in the amendment "G-FUL-007-1" of `docs/04-domains/05-marketplace-fulfillment.md`; this file holds the choices and the limits.

## Choices

| # | Topic | Taken | Not taken |
| --- | --- | --- | --- |
| D-1 | From when | The visit's calendar day in the zone of its area | A number of hours before the window: a business value nobody has decided |
| D-2 | The zone cannot be read | Refuse only 25 hours ahead or more, which is an earlier day in every zone | Refuse always: a failed read would stop a technician who is really driving |
| D-3 | The answer | The existing code `FULFILLMENT_PRECONDITION_NOT_MET` with the new precondition `VISIT_DAY_NOT_REACHED` | A new error code |
| D-4 | An undo | None is added; staff already have `endVisitUnderWay` with `REPLACE` | A new command for a rare mistake |
| D-5 | The list read | Stays without an outside read, so the word can be listed on the evening before | One zone read more for every list; the screen of the visit itself is exact |

## Consequence for the Staging run

With the decided values the earliest visit is one day after the booking. The run sheet (`docs/runbooks/dispatch-staging-run.md`) therefore takes two days: phase 8 is done on the day of the visit. The same holds for the service execution run, which starts from it.

## Next step, separate

The technician page shows the server's refusal with its general words for a visit that changed. Its own words come with the technician screens.

## Tests

- State machine: the evening before, local midnight, the 23 and the 25 hour day, one UTC date with two local days and the reverse, no zone, a start that has passed.
- `part-b.integration.test.ts` (PostgreSQL): refused with the request untouched, not listed by the visit's own read, accepted from the first second of the day; the same without a zone and with a zone source that is down.
- `vs-004-book-match-dispatch.integration.test.ts`: refused through the real route, and not listed by the technician's own read.
- The journeys that go on to the work let the day of their visit come by moving the booked times back (`apps/api/src/test-support/visit-day.ts`), never by switching the rule off.
