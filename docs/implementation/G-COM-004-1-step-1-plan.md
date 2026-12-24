# G-COM-004-1 step 1: Service Execution announces a cancelled work order (Phase 1 plan)

**Scope:** build step 1 of `docs/implementation/G-COM-004-1-plan.md` only (section 2 is the contract). Authority: `docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`, item 3, and ADR-0023, question 3.
**Review tier proposed:** HIGH. The event itself is a STANDARD change, but it is the only trigger of the card-hold release (steps 2 and 3), so a wrong or missing event is a money fault.

## 1. The paths into `CANCELLED`, as found in the code

Only `saveWorkOrder` writes a state, only the rules of `work-order-operations.ts` pick one, and three commands save `CANCELLED`:

| Command | Rule | From | `cause` |
| --- | --- | --- | --- |
| `ConfirmRejectionPath` with `CANCEL` | `cancelAfterRejection` | `CUSTOMER_REJECTED` | `REJECTED_SCOPE_CHANGE` |
| `CreateWorkOrder` (staff route, or the `TECHNICIAN_ASSIGNED` consumer) after a takeover | `supersedeWorkOrder` | the seven states before `IN_PROGRESS` | `SUPERSEDED` |
| `CloseWorkOrderAfterAssignmentEnded` | `closeAfterAssignmentEnded` | the eleven states before `COMPLETED` | `ASSIGNMENT_ENDED` |

**The operation name does not tell the cause.** The staff close reuses the table row of the state it leaves, so its transition record says `supersedeWorkOrder` from seven states and `cancelAfterRejection` from `CUSTOMER_REJECTED`. A cause read from the operation would be wrong for eight of its eleven states.

## 2. Decisions

- **D-1.** The rule that decides the cancellation states its cause on the transition record (`cancellationCause`, a closed code). Nothing else infers it.
- **D-2.** The three operations into `CANCELLED` announce `WORK_ORDER_CANCELLED` in the one table of the outbox sink. The outbox append runs in the transaction of the state change, as for every other event.
- **D-3. Fail closed.** A record that enters `CANCELLED` and announces anything else, or states no cause, is a `TypeError`, so the command rolls back.
- **D-4. Payload,** exactly: `work_order_id`, `service_request_id`, `state` (`CANCELLED`), `cause`, `cancelled_at` (the saved `state_changed_at`). `INTERNAL`, `delivered-outbox-event`, as `WORK_ORDER_CLOSED`. The staff reason code stays in the audit row only.
- **D-5.** Work orders cancelled before this change announce nothing (the parent plan, section 2). No backfill.

## 3. Files

Schema and examples in `contracts/events/service-execution/`, the registry, the canonical catalog and its YAML, the payload type, the domain manifest, the domain (`vocabulary.ts`, `common.ts`, `work-order-operations.ts`, `events.ts`, `service-events.ts`, `outbox-sink.ts`), a dated specification amendment and tests. No migration, permission, route or ADR change.

## 4. Tests

Every arrow of the state table into `CANCELLED` is driven through its command against PostgreSQL and the real outbox: one event, the exact payload, the right cause. Refusals, a rollback and a failing append leave no event; a replay adds none. Coverage: the set of arrows driven must equal the table's, every operation into `CANCELLED` must announce the event, and the commands that call a cancelling rule are a closed list.

## 5. Not here

Commerce, the payment provider, payment states, screens, and ending the technician's assignment (the open half of OD-SVC-004-01). The Operations timeline (section 6) is the only consumer.

## 6. Addition to step 1: the Operations timeline (lead decision 2026-12-24)

Step 1 was planned with no consumer. One was added, and only one, because the repository requires it: `domains/operations/src/application/commands/timeline-projection.test.ts` holds the timeline equal to every registered event of another domain that names a case subject (FIX-OPS-004 D-14). Registering the event without the timeline entry fails that test, which is unchanged.

- **D-6.** `timeline-sources.ts` and the Operations manifest list the event as they list `WORK_ORDER_CLOSED`. Each event writes two entries, one for the service request and one for the work order. A repeated delivery writes none.
- The entry keeps the event id, type, version, producer, subject and times. The cause and the state are not copied. The timeline decides nothing and changes no other record.
- No migration, system actor, permission or route: the timeline consumers are built from the table.

## 7. Deployment order

The publisher (`fixora-api`, and `fixora-worker` for the supersession) and the consumer (`fixora-worker`) ship in one release. Railway starts the services in parallel, so the new API may publish first. `apps/worker/src/work-order-cancelled-timeline.integration.test.ts` holds each case.

| When the event is published | What happens |
| --- | --- |
| No worker is running | It waits in the outbox. The new worker applies it |
| The new worker is running | It is applied |
| The old worker is still running | **It does not wait safely.** The old worker does not know the event, refuses it (an open `event-router` record, `EVENT_CONTRACT_VIOLATION`) and its sweep, once a minute, marks it finished. The new worker sends it again by itself only if it starts before that sweep |

- **What can be lost now:** two timeline entries of a job cancelled in those few minutes. The cancellation, its audit row and the stored event are safe, and nothing else reads the event yet.
- **Repair:** redeliver the event to `ops-timeline.service_execution.work_order_cancelled` within 30 days less one hour (`docs/runbooks/event-redelivery.md`). The event id is the `job_id` of the `event-router` record. That record names no consumer, so it stays open until a person closes it.
- **To avoid it:** let the new `fixora-worker` go live before the new `fixora-api`. Do not roll the worker back past this change while the new API runs.
- **For step 3 (money):** the same rule matters more there. A cancellation published before Commerce's consumer is live is marked finished and never reaches Commerce by itself, and its card hold would stay. The worker with that consumer must be live first, and the one-time read of the parent plan (payments still `AUTHORIZED` on a cancelled work order) must run after it is live.
