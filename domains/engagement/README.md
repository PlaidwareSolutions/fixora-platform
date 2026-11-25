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
(OD-W7-10); every final failure is flagged for a person; `submitReview` refuses until the founder
names the feedback questions (OD-ENG-001-01). No migration. Contact addresses are Customer & Identity's (FIX-ID-008): Engagement stores recipients
by user reference only.

**FIX-ENG-002: the application layer** (implementation record
`docs/implementation/FIX-ENG-002-plan.md`), in `src/application/` and the composition-root entry
`./application`: the commands `CreateNotification`, `QueueNotification`, `SendMessage` (the first
send), `RecordDeliveryStatus`, `CreateTemplateVersion`, `CreateSuppression`, `RequestReview`,
`SubmitReview` (refused until OD-ENG-001-01) and `MarkNotificationRead` (amendment), the queries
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

**Not built, by decision (founder round 19, 2026-11-23).** `Conversation` and `Message` (OD-W7-11
is open; its placeholder is no conversation table, command or route); `Referral` (OD-W7-06:
referrals move to Wave 9 with Growth). `manifest.yaml` still declares all ten entities because it
transcribes the specification, which owns them; each arrives as an expand migration when its
decision brings it in. Channels are in-app and email only (OD-W7-03): no text message, no phone
push. Email stays switched off until counsel answers and a provider is chosen.

## The schema

| Table                    | Aggregate                         | Shape                                                                                                                                                                             | Class        |
| ------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `message_templates`      | MessageTemplate (root, `version`) | one per opaque key and channel; identity fixed                                                                                                                                    | INTERNAL     |
| `template_versions`      | MessageTemplate                   | append only, numbered per template under its version; channel held equal to the template's; Fixora wording (invariant 4)                                                          | INTERNAL     |
| `notifications`          | Notification (root, `version`)    | recipient by user reference; the seven states of section 5; names a template version of its own channel; one per event, recipient, type and channel                               | CONFIDENTIAL |
| `delivery_attempts`      | Notification                      | numbered per notification under its version; provider reference and outcome written once; the provider reference is metadata, never a key (invariant 5)                           | CONFIDENTIAL |
| `preference_projections` | (projection)                      | Customer & Identity preferences by user, channel and topic; only a strictly later change is applied (invariant 1)                                                                 | CONFIDENTIAL |
| `suppressions`           | Suppression                       | append only, by user and channel, opaque reason; no lift operation yet (interim, fail-closed, OD-ENG-001-03); never an address                                                    | CONFIDENTIAL |
| `reviews`                | Review (root, `version`)          | private feedback request per job (`reviews_work_order_key`, OD-W7-06); `REQUESTED`, `SUBMITTED`; no score, no publication; no answer column and no submission yet (OD-ENG-001-01) | CONFIDENTIAL |
| `aggregate_operations`   | (idempotency key)                 | `(aggregate_type, aggregate_id, operation_id)`; the one table without a delete guard, expired by FIX-ENG-004                                                                      | INTERNAL     |

User, work-order, related-record and event ids are bare references with no foreign key into
another schema. Every child write is taken under its root's version (compared and bumped), so it
cannot land after a state move the caller has not seen. No row of the seven entity tables can be
deleted while OD-W7-14 is open, and no column holds a contact address, a score, rendered content, a
schedule, a period or a price. Every table has a **deferred** retention class in
`@fixora/platform-retention` (OD-W7-14); the idempotency-key class is activated by FIX-ENG-004.

## Erasure and export (not built here)

Engagement keeps rows by user id. **Account erasure** (ADR-0017) is a separate path from the
retention period of OD-W7-14: FIX-ENG-004 owns the erasure participant (it consumes
`USER_DELETION_DUE`) and its expand migration relaxes the specific delete and update guards that
path needs. Until it is merged, account erasure must not be activated for real users
(`docs/runbooks/account-erasure.md`): erased users' ids would stay here, including
`preference_projections`, a copy of the preferences Identity erases with the account. **The privacy
export** has no Engagement section yet; who builds it is OD-ENG-001-02 (recommended: FIX-ENG-004).

## Boundary

- The public surface is the exports map only: `@fixora/domain-engagement` resolves to
  `src/contracts/public.ts` (the closed vocabularies; no DTO until FIX-ENG-002) and
  `@fixora/domain-engagement/events` to `src/contracts/events.ts` (empty until FIX-ENG-004). The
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
