# @fixora/domain-ecosystem

Ecosystem Platform domain module. Owning PostgreSQL schema: `ecosystem`. Specification:
[docs/04-domains/13-ecosystem.md](../../docs/04-domains/13-ecosystem.md).

> Own partners, integrations, credentials references, external identifiers, webhook endpoints/deliveries, entitlements and normalized catalog references.

## Status

**FIX-ECO-001 (schema foundation).** Migration `0094_ecosystem-foundation.sql` creates the ten
entity tables of specification section 3 and `ecosystem.aggregate_operations`; this package holds
the aggregates, the domain-private repositories, the closed vocabularies and the stable errors, all
tested against real PostgreSQL. There is no command, query, route, event, consumer or job yet:
those arrive with FIX-ECO-003 (state machines and invariants), FIX-ECO-002 (commands and queries),
FIX-ECO-004 (events, consumers, jobs) and FIX-ECO-006 (the partner port, in a platform package).
The plan and its decision list are `docs/implementation/FIX-ECO-001-plan.md`.

**G-ECO-DEL-1 (reporting half, 2026-11-29).** One event consumer, `ecosystem.erasure-held-report`
(`src/application/commands/erasure-held-report.ts`, composed through the `./application` entry by
`fixora-worker`): on `ACCOUNT_ERASURE_REQUESTED` it writes one `account-erasure.held` audit row per
account intent and generation naming every `ecosystem` table held under its retention class. It
reads and writes no `ecosystem` row and erases nothing; the erasure half stays open
(`docs/implementation/G-ECO-DEL-1-erasure-report-plan.md`).

**FIX-ECO-003 (state machines and invariants).** `src/domain/state-machines/` holds the
`Integration` and `WebhookDelivery` machines as pure operations over transition tables equal to
specification section 5 and its amendment of 2026-12-01 (ambiguities A-1 and A-2), and invariants
1 to 6 as pure rules. `ACKNOWLEDGED` only from a confirmed partner answer; `FAILED_FINAL` terminal;
automation never degrades, recovers or disables (OD-W10-11); a `DISABLED` integration delivers
nothing and accepts no inbound event; a delivery is created and attempted only under a current
entitlement. `saveIntegrationState` and `saveDeliveryState` accept only a change an operation
minted. No migration, route, event or job (`docs/implementation/FIX-ECO-003-plan.md`).

**FIX-ECO-002 (commands and queries).** `src/application/` holds the staff commands (create a
partner, grant and revoke an entitlement, map an external identifier, create, configure, test,
activate, degrade, recover and disable an integration, register and retire a webhook endpoint,
rotate a credential reference, sync one catalogue page), the queries and the inbound recorder
`RecordInboundWebhook`, composed by `composeEcosystemApplication` on the `./application` entry and
served by `fixora-api` under `/api/v1/manage/partners` and `/api/v1/manage/integrations`. Every
command checks its actor, version and operation id (`ecosystem.aggregate_operations`), moves state
only through the FIX-ECO-003 operations, and writes its rows, its audit row and its transition
records in one transaction. The connection test goes through the FIX-ECO-006 partner port before
any write and is stored as `PASSED`, `REFUSED` or `AMBIGUOUS`; only a stored pass activates.
Transition records went to a pending seam until FIX-ECO-004 wrote the outbox. No partner adapter is
composed in `fixora-api` on `main`. Migrations `identity-ecosystem-permissions` (seven
`platform_admin` keys) and `ecosystem-application-columns` (the last test, endpoint retirement); the
`ecosystem-aggregate-operation` retention class is active (30 days). Plan:
`docs/implementation/FIX-ECO-002-plan.md`.

**FIX-ECO-004 (events, consumers, jobs).** This requirement adds four things.

- **The eight events.** The events of specification section 9 are registered at version 1 and written through the transactional outbox in the transaction of their state change (`createOutboxTransitionSink`). The composition refuses to start without an outbox.
- **Three delivery consumers.** One per integration-health event (`INTEGRATION_ACTIVATED`, `INTEGRATION_DEGRADED` and `INTEGRATION_DISABLED`). Each creates one `PENDING` delivery per endpoint of the event's own partner, only under the partner's current entitlement, which it reads `FOR SHARE`. A consumer never calls a partner.
- **Six jobs on an integration lane of their own in `fixora-worker`.** `DeliverWebhook`, `WebhookDeliveryRetry`, `PartnerHealthCheck`, `IntegrationSync`, `CatalogSync` and `ExternalIdentifierReconciliation`. They run one unit at a time per integration and at most four integrations at once.
- **The OD-W10-14 fallback.** Every `FAILED_FINAL` and every job finding becomes one row in `ecosystem.attention_items`, holding closed codes and ids only.

The partner body is the partner webhook contract version 1 (`contracts/schemas/partner-webhooks/`). It is rebuilt from the delivery's typed columns on every attempt, so no payload is stored. Migration `ecosystem-deliveries-and-attention` adds the following:

- the attempt counter;
- the body's source columns;
- the attention table;
- the test event type `WEBHOOK_TEST`.

No partner adapter is composed in the worker on `main`, so a delivery or probe there is deferred. Plan: `docs/implementation/FIX-ECO-004-plan.md`.

**FIX-ECO-005 (authorization, policy, audit and failure tests).** Two staff routes complete the OD-W10-14 fallback: `GET /api/v1/manage/integrations/attention-items` (`ListAttentionItems`, key `ecosystem.attention-item.read`) and `POST .../attention-items/{id}/resolve` (`ResolveAttentionItem`, key `ecosystem.attention-item.resolve`, a power action). A resolution is written once, audited, and moves nothing else. Migration `ecosystem-attention-resolution` adds the three resolution columns, a guard that admits only that write, and makes the open key partial. Migration `identity-ecosystem-attention-permissions` seeds the two keys for `platform_admin`. The evidence is the authorization matrix (`apps/api/src/ecosystem-matrix.integration.test.ts`), the entitlement, secret and failure batteries, and the OD-W10-11 policy-version test. Plan: `docs/implementation/FIX-ECO-005-plan.md`.

**FIX-MGMT-009 Part 2 (the test delivery).** `SendTestDelivery` is the only producer of a `WEBHOOK_TEST` delivery (the FIX-ECO-004 D-5 hand-off): one `PENDING` delivery to one unretired endpoint of an operating integration, under the partner's current `WEBHOOK_TEST` entitlement, with a fresh source event id, one audit row and no event. The route is `POST /api/v1/manage/integrations/{id}/test-deliveries` (key `ecosystem.integration.configure`, a power action). The entitlement and delivery routes publish `WEBHOOK_TEST` only at their `/v2` successors; version 1 is retired in place. Plan: `docs/implementation/FIX-MGMT-009-plan.md`, section 7.

## Aggregates

| Aggregate                                                    | Tables                                                              | Concurrency                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Partner                                                      | `partners`, `partner_organizations`                                 | append only; no version                                                |
| Integration                                                  | `integrations`, `webhook_endpoints`, `integration_credential_refs`  | `version`; every child write bumps it                                  |
| PartnerEntitlement                                           | `partner_entitlements`                                              | `version`                                                              |
| WebhookDelivery                                              | `webhook_deliveries`                                                | `version`; one delivery per event per endpoint                         |
| AttentionItem (FIX-ECO-004, FIX-ECO-005)                     | `attention_items`                                                   | one open per kind, subject and reason; resolved once (compare-and-set) |
| ExternalIdentifier, ExternalCatalogReference, SyncCheckpoint | `external_identifiers`, `external_catalog_refs`, `sync_checkpoints` | the sync time only moves forward                                       |

## Rules the schema holds

- **No secret anywhere (invariant 5; OD-W10-06 A).** A credential reference holds the name of the
  Railway variable that holds the secret, in the format `INTEGRATION_SECRET_<NAME>`, unique across
  all references, so it can never name a platform secret. No column is named or typed to hold a
  secret (no `bytea`, `json` or `jsonb`); a stored endpoint URL has no user information, query or
  fragment. The owner sets each variable at the lead's cue (G-ECO-001-1).
- **Nothing about homeowners, homes or jobs (OD-W10-04 A).** An entitlement key, and a delivery's
  event type, is one of Ecosystem's own eight events; an external identifier maps only the partner
  or one of its organizations. No column can hold a user (other than the granting and revoking
  staff member), household, property, equipment or work-order id.
- **References only from partners (OD-W10-05 A).** A catalogue reference keeps source, id, version
  and sync time, never content. Nothing here reaches Home Intelligence.
- **Deny by default (OD-W10-12 A).** No entitlement is seeded; at most one current entitlement per
  partner and key; a delivery must name an entitlement of its partner for its event type.
- **Nothing is deleted (OD-W10-07 B).** Every entity table refuses DELETE and TRUNCATE and is a
  deferred retention class, deleted only through the ADR-0017 erasure path; no row names a
  homeowner, so erasure has nothing to reach today. The idempotency-key class is activated by
  FIX-ECO-002 with its expiry operation.

## Boundary

- The public surface is the exports map only: `@fixora/domain-ecosystem` resolves to
  `src/contracts/public.ts` (the closed vocabularies) and `@fixora/domain-ecosystem/events` to
  `src/contracts/events.ts` (the consumed event type only; published events arrive with
  FIX-ECO-004); `@fixora/domain-ecosystem/application` (the worker composition and, since
  FIX-ECO-002, the staff application, importable only from `apps/`). The `domain/`, `application/` and
  `infrastructure/` layers are internal and cannot be imported by another package.
- No dependency on another domain package. The repositories name only `ecosystem.*` tables and
  take the caller's `Transaction`; `boundary.test.ts` scans the SQL text and imports. The audit,
  events, idempotency and retention packages, and since FIX-ECO-002 the adapters, auth,
  integrations and observability packages, are allowed in `src/application/` and
  `src/contracts/application.ts` only. A partner is called only through the FIX-ECO-006
  `PartnerPort`.
- Other domains never write the `ecosystem` schema, and this domain never writes theirs.

## Tests

`pnpm test` (unit and contract: vocabularies against the specification and manifest, checks,
errors, the static secret-column scan, the boundary scan, retention, transaction checks) and
`pnpm test:integration` with `DATABASE_URL` naming the dedicated test database (schema, partner,
integration, delivery and entitlement, and external-record suites).
