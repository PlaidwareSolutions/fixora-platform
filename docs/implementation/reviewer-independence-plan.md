# A reviewer is independent of the case - plan and implementation record

**Work item:** an engineering rule of independence for the human review of a diagnosis (specification amendment A-57); not a catalog row, no `**Status:**` to set. Review tier **HIGH** (authorization, audit).
**Decision rule:** the recommended option, taken under the part-owner's standing instruction. No founder, legal or commercial value is set. OD-SVC-005-01 is not answered by this and stays open; so does OD-OPSW-005-03 (b) (a review whose named reviewer is gone).
**Authority:** OD-SVC-003-04 (what "independent of the job" excludes); specification `docs/04-domains/03-diagnosis-ai.md`; ADR-0011 S2, S3, S6, P1, P2.

## 1. Understanding

A review names the person who started it. Two commands accept only that person (`CloseWithSafetyGuidance`, `ConcludeHeldCaseWithResult`), and no operation named another one. A rule that only refused a reviewer who is not independent would leave such a case without an end. So the rule comes with a way on.

## 2. State machine: rows added

| From | Operation | To | Guard |
| --- | --- | --- | --- |
| `REVIEWING` | `takeOverHumanReview` | `REVIEWING` | the review is `IN_PROGRESS` and names the person replaced; the command has read that this person is not independent of the case and that the acting one is; exclusive on both versions |

Review table: `IN_PROGRESS -> IN_PROGRESS` by `takeOverHumanReview`. The case and the review get a new version, no other field changes, and no event is published.

## 3. Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Who is refused | the person who asked for the case, and a person who may access its home as an owner or member of the household | only the person who asked |
| D-2 | Where | every command that starts or decides a review: `StartHumanReview`, `CompleteHumanReview`, `RequestMoreEvidence`, `CloseWithSafetyGuidance`, `ConcludeHeldCaseWithResult` | the start alone: a person can join a household later, and reviews from before exist |
| D-3 | The fact | Customer & Identity's `getPropertyAccess`, through a new port `PropertyAccess` on the decision pool; the read Service Execution makes for the same rule | a new query, a copy of memberships |
| D-4 | The answers | the codes every authenticated operation publishes: `AUTH_FORBIDDEN` for a person who is not independent, the retryable `AUTH_AUTHORIZER_UNAVAILABLE` when it cannot be read | `DIAGNOSIS_ACTOR_NOT_PERMITTED` (the start and the completion do not publish it, and the screen explains it as "another person started this review") |
| D-5 | The way on | the existing start operation, on a review under way, only when the named reviewer is not independent; the existing permission, version and claim | a new route; a general hand-over (OD-OPSW-005-03 (b)) |
| D-6 | Audit | `diagnostic-review.take-over`, the acting person, reason `REVIEWER_NOT_INDEPENDENT`, the person before and after; the row of the first start stays | overwriting the start |
| D-7 | Unreadable | nobody starts, decides or takes over; nothing is written and the case stays as it is, so the same call works later. **One exemption, the safety close** by the named reviewer: it goes on and its audit row holds the reason `INDEPENDENCE_NOT_CHECKED` | refusing the safety close too (a danger to people would wait for a side check); any other decision without the check |
| D-8 | The screen | a take-over panel beside the statement that another reviewer started it. The screen cannot know whether it applies: it says that a reviewer normally does nothing there, and a refusal reads calmly. A safety close refused for the reviewer says that the case is still open and to contact another reviewer now | a new field in the queue read (section 5) |

## 4. Tests

- `reviewer-independence.integration.test.ts` (PostgreSQL, the real commands), the machine tests, and `apps/api/src/diagnosis-independence.integration.test.ts` (HTTP, the real households).
- `apps/operations`: the offer, the workbench and the browser specs of the review screen.

## 5. What the safety close does, checked in the code

The case becomes `CLOSED` and the review `COMPLETED` with the outcome `SAFETY_ESCALATION`, a recorded stop. No recommendation is written, so the result read and the technician's brief answer "not ready" and the booking read gives no trade. The household reads the step `STOPPED` with the fixed stop notice, never the guidance reference. The close is final, and the retention period of the case's raw media starts, as with every close.

## 6. Follow-ups, not built

- A field in the review queue that says whether the named reviewer is independent (a contract change), so that the take-over panel shows only where it applies.
- `completeHumanReview` does not check the named reviewer (OD-OPSW-005-03 (b)).
- The rule reads current access to the home, the same reading as OD-SVC-003-04, and has its limits. Reading household membership as well is a follow-up for this domain, Service Execution and Fulfillment together.
- A reviewer who is not independent can still read the evidence of a case and route a held case to review; neither decides anything.
