# RG-35 - Proposal: The Three Job Results

**Status:** PROPOSAL (2026-12-25). Nothing here is approved, added to the catalog, counted or built.
**Why:** a part-owner decided the three job results on 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`, item 3). No requirement builds them, and release gate `RG-35` stays open until one does.

In short: when a technician finishes a job, they choose one of three results (resolved; resolved, but needs a check-up; not resolved) and leave a note, and the homeowner sees both.

## 1. Where it belongs

**Proposed: a requirement of its own, `FIX-SVC-009`, Wave 7, just before FIX-VS-008.** The catalog would go from 271 rows to 272.

| Place | For | Against |
| --- | --- | --- |
| A requirement of its own (proposed) | The decision record says "Each item needs a requirement of its own, added to the catalog and a wave". FIX-SVC-008 was added the same way: a technician's record that FIX-VS-008 then proves | One more row |
| A part of FIX-VS-008 | It already waits for a result on Staging (its hand-off H-1), and the count stays at 271 | It is a proof. Its text says "No new routes" and "creates none" of policy, so its approved purpose would change, and the thing built and its proof would be one row |

No prompt file is needed: `docs/prompts` holds Waves 0 to 2 only.

## 2. What the decision says, and what it does not

| Decided 2026-12-24 | Source |
| --- | --- |
| Three results: resolved; resolved, but needs a check-up; not resolved | Decision item 3 |
| The technician chooses the result and leaves a note for the homeowner | Decision item 3 |
| Working codes `RESOLVED`, `RESOLVED_CHECK_UP_ADVISED`, `NOT_RESOLVED` | Consequences |
| Showing the note comes first. Booking the check-up is later work; a check-up is a new job, never an automatic charge | Consequences |

| Not decided | Until it is decided |
| --- | --- |
| Q-1. Must a technician state a result to finish a job? | No: finishing works as today, and a job without a result shows none |
| Q-2. May a result be corrected, by whom and until when? | It cannot be corrected through a route. The domain can already store a correction that replaces the first |
| Q-3. The words the homeowner and the technician see for each result, and any words about the check-up | The homeowner sees the note and no result name. The result stays unavailable to real technicians until the words are approved |
| Q-4. What "not resolved" means for the payment (with OD-W6-06) | Nothing: no payment, refund or payout reads a result |
| Q-5. Whether "not resolved" also reaches a person at Fixora | It does not. The homeowner's own "report a problem" reaches a person as today |
| Q-6. May staff record a result for the homeowner (OD-SVC-002-03)? | No route, as today |

Recommended: Q-1 no for the pilot, looked at again when Q-4 is answered; Q-2 staff only, at the technician's request, with a reason. Q-3 to Q-6 are the owner's, and nothing is proposed for them here.

## 3. The fact that shapes the build

A technician's access to a job ends when the job is completed (OD-W5-11), and a result can be written only once the job is completed (`CHILD_WRITE_STATES.serviceOutcome`). A separate screen after completion would therefore need a new right for a technician who has none any more.

**Proposed: the result and its note are part of finishing the job.** The technician chooses them on the completion screen, and `CompleteWork` stores the completion and the result together, or neither. No access rule changes.

## 4. The requirement, as it would be written

### FIX-SVC-009 - Service Execution: the technician states the result of a job

**Wave:** 7. **Priority:** P0. **Owner:** service-execution. **Client applications:** Technician, Homeowner.
**Dependencies:** FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-012, FIX-HO-014, FIX-HO-015, FIX-HOME-008.

**Business objective.** Every finished job can say whether the problem is solved, in the technician's own words to the homeowner.

**Actors.** The technician assigned to the job; the homeowner who made the request.

**Primary flow**

1. On the completion screen the technician chooses one of the three results and writes a note.
2. The screen shows both before they are sent. They are sent with the completion.
3. The homeowner sees the note on the completion page and in the service history, and the result once its words are approved (Q-3).

**Rules**

- The list is closed and holds the three codes. Any other code is refused and nothing is written.
- A result has a note, and a note has a result: one without the other is refused.
- The completion and the result are stored together or not at all. A completion that is refused stores no result.
- Only the job's own technician states it, under the same checks as finishing the job.
- The result decides nothing: no payment, claim, check-up booking, rating or technician score reads it.
- The note is personal data about a home. It is in no event, log, audit row or analytics report. The event carries the code only, as today.
- Only the homeowner who made the request reads it (OD-W7-09 placeholder C).

**Contracts.** `completeWork` accepts an optional result (code and note). No new route, permission, event, state or table. `SERVICE_OUTCOME_RECORDED` v1 is published as it is already defined.

**Acceptance criteria**

- [ ] A technician finishes a job with each of the three results and a note; the stored result equals what the screen showed.
- [ ] A code outside the list, a result without a note, or a note without a result is refused, and the job stays unfinished.
- [ ] A completion that is refused leaves no result, and one key sent twice leaves one result.
- [ ] The homeowner who made the request sees the note; another member of the household and another homeowner do not.
- [ ] The home's service history and the evaluation record receive the code once, also when the event is delivered twice, and never the note.
- [ ] Payments, refunds and payouts behave the same with each result and with none.
- [ ] `RG-35` is updated by hand: its check watches a line that stays in the code.

**Out of scope.** Booking the check-up; what "not resolved" does to a payment; a staff route for results or closing; reminders; scoring.

**Open decisions.** Q-1 to Q-6 above, OD-SVC-002-03, OD-W6-06.

## 5. The amendment to the Service Execution specification (draft)

- **Section 7, `CompleteWork`.** May carry the result of the work: a code of the closed list and the technician's note. When it does, the same transaction appends the `ServiceOutcome` after the move to `COMPLETED`, recorded by the technician.
- **Section 7, `RecordServiceOutcome`.** Unchanged and still reachable from no route (OD-SVC-002-03). Both ways use one list.
- **Independence (sections 6, 15 and 18).** The rule stands that the technician may not record the *homeowner's* outcome. The technician's own result is a different statement: it is made as the technician, for no one else, and the record names them.
- **Section 9, published events.** `SERVICE_OUTCOME_RECORDED` v1 is also appended by `CompleteWork`, after `WORK_COMPLETED` in the same transaction. Its payload is unchanged and carries no note.
- **Section 15, audit.** The completion's audit row also names the result's id, its code and the list's version, never the note.
- **Unchanged.** States, arrows, tables, permissions, retention classes and the completion conditions of OD-W5-08.

## 6. Build plan

| Part | What | Risk tier |
| --- | --- | --- |
| 1 | The list of three codes; `CompleteWork` stores the result; API contract; the amendment above; tests against a real database, with both consumers of the event | HIGH: it changes the transaction that finishes a job |
| 2 | Technician app: the choice and the note on the completion screen; as finishing the job, it is never kept or sent later while offline (OD-W5-12 A); Homeowner app: the note, and the result once its words are approved | STANDARD |
| 3 | FIX-VS-008 uses the real way instead of its in-process command (its hand-off H-1); the `RG-35` entry | STANDARD |

To check when Part 1 is planned: that `WORK_COMPLETED` before `SERVICE_OUTCOME_RECORDED` is safe for consumers that receive them the other way round.

No migration is expected: `service.service_outcomes` already holds a code, a text and who recorded it.
