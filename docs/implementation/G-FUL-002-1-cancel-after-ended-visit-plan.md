# Cancelling a request after its visit was ended (G-FUL-002-1) - plan and implementation record

**Work item:** G-FUL-002-1; not a catalog row, no `**Status:**` to set. Review tier **HIGH**.
**Decision rule:** the rule is decided already (`docs/execution/wave-4/founder-decisions-needed.md`, "Built 2026-12-26": refused "once the technician is on the way, during the work and after it"). How it is built is a lead decision under the part-owner's standing instruction to take the recommended option. No price, fee, legal or commercial value is set.
**Authority:** specification `docs/04-domains/05-marketplace-fulfillment.md` sections 7, 8 and 13 and the amendments for G-FUL-002-1; ADR-0011 S4; `docs/03-apps/client-experience-standard.md`.

## Problem

Area: cancelling a request after its visit was ended. The rule of G-FUL-002-1 now also covers it.

## Decisions

| # | Question | Decision | Rejected |
| --- | --- | --- | --- |
| D-1 | What refuses | work started, stopped after a rejected change, or completed, for any assignment the request ever had. The same check as the staff close, now in one place (`requireNoWork`) | one assignment only: the rule speaks of the request |
| D-2 | Where the fact comes from | the API route reads Service Execution and hands the reader over, as for the two staff commands | a port of Fulfillment to Service Execution: a circle, because that domain reads Fulfillment |
| D-3 | The answer | 409 FULFILLMENT_PRECONDITION_NOT_MET with WORK_STARTED or WORK_COMPLETED, and next_step CONTACT_FIXORA. All three exist already | one code for both halves of the rule: it would not say which |
| D-4 | It cannot be read, or an old work order does not tell | refused, FULFILLMENT_PORT_UNAVAILABLE (new on this route), and nothing is offered | read it as "not started": a guess about work that may be owed |
| D-5 | A start that commits meanwhile | the work is read a second time as the last step, as the staff close does. What is left is a start that commits in the instant after that read: both stand, and Service Execution announces it to staff (`WORK_STOPPED_UNFINISHED`) | a lock across two domains |
| D-6 | The read | the same check, made after the read's own transaction, and only for a person who could cancel otherwise | the page working it out: the server decides |
| D-7 | What the page says without a cancel button | "only a person at Fixora can stop it now" only beside a visit that the page has read as arrived, with the work going on. Everywhere else: work was started, so it cannot be cancelled here, and a person at Fixora can help. Waiting for a person: also that work began on an earlier visit. A planned visit that can be cancelled: that, and that the whole request cannot. Not known: no single cause, because a member who did not make the request reads it too. To tell a visit that goes on from one still to come, the page reads the visit while the work is in progress | one sentence for all |
| D-8 | "Your technician marked the work as started" | "A technician marked the work as started." The answer about the work names no technician, so the page cannot tell whose work it was | a new field on the answer for one sentence |

## What ends such a request now

Area: ending a request after started work. Before staff end the visit, `CLOSE` ends the whole job. It needs the visit's technician to have the job still and their work to have started; it does not ask for the homeowner's times. After `REPLACE` the request ends only through the next technician: they complete the work, or they start and staff then use `CLOSE`.

**When the homeowner's times have run out after `REPLACE`, nothing ends it.** No visit can be set any more, so no next technician can start. The homeowner's cancellation and the staff close before the work both refuse started work. So staff settle it before `REPLACE`; the runbook says how.

**Gap for the owners, area: ending a request after started work.** Who may end it once the visit was ended, with which words to the homeowner, and what is owed for the work that was done. It concerns a homeowner who does not want to go on, times that have run out, and work completed in the instant in which its visit was ended. A new ending is a decision of the owners and is not built here.

## Old work orders that do not tell

`NOT_KNOWN` exists only for a work order that was CANCELLED before migration 0164 (2026-12-28) without a task, a part or a scope change. No new one can appear: every later one keeps the fact. Two things cancelled a work order then: a takeover followed by a second technician, and the staff close after the assignment had ended. A homeowner is touched only if that request is still open. Support is the way on; staff can go on with a technician, but cannot close the request, for the same reason. The way to clear one is to look at its records and correct the fact, which needs its own reviewed step.

## Known limits

- While the earlier work order is still open and a second technician has a visit, the page shows "Work in progress" and leaves out the card of that visit. Staff are told to close the earlier work order before they assign anybody.
- The list "What happens next" still shows "Work started" for a request whose first technician started, while the earlier work order is open.
- When the server cannot read the work for a moment but the page can, the page says "You cannot cancel this here" until the next read.
- No message tells the homeowner about the ended visit; they read it on the page.

## Tests

- `end-visit.integration.test.ts` (API, PostgreSQL): the rule with real work orders moved by their own routes, in every state of the request, and a start that commits meanwhile.
- `end-visit.integration.test.ts` (Fulfillment, PostgreSQL): every word for the work at the first and at the second read, with nothing written; free cancelling without started work; the same operation sent again; who the work is read for; `CLOSE` with times that are over.
- `payment-after-completion.integration.test.ts` (API): the hold of started work stays for a person.
- Homeowner app: `read.test.ts`, `use-request-cancel.test.ts`, `cancel-request.test.tsx`; browser: `ho-009-tracking.spec.ts`, also that "never started" is not believed once the work cannot be read.
