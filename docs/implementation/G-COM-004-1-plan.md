# G-COM-004-1: release the card hold when a job is cancelled (plan; step 1 built, not merged)

**Status of this plan:** ready to build. An owner accepted ADR-0023 for test money on 2026-12-24 and allowed the cancellation message (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`).
**Step 1:** built in pull request #753, not merged (`docs/implementation/G-COM-004-1-step-1-plan.md`). Steps 2 to 4 are not built.
**Register:** G-COM-004-1 (b) and (c), OD-SVC-004-01, OD-W6-06, G-COM-006-1.
**Review tier when built:** HIGH (it calls the payment provider and adds payment states).

## 1. The rule in one example

A homeowner's card holds $300 for a repair. The job is cancelled before the card is charged. The full $300 is freed and nothing is charged. If the card was already charged, nothing here applies: a staff member decides on a refund.

## 2. The cancellation event (draft, not registered)

Service Execution publishes it in the transaction that moves a work order to `CANCELLED`, on every path into that state.

| Field | Meaning |
| --- | --- |
| `work_order_id`, `service_request_id` | The cancelled work order and its request |
| `state` | Always `CANCELLED` |
| `cause` | `REJECTED_SCOPE_CHANGE`, `SUPERSEDED` or `ASSIGNMENT_ENDED`: one per path in the state machine |
| `cancelled_at` | When it was cancelled |

- Name: `WORK_ORDER_CANCELLED`, version 1, owner `service-execution`. It follows `WORK_ORDER_CLOSED`: identifiers, closed codes and instants only. It carries no staff reason, person, price or address.
- Commerce consumes it. Marketplace Fulfillment may consume the same event to end the assignment, which is the other half of OD-SVC-004-01. That is a separate change, and it still needs the owner's answer.
- Work orders cancelled before the event exists announce nothing. A one-time read of payments still `AUTHORIZED` on a cancelled work order finds them.

## 3. Build steps

Each step is its own pull request.

| Step | Change | Size |
| --- | --- | --- |
| 1 | Service Execution publishes `WORK_ORDER_CANCELLED`; catalog, registry, schema and examples | One new event contract. No migration expected |
| 2 | `releaseAuthorization` on the payments port, the scripted provider and its suite, and the Stripe adapter with the `payment_intent.canceled` mapping | A package contract change. A migration: the call record allows a fixed list of operations |
| 3 | Commerce: the states `VOID_PENDING` and `VOIDED`, a release intent, the consumer, the advance, the sweep and the person's confirmation | A migration (state check, transition guard, intents). The published payment status gains two values, and one new event says a hold was released |
| 4 | Homeowner and staff screens show a released hold | Text waits for OD-W6-12 |

Step 3 is deployed after step 1 is live, and every screen that reads the payment status must accept the two new values before Commerce publishes them.

**Hard condition of step 3 (lead, 2026-12-24).** In each environment, in this order:

1. The `fixora-worker` that holds Commerce's consumer of `WORK_ORDER_CANCELLED` is live.
2. Then the one-time read of section 2 runs: every payment still `AUTHORIZED` on a cancelled work order.

A worker without that consumer marks the event finished, and it never reaches Commerce by itself. Without the read afterwards, a card hold from such a job would stay on the homeowner's card. Step 3 is not complete in an environment until the read has run there and each payment it found is released or with a person.

## 4. What the tests must prove

1. Each of the three paths into `CANCELLED` publishes one event. A repeated delivery changes nothing.
2. A held payment is released once, in full. Nothing is charged and no fee row is written.
3. A cancelled job with no payment, or with one that failed, was charged or was refunded, is left alone.
4. A charge and a cancellation at the same moment end in exactly one of the two, in both orders.
5. A hold or a raise confirmed after the cancellation is released.
6. A lost answer sends nothing twice and reaches a person. A webhook that arrives first is joined to the same call.
7. A hold that already lapsed ends as `VOIDED`, not as an error.
8. No later charge, raise or new hold is possible on a `VOIDED` payment.

## 5. Not decided here

- Whether a cancellation ever costs anything, how much, and until when it is free (OD-W6-06, founder with counsel).
- Who may cancel a job and when (OD-W4-10 remainder).
- What a homeowner is told (OD-W6-12).
