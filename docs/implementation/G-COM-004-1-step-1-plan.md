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

Any consumer, Commerce, the payment provider, payment states, screens, and ending the technician's assignment (the open half of OD-SVC-004-01).

## 6. Open: the Operations timeline (stops this step from merging)

`domains/operations/src/application/commands/timeline-projection.test.ts` holds the Operations timeline equal to every registered event of another domain that names a work order or a service request (FIX-OPS-004 D-14). Registering `WORK_ORDER_CANCELLED` therefore makes that test fail until the timeline also reads the event: one entry in `timeline-sources.ts` and one line in the Operations manifest, as for `WORK_ORDER_CLOSED`. That is a consumer in another domain, which this step was told not to build, so it is reported and not done. The test is not changed.
