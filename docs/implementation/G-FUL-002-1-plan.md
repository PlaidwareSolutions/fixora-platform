# G-FUL-002-1 - Phase 1 plan: a whole request cannot be cancelled once the technician is on the way

**Work item:** a gap found by G-HO-009-1 (pull request #976, gap 5; OD-W4-10). Not a catalog requirement. Review tier **HIGH** (it ends an assignment and stops new charges).
**Branch:** `req/request-cancel-after-setting-out`, from `origin/main` at `4768fcf9f`.
**Recommended option taken under the part-owner's standing instruction, not a separate answer.** The owner's answer 5 of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`) says that cancelling is free until the technician is on the way. Nothing is decided for the time after that. The safe option is to refuse.

> **Read this first (2026-12-28).** The founder directed that staff help with a cancellation after dispatch and that no customer or job is left stranded. [The proposal for it](G-FUL-002-1-staff-cancellation-proposal.md) recommends to keep the rule below, and to merge it only once staff can end a visit under way. It also found a second dead end that this rule would close: a change was rejected, staff confirmed "stop", and the visit stays "arrived" (row 14 there).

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

No fee, no money movement, no screen, no migration, no event, no permission.

## What this changes for others (an owner should know)

- **The record of 2026-12-26 says that what follows once the technician is on the way "stays as it is today, without a fee".** "Today" the API cancelled the whole request at any time, which nobody had looked at when that line was written. This rule changes that one behaviour, takes no fee, and has to be confirmed by an owner.
- **Founder round 21 looked at this case.** For a homeowner who cancels during the visit, OD-SVC-003-02 listed "(C) The homeowner cannot cancel once the technician has arrived" and the owner chose "(A) Staff close the work order". That close stays built and works for every assignment that has ended. But this rule means that a homeowner can no longer cause the case. If the owner meant a homeowner to be free to cancel in the middle of the work, this rule must be taken back.
- **A visit under way whose technician was suspended has no exit at all now.** The takeover refuses it (OD-FUL-008-01) and no no-show command exists. Until today a homeowner's cancellation by API could end it. No screen offered that.
- The provisional close reason `HOMEOWNER_CANCELLED_MID_VISIT` stays for older rows.

## Tests

Refused on the way, arrived, and after the work, with nothing written; allowed with no visit, scheduled and confirmed; the race with setting out in both directions, exactly one winner; the same key again, before and after the visit starts; the owner's rule at the API with the real Commerce: no hold is blocked and the finished job is still paid. Tests that reached a stranded work order through a cancellation during the visit now set that state directly.

## Open (owner, with counsel)

Who may cancel from "on the way" on, and at what cost (OD-W4-10, OD-W6-06); how a visit under way ends when the technician or the homeowner does not come (OD-FUL-008-01).
