# FIXORA
# API & Contract Specification
## Client-Neutral HTTP, Command, Query, Error, Idempotency and Webhook Contracts

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Purpose

This specification defines the initial Fixora API contract style used by the Homeowner PWA, Technician PWA, Operations Web, Contractor Portal, Management Console and future native/partner clients.

# 2. API Style

Initial transactional API:

- HTTPS.
- JSON.
- REST-oriented resources and explicit action endpoints where state transitions are clearer than CRUD.
- Versioned under `/api/v1`.
- OpenAPI generated/maintained as a contract.
- Client-neutral: no browser-only business semantics.

# 3. Resource Principle

Avoid generic CRUD for stateful workflows.

Prefer:

```text
POST /api/v1/job-offers/{id}/accept
POST /api/v1/work-orders/{id}/scope-changes
POST /api/v1/scope-changes/{id}/approve
POST /api/v1/payments/{id}/capture
```

rather than arbitrary status updates:

```text
PATCH /work-orders/{id} { "status": "COMPLETED" }
```

# 4. Standard Request Headers

```text
Authorization: Bearer/session mechanism
X-Request-Id
X-Correlation-Id
Idempotency-Key          # required for designated retryable mutations
X-Fixora-Client
X-Fixora-Client-Version
X-Fixora-Build-Id
```

The server may generate missing request/correlation IDs.

# 5. Standard Response Envelope

Successful single-resource responses MAY use:

```json
{
  "data": {},
  "meta": {
    "request_id": "uuid",
    "correlation_id": "uuid"
  }
}
```

Collections:

```json
{
  "data": [],
  "page": {
    "cursor": "opaque|null",
    "next_cursor": "opaque|null"
  },
  "meta": {}
}
```

# 6. Error Contract

```json
{
  "error": {
    "code": "SCOPE_VERSION_CONFLICT",
    "message": "The scope changed before this approval was processed.",
    "retryable": false,
    "details": {
      "current_scope_version_id": "uuid"
    }
  },
  "meta": {
    "request_id": "uuid",
    "correlation_id": "uuid"
  }
}
```

Stable categories:

```text
AUTH_*
VALIDATION_*
POLICY_*
CONFLICT_*
NOT_FOUND_*
PAYMENT_*
PROVIDER_*
AI_*
MEDIA_*
QUEUE_*
INTEGRATION_*
INTERNAL_*
```

# 7. HTTP Semantics

Typical:

```text
200 query/action success
201 created
202 accepted for async processing
204 successful no-content
400 malformed/validation
401 unauthenticated
403 authenticated but unauthorized/policy denied
404 not found or intentionally hidden
409 version/state/idempotency conflict
422 semantically invalid transition
429 rate limited
500 internal
502/503 provider/service unavailable when appropriate
```

Business code in body is authoritative for client behavior, not status code alone.

# 8. Idempotency

Required for:

- Job offer acceptance.
- Scope approval.
- Payment authorize/capture/refund.
- Payout release.
- Provider webhooks.
- Campaign recipient send.
- Important integration mutations.
- Technician offline replay.

Same key + same request returns prior committed result where possible.

Same key + materially different request returns conflict.

# 9. Optimistic Concurrency

Concurrency-sensitive commands SHOULD carry:

```text
expected_version
```

or a specific immutable version reference such as `scope_version_id`.

Stale command returns `409` with stable conflict code.

# 10. Pagination

Use cursor pagination for operational collections likely to grow.

Avoid client dependence on database offsets for large changing queues.

# 11. Filtering and Sorting

Filters are explicit/allowlisted.

Example:

```text
GET /api/v1/ops/cases?queue=AI_REVIEW&status=OPEN&market_id=...
```

Do not expose arbitrary SQL-like filter languages initially.

# 12. Authentication

Auth provider verifies authentication.

Fixora maps provider subject -> internal user -> memberships/roles/access.

API authorization is resource/action specific.

# 13. Homeowner API Surface

```text
GET    /api/v1/me
GET    /api/v1/households/{id}
POST   /api/v1/households
POST   /api/v1/households/{id}/members/invitations

GET    /api/v1/properties
POST   /api/v1/properties
GET    /api/v1/properties/{id}
GET    /api/v1/properties/{id}/twin
POST   /api/v1/properties/{id}/equipment
GET    /api/v1/properties/{id}/maintenance

POST   /api/v1/diagnostics
GET    /api/v1/diagnostics/{id}
POST   /api/v1/diagnostics/{id}/submit
POST   /api/v1/diagnostics/{id}/media/upload-requests
POST   /api/v1/diagnostics/{id}/media/{asset_id}/confirm
GET    /api/v1/diagnostics/{id}/result

POST   /api/v1/service-requests
GET    /api/v1/service-requests/{id}
GET    /api/v1/appointments/{id}

GET    /api/v1/work-orders/{id}
GET    /api/v1/work-orders/{id}/scope
POST   /api/v1/scope-changes/{id}/approve
POST   /api/v1/scope-changes/{id}/reject
POST   /api/v1/work-orders/{id}/signoff

GET    /api/v1/payments/{id}
POST   /api/v1/payments/{id}/authorize
GET    /api/v1/notifications
```

# 14. Technician API Surface

```text
GET    /api/v1/technician/me
GET    /api/v1/technician/job-offers
GET    /api/v1/job-offers/{id}
POST   /api/v1/job-offers/{id}/accept
POST   /api/v1/job-offers/{id}/decline

GET    /api/v1/technician/appointments
GET    /api/v1/work-orders/{id}/technician-brief
POST   /api/v1/appointments/{id}/en-route
POST   /api/v1/appointments/{id}/arrive

POST   /api/v1/work-orders/{id}/findings
POST   /api/v1/work-orders/{id}/scope/confirm
POST   /api/v1/work-orders/{id}/scope-changes
POST   /api/v1/work-orders/{id}/parts
POST   /api/v1/work-orders/{id}/evidence/upload-requests
POST   /api/v1/work-orders/{id}/evidence/{asset_id}/confirm
POST   /api/v1/work-orders/{id}/complete

GET    /api/v1/technician/earnings
GET    /api/v1/technician/credentials
```

# 15. Technician Offline Replay Endpoint

Option A: replay normal endpoints with operation ID/idempotency.

Option B, if batching proves useful:

```text
POST /api/v1/client-sync/operations
```

Envelope:

```json
{
  "operations": [
    {
      "operation_id": "uuid",
      "operation_type": "service.record_finding",
      "operation_version": 1,
      "entity_id": "uuid",
      "expected_entity_version": 12,
      "created_at": "ISO-8601",
      "payload": {}
    }
  ]
}
```

Server returns per-operation:

```text
COMMITTED | CONFLICT | REJECTED | RETRYABLE_FAILURE
```

Do not add batching until individual endpoint replay becomes burdensome.

# 16. Contractor API Surface

```text
GET    /api/v1/contractor/me
GET    /api/v1/contractors/{id}
PATCH  /api/v1/contractors/{id}/profile
GET    /api/v1/contractors/{id}/technicians
POST   /api/v1/contractors/{id}/technician-invitations
GET    /api/v1/technicians/{id}/credentials
POST   /api/v1/technicians/{id}/credentials/upload-requests
POST   /api/v1/technicians/{id}/service-zones
POST   /api/v1/technicians/{id}/availability
GET    /api/v1/contractors/{id}/payouts
```

# 17. Operations API Surface

```text
GET    /api/v1/ops/queues
GET    /api/v1/ops/cases
GET    /api/v1/ops/cases/{id}
POST   /api/v1/ops/cases/{id}/assign
POST   /api/v1/ops/cases/{id}/notes
POST   /api/v1/ops/cases/{id}/escalate
POST   /api/v1/ops/cases/{id}/resolve

GET    /api/v1/ops/search
GET    /api/v1/ops/timelines/{entity_type}/{entity_id}

POST   /api/v1/ops/ai-reviews/{id}/complete
POST   /api/v1/ops/dispatch/{service_request_id}/actions
POST   /api/v1/ops/credentials/{id}/decision
POST   /api/v1/ops/payment-exceptions/{id}/actions
POST   /api/v1/ops/claims/{id}/actions
```

Ops actions map to explicit owning-domain commands.

# 18. Management API Surface

```text
GET    /api/v1/manage/markets
POST   /api/v1/manage/markets
GET    /api/v1/manage/policies
POST   /api/v1/manage/policies/{policyName}/versions
GET    /api/v1/manage/policy-versions/{versionId}
POST   /api/v1/manage/policy-versions/{versionId}/validate
POST   /api/v1/manage/policy-versions/{versionId}/approve
POST   /api/v1/manage/policy-versions/{versionId}/activate
POST   /api/v1/manage/policy-versions/{versionId}/retire
GET    /api/v1/manage/policy-decisions/{decisionId}
POST   /api/v1/manage/retention-holds
POST   /api/v1/manage/retention-holds/{holdId}/release
GET    /api/v1/manage/retention-holds?subject_type=&subject_id=

GET    /api/v1/manage/feature-flags
POST   /api/v1/manage/feature-flags/{id}/rollouts

GET    /api/v1/manage/ai-rollouts
POST   /api/v1/manage/ai-rollouts

GET    /api/v1/manage/integrations
POST   /api/v1/manage/integrations/{id}/test
POST   /api/v1/manage/integrations/{id}/activate

GET    /api/v1/manage/audit
```

# 19. Media Contract

Request upload:

```json
POST /.../upload-requests
{
  "content_type": "video/mp4",
  "size_bytes": 123,
  "purpose": "diagnostic_original",
  "checksum": "..."
}
```

Response:

```json
{
  "data": {
    "asset_id": "uuid",
    "upload_url": "short-lived-signed-url",
    "expires_at": "ISO-8601",
    "required_headers": {}
  }
}
```

After direct upload, client confirms; server verifies metadata/object before publishing `MEDIA_UPLOADED`.

# 20. Long-Running Operations

Return `202` with resource/status URL.

Example:

```json
{
  "data": {
    "diagnostic_case_id": "uuid",
    "status": "ANALYZING",
    "status_url": "/api/v1/diagnostics/uuid"
  }
}
```

Client polls or uses SSE.

# 21. SSE

Potential:

```text
GET /api/v1/diagnostics/{id}/events
GET /api/v1/service-requests/{id}/events
GET /api/v1/work-orders/{id}/events
GET /api/v1/ops/queues/{id}/events
```

SSE is a convenience projection. On reconnect client refetches authoritative resource.

# 22. Webhooks - Inbound

Namespaces:

```text
/webhooks/payments/{provider}
/webhooks/identity/{provider}
/webhooks/messaging/{provider}
/webhooks/integrations/{partner}
```

Handler flow:

```text
receive
-> verify signature
-> dedupe provider event ID
-> persist provider event
-> return promptly
-> async processing
```

# 23. Webhooks - Outbound Partner

Ecosystem owns delivery.

Outbound payloads use versioned partner contracts, not internal database rows.

Retry with idempotent delivery ID and signed request.

# 24. OpenAPI

Maintain:

```text
contracts/api/openapi.yaml
```

CI validates:

- Syntax.
- Unique operation IDs.
- Error schema.
- Security declarations.
- Request/response schema references.
- Breaking changes.

# 25. DTO Naming

Examples:

```text
CreateDiagnosticCaseRequest
DiagnosticCaseResponse
ApproveScopeChangeRequest
WorkOrderSummaryResponse
TechnicianEligibilityResponse
```

Persistence models MUST NOT be serialized directly.

# 26. Dates, Money and Units

Dates/times: ISO-8601 with timezone semantics documented.

Money:

```json
{ "amount_minor": 12500, "currency": "USD" }
```

Avoid floating-point money.

Measurements use explicit unit:

```json
{ "value": 72.5, "unit": "F" }
```

# 27. Enumerations

Enums are contract values and require controlled evolution.

Clients must tolerate documented `UNKNOWN`/forward-compatible patterns where appropriate.

# 28. API Security

- TLS.
- Server authz.
- Rate limiting.
- Abuse protection.
- Input validation.
- Payload size limits.
- Signed upload.
- Webhook signature validation.
- No secrets in response.
- CORS restricted to intended clients where relevant.

# 29. API Observability

Per request:

```text
operation_id
request_id
correlation_id
actor_id
client_app/version
market_id
resource references
duration
status
error_code
```

# 30. Contract Testing

CI requires:

- OpenAPI validation.
- Request/response schema tests.
- Stable error-code tests.
- Authorization negative tests.
- Idempotency tests.
- Version conflict tests.
- Webhook signature/dedupe tests.
- Client contract tests for critical flows.

# 31. Backward Compatibility

Prefer additive changes.

Breaking API changes require:

- New version/contract path or compatible migration plan.
- Client adoption window.
- Telemetry for old clients.
- Minimum supported client/version policy where necessary.

# 32. Partner API

Partner APIs are separately entitled, versioned and rate-limited.

Partners never receive direct database access.

# 33. Claude API Rules

Claude MUST:

- Identify owning domain for every endpoint.
- Use explicit command/query handlers.
- Define stable error codes.
- Add authz.
- Add idempotency/versioning where required.
- Update OpenAPI.
- Add contract tests.

Claude MUST NOT expose generic status-field mutation endpoints for complex state machines.

# 34. Definition of Done

The API platform is ready when shared middleware, auth context, request/correlation IDs, error contract, idempotency, OpenAPI, media upload, webhook framework, SSE foundation where selected, and critical endpoint contracts are implemented and tested.

# Amendment 2026-11-25: FIX-TECH-011 (the technician's read of the installed parts)

Recorded under the delegated authority of the engineering lead for spec amendments (lead ruling on FIX-TECH-011 D-3, 2026-11-25); the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-011-plan.md`, decision D-3; Service Execution specification, amendment of the same date).

- **Section 14, Technician API Surface.** Beside the part record (built as `POST /api/v1/technician/work-orders/{workOrderId}/parts`, `recordInstalledPart`), the technician reads the installed parts of the work order at `GET /api/v1/technician/work-orders/{workOrderId}/parts` (`getInstalledPartsAsTechnician`, query `GetInstalledParts`, permission `technician.work-order.read`): every part, superseded ones included, no price, and what the record accepts now. The paths of section 14 stay illustrative; the published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-11-26: FIX-TECH-010 (the technician's evidence read)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-010-plan.md`, decision D-3; Service Execution specification, amendment of the same date).

- **Section 14, Technician API Surface; section 19, media upload.** The technician's evidence read `GET /api/v1/technician/work-orders/{workOrderId}/evidence` (`getCompletionEvidence`, permission `technician.work-order.read`) also states `can_add_evidence` (whether the upload request and the attach would accept a photo now, by the commands' own state rule) and `evidence_limits` (the configured media types and largest size, or null while none are set), so the client holds no media rule of its own. The upload itself stays the section 19 flow: request a slot and a short signed link, upload directly, then attach, which verifies the stored object. The paths of section 14 stay illustrative; the published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-11-27: FIX-TECH-012 (completion stated by the technician's evidence read)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-012-plan.md`, decision D-3; Service Execution specification, amendment of the same date).

- **Section 14, Technician API Surface.** The technician's evidence read `GET /api/v1/technician/work-orders/{workOrderId}/evidence` (`getCompletionEvidence`) also states `can_complete_work`, `work_order_version` and `completion_check` (what `completeWork`, `POST /api/v1/technician/work-orders/{workOrderId}/complete`, would answer now and what completion needs), so the client holds no completion rule of its own and never counts evidence. Completion needs live server validation and is never queued offline. The paths of section 14 stay illustrative; the published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-11-27: FIX-COM-002 Part 1 (the payment routes)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-COM-002-plan.md`, decision D-15; the lead's review ruling of 2026-11-27).

- **Section 3, Resource Principle; section 13, Homeowner API Surface.** The capture is `POST /api/v1/manage/payments/{id}/capture` (`capturePayment`), not the illustrative `POST /api/v1/payments/{id}/capture` of section 3: a capture is a staff action (founder round 18, OD-W6-03 option D), and every staff route lives under `/api/v1/manage` with the staff session rules. The resource principle is unchanged: the capture is a named action, never a status update. `GET /api/v1/payments/{id}` and `POST /api/v1/payments/{id}/authorize` are section 13's paths as written; the other Part 1 payment routes are `POST /api/v1/payments/{id}/adjust-authorization`, `GET /api/v1/payments/{id}/refunds/{refundId}`, `POST /api/v1/work-orders/{id}/payments`, `GET /api/v1/work-orders/{id}/payment-status` and, under `/api/v1/manage/payments/{id}`, the staff read, `refunds` and `reconcile`.

# Amendment 2026-11-27: FIX-TECH-021 (the first operations retired in place)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 21 (OD-SVC-006-02 option B); the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-021-plan.md`, decisions D-2 to D-4; Service Execution specification, amendment of the same date).

- **Section 31, Backward Compatibility.** Making a request field required is a breaking change, so the technician's scope confirmation and scope-change request are published at their next version under the same `/api/v1` base, the version in the path and the operation id: `POST /api/v1/technician/work-orders/{workOrderId}/scope/confirm/v2` (`confirmScopeV2`) and `POST /api/v1/technician/work-orders/{workOrderId}/scope-changes/v2` (`requestScopeChangeV2`), whose body requires the price. The previous operations (`confirmScope`, `requestScopeChange`) are **retired in place**: their path, id and schemas stay in the contract, marked `deprecated`, with descriptions naming their successors, and the server refuses a body without a price (`SERVICE_PRECONDITION_NOT_MET`, `PRICE_REQUIRED`). No shipped client calls them. Removing a retired operation is a later contract change with its own adoption window and telemetry, not decided here. A `/v2` suffix on the resource path with a `V2` suffix on the operation id is the platform's convention for a successor operation, adopted by the engineering lead under founder round 21. Section 31's client adoption window, telemetry for old clients and minimum supported client policy were not needed for this one, because no client called the retired operations: the only client that ever called them, the technician app, was moved to the successors in the same change (its operation allowlist and a source scan name no retired operation), and a search of every application, test and browser spec in the repository found no other caller but one Commerce integration test that confirms a priced scope through the retired operation, which still accepts a priced body.
- **Section 14, Technician API Surface.** The technician's scope read also states `can_confirm_scope_with_price` and `can_request_scope_change_with_price` (what the two priced operations would accept now, by the commands' own steps); the statements without a price stay published and are always false. The paths of section 14 stay illustrative; the published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-11-27: FIX-TECH-014 (the technician's own credential status)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-014-plan.md`, decision D-2; Marketplace Supply specification, amendment of the same date).

- **Section 14, Technician API Surface.** The technician reads their own credential status at `GET /api/v1/technicians/{technicianId}/my-credential-status` (`getMyCredentialStatus`, query `GetMyCredentialStatus`, permission `technician.self.credentials.read`, the technician role only): in one READ COMMITTED transaction, the account status, the credentials the technician holds (status and dates, never a number or a document) and the eligibility answer of `GetTechnicianEligibility`. The organization is resolved only when the record named is the caller's own, in any status; every other record is refused alike. Server-held states only: the client computes no date or window. The paths of section 14 stay illustrative; the published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-11-28: FIX-PLAT-009 (the staff reads of platform records)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 23 (OD-W8-08 option A) and OD-W5-02 option B. The text above is unchanged and reads together with this note (`docs/implementation/FIX-PLAT-009-plan.md`, D-7, D-8).

- **Section 18, `GET /api/v1/manage/audit`.** Built as `listAuditEvents`: permission `audit-event.read` (`platform_admin` only), the staff session rules, query parameters `resource_type` with `resource_id`, `actor_id`, `action`, `occurred_from`, `occurred_before` and `after`; one keyset page; every read audited. Never a reason or a summary.
- **Section 18, new route `GET /api/v1/manage/job-failures`.** `listJobFailures`: permission `job-failure.read` (`platform_admin` only), the staff session rules, query parameters `status`, `job_type`, `entity_type` with `entity_id`, `failed_from`, `failed_before` and `after`; one keyset page; every read audited. Read only: no route resolves, retries, edits or deletes a failure.
- **Error code.** `PLATFORM_RECORD_QUERY_INVALID` (400, VALIDATION): an unknown, repeated or malformed query parameter, named in `details.fields`; nothing is read.

# Amendment 2026-11-28: FIX-SUP-007 (the reviewer's reads and trade and skill retirement)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-SUP-007-plan.md`; Marketplace Supply specification, amendment of the same date).

- **Section 18, Staff API Surface.** Four staff routes under `/api/v1/manage`: `POST /trades/{tradeId}/retire` (`retireTrade`) and `POST /skills/{skillId}/retire` (`retireSkill`), permission `trade.manage`, staff power actions, body `{ reason_code }`; `GET /technician-activation-reviews` (`listTechnicianActivationReview`, `limit`, `after`, `status`) and `GET /credentials/{credentialId}/evidence` (`getCredentialEvidence`), permission `credential.review.read`. The evidence read returns signed links of at most 300 seconds as bearer credentials in the response body only (`Cache-Control: no-store`), and is audited per read. New stable codes: `SUPPLY_REFERENCE_RETIRED` (422) and `SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW` (409). `TradeResponse` and `SkillResponse` gain `retired_at`; `ServiceZoneOptionsResponse` gains `held_retired_trades` (the retired trades the company's zones still name, never a choice); evidence links are signed as downloads (`attachment`). The published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-11-28: FIX-ECO-006 (partner webhooks both ways)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 24 (OD-W10-09 A, OD-W10-10 A adopted); the text above is unchanged and reads together with this note (`docs/implementation/FIX-ECO-006-plan.md`, decisions D-4 to D-13).

- **Section 22, Webhooks - Inbound.** `/webhooks/integrations/{partner}` is composed per partner (one `signature` route each, operation id `receiveIntegrationWebhook.<partner>`); with no partner composed there is no route and every delivery there is refused as not found before any statement. The receipt marker is keyed by `integrations.<partner>` and the partner's event id, so two partners' ids never collide; a delivery for an integration that does not accept deliveries is refused `503 INTEGRATION_WEBHOOK_NOT_ACCEPTED` and leaves no marker. No partner route is composed by FIX-ECO-006, so the published contract is unchanged.
- **Section 23, Webhooks - Outbound Partner.** The signed request is the `fixora-v1` scheme: headers `fixora-webhook-id` (the stable delivery id), `fixora-webhook-timestamp` (Unix seconds) and `fixora-webhook-signature` (`v1=<hex>`, one per valid secret during a rotation overlap), HMAC-SHA256 over `<timestamp>.<delivery id>.<body>`. The receiver checks the timestamp within 300 seconds and deduplicates by the delivery id. Deliveries go only to staff-registered HTTPS endpoints on port 443 that pass the destination guard at registration and at every send; a 2xx within the deadline is the only acknowledgement, and a timeout or lost answer is retried with the same delivery id, never assumed delivered.

# Amendment 2026-11-29: OD-SUP-007-01 (the typed detail in the reviewer's evidence read)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/OD-SUP-007-01-plan.md`; founder round 31, OD-SUP-007-01 option A; Marketplace Supply specification, amendment of the same date).

- **Section 18, Management API Surface.** `CredentialEvidenceReadResponse` (`getCredentialEvidence`) gains a required `typed_detail` object of five required, nullable fields: `license_number`, `issuing_authority`, `jurisdiction`, `carrier_name`, `policy_number` (RESTRICTED; `null` where the credential kind carries none, and every field `null` while the credential has no confirmed document). No other response gains them. Additive response change: no route, permission or error code is added.

# Amendment 2026-12-01: FIX-PLAT-010 (the feature flag routes)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 27 (OD-W9-01 A; OD-W9-18 A as adopted, with the founder's second person). The text above is unchanged and reads together with this note (`docs/implementation/FIX-PLAT-010-plan.md`, D-10, D-12).

- **Section 18, `GET /api/v1/manage/feature-flags`.** Built as `listFeatureFlags`: permission `feature-flag.read` (`platform_admin` only), the staff session rules; every flag declared in code, in key order, with its current version (0 when it has no state), rules and open rollout (`open_rollouts`, at most one).
- **Section 18, `POST /api/v1/manage/feature-flags/{id}/rollouts`.** Built as `proposeFeatureFlagRollout` with `{id}` the flag key (`{flagKey}`; a flag has no other identifier): permission `feature-flag.propose`, a staff power action, idempotent; a change (the full rule list) or a rollback, with `expected_version` (absent only for a flag with no state) and a reason. Nothing resolves differently until a second person approves.
- **Section 18, new routes `POST /api/v1/manage/feature-flags/{flagKey}/rollouts/{rolloutId}/approve` and `/decline`.** `approveFeatureFlagRollout` (permission `feature-flag.decide`, a staff power action; never the proposer; applies the rollout as the next version) and `declineFeatureFlagRollout` (permission `feature-flag.decide`; the proposer may withdraw), named as the staff role change's approve and decline.
- **Error codes.** `FEATURE_FLAG_REQUEST_INVALID` (400), `FEATURE_FLAG_REASON_REQUIRED` (422), `FEATURE_FLAG_NOT_DECLARED` (404), `FEATURE_FLAG_ROLLOUT_NOT_FOUND` (404), `FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED` (409), `FEATURE_FLAG_SECOND_PERSON_REQUIRED` (409), `FEATURE_FLAG_TRANSITION_NOT_ALLOWED` (409), `FEATURE_FLAG_PROPOSER_INELIGIBLE` (409: at approval the proposer no longer holds `feature-flag.propose`), `FEATURE_FLAG_APPROVER_INELIGIBLE` (409: the approver's `feature-flag.decide` grant ended during the request); a stale version is `VERSION_CONFLICT` (409, `details.current_version`).

# Amendment 2026-12-01: FIX-INT-002 (the Intelligence staff routes)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 27 (OD-W9-01 A; OD-W9-13 A, OD-W9-15 placeholder, OD-W9-06 shape). The text above is unchanged and reads together with this note (`docs/implementation/FIX-INT-002-plan.md`, D-10 to D-12). The section lists no analytics route; these are new.

- **New staff reads under `/api/v1/manage/analytics`.** `GET /metrics/{metricKey}` (`getAnalyticsMetric`), `GET /metrics/{metricKey}/geo-density` (`getAnalyticsGeoDensity`, per service region only) and `GET /projections/{projectionKey}` (`getAnalyticsDashboardProjection`): permission `analytics.read`. `GET /model-evaluations/{evaluationId}` (`getModelEvaluation`, audited): permission `analytics-evaluation.read`. Every count is a `{status, ...}` value, `WITHHELD` until the owner names the minimum group size (OD-W9-15) and answers whether complement and secondary suppression are required (OD-INT-002-02); naming the minimum alone is not sufficient. The evaluation read carries no person and no diagnostic case id.
- **Added by FIX-MGMT-011 (D-2).** `GET /catalog` (`listAnalyticsCatalog`): permission `analytics.read`; the metric list in code with the instant each version was recorded (or `null`) and the projections the platform feeds with their state and version (or `null`), so a staff screen types no key. It reads no fact and no value and carries no count, rate or density.
- **New staff commands.** `POST /metrics/{metricKey}/versions` (`defineAnalyticsMetric`): permission `analytics-metric.define`, a staff power action (OD-INT-002-01), idempotent, the optional `expected_version` in the body (absent only for a first version), 201. `POST /projections/{projectionKey}/rebuild` (`rebuildAnalyticsProjection`): permission `analytics-projection.rebuild`, a staff power action since FIX-INT-005 (G-INT-005-3; its answers add `AUTH_RECENT_SIGN_IN_REQUIRED`), idempotent, `expected_version` required (FIX-API-004), 200. Both carry a reason kept in the audit row only.
- **FIX-INT-006, one more staff read.** `GET /model-evaluation-agreement` (`getModelEvaluationAgreement`): permission `analytics.read`; the query parameters `model_version_id`, `prompt_version_id` and `rule_version_id`, all required, each once, no other parameter (400 `INTELLIGENCE_REQUEST_INVALID` otherwise). The answer repeats the three ids and holds `minimum_group_size` and three `{status, ...}` values (`evaluations`, `review_agreement`, `technician_confirmed`), `WITHHELD` until the owner names the minimum group size (OD-W9-15). A set with no evaluation answers the same shape; there is no 404.
- **Amended 2026-12-02 (OD-W9-15 decided: 10).** `getModelEvaluationAgreement` answers `minimum_group_size` 10 and one more required field, `rounded_to` (10; null when no minimum is composed): every figure is a number of homeowners (each once, by their latest evaluation under the set); a value is `SHOWN` only when every group it is made of holds at least 10, and every shown count is rounded down to a multiple of `rounded_to`. The metric reads (`getAnalyticsMetric`, the geo-density and dashboard projection reads, and the catalog) still answer `minimum_group_size` null and every value `WITHHELD` (`MINIMUM_GROUP_SIZE_UNDECIDED`): their minimum is the one for event counts, undecided (G-INT-002-1). Record: `docs/implementation/OD-W9-15-minimum-group-size-record.md`.
- **Amended 2026-12-02 (G-INT-002-1 decided: 10 events, rounded to tens).** The metric reads and the catalog answer `minimum_group_size` 10. A value is `SHOWN` only when each count it is made of is at least 10, a ratio's remainder is too, and no service region value under a market total is below 10; every shown count is rounded down to a multiple of 10. This supersedes the sentence above on the metric reads.
- **Who.** The four keys are held by `platform_admin` only (migration `identity-intelligence-permissions`); every route has the staff session rules. No homeowner, technician, contractor or partner route exists.
- **Error codes.** `INTELLIGENCE_REQUEST_INVALID` (400, `details.fields`), `INTELLIGENCE_METRIC_NOT_IN_CATALOG` (404), `INTELLIGENCE_METRIC_UP_TO_DATE` (409), with FIX-INT-001's not-found, write-conflict and write-rejected codes and FIX-INT-003's `INTELLIGENCE_INVALID_STATE_TRANSITION` (409).

# Amendment 2026-12-01: FIX-ECO-002 (the Ecosystem staff routes)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-ECO-002-plan.md`, decisions D-2, D-3, D-7; Ecosystem specification, amendment of the same date).

- **Section 18, Management API Surface.** `GET /api/v1/manage/integrations` (`listIntegrations`: `partner_id`, `limit`, `after`), `POST /api/v1/manage/integrations/{id}/test` (`testIntegration`: answered 200 with the classified outcome `PASSED`, `REFUSED` or `AMBIGUOUS`) and `POST /api/v1/manage/integrations/{id}/activate` (`activateIntegration`) are built, together with twenty further staff routes under `/api/v1/manage/partners` and `/api/v1/manage/integrations`: create, list and read partners; read, grant and revoke a partner's entitlements; map and resolve external identifiers; read a catalogue reference; create and read integrations; configure, degrade, recover and disable an integration; register and retire a webhook endpoint; rotate a credential reference; sync one catalogue page; read a webhook delivery. Every route needs the staff session rules and an `ecosystem.*` permission (`platform_admin` only); every mutation is a power action (a sign-in within 15 minutes), carries an `Idempotency-Key` and, on an integration state, endpoint or credential change or an entitlement revocation, `expected_version`. The catalogue sync is unversioned: it moves no integration version (it writes catalogue references and the sync checkpoint, under the operation id) and reads no `expected_version`. No response carries a secret or a credential variable name, and a webhook endpoint's address is answered redacted (the scheme and host followed by `/…`).
- **Error codes.** `INTEGRATION_REQUEST_INVALID` (400), `INTEGRATION_IDEMPOTENCY_MISMATCH` (409), `INTEGRATION_CREDENTIAL_REQUIRED` (422), `INTEGRATION_CREDENTIAL_UNRESOLVABLE` (422), `INTEGRATION_ENDPOINT_REFUSED` (422, `details.reason` the destination guard's code only), `INTEGRATION_ENDPOINT_IN_USE` (409), `INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND`, `INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND`, `INTEGRATION_CATALOG_REFERENCE_NOT_FOUND` (404), `INTEGRATION_ADAPTER_NOT_COMPOSED` and `INTEGRATION_PARTNER_UNAVAILABLE` (503, retryable), beside the Ecosystem codes of FIX-ECO-001 and FIX-ECO-003. The published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-12-01: FIX-ECO-004 (the outbound partner contract, version 1)

Recorded under the owner's standing delegation for specification amendments (2026-11-03), with the FIX-ECO-004 plan (`docs/implementation/FIX-ECO-004-plan.md`, decisions D-6, D-7). The text above is unchanged and reads together with this note.

- **Section 23, the versioned partner contract.** The outbound body is the partner webhook contract version 1 (`contracts/schemas/partner-webhooks/partner-webhook.v1.schema.json`): `contract` (`fixora.partner-webhook`), `contract_version` (1), `delivery_id`, `event_id`, `event_type`, `occurred_at` and `data { partner_id, integration_id }`. Uuids, one closed key and one instant only, never an internal row.
- **What is exposed (OD-W10-04 A).** Exposed are the integration-health events `INTEGRATION_ACTIVATED`, `INTEGRATION_DEGRADED` and `INTEGRATION_DISABLED`, and the test event `WEBHOOK_TEST`. Each goes only to the partner the event is about, and only under that partner's current entitlement.
- **Versioning.** The partner contract's version is its own. Version 1 maps from the internal version 1 of each exposed event, so an internal version 2 changes nothing a partner sees until a partner version 2 is written. A new partner version or a new exposed type is a plan decision of the requirement that adds it, recorded here; OD-W10-04 is re-opened for any type outside the health subset.
- **Retry with idempotent delivery id and signed request.** The body is rebuilt from the delivery's typed columns on every attempt. The same bytes are signed with the endpoint's signing secret (FIX-ECO-006), and the receiver deduplicates by `delivery_id`. Retries follow FIX-ECO-006's `OUTBOUND_DELIVERY_SETTINGS`.

# Amendment 2026-12-01: FIX-TECH-013 (the technician's earnings read)

Recorded under the delegated authority of the engineering lead for spec amendments, under OD-W6-20 option A and FD-11 (OD-W6-02 option B); the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-013-plan.md`, decisions D-2 to D-5; Commerce specification, amendment of the same date).

- **Section 14, Technician API Surface.** The technician's earnings are read at `GET /api/v1/technician/contractors/{contractorId}/earnings` (`getMyEarnings`, query `GetTechnicianEarnings`, permission `technician.self.earnings.read`, the technician role only, the technician session rules), not the illustrative `GET /api/v1/technician/earnings`: technician keys are organization-typed (ADR-0012 R9, R10), so the organization the permission is decided for is named by the path and confirmed to exist before the decision, as `listMyWorkOrders` does. One read per company the person works for as an active technician.
- **Answer.** The caller's own completed jobs in that company (newest first, at most 50, `has_more`) and each job's payout status for that company as payee, with the time Fixora answered (`as_of`). Status only: the answer has no amount, fee, share, currency, provider or payee reference field (`additionalProperties: false`). Anyone who is not an active technician of the company is refused with `AUTH_FORBIDDEN`, as the Authorizer refuses.

# Amendment 2026-12-01: FIX-MGMT-013 (the audit history's area filter and the per-row reveal)

Recorded under the delegated authority of the engineering lead for spec amendments, under founder round 31 (OD-PLAT-009-01 option A) and OD-W8-08 option A. The text above is unchanged and reads together with this note (`docs/implementation/FIX-MGMT-013-plan.md`, D-2, D-4, D-5).

- **Section 18, `GET /api/v1/manage/audit`.** `resource_type` may be given alone (an area); `resource_id` still needs `resource_type`. Nothing else changes: the reason and the summaries are never returned by the list.
- **Section 18, new route `POST /api/v1/manage/audit/{auditId}/reveal`.** `revealAuditEvent`: permission `audit-event.reveal` (`platform_admin` only), the staff session rules, a staff power action (OD-MGMT-013-01); body exactly `{ reason }`; answers the row's `reason`, `before_summary` and `after_summary` as stored (each `null` when none was recorded) and its `audit_id`. Each reveal writes one audit row (`audit-event.reveal`, resource `audit_event`) with the revealer, the reason and the names of the fields shown, never their text, and the text is returned only after that row commits. Not idempotent.
- **Error codes.** `PLATFORM_RECORD_NOT_FOUND` (404: the id is not a uuid or names no row; nothing written) and `PLATFORM_RECORD_REASON_REQUIRED` (422, `details.fields`).

# Amendment 2026-12-01: FIX-MGMT-009 Part 2 (the test delivery; the entitlement and delivery successors)

Recorded under the delegated authority of the engineering lead for spec amendments, adopting the engineering-recommended readings (the owner's standing rule); the text above is unchanged and reads together with this note (`docs/implementation/FIX-MGMT-009-plan.md`, section 7, decisions P2-D1 to P2-D5; Ecosystem specification, amendment of the same date).

- **Section 23, the test event's producer.** `POST /api/v1/manage/integrations/{integrationId}/test-deliveries` (`sendTestDelivery`, permission `ecosystem.integration.configure`, a staff power action) queues one `WEBHOOK_TEST` delivery to one unretired endpoint of an operating integration, only under the partner's current `WEBHOOK_TEST` entitlement. The partner receives the version 1 partner contract with `event_type` `WEBHOOK_TEST` and `data { partner_id, integration_id }`; `event_id` is the fresh id the action minted. It is idempotent by its `Idempotency-Key` and answers 201 with the `PENDING` delivery.
- **Section 31, Backward Compatibility.** The entitlement responses and the delivery response publish a closed key list without `WEBHOOK_TEST`, and adding a value a client reads is a breaking change. So the four operations that would answer it are published at their next version under the platform's successor convention (a `/v2` path suffix and a `V2` operation id, as FIX-TECH-021): `getPartnerEntitlementsV2`, `grantPartnerEntitlementV2`, `revokePartnerEntitlementV2` and `getWebhookDeliveryV2`, with the same keys and the same rules, and the key list widened by `WEBHOOK_TEST`. The previous operations are **retired in place** (`deprecated`, their descriptions naming the successor) and never answer the key: the list omits it, the grant refuses it (`INTEGRATION_REQUEST_INVALID`, field `entitlement_key`), the revocation of such an entitlement answers `ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND` and changes nothing, and the read of a test delivery answers `ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND`. No adoption window or old-client telemetry was needed: the only client, the Management app, moves to the successors in the same change (its forwarded-operation list and source scan name no retired operation). Removing the retired operations is a later contract change.

# Amendment 2026-12-02: FIX-TECH-022 (the technician's read of the work tasks)

Recorded under the delegated authority of the engineering lead for spec amendments, under the owner's decision on gap G-P2a-1 (2026-12-02); the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-022-plan.md`, decision D-3).

- **Section 14, Technician API Surface.** Beside the task record (built as `POST /api/v1/technician/work-orders/{workOrderId}/tasks`, `recordWorkTask`), the technician reads the work tasks of the work order at `GET /api/v1/technician/work-orders/{workOrderId}/tasks` (`getWorkTasksAsTechnician`, query `GetWorkTasks`, permission `technician.work-order.read`): every task, no price, whether the record accepts a task now and the scope version it is recorded under. The paths of section 14 stay illustrative; the published contract is `contracts/api/openapi.yaml`.

# Amendment 2026-12-02: FIX-DIAG-012 (the AI cost read)

Recorded under the delegated authority of the engineering lead for spec amendments, on the decision on gap G-MGMT-007-1 (2026-12-02); the text above is unchanged and reads together with this note (`docs/implementation/FIX-DIAG-012-plan.md`, decisions D-5 to D-7).

- **Staff API surface.** `GET /api/v1/manage/ai-cost` (`getAiCost`, query `GetAiCost`, permission `ai-rollout.read`, `platform_admin` only) answers, for one calendar month in UTC (`month=YYYY-MM`; absent, the current month), the recorded AI provider calls, those with no price, the units, the summed cost in whole micro-US-dollars and the monthly ceiling (OD-W2-12). Sums only: no case, person or call. A malformed or repeated `month`, or any other query parameter, is `DIAGNOSIS_REQUEST_INVALID`. A plain read: no recent sign-in and no audit row.

# Amendment 2026-12-24: FIX-DIAG-013 (reading an equipment label)

Recorded under the delegated authority of the engineering lead for spec amendments, on OD-W12-02 and OD-W12-03 (2026-12-23); the text above is unchanged and reads together with this note (`docs/implementation/FIX-DIAG-013-plan.md`, decisions D-9 to D-16).

- **New routes.** `POST /api/v1/properties/{propertyId}/equipment-label-reads` (`readEquipmentLabel`) and `POST /api/v1/technician/work-orders/{workOrderId}/equipment-label-reads` (`readEquipmentLabelAsTechnician`), query `ExtractEquipmentIdentity` (Diagnosis & AI amendment A-55). Body exactly `{ purpose, photo_base64 }`. Counted by a rate limit wherever a reader is composed.
- **Section 8, a key that does not replay.** For an operation that calls a provider and whose answer must not be kept, a route may declare that its `Idempotency-Key` is required and only refuses a second request while the first is running (`IDEMPOTENCY_REQUEST_IN_PROGRESS`, 409). Nothing is stored or replayed, a repeat runs again, and `IDEMPOTENCY_KEY_REUSED` is not published. The operation's description in the contract says so. Every other mutation keeps the replay rule.
- **Checks before the body.** Such a route may be authorised and checked before its body is read, and only then may it accept a body above the general limit, to its own.

# Amendment 2026-12-25: an operation that is sent once (FIX-DIAG-013 step 3)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-DIAG-013-plan.md`, decisions D-18 to D-23; Diagnosis & AI amendment A-56).

- **`x-fixora-single-attempt: true`.** On an operation that takes an `Idempotency-Key` without replay and pays for each attempt. The shared client sends it once and `runCommand` never repeats it, whatever `attempts` asks: only the person repeats it. The linter refuses any other value, and the mark on an operation without a key.
- **A bound on requests at once.** A route that calls a provider may bound how many of its requests run at once in one process. It is asked after the authorisation and the route's own check and before the body is read. A refusal is a retryable 503 of the owning domain.
- **`listAiRollouts`** takes `purpose` and answers it; **`proposeAiRollout`** takes it; both default to `diagnosis`. A rollout answers its `purpose`. **`getAiCost`** gains `unanswered_calls` and `label_reading_cost_micro_usd`.

# Amendment 2026-12-25: G-PROD-006-2 (starting a parked event again)

Recorded under the delegated authority of the engineering lead for spec amendments, under the owner decision of 2026-12-25 (three answers, statement 2). The text above is unchanged and reads together with this note (`docs/implementation/G-PROD-006-2-plan.md`).

- **Section 18, new route `POST /api/v1/manage/event-restarts`.** `restartParkedEvent`: permission `event.redeliver` (`platform_admin` only), a staff power action, `Idempotency-Key` required, body `{ event_id, reason }`, answered 200 with the event id and the time. It makes one event that the outbox dispatcher parked due again, for every consumer, with one audit row.
- **Error codes.** `EVENT_RESTART_REQUEST_INVALID` (400), `EVENT_RESTART_EVENT_NOT_FOUND` (404), `EVENT_RESTART_NOT_PARKED` (409), `EVENT_RESTART_EXPIRED` (409).

# Amendment 2026-12-29: FIX-MGMT-008 Part 2 (business settings and the support contact)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-MGMT-008-part-2-plan.md`; ADR-0024).

- **Public read.** `GET /api/v1/support-contact` (`getSupportContact`, anonymous) answers `{ support_contact }`: phone, email, hours and `placeholder`, or `null` when none is in use. Each process keeps the answer for 30 seconds; the HTTP answer stays `no-store` like every other. Its rate limit is the edge class of the other public reads (`api-general`), whose numbers are open (OD-SEC-002-01).
- **Staff API surface.** `GET /api/v1/manage/business-settings` (`listBusinessSettings`), `POST /api/v1/manage/business-settings/{settingKey}/changes` (`draftBusinessSettingChange`) and, under `.../changes/{changeId}/`, `validate`, `approve`, `activate` and `decline`. Every mutation needs an `Idempotency-Key` and a reason; a draft names the version it is based on, a step the version of the change the person saw. Approval and activation are staff power actions.

# Amendment 2026-12-29: the payout report without the homeowner's amounts (OD-W6-20 option A)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (Commerce amendment of the same date).

- **Section 16, new route `GET /api/v1/contractors/{contractorId}/payouts/v2`** (`listContractorPayoutsV2`, `contractor.payout-report.read`). Like `listContractorPayouts`, but an entry of `unfinished_jobs` is `work_order_id`, `outcome` and `decided_at`, without an amount.
- **Section 31.** Removing a response field is breaking, so the old operation is retired in place: `deprecated`, with path, id and schemas unchanged. For privacy it stops telling of unfinished jobs at once: its `unfinished_jobs` is always the empty list, which its contract allows. The rest of its answer is as before.

# Amendment 2026-12-31: G-PROD-006-4 (reports of failed browser sign-ins)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/G-PROD-006-4-plan.md`).

- **New route `POST /api/v1/auth/sign-in-failures`.** `reportSignInFailure`, anonymous, no `Idempotency-Key`: body `{ app, step, kind }`, each from a closed list, answered 202 `{ received: true }`. It is an unverified hint for staff. No address, code, credential or identifier belongs in it. Its rate limit is the edge class of `/api/v1/auth` (`api-auth`), whose numbers are open (OD-SEC-002-01).
- **Error code.** `AUTH_SIGN_IN_REPORT_INVALID` (400) for anything that is not exactly the three listed words.
