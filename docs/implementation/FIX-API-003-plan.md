# FIX-API-003 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-API-003.md` (idempotency middleware and store; Wave 0, sequence 26 of 41, P0; owner `api`; dependencies FIX-API-001 and FIX-DATA-003, both DONE).
**Branch and PR:** `req/FIX-API-003-idempotency`, from `main` `d447c26` (after the FIX-API-002 reconciliation, pull request #86).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3, pull request #74). The recommended option of every decision in section 1.2 that lies inside the delegated boundary is adopted by the engineering lead and implementation follows at once on this branch; the retention window (D6) is a reserved matter, decided by the owner on 2026-10-31: unlimited for now. The owner may object or redirect on this pull request at any time.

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

## 2. Phase 2 implementation record

Appended after the implementation is verified.
