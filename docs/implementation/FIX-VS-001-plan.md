# FIX-VS-001 - Implementation Plan

**Requirement:** `docs/requirements/wave-1/FIX-VS-001.md` (Account + Property end-to-end; Wave 1, sequence 21 of 21, P0). **Review tier: HIGH** (authentication, personal data, a transaction spanning audit and outbox, a run against a deployed environment).
**Branch and PR:** `req/FIX-VS-001-vertical-slice` from `main` `2b3945c`, worktree `/Users/nawaz/projects/fixora-vs001`, draft PR opened at the start of work.
**Delivery in two parts (founder, 2026-11-03, Q5; Wave 1 execution sequence, "Founder decisions of 2026-11-03" and the Requirement Qualifications):**

- **Part 1 (this plan, implemented now): the server-side proof.** After FIX-ID-004 and FIX-ID-005 (both merged). The end-to-end server flow over the real API pipeline, the real Customer & Identity `Authorizer`, a real PostgreSQL, the real `fixora-worker` process (dispatcher, BullMQ, consumer runner) and the real FIX-ID-004 consumer. No browser, no homeowner screen, no FIX-HO-001 dependency.
- **Part 2 (not started here): the browser and Staging proof.** After FIX-HO-002, FIX-HO-003 and the Stytch adapter of FIX-HO-001: AC-01, AC-14, AC-15, the Staging half of AC-10 and AC-17, the browser end of AC-02, the AC-16 client bound in `apps/homeowner/README.md`, `tests/e2e`, `tests/README.md` e2e row, the Staging evidence on the PR. Blocked by OD-VS-001-01, -02, -03 for the Staging run only.

Part 1 could not mark the requirement DONE while part 2 was open. Part 2 marks it DONE on its branch (section 2.11); the progress report's DONE comes after merge through reconciliation.

## Part 1

### 1.1 Understanding

Facts read on `main` `2b3945c` that shape the work.

- The API test composition `apps/api/src/test-support/identity-api.ts` (`startIdentityApi`) is the existing "test composition": the real `createApiServer` pipeline, the real routes (identity, home, trust-risk), the real Customer & Identity application and composition (`composeCustomerIdentity`: actor resolver and `Authorizer`), the real Home application, one real outbox over the repository's event contracts, the fake authentication provider of `@fixora/platform-auth/testing` and `authorizer.useReal()` for the real authoriser. It applies the bundled migrations to the dedicated test database.
- `startWorker` (`apps/worker/src/bootstrap.ts`, entry `dist/main.js`) composes the dispatcher, the BullMQ publisher, the consumer runner (`consumers.ts`) and the FIX-ID-004 consumers from environment configuration alone.
- The consumer runner already writes one correlated info line per consumer and job (`event consumer`: `consumer`, `event_type`, `event_id`, `correlation_id`, `causation_id`, `outcome`, never the payload). The requirement's "minimum supporting work" (a correlated per-event worker line) is therefore **not needed**; no production file changes.
- Apps cannot import each other (`exports: {}`), and the worker has no test provider switch. The worker must therefore run as a child process of the built entry point, which is also the most real "worker stopped / restarted" fault.
- Requirement flows available as published operations: `registerUser`, `acceptTerms`, `createHousehold`, `getCurrentUserContext`, `checkServiceability`, `createProperty`, `getProperty`, `getPropertyTwin`, `addPropertySystem`, `addEquipment`, `grantConsent` (type `waitlist`), `joinWaitlist`, `getPropertyAccess` (the Customer & Identity query that shows the grant), and the `platform_admin` commands `updateServiceRegionCoverage` / `openServiceRegion` / `closeServiceRegion`.

### 1.2 Hops and where the correlation identifier is read (AC-02)

| Hop                     | Read from                                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client request          | the `x-correlation-id` header the test sends (a fresh UUID per step)                                                                                                                                                                                                                              |
| API response            | response header `x-correlation-id` and `meta.correlation_id`                                                                                                                                                                                                                                      |
| API log line            | the `api request` record in the API's memory sink                                                                                                                                                                                                                                                 |
| Audit row               | `platform.audit_events.correlation_id` for the property, and `request_id` equal to the response's `x-request-id`                                                                                                                                                                                  |
| Outbox row and envelope | `platform.outbox_events.correlation_id` (read-only helper `readOutboxEvents`)                                                                                                                                                                                                                     |
| Queued job              | the consumer runner validates the dispatched job against the outbox row and takes `correlation_id` from the job's envelope; its log line is therefore the job's observable (the job itself is not readable once a real worker has consumed it; the PR #145 readiness proof takes the job by hand) |
| Worker log line         | the `event consumer` line of `fixora-worker` read from the child process's standard output, JSON per line                                                                                                                                                                                         |
| Processed marker        | `platform.processed_events` (the consumer marker table of FIX-EVT-004), read-only                                                                                                                                                                                                                 |

The causation of the consumer's effect is the event id (`causation_id` of the grant's audit row).

### 1.3 Composition

- API: `startIdentityApi()` (test provider of `@fixora/platform-auth/testing` composed only here, in test code), real authoriser (`api.authorizer.useReal()`), request log captured in the memory sink.
- Worker: `test-support/worker-process.ts` spawns `node apps/worker/dist/main.js` with a configuration source naming the test `DATABASE_URL` and `REDIS_URL`, short poll and back-off values, and a pipe per stream. It exposes `start()`, `stop()` (SIGTERM, waits for exit code 0), `lines()` (parsed JSON log lines) and `waitFor(predicate)`. It fails closed with an instruction to run `pnpm build` when `dist/main.js` is missing (CI builds before the integration step).
- Redis: the queue keys the worker uses (`fixora:development:queue:*`) are deleted in `beforeAll` and `afterAll` through the platform queue connection, so a previous run's jobs cannot reach the worker.
- No new CI job: the suite is an ordinary `*.integration.test.ts` of `@fixora/api`, run by the existing `pnpm test:integration --concurrency=1`.

### 1.4 Fault injections

| Case                                                 | How                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker stopped while the property is created (AC-07) | `stop()` before `createProperty`; the outbox row stays `PENDING`/undelivered and the access query does not list the property; `start()`; the row is delivered, one marker, one grant                                                                                                                                                                                                                |
| Consumer fails once (requirement Failure Flows)      | A test-only trigger on the grant table whose function raises on the first call and passes afterwards, decided by a sequence (`nextval` survives the rollback). The first attempt fails and logs `outcome: failed`; BullMQ retries; the second applies once. The trigger and sequence are dropped afterwards. This is DDL on the test database, not a data write, and the suite writes no domain row |
| Fault before commit (AC-03)                          | The existing `faults.beforeCommit` hook of the test composition throws after the state change and before commit; property, audit and outbox row counts all unchanged                                                                                                                                                                                                                                |
| Event redelivery (AC-06)                             | The same envelope is re-offered to the consumer (a second job for the same outbox event is published through the platform publisher onto the same queue); one marker, one grant, `duplicate` outcome in the worker log                                                                                                                                                                              |
| HTTP retry with the same key (AC-08)                 | Two `createProperty` calls with one `Idempotency-Key`; second answers `idempotency-replayed: true` with the same body; one property, one audit row, one outbox row                                                                                                                                                                                                                                  |

### 1.5 Coverage and the administrator

A `platform_admin` is a fixture user holding the platform staff role found by the permission it carries (`geography.manage`), assigned by the first-administrator fixture used by FIX-ID-005 and FIX-RISK-005 (no API can assign the first one). The admin sets fixture coverage and opens the seeded placeholder region through `updateServiceRegionCoverage` and `openServiceRegion`, and closes it in `afterAll`. The ZIP fixtures are the existing non-pilot test values; no pilot ZIP, community or market name is used (FD-01 F-1, F-4). The market identifier is read from `listMarkets`, never a constant, so AC-05 compares the envelope with the seeded market read through the API.

### 1.6 Measurement (AC-16, CI half)

The test records the time from the `createProperty` response to the first `getPropertyAccess` listing the property, prints it as a log line of the run, and asserts only a generous wait bound (the suite timeout). The retry bound for the clients is a part 2 decision recorded in `apps/homeowner/README.md` from this and the Staging measurement; part 1 sets no client bound.

### 1.7 Test matrix (part 1)

| AC           | Part 1                                                               | Proof                                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01        | **Part 2** (browser E2E)                                             | Server flow here is the same sequence over HTTP                                                                                                                                                                           |
| AC-02        | Part 1 for every hop but the browser                                 | Section 1.2, one assertion over all hops                                                                                                                                                                                  |
| AC-03        | Part 1                                                               | fault before commit leaves nothing                                                                                                                                                                                        |
| AC-04        | Part 1                                                               | audit `actor_id` equals `getCurrentUserContext` user id, differs from the provider subject                                                                                                                                |
| AC-05        | Part 1                                                               | envelope `market_id` equals the market of `listMarkets`                                                                                                                                                                   |
| AC-06        | Part 1                                                               | `getPropertyAccess` shows the grant; redelivery changes nothing, one marker                                                                                                                                               |
| AC-07        | Part 1                                                               | worker stopped and restarted                                                                                                                                                                                              |
| AC-08        | Part 1                                                               | replay with the same key                                                                                                                                                                                                  |
| AC-09        | Part 1                                                               | 401, 403 and 404 with row counts unchanged                                                                                                                                                                                |
| AC-10        | Part 1 (CI)                                                          | out-of-area check offers the waitlist and no service; join without consent is `HOME_WAITLIST_CONSENT_REQUIRED` with nothing written; grant then join records one entry. The out-of-area property record carries no market |
| AC-11        | Part 1                                                               | `getPropertyTwin` shows the equipment fact as `USER_PROVIDED`                                                                                                                                                             |
| AC-12        | Part 1                                                               | log scan of the API sink and the worker output for the credential, the provider subject and the address parts                                                                                                             |
| AC-13        | Part 1                                                               | `pnpm test:architecture`                                                                                                                                                                                                  |
| AC-14, AC-15 | **Part 2**                                                           | Staging                                                                                                                                                                                                                   |
| AC-16        | Part 1 measures; **Part 2** records the bound                        |                                                                                                                                                                                                                           |
| AC-17        | Part 1 (CI fixture coverage opened and closed); **Part 2** (Staging) |                                                                                                                                                                                                                           |

Also in part 1: the stale `expected_version` on `updatePropertyAddress` answers `VERSION_CONFLICT` and overwrites nothing (Concurrency); every write of the property request is single-domain (`assertSingleDomainWrites` on the recorded transaction, domain `home`; the consumer's transaction is `identity` only, asserted from the rows and the consumer being the sole writer of the grant).

Files expected to change: `apps/api/src/vertical-slice.integration.test.ts`, `apps/api/src/test-support/worker-process.ts` (+ a unit test for its line parser), `docs/implementation/FIX-VS-001-plan.md`, `docs/requirements/wave-1/FIX-VS-001.md` (status line only), `tests/README.md` (part 1 note), `apps/api/README.md` (one paragraph). No migration, contract, event, ADR, production code or dependency change.

### 1.8 Validation against the Constitution and ADRs

Domain ownership (section 5): the suite writes no domain table; fixtures go through public commands and routes except the first-administrator role assignment (precedent). Outbox and idempotent consumers (6, 10): proved by AC-03, AC-06, AC-07. Authorization server-side (ADR-0011/0012): the real `Authorizer`, no role names in the test (the admin is found by the permission it holds). Audit by internal identifier (21): AC-04. Correlation (22): AC-02. Vendor SDKs behind adapters: the suite imports none (the worker is a process). The test provider appears only in test code.

### 1.9 Critique pass (fresh-context review of the plan, recorded)

1. _Is an in-process API plus a child-process worker a valid "end to end"?_ Yes for the server side: the API is the real pipeline, routes, authoriser and database; the worker is the real built entry point. What it does not cover is the production bootstrap's provider (`UNSELECTED_PROVIDER` until the Stytch adapter), which is part 2's.
2. _The queued job cannot be inspected._ Accepted and stated in 1.2; the log line and the router's outbox match are derived from the job. Mitigation: AC-07's restart test additionally asserts the worker line's `event_id` and `correlation_id` equal the outbox row's.
3. _Trigger-based fault injection could leak into other suites._ The suite owns the database for its run (`assertDedicated`, `tearDown`); the trigger is dropped in `afterEach` and a `finally`; the sequence name carries a run suffix.
4. _Flaky timing._ All waits are polling with a deadline, no fixed sleeps except the poll tick; worker settings use short back-off.
5. _Build dependency._ The suite needs `apps/worker/dist`; CI runs `pnpm build` first. Locally it fails closed with the instruction. No new package edge is added.
6. _Log scan false negatives._ The scan searches for the bearer token, the provider subject and each address part in every captured API record and every worker line, and asserts the scan itself finds a planted marker in a control line.

## Decisions (numbered; adopted inside the delegated boundary)

| ID  | Decision                  | Adopted (recommended)                                                             | Alternatives                                                                                            | What it permits                    |
| --- | ------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| D1  | Where the suite lives     | `apps/api` integration suite using `startIdentityApi`                             | A new `tests/*` package (would need a duplicate composition); `apps/worker` (cannot import API support) | No new package or CI job           |
| D2  | How the worker runs       | Child process of the built `dist/main.js`                                         | In-process `startWorker` (not importable); hand-composed router (not the real worker)                   | A real stop/start; stdout log scan |
| D3  | Consumer fault            | Sequence-backed trigger in the test database                                      | A bootstrap test hook (production change); a lock held by the test                                      | No production change               |
| D4  | Per-event worker log line | Already present; add nothing                                                      | Add a line                                                                                              | No change to `consumers.ts`        |
| D5  | Client retry bound        | Measure in part 1; record the bound in part 2                                     | Invent a bound now                                                                                      | No unmeasured figure in docs       |
| D6  | First administrator       | Fixture role assignment, precedent FIX-ID-005/RISK-005                            | A seed migration (production change)                                                                    | No production admin created        |
| D7  | Part 1 documentation      | Plan, requirement status line, `tests/README.md`, `apps/api/README.md`; no `DONE` | Mark part 1 DONE                                                                                        | Honest status                      |

**Open owner decisions (none block part 1):** OD-VS-001-01 (Staging test identities and where their credentials are held), OD-VS-001-02 (approval for synthetic records and permanent audit/outbox rows on Staging, and the read-only access path), OD-VS-001-03 (approval for a `platform_admin` to set synthetic non-pilot coverage and open then close the placeholder region on Staging). They block AC-14 and the Staging half of AC-17 (part 2) only. Not invented here.

## Review closure notes (part 1, 2026-11-04)

- **AC-06 deviation (recorded).** The redelivery is made at the consumer, in the test process: the real FIX-ID-004 consumer is handed the same envelope a second time under `consumeOnce` and answers `duplicate`. A second dispatch through Redis cannot be used, because the publisher sets `jobId` to the event id and BullMQ absorbs a second add for a retained job. The queue-level de-duplication is therefore a further layer that this suite does not exercise; FIX-ID-004's consumer-runner suite covers the runner's own redelivery.
- **Stale worker build.** The suite runs `apps/worker/dist/main.js`. A missing build fails closed, but a stale `dist` from an earlier commit runs silently against current sources. CI builds (`pnpm build`) immediately before `test:integration`, so CI always runs the current worker; locally, rebuild the worker before trusting a green run.
- **Not carried by their tables.** `platform.audit_events` has no causation column and the consumer's processed marker (`platform.idempotency_records`) has no correlation column; causation is asserted on the worker log line and the marker is tied to the event by its key.
- **Merge shape.** Part 1 merges alone as test-only work; part 2 is a new branch and PR. FIX-VS-001 stays IN_PROGRESS.

## Part 2 (browser and Staging proof)

**Branch and PR:** `req/FIX-VS-001-part-2` from `main` `11aebd2`, worktree `/Users/nawaz/projects/fixora-vs002p`, draft PR. **Review tier: HIGH.** FIX-VS-001 stays IN_PROGRESS on this branch; the reconciliation after merge alone marks it DONE, and only with the Staging evidence posted.
**Founder decisions of 2026-11-04 (recorded in the progress report):** OD-VS-001-01 the owner creates the Staging test users and keeps their details in a password manager; OD-VS-001-02 synthetic Staging records approved, with read-only checks through `railway ssh` into the `postgres` service, counts and identifiers only; OD-VS-001-03 a `platform_admin` may open synthetic non-pilot coverage on Staging for the run, then close it and remove the coverage.

### 2.1 What part 2 delivers, split by who can do it

| Item                                                | State                                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-01 (CI browser flow) and the browser end of AC-02 | **Built on this branch** (`tests/e2e/src/specs/vs-001-slice.spec.ts`), section 2.2                                                                         |
| AC-16 client bound | **Confirmed**: CI and Staging figures recorded in `apps/homeowner/README.md`, section 2.3 |
| AC-14, AC-15, Staging half of AC-10 and AC-17 | **Run on Staging on 2026-11-05 (UTC)**, record in section 2.9 |

### 2.2 The CI browser spec

One test, through the screens only: the sign-in screen with a minted fixture token, the placeholder terms, the household, "Add your home", the address in the open fixture zone, the zone check ("served"), the saved property, the equipment step (one system, one furnace), "See your home", the dashboard (address, market, "Provided by you"), axe clean. The spec records every API answer the tab received and asserts:

- every call the browser made carries `x-correlation-id`, and the API echoed the same value; for `POST /properties` the value also equals `meta.correlation_id` (AC-02, browser to API);
- through a new read-only control route `GET /rows/by-correlation?id=` (E2E composition only, `apps/api/src/test-support/e2e-server.ts`; ids, action and event names only, never a payload): the request's audit row names the internal user identifier returned by `GET /me` and not the provider subject (AC-04); the `PROPERTY_CREATED` outbox row (published) carries the same correlation and a `market_id` equal to the property read's market and present in `listMarkets` (AC-05); the consumer's effect, the `property_access_grant.grant` audit row (system actor) and the `property_access_granted` event, carries the same correlation too (AC-02, to the consumer).

Harness limit, recorded: the E2E composition runs the outbox dispatcher in-process and does not use Redis or the `fixora-worker` process (FIX-HO-001 D14, FIX-HO-002 D11). The queue, worker log line and processed-marker hops of AC-02 stay proven by the part 1 suite (`apps/api/src/vertical-slice.integration.test.ts`) and are proven on Staging by AC-14. AC-01's wording "against the worker and Redis" is therefore met by the two suites together, not by one; this is stated here rather than widened silently. No production code changed.

### 2.3 AC-16, the client retry bound

CI measurement (part 1, CI run 41914863056 on `main`): creation response to the grant visible in `getPropertyAccess`, 9 samples, min 71 ms, median 107 ms, max 245 ms (the worker there polls on a short test interval). Staging differs by design: `deploy/railway/staging.json` sets `OUTBOX_DISPATCH_POLL_INTERVAL_MS=1000`, so the expected Staging figure is the 1 s dispatcher tick plus queue and consumer time, about 1 to 2 s. The existing client wait (`ACCESS_GRANT_WAIT`: first read after 500 ms, doubling to a 4 s ceiling, 30 s in all) reads at about 0.5, 1.5, 3.5, 7.5 s, so it already sees a 1 to 2 s grant on its second or third read and leaves a 10x margin to 30 s. **Decision: keep the three numbers, remove the "engineering default FIX-VS-001 replaces" caveat, and mark the bound as confirmed in CI, with the Staging figure to follow**. If the Staging figure exceeds 8 s the bound is revisited in a follow-up, not guessed here. The Staging figure is taken in step S12.

**Staging result (2026-11-05 UTC, one sample):** creation response logged at 02:06:42.257, grant row at 02:06:42.742, about 485 ms; about 531 ms from the `home.property.create` audit row. That is under the expected 1 to 2 s because the dispatcher tick happened to fall soon after the commit, so one sample does not show the worst case of about one tick plus consumer time. It is far under the 8 s revisit line, so the three numbers stay and the bound is confirmed.

### 2.4 The first `platform_admin` on Staging (answer: there is no legitimate path today)

Facts read in the repository:

- `assignRole` requires `role.assign`, which migration `0019` links only to `platform_admin`; the operator must already be a registered user holding that role. The first administrator therefore has no operator. Registration assigns `homeowner` only.
- No migration, seed, script, CLI, worker job or ADR creates or assigns a first administrator (`0007` seeds the role without a holder; ADR-0012 R12 says `platform_admin` is seeded, not who holds it; FIX-ID-005 and FIX-RISK-005 seed theirs by fixture). The CI fixture (`POST /principals/{token}/platform-admin` on the E2E control server) inserts the `identity.role_assignments` row directly, and that server never runs outside CI.
- Architecture Constitution section 5: state changes go through the owning domain. A direct insert into `identity.role_assignments` from outside Customer & Identity writes no audit row, and OD-VS-001-02 approved read-only access through `railway ssh`, not writes.

**So without a decision, nothing on Staging can open the placeholder region, and AC-14 (primary flow, which needs an open zone) and AC-17 cannot run.** The owner decided this as OD-VS-001-04 (below). The options as they were put, with the engineering recommendation first:

- **A (recommended, interim, Staging only).** The owner approves one scripted, logged, one-row insert into `identity.role_assignments` for the Staging admin test user, run through `railway ssh` into the `postgres` service (exact SQL in S5), plus its removal (`revoked_at` set) at cleanup in S16. It mirrors the CI fixture, touches synthetic data only and is the same row the fixture writes; it is a deliberate, owner-approved exception to "no writes" and "state changes through the owning domain", recorded on the PR, and it leaves no audit row for the grant (the SQL also writes one `platform.audit_events` row naming the owner as reason, so the grant is not invisible; see S5). It does not decide how production gets its first administrator.
- **B.** A small new requirement, "first platform administrator", through Customer & Identity (an audited, one-time operation run by the worker or a script, needing an ADR because it changes who may grant authority). Correct for production, adds a requirement and delays the Wave 2 readiness evidence.
- **C.** Run Staging without an administrator: only the out-of-area path (no zone needed) and the negative paths. Honest but it does not prove the primary flow, so AC-14 stays open.

Recorded as **OD-VS-001-04**, answered on 2026-11-04: option A, for this run only. Production's first administrator stays an open item for the production-readiness work either way.

### 2.5 Staging runbook

**Roles.** O = the owner, by hand. E = the engineering lead, from the local machine (as the smoke check is, FIX-DEP-007 D7); no credential goes to GitHub or into the repository. Every output posted to the PR is stripped of tokens, codes and email addresses.

**Sign-in with an email code (how it works).** Staging offers the email one-time code only (Stytch Test environment of the Fixora Staging project; FIX-HO-021 owns every other method). The code is mailed to the address typed at the sign-in screen, so a human must read it. Whether Stytch's Test environment has a fixed sandbox address and code is **not verified** (the vendor's documentation could not be read in this session): O checks the Stytch dashboard (Test environment, documentation "sandbox values") and, if a fixed code exists, says so in S1; otherwise the plan uses real mailboxes. Recommended addresses use plus-addressing on the mailbox the owner already controls (plus-addressed variants of that mailbox, kept in the password manager), so no new mailbox is needed. The code is typed in the browser by O (or by E when O reads it out in the same sitting); no automation reads mail. Codes are short-lived: O requests the code only when the browser is open and ready. Addresses and any password-manager entries stay with O and are never written to the repository, the PR or a log; the PR says "test user A/H1/H2".

**Test users (OD-VS-001-01).** Three: `A` (administrator), `H1` (homeowner in the open synthetic zone, primary flow), `H2` (homeowner outside every open zone, waitlist path). Users are created by Stytch on first sign-in; O only chooses the addresses and records them.

**Synthetic data marking.** The coverage command has no test-data flag (`UpdateServiceRegionCoverageRequest` has `expected_version` and `postal_codes` only), so "marked as test data" means: the fixed fixture ZIPs of the CI suite (`99701`, `99702` open; `99799` never covered), the invented street names of the CI fixture (`100 Fixture Row`, `Fixtureville`, state `XX`), and the run record on the PR. No pilot ZIP is used (FD-01 F-4). If the owner wants a flag on the record itself, that is a contract change and a new requirement.

| Step | Who | Action (exact) | Evidence |
| ---- | --- | -------------- | -------- |
| S0 | E | Decide the commit: `git fetch origin && git rev-parse origin/main`; confirm it is the commit Staging runs (`node scripts/railway/smoke.mjs --environment staging --sha <sha>`); wait for any newer deploy to finish first. | smoke output line per check, commit and UTC time (this is also AC-15 for Staging) |
| S1 | O | Confirm `AUTH_PROVIDER=stytch` (`fixora-api`) and `PUBLIC_AUTH_PROVIDER=stytch` (`homeowner-web`) are live on Staging and the sealed Stytch variables are set (already in progress); choose the three addresses; check the Stytch sandbox question above; decide OD-VS-001-04. | O's message: "ready" and the OD-VS-001-04 answer |
| S2 | E | Run the smoke check for Development at the same `<sha>` (AC-15): `node scripts/railway/smoke.mjs --environment development --sha <sha>`. | output posted |
| S3 | E | Baseline row counts (read-only): `railway ssh --service postgres`, from the Staging link directory `.railway-link/staging/` (never `railway link` in the repository root), then the SQL of S3b. | counts only |
| S4 | O | In a browser at `https://fixora-staging-homeowner.nawazcoded.me`, sign in as `A` with the email code, accept the placeholder terms and create the household (the app registers the user). Sign out. | none (no credential posted) |
| S5 | E (after OD-VS-001-04 = A) | Grant `A` the role, in the `postgres` container: `psql -X -v ON_ERROR_STOP=1` with one transaction: `BEGIN; INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT u.id, r.id, 'platform' FROM identity.users u, identity.roles r WHERE r.key='platform_admin' AND r.scope_type='platform' AND u.id = '<A internal user id>' RETURNING id; INSERT INTO platform.audit_events (actor_type, actor_id, action, resource_type, resource_id, reason, correlation_id) VALUES ('system','ops-bootstrap','identity.role_assignment.assign','user','<A internal user id>','OD-VS-001-04 option A, owner-approved, FIX-VS-001 Staging run','<fresh uuid>'); COMMIT;` The internal id of `A` is read first (S5a, read-only: `SELECT user_id FROM identity.auth_identity_references` joined to users created in the last hour, ids only). The action name is the one `assignRole` writes (`identity.role_assignment.assign`); the reason and the `ops-bootstrap` actor tell it apart. | the two returned ids and the correlation uuid |
| S6 | O | Sign in as `A` again. In DevTools, Application, Cookies, copy `stytch_session_jwt` (valid about 5 minutes, ADR-0013 option A) to the clipboard; do not paste it anywhere but the terminal. | none |
| S7 | O or E on the same machine | In a terminal: `API=https://fixora-staging-api.nawazcoded.me/api/v1; TOKEN=$(pbpaste)` (never echoed, never in shell history: start the line with a space), then `curl -sS -H "authorization: Bearer $TOKEN" $API/manage/markets` to read the region id and its `version`; `curl -sS -X POST -H "authorization: Bearer $TOKEN" -H "content-type: application/json" -H "idempotency-key: $(uuidgen)" -d '{"expected_version":<v>,"postal_codes":["99701","99702"]}' $API/manage/service-regions/<rid>/coverage`; re-read the version; `.../open` with the new `expected_version`. Re-copy the cookie if it expires (401). | HTTP statuses and the `x-correlation-id` of each call (AC-17 first half) |
| S8 | O | As `H1` (fresh private window): sign in with the email code, terms, household, "Add your home" with `100 Fixture Row`, `Fixtureville`, `XX`, `99701`; the zone check answers served; save; add one furnace; open "See your home". DevTools, Network: select `POST …/api/v1/properties`; copy its request header `x-correlation-id`, the request time and the time of the first successful property read (the measurement of S12). Screenshot the dashboard without the address bar's email. | correlation id C1, timestamps |
| S9 | O | As `H2`: sign in, terms, household, address `100 Fixture Row`, `Fixtureville`, `XX`, `99799`; the app offers the waitlist, no service. Try "Join" before ticking the consent (disabled); tick it, join. Then "Leave the waitlist" and "Withdraw my consent". (AC-10, Staging half.) | screenshots of the offer and the join; correlation id C2 of the join |
| S10 | E | Logs, from `.railway-link/staging/`: list deployments (`railway deployment list --service fixora-api --json`, the same for `fixora-worker`) and take those that served the run; `railway logs <deploymentId> --service <service> --deployment --lines 2000 --json` for each, then keep only lines containing C1 (`grep` on the correlation id, never printing other lines). Expect: the `api request` line(s) for C1 on `fixora-api`; the `event consumer` line (`outcome: applied`, same `event_id`, `correlation_id` C1) on `fixora-worker`. If a log line is not found after two retries, record it as a failed hop (do not conclude). | the matching lines, redacted |
| S11 | E | Read-only rows, `railway ssh --service postgres`, one `BEGIN READ ONLY` transaction: audit rows for C1 (`action`, `actor_type`, `actor_id`, `request_id`, `correlation_id`), outbox rows for C1 (`event_type`, `published_at IS NOT NULL`, `market_id`, `correlation_id`), the processed marker (`platform.idempotency_records` key for the event id), the grant (`identity.property_access_grants` count for the property). The audit `actor_id` is compared with the internal id of `H1` (read in S5a style), never with the provider subject, which is not selected. Ids and counts only. | the rows as ids |
| S12 | E | AC-16: compute the difference between the `POST /properties` response time and the first successful read (from S8, or the `recorded_at` and the grant row's `created_at` from S11 for a server-side figure). Repeat S8 once more with a second property or note the one sample honestly. | the figure, ms |
| S13 | E | Negative paths on Staging by API (no credentials in the PR): anonymous `curl -X POST $API/properties` returns 401 and the S3 counts are unchanged. | statuses, counts |
| S14 | O | As `A`: close the region and remove the coverage with a fresh cookie (S6): `.../close`, then `.../coverage` with `{"expected_version":<v>,"postal_codes":[]}`. | statuses (AC-17 second half) |
| S15 | E | Read-only: the region is `CLOSED` with no codes (`GET $API/manage/markets`, as `A`, or the SQL); counts after the run versus S3 explained row by row. | before and after counts |
| S16 | E (after OD-VS-001-04 = A) | Revoke the bootstrap role: `UPDATE identity.role_assignments SET revoked_at = now() WHERE id = '<role row id from S5>' AND user_id = '<A internal user id>' AND revoked_at IS NULL;` in the same logged way (a second owner-approved write, with an `identity.role_assignment.revoke` audit row), and verify the active `platform_admin` count is 0 (D12). | the count |
| S17 | E | Post the evidence block to the PR (AC-14, AC-15, AC-16, AC-10, AC-17), update the progress report and the plan's measurement figure, set the PR ready. | PR comment |

**Cleanup, in full.** Closed region and empty coverage (S14); the bootstrap role revoked (S16); the waitlist entry left and the consent withdrawn (S9). What stays, by design and with the owner's approval (OD-VS-001-02): the synthetic users, households, properties, the property and its equipment, the audit rows and the outbox rows (append-only, permanent), idempotency records (30 days), and the Stytch Test users. Nothing is deleted from `platform.audit_events` or `platform.outbox_events`. No R2 object is written.

**Failure handling.** A missing hop is a failed run, not an ambiguity to smooth over: record the correlation id, the failing hop and open a defect with the owning requirement (Ops Fallback). If the account stays `PENDING_VERIFICATION` after the email code, the verifier path (ADR-0014) has not accepted the Stytch factor: stop, record, defect against FIX-HO-001.

**Read-only SQL used in S3b and S11.** All run inside `BEGIN READ ONLY; … ROLLBACK;` with the container's own `psql` settings, `-X -A -t -v ON_ERROR_STOP=1`, and print counts and identifiers only (never an address, an email, a payload or a subject). `railway ssh`'s exit status is not trusted (FIX-DATA-006 drill lesson): every script prints a `RUN step=<n> done` sentinel line, and a missing sentinel is a failed step.

### 2.6 What the owner must do by hand (short)

1. Decide OD-VS-001-04 (the first administrator; recommendation A, or B, or C).
2. Choose three mailboxes for `A`, `H1`, `H2` and keep them in the password manager; confirm Staging sign-in is live; check whether Stytch Test has a fixed sandbox code.
3. Sit with engineering for the run (about 45 minutes): sign in as `A`, `H1` and `H2` by typing the emailed codes, do the browser steps S4, S6, S8, S9, S14 and copy the correlation ids and the admin cookie as described. Nothing else needs the owner.

### 2.7 Test matrix (part 2)

| AC | State on this branch |
| -- | -------------------- |
| AC-01 | CI browser spec (section 2.2); with part 1, the worker and Redis hops |
| AC-02 | CI browser end done; Staging end in section 2.9 |
| AC-10, AC-14, AC-15, AC-17 (Staging) | Run on 2026-11-05 (UTC), section 2.9 |
| AC-16 | CI and Staging figures recorded, section 2.3 |

### 2.8 Decisions (part 2)

| ID | Decision | Adopted | Alternative |
| -- | -------- | ------- | ----------- |
| D8 | How the browser sees rows | A read-only control route in the E2E composition (ids and names only) | A `pg` dependency in `tests/e2e` (new dependency) |
| D9 | Client bound | Keep `ACCESS_GRANT_WAIT` as measured, confirmed by the Staging figure | Invent a new figure |
| D10 | Staging browser run | By hand with a human reading the emailed code | Automation that reads the owner's mailbox (a credential and a new integration) |
| D11 | First administrator | OD-VS-001-04 = A (owner, 2026-11-04): one logged insert, revoked after the run, Staging only | A silent direct insert (refused) |
| D12 | Revoke scope in S16 | Revoke the one bootstrap row by its id. The runbook's `WHERE user_id` would also have revoked the homeowner role FIX-ID-005 assigns at registration, which the approval does not cover | The runbook SQL as written, with active assignments 0 |

### 2.9 Staging run record (2026-11-05 UTC)

Commit `ce69f84` throughout: smoke 50 of 50 on Development and Staging before the run (output posted on PR #208) and 50 of 50 on Staging after it (02:31:52Z). The smoke check compares the deployed commit with the one it is given, so this is also the proof that Staging served `ce69f84`. The evidence block for AC-14 is the comment on PR #209. No merge reached `main` during the run. Provider: Stytch Test (`staging-hkrl`). Sign-in used emailed codes typed by the owner. Identifiers below are internal ids; no address, email, payload, provider subject or token is recorded.

| Step | Result |
| ---- | ------ |
| S3 baseline | every count 0 |
| S4 | `A` is `40689f1c-d97b-4a71-b10b-10c0bc30a737`, status `ACTIVE`, homeowner role assigned at registration |
| S5 | Role row `66c07c94-4d36-4b6d-81b3-8ddf0e15b99c`, audit correlation `1b460172-a2d4-484a-b03b-42f6706f6f89`. A first attempt failed on a `RETURNING id` engineering added to the audit insert (that table's key is `audit_id`); its transaction rolled back and wrote nothing, then the runbook SQL ran as written |
| S7 (AC-17) | Coverage `200` `511b3a55-d722-4bd1-942c-72b1dc129e8f`; open `200` `b3cc3508-69d4-49cf-89e5-4f938c055ab4`; region `CLOSED` v1 to `OPEN` v3, 2 codes |
| S8 (AC-14) | `H1` is `e29b25ea-8501-4e44-8394-5bff810f1f97`. C1 is `3e071948-0d43-45cf-9157-97a59afa58fd`. Zone served, property saved, furnace added, the dashboard showed both. The screens rest on the owner's report, with no dashboard screenshot attached; the rows below prove the server side |
| S10 `fixora-api` | Deployment `ebe5074b-2139-455a-a112-39b7d8112068`: `home command`, then `api request` `POST /api/v1/properties` `201`, 183 ms, both with C1 |
| S10 `fixora-worker` | Deployment `d3fd76f6-56b9-4692-bb0d-b7ca5be1c491`: `identity command`, then `event consumer` with outcome `applied`, event `f8359203-1843-4e0f-9951-3988eb21d2b7`, consumer `customer-identity.property-created`, C1. `applied` is the first-delivery value of `platform/idempotency`; the runbook's `processed` was a wording error |
| S11 audit | `home.property.create`, actor `user` = `H1`, request `5bd3616a-e406-47e3-af6e-5da8f3e90953`; `identity.property_access_grant.grant`, system actor; both C1 |
| S11 outbox | `property_created` `f8359203-…` and `property_access_granted` `2bc2577d-0050-41f3-b55b-3cc5f585c9c2`, both published, 0 failed attempts, not parked, both C1; the first carries the market id |
| S11 marker, grant | `event-consumer:customer-identity.property-created` `completed` for that event; grant `fd14b120-eade-48da-8dcc-3e8f32d8aba8`, household, active, for property `38eda708-a918-40d0-b226-83a7136f38fd`; one grant in total |
| S12 (AC-16) | About 485 ms, one sample, section 2.3 |
| S9 (AC-10) | `H2` is `b4aea724-f180-4bf1-a3bb-85f001b3e539`. Waitlist offered and no service (owner screenshot); Join disabled until consent was ticked; join C2 `e52e3f1c-cf63-471c-a7ca-0ccefdcc7728`; audit shows consent grant, join, leave, withdraw, all by `H2`; consent rows `GRANTED` then `WITHDRAWN`; 0 waitlist entries; no property for `H2` |
| S13 | Anonymous `POST /properties` returned `401`; property count stayed 1 |
| Log scan | All lines the two deployments returned (180 and 235), by count: 0 email, 0 street, 0 ZIP, 0 bearer or session-cookie matches |
| S14 (AC-17) | Close `200` `2c5b7cee-00f5-4efc-9ace-ec26a1b851ed`; coverage cleared `200` `0fb26717-9074-4e98-9ebe-1d200bcde3bb`; `OPEN` v3 to `CLOSED` v5, 0 codes |
| S15 | After the run: 3 users, 3 households, 1 property, 1 grant, 0 waitlist entries, 29 audit rows, 21 outbox rows with none unpublished or parked. Audit by actor: `A` 7 (register, terms, household, coverage twice, open, close), `H1` 6 (register, terms, household, property, system, equipment), `H2` 7 (register, terms, household, consent grant, join, leave, withdraw), system actors 7 (3 verify, 3 homeowner role, 1 grant), `ops-bootstrap` 2. Outbox: the 21 events of those commands; the bootstrap writes emit none. All stay by OD-VS-001-02 |
| S16 | Row `66c07c94-…` revoked (D12), audit correlation `d0be6025-2603-4608-aa63-f44437a751d2`; 0 active `platform_admin` assignments; `A` keeps the homeowner role |

**Limits, stated plainly.** AC-16 on Staging is one sample. The browser steps on Staging were done by hand (D10), so "the same suite, configured for Staging" of the requirement's test section is met by the runbook, not by an automated run; the requirement records this. Staging proved the primary, out-of-area and anonymous paths only: the retry, redelivery, worker-stopped and fault flows are proved in CI by part 1 and were not rerun. The `POST` time the owner read from the clock did not match the server's; the server times above are the evidence. The first attempt at S5 and the two log searches that returned nothing (no service linked, hidden by a redirect) were engineering errors in the run, corrected by adding `--service`; the runbook's S10 commands need that flag when run from the Staging link directory.

### 2.10 Review record (part 2)

An independent HIGH-tier review of the diff and section 2.9 found no blockers, 3 major and several minor items; all were closed in the commit that adds this section.

- **Major: the AC-11 assertion could pass with the equipment missing**, because the first "Provided by you" badge may belong to the address. The spec now requires the Furnace link and the badge inside the `Equipment: Furnace` list.
- **Major: one long journey inside the 30 s per-test limit.** The spec sets 90 s for itself.
- **Major: stale status and evidence location.** The requirement status is updated, and section 2.9 names where each piece of evidence lives and why smoke proves the served commit.
- **Minor, closed:** late responses are awaited before the correlation loop; the unused `actor_id` left the control route; the stale "pending" text in `grant-wait.ts`, sections 2.3 and 2.4 and D9; S16 now holds the by-id SQL; the partial addresses left section 2.5.
- **Recorded, not changed:** AC-01's two-suite split, AC-02's marker linkage and AC-14's hand run, as notes in the requirement. AC-12 is proved by part 1 (`apps/api/src/vertical-slice.integration.test.ts`).
- **Separate from this PR:** the reviewer's likely cause of the intermittent `ho-003` AC-07 failure is that the test relies on the dispatcher's timer and then takes `grants[0]`. This branch cannot affect it (the new spec runs after every `ho-*` spec). It did not recur in the final run; the fix (`drainOutbox()` and finding the grant by property id) goes to a follow-up.

### 2.11 Completion (part 2)

Battery on this tree, all 16 steps exit 0: lint, format, typecheck, architecture, unit, build, bundles, contracts, contract tests, events, database validation, integration on PostgreSQL 16 (1,256 tests) and 18 (1,256), recovery, planning documents, E2E (43 of 43). The E2E step ran the corrected spec; lint, format and typecheck were re-run after the review fixes.

**After merge:** no migration and no new variables. Smoke on Development and Staging once the merge deploys. Open from this work: production's first administrator (OD-VS-001-04 covered this Staging run only).

## Security review by hand, 2027-01-01

The code on `main` at `929c2453a` was reviewed by hand. This was not a run of the `/security-review`
command, and no box is ticked for it. The server side of the scope was read; the browser part was
not reviewed. Attacks on household ownership, the access grant and repeated requests were tried
against the running API. No finding of medium severity or higher.
