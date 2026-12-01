# FIX-ENG-005 - Implementation Record (Engagement: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-7/FIX-ENG-005.md` (READY; IN PROGRESS on this branch). Wave 7, sequence 05 of 18, P0, owner `engagement`. Review tier **HIGH** (proposed): it is the evidence that puts homeowners on the Engagement endpoints and real events through its consumers, and it touches what the audit trail of a final failure records.
**Branch / worktree:** `req/FIX-ENG-005-engagement-failure-tests`, `/Users/nawaz/projects/fixora-wt-eng005`, from `origin/main` at `6acb6c13` (FIX-ENG-001 to 004 merged, migrations to `0067`). Not pushed; no pull request.
**A proving requirement** (the FIX-FUL-005 and FIX-SVC-005 shape): the deliverable is test evidence. A source change is made only where a proof finds a real defect; each is listed in section 9 with its reason and its test.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once, marked **lead-adopted**. The lead may overturn any decision in review.
**Binding:** FIX-ENG-002 (D-5, D-6, D-10, D-11, D-13; hand-off "the full authorization and failure matrix over the six routes and the system commands"), FIX-ENG-003 (D-5, D-7, D-10; hand-off "what a flagged final failure creates (OD-W7-19)"), FIX-ENG-004 (D-5 to D-12, section 6; hand-off H-6 "what a flagged notice creates once Operations exists"), the house pattern of FIX-FUL-005 and FIX-SVC-005 (two-way inventories, the nothing-written fingerprint, byte-for-byte refusals, per-shape failure codes, audit assertions, duplicate delivery), ADR-0010, ADR-0011 (S2, S4 to S6, T3, E1), ADR-0012 (R4), ADR-0014. Founder round 19 (OD-W7-03 B, OD-W7-06 A). **OD-W7-19 option A is lead-adopted** (2026-11-23) with its placeholder: a failed notice stays `FAILED_FINAL` with its reason, nothing is resent by hand, the business fact is untouched. Open and fail-closed, not settled here: OD-W7-10, OD-W7-11, OD-W7-12 (what is essential), OD-ENG-001-01, OD-ENG-001-03, OD-ENG-002-02, OD-ENG-003-01 (placeholder C), OD-ENG-003-02, OD-ENG-004-01, OD-ENG-004-02. OD-ENG-002-01 is lead-adopted (the in-app basis `NOT_REQUIRED`).

## 1. Check before building (facts read on the branch at `6acb6c13`)

| Source | Finding |
| --- | --- |
| Routes | `apps/api/src/routes/engagement.ts` declares **6** routes: 3 recipient (`listNotifications`, `getUnreadNotificationCount`, `markNotificationRead`; key checked on the caller's own `user` resource), 3 staff under `/manage` (`createMessageTemplateVersion` and `createSuppression` as power actions, `getNotificationDeliveryStatus`). The command-level non-participant refusal `ENGAGEMENT_ACTOR_NOT_PERMITTED` is mapped to the Authorizer's `AUTH_FORBIDDEN` (FIX-ENG-002 D-11) |
| Commands | `application.commands` exposes **9**: `createNotification`, `queueNotification`, `sendMessage`, `recordDeliveryStatus` (registered system actor only, `systemActor`), `markNotificationRead`, `createTemplateVersion`, `createSuppression`, `submitReview` (a user actor, `userActor`), `requestReview` (system). Beside them three application functions: `deliverInApp` (send, then the in-app answer), `retryDelivery.decideFailed`, `retryDelivery.resendInApp` (FIX-ENG-004 D-10). No command checks a permission: the route's `access` does (ADR-0011 S5); the commands check the actor's kind and, for the recipient's own records, participation |
| Queries | `application.queries` exposes **4**: `getNotifications`, `getUnreadNotificationCount` (scoped to the caller's user id), `getDeliveryStatus` (staff, no scope), `getReview` (the requested person only; not routed, OD-ENG-001-01) |
| Permissions | **5** keys (migration `0063`): `notification.read`, `notification.mark-read` (role `homeowner`, which every registration receives, OD-ID-002-03); `message-template.version.create`, `suppression.create`, `notification.delivery-status.read` (`platform_admin`) |
| Policy | **No `EvaluatePolicy` call** and no declared Engagement policy (FIX-ENG-002 D-15). Two configuration inputs exist: the quiet-hours port (`QuietHoursConfigurationPort`, a founder value under OD-W7-10; the only accepted value is `null`, so every `EMAIL` send is refused `QUIET_HOURS_UNCONFIGURED`; any other value is a `TypeError`) and the retry settings (`ENGAGEMENT_RETRY_SETTINGS`, engineering configuration of `fixora-worker` with a `settingsVersion`, FIX-ENG-004 D-10) |
| Audit | **21** actions written by `src/` (source scan): `engagement.notification.` `created`, `queued`, `sent`, `withheld`, `delivery-recorded`, `read`, `retry-scheduled`, `failed-final`, `needs-person`, `stale-sent`; `engagement.message-template.version-created`; `engagement.suppression.created`; `engagement.review.requested`; `engagement.consumer.needs-person`; `engagement.erasure.` `requested`, `linked`, `reopened`, `cleared`, `vetoed`, `deleted`; `engagement.privacy_export.section_written` |
| Events published | 6 (`NOTIFICATION_CREATED`, `_SENT`, `_DELIVERED`, `_FAILED`, `SUPPRESSION_CREATED`, `REVIEW_REQUESTED`), each through the outbox sink in the transaction of its record (FIX-ENG-004 D-2) |
| Events consumed | **12** consumers on 12 event types: six notice consumers (`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `SCOPE_CHANGE_REQUESTED` and `WORK_COMPLETED` (Part B, built with Part A), `PRIVACY_EXPORT_READY`), the preference projection (`COMMUNICATION_PREFERENCE_CHANGED`), the export section (`PRIVACY_EXPORT_REQUESTED`), four erasure consumers (`USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED`, `_VETOED`). Handed on with a reason (`deferred.ts`): `PAYMENT_CAPTURED`, `PAYOUT_FAILED`, `CAMPAIGN_SEND_REQUESTED`, `CONSENT_WITHDRAWN`, `SCOPE_CHANGE_APPROVED`, `_REJECTED`, `CUSTOMER_SIGNED_OFF`, `TRUST_RISK_DELETION_REOPENED` |
| Jobs | 2 scheduled (`engagement.send-notification`, `engagement.retry-delivery`); the erasure pass is exposed, never scheduled (OD-ENG-004-02). Not built with reasons: `ProcessProviderDeliveryWebhook` (FIX-ENG-006), `RequestReview` (FIX-HO-014), `ConversationRetention` (OD-W7-11) |
| Ports | `ContactFacts` (Customer & Identity `GetContactFacts`, decision pool), three recipient ports (Diagnosis, Fulfillment, Service Execution lookups on the decision pool), `QuietHoursConfiguration`, `TransitionSink` (the outbox writer) |
| Existing proofs | `engagement-routes.integration` (5 HTTP tests: own inbox, AC-3 byte-alike refusals of mark-read, AC-1 no preference, the reader-permission case, AC-2 port failure, staff-only basics); domain `application.integration` (21), `consumers.integration` (duplicate, concurrent and marker-less delivery of the six notice consumers), `engagement-events.integration` (lagging projection, port failure, the retry budget, abandon, stale `SENT`), `erasure.integration` (the erasure participant and the export section), the worker's `engagement-delivery.integration` (one notice per event through the router, a forced failure, the export request unchanged). **No suite crosses every route with every actor kind, none holds a route or command inventory, none fingerprints a denial over HTTP, none runs every consumer's duplicate delivery, none scans every audit row and log line** |
| OD-W7-19 fallback as built | The named engineer reads the audit rows and the `FAILED_FINAL` notices with the read-only queries of `docs/runbooks/account-erasure.md` ("Engagement records for the OD-W7-19 engineer") and the staff `getNotificationDeliveryStatus`; nothing moves a `FAILED_FINAL` notice (terminal) and nothing is resent by hand |
| Claude prompt | None for Wave 7 |

Nothing stops the work. **No ADR** (no technology, deployable, port rule or boundary change). **No migration** expected (0068 and 0069 are reserved for the Commerce lane; if one were needed, the lane stops and reports). **No contract change** expected (the requirement: "API Contracts: None new").

## 2. Decisions

| ID | Topic | Adopted option (**lead-adopted**) | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Where the tests live | The HTTP matrix, the real consent port cases and the OD-W7-19 fallback over HTTP in `apps/api` (`engagement-matrix.integration.test.ts`: the real pipeline, `Authorizer`, Customer & Identity seeds and the real `ContactFacts` adapter). The command-level actor matrix, the consent and policy batteries, audit and the failure battery in the domain package over real PostgreSQL with scripted ports (`authorization-matrix`, `failures`, `audit` suites). The router's poison and exhaustion path in `apps/worker` (`engagement-delivery.integration.test.ts`, extended) | One file |
| D-2 | Actor kinds over HTTP (requirement step 1) | 12 kinds: **anonymous**; **stranger** (signed in, the `homeowner` role every registration gets, no household); **recipient** (the notice's own person, with a household); **member** (a member of the recipient's household); **other homeowner** (another household); **technician** (a company technician, still holding `homeowner`); **partner only** (a contractor administrator whose `homeowner` role is revoked: no Engagement key); **no role** (every role revoked); **staff** (`platform_admin`, two factors, a young session); **staff one factor**; **staff too old**; **staff not recent** (two factors, signed in 20 minutes ago). Beyond the cross product: a suspended recipient, the recipient whose `homeowner` role was revoked | Fewer kinds |
| D-3 | Two-way inventories | HTTP: the rows equal `engagementRoutes(stubEngagementRoutes())` by operation id, permission key, method and `/manage/` placement; a seventh route without a row, or a row for a vanished route, fails. Domain: every key of `application.commands` and `application.queries`, plus `deliverInApp`, `retryDelivery.decideFailed` and `retryDelivery.resendInApp`, has a command-level row, and every row names an existing key. Audit: the actions the suites observe equal the 21 literals a source scan of `src/` finds (a new action without an inventory entry fails) | A count only |
| D-4 | Nothing written | A fingerprint of every `engagement` table (an md5 of the ordered rows of each of the nine tables, `aggregate_operations` included), the count of `platform.audit_events` rows whose action starts `engagement.` and of `platform.outbox_events` rows whose type starts `fixora.engagement.` (the API suite; the domain suite reads audit and outbox through the platform test readers by actor and aggregate). Equal before and after every refusal | Counts of one table |
| D-5 | Enumeration resistance (requirement step 1) | Within a row every 403 compares byte for byte (status, the whole error block without the request ids of `meta`, `content-type`, `cache-control`, the absence of `idempotency-replayed`) with one reference answer (a stranger marking an unknown notice read), and an unknown notice id answers the same. **Not checked:** the unknown-id comparison on the staff routes (staff are told `ENGAGEMENT_NOTIFICATION_NOT_FOUND`, FIX-ENG-002), and the list cursor, whose unknown and foreign values answer one 400 (`ENGAGEMENT_REQUEST_INVALID`), compared alike | Status-only checks |
| D-6 | Allowed answers | The recipient routes are allowed to every kind holding `notification.read` / `notification.mark-read`; what an allowed caller sees is then proved: the list holds the fixture notice for the recipient only, every caller's unread count equals the count of that caller's own delivered unread in-app notices (read from the table), mark-read of the recipient's notice succeeds for the recipient only and answers the one 403 for every other kind (the command's D-11 refusal). Staff rows: 201, 201, 200 | Treating every homeowner but the recipient as denied (they hold the key) |
| D-7 | Consent and preference (requirement step 2) | Each failure mode sends nothing: no attempt, no `NOTIFICATION_SENT`, no inbox entry. Over HTTP with the real Customer & Identity read: never set, switched on then off (withdrawn), a suspended account, a revoked reader role, the port rejecting. In the domain with the scripted port: `NOT_GRANTED`, `UNDECIDED`, `NOT_SET`, `DISABLED`, a malformed answer, a rejection, the pool's acquire-timeout rejection, no port composed, the lagging projection; at the first send, at the retry (`abandonRetry`, `NOT_ELIGIBLE`) and at creation (the consumer creates nothing for a person who cannot read in-app). **A port that never settles is not proved**: no per-port deadline exists; the decision pool's acquire wait and statement timeout bound the real adapter (the FIX-FUL-005 H-F5-1 and FIX-SVC-005 D-8 position) | One shared case |
| D-8 | Policy versions (requirement step 3) | **Founder values read from configuration:** only the quiet-hours input (OD-W7-10). None configured: every `EMAIL` send withheld `QUIET_HOURS_UNCONFIGURED`, in-app not held; any value (a "version" nobody decided, an unknown answer) is a `TypeError` that writes nothing; a failing read is `ENGAGEMENT_PORT_UNAVAILABLE` and writes nothing. **Engineering configuration with a version:** the retry settings. None (`null`) or a malformed value: the final failure `RETRY_POLICY_UNCONFIGURED`, never a retry; a changed `settingsVersion` between two decisions: each decision's record names the version it used (F-1 if the record does not) | Treating the retry settings as a founder value (they are not: FIX-ENG-004 D-10) |
| D-9 | Audit (requirement step 4) | A lifecycle that produces all 21 actions; for each row: the actor is the registered system actor or the acting user, the resource is the aggregate, the summaries hold ids, states, versions, closed codes, counts and flags only. The forbidden scan: the recipient's user id (outside the actor field when the recipient acts), the template body and subject needles, a provider reference needle, the suppressed person's id, an address needle, never in any summary, reason or resource of any row, nor in any log line of the composition's sink (domain) or the API's sink. A refusal writes no row; a replay writes no second row. "Manual resends": none exist (OD-W7-19 placeholder: nothing is resent by hand), proved by the terminal-state refusals of D-11 | Spot checks |
| D-10 | Duplicate delivery (requirement "Events Consumed") | Every one of the 12 consumers: delivered twice through `consumeOnce` (the second `duplicate`), a concurrent pair (one `applied`, one `duplicate`), and a third time by calling the handler directly with no marker (a delivery past the marker horizon): after the first application the fingerprint of everything the consumer may write (its rows, audit rows, outbox rows) does not change. Out of order: an older preference after a newer one; an erasure decision before its request (retryable, nothing written) and a veto before a clearance; a notice event whose record is unknown. Poison: a payload no contract admits is refused by the router and recorded in `platform.job_failures` (`EVENT_CONTRACT_VIOLATION`), never applied; a schema-valid payload a consumer refuses (a `TypeError`) writes nothing, is retried and, exhausted, recorded per consumer | Notice consumers only |
| D-11 | Failure paths (requirement step 5) | The provider-ambiguity stub: an answer not yet received leaves `SENT` with an open attempt, `UNKNOWN` keeps `SENT` and flags a person once, a stale open attempt is recorded once; retry exhaustion, a permanent failure and a refused recheck at the retry end `FAILED_FINAL` with their reasons, `NOTIFICATION_FAILED` with `escalate: true` and one `failed-final` row. **The OD-W7-19 fallback:** a `FAILED_FINAL` notice is refused by every command that could move or resend it (`sendMessage`, `recordDeliveryStatus`, `decideFailed`, `resendInApp`, `queueNotification`) with the state-transition code and nothing written; the jobs never select it; the staff read shows it `FAILED_FINAL`. The business record that triggered it is unchanged (the worker suite reads it) | A manual resend (forbidden by the placeholder) |
| D-12 | The failure battery's remaining shapes | A stale `expected_version` on every command that takes one (`VERSION_CONFLICT`, nothing written); an idempotent replay of every command (unchanged, no second audit or event row) and an operation id reused for another command (`ENGAGEMENT_IDEMPOTENCY_MISMATCH`); a concurrent pair on the exclusive moves (two sends, two mark-reads, two queues, two template appends) | |
| D-13 | Break by hand | Each key rule broken once in the source, the named suite run, the file restored; section 10 | |

None of D-1 to D-13 is a Constitution section 31 trigger.

## 3. HTTP matrix (6 routes x 12 kinds, real `Authorizer`)

Every kind not allowed is denied: 401 `AUTH_REQUIRED` (anonymous); on a staff route `AUTH_MULTI_FACTOR_REQUIRED` (staff one factor), `AUTH_SESSION_TOO_OLD` (staff too old), `AUTH_RECENT_SIGN_IN_REQUIRED` (staff not recent, power actions only); otherwise the one `AUTH_FORBIDDEN` block. Nothing a denial reaches writes anything (D-4).

| Route | Key | Allowed | Allowed answer |
| --- | --- | --- | --- |
| `listNotifications` | `notification.read` | every kind holding the key (all but anonymous, partner only, no role) | 200; the fixture notice listed for the recipient only |
| `getUnreadNotificationCount` | `notification.read` | the same | 200; equal to the caller's own unread delivered in-app notices |
| `markNotificationRead` (the recipient's delivered notice) | `notification.mark-read` | recipient | 200; every other key holder: the one 403 (command D-11) |
| `createMessageTemplateVersion` (power action) | `message-template.version.create` | staff | 201 |
| `createSuppression` (power action) | `suppression.create` | staff | 201 |
| `getNotificationDeliveryStatus` | `notification.delivery-status.read` | staff, staff not recent | 200 |

## 4. Command-level matrix (domain, real PostgreSQL)

Nine actor shapes: the recipient (`{ type: 'user' }`), another user, a staff user (commands do not check permissions; the route did), a registered consumer actor, a registered job actor, another domain's registered system actor (`foreignSystem`, added for G-ENG-005-2), the anonymous registry entry, an unregistered system id, a malformed actor. Queries take the three user shapes and the malformed actor only. System commands (`createNotification`, `queueNotification`, `sendMessage`, `recordDeliveryStatus`, `requestReview`, `deliverInApp`, `decideFailed`, `resendInApp`) accept exactly the registered non-anonymous system actors (else a `TypeError` naming the command, nothing written); user commands (`markNotificationRead`, `createTemplateVersion`, `createSuppression`, `submitReview`) accept exactly a user actor; `markNotificationRead`, `submitReview` and `getReview` answer `ENGAGEMENT_ACTOR_NOT_PERMITTED` to anyone but their person, alike for an unknown id; `getNotifications` and `getUnreadNotificationCount` read only the caller's own rows; `getDeliveryStatus` is unscoped (staff-only at the route).

## 5. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| The authorization matrix covers every route and actor kind with two-way inventories | `apps/api/src/engagement-matrix.integration.test.ts` (6 routes x 12 kinds, the route inventory); `domains/engagement/src/application/commands/authorization-matrix.integration.test.ts` (every command, query and application function x 9 actor shapes, the application inventory) |
| Every consent and preference failure mode sends nothing (tested) | `engagement-matrix.integration` (the real Customer & Identity read); `failures.integration` "consent and preference" (the scripted port, at send, retry and creation) |
| A forced failure ends in the OD-W7-19 fallback and a recorded resolution, with the business record unchanged (the reading of "recorded resolution": section 6) | `failures.integration` "OD-W7-19"; `engagement-matrix.integration` (the staff read of the `FAILED_FINAL` notice); `apps/worker/src/engagement-delivery.integration.test.ts` (the export request unchanged; the poison and exhaustion rows) |
| Duplicate delivery of every consumed event is proved idempotent | `failures.integration` "duplicate delivery" (12 consumers x duplicate, concurrent, marker-less) |
| Policy-version behaviour | `failures.integration` "policy versions" |
| Audit summaries without message content | `audit.integration.test.ts` (21 actions, the forbidden scan of rows and logs); the API matrix's log scan |
| Each key rule broken by hand once | Section 10 |

## 6. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W7-19 (lead-adopted A) | The person's tool until Operations | Proved: a `FAILED_FINAL` notice is moved or resent by nothing; its resolution is the final-failure record (audit row with reason and `escalate`, `NOTIFICATION_FAILED` final); what is missing for a person is G-ENG-005-1 |
| OD-W7-12 (essential), OD-W7-10, OD-ENG-002-02, OD-ENG-003-01 | As in FIX-ENG-002 section 9 | Unchanged; the battery proves each placeholder sends less, never more |

**AC-3, "a recorded resolution" (lead ruling, FIX-ENG-005 review, 2026-11-27).** The criterion is met by the record of the final failure itself: the `engagement.notification.failed-final` audit row with its `reason` and `escalate: true`, and `NOTIFICATION_FAILED` with `final: true`. A record that a person resolved the flagged notice does not exist and is not built here; G-ENG-005-1 registers it.

**OD-W7-19 option A, second leg, not tested here.** Option A is the audited script or client of a named engineer calling only Engagement commands, "plus the existing workflow health metrics (FIX-OBS-003) for a growing failed-notification count". FIX-ENG-005 tests the first leg only. FIX-OBS-003 exposes no such metric: it built the outbox backlog, open `platform.job_failures` and queue-depth gauges and the per-domain convention (FIX-OBS-003 D6), and no Engagement gauge exists; a `FAILED_FINAL` notice raises none of those gauges. The leg is carried to FIX-VS-010's forced-failure run, and the missing gauge is registered as **G-ENG-005-3**. Built 2026-12-01 under `docs/implementation/G-ENG-005-3-plan.md`: `engagement.notification.failed_final` and `engagement.notification.needs_person` (with `.oldest_age`, by `channel`), sampled by `fixora-worker`; FIX-VS-010's forced-failure run reads them.

Nothing is invented: no quiet hour, cap, consent wording, retention period or retry count. The retry budgets in the tests are the engineering settings `fixora-worker` already binds (FIX-ENG-004 D-10) or the test's own (one attempt).

## 7. Production changes

Two, each forced by a proof (section 9). No migration, route, contract, permission, event, consumer, job or retention class. No dated specification amendment: neither change alters behaviour the specification describes (F-1 adds two closed fields to an audit summary; F-2 makes the export section do what its record already said, "a retry rewrites nothing").

## 8. Gaps registered (Wave 7 register, `docs/execution/wave-7/founder-decisions-needed.md`)

| Id | Gap | Why not fixed here |
| --- | --- | --- |
| **G-ENG-005-1** | No command records that a person resolved a flagged notice; the staff delivery-status read shows neither the final nor the withheld reason; no staff list of flagged notices exists (the engineer uses the runbook's read-only queries) | A command, a list or new response fields change the API contract; the requirement adds none. Recommended for the OD-W5-02 option B surface before invited users |
| **G-ENG-005-2** | The system commands accept any registered system actor, another domain's included | Not an exposure (only a composition root reaches them); narrowing changes FIX-ENG-002's decided rule and another suite's actor |
| **G-ENG-005-3** (review round, 2026-11-27) | No workflow health metric counts failed notifications (OD-W7-19 option A's second leg); FIX-OBS-003 built only the convention | A gauge is new worker telemetry outside a proving requirement; carried to FIX-VS-010's forced-failure run, recommended built before it. Built 2026-12-01 (`docs/implementation/G-ENG-005-3-plan.md`) |
| Not proved | A port that never settles (no per-port deadline; the FIX-FUL-005 H-F5-1 position) | Platform-wide; the decision pool's acquire wait and statement timeout bound the real adapter |
| Note for the lead | Home Intelligence's and Diagnosis's export-section consumers have the shape F-2 fixed here (an audit row on every handler run); not verified, outside this domain | Another domain's code |

## 9. Findings

| ID | Finding | Change | Test |
| --- | --- | --- | --- |
| F-1 | A retry decision recorded nowhere which retry settings and version it used: the transition record carried them, but `scheduleRetry` publishes no event and the audit rows of `retry-scheduled`, `failed-final` (from `decideFailed`) and the resend's `sent` named none, although FIX-ENG-003 review m6 and FIX-ENG-004 D-10 say the decision's record names them | `notification-commands.ts`: those three audit rows carry `retry_settings` and `retry_settings_version` (`null` when nothing readable was configured) | `failures.integration` "retry settings, a changed version" (failed on the unchanged source: every value `undefined`); B11 |
| F-2 | The export-section consumer, reached without its platform marker (the house's marker-less redelivery), wrote the section again and a second `engagement.privacy_export.section_written` audit row, and would recreate a section the export cleanup had removed | `privacy-export-section.ts`: an operation key derived from the consumer and the export, claimed in the audit row's transaction (the `recordNeedsPerson` shape); a second run writes nothing and answers `skipped` | `failures.integration` "engagement.privacy-export: ... marker-less redelivery changes nothing" (failed on the unchanged source: `applied`); B8 |

Two notes on the findings. The `failed-final` row written by `abandonRetry` (a refused recheck at the retry, `retryNotificationCommand`) deliberately carries no retry settings: it is an eligibility decision (`eligibility_reason`), not a budget one, so no settings were used. F-2's operation key is filed under aggregate type `'Notification'` (copying `recordNeedsPerson`) in `engagement.aggregate_operations`, which has the 30-day retention (FD-14): a marker-less redelivery more than 30 days after the first would write the section again, and the platform consumer marker's horizon is the main guard.

## 10. Break-by-hand table

Each key rule broken once by a scripted one-edit mutation, the named suites run under the integration lock, the file restored with `git checkout`; the tree was clean afterwards. **22 of 23 caught by the named integration suites; B17 is an equivalent mutant at the HTTP level and is not counted as an integration catch** (it is caught only by unit suites). Two qualifications. (1) The script rebuilt the domain package before a suite in `apps/` only for a mutation that needed it and did not rebuild after restoring it, so the `apps/api` runs of B2 to B5 carried B1's mutation and those of B16 and B17 carried B15's in `dist`: B4 and B16 are still caught by tests that do not read `dist` (the inventory, the `createSuppression` row), and B17 was re-run alone on a clean build. (2) B17 is an **equivalent mutant at the HTTP level** (another layer still refuses the weak staff sessions; the clean re-run passed 13 of 13); it is caught by the unit suites `apps/api/src/staff-routes.test.ts` and `routes/engagement.test.ts`. B23 is caught bluntly: the extra arrow breaks the machine's own table validation, so every send in the suite fails. The API suite was run three more times on the clean tree: 13 of 13 each time.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| B1 | Mark-read without the recipient check (D-11) | `authorization-matrix`, `engagement-matrix` |
| B2 | The anonymous registry entry accepted as a system actor | `authorization-matrix` (every system row) |
| B3 | The command refusal not mapped to the Authorizer's answer | `engagement-matrix` (byte-for-byte rows) |
| B4 | A route without a matrix row | `engagement-matrix` inventory |
| B5 | An application command without a matrix row | `authorization-matrix` inventory |
| B6 | A notice consumer creates a notice per delivery | `failures` (the six notice consumers) |
| B7 | An erasure consumer audits a duplicate | `failures` (`engagement.deletion-due`) |
| B8 | F-2 undone | `failures` (`engagement.privacy-export`) |
| B9 | The queue move writes no audit row | `audit` (inventory and lifecycle) |
| B10 | An audit row carries the recipient | `audit` (forbidden scan) |
| B11 | F-1 undone | `failures` (changed settings version) |
| B12 | A consent nobody decided read as granted | `failures` (first send, retry, creation) |
| B13 | A port failure read as a pass | `failures` (first send, retry) and `engagement-matrix` (D-7) |
| B14 | A quiet-hours value accepted (OD-W7-10) | `failures` (quiet hours) |
| B15 | The retry budget allows one attempt too many | `failures` and `engagement-matrix` (OD-W7-19) |
| B16 | `createSuppression` no longer a power action | `engagement-matrix` (inventory, `staffNotRecent` cell) |
| B17 | The delivery-status read loses the staff session rules | not caught by an integration suite (HTTP-level equivalent); caught by unit `staff-routes`, `routes/engagement` |
| B18 | The inbox reads every recipient's notices | `authorization-matrix`, `engagement-matrix` |
| B19 | A log line carries the suppressed person's id | `audit` (log scan), `engagement-matrix` (log scan) |
| B20 | A new audit action without an inventory entry | `audit` inventory |
| B21 | A stale `expected_version` accepted | `failures` (stale versions) |
| B22 | A replayed operation applies again | `failures` (replays) |
| B23 | An arrow out of `FAILED_FINAL` (a final failure resent) | `failures` (every send; table validation) |

## 11. Completion record

Built on `req/FIX-ENG-005-engagement-failure-tests` from `origin/main` at `6acb6c13`, not pushed. Review tier HIGH is proposed (header); the reviewer reads D-5, D-7, D-11, sections 8 and 9.

### What changed

- **Engagement** (`domains/engagement`): F-1 (`notification-commands.ts`), F-2 (`privacy-export-section.ts`); new suites `authorization-matrix.integration.test.ts` (19 tests), `failures.integration.test.ts` (55), `audit.integration.test.ts` (3); `proving.test-support.ts`; `engagement-app.test-support.ts` exposes the world's log sink; README section.
- **API**: `apps/api/src/engagement-matrix.integration.test.ts` (13 tests).
- **Worker**: one test added to `apps/worker/src/engagement-delivery.integration.test.ts` (forged job, exhaustion, recovery).
- **Docs**: this record; G-ENG-005-1 and -2 in the Wave 7 register (G-ENG-005-3 added in the review round); the requirement status IN PROGRESS.

### Validation

Review fix round (2026-11-27, commit `242f09d3` on head `27d8f502`): a test and docs change only, so the change-scoped battery ran. Integration runs were under the integration lock with `DATABASE_URL=postgres://nawaz@localhost:5432/fixora_test_eng005` and Redis database 1. No run fell in the 08:55 to 08:59 window. In that window another agent's mutation script changed and restored production files in this worktree; `git diff 27d8f502 HEAD` over those five files is empty.

| Command | Result |
| --- | --- |
| `pnpm typecheck` | 90 of 90 tasks successful |
| `pnpm lint` | 92 of 92 tasks successful |
| `pnpm format:check` | all matched files use Prettier code style |
| `node scripts/engineering-control/check-planning-docs.mjs` | Planning docs OK (165 files) |
| `pnpm exec vitest run` in `domains/engagement` (unit) | 23 files, 225 of 225 passed |
| `pnpm exec vitest run --config vitest.integration.config.ts src/application/commands/failures.integration.test.ts` | 55 of 55 passed |
| `pnpm test:integration` in `domains/engagement` | 13 files, 195 of 195 passed |

The build round's battery (the 23 mutations of section 10 and the suites they name) ran before this round and was not rerun in full. No production file changed in this round.

**Break by hand, review round.** The tree was committed before the mutation and restored with `git checkout` afterwards:

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| R1 | F-1 undone on the `failed-final` branch of `decideFailed` only (`retry_settings` and `retry_settings_version` removed from the summary; `retry-scheduled` and `sent` keep them) | `failures` 4 of 55: the three `RETRY_POLICY_UNCONFIGURED` cases (`retry_settings: null` and `retry_settings_version: null` expected) and "a changed version" (`failed-final` with v2's name and version expected). The same mutation survived the build-round suite (55 of 55) |

The build round's break-by-hand table is section 10 (B1 to B23).
