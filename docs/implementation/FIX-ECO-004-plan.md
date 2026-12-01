# FIX-ECO-004 - Implementation Record (Ecosystem: canonical events and consumers)

**Requirement:** `docs/requirements/wave-10/FIX-ECO-004.md` (READY). Wave 10, sequence 05 of 8, P0, owner `ecosystem`. Review tier **HIGH** (operating model section 13.3): the outbound path to an external provider (the partner webhook delivery and its retry), the first producer of `FAILED_FINAL` and of the OD-W10-14 fallback, new system actors, and an expand migration on two existing check constraints.
**Branch:** built on `local/eco004` from `claude/project-thread-y6omkn` at `615569ff` (FIX-ECO-002, pull request #565, latest migration `0114`, system-actor registry version 36). Not pushed; the lead moves the commits onto the real branch after #565 merges. No pull request from the builder.
**Plan gate:** removed by the owner (2026-10-31). Every recommended option below is adopted under the owner's standing rule; nothing here names a founder, legal or commercial value. The lead may overturn any decision in review.
**Decisions that bind (not reopened):** founder round 24 (2026-11-27): OD-W10-03 A (scripted partner only), OD-W10-04 A (nothing about homeowners, homes or jobs leaves; only Ecosystem's own health events and a test event, partner ids only), OD-W10-05 A (nothing from a partner enters a home record); lead-adopted OD-W10-09 A (signed, idempotent delivery id, ambiguity never acknowledged, FIX-ECO-006's named settings), OD-W10-11 A (no automatic degrade; value not named), OD-W10-12 A (closed keys, deny by default), OD-W10-14 A (a staff list of items needing a person; each resolution a governed, audited command), OD-W10-16 A (in `fixora-worker`, own queues, per-integration concurrency and timeouts). The FIX-ECO-001 section 7 item 2, FIX-ECO-003 section 7, FIX-ECO-006 section 6 and FIX-ECO-002 section 10 hand-offs are binding.

## 1. Facts checked on the branch at `615569ff`

| Step | Finding |
| --- | --- |
| Registry | The eight Ecosystem events are `pending` in `contracts/events/registry.json` (no schema, no `@fixora/event-types` module). Catalog section 23: "Integration events include partner/integration IDs and health/sync status, not secrets" |
| Transition seam | `PENDING_TRANSITION_SINK` composed by default; `EVENT_OF_RECORD` maps eleven `aggregate:operation` keys and holds no `WebhookDelivery` key (no delivery move existed). Every command hands its records to the sink inside its transaction (`handOver`) |
| Delivery rules (FIX-ECO-003) | `assertDeliveryCreatable`, `deliveryCreateStep`, `assertAttemptPermitted` (the gate before the call), `dispatchDelivery`/`resendDelivery` (recording, never gated), `deliveryAnswerStep`, `refuseDeliveryBeforeSend`/`abandonDelivery` (pre-send, `NOT_DELIVERABLE` only with refusing facts), every `FAILED_FINAL` record carries `escalate: true` and its reason |
| Repositories | `createDeliveryForEvent` is idempotent on `webhook_deliveries_event_key` (`ON CONFLICT DO NOTHING`); `findCurrentEntitlement` reads without a lock; no attempt counter, next-attempt time or payload column; `webhook_deliveries` stores no payload |
| Transport (FIX-ECO-006) | `PartnerPort.deliver(request, context)` answers a `DeliveryOutcome` and never throws for a partner failure; `OUTBOUND_DELIVERY_SETTINGS` = timeout 10 s, 6 attempts, backoff 1 min, 5 min, 30 min, 2 h, 6 h (`backoffMs[attemptsMade - 1]`); keyrings from `createKeyring` over `resolveIntegrationSecret`; the scripted partner is the only adapter |
| Worker | One BullMQ consumer runner on `core-jobs` (every consumer); one scheduler (`platform.scheduled_jobs` leases, one loop per job). No adapter composed anywhere (FIX-ECO-002 D-17) |
| Queues | `QUEUE_NAMES` = four physical queues (Initial Deployment Specification section 16, which places "Integration retry" in `core-jobs`); OD-W10-16 A (founder level) asks for the integration jobs in their own queues |
| Check constraints | `partner_entitlements_entitlement_key_check` and `webhook_deliveries_event_type_check` admit the eight events only (G-ECO-001-2) |
| Precedent | FIX-ENG-004: outbox writer replacing the pending sink, payload schemas in `contracts/events/<domain>`, registry activation, consumers and jobs composed in `apps/worker`, system actors appended, flags for a person |

Nothing stops the work. **No ADR:** no technology, vendor, deployable or boundary changes; no new BullMQ queue (D-13).

## 2. Specification section 24 decision list

| Item | For FIX-ECO-004 |
| --- | --- |
| aggregate | `WebhookDelivery` (created, attempted, answered); `Integration`, `PartnerEntitlement` read; new `AttentionItem` (the OD-W10-14 flag) |
| command/query | `DeliverWebhook` (section 7) built as the first attempt; the `WebhookDeliveryRetry` step; no new staff command or query (D-15) |
| state transition | Only through FIX-ECO-003 operations: `dispatchDelivery`, `resendDelivery`, `acknowledgeDelivery`, `scheduleDeliveryRetry`, `failDelivery`, `refuseDeliveryBeforeSend`, `abandonDelivery`. No integration move (OD-W10-11) |
| invariants | 1 the port only; 3 one delivery per event per endpoint, the same delivery id on every attempt; 4 no partner call in a consumer or a core job, the integration lane apart (D-13); 5 no secret or variable name in a payload, record, log or audit row; 6 entitlement current at creation (read `FOR SHARE`) and at every attempt |
| authorization | No route. Consumers and jobs act as their own registered system actors (ADR-0012 R4) |
| policy | No policy evaluated: the retry count, backoff and timeout are FIX-ECO-006's named engineering settings; the OD-W10-11 hook stays closed |
| persistence owner | `ecosystem`; migration `0115_ecosystem-deliveries-and-attention.sql` (placeholder number) |
| sync dependencies | The partner adapter (`PartnerPort`), the secret environment (names only), DNS for the destination guard |
| published events | The eight (section 3) |
| consumed events | The three integration-health events, delivered to entitled partners (section 4) |
| idempotency | Consumer marker plus `webhook_deliveries_event_key`; the delivery id; version compare-and-set on every save; scheduler leases; one open attention item per kind and subject |
| audit | One audit row per delivery move into `FAILED_FINAL` and per attention item raised; none per routine attempt (the delivery row and its event are the record) |
| failure behavior | Section 7 |
| tests | Section 9 |

## 3. Events published (eight, version 1)

Identity `fixora.ecosystem.<fact>`, producer `ecosystem`, `market_id` `null` (no market), `causation_id` `null` in the builder (the outbox takes the consumed event from the unit of work), `occurred_at` the saved row's instant. Payloads are strict (`additionalProperties: false`, every field required, nullable where stated): uuids, closed codes and instants. **Never** a secret, a variable name, an endpoint address, an external id, a display name, a reason code typed by staff, or a user, household, property or work-order identifier. All eight are **INTERNAL**, retention class `delivered-outbox-event`.

| Event | Announced by (`aggregate:operation`) | Payload |
| --- | --- | --- |
| `PARTNER_CREATED` | `Partner:createPartner` | partner_id, created_at |
| `INTEGRATION_CONFIGURED` | `Integration:configureIntegration` | integration_id, partner_id, previous_state (`DRAFT`, `FAILED`, `DISABLED`), configured_at |
| `INTEGRATION_ACTIVATED` | `Integration:activateIntegration` | integration_id, partner_id, activated_at |
| `INTEGRATION_DEGRADED` | `Integration:degradeIntegration` | integration_id, partner_id, actor_kind (`STAFF`, `AUTOMATION`), degraded_at |
| `INTEGRATION_DISABLED` | `Integration:disableIntegration` | integration_id, partner_id, previous_state (`ACTIVE`, `DEGRADED`), disabled_at |
| `EXTERNAL_IDENTIFIER_MAPPED` | `ExternalIdentifier:mapExternalIdentifier` | external_identifier_id, partner_id, subject_type, partner_organization_id (or null), mapped_at |
| `EXTERNAL_CATALOG_SYNCED` | `ExternalCatalogReference:syncExternalCatalog` | catalog_reference_id, partner_id, last_synced_at |
| `WEBHOOK_DELIVERY_FAILED` | `WebhookDelivery:failDelivery`, `refuseDeliveryBeforeSend`, `abandonDelivery` | webhook_delivery_id, partner_id, integration_id, event_type (an exposable key), final_reason (the six `DELIVERY_FINAL_REASONS`), attempts_made, escalate (`true`), failed_at |

**Records with no event** (`NO_EVENT`; section 9 names none and none is invented): `Integration:createIntegration`, `startIntegrationTest`, `failIntegrationTest`, `recoverIntegration`; `WebhookDelivery:dispatchDelivery`, `resendDelivery`, `acknowledgeDelivery`, `scheduleDeliveryRetry`. A record absent from the table is a `TypeError` (unchanged rule).

## 4. Exposed events (A-3), the test event and the partner contract (A-4)

**Exposed (G-ECO-001-2, under OD-W10-04 A):** the integration-health subset is `INTEGRATION_ACTIVATED`, `INTEGRATION_DEGRADED`, `INTEGRATION_DISABLED` (the moves of an integration's operating status). Not exposed: `PARTNER_CREATED`, `INTEGRATION_CONFIGURED`, `EXTERNAL_IDENTIFIER_MAPPED`, `EXTERNAL_CATALOG_SYNCED` (not health), and `WEBHOOK_DELIVERY_FAILED` (a failed delivery to a partner would announce itself to the same partner: a loop). The test event type is **`WEBHOOK_TEST`**, admitted by the expand migration on both check constraints and by the closed lists; it is a partner-contract event only, never canonical (nothing in Fixora consumes it, so it never enters the outbox). `EXPOSABLE_EVENT_KEYS` = the three plus `WEBHOOK_TEST`; a pure rule refuses any other key at delivery creation even if an entitlement for it exists.

A health event goes **only to its own partner** (the payload's `partner_id`): to every unretired endpoint of every operating (`ACTIVE`, `DEGRADED`) integration of that partner, never to another partner.

**The partner contract, version 1** (`contracts/partner-webhooks/partner-webhook.v1.schema.json`, with examples): the signed body is
`{ contract: "fixora.partner-webhook", contract_version: 1, delivery_id, event_id, event_type, occurred_at, data }`, where `event_type` is the exposable key and `data` is the allow-listed copy of the internal payload of that event's version 1 (uuids, closed codes, instants). Versioning: the partner contract has its own version, independent of the internal envelope and payload versions; each partner version maps from a named internal `(event type, version)` pair, so an internal v2 changes nothing a partner sees until a partner v2 is written. A new partner version (or a new exposed type) is a plan decision of the requirement that adds it, recorded in API spec section 23, with OD-W10-04 re-opened for any type outside the health subset. Body bytes are `JSON.stringify` of the stored body; the same bytes are signed on every attempt of a delivery.

**G-ECO-DEL-1 (stored payloads).** Each delivery stores its partner body (`webhook_deliveries.payload`), because the retry must resend the same body and the event row is the platform's. **It cannot carry personal text:** the body is built only from a registered payload whose schema admits uuids, closed enums, integers, booleans and instants (no free string; a contract test walks every schema and fails on any other string), by an allow-list builder that copies named fields only, and is refused before insert unless every string is a uuid, an instant or a member of a closed list (`assertPartnerBody`). No user, household, property or work-order identifier exists in any Ecosystem payload. The attention item (D-14) holds uuids and closed codes only. So the held report stays sufficient and no ADR-0017 participant is needed; the report lists the new table automatically through its retention class.

## 5. The delivery consumer

Three consumers, `ecosystem.deliver-integration-activated`, `-degraded`, `-disabled`, each of one health event version 1, run by the worker's router inside `consumeOnce` as their own registered system actor, on `core-jobs`. In the consumer's transaction:

1. Read the partner's current entitlement for the key **`FOR SHARE`** (a new repository read, `findCurrentEntitlement(..., { lock: 'share' })`), so a concurrent revocation either committed first (the row is no longer current) or waits for this transaction (the FIX-ECO-001 hand-off). None: `skipped`, nothing written (deny by default).
2. For each operating integration of the partner and each unretired endpoint: `assertDeliveryCreatable` with that entitlement, build the partner body, `createDeliveryForEvent` (`PENDING`, the body, the entitlement id). A duplicate event (marker deleted, redelivery) creates nothing new (`webhook_deliveries_event_key`).
3. **No partner call** in the consumer (invariant 4): sending is the integration lane's (D-13).

## 6. The jobs (specification section 16) and `DeliverWebhook`

All run in `fixora-worker`'s **integration lane** (D-13), as their own system actors, each in its own scheduler job with a lease, never in `core-jobs`. Settings are engineering settings of the deployable (`ECOSYSTEM_JOB_SETTINGS`), not founder values.

| Job | What | Idempotency | Retry, timeout, backoff | Terminal failure | OD-W10-14 fallback |
| --- | --- | --- | --- | --- | --- |
| `DeliverWebhook` (command; runner job `ecosystem-deliver-webhook`) | First attempt of each `PENDING` delivery | The delivery id (signed, the receiver deduplicates); compare-and-set on the version read at the gate; one runner per job (lease) | One attempt per run per delivery, under the transport deadline (`timeoutMs`) and a lane deadline; answer stepped by `deliveryAnswerStep` | `FAILED_FINAL` on a definite refusal, a pre-send refusal or an unconfigured retry | Attention item `DELIVERY_FAILED_FINAL`, audit row, `WEBHOOK_DELIVERY_FAILED` (escalate) |
| `WebhookDeliveryRetry` (`ecosystem-webhook-delivery-retry`) | Each `RETRYING` delivery whose `next_attempt_at` has passed: gate, `resendDelivery`, answer | As above; `next_attempt_at` set from `backoffMs[attempts_made - 1]` in the answer's transaction | `maxAttempts` 6 counts every attempt; ambiguity retried with the same id | `RETRY_BUDGET_EXHAUSTED`, `PARTNER_REJECTED`, pre-send refusal (`abandonDelivery`) | As above |
| `PartnerHealthCheck` (`ecosystem-partner-health-check`) | Probes each operating integration with a composed adapter through `testConnection` | Read-only probe; one open item per integration | Per-integration deadline; next run | A non-pass (`REFUSED`, `AMBIGUOUS`) is recorded; **no state move** (OD-W10-11: the hook stays closed) | `PARTNER_HEALTH_CHECK_FAILED` |
| `IntegrationSync` (`ecosystem-integration-sync`) | Checks each operating integration's composition against the runtime: adapter composed, every unretired credential reference resolvable, every unretired endpoint passes the destination guard | No write except one open item per integration and reason | Next run | A finding is recorded; nothing moves | `INTEGRATION_SYNC_FAILED` (`ADAPTER_NOT_COMPOSED`, `CREDENTIAL_UNRESOLVABLE`, `ENDPOINT_REFUSED`) |
| `CatalogSync` (`ecosystem-catalog-sync`) | Continues each catalogue feed a staff `SyncExternalCatalog` started (a `sync_checkpoints` row) one page per run per integration, through the same rule (scripted partner only; references only, OD-W10-05 A) | The checkpoint (strictly later sync time); unchanged references not rewritten; a run-derived operation id | An unusable page records nothing and is retried next run | Retried; repeated unavailability is visible in the run summary and the item | `CATALOG_SYNC_FAILED` (`PARTNER_UNAVAILABLE`) |
| `ExternalIdentifierReconciliation` (`ecosystem-external-identifier-reconciliation`) | Finds a Fixora subject (the partner or one organization) mapped by two or more external ids of one source: two partner records claim one Fixora record | One open item per identifier and reason | Next run | A difference is recorded; nothing is changed | `IDENTIFIER_RECONCILIATION_DIFFERENCE` (`SUBJECT_MAPPED_TWICE`) |

**The D-4 order of one attempt** (FIX-ECO-003): transaction 1 reads the delivery, its integration, entitlement, endpoint and outbound references and runs `assertAttemptPermitted`; a refusal ends the delivery there (`refuseDeliveryBeforeSend` / `abandonDelivery`, `NOT_DELIVERABLE`, with the refusing facts). Outside any transaction: the keyring from the endpoint's unretired `OUTBOUND_SIGNING` references, the call through `PartnerPort.deliver` with the delivery id and the stored body. Transaction 2 re-reads the delivery at the version read (a change is a `VERSION_CONFLICT`, nothing recorded), then: a pre-send refusal ends it without `SENT` and counts no attempt; any other outcome records the attempt (`dispatchDelivery` / `resendDelivery`, **never gated**), increments `attempts_made`, and applies `deliveryAnswerStep`. A crash between the call and transaction 2 leaves the delivery where it was; the next run resends with the same id.

## 7. Decisions

| ID | Decision | Adopted (recommended) | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Event identity and payloads | Section 3; strict; INTERNAL; ids, closed codes, instants only | A display name or adapter label in the payload (free text a partner could receive) |
| D-2 | Outbox writer | `createOutboxTransitionSink` reads the saved rows in the command's transaction through this domain's repositories and appends the event the record names; a failing append is never caught (the change rolls back). The delivery records are added to `EVENT_OF_RECORD` | Events built inside each command |
| D-3 | Outbox required | `composeEcosystemApplication` takes a **required** `outbox` (a `TypeError` otherwise) unless a test passes its own `transitions`; `fixora-api`, the worker and the test stubs pass one; `transitionSinkKind` pins `OUTBOX`; `PENDING_TRANSITION_SINK` stays exported for tests (FIX-ENG-004 D-3) | An optional outbox |
| D-4 | Exposed list (A-3; G-ECO-001-2) | Health subset `INTEGRATION_ACTIVATED`, `INTEGRATION_DEGRADED`, `INTEGRATION_DISABLED`; test event `WEBHOOK_TEST`; only to the event's own partner (section 4) | `WEBHOOK_DELIVERY_FAILED` exposed (a loop); `INTEGRATION_CONFIGURED` (configuration, not health) |
| D-5 | Test event producer | `WEBHOOK_TEST` is admitted (migration, vocabularies, exposable list) but **no producer is built**: no source names the staff action that sends a test delivery, and the requirement allows no route. Handed to FIX-MGMT-009 (with the route and a section 7 amendment); FIX-VS-012 Part 1 proves delivery with a health event | A canonical `WEBHOOK_TEST` event (other domains could consume a test); a route here (the requirement says no HTTP route) |
| D-6 | Partner contract (A-4) | Section 4: own version, allow-listed `data`, schema in `contracts/partner-webhooks/` | Sending the internal envelope (API spec section 23: "not internal database rows"; couples partners to internal versions) |
| D-7 | Stored body (G-ECO-DEL-1) | `webhook_deliveries.payload` (jsonb object, at most the transport's request cap), written once at creation, fixed by the identity guard; cannot carry personal text (section 4) | Rebuilding at send from the platform outbox (another schema's table) |
| D-8 | Entitlement at creation (FIX-ECO-001 hand-off) | Read `FOR SHARE` in the consumer's transaction, `assertDeliveryCreatable`, then create; the attempt gate re-reads it (a revocation stops the next attempt) | Read by version (a stale version could pass a revoked row read earlier) |
| D-9 | Attempt counter (FIX-ECO-006 hand-off) | Expand: `attempts_made` (integer, 0 up), `last_attempted_at`, `next_attempt_at` (set only while `RETRYING`); written by one repository write under the version, never with the state | Counting attempts in audit rows |
| D-10 | Retry settings | `OUTBOUND_DELIVERY_SETTINGS` of FIX-ECO-006 (OD-W10-09 A; named engineering settings): `maxAttempts` 6, backoff by index, timeout 10 s; read through `readRetrySettings`, so a malformed setting means no retry | A new setting here |
| D-11 | A retired endpoint or an absent adapter | A retired endpoint ends the delivery before sending (`DESTINATION_REFUSED`, flagged): the destination is no longer registered. No adapter composed for the integration: the delivery is left as it is and counted `deferred` (a deploy may compose it); `IntegrationSync` flags `ADAPTER_NOT_COMPOSED` | Failing every delivery while no adapter is composed (every environment today) |
| D-12 | An unexpected adapter answer | A throw from `deliver`, a missed lane deadline or a shape the classifier does not know is `AMBIGUOUS` (the attempt may have reached the partner): recorded as an attempt and retried with the same id, never acknowledged | Treating a throw as not sent |
| D-13 | Where the jobs run (OD-W10-16 A) | **The integration lane:** a second scheduler in `fixora-worker`, its own loop beside the core scheduler, running only the six Ecosystem jobs. The durable queue of each integration is its rows (`webhook_deliveries` due for an attempt, PostgreSQL being authoritative); each run groups the due work by integration and runs integrations side by side (at most `integrationsInParallel` = 4) with **one call in flight per integration** (`perIntegrationConcurrency` = 1) and the transport deadline per call, so a slow or down partner holds only its own lane. No partner call runs in a consumer or a core job; the core scheduler's job list holds no Ecosystem job (pinned) | A fifth BullMQ queue `integrations` (Redis is non-authoritative, so the rows would still be the queue and a sweep would still be needed; it amends Initial Deployment Specification section 16); the core scheduler |
| D-14 | OD-W10-14 fallback: the flag | New table `ecosystem.attention_items` (`AttentionItem`): kind (closed: `DELIVERY_FAILED_FINAL`, `PARTNER_HEALTH_CHECK_FAILED`, `INTEGRATION_SYNC_FAILED`, `CATALOG_SYNC_FAILED`, `IDENTIFIER_RECONCILIATION_DIFFERENCE`), partner, integration (or null), subject id, closed reason code, raised instant. At most one open item per kind and subject; append only (no update, delete or truncate in this requirement). Every delivery move into `FAILED_FINAL` raises one in the same transaction; each job raises its own. One audit row `ecosystem.attention-item.raised` per item. Deferred retention class `ecosystem-attention-item` (OD-W10-07 B). A gauge counts open items (G-ENG-005-3 shape) | Audit rows only (not listable by kind and subject); a column on the delivery (job findings have no delivery) |
| D-15 | OD-W10-14 fallback: the list and the resolution | **Not built here; handed to FIX-ECO-005**, which owns the failure battery that must end "in the OD-W10-14 fallback": the staff list query over `attention_items` and the governed, audited resolution command (resolution columns written once by expand migration, never a state move). FIX-ECO-005's "API Contracts: None new" needs amending for the two routes; noted for the lead | Building them here (the requirement allows no route) |
| D-15a | No automatic health move (OD-W10-11 A) | `PartnerHealthCheck` records and flags; it calls no integration operation. The hook `INTEGRATION_HEALTH_POLICY.policyName` stays `null` | A fixed threshold (an invented value) |
| D-16 | `IntegrationSync` and `ExternalIdentifierReconciliation` readings | No partner port method lists identifiers (FIX-ECO-006 D-2) and OD-W10-03 A allows no real partner, so: `IntegrationSync` reconciles an integration's composition with the runtime (Fixora side); `ExternalIdentifierReconciliation` finds a Fixora subject claimed by two external ids of one source. Neither calls a partner nor moves a state. Recorded in the specification amendment | A new port method (changes FIX-ECO-006's package; no partner feeds it); inert jobs |
| D-17 | System actors | Registry version 36 -> **37 (placeholder)**: nine entries, the three consumers of section 5 and six jobs (`ecosystem.deliver-webhook`, `.webhook-delivery-retry`, `.partner-health-check`, `.integration-sync`, `.catalog-sync`, `.external-identifier-reconciliation`) | One shared actor |
| D-18 | Adapters in the worker | The same rule as the API (FIX-ECO-002 D-17): the worker composes **no** adapter on `main`; `composeEcosystemWorker` accepts `adapters` for tests and for FIX-VS-012 Part 2. Secrets: only the process's `INTEGRATION_SECRET_*` variables, by name | Composing the scripted partner on Staging here |
| D-19 | Migration | One expand migration, placeholder `0115_ecosystem-deliveries-and-attention.sql`: `WEBHOOK_TEST` on both checks (drop and re-add, a superset), the delivery columns of D-7 and D-9 (identity guard extended to fix `payload`), `attention_items` with its guard. Nothing rewritten or backfilled | Two migrations |
| D-20 | Specification, manifest | A dated amendment (2026-12-01) to sections 3, 9, 10, 16, 20 records this; the manifest's `consumes` gains the three health events (each own events, amendment-commented) | |

None of these is a Constitution section 31 trigger. No ADR.

## 8. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W10-11 (value open) | No automatic move | Health results are flagged; only staff move the state |
| OD-W10-03 A | No real partner | No adapter composed in the worker or the API (D-18) |
| OD-W10-07 B | Entity retention deferred | `ecosystem-attention-item` deferred |
| OD-W10-14 A | List and resolution | FIX-ECO-005 (D-15); items stay open and listed by the gauge |
| D-5 | Test event producer | No `WEBHOOK_TEST` delivery is created until FIX-MGMT-009 adds the action |

Nothing is invented.

## 9. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| AC-1 Eight events active with schemas, written in the same transaction as their state change | `events:validate`; `ecosystem-events.contract.test.ts` (eight contracts load, examples validate, builders pass the real validation, no free string in any schema); `ecosystem-events.integration.test.ts` (one outbox row per event-bearing command against the real outbox; a failing append rolls the change back; a rolled-back command writes none) |
| AC-2 A duplicate event and a replayed job each deliver once (PostgreSQL and Redis) | `apps/worker/src/ecosystem-delivery.integration.test.ts`: the same event published twice through Redis and the runner, and once more with the marker deleted: one delivery per endpoint; the delivery job run twice: one partner call |
| AC-3 An unentitled event is never delivered | the same suite and `deliveries.integration.test.ts`: no entitlement, another key, a revoked entitlement, another partner's event: no delivery; revoked after creation: the attempt is refused before the call |
| AC-4 Partner down: `RETRYING` then `FAILED_FINAL`, the fallback reached, no other consumer delayed | the worker suite: scripted partner times out, retries with backoff to the budget, ends `FAILED_FINAL`, one attention item, `WEBHOOK_DELIVERY_FAILED` in the outbox; while the lane waits on a slow partner, a core consumer job completes; a second integration's delivery is acknowledged in the same run |
| Hand-off: entitlement `FOR SHARE` | `deliveries.integration.test.ts` (a revocation waiting on the consumer's lock) |
| G-ECO-DEL-1 | `ecosystem-events.contract.test.ts` (partner bodies hold no free string); `partner-contract.test.ts` |
| Jobs | `jobs.integration.test.ts` (each job: finding, no state move, one open item, replay writes nothing new) |
| Composition | `application.test.ts` (outbox required, `OUTBOX`); worker bootstrap and bindings pins; `apps/api` composition |

Each key rule is broken by hand once (section 11).

## 10. Hand-offs

- **FIX-ECO-005:** the staff list of attention items and the governed, audited resolution command (D-15), with their routes; the battery over the delivery and the jobs.
- **FIX-MGMT-009:** the "send a test delivery" action producing `WEBHOOK_TEST` (D-5); showing attention items.
- **FIX-VS-012 Part 1/2:** compose the scripted partner in the worker (`adapters`) and the outbound keyring variables; prove a health event delivery and the forced outage end to end.
- **The OD-W10-11 value's requirement:** an automatic health move from `PartnerHealthCheck` results.
- **The merge step:** renumber `0115` and registry version 37 to the next free values.

## 11. Completion record

Filled at the end of the build.
