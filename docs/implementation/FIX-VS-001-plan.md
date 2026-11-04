# FIX-VS-001 - Implementation Plan

**Requirement:** `docs/requirements/wave-1/FIX-VS-001.md` (Account + Property end-to-end; Wave 1, sequence 21 of 21, P0). **Review tier: HIGH** (authentication, personal data, a transaction spanning audit and outbox, a run against a deployed environment).
**Branch and PR:** `req/FIX-VS-001-vertical-slice` from `main` `2b3945c`, worktree `/Users/nawaz/projects/fixora-vs001`, draft PR opened at the start of work.
**Delivery in two parts (founder, 2026-11-03, Q5; Wave 1 execution sequence, "Founder decisions of 2026-11-03" and the Requirement Qualifications):**

- **Part 1 (this plan, implemented now): the server-side proof.** After FIX-ID-004 and FIX-ID-005 (both merged). The end-to-end server flow over the real API pipeline, the real Customer & Identity `Authorizer`, a real PostgreSQL, the real `fixora-worker` process (dispatcher, BullMQ, consumer runner) and the real FIX-ID-004 consumer. No browser, no homeowner screen, no FIX-HO-001 dependency.
- **Part 2 (not started here): the browser and Staging proof.** After FIX-HO-002, FIX-HO-003 and the Stytch adapter of FIX-HO-001: AC-01, AC-14, AC-15, the Staging half of AC-10 and AC-17, the browser end of AC-02, the AC-16 client bound in `apps/homeowner/README.md`, `tests/e2e`, `tests/README.md` e2e row, the Staging evidence on the PR. Blocked by OD-VS-001-01, -02, -03 for the Staging run only.

The branch never marks the requirement DONE; with part 2 open it cannot be DONE at all.

## Part 1

### 1.1 Understanding

Facts read on `main` `2b3945c` that shape the work.

- The API test composition `apps/api/src/test-support/identity-api.ts` (`startIdentityApi`) is the existing "test composition": the real `createApiServer` pipeline, the real routes (identity, home, trust-risk), the real Customer & Identity application and composition (`composeCustomerIdentity`: actor resolver and `Authorizer`), the real Home application, one real outbox over the repository's event contracts, the fake authentication provider of `@fixora/platform-auth/testing` and `authorizer.useReal()` for the real authoriser. It applies the bundled migrations to the dedicated test database.
- `startWorker` (`apps/worker/src/bootstrap.ts`, entry `dist/main.js`) composes the dispatcher, the BullMQ publisher, the consumer runner (`consumers.ts`) and the FIX-ID-004 consumers from environment configuration alone.
- The consumer runner already writes one correlated info line per consumer and job (`event consumer`: `consumer`, `event_type`, `event_id`, `correlation_id`, `causation_id`, `outcome`, never the payload). The requirement's "minimum supporting work" (a correlated per-event worker line) is therefore **not needed**; no production file changes.
- Apps cannot import each other (`exports: {}`), and the worker has no test provider switch. The worker must therefore run as a child process of the built entry point, which is also the most real "worker stopped / restarted" fault.
- Requirement flows available as published operations: `registerUser`, `acceptTerms`, `createHousehold`, `getCurrentUserContext`, `checkServiceability`, `createProperty`, `getProperty`, `getPropertyTwin`, `addPropertySystem`, `addEquipment`, `grantConsent` (type `waitlist`), `joinWaitlist`, `getPropertyAccess` (the Customer & Identity query that shows the grant), and the `platform_admin` commands `updateServiceRegionCoverage` / `openServiceRegion` / `closeServiceRegion`.

### 1.2 Hops and where the correlation identifier is read (AC-02)

| Hop | Read from |
| --- | --- |
| Client request | the `x-correlation-id` header the test sends (a fresh UUID per step) |
| API response | response header `x-correlation-id` and `meta.correlation_id` |
| API log line | the `api request` record in the API's memory sink |
| Audit row | `platform.audit_events.correlation_id` for the property, and `request_id` equal to the response's `x-request-id` |
| Outbox row and envelope | `platform.outbox_events.correlation_id` (read-only helper `readOutboxEvents`) |
| Queued job | the consumer runner validates the dispatched job against the outbox row and takes `correlation_id` from the job's envelope; its log line is therefore the job's observable (the job itself is not readable once a real worker has consumed it; the PR #145 readiness proof takes the job by hand) |
| Worker log line | the `event consumer` line of `fixora-worker` read from the child process's standard output, JSON per line |
| Processed marker | `platform.processed_events` (the consumer marker table of FIX-EVT-004), read-only |

The causation of the consumer's effect is the event id (`causation_id` of the grant's audit row).

### 1.3 Composition

- API: `startIdentityApi()` (test provider of `@fixora/platform-auth/testing` composed only here, in test code), real authoriser (`api.authorizer.useReal()`), request log captured in the memory sink.
- Worker: `test-support/worker-process.ts` spawns `node apps/worker/dist/main.js` with a configuration source naming the test `DATABASE_URL` and `REDIS_URL`, short poll and back-off values, and a pipe per stream. It exposes `start()`, `stop()` (SIGTERM, waits for exit code 0), `lines()` (parsed JSON log lines) and `waitFor(predicate)`. It fails closed with an instruction to run `pnpm build` when `dist/main.js` is missing (CI builds before the integration step).
- Redis: the queue keys the worker uses (`fixora:development:queue:*`) are deleted in `beforeAll` and `afterAll` through the platform queue connection, so a previous run's jobs cannot reach the worker.
- No new CI job: the suite is an ordinary `*.integration.test.ts` of `@fixora/api`, run by the existing `pnpm test:integration --concurrency=1`.

### 1.4 Fault injections

| Case | How |
| --- | --- |
| Worker stopped while the property is created (AC-07) | `stop()` before `createProperty`; the outbox row stays `PENDING`/undelivered and the access query does not list the property; `start()`; the row is delivered, one marker, one grant |
| Consumer fails once (requirement Failure Flows) | A test-only trigger on the grant table whose function raises on the first call and passes afterwards, decided by a sequence (`nextval` survives the rollback). The first attempt fails and logs `outcome: failed`; BullMQ retries; the second applies once. The trigger and sequence are dropped afterwards. This is DDL on the test database, not a data write, and the suite writes no domain row |
| Fault before commit (AC-03) | The existing `faults.beforeCommit` hook of the test composition throws after the state change and before commit; property, audit and outbox row counts all unchanged |
| Event redelivery (AC-06) | The same envelope is re-offered to the consumer (a second job for the same outbox event is published through the platform publisher onto the same queue); one marker, one grant, `duplicate` outcome in the worker log |
| HTTP retry with the same key (AC-08) | Two `createProperty` calls with one `Idempotency-Key`; second answers `idempotency-replayed: true` with the same body; one property, one audit row, one outbox row |

### 1.5 Coverage and the administrator

A `platform_admin` is a fixture user holding the platform staff role found by the permission it carries (`geography.manage`), assigned by the first-administrator fixture used by FIX-ID-005 and FIX-RISK-005 (no API can assign the first one). The admin sets fixture coverage and opens the seeded placeholder region through `updateServiceRegionCoverage` and `openServiceRegion`, and closes it in `afterAll`. The ZIP fixtures are the existing non-pilot test values; no pilot ZIP, community or market name is used (FD-01 F-1, F-4). The market identifier is read from `listMarkets`, never a constant, so AC-05 compares the envelope with the seeded market read through the API.

### 1.6 Measurement (AC-16, CI half)

The test records the time from the `createProperty` response to the first `getPropertyAccess` listing the property, prints it as a log line of the run, and asserts only a generous wait bound (the suite timeout). The retry bound for the clients is a part 2 decision recorded in `apps/homeowner/README.md` from this and the Staging measurement; part 1 sets no client bound.

### 1.7 Test matrix (part 1)

| AC | Part 1 | Proof |
| --- | --- | --- |
| AC-01 | **Part 2** (browser E2E) | Server flow here is the same sequence over HTTP |
| AC-02 | Part 1 for every hop but the browser | Section 1.2, one assertion over all hops |
| AC-03 | Part 1 | fault before commit leaves nothing |
| AC-04 | Part 1 | audit `actor_id` equals `getCurrentUserContext` user id, differs from the provider subject |
| AC-05 | Part 1 | envelope `market_id` equals the market of `listMarkets` |
| AC-06 | Part 1 | `getPropertyAccess` shows the grant; redelivery changes nothing, one marker |
| AC-07 | Part 1 | worker stopped and restarted |
| AC-08 | Part 1 | replay with the same key |
| AC-09 | Part 1 | 401, 403 and 404 with row counts unchanged |
| AC-10 | Part 1 (CI) | out-of-area check offers the waitlist and no service; join without consent is `HOME_WAITLIST_CONSENT_REQUIRED` with nothing written; grant then join records one entry. The out-of-area property record carries no market |
| AC-11 | Part 1 | `getPropertyTwin` shows the equipment fact as `USER_PROVIDED` |
| AC-12 | Part 1 | log scan of the API sink and the worker output for the credential, the provider subject and the address parts |
| AC-13 | Part 1 | `pnpm test:architecture` |
| AC-14, AC-15 | **Part 2** | Staging |
| AC-16 | Part 1 measures; **Part 2** records the bound | |
| AC-17 | Part 1 (CI fixture coverage opened and closed); **Part 2** (Staging) | |

Also in part 1: the stale `expected_version` on `updatePropertyAddress` answers `VERSION_CONFLICT` and overwrites nothing (Concurrency); every write of the property request is single-domain (`assertSingleDomainWrites` on the recorded transaction, domain `home`; the consumer's transaction is `identity` only, asserted from the rows and the consumer being the sole writer of the grant).

Files expected to change: `apps/api/src/vertical-slice.integration.test.ts`, `apps/api/src/test-support/worker-process.ts` (+ a unit test for its line parser), `docs/implementation/FIX-VS-001-plan.md`, `docs/requirements/wave-1/FIX-VS-001.md` (status line only), `tests/README.md` (part 1 note), `apps/api/README.md` (one paragraph). No migration, contract, event, ADR, production code or dependency change.

### 1.8 Validation against the Constitution and ADRs

Domain ownership (section 5): the suite writes no domain table; fixtures go through public commands and routes except the first-administrator role assignment (precedent). Outbox and idempotent consumers (6, 10): proved by AC-03, AC-06, AC-07. Authorization server-side (ADR-0011/0012): the real `Authorizer`, no role names in the test (the admin is found by the permission it holds). Audit by internal identifier (21): AC-04. Correlation (22): AC-02. Vendor SDKs behind adapters: the suite imports none (the worker is a process). The test provider appears only in test code.

### 1.9 Critique pass (fresh-context review of the plan, recorded)

1. *Is an in-process API plus a child-process worker a valid "end to end"?* Yes for the server side: the API is the real pipeline, routes, authoriser and database; the worker is the real built entry point. What it does not cover is the production bootstrap's provider (`UNSELECTED_PROVIDER` until the Stytch adapter), which is part 2's.
2. *The queued job cannot be inspected.* Accepted and stated in 1.2; the log line and the router's outbox match are derived from the job. Mitigation: AC-07's restart test additionally asserts the worker line's `event_id` and `correlation_id` equal the outbox row's.
3. *Trigger-based fault injection could leak into other suites.* The suite owns the database for its run (`assertDedicated`, `tearDown`); the trigger is dropped in `afterEach` and a `finally`; the sequence name carries a run suffix.
4. *Flaky timing.* All waits are polling with a deadline, no fixed sleeps except the poll tick; worker settings use short back-off.
5. *Build dependency.* The suite needs `apps/worker/dist`; CI runs `pnpm build` first. Locally it fails closed with the instruction. No new package edge is added.
6. *Log scan false negatives.* The scan searches for the bearer token, the provider subject and each address part in every captured API record and every worker line, and asserts the scan itself finds a planted marker in a control line.

## Decisions (numbered; adopted inside the delegated boundary)

| ID | Decision | Adopted (recommended) | Alternatives | What it permits |
| --- | --- | --- | --- | --- |
| D1 | Where the suite lives | `apps/api` integration suite using `startIdentityApi` | A new `tests/*` package (would need a duplicate composition); `apps/worker` (cannot import API support) | No new package or CI job |
| D2 | How the worker runs | Child process of the built `dist/main.js` | In-process `startWorker` (not importable); hand-composed router (not the real worker) | A real stop/start; stdout log scan |
| D3 | Consumer fault | Sequence-backed trigger in the test database | A bootstrap test hook (production change); a lock held by the test | No production change |
| D4 | Per-event worker log line | Already present; add nothing | Add a line | No change to `consumers.ts` |
| D5 | Client retry bound | Measure in part 1; record the bound in part 2 | Invent a bound now | No unmeasured figure in docs |
| D6 | First administrator | Fixture role assignment, precedent FIX-ID-005/RISK-005 | A seed migration (production change) | No production admin created |
| D7 | Part 1 documentation | Plan, requirement status line, `tests/README.md`, `apps/api/README.md`; no `DONE` | Mark part 1 DONE | Honest status |

**Open owner decisions (none block part 1):** OD-VS-001-01 (Staging test identities and where their credentials are held), OD-VS-001-02 (approval for synthetic records and permanent audit/outbox rows on Staging, and the read-only access path), OD-VS-001-03 (approval for a `platform_admin` to set synthetic non-pilot coverage and open then close the placeholder region on Staging). They block AC-14 and the Staging half of AC-17 (part 2) only. Not invented here.
