# FIX-ENG-004 - Implementation Record (Engagement: canonical events and consumers)

**Requirement:** `docs/requirements/wave-7/FIX-ENG-004.md` (READY; IN PROGRESS on this branch). Wave 7, sequence 04 of 18, P0, owner `engagement`; participating Customer & Identity (the export section list), Diagnosis & AI (one case-owner reader), Marketplace Fulfillment and Service Execution (read through their existing lookups). Review tier **HIGH**: a migration that relaxes delete guards for account erasure (ADR-0017), CONFIDENTIAL records in a privacy export, new consumers acting as system actors, a retention class activated.
**Branch:** `req/FIX-ENG-004-engagement-events`, worktree `/Users/nawaz/projects/fixora-eng004`, from `origin/main` at `d54a475a` (FIX-ENG-002 merged as `0063`, `0064`; FIX-SVC-004 merged). Not pushed; no pull request.
**Parts:** both are buildable: Part B's dependency FIX-SVC-004 is on `main`, so Part A and Part B are built together in this one change.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once, marked **lead-adopted** where it settles a lead item. The lead may overturn any decision in review.
**Binding:** FIX-ENG-002 section 11 and FIX-ENG-003 section 8 hand-offs (quoted in section 1); the house pattern of FIX-SVC-004 and FIX-FUL-004 (strict payloads, a required outbox sink, one record-to-event table, consumers through `consumeOnce` with a durable operation key, registered consumer actors, jobs with a documented runtime, `deferred.ts` for what is not built, an operation-key retention class); ADR-0010 to ADR-0012, ADR-0017; FD-14 statements 2, 3 and 8; founder round 19 (OD-W7-03 B, OD-W7-06 A); lead-adopted OD-W7-12 A, OD-W7-13, OD-W7-14 A, OD-W7-18 A (with the OD-ENG-002-02 carve-out), OD-W7-19 A, OD-ENG-002-01. Open and fail-closed, not settled here: OD-W7-10 (no time-based send; every email refused), OD-W7-11, OD-ENG-001-01, OD-ENG-001-03, OD-ENG-002-02, OD-ENG-003-01 (placeholder C), OD-ENG-003-02.

## 1. Check before building (facts read on `origin/main` at `d54a475a`)

| Source | Finding |
| --- | --- |
| Registry | The eleven Engagement events of section 9 are `pending` (no schema). The consumed events `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED`, `PRIVACY_EXPORT_READY`, `PRIVACY_EXPORT_REQUESTED`, `COMMUNICATION_PREFERENCE_CHANGED`, `CONSENT_WITHDRAWN`, `USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED`/`_VETOED`/`_REOPENED` are registered; `PAYMENT_CAPTURED`, `PAYOUT_FAILED`, `CAMPAIGN_SEND_REQUESTED` are `pending` with no producer |
| Payloads | Only `PRIVACY_EXPORT_READY` names its person (`user_id`). `DIAGNOSTIC_RESULT_READY` carries `diagnostic_case_id`; `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED` and `WORK_COMPLETED` carry `service_request_id`; `SCOPE_CHANGE_REQUESTED` carries only `work_order_id`. The recipient is therefore read from the owning domain (D-7) |
| Readers that exist | Fulfillment `lookups.requestFacts(id)` (`requesterUserId`; Service Execution already reads it through `GetServiceRequest`); Service Execution `lookups.workOrderFacts(id)` (`serviceRequestId`); Diagnosis has **no** case-owner read on its application entry (D-7 adds one) |
| FIX-ENG-002 hand-off (section 11) | Call `createNotification` with the event id; `queueNotification`, then `deliverInApp`; **do not loop on `withheld`**; replace `PENDING_TRANSITION_SINK` with the outbox writer and publish from the records, the flagged `NEEDS_PERSON` record included; **detect stale `SENT`**; build `RetryDelivery` with the `RetryPolicy` configuration (D-16 there); `requestReview` from its job; register the consumers' system actors; surface withheld `QUEUED` notices (OD-ENG-003-01); carry `consentBasis` into `NOTIFICATION_SENT` and never claim a consent |
| FIX-ENG-003 hand-off (section 8) | Publish `NOTIFICATION_SENT`, `_DELIVERED`, `_FAILED` from the records (`escalate` and the final reason on `FAILED_FINAL`); create notices in the consumer's own transaction after the producer's commit (invariant 3); `RetryDelivery` reads `failureStep` and binds the retry configuration and the backoff; the send job must not loop on `ENGAGEMENT_DELIVERY_NOT_PERMITTED`; detect and escalate a stale `SENT`; surface every `NEEDS_PERSON`; validate the retry configuration's values, an upper cap included |
| FIX-ENG-001 hand-off (section 7) | `createNotificationForEvent` with the platform marker in the same transaction; the `COMMUNICATION_PREFERENCE_CHANGED` projection consumer; the **erasure participant** with the expand migration relaxing the guards it needs (D-12 there); the Engagement export section (OD-ENG-001-02); **activate `engagement-aggregate-operation`** (export the expiry, bind it in the worker) |
| OD-ENG-001-02 | Recommendation A: this requirement builds the `PRIVACY_EXPORT_REQUESTED` consumer and Identity's expected-section list gains `engagement` in the same change. **Lead-adopted A** (the lead's brief for this lane) |
| Account erasure (FIX-ID-006 Part B) | Identity's `customer-identity.deletion-due` consumes `USER_DELETION_DUE`, records `identity.deletion_intents` and publishes `ACCOUNT_ERASURE_REQUESTED` (intent id, generation, user id); Trust & Risk answers `TRUST_RISK_DELETION_CLEARED` (with `window_ends_at`) / `_VETOED` / `_REOPENED` naming `source_domain`; a re-open republishes `ACCOUNT_ERASURE_REQUESTED` with the next generation. The path is switched off everywhere (`docs/runbooks/account-erasure.md`); the runbook already says not to activate it for real users before this participant merges |
| Schema | Every Engagement entity table refuses DELETE (`engagement.reject_delete()`; migration `0059`); `engagement.aggregate_operations` has no delete guard and an index on `recorded_at` |
| Claude prompt | None for Wave 7 (`docs/prompts/` holds waves 0 to 2) |
| Migration numbering | `0064` is the latest on `main`; `0065` is taken by an open lane (FIX-SVC-006). At the review the branch merged `origin/main` and `origin/req/FIX-SVC-006-scope-price` (`0065`) and the migration became `0066_engagement-events-and-erasure.sql`. One migration is built under the placeholder `00XX_engagement-events-and-erasure.sql`, validated locally as `0067` with two uncommitted no-op stand-ins |

Nothing stops the work. **No ADR:** no technology, deployable, queue or vendor; the erasure participant follows ADR-0017 through the account's own intent (D-12), which adds no protocol and no event; three new declared ports point at providers that declare none on Engagement (acyclic, ADR-0011 S4).

## 2. Specification section 24 decision list

| Item | For FIX-ENG-004 |
| --- | --- |
| aggregate | `Notification` (and attempts), `Suppression`, `Review`; new `ErasureIntent` (the Engagement tombstone of ADR-0017) |
| command/query | No new named command or query. The job steps call the FIX-ENG-003 operations (`scheduleRetry`, `failNotification`, `resendNotification`, `abandonRetry`) through application functions of the jobs module |
| state transition | None new: every move is an existing FIX-ENG-003 operation |
| invariants | 1 (facts live, never the projection), 2 (recheck before every move into `SENT`), 3 (notices created by consumers apart from the producer's transaction), 6 (every final failure escalated) |
| authorization | No route. Consumers and jobs act as their own registered system actors (ADR-0012 R4) |
| policy | None evaluated: the retry configuration is engineering configuration (FIX-ENG-002 D-16), bound in `fixora-worker` (D-10) |
| persistence owner | `engagement` (outbox rows through the platform, operation keys, erasure intents, the withheld mark) |
| sync dependencies | Customer & Identity `GetContactFacts` (existing); Diagnosis `GetDiagnosticCase`, Fulfillment `GetServiceRequest`, Service Execution `GetWorkOrder` for the notice recipient (D-7), each on the decision pool |
| published events | Six (section 3) |
| consumed events | Twelve consumers (section 4) |
| idempotency | The platform marker plus durable keys: the source-event key of `createNotificationForEvent`, derived operation ids per (consumer or job, event or subject) |
| audit | One row per state change (the commands'), per withheld send (once), per flag for a person (once): `engagement.notification.needs-person`, `.stale-sent`, `engagement.consumer.needs-person`; erasure rows `engagement.erasure.*`; never a recipient id, body, address or provider reference |
| failure behavior | Port failure: retried by the runner, never a pass (S6). Decided refusal: acknowledged and, where a person must act, recorded once (OD-W7-19 A) |
| tests | Section 6 |

## 3. Events published (six, version 1)

Identity: `fixora.engagement.<constant lower-case>`, producer `engagement`, `market_id` `null` (the domain holds no market), `causation_id` `null` in the builder (the outbox takes the consumed event from the unit of work), `occurred_at` the saved row's own instant. Payloads are strict (`additionalProperties: false`, every field required, nullable where stated): identifiers, closed codes and instants. **Never** a recipient id, a subject or body, template wording, a provider reference, an address or free text. Catalog section 20: "Engagement delivery events use notification/message IDs and provider delivery status". All six are **INTERNAL** (no person is named: who was told is the notification row's, CONFIDENTIAL, never the event's) and retention class `delivered-outbox-event`.

| Event | Announced by (aggregate:operation) | Payload |
| --- | --- | --- |
| `NOTIFICATION_CREATED` | `Notification:createNotification` | notification_id, notification_type, channel, related_record_type, related_record_id (both or neither null), source_event_id (or null), template_version_id, created_at |
| `NOTIFICATION_SENT` | `Notification:dispatchNotification`, `Notification:resendNotification` | notification_id, delivery_attempt_id, attempt_number, channel, consent_basis (`RECORDED_CONSENT` or `NOT_REQUIRED`: why delivery was permitted; `NOT_REQUIRED` says that no consent record was required or claimed, never a consent), sent_at |
| `NOTIFICATION_DELIVERED` | `Notification:recordDelivered` | notification_id, delivery_attempt_id, channel, delivered_at |
| `NOTIFICATION_FAILED` | `Notification:recordDeliveryFailed` (final `false`), `failNotification`, `abandonRetry` (final `true`) | notification_id, delivery_attempt_id (or null), channel, final, outcome_code (`FAILED_TRANSIENT` / `FAILED_PERMANENT`, or null on a final move), final_reason (the four `FINAL_REASONS`, or null), escalate (`true` exactly when final), failed_at |
| `SUPPRESSION_CREATED` | `Suppression:createSuppression` | suppression_id, channel, effective_at (no user reference, no reason code: the code is opaque staff input) |
| `REVIEW_REQUESTED` | `Review:requestReview` | review_id, work_order_id, requested_at |

**Records with no event** (one explicit table; a record absent from it is a `TypeError`): `Notification:queueNotification` (section 9 names no queued event), `Notification:scheduleRetry` (the retry is announced when it is made, `NOTIFICATION_SENT`). `Review:submitReview` is **undecided**: it always refuses (OD-ENG-001-01), and the table refuses it explicitly so the requirement that decides the form must choose its event. **Not registered:** `REVIEW_SUBMITTED` (no submission can exist, OD-ENG-001-01), `MESSAGE_SENT`, `MESSAGE_DELIVERED` (OD-W7-11), `REFERRAL_CREATED`, `REFERRAL_QUALIFIED` (Wave 9, OD-W7-06): they stay `pending`.

The `NEEDS_PERSON` flag (an unmappable terminal answer, FIX-ENG-003 D-5) publishes no event (none is catalogued and none is invented): the sink writes one audit row `engagement.notification.needs-person` (the OD-W7-19 path), D-5.

## 4. Consumers (twelve) and what is not consumed

Each runs inside `consumeOnce` in the runner's transaction as its OWN registered consumer actor, writes only `engagement` rows through this domain's commands and repositories (plus the platform audit row and the outbox), and reads other domains only through declared ports on the decision pool.

| Consumer | Event | Effect |
| --- | --- | --- |
| `engagement.diagnostic-result-ready` | `DIAGNOSTIC_RESULT_READY` | Notice `DIAGNOSTIC_RESULT_READY` to the case's owner, related `DIAGNOSTIC_CASE` = `diagnostic_case_id` |
| `engagement.technician-assigned` | `TECHNICIAN_ASSIGNED` | Notice to the request's requester, related `SERVICE_REQUEST` |
| `engagement.appointment-scheduled` | `APPOINTMENT_SCHEDULED` | Notice to the request's requester, related `APPOINTMENT` = `appointment_id` |
| `engagement.scope-change-requested` (Part B) | `SCOPE_CHANGE_REQUESTED` | Notice to the requester of the work order's request, related `WORK_ORDER` |
| `engagement.work-completed` (Part B) | `WORK_COMPLETED` | Notice to the request's requester, related `WORK_ORDER` |
| `engagement.privacy-export-ready` | `PRIVACY_EXPORT_READY` | Notice to `user_id`, related `PRIVACY_EXPORT` = `export_id` (FIX-ID-006 C11) |
| `engagement.preference-changed` | `COMMUNICATION_PREFERENCE_CHANGED` | Projects the preference (`source_occurred_at` = the event's `occurred_at`; only a strictly newer change applies). A channel Engagement does not deliver on is not projected |
| `engagement.privacy-export` | `PRIVACY_EXPORT_REQUESTED` | Writes `engagement.json` (D-11) |
| `engagement.deletion-due` | `USER_DELETION_DUE` | Records the Engagement erasure intent (D-12) |
| `engagement.erasure-requested` | `ACCOUNT_ERASURE_REQUESTED` | Links the intent to the account's intent and generation (D-12) |
| `engagement.deletion-cleared` | `TRUST_RISK_DELETION_CLEARED` | Stores the clearance and window end (source `customer-identity` only) |
| `engagement.deletion-vetoed` | `TRUST_RISK_DELETION_VETOED` | Stores the veto (source `customer-identity` only) |

Twelve consumers: `fixora-worker` composes eleven always and the export section's (`engagement.privacy-export`) exactly where it composes the Home and Diagnosis sections (the export runtime is configured). The fifteen new registry entries are these twelve and the three jobs.

**Not consumed, each with its reason pinned by `deferred.test.ts`:** `PAYMENT_CAPTURED`, `PAYOUT_FAILED` (Commerce, no producer; W7-C10); `CAMPAIGN_SEND_REQUESTED` (Growth, Wave 9); `CONSENT_WITHDRAWN` (consent is never projected, FIX-ENG-001 D-8: every send reads it live from Customer & Identity, so a withdrawal is reflected at the next recheck; a marketing withdrawal's disabled preferences arrive as `COMMUNICATION_PREFERENCE_CHANGED`); `SCOPE_CHANGE_APPROVED`, `SCOPE_CHANGE_REJECTED`, `CUSTOMER_SIGNED_OFF` (not in the OD-W7-18 option A catalogue: no notice exists for them, and none is invented); `TRUST_RISK_DELETION_REOPENED` (a re-open reaches Engagement as `ACCOUNT_ERASURE_REQUESTED` of the next generation, which re-opens the Engagement intent).

## 5. Decisions

| ID | Topic | Adopted (recommended) option | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Event identity and payloads | Section 3; strict; INTERNAL; no person named | A recipient id in each event (CONFIDENTIAL on every subscriber's queue; no consumer needs it) |
| D-2 | Map from records | `createOutboxTransitionSink` reads the saved rows in the command's transaction through this domain's repositories and appends the event the record announces; a failing append is never caught (the state change rolls back). The three creation commands (`CreateNotification`, `CreateSuppression`, `RequestReview`) now hand a creation record to the sink (`from` and `to` empty: a creation is not a machine move) | Events built in each command |
| D-3 | Outbox required | `composeEngagementApplication` takes a **required** `outbox` (a `TypeError` otherwise) unless a test passes its own `transitions`; `apps/api` and the E2E server pass the bootstrap's outbox; the pin flips from `PENDING` to `OUTBOX`; `PENDING_TRANSITION_SINK` stays exported for tests (the FIX-SVC-004 D-4 shape) | An optional outbox |
| D-4 | System actors | Registry version 21 -> 22 appends fifteen entries (44 -> 59): the twelve consumers of section 4 and three jobs `engagement.send-notification`, `engagement.retry-delivery`, `engagement.erasure-hard-delete` | One shared actor |
| D-5 | Flags for a person (OD-W7-19 A; OD-ENG-003-01 placeholder C) | The sink's `flag` writes one audit row `engagement.notification.needs-person` (resource the notice, reason `OUTCOME_UNRESOLVED`, the attempt id), once per attempt (a derived operation key). Every move into `FAILED_FINAL` publishes `NOTIFICATION_FAILED` with `escalate: true` and is audited by its command. A withheld first send (D-8) and a stale `SENT` (D-9) are audited once each. Together with the `job_failures` rows of the runner these are what the named engineer of the OD-W7-19 path reads; no `OpsCase` exists before Wave 8 | An invented event for the flag |
| D-6 | Notice creation (invariant 3; OD-W7-18 A; "never broaden") | In the consumer's own transaction, after the producer's commit: find the one recipient (D-7); **create only for a recipient who can read in-app notices now**: Customer & Identity's `GetContactFacts` for (`in_app`, the entry's topic) must answer a granted basis (an `ACTIVE` account holding `notification.read`, OD-ENG-002-01); otherwise nothing is created and the event is acknowledged (`skipped`, a closed log line). The preference is **not** read at creation (it is the send's recheck, so a lagging projection or a later change is honoured at delivery). Then `CreateNotification` with the event id as source (one notice per event) and `QueueNotification` under a derived operation id. Household members who did not book are not told (OD-W7-12 question (vi) open): the one recipient is the record's own person | Telling every household member; reading the preference at creation |
| D-7 | Recipients (ADR-0011 S2, P1) | Three Engagement ports in its own vocabulary, implemented in `fixora-worker` on the decision pool: `DiagnosticCaseOwner` (Diagnosis `GetDiagnosticCase`: a new reader `createDiagnosisCaseOwnerReader` on Diagnosis's application entry returns the case's `user_id` only), `ServiceRequestParties` (Fulfillment `GetServiceRequest`: `lookups.requestFacts`), `WorkOrderRequest` (Service Execution `GetWorkOrder`: `lookups.workOrderFacts`). A rejection is unavailable (the delivery retries); an unknown record is acknowledged and recorded once for a person (`engagement.consumer.needs-person`, reason `RECORD_UNKNOWN`) | A recipient copied into the producers' events (would change three registered contracts) |
| D-8 | Withheld first sends (OD-ENG-003-01 placeholder C; "do not loop") | Migration adds `engagement.notifications.withheld_at` and `withheld_reason` (both or neither, written once, only while `QUEUED`, guard trigger). `SendMessage` writes them with its first withheld audit row. The `SendNotification` job selects only `QUEUED` notices with no withheld mark, so a withheld notice is never retried by any job (option B would revive contact once consent returns, which the lead may not adopt) and every withheld notice is listable for a person | Relying on the 30-day operation key (after it expires the job would retry: option B by accident) |
| D-9 | `SendNotification` job (section 16) | Built, as `engagement.send-notification`: each run takes up to a page of `QUEUED`, unwithheld `IN_APP` notices (oldest first) and runs `deliverInApp` for each under operation ids derived from (job, notice); one notice per transaction pair; a failure is logged with its code and the run goes on (`partial`). **Stale `SENT`:** the same job finds `SENT` notices whose latest attempt is still open after the configured age and records each once for a person (`engagement.notification.stale-sent`); it never completes or resends them (FIX-ENG-003 hand-off) | Completing a stale in-app attempt as `DELIVERED` (consent may have changed since the recheck) |
| D-10 | `RetryDelivery` job and its configuration (FIX-ENG-002 D-16; FIX-ENG-003 D-7, m6) | Built, as `engagement.retry-delivery`: `FAILED` -> `failureStep` -> `scheduleRetry` or `failNotification`; `RETRYING` whose backoff has passed since the failed attempt's outcome -> fresh facts -> `retryStep` -> append an attempt and `resendNotification` (then the in-app answer) or `abandonRetry`. The configuration is **engineering configuration of `fixora-worker`, not a governed policy and not a product value**: `ENGAGEMENT_RETRY_SETTINGS` = the retry policy `{ policyName: 'engagement.delivery-retry', policyVersion: 1, maxAttempts: 3 }` and the backoff base 1 minute doubling to 15 minutes, engineering settings of the in-app channel, which does not fail in practice (review m-5: not a contact cadence; EMAIL's is the founder's, recorded in FIX-ENG-006). The configuration names `maxAttempts` and a `settingsVersion`; the rule's input is filled as `engineering.in-app-delivery-retry`, which is not a governed policy; `validateRetrySettings` in the domain refuses a malformed value and an upper cap of 10 attempts (an engineering bound). The in-app channel never answers a failure today, so the job finds nothing until FIX-ENG-006 adds a channel that can | A founder number; a governed policy with no value to govern |
| D-11 | Privacy export section (OD-ENG-001-02 A, lead-adopted) | `engagement.privacy-export` writes `exports/privacy/<export-id>/engagement.json`: the requester's notifications (id, type, channel, state, related record, created, state changed, read and withheld instants, template version id), their delivery attempts (number, instants, outcome; **no provider reference**: adapter metadata, invariant 5), their preference projections, suppressions (id, channel, effective; the opaque reason code is staff input and is omitted) and review requests. No other person's record, no wording, no address. `EXPORT_SECTION_DOMAINS` gains `engagement` in the same change; the worker composes the consumer exactly where the Home and Diagnosis ones are composed | A section added later (every export would fail meanwhile) |
| D-12 | Erasure participant (ADR-0017; FD-14 statements 2, 3) | **Lead-adopted:** Engagement follows the **account's** intent instead of publishing one of its own. `USER_DELETION_DUE` records an `engagement.erasure_intents` tombstone (`REQUESTED`; nothing touched); `ACCOUNT_ERASURE_REQUESTED` links it to the account intent and its generation (creating it if it raced ahead; a higher generation re-opens a `VETOED` intent); Trust & Risk's `CLEARED` / `VETOED` for `source_domain = customer-identity` and that intent are stored (another domain's decision: skipped; a decision of a generation not yet seen: the retryable `ENGAGEMENT_ERASURE_OUT_OF_ORDER`). `runErasureHardDeletePass` (actor `engagement.erasure-hard-delete`) erases, for each `CLEARED` intent past its window, under a row lock and a re-read, the user's notifications and their attempts, preference projections and review requests, then marks the intent `DELETED`. The database refuses those deletes unless such an intent exists (the relaxed guards). **Kept:** suppressions (whether one outlives the account is OD-W7-14; fail closed: never message the person) referring only to the internal id, which Identity's erasure makes anonymous (FD-14 statement 3); audit rows; outbox rows (they name no person). Like Identity's pass, it is exposed on the worker object and **not scheduled**: the runbook's step 2 composes it with the Trust & Risk side | An `ENGAGEMENT_DELETION_REQUESTED` event and a Trust & Risk consumer for it (an event the catalog lacks; not invented); deleting on `USER_DELETION_DUE` (check-then-act, rejected by ADR-0017) |
| D-13 | Retention (FIX-ENG-001 hand-off; FD-14 statement 8) | `engagement-aggregate-operation` **active**, `{ days: 30 }`; the domain exports `ENGAGEMENT_AGGREGATE_OPERATION_RETENTION` (only `retention-expiry`), bound in `fixora-worker`. New deferred class `engagement-erasure-intent` (tombstones are kept; no period decided, OD-W7-14). Nothing is deleted by a migration | Keeping the key class dark |
| D-14 | Jobs not built (FIX-SVC-004 D-11 pattern) | `RequestReview`: when to ask and after which fact (completion or sign-off) is undecided and the form does not exist (OD-ENG-001-01: "nothing is shown to anyone"); `ProcessProviderDeliveryWebhook`: FIX-ENG-006; `ConversationRetention`: OD-W7-11. Each reason in `ENGAGEMENT_JOBS_NOT_BUILT`, a test holding the built and not-built lists equal to the manifest's `jobs`. No reminder, digest or re-contact cadence exists (OD-W7-10; FIX-FUL-004 H-7 stays handed on) | Inert jobs |
| D-15 | Specification and manifest | A dated amendment records sections 9, 10 and 16 as built. The manifest's `consumes` gains the seven registered events consumed beyond section 10 (amendment-commented) and `ports` the three of D-7; no section 7 or 8 bullet adds a name | - |
| D-16 | Worker composition | `apps/worker/src/engagement-composition.ts` builds the Engagement worker (`createEngagementWorker` on the domain's application entry) with the outbox, the contact facts over a Customer & Identity instance on the decision pool and the three recipient ports over the providers' lookups on the decision pool | A second Identity adapter copy (the API's mapping is moved to the domain entry and reused) |

None of D-1 to D-16 is a Constitution section 31 trigger. No ADR.

## 6. Runtime of the jobs (specification section 16)

| Job | Idempotency | Retry, timeout, backoff | Terminal failure | Ops escalation |
| --- | --- | --- | --- | --- |
| `SendNotification` | operation ids derived from (job, notice); the send's own key; the withheld mark | each notice next run; scheduler run bound 45 s, statement timeout of the database | withheld: marked and audited once, never retried; port failure: retried next run | withheld audit rows and the withheld mark; stale `SENT` audit rows |
| `RetryDelivery` | operation ids derived from (job, notice, attempt count) | `ENGAGEMENT_RETRY_SETTINGS` (D-10); the backoff is measured from the failed attempt's recorded outcome | `failNotification` / `abandonRetry` -> `FAILED_FINAL` with its reason, flagged | `NOTIFICATION_FAILED` with `escalate: true`, the audit row; OD-W7-19 A: nothing is resent by hand |
| Erasure pass (exposed, not scheduled) | intent state under a row lock; re-read before acting | one intent per transaction, bounded batch | an intent that cannot be erased is rolled back and retained | the pass summary's retained count (runbook) |

## 7. Test plan (each key rule broken by hand once; results in section 11)

| Acceptance criterion | Test |
| --- | --- |
| AC-1 Each event is written in the same transaction as its state change | `engagement-events.integration.test.ts`: one outbox row per event-bearing record across create, queue, send, deliver, fail, retry, final failure, suppression, review request; a rolled-back command writes no event; a failing append rolls the change back; a replay appends nothing; the real outbox validates each payload |
| Every record classified | `engagement-events.contract.test.ts`: the table covers every operation; six contracts load, examples validate, builders pass the real validation, no free text, no person field |
| AC-2 Duplicate delivery creates one notification | `consumers.integration.test.ts`: each notice consumer twice, concurrently, and with the marker deleted |
| AC-3 Withdrawn consent or disabled preference reflected before the next delivery, with a lagging projection | `engagement-events.integration.test.ts`: the projection says enabled, Customer & Identity says disabled (or consent not granted): the job withholds, marks once and never retries |
| AC-4 A forced delivery failure leaves the business record unchanged and reaches OD-W7-19 | `engagement-events.integration.test.ts` and the worker's `engagement-delivery.integration.test.ts` (the business record): a failing outcome on a notice for a real Service Execution / Fulfillment event leaves the producer's rows untouched; `RetryDelivery` retries to the budget then `FAILED_FINAL` with `escalate`, `NOTIFICATION_FAILED` published, audit row |
| AC-5 Each consumer without a producer is recorded as handed on | `deferred.test.ts` |
| Export | `erasure.integration.test.ts` (D-11); Customer & Identity and worker export suites with the fourth section |
| Erasure | `erasure.integration.test.ts`: no clearance, nothing deleted; veto, nothing; cleared but window open, nothing; cleared and past, deleted and intent `DELETED`; another domain's decision skipped; out-of-order generation retried; the database refuses a delete without a cleared intent |
| Retention | `erasure.integration.test.ts` (D-13); worker `bindings.test.ts`; registry contract test |
| Composition | `application.contract.test.ts` (outbox required); `apps/api` composition test (OUTBOX); worker bootstrap (consumer names, classes) |

## 8. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-ENG-004-01 (new, lead with counsel)** | Who is told: only the record's own person (the case owner, the request's requester), or also household members who did not book (OD-W7-12 question (vi)) | Only the record's own person (D-6) |
| **OD-ENG-004-02 (re-filed by the review: owner with counsel)** | Trust & Risk checks holds on the user only, so a claim or legal hold on a work order or service request does not stop the Engagement pass. Options: (A) follow the account's intent as built, accepting that; (B) Engagement publishes its own intent (ADR-0017 participant contract) so Trust & Risk can veto it; (C) check holds by related record before deleting | The pass is not scheduled (runbook gate; pinned by `worker-shape.test.ts` and the worker bootstrap suite); when scheduled after the decision, it runs together with Identity's pass |
| OD-W7-14 | Retention of engagement records; a suppression beyond the account | Deferred classes; suppressions kept on erasure (D-12) |
| OD-ENG-001-02 | Export section | Lead-adopted A, built (D-11) |
| OD-ENG-003-01, OD-W7-10, OD-W7-11, OD-ENG-001-01, OD-ENG-001-03, OD-ENG-002-02, OD-ENG-003-02 | As in FIX-ENG-002 section 9 | Unchanged |

Registered in `docs/execution/wave-7/founder-decisions-needed.md`. Nothing is invented.

## 9. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | `PAYMENT_CAPTURED` and `PAYOUT_FAILED` consumers against the registered payloads, and their catalogue entries | Commerce (Wave 6 rows) |
| H-2 | `CAMPAIGN_SEND_REQUESTED` | Growth (Wave 9) |
| H-3 | The `RequestReview` job and `REVIEW_SUBMITTED` with OD-ENG-001-01 | FIX-HO-014 |
| H-4 | A channel that can fail (email) exercises `RetryDelivery`; the attempt id is the provider idempotency key | FIX-ENG-006 |
| H-5 | Schedule `runErasureHardDeletePass` with the Trust & Risk side at the runbook's step 2 | the owner's activation of account erasure |
| H-6 | What a flagged notice creates once Operations exists | FIX-ENG-005, Wave 8 |
| H-7 | The inbox reads only `DELIVERED`, so a withheld or stale notice is never shown | FIX-HO-017 |

## 10. Pins, migrations and validation

**Pins moved (before on `origin/main` at `d54a475a`, after on this branch):**

| Pin | Where | Before | After |
| --- | --- | ---: | ---: |
| Registered event contracts | `events:validate`; `engagement-events.contract.test.ts` | 103 | 109 (catalogued types 180, unchanged) |
| System-actor registry version / entries | `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts` | 21 / 44 | 22 / 59 |
| Worker consumers (always composed / with the export runtime) | `apps/worker/src/bootstrap.integration.test.ts` | + 11 / + 12 | (`engagement.*`, section 4) |
| Worker scheduled jobs | the same file | + 2 | `engagement-send-notification`, `engagement-retry-delivery` |
| Active retention classes; one run's batches | `platform/retention` tests, `bindings.test.ts`, `retention-deferred.test.ts`, worker bootstrap | 8; 8 | 9; 9 (`engagement-aggregate-operation`) |
| Deferred engagement classes | registry contract test, worker bootstrap | 8 (7 records + the key) | 8 (7 records + `engagement-erasure-intent`) |
| Identity's expected export sections | `EXPORT_SECTION_DOMAINS` | 2 | 3 (+ `engagement`) |
| Engagement manifest `consumes` / `ports` | `domains/engagement/manifest.yaml`, `deferred.test.ts` | 8 / 1 | 15 / 4 |
| Declared manifest ports (domain-cycle pin) | `tests/architecture/src/lib/rules/domain-cycle.test.ts` | 25 | 28 |
| Engagement repositories / methods | `transaction-required.test.ts` | 6 / 26 | 7 / 40 |
| Engagement tables; versioned roots; marked columns | `schema.integration.test.ts`, `retention.test.ts` | 8; 3; 8 | 9; 4; 12 |
| Bundled migration tables / functions | `platform/database/src/testing.ts` | | + 1 / + 4 |
| Engagement events entry exports | `public.contract.test.ts` | 0 | 10 |
| Migrations | `db:validate` | 64 | 66 (with FIX-SVC-006's `0065` merged in) |
| Routes, operations, permissions, staff routes, declared policies | | unchanged (221 operations) | unchanged |

**Every place the migration number appears.** Built under the placeholder `00XX_engagement-events-and-erasure.sql`; numbered `0066` at the review (file name and its first header line); `platform/database/src/testing.ts` names it `0066` in two comments; every other reference names it without a number (`engagement-events-and-erasure`: `platform/database/src/testing.ts`, the schema suite comments, this record, the domain README). Local validation renamed it `0067` and added two uncommitted no-op stand-ins `0065_local-stand-in.sql` and `0066_local-stand-in.sql` (another lane holds `0065`, another may take `0066`); all three were restored before committing.

**Install.** The lockfile importers of `domains/engagement` (six platform packages) and `apps/worker` (`domain-engagement`) were edited by hand; `pnpm install --frozen-lockfile --offline` refused for want of cached registry metadata (`ERR_PNPM_NO_OFFLINE_META`), and `pnpm install --frozen-lockfile` passed pnpm's supply-chain verification (registry metadata only) and linked the workspace packages; nothing else reached the network.

## 11. Completion record

Built on `req/FIX-ENG-004-engagement-events` from `origin/main` at `d54a475a`, not pushed. Review tier HIGH is next; the reviewer reads D-6, D-8, D-10, D-12 and section 8.

### Deviations from the plan

- The tombstone's window column is `erasable_from` (not `window_ends_at`): FIX-ENG-001 D-14's column-name guard forbids `window`, and the name says what it means here.
- The withheld mark has no order check against `created_at`: it is stamped with the deployable's clock, and a skew must never stop a notice being marked (the job would retry it on every run).
- The notice consumers read Customer & Identity's answer at creation (D-6), so a recipient port and the contact-facts port are both on the creation path; a failure of either is retried.
- AC-4's "business record unchanged" is proven in the worker suite (`engagement-delivery.integration.test.ts`: the export request and its account), because a domain suite may not name another schema.

### Validation (local PostgreSQL 16 `fixora_test_eng004`, Redis database 12; migration validated as `0067`)

| Check | Result |
| --- | --- |
| `pnpm build` / `typecheck` | 54/54; 88/88 |
| `pnpm lint` | 90/90 after one fix round in the new worker suite; the pre-existing `homeowner-web` warning |
| `pnpm format:check` | clean |
| `pnpm test:architecture` | 31 passed (the library's own tests, in the unit step: 250) |
| `contracts:validate` / `test:contract` | OK, 221 operations / 47 of 47 tasks |
| `events:validate` | OK, 180 catalogued types, 109 registered contracts |
| `db:validate` | OK, 67 migrations (0001..0067, with the stand-ins) |
| planning docs / `workspace:test` | OK, 152 files / 1445 passed |
| Whole unit step (`turbo run test --concurrency=1`) | 79 of 79 tasks |
| Engagement unit / contract / integration | 22 files 220 / 2 files 25 / 10 files 114 |
| Customer & Identity unit / integration | 206 / 26 files 311 |
| Diagnosis & AI unit | 394 |
| `platform/retention` unit / contract | 61 / 4 |
| `apps/worker` unit / integration | 95 / 14 files 75 (Redis database 12) |
| `apps/api` unit / integration (every file: the harness changed) | 1028 / 77 files, 731 passed, 1 todo |
| Not run | repository-wide `test:integration` and `test:e2e`; PostgreSQL 18; `platform/database` integration; no browser proof (no client) |

### Break-by-hand record

Each rule was broken once by a scripted one-edit mutation, the named suite run, the file restored. **30 of 30 caught.** The first run caught 25: row 6 ran against a stale build (re-run with the package rebuilt, caught); rows 11 and 13 were missed and their tests strengthened (a later change by the event's own instant must apply; the withheld notice must stay withheld once the send's operation key has expired); row 17 broke a redundant layer (the pass's re-check behind the selection) and was re-pointed at the selection, where the lock re-check catches it; row 25 did not apply (text moved) and was re-pointed.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | The sink swallows a failing append (AC-1) | `engagement-events.integration` |
| 2 | `queueNotification` announces an event | `engagement-events.contract` |
| 3 | `NOTIFICATION_SENT` claims a recorded consent | `engagement-events.contract` |
| 4 | Delivered announced for a non-`DELIVERED` answer | `engagement-events.contract` |
| 5 | `submitReview` mapped to no event | `engagement-events.contract` |
| 6 | The composition falls back to no outbox (D-3) | `apps/api` `composition/engagement` |
| 7 | A notice for a person who cannot read it (D-6) | `consumers.integration` |
| 8 | A missing template not acknowledged | `consumers.integration` |
| 9 | The needs-person row not keyed per event | `consumers.integration` |
| 10 | The created notice not queued | `consumers.integration` |
| 11 | The projection stamped by the consumer clock | `consumers.integration` (after the added case) |
| 12 | The withheld mark not written (D-8) | `engagement-events.integration` |
| 13 | The send job lists withheld notices | `engagement-events.integration` (after the added case) |
| 14 | A stale `SENT` recorded on every run | `engagement-events.integration` |
| 15 | The retry ignores its backoff | `engagement-events.integration` |
| 16 | A retry budget above the cap accepted | `jobs` |
| 17 | The erasure selection ignores the window | `erasure.integration` |
| 18 | A clearance after a veto undoes it | `erasure.integration` |
| 19 | Another domain's decision followed | `erasure.integration` |
| 20 | Suppressions erased with the account | `erasure.integration` |
| 21 | The export reads another person's notices | `erasure.integration` |
| 22 | The export carries the provider reference | `erasure.integration` |
| 23 | The retention actor check removed | `erasure.integration` |
| 24 | The delete guard admits any delete (migration) | `erasure.integration` |
| 25 | The jobs list drifts from the manifest | `deferred` |
| 26 | A handed-on consumer's reason dropped | `deferred` |
| 27 | A declared port dropped | `domain-cycle` |
| 28 | Identity's sections lack `engagement` | Customer & Identity `privacy-export.integration` |
| 29 | The worker binds no engagement key class | worker `bindings` |
| 30 | The projection read by an application source | `sources` |

Not broken by hand: the in-app two-transaction order of `deliverInApp` (FIX-ENG-002's; the stale-`SENT` check is its guard) and the concurrent consumer delivery race (the platform marker's).

DONE only by the reconciliation after merge to `main`. After merge: the migration applies on Development and Staging (two nullable columns, one empty table, four triggers replaced; no row touched); the worker deploy starts the twelve consumers (the export one where the export runs), the two jobs and the key retention class. With no template version on an environment, every notice consumer records `ENGAGEMENT_TEMPLATE_NOT_CONFIGURED` once per event for a person and creates nothing.

### Resync with main (2026-11-25)

The lead merged `origin/main` at `b8d36cdf` (FIX-SVC-006's `0065_service-scope-price.sql` and the other lanes merged since `e618da11`; contract operations 223) into the branch (`26c59f15`); the later docs-only `main` head `d0e87b0e` was not available locally and is not merged. Every check below passed on that merge as it stood: no pin moved and this resync changed no file beyond this note. The migration stays `0066_engagement-events-and-erasure.sql`, the next free number; FIX-COM-006 stacks `0067` after it. Re-run on the merged tree (local PostgreSQL 16 `fixora_resync_eng004`, Redis database 4): build 54/54; lint, format, typecheck clean; `test:architecture` 31; `db:validate` 66 migrations (0001..0066); `contracts:validate` 223 operations; `test:contract` passes; `events:validate` 182 types, 111 contracts; planning docs 158 files; `workspace:test` 1447. Unit: Engagement 225 (contract 26), Customer & Identity 206, Diagnosis & AI 394, `apps/worker` 95, `apps/api` 1033, `platform/database` 402, `platform/events` 54, `platform/retention` 61 (contract 4), architecture library 219, Railway manifest 285. Integration: Engagement 10 files 118, Customer & Identity 26 files 311, `apps/worker` 14 files 75, `platform/retention` 11, `apps/api` every file 77 files, 737 passed, 1 todo, `platform/database` 6 files 57. Not run: repository-wide `test:integration` and `test:e2e`, PostgreSQL 18, the break-by-hand rows.

## Review record (tier HIGH, one independent reviewer, 2026-11-25)

No Blocker; four Majors and six Minors; "mergeable after fixes". Before the fixes the branch merged `origin/main` (`e618da11`) and `origin/req/FIX-SVC-006-scope-price` (`4af288c5`, which holds `0065` and was not yet on `main`), and the migration was numbered `0066_engagement-events-and-erasure.sql`.

| Item | Finding | Outcome |
| --- | --- | --- |
| M-1 | `erasure_intents` had no INSERT guard: a row inserted CLEARED with a past window unlocked deletes | `erasure_intents_insert_guard` (BEFORE INSERT): a new tombstone is `REQUESTED` with no window, decision or deletion instant (`erasure_intents_insert_requested`); the migration's header now states what the guards hold. Test: three inserts refused; break-by-hand row 31 |
| M-2 | While CLEARED, the window and the decision instant could move | The update guard writes `erasable_from` only on the clearance and clears it only on a re-open, and `decided_at` only on a decision or a re-open (`erasure_intents_fields_fixed`). Test; rows 32, 33 |
| M-3 | A late preference event (or notice) could bring a person's row back after the erasure, and nothing could delete it | Every consumer that writes a person's row (the projection and notice creation) skips, acknowledged, when that person's tombstone is CLEARED or DELETED (`isErasureUnderway`); the delete guard also admits a user whose tombstone is DELETED; the pass re-sweeps people erased within the consumer redelivery horizon (`resweepHorizonMs`, read from the `consumer-dedupe-marker` class window, FD-14 statement 8: 30 days, the horizon Identity's export cleanup uses) and reports `swept`. Tests: a late preference and notice event write nothing; a planted row is removed by the next pass; rows 34 to 37 |
| M-4 | OD-ENG-004-02's premise was false: Trust & Risk checks holds on the user only, so a hold on a work order or service request does not stop the pass | Register entry corrected and re-filed as owner-with-counsel with options A, B, C; runbook GATE: the pass may not be scheduled until OD-ENG-004-02 is decided, and then only together with Identity's pass; nothing schedules it, pinned by `worker-shape.test.ts` (the worker offers exactly two jobs; the pass is a function) and the worker bootstrap suite (no erasure job); row 40 |
| m-1 | The stale check could re-record after the key expired and starve newer notices behind the oldest page | Durable write-once `notifications.stale_flagged_at` (guard `notifications_stale_guard`, SENT only); the query excludes flagged rows; the mark is written by a compare-and-set update that returns whether it wrote. Tests: recorded once after every key of the notice is gone; with a page of one, three runs surface both of two notices; rows 38, 39 |
| m-2 | Bystander case; wrong test file names in section 7 | Test: while one user is erasable another user's delete is refused, and the pass leaves the bystander's rows intact; section 7 names corrected; row 41 |
| m-3 | Diagnosis's new reader undocumented | Dated amendment in `docs/04-domains/03-diagnosis-ai.md` and a README section: a system reader, owner id only, decision pool, not routed |
| m-4 | No guidance for the OD-W7-19 engineer | `docs/runbooks/account-erasure.md`, "Engagement records for the OD-W7-19 engineer": the queries for `engagement.consumer.needs-person`, `engagement.notification.needs-person`, `.stale-sent`, `.withheld`, final failures, and the expected noise (one needs-person row per event while no template version exists) |
| m-5 | "The same values as Fulfillment's"; a `policyName`/`policyVersion` pair suggesting a governed policy | Reworded: engineering settings of the in-app channel, not a contact cadence. Configuration now names `maxAttempts` and `settingsVersion`; the FIX-ENG-003 rule input is filled in code as `engineering.in-app-delivery-retry` (`ENGINEERING_RETRY_SETTINGS_NAME`). A dated acceptance note in `docs/requirements/wave-7/FIX-ENG-006.md`: EMAIL's re-contact cadence is the founder's product question |
| m-6 | The export deploy hazard was mis-stated | Assembly and section consumers are all in the worker, so API-before-worker cannot happen. The real exposure: an export `PREPARING` when the new worker starts, whose request event was already settled, never gets `engagement.json` and fails at `failAfterMs`. Runbook deploy check added: no `PREPARING` export at deploy |
| Notes | `withheld_reason` in the export; NOTIFICATION_FAILED pairing | `withheld_reason` is exported (the person's own data, a closed code; no rule forbids it). The NOTIFICATION_FAILED schema holds the pairing with `allOf`/`if`/`then` (final: reason, no outcome code, escalate true; attempt failure: outcome code, attempt id, no reason, escalate false); a contract test sends each mispairing; row 42 |

### Review round: pins (measured on the merged tree)

| Pin | `origin/main` + FIX-SVC-006 | This branch |
| --- | ---: | ---: |
| Registered event contracts (catalogued types) | 105 (182) | 111 (182) |
| System-actor registry version / entries | 21 / 44 | 22 / 59 |
| Migrations | 65 | 66 (`0066_engagement-events-and-erasure.sql`) |
| Engagement repository methods | 26 | 43 (+3 this round: `markStaleFlagged`, `isErasureUnderway`, `listRecentlyErased`) |
| Engagement tables; marked columns | 8; 8 | 9; 13 (+ `notifications.stale_flagged_at`) |
| Bundled migration functions | | + 6 (this round: `erasure_intents_insert_guard()`, `notifications_stale_guard()`) |
| `platform/database` migration-gate pin (engagement tables) | 8 | 9 |
| Engagement worker scheduled jobs | | 2 (the erasure pass is not a job; `worker-shape.test.ts`) |

The other pins of section 10 are unchanged by the review round.

### Review round: validation (local PostgreSQL 16 `fixora_test_eng004`, Redis database 12)

build 54/54; lint 90/90 (the pre-existing `homeowner-web` warning); format clean; typecheck 88/88; `test:architecture` 31; `contracts:validate` 221 operations; `test:contract` 47/47; `events:validate` 182 types, 111 contracts; `db:validate` 66 migrations; planning docs 153 files; `workspace:test` 1446; whole unit step 79/79 tasks. Engagement unit 23 files 225 / contract 26 / integration 10 files 118 (`engagement-events` 9 after the stale-guard case); Customer & Identity unit 206 / integration 26 files 311; Diagnosis & AI unit 394; `platform/retention` 61 + 4; `platform/database` unit 402 / integration 6 files 57 (the migration-gate pin of engagement tables moved 8 to 9, then passed); `apps/worker` integration 14 files 75; `apps/api` integration, every file, 77 files, 732 passed, 1 todo. Not run: repository-wide `test:integration` and `test:e2e`, PostgreSQL 18.

### Review round: break-by-hand

All 42 rows were run again on the revised code. **41 caught, one equivalent mutant.** Row 14 (the stale record written on every run) is now an equivalent mutant: the stale query excludes a marked notice and the mark is written by a compare-and-set, so a notice is never offered twice and the mutated branch cannot run. Row 39 first broke the compare-and-set itself, which the query exclusion also covers (missed); it was re-pointed at the database guard and a direct rewrite case was added (caught).

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 31 | A tombstone inserted CLEARED (M-1) | `erasure.integration` |
| 32 | A CLEARED window moves (M-2) | `erasure.integration` |
| 33 | A CLEARED decision instant moves (M-2) | `erasure.integration` |
| 34 | The projection written after the erasure (M-3) | `erasure.integration` |
| 35 | A notice created after the erasure (M-3) | `erasure.integration` |
| 36 | The delete guard refuses a DELETED user (M-3) | `erasure.integration` |
| 37 | The pass does not re-sweep (M-3) | `erasure.integration` |
| 38 | The stale query ignores the mark (m-1) | `engagement-events.integration` |
| 39 | The stale mark rewritable in the database (m-1) | `engagement-events.integration` |
| 40 | The erasure pass offered as a scheduled job (M-4) | `worker-shape` |
| 41 | The pass deletes a bystander (m-2) | `erasure.integration` |
| 42 | The NOTIFICATION_FAILED pairing dropped from the schema | `engagement-events.contract` |
