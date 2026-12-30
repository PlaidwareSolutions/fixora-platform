# @fixora/domain-operations

Operations domain module. Owning PostgreSQL schema: `operations`. Specification:
[docs/04-domains/11-operations.md](../../docs/04-domains/11-operations.md).

> Own human exception workflows: cases, queues, assignments, escalations, notes, manual-action records, SLAs and runbook references.

## Status

**FIX-OPS-001 (schema, aggregate and repository foundation).** Migration
`platform/database/migrations/0095_operations-foundation.sql` (reserved as `0090`, numbered
`0089` by the lead at merge, 2026-11-28, renumbered `0095` at the batch merge of 2026-11-29) creates the eight tables of specification section 3 in the `operations` schema.
The aggregates and their domain-private repositories live in `src/domain/aggregates/model.ts` and
`src/infrastructure/repositories/`. The record is `docs/implementation/FIX-OPS-001-plan.md`.

| Aggregate                                      | Tables                                                                                                           | Repository                   |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `OpsCase` (versioned)                          | `ops_cases`, with `ops_assignments`, `ops_escalations` (append only), `internal_notes` (append only, RESTRICTED) | `opsCaseRepository`          |
| `ManualAction` (versioned; steps written once) | `manual_actions`                                                                                                 | `manualActionRepository`     |
| `OpsQueue` (immutable)                         | `ops_queues`                                                                                                     | `opsQueueRepository`         |
| `RunbookReference` (versioned)                 | `runbook_references`                                                                                             | `runbookReferenceRepository` |
| `SLA` (no row may exist: OD-W8-05)             | `slas`                                                                                                           | `slaRepository` (read only)  |

**FIX-OPS-002 Part 1 (case and queue commands and queries).** `composeOperationsApplication` in the
`./application` entry: `CreateOpsCase`, `AssignOpsCase`, `EscalateOpsCase`, `AddInternalNote`,
`ResolveOpsCase`, `CloseOpsCase` (`src/application/commands/case-commands.ts`) and `ListOpsQueues`
with its per-queue page, `GetOpsCase` (audited: it shows note text), `GetSLAStatus` (age only) and
`GetManualActionHistory` (`src/application/queries/queries.ts`), mounted by `fixora-api` under
`/api/v1/manage/ops` with eight platform keys held by `platform_admin` and `ops_agent`
(`src/application/commands/permissions.ts`; migration `identity-operations-permissions`, and
FIX-ID-009's `identity-ops-agent-and-staff-reads` for the `ops_agent` links, OD-W8-03 B). The case
kinds and their queues are the closed catalogue of `src/domain/value-objects/catalogue.ts`, seeded by
migration `operations-case-queues`. The case moves are interim (`src/domain/state-machines/case-moves.ts`)
until FIX-OPS-003. Escalation reasons are the owner's list (OD-OPS-002-01): none exists, so every
escalation is refused. The record is `docs/implementation/FIX-OPS-002-plan.md`.

Not here yet: manual-action commands and their ports (FIX-OPS-002 Part 2, after FIX-OPS-003), the
state machines and invariants as rules (FIX-OPS-003), events, consumers and jobs (FIX-OPS-004).

## Rules this foundation keeps

- **References only (invariant 1; ADR-0011).** A case's subject, a manual action's target and every
  staff user are bare ids of other domains with a type code; no foreign key leaves the schema and no
  column copies another domain's state.
- **Every case child is written under the case's version.** An assignment, its end, an escalation
  and a note each compare and bump the case version in the same transaction; a stale write is
  `VERSION_CONFLICT` and writes nothing. A case holds at most one current assignment.
- **Assignment grants nothing (invariant 5).** No role, permission or scope column exists.
- **Manual-action steps are never removed.** Authorization, execution (with the operation id the
  execute step sends to the owning command, unique) and result are each written once; the schema
  refuses a state whose steps are missing and an execution without an authorization. An ambiguous
  answer may stay `EXECUTING`. The second-person rule of OD-W8-04 is FIX-OPS-003's.
- **Internal notes (OD-W8-07 A).** Free text, staff only, RESTRICTED, append only, not indexed for
  search, never logged, never in an event or audit payload. Whether notes go into a privacy export
  is counsel's.
- **No SLA target (OD-W8-05 B).** `operations.slas` refuses every row until the FD-15 values are
  named.
- **No seeded queue (OD-W8-15).** FIX-OPS-002 creates the queues.
- **Nothing is deleted (OD-W8-12 A).** Every table refuses DELETE and TRUNCATE; each has a deferred
  retention class in `@fixora/platform-retention`. Since G-OPS-001-1's reporting half (founder
  round 31) the consumer `operations.erasure-held-report` (`./application`, composed in
  `fixora-worker`) writes one `account-erasure.held` audit row per account intent and generation,
  naming every `operations` table and its class, built from the retention registry; it reads and
  writes no `operations` row and erases nothing. The erasure half of G-OPS-001-1 stays open: account
  erasure must not be activated for real users before it is built
  (`docs/runbooks/account-erasure.md`).
- **Case events and the case intake (FIX-OPS-004 Part A1).** The case commands write
  `OPS_CASE_CREATED`, `_ASSIGNED`, `_ESCALATED`, `_RESOLVED` and `_CLOSED` through the outbox in their
  transaction. `createOperationsCaseIntake` (composed in `fixora-worker`) holds one consumer per
  failure signal (`MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `CREDENTIAL_EXPIRED`,
  `NOTIFICATION_FAILED` when escalated, `SAFETY_ESCALATED`): each opens one working case per subject
  and kind, or links the signal to it (`operations.ops_case_signals`, migration 0104). A case is
  never reopened; after `RESOLVED` or `CLOSED` a new one opens. `SLAMonitor` and
  `StaleCaseReminder` compute nothing while no SLA target exists. Plan:
  `docs/implementation/FIX-OPS-004-plan.md`. A complaint staff recorded (`COMPLAINT_OPENED`)
  opens a `COMPLAINT_CLAIM` case the same way (`docs/implementation/G-OPS-004-8-plan.md`), and
  an incident (`INCIDENT_OPENED`) a `SAFETY` case (`docs/implementation/G-OPS-004-9-plan.md`).
  Started work that stopped unfinished (`WORK_STOPPED_UNFINISHED`) opens a `SERVICE_RECOVERY` case
  about the work order, and so does work completed in the instant in which its visit was ended
  (`WORK_COMPLETED_IN_ENDED_VISIT`; `docs/implementation/G-FUL-002-1-step-3-plan.md`).

## Boundary

- The public surface is the exports map only: `@fixora/domain-operations` resolves to
  `src/contracts/public.ts` (the two state vocabularies, nothing else) and
  `@fixora/domain-operations/events` to `src/contracts/events.ts` (the consumed event types and,
  since FIX-OPS-004 Part A1, the five case events and their payload types). The
  `domain/`, `application/` and `infrastructure/` layers are internal.
- No dependency on another domain package is declared. `src/infrastructure/repositories/boundary.test.ts`
  scans every source for SQL outside `operations` and for imports beyond the platform.
- Compiled with `@fixora/tsconfig/node.json` (the repositories use `node:crypto`).
- Tests: `pnpm test` (unit and contract), `pnpm test:contract`, and `pnpm test:integration` against
  the dedicated PostgreSQL test database named by `DATABASE_URL`.
- Other domains never write the `operations` schema, and this domain never writes theirs.
