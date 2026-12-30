# @fixora/domain-service-execution

Service Execution domain module. Owning PostgreSQL schema: `service`. Specification:
[docs/04-domains/06-service-execution.md](../../docs/04-domains/06-service-execution.md).

> Own the authoritative professional work record: work orders, technician findings, confirmed scope, scope changes, tasks, parts, completion evidence, signoff and final service outcome.

## Status

**FIX-SVC-001: the schema, aggregate and repository foundation** (implementation record
`docs/implementation/FIX-SVC-001-plan.md`). Migration `0053_service-foundation.sql` creates the
eleven entities of specification section 3 and the idempotency-key table; the repositories inside
this package are the only code that writes them.

**FIX-SVC-003: the state machines and invariants** (implementation record
`docs/implementation/FIX-SVC-003-plan.md`). `src/domain/state-machines/` holds the transition
tables and pure operations for `WorkOrder` (exactly the 16 arrows of specification section 5),
`ScopeChange` and `CompletionEvidence`, the rules of invariants 1 to 6, and the child-record rules
(which work-order state allows which record). Each operation returns the change to save under the
version it read and a transition record for the outbox, or throws a stable `SERVICE_*` refusal
having written nothing. Migration `0054_service-open-work-order.sql` holds at most one open work
order per service request. Completion is refused until the OD-W5-08 configuration is supplied.

**FIX-SVC-002: the command/query application layer** (implementation record
`docs/implementation/FIX-SVC-002-plan.md`). `src/application/` holds the fifteen commands of
specification section 7 (`AttachCompletionEvidence` in its two storage steps), the seven queries
of section 8 and the two A-3 list queries, the ports this domain declares (Fulfillment context,
technician identity, governed configuration, object store, transition sink) and the nine
permissions; `src/contracts/application.ts` is the composition-root entry
(`@fixora/domain-service-execution/application`, importable from `apps/` only). `CANCELLED` is
entered after a rejected scope change or, by OD-SVC-003-01 option N (decided 2026-11-24), by
`supersedeWorkOrder` before `IN_PROGRESS` once Fulfillment has ended the assignment and reassigned
the request (the interim predicate of the review round: the old assignment ended and the request's
live assignment was made after that end). The review round added the path after a rejected scope
change (migration `_service-rejection-path-and-completion-decision.sql`; `RecordRejectionPathChoice`, `ConfirmRejectionPath`), the live-assignment
check on every technician and homeowner action, and the declared policy
`service.completion-evidence` (`src/policies/`) that `CompleteWork` evaluates through Trust & Risk.
Events are FIX-SVC-004's (below). `manifest.yaml` is unchanged.

**FIX-SVC-004: canonical events and consumers** (implementation record
`docs/implementation/FIX-SVC-004-plan.md`; `WORK_ORDER_CANCELLED`, on every path into `CANCELLED`:
`docs/implementation/G-COM-004-1-step-1-plan.md`). The eighteen events of specification section 9 are
registered at version 1 (`contracts/events/service-execution/`, payload types in
`@fixora/event-types` re-exported by `./events`). The outbox sink (`outbox-sink.ts`, required by
the composition) reads the saved rows inside the command's transaction and appends the event each
transition record announces; one table maps every record to an event or to none. The worker side
(`createServiceWorker`) holds the two consumers: `TECHNICIAN_ASSIGNED` runs `CreateWorkOrder` as
`service-execution.technician-assigned`, `TECHNICIAN_ARRIVED` runs the visit moves still due as
`service-execution.technician-arrived`; a refusal a person must resolve is one audit row.
Marketplace Fulfillment consumes `WORK_COMPLETED` and ends the assignment (OD-W5-11). No job of
section 16 runs in Wave 5 (`deferred.ts`). The operation keys expire after 30 days
(`SERVICE_AGGREGATE_OPERATION_RETENTION`, bound by `fixora-worker`).

**G-SVC-DEL-1: the held report** (plan `docs/implementation/G-SVC-DEL-1-plan.md`; founder round
31). A third consumer, `service-execution.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED`,
writes one audit row `account-erasure.held` per intent and generation listing every table of the
retention registry this package owns, held under its class (`erasure-held-report.ts`). It erases nothing
and reads and writes no `service` row; the erasure half stays open.

**G-FUL-002-1 step 3: work that stopped unfinished** (plan
`docs/implementation/G-FUL-002-1-step-3-plan.md`). Two more consumers, `service-execution.work-started`
on this package's own `WORK_STARTED` and `service-execution.visit-cancelled` on Fulfillment's
`APPOINTMENT_CANCELLED`, publish `WORK_STOPPED_UNFINISHED` once for each work order whose work had
started and whose assignment ended before the work was completed, or `WORK_COMPLETED_IN_ENDED_VISIT` when the work was completed
in the instant in which its visit was ended (`stopped-work-commands.ts`).

**G-SVC-006-1: the minimum job price** (plan `docs/implementation/G-SVC-006-1-plan.md`). Both scope
commands refuse a total below the active version of `service.minimum-job-price` for the area of the job
(`minimum-price.ts`). With no active version for that area no minimum applies. A version marked
`placeholder` acts only where the composition passes `acceptPlaceholderValues`, which `fixora-api` does
everywhere except Production. There it is no minimum, and an amount that waits for a decision is none
anywhere: the next wider area is asked and `minimumPriceAlert` tells staff, one record per version. An
invalid version refuses the price, and so does an unknown area while a minimum is in force somewhere.

**FIX-SVC-006: the price on the technician-confirmed scope version** (implementation record
`docs/implementation/FIX-SVC-006-plan.md`; founder round 18, OD-W6-04 option A; ADR-0018).
`ConfirmScope` and `RequestScopeChange` accept an optional price (`LABOR` and `MATERIALS` lines,
each a positive `@fixora/money` amount, and their exact total), stored immutably with the version
by migration `_service-scope-price.sql`; the scope reads return it and the approval status shows
both prices and their signed change. The cross-domain facade `createServiceExecutionFacade`
(`contracts/public.ts`; ADR-0011 S2) answers `GetApprovedScopeVersion`, the current authorised
version and its price as `Money`, for Commerce. `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` are
published at version 2 with the approved price total (correction W6-C4); version 1 is retired.

**FIX-SVC-008 Part A: the equipment a part was fitted to** (implementation record
`docs/implementation/FIX-SVC-008-plan.md`; owner round 22, G-HOME-008-1 remedy (a)). An installed
part may name the Home Intelligence equipment item it was fitted to (`equipment_id`, migration
`_service-installed-part-equipment.sql`); the route reads the work order's property's equipment ids
from the owners and `RecordInstalledPart` refuses any other (`SERVICE_REQUEST_INVALID`
`equipment_id`). `PART_INSTALLED` is published at version 2 with the request, the equipment and the
part's make, model and serial number (`CONFIDENTIAL`); version 1 is retired. Home Intelligence reads
them from the payload (FIX-SVC-004 hand-off H-3 withdrawn); the audit row names the equipment only.

## The schema

| Table                       | Aggregate                            | Shape                                                                                                                                                                                                                                    | Class        |
| --------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `work_orders`               | WorkOrder (root, `version`)          | one per Fulfillment assignment (`work_orders_assignment_key`); the 15 states of section 5                                                                                                                                                | CONFIDENTIAL |
| `technician_findings`       | WorkOrder                            | append only; `source_type` fixed to `TECHNICIAN_CONFIRMED` (invariant 1); corrections supersede once                                                                                                                                     | CONFIDENTIAL |
| `scope_versions`            | WorkOrder                            | immutable, numbered per work order, each based on an earlier one; appended under the work-order version (invariant 2)                                                                                                                    | CONFIDENTIAL |
| `scope_confirmations`       | WorkOrder                            | a version confirmed once, under the work-order version                                                                                                                                                                                   | INTERNAL     |
| `scope_changes`             | ScopeChange (root, `version`)        | base and proposed versions of the same order; `PENDING`, `APPROVED`, `REJECTED`; one pending change per work order (OD-W5-06, `SERVICE_SCOPE_CHANGE_PENDING`); a stale decision conflicts and a decided change is fixed (invariant 4)    | CONFIDENTIAL |
| `work_tasks`                | WorkOrder                            | append only, under a scope version of the same order                                                                                                                                                                                     | CONFIDENTIAL |
| `installed_parts`           | WorkOrder                            | append only, optional make, model and serial; corrections supersede once (invariant 6)                                                                                                                                                   | CONFIDENTIAL |
| `completion_evidence`       | CompletionEvidence (root, `version`) | private object metadata; key `work-orders/{id}/{kind}/{name}`; upload facts written once                                                                                                                                                 | RESTRICTED   |
| `technician_completions`    | WorkOrder                            | one per work order                                                                                                                                                                                                                       | INTERNAL     |
| `customer_signoffs`         | WorkOrder                            | one per work order, naming its completion; `recorded_by_user_id` when a person records it at the homeowner's instruction (OD-W5-09)                                                                                                      | CONFIDENTIAL |
| `service_outcomes`          | WorkOrder                            | append only, opaque outcome code; corrections supersede once                                                                                                                                                                             | CONFIDENTIAL |
| `scope_version_prices`      | WorkOrder                            | at most one per scope version: total and currency (ADR-0018); append only; written only while the version is neither confirmed nor proposed; lines sum exactly to it at commit (FIX-SVC-006)                                             | CONFIDENTIAL |
| `scope_version_price_lines` | WorkOrder                            | one per kind (`LABOR`, `MATERIALS`), positive, in the price's currency; append only (FIX-SVC-006)                                                                                                                                        | CONFIDENTIAL |
| `customer_concerns`         | WorkOrder                            | append only; the request creator's statement of a problem after completion (`COMPLETED` or `CUSTOMER_REVIEW`), the homeowner's own text, under the work-order version; listed for staff while the work order is open (FIX-HO-014 Part 3) | CONFIDENTIAL |
| `aggregate_operations`      | (idempotency key)                    | `(aggregate_type, aggregate_id, operation_id)`; the one table without a delete guard, expired after 30 days since FIX-SVC-004                                                                                                            | INTERNAL     |

Every technician column is held equal to the work order's technician by a composite foreign key;
every child names its own work order. Service request, assignment, technician, user and actor ids
are bare references with no foreign key into another schema. Every child write is taken under the work-order version (compared and bumped), so it cannot land after a state move the caller has not seen. No row of the eleven entity tables is ever deleted, and no column
holds an amount, a price or a payment (OD-W5-04) except the technician-confirmed price of the two
FIX-SVC-006 tables (OD-W6-04 option A), an address, a role, a window or a file limit
(OD-SVC-001-01). Every table has a retention class in `@fixora/platform-retention`: the fourteen
entity classes are **deferred** (OD-W5-11); the idempotency-key class is active since FIX-SVC-004.

## Boundary

- The public surface is the exports map only: `@fixora/domain-service-execution` resolves to
  `src/contracts/public.ts` (the closed vocabularies and, since FIX-SVC-002, the DTO types),
  `@fixora/domain-service-execution/application` to `src/contracts/application.ts` (the commands,
  queries, ports, permissions and errors, for `apps/` only) and
  `@fixora/domain-service-execution/events` to `src/contracts/events.ts` (the sixteen event
  identities and payload types, FIX-SVC-004).
  The `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported by
  another package; the contract test holds the runtime export list.
- Every repository method takes the caller's `Transaction` and opens none; a call outside one is a
  `TypeError`. Repositories log nothing, write no audit row and no event, and decide no state move.
- `boundary.test.ts` scans all of `src/`: no SQL names another schema and the only imports are own
  modules, `node:crypto`, the event types and the platform audit, auth, database, errors, events,
  idempotency, observability, outbox, policy, retention, storage and shared-types packages. Another domain is reached only through a port the composition root
  implements (ADR-0011 S2).
- Compiled with `@fixora/tsconfig/node.json` (the Node crypto and the database client need it).

## Tests

- `pnpm test`: unit tests (the state machines driven through every state and operation and held
  equal to specification section 5 and to the plan, the invariants, the child-record rules, the
  source scans; vocabularies against specification section 5 and Data Architecture
  sections 8 and 16, input checks, DTOs, errors, the public contract, the boundary scan, the
  transaction check of every repository method, the retention registration of every table).
- `pnpm test:integration` with `DATABASE_URL` naming the dedicated test database: the schema suite
  (exact columns, vocabularies equal their CHECKs, no cross-schema key, comments, no-delete triggers)
  the three repository suites, each guard broken once, and the state-machine suite (the full path
  to `CLOSED` and to `CANCELLED` through the operations; racing decisions, requests and creations),
  and the FIX-SVC-002 command suites (`application.integration.test.ts`: every command and query
  with in-memory ports and real repositories and audit; `concurrency.integration.test.ts`: two
  approvals, approve racing reject, two creations, five rounds each). Fails closed without the
  variable.
- `pnpm test:contract`: the public and application entries (commands equal to section 7 as amended,
  queries to section 8 plus A-3, unique error codes, the ten permissions, the required outbox sink,
  the completion evidence policy) and the eighteen event contracts (`service-events.contract.test.ts`).
  FIX-SVC-004's integration suites are `service-events.integration.test.ts` (every event in the
  transaction of its command, through the real outbox), `consumers.integration.test.ts` and
  `retention.integration.test.ts`.
