# FIX-ENG-008 Implementation Plan: Engagement referrals (a share link, no reward)

**Requirement:** `docs/requirements/wave-9/FIX-ENG-008.md` (Wave 9, unnumbered row after sequence 07; correction W9-C7; OD-W9-09 option B, founder round 27).
**Review tier:** HIGH. The row links two people (who shared a link, who signed up through it), takes a value from a sign-up request, and adds a reader whose answer must not reveal a neighbour. Independent review and a security review before the completing pull request.
**Decisions that bind (not reopened):** OD-W9-09 option B (a share link now; Fixora never messages the neighbour and never tells the referrer who joined; `GetReferral` returns the referrer's own link and its state only; no reward, amount or qualifying event is built); OD-W9-08 option A (no offer, credit or money); OD-W9-21 option A (every new table is a deferred retention class; nothing is purged by a job; erasure follows ADR-0017); OD-W9-22 (referral privacy is a point of counsel's annex); ADR-0010 to ADR-0012, ADR-0014, ADR-0017; the Engagement specification sections 3, 5, 7 to 9.

## 1. What exists (verified against `main`, 2026-12-02)

| # | Fact | Where |
|---|---|---|
| F1 | `Referral`, `CreateReferral`, `GetReferral`, `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` are named by the specification and the manifest and are not built ("Wave 9, OD-W7-06"); the two events are `pending` | `docs/04-domains/09-engagement.md`, `domains/engagement/manifest.yaml`, `src/contracts/events.ts` |
| F2 | The specification's machine is `CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED`; the machine test support already reads a `Referral` block | section 5; `spec-states.test-support.ts` |
| F3 | Engagement's pattern for a small aggregate: `Review` (operations mint the only changes the repository accepts; commands in one transaction with the audit row and the outbox event; an authorization matrix; erasure participant) | `review-operations.ts`, `review-commands.ts`, `review-repository.ts` |
| F4 | Customer & Identity's `RegisterUser` takes no body field today and publishes `USER_REGISTERED` in its transaction; Engagement does not consume it | `register-user.ts`, `contracts/api/openapi.yaml` |
| F5 | Growth's `Attribution` exists as a table and a read; `AttributionProjection` is not built (FIX-GROW-004 Part B, OD-W9-10 deferred). No Growth consumer of the referral events exists | `docs/implementation/FIX-GROW-004-plan.md` |
| F6 | Engagement is an ADR-0017 erasure participant over its own tables | FIX-ENG-004 D-12 |

## 2. Parts

- **Part A (this lane, Engagement):** the `Referral` aggregate, its machine, `CreateReferral`, `MarkReferralShared`, `GetReferral`, the attribution of a sign-up, the two events, the routes, the erasure participant, the tests.
- **Part B (this lane, with the Customer & Identity amendment the requirement names):** `RegisterUser` accepts an optional opaque `referral_reference`; it is validated for shape only, kept on the registration event and nowhere else in Identity; Engagement consumes `USER_REGISTERED` and records the attribution.
- **Outside this row (named parts):** the homeowner share screen and the sign-up landing (homeowner client); Growth's consumer of `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` (Growth lane, with FIX-GROW-004 Part B).

## 3. Decisions

| # | Decision | Chosen | Rejected |
|---|---|---|---|
| D-1 | One referral per referrer | `CreateReferral` is idempotent per person: the first call mints the referral and its reference, a later call returns the same one. One link a homeowner can share with any number of neighbours | A referral per share (the server cannot know who a link was shown to, and many rows per person would let a referrer tell neighbours apart, against OD-W9-09) |
| D-2 | The reference | 20 random bytes, base64url (27 characters), unique, stored as issued. It is a share reference, not a credential: knowing it lets a sign-up be attributed, nothing else. The server returns the reference only; the client composes the link (no base URL setting here) | A signed token (nothing to protect without a reward); the referrer's user id in the link (names a person) |
| D-3 | Machine | `CREATED -> SHARED` by `MarkReferralShared` (the referrer's client reports that the share sheet was used; idempotent). `CREATED or SHARED -> ATTRIBUTED` by the first attributed sign-up (a link can be passed on without the app's share sheet, so attribution does not require `SHARED`; recorded as a dated note on section 5). `QUALIFIED` and `EXPIRED` are defined in the machine and have no operation: nothing qualifies and no expiry job runs until the owner names them (OD-W9-09 B) | Building an expiry with an invented period; refusing an attribution from `CREATED` |
| D-4 | Attributions | `engagement.referral_attributions` (referral id, referred user id unique, attributed at): append-only, one row per referred person, first reference wins. Kept for the later reward decision and for erasure. Never read by `GetReferral` | A counter on the referral (a count tells the referrer how many joined; not in OD-W9-09's "state only") |
| D-5 | `GetReferral` | The referrer only (the actor's own referral; no id in the path, so no other person's referral can be asked for): `{ reference, state, created_at }`. No count, no time of attribution, no name, address or account | Returning `attributed_at` (with one neighbour, the time names them) |
| D-6 | The sign-up reference (Part B) | Optional `referral_reference` on `RegisterUser`, shape-checked (`^[A-Za-z0-9_-]{27}$`); a malformed or unknown reference never fails or changes a sign-up and is answered exactly like none. Identity keeps it only in the `USER_REGISTERED` payload (version 2, additive) and its outbox row; no Identity column, no audit detail, no log | A column on the user (Identity would hold who was referred for the account's life); refusing a sign-up for a bad reference (an oracle for valid references) |
| D-7 | Attribution consumer | Engagement consumes `USER_REGISTERED` v2: an unknown reference, the referrer's own reference, an already attributed person, and a referral whose referrer is being erased are no-ops; otherwise one attribution row and, on the first, the referral moves to `ATTRIBUTED`. Idempotent on the event id | A synchronous port from Identity to Engagement (Identity would depend on Engagement; ADR-0011) |
| D-8 | Events | `REFERRAL_CREATED` v1 `{ referral_id, referrer_user_id, created_at }`, in the creating transaction. `REFERRAL_QUALIFIED` v1 is registered with its payload `{ referral_id, referrer_user_id, qualified_at }` and has no producer (OD-W9-09 B); neither names the referred person | An `ATTRIBUTED` event (not in section 9; Growth learns of a qualified referral only, when the owner names what qualifies) |
| D-9 | Authorization | Two permissions, `referral.create` and `referral.read`, granted to the homeowner role by migration; the server checks them and that the actor is an active user. `MarkReferralShared` uses `referral.create`. No staff read (a staff view of who referred whom is not decided) | A staff route (OD-W9-22 first) |
| D-10 | Erasure and retention | Two deferred retention classes (OD-W9-21 A). The ADR-0017 participant deletes a person's referral with its attribution rows when the referrer is erased, and the person's own attribution row when a referred person is erased (the referral's state is left as it is: reverting it would tell the referrer) | Purging by age (no period is named) |
| D-11 | The privacy export | The person's own referral (reference, state, created at) joins Engagement's export section; an attribution row is not exported to the referred person as a link to the referrer's identity (it holds only a referral id) | Exporting the referrer's id to the referred person |

## 4. Gaps for the owner and counsel (fail-closed placeholders; nothing invented)

- **G-ENG-008-1 (counsel, OD-W9-22):** the state `ATTRIBUTED` tells a referrer that someone joined. A referrer who shared the link with one neighbour can infer who. OD-W9-09 says the state is returned, so it is; counsel may ask for it to be hidden or delayed.
- **G-ENG-008-2 (owner, money):** the reward, its amount and the qualifying event. Placeholder: nothing qualifies; `REFERRAL_QUALIFIED` has no producer.
- **G-ENG-008-3 (owner):** an expiry of a referral link. Placeholder: none; no job.
- **G-ENG-008-4 (owner with counsel):** a staff view of referrals. Placeholder: none.
- **G-ENG-008-5 (counsel, OD-W9-21):** the retention period of referral and attribution records. Placeholder: deferred classes.

## 5. Data

Migration (number set when the pull request is cut): `engagement.referrals` (id, referrer user id unique, reference unique, state, version, created at, shared at, attributed at) with a guard that accepts only the machine's moves and never changes the referrer or the reference; `engagement.referral_attributions` (id, referral id, referred user id unique, source event id unique, attributed at), append-only; the two permissions and their homeowner grant. No address, name or free text in either table.

## 6. Tests (each key rule broken by hand once)

The machine against the specification's block; the repository guards; `CreateReferral` idempotent per person under concurrency; `GetReferral` returns exactly three fields and never another person's referral; the consumer's five no-op cases and its idempotency; a bad reference never changes a sign-up's answer, status or timing class; no referred person in any event, audit row, log line or export of the referrer; the authorization matrix; erasure of a referrer and of a referred person; the API contract; architecture rules.

## 7. Order

Part A first (no dependency on Part B). Part B follows on the same branch line and completes the requirement.

## 8. Amendments at the Part A build (2026-12-02)

Each is a narrowing: nothing here adds a capability the plan did not name.

| # | Plan text | Built | Why |
|---|---|---|---|
| A-1 | D-3: `QUALIFIED` and `EXPIRED` "are defined in the machine and have no operation" | They are not stored: the table and the code hold `CREATED`, `SHARED`, `ATTRIBUTED`; the two names are kept as `REFERRAL_STATES_NOT_BUILT` and the specification's block is unchanged | A state no operation can enter is dead data, and the database would have to accept a value nothing writes. They arrive as an expand migration with the owner's decision (G-ENG-008-2, G-ENG-008-3) |
| A-2 | D-8: `REFERRAL_CREATED` carries `referrer_user_id` | The payload is `{ referral_id, created_at }` | Specification section 18 and the domain's contract test: no Engagement payload names a person. Growth's consumer does not exist yet (FIX-GROW-004 Part B); if it needs the referrer it asks with its own plan. The event's envelope names its actor, the referrer, as every user's command does; no envelope or payload names a referred person |
| A-3 | D-8: `REFERRAL_QUALIFIED` v1 is registered with its payload | It stays `pending` in the registry | The domain's rule "every registered event is announced by a record": an event with no producer is not registered. It is registered with the change that names what qualifies |
| A-4 | Section 5: `source event id unique` implies the operation-key table | No operation key: `CreateReferral` is idempotent per person, `MarkReferralShared` per state, the attribution per referred person and per event id | Each already has a natural key in its own table; a second key would add a table write with nothing to protect |
| A-5 | D-5 names no answer for a person with no referral | `GetReferral` and `MarkReferralShared` answer `ENGAGEMENT_REFERRAL_NOT_FOUND` (404). `CreateReferral` for a person whose erasure is cleared answers the non-participant refusal | The referral is the caller's own, so "none" reveals nothing about anyone else |
| A-6 | (not in the plan) | A share or an attribution instant earlier than the referral's creation is recorded as the creation instant | Two hosts' clocks, or an event's instant, may run slightly behind; the database check would otherwise refuse the share or leave the registration event retrying |
| A-7 | D-9: "the server checks ... that the actor is an active user" | The route's `access` does (the real `Authorizer`; a suspended person meets the one refusal on all three routes, `engagement-matrix.integration.test.ts`) | The pattern of every Engagement route (ADR-0011 S5) |

## 9. Part A build record (2026-12-02)

**Built.** Migrations `engagement-referrals` (two tables, the guard, the erasure-only delete rule) and `identity-referral-permissions` (`referral.create`, `referral.read`, role `homeowner`); the aggregate, its machine and operations; the repository; the three commands and the reader; `REFERRAL_CREATED` v1 with its schema and examples; routes `GET /api/v1/referral`, `POST /api/v1/referral`, `POST /api/v1/referral/shared`; the erasure participant and the export section; two deferred retention classes; specification amendment 2026-12-02.

**Not built (Part B).** The optional `referral_reference` on `RegisterUser`, `USER_REGISTERED` v2 and Engagement's consumer. Until then `AttributeReferral` has no caller outside tests.

**Tests.** `domains/engagement`: `referral.integration.test.ts` (11 tests on PostgreSQL), four rows in `authorization-matrix.integration.test.ts`, the three audit actions and the referral lifecycle in `audit.integration.test.ts`, the machine, vocabulary, source-scan, event-contract, retention and schema suites. `apps/api`: three rows in `engagement-matrix.integration.test.ts` (12 actor kinds each), the HTTP journey in `engagement-routes.integration.test.ts`, the role pins in `authorization-matrix.integration.test.ts`, the route table and the API contract.

**Break by hand, each mutation applied once and reverted:**

| Id | Mutation | Failed, as it must |
| --- | --- | --- |
| B1 | The own-reference check removed from the attribution | `referral.integration.test.ts` (D-7) |
| B2 | `CreateReferral` no longer refuses a person whose erasure is cleared | `referral.integration.test.ts` (D-7, D-10) |
| B3 | A later sign-up moves the referral again | `referral.integration.test.ts` (D-3, D-4, OD-W9-09; and D-10) |
| B4 | The reader's answer gains `attributed_at` | `referral.integration.test.ts` (D-1, D-5, D-3) |
| B5 | The share report no longer locks and re-reads the row | `referral.integration.test.ts` (the concurrent share reports) |
| B6 | Erasing a referrer leaves the attribution rows of their referral | `referral.integration.test.ts` (D-10) |

**Independent review (tier HIGH) and security review:** no blocker, no major and no high finding. What they changed and what they left:

| Finding | Done |
| --- | --- |
| Medium (security), by design: the state `ATTRIBUTED` tells the referrer that someone joined, and polling tells them roughly when | Left as the owner decided (OD-W9-09: the state is returned). Recorded on G-ENG-008-1 for counsel, with the fix if counsel asks (answer `SHARED` in place of `ATTRIBUTED`) |
| Minor: two share reports at once, or a report racing the first sign-up, answered a version conflict | The share locks the row and reads it again before the move; tested with five concurrent reports and with the race |
| Minor: the database guard was looser than the machine (a row could be inserted already shared or attributed; a share instant could be written with the move to `ATTRIBUTED`) | An insert guard (`CREATED`, version 1, neither instant) and the share instant only with `CREATED -> SHARED`; tested |
| Low: the erasure audit row, which outlives the erasure, held the count of attribution rows (how many joined through a person's link, or that a person joined through one) | One combined count of both tables (`referral_records`) |
| Minor: two tests asserted less than their titles (the event check read the payload only; the HTTP journey's outbox check was not scoped to its referral) | The title says payload; the journey reads the one event of its own referral and its exact payload keys |
| Minor: no concurrent attribution test; two guard rules unexercised; three recorded mutations | Added (five concurrent sign-ups; the share-instant rules); B4 to B6 |
| Low, left: the attribution locks the referral row before its cheap no-op checks, so many sign-ups through one link queue behind each other | Each costs a real registration and the transaction is short. Revisit if a link is ever abused |
| Informational, left: `attributed_at` equals the registration event's instant, so a database join on instants could link the two people | No route, event or export returns it. Coarsening it is decided with the retention period (G-ENG-008-5) |
| Note, left: the platform idempotency store keeps the two POST answers, reference included, for its own retention | The same holds for every idempotent answer; the reference is not a credential |
| Notes for Part B | The attribution runs only in the asynchronous consumer and its outcome never reaches the sign-up answer (no oracle on valid references); the consumer gets its own registered actor, pinned in the matrix |

## 10. Part B build record (2026-12-02)

**Built.** `RegisterUser` accepts an optional `referral_reference`, shape-checked, carried only by `USER_REGISTERED` version 2 (version 1 stays registered, no longer published; registry classification `CONFIDENTIAL`). Engagement's consumer `engagement.user-registered` (versions 1 and 2) under its own registered system actor runs `AttributeReferral` with the event's id and instant. Specification amendments of 2026-12-02 in both domains.

**Amendments at the Part B build.**

| # | Plan text | Built | Why |
|---|---|---|---|
| A-8 | D-6: "optional `referral_reference` on `RegisterUser`" (read as a body field) | A query parameter of `POST /api/v1/registrations` | The operation had no request body; the API contract treats a newly required body as a breaking change, and both sign-up clients would have had to change. An optional query parameter breaks no caller. The generated client now lets a query whose parameters are all optional be left out |
| A-9 | D-7: five no-op cases | The same five, plus: a sign-up with no reference and a version 1 event are settled without a read | Version 1 rows written before the change must settle, not park |

**Tests.** `domains/customer-identity`: the reference rides on the event and reaches no identity table and no audit row; ten malformed values give the plain sign-up (`identity-events.integration.test.ts`); the registry contract test knows the superseded version. `domains/engagement`: the consumer applies once under its own actor through duplicate, concurrent and marker-less deliveries; nine non-attributing events settle and write nothing; no log line carries the reference, the referral or either person; the failure battery covers the fifteenth consumer. `apps/api`: over HTTP a sign-up with a valid, a malformed, a repeated and no reference answers alike, and only the valid one puts the reference on the event. `apps/worker`: the consumer is composed.

**Break by hand, each mutation applied once and reverted:**

| Id | Mutation | Failed, as it must |
| --- | --- | --- |
| B7 | The reference written to the registration's audit row | `identity-events.integration.test.ts` (D-6) |
| B8 | The shape check removed in Customer & Identity | `identity-events.integration.test.ts` (D-6: a malformed value then fails the sign-up) |
| B9 | The consumer refuses an unknown reference | `referral.integration.test.ts` (the settled cases; the log scan) |
| B10 | The consumer logs the referred person | `referral.integration.test.ts` (the log scan) |
| B11 | The attribution runs under the event's correlation | `referral.integration.test.ts` (the log and audit scan, run as the worker runs it) |

**Not built, named parts outside this row.** The homeowner share screen and the sign-up landing that passes the reference (homeowner client); Growth's consumer of `REFERRAL_CREATED`. Until the landing exists no real sign-up carries a reference.

**Review (2026-12-02, one independent HIGH-tier pass with the security review, on the diff over Part A).** No blocker.

| Id | Finding | What was done |
| --- | --- | --- |
| M1 | The runner gives the consumer the sign-up's correlation, and the audit record takes the ambient one, so the attribution's audit row (the referral, so the referrer) could be joined to the registration's audit row (the new person); the consumer's log line and the runner's line gave the same join | Amendment A-10: the attribution and its log line run under a fresh correlation with no causation, and the handler answers the runner `applied` for every event. Test: run as the worker runs it, no audit row or log line of the attribution carries the event's correlation or id (mutation B11) |
| m1, m2 | The HTTP idempotency record's request fingerprint covers the query, so it holds a one-way hash that includes the reference for the record's lifetime; a retry of one key with a different or a dropped reference is a key conflict (409) whatever the reference | Left, recorded here and at the event's facts in `register-user.ts`: the hash cannot be reversed, and the conflict does not depend on whether a reference exists, so it is no oracle. A client must retry a sign-up with the same link it started with (for the landing, G-ENG-008-7) |
| m3 | The reference is in the URL and may reach edge access logs outside this repository | Already G-ENG-008-6 |
| m4 | `@fixora/event-types` had no version 2 payload type | `UserRegisteredPayloadV2` added |
| m5 | The log test drove the handler outside the runner's context | The test now runs the consumer under the event's correlation and causation |
| m6 | The HTTP test compared part of the answer and had no replay or repeat registration with a reference | Header names compared; a replay answers the stored result; a repeat registration with a reference is the existing user and adds no event |

| # | Plan said | Built | Why |
| --- | --- | --- | --- |
| A-10 | D-7: the consumer runs in the runner's unit of work | The attribution inside it runs under its own correlation; one effect for every event | Review M1: OD-W9-09 option B allows no record that links a referrer to a referred person other than the attribution row itself |

A residual the row does not close: the attribution row holds the source event's id beside the referred person. That row is the one record of the link by design (D-4), it is removed by either person's erasure, and no reader exposes it.
