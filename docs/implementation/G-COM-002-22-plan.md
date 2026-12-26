# G-COM-002-22: no new charge once a job is taken from a company (plan)

**Status:** built on its branch, not merged. Independently reviewed on 2026-12-25 and approved for test money. The completion during the last check (section 4) was corrected after that review.
**Register:** G-COM-002-22 (blocks live keys), and the open end of G-COM-002-21. **Follows:** OD-COM-004-01, G-COM-002-21 (#864).
**Review tier:** HIGH (payments). Test money only. No migration, no new permission, event or error code. No deployed service composes a payment provider.

## 1. The gap in one example

A homeowner's payment names Ali. Staff then take the job back from Ali, or the homeowner cancels it. Her card could still be held, and staff could still press charge, for Ali. It was reproduced over HTTP on `main`.

## 2. The rule

**Once a job was taken from a company before the work was completed, Fixora asks for no new money in that company's name.** Work the company completed stays payable.

- **Who asks it:** the card entry, a new hold, a raise of the hold, a charge, and another try of a declined charge. Also anything that sends such a request again: a repeated key, or a staff read that sends what the provider did not take.
- **When:** twice. When the person asks, before anything is written. And again just before the request is sent to the provider, because the job may be taken in between.
- **What decides:** how Fulfillment says the work order's own assignment ended, and whether Service Execution says the work was completed. Both come through the ports Commerce already uses. It is one function, `assignmentStandingOf`, which #864 made for the payee of a new payment.
- **What a refused person sees:** the existing refusal `COMMERCE_APPROVED_PRICE_UNAVAILABLE`, with the reason `ASSIGNMENT_TAKEN_BACK`, or `ASSIGNMENT_END_UNKNOWN` when Commerce cannot tell. Staff read "This company no longer has the job". The homeowner reads what she reads today when a payment is not possible. Nothing is written or sent.
- **Refused just before the send:** the request is closed and staff get the existing item `WORK_ORDER_NOT_CHARGEABLE`. When Commerce cannot tell, the request stays open for a person.
- **What never asks it:** a refund, a read, a confirmation, and the answer of a request already sent.

## 3. Decisions

Recommended options taken under the part-owner's standing instruction of 2026-12-24.

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| D-1 | **Work completed, then the job is cancelled or taken over before Fulfillment has heard of the completion** | The company is paid. The work order's state (`COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED`) decides: only the completion leads there, and no takeover or cancellation leaves it. This also lets the payment be created (the open end of G-COM-002-21) | Waiting for the event: it arrives late and changes nothing, so the assignment says "cancelled" for good |
| D-2 | **An assignment that ended for a reason Commerce does not know** | Refused, also when the work was completed | Guessing |
| D-3 | **The refusal** | A new reason under the existing code: the work order has no price to use for this company | A new error code |
| D-4 | **The check inside the claim of the send** | Not added. ADR-0019 PC-4 lets that step read Commerce's own rows only | Reading another domain there without a change to the ADR |

## 4. The takeover and the charge at the same moment

- **The takeover commits before the last check:** nothing is sent.
- **It commits after the last check:** the charge is sent once and recorded as it happened. No second charge is possible. The company's payout never becomes payable, because the completion it needs can no longer come.
  - **Nobody is told** before G-COM-002-27, part 1. The charge succeeded, so no item is opened. Staff find it only if they look at the payment.
  - **A full refund in one step is refused** (409, `FULL_REFUND_FROM_CAPTURED`, OD-COM-003-01). Staff need two partial refunds to give everything back.
  - **Owed before live keys (G-COM-002-27):** an item must be opened when a charge lands on a job that was taken back. Built with `G-COM-002-27-plan.md`, part 1.
- **The work is completed and the job cancelled during the last check.** The check reads the work order first and its assignment after. Read in between, completed work looked taken back, and its charge was closed for good. Before it concludes that, the whole question is now asked again. The check when a person asks is not repeated: it writes nothing, and the person can press again.

The second case cannot be ruled out: Fulfillment and Commerce do not share a transaction, and the provider is a third party. It is normally a few milliseconds long. It is longer when the send has to wait for a lock. A cancelled or closed work order has had the same window since FIX-COM-004.

## 5. Acceptance mapped to tests

| Point | Test |
| --- | --- |
| Takeover and cancellation over HTTP, with the real Fulfillment: card entry, hold and charge refused, nothing written or sent | `apps/api` `payment-after-completion.integration.test.ts`, "G-COM-002-22" |
| Completed, then cancelled or taken over before the event: held before or after, charged; the late event changes nothing | the same file |
| The takeover before the last check, while the provider has the charge, and both at once for six rounds, on real PostgreSQL | the same file, "the takeover and the charge at the same time" |
| Hold, raise and charge: at the request and between the request and the send; an unknown end | `commands.integration.test.ts`, "G-COM-002-22" |
| Another try of a declined charge; a charge sent again by a staff read | `capture-retry.integration.test.ts` and `commands.integration.test.ts`, "G-COM-002-22" |
| An answer already on its way, a refund, a staff read and confirmation still work | `commands.integration.test.ts`, "G-COM-002-22" |
| The work is completed and the job cancelled between the two reads of the last check; the second answer closed, still open or unreadable | `commands.integration.test.ts`, "between the two reads of the last check" |
| The rule itself | `assignment-standing.test.ts`; `apps/api` `commerce.test.ts` |

**Broken by hand, one at a time, all caught and restored:** the completed work ignored; no check at the request; no check before the send; an unknown end let through; a refund made to ask; the question not asked again; a job taken back in both answers let through.

## 6. Limits

- **A hold already made stays on the card** until the provider ends it. Releasing it is G-COM-004-1.
- **A request closed just before the send leaves its payment waiting** (`CAPTURE_PENDING` or `AUTHORIZATION_PENDING`), as for a cancelled work order today. The item tells staff.
- **The exception for a refund** just before the send is the rule of G-COM-002-23 (#877), which merges first. It is in one place. Without it a refund for a job taken back would be stopped by this rule.
- What real Stripe does is not tested.
