# FIX-ECO-002 - Implementation Record

**Requirement:** `docs/requirements/wave-10/FIX-ECO-002.md` (READY). Wave 10, sequence 04 of 8, P0, owner `ecosystem`. Review tier **HIGH** (operating model section 13.3): new staff authorization keys and their seed migration, audit of every privileged action, an external provider call (`TestIntegration`, the catalogue page), a credential reference that must never be disclosed, and one expand migration.
**Branch:** `claude/project-thread-y6omkn`, from `origin/main` at `1146bcdf` (latest migration `0107`). The plan is pushed alone first; the build follows on the same branch. No pull request from the builder.
**Plan gate:** removed by the owner (2026-10-31). Every recommended option below is adopted under the owner's standing rule; nothing here names a founder, legal or commercial value. The lead may overturn any decision in review.
**Decisions that bind (not reopened):** founder round 24 (2026-11-27): OD-W10-01 to OD-W10-05 A; lead-adopted OD-W10-06 to OD-W10-16 A (OD-W10-07 B), in particular OD-W10-06 A (the database holds the Railway variable's name only), OD-W10-08 A (no `/api/v1/ecosystem`), OD-W10-10 A (inbound changes only `ecosystem` state), OD-W10-11 A (no automatic degrade; value not named), OD-W10-12 A (closed keys, deny by default), OD-W10-13 A (the audited staff script, two factors and a recent sign-in for every action). ADR-0011, ADR-0012 (R8 to R12, R16, R17), ADR-0014. The FIX-ECO-001 section 7, FIX-ECO-003 section 7 and FIX-ECO-006 section 6 hand-offs are binding.

## 1. Facts checked on `main` at `1146bcdf`

| Step | Finding |
| --- | --- |
| Dependencies | FIX-ECO-001 (`0094_ecosystem-foundation.sql`, eight repositories, `aggregate_operations`), FIX-ECO-003 (pure operations, minted changes, `assertNoSecretDisclosure`, `credentialReferenceView`, the OD-W10-11 hook, `assertInboundAccepted`, `inboundEventKey`, `assertExternalProvenance`), FIX-ECO-006 (`@fixora/platform-integrations`: `PartnerPort.testConnection`, `fetchCatalogPage`, `checkEndpoint`, `resolveIntegrationSecret`, `OUTBOUND_DELIVERY_SETTINGS`, the ingress `integrationWebhookRoutes` with its `IntegrationWebhookRecorder`), FIX-ID-005, FIX-API-003/004, FIX-SEC-004 (`staffAccess`) are on `main` |
| Application layer | `domains/ecosystem/src/application/` holds only the G-ECO-DEL-1 held report; `contracts/application.ts` exports `createEcosystemWorker`; `apps/api` does not depend on `@fixora/domain-ecosystem`; no `ecosystem.*` permission exists |
| Repositories | No list read (partners, integrations, entitlements of a partner), no endpoint load or retirement, no test-result write, no operation expiry. `webhook_endpoints` is append only by trigger (`webhook_endpoints_append_only`) |
| Events | The eight Ecosystem events are in the canonical registry, but no payload contract or `@fixora/event-types` module exists for them (`packages/event-types/src` has none), so no outbox row can be validated yet |
| Retention | `ecosystem-aggregate-operation` is deferred, blocked by "FIX-ECO-002 (the expiry operation and its worker binding)"; FD-14 statement 8 gives 30 days |
| Route reach | `ARCH_ROUTE_SINGLE_APPLICATION` already refuses a module under `apps/*/src` that reaches two domains' `./application` entries unless it is `src/main.ts`, `src/bootstrap.ts`, `src/routes/index.ts` or test code; the new route and composition modules reach Ecosystem only |
| API spec section 18 | `GET /api/v1/manage/integrations`, `POST .../{id}/test`, `POST .../{id}/activate` only (A-5) |
| A secret-bearing message | `resolveIntegrationSecret` throws a `TypeError` naming the variable when its value is too short; this row never lets that message out (D-9) |
| Precedent | FIX-ENG-002 (runtime, permissions, pending `TransitionSink`, staff routes with `staffAccess`, `0063` seed) and FIX-ENG-004 (`createEngagementAggregateOperationRetention`, worker binding) |

Nothing stops the work. No ADR: no technology, vendor, boundary or deployable changes.

## 2. Specification section 24 decision list

| Item | For FIX-ECO-002 |
| --- | --- |
| aggregate | `Partner` (with organizations), `Integration` (with endpoints, credential references, the last test), `PartnerEntitlement`, `ExternalIdentifier`, `ExternalCatalogReference`, `SyncCheckpoint`, `WebhookDelivery` (read only) |
| command/query | Sections 3 and 4 |
| state transition | Only through the FIX-ECO-003 operations; every save takes their minted change |
| invariants | 1 the port only (D-6); 2 `assertExternalProvenance` on every mapping, sync and inbound record; 3 the ingress receipt marker plus the sync-order guards (D-11); 4 nothing here calls another domain; 5 D-9; 6 grant and revoke (D-8) |
| authorization | Route `access` before any transaction (ADR-0011 S5), deny by default; seven `platform_admin` keys (section 6) |
| policy | No `EvaluatePolicy`: OD-W10-11's hook refuses automation; staff commands pass `STAFF` |
| persistence owner | `ecosystem`; migrations `0114_identity-ecosystem-permissions.sql` (owner `customer-identity`) and `0115_ecosystem-application-columns.sql` (owner `ecosystem`), numbered at the merge with `main` (D-15) |
| sync dependencies | The partner adapter (`PartnerPort`), the secret environment (names only), DNS for the destination guard |
| published events | Handed to the transition seam in the command's transaction (D-12); FIX-ECO-004 writes the outbox rows |
| consumed events | None. The partner ingress is a webhook, not an event |
| idempotency | `Idempotency-Key` on every POST; an operation id claimed in `ecosystem.aggregate_operations`; `expected_version` on every integration and entitlement change (D-7) |
| audit | One `platform.audit_events` row per state-changing command and per inbound record, passed through `assertNoSecretDisclosure` (D-9) |
| failure behavior | Stable codes (section 5); ambiguity is recorded as `AMBIGUOUS` and never passes (D-6) |
| tests | Section 8 |

## 3. Commands (each runs in the request transaction; refusals propagate and roll back)

Order of every handler: the route authenticates and authorises; the command reads the actor from `request.actor`, loads, compares `expected_version`, claims the operation id, calls the FIX-ECO-003 rule, mutates through a minted change or a version-checked child write, hands the transition record to the seam and writes one audit row, all in one transaction.

| Command | Route (`/api/v1/manage`) | What it runs |
| --- | --- | --- |
| `CreatePartner` (section 7) | `POST /partners` | Partner (key in the webhook label format, display name) and up to 20 organizations; the partner id is the operation id; creation record `PARTNER_CREATED` |
| `CreateIntegration` (amendment) | `POST /integrations` | A `DRAFT` integration of a partner with an adapter label. Section 5 starts at `DRAFT` and no command of section 7 creates one |
| `RegisterWebhookEndpoint` (section 7) | `POST /integrations/{id}/webhook-endpoints` | Storage shape, then FIX-ECO-006 `checkEndpoint` (refusal: `INTEGRATION_ENDPOINT_REFUSED`, the guard's code only); child write under the version |
| `RetireWebhookEndpoint` (amendment; FIX-ECO-001 hand-off) | `POST /integrations/{id}/webhook-endpoints/{endpointId}/retire` | Writes `retired_at` once under the version (D-14). Refused while an unretired outbound reference names it |
| `RotateIntegrationCredential` (FIX-ECO-003 amendment) | `POST /integrations/{id}/credential-rotations` | Adds a reference (`purpose`, endpoint for outbound, `variable_name`) and/or retires one, under the version; on an operating integration the added name must resolve and the last unretired reference of a purpose cannot be retired (D-9) |
| `ConfigureIntegration` (section 7) | `POST /integrations/{id}/configure` | `configureIntegration` (`DRAFT`, `FAILED`, `DISABLED`); needs one unretired reference (`INTEGRATION_CREDENTIAL_REQUIRED`) |
| `TestIntegration` (section 7; retest by amendment) | `POST /integrations/{id}/test` | D-5, D-6: every unretired reference must resolve (`INTEGRATION_CREDENTIAL_UNRESOLVABLE`); the probe through the adapter; then `startIntegrationTest` and, unless `PASSED`, `failIntegrationTest`; the outcome is stored |
| `ActivateIntegration` (section 7) | `POST /integrations/{id}/activate` | `activateIntegration` with the stored answer of the last test (`TESTING` and `PASSED` only) |
| `DegradeIntegration`, `RecoverIntegration` (amendment) | `POST .../degrade`, `.../recover` | The health moves with actor `STAFF`; a reason code is audited |
| `DisableIntegration` (section 7) | `POST .../disable` | `disableIntegration` with `STAFF`; reason code audited |
| `GrantPartnerEntitlement`, `RevokePartnerEntitlement` (OD-W10-12 A) | `POST /partners/{id}/entitlements`, `.../{entitlementId}/revoke` | A closed key, a reason code and the granting staff member; revoke under `expected_version` |
| `MapExternalIdentifier` (section 7) | `POST /partners/{id}/external-identifiers` | Provenance asserted; a new mapping (`EXTERNAL_IDENTIFIER_MAPPED`) or a re-sync of the same mapping (strictly later sync time) |
| `SyncExternalCatalog` (section 7) | `POST /integrations/{id}/catalog-syncs` | One page from `fetchCatalogPage` at the stored checkpoint (operating integration only), each reference recorded with provenance, the checkpoint moved; an ambiguous page records nothing (`INTEGRATION_PARTNER_UNAVAILABLE`) |
| `RecordInboundWebhook` (section 7) | the FIX-ECO-006 ingress, system actor | D-11 |
| `DeliverWebhook` (section 7) | none | **Not built here** (D-13) |

## 4. Queries (purpose-built DTOs, each in its own transaction, each passed through `assertNoSecretDisclosure`)

| Query | Route (`/api/v1/manage`) |
| --- | --- |
| `ListPartners` (A-5) | `GET /partners?limit=&after=` (keyset, at most 50, `next_after`) |
| `GetPartner` | `GET /partners/{id}` (with organizations) |
| `GetPartnerEntitlements` | `GET /partners/{id}/entitlements` (current and revoked; staff ids are not returned) |
| `ResolveExternalIdentifier` | `GET /partners/{id}/external-identifiers?external_source=&external_id=` |
| `GetCatalogReference` | `GET /partners/{id}/catalog-references/{referenceId}` |
| `ListIntegrations` (A-5; API spec line 362) | `GET /integrations?partner_id=&limit=&after=` |
| `GetIntegrationStatus` | `GET /integrations/{id}`: state, version, last test, endpoints (id, URL, retirement), references through `credentialReferenceView` (never the variable name) |
| `GetWebhookDelivery` | `GET /integrations/{id}/webhook-deliveries/{deliveryId}` |

## 5. Error codes (stable; owner `FIX-ECO-002`; the `INTEGRATION_*` family)

`INTEGRATION_REQUEST_INVALID` (400, `details.fields`), `INTEGRATION_IDEMPOTENCY_MISMATCH` (409), `INTEGRATION_CREDENTIAL_REQUIRED` (422), `INTEGRATION_CREDENTIAL_UNRESOLVABLE` (422), `INTEGRATION_ENDPOINT_REFUSED` (422, `details.reason`: the guard's closed code), `INTEGRATION_ENDPOINT_IN_USE` (409), `INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND`, `INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND`, `INTEGRATION_CATALOG_REFERENCE_NOT_FOUND` (404), `INTEGRATION_ADAPTER_NOT_COMPOSED` (503, retryable: no adapter for the label in this deployable), `INTEGRATION_PARTNER_UNAVAILABLE` (503, retryable: a catalogue page failed or was ambiguous; nothing recorded). Reused: FIX-ECO-001's seven `ECOSYSTEM_*` and FIX-ECO-003's six rule refusals (`ECOSYSTEM_INVALID_STATE_TRANSITION`, `ECOSYSTEM_PRECONDITION_NOT_MET`, ...), `VERSION_CONFLICT`, and FIX-ECO-006's `INTEGRATION_WEBHOOK_NOT_ACCEPTED`. No message or `details` holds a URL, a variable name or an external id.

## 6. Permission keys (migration `0114_identity-ecosystem-permissions.sql`, owner `customer-identity`)

All platform keys (resource type null), held by `platform_admin` only (ADR-0012 R11, R12, until FIX-MGMT-001 settles OD-0012-3); no other role holds any (deny by default).

| Key | Routes |
| --- | --- |
| `ecosystem.partner.create` | create partner |
| `ecosystem.partner.read` | list partners, partner, entitlements, resolve identifier, catalogue reference |
| `ecosystem.integration.read` | list integrations, integration status, webhook delivery |
| `ecosystem.integration.configure` | create integration, configure, test, register and retire endpoint, rotate credential, catalogue sync |
| `ecosystem.integration.state.change` | activate, degrade, recover, disable |
| `ecosystem.entitlement.change` | grant, revoke |
| `ecosystem.external-identifier.map` | map external identifier |

## 7. Decision list

| ID | Decision | Adopted (recommended) | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-ENG-002 shape: `application/commands`, `queries`, `ports`, `runtime.ts`, `permissions.ts`, `contracts/application.ts` (`composeEcosystemApplication`), `apps/api/src/composition/ecosystem.ts`, `apps/api/src/routes/ecosystem.ts` (reaches Ecosystem only) | A transition service | FIX-MGMT-009 and the audited script use the routes |
| D-2 | Namespaces (A-7, OD-W10-08 A) | Staff routes under `/api/v1/manage/partners` and `/api/v1/manage/integrations` only; nothing under `/api/v1/ecosystem` | A partner pull API | |
| D-3 | Staff session rules (ADR-0014; OD-W10-13 A) | Every route: two factors and the staff session age (`staffAccess`). **Every mutation is a power action** (a sign-in within 15 minutes): OD-W10-13 A reads "a two-factor sign-in within the recent-sign-in window ... for every action"; the founder's ADR-0014 list does not name these, so the stricter rule is applied pending the owner's word (as FIX-ENG-002 D-10) | Recent sign-in on credentials and entitlements only | |
| D-4 | `CreateIntegration` and the amendment (A-5) | Added to section 7 with `RetireWebhookEndpoint`, `GrantPartnerEntitlement`, `RevokePartnerEntitlement` and the list queries, by a dated note (2026-12-01) in the domain specification and API spec section 18 | `ConfigureIntegration` creating the row (two meanings in one command) | |
| D-5 | Where the test answer lives | Expand migration `0115` adds `integrations.last_test_outcome` (`PASSED`, `REFUSED`, `AMBIGUOUS`) and `last_tested_at` (both or neither), written once per test under the version by a new repository write; `ActivateIntegration` reads it and passes `{ healthy: outcome === 'PASSED' }` to `activateIntegration`, so only a stored pass activates. Shown in `GetIntegrationStatus` | Re-probing at activation (two partner calls; a stale `TESTING` would need a pass anyway); reading `TESTING` itself as the pass (no evidence row) | FIX-ECO-004 `PartnerHealthCheck` may write the same columns |
| D-6 | `TestIntegration` (AC-3; Constitution section 23) | The probe runs in the request handler **before any row is written** (the one effect outside the transaction ADR-0011 S3 sanctions); its deadline is `OUTBOUND_DELIVERY_SETTINGS.timeoutMs` (FIX-ECO-006's named engineering setting). Classification: `{ healthy: true }` is `PASSED`; `{ healthy: false }` and `PROVIDER_REJECTED` are `REFUSED`; `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_UNAVAILABLE`, `PROVIDER_INVALID_RESPONSE`, a timeout, any other throw or shape are `AMBIGUOUS`. Then `startIntegrationTest` and, unless `PASSED`, `failIntegrationTest` (so an ambiguous probe ends `FAILED`, never `TESTING` or `ACTIVE`), and the outcome is stored. The call is answered 200 with the outcome in every case. No adapter composed for the label: `INTEGRATION_ADAPTER_NOT_COMPOSED`, nothing written. The probe is read-only, so an HTTP replay that re-runs it is harmless | Two transactions around the call (a crash would leave `TESTING` with no answer) | |
| D-7 | Idempotency and concurrency | `Idempotency-Key` on every POST (FIX-API-003); a fresh operation id per handler run claimed in `ecosystem.aggregate_operations` (another command under one id: `INTEGRATION_IDEMPOTENCY_MISMATCH`); the partner id is its operation id. `expected_version` (FIX-API-004) required on every integration mutation that moves the integration's version (state, endpoint, credential) and on revoke; `SyncExternalCatalog` is unversioned (it writes catalogue references and the checkpoint, never the integration row, so it reads no `expected_version`; the claimed operation id and the checkpoint guard it); every child write passes the version the command read (FIX-ECO-001 hand-off). Every POST opts in to `serializationRetries: 2` | Optional versions | |
| D-8 | Entitlements (OD-W10-12 A) | Closed keys (`ENTITLEMENT_KEYS`), opaque reason code, the granting or revoking staff member from `request.actor`; one current per key (`ECOSYSTEM_WRITE_CONFLICT`); revoke under the version. No entitlement is seeded | Free scopes | FIX-ECO-004 checks it at create and attempt |
| D-9 | Secrets (invariant 5; OD-W10-06 A; G-ECO-001-1) | A reference is resolved only as a variable name of the `INTEGRATION_SECRET_` format through `resolveIntegrationSecret`; the check answers resolvable or not, every thrown message is replaced by a fixed one, the value is never revealed. The name is never returned (`credentialReferenceView`), logged, audited or put in an error; every DTO, every audit `before`/`after` and every transition record passes `assertNoSecretDisclosure`. Response fields avoid the scanner's key words (`references`, not `credential_references`). A webhook endpoint's address can carry a partner token in its path, so every DTO and command answer (and so every stored idempotency replay) shows it redacted (D-10) | Showing the name to staff | |
| D-10 | Endpoint guard and address display | `checkEndpoint` with the system DNS resolver at registration (FIX-ECO-006 D-4); the transport checks again at send. The full address is stored for the transport only; every DTO and command answer shows `redactEndpointUrl`: the scheme and host (with any port) followed by `/…`, always, so the shape never tells whether a path exists (review round 1). User info, path, query and fragment never leave the domain; audit rows name only the endpoint id | Storage check only; a host-and-hash display (a hash of a short token can be brute-forced) | |
| D-11 | `RecordInboundWebhook` and its record (G-ECO-001-3; OD-W10-10 A) | **No new table.** The record of a verified inbound event is: the ingress receipt marker (deduplication by partner event id under `integrations.<partner>`; a replay never reaches the handler), the `ecosystem` row it changes (with provenance and Fixora's sync time) and one audit row `ecosystem.inbound-webhook.recorded` (partner, integration, event type, outcome; never the external id or the payload). `accepting` is true only when the partner's integration for the composed adapter operates (`assertInboundAccepted`). Two inbound types, closed: `external_identifier.synced` (moves an existing mapping's source version) and `catalog_reference.synced` (records a reference); anything else, a malformed body or an unknown mapping is recorded `REJECTED` with a closed reason and answered normally (no retry loop). No payload is stored (OD-W10-04, OD-W10-07). A recorded catalogue reference hands one creation record per reference, under its own id, to the transition seam (as `SyncExternalCatalog` does). **Departure from the FIX-ECO-003 hand-off:** `inboundStep` (the inbound-event key and receipt step) is not called, because the ingress receipt marker already deduplicates by partner event id before the handler runs; the recorder still derives the key (`inboundEventKey`) as a shape check | An inbound-event table with its own deferred class (stores a payload that may carry personal text) | FIX-VS-012 Part 2 composes it with the scripted partner |
| D-12 | Events (section 9) | The FIX-ENG-002 seam: `TransitionSink` with `PENDING_TRANSITION_SINK` (writes nothing) in the composition; every command hands its records to it inside its transaction. FIX-ECO-004 registers the eight payload contracts and replaces the sink with the outbox writer, so its change is one writer and a composition line | Writing outbox rows now (no payload contract exists; it would fix FIX-ECO-004's contract here) | FIX-ECO-004 |
| D-13 | `DeliverWebhook` | Not built: no delivery can exist until FIX-ECO-004's consumer creates one, its payload contract (A-4) and the attempt counter column are FIX-ECO-004's (FIX-ECO-006 hand-off). Recorded as a hand-off | A command with nothing to deliver | FIX-ECO-004 |
| D-14 | Endpoint retirement (FIX-ECO-001 hand-off) | `0115` adds `webhook_endpoints.retired_at` (written once, not before creation); the append-only trigger is replaced by a guard that fixes every other column and still refuses DELETE and TRUNCATE | A separate retirement table | |
| D-15 | Migration numbers | Placeholders `0110` and `0111` while building, renumbered to the next free numbers at the merge with `main` (file name and first header line; code and tests name them by slug): `0113_identity-ecosystem-permissions.sql` and `0114_ecosystem-application-columns.sql` (review round 1). While they were placeholders, local `db:validate` ran with a temporary contiguous rename, restored before committing | Picking a number | |
| D-16 | Retention (FIX-ECO-001 D-14, D-17 hand-off) | `ECOSYSTEM_AGGREGATE_OPERATION_RETENTION` exported from `./application`, bound in `apps/worker/src/bootstrap.ts`, the class turned `active` with `{ days: 30 }` (FD-14 statement 8) by one registry change; the domain retention test pins it active. The ten entity classes stay deferred (OD-W10-07 B) | | |
| D-17 | Adapters in `fixora-api` | The composition accepts a map of `PartnerPort` by adapter label; the bootstrap composes **none** (OD-W10-03 A: no real partner; the scripted partner is composed only outside Production by FIX-VS-012 Part 2), so in every deployed environment today the test and the sync refuse `INTEGRATION_ADAPTER_NOT_COMPOSED` and nothing reaches a network | Composing the scripted partner on Staging here | FIX-VS-012 Part 2 |

## 8. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| AC-1 authorization, idempotency, version, outbox seam in one transaction | `apps/api/src/routes/ecosystem.test.ts` (every route's permission key and power action against section 6, versioned or not per D-7); `apps/api/src/ecosystem-routes.integration.test.ts` (no credential: 401; a person without the keys: `AUTH_FORBIDDEN` on one route of each kind (list, create partner, list and create integration), not on every route; a stale sign-in refused on a mutation; replayed key; missing and stale version; redacted endpoint address); `application/commands/application.integration.test.ts` (claimed operation, mismatch, a failing sink rolls the change back) |
| AC-2 no secret or variable name in a response, log, audit row or record | `application.integration` (responses, audit rows and captured logs scanned for the name and `INTEGRATION_SECRET_`); `application.test.ts` (DTO key allow-lists); route test (response bodies) |
| AC-3 `TestIntegration` against the scripted partner: success, refusal, ambiguity | `application.integration` (healthy, unhealthy, refusal, timeout, lost answer, slow past the deadline: `PASSED`/`REFUSED`/`AMBIGUOUS`; only `PASSED` activates) |
| AC-4 an inbound replay changes nothing | `apps/api/src/ecosystem-inbound.integration.test.ts` (the real ingress with the scripted partner's signed callback: first applied, replay `duplicate`, rows and audit count unchanged; a disabled integration refused with no marker) |
| AC-5 OpenAPI and manifest match the routes | `pnpm contracts:validate`, `api.contract.test.ts`, `staff-routes.test.ts`, `workspace:validate` |
| Hand-off: retention class active | `domains/ecosystem` `retention.test.ts`; `platform/retention` registry contract test; worker `bindings.test.ts` |
| Hand-off: rotation and retirement under the version | `application.integration` |
| Seed census | `customer-identity` seeds suite, `authorization-matrix` and `home-permissions` pins |

## 9. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W10-11 (value open) | No automatic health move | Only staff routes degrade, recover, disable |
| OD-W10-03 A | No real partner | No adapter composed (D-17) |
| OD-W10-07 B | Entity retention deferred | Ten classes deferred; only the key class activates (FD-14 statement 8 decides it) |
| OD-W10-13 A, ADR-0014 power-action list | The founder's list does not name these routes | Every mutation requires the recent sign-in (D-3), for the owner to ratify |
| OD-W10-14 A | Staff list of failed items | FIX-ECO-004/005 (no delivery fails before FIX-ECO-004) |
| OD-0012-3 | Which staff role holds the keys | `platform_admin` only |

Nothing is invented.

## 10. Hand-offs

- **FIX-ECO-004:** register the eight payload contracts and replace `PENDING_TRANSITION_SINK` with the outbox writer (D-12; the record map `aggregate:operation -> event` is in `transition-sink.ts`); build `DeliverWebhook` with the attempt counter (D-13); `PartnerHealthCheck` records into the D-5 columns and still moves nothing (OD-W10-11); `CatalogSync` reuses `SyncExternalCatalog`.
- **FIX-ECO-005:** the authorization and failure battery over the 23 routes and the inbound recorder.
- **FIX-MGMT-009:** the screen over these routes; secrets never shown (the API never returns them).
- **FIX-VS-012 Part 2:** compose the scripted partner and the inbound recorder on Staging with owner-set `INTEGRATION_SECRET_*` variables.
- **The merge step:** the placeholders `0110` and `0111` were renumbered to `0113` and `0114` at the merge with `main` (D-15).

## 11. Completion record

Recorded at the end of the build, 2026-12-01, on branch `claude/project-thread-y6omkn`.

### 11.1 Files changed

- **Ecosystem domain.** `src/application/commands/` (runtime, partner and integration commands, partner calls, the inbound recorder, permissions, errors), `src/application/queries/` (queries and DTOs), `src/contracts/application.ts` (27 exports), repository writes for the test answer, endpoint retirement and the paged lists, `manifest.yaml` (seven commands, two queries), `README.md`.
- **Migrations (D-15; placeholders `0110` and `0111` at build time, renumbered at the merge with `main`).** `platform/database/migrations/0114_identity-ecosystem-permissions.sql` (seven keys linked to `platform_admin`) and `0115_ecosystem-application-columns.sql` (`last_test_outcome`, `last_tested_at`, `retired_at`, the endpoint guard). They took the next free numbers on `main` (which ended at `0112`).
- **Platform.** `platform/retention/src/registry.ts` (`ecosystem-aggregate-operation` active, 30 days, D-16); `platform/events/src/actors.ts` and `contracts/schemas/system-actors.json` (the `ecosystem.inbound-webhook` system actor); `platform/database/src/testing.ts`.
- **Worker.** `apps/worker/src/bootstrap.ts` binds `ECOSYSTEM_AGGREGATE_OPERATION_RETENTION`.
- **API.** `apps/api/src/composition/ecosystem.ts`, `apps/api/src/routes/ecosystem.ts` (23 staff routes), `routes/index.ts`, `bootstrap.ts`, the three test harnesses.
- **Contracts.** 23 operations and their schemas in `contracts/api/openapi.yaml`; regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*`.
- **Docs.** The FIX-ECO-002 amendments to `docs/04-domains/13-ecosystem.md` and `docs/05-platform/api-contract-specification.md`.

### 11.2 Pins moved

`apps/api/src/pins/routes.txt` and `staff-routes.txt` (regenerated); `POWER_ACTIONS` in `staff-routes.test.ts` (15 ecosystem mutations); customer-identity `pins/permission-keys.txt` and `pins/role-permission-links.txt`; the ecosystem public-contract, boundary-scan, transaction-required, secret-scan, secret-columns, erasure-held and retention pins; the retention registry, window and expiry-job pins; the worker bindings, deferred-retention and bootstrap pins (10 retention batches); the authorization-matrix and home-permissions declared-key sets.

### 11.3 Validation

Run against the local `fixora_test` database, whose `DATABASE_URL` needs the role's password (the brief's URL had none) and the Redis variables from the brief. Steps that read the migration set ran with the placeholders temporarily renamed to `0108` and `0109`, then restored.

| Check | Result |
| --- | --- |
| `pnpm format:check` | pass |
| `pnpm lint` (with workspace:validate and secrets:scan over 5117 files) | exit 0 |
| `pnpm typecheck` | 99 of 99 packages |
| `pnpm test` (turbo) | every package passes except `platform-database` (4 tests), which fails only on the 0110/0111 numbering gap; with the temporary rename, 407 of 407 |
| `domains/ecosystem` unit | 294 pass |
| `apps/api` unit | 852 pass |
| `test:architecture` | 36 pass |
| `pnpm contracts:validate` | OK, 334 operations |
| `pnpm db:validate` (renamed) | OK, 109 migrations (0001..0109) |
| ecosystem `test:integration` | 8 files, 71 tests pass (22 new in `application.integration.test.ts`) |
| `apps/api` `test:integration` | 104 files: 944 pass, 1 todo, 1 fail (see below); the new `ecosystem-routes` (6) and `ecosystem-inbound` (3) suites pass |
| `apps/worker`, `platform/retention`, `domains/customer-identity` `test:integration` | 94, 11 and 348 pass |
| workspace script tests | 1531 pass, 2 fail (see below) |

Known failures, none caused by this change:

- **`vertical-slice.integration.test.ts` AC-12.** The test treats the database password as a forbidden value. The local password `fixora` is a substring of the service name `fixora-api` in every log line. With a URL that has no password (the CI form), the needle is not added.
- **`progress-metrics` (`MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-ECO-002`).** The branch has FIX-ECO-002 commits while the status is READY. Under the brief, the lead sets the status.
- **railway-spend "a report that cannot be written is a refusal".** This is environmental: the container runs as root, so file permissions do not refuse the write.

### 11.4 Break-by-hand record

Each rule was broken by hand, the named test failed, and the code was restored. The test passed again after the restore.

| Rule | Break | Failing test |
| --- | --- | --- |
| D-6: ambiguity is never a pass | the probe's catch branch returns `PASSED` | `application.test.ts`: "the outcome is unknown", "the partner is unavailable", "any other throw" |
| D-9: a reference DTO never carries the variable name | `toReferenceDto` adds `variable_name` | `application.test.ts`: "the status DTO shows references by purpose, never the variable name" |
| D-3: every mutation needs a recent sign-in | `powerAction: false` on the ecosystem routes | `staff-routes.test.ts`: "exactly the founder power actions declare a recent sign-in" |
| D-7: one operation id for another command is refused | the `INTEGRATION_IDEMPOTENCY_MISMATCH` check disabled | `application.integration.test.ts`: AC-2 |
| D-12: the transition seam is in the transaction | `handOver` swallows the sink's error | `application.integration.test.ts`: "a failing transition seam rolls the whole command back" |
| D-11: a disabled integration refuses inbound retryably | `accepting` always answers true (with a rebuilt dist) | `ecosystem-inbound.integration.test.ts`: "a disabled integration refuses the delivery retryably" (409, not 503) |

### 11.5 Open

- Done in review round 1: `0110` and `0111` renumbered to `0113` and `0114` (D-15).
- Review round 1 (the lead's instruction): the status is DONE, the Wave 10 ledger row reads `completed by pull request #565 on 2026-12-01`, and `reconcile.mjs --sync --pr 565` has run.
- The open decisions in section 9 stand as recorded.

### 11.6 Review round 1

**Ratified by the lead.** D-12: AC-1's outbox row is read as the transition-seam hand-over in the same transaction. The outbox writer belongs to FIX-ECO-004, as in FIX-ENG-002 and FIX-ENG-004.

**Fixes.** Each fix has a test that fails when its rule is broken.

1. **Catalogue hand-over.** `SyncExternalCatalog` hands over one `ExternalCatalogReference` creation record per reference it writes, under that reference's own id. It hands over nothing for unchanged references. Before, it handed over a single record under the checkpoint's id. An inbound `catalog_reference.synced` that writes a reference hands over the same record (D-11).
2. **Last-reference guard.** `RotateIntegrationCredential` counts the last reference per purpose and per webhook endpoint. A replacement counts only for its own endpoint.
3. **Redacted addresses.** Endpoint addresses are answered redacted (`redactEndpointUrl`, D-10). This covers DTOs, command answers and so the idempotency replays. The OpenAPI field is documented accordingly.
4. **Sync audit row.** The external-identifier sync audit row records `last_synced_at` before and after.
5. **Route table test.** `apps/api/src/routes/ecosystem.test.ts` pins every route's permission key, power action and versioning against section 6. The section 8 claim is corrected: the route integration test refuses one route of each kind, not every route.
6. **Unversioned sync.** D-7 and the API spec amendment now say the catalogue sync is unversioned.
7. **Smaller fixes.**
   - The inbound recorder pages through every integration of the partner.
   - `0115` checks that `retired_at` is finite, and also `last_tested_at`.
   - The application-entry export test has a 30-second timeout. Under a full workspace run, the dynamic import outlasted the 5-second default.
8. **D-11 departure.** The FIX-ECO-003 hand-off asked for `inboundStep`, which is not called; D-11 now records this departure.

**Merge with `main`.** The first merge was with `main` at `89ebb611`; a second merge took in `8c8153fa` (FIX-HO-019, no shared file but the report's computed lines, resolved by `reconcile.mjs --sync`).

- Conflicts were resolved in four files:
  - `apps/worker/src/bootstrap.ts`;
  - `platform/retention/src/registry.contract.test.ts` (the growth key is deferred, the ecosystem key active);
  - `apps/api/src/home-permissions.integration.test.ts`;
  - the API spec, where both amendments are kept.
- The migrations took `0113` and `0114`, then `0114` and `0115` at the final merge with `main` (#567 took `0113` and registry version 36).
- The system actor takes registry version 37 (`main` is at 36 after #567).
- The contracts were regenerated, and their output equals the merged files.

**Hand-broken rules.** Each was broken, its test failed, and the code was restored.

| Rule | Break | Failing test |
| --- | --- | --- |
| Catalogue hand-over per reference | hand over only the first record | `application.integration`: "catalogue sync: …" |
| Inbound catalogue hand-over | return `APPLIED` before handing over | `application.integration`: "D-11: the inbound recorder …" |
| Last reference per endpoint | count per purpose only | `application.integration`: "rotation: the last signing reference is counted per webhook endpoint …" |
| Redacted address | `toEndpointDto` returns the stored URL | `application.test.ts`: the status DTO; `application.integration`: "endpoints: …" |
| Sync audit times | `before: null` | `application.integration`: "invariant 2: …" |
| Inbound paging | stop after the first full page | `application.test.ts`: "an operating integration past the first page of 100 is found …" |
| Finite retirement | `isfinite` removed from `0115` | `application.integration`: "endpoints: …" (constraint) |
| Route permissions | `syncExternalCatalog` given the read key | `routes/ecosystem.test.ts`: "each of the 23 routes authorises exactly the key …" |

**Checks after the merge**

| Check | Result |
| --- | --- |
| `pnpm format:check`, `pnpm lint` (secrets scan over 5240 files) | pass |
| `pnpm typecheck` | 100 of 100 |
| turbo `test` | 95 of 95 tasks |
| Package counts | ecosystem 300, api 1476, worker 120, retention 82, database 407 |
| workspace script tests | 1563 of 1564 (the known root-permission railway-spend test) |
| `test:architecture` | 36 |
| `pnpm contracts:validate` | OK, 341 operations |
| `pnpm db:validate` | OK, 114 migrations (0001..0114) |
| ecosystem `test:integration` | 72 |
| apps/api ecosystem, inbound, webhook, authorization-matrix and home-permissions suites | 29 |
| worker bootstrap, identity seeds | 7, 6 |
| `progress-metrics --check` | OK, 187 DONE of 255 (after the second merge) |
| `progress-site:build` | OK |
