# @fixora/domain-engagement

Engagement domain module. Owning PostgreSQL schema: `engagement`. Specification:
[docs/04-domains/09-engagement.md](../../docs/04-domains/09-engagement.md).

> Own transactional communications, templates, conversations, delivery attempts, suppressions, reviews and referrals. Growth decides who/why/when; Engagement decides how.

## Status

**FIX-ENG-001: the schema, aggregate and repository foundation** (implementation record
`docs/implementation/FIX-ENG-001-plan.md`). Migration `0059_engagement-foundation.sql` creates the
seven entities Wave 7 uses and the idempotency-key table; the repositories inside this package are
the only code that writes them. There is no command, query, route, policy, event, consumer, job or
provider adapter yet: the commands, queries and the in-app channel are FIX-ENG-002, the events and
consumers FIX-ENG-004, the provider adapters FIX-ENG-006.

**FIX-ENG-003: the state machines and invariants** (implementation record
`docs/implementation/FIX-ENG-003-plan.md`), as pure rules in `src/domain/state-machines/`: the
transition tables (`transitions.ts`, held equal to specification section 5 and its dated amendment
of 2026-11-24), one operation per row (`notification-operations.ts`, `review-operations.ts`) and the
delivery rules (`delivery-rules.ts`: the outcome vocabulary, the recheck before delivery, the
template version of a send, the retry step). Each operation returns a **minted** change and a
transition record; `saveNotification` and `saveReview` save only a minted change, so no status is
written except through an operation. A delivery answer not yet received leaves the attempt open and the notification `SENT`; a
terminal unmappable answer (`UNKNOWN`) is never delivered or failed and is flagged for a person;
every notice needs granted consent and an enabled preference read live from Customer & Identity
(no notice is essential yet); email is refused while no quiet-hours configuration exists
(OD-W7-10); every final failure is flagged for a person; `submitReview` refused until the founder
named the feedback questions (OD-ENG-001-01; FIX-HO-014 Part 4 built it). No migration. Contact addresses are Customer & Identity's (FIX-ID-008): Engagement stores recipients
by user reference only.

**FIX-ENG-002: the application layer** (implementation record
`docs/implementation/FIX-ENG-002-plan.md`), in `src/application/` and the composition-root entry
`./application`: the commands `CreateNotification`, `QueueNotification`, `SendMessage` (the first
send), `RecordDeliveryStatus`, `CreateTemplateVersion`, `CreateSuppression`, `RequestReview`,
`SubmitReview` (live since FIX-HO-014 Part 4) and `MarkNotificationRead` (amendment), the queries
`GetNotifications`, `GetUnreadNotificationCount` (amendment), `GetDeliveryStatus` and `GetReview`,
and `deliverInApp` (the in-app channel: the send, then its `DELIVERED` answer after the commit).
The Wave 7 catalogue (`domain/value-objects/catalogue.ts`, OD-W7-18 option A) holds six homeowner
in-app notices. Every send reads consent and preference live from Customer & Identity through the
`ContactFacts` port (`application/ports/contact-facts.ts`, implemented in `apps/api` over the
Customer & Identity facade on the decision pool) and never the projection; a refusal writes no
attempt, leaves the notice `QUEUED` and records the reason in the audit log; a port failure sends
nothing. The quiet-hours input is always empty while OD-W7-10 is open, so no email is sent. Six
routes in `apps/api` (`/notifications`, `/notifications/unread-count`, `/notifications/{id}/read`,
and three under `/manage`). Migration `engagement-notification-read` adds the inbox read mark. The
transition records go to the pending sink until FIX-ENG-004.

**FIX-ENG-004: canonical events, consumers and jobs** (implementation record
`docs/implementation/FIX-ENG-004-plan.md`). The outbox writer (`application/commands/outbox-sink.ts`)
replaces the pending sink: `NOTIFICATION_CREATED`, `_SENT` (with the consent basis, never a claimed
consent), `_DELIVERED`, `_FAILED`, `SUPPRESSION_CREATED` and `REVIEW_REQUESTED` are written in the
transaction of their state change, naming no person. Twelve consumers, thirteen since FIX-HO-014 Part 4 (`consumers.ts`, `erasure.ts`,
`privacy-export-section.ts`): the six notice events of the catalogue (one in-app notice per event for
the record's own person, only when that person can read in-app notices), the preference projection,
the Engagement section of the privacy export, and the ADR-0017 erasure participant that follows the
account's intent. Two jobs (`jobs.ts`): `SendNotification` (the first in-app send; a withheld notice
is marked once and never retried; a stale `SENT` is recorded for a person) and `RetryDelivery` (the
retry rule under engineering configuration bound in `fixora-worker`). The erasure pass is exposed,
not scheduled. Not built, each with its reason in `deferred.ts`: `ProcessProviderDeliveryWebhook`,
`RequestReview` (built by FIX-HO-014 Part 4), `ConversationRetention`, and the consumers of events with no producer or no notice.
One migration (`engagement-events-and-erasure`): the withheld mark, `erasure_intents`, and delete
guards that admit only the erasure path. The idempotency-key retention class is active (30 days).

**FIX-ENG-005: authorization, policy, audit and failure tests** (implementation record
`docs/implementation/FIX-ENG-005-plan.md`). **Authorization:** the route's `access` declaration is
the only permission check (ADR-0011 S5); the commands hold the actor's kind (a registered
non-anonymous system actor for the consumers', jobs' and channels' commands, a user for the routed
ones) and, for the recipient's own notices and review requests, participation, refusing everyone
else with the one non-participant answer (`AUTH_FORBIDDEN` over HTTP, byte for byte alike for an
unknown id). Proved by the HTTP matrix (6 routes x 12 actor kinds, `apps/api`
`engagement-matrix.integration.test.ts`) and the command-level matrix (16 operations x 9 actor
shapes, `authorization-matrix.integration.test.ts`), both with two-way inventories. **Audit:** 22
actions, held equal to a source scan (`audit.integration.test.ts`); every summary holds ids, states,
versions, closed codes, counts, flags and instants only; no row or log line carries template
wording, a provider reference or a person other than the actor of their own action. A retry
decision's row names the engineering retry settings and version it used (F-1). **Failures:** every
consent and preference failure sends nothing; a `FAILED_FINAL` notice is moved or resent by nothing
(OD-W7-19 placeholder); every one of the twelve consumers (thirteen since FIX-HO-014 Part 4) is idempotent under a duplicate, a
concurrent pair and a marker-less redelivery (the export section is keyed since F-2), refuses a
poison payload before writing, and an exhausted delivery is recorded in `platform.job_failures`
(`failures.integration.test.ts`, the worker's `engagement-delivery.integration.test.ts`). Gaps
G-ENG-005-1 to -3 are in the Wave 7 register.

**FIX-HO-014 Part 4: feedback after sign-off** (implementation record
`docs/implementation/FIX-HO-014-plan.md`, section 12; founder round 34 item 5, OD-ENG-001-01;
OD-ENG-003-02 option C). The consumer `engagement.customer-signed-off` of `CUSTOMER_SIGNED_OFF` runs
`RequestReview` once per work order for the request's creator (never the signer). `SubmitReview`
records the founder's five fixed-choice questions (`FEEDBACK_QUESTIONS` in
`domain/value-objects/vocabulary.ts`), each optional, no star score, no free text, once:
`SUBMITTED` is terminal and nothing moderates it. `GetReviewForWorkOrder` answers only the person
asked. `REVIEW_SUBMITTED` is registered and carries no answer; no audit row or log line carries one.
Two homeowner routes (`GET /work-orders/{workOrderId}/review`, `POST /reviews/{reviewId}/submit`).
Migration `engagement-review-answers` adds the five answer columns, each held to its codes and
written once with the submission. No staff read of the answers yet (hand-off H-10).

**G-ENG-005-3: workflow health gauges** (plan `docs/implementation/G-ENG-005-3-plan.md`).
`sampleEngagementWorkflowHealth` (`./application`) reads `notificationRepository.readNotificationHealth`
in one read transaction and sets `engagement.notification.failed_final` and
`engagement.notification.needs_person`, each with its `.oldest_age`, by `channel`, zero included;
`fixora-worker` samples it at the dispatch poll interval (FIX-OBS-003 D6). No threshold. The counts
are cumulative until a resolution record exists (G-ENG-005-1): the signal is their rise.

**FIX-ENG-008 Part A: referrals as a share link** (plan `docs/implementation/FIX-ENG-008-plan.md`;
OD-W9-09 option B, founder round 27). A person has one referral: `CreateReferral` mints it with an
opaque reference (20 random bytes, base64url) and publishes `REFERRAL_CREATED` (the referral id and
the instant, no person); a later call returns the same one. `MarkReferralShared` records that the
share sheet was used. `GetReferral` answers the caller's own referral as `{ reference, state,
created_at }` and nothing else: no count, no time of attribution, nobody who joined. None of the
three takes an id, so nobody can ask for another person's referral. `AttributeReferral` (run by
the consumer `engagement.user-registered` of `USER_REGISTERED`, Part B, under its own registered
actor, when a sign-up carried a reference) writes one
`referral_attributions` row per referred person, first reference wins, and moves the referral to
`ATTRIBUTED` once; a malformed, unknown or own reference, a person or event already attributed, and
a person under erasure are no-ops that fail nothing. Fixora never messages the neighbour. Not
built, by the owner's decision: a reward, a qualifying event, an expiry (`QUALIFIED` and `EXPIRED`
are not stored; `REFERRAL_QUALIFIED` stays `pending`), a staff view. Erasure (ADR-0017) deletes a
person's referral with its attribution rows and a referred person's own row, and leaves another
person's referral as it is.

**Not built, by decision (founder round 19, 2026-11-23).** `Conversation` and `Message` (OD-W7-11
is open; its placeholder is no conversation table, command or route). `manifest.yaml` still declares all ten entities because it
transcribes the specification, which owns them; each arrives as an expand migration when its
decision brings it in. Channels are in-app and email only (OD-W7-03): no text message, no phone
push. Email stays switched off until counsel answers and a provider is chosen.

## The schema

| Table                    | Aggregate                         | Shape                                                                                                                                                                                                                             | Class        |
| ------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `message_templates`      | MessageTemplate (root, `version`) | one per opaque key and channel; identity fixed                                                                                                                                                                                    | INTERNAL     |
| `template_versions`      | MessageTemplate                   | append only, numbered per template under its version; channel held equal to the template's; Fixora wording (invariant 4)                                                                                                          | INTERNAL     |
| `notifications`          | Notification (root, `version`)    | recipient by user reference; the seven states of section 5; names a template version of its own channel; one per event, recipient, type and channel                                                                               | CONFIDENTIAL |
| `delivery_attempts`      | Notification                      | numbered per notification under its version; provider reference and outcome written once; the provider reference is metadata, never a key (invariant 5)                                                                           | CONFIDENTIAL |
| `preference_projections` | (projection)                      | Customer & Identity preferences by user, channel and topic; only a strictly later change is applied (invariant 1)                                                                                                                 | CONFIDENTIAL |
| `suppressions`           | Suppression                       | append only, by user and channel, opaque reason; no lift operation yet (interim, fail-closed, OD-ENG-001-03); never an address                                                                                                    | CONFIDENTIAL |
| `reviews`                | Review (root, `version`)          | private feedback request per job (`reviews_work_order_key`, OD-W7-06); `REQUESTED`, `SUBMITTED`; no score, no publication; five optional fixed-choice answers written once with the submission (OD-ENG-001-01, FIX-HO-014 Part 4) | CONFIDENTIAL |
| `aggregate_operations`   | (idempotency key)                 | `(aggregate_type, aggregate_id, operation_id)`; the one table without a delete guard, expired after 30 days (FIX-ENG-004)                                                                                                         | INTERNAL     |
| `erasure_intents`        | ErasureIntent (root, `version`)   | the ADR-0017 tombstone of a user's account erasure, following the account's intent; final once `DELETED` (FIX-ENG-004)                                                                                                            | CONFIDENTIAL |
| `referrals`              | Referral (root, `version`)        | one per referrer with an opaque share reference; `CREATED`, `SHARED`, `ATTRIBUTED`; referrer and reference fixed; no reward, no expiry (FIX-ENG-008, OD-W9-09 B)                                                                  | CONFIDENTIAL |
| `referral_attributions`  | Referral                          | append only, one per referred person and per registration event, first reference wins; read by no route (FIX-ENG-008)                                                                                                             | CONFIDENTIAL |

User, work-order, related-record and event ids are bare references with no foreign key into
another schema. Every child write is taken under its root's version (compared and bumped), so it
cannot land after a state move the caller has not seen. No row of the seven entity tables can be
deleted while OD-W7-14 is open, and no column holds a contact address, a score, rendered content, a
schedule, a period or a price. Every record table has a **deferred** retention class in
`@fixora/platform-retention` (OD-W7-14); the idempotency-key class is active since FIX-ENG-004.

## Erasure and export (FIX-ENG-004)

Engagement keeps rows by user id. **Account erasure** (ADR-0017) is a separate path from the
retention period of OD-W7-14: the participant follows the account's own intent (OD-ENG-004-02);
`engagement.erasure_intents` holds its tombstones, and the delete guards of notifications, delivery
attempts, preference projections and reviews admit a delete only for a user with a CLEARED
tombstone past its window. Suppressions are kept (OD-W7-14). **The privacy export** has an
Engagement section (`engagement.json`, OD-ENG-001-02 option A), and Customer & Identity expects it.

## Boundary

- The public surface is the exports map only: `@fixora/domain-engagement` resolves to
  `src/contracts/public.ts` (the closed vocabularies; no DTO until FIX-ENG-002) and
  `@fixora/domain-engagement/events` to `src/contracts/events.ts` (the six event identities since
  FIX-ENG-004). The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported by
  another package; the contract test holds the runtime export list.
- Every repository method takes the caller's `Transaction` and opens none; a call outside one is a
  `TypeError`. Repositories log nothing, write no audit row and no event, read no consent and decide
  no state move.
- `boundary.test.ts` scans all of `src/`: no SQL names another schema and the only imports are own
  modules, `node:crypto` and the platform database, errors and shared-types packages.
- Compiled with `@fixora/tsconfig/node.json` (the Node crypto and the database client need it).
- Other domains never write the `engagement` schema, and this domain never writes theirs.

## Tests

- `pnpm test`: unit tests (vocabularies against specification section 5 and founder round 19, input
  checks, errors, the public contract, the boundary scan, the transaction check of every repository
  method, the retention registration of every table; and for FIX-ENG-003 the machines against the
  specification, every (state, operation) pair, the plan tables, each invariant, the source scans and
  the minted-change check of the repositories).
- `pnpm test:integration` with `DATABASE_URL` naming the dedicated test database: the schema suite
  (exact tables and columns, vocabularies equal their CHECKs, no cross-schema key, no key on the
  provider reference, comments, no-delete triggers) and the four repository suites, each guard
  broken once; and `state-machine-rules.integration.test.ts`, the FIX-ENG-003 operations composed
  with the repositories (the full paths, an answer that comes later, an unresolved answer, a refused resend, a hand-made change,
  a race). Fails closed without the variable.
