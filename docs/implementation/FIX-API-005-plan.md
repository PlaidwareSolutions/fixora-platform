# FIX-API-005 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-API-005.md` (inbound webhook verification and deduplication framework; Wave 0, sequence 28 of 41, P0; owner `api`; dependencies FIX-API-001, FIX-PLAT-008 and FIX-DATA-003, all DONE).
**Branch and PR:** `req/FIX-API-005-webhooks`, from `main` `2e65a55` (after the FIX-API-004 reconciliation, pull request #93).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time. One question is raised with the owner in section 1.6; it does not block the work.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

A provider (payments, identity, messaging, a partner) calls Fixora back when something happens on its side. The call must be proven to come from that provider, a repeated delivery must never repeat its effect, and the work must be handed off quickly (Constitution sections 10.3, 10.7, 14.5 and 15.4: "Provider webhooks MUST be verified and deduplicated"; "Webhook payloads MUST be normalized before affecting domain workflows"). The API & Contract Specification section 22 fixes the flow, "receive -> verify signature -> dedupe provider event ID -> persist provider event -> return promptly -> async processing", and the namespaces `/webhooks/payments/{provider}`, `/webhooks/identity/{provider}`, `/webhooks/messaging/{provider}` and `/webhooks/integrations/{partner}`; the Initial Deployment Specification section 26 says the same ("Webhook handlers must validate signatures, deduplicate provider event IDs, and hand off nontrivial work asynchronously").

What exists: the router reserves `/webhooks` for this requirement and the contract linter accepts it (FIX-API-001, FIX-API-002); `platform.idempotency_records` with `consumeOnce` and `runIdempotent` (FIX-EVT-004, FIX-API-003); the provider port convention and `PROVIDER_*` failures (FIX-PLAT-008); the transaction foundation (FIX-DATA-003); the transactional outbox and its dispatcher (FIX-EVT-002, FIX-EVT-003). What is missing: a raw-bytes body (a signature covers the exact bytes), a route that is authenticated by a signature instead of a bearer credential, a verification port, a deduplication keyed by the provider's own event id (not a UUID, so `consumeOnce` does not fit), and the hand-off.

What is not decided anywhere and is not invented here: any provider or vendor, and so any signature scheme, header name or timestamp tolerance (Constitution section 33; FD-11 open); retention of webhook records; a canonical "provider event received" event (none is registered, and its owner would be a domain); the claim-then-complete lease protocol for effects outside the database (FIX-EVT-004 D4); the system actor of an unauthenticated call (A-14).

Sources read: Constitution sections 9, 10, 14, 15, 23, 31 and 33; Day-4 section 10; the Initial Deployment Specification sections on the schemas, queues, jobs, route namespaces (26) and the payment provider; the API & Contract Specification sections 2, 5, 6, 8, 22, 24 and 25; the Data Architecture sections on identifiers, transactions, classification, Redis and recovery; the Ecosystem, Commerce and Engagement domain specifications; the canonical event catalog and registry; the Master Requirements Catalog; the FIX-PLAT-008, FIX-EVT-002 to FIX-EVT-004, FIX-DATA-003 and FIX-API-001 to FIX-API-004 records; `apps/api`, `platform/idempotency`, `platform/adapters`, `platform/outbox`, `platform/api-contract`, `tests/architecture`; proposed ADR pull request #62.

Two conflicts between sources, resolved by the authority order of `CLAUDE.md`:

- The requirement's boilerplate says an HTTP contract stays under `/api/v1`; the Initial Deployment Specification section 26 (authority 5) and the API & Contract Specification section 22 (authority 8) put provider webhooks under `/webhooks`, as the router and linter already do. `/webhooks` is followed.
- The Initial Deployment Specification places a `provider_events` table in `commerce` and the Ecosystem specification gives `RecordInboundWebhook` to `ecosystem`, while the requirement says a platform record belongs to the platform capability. The framework therefore keeps only a technical receipt marker in the approved platform table and leaves every business record of a provider event to its owning domain, written by that domain's handler.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Placement | A new package `platform/webhooks` (`@fixora/platform-webhooks`, Node preset): the verification port, the normalised event, the error definitions, the namespaces, a constant-time comparison helper, and a `./testing` verifier for tests. The deduplication statement joins the others on `platform.idempotency_records` in `@fixora/platform-idempotency` (`receiveOnce`, prefix `webhook:`), which keeps every statement on that table in one package. The HTTP part lives in `apps/api/src/http`. No migration, no new table, no event, no queue, no deployable, no vendor. Adopted |
| D2 | Paths | `/webhooks/<namespace>/<provider>`, namespace one of `payments`, `identity`, `messaging`, `integrations` (section 22), provider a literal label in the FIX-PLAT-008 grammar. Each provider is composed as its own route with its own verifier, so there is no `{provider}` parameter to dispatch on. Adopted |
| D3 | Route declaration | A route declares `auth: 'signature'`, `body: 'raw'` and `webhook: { namespace, provider, verifier }`. `defineRoute` refuses a signature route that is not a POST under `/webhooks` or lacks any of the three, and refuses any other route under `/webhooks`, so a webhook route without verification cannot be composed (deny by default). The pipeline does not run bearer authentication on a signature route: an `Authorization` header a provider sends is not a Fixora credential, and the principal is anonymous, so `authorize` refuses every action. Adopted |
| D4 | Raw body | `body: 'raw'` reads the exact bytes, of any media type, under the existing `API_BODY_LIMIT_BYTES` limit and the request deadline (no new threshold), and gives them to the verifier. The handler receives the verified, normalised event, never the raw bytes. Adopted |
| D5 | Verification port | `WebhookVerifier.verify({ rawBody, header }, context)` returns `{ eventId, eventType, payload }`: the provider's own event id, its event type and the normalised payload (Constitution section 14.5). The concrete verifier for a provider is an adapter (FIX-PLAT-008 convention) that owns its scheme, headers, secret and timestamp tolerance, composed by the bootstrap once a provider is selected. Two failures, owned by FIX-API-005: `WEBHOOK_SIGNATURE_INVALID` (AUTH, 401: missing, malformed, wrong or expired signature; the response never says which) and `WEBHOOK_PAYLOAD_INVALID` (VALIDATION, 400: verified bytes that do not yield an event id and type). `signaturesEqual` compares in constant time. Adopted |
| D6 | Deduplication | `receiveOnce(tx, { source, eventId, fingerprint }, handle)`: operation `webhook:<namespace>.<provider>`, key the provider's event id (1 to 255 visible ASCII characters), `request_hash` the SHA-256 of the raw body. One `INSERT ... ON CONFLICT DO NOTHING` in the caller's transaction, then the handler in the same transaction: the marker and the handler's effects commit or roll back together, so a failed handler leaves nothing and the provider's retry runs. A concurrent delivery of the same id waits on the uncommitted marker and then reads as a duplicate. The provider's id decides; a duplicate whose body differs is still a duplicate (a provider re-signs a resend) and is logged as such. Records keep the id and the hash only, never the payload; `expires_at` stays null (section 1.6). Adopted |
| D7 | Hand-off and asynchronous processing | The pipeline verifies first, outside any transaction, then opens one transaction for `receiveOnce` and the route's handler, which receives `request.webhook` and `request.transaction`. The owning domain's handler persists its own record (for example `RecordProviderEvent`) and appends its own registered events through the transactional outbox in that transaction; the existing dispatcher delivers them to the worker asynchronously. The framework writes no domain table, registers no event and enqueues no job directly (a job enqueued after commit could be lost while the marker says received). The consumer runner remains the follow-up of FIX-EVT-003, built with the first registered consumer. Adopted |
| D8 | Responses and logging | A new event: the handler's response (202 recommended). A duplicate: `202 { data: { event_id, duplicate: true } }` without running the handler, so the provider stops retrying. A rejected delivery: the standard error envelope, 401 or 400. A failure: 500 or 503, so the provider retries. The request log gains `webhook: accepted | duplicate | duplicate-differs` and the source, never the signature, a header value or the body. Adopted |
| D9 | Contract | The linter requires an operation under `/webhooks` to be a POST with `security: []` (the signature is checked by the server, not by an OpenAPI scheme), to declare the 401 response and not to be idempotent; its request body is provider-defined and is not described by a Fixora schema. The API's contract test requires a route's `auth: 'signature'` to equal "under `/webhooks`" on both sides. No webhook operation is published yet, because no provider is selected. Adopted |
| D10 | Composition | No webhook route is mounted in the production composition until a provider adapter exists. The router requires the pipeline's database when it has a webhook route, as it does for an idempotent one. Adopted |
| D11 | Proposed ADR pull request #62 | Stays parked; it is not a prerequisite. This framework imports no SDK (only `node:crypto`), webhook controllers in `apps/api/src` are already covered by `ARCH_APP_EXTERNAL_IMPORT`, and its acceptance remains the owner's decision. The pull request gets the `needs-owner` label so the decision stays visible. Adopted |
| D12 | Tests | Unit: the route refusals, the raw body, a missing, malformed and wrong signature refused before any statement (an expired one is the adapter's check, tested with the adapter), an invalid payload, a duplicate answered without the handler, a failed handler retried, the log fields, `signaturesEqual`, `receiveOnce` over a fake transaction, the contract rule. Integration against PostgreSQL: a verified delivery applied once; the same delivery repeated, and five in parallel, producing one effect; an invalid signature producing none; a failed handler leaving no marker so its retry applies. Adopted |

Boundary check: no vendor, no founder, legal or commercial threshold, no section 31 trigger (no new deployable, database, queue technology, domain ownership or cross-domain write; the new package is a platform capability as FIX-PLAT-008's was), no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/webhooks` (package files, `src/{index,verifier,errors,crypto}.ts`, `src/testing.ts`, tests, README); `platform/idempotency/src/webhook.ts` with tests and integration tests; `apps/api/src/http/webhook.test.ts`, `apps/api/src/webhook.integration.test.ts`. Modified: `platform/idempotency/src/{index,sql}.ts`, `README.md`; `apps/api/src/http/{router,pipeline,body,request-log}.ts`, `package.json`, `README.md`; `platform/api-contract/src/rules.ts` with tests, `contracts/api/README.md`; `apps/api/src/api.contract.test.ts`; the workspace package lists (`scripts/validate-workspace.packages.test.mjs`, `platform/README.md`); the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
POST /webhooks/payments/<provider>          (route auth 'signature', body 'raw', webhook { namespace, provider, verifier })
  -> pipeline: no bearer authentication; raw bytes under API_BODY_LIMIT_BYTES
  -> verifier.verify({ rawBody, header })   -> 401 WEBHOOK_SIGNATURE_INVALID | 400 WEBHOOK_PAYLOAD_INVALID
  -> database.transaction(tx =>
       receiveOnce(tx, { source: 'payments.<provider>', eventId, fingerprint: sha256(rawBody) },
         () => handler({ webhook: event, transaction: tx })   // domain record + domain outbox events
       ))
         applied   -> handler's response (202)
         duplicate -> 202 { event_id, duplicate: true }, handler not run
  -> outbox dispatcher -> worker (asynchronous processing)
```

### 1.5 Size and risks

Target about 1,500 lines, roughly half tests. Risks: a verifier that compares signatures in variable time or accepts an absent signature would defeat the framework; the port documents the rule, `signaturesEqual` is the helper, and the tests prove a missing and a wrong signature are refused, but each adapter's own review remains required. A handler that does slow work inside the transaction delays the acknowledgement; the request deadline bounds it and the README says the handler only records and appends events.

### 1.6 Raised with the owner

- **Retention of webhook receipt markers.** The 2026-10-31 decision ("unlimited for now") covers HTTP idempotency keys. Webhook markers follow the same column and keep only the provider's event id and a body hash, no payload or personal data, so this plan leaves `expires_at` null as FIX-EVT-004 does for consumer markers. A provider that reuses event ids after a long time would be the reason to set a window. Not blocking.

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-API-005-webhooks` from `main` `2e65a55`, in the same pull request (#95) as the plan, in two implementation commits: the framework, then the review fixes with this record. The section 1.2 decisions were adopted under the delegated-decision rule; D6 and D8 were amended in review (section 2.7). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 (dedicated database `fixora_test`) and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/webhooks/` (`package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `README.md`) | D1: the new package `@fixora/platform-webhooks`, Node preset, runtime dependencies `@fixora/platform-adapters`, `@fixora/platform-errors` and `@fixora/shared-types` only |
| `platform/webhooks/src/{index,verifier,errors,crypto}.ts` | D2, D5: `WebhookVerifier`, `VerifiedWebhook`, `readVerifiedWebhook` (id, type and plain-JSON payload), `WEBHOOK_NAMESPACES`, `webhookPath`, `webhookSource`; `WEBHOOK_SIGNATURE_INVALID`, `WEBHOOK_PAYLOAD_INVALID`, `WEBHOOK_DELIVERY_IN_PROGRESS`; `signaturesEqual`, `hmacSha256`, `bodyFingerprint` |
| `platform/webhooks/src/testing.ts`, `webhooks.test.ts` | the test-only HMAC verifier (`./testing`, lint-restricted to test files) and the package's unit tests |
| `platform/idempotency/src/webhook.ts`, `webhook.test.ts`, `webhook.integration.test.ts` | D6: `receiveOnce`, `webhookOperation`, `isWebhookSource`, with unit tests over an in-memory store and the real-database proof |
| `apps/api/src/http/webhook.test.ts`, `apps/api/src/webhook.integration.test.ts` | webhook routes end to end over `node:http`, with an in-memory store and against the real database with the outbox |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/idempotency/src/{sql,index}.ts`, `index.test.ts`, `package.json`, `README.md` | the `webhook:` prefix and the four receipt statements (read, try-lock, claim, release); the exports; `@fixora/platform-webhooks` as a dependency (its grammar is reused, not copied); the "Webhook receipts" section |
| `apps/api/src/http/router.ts`, `router.test.ts` | D3, D4: `auth: 'signature'`, `body: 'raw'`, the `webhook` option and its rules in `defineRoute`, the same rules again in `createRouter`'s guard, `ApiRequest.webhook`; the one router test whose anonymous `/webhooks` route is now refused |
| `apps/api/src/http/{pipeline,body,request-log}.ts`, `package.json`, `README.md` | D3 to D8: no bearer authentication on a webhook route, `readRawBody` (sharing the declared-length check with the JSON reader), fingerprint, verification, `receiveOnce` with the handler in one transaction, the uniform acknowledgement, the `webhook` log field; the database requirement for a webhook route; pipeline step 8 |
| `platform/api-contract/src/rules.ts`, `rules.test.ts`, `contracts/api/README.md` | D9: `checkWebhookOperation` (POST, `security: []`, 401, no request body, not idempotent) and its row |
| `apps/api/src/api.contract.test.ts` | a route is a signature route exactly when it lives under `/webhooks` |
| `scripts/validate-workspace.packages.test.mjs`, `platform/README.md`, `pnpm-lock.yaml` | the new package in the workspace list, the platform table and the conventions; workspace links only, no new external package |
| `docs/requirements/wave-0/FIX-API-005.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

No migration (the `0004` table serves unchanged), no configuration key, no event, no queue, no deployable, no mounted route.

### 2.3 Size

About 2,100 lines across 39 files, roughly 55 per cent of them tests, against the plan's target of about 1,500; the review fixes added the no-wait protocol, the router guard and their tests.

### 2.4 Tests

- `@fixora/platform-webhooks` unit: 10: the public surface; the three definitions; paths and sources and their refusals; `signaturesEqual` across equal, different, shorter and empty values; `hmacSha256` against RFC 4231 test case 2; the SHA-256 fingerprint; `readVerifiedWebhook` accepting a valid event and refusing every unusable id, type and non-JSON payload (a date, a bigint, `NaN`, a map); the test verifier accepting a signed body and refusing a missing, malformed, other-secret or tampered one.
- `@fixora/platform-idempotency` unit: 8 new (35 in the package): sources in the shared grammar; a first delivery recorded with its hash and applied in the caller's transaction; a repeat applying nothing, telling a resend from a changed body; ids per source; a failed handler releasing its receipt so the retry applies; a held delivery answered `WEBHOOK_DELIVERY_IN_PROGRESS` with only the read and the try-lock sent; a committed receipt answered before any lock; programming errors before any statement.
- `@fixora/platform-idempotency` integration against PostgreSQL: 4 new (17 in the package): a delivery applied once, its repeat and a re-signed changed body applying nothing, the marker `completed` with the body hash and `expires_at` null; five parallel deliveries producing one effect, the others duplicates or in progress, none waiting; a delivery of an event another transaction is applying answered in progress in under a second, then a duplicate once it commits; a failed handler rolling back its effect and receipt so the retry applies.
- `@fixora/api` unit: 10 new (75 in the package): the route rules and their refusals; `createRouter` refusing hand-built routes that break them; the database requirement; a verified delivery reaching the handler once, normalised, in the receipt transaction, as anonymous despite a provider `Authorization` header; a missing, wrong, other-secret or tampered signature refused with 401 before any transaction, nothing of it logged; an unusable payload 400 and a form-encoded body reaching the verifier; repeats answered 202 without the handler and logged `duplicate` or `duplicate-differs`; a failing handler answered 500 and retried; an oversized body refused before verification.
- `@fixora/api` integration against PostgreSQL: 2 new (7 in the package): a forged delivery recording nothing; a delivery, its repeats and five parallel copies producing one domain record and one outbox event each, every copy answered 202 or a retryable 409.
- `@fixora/platform-api-contract`: 1 new (43): a webhook operation's shape and every refusal; the existing `/webhooks` path test updated to a valid webhook operation.

### 2.5 Review

- `/code-review` (medium): ten findings, unverified, judged here. Applied: a duplicate answered differently from the first delivery (every accepted delivery now gets `202 { event_id, duplicate }`, D8 amended); a payload that is not plain JSON passing as verified (refused as `WEBHOOK_PAYLOAD_INVALID`); `createRouter`'s guard accepting a webhook route without its source; the source and event-id grammar copied into the idempotency package (now imported from `@fixora/platform-webhooks`); a needless copy of the body; the declared-length check duplicated in the two body readers (shared); a permanent domain rejection retried forever (documented: the handler records the rejection and returns normally; a thrown error means retry). Not applied: a shared claim-lifecycle helper for `consumeOnce` and `receiveOnce` (two short functions with different keys and outcomes); one statement instead of two for a duplicate (a rare path); restructuring the pipeline into per-mode executors (no defect).
- Adversarial review workflow (ultracode: four lenses, security, deduplication and concurrency, the API and contract, tests and governance; six findings, one refuter each): two confirmed and four refuted. Applied, confirmed: a repeated delivery waited on the first delivery's uncommitted receipt and kept its pooled connection past the request deadline, so a stalled handler could exhaust the pool (a committed receipt is now read without any lock and an unfinished one is behind a tried, never-waited advisory lock, answered `WEBHOOK_DELIVERY_IN_PROGRESS`; D6 amended); the plan claimed an expired-signature test that does not exist (the plan now says the tolerance is the adapter's check). Applied, refuted but improved: `createRouter` now repeats `defineRoute`'s webhook rules for a hand-built route; the plan's wording on the principal and the helper file name corrected. Recorded, refuted: a caller that swallows a handler error and commits keeps the handler's partial effects without a receipt (the same contract as `consumeOnce`; the platform transaction has no savepoints by design; the caller must roll back); the log already carries the source through the route.

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/webhooks`, `platform/idempotency`, `apps/api`, `platform/api-contract` | passed; 10, 35, 75 and 43 tests |
| integration suites of `platform/idempotency` and `apps/api` against `fixora_test` | passed; 17 and 7 tests |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers; `pnpm progress-site:build` | all passed on the final tree |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #95 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger. Proposed ADR pull request #62 stays parked, labelled `needs-owner`.
- Decisions amended during review, within the delegated boundary: D6 (a committed receipt is answered before any lock; an unfinished one is behind a tried, never-waited advisory lock, `WEBHOOK_DELIVERY_IN_PROGRESS`, 409, retryable; a third error code); D8 (every accepted delivery is answered `202 { event_id, duplicate }`; the handler's result is not sent).
- Raised with the owner, not blocking: the retention of webhook receipt markers (section 1.6).
- Still open, recorded elsewhere: the system actor of an unauthenticated call (A-14), decided by the first handler that writes an actor; the claim-then-complete lease protocol for effects outside the database (FIX-EVT-004 D4); the consumer runner (FIX-EVT-003).
- Follow-ups: each provider's adapter, signing-secret configuration (for example `PAYMENT_WEBHOOK_SECRET`), timestamp tolerance and mounted route arrive with the requirement that selects the provider; edge rate limiting of `/webhooks` is FIX-SEC-002's; a webhook operation enters the OpenAPI document with its route.
