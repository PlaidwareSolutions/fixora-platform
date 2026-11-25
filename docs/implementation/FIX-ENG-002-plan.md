# FIX-ENG-002 - Implementation Record

**Requirement:** `docs/requirements/wave-7/FIX-ENG-002.md` (READY; IN PROGRESS on this branch). Wave 7, sequence 03 of 18, P0, owner `engagement`. Review tier HIGH: two migrations (identity permission rows; one inbox column), CONFIDENTIAL notification and suppression records behind new routes, a cross-domain port on Customer & Identity, and a change to Customer & Identity's topic vocabulary (IDN2-F2).
**Branch:** `req/FIX-ENG-002-engagement-application`, worktree `/Users/nawaz/projects/fixora-eng002`, from `origin/main` at `7a9fdf89` (FIX-ENG-001 merged as `0059`, FIX-ENG-003 merged, latest migration `0062`). Not pushed; no pull request.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once. The lead may overturn any decision in review.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012, ADR-0014 Accepted; FD-14 statement 8 (idempotency keys 30 days); founder round 19: OD-W7-02 (the messaging foundation, this row included, may start beside Wave 5), OD-W7-03 option B (in-app plus email; email switched off until counsel and a provider; no SMS or push), OD-W7-06 option A (private feedback only; referrals Wave 9; the founder names the questions); lead-adopted OD-W7-18 option A (the catalogue and the topics `service_updates`, `account_notices`; technician notices deferred), OD-W7-19 option A. Open with fail-closed placeholders kept here: OD-W7-10 (quiet hours: every email send refused), OD-W7-11 (no conversation), OD-W7-12 (counsel: consent law; "in-app only for real people; every preference defaults to off where it is not essential"), OD-W7-13 (wording: content-free notices), OD-W7-14 (retention), OD-ENG-001-01 (feedback questions), OD-ENG-001-03 (no suppression lift), OD-ENG-003-01 (a notice withheld at its first send stays `QUEUED`; an unresolved `SENT` stays flagged), OD-ENG-003-02 (moderation), "essential" and "critical" (OD-W7-12, OD-W7-18).

## 1. Check before building (facts read on `origin/main` at `7a9fdf89`)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-ENG-001 (`0059`: eight tables, six repositories, `aggregate_operations`), FIX-ENG-003 (pure operations, minted changes, `deliveryEligibility`, `deliveryOutcomeStep`), FIX-ID-002 (Customer & Identity application and facade), FIX-ID-005 (`Authorizer`), FIX-API-003 (idempotency keys), FIX-API-004 (`expected_version`), FIX-RISK-002, FIX-PLAT-008 are DONE on `main` |
| Application layer | `domains/engagement/src/application/` holds only `.gitkeep`; `contracts/public.ts` exports vocabularies; `contracts/events.ts` is empty; no route, permission, port or audit exists for the domain; `apps/api` does not depend on `@fixora/domain-engagement` |
| FIX-ENG-003 hand-offs (plan section 8) | Save only minted changes; the send shape (append the attempt, reload, read live consent, preference and suppressions, call the operation, save; the channel call after the commit); an architecture or source test that the fact builder imports only Customer & Identity's public port and never the projection; the quiet-hours configuration **input** (D-9 there names this row); whether the retry configuration is a governed policy; the notification type to topic mapping (OD-W7-18); "the in-app channel records an attempt and its `DELIVERED` outcome, then `recordDelivered`" |
| FIX-ENG-001 hand-offs (plan section 7) | The in-app channel and its read state ("an expand migration if it needs a column"); the catalogue mapping; `related_record_type` held to the catalogue (m9); consent and preference read live, a missing row read as off; `SubmitReview` refused until OD-ENG-001-01; publish the DTOs |
| Customer & Identity | Five FD-14 consent types (media, audio, AI training, marketing, waitlist): **none covers transactional messaging** (OD-W7-12 question (v) asks whether a sixth is needed). `COMMUNICATION_TOPICS = ['marketing']` in `UpdateCommunicationPreference` ("until the Engagement requirement declares the vocabulary", IDN2-F2); the `0012` marketing-consent guard applies to marketing topics only, so new topics need no migration. The facade has no preference read. Channels are free snake_case keys. Account statuses `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `CLOSED` |
| Register, OD-W7-12 placeholder | "In-app only for real people; external channels exist only in test environments with test addresses; every preference defaults to off where it is not essential". OD-W7-12 "Blocks: switching on any external channel for real people. Not the build." The requirement's policy section: "none exists, so nothing external is sent": in-app delivery is expected to work under the placeholders |
| OD-W7-18 option A | Homeowner **in-app** notices for `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED`, `PRIVACY_EXPORT_READY`; topics `service_updates` and `account_notices` ("not switch-off-able while a job is open") beside `marketing` (unchanged, still not sent); technician notices deferred. No email notice is in the catalogue |
| Precedent | FIX-SVC-002 (plan and `apps/api/src/routes/service-execution.ts`, `composition/service-execution.ts`, `service-routes.integration.test.ts`) and FIX-FUL-002: `application/commands`, `queries`, `ports`, `contracts/application.ts` (the `./application` entry), a composition in `apps/api`, one route module, permissions declared in the domain and seeded by a Customer & Identity migration, the non-participant refusal mapped to `AUTH_FORBIDDEN`, a pending transition sink until the events row, the bounded serialization retry, keyset lists (`limit`, `after`, `next_after`) |
| API specification section 13 | `GET /api/v1/notifications` (homeowner); section 10: cursor pagination for growing collections |
| Claude prompt | None for Wave 7 (`docs/prompts/` holds waves 0 to 2) |
| Migration numbering | `0062` is the latest on `main`; another lane may take the next number. Both files were built under a placeholder name; the lead numbered them `0063` and `0064` at merge (section 10) |

Nothing stops the work. No ADR: no technology, vendor or deployable changes; the port is depth 1 on the decision pool (ADR-0011 S2, P1) and acyclic (Customer & Identity declares no port on Engagement).

## 2. Specification section 24 decision list

| Item | For FIX-ENG-002 |
| --- | --- |
| aggregate | `Notification` (with its delivery attempts), `MessageTemplate` (with its versions), `Suppression`, `Review` (FIX-ENG-001 D-1) |
| command/query | Section 3 and section 4 of this record |
| state transition | Only through the FIX-ENG-003 operations; every save takes their minted change. Marking read is not a state move (D-9) |
| invariants | 1 and 2 by the live fact read and `deliveryEligibility` (D-5, D-6); 3 by construction (no producer transaction is touched; the in-app delivery is its own transaction, D-7); 4 by the template version loaded per send; 5 no provider reference leaves the domain; 6 flagged records go to the sink (D-14) |
| authorization | Route `access` before any transaction (ADR-0011 S5): the recipient's own routes on the user resource; staff routes under `/api/v1/manage`. Then the command's own check (D-11) |
| policy | No `EvaluatePolicy` call: no rule here has a governed value (D-15); quiet hours stay unconfigured (D-8); retry is engineering configuration bound by FIX-ENG-004 (D-16) |
| persistence owner | `engagement`; migrations `0063_identity-engagement-permissions.sql` (owner `customer-identity`) and `0064_engagement-notification-read.sql` (owner `engagement`) |
| sync dependencies | Customer & Identity `GetContactFacts` through the `ContactFacts` port on the decision pool (D-5) |
| published events | None (FIX-ENG-004). Every state-changing command hands its transition records to the pending sink (D-14) |
| consumed events | None (FIX-ENG-004); `CreateNotification` is what its consumers call |
| idempotency | `Idempotency-Key` on every POST (FIX-API-003); an operation id per handler run claimed in `engagement.aggregate_operations`; natural keys where they exist (D-12) |
| audit | One `platform.audit_events` row per state-changing command and per withheld send: actor, action, resource, before and after state and version, closed codes; never a user id of the recipient, a body, a subject, a provider reference or an address (D-13) |
| failure behavior | Stable codes (section 5); every port failure, timeout or unknown answer is `ENGAGEMENT_PORT_UNAVAILABLE` or a refusal, never a pass (ADR-0011 S6) |
| tests | Section 8 |

## 3. Commands

Every command takes its actor from the caller (a route's `request.actor`, or a registered system actor for the commands FIX-ENG-004's consumers and jobs run), never from a body; runs in the caller's transaction; lets every refusal propagate so the unit of work rolls back; saves only minted changes; writes one audit row; hands the transition records to the sink.

| Command (spec section 7) | Actor | Route | What it runs, in one transaction |
| --- | --- | --- | --- |
| `CreateNotification` | registered system actor (FIX-ENG-004's consumers) | none | The type must be in the catalogue (D-3) with the channel it names; the related record type is the catalogue's; the latest version of the catalogue template on that channel is loaded (none: `ENGAGEMENT_TEMPLATE_NOT_CONFIGURED`); `createNotificationForEvent` (the source event id is required: one event, one notice per recipient, type and channel; a replay returns the notice with `created: false`) |
| `QueueNotification` | system | none | `queueNotification`, save |
| `SendMessage` (first send) | system | none | D-6: load; read the live facts through the port; load suppressions and the template version; `deliveryEligibility`; refused: **no attempt, the notice stays `QUEUED`, an audit row `engagement.notification.withheld` with the reason, result `withheld`** (OD-ENG-003-01 placeholder); eligible: append the attempt under the version, reload, `dispatchNotification` with the same facts (it rechecks), save. The channel call follows the commit (D-7) |
| `RecordDeliveryStatus` | system (a channel) | none | Records the attempt's outcome (written once, under the version), reloads, asks `deliveryOutcomeStep`: `recordDelivered` or `recordDeliveryFailed` and save; `NEEDS_PERSON` writes no move and is handed to the sink flagged (D-14); the outcome must be in `DELIVERY_OUTCOMES` |
| `CreateTemplateVersion` | `platform_admin` (`message-template.version.create`), staff power action (D-10) | `POST /manage/message-template-versions` | Template key and channel must be a catalogue pair (D-3); finds or creates the template, appends the version under the template's version (`expected_version` optional, compared when given) |
| `CreateSuppression` | `platform_admin` (`suppression.create`), staff power action (D-10) | `POST /manage/suppressions` | Appends a suppression (user reference, channel, an opaque reason code), effective now; the operation id is the suppression id (D-12). No lift exists (OD-ENG-001-03) |
| `RequestReview` | system (FIX-ENG-004's `RequestReview` job) | none | One request per job (OD-W7-06 A): an existing request of the same work order for the same person returns unchanged; for another person `ENGAGEMENT_REVIEW_ALREADY_REQUESTED` |
| `SubmitReview` | the person asked | none (D-17) | The requested person only (anyone else: the non-participant answer); then `submitReview`, which always refuses `ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED` (OD-ENG-001-01); no answer input exists |
| `MarkNotificationRead` (amendment, A-3) | the recipient (`notification.mark-read`) | `POST /notifications/{notificationId}/read` | Only the caller's own delivered in-app notice (anything else: the non-participant answer, D-11); writes `read_at` once under the version; a second call is `unchanged` |

Not built (each with its decision): `CreateConversation`, `SendConversationMessage` (OD-W7-11 open), `CreateReferral` (Wave 9, OD-W7-06), the resend and the final failure (`RetryDelivery`, section 16, FIX-ENG-004, D-16).

## 4. Queries (purpose-built DTOs; each read in its own transaction)

| Query | Who | Route |
| --- | --- | --- |
| `GetNotifications` | the recipient (`notification.read`) | `GET /notifications?limit=&after=`: the caller's own `IN_APP` notices that are `DELIVERED`, newest first, keyset page of at most 50 (`next_after`) |
| `GetUnreadNotificationCount` (amendment, A-3) | the recipient (`notification.read`) | `GET /notifications/unread-count` |
| `GetDeliveryStatus` | staff (`notification.delivery-status.read`) | `GET /manage/notifications/{notificationId}/delivery-status`: state, attempts (number, instant, outcome, recorded instant; no provider reference), the outcome step (`AWAIT_ANSWER`, `NEEDS_PERSON`) |
| `GetReview` | the person asked | none (D-17): OD-ENG-001-01's placeholder says "nothing is shown to anyone" |

DTOs carry no recipient id, provider reference, address or source event id; the inbox item carries the template version's subject and body (Fixora-authored wording, no variables, D-4). Each has a key-allowlist test.

## 5. Error codes (stable, new, owner `FIX-ENG-002`)

FIX-ENG-001's seven and FIX-ENG-003's five stay. New: `ENGAGEMENT_REQUEST_INVALID` (400, `details.fields`), `ENGAGEMENT_IDEMPOTENCY_MISMATCH` (409), `ENGAGEMENT_PORT_UNAVAILABLE` (503, retryable), `ENGAGEMENT_ACTOR_NOT_PERMITTED` (403, never leaves a route: it answers exactly as `AUTH_FORBIDDEN`), `ENGAGEMENT_TEMPLATE_NOT_CONFIGURED` (422). `VERSION_CONFLICT` (409) is the platform's.

## 6. Authorization: permission keys (migration `0063_identity-engagement-permissions.sql`, owner `customer-identity`)

| Key | Resource type | Held by | Routes |
| --- | --- | --- | --- |
| `notification.read` | none (checked on the caller's own `user` resource, as the identity self routes) | role `homeowner` | list, unread count |
| `notification.mark-read` | none | role `homeowner` | mark read |
| `message-template.version.create` | platform | `platform_admin` | create template version (power action) |
| `suppression.create` | platform | `platform_admin` | create suppression (power action) |
| `notification.delivery-status.read` | platform | `platform_admin` | delivery status |

Census before and after: section 10.

## 7. Decision list

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Shape | The FIX-SVC-002 shape: `application/commands`, `queries`, `ports`, `contracts/application.ts` (`./application`, importable from `apps/` only), a composition in `apps/api`, one route module | A transition service |
| D-2 | Commands in scope | Section 3; reviews in (OD-W7-06 A decided), conversations and referrals out | All of section 7 |
| D-3 | The catalogue (OD-W7-18 option A, lead-adopted) | `NOTIFICATION_CATALOGUE` in the domain: the six types, each `IN_APP` only, its topic (`service_updates` for the five service notices, `account_notices` for `PRIVACY_EXPORT_READY`), its template key (the type's own code) and the one related record type it may carry (`DIAGNOSTIC_CASE`, `SERVICE_REQUEST`, `APPOINTMENT`, `WORK_ORDER`, `WORK_ORDER`, `PRIVACY_EXPORT`: plain record names, never another domain's sensitive fact, FIX-ENG-001 m9). No marketing type and no email type exist, so no marketing notice and no email notice can be created (outline section 6). FIX-ENG-004 confirms the related record of each event when it builds the consumer and changes this table if one differs | An open vocabulary; a catalogue in the database (no source asks) |
| D-4 | Content (OD-W7-13, OD-W2-06, OD-W2-07) | A notice renders its template version verbatim: no variable, no interpolation, so no price, estimate, payment, address or safety text can enter a notice from a record. The template wording is Fixora-authored by a platform administrator; which wording may reach real people is counsel's (OD-W7-13): nothing here marks wording approved | Variables now |
| D-5 | The Customer & Identity port (ADR-0011 S2, S6; invariants 1, 2; **revised in review m1, m2, m4**) | Engagement declares `ContactFactsPort.contactFacts({ userId, channel, topic })` in its own vocabulary; the composition implements it over a new Customer & Identity query **`GetContactFacts`** on its facade (decision pool), one Identity transaction: consent `GRANTED` / `NOT_REQUIRED` / `NOT_GRANTED` / `UNDECIDED` and preference `ENABLED` / `DISABLED` / `NOT_SET`. Customer & Identity decides (its own change, dated amendment): `marketing` reads the FD-14 marketing consent; a transactional topic of the vocabulary on `in_app` answers **`NOT_REQUIRED`** (OD-ENG-002-01, lead-adopted: no consent record is required or claimed) only for an `ACTIVE` account (else `NOT_GRANTED`) that holds `notification.read` through its own role assignments (else `UNDECIDED`, so nothing is recorded delivered to someone who can never list it); every other topic or channel is `UNDECIDED`. Engagement maps `GRANTED` to granted with basis `RECORDED_CONSENT`, `NOT_REQUIRED` to granted with basis `NOT_REQUIRED`, `NOT_GRANTED` to refused, anything else to unknown (refused); `ENABLED` to enabled, `NOT_SET` to unknown (off). The basis is carried on the fact and into the `SENT` transition record and audit row (`consent_basis`), so no event ever claims a consent. A rejection or timeout of the port is `ENGAGEMENT_PORT_UNAVAILABLE` (the cause kept; one closed log line, review m9): nothing is written, nothing sent. The projection is never read (source test, D-18) | Consent `UNDECIDED` for in-app (nothing could ever be delivered); answering `GRANTED` for a consent nobody gave (the first round; review m1); reading the projection
| D-6 | The send (FIX-ENG-003 hand-off) | Read the facts **before** any write, check `deliveryEligibility` (the operation's own pure rule, lesson 7): a refusal writes no attempt, leaves the notice `QUEUED` and records the reason in an audit row, **once per notice and reason** however often the send is retried (a deterministic operation id `SendMessageWithheld` in `engagement.aggregate_operations`, bounded by that table's 30-day retention; review hand-off) in the caller's committed transaction (the acceptance criterion "created but never delivered, with a recorded reason"); the result is `withheld` with the reason, never an error that rolls the record back, and FIX-ENG-004's job must not loop on it. Eligible: append the attempt under the version, reload, `dispatchNotification` with the same facts (it rechecks), save the minted change | Appending first and letting `dispatchNotification` throw (the reason would be rolled back with the attempt) |
| D-7 | The in-app channel | In-app delivery is the notice becoming visible in the recipient's inbox. `deliverInApp` (the application's own delivery step) runs `SendMessage` in one transaction and, after it commits, `RecordDeliveryStatus` with `DELIVERED` for that attempt in a second, so `SENT` means "handed to the channel" and only a recorded `DELIVERED` moves the notice (section 17). A failure between the two leaves `SENT` with an open attempt for FIX-ENG-004's stale-`SENT` check. Email has no channel (FIX-ENG-006) and is refused earlier by the recheck | One transaction straight to `DELIVERED` (no hand-off would exist to be ambiguous about, but `SENT` would never be observable) |
| D-8 | Quiet hours (OD-W7-10; FIX-ENG-003 D-9 hand-off) | The configuration **input** is added: `DeliveryFacts.quietHours` (required key) and the port `QuietHoursConfigurationPort.current(channel)`. No shape is decided, so the only value the rule accepts is `null` (any other value is a `TypeError`: "no quiet-hours shape is decided"), and the composition's `NO_QUIET_HOURS_CONFIGURATION` returns `null`: every `EMAIL` send is refused `QUIET_HOURS_UNCONFIGURED`; `IN_APP` is not held. The requirement that decides OD-W7-10 widens the type and adds the evaluator (a governed policy under ADR-0010) | A window shape now |
| D-9 | Read state (A-3; FIX-ENG-001 D-6 hand-off) | Migration `0064_engagement-notification-read.sql` adds `engagement.notifications.read_at` (nullable; written once; only on a `DELIVERED` notice; not before creation; named constraints and a guard trigger) and a partial index for the unread count. `markNotificationRead(tx, id, expectedVersion, readAt)` compares and bumps the version. It is not a state of the section 5 machine (no arrow is added) | A `READ` state (a new arrow no source draws); a separate table |
| D-10 | Staff routes and power actions | Under `/api/v1/manage` with the staff session rules. `createMessageTemplateVersion` (changes what every later notice says) and `createSuppression` (cannot be lifted, OD-ENG-001-03) are power actions (a sign-in within 15 minutes): the founder's list names neither; the lead applied the stricter rule, as FIX-SVC-002 M5 and FIX-SUP-006 D-4 did, pending the owner's word. `getNotificationDeliveryStatus` is a staff read | No recent sign-in |
| D-11 | Identical refusals (lessons 1, 2) | The recipient's routes authorise `notification.read` / `notification.mark-read` on the caller's own `user` resource; the command then loads the notice: an unknown id, another person's notice, an email notice and a notice not yet delivered all answer `ENGAGEMENT_ACTOR_NOT_PERMITTED`, which the route maps to exactly the Authorizer's `AUTH_FORBIDDEN` (status, code, body). The list and the count read only the caller's own rows; an `after` cursor that is not one of the caller's delivered notices is `ENGAGEMENT_REQUEST_INVALID` whether it is unknown or another person's. `SubmitReview` and `GetReview` by anyone but the requested person: the same non-participant answer | 404 for unknown (an existence oracle) |
| D-12 | Idempotency (**review m3**: `CreateTemplateVersion` requires `expected_version` once the template exists; absent only for the first version; two concurrent appends: one wins) | HTTP `Idempotency-Key` on every POST; a fresh operation id per handler run claimed in `engagement.aggregate_operations` (another command under the same id: `ENGAGEMENT_IDEMPOTENCY_MISMATCH`; the same command: `unchanged`). Natural keys: the source-event key for `CreateNotification`; the work order for `RequestReview`; the suppression id is the operation id. Mark read is naturally idempotent | One key table per command |
| D-13 | Audit and logs (specification sections 15, 18) | One row per state-changing command and per withheld send: `engagement.notification.created` / `.queued` / `.sent` / `.withheld` / `.delivery-recorded` / `.read`, `engagement.message-template.version-created`, `engagement.suppression.created`, `engagement.review.requested`; resource the aggregate id; before and after state and version, and closed codes (type, channel, reason, outcome). Never the recipient's id, a body, a subject, a provider reference, a reason text or an address. Logs carry `engagementLogContext` only (FIX-ENG-001 D-19) | Audit privileged actions only |
| D-14 | Events seam and escalation | `TransitionSink` port; the composition uses `PENDING_TRANSITION_SINK` (writes nothing, counts `engagement.transitions_unpublished`); FIX-ENG-004 replaces it with the outbox writer. An unresolved outcome (`NEEDS_PERSON`) is handed to the sink as a flagged record with no move, so FIX-ENG-004 can surface it (OD-W7-19) | Routes held back |
| D-15 | Policy | No `EvaluatePolicy`: the recheck is an invariant with no governed value; quiet hours will be a declared policy when OD-W7-10 is decided (D-8). Declared policies unchanged | A policy wrapper with no value |
| D-16 | Retry configuration (FIX-ENG-003 hand-off) | **Engineering configuration, not a governed policy**: no founder or legal value is involved ("retry counts are engineering configuration", FIX-ENG-003 D-7), so it is not an ADR-0010 policy evaluated through `EvaluatePolicy`; it is the `RetryPolicy` input FIX-ENG-003 defines, read by the `RetryDelivery` job of FIX-ENG-004 from its own configuration, with no count chosen here. This row builds the first send only; `scheduleRetry`, `failNotification`, `resendNotification` and `abandonRetry` are the job's | A governed policy (no value to govern; would need a founder number) |
| D-17 | Review routes | No route: `SubmitReview` cannot accept an answer whose shape is undecided (a published operation cannot be removed, only retired), and `GetReview` would show the request, which OD-ENG-001-01's placeholder forbids. Both are built and tested server-side; FIX-HO-014 publishes them with OD-ENG-001-01 | A route that always refuses |
| D-18 | Boundary tests (FIX-ENG-003 m3 hand-off) | `application/commands/sources.test.ts`: the fact builder (`delivery-facts.ts`) imports only `../ports/contact-facts.js`, the domain's own value types, errors and log context, `@fixora/platform-errors` and the `@fixora/platform-observability` logger type (review m9); no application source imports the preference projection repository; no application source imports another domain's package. `apps/api` composition test: the Engagement adapter imports `@fixora/domain-customer-identity` (its public facade `.`) and nothing of `./application` | Convention |
| D-19 | Topic vocabulary (IDN2-F2; requirement flow 4) | Customer & Identity's own change: `COMMUNICATION_TOPICS` becomes `marketing`, `service_updates`, `account_notices`; the marketing-consent guard stays marketing-only; a dated amendment to its specification records the vocabulary and `GetContactFacts`. "Not switch-off-able while a job is open" is **not** enforced: it is a rule about essential notices (OD-W7-12 counsel) and the fail-closed direction is less contact; registered OD-ENG-002-02 | Enforcing it (needs a Fulfillment port in Identity and decides "essential") |
| D-20 | Recipient routes | `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/{id}/read`: role `homeowner` (technician notices deferred, OD-W7-18). No recent sign-in, no session age (homeowner reads) | |
| D-21 | Serialization | Every POST opts in to the pipeline's bounded `serializationRetries: 2` (FIX-FUL-002 ruling 4) | |
| D-22 | Migration numbering | Two placeholders `0063_identity-engagement-permissions.sql` and `0064_engagement-notification-read.sql`; validated locally as `0063` and `0064` and restored before committing | Picking a number |

## 8. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| AC-1 A notification for a person without the needed consent or preference is created but never delivered, with a recorded reason | `application/commands/application.integration.test.ts` (real PostgreSQL): consent `NOT_GRANTED`, `UNDECIDED`, preference `NOT_SET`, `DISABLED`, a suppression, an email notice: each created, queued, the send `withheld` with its reason, no attempt, state `QUEUED`, the audit row holds the reason; not in the inbox |
| AC-2 A consent-port failure or timeout sends nothing | `application.integration` (a rejecting port, a port rejecting as the pool's acquire timeout does, a malformed answer): `ENGAGEMENT_PORT_UNAVAILABLE` or withheld, no attempt, nothing committed, the notice `QUEUED` |
| AC-3 A person cannot read another person's notification; the refusal is indistinguishable from not-found | `apps/api/src/engagement-routes.integration.test.ts` (real pipeline): mark-read of an unknown id, another person's notice, a queued own notice: identical status and error block; the list and count never show another person's notice; a foreign `after` and an unknown `after` answer alike |
| AC-4 Every route is in the OpenAPI contract with its permission and error codes | `pnpm contracts:validate`, `apps/api` `api.contract.test.ts`, the route module test (permission per route), `staff-routes.test.ts` |
| Invariant 1, the fact builder reads only the port | `application/commands/sources.test.ts` (D-18) |
| Invariant 4, the send renders its own template version | `application.integration` (the inbox shows the version the notice was created with after a newer version is appended) |
| Idempotency and concurrency | `application.integration` (replayed operation id; another command under the id; the event replay; two concurrent sends at one version: one wins) |
| Catalogue, topics | `application/commands/application.test.ts`; Customer & Identity `commands.test.ts` (the widened topic list) and `application/commands/consents.integration.test.ts` (`GetContactFacts`) |
| DTO hygiene | `application/commands/application.test.ts` |

## 9. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| **OD-ENG-002-01 (new; lead, with counsel's OD-W7-12 answer)** | What consent basis covers a transactional in-app notice | As built (D-5): an `ACTIVE` account on `in_app` for the transactional topics (the OD-W7-12 placeholder "in-app only for real people"); every external channel `UNDECIDED`, so refused. Counsel's answer may name a consent record instead |
| **OD-ENG-002-02 (new; lead with counsel)** | OD-W7-18 A's "not switch-off-able while a job is open" | Not enforced: every topic may be switched off (less contact); it decides what is essential (OD-W7-12) |
| OD-W7-10 | Quiet hours | The input exists and is `null`; every email send refused (D-8) |
| OD-W7-12, OD-W7-18 (essential) | Essential notices | No bypass; every notice needs granted consent and an enabled preference; a missing preference is off |
| OD-ENG-001-01 | Feedback questions | `SubmitReview` refuses; no route; no answer stored (D-17) |
| OD-ENG-001-03 | Suppression lift | No lift command |
| OD-ENG-003-01 | A withheld notice | Stays `QUEUED`, the reason audited, the send answers `withheld` (D-6); an unresolved `SENT` is flagged to the sink (D-14) |
| OD-ENG-003-02 | Moderation | None |
| OD-W7-11 | Conversations | None |

Nothing is invented.

## 10. Pins, migrations and validation

**Pins moved (before on `origin/main` at `7a9fdf89`, after on this branch):**

| Pin | Where | Before | After |
| --- | --- | ---: | ---: |
| API routes | `apps/api/src/bootstrap.integration.test.ts` | 214 | 220 |
| Contract operations | `contracts:validate` | 214 | 220 |
| Published operations with a catalog | `apps/api/src/api.contract.test.ts` | 211 | 217 |
| Staff routes under `/manage` | `apps/api/src/staff-routes.test.ts` | 66 | 69 |
| Staff power actions | the same file (`POWER_ACTIONS`) | 16 | 18 (`createMessageTemplateVersion`, `createSuppression`) |
| Permission keys | `domains/customer-identity/.../seeds.integration.test.ts` | 134 | 139 |
| Role links `homeowner` / `platform_admin` | the same file | 18 / 80 | 20 / 83 (`contractor_admin` 18, `technician` 19 unchanged) |
| Authorization matrix | `apps/api/src/authorization-matrix.integration.test.ts` | homeowner and platform_admin rows | + 2 and + 3 keys; `DECLARED` gains `ENGAGEMENT_PERMISSIONS` |
| Permission-row census | `apps/api/src/home-permissions.integration.test.ts` | the eight domains' keys | + the five Engagement keys |
| Declared manifest ports (domain-cycle pin) | `tests/architecture/src/lib/rules/domain-cycle.test.ts` | 23 | 24 (`domains/engagement ContactFacts customer-identity`) |
| Customer & Identity facade methods | `domains/customer-identity/.../queries.test.ts` | 5 | 6 (`getContactFacts`) |
| Customer & Identity section 8 amendment names | `scripts/validate-workspace.domains.test.mjs` | 4 | 5 (`GetContactFacts`) |
| Engagement repository methods | `domains/engagement/.../transaction-required.test.ts` | 23 | 26 |
| Engagement manifest commands / queries | `domains/engagement/manifest.yaml` | 11 / 6 | 12 / 7 |
| Customer & Identity manifest queries | `domains/customer-identity/manifest.yaml` | 12 | 13 |
| Topic vocabulary | `domains/customer-identity/.../commands.test.ts` | 1 | 3 |
| Bundled migration functions | `platform/database/src/testing.ts` | | + `engagement.notifications_read_guard()` |
| Engagement schema columns and column comments | `schema.integration.test.ts` | | + `notifications.read_at` |
| Declared policies, retention classes, events | bootstrap suites, `events:validate` | 13; unchanged; 180 types, 103 contracts | unchanged |

**Every place a migration placeholder appears.** `platform/database/migrations/0063_identity-engagement-permissions.sql` and `0064_engagement-notification-read.sql`: each file name and its first header line, nowhere else. Every other reference names the migration without a number (`identity-engagement-permissions`, `engagement-notification-read`): the permission declarations comment, the domain model comment, `platform/database/src/testing.ts`, the README, this record and the break-by-hand script. Local validation renamed them to `0063` and `0064` (uncommitted) and restored them before committing.

**Install.** `pnpm install --frozen-lockfile --offline` after the lockfile edit (two importers edited by hand: `domains/engagement` gains `platform-audit`, `platform-auth`, `platform-events` and moves `platform-observability` to its dependencies; `apps/api` gains `domain-engagement`) refused at pnpm 12's supply-chain policy check for want of cached registry metadata (`ERR_PNPM_NO_OFFLINE_META`); no network was reached. The four workspace links pnpm writes for those entries were created by hand (`node_modules/@fixora/*` symlinks into the workspace) so the local checks could run; CI's install is the real proof of the lockfile.

## 11. Hand-offs

- **FIX-ENG-004:** call `createNotification` from the consumers with the event id (the catalogue's related record type; confirm or amend D-3); call `queueNotification`, then `deliverInApp`; do not loop on `withheld`; replace `PENDING_TRANSITION_SINK` with the outbox writer and publish from the records, the flagged `NEEDS_PERSON` record included; detect stale `SENT` (an open attempt past an age the job configures); build `RetryDelivery` with the `RetryPolicy` configuration (D-16); call `requestReview` from its `RequestReview` job; register the consumers' system actors (the commands accept any registered non-anonymous system actor).
- **FIX-ENG-005:** the full authorization and failure matrix over the six routes and the system commands.
- **FIX-ENG-006:** the email channel; the quiet-hours requirement (OD-W7-10) widens D-8's input.
- **FIX-HO-017:** the inbox and preference screens over these routes and Customer & Identity's preference routes (`in_app`, `service_updates`, `account_notices`); a homeowner must switch a topic on before anything is delivered (OD-W7-12 placeholder).
- **FIX-HO-014:** the review routes with OD-ENG-001-01.
- **Customer & Identity, with counsel's OD-W7-12 answer (annex M-1 item 5):** replace the `NOT_REQUIRED` in-app basis with a recorded consent if counsel asks (OD-ENG-002-01 option B).
- **FIX-HO-017 (review):** render notice subject and body as plain text only: no `innerHTML`, no markdown, no auto-linking.
- **The release composition (OD-W7-13; review):** a release gate that refuses template wording not approved as content-free before real users.
- **FIX-ENG-004 and FIX-ENG-005 (review):** surface withheld `QUEUED` notices for a person (OD-ENG-003-01); the withheld audit row is already deduplicated per notice and reason, and no later change may add one per retry without bound; carry `consentBasis` into `NOTIFICATION_SENT` and never claim a consent.

## 12. Completion record

Built on `req/FIX-ENG-002-engagement-application` from `origin/main` at `7a9fdf89`, not pushed. Review tier HIGH (header) and a security review are next; the reviewer reads D-5 (the in-app consent basis), D-6 (the withheld send), D-8, D-10, D-16 and D-19.

### What changed

- **Engagement** (`domains/engagement`): `src/application/` (commands, queries, ports `ContactFacts`, `QuietHoursConfiguration`, `TransitionSink`), the `./application` entry, the catalogue, the DTOs (types on `.`), five `ENGAGEMENT_*` application errors, three repository methods (`listInbox`, `countUnread`, `markNotificationRead`) and `Notification.readAt`, the quiet-hours input in `deliveryEligibility` (FIX-ENG-003's rule, D-8), the import allowlist widened (platform audit, auth, events, observability), the manifest (one command, one query, the port), README.
- **Customer & Identity**: `GetContactFacts` (query and facade method), the topic vocabulary widened to `marketing`, `service_updates`, `account_notices` (IDN2-F2), the manifest query, a dated specification amendment.
- **Migrations**: `0063_identity-engagement-permissions.sql` (five keys, five role links) and `0064_engagement-notification-read.sql` (`read_at`, three named CHECKs, a guard trigger, a partial index).
- **API**: `src/routes/engagement.ts` (six routes), `src/composition/engagement.ts` (the adapter over the facade on the decision pool), the bootstrap, the harnesses (`identity-api`, `e2e-server`, `domains` stub), the pins of section 10.
- **Contract**: six operations and ten schemas in `contracts/api/openapi.yaml`; generated artefacts and `@fixora/api-client` regenerated (220 operations).
- **Docs**: this record; the Engagement and Customer & Identity amendments of 2026-11-25; OD-ENG-002-01 and OD-ENG-002-02 in the Wave 7 register; the requirement status IN PROGRESS.

### Validation (real numbers; local PostgreSQL 16 `fixora_test_eng002`, Redis database 14; migrations validated as `0063` and `0064`)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | refused at the supply-chain policy check after the lockfile edit (no cached metadata; no network reached); workspace links made by hand (section 10) |
| `pnpm build` | 54 of 54 tasks |
| `pnpm lint` | 90 of 90 tasks; the one pre-existing `homeowner-web` warning |
| `pnpm format:check` | clean |
| `pnpm typecheck` | 88 of 88 tasks |
| `pnpm test:architecture` | 31 passed |
| `pnpm run contracts:validate` | OK, 220 operations, artefacts current, baseline compared |
| `pnpm run test:contract` | 47 of 47 tasks |
| `pnpm run events:validate` | OK, 180 catalogued types, 103 registered contracts (unchanged) |
| `pnpm run db:validate` | OK, 64 migrations (0001..0064) |
| `check-planning-docs.mjs` | OK, 150 files |
| `pnpm run workspace:test` | 1445 passed, 0 failed |
| The whole unit step (`pnpm exec turbo run test --concurrency=1`) | 79 of 79 tasks (54 replayed from the cache), 7903 tests passed, 0 failed |
| Engagement unit / contract / integration | 19 files 170 tests / 1 file 5 / 7 files 90 (the new application suite: 21) |
| Customer & Identity unit / integration | 206 / 26 files 311 |
| `apps/api` integration (every file, the harness changed) | 76 files, 683 passed, 1 todo, 0 failed (`engagement-routes`: 5) |
| `platform/database` integration | 6 files, 57 passed |
| Not run | repository-wide `pnpm test:integration` and `pnpm test:e2e`; PostgreSQL 18; no browser proof (no client in this requirement) |

### Break-by-hand record

Each rule was broken once by a scripted one-edit mutation, the named suites run, the file restored (and the package rebuilt). **31 of 31 caught.** Rows 8, 9 and 15 did not apply on the first run (the formatter had rewrapped their target lines); re-pointed, caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | The fact builder imports the projection repository (invariant 1, D-18) | `sources` |
| 2 | `UNDECIDED` consent read as granted (OD-W7-12) | `application`, `application.integration` |
| 3 | A port failure read as unknown, not unavailable (AC-2) | `application`, `application.integration` |
| 4 | The recheck before the write skipped: no reason recorded (AC-1) | `application.integration` |
| 5 | A withheld send appends an attempt | `application.integration` |
| 6 | The quiet-hours input accepts a value (OD-W7-10) | `sources` (state machines) |
| 7 | Email not held without quiet hours | `invariants`, `application.integration` |
| 8 | Mark-read without the recipient check (AC-3) | `application.integration`, `engagement-routes.integration` |
| 9 | Mark-read on a notice not delivered | `application.integration`, `engagement-routes.integration` |
| 10 | The non-participant not mapped to `AUTH_FORBIDDEN` | `engagement-routes.integration` |
| 11 | The inbox reads every recipient | `application.integration`, `engagement-routes.integration` |
| 12 | The inbox shows undelivered notices | `application.integration`, `engagement-routes.integration` |
| 13 | Another person's cursor accepted | `application.integration`, `engagement-routes.integration` |
| 14 | A marketing notice in the catalogue | `application`, `application.integration` |
| 15 | CreateNotification takes a channel its entry does not name | `application.integration` |
| 16 | A template key outside the catalogue | `application.integration` |
| 17 | `expected_version` ignored on a template version | `application.integration` |
| 18 | An operation id reused for another command | `application.integration` |
| 19 | An unmappable answer not flagged for a person | `application.integration` |
| 20 | An outcome outside the vocabulary accepted | `application.integration` |
| 21 | In-app consent granted whatever the account status (OD-ENG-002-01) | `consents.integration` |
| 22 | An external channel granted (OD-W7-12) | `consents.integration` |
| 23 | `service_updates` dropped from the topics | `commands`, `consents.integration` |
| 24 | The read mark rewritable (guard removed) | `application.integration` |
| 25 | A read mark on an undelivered notice (CHECK removed) | `application.integration` |
| 26 | `notification.read` not linked to `homeowner` | `engagement-routes.integration`, `authorization-matrix.integration` |
| 27 | `createSuppression` not a power action | `routes/engagement` |
| 28 | The inbox DTO leaks the recipient id | `application`, `engagement-routes.integration` |
| 29 | An audit row carries the recipient id | `application.integration` |
| 30 | The adapter reaches `@fixora/domain-customer-identity/application` | `composition/engagement` |
| 31 | The `ContactFacts` port dropped from the manifest | `domain-cycle` |

Not broken by hand: the two-transaction order of `deliverInApp` (a crash between the commits is not observable in a test without a fault hook; FIX-ENG-004's stale-`SENT` check is its guard) and the concurrency race (the compare-and-set is FIX-ENG-001's, broken there).

DONE only by the reconciliation after merge to `main`. After merge: the two migrations apply on Development and Staging (reference rows and one nullable column); no Railway variable, no event, no provider.

## Review record (tier HIGH, one independent reviewer, 2026-11-25)

No Blocker; one Major (documentation) and nine minors; "mergeable after fixes". Lead rulings: **OD-ENG-002-01 lead-adopted** with the wording now in the register; OD-ENG-002-02 stays registered and unenforced (counsel's open M-1 question 4). Before the fixes `origin/main` was merged and the migrations took `0063` and `0064` (lead, commit `0ca96870`); after them the branch was stacked on `origin/req/FIX-SVC-005-service-proofs` (`7aae985a`).

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | Counsel was never asked the OD-ENG-002-01 question | Counsel annex M-1 item 5 added (plain language, nothing else changed); OD-ENG-002-01 cites it and carries the lead-adopted placeholder wording |
| m1 | `GetContactFacts` answered `GRANTED` for a consent nobody gave | It answers `NOT_REQUIRED`; the fact builder maps it explicitly; `ConsentFact.basis` (`RECORDED_CONSENT` or `NOT_REQUIRED`, present exactly when granted, held by the rule) rides into the `SENT` transition record (`consentBasis`) and the sent audit row (`consent_basis`); pinned in both domains; break-by-hand rows 32 to 35 |
| m2 | The in-app basis applied to any topic | Only topics of `COMMUNICATION_TOPICS` other than `marketing`; anything else `UNDECIDED`; tested with `promotions`; row 36 |
| m3 | `expected_version` optional on a template version | Required once the template exists (absent only for the first version); contract description; two concurrent appends: one wins (tested); row 38 |
| m4 | A notice could be DELIVERED to someone who can never list it | The in-app basis also needs `notification.read` through the account's own role assignments (a permission key, never a role literal), else `UNDECIDED`; the Engagement amendment says what `DELIVERED` and `read_at` mean in-app; tested in Identity and over HTTP (an ACTIVE non-homeowner gets nothing delivered); row 37 |
| m5 | Preference route text still said marketing only | `contracts/api/openapi.yaml` names the three topics and says the transactional ones need no marketing consent; artefacts regenerated |
| m6 | Wrong test citations | Plan section 8, D-18 and the `dto.ts` comment corrected |
| m7 | AC-3 lacked a caller without the key | A technician-only user's refusal is byte-identical to the foreign and unknown cases |
| m8 | OD-W7-18 carve-out not noted | Dated note on OD-W7-18 in the register |
| m9 | A port failure left no trace | One `warn` line with closed context (operation, error class, aggregate id; no person); the cause kept on the thrown error; tested; row 40 |
| Hand-offs | Text rendering, the OD-W7-13 release gate, withheld notices | Recorded in section 11; the withheld audit row is now deduplicated per notice and reason (a deterministic `SendMessageWithheld` operation id), tested; row 39 |

### Review round: pins on the stacked tree (measured)

| Pin | `origin/main` + FIX-SVC-005 | This branch stacked |
| --- | ---: | ---: |
| API routes (bootstrap) | 215 | 221 |
| Contract operations | 215 | 221 |
| Published operations with a catalog | 212 | 218 |
| Staff routes | 67 | 70 |
| Power actions | 16 | 18 |
| Declared manifest ports (domain-cycle pin) | 24 | 25 |
| Permission keys; homeowner / platform_admin links | 134; 18 / 80 | 139; 20 / 83 |
| Migrations | 62 | 64 (`0063`, `0064`) |

The other pins of section 10 are unchanged by the review round.

### Review round: validation (stacked tree; local PostgreSQL 16 `fixora_test_eng002`, Redis database 14)

build 54/54; lint 90/90 (the pre-existing `homeowner-web` warning); format clean; typecheck 88/88; `test:architecture` 31 passed; `contracts:validate` OK, 221 operations; `test:contract` 47/47; `events:validate` 180 types, 103 contracts; `db:validate` OK, 64 migrations; planning docs OK (151 files); `workspace:test` 1445 passed; whole unit step 79/79 tasks, 7908 tests passed, 0 failed. Engagement unit 172 / integration 7 files 91; Customer & Identity unit 206 / integration 26 files 311; Service Execution integration 15 files 202; `platform/database` integration 6 files 57; `apps/api` integration, every file (the harness changed): 77 files, 731 passed, 1 todo, 0 failed. Not run: the repository-wide `test:integration` and `test:e2e`, PostgreSQL 18.

### Review round: break-by-hand

Rows 32 to 40 are new; rows 2, 3, 21 and 22 were re-pointed at the revised code and rerun. **13 of 13 caught** (row 2 did not apply on the first run, its target text having changed; re-pointed, caught).

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 32 | `GetContactFacts` answers `GRANTED` for the in-app basis (m1) | `consents.integration` |
| 33 | The fact builder records the in-app basis as a recorded consent (m1) | `application`, `application.integration` |
| 34 | A permitted fact without a basis accepted (m1) | `invariants` |
| 35 | The `SENT` record drops the basis (m1) | `invariants`, `application.integration` |
| 36 | The in-app basis for a topic outside the vocabulary (m2) | `consents.integration` |
| 37 | The reader permission not checked (m4) | `consents.integration`, `engagement-routes.integration` |
| 38 | `expected_version` optional once the template exists (m3) | `application.integration` |
| 39 | The withheld audit row written on every retry | `application.integration` |
| 40 | A port failure not logged (m9) | `application.integration` |
