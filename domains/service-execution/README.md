# @fixora/domain-service-execution

Service Execution domain module. Owning PostgreSQL schema: `service`. Specification:
[docs/04-domains/06-service-execution.md](../../docs/04-domains/06-service-execution.md).

> Own the authoritative professional work record: work orders, technician findings, confirmed scope, scope changes, tasks, parts, completion evidence, signoff and final service outcome.

## Status

**FIX-SVC-001: the schema, aggregate and repository foundation** (implementation record
`docs/implementation/FIX-SVC-001-plan.md`). Migration `0053_service-foundation.sql` creates the
eleven entities of specification section 3 and the idempotency-key table; the repositories inside
this package are the only code that writes them. There is no command, query, route, policy, event,
consumer or job yet: the state machine and invariants are FIX-SVC-003, the commands and queries
FIX-SVC-002, the events FIX-SVC-004. `manifest.yaml` is unchanged: it already declares the schema
and the entities.

## The schema

| Table                    | Aggregate                            | Shape                                                                                                                                                                                                                                 | Class        |
| ------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `work_orders`            | WorkOrder (root, `version`)          | one per Fulfillment assignment (`work_orders_assignment_key`); the 15 states of section 5                                                                                                                                             | CONFIDENTIAL |
| `technician_findings`    | WorkOrder                            | append only; `source_type` fixed to `TECHNICIAN_CONFIRMED` (invariant 1); corrections supersede once                                                                                                                                  | CONFIDENTIAL |
| `scope_versions`         | WorkOrder                            | immutable, numbered per work order, each based on an earlier one; appended under the work-order version (invariant 2)                                                                                                                 | CONFIDENTIAL |
| `scope_confirmations`    | WorkOrder                            | a version confirmed once, under the work-order version                                                                                                                                                                                | INTERNAL     |
| `scope_changes`          | ScopeChange (root, `version`)        | base and proposed versions of the same order; `PENDING`, `APPROVED`, `REJECTED`; one pending change per work order (OD-W5-06, `SERVICE_SCOPE_CHANGE_PENDING`); a stale decision conflicts and a decided change is fixed (invariant 4) | CONFIDENTIAL |
| `work_tasks`             | WorkOrder                            | append only, under a scope version of the same order                                                                                                                                                                                  | CONFIDENTIAL |
| `installed_parts`        | WorkOrder                            | append only, optional make, model and serial; corrections supersede once (invariant 6)                                                                                                                                                | CONFIDENTIAL |
| `completion_evidence`    | CompletionEvidence (root, `version`) | private object metadata; key `work-orders/{id}/{kind}/{name}`; upload facts written once                                                                                                                                              | RESTRICTED   |
| `technician_completions` | WorkOrder                            | one per work order                                                                                                                                                                                                                    | INTERNAL     |
| `customer_signoffs`      | WorkOrder                            | one per work order, naming its completion; `recorded_by_user_id` when a person records it at the homeowner's instruction (OD-W5-09)                                                                                                   | CONFIDENTIAL |
| `service_outcomes`       | WorkOrder                            | append only, opaque outcome code; corrections supersede once                                                                                                                                                                          | CONFIDENTIAL |
| `aggregate_operations`   | (idempotency key)                    | `(aggregate_type, aggregate_id, operation_id)`; the one table without a delete guard, expired by FIX-SVC-004                                                                                                                          | INTERNAL     |

Every technician column is held equal to the work order's technician by a composite foreign key;
every child names its own work order. Service request, assignment, technician, user and actor ids
are bare references with no foreign key into another schema. Every child write is taken under the work-order version (compared and bumped), so it cannot land after a state move the caller has not seen. No row of the eleven entity tables is ever deleted, and no column
holds an amount, a price or a payment (OD-W5-04), an address, a role, a window or a file limit
(OD-SVC-001-01). Every table has a **deferred** retention class in `@fixora/platform-retention`
(OD-W5-11); the idempotency-key class is activated by FIX-SVC-004.

## Boundary

- The public surface is the exports map only: `@fixora/domain-service-execution` resolves to
  `src/contracts/public.ts` (the closed vocabularies; the DTOs stay internal until FIX-SVC-002) and
  `@fixora/domain-service-execution/events` to `src/contracts/events.ts` (empty until FIX-SVC-004).
  The `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported by
  another package; the contract test holds the runtime export list.
- Every repository method takes the caller's `Transaction` and opens none; a call outside one is a
  `TypeError`. Repositories log nothing, write no audit row and no event, and decide no state move.
- `boundary.test.ts` scans all of `src/`: no SQL names another schema and the only imports are own
  modules, `node:crypto` and the platform database, errors and shared-types packages.
- Compiled with `@fixora/tsconfig/node.json` (the Node crypto and the database client need it).

## Tests

- `pnpm test`: unit tests (vocabularies against specification section 5 and Data Architecture
  sections 8 and 16, input checks, DTOs, errors, the public contract, the boundary scan, the
  transaction check of every repository method, the retention registration of every table).
- `pnpm test:integration` with `DATABASE_URL` naming the dedicated test database: the schema suite
  (exact columns, vocabularies equal their CHECKs, no cross-schema key, comments, no-delete triggers)
  and the three repository suites, each guard broken once. Fails closed without the variable.
