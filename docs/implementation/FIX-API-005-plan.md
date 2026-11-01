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
| D3 | Route declaration | A route declares `auth: 'signature'`, `body: 'raw'` and `webhook: { namespace, provider, verifier }`. `defineRoute` refuses a signature route that is not a POST under `/webhooks` or lacks any of the three, and refuses any other route under `/webhooks`, so a webhook route without verification cannot be composed (deny by default). The pipeline does not run bearer authentication on a signature route: an `Authorization` header a provider sends is not a Fixora credential, the principal stays absent and the authoriser denies everything. Adopted |
| D4 | Raw body | `body: 'raw'` reads the exact bytes, of any media type, under the existing `API_BODY_LIMIT_BYTES` limit and the request deadline (no new threshold), and gives them to the verifier. The handler receives the verified, normalised event, never the raw bytes. Adopted |
| D5 | Verification port | `WebhookVerifier.verify({ rawBody, header }, context)` returns `{ eventId, eventType, payload }`: the provider's own event id, its event type and the normalised payload (Constitution section 14.5). The concrete verifier for a provider is an adapter (FIX-PLAT-008 convention) that owns its scheme, headers, secret and timestamp tolerance, composed by the bootstrap once a provider is selected. Two failures, owned by FIX-API-005: `WEBHOOK_SIGNATURE_INVALID` (AUTH, 401: missing, malformed, wrong or expired signature; the response never says which) and `WEBHOOK_PAYLOAD_INVALID` (VALIDATION, 400: verified bytes that do not yield an event id and type). `signaturesEqual` compares in constant time. Adopted |
| D6 | Deduplication | `receiveOnce(tx, { source, eventId, fingerprint }, handle)`: operation `webhook:<namespace>.<provider>`, key the provider's event id (1 to 255 visible ASCII characters), `request_hash` the SHA-256 of the raw body. One `INSERT ... ON CONFLICT DO NOTHING` in the caller's transaction, then the handler in the same transaction: the marker and the handler's effects commit or roll back together, so a failed handler leaves nothing and the provider's retry runs. A concurrent delivery of the same id waits on the uncommitted marker and then reads as a duplicate. The provider's id decides; a duplicate whose body differs is still a duplicate (a provider re-signs a resend) and is logged as such. Records keep the id and the hash only, never the payload; `expires_at` stays null (section 1.6). Adopted |
| D7 | Hand-off and asynchronous processing | The pipeline verifies first, outside any transaction, then opens one transaction for `receiveOnce` and the route's handler, which receives `request.webhook` and `request.transaction`. The owning domain's handler persists its own record (for example `RecordProviderEvent`) and appends its own registered events through the transactional outbox in that transaction; the existing dispatcher delivers them to the worker asynchronously. The framework writes no domain table, registers no event and enqueues no job directly (a job enqueued after commit could be lost while the marker says received). The consumer runner remains the follow-up of FIX-EVT-003, built with the first registered consumer. Adopted |
| D8 | Responses and logging | A new event: the handler's response (202 recommended). A duplicate: `202 { data: { event_id, duplicate: true } }` without running the handler, so the provider stops retrying. A rejected delivery: the standard error envelope, 401 or 400. A failure: 500 or 503, so the provider retries. The request log gains `webhook: accepted | duplicate | duplicate-differs` and the source, never the signature, a header value or the body. Adopted |
| D9 | Contract | The linter requires an operation under `/webhooks` to be a POST with `security: []` (the signature is checked by the server, not by an OpenAPI scheme), to declare the 401 response and not to be idempotent; its request body is provider-defined and is not described by a Fixora schema. The API's contract test requires a route's `auth: 'signature'` to equal "under `/webhooks`" on both sides. No webhook operation is published yet, because no provider is selected. Adopted |
| D10 | Composition | No webhook route is mounted in the production composition until a provider adapter exists. The router requires the pipeline's database when it has a webhook route, as it does for an idempotent one. Adopted |
| D11 | Proposed ADR pull request #62 | Stays parked; it is not a prerequisite. This framework imports no SDK (only `node:crypto`), webhook controllers in `apps/api/src` are already covered by `ARCH_APP_EXTERNAL_IMPORT`, and its acceptance remains the owner's decision. The pull request gets the `needs-owner` label so the decision stays visible. Adopted |
| D12 | Tests | Unit: the route refusals, the raw body, a missing, wrong and expired signature refused before any statement, an invalid payload, a duplicate answered without the handler, a failed handler retried, the log fields, `signaturesEqual`, `receiveOnce` over a fake transaction, the contract rule. Integration against PostgreSQL: a verified delivery applied once; the same delivery repeated, and five in parallel, producing one effect; an invalid signature producing none; a failed handler leaving no marker so its retry applies. Adopted |

Boundary check: no vendor, no founder, legal or commercial threshold, no section 31 trigger (no new deployable, database, queue technology, domain ownership or cross-domain write; the new package is a platform capability as FIX-PLAT-008's was), no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/webhooks` (package files, `src/{index,verifier,errors,compare}.ts`, `src/testing.ts`, tests, README); `platform/idempotency/src/webhook.ts` with tests and integration tests; `apps/api/src/http/webhook.test.ts`, `apps/api/src/webhook.integration.test.ts`. Modified: `platform/idempotency/src/{index,sql}.ts`, `README.md`; `apps/api/src/http/{router,pipeline,body,request-log}.ts`, `package.json`, `README.md`; `platform/api-contract/src/rules.ts` with tests, `contracts/api/README.md`; `apps/api/src/api.contract.test.ts`; the workspace package lists (`scripts/validate-workspace.packages.test.mjs`, `platform/README.md`); the requirement record, the progress report (own rows), this record.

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

## 2. Phase 2 implementation record

Appended after the implementation is verified.
