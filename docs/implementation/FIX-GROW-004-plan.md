# FIX-GROW-004 Part A - Implementation Record (Growth: canonical events, consumers and jobs)

**Requirement:** `docs/requirements/wave-9/FIX-GROW-004.md` (READY). Wave 9, sequence 07 of 16, P0, owner `growth`. **Part A only** (primary flow steps 1 to 3 and step 5); Part B (step 4, the send outcome from Engagement) is the named follow-up after FIX-ENG-007 and is not built here.
**Review tier:** **HIGH** for the authorization, audit and application-layer parts (new system actors acting on people's recipients, an ADR-0017 erasure participant with relaxed delete guards, a CONFIDENTIAL event naming a person, a Trust & Risk allowlist change); **STANDARD** for the schema and event contracts.
**Branch:** `req/FIX-GROW-004-partA`, from `origin/main` at `875a43fa`. Not pushed; no pull request. Migration `0129_growth-events-and-erasure.sql` (the next free number on `origin/main`, which ends at `0128`); system-actor registry version 40 (after 39). Both are renumbered by the lead at merge if another lane takes them first.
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

| In Part A | Not in Part A (reason pinned by `domains/growth/src/application/events/deferred.test.ts`) |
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
| D-10 | Jobs (section 16; OD-W9-24 A) | `growth.evaluate-campaign-audience`: for each `RUNNING` campaign (oldest first, a page) and its open run, read the audience's `OPEN_SERVICE_REGION` segment, create the candidates the source returns (idempotent per run and person; skipped for a person with an erasure tombstone), then `EvaluateRecipient` each `CANDIDATE` in its own transaction. `growth.process-campaign-recipients`: `RequestCampaignSend` each `ELIGIBLE` recipient of each `RUNNING` campaign in its own transaction, re-evaluating the frequency policy for each (OD-W9-05 rule of the requirement); while the freshness bound is undecided the first refusal ends the campaign's step for the run (`held`) and nothing moves. **Idempotency:** by state (a moved recipient is not selected; a replay answers `unchanged`), the Trust & Risk operation id derived from (job, recipient, state). **Retry:** a step that fails transiently (an `AppError` other than a run-failure code, a database error) is logged with its code and retried next run. **Timeout:** the scheduler's run bound (45 s), the database statement timeout. **Backoff:** the job interval (60 s). **Terminal failure:** a contract fault (a `TypeError`: a malformed answer or broken invariant) or an unavailable or refusing candidate source pauses the campaign (`PAUSED`, cause `RUN_FAILED`, through `PauseCampaign`'s system path), sends nothing more and writes one audit row `growth.campaign.run_failed` with the code; never retried. **Ops fallback:** that audit row and the paused campaign on the Management screen are what the named engineer of OD-W9-24 A reads (no Growth failure event is catalogued for the Operations intake; hand-off H-6) | Retrying a contract fault forever; pausing on a transient error |
| D-11 | `growth.promotional-frequency` (FIX-GROW-002 hand-off, G-GROW-002-3) | **Not declared.** A declared definition freezes its parameters, reasons and logic from its first merge; its parameters are exactly OD-W9-05's open question (a cap per period, a quiet window, a gap after a visit), so declaring any shape now invents it, and declaring an empty one would burn the name the adapter uses. Undeclared already fails closed (`POLICY_NOT_DECLARED` -> `UNDECIDED` -> every recipient `SUPPRESSED`, `FREQUENCY_POLICY_UNDECIDED`). The requirement that answers OD-W9-05 declares it with its parameters. **Lead item G-GROW-004-1** | Declaring with no parameters (an unusable definition frozen under the real name) |
| D-12 | System actors (ADR-0012 R4, R7) | Registry 39 -> 40, nine entries: consumers `growth.consent-withdrawn`, `growth.preference-changed`, `growth.deletion-due`, `growth.erasure-requested`, `growth.deletion-cleared`, `growth.deletion-vetoed`; jobs `growth.evaluate-campaign-audience`, `growth.process-campaign-recipients`, `growth.erasure-hard-delete`. The two recipient jobs join Trust & Risk `EVALUATE_SYSTEM_ACTOR_KEYS` (they evaluate the frequency policy) | One shared Growth actor (audit could not tell a job from a consumer) |
| D-13 | Ports in the worker | The four port adapters move from `apps/api/src/composition/growth.ts` into Growth's `./application` entry (`composeGrowthPorts` and the four `create*Adapter`), which `apps/api` re-exports and `fixora-worker` uses over the decision pool; the staff-grant port is composed in the worker as a refusing stub (no staff command runs there) | A second adapter copy in the worker |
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

| Criterion or invariant | Test |
| --- | --- |
| AC-1 each published event registered and written through the outbox in its state change's transaction | `domains/growth/src/application/events/growth-events.integration.test.ts` (each of the six events from its command through the REAL outbox over the repository's contracts; one row per state change; a rolled-back command writes none; a failing append rolls the state change back); `growth-events.contract.test.ts` (schemas load, examples validate, builders validate, the record table is complete, no forbidden key, `CAMPAIGN_SEND_REQUESTED` exactly I-1) |
| Invariant: the send request in the same transaction as `SEND_REQUESTED` | `growth-events.integration.test.ts` ("send request atomicity") |
| AC-2 each consumer tested for duplicate delivery and out-of-order arrival | `consumers.integration.test.ts` (duplicate, concurrent, marker-less, out of order per consumer) and `erasure.integration.test.ts` (decision before request retried; stale generation skipped) |
| AC-3 consent withdrawal or erasure suppresses or removes pending recipients | `consumers.integration.test.ts` (withdrawal and opt-out suppress `CANDIDATE` and `ELIGIBLE`, leave `SEND_REQUESTED`, publish `CAMPAIGN_RECIPIENT_SUPPRESSED`); `erasure.integration.test.ts` (deletion due suppresses at once; the pass removes recipients, attributions and lifecycle state only when cleared and past the window; staff columns kept; the database refuses any other delete; no candidate created for an erased person) |
| AC-5 unbuilt consumers listed with reasons, pinned | `deferred.test.ts` (consumers, events and jobs not built, each with a reason; built and not-built lists equal the manifest) |
| Jobs (section 16, OD-W9-24) | `jobs.integration.test.ts` (candidates created once, evaluated, undecided frequency suppresses with its event; no source pauses `RUN_FAILED` with one audit row; a contract fault pauses; a transient fault retries; freshness undecided holds; with a test bound and a permitting test decision one send request and one event per recipient, none on rerun; a paused campaign moves nothing) |
| Section 17: a campaign failure writes no other domain's state | `jobs.integration.test.ts` (only `growth` and platform rows change: a scan of the schemas written) |
| Actors and allowlist | `platform/events` registry tests; Trust & Risk `command-support.test.ts` |
| Composition | `application.contract.test.ts` (outbox required); `apps/api` growth composition test; worker bootstrap suite (consumers, jobs, retention binding) |

## 7. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | `CAMPAIGN_SEND_REQUESTED` v1 registered as agreed (I-1); consume it | FIX-ENG-007 |
| H-2 | Part B: consume `NOTIFICATION_DELIVERED`/`NOTIFICATION_FAILED` v2 (the settling event only, FIX-ENG-007 I-2), bind `campaign_send_outcome` to `classifySendOutcome`, decide the unsettled recipient at run completion (G-ENG-007-4); build `AttributionProjection` and the `WORK_COMPLETED` consumer there (facts only, OD-W9-10 placeholder); register `CAMPAIGN_CONVERTED` with OD-W9-10 | FIX-GROW-004 Part B |
| H-3 | A Home Intelligence read listing the active properties of a service region with their owners (`userId`, `propertyId`), paged, for `AudienceCandidates` (D-9); until it exists no run can select anyone | Home Intelligence (an amendment and its row) |
| H-4 | Declare `growth.promotional-frequency` with the parameters OD-W9-05 names (D-11) | The requirement that answers OD-W9-05 |
| H-5 | Schedule `runErasureHardDeletePass` with the other passes at the runbook step (OD-ENG-004-02 gate) | The owner's activation of account erasure |
| H-6 | A catalogued Growth failure signal for the Operations case intake, if the lead wants an `OpsCase` per failed run (OD-W9-24 A after Operations) | Operations / the lead |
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

## 9. Break-by-hand

Each key rule broken once by a scripted one-edit mutation; the named test must fail. Results in section 10.

## 10. Completion record

Filled at the end of the build.
