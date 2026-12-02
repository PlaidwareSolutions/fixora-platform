# FIX-GROW-004 Part A - Implementation Record (Growth: canonical events, consumers and jobs)

**Requirement:** `docs/requirements/wave-9/FIX-GROW-004.md` (READY). Wave 9, sequence 07 of 16, P0, owner `growth`. **Part A only** (primary flow steps 1 to 3 and step 5); Part B (step 4, the send outcome from Engagement) is the named follow-up after FIX-ENG-007 and is not built here.
**Review tier:** **HIGH** for the authorization, audit and application-layer parts (new system actors acting on people's recipients, an ADR-0017 erasure participant with relaxed delete guards, a CONFIDENTIAL event naming a person, a Trust & Risk allowlist change); **STANDARD** for the schema and event contracts.
**Branch:** `req/FIX-GROW-004-partA`, from `origin/main` at `875a43fa`. Not pushed; no pull request. Migration `0130_growth-events-and-erasure.sql` (the next free number on `origin/main`, which ends at `0129`; renumbered from `0129` at merge); system-actor registry version 40 (after 39). Both are renumbered by the lead at merge if another lane takes them first.
**Binding:** founder round 27 (OD-W9-04 (i), OD-W9-06, OD-W9-07, OD-W9-08 A, OD-W9-21 A, OD-W9-22 A); deferred with fail-closed placeholders OD-W9-05, OD-W9-10, OD-W9-23; lead-adopted OD-W9-24 A, OD-W9-26 A; FIX-GROW-001 D-1 to D-26, FIX-GROW-003 D-1 to D-14, FIX-GROW-002 D-1 to D-17 and its section 7 hand-offs; the FIX-ENG-004 house pattern (strict payloads, outbox in the state change's transaction, `consumeOnce`, registered actors, derived operation ids, `deferred.ts`, the ADR-0017 participant that follows the account's intent); the interface agreed with Engagement on 2026-12-01 (FIX-ENG-007 plan draft I-1); ADR-0010, ADR-0011 (S2 to S6, P1), ADR-0012 (R4, R7), ADR-0017; FD-14 statements 1 to 3 and 8.

## 1. Check before building (facts read on `origin/main` at `875a43fa`)

| Source | Finding |
| --- | --- |
| Registry | The ten Growth events of section 9 are `pending` (no schema). Consumed and registered: `CONSENT_WITHDRAWN`, `COMMUNICATION_PREFERENCE_CHANGED`, `USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED`/`_VETOED`, `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `WORK_COMPLETED`. `MAINTENANCE_DUE`, `WARRANTY_EXPIRING` and `REVIEW_SUBMITTED` have no Growth-usable producer (W9-C12) |
| Commands (FIX-GROW-002) | Staff commands run in the route's transaction and write no event ("FIX-GROW-004 adds the outbox rows"). `EvaluateRecipient` and `RequestCampaignSend` are system commands, idempotent by state (no `aggregate_operations` key). `RequestCampaignSend` is refused before any port read while the consent-read freshness bound is undecided (G-GROW-003-1), so on `main` no recipient can reach `SEND_REQUESTED` |
| `sendRequestFor` | Returns campaign, run, recipient, user and property ids; no `campaign_type` |
| Recipients | Created by `createRecipient` (idempotent per run and user). **No Home Intelligence operation lists the properties (and their owners) of a service region**, so no source of candidates exists on `main` (decision D-9) |
| Frequency | Trust & Risk declares no `growth.promotional-frequency`; the API adapter reads `POLICY_NOT_DECLARED` as undecided. A declared definition is **frozen from its first merge** (`ARCH_POLICY_DEFINITION_SNAPSHOT` and the history check): its parameters, reasons and logic can never change (decision D-11) |
| `EVALUATE_SYSTEM_ACTOR_KEYS` | `trust-risk.compliance-requirements`, `fulfillment.matching-job` |
| Retention | `growth-aggregate-operation` deferred, blocked by FIX-GROW-004; every other `growth` class deferred by OD-W9-21 |
| Erasure | `erasure-coverage.contract.test.ts` lists `growth` as `exempt` until this row's participant; the runbook: "Do not activate erasure for real users before FIX-GROW-004's participant is merged" |
| Engagement | Its deferred list hands `CAMPAIGN_SEND_REQUESTED` on to Growth (FIX-ENG-004 H-2); FIX-ENG-007 consumes it |
| Claude prompt | None for Wave 9 |

Nothing stops the work. **No ADR:** no technology, deployable, queue or vendor; the erasure participant follows ADR-0017 exactly as FIX-ENG-004 D-12 does; the port graph stays acyclic (Growth calls Customer & Identity, Home Intelligence, Trust & Risk; none calls Growth).

## 2. Scope

| In Part A | Not in Part A (reason pinned by `domains/growth/src/contracts/deferred.test.ts`) |
| --- | --- |
| **Events published (6, v1):** `CAMPAIGN_CREATED`, `CAMPAIGN_SCHEDULED`, `CAMPAIGN_RUN_STARTED`, `CAMPAIGN_RECIPIENT_ELIGIBLE`, `CAMPAIGN_RECIPIENT_SUPPRESSED`, `CAMPAIGN_SEND_REQUESTED` | `CAMPAIGN_CONVERTED` (OD-W9-10 deferred: `RecordCampaignConversion` is refused, no conversion exists to announce); `LIFECYCLE_STATE_CHANGED` (OD-W9-26 A names states but no derivation rule; `UpdateLifecycleState` is refused, FIX-GROW-002 D-13); `OFFER_CREATED` (OD-W9-08 A); `TECHNICIAN_CAPACITY_OPPORTUNITY_CREATED` (OD-W9-04 (i), FD-12). Each stays `pending` |
| **Consumers (6):** `CONSENT_WITHDRAWN`, `COMMUNICATION_PREFERENCE_CHANGED` (A-2: a pending recipient is suppressed); `USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED`, `TRUST_RISK_DELETION_VETOED` (the ADR-0017 participant) | `MAINTENANCE_DUE`, `WARRANTY_EXPIRING` (no producer: OD-W7-05, FD-13); `REVIEW_SUBMITTED` (refused until OD-ENG-001-01; no campaign uses it); `DIAGNOSTIC_RESULT_READY` (campaign (ii) needs a founder wait, OD-W9-04); `TECHNICIAN_AVAILABILITY_CHANGED` (capacity, OD-W9-04, FD-12); `WORK_COMPLETED` (the attribution fact needs a `SENT` recipient, which only Part B produces: with `AttributionProjection`, Part B) |
| **Jobs (2 scheduled + 1 pass):** `EvaluateCampaignAudience`, `ProcessCampaignRecipients`; the erasure hard-delete pass (exposed, not scheduled) | `CapacityDemandScan` (OD-W9-04); `AttributionProjection` (no `SENT` recipient before Part B; OD-W9-10 placeholder "facts only" applies when it is built); `LifecycleRecalculation` (OD-W9-26: no derivation rule) |
| Activation of `growth-aggregate-operation`; the erasure participant over recipients, attributions, lifecycle states and the staff columns; the job actors in `EVALUATE_SYSTEM_ACTOR_KEYS`; `campaign_type` in `sendRequestFor` | Part B (`SENT`/`FAILED` from Engagement); declaring `growth.promotional-frequency` (D-11); a candidate source (D-9) |

## 3. Events published (version 1, strict)

Identity `fixora.growth.<constant lower-case>`, producer `growth`, `market_id` `null` (a campaign names no market), `causation_id` `null` in the builder (the outbox takes it from the unit of work). Every payload is `additionalProperties: false`, every field required: identifiers, closed codes and instants. **Never** a contact address, a consent or preference snapshot, a channel, a template, wording, a locale, quiet hours, a frequency figure, a segment value or a display name (invariant 1; `assertNoDeliveryDetail` runs on every payload). Retention class `delivered-outbox-event` for all.

| Event | Written in the transaction of | Payload | PII |
| --- | --- | --- | --- |
| `CAMPAIGN_CREATED` | `CreateCampaign` | campaign_id, campaign_type, created_at | INTERNAL |
| `CAMPAIGN_SCHEDULED` | `ScheduleCampaign` (the approval; the run created) | campaign_id, campaign_type, campaign_version_id, campaign_run_id, scheduled_for, approved_at | INTERNAL |
| `CAMPAIGN_RUN_STARTED` | `StartCampaignRun` | campaign_id, campaign_type, campaign_version_id, campaign_run_id, started_at | INTERNAL |
| `CAMPAIGN_RECIPIENT_ELIGIBLE` | `EvaluateRecipient` (`markEligible`) | campaign_recipient_id, campaign_id, campaign_run_id, eligible_at | INTERNAL (a Growth id; no person named) |
| `CAMPAIGN_RECIPIENT_SUPPRESSED` | `EvaluateRecipient`, `RequestCampaignSend` (`suppressRecipient`) and the three suppressing consumers | campaign_recipient_id, campaign_id, campaign_run_id, reason_code (the closed suppression reasons), suppressed_at | CONFIDENTIAL (consent-status evidence of a person, by a Growth id) |
| `CAMPAIGN_SEND_REQUESTED` | `RequestCampaignSend` (`requestSend`) | **exactly the agreed I-1:** campaign_recipient_id, campaign_id, campaign_run_id, recipient_user_id, property_id (nullable), campaign_type (`SEASONAL_MAINTENANCE_REMINDER`), requested_at | CONFIDENTIAL (names a person) |

**Records with no event** (one table, `EVENT_OF_RECORD`; a record absent from it is a `TypeError`): `markIneligible` (section 9 names none), `pauseCampaign`, `completeCampaign`, `validateCampaign`, `cancelCampaign` (none named), `recordSent`/`recordSendFailure` (Part B decides; none named today), `recordConversion` (**undecided**: refuses, the requirement deciding OD-W9-10 must choose its event).

## 4. Decisions

Each stays inside the delegated boundary; the lead may overturn any.

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | What is registered | The six events of section 3, each with schema, examples, `pii_classification` and retention class in `contracts/events/registry.json`; the four others stay `pending` with their reasons pinned | Registering `CAMPAIGN_CONVERTED` and `LIFECYCLE_STATE_CHANGED` now (their payloads depend on OD-W9-10 and on a lifecycle derivation rule that are undecided; a registered contract is hard to change; FIX-ENG-004 left `REVIEW_SUBMITTED` pending for the same reason) |
| D-2 | Where events are built | Pure builders in `growth-events.ts` from the rows as saved, called by the commands inside their transaction right after the save, through one `recordEvents(runtime, tx, records)` writer that looks each record up in `EVENT_OF_RECORD`; the outbox validates the envelope against the registered schema before any statement; a failing append is never caught (the state change rolls back) | Building events in each command ad hoc (no single table to prove complete) |
| D-3 | Outbox required | `composeGrowthApplication` takes a required `outbox` (a `TypeError` otherwise); `apps/api` passes the bootstrap's outbox | An optional outbox (a composition could silently drop events) |
| D-4 | `CAMPAIGN_SEND_REQUESTED` (H-1 of FIX-ENG-007) | `sendRequestFor(recipient, run, campaign)` gains `campaignType` (the campaign's, checked against the run); the event payload is built from it alone plus `requested_at` = the recipient's `state_changed_at`, one per recipient, in the `RequestCampaignSend` transaction; `assertNoDeliveryDetail` holds | Copying the recipient row into the payload (anything beyond I-1 is refused by the strict schema) |
| D-5 | Suppressing pending recipients on a person's events (A-2; AC-3) | A pure operation `suppressOnContactEvent(recipient, cause)` mints the existing `suppressRecipient` move (`CANDIDATE`/`ELIGIBLE` -> `SUPPRESSED`; no new arrow) with the reason the cause fixes: `CONSENT_WITHDRAWN` (consent type `marketing` only) -> `CONSENT_NOT_GRANTED`; `COMMUNICATION_PREFERENCE_CHANGED` (topic `marketing`, `enabled: false`, any channel) -> `PREFERENCE_OPTED_OUT`; `USER_DELETION_DUE` -> `ERASURE_REQUESTED` (a new closed reason). Every pending recipient of the person, in every campaign, in the consumer's transaction, each saved by compare-and-set with its `CAMPAIGN_RECIPIENT_SUPPRESSED` event. `SEND_REQUESTED` and later are not touched (no arrow; Engagement rechecks at delivery). Anything else (another consent type, a topic, an enable) is acknowledged with no write | Waiting for the next recheck only (an `ELIGIBLE` recipient would sit with a withdrawn consent until the send recheck; A-2 asks for suppression); suppressing only on the campaign's own channel (Growth reads the channel from the audience; disabling marketing anywhere is the stricter reading) |
| D-6 | Ordering and duplicates | The platform marker (`consumeOnce`) plus idempotency by state: a duplicate finds no pending recipient. Out of order: a withdrawal arriving after a later re-grant still suppresses (`SUPPRESSED` is terminal; the stricter outcome, less contact); a withdrawal for a person with no recipient writes nothing, and the person's later evaluation reads consent live (invariant 2); an erasure decision ahead of its request is the retryable `GROWTH_ERASURE_OUT_OF_ORDER` | Comparing event instants per person (no projection is kept: consent is read live, FD-14 statement 1) |
| D-7 | Erasure participant (ADR-0017; OD-W9-21 A placeholder) | As FIX-ENG-004 D-12: Growth follows the **account's** intent. `growth.erasure_intents` tombstone (`REQUESTED`, `CLEARED`, `VETOED`, `DELETED`; guards copied from `0066`); `USER_DELETION_DUE` opens it **and suppresses the person's pending recipients at once** (D-5); `ACCOUNT_ERASURE_REQUESTED` links it; `TRUST_RISK_DELETION_CLEARED`/`_VETOED` for `source_domain = customer-identity` store the answer; `runErasureHardDeletePass` (actor `growth.erasure-hard-delete`; exposed, **not scheduled**, the Engagement runbook gate) deletes, for a CLEARED tombstone past its window, the person's attributions, campaign recipients and lifecycle state, then marks it `DELETED`; the database admits those deletes only then (`growth.reject_delete_unless_erased`). Once a tombstone exists, the audience job creates no recipient for the person. The pass re-sweeps people erased within the consumer redelivery horizon (FIX-ENG-004 review M-3) | Deleting on `USER_DELETION_DUE` (check-then-act, ADR-0017); a Growth intent event (not catalogued) |
| D-8 | The staff columns (FIX-GROW-002 hand-off) | `created_by_user_id` (campaigns, versions, audience definitions, segments), `validated_by_user_id` and `approved_by_user_id` are **kept** by the pass: they are staff references, not a person's marketing data; the internal id becomes anonymous when Customer & Identity erases the account (FD-14 statements 2 and 3, the Ecosystem `granted_by_user_id` precedent); they are the OD-W9-06 second-person evidence, which section 12 keeps as immutable decision records; the schema forbids changing them (`campaigns_decision_fixed`). A test proves the pass leaves them | Nulling them (destroys the approval evidence; the 0126 guards refuse it); deleting the campaign (another person's records) |
| D-9 | Candidates of a run | A Growth port `AudienceCandidates` (`listCandidates(serviceRegionId, after, limit)` -> `{ userId, propertyId }` pages), declared in TypeScript only: **no provider operation exists** (Home Intelligence lists no properties by region), so it is not in the manifest and **not composed**. Without it the audience job cannot select anyone: it pauses the run (D-10) with `AUDIENCE_SOURCE_UNAVAILABLE`. The integration suites compose a scripted source. Hand-off H-3 to Home Intelligence | Reading `home` tables (forbidden); a Customer & Identity list of every homeowner (the region is the audience) |
| D-10 | Jobs (section 16; OD-W9-24 A) | `growth.evaluate-campaign-audience`: for each `RUNNING` campaign (oldest first, a page) and its open run, read the audience's `OPEN_SERVICE_REGION` segment, create the candidates the source returns (idempotent per run and person; skipped for a person with an erasure tombstone), then `EvaluateRecipient` each `CANDIDATE` in its own transaction. `growth.process-campaign-recipients`: `RequestCampaignSend` each `ELIGIBLE` recipient of each `RUNNING` campaign in its own transaction, re-evaluating the frequency policy for each (OD-W9-05 rule of the requirement); while the freshness bound is undecided the first refusal ends the campaign's step for the run (`held`) and nothing moves. **Idempotency:** by state (a moved recipient is not selected; a replay answers `unchanged`); each step's operation id is derived from (job, recipient, state) and recorded in `growth.aggregate_operations` (`EvaluateRecipient` or `RequestCampaignSend`, aggregate `CampaignRecipient`) in the step's transaction before the command runs: a step already recorded answers `unchanged`, a failed step rolls its record back and is retried with the same id, and the active key class has rows to expire. **Retry:** a step that fails transiently (an `AppError` other than a run-failure code, a database error) is logged with its code and retried next run. **Timeout:** the scheduler's run bound (45 s), the database statement timeout. **Backoff:** the job interval (60 s). **Terminal failure:** a contract fault (a `TypeError`: a malformed answer or broken invariant) or an unavailable or refusing candidate source pauses the campaign (`PAUSED`, cause `RUN_FAILED`, through `PauseCampaign`'s system path), sends nothing more and writes one audit row `growth.campaign.run_failed` with the code; never retried. **Ops fallback:** that audit row and the paused campaign on the Management screen are what the named engineer of OD-W9-24 A reads (no Growth failure event is catalogued for the Operations intake; hand-off H-6) | Retrying a contract fault forever; pausing on a transient error |
| D-11 | `growth.promotional-frequency` (FIX-GROW-002 hand-off, G-GROW-002-3) | **Not declared.** A declared definition freezes its parameters, reasons and logic from its first merge; its parameters are exactly OD-W9-05's open question (a cap per period, a quiet window, a gap after a visit), so declaring any shape now invents it, and declaring an empty one would burn the name the adapter uses. Undeclared already fails closed (`POLICY_NOT_DECLARED` -> `UNDECIDED` -> every recipient `SUPPRESSED`, `FREQUENCY_POLICY_UNDECIDED`). The requirement that answers OD-W9-05 declares it with its parameters. **Lead item G-GROW-004-1** | Declaring with no parameters (an unusable definition frozen under the real name) |
| D-12 | System actors (ADR-0012 R4, R7) | Registry 39 -> 40, nine entries: consumers `growth.consent-withdrawn`, `growth.preference-changed`, `growth.deletion-due`, `growth.erasure-requested`, `growth.deletion-cleared`, `growth.deletion-vetoed`; jobs `growth.evaluate-campaign-audience`, `growth.process-campaign-recipients`, `growth.erasure-hard-delete`. The two recipient jobs join Trust & Risk `EVALUATE_SYSTEM_ACTOR_KEYS` (they evaluate the frequency policy) | One shared Growth actor (audit could not tell a job from a consumer) |
| D-13 | Ports in the worker | The four port adapters move from `apps/api/src/composition/growth.ts` into Growth's `./application` entry (`composeGrowthPorts` and the four `create*Adapter`), which `apps/api` re-exports. `fixora-worker` (`apps/worker/src/growth-composition.ts`) may import only one domain's application entry (`ARCH_ROUTE_SINGLE_APPLICATION`), so it builds the contact port over Customer & Identity's public facade and the frequency port over `createTrustRiskFacade` on the decision pool; the region port is a refusing stub (Home Intelligence's property read is an application entry; no worker step reads a region before a candidate source exists, G-GROW-004-2) and the staff-grant port answers no (no staff command runs there) | A second adapter copy in the worker |
| D-14 | Retention | `growth-aggregate-operation` **active**, `{ days: 30 }` (FD-14 statement 8, as every domain's key class), expiry `GROWTH_AGGREGATE_OPERATION_RETENTION` bound in `fixora-worker`. New deferred class `growth-erasure-intent` (OD-W9-21) | Keeping the key class dark (the hand-off activates it) |
| D-15 | Specification and manifest | A dated amendment of `10-growth.md` (sections 9, 10, 16 and the system path of `PauseCampaign`, written as clarifications so no new command is parsed); the manifest's `consumes` gains the six events consumed beyond section 10 | - |

None of D-1 to D-15 is a Constitution section 31 trigger.

## 5. Jobs runtime (section 16)

| Job | Idempotency | Retry, timeout, backoff | Terminal failure | Ops fallback (OD-W9-24 A) |
| --- | --- | --- | --- | --- |
| `EvaluateCampaignAudience` | candidate creation per (run, person) unique; evaluation by state; operation id derived from (job, recipient) | step retried next run; run bound 45 s; interval 60 s | no or refusing candidate source, or a contract fault: campaign `PAUSED` (`RUN_FAILED`), audit row | `growth.campaign.run_failed` audit row; the paused campaign |
| `ProcessCampaignRecipients` | send request by state; one event per recipient (the state change and the event commit together) | as above; the freshness refusal is `held`, not a failure | a contract fault: as above | as above |
| Erasure pass (exposed, not scheduled) | tombstone phase under a row lock, re-read before acting | one tombstone per transaction, bounded batch | rolled back and retained | the pass summary (runbook) |

## 6. Test matrix

All paths under `domains/growth/src/` unless named.

| Criterion or invariant | Test |
| --- | --- |
| AC-1 each published event registered and written through the outbox in its state change's transaction | `application/commands/growth-events.integration.test.ts` (each of the six events from its command through the REAL outbox over the repository's contracts; the records with no event write none; a replay writes nothing more; a refused append rolls the state change back); `application/commands/growth-events.test.ts` (the record table is complete, the builders validate in the outbox against the registered schemas, `CAMPAIGN_SEND_REQUESTED` carries exactly I-1, a builder refuses a row that does not show its fact); `contracts/events:validate` and the registry |
| Invariant: the send request in the same transaction as `SEND_REQUESTED` | `growth-events.integration.test.ts` (D-4: exactly one `CAMPAIGN_SEND_REQUESTED` per request; D-2: a refused append rolls the move back) |
| AC-2 each consumer tested for duplicate delivery and out-of-order arrival | `application/commands/consumers.integration.test.ts` (a redelivery skipped by the marker; a marker-less redelivery and a second event answered by the state; a withdrawal before the recipient exists writes nothing and the later evaluation reads consent live; an opt-out after a withdrawal changes nothing); `application/commands/erasure.integration.test.ts` (a second deletion due and a clearance after the deletion skipped; the account request arriving first opens the tombstone; a decision ahead of its request is the retryable `GROWTH_ERASURE_OUT_OF_ORDER`; a clearance after a veto skipped; another domain's decision skipped) |
| AC-3 consent withdrawal or erasure suppresses or removes pending recipients | `consumers.integration.test.ts` (a marketing withdrawal and a marketing opt-out suppress `CANDIDATE` and `ELIGIBLE` in every campaign with their event and audit row; another consent type or topic, an enable and a `SEND_REQUESTED` recipient are left alone); `erasure.integration.test.ts` (deletion due suppresses at once; the pass removes recipients, attributions and lifecycle state only when cleared and past the window; the database refuses the delete otherwise, by constraint name; a veto keeps every row; the staff columns are kept); `jobs.integration.test.ts` (no candidate is created for a tombstoned person) |
| AC-5 unbuilt consumers listed with reasons, pinned | `contracts/deferred.test.ts` (events, consumers and jobs not built, each with a reason; built plus not built equal the manifest and the registry) |
| Jobs (section 16, OD-W9-24 A) | `application/commands/jobs.integration.test.ts` (no candidate source pauses the campaign `RUN_FAILED` with its audit row and creates nothing; a scripted source creates the candidates page by page, skips a tombstoned person and evaluates under recorded derived keys; freshness undecided holds and nothing moves; with a test bound one send request and its event under the job's actor; a malformed candidate pauses with `STEP_CONTRACT_FAULT`; a reached bound interrupts); `application/commands/retention.test.ts` (settings bounds, derived ids, the key expiry) |
| Retention and erasure coverage | `platform/retention` registry, contract, window and expiry tests; `erasure-coverage.contract.test.ts` (Growth a participant); the worker `bindings.test.ts`, `retention-deferred.test.ts` and `bootstrap.integration.test.ts` (the class active and bound, `growth-erasure-intent` deferred) |
| Actors and allowlist | `platform/events` registry tests; Trust & Risk `command-support.test.ts` |
| Composition | `contracts/application.contract.test.ts` (outbox required, exports); `apps/api` `composition/growth.test.ts`; the worker bootstrap suite (the two jobs scheduled; the consumers composed) |
| Schema (migration `0130`) | `infrastructure/repositories/schema.integration.test.ts`, `attribution-and-lifecycle.integration.test.ts` (attributions refuse UPDATE and DELETE), `forbidden-columns.test.ts`, `transaction-required.test.ts`, `retention.test.ts` |

## 7. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | `CAMPAIGN_SEND_REQUESTED` v1 registered as agreed (I-1); consume it | FIX-ENG-007 |
| H-2 | Part B: consume `NOTIFICATION_DELIVERED`/`NOTIFICATION_FAILED` v2 (the settling event only, FIX-ENG-007 I-2), bind `campaign_send_outcome` to `classifySendOutcome`, decide the unsettled recipient at run completion (G-ENG-007-4); build `AttributionProjection` and the `WORK_COMPLETED` consumer there (facts only, OD-W9-10 placeholder); register `CAMPAIGN_CONVERTED` with OD-W9-10 | FIX-GROW-004 Part B |
| H-3 | A Home Intelligence read listing the active properties of a service region with their owners (`userId`, `propertyId`), paged, for `AudienceCandidates` (D-9); until it exists no run can select anyone | Home Intelligence (an amendment and its row) |
| H-4 | Declare `growth.promotional-frequency` with the parameters OD-W9-05 names (D-11) | The requirement that answers OD-W9-05 |
| H-5 | Schedule `runErasureHardDeletePass` with the other passes at the runbook step (OD-ENG-004-02 gate) | The owner's activation of account erasure |
| H-6 | A catalogued Growth failure signal for the Operations case intake, if the lead wants an `OpsCase` per failed run (OD-W9-24 A after Operations). **Closed 2026-12-02 by FIX-GROW-006** (`CAMPAIGN_RUN_FAILED`, `docs/implementation/FIX-GROW-006-plan.md`) | Operations / the lead |
| H-7 | `LifecycleRecalculation` and `LIFECYCLE_STATE_CHANGED` once a derivation rule is recorded under OD-W9-26 A | The lead (G-GROW-004-3) |

## 8. Open decisions and lead items

| Id | What | Fails closed meanwhile | Recommended default |
| --- | --- | --- | --- |
| OD-W9-05 (deferred) | Frequency | Undeclared policy: every recipient `SUPPRESSED` | Unchanged |
| OD-W9-10 (deferred) | Attribution | No conversion; `CAMPAIGN_CONVERTED` pending | Unchanged |
| OD-W9-24 A | Failure fallback | Pause and audit row | As built |
| OD-W9-26 A | Lifecycle | No state recorded | G-GROW-004-3 |
| G-GROW-003-1 | Freshness bound | No send requested | Unchanged |
| **G-GROW-004-1 (new)** | Declaring `growth.promotional-frequency` freezes its shape (D-11) | Not declared: undecided, suppressed | Declare with OD-W9-05's answer |
| **G-GROW-004-2 (new)** | No candidate source exists (D-9) | A running campaign is paused `RUN_FAILED` at the first audience run | Home Intelligence adds the region read (H-3) |
| **G-GROW-004-3 (new)** | OD-W9-26 A names states but no derivation rule | `LifecycleRecalculation` not built | The lead records the rule (each first event moves the state forward, never back) |
| **G-GROW-004-4 (new)** | `AttributionProjection` moves to Part B (no `SENT` recipient before it) | No fact recorded | Part B builds it |
| **G-GROW-004-5 (review, recorded)** | The erasure pass re-sweeps at most `batchSize` DELETED tombstones a pass, newest first (`listRecentlyErased`, `erasure-pass.ts`): with more erasures inside the redelivery horizon than one batch, the older ones are not re-swept by that pass, and while the newest batch stays inside the horizon never | A late row stays until the person is re-swept or the runbook runs the pass with a larger batch; nothing is sent to the person (the tombstone suppresses) | Page the re-sweep by keyset across the whole horizon, or re-sweep oldest first |
| **G-GROW-004-6 (review, recorded; inherited from FIX-ENG-004)** | `openIntent`'s `ON CONFLICT (user_id) WHERE phase <> 'DELETED'` covers only an open tombstone: a `USER_DELETION_DUE` redelivered after its marker expired, or an `ACCOUNT_ERASURE_REQUESTED` with an unseen intent id, for a person already `DELETED` opens a second, `REQUESTED` tombstone that no decision may follow | The person stays suppressed (any tombstone counts, G-GROW-004-8); a stray `REQUESTED` row stays | Treat a `DELETED` tombstone as the answer (skip), as Engagement decides for its copy |
| **G-GROW-004-7 (review, recorded; inherited from FIX-ENG-004)** | `ACCOUNT_ERASURE_REQUESTED` with a new account intent id for a person whose open tombstone is `VETOED` under another intent is a `TypeError` (contract fault), retried by the runner until dead-lettered, instead of re-opening or replacing the tombstone | The person stays suppressed; the delivery needs an operator | Decide with Customer & Identity whether a new intent may follow a vetoed one, then re-open under the new id |
| **G-GROW-004-8 (review, recorded; inherited from FIX-ENG-004)** | `hasErasureIntent` counts every tombstone, a `VETOED` one included: a person whose erasure was vetoed is never selected or sent to again (the audience job, and since the review `EvaluateRecipient` and `RequestCampaignSend`) | The stricter reading: fewer messages, never more | The lead confirms the stricter reading or narrows it to open, non-vetoed tombstones |

## 9. Break-by-hand

Each key rule broken once by a scripted one-edit mutation (applied, the named suite run on the private PostgreSQL, the file restored); every named test failed, and the suites pass again on the restored tree.

| # | Mutation | Suite run | Failed |
| --- | --- | --- | --- |
| 1 | `publishRecord` never appends (the outbox write removed) | `growth-events.integration.test.ts` | 7 of 7 (every AC-1 test) |
| 2 | The `consent_type === 'marketing'` filter removed from the withdrawal consumer | `consumers.integration.test.ts` | "another consent type, a person with no recipient, and a requested send are left alone" |
| 3 | The `enabled` check removed from the preference consumer | `consumers.integration.test.ts` | "AC-3: marketing switched off on any channel ... switching on writes nothing" |
| 4 | The tombstone skip removed from the audience job | `jobs.integration.test.ts` | "D-10: a scripted source ... skips a tombstoned person ..." |
| 5 | The freshness refusal mapped as a failure instead of `held` | `jobs.integration.test.ts` | "G-GROW-003-1 undecided: the send job holds ..." |
| 6 | The delete guard of migration `0130` disabled (`IF false`) | `erasure.integration.test.ts` | "D-7: the full run ..." and "a window not yet passed erases nothing; a veto wins ..." (the refusals by constraint name) |
| 7 | `campaign_type` dropped from the `CAMPAIGN_SEND_REQUESTED` payload | `growth-events.integration.test.ts` | "D-4 (FIX-ENG-007 I-1): RequestCampaignSend writes exactly one CAMPAIGN_SEND_REQUESTED with the agreed payload" |
| 8 | `growth.process-campaign-recipients` removed from `EVALUATE_SYSTEM_ACTOR_KEYS` | Trust & Risk `command-support.test.ts` | "lists only the requirement-set read, the matching job and the two Growth recipient jobs ..." |
| 9 | `REVIEW_SUBMITTED` removed from the not-built consumers | `contracts/deferred.test.ts` | "consumed: the six built consumers and the six not built, together the manifest" |

## 10. Completion record

**Scope delivered.** Part A as section 2: six events registered and written through the outbox; six consumers (two contact, four erasure); two scheduled jobs and the unscheduled erasure pass; migration `0130_growth-events-and-erasure.sql`; system-actor registry version 40 (nine actors); the two job actors in Trust & Risk `EVALUATE_SYSTEM_ACTOR_KEYS`; `growth-aggregate-operation` active and bound in `fixora-worker`; `growth-erasure-intent` deferred; the port adapters moved into Growth's `./application` entry; the event and job modules live under `application/commands/` (`REPO_DOMAIN_LAYOUT`); `growth.promotional-frequency` not declared (D-11).

**Acceptance (Part A).** AC-1, AC-2, AC-3 and AC-5 are met by the tests of section 6. AC-4 belongs to Part B. Primary flow step 3's `LifecycleRecalculation` and `AttributionProjection` are not built, each with its reason pinned (G-GROW-004-3, G-GROW-004-4); the lead decides whether that closes the row.

**Status.** Left at `READY` on this branch, as the lead instructed for a Part A that meets every Part A criterion. Consequence: `node scripts/progress-metrics.mjs --check` and the `scripts/progress-metrics.test.mjs` subtest "the committed report agrees with a fresh computation of this tree" report `MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-GROW-004` (implementation commits with a `READY` status) until the completing pull request sets `**Status:** DONE`, its ledger row, and runs `node scripts/reconcile.mjs --sync` (owner decision 2026-11-29), or the branch sets `IN PROGRESS`.

**Validation (private PostgreSQL 16 and Redis, 2026-12-02).**

| Suite | Result |
| --- | --- |
| `domains/growth` unit / contract / integration | 318 / 9 / 138 pass |
| `apps/worker` unit / integration | 121 / 115 pass |
| `apps/api` unit / integration | 1550 / 1623 pass, 1 todo (the one integration file that failed in the full run, `vs-005-service-execution`, failed while the break-by-hand suites shared the same database and Redis; alone it passes 19 of 19) |
| `platform/retention`, `platform/database`, `platform/events`, `event-types` | 82, 419, 54, 9 pass |
| Trust & Risk `command-support.test.ts` | pass |
| `test:architecture` | 36 pass |
| `workspace:validate`, `events:validate`, `contracts:validate`, `db:validate` (0001..0130) | OK |
| `eslint .` in every changed package; `prettier --check` on every touched file | clean |
| `node --test scripts/*.test.mjs` | 382 of 383; the one failure is the status check above |
| Break-by-hand (section 9) | 9 of 9 mutations caught |

## 11. Review findings (2026-12-02)

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | The audience job's tombstone check and `createRecipient` can interleave with the erasure consumer, leaving a `CANDIDATE` for a person mid-erasure | Fixed: `EvaluateRecipient` and `RequestCampaignSend` read the tombstone in their own transaction and suppress such a recipient (`ERASURE_REQUESTED`) before any port read, `RequestCampaignSend` even while the freshness bound is undecided (`jobs.integration.test.ts`, the two "review race" tests) |
| 2 | No refusing-outbox test for `RequestCampaignSend` | Added: the recipient stays `ELIGIBLE`, no event, no send audit row (`growth-events.integration.test.ts`) |
| 3 | No duplicate-delivery tests for the preference, erasure-requested and vetoed consumers; no test of a higher generation re-opening a `VETOED` tombstone or of a generation-2 request before the generation-1 veto | Added in `consumers.integration.test.ts` |
| 4 | The jobs always read the first page of campaigns and recipients, so a block that keeps failing starves the rest; a database error creating one campaign's candidates aborts the whole run | Fixed: keyset paging (state-change instant to the millisecond, id) in `listCampaignsInState` and `listRecipientsInState`; a run visits every running campaign and reads past a full page that left a recipient behind; a failure while one campaign is worked on is logged with its code and counted (`partial`), and the run goes on (`jobs.integration.test.ts`, `run-and-recipient.integration.test.ts`) |
| 5 | The erasure-pass re-sweep cap and three items inherited from Engagement | Recorded, not fixed: G-GROW-004-5 to G-GROW-004-8 (section 8; Wave 9 register) |

## 12. Build state (WIP, 2026-12-01; superseded by section 10)

Done and committed: the six registered events (contracts, examples, registry entries, `@fixora/event-types`), the event builders and writer (`application/events/growth-events.ts`) wired into every command, the required outbox at composition (D-3), system-actor registry version 40 (nine actors), the two contact consumers and the four erasure consumers (`application/events/consumers.ts`), the two jobs and the erasure pass (`application/jobs/`), the key expiry operation and the active `growth-aggregate-operation` class, the deferred `growth-erasure-intent` class, migration `0130_growth-events-and-erasure.sql`, the erasure repository and the new repository methods, the moved port adapters (D-13), the Trust & Risk `EVALUATE_SYSTEM_ACTOR_KEYS` change, the erasure-coverage row (participant), the worker composition (`apps/worker/src/growth-composition.ts`: region and staff-grant ports are refusing stubs, no candidate source; consumers and both jobs wired, the pass not scheduled), the API compositions passing the outbox, the manifest `consumes` additions and the not-built lists in `contracts/events.ts`. Growth unit (304) and integration suites pass on a private PostgreSQL, including the new `growth-events.integration.test.ts` (7) and `consumers.integration.test.ts` (5).

Left: `erasure.integration.test.ts` (tombstone flow, pass, staff columns kept, out of order, veto, window not passed), `jobs.integration.test.ts` (no source pauses with audit; scripted source creates candidates and skips a tombstoned person; frequency undecided suppresses; freshness undecided holds; contract fault pauses), a retention-operation test, `deferred.test.ts` (not-built lists against the manifest and registry); the worker suites (`bindings.test.ts`, `bootstrap.integration.test.ts` deferred-class list, retention-deferred), the platform retention/database/trust-risk/apps suites, `eslint`, `prettier --check`, `test:architecture`, `workspace:validate`, `events:validate`, `contracts:generate`/`validate`, `node --test scripts/*.test.mjs`, `progress-metrics --check`; the dated `10-growth.md` amendment, README and runbook paragraphs, the Wave 9 register entries G-GROW-004-1..4; sections 9 and 10 of this plan (break-by-hand and completion record). Plan text to correct: D-13 (the worker composes the region and staff-grant ports as refusing stubs, since Home's property read is an application entry), D-10 (the jobs record their derived operation keys in `growth.aggregate_operations`). No failing test is known at this commit; the cross-package suites above have not been run yet.

## 13. Part B (2026-12-02): the outcome of a requested send

Requirement step 4 and its acceptance ("a provider timeout never moves a recipient to `SENT`"), hand-off H-2, the interface FIX-ENG-007 I-2. Tier HIGH (a consumer that changes state on another domain's event); one independent review with the security review. No migration, no route, no new event.

**Decisions.**

| # | Decision | Why |
| --- | --- | --- |
| P-1 | Two consumers under their own registered system actors (registry version 46): `growth.notification-delivered` (`NOTIFICATION_DELIVERED`) and `growth.notification-failed` (`NOTIFICATION_FAILED`), versions 1 and 2 | I-2 names the two carriers. Version 1 has no campaign field and is skipped, so a row written before version 2 settles and is never parked |
| P-2 | Only the event that names a recipient is an outcome. On the delivered event `DELIVERED` is `recordSent`; on the failed event `REFUSED` and `FAILED` are `recordSendFailure` (`ENGAGEMENT_REFUSED`, `ENGAGEMENT_FAILED`). Any other code, and a code on the wrong event, moves nothing | Section 17: ambiguity never becomes assumed success. `NOTIFICATION_SENT` is not read at all (it precedes the provider's answer) |
| P-3 | A recipient Growth does not hold is skipped, never retried | It was erased, or was never Growth's; no later delivery could find it, so a retry would never end |
| P-4 | A recipient no longer `SEND_REQUESTED` is skipped | Idempotent by state past the marker; no `SENT -> FAILED` (FIX-GROW-003 D-5); the first outcome stands |
| P-5 | No event is published for sent or failed; one audit row per move under the consumer's actor, with the outcome code and no person | Section 9 names none; `EVENT_OF_RECORD` keeps `NO_EVENT` |
| P-6 | **G-ENG-007-4 decided:** a send that is never settled stays `SEND_REQUESTED`, also after its campaign completes; a late outcome is still recorded. No timeout moves it | A wait after which an unsettled send counts as failed would be an invented threshold; `SEND_REQUESTED` is the honest state of an unknown outcome. A person who needs the list reads the run's counts by state |
| P-7 | `AttributionProjection`, the `WORK_COMPLETED` consumer and `CAMPAIGN_CONVERTED` are **not built here** (differs from H-2) | OD-W9-10 is deferred: no rule says which completed work relates to which send, so even a "fact only" would link records by a rule nobody decided. Recorded as G-GROW-004-9; the requirement deciding OD-W9-10 builds all three. Until then `SENT` is the last state a recipient reaches |

**Built.** `onSendOutcome` and `createSendOutcomeConsumers` (`application/commands/consumers.ts`); `GrowthWorker.sendOutcomeConsumers`, composed in `fixora-worker`; the two consumed event types; the manifest's `consumes`; the two actors in `platform/events/src/actors.ts` and `contracts/schemas/system-actors.json`.

**Tests (`send-outcomes.integration.test.ts`, real PostgreSQL).** The fixtures are valid registered version 2 events. `DELIVERED` moves to `SENT`, `REFUSED` and `FAILED` to `FAILED` with the matching reason, each with one audit row and no event; duplicate, concurrent and marker-less deliveries change nothing. **AC-4:** a failed attempt that is not final (the timeout), a final failure that names no recipient, a transactional delivery, a version 1 event, every code that is not the event's own, and an unknown recipient leave the recipient `SEND_REQUESTED` and write nothing; `SENT` is final against a later failure. An outcome for a `CANDIDATE` or `ELIGIBLE` recipient moves nothing. A malformed reference is a contract fault. A delivery racing a failure settles once. A completed campaign leaves the unsettled send as it is and still records a late outcome.

**Break by hand, each applied once and reverted (the suite above):**

| # | Mutation | Failed |
| --- | --- | --- |
| B-1 | `FAILED` on the delivered event counts as accepted | AC-4 |
| B-2 | A `null` recipient reference is read on | AC-4 |
| B-3 | The `SEND_REQUESTED` check removed | six tests (the moves, AC-4, the never-requested case, the race) |
| B-4 | An unknown recipient is an error instead of skipped | AC-4 |
| B-5 | `REFUSED` recorded with the failure reason | the `REFUSED` test |
| B-6 | The message class and `final` checks removed | AC-4 |

**Acceptance.** AC-4 is met. With Part A's AC-1, AC-2, AC-3 and AC-5 the requirement is complete as scoped by the decisions on record; what stays unbuilt is named with its open decision (G-GROW-004-1 to 4 and 9).

**Review (2026-12-02, one independent HIGH-tier pass with the security review).** No blocker and no major finding: no path was found where anything but Engagement's exact `DELIVERED` settling event gives `SENT`.

| Id | Finding | What was done |
| --- | --- | --- |
| m-1 | The race test did not assert that exactly one contender won, nor redeliver the loser's own event | Rewritten: one applied; the loser is skipped or rejected with `GROWTH_WRITE_CONFLICT`, and its own redelivery changes nothing |
| m-2 | The recipient is read without a lock, so a concurrent move or an erasure between the read and the save is a retryable error, not a skip | Left: the transaction and its marker roll back, the runner retries and the retry skips (bounded). The conflict path is asserted by the race test; the erasure interleaving is not reproduced in a test |
| m-3 | The handler trusted the schema for the message class and `final` | It now also requires `PROMOTIONAL`, and `final` on the failed event (mutation B-6) |
| m-4 | Several AC-4 cases are not schema-valid events | Said so in the test: they prove the handler does not rely on the runner's validation |
| m-5 | Nothing proved the worker composes the two consumers | `apps/worker` `bootstrap.integration.test.ts` names both |
| n-1 | Any code in the same deployable can append an event of another domain's type to the outbox | A property of the platform, not of this change; worst case one recipient settled once. Not reachable from outside |
| n-2 | A send Engagement never settles (an intake refusal, a notice left for a person, one channel failed and the other open) stays `SEND_REQUESTED` with no sweep or metric | Decision P-6; added to G-ENG-007-4 |
| n-3 | `SENT` means at least one channel delivered: an in-app delivery settles the send even if the email later fails | As I-2 defines it; stated in the specification amendment |

