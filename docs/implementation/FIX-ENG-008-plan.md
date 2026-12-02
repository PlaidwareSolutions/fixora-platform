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
