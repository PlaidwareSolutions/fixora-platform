# FIX-OPS-004 - Implementation Record (Part A1: case events and the case intake consumers)

**Requirement:** `docs/requirements/wave-8/FIX-OPS-004.md` (READY; IN PROGRESS on this branch). Wave 8, sequence 04 of 30, P0, owner `operations`. Review tier HIGH (the requirement's expectation; consumers that write cases, five new system actors, a migration, five newly registered events).
**Branch:** `req/FIX-OPS-004-case-producers`, worktree `/Users/nawaz/projects/fixora-wt-ops004`, cut from `origin/train/3-base` at `1219a31c` (FIX-OPS-001, FIX-OPS-002 Part 1 and FIX-OPS-003 included). Not pushed (the lead pushes).
**Decisions that bind (not reopened):** founder round 23 (2026-11-27): OD-W8-14 A (every failure that today ends in "a person must act" opens a case; one case per subject and kind; no count threshold), OD-W8-05 B (age only: no SLA target, `SLAMonitor` computes nothing, no `SLA_AT_RISK`), OD-W8-15 A (lead-adopted: one queue per kind, routing assigns a queue only, the AI review queue stays Diagnosis's and is a tile), OD-W8-18 C (lead-adopted: a projection for ordering, detail on demand), OD-W8-25 A (in-app only).
**Standing rule (owner, 2026-11-30):** where the requirement or the register gives an engineering recommendation it is adopted and recorded as "adopted under the owner's standing rule of 2026-11-30; the owner may reopen". A value only the founder or counsel can name is never invented.
**Migration:** `0104_operations-case-signals.sql` (owner `operations`), from the lane's reserved `0104` to `0108` (renumbered from `0102` on the lead's instruction, 2026-11-30: `0102` and `0103` went to FIX-ID-009). **System-actor registry:** version 34 (five consumer actors, D-10); the lead confirms the number with session A before merge.

## 0. The split

The requirement is already two parts (A: producers merged; B: Commerce and claims). Part A itself is two pull requests:

- **Part B is not in scope.** Its dependencies are not all merged: FIX-RISK-009 is DONE (`CLAIM_OPENED` registered), but FIX-COM-004 is IN PROGRESS and `PAYOUT_FAILED` is still `pending` in `contracts/events/registry.json`. Part B stays as the requirement states it.
- **Part A1 (this branch):** the five case events registered and written in the transaction of their state change; the case intake consumers of the signals whose producers are merged; the "one case per subject and kind" unique rule; the link record; the linking and new-case policy; `QueueRouting` as the routing step of case creation; `SLAMonitor` and `StaleCaseReminder` as inert runs that compute nothing while no SLA target exists.
- **Part A2 (a later branch; registered as G-OPS-004-5):** `TimelineProjection` and `GetUnifiedTimeline` (OD-W8-18 C: a projection table fed by consumers of the registered events each domain publishes, a query and a staff route under `/api/v1/manage/ops`, which FIX-OPSW-004 reads), and the scheduling of `SLAMonitor` and `StaleCaseReminder` in `fixora-worker` once a target can exist. The timeline is a projection of many domains' events (Day-4 section 29.1 spans), a separate table, consumers and a route: one more pull request of its own size. Part A1 records every signal a case receives (`operations.ops_case_signals`, D-6), which the projection will read.

## 1. Facts read in code (train head `1219a31c`)

| Item | Finding |
| --- | --- |
| Case commands | `application/commands/case-commands.ts`: six commands; "No event is written (FIX-OPS-004 attaches the outbox rows)". `OperationsRuntime` has no outbox |
| One case per subject and kind | `CreateOpsCase` takes `pg_advisory_xact_lock` on (kind, subject) and refuses a second case of the kind while the first is not `CLOSED` (`OPERATIONS_CASE_DUPLICATE`); the index `ops_cases_subject_kind_idx` is not unique (`0095`) |
| Catalogue | `domain/value-objects/catalogue.ts`: `DISPATCH` (`SERVICE_REQUEST`), `CREDENTIAL` (`TECHNICIAN`), `SERVICE_RECOVERY`, `NOTIFICATION_FAILURE` (`NOTIFICATION`), `SAFETY` (`DIAGNOSTIC_CASE`, `WORK_ORDER`), `COMPLAINT_CLAIM`; queues seeded by `0101` |
| Machine | `case-machine.ts` (FIX-OPS-003): nothing enters `OPEN`, nothing leaves `RESOLVED` but the close; a well-formedness test holds "no row enters the initial state" |
| Consumer pattern | `erasure-held-report.ts`: `defineEventConsumer`; the worker router (`apps/worker/src/consumers.ts`) runs each consumer under `consumeOnce` in its own transaction continued from the event's correlation |
| Outbox | `@fixora/platform-outbox` `createOutbox({ contracts }).append(tx, input)` validates against the registry and inserts in the caller's transaction |
| Signals | `MANUAL_DISPATCH_REQUIRED` (`service_request_id`, `reason_code`); `CREDENTIAL_REJECTED` and `CREDENTIAL_EXPIRED` (`credential_id`, `contractor_id`, `technician_id` nullable); `NOTIFICATION_FAILED` (`notification_id`, `final`, `escalate`: true exactly on a final failure, FIX-ENG-004 D-5); `SAFETY_ESCALATED` (`diagnostic_case_id`); `HUMAN_REVIEW_REQUESTED` (`diagnostic_case_id`, `review_id`); `TECHNICIAN_SUSPENDED` (`technician_id`, no open-work fact). All registered |
| Fulfillment and suspensions | `fulfillment.technician-suspended` flags each assigned request of the technician with a decision row (`FlagAssignedTechnicianUnavailable`); it publishes no event |
| System actors | `contracts/schemas/system-actors.json` version 33; one entry per consumer is the norm (`engagement.*`, `commerce.*`) |
| Retention | `retention.test.ts` holds one deferred class (blocked by OD-W8-12) per `operations` table |

## 2. Specification section 24 list

| Item | For Part A1 |
| --- | --- |
| aggregate | `OpsCase` (root) with a new child, the signal record (D-6) |
| command/query | the six case commands (events attached); one intake operation per consumer; `SLAMonitor`, `StaleCaseReminder` runs |
| state transition | none new: a consumer creates a case `OPEN` or links to a working one; no move (D-5) |
| invariants | 1 (the subject is a reference), 4 (no timeline decides anything: none exists in A1), 5 (a consumer assigns no person) |
| authorization | none (consumers and jobs are registered system actors; no route) |
| policy | none; no threshold or count (OD-W8-05, OD-W8-14) |
| persistence owner | `operations`; migration `0104` |
| sync dependencies | none: everything a consumer needs is in the event |
| published events | `OPS_CASE_CREATED`, `OPS_CASE_ASSIGNED`, `OPS_CASE_ESCALATED`, `OPS_CASE_RESOLVED`, `OPS_CASE_CLOSED` (D-8) |
| consumed events | `MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `CREDENTIAL_EXPIRED`, `NOTIFICATION_FAILED`, `SAFETY_ESCALATED` (D-2) |
| idempotency | `consumeOnce` per consumer and event (router), plus the signal record per (case, event) under the subject lock (D-9) |
| audit | one row per intake (system actor), never a subject id (D-14) |
| failure behavior | a delivery that fails is retried by the runner and lands in `platform.job_failures` on exhaustion (FIX-EVT-004); a second version conflict fails the delivery (D-9) |
| tests | section 5 |

## 3. Decisions

| # | Decision | Alternatives rejected |
| --- | --- | --- |
| D-1 | Split as section 0 | One pull request with the timeline (too large; the timeline is its own table, consumers and route) |
| D-2 | The consumed signals and their cases: `MANUAL_DISPATCH_REQUIRED` -> `DISPATCH` about the `SERVICE_REQUEST`; `CREDENTIAL_REJECTED` and `CREDENTIAL_EXPIRED` -> `CREDENTIAL` about the `TECHNICIAN`, or the `CONTRACTOR` when the credential names no technician (D-13); `NOTIFICATION_FAILED` with `escalate: true` -> `NOTIFICATION_FAILURE` about the `NOTIFICATION` (an attempt failure with `escalate: false` is still being retried by Engagement and is skipped); `SAFETY_ESCALATED` -> `SAFETY` about the `DIAGNOSTIC_CASE`. The table is `domain/value-objects/signals.ts`, one pure function per event from its payload to the subject or "skip" | Keying credential cases by credential (one technician with three expired documents would be three cases) |
| D-3 | `HUMAN_REVIEW_REQUESTED` opens no case: OD-W8-15 A keeps the AI review queue Diagnosis's (`ListHumanReviewQueue`), shown as one tile; a person already acts on it there. The requirement names OD-W8-15 as the decision. Open but ruled (G-OPS-004-4): lead ruling, session A, 2026-11-30, reading OD-W8-15 A as the specific rule for AI review; adopted under the owner's standing rule and reported to the owner the same day; the owner may reopen. The wording of OD-W8-14 A ("the seven events of section 10") reads the other way, so the reading is registered for the lead (G-OPS-004-4) | A case per review (two queues for one piece of work) |
| D-4 | `TECHNICIAN_SUSPENDED` "with open work" (OD-W8-14 A) is not consumed: the event carries no open-work fact and Operations reads no other schema. The open work is Fulfillment's (its decision row `FlagAssignedTechnicianUnavailable`); it becomes a case once Fulfillment publishes an event for it (the requirement's needs-person rule). Registered G-OPS-004-3 with the recommendation (Fulfillment publishes a catalog event for an assigned request whose technician became unavailable); fails closed to today's behaviour | A case per suspension (the founder qualified it "with open work"); reading Fulfillment's schema (forbidden) |
| D-5 | Linking and new cases (G-OPS-004-1; the requirement leaves it to this row). A signal for a subject and kind links to the case of that kind about that subject while the case is working (`OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER`, `ESCALATED`); once that case is `RESOLVED` or `CLOSED` a new case opens. The decision reads the cases as they are when the signal is handled, never the signal's `occurred_at`: delivery order is not guaranteed, and a signal older than a case's resolution, delivered after it, opens a new case like any later one (a person judges it; nothing is dropped on a timestamp). A redelivered signal already recorded on a case of the kind about the subject is skipped, whatever that case's state (D-9). No case moves and none is reopened: the FIX-OPS-003 machine stays as it is (nothing enters `OPEN`; nothing leaves `RESOLVED` but the close). `CreateOpsCase` follows the same rule (a duplicate is a second working case), and the unique rule of D-7 holds it. Adopted under the owner's standing rule of 2026-11-30 (the register's recommendation, option A of G-OPS-004-1); the owner may reopen | Reopen `RESOLVED -> OPEN` (a new arrow into the initial state, an uncatalogued event, and the last holder's assignment to settle); link to a resolved case without a move (the signal would sit on a finished case nobody looks at) |
| D-6 | The link record: `operations.ops_case_signals` (append only, no delete), one row per signal a case receives: case, event id, event type, effect (`OPENED` or `LINKED`), the event's `occurred_at`, the time received. Identifiers, a machine type and a code only. A link compares and bumps the case version like every case child, so a staff screen holding an older version sees the new signal by a version conflict. Retention: one deferred class blocked by OD-W8-12, as every Operations table | The audit row as the only record (staff could not see what a case received without the audit read) |
| D-7 | The unique rule (FIX-OPS-001 hand-off): `ops_cases_working_subject_kind_key`, a partial unique index on `(case_kind, subject_type, subject_id)` where the state is not `RESOLVED` or `CLOSED`. Writers take the subject lock and look first; the index is the last line. A violation is never caught: a consumer that hits it fails its delivery and is redelivered | A unique constraint on all states (a closed case would block a new one) |
| D-8 | Published events: the five case events, registered with schemas and examples under `contracts/events/operations/` (`CONFIDENTIAL`, `delivered-outbox-event`), written by `outbox.append` in the transaction of the change: created (by `CreateOpsCase` and the intake), assigned, escalated, resolved, closed. Payloads: the case id, kind, queue, state and version, plus the subject (created), the assignment and assignee (assigned) or the escalation and its reason code (escalated). Never note text. `AddInternalNote` and a link publish nothing (no catalog event). `MANUAL_ACTION_PROPOSED`, `MANUAL_ACTION_EXECUTED`, `MANUAL_ACTION_FAILED` stay `pending` until FIX-OPS-002 Part 2 builds the commands that publish them; `SLA_AT_RISK` stays `pending` until an SLA target exists (OD-W8-05). Registered G-OPS-004-2 | Registering schemas no code publishes (their payloads belong to the commands not yet designed) |
| D-9 | Consumer mechanics: the router's `consumeOnce` per consumer and event id; inside it the intake takes the subject lock, answers `skipped` if a signal record with this event id exists on a case of the kind (an expired marker or a republished envelope writes nothing), then creates or links. A link at a version a concurrent command moved (`VERSION_CONFLICT`) reloads the case and retries once; a second conflict fails the delivery for redelivery (FIX-OPS-001 hand-off) | Catching a unique violation (aborts the transaction) |
| D-10 | Five system actors, registry version 34, `kind: consumer`, owner `operations`, the key equal to the consumer name: `operations.manual-dispatch-required`, `operations.credential-rejected`, `operations.credential-expired`, `operations.notification-failed`, `operations.safety-escalated`. Each is the actor of the case, its audit row and its `OPS_CASE_CREATED`. The lead confirms version 34 with session A before merge | One shared actor (the registry's norm is one per consumer) |
| D-11 | Jobs. `QueueRouting` is the routing step of case creation (kind -> its queue, OD-W8-15 A: a queue, never a person), run in the creating transaction, so no case exists without a queue and no separate job is scheduled. `SLAMonitor` and `StaleCaseReminder` are runs (`runSlaMonitor`, `runStaleCaseReminder`) that read the SLA targets of every queue, find none (`operations.slas` refuses every row) and compute and publish nothing; they are not scheduled in `fixora-worker` until a target can exist (Part A2 or the FD-15 row). `TimelineProjection` is Part A2 | Scheduling no-op jobs (timers and job-failure rows for nothing) |
| D-12 | The outbox is a required dependency of `composeOperationsApplication` and `createOperationsWorker`, so an event can never be silently dropped (the Trust & Risk precedent) | An optional outbox |
| D-13 | `CONTRACTOR` added to the `CREDENTIAL` kind's subject types (the catalogue allows FIX-OPS-004 to add a subject type its consumers need) | Skipping contractor-level credentials (a failure reaching no person) |
| D-14 | Audit: the intake writes `operations.case.signal-recorded` (and, when it opens the case, `operations.case.created` first) with the system actor, the case, state and version, the queue, the signal record id, the event type and the effect (`OPENED` or `LINKED`). Never the subject id or any payload field | |
| D-15 | Market: `market_id` is `null` on every case event (an Operations case is not market scoped yet; FIX-OPS-005 and OD-W8-09) | |
| D-16 | Each case event carries the case as it commits. `OPS_CASE_CREATED` from the intake is appended after the case's first signal record, so its `case_version` is the committed 2 (a staff create commits at 1). Adopted under the owner's standing rule of 2026-11-30 (the HIGH review's engineering fix); the owner may reopen | The version at insert (1), which the same transaction then moves |

## 4. Files

- `platform/database/migrations/0104_operations-case-signals.sql`; `platform/database/src/testing.ts` (table list).
- `platform/retention/src/registry.ts` (one deferred class).
- `platform/events/src/actors.ts`, `contracts/schemas/system-actors.json` (version 34, five entries).
- `contracts/events/operations/*.v1.schema.json` and `*.v1.examples.json` (five events); `contracts/events/registry.json` (five `registered`); `contracts/events/README.md`.
- `domains/operations/src/`: `domain/value-objects/catalogue.ts` (D-13), `domain/value-objects/signals.ts` (D-2), `domain/aggregates/model.ts` (signal record, repository methods), `infrastructure/repositories/ops-case-repository.ts`, `application/commands/case-events.ts` (event inputs), `application/commands/case-commands.ts` (events attached; working-case rule), `application/commands/runtime.ts` (outbox, system actor audit), `application/commands/case-intake.ts` (consumers), `application/commands/sla-jobs.ts`, `contracts/events.ts`, `contracts/application.ts`, `manifest.yaml` (consumes), `README.md`.
- `apps/api/src/bootstrap.ts`, `apps/api/src/test-support/{domains,e2e-server,identity-api}.ts` (outbox passed); `apps/worker/src/bootstrap.ts` (outbox passed).
- `docs/04-domains/11-operations.md` (dated amendment), `docs/execution/wave-8/founder-decisions-needed.md` (section 12), the requirement status line, this plan.

## 5. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| Each Part A event received twice creates one case (real PostgreSQL and Redis) | `apps/worker/src/operations-intake.integration.test.ts`: each of the five signals delivered twice through the router (the same envelope and a republished one) -> one case, one signal record, one `OPS_CASE_CREATED`; Redis through the event job queue |
| Repeat signal for the same subject links; after `RESOLVED` or `CLOSED` a new case | `domains/operations/src/application/commands/case-intake.integration.test.ts` |
| A skipped signal writes nothing | same: `NOTIFICATION_FAILED` with `escalate: false` -> no case, no audit, no outbox row |
| Version conflict: reload and retry once; second conflict fails | `case-intake.integration.test.ts` with a repository wrapper that moves the case version once / twice |
| Each published event in the same transaction as its state change | `case-commands.integration.test.ts`, one test per command (create, assign, escalate, resolve and close together): exactly one outbox row with its type, payload, actor and causation; none on a refusal; none when the transaction rolls back after the append. `case-intake.integration.test.ts`: the rolled-back create leaves neither the case nor its event |
| Out-of-order delivery (D-5) | `case-intake.integration.test.ts`: a signal older than the resolution, delivered after it, opens a new case; both signals redelivered are skipped |
| Concurrent delivery (D-7, D-9) | `case-intake.integration.test.ts`: two signals about one subject delivered at once, three rounds: one working case, two signal records, one `OPS_CASE_CREATED` |
| Staff create after RESOLVED (D-5) | `case-commands.integration.test.ts` |
| Unique rule | `schema.integration.test.ts`: a second working case of a kind about a subject is refused by `ops_cases_working_subject_kind_key`; after `RESOLVED` it is allowed |
| With no SLA target `SLAMonitor` publishes nothing | `sla-jobs.integration.test.ts` (outbox rows and audit unchanged; zero targets read) |
| Payloads hold identifiers and codes only, never note text | `case-events.test.ts` (schema validation of each built event; no key outside the schema) and the note needle in `case-commands.integration.test.ts` |
| Part B | not built (section 0); the row is not DONE |

## 6. Hand-breaks (each committed before, restored after)

1. Drop the inner idempotency (the existing-signal check) and deliver a republished envelope: the duplicate test fails.
2. Append the event outside the command's transaction (a separate transaction): the atomicity test fails.
3. Remove the retry on `VERSION_CONFLICT`: the conflict test fails.
4. Make `runSlaMonitor` append one `SLA_AT_RISK`-like row when no target exists: the SLA test fails.
5. Link to a `RESOLVED` case instead of opening a new one: the new-case and out-of-order tests fail.
6. Remove the subject lock from the intake: the concurrency test fails.
7. Remove the `OPS_CASE_ESCALATED` append, then the `OPS_CASE_CLOSED` append: the escalate and the resolve-and-close event tests fail.

## 7. Open decisions and gaps (Wave 8 register, section 12)

G-OPS-004-1 (linking and new cases, adopted A), G-OPS-004-2 (four events stay pending), G-OPS-004-3 (suspension with open work), G-OPS-004-4 (the `HUMAN_REVIEW_REQUESTED` reading), G-OPS-004-5 (Part A2). No founder, legal or commercial value is named here.

## 8. Out of scope

Part B; Part A2; notifications to staff beyond in-app signals (OD-W8-25); any automatic resolution of a case; the needs-person audit rows of other domains (they become cases when their owners publish events).

## 9. Implementation record (2026-11-30)

**Branch head:** see `git log` on `req/FIX-OPS-004-case-producers` (cut from `origin/train/3-base` `1219a31c`; the first cut from `afaf4a84` was reset before any commit, on the lead's instruction).

**Built.** As section 4, with these refinements: the signal table lives in `application/commands/case-signals.ts` (it reads the consumed event types of `contracts/events.ts`, which the domain layer may not import); the intake writes two audit rows when it opens a case (`operations.case.created`, then `operations.case.signal-recorded`); the case a signal opens takes an id derived from the consumer and the event id (RFC 4122 version 5), so a replay names the same case; the intake is composed by a new `createOperationsCaseIntake` beside the held report (`createOperationsWorker` is unchanged); `@fixora/platform-outbox` is a new dependency of the domain (the lockfile entry is a workspace link) and is admitted to the application layer by the boundary scan.

**Migration renumbered.** `0102` became `0104` on the lead's instruction (2026-11-30: `0102` and `0103` belong to FIX-ID-009). Until FIX-ID-009's two files are on the train, `db:validate` reports `MIGRATION_VERSION_GAP` (expected `0102`, found `0104`) and four `@fixora/platform-database` unit tests fail on the same gap; with the file temporarily named `0102` all of them pass (`db:validate OK: 102 migrations`, 407 tests).

**Pins changed.** System-actor registry version 33 -> 34 (five entries); retention registry nine operations classes (`registry.contract.test.ts`, `retention.test.ts`, held-report unit and integration tables); `BUNDLED_MIGRATION_TABLES` (+`operations.ops_case_signals`); the repository method count of `transaction-required.test.ts` (+4); the catalogue's subject types (+`CONTRACTOR`); the public contract's export lists; `CONFLICT_CONSTRAINTS` (+3); the schema suite (tables, columns, keys, indexes, classifications, TRUNCATE). No route, permission key, staff route or published API operation was added, so the API count pins are unchanged.

**Integration (2026-11-30, after the lead's go; database `fixora_test_ops004`, Redis db 7, through `with-int-slot.sh`).** The migration file was renamed to `0102` in the working tree for these runs only (the bundled runner refuses the `0102`/`0103` gap until FIX-ID-009 lands) and renamed back; nothing of the rename is committed.

| Suite | Result |
| --- | --- |
| `domains/operations`, whole integration package (7 files) | 86/86 pass |
| `apps/worker` `operations-intake.integration.test.ts` (real outbox, dispatcher, BullMQ, router) | 1/1 pass |
| `apps/worker` `bootstrap.integration.test.ts` (start-up retention class list pinned) | 7/7 pass |
| `apps/api` `operations-routes.integration.test.ts` and `bootstrap.integration.test.ts` | 10/10 pass |

Fixed on the way: the two audit rows of one transaction share a time, so their read order is not fixed (the test sorts them); the FIX-OPS-001 repository round-trip created two working cases of one kind about one subject, which the new key refuses (it now closes the first); the worker test clears the run's BullMQ keys before republishing (BullMQ keeps a finished job's id); the worker start-up pin lists `operations-case-signal`.

**Hand-breaks (each on a clean tree, restored with `git checkout`).**

| # | Break | Failing tests |
| --- | --- | --- |
| U1 | `NOTIFICATION_FAILED` opens a case without `escalate` | `case-signals.test.ts` |
| U2 | `SLAMonitor` flags a case with no target | both inert-run tests of `sla-jobs.test.ts` |
| 1 | inner idempotency removed (`hasSignal` skipped) | the five "received twice (and republished)" tests and the out-of-order test |
| 2 | the event appended in its own transaction, outside the command's | the five D-8 event tests and the intake atomicity test |
| 3 | no retry on `VERSION_CONFLICT` | "one conflict: the case is reloaded and the signal linked" |
| 4 | a signal links to a `RESOLVED` case (working = not `CLOSED`) | the linking test, the out-of-order test, the staff create after `RESOLVED` |
| 5 | the intake takes no subject lock | the concurrency test |
| 6 | no `OPS_CASE_ESCALATED` append | the escalate event test |
| 7 | no `OPS_CASE_CLOSED` append | the resolve-and-close event test (one event where two were expected) |

## 10. Part A2 - Phase 1 plan (2026-12-01): the timeline projection and `GetUnifiedTimeline`

**Branch:** `claude/project-thread-fid5kg` (Lane 1), after FIX-OPSW-010 and FIX-OPSW-011. Review tier HIGH. Closes the timeline half of G-OPS-004-5. The row stays IN PROGRESS: Part B (Commerce and claims signals) is still open.
**Binding:** OD-W8-18 C, lead-adopted at A as written (a projection of the registered events each domain publishes, identifiers, kinds and times only, rebuilt from the outbox if lost; detail fetched from the owning domain under OD-W8-06); invariant 4 (the timeline is a projection and never decides a command); OD-W8-06 placeholder (kinds, times and identifiers only); OD-W8-12 (no deletion while retention is open); OD-W8-05 B (no SLA target exists).

### 10.1 Facts read in code

| Item | Finding |
| --- | --- |
| Case subjects | `catalogue.ts` `SUBJECT_TYPES`: `CLAIM`, `COMPLAINT`, `CONTRACTOR`, `DIAGNOSTIC_CASE`, `NOTIFICATION`, `SERVICE_REQUEST`, `TECHNICIAN`, `WORK_ORDER` |
| Events that name a subject | 81 registered event versions of 77 types, owned by eight other domains, carry one or more of `service_request_id`, `work_order_id`, `technician_id`, `contractor_id`, `notification_id`, `diagnostic_case_id`, `complaint_id`, `claim_id` (computed from `contracts/events/registry.json`). Operations' own case events are not among them: the case shows its own history |
| Consumers | `defineEventConsumer` takes one event type per consumer; the worker composes Operations' consumers in `bootstrap.ts`; `consumeOnce` gives each consumer one marker per event |
| System actors | a consumer is a registered system actor when it acts or writes an audit row (the case intake); the Home learning projections record `recorded_by`. The timeline records no actor and no audit row |
| Retention | one deferred class per `operations` table (`retention.test.ts`, `platform/retention/src/registry.ts`) |
| SLA targets | `operations.slas` still refuses every row (OD-W8-05 B); FD-15 is unnamed |

### 10.2 Decisions

- **D-14 (sources).** The projection consumes every registered event version of another domain whose payload carries a field that names a case subject type, the field mapped to its type (`service_request_id` to `SERVICE_REQUEST`, and so on). One consumer per event type, named `ops-timeline.<domain>.<event>` from the event type (as built; the domain keeps names of different domains apart; the short prefix keeps every name inside the worker's 64-character metric label grammar, which `operations.timeline.` broke for seven sources: found by `vs-008-twin-learning.integration.test.ts`), listing that type's versions. A contract test holds the source table equal to the set computed from the registry, so a new event or version that names a subject fails the suite until it is added (or a later event is deliberately left out by a named line).
- **D-15 (row).** `operations.timeline_entries`: event id, event type, payload version, producing domain (the registry `owner` of the event type, as built; equal to the event's `producer.domain`), `occurred_at`, subject type and id, `recorded_at`. One row per event and subject it names; a null or absent subject field adds no row; a present field that is not a uuid is a malformed event (the consumer throws, the worker records the failure). No payload, no text, no actor. Append only; written with `ON CONFLICT DO NOTHING`, so a redelivery or a rebuild from the outbox changes nothing.
- **D-16 (no system actor).** The timeline consumers are not system actors: they act for nobody, write no audit row and no record of authority. Their name is the consumer marker only.
- **D-17 (query and route).** `GetUnifiedTimeline(caseId, after?, limit?)`, permission `ops-case.read` (the case read: the timeline is part of the case), reads the case's subject and answers that subject's entries oldest first by (`occurred_at`, entry id), one keyset page (default and maximum 50, `next_after` the last entry id). Not audited: identifiers only, as `GetManualActionHistory` is not. Route `GET /api/v1/manage/ops/cases/{caseId}/timeline`. An unknown case is `OPERATIONS_CASE_NOT_FOUND`. It decides nothing and offers no action (invariant 4).
- **D-18 (spec, manifest).** A dated note in `docs/04-domains/11-operations.md` records the projection's consumed events (section 10) as a read projection, not signals; the manifest lists them under a commented block.
- **D-19 (jobs).** `TimelineProjection` is the consumers (no scheduled job). `SLAMonitor` and `StaleCaseReminder` stay unscheduled: no target can exist until FD-15 is named, so scheduling them would add timers that compute nothing (G-OPS-004-5 keeps that half open, narrowed).
- **D-20 (battery).** The route joins the FIX-OPS-005 authorization matrix; the consumers join the consumer inventory.

### 10.3 Tests and hand breaks (planned)

- Domain unit: the source table equals the registry computation; each consumer's subject extraction (several subjects, null, absent, malformed).
- Integration (real PostgreSQL): each event delivered twice writes its rows once; the query's order, page and subject scoping; a case with no entries; the route's permission, the unknown case, the page bounds; the matrix row.
- Hand breaks: a source dropped from the table; a null subject written; the duplicate guard removed; another subject's entries answered; the route without the permission; order reversed.

### 10.4 Implementation record (2026-12-01)

- **Built as planned.** Migration `0135_operations-timeline.sql` (`operations.timeline_entries`, append only, unique by event and subject, ordered index by subject, `occurred_at`, `id`); retention class `operations-timeline-entry` (deferred under OD-W8-12, `INTERNAL`); `timeline-sources.ts` (77 sources over eight subject fields); `timeline-projection.ts` (one consumer per source, composed by `fixora-worker`); `timeline-repository.ts`; the query `GetUnifiedTimeline` and the route `GET /api/v1/manage/ops/cases/{caseId}/timeline` (`getOpsCaseTimeline`, key `ops-case.read`, `after` and `limit` 1 to 50); OpenAPI and the generated client; the manifest's consumed events.
- **Tests.** Domain unit 374 and integration 115 pass (timeline projection 10, repository and query 5); the api route test (paging, subject scoping, the query's checks, the unknown case) and the matrix row (15 routes) pass; the worker suite passes (120).
- **Hand breaks (all caught, then restored).** 1. a source dropped from the table: the registry-equality test fails. 2. a null subject written: the null-or-absent test fails. 3. the duplicate guard removed: the write-once test fails. 4. another subject's entries answered: the subject-scoping test fails. 5. the route declares another key: the matrix inventory fails. 6. the order reversed: the oldest-first test fails.
- **Still open.** Part B (FD-15, SLA scheduling) is unchanged; FIX-OPS-004 stays IN PROGRESS. G-OPS-004-5 keeps its job-schedule half.


## 11. Part B - Phase 1 plan and implementation record (2026-12-02): the Commerce and claims signals

**Branch:** `claude/project-thread-olg6rj` (second Operations thread; split agreed with the Operations lane thread on 2026-12-02). Review tier HIGH (three consumers that write cases, three system actors, a migration). Closes acceptance criterion 4 (criteria 1 to 3 were met by Part A1, the timeline by Part A2). The row stays IN PROGRESS for Part C (section 11.6).
**Binding:** OD-W8-14 A (every failure that ends in "a person must act" opens a case; one case per subject and kind; no threshold), OD-W8-15 A (one queue per kind "as producers exist", the payment kind included), OD-W6-08 (test money only; the case moves no money), OD-W6-16 placeholder (an open claim holds payout, which is Commerce's), OD-W8-06 A (identifiers only).

### 11.1 Facts read in code (main `cffb9548`)

| Item | Finding |
| --- | --- |
| Producers | `PAYMENT_CAPTURE_FAILED` (Commerce, `outbox-sink.ts` `CAPTURE_DECLINED`), `PAYOUT_FAILED` (Commerce, `Payout:failPayoutRelease`) and `CLAIM_OPENED` (Trust & Risk, `claim-events.ts`) are all `registered` and published on `main` |
| Payloads | capture failed: `payment_id`, `work_order_id`, `reconciliation_item_id`, `payment_state` (`CAPTURE_PENDING`; never published for an unclear call). Payout failed: `payout_id`, `payment_id`, `payee_organization_id`, `amount`, `payout_state` (`FAILED`; nothing retries it). Claim opened: `claim_id`, `work_order_id`, `service_request_id`, `incident_id`, `status` (`OPEN`) |
| Catalogue | six kinds; `PAYMENT` waited for these producers (FIX-OPS-002 D-3, migration 0101's header); `COMPLAINT_CLAIM` already allows `CLAIM` |
| Timeline | `SUBJECT_FIELDS` names eight subject fields; a test holds `SUBJECT_FIELDS` equal to the catalogue's subject types and `TIMELINE_SOURCES` equal to the registry computation |
| Manifest | already lists the three consumed constants (the requirement's own list) |

### 11.2 Decisions

| # | Decision | Alternatives rejected |
| --- | --- | --- |
| D-21 | The signals: `PAYMENT_CAPTURE_FAILED` -> `PAYMENT` about the `PAYMENT`; `PAYOUT_FAILED` -> `PAYMENT` about the `PAYOUT`; `CLAIM_OPENED` -> `COMPLAINT_CLAIM` about the `CLAIM`. None is skipped: each is already a fact that a person must act (a declined capture whose reconciliation item waits; a declined payout nothing retries; a claim only staff decide). The amount, the payee and the work order are never read | A payout case keyed by its payment (two failed payouts of one payment would share a case while each needs its own answer); a claim case keyed by its work order (a second claim on one work order would link instead of opening its own) |
| D-22 | The `PAYMENT` kind with subject types `PAYMENT` and `PAYOUT` (Commerce's record kinds, by reference; FIX-OPS-001 D-2 names "a payment" as a subject), its queue seeded by the expand migration `0139_operations-payment-queue.sql` (one reference row, `ON CONFLICT DO NOTHING`), as FIX-OPS-002 D-3 and migration 0101 foresaw. The catalogue test's guard word list drops `PAYMENT` (it named a fact about money before a payment kind existed) and adds `AMOUNT`, `DECLINE` and `HELD`, so a subject type still never names an amount, a state or a failure. `CreateOpsCaseRequest` lists the new kind and subject types (and `CONTRACTOR`, which D-13 added to the catalogue but not to the request schema). The Operations queue screen names the queue "Payments" | A `PAYOUT_FAILURE` kind of its own (OD-W8-15 A names one payment queue) |
| D-23 | Three system actors, registry version 43, `kind: consumer`, owner `operations`, key equal to the consumer name: `operations.payment-capture-failed`, `operations.payout-failed`, `operations.claim-opened`; each is the actor of the case, its signal record, its audit rows and its `OPS_CASE_CREATED`, as D-10. Version 43 is the next free on `main`; whichever of the open changes that also take 43 merges second renumbers | One shared Part B actor (the registry's norm is one per consumer) |
| D-24 | The timeline (Part A2, D-14) gains the two new subject fields, `payment_id` -> `PAYMENT` and `payout_id` -> `PAYOUT`, so a payment case shows its payment's and payout's history: the seven Commerce payment and refund sources also write a `PAYMENT` entry, and six sources join (`PAYOUT_ELIGIBLE`, `PAYOUT_HELD`, `PAYOUT_RELEASED`, `PAYOUT_PAID`, `PAYOUT_FAILED`, `RECONCILIATION_EXCEPTION_CREATED`), each listed in the manifest. Identifiers only: no amount or payee is read. Events projected before this change carry no `PAYMENT` or `PAYOUT` entries until a rebuild from the outbox (no real money has moved: OD-W6-08) | Leaving the payment case without a timeline (FIX-OPSW-008 needs "the provider and internal timeline") |
| D-25 | No route, permission, event, job or audit action is added: the intake, its audit actions and its events are Part A1's, so the FIX-OPS-005 matrix and audit inventory are unchanged; the case-intake suites iterate `CASE_SIGNALS`, so every Part B consumer runs the duplicate, republish and out-of-order cases of Part A1 and FIX-OPS-005 D-8 | |

### 11.3 Files

`domains/operations/src/contracts/events.ts` (three consumed types), `application/commands/case-signals.ts` (D-21), `domain/value-objects/catalogue.ts` (D-22), `application/commands/timeline-sources.ts` (D-24), `manifest.yaml` (five timeline sources); `platform/database/migrations/0139_operations-payment-queue.sql`; `platform/events/src/actors.ts` and `contracts/schemas/system-actors.json` (version 43); `contracts/api/openapi.yaml` and the generated contract and client (request enums); `apps/operations/src/lib/queues/filters.ts` (queue name); tests below; `docs/04-domains/11-operations.md` (dated amendment), the Wave 8 register (section 30), the requirement status line, the progress ledger.

### 11.4 Acceptance criterion 4 mapped to tests

| Criterion | Test |
| --- | --- |
| Part B consumers exist and are tested (their producers are merged) | `case-signals.test.ts` (eight signals, kinds, subjects, actors of version 43, manifest); `case-intake.integration.test.ts` (each of the eight received twice and republished opens one case, one signal record, one `OPS_CASE_CREATED`, its audit rows without the subject id; out of order per consumer, FIX-OPS-005 D-8); `apps/worker/src/operations-intake.integration.test.ts` (each of the eight through the real outbox, dispatcher, BullMQ and router, received twice: one case) |
| The payment queue exists and equals the catalogue | `catalogue.test.ts` (the queue migrations seed exactly the catalogue keys); `schema.integration.test.ts` (the seeded queue rows) |
| The payment case's timeline | `timeline-projection.test.ts` (sources equal the registry computation; a payout fact writes a `PAYMENT` and a `PAYOUT` entry and reads no amount or payee) |

### 11.5 Implementation record (2026-12-02)

- **Built as planned** (sections 11.2 and 11.3).
- **Tests.** `domains/operations` unit 392 and integration 122 pass (local PostgreSQL 16 and Redis); `apps/worker` `operations-intake` and `bootstrap` integration 8/8; `apps/api` operations and bootstrap integration suites 54/54; typecheck, lint and unit tests of the operations domain, platform events and database, worker, API, API client and Operations app pass; `contracts:validate` and `db:validate` pass; `workspace:test` passes but for `scripts/railway/spend.test.mjs`, which fails as root in a local container only.
- **Hand breaks (each on a clean tree, restored with `git checkout`).**

| # | Break | Failing tests |
| --- | --- | --- |
| B1 | `PAYOUT_FAILED` keyed by its payment | `case-signals.test.ts` (Part B subjects) |
| B2 | the payment queue seeded under another key | `catalogue.test.ts` (the queue migrations seed the catalogue keys) |
| B3 | `payout_id` dropped from the timeline's subject fields | `timeline-projection.test.ts` (registry equality, subject types, the payout fact) |
| B4 | the `CLAIM_OPENED` signal removed | `case-signals.test.ts` (the eight signals, the Part B subjects) |

- **Independent review (tier HIGH, 2026-12-02).** No blocker in the code. Medium: the row cannot be DONE while the three manual-action events of G-OPS-004-2 are unbuilt (fixed: the row stays IN PROGRESS, Part C, section 11.6). Low: the erasure item now says no lead assignment record exists; the queue-migration pin matches any `operations-*queue` file (fixed). Info: the timeline back-fill (G-OPS-004-6, recorded).
- **Still open.** Part C (section 11.6). **Not this row:** G-OPS-004-5's job-schedule half (`SLAMonitor`, `StaleCaseReminder`) stays open under FD-15; acceptance criterion 3 (no SLA target, nothing published) is met and tested, so it does not hold the row. G-OPS-004-6 (section 30 of the register) records the timeline back-fill of D-24. The requirement's hand-off item on the Operations account-erasure participant (G-OPS-001-1 option A) was never assigned to this row by the lead: founder round 31 built its reporting half elsewhere, and its erasure half stays open under G-OPS-001-1, blocking real customers rather than this row (adopted under the owner's standing rule; the owner may reopen).

### 11.6 Part C: the three manual-action events (G-OPS-004-2)

The independent HIGH review of Part B (2026-12-02, finding 1) found that Primary Flow item 1 still requires `MANUAL_ACTION_PROPOSED`, `MANUAL_ACTION_EXECUTED` and `MANUAL_ACTION_FAILED` to be registered and published. G-OPS-004-2 sent them to FIX-OPS-002 Part 2, whose record hands them back ("FIX-OPS-004 attaches the outbox rows"), and FIX-OPS-002 is DONE, so they are this row's. Part C registers the three events (schemas and examples under `contracts/events/operations/`) and appends each in the transaction of its manual-action state change, with the outbox atomicity tests of Part A1. It follows FIX-OPS-006 (#654), which changes the same manual-action commands, so the two do not collide. FIX-OPS-004 is set DONE by Part C's pull request. Decided under the owner's standing rule (the recommended option: keep the row open rather than re-home the events); the owner may reopen.

### 11.7 Part C plan and record (2026-12-02)

Branch `claude/project-thread-olg6rj-c`, built on Part B's branch (#664) after FIX-OPS-006 (#654) merged. No route, permission, migration, job or system actor. Decisions taken under the owner's standing rule (the recommended option; the owner may reopen).

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-26 | Where each event is written | `MANUAL_ACTION_PROPOSED` by `ProposeManualAction`, after its audit row, in its transaction. `MANUAL_ACTION_EXECUTED` and `MANUAL_ACTION_FAILED` by the recorded finish of `completeManualActionExecution` (the transaction that saves `SUCCEEDED`, `FAILED` or `REJECTED`), after its audit row. Authorizing and claiming the execution publish nothing: no catalogued event names them, and their audit rows record them | An event at the claim (`EXECUTING` is not an outcome; an action can stay there for a person, G-OPS-003-3) |
| D-27 | The two failed states | `MANUAL_ACTION_FAILED` for both `FAILED` (the owning domain answered a failure) and `REJECTED` (it refused the call), with `state` naming which. An action left `EXECUTING` with no answer publishes nothing | A fourth event for `REJECTED` (the catalogue has three) |
| D-28 | Payloads | `manual_action_id`, `ops_case_id`, `action_kind`, `target_type`, `target_id`, `action_version`; the proposal adds `reason_code`, `state` and `case_version`; the finish adds `state`, `execution_operation_id` and `outcome_code`. `CONFIDENTIAL`, retention class `delivered-outbox-event`, `additionalProperties: false`. Never the recorded input (FIX-OPS-006), a note or anything of the target but its type and id. Aggregate `ManualAction`; the actor is the proposer, then the executor | The recorded input in the payload (identifiers of other domains' records a consumer can read from the action) |

**Files.** `domains/operations/src/contracts/events.ts` (three identities and payload types), `application/commands/manual-action-events.ts` (builders), `application/commands/manual-action-commands.ts` (two appends); `contracts/events/operations/manual_action_{proposed,executed,failed}.v1.{schema,examples}.json`; `contracts/events/registry.json` (three entries `registered`); `contracts/events/README.md`; `docs/04-domains/11-operations.md` (dated amendment); the Wave 8 register (section 30, G-OPS-004-2); the requirement status line and the progress ledger.

**Tests.** `manual-action-events.test.ts` (each event validates against its contract through the real outbox; the recorded input never appears; an unfinished action has no finish event; a payload with an extra field is refused before any statement). `manual-action-commands.integration.test.ts` against real PostgreSQL: a proposal appends one `MANUAL_ACTION_PROPOSED` and authorizing and claiming append nothing; `APPLIED` appends `MANUAL_ACTION_EXECUTED`, `REFUSED` and `FAILED` append `MANUAL_ACTION_FAILED` with the state, no answer appends nothing; atomicity: an outbox that refuses the event rolls back the proposal (no action, the case version and audit unchanged) and the recorded finish (the action stays `EXECUTING`). `case-events.test.ts` (eight published events registered), `public.contract.test.ts` (the events entry).

**Acceptance.** Primary Flow item 1 is met for the eight events with a state change today; `SLA_AT_RISK` stays pending because no SLA target exists (OD-W8-05; acceptance criterion 3). FIX-OPS-004 is DONE with this pull request.

**Review (independent HIGH, 2026-12-02).** No critical or high finding. Applied: the finish's atomicity test also checks that its audit row rolled back, that the port was called once, and the failed path; a null case is tested. Recorded, not changed:

- A finish whose event the outbox refuses leaves the action `EXECUTING` with the owning domain's effect applied (the same as any database failure in that transaction, G-OPS-003-3). It is not reachable today: every payload field is checked upstream by the same rules as the schema (`isCode`, the kind declaration, uuids), and the unit tests pin the builders to the schemas.
- The finish's actor (its audit row, and now its event) is the executor named in the call the route builds from the claim, not a stored column. No HTTP caller can set it; storing the executor at the claim is an expand change left to G-OPS-003-3's re-ask row.
- `SLAMonitor` and `StaleCaseReminder` exist and compute nothing (Primary Flow item 4) but are not scheduled (G-OPS-004-5, FD-15), so item 5's terminal-failure record cannot occur for them yet.
- The requirement's Definition of Done names the reconciliation after merge; the owner decision of 2026-11-29 (CLAUDE.md) supersedes it: this pull request sets the row DONE.
