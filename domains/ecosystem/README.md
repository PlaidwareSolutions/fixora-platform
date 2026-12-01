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

## Aggregates

| Aggregate                                                    | Tables                                                              | Concurrency                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------- |
| Partner                                                      | `partners`, `partner_organizations`                                 | append only; no version                        |
| Integration                                                  | `integrations`, `webhook_endpoints`, `integration_credential_refs`  | `version`; every child write bumps it          |
| PartnerEntitlement                                           | `partner_entitlements`                                              | `version`                                      |
| WebhookDelivery                                              | `webhook_deliveries`                                                | `version`; one delivery per event per endpoint |
| ExternalIdentifier, ExternalCatalogReference, SyncCheckpoint | `external_identifiers`, `external_catalog_refs`, `sync_checkpoints` | the sync time only moves forward               |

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
  FIX-ECO-004); `@fixora/domain-ecosystem/application` (the worker composition, importable only from
  `apps/`). The `domain/`, `application/` and
  `infrastructure/` layers are internal and cannot be imported by another package.
- No dependency on another domain package. The repositories name only `ecosystem.*` tables and
  take the caller's `Transaction`; `boundary.test.ts` scans the SQL text and imports. The audit,
  events, idempotency and retention packages are allowed in `src/application/` and
  `src/contracts/application.ts` only.
- Other domains never write the `ecosystem` schema, and this domain never writes theirs.

## Tests

`pnpm test` (unit and contract: vocabularies against the specification and manifest, checks,
errors, the static secret-column scan, the boundary scan, retention, transaction checks) and
`pnpm test:integration` with `DATABASE_URL` naming the dedicated test database (schema, partner,
integration, delivery and entitlement, and external-record suites).
