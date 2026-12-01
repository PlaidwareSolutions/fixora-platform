# @fixora/platform-retention

The retention registry of **FIX-DATA-007**. FD-14 statement 8 (decided 2026-11-01) sets how long Fixora keeps its technical records: delivered outbox rows 30 days, resolved failure records one year, stored HTTP idempotency keys 30 days, and consumer and webhook duplicate-check markers 30 days only once their redelivery horizon is bounded. This package holds those decisions in one source-controlled list and the contract by which each owning package expires its own rows. The implementation record is `docs/implementation/FIX-DATA-007-plan.md`.

Server-only. Nothing here deletes a row: each class's expiry statement lives in the package that owns its table (Architecture Constitution section 3).

## The registry

`RETENTION_CLASSES`, in run order (decision D2):

| Class id                 | Status   | Window                                | Owner                          | Table                          | Classification | Operation                        |
| ------------------------ | -------- | ------------------------------------- | ------------------------------ | ------------------------------ | -------------- | -------------------------------- |
| `http-idempotency-key`   | active   | 30 days from creation                 | `@fixora/platform-idempotency` | `platform.idempotency_records` | CONFIDENTIAL   | `HTTP_IDEMPOTENCY_RETENTION`     |
| `delivered-outbox-event` | active   | 30 days after delivery                | `@fixora/platform-outbox`      | `platform.outbox_events`       | CONFIDENTIAL   | `DELIVERED_OUTBOX_RETENTION`     |
| `resolved-job-failure`   | active   | one year after resolution             | `@fixora/platform-outbox`      | `platform.job_failures`        | INTERNAL       | `RESOLVED_JOB_FAILURE_RETENTION` |
| `consumer-dedupe-marker` | deferred | blocked by FIX-ID-004                 | `@fixora/platform-idempotency` | `platform.idempotency_records` | INTERNAL       |                                  |
| `webhook-receipt-marker` | deferred | blocked by the first webhook provider | `@fixora/platform-idempotency` | `platform.idempotency_records` | INTERNAL       |                                  |
| `diagnosis-raw-media`    | deferred | blocked by OD-0011-2 (FIX-DIAG-008)   | `@fixora/domain-diagnosis-ai`  | `diagnosis.media_assets`       | RESTRICTED     |                                  |

**Service Execution (FIX-SVC-001, decision D-14; FIX-SVC-002; FIX-SVC-004; FIX-SVC-006).** Fifteen classes, one per `service` table (`service-work-order` to `service-outcome` for the eleven work-order entities, `service-rejection-path-choice` for the path recorded after a rejected scope change (FIX-SVC-002, migration `_service-rejection-path-and-completion-decision.sql`), `service-scope-version-price` and `service-scope-version-price-line` for the technician-confirmed price of a scope version (FIX-SVC-006, migration `_service-scope-price.sql`; OD-W6-14 may later bear on them as financial records), and `service-aggregate-operation` for the idempotency keys), owner `@fixora/domain-service-execution`. The fourteen work-order classes are `deferred`: they wait for the period of OD-W5-11 (founder with counsel; FD-14 follow-up F-4), nothing in them is expired meanwhile, and the schema refuses DELETE on them. The key class is `active` since FIX-SVC-004 (D-12): FD-14 statement 8's 30 days, operation `SERVICE_AGGREGATE_OPERATION_RETENTION` exported by the domain and bound by `fixora-worker` (`service.aggregate_operations` is the one `service` table with no delete guard, by design).

**Commerce (FIX-COM-001, decision D-14; FIX-COM-002; FIX-COM-004).** Twenty `deferred` classes, one per `commerce` table (`commerce-payment` to `commerce-customer-payment-profile-reference` for the thirteen financial-record tables of FIX-COM-001, `commerce-provider-call-intent` for what a command asked the payment provider for (FIX-COM-002, migration `0071`), `commerce-payout-claim-hold` and `commerce-work-order-service-fact` for the records of consumed facts (FIX-COM-004 Part 1, migration `0082`), `commerce-provider-event-fact` and `commerce-provider-event-fact-amount` for the fact a verified payment webhook carried and its amount, `commerce-reconciliation-item-operation` for the operation an item of an already resolved intent is about (FIX-COM-004 Part 2, migration `0111`, provisional number), and `commerce-aggregate-operation` for the idempotency keys), owner `@fixora/domain-commerce`. The nineteen record classes wait for the periods of OD-W6-14 (counsel with a CPA; FD-14 follow-up F-3); the key class has FD-14 statement 8's 30 days decided but stays dark until FIX-COM-004 Part 2 exports its expiry operation and the worker binds it. Nothing in the `commerce` schema is expired meanwhile, and the schema refuses DELETE.

**Engagement (FIX-ENG-001, decision D-13).** Eight `deferred` classes, one per `engagement` table (`engagement-message-template`, `engagement-template-version`, `engagement-notification`, `engagement-delivery-attempt`, `engagement-preference-projection`, `engagement-suppression`, `engagement-review`, and `engagement-aggregate-operation` for the idempotency keys), owner `@fixora/domain-engagement`. The seven record classes wait for OD-W7-14 (founder with counsel; FD-14 follow-up F-4), each with its own reason (the two template classes hold no personal data but follow the notification period, because a notification names the version it rendered); the key class has FD-14 statement 8's 30 days and is **active** since FIX-ENG-004 (D-13), its operation `ENGAGEMENT_AGGREGATE_OPERATION_RETENTION` bound in `fixora-worker`. FIX-ENG-004 adds the deferred `engagement-erasure-intent` (the ADR-0017 tombstones, OD-W7-14). No engagement record is expired; the schema refuses DELETE outside the ADR-0017 account-erasure path.

**Growth (FIX-GROW-001, decision D-17).** Twelve `deferred` classes, one per `growth` table (`growth-audience-definition`, `growth-segment`, `growth-campaign`, `growth-campaign-version`, `growth-campaign-trigger`, `growth-eligibility-rule`, `growth-suppression-rule`, `growth-campaign-run`, `growth-campaign-recipient`, `growth-attribution`, `growth-lifecycle-state`, and `growth-aggregate-operation` for the idempotency keys), owner `@fixora/domain-growth`. The eleven record classes wait for OD-W9-21 (periods in the counsel marketing-and-analytics annex OD-W9-22; FD-14 follow-up F-4): nothing is deleted by a job, erasure removes the person-linked rows (recipients, attributions, lifecycle states) and keeps only de-identified counts, and the schema refuses DELETE and TRUNCATE on every entity table. No row holds a contact address, a consent or preference record (FD-14 statement 1). The Growth erasure participant is FIX-GROW-004's; until it is merged, `erasure-coverage.contract.test.ts` lists Growth as exempt and the account-erasure runbook forbids activating erasure for real users. The key class has FD-14 statement 8's 30 days and stays dark until FIX-GROW-002 exports its expiry operation and the worker binds it.

**Ecosystem (FIX-ECO-001, decision D-17; FIX-ECO-004 D-14).** Twelve classes, one per `ecosystem` table (`ecosystem-partner`, `ecosystem-partner-organization`, `ecosystem-integration`, `ecosystem-integration-credential-ref`, `ecosystem-webhook-endpoint`, `ecosystem-webhook-delivery`, `ecosystem-partner-entitlement`, `ecosystem-external-identifier`, `ecosystem-external-catalog-ref`, `ecosystem-sync-checkpoint`, `ecosystem-attention-item` since FIX-ECO-004, and `ecosystem-aggregate-operation` for the idempotency keys), owner `@fixora/domain-ecosystem`. The eleven record classes are `deferred`; they wait for OD-W10-07 (the counsel annex when a real partner exists; lead-adopted B in founder round 24): never purged by a job, deleted only through the ADR-0017 erasure path, and the schema refuses DELETE and TRUNCATE. No row names a homeowner or a property (OD-W10-04 A); staff user ids on entitlements are kept anonymous like audit actors. The Ecosystem participant (`ecosystem.erasure-held-report`, G-ECO-DEL-1 reporting half) reports these records held, under these classes, in the account-deletion run and erases nothing; the erasure half of G-ECO-DEL-1 stays open. The key class has FD-14 statement 8's 30 days and stays dark until FIX-ECO-002 exports its expiry operation and the worker binds it.

**Payment provider calls (FIX-COM-006, decision D-12).** Two `deferred` classes, `payment-provider-call` (`platform.payment_provider_calls`) and `payment-provider-call-amount` (`platform.payment_provider_call_amounts`), owner `@fixora/platform-payments`, classification CONFIDENTIAL: the provider-call record of ADR-0019 (Accepted 2026-11-25) backs the Commerce financial records, so it waits for the same OD-W6-14 periods. Nothing in it is expired meanwhile.

**Event redelivery requests (G-PLAT-EVT-REDELIVER-1, plan D-2).** One `deferred` class, `event-redelivery-request` (`platform.event_redeliveries`), owner `@fixora/platform-outbox`, classification INTERNAL: the operator's requests to re-deliver one published event to one named consumer (event id, consumer name, the requesting staff user id, instants, a status and an outcome code; no payload or reason). No period is decided, so every row is kept and nothing is purged by a job; account erasure removes nothing, because the staff user id is kept anonymous like every audit actor.

**Incidents (FIX-RISK-007, decision D-12).** One `deferred` class, `risk-incident` (`risk.incidents`), owner `@fixora/domain-trust-risk`, classification CONFIDENTIAL: the incidents staff open under OD-W5-14. It waits for OD-RISK-007-01 (founder with counsel). Nothing in it is expired meanwhile and the schema refuses DELETE; account erasure removes nothing, because an incident holds no personal content beyond the opener's internal user id, which erasure keeps anonymous like every audit row. Policy and audit records stay unregistered.

**Complaints (FIX-RISK-008, decision D-15).** Two `deferred` classes, `risk-complaint` (`risk.complaints`) and `risk-complaint-transition` (`risk.complaint_transitions`), owner `@fixora/domain-trust-risk`, classification CONFIDENTIAL: the complaints staff open under the OD-W6-15 placeholder and their step history. They wait for OD-RISK-008-03 (founder with counsel). Nothing in them is expired meanwhile and the schema refuses DELETE; account erasure removes nothing, because a complaint and its steps hold no personal content beyond actors' internal user ids, which erasure keeps anonymous like every audit row. The incident and complaint records are the only `risk` tables in the registry.

**Contact addresses (FIX-ID-008, decision D-10).** One `deferred` class, `identity-contact-address` (`identity.contact_addresses`), owner `@fixora/domain-customer-identity`, classification CONFIDENTIAL: a user's own email address for delivery. How long it may be kept is OD-W7-14 (founder with counsel); until then nothing expires it. Its only removal is the account erasure (`EraseUserPersonalData` under ADR-0017), which is not a retention period.

**Staff role-change proposals (FIX-ID-009).** One `deferred` class, `identity-role-change-request` (`identity.role_change_requests`), owner `@fixora/domain-customer-identity`, classification CONFIDENTIAL: who proposed and who approved or declined each staff role change (OD-W8-04 B), by internal id, with no free text. No period is named; it waits for the Customer & Identity per-table retention pass (G-ID-RET-1). Nothing in it is expired meanwhile and the schema refuses DELETE and TRUNCATE; account erasure removes nothing, because a request holds no personal content beyond internal user ids (FD-14 statements 2 and 3).

**Claims (FIX-RISK-009, decision D-14).** Three `deferred` classes, `risk-claim` (`risk.claims`), `risk-claim-evidence` (`risk.claim_evidence`) and `risk-claim-transition` (`risk.claim_transitions`), owner `@fixora/domain-trust-risk`, classification CONFIDENTIAL: the claims staff open under the OD-W6-16 placeholder, their evidence references and their steps. They wait for OD-W6-14 (counsel with a CPA). Nothing in them is expired meanwhile and the schema refuses DELETE; account erasure removes nothing, because a claim holds references, governed codes, instants and internal user ids only.

**Operations (FIX-OPS-001, decision D-13; FIX-OPS-004 Part A1).** Nine `deferred` classes, one per `operations` table (`operations-queue`, `operations-case`, `operations-assignment`, `operations-escalation`, `operations-internal-note` (RESTRICTED), `operations-manual-action`, `operations-sla`, `operations-runbook-reference`, and since FIX-OPS-004 `operations-case-signal`), owner `@fixora/domain-operations`, blocked by OD-W8-12 (founder with counsel; founder round 23 decided a deferred class for every operations table and named no period). Nothing in the `operations` schema is expired meanwhile, and the schema refuses DELETE. The Operations participant (`operations.erasure-held-report`, G-OPS-001-1 reporting half) reports these records held, under these classes, in the account-deletion run and erases nothing; the erasure half of G-OPS-001-1 stays open.

**Marketplace Supply (G-SUP-DEL-1, found 2026-11-29).** Twenty-one `deferred` classes, one per `supply` table that shipped since Wave 3 (migrations 0029, 0031, 0033 and 0038) without a class; with the active `supply-aggregate-operation` every `supply` table now has exactly one class, owner `@fixora/domain-marketplace-supply`. The licence, insurance and background-check records (`supply-credential`, `supply-license`, `supply-insurance-policy`, `supply-background-check`, `supply-evidence-object`, all RESTRICTED) are blocked by OD-W3-09 (founder with counsel, counsel annex A-4); every other Supply record (`supply-trade`, `supply-skill`, `supply-contractor`, `supply-technician`, `supply-service-profile`, `supply-technician-skill`, `supply-equipment-expertise`, `supply-job-preference`, `supply-minimum-ticket`, `supply-availability`, `supply-training-record` (RESTRICTED), `supply-service-zone`, `supply-manual-confirmation`, `supply-eligibility-recalculation-request`, `supply-eligibility-decision`, `supply-contractor-agreement-acceptance`) by OD-SUP-RET-01 (Wave 3 register). No retention job purges them and an account erasure erases nothing in them; the Marketplace Supply participant (`marketplace-supply.erasure-held-report`, G-SUP-DEL-1 reporting half) reports every `supply` table held under its class in the account-deletion run, and the erasure half of G-SUP-DEL-1 stays open. Each reason states what is true of its table: a trigger refuses DELETE only on `supply.trades`, `supply.skills` and `supply.contractor_agreement_acceptances` (elsewhere no trigger refuses DELETE, although an in-schema foreign key may still refuse deleting a parent while child rows exist), and the domain's own commands replace a technician's skills, equipment expertise, job preferences, minimum tickets and availability, and a contractor's or technician's service zones, by deleting the previous set.

**Fulfillment records (G-FUL-DEL-1, registered 2026-11-29).** Eleven `deferred` classes, one per `fulfillment` table except the operation keys (`fulfillment-service-request`, `fulfillment-request-availability-window`, `fulfillment-match-candidate`, `fulfillment-job-offer`, `fulfillment-decision`, `fulfillment-assignment`, `fulfillment-dispatch-attempt`, `fulfillment-appointment`, `fulfillment-appointment-reschedule`, `fulfillment-eta-record`, `fulfillment-technician-operational-location` (RESTRICTED)), owner `@fixora/domain-marketplace-fulfillment`, blocked by OD-FUL-RET-01 (founder with counsel; the ETA records and positions also by OD-W4-06 and OD-W4-05, option A for the alpha: nothing is written to them). These tables had shipped since Wave 4 (migrations 0041, 0042, 0047) without a class. Nothing is expired meanwhile. Each reason states exactly what the schema refuses: DELETE and TRUNCATE on the aggregate roots, UPDATE, DELETE and TRUNCATE on the append-only records, UPDATE only on `fulfillment.eta_records`, and nothing on `fulfillment.technician_operational_locations`. `src/table-coverage.contract.test.ts` now requires a class for every table of every domain schema, with a list, by gap, of the tables that had none on 2026-11-29.

The table above is the FIX-DATA-007 set; the registry in `src/registry.ts` is the complete, current list (it also holds the Supply and Fulfillment operation-key classes and `identity-privacy-export`). Every active class cites the founder decision that sets its window (`FD-14 statement 8`, or founder round 15 for `identity-privacy-export`) and quotes the words that set its window (`sourceText`); the contract suite checks the quote against the decision record. A deferred class carries its `reason` and `blockedBy`, has no window and no operation, and is never run. Unpublished and parked outbox rows, open failure records, audit records (FD-14 F-3) and policy records (OD-0010-2) are not registered and never expire here.

A class id is lower-case kebab-case of at most 64 characters. It is also the audit resource type of the job's records, the metric label `data_class` and the `job_id` of the job's failure record. Since FIX-HOME-004 (D9) every registered event of `contracts/events/registry.json` names a class id as its `retention_class`; `src/event-registry.test.ts` holds the two registries together (an unknown class, or a class renamed here, fails there).

**Changing a window** needs a founder decision and a reviewed change to `src/registry.ts` that cites it. No window is a code constant elsewhere, no window lives in SQL, and none comes from configuration. **Adding a class** (for example raw diagnosis media, FD-14 statement 5, Wave 2) is a registry entry plus the owner's operation and the deployable's binding; the job does not change.

### The `identity-privacy-export` class (FIX-ID-006 Part C, founder round 15)

Active since 2026-11-23 with a window of 7 days after `ready_at`. Its operation deletes no row: `deleted` in the job's audit row and the `retention.rows.expired` counter is the number of `READY` export requests marked `EXPIRED`. The stored files are deleted afterwards by the worker's `privacy-export-cleanup` job, which writes its own audit row per request (`identity.export.objects_deleted`). The row itself is kept (ids, states and instants only).

### The `diagnosis-raw-media` class (FIX-DIAG-008, ADR-0017)

Raw diagnosis video and audio are deleted one year after the job closes (FD-14 statement 5), unless a legal or claim hold applies. The class is registered **deferred**, blocked by OD-0011-2, and is activated by a reviewed registry change (window `{ years: 1 }`, source FD-14 statement 5, its operation bound in `fixora-worker`) together with the owner's first activation of a `trust-risk.deletion-veto-window` policy version. Until then nothing in any real environment is marked or deleted. Its operation (`createDiagnosisRawMediaRetention` in `@fixora/domain-diagnosis-ai/application`) is **phase 1 of the two-phase protocol only**: `expire` records deletion _intents_ (tombstones) and returns `{ deleted }` as the number of **intents recorded**, never of objects deleted; the job's audit record for this class (`retention.expire`, resource type `diagnosis-raw-media`) therefore says "intents recorded" in the same field. Objects and rows are removed only by the Diagnosis hard-delete pass, after Trust & Risk clears the intent past the veto window (a policy value, not a registry window). Photos, key frames and processed outputs are not in this class: they are kept with the home record and go on account deletion.

## Validation

`validateRetentionRegistry(registry)` and `validateRetentionBindings(registry, bindings)` return findings, codes only, each naming the class by id (or by position when the id itself is invalid), never a value:

| Code                                | When                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `RETENTION_CLASS_ID_INVALID`        | the id is not lower-case kebab-case of at most 64 characters            |
| `RETENTION_CLASS_DUPLICATE`         | two classes share an id                                                 |
| `RETENTION_STATUS_INVALID`          | the status is neither `active` nor `deferred`                           |
| `RETENTION_OWNER_MISSING`           | the owner or the table is blank                                         |
| `RETENTION_CLASSIFICATION_INVALID`  | not PUBLIC, INTERNAL, CONFIDENTIAL or RESTRICTED (Data Architecture §9) |
| `RETENTION_SOURCE_MISSING`          | an active class without its deciding source or quoted words             |
| `RETENTION_OPERATION_MISSING`       | an active class without the export name of its operation                |
| `RETENTION_WINDOW_INVALID`          | not exactly `{ days: n }` (1 to 36,500) or `{ years: n }` (1 to 100)    |
| `RETENTION_DEFERRED_REASON_MISSING` | a deferred class without its reason or blocking decision                |
| `RETENTION_OPERATION_UNBOUND`       | an active class the deployable binds to no operation                    |
| `RETENTION_BINDING_UNKNOWN`         | a binding for a deferred class or for no class                          |

The worker refuses to start on any finding.

## Reading a window

A window is applied in UTC on the database clock (decision D3): `cutoff = (asOf AT TIME ZONE 'UTC' - make_interval(years, days)) AT TIME ZONE 'UTC'`. Thirty days is therefore exactly 720 hours whatever the session time zone, and one year is the calendar year in UTC: a record resolved on 29 February 2024 at 10:00 is kept on 28 February 2025 at 23:59 and expires from 1 March 2025 at 00:00 (kept 366 days).

- `windowParams(window)` gives the `{ years, days }` bind parameters every window statement uses, so owners never write a window into SQL.
- `readRetentionCutoff(tx, window, asOf?)` reads `asOf` (the transaction's `now()` unless a fixed instant is given) and the cutoff in one statement.
- `describeWindow(window)` gives plain text such as `30 days` or `1 year`.

A `Date` carries milliseconds and PostgreSQL microseconds, so a cutoff passed through JavaScript is at most one millisecond earlier than the database's: a row is never deleted before its window ends, and a row at the exact boundary waits for the next batch.

## The operation contract

`RetentionOperation` (decision D4) is what an owning package implements and a deployable binds by class id:

- `expire(tx, { actor, asOf, cutoff, batchSize })` refuses any actor but the system actor `retention-expiry` (ADR-0012 registry; `RETENTION_EXPIRY_ACTOR_KEY`) with a `TypeError` before any statement, then deletes at most `batchSize` rows (1 to `MAX_RETENTION_BATCH_SIZE`, 10,000) past the cutoff in the caller's transaction through an index, skipping rows another transaction holds, and returns `{ deleted }`. It writes no log and returns no identifier. Running it twice with the same cutoff deletes nothing the second time.
- `oldestOverdue(tx, { asOf, cutoff })` returns when the oldest row still past its window became due, or `null`.

`@fixora/platform-outbox` restates the shape structurally (`ExpiryOperation`) rather than importing it, because this package will record the job's failures through that one.

## The expiry job (decisions D9, D16)

`createRetentionExpiryJob({ database, logger, telemetry, settings, bindings, registry? })` returns the `ScheduledJob` named `retention-expiry` that `@fixora/platform-scheduler` runs in `fixora-worker`. Creating it validates the registry, the deployable's bindings and the batch budget, and throws a `RetentionRegistryError` carrying every finding (codes and class ids only) when any is found, so the worker refuses to start.

One run:

1. takes the active classes in registry order; deferred classes are never run;
2. gives each class `floor(remaining batch budget / classes still to run)` batches: the run never executes more than `RETENTION_EXPIRY_MAX_BATCHES_PER_RUN` batches over all classes, every class gets at least one, and a share a class does not use passes to the classes after it;
3. runs each batch in **one transaction**: read `asOf` and the cutoff on the database clock (`readRetentionCutoff`), call the owner's `expire` as the system actor `retention-expiry` with `RETENTION_EXPIRY_BATCH_SIZE`, and, only when it deleted rows, write **one audit record** through `recordAuditEvent` in the same transaction: actor `system` / `retention-expiry`, action `retention.expire`, resource `{ type: <class id>, id: <run correlation id> }`, after-summary `{ deleted, cutoff, window, source }`. No row key, identifier or payload is ever recorded, logged or labelled. A run that deletes nothing writes no audit record;
4. stops a class on a batch shorter than the batch size (drained), at the end of its share (`limited`; the next run continues), at the run bound or on the stop signal (between batches, never inside one);
5. reads `oldestOverdue` and sets `retention.overdue.oldest_age` for the class (0 when nothing is overdue);
6. on a class whose batch throws: the transaction rolls back with its audit record; the class is recorded `failed` with the stable code (`AppError.code`, otherwise `UNKNOWN`), counted in `retention.class.failures`, logged once at `warn`, and a `platform.job_failures` record is opened or updated through `recordJobFailure` (`job_type` `retention-expiry`, `job_id` the class id, `attempt_count` the consecutive failures counted in this process, reset on success and on restart; `first_failed_at` and `last_failed_at` stay authoritative), in its own transaction; the run continues with the next class;
7. on a class that completes: `resolveJobFailure` closes its open failure record, if any.

The run is `succeeded` when every class completed (a class that used its whole share included), `partial` when some failed, `failed` when all failed, and `interrupted` when the run bound or the stop signal ended it (the classes not reached are `not_run`). Its summary, stored by the scheduler in `platform.scheduled_jobs.last_summary`, is `{ batches, deleted, classes: [{ data_class, outcome, batches, deleted, limited, error_code? }] }` in run order.

The job, not the owner's operation, sends the audit insert (decision D16): one implementation for every class, so no class can omit or duplicate its record, and the owner packages need no dependency on `@fixora/platform-audit`. The first domain class (Wave 2) checks this against the FIX-ID-002 transaction helper.

## Configuration (decision D10)

Section `retention_expiry` (`retentionExpirySection`, owner FIX-DATA-007), composed by `fixora-worker` only. All four are required with no default and none is secret:

| Variable                               | Bounds                       | Meaning                                                            |
| -------------------------------------- | ---------------------------- | ------------------------------------------------------------------ |
| `RETENTION_EXPIRY_INTERVAL_MS`         | 60,000 to 86,400,000         | from the end of one run to the start of the next (at most one day) |
| `RETENTION_EXPIRY_BATCH_SIZE`          | 1 to 10,000                  | most rows one batch deletes                                        |
| `RETENTION_EXPIRY_MAX_BATCHES_PER_RUN` | 1 to 100,000                 | most batches one run executes over all classes                     |
| `RETENTION_EXPIRY_RUN_BOUND_MS`        | 1,000 and below the interval | longest one run continues; the scheduler's lease lasts twice this  |

`retentionExpirySettingsFrom(config)` refuses a run bound not shorter than the interval with a `ConfigError` naming `RETENTION_EXPIRY_RUN_BOUND_MS`, never a value. A batch limit below the number of active classes is the registry finding `RETENTION_BATCH_LIMIT_BELOW_CLASSES`. They are engineering values, not founder thresholds; no variable can disable a class or change a window. While the budget suffices, a row is deleted at most one interval plus one run bound after its window ends.

## Metrics (decision D11)

| Name                           | Kind    | Unit | Labels                     | Meaning                                                               |
| ------------------------------ | ------- | ---- | -------------------------- | --------------------------------------------------------------------- |
| `retention.rows.expired`       | counter | `1`  | `data_class`               | rows deleted in committed batches                                     |
| `retention.class.failures`     | counter | `1`  | `data_class`, `error_code` | classes whose expiry failed in a run                                  |
| `retention.overdue.oldest_age` | gauge   | `ms` | `data_class`               | how long the oldest row still past its window has been due; 0 if none |

The scheduler adds `scheduler.ticks.skipped`, `scheduler.run.duration` and `scheduler.last_success.age` for the job `retention-expiry`. No threshold lives in code (OD-DATA-007-01).

## Boundaries

- The worker's bindings, its start-up refusal output and its configuration on Railway arrive with the last part of FIX-DATA-007 in `fixora-worker`.
- No hold mechanism: a class whose data can be under a legal or claim hold checks the hold inside its own operation (FD-14 F-6, Trust & Risk). No Wave 1 class is holdable (ADR-0011).
- Audit records are never expired here (FD-14 F-3); the job only writes them.
- Redis holds no record of what was deleted or when.
