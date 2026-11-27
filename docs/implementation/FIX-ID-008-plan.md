# FIX-ID-008 - Implementation Record

**Requirement:** `docs/requirements/wave-7/FIX-ID-008.md` (Customer & Identity: contact addresses for delivery; Wave 7, sequence 06, P1; owner `customer-identity`; added by correction W7-C8, founder round 19). Review tier **HIGH**: a new store of personal data, a new cross-domain read, authorization rows, the privacy export and the account erasure change.
**Branch:** `req/FIX-ID-008-contact-addresses`, worktree `/Users/nawaz/projects/fixora-wt-id008`, from `origin/main` at `6acb6c13`. One migration, `0073_identity-contact-addresses.sql` (renumbered by the lead at merge, 2026-11-27, after FIX-RISK-007 took 0068 and 0069, FIX-CON-009 0070 and FIX-COM-002 0071 and 0072).
**Decisions that bind (not reopened):** OD-W7-03 option B (in-app plus email; no phone, SMS or push; email switched off until OD-W7-12 and OD-W7-15); OD-W7-12 placeholder ("in-app only for real people; external channels exist only in test environments with test addresses"); OD-W7-14 placeholder (deferred retention class, never purged automatically); OD-HO-001-04 rule 8 ("an account becomes `ACTIVE` once its email address is verified. The email code or link proves it"); ADR-0014 decision 1 (the authentication facts are `authenticatedAt`, `factors`, `emailVerified`, `sessionStartedAt`, a closed set); ADR-0017 (erasure); FD-14 statements 2 and 3; founder round 15 (the export).

## 1. Check before building

Walked against `main` at `6acb6c13`.

### 1.1 Facts verified in code

| Fact | Where | Consequence |
| --- | --- | --- |
| Identity holds no contact field; "contact fields arrive additively with the first flow that uses them" | `platform/database/migrations/0006_identity-foundation.sql` (`identity.user_profiles`, comment) | This requirement is that first flow |
| The provider verdict carries `emailVerified` (a boolean) and no address | `platform/auth/src/provider.ts` (`AuthenticationFacts`, `readAuthenticationFacts` requires the exact key set); `platform/auth-stytch/src/provider.ts` (`factsOf` reads `user.emails[].verified` and keeps only the boolean) | The sign-in email cannot seed the record without changing the closed facts shape of ADR-0014 decision 1 (D-3) |
| The HTTP idempotency record stores the handler's whole response (`response_snapshot_or_hash`) and a SHA-256 fingerprint of the request | `platform/database/migrations/0004_idempotency-records.sql`; `platform/idempotency/src/http.ts` | The set command's response carries no address (D-6); FIX-ID-007 M-8 and FIX-ID-006 `IssueExportDownloadLink` are the precedents |
| The erasure is one statement list run by `EraseUserPersonalData` under the ADR-0017 hard-delete pass | `domains/customer-identity/src/infrastructure/repositories/user-account-repository.ts` (`ERASE_SQL`); `application/commands/erasure-operations.ts` (`eraseOne`) | One `DELETE` joins the list (D-8) |
| Identity's export section reads the requester's own rows through `readSubjectRecords` | `infrastructure/repositories/export-request-repository.ts`; `application/commands/privacy-export-preparation.ts` (`buildIdentitySection`) | One read and one section key join them (D-9) |
| The Engagement actors that will deliver are registered: `engagement.send-notification` and `engagement.retry-delivery` | `contracts/schemas/system-actors.json` | The port's allowlist names exactly these two (D-5); no registry change |
| Engagement declares no address port yet; FIX-ENG-006 flow 2 reads "the recipient address read from Customer & Identity's port (FIX-ID-008) at delivery time"; Engagement's suppression is keyed by user and channel ("FIX-ID-008 owns addresses") | `docs/requirements/wave-7/FIX-ENG-006.md`; `domains/engagement/src/infrastructure/repositories/suppression-repository.ts` | Customer & Identity offers the provider side only (a facade query); FIX-ENG-006 declares the port and its adapter. Engagement is not changed |
| Personal-data writes lock the user `FOR SHARE` so a racing erase wins | `infrastructure/repositories/sql.ts` (`lockUserForPersonalData`) | The new writer takes the same lock (through `lockUsersForChange`, as preferences do) |
| Customer contact data is `CONFIDENTIAL` | `docs/05-platform/data-architecture.md` section 9 | The table and the retention class are `CONFIDENTIAL` |
| The authoriser treats `PENDING_VERIFICATION` like `ACTIVE`; the commands' actor rule keeps the pending limits | `application/queries/authorizer.ts`; `domain/state-machines/account.ts` (`RESTRICTED_ACCOUNT_ALLOWS`) | `SetContactAddress` joins `ACTOR_OPERATIONS` and no restricted list: only an `ACTIVE` account sets an address |

### 1.2 Mismatches between the requirement and the sources

| ID | Requirement | Sources | Handling |
| --- | --- | --- | --- |
| M-1 | Flow 1: "whether the verified sign-in email may seed it, and how, is set by the plan against ADR-0011 and the OD-HO-001-04 record" | The verdict carries no address (1.1). Carrying one on every principal, or adding a user lookup to the Stytch adapter, changes ADR-0014 decision 1's closed shape or the adapter's single operation: a material change | Not built here (D-3); registered **OD-ID-008-01** |
| M-2 | "Verification sending is itself an email: until FIX-ENG-006 is switched on, verification runs only in test environments with test addresses" | Nothing is sent in this requirement; a code's lifetime and attempt limit are values nobody has named | The verification **operation** exists, system-only, with an empty production allowlist (the FIX-ID-002 D10 pattern of `VerifyUser`). Tests drive it with the test registry. No code, no challenge, no send (D-4) |
| M-3 | Flow 4: "Publish the change through Customer & Identity's events as the plan decides" | No consumer exists; Engagement reads at delivery and stores no copy (its invariant 1); the catalog has no contact-address event | No event (D-7). Nothing is invented in the catalog |
| M-4 | Client: "Homeowner (through FIX-HO-017, if the plan adds the entry screen there)" | No browser work in this lane | Routes only; the entry screen is FIX-HO-017's (hand-off H-2) |

## 2. Decisions

Each stays inside the delegated boundary; the lead may overturn any of them. None sets a founder, legal or commercial value.

| ID | Decision | Adopted | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Storage | FIX-ID-008's migration `identity-contact-addresses.sql`: `identity.contact_addresses` (id, user, `channel` closed to `email` by a CHECK (OD-W7-03), `address` 3 to 254 characters with no whitespace or control character, `state` `UNVERIFIED` or `VERIFIED`, `verified_at` set exactly when `VERIFIED`, version, created and updated instants); one row per user and channel; `CONFIDENTIAL`; a guard trigger fixes id, user, channel and created_at and refuses `VERIFIED` without a new `verified_at` | A column on `user_profiles` (no room for state per channel; every profile read would carry the address) |
| D-2 | The address value | Accepted as sent when it is a string of 3 to 254 characters, exactly one `@` with 1 to 64 characters before it and a domain of at least one dot after it, no whitespace or control character; otherwise `IDENTITY_REQUEST_INVALID` with `fields: ['address']` (never the value). No normalisation (case is kept; two spellings are two addresses), so equality is exact | Lower-casing (changes what the person typed); a full RFC 5322 parser (the verifier proves deliverability) |
| D-3 | Seeding from the sign-in email (M-1) | Not built. The plan's answer to flow 1: the provider's verified sign-in email **may** seed the record only as a provider-verified fact delivered through the authentication adapter, never by Engagement or by a domain calling the provider; doing so needs an amendment of ADR-0014 decision 1 (the facts carrying the verified address) or a second adapter operation, which is an owner ADR decision. Registered OD-ID-008-01 | Changing `AuthenticationFacts` here (an ADR change); a Stytch user lookup (a new vendor operation, untestable without network) |
| D-4 | Verification (M-2) | `SetContactAddress` stores or replaces the address as `UNVERIFIED` (a changed address loses its verification). `VerifyContactAddress` (system actor only, no route) moves `UNVERIFIED -> VERIFIED` and stamps `verified_at` from the runtime clock, **only when the stored address equals the address the verifier proved** (bound to what was proven: an address changed in between stays unverified, result `not-current`). Its production allowlist `VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS` is **empty**: the requirement that delivers a verifier (OD-ID-008-01: the sign-in provider fact, or an email code through FIX-ENG-006) adds its key. Until then no address is verified in any deployed environment, so the port answers "no address" everywhere: email stays off by construction | A code challenge now (invents lifetime and attempts; needs a send) |
| D-5 | The port (flow 2; Authorization) | Facade query `getDeliveryAddress(actor, userId, { channel })` on `createCustomerIdentityFacade` (its own transaction, decision pool when composed). The actor must be `{ type: 'system', id }` of `engagement.send-notification` or `engagement.retry-delivery` in the registry (`DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS`); anything else throws a `TypeError` naming the rule before any statement. Answer `{ userId, channel, address }`, where `address` is a string **only** when the account is `ACTIVE`, not erased, and the channel's row is `VERIFIED`; every other case (missing, unverified, unknown user, erased, `PENDING_VERIFICATION`, `SUSPENDED`, `CLOSED`, an unknown channel) is `address: null`, one indistinguishable answer. Read from current rows, nothing cached. Manifest query `GetDeliveryAddress` | Answering a reason code (tells Engagement more than it needs); an actor-free facade (the requirement asks for Engagement system actors only) |
| D-6 | Routes and the idempotency record | `GET /api/v1/me/contact-addresses` (`getContactAddresses`, permission `contact-address.read`): the caller's own rows, `{ contact_addresses: [{ channel, address, state, verified_at, version, updated_at }] }`. `PUT /api/v1/me/contact-addresses/{channel}` (`setContactAddress`, `contact-address.set`, idempotency required, body `{ address }`): the response is `{ channel, state, verified_at, version, updated_at }` **with no address**, because the pipeline stores the response for 30 days and that copy would escape export and erasure. Both keys are granted to the `homeowner` role only (OD-W7-18 option A: homeowner notices; technician notices deferred) | Returning the address from the PUT (stored copy); a `once` field (nothing secret to hand back once) |
| D-7 | Events (M-3) | None. Audit rows only. An event carrying the address would put personal data in the outbox and every consumer; one without it serves no reader, and Engagement must not keep a copy | A new `CONTACT_ADDRESS_CHANGED` (catalog change, no consumer) |
| D-8 | Erasure (flow 3) | `ERASE_SQL` gains `DELETE FROM identity.contact_addresses WHERE user_id = $1`, inside `EraseUserPersonalData`, so the ADR-0017 hard-delete pass removes it with the other personal rows, and the erasure runbook lists it. No other deletion path; the table allows `DELETE` (unlike the append-only tables) because erasure is its only removal | A separate intent (one intent per deleting domain; this is Identity's own) |
| D-9 | Export (flow 3) | `readSubjectRecords` reads the requester's rows; the Identity section gains `contact_addresses: [{ channel, address, state, verified_at, updated_at }]`. The export is the person's own private object, so the address is included (it is their data) | Omitting the address (the export would be incomplete) |
| D-10 | Retention (OD-W7-14) | Deferred class `identity-contact-address` (`CONFIDENTIAL`, `identity.contact_addresses`), blocked by OD-W7-14, reason: kept while the account exists, removed only by the account erasure (ADR-0017); never purged by a job | An active window (none is decided) |
| D-11 | Audit, logs, errors (the special care) | Audit rows `identity.contact_address.set` and `identity.contact_address.verify`: resource `contact_address` and its id, before and after `{ channel, state, version }`; never the address. The command log line is `observe`'s (ids, codes). A refusal names fields, never values. Tested by scanning every audit row, outbox row and log line of the runs for the address | Hashing the address into the audit (a hash of an email is guessable) |
| D-12 | Concurrency and idempotency | The PUT is idempotent by key (the HTTP record) and by state (the same address again is `unchanged`, no audit row, no version bump). The row is written under the user lock (`lockUsersForChange`), and the erased check refuses an erased user (`IDENTITY_USER_ERASED`); `VerifyContactAddress` is idempotent (already verified: `unchanged`). Optimistic versions are not exposed on the PUT: the last writer wins, which only ever lowers the state to `UNVERIFIED` | `expected_version` on the PUT (no lost-update risk worth the client cost) |
| D-13 | Account rules | `SetContactAddress` needs an `ACTIVE` actor on its own account (`ACTOR_OPERATIONS`); `VerifyContactAddress` refuses a `CLOSED` subject (it joins `SUBJECT_OPERATIONS` and the granting list) | Allowing a pending account (the port needs `ACTIVE` anyway; fail closed) |

## 3. Acceptance criteria to tests

| Criterion | Test |
| --- | --- |
| The port returns an address only when verified and the account is `ACTIVE`, tested for each other state | `domains/customer-identity/src/application/commands/contact-addresses.integration.test.ts`: "GetDeliveryAddress answers an address only for a verified address of an ACTIVE account" (missing, unverified, replaced after verification, `PENDING_VERIFICATION`, `SUSPENDED`, `CLOSED`, erased, unknown user, unknown channel) and "GetDeliveryAddress refuses every actor but the two Engagement delivery actors" |
| The address appears in the privacy export and is removed by account deletion | `contact-addresses.integration.test.ts`: "the Identity export section carries the person's own address" and "the ADR-0017 erasure removes the address" |
| No log, audit row or event payload contains the address | `contact-addresses.integration.test.ts`: "no audit row, outbox row or log line carries the address"; API: `apps/api/src/identity-contact-address.integration.test.ts` (no `platform.idempotency_records` row and no request log line carries it) |
| Routes, authorization, own data only | `apps/api/src/identity-contact-address.integration.test.ts`; `apps/api/src/routes/identity.test.ts` (route list) |
| Commands' validation and refusals | `domains/customer-identity/src/application/commands/contact-addresses.test.ts` (unit, fake store) |
| Schema rules | `contact-addresses.integration.test.ts` "the schema refuses a second row per channel, another channel, a verified row without an instant" |
| Retention class | `platform/retention/src/registry.test.ts` (pinned list) |

## 4. Open decisions and gaps

| ID | What | Placeholder (fail closed) |
| --- | --- | --- |
| **OD-ID-008-01 (new; owner, ADR)** | Who verifies a contact address: (A) the sign-in provider's verified email, carried by an amendment of ADR-0014 decision 1 (the address on the facts, or a second adapter operation); (B) an email code sent through FIX-ENG-006 (needs a code lifetime and attempt limit, and a send before consent is answered for test addresses only); (C) both | No verifier: `VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS` is empty, so no address is verified and the port answers "no address" in every deployed environment |
| **G-ID-008-1 (new; engineering; resolved 2026-11-27)** | The HTTP idempotency fingerprint of the PUT is an unsalted SHA-256 over the body, which holds the address; a guessable digest of an email sat in `platform.idempotency_records` for 30 days (FD-14 statement 8) and was not reached by the account erasure | **Resolved** by the review round (6.6): the erasure deletes the person's HTTP records through `forgetHttpRecordsOf`. Keying the fingerprint platform-wide (HMAC) stays possible later hardening and needs an owner-sealed secret |
| OD-W7-12 | Consent for email | Unchanged: `GetContactFacts` stays `UNDECIDED` for `email`, so nothing is sent even with an address |
| OD-W7-14 | Retention | Deferred class (D-10) |
| **G-ID-008-2 (new; privacy choice for the owner)** | Removal by the person: the requirement names set, verify and read; a person cannot delete their address short of erasure | No removal operation (option C of the register entry); switching the email preferences off stops email |

Hand-offs: **H-1** FIX-ENG-006 declares the `DeliveryAddress` port in Engagement's manifest and adapts it over `getDeliveryAddress` with its own actor; **H-2** FIX-HO-017 builds the entry screen over the two routes if the founder wants one; **H-3** the requirement that answers OD-ID-008-01 adds its system actor key to `VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS` and to the registry; the verifier compares exactly (D-2), so a provider returning lower case would never verify a capitalised address (sentence added to the FIX-ENG-006 hand-off note).

## 5. Out of scope

Sending email (FIX-ENG-006); phone numbers, SMS and push tokens (OD-W7-03); verification codes; any change to Engagement, to `platform/auth` or to the Stytch adapter; browser work.

## 6. Implementation record

### 6.1 What was added

- **Migration** `platform/database/migrations/0073_identity-contact-addresses.sql` (owner `customer-identity`; numbered at merge): `identity.contact_addresses`, its guard `identity.contact_addresses_guard()` (identity columns fixed; a changed address is never still `VERIFIED`), the permissions `contact-address.read` and `contact-address.set`, both linked to `homeowner`. `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` (`platform/database/src/testing.ts`) list them.
- **Domain** (`domains/customer-identity`): `domain/aggregates/contact-address.ts` (channels, states, `isEmailAddress`); `infrastructure/repositories/contact-address-repository.ts` (`runSetContactAddress`, `runVerifyContactAddress`, `listForUser`, `readDeliveryAddress`); `application/commands/contact-addresses.ts` (`SetContactAddress`, `VerifyContactAddress`, the empty `VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS`); `application/queries/contact-addresses.ts` (`GetContactAddresses`, `GetDeliveryAddress`, `DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS`); the facade method `getDeliveryAddress` (`contracts/public.ts`); the application entry wiring and permission list; `ERASE_SQL` deletes the rows; the export section carries them; `SetContactAddress` joins `ACTOR_OPERATIONS`, `VerifyContactAddress` the subject and granting lists; the manifest commands and queries; README.
- **API**: `GET /api/v1/me/contact-addresses` and `PUT /api/v1/me/contact-addresses/{channel}` (`apps/api/src/routes/identity.ts`); `contracts/api/openapi.yaml` and the regenerated contract and api-client files.
- **Retention**: deferred class `identity-contact-address` (`platform/retention/src/registry.ts`, README).
- **Documents**: specification amendment of 2026-11-27 (`docs/04-domains/01-customer-identity.md`); runbook `docs/runbooks/account-erasure.md` (erasure and export); register entries OD-ID-008-01 and G-ID-008-1 (`docs/execution/wave-7/founder-decisions-needed.md`); hand-off note in `docs/requirements/wave-7/FIX-ENG-006.md`; requirement status IN PROGRESS.
- **Pinned lists updated**: facade methods (6 to 7), Customer & Identity amended commands and queries (`scripts/validate-workspace.domains.test.mjs`), identity route table and permission count (36 to 38), published operations (220 to 222), API route count (223 to 225), identity tables, versioned tables, triggers, permission rows (139 to 141) and homeowner links (20 to 22), the erase statement pattern, the authorization matrix, the retention class lists (registry contract suite, worker bootstrap suite).

### 6.2 Tests

- Unit: `domains/customer-identity/src/application/commands/contact-addresses.test.ts` (9 tests).
- PostgreSQL: `domains/customer-identity/src/application/commands/contact-addresses.integration.test.ts` (8 tests).
- API: `apps/api/src/identity-contact-address.integration.test.ts` (3 tests).

### 6.3 Break by hand (each committed first, restored after; the named test failed)

| # | Rule broken | Failing test |
| --- | --- | --- |
| 1 | The port ignores the account status | "GetDeliveryAddress answers an address only for a verified address of an ACTIVE account" |
| 2 | The port ignores verification | the same, and "SetContactAddress: created UNVERIFIED ..." |
| 3 | The erasure keeps the address | "the Identity export section carries the person's own address, and the ADR-0017 erasure removes it" |
| 4 | The export omits the address | the same |
| 5 | An audit summary carries the address | "no audit row, outbox row or log line carries the address" |
| 6 | A third Engagement actor may read the port | "GetDeliveryAddress refuses every actor but the two Engagement delivery actors" |
| 7 | Verification ignores which address was proven | "SetContactAddress: created UNVERIFIED, ... loses verification" |
| 8 | The set answer carries the address | API "a homeowner sets and reads their own address; the answer, the stored record and the logs hold no address" |
| 9 | A pending account may set an address | "SetContactAddress refuses a restricted account, an erased user and a bad address" |

### 6.4 The migration number on the branch

`db:validate` and the migration runner require contiguous versions. FIX-ID-008's migration first carried a reserved number that left a gap on this branch alone, so the first runs used a temporary rename (never committed). After the merge of `main` into the branch it was renumbered to the next contiguous version on the branch (commit `93aac590`), so `db:validate` and every suite run on the committed file. The lead set the final number, 0073, at merge on 2026-11-27.

### 6.5 Checks

`pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:architecture` (257), `pnpm contracts:validate`, `pnpm test:contract`, `pnpm events:validate`, `node scripts/engineering-control/check-planning-docs.mjs` pass. `pnpm test` passes except `platform-database`, whose only failures are the version gap of 6.4 (it passes, 403 tests, with the file renamed). `pnpm db:validate` fails only on the gap (passes with the rename). `pnpm test:integration --concurrency=1 --continue` (with the rename): 55 of 56 packages passed; `apps/api` then failed on two pinned counts this change had to update (authorization matrix, route count; fixed) and on one flaky file. The re-run of `apps/api` alone passed every test except `src/composition/diagnosis.integration.test.ts`, whose `beforeAll` timed out at 10 s while the machine was loaded (not a file this change touches); its final re-run with a longer hook timeout could not run because the local PostgreSQL had stopped after a session restart. CI on the pull request is the full gate.

### 6.6 Review fix round (2026-11-27)

Independent review verdict: merge as is, with six fixes the lead asked for in this round.

| # | Item | Change |
| --- | --- | --- |
| 1 | G-ID-008-1 (lead ruling: fix now) | `@fixora/platform-idempotency` gains `forgetHttpRecordsOf(tx, actors)` (`platform/idempotency/src/http.ts`, statement `FORGET_HTTP_RECORDS_OF_SQL` in `sql.ts`): one `DELETE` of the `http:` records whose `actor_id` is one of the given `provider:subject` texts, the format the claim stores (now built by one helper for both); an empty list sends nothing, a bad argument is a `TypeError` before any statement. A test-only entry `@fixora/platform-idempotency/testing` (`readHttpRecordsOf`) lets a domain suite count records without naming a `platform` table, as `@fixora/platform-audit/testing` does. `EraseUserPersonalData` (`erase-user.ts`) calls it through the store (`IDENTITY_STORE.forgetHttpRecordsOf`) in the erasure transaction, after `erasePersonalData` answers `erased`, with the identity references `loadAccount` read before the erase deleted them (only registration links a reference, so a `CLOSED` account's list cannot change in between). The repository's `erasePersonalData` still issues identity statements only (the FIX-ID-001 D10 test is unchanged). Architecture: the domain calls a platform package that takes its transaction, the path `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` names as allowed, and `platform.idempotency_records` is among the platform tables a domain transaction may write (ADR-0011 T1, `platform/database/src/testing.ts`); `pnpm test:architecture` passes. Runbook `docs/runbooks/account-erasure.md`, package README and description, and the register (G-ID-008-1 resolved, entry kept; HMAC keying noted as later hardening needing an owner-sealed secret) updated. No index on `actor_id` was added (no migration of the platform's for this): the delete scans the table once per erased person, inside a batch job, over at most 30 days of records |
| 2 | Case rule untested (D-2) | New domain test "SetContactAddress compares exactly (plan D-2) ...": `Person-…@Example.test`, verified, then its lower-case spelling is `changed`, version 3, `UNVERIFIED`, and the old proof is `not-current`. Hand-off sentence added to the FIX-ENG-006 note (H-3) |
| 3 | Owner-only read | "SetContactAddress: created UNVERIFIED ..." seeds a second person's row before `GetContactAddresses` and asserts it is absent |
| 4 | Guard trigger identity columns | The schema test now asserts the constraint name of every refusal (`contact_addresses_channel_check`, `_verified_check` twice, `_address_check`, `_user_channel_key`, `_change_unverified`) and adds `UPDATE ... SET` of `id`, `user_id` (another person), `channel` and `created_at`, each `contact_addresses_identity_fixed`, and checks the other person gained no row |
| 5 | Stale migration numbers | `platform/database/src/testing.ts` (two comments), `invariants-schema.integration.test.ts`, `schema.integration.test.ts`, the plan header, D-1, 6.1 and 6.4 name "FIX-ID-008's migration", no number |
| 6 | G-ID-008-2 | Registered in `docs/execution/wave-7/founder-decisions-needed.md`: removal of an address by the person; options A (delete route), B (tombstone), C (none while the account exists); engineering does not choose; placeholder C as built |

Tests added: `platform/idempotency/src/http.test.ts` (2, `forgetHttpRecordsOf`), `http.integration.test.ts` (1: the actor's two records deleted, another caller's and a consumer marker with the same actor text kept, the key free again), `index.test.ts` (entry list), `contact-addresses.integration.test.ts` (9 tests now: the case test added; the erasure, owner-read and schema tests extended).

Break by hand (each after the round's commit `45a2cd46`, restored with `git checkout` after; the named test failed):

| # | Rule broken | Failing test |
| --- | --- | --- |
| 10 | `EraseUserPersonalData` skips `forgetHttpRecordsOf` | "the Identity export section carries the person's own address, and the ADR-0017 erasure removes it" (`expected [ {...} ] to deeply equal []`) |
| 11 | `runSetContactAddress` compares in lower case | "SetContactAddress compares exactly (plan D-2) ..." (`expected 'unchanged' to be 'changed'`) |
| 12 | `SELECT_CONTACT_ADDRESSES_SQL` drops `WHERE user_id = $1` | "SetContactAddress: created UNVERIFIED ..." (two rows instead of one) |
| 13 | The guard drops its `user_id` clause | "the schema refuses ... a change of an identity column" (`expected a rejection`) |


Checks of the round (on `fc9e9be9`): `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:architecture` (33 tests), `pnpm db:validate` (68 migrations, `0001..0068`), `node scripts/engineering-control/check-planning-docs.mjs` (165 files) pass. Unit: `@fixora/platform-idempotency` 60 tests, `@fixora/domain-customer-identity` 215 tests, pass. Integration under the mutex: `@fixora/platform-idempotency` 29 tests (4 files), `@fixora/domain-customer-identity` 320 tests (27 files), pass. Not run in this round: `pnpm build` of the whole workspace, `pnpm test` of every package, the contract and event checks, and the full `pnpm test:integration` (the `apps/api` suite included); no contract, route or event changed in this round. CI on the pull request is the full gate.

### Second review pass and merge preparation (lead, 2026-11-27)

The second independent pass over the fix round (45a2cd46 to dfc11cd5) answered merge as is: no BLOCKER or MAJOR, nine break-by-hand checks each failed its named test (two on the actor-id helper, P1 and P1b). Lead actions at merge:

- MINOR 1: `platform/idempotency/README.md` corrected. A `CLOSED` account may still call `POST /me/data-export` (idempotency required), so a record in flight during the erasure (empty body, no address) survives until it expires.
- MINOR 3: the erasure runbook says accounts erased before this change are not backfilled; their records expire within 30 days and erasure is off in real environments.
- MINOR 2, carried as a follow-up (not built): `loadAccount` reads the identity references before the erase takes its lock. This is safe today because only registration links a reference. Hardening: let the reference `DELETE` in `ERASE_SQL` return `provider, subject` and pass those pairs to `forgetHttpRecordsOf`.
- NITs left as they are: `readHttpRecordsOf` builds the actor text by hand (drift is caught by P1b); there is no `actor_id` index (one scan per erasure, fine at pilot scale).
- Merged `origin/main` at `bd597d20` (FIX-RISK-007). The migration was renumbered 0068 to 0070, and the pinned counts summed: published operations 225, routes 228, permissions 143, homeowner links 22, platform_admin links 85.
- Merged `origin/main` again at `8e89d7b1` (FIX-ENG-005, FIX-CON-009, FIX-COM-002 Part 1). The migration was renumbered 0070 to 0073, and the pinned counts summed: published operations 236, routes 239, permissions 151, homeowner links 25, contractor_admin links 19, platform_admin links 89.
