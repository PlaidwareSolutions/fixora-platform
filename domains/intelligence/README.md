# @fixora/domain-intelligence

Intelligence Platform domain module. Owning PostgreSQL schema: `intelligence`. Specification:
[docs/04-domains/12-intelligence.md](../../docs/04-domains/12-intelligence.md).

> Own derived analytics, experiments, metrics, model evaluations, geospatial cells, demand/supply forecasts and feature projections without becoming transactional authority.

## Status

**FIX-INT-001 (schema foundation).** Migration `0124_intelligence-foundation.sql` creates eight
tables for the entities Wave 9 uses and `intelligence.aggregate_operations`. This package holds the
aggregates, the domain-private repositories, the closed vocabularies and the stable errors, all
tested against real PostgreSQL. `GeospatialCell`, `DemandForecast`, `SupplyForecast` and
`FeatureProjection` are not built (OD-W9-16 A). There was no command, query, route, event, consumer
or job then. Those arrive with FIX-INT-002 (commands and queries) and FIX-INT-004 (events,
consumers, jobs, the consent-withdrawal deletion and the erasure participant). The plan and its
decision list are in `docs/implementation/FIX-INT-001-plan.md`.

**FIX-INT-003 (state machines and invariants).** `src/domain/state-machines/` holds the
`Projection` and `Experiment` machines as pure operations over transition tables, and invariants 1
to 6 as pure rules with stable codes. The `Forecast` machine is not built (OD-W9-16 A). No
migration, route, event or job. The plan is `docs/implementation/FIX-INT-003-plan.md`.

**FIX-INT-002 (commands and queries).** `src/application/` holds `DefineMetric`,
`RebuildProjection` and `RecordModelEvaluation` (a system command with no route) and the queries
`GetMetric`, `GetGeoDensity`, `GetDashboardProjection` and `GetModelEvaluation`, composed by
`composeIntelligenceApplication` in `src/contracts/application.ts` (the `./application` entry,
importable only from `apps/`). The metric catalogue (OD-W9-13 A) is five event-count metrics in
`src/domain/value-objects/metric-catalog.ts`, values only. Every count is withheld until the owner
names the minimum group size (`MINIMUM_GROUP_SIZE` is `null`, OD-W9-15), and every evaluation write
is refused until a consent reader is composed (OD-W9-14). `apps/api` serves six staff routes under
`/api/v1/manage/analytics`, held by `platform_admin` only, and one staff list added for the Management
screen (FIX-MGMT-011 D-2: `listAnalyticsCatalog`, `analytics.read`; the metric list and the known
projection with their recorded state, and no count). No event, consumer or job (FIX-INT-004).
The plan is `docs/implementation/FIX-INT-002-plan.md`.

**FIX-INT-004 (events, consumers and jobs).** Migration `_intelligence-evaluation-links-and-erasure.sql`
adds `intelligence.evaluation_links` and `intelligence.erasure_intents`. The domain publishes
`MODEL_EVALUATION_RECORDED` and `PROJECTION_REBUILT` (version 1, through the outbox, in the
transaction of the write) and consumes eighteen registered events with twenty consumers: eight
projection consumers (`ProjectCanonicalEvents`), seven evaluation consumers (`EvaluateModels`), the
consent withdrawal and the four ADR-0017 erasure consumers. `ComputeMetrics` and
`RebuildAnalyticsProjection` are scheduled jobs; the erasure hard-delete pass is exposed and not
scheduled. `createIntelligenceWorker` (the `./application` entry) composes all of it for
`fixora-worker`, which supplies the outbox, the live consent reader (Customer & Identity's
`getEffectiveConsent`) and the canonical event source of a rebuild (the recorded outbox rows).
What is not built, each with its reason, is in `src/contracts/events.ts` and pinned by
`src/contracts/deferred.test.ts`. The plan is `docs/implementation/FIX-INT-004-plan.md`.

## State machines

| Machine         | Moves (operation)                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EventProjection | `PENDING -> CURRENT` (`completeBuild`), `CURRENT -> STALE` (`markStale`), `STALE -> REBUILDING` (`startRebuild`), `REBUILDING -> CURRENT` (`completeRebuild`) |
| Experiment      | `DRAFT -> RUNNING` (`startExperiment`, refused for every experiment under OD-W9-11 A), `RUNNING -> PAUSED`, `PAUSED -> COMPLETED`                             |

- A state is saved only from a change an operation minted. `saveProjectionState` and
  `saveExperimentState` refuse any other change with a `TypeError`, and compare both the version
  and the state read.
- A build or rebuild becomes `CURRENT` only when the watermark is the source head read in the same
  transaction (invariant 6). Only a `CURRENT` projection is served as current (`servedAsCurrent`).
- `assignmentFor` and `variantFor` give the deterministic variant of a subject in an experiment
  version (invariant 4). The variant list and its split are an input (G-INT-001-2). No default
  split exists.
- `derivedFact`, `metricValueFor` and `stageRecordFor` refuse a derived record without its source
  events (invariant 2), a value that does not name its definition version (invariant 3), and
  merged evaluation stages (invariant 5).

## Aggregates

| Aggregate        | Tables                                  | Concurrency                                                 |
| ---------------- | --------------------------------------- | ----------------------------------------------------------- |
| EventProjection  | `event_projections`, `analytics_facts`  | `version`; facts recorded once per source event             |
| MetricDefinition | `metric_definitions`                    | append-only numbered versions of a key                      |
| MetricValue      | `metric_values`, `metric_value_sources` | recorded once per definition version, period and place      |
| Experiment       | `experiments`, `experiment_assignments` | `version`; one assignment per experiment version and person |
| ModelEvaluation  | `model_evaluations`                     | each stage written once                                     |

## Rules the schema holds

- **Analytics, never truth (invariant 1).** Nothing here is read by a transactional decision. No
  other domain imports these repositories, and the repositories name only `intelligence.*` tables.
- **Structured fields only (OD-W9-14; specification section 18).** No column is named or typed to
  hold media, a transcript, free text, contact data, an address, a location or a household. Every
  text column is an upper-case code or a closed list, held by a CHECK. No json, array or bytea
  column exists.
- **Source references (invariant 2).** A fact names its source event; a metric value names the
  events it counted; each evaluation stage names its own event; a projection names the newest
  event it applied.
- **Versioned metrics (invariant 3; OD-W9-13 A).** A definition is an append-only numbered version
  of a metric key, and a value names the version it was computed under. No target, band, colour
  or threshold exists, and no metric is seeded.
- **No minimum group size in the schema (OD-W9-15).** Values are counts per market or service
  region. Whether a count may be shown is the query layer's, once the owner names the minimum.
- **No live experiment (OD-W9-11 A).** `RUNNING` is refused (`experiments_running_gated_check`), and
  a subject is assigned only while the experiment is `RUNNING`, so no assignment exists. One
  assignment per experiment version and person, recorded once (invariant 4).
- **Separate evaluation stages (invariant 5).** The prediction, the human review, the technician
  finding and the final outcome have their own columns, each written once, each from its own
  canonical event, and none before the prediction. The confidence is `numeric(5, 4)`.
- **Rebuildable (invariant 6).** A rebuild deletes facts and metric values only while their
  projection is `REBUILDING`, and a committed value gains a source only then. The guards assume
  READ COMMITTED and refuse any other isolation level.
- **Deletion and retention (OD-W9-14, OD-W9-21).** Every table is a deferred retention class.
  Projections, definitions and experiments are never deleted. The two person-linked tables,
  `model_evaluations` and `experiment_assignments`, admit row DELETE for FIX-INT-004's withdrawal
  and erasure paths; their repositories expose that delete. Facts and metric value sources are
  pseudonymous (each names a canonical event that names a person): they are `CONFIDENTIAL`, and
  `deleteBySourceEvents` removes them by source event for the same paths, keeping metric values
  as de-identified counts. Since FIX-INT-004 the withdrawal consumer deletes at once and the
  erasure pass deletes for a cleared tombstone past its window; the pass is not scheduled until
  the runbook's gate (`docs/runbooks/account-erasure.md`).

## Boundary

- The public surface is the exports map only. `@fixora/domain-intelligence` resolves to
  `src/contracts/public.ts` (the closed vocabularies), and `@fixora/domain-intelligence/events`
  resolves to `src/contracts/events.ts` (the two published events, the consumed event types and the
  reasons for what is not built). `@fixora/domain-intelligence/application`
  resolves to `src/contracts/application.ts`, the composition root `apps/` alone imports. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported by
  another package.
- The application layer may also import `platform-audit`, `platform-auth`,
  `platform-observability` and, since FIX-INT-004, `event-types`, `platform-events`,
  `platform-idempotency`, `platform-outbox`, `platform-retention` and `platform-scheduler`;
  `boundary.test.ts` holds that list.
- No dependency on another domain package. The repositories take the caller's `Transaction`.
  `boundary.test.ts` scans the SQL text and imports.
- Other domains never write the `intelligence` schema, and this domain never writes theirs.

## Tests

- `pnpm test` runs the unit and contract tests:
  - vocabularies against the specification, the Day-4 evaluation loop and the register
  - checks and errors
  - the static column scan and the boundary scan
  - retention and transaction checks
- `pnpm test:integration` runs the schema, projection, metric, experiment and evaluation suites,
  the application suite (`src/application/commands/application.integration.test.ts`) and the
  FIX-INT-004 suites beside it: `jobs` (the projection consumers and the two jobs),
  `evaluation-consumers` and `erasure`.
  Set `DATABASE_URL` to the dedicated test database first.
