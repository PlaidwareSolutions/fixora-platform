# FIX-HO-022 - Homeowner: the price of a scope change on the change page

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 13 of 16 (row added 2026-12-02 by the owner's decision on gap G-P2a-2; see `docs/execution/wave-6/execution-sequence.md`). May start now: every dependency is DONE.
**Priority:** P0
**Owner:** platform (client)
**Participating domains:** Service Execution through the API
**Client applications:** Homeowner
**Dependencies:** FIX-HO-012, FIX-SVC-006, FIX-TECH-021
**Required reading:** Homeowner App Specification; Service Execution domain specification; API and Contract Specification; Client Experience Standard; ADR-0018 (money representation); `docs/implementation/FIX-HO-012-plan.md`; `docs/implementation/FIX-HO-013-plan.md` (D-17, the money module); `docs/implementation/FIX-SVC-006-plan.md` (section 6); `docs/implementation/FIX-VS-006-plan.md` section 10.4 (gap G-P2a-2); `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-2-change-price.md`

> Draft. The owner's standing rule of 2026-12-02 took the recommended option on gap G-P2a-2 (the homeowner approves a scope change without seeing what it costs): the change page shows the price. The row and its place in the sequence are approved by that decision and the merge of the pull request that adds this file. The plan is `docs/implementation/FIX-HO-022-plan.md`. No founder, legal or commercial value is invented here.

## Business Objective

Let the homeowner who is asked to approve a change to the scope of work see what the technician priced for the scope approved now and for the proposed scope, and the change between the two totals, before answering.

## User / Actor

The request's creator (the only reader the server sends a price to, OD-SVC-006-03 option C). Every other household reader sees the change without a price, as the server sends it.

## Preconditions

- Every dependency is DONE.
- A scope change is waiting for an answer on the request's current work order.

## Primary Flow

1. Open `/service/:requestId/scope-change` (FIX-HO-012).
2. Under each version's words the page shows that version's price as the server sent it: its lines and its total.
3. The page says once which way the change moves the total and by how much, and says it again in the confirm state of an approval.
4. The homeowner approves or declines as in FIX-HO-012; the answer carries no amount.

## Business Rules / Invariants

- Every amount shown is the server's (`base_price`, `proposed_price`, `price_change` of `CustomerApprovalStatusResponse.pending`). The client computes no amount; it only checks that what the server sent agrees with itself, and shows nothing of a body that does not.
- Who sees a price is the server's decision; the client holds no such rule.
- Money is read and formatted only by the homeowner app's money module (FIX-HO-013 D-17, ADR-0018).

## Policy Decisions

None. No fee, tax, minimum, threshold or default is shown or implied.

## Authorization

Server-side; unchanged. The read and the two answers are FIX-HO-012's.

## API Contracts

None new. `GetCustomerApprovalStatus` already serves the three money fields (FIX-SVC-006, FIX-TECH-021).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Unchanged from FIX-HO-012: the answer is sent once per intent with the change's version, and a stale answer is refused by the server. No amount is logged, stored on the device or sent to analytics.

## Acceptance Criteria

- [x] The request's creator sees the price of the scope approved now and of the proposed scope, each with its lines and total, exactly as the server sent them.
- [x] The page says whether the change raises, lowers or leaves the total, and by how much, beside the versions and again before an approval is sent.
- [x] A reader the server sends no price to is told so and sees no amount.
- [x] A body whose money cannot be read whole, or does not agree with itself, shows nothing of the change and offers no answer.
- [x] The answer sent carries no amount.
- [x] FIX-VS-006 section 8 item 2 ("the homeowner sees both prices and approves") is shown by the browser journey on the real page.

## Tests

As the plan: unit tests of the reader and the views, the source scans of both lanes, the browser state tests, the unmocked scope-change spec and the FIX-VS-005/006 journey. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A price on the scope page, the scope history or the completion page (they still show no amount).
- The payment page and the hold (FIX-HO-013).
- Tax, fees, a fee split, a minimum or any amount the server does not send.
- The final approval wording (counsel, OD-W5-03): the text stays marked "not for release".

## Open Decisions

None new. Recorded for counsel with OD-W5-03: the approval wording now names an amount.

## Definition of Done

As the Wave 5 and Wave 6 client requirement files, with independent review at tier STANDARD (presentation of server-sent values; no server change). DONE in the pull request that completes it (owner decision 2026-11-29).
