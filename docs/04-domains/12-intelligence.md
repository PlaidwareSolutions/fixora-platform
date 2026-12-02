# FIXORA
# Domain 12: Intelligence Platform
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own derived analytics, experiments, metrics, model evaluations, geospatial cells, demand/supply forecasts and feature projections without becoming transactional authority.

**Owning PostgreSQL schema:** `intelligence`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `intelligence` tables directly.

# 2. Responsibilities

The domain MUST:

- Maintain authoritative state for the entities listed below.
- Expose explicit commands and queries.
- Validate actor authorization and domain invariants.
- Invoke versioned policy where policy applies.
- Write canonical events through the transactional outbox for material state changes.
- Generate audit records for sensitive/manual/high-impact actions.
- Remain independent of client technology.
- Support later service extraction without redefining ownership.

# 3. Owned Entities

| Entity | Schema | Ownership |
|---|---|---|
| `BusinessEventProjection` | `intelligence` | Authoritative domain entity |
| `AnalyticsFact` | `intelligence` | Authoritative domain entity |
| `MetricDefinition` | `intelligence` | Authoritative domain entity |
| `MetricValue` | `intelligence` | Authoritative domain entity |
| `Experiment` | `intelligence` | Authoritative domain entity |
| `ExperimentAssignment` | `intelligence` | Authoritative domain entity |
| `ModelEvaluation` | `intelligence` | Authoritative domain entity |
| `GeospatialCell` | `intelligence` | Authoritative domain entity |
| `DemandForecast` | `intelligence` | Authoritative domain entity |
| `SupplyForecast` | `intelligence` | Authoritative domain entity |
| `FeatureProjection` | `intelligence` | Authoritative domain entity |

The Data Architecture Specification defines exact columns, keys, indexes and cross-domain reference conventions.

# 4. Aggregate Guidance

Claude SHOULD organize repositories around transactional aggregates rather than one repository per table.

Guidance:

- Keep aggregate transactions inside this domain.
- Load only data required to enforce the command's invariants.
- Cross-domain context comes through public interfaces or approved projections.
- Do not construct distributed aggregates across schemas.
- Version concurrency-sensitive aggregates.

# 5. State Machines

```text
Projection:
PENDING -> CURRENT
        -> STALE -> REBUILDING -> CURRENT

Experiment:
DRAFT -> RUNNING -> PAUSED -> COMPLETED

Forecast:
GENERATED -> ACTIVE -> SUPERSEDED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Analytics cannot mutate transactional domain truth.
2. Canonical events are the primary change feed; derived facts retain source event references.
3. Metric definitions are versioned enough to avoid silent semantic drift.
4. Experiment assignment must be deterministic/idempotent for a subject/version.
5. Model evaluation keeps prediction, review, technician outcome and final outcome separable.
6. Derived projections are rebuildable.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `DefineMetric` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordExperiment` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AssignExperimentVariant` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordModelEvaluation` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `GenerateDemandForecast` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `GenerateSupplyForecast` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RebuildProjection` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

Each command handler follows:

```text
authenticate actor
  -> authorize resource/action
  -> load aggregate
  -> validate expected version/idempotency
  -> evaluate applicable policy
  -> validate domain invariants
  -> mutate aggregate
  -> persist state + outbox in one transaction
  -> return stable result/error
```

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetMetric` | Query | Authorized projection/aggregate read |
| `GetDashboardProjection` | Query | Authorized projection/aggregate read |
| `GetExperimentAssignment` | Query | Authorized projection/aggregate read |
| `GetModelEvaluation` | Query | Authorized projection/aggregate read |
| `GetDemandForecast` | Query | Authorized projection/aggregate read |
| `GetSupplyForecast` | Query | Authorized projection/aggregate read |
| `GetGeoDensity` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `EXPERIMENT_STARTED` | v1 | Published after authoritative state change where applicable |
| `EXPERIMENT_ASSIGNED` | v1 | Published after authoritative state change where applicable |
| `EXPERIMENT_COMPLETED` | v1 | Published after authoritative state change where applicable |
| `MODEL_EVALUATION_RECORDED` | v1 | Published after authoritative state change where applicable |
| `DEMAND_FORECAST_GENERATED` | v1 | Published after authoritative state change where applicable |
| `SUPPLY_FORECAST_GENERATED` | v1 | Published after authoritative state change where applicable |
| `PROJECTION_REBUILT` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `All approved canonical business events needed for metrics/projections.`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- None required for critical transactional paths; consumes canonical events asynchronously.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `intelligence`.

Rules:

- Repository implementations live inside this domain.
- Other domains do not import these repositories.
- Use globally unique IDs for externally referenced records.
- Add `created_at`, `updated_at` where appropriate.
- Use explicit business timestamps.
- Use immutable/version records for historically significant decisions.
- Avoid universal soft-delete.
- Cross-domain IDs are references, not ownership.
- Index state/time/foreign-reference fields used by operational queries.

# 13. Concurrency and Idempotency

Commands that can be retried externally MUST accept/use an idempotency key or stable operation ID.

Concurrency-sensitive transitions MUST use one or more of:

- Aggregate version check.
- Unique constraint.
- Row-level lock.
- Compare-and-set update.
- Idempotency record.

A retry MUST return the prior committed result where safe rather than duplicate side effects.

# 14. Policy Integration

Policy evaluation is explicit and versioned.

A policy decision record SHOULD retain:

```text
policy_name
policy_version
subject/context references
decision
reason_codes
evaluated_at
```

Domain code MUST NOT scatter business/risk thresholds as ungoverned constants.

# 15. Audit Requirements

Audit material actions including:

- Privileged/manual actions.
- State overrides.
- Approvals/rejections.
- Access/eligibility/financial/risk changes where relevant.
- Policy-driven blocks and exceptions.

Audit payloads summarize change without copying unnecessary sensitive content.

# 16. Background Jobs

- `ProjectCanonicalEvents`
- `ComputeMetrics`
- `AssignExperiment`
- `EvaluateModels`
- `GenerateForecasts`
- `RebuildAnalyticsProjection`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Analytics/forecast failure continues safely and must not block diagnosis, booking, service or payment.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Analytics datasets minimize PII, enforce access and preserve data-classification/retention rules.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=intelligence
operation
request_id
correlation_id
causation_id
actor_id
market_id
aggregate_type
aggregate_id
duration_ms
result
error_code
```

Domain health metrics SHOULD include state-machine backlog, command failures, event/outbox lag and business exceptions.

# 20. Operations Integration

Automation failure that requires human resolution creates or links an `OpsCase`.

Operations may invoke approved commands but MUST NOT directly edit `intelligence` tables.

# 21. Client Mapping

The Homeowner, Technician, Operations, Contractor and Management clients consume this domain only through API/query contracts appropriate to their authorization.

No client receives repository or database semantics.

# 22. Testing Requirements

Minimum:

- State transition unit tests.
- Invariant tests.
- Authorization negative tests.
- Policy version tests.
- Idempotency tests.
- Concurrency tests for exclusive transitions.
- Repository integration tests.
- Outbox atomicity tests.
- Consumer duplicate-delivery tests.
- Failure/retry tests.
- API contract tests.

# 23. Service Extraction Readiness

Early extraction candidate when event volume, warehouse, ML/evaluation or forecasting workloads grow.

Before extraction, an ADR MUST show evidence for scale, isolation, security/compliance, team ownership, technology specialization, release independence, stable data boundary or regional need.

# 24. Claude Build Rules

Before changing this domain Claude MUST identify:

```text
aggregate
command/query
state transition
invariants
authorization
policy
persistence owner
sync dependencies
published events
consumed events
idempotency
audit
failure behavior
tests
```

Claude MUST NOT add a cross-domain repository import to make implementation easier.

# 25. Initial Definition of Done

The domain foundation is complete when:

1. Domain manifest exists.
2. Schema migrations exist.
3. Aggregate/repository interfaces exist.
4. Commands and queries use explicit DTOs.
5. State transitions are tested.
6. Canonical events are registered.
7. Outbox integration works.
8. Authorization/policy hooks exist.
9. Audit requirements are implemented.
10. Idempotency/concurrency behavior is tested.
11. Ops fallback exists for material automation failure.
12. Architecture dependency tests pass.

# Amendment 2026-12-01: FIX-INT-001 (column contract and entity readings)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and the decisions of founder round 27 (2026-11-28), when FIX-INT-001 was planned (`docs/implementation/FIX-INT-001-plan.md`, decisions D-1 to D-24). The text above is unchanged and reads together with this note. It records two kinds of content: the columns section 3 leaves to the Data Architecture Specification, and engineering decisions taken in the plan (its D-n entries, cited below). The lead may overturn those decisions; this note is not a founder decision. It adds no state, arrow, command, query or event.

- **Section 3, entities built.** `BusinessEventProjection` (`event_projections`), `AnalyticsFact`, `MetricDefinition`, `MetricValue` (with `metric_value_sources`, the events a value counted), `Experiment`, `ExperimentAssignment` and `ModelEvaluation` have tables (migration `_intelligence-foundation.sql`), with the domain's idempotency keys in `intelligence.aggregate_operations` (plan D-2).
- **Section 3, entities not built.** `GeospatialCell`, `DemandForecast`, `SupplyForecast` and `FeatureProjection` (OD-W9-16 A). Each arrives, if ever, by expand migration with its own decision (plan D-3).
- **Section 6, invariant 2 in storage.** A fact names its source event; a metric value names the events it counted; each model-evaluation stage names the event it came from; a projection names the newest event it applied (plan D-5, D-6, D-8, D-11).
- **Section 6, invariant 3 in storage.** A metric definition is an append-only numbered version of a metric key with no gap; a value names the version it was computed under and has that version's kind (a count, or a ratio of two counts). No target, band, colour or threshold is stored and no metric is seeded (OD-W9-13 A; plan D-7, D-8).
- **Section 6, invariant 4 (OD-W9-11 A).** An experiment is a numbered version of an experiment key; one assignment per experiment version and person, recorded once. `RUNNING` is refused by its own CHECK until the founder approves a live experiment, and a subject is assigned only while its experiment is `RUNNING` (plan D-4, D-9, D-10). Which variants an experiment offers is lead item G-INT-001-2.
- **Section 6, invariant 5 (OD-W9-14).** A model evaluation keeps the prediction, the human review, the technician finding and the final outcome in separate columns, each written once with its own source event (distinct from every other stage's) and an instant not before the prediction; structured fields only (codes, a confidence of four decimals at most, references), and the instant consent was read at evaluation time (plan D-11; review m-2).
- **Section 6, invariant 6.** Facts and metric values are deleted by a rebuild only while their projection is `REBUILDING`; entering `REBUILDING` clears the projection's watermark, which otherwise never moves to an earlier instant. A committed metric value gains a source only during a rebuild. The guards assume READ COMMITTED, the platform's isolation level, and refuse any other (plan D-5, D-8; review m-1, m-5).
- **Section 18 (OD-W9-14, OD-W9-15).** No column holds media, a transcript, free text, contact data, an address, a location or a household; every text column is a code or a closed list. A count is per market or service region only, and no minimum group size is stored: whether a count may be shown is FIX-INT-002's query once the owner names the minimum (plan D-14, D-24). A metric that needs distinct households is lead item G-INT-001-1.
- **Retention (OD-W9-21).** Every `intelligence` table is a deferred retention class. The person-linked tables (`model_evaluations`, `experiment_assignments`) admit row DELETE for FIX-INT-004's consent-withdrawal and erasure paths. Facts and metric value sources are pseudonymous (each names a canonical event that names a person in its producer's records): they are classified `CONFIDENTIAL` and the same paths delete them by source event, keeping metric values as de-identified counts (review M-1). Erasure is not activated for real users before these paths exist (`docs/runbooks/account-erasure.md`; plan D-15).

# Amendment 2026-12-01: FIX-INT-003 (state machine readings, proposed)

Proposed under the owner's standing delegation for specification amendments (2026-11-03) when FIX-INT-003 was planned (`docs/implementation/FIX-INT-003-plan.md`, decisions D-3 to D-6), for the lead to ratify at review. The text above is unchanged and reads together with this note. It resolves one ambiguity of the section 5 drawing by the fail-closed reading the requirement itself states, and adds no state, command, query or event.

- **Section 5, `Projection`, the indented branch.** The second line (`-> STALE -> REBUILDING -> CURRENT`) is indented under the arrow after `PENDING`, so by its column it branches from `PENDING`, and by its syntax it continues from `CURRENT`. Adopted: it continues from `CURRENT` (the requirement's own reading, "`CURRENT -> STALE -> REBUILDING -> CURRENT`"). Read from `PENDING` alone, a current projection could never become stale, against the rule that a stale projection is marked `STALE`. `PENDING -> STALE` is not admitted: a projection never built has served nothing that could go stale, so it stays `PENDING` until its first build completes. The arrow this note adds:

```text
Projection:
CURRENT -> STALE
```

- **Section 5, `Projection`, completion (invariant 6).** `PENDING -> CURRENT` and `REBUILDING -> CURRENT` happen only when the build is complete: the projection's watermark is exactly the newest source event read in the same transaction (or both are empty). An unknown source head never completes a build. A projection that is not `CURRENT` is never served as current. The completeness check is sound only because the watermark moves in source order and only after every event up to it has been applied (the projection's consumer advances it so); and a rebuild replaces the old content only if the old derived rows (facts and metric values) were cleared before `REBUILDING -> CURRENT`, since the check reads the watermark, not the derived rows.
- **Section 5, `Experiment`.** The chain as drawn and nothing more: no resume from `PAUSED`, no completion straight from `RUNNING`, no ending a `DRAFT`. Whether any of them is wanted is lead item G-INT-003-1. While OD-W9-11 A stands, the edge into `RUNNING` is refused for every experiment, since every subject is a real person.
- **Section 5, `Forecast`.** Not built (OD-W9-16 A): no table, state, operation or test exists for it.
- **Section 6, invariant 4.** The variant is a pure function of the experiment key and version, the subject and the experiment's variant list with its split, which is an input (lead item G-INT-001-2); no default split exists. Determinism per version holds while that version's variant list is fixed.

# Amendment 2026-12-01: FIX-INT-002 (commands and queries, readings)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and the decisions of founder round 27 (2026-11-28), when FIX-INT-002 was planned (`docs/implementation/FIX-INT-002-plan.md`). The text above is unchanged and reads together with this note. It records engineering decisions the lead may overturn; it is not a founder decision. It adds no state, arrow or event.

- **Commands built (section 7; no command is added).** `DefineMetric` (D-4): the next version of a metric of the catalogue in code (OD-W9-13 A: five event-count metrics, values only), nothing taken from the request but a reason and the expected version; a staff power action (OD-INT-002-01). `RebuildProjection` (D-5): `CURRENT -> STALE -> REBUILDING` or `STALE -> REBUILDING` in one transaction, which also deletes the projection's facts and metric values, so nothing old is served while FIX-INT-004 re-derives it. `RecordModelEvaluation` (D-6): a system command with no route, for FIX-INT-004's consumer; the AI training and evaluation consent is read live before every write and, with no consent reader composed (OD-W9-14), every write is refused. `RecordExperiment` and `AssignExperimentVariant` are not built (OD-W9-11 A; G-INT-001-2); `GenerateDemandForecast` and `GenerateSupplyForecast` are not built (OD-W9-16 A).
- **Queries built (section 8; no query is added).** `GetMetric`, `GetGeoDensity` (service region only), `GetDashboardProjection` and `GetModelEvaluation` (audited; never the person, no source event id). `GetExperimentAssignment`, `GetDemandForecast` and `GetSupplyForecast` are not built.
- **Section 18 (OD-W9-15).** Every count, rate or density is withheld, and stays withheld until the owner names the minimum group size **and** answers OD-INT-002-02. The primary rule is built: a value is shown only when each count it is made of reaches the minimum, and a value of a projection that is not `CURRENT` is never shown (D-6, D-7). That rule alone is not sufficient: a shown ratio reveals its complement, and a market total minus the shown regions reveals a withheld one; whether complement and secondary suppression are required is OD-INT-002-02. Whether event counts stand in for households is lead item G-INT-002-1. GetModelEvaluation carries no diagnostic case id (a join key to one household's case). **Superseded 2026-12-02** by the two amendments under "A fifth query" below: the owner named 10 and applied it to event counts.
- **Retention.** FIX-INT-002 writes no domain operation key (HTTP idempotency covers its staff commands), so the key class `intelligence-aggregate-operation` is activated by FIX-INT-004 with the first consumer that writes one (D-14).

# Amendment 2026-12-02: FIX-INT-004 (events, consumers and jobs, readings)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and the decisions of founder round 27 (2026-11-28), when FIX-INT-004 was built (`docs/implementation/FIX-INT-004-plan.md`, decisions D-1 to D-18). The text above is unchanged and reads together with this note. It records engineering decisions the lead may overturn; it is not a founder decision. It adds no state, arrow, command or query.

- **Section 9 (events published).** Two events are registered at version 1 and written to the outbox in the transaction of their state change: `MODEL_EVALUATION_RECORDED` (once per stage written; the evaluation's id, the stage, the prediction's model, prompt and rule version record ids, the instant of the write) and `PROJECTION_REBUILT` (the `REBUILDING -> CURRENT` move; the projection's id and key, the instant). A payload never names a person, a diagnostic case, a source event or the code of a stage. A first build (`PENDING -> CURRENT`) publishes nothing: section 9 names no event for it. The other five events stay `pending`: the three experiment events (OD-W9-11 A: no experiment can run) and the two forecast events (OD-W9-16 A).
- **Section 10 (events consumed).** "All approved canonical business events needed for metrics/projections" is read as a list, held in the manifest's `consumes` and in `src/contracts/events.ts`: the eight events the reviewed metric list counts (OD-W9-13 A); the seven events of the evaluation loop (invariant 5); `CONSENT_WITHDRAWN`; and the four ADR-0017 events. Only registered events, and only the fields the plan's section 3 names: a fact keeps the event's reference, constant, instant and market and nothing of its payload. Growth, Commerce, Engagement, Marketplace Supply, Home Intelligence, Operations and Ecosystem events are not consumed, because no metric of the reviewed list counts them (lead item G-INT-004-4).
- **Section 16 (jobs).** `ProjectCanonicalEvents` is eight idempotent consumers under the platform consumer runner, one per counted event type. `EvaluateModels` is seven consumers that build one evaluation record per AI analysis of a consented case, one stage per event, never merged; an event whose predecessor is absent is skipped and never misattributed. `ComputeMetrics` and `RebuildAnalyticsProjection` are scheduled jobs (every 5 minutes, at most 45 seconds a run, 200 rows a step; engineering settings). A metric value is one stored definition version, one closed UTC day and one market; a day is closed 6 hours after it ended (an engineering setting). A value is written once: an event applied after its period's value was written marks the projection `STALE`, and it is served again only after staff run `RebuildProjection` and the job has replayed the recorded events to the head of the source. `AssignExperiment` (OD-W9-11 A) and `GenerateForecasts` (OD-W9-16 A) are not built.
- **Invariant 5 and OD-W9-14 (consent).** A case is evaluated only when the person who created it holds the AI training and evaluation consent at case creation **and** at every later write: the consent is read live from Customer & Identity inside each write, under a lock on the person. A read that cannot be verified writes nothing and is retried. A withdrawal of that consent (any scope) deletes the person's evaluation records, links and the facts and value sources derived from the events those rows named, at once; metric values stay as de-identified counts. A fact holds no person, so a late delivery or a staff rebuild within the 30 days the outbox holds the event can record such a fact again (lead item G-INT-004-6). Nothing about a person who did not consent is stored (lead item G-INT-004-2).
- **Section 17 (failure).** Every consumer and job runs after the producer's commit, in a transaction of its own, on `intelligence` tables only, so no diagnosis, booking, service or payment transaction waits on or fails with it. A failing delivery is recorded in `platform.job_failures`; a failing job run ends `partial` with a stable code and is resumed by the next run. A projection that is not `CURRENT` is never served.
- **Erasure (ADR-0017; OD-W9-21 A).** Intelligence is an erasure participant: `USER_DELETION_DUE` and `ACCOUNT_ERASURE_REQUESTED` record a tombstone (`intelligence.erasure_intents`), from which nothing more is written about the person; Trust & Risk's clearance or veto is stored; the hard-delete pass deletes the person's records for a tombstone cleared and past its window, and a veto always wins. The pass is exposed and **not scheduled** (`docs/runbooks/account-erasure.md`).
- **The rebuild's source (D-6; lead item G-INT-004-1).** A rebuild replays the recorded outbox rows the platform still holds (30 days after delivery, FD-14 statement 8). History older than that is not re-derived, so a staff rebuild loses it; a durable event source is OD-W9-12's.
- **Retention (D-14).** `intelligence.evaluation_links` and `intelligence.erasure_intents` are deferred classes (OD-W9-21). No Intelligence write records a domain operation key (each is idempotent by its own key), so `intelligence-aggregate-operation` stays deferred and its table empty.

# Amendment 2026-12-02: FIX-INT-005 (the proving batteries; one reading)

- **`RebuildProjection` is a staff power action (lead item G-INT-005-3; OD-W8-24 A).** It needs a sign-in within 15 minutes, as `DefineMetric` does. FIX-INT-002 left it out because a rebuild re-derives the same content from the canonical events; that holds only while the event source still has them (30 days, G-INT-004-1), and after that a rebuild deletes history for good. Adopted by the lead under the owner's standing rule on 2026-12-02 and reported to the owner, whose list it is (ADR-0014 decision 2).
- **Proved, not changed.** The authorization matrix, rebuild equality, duplicate delivery, consent at every write, the audit trail, failure isolation and invariant 1: `docs/implementation/FIX-INT-005-plan.md`. Two limits registered: G-INT-005-1 (an event recorded behind the rebuild's watermark is counted by its own delivery, not the replay) and G-INT-005-2 (nothing bounds a rebuild step that waits on its source).

# Amendment 2026-12-02: FIX-INT-006 (the model evaluation agreement read)

- **A fifth query.** `GetModelEvaluationAgreement`: for one exact AI version set (model, prompt and rule version id), the evaluations stored, the share whose prediction outcome equals the human review's outcome among those reviewed, and the evaluations a technician confirmed. Counts only, each withheld under the minimum group size (OD-W9-15: undecided, so every figure is withheld), the agreement also when the disagreeing remainder is below it. No person, case, evaluation or event identifier; no listing of version sets. Permission `analytics.read`. Record: `docs/implementation/FIX-INT-006-plan.md`. One question registered for OD-W9-15: G-INT-006-1.
- **Amended 2026-12-02 (OD-W9-15 decided by the owner: 10, at service region or market level only).** The minimum of 10 is composed and applies to `GetModelEvaluationAgreement`, where each homeowner counts once, by their latest evaluation under the set: a figure is shown only when every group it is made of holds at least 10 homeowners (for agreement also those that did not agree), and every shown count is rounded down to a multiple of 10 (`rounded_to`), so two figures of one answer differ by no exact small number and a figure read twice changes only when its count crosses a multiple (G-INT-006-1, settled; the crossing is limit G-INT-006-2). Metric values count events and stay withheld (`minimum_group_size` null on those reads) until G-INT-002-1 is answered and OD-INT-002-02, adopted as A, is built for them. The two sentences above that say every figure is withheld until the owner names the minimum are superseded for the agreement read only. Record: `docs/implementation/OD-W9-15-minimum-group-size-record.md`.
- **Amended 2026-12-02 (G-INT-002-1 decided by the owner: yes, 10 events, rounded to tens).** The metric reads compose a minimum of 10 for event counts: a value is shown only when every count it is made of reaches 10, a ratio's remainder does too, and no service region value under a market total is below 10 (OD-INT-002-02 A, built); every shown count is rounded down to a multiple of 10. This supersedes the sentence of the amendment above that metric values stay withheld. Record: `docs/implementation/OD-W9-15-minimum-group-size-record.md` section 3.
