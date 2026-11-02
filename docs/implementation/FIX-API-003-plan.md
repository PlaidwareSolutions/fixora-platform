# FIX-API-003 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-API-003.md` (idempotency middleware and store; Wave 0, sequence 26 of 41, P0; owner `api`; dependencies FIX-API-001 and FIX-DATA-003, both DONE).
**Branch and PR:** `req/FIX-API-003-idempotency`, from `main` `d447c26` (after the FIX-API-002 reconciliation, pull request #86).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3, pull request #74). The recommended option of every decision in section 1.2 that lies inside the delegated boundary is adopted by the engineering lead and implementation follows at once on this branch; the retention window (D6) is a reserved matter, decided by the owner on 2026-10-31: unlimited for now. The owner may object or redirect on this pull request at any time.

**Superseded in part (note dated 2026-11-02, FIX-DATA-007):** D6's "unlimited for now" is superseded by founder decision FD-14 statement 8 (decided 2026-11-01): stored HTTP idempotency keys are kept 30 days. Since FIX-DATA-007 (`docs/implementation/FIX-DATA-007-plan.md`, decisions D3 and D5) the claim stamps `expires_at` 30 days after `created_at`, a record past its window is treated as absent (the request runs as a first request), and the retention expiry job of `fixora-worker` deletes expired `http:` records, older records with a null `expires_at` included. The FIX-API-003 AC-01 integration test was deliberately changed to expect `expires_at` 30 days after `created_at` instead of null. The rest of this record stands as written; its D6 text is kept as the decision of its date.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Externally retried mutations must be idempotent (Constitution section 10; API & Contract Specification section 8): the same key with the same request returns the prior committed result, the same key with a materially different request is a conflict, and duplicate delivery never creates a duplicate effect. The store exists: `platform.idempotency_records` (migration `0004`, FIX-EVT-004) has the Initial Deployment Specification section 40 columns, keyed by `(operation, idempotency_key)`, and its record says FIX-API-003 adds the externally retried HTTP operations to the same table and package. The API pipeline exists (FIX-API-001) and its contract is governed (FIX-API-002). What is missing is the HTTP protocol: the `Idempotency-Key` header (section 4), its grammar, the request fingerprint, the claim, replay and conflict rules, how a route opts in, and the guarantee that the record and the route's effects commit together. No business route needs it yet; the mandatory uses (job-offer acceptance, scope approval, payments, payouts, campaign sends, integration mutations) arrive with their domains and opt in.

Sources read: Constitution sections 10, 16, 23 and 33; API & Contract Specification sections 4, 6, 7, 8, 15 and 24; Initial Deployment Specification sections 12 and 40; Data Architecture section 13; the FIX-EVT-004 record (the table, `consumeOnce`, decision D4 on external side effects), the FIX-DATA-003 record (one transaction per unit of work), the FIX-API-001 and FIX-API-002 records; `platform/idempotency`, `platform/database`, `apps/api/src/http`, `platform/api-contract`; the FIX-API-003 Claude prompt.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Placement | The store protocol lives in `@fixora/platform-idempotency` beside `consumeOnce` (`src/http.ts`): the key grammar, the request fingerprint, `runIdempotent(tx, input, handle)` over the caller's transaction, and the error definitions. It knows no HTTP framework. The HTTP wiring (reading the header, the route option, opening the transaction, the replay header, the log field) lives in `apps/api/src/http`. No new table and no migration: the columns of `0004` suffice. Adopted |
| D2 | How a route opts in | `defineRoute({ ..., idempotency: 'required' })`, allowed only on an `authenticated` route with POST, PUT, PATCH or DELETE (a refusal at composition time otherwise). Such a route's handler runs inside one transaction the pipeline opens and receives it as `request.transaction`; every effect of the handler goes through it, so the idempotency record and the effects commit or roll back together (FIX-DATA-003). An effect outside the database (a provider call) is not covered by this guarantee; the claim-then-complete protocol with a lease that it needs remains the decision FIX-EVT-004 D4 recorded. Adopted |
| D3 | Key | Header `Idempotency-Key` (section 4): 8 to 128 characters of letters, digits, `.`, `_`, `:` and `-`, starting with a letter or digit (a uuid fits); missing on an idempotent route is `IDEMPOTENCY_KEY_REQUIRED`, ill-formed is `IDEMPOTENCY_KEY_INVALID` (both VALIDATION, 400). A key sent to a route that is not idempotent is ignored. Adopted |
| D4 | Scope and fingerprint | Operation `http:<operationId>`; the stored key is `<actor scope>:<client key>`, the actor scope being the first 32 hexadecimal characters of SHA-256 over the verified identity (provider and subject), so two callers' keys never meet; `actor_id` stores `provider:subject`. The request fingerprint (`request_hash`) is SHA-256 over canonical JSON (keys sorted) of the method, the operation id, the path parameters, the sorted query pairs and the parsed body; headers and identifiers are not part of it. Adopted |
| D5 | Protocol, in the route's transaction | 1. `pg_try_advisory_xact_lock` on the scoped key: not acquired means the same key is being executed right now, `IDEMPOTENCY_REQUEST_IN_PROGRESS` (CONFLICT, 409, retryable), answered at once, never by waiting. 2. Read the record: same fingerprint, replay the stored outcome (status and data) with the current request's identifiers and the header `Idempotency-Replayed: true`, without running the handler; another fingerprint, `IDEMPOTENCY_KEY_REUSED` (CONFLICT, 409, not retryable). 3. No record: insert it `in_progress`, run the handler, store its success outcome as `completed` with the snapshot in `response_snapshot_or_hash`, commit. A handler that throws rolls everything back, the record included, so a retry executes again: only committed successes are replayed (section 8, "prior committed result"). A request that outlives its deadline keeps running in its transaction; a retry meanwhile is `IN_PROGRESS`, and after the commit it replays (Constitution section 23: ambiguous stays ambiguous until resolved). Adopted |
| D6 | Retention | `expires_at` stays null and no clean-up exists: a key is honoured without limit. How long a key is honoured is a retention duration, which Constitution section 33 reserves; **the owner decided on 2026-10-31 to keep it unlimited for now** (answer to the engineering lead's question, recorded in the session and on pull request #87). The partial index of `0004` is ready for a clean-up job if a window is decided later. Decided |
| D7 | Errors | Four definitions owned by FIX-API-003 in `@fixora/platform-idempotency`: `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID` (VALIDATION, 400), `IDEMPOTENCY_KEY_REUSED` (CONFLICT, 409), `IDEMPOTENCY_REQUEST_IN_PROGRESS` (CONFLICT, 409, retryable). Messages fixed, no values. Adopted |
| D8 | Contract and logging | An idempotent operation declares the required header parameter `Idempotency-Key` in `contracts/api/openapi.yaml`; the pipeline's operation summary gains `idempotent`, and the API's contract test requires it to equal the route's option. The request log line gains `idempotency: applied | replayed` on an idempotent route; never the key or the fingerprint. Adopted |
| D9 | Tests | Unit, over fakes: the key grammar, the fingerprint's canonical form (key order, query order, body), the protocol (first execution stores, same fingerprint replays without running the handler, another fingerprint conflicts, the lock not acquired is in progress, a handler error stores nothing), the route option's refusals, the pipeline's header handling and replay header, the contract rule. Integration against the real database: replay after commit with one effect, conflict on reuse, two concurrent requests with the same key producing one effect and one in-progress answer, a failed handler leaving no record, and the API end to end on a test route. Adopted |

Boundary check: D6 is a reserved retention matter, decided by the owner (unlimited for now); every other decision stays inside the delegated boundary: no vendor, no founder, legal or commercial threshold, no section 31 trigger, no change to sequence, ownership, deployables, infrastructure or spend, no security control relaxed (idempotency only on authenticated routes; keys scoped by verified identity; nothing of the key or the request logged).

### 1.3 Scope

Created: `platform/idempotency/src/{http,http-errors}.ts` with tests, `platform/idempotency/src/http.integration.test.ts`; `apps/api/src/http/idempotency.ts` with tests, `apps/api/src/idempotency.integration.test.ts`. Modified: `platform/idempotency/src/index.ts`, `package.json`, `README.md`; `apps/api/src/http/{router,pipeline,request-log,server}.ts`, `apps/api/src/bootstrap.ts` (the database handed to the pipeline), `apps/api/README.md`; `platform/api-contract/src/rules.ts` (the `idempotent` summary and the header rule) with tests and regenerated artefacts; `apps/api/src/api.contract.test.ts`; `contracts/api/README.md`; the requirement record, the progress report (own rows), this record. Untouched: every domain, the worker deployables, the table.

### 1.4 Design

```text
POST /api/v1/... (authenticated route, idempotency: 'required')
  -> Idempotency-Key header: missing 400 KEY_REQUIRED, ill-formed 400 KEY_INVALID
  -> database.transaction(tx =>
       try advisory lock(scoped key)  -- no: 409 IN_PROGRESS (retryable)
       record? same fingerprint -> replay stored { status, data } + Idempotency-Replayed: true
               other fingerprint -> 409 KEY_REUSED
       none   -> insert in_progress; handler({ ..., transaction: tx }); update completed + snapshot)
  -> handler throws: rollback, nothing stored, a retry executes again
```

### 1.5 Tests

As D9; the contract rule joins the FIX-API-002 suite.

### 1.6 Size and risks

Target under about 1,500 lines. Risks: a handler that performs an effect outside the transaction breaks the guarantee (documented on the route option and in the handler contract); a large success body is stored in full (a size bound is a follow-up once a route needs one); advisory-lock hash collisions only produce a spurious, retryable in-progress answer, never a wrong replay, because the record itself is keyed exactly.

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-API-003-idempotency` from `main` `d447c26` (main `fd51faa`, the owner-decisions record of pull request #90, merged in), in the same pull request (#87) as the plan, in three implementation commits: the protocol and wiring, the code-review fixes, the adversarial-review fixes. The section 1.2 decisions were adopted under the delegated-decision rule; D6 was decided by the owner on 2026-10-31 (retention unlimited for now). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 (dedicated database `fixora_test`) and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/idempotency/src/http.ts` | D1, D3 to D5: `IDEMPOTENCY_KEY_HEADER`, `IDEMPOTENCY_KEY_PATTERN`, `isIdempotencyKey`, `requireIdempotencyKey`, `canonicalJson`, `requestFingerprint`, `actorScope`, `httpOperation`, and `runIdempotent` over the caller's transaction: a committed completed record answered without any lock (replay or `KEY_REUSED`); otherwise a tried, never-waited transaction-scoped advisory lock (`IN_PROGRESS`), a second read under the lock, a stale non-completed record released, the claim, the handler, the completed snapshot; the claim released when the handler throws or returns a non-success result |
| `platform/idempotency/src/http-errors.ts` | D7: `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID` (VALIDATION 400), `IDEMPOTENCY_KEY_REUSED` (CONFLICT 409), `IDEMPOTENCY_REQUEST_IN_PROGRESS` (CONFLICT 409, retryable) |
| `platform/idempotency/src/http.test.ts`, `http.integration.test.ts` | the protocol's unit tests over an in-memory store whose insert refuses a duplicate as PostgreSQL does, and its real-database proof (section 2.4) |
| `apps/api/src/http/idempotency.test.ts`, `apps/api/src/idempotency.integration.test.ts` | idempotent routes end to end over `node:http`: with an in-memory store, and against the real database |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/idempotency/src/{sql,index}.ts`, `index.test.ts`, `package.json`, `README.md` | the four `http:` statements (try-lock, read, claim, complete, release), the HTTP exports, `@fixora/platform-errors` as a runtime dependency, the "HTTP idempotency" section with the data a record keeps |
| `apps/api/src/http/router.ts` | D2: `RouteIdempotency`, the `idempotency` option (`required` only on an authenticated POST, PUT, PATCH or DELETE route, refused at composition otherwise), `ApiRequest.transaction` |
| `apps/api/src/http/pipeline.ts` | D2, D5, D8: `deps.database` (required when the router has an idempotent route), the key read after authentication, the route's handler run inside `database.transaction` through `runIdempotent`, the replay written with `Idempotency-Replayed: true`, the stored result written back exactly, a fail-closed guard, the log field |
| `apps/api/src/http/respond.ts`, `request-log.ts`, `src/bootstrap.ts`, `package.json`, `README.md` | extra headers on a success; `idempotency: applied | replayed` on the log line, never the key or the fingerprint; the database handed to the pipeline; the platform package as a dependency; pipeline step 6 and the timeout guidance (retry with the same key) |
| `platform/api-contract/src/rules.ts`, `rules.test.ts` and the other contract tests, `contracts/generated/api/operations.json`, `contracts/api/README.md` | D8: the `idempotent` summary from a required `Idempotency-Key` header; an optional one, one at path-item level, or one on a GET or anonymous operation refused; the regenerated artefact |
| `apps/api/src/api.contract.test.ts` | the router's `idempotency` option compared with the contract's `idempotent` flag; the header name asserted |
| `docs/requirements/wave-0/FIX-API-003.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

Not created, against section 1.3: a separate `apps/api/src/http/idempotency.ts` (the wiring is a dozen lines in `pipeline.ts`) and a change to `server.ts` (the database travels in the pipeline's dependencies). No migration: the `0004` table serves unchanged.

### 2.3 Size

About 1,600 lines in the three packages, roughly half of them tests, against the plan's target of about 1,500.

### 2.4 Tests

- `@fixora/platform-idempotency` unit: 27 (the 13 FIX-EVT-004 tests and 14 new): the key grammar, the requirement and invalid-key errors without echo, the four definitions; the fingerprint's canonical form and its sensitivity to every material change; identity scoping; first execution stored and replayed without running the handler; `KEY_REUSED`; another caller independent; `IN_PROGRESS` without any other statement; a handler error and a non-success result releasing the claim; a stale record released and executed, a stale record with another fingerprint still `KEY_REUSED`; a completed key replayed while another transaction holds its lock; programming errors before any statement; the public surface.
- `@fixora/platform-idempotency` integration against PostgreSQL: 13 (8 FIX-EVT-004 and 5 new): replay with one effect and one completed record (`expires_at` null); reuse refused with no effect and another caller independent; a concurrent same-key request answered `IN_PROGRESS` in under a second while the first holds the lock, synchronised on the first handler's start, then one effect and a replay; a failed handler rolling back its effect and record so a retry executes; a seeded stale `in_progress` record released and executed, then four parallel replays all replaying with one effect.
- `@fixora/api` unit: 62 (8 new): the route option's refusals; missing and invalid keys refused before the handler; replay with `Idempotency-Replayed`, a new request id, one effect and the log field without the key; reuse refused and another caller independent; a failed handler retried; a concurrent request in progress at once; a 204 replayed empty; a router with an idempotent route needing a database; the contract test's idempotent flag and header name.
- `@fixora/api` integration against PostgreSQL: 4 (2 new): a retried request replaying the committed result with the same row id, a reused key refused, one row; five parallel retries producing one row, the others replayed or in progress.
- `@fixora/platform-api-contract`: 40 (1 new): the idempotent flag, an optional, misplaced or read-only declaration refused.

### 2.5 Review

- `/code-review` (medium): nine findings. Applied: a handler error left an `in_progress` claim a swallowing caller could commit (released, as `consumeOnce` does); a stored result did not round-trip exactly (stored and written back unchanged); an idempotent route reached without its prerequisites ran unprotected (fails closed); a `failed` or committed `in_progress` record answered in-progress forever (released as stale: holding the lock means nothing executes it); the contract rule accepted the header at path-item level and on GET or anonymous operations (refused); the header name lived in two places (asserted equal); the fingerprint's sort was duplicated (one comparator). Recorded: stored success bodies are kept indefinitely under unlimited retention (the README states that an idempotent route returns identifiers rather than personal data or the window is decided first; raised with the owner); a timed-out request may still commit (the README tells clients to retry with the same key).
- Adversarial review workflow (ultracode: four lenses, protocol and concurrency, security and privacy, governance and documentation, tests; 12 findings, one or two refuters each): 5 confirmed and 7 refuted. Applied, confirmed: the unit fake's insert overwrote instead of refusing a duplicate, so the stale-record release was untested (the fake refuses; unit and integration cases added); a 204 replay was untested (added); the concurrency test synchronised on a fixed sleep (on the first handler's start); the API integration count depended on test order (filtered by request); the scope list named files that were not created (section 2.2). Applied, refuted as deliberate but improved: a completed key answered `IN_PROGRESS` while a concurrent replay held its lock; a committed completed record never changes, so it is now answered before any lock, which matches section 8 more closely, and only an unfinished key takes the lock (D5 amended). Recorded, refuted: the fingerprint is a plain SHA-256 a table reader could test low-entropy guesses against (no route sends such data yet; the README rule now covers request bodies too); the Phase 2 record was missing (this section).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm exec tsc`, `eslint .`, `vitest run` in `platform/idempotency`, `apps/api`, `platform/api-contract` | passed; 27, 62 and 40 tests |
| integration suites of `platform/idempotency` and `apps/api` against `fixora_test` | passed; 13 and 4 tests |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers; `pnpm progress-site:build` | all passed on the final tree |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #87 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger; no migration.
- Decided by the owner: D6, retention unlimited for now (`expires_at` null, no clean-up job).
- Decisions amended during review, within the delegated boundary: D5 (a completed record is answered before any lock; a stale record is released; the claim is released on a handler error or a non-success result).
- Raised with the owner: under unlimited retention a completed record keeps the full success body and the identity; until a window is decided, an idempotent route returns identifiers rather than personal data and takes no personal data it does not need in its body.
- Follow-ups: a claim-then-complete protocol with a lease for effects outside the database (FIX-EVT-004 D4); a size bound on stored bodies when a route needs one; the first business routes opt in with their domains (job-offer acceptance, scope approval, payments, payouts, campaign sends, integration mutations).
