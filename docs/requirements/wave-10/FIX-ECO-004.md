# FIX-ECO-004 - Ecosystem Platform: canonical events and consumers

**Status:** READY
**Wave:** 10 - Ecosystem
**Sequence:** 05 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`)
**Priority:** P0
**Owner:** ecosystem
**Participating domains:** Ecosystem Platform; any domain whose event a partner is entitled to (none: OD-W10-04 A, founder round 24)
**Client applications:** -
**Dependencies:** FIX-ECO-002, FIX-ECO-006, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004
**Required reading:** Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`), sections 9, 10, 16 and 17; `domains/ecosystem/manifest.yaml` (`consumes`: only `ACCOUNT_ERASURE_REQUESTED`, for the G-ECO-DEL-1 held report, since 2026-11-29; `consumes_statement`); `contracts/events/registry.json` (the eight pending Ecosystem events, lines 1846 to 1905); Canonical Event Catalog section 23; API and Contract Specification section 23; the FIX-ENG-004 record (the pattern); `docs/execution/wave-10/outline.md` (A-3, A-4); `docs/execution/wave-10/founder-decisions-needed.md`

> Early draft from the Wave 10 outline (`docs/execution/wave-10/outline.md`). **READY for planning: the owner approved the Wave 10 sequence in founder round 24 (2026-11-27) (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`), and the catalog edit lands in the same change.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (`FIX-ECO-002, FIX-EVT-002`; correction W10-C1, approved in founder round 24 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Publish the eight Ecosystem events through the outbox, turn an entitled event into a signed outbound delivery, and run the five Ecosystem jobs, so integration state is visible to the rest of Fixora and a partner receives exactly what it is entitled to, once.

## User / Actor

The system (worker); a partner receiving deliveries.

## Preconditions

- Every dependency is DONE; OD-W10-04 was answered A in founder round 24 (nothing about homeowners, homes or jobs goes to any partner); OD-W10-14 (the fallback a terminal delivery failure reaches) was adopted at A in founder round 24, because this row's `WebhookDeliveryRetry` job is the first to produce `FAILED_FINAL`.

## Primary Flow

1. Write `docs/implementation/FIX-ECO-004-plan.md`: the event schemas (partner and integration ids, health and sync status, never secrets, Canonical Event Catalog section 23), the partner contract and its versioning (A-4), and the exposed event list (A-3).
2. Register `PARTNER_CREATED`, `INTEGRATION_CONFIGURED`, `INTEGRATION_ACTIVATED`, `INTEGRATION_DEGRADED`, `INTEGRATION_DISABLED`, `EXTERNAL_IDENTIFIER_MAPPED`, `WEBHOOK_DELIVERY_FAILED` and `EXTERNAL_CATALOG_SYNCED` as active, with schemas.
3. The delivery consumer: for an entitled event type, create one `WebhookDelivery` per endpoint and deliver it through the FIX-ECO-006 transport. Under OD-W10-04 A (founder round 24) the only exposable events are Ecosystem's own and a test event.
4. The jobs of section 16: `WebhookDeliveryRetry`, `PartnerHealthCheck`, `IntegrationSync`, `CatalogSync` (scripted partner only; nothing enters a home record, OD-W10-05 A) and `ExternalIdentifierReconciliation`, each with idempotency, retryability, timeout, backoff, terminal failure and the OD-W10-14 fallback.

## Business Rules / Invariants

- A duplicate event creates one delivery per endpoint; a replayed job run sends nothing twice (invariant 3).
- No event payload or delivery carries a secret or a user, household, property or work-order identifier (OD-W10-04 A, founder round 24).
- A partner outage leaves deliveries `RETRYING` or `FAILED_FINAL` and never blocks the outbox for other consumers (invariant 4).
- The integration queues are separate from core queues, with per-integration concurrency and timeouts (OD-W10-16).

## Policy Decisions

The OD-W10-11 health rule, unresolved.

## Authorization

The consumer delivers only to an endpoint whose partner holds a current entitlement for the event type (invariant 6).

## API Contracts

The partner contract for outbound payloads (A-4), set by the plan. No HTTP route.

## Events Published

The eight events above.

## Events Consumed

Under OD-W10-04 A (founder round 24): Ecosystem's own events and a test event only. Any other event needs a new founder decision, counsel and a manifest amendment (A-3).

## Background Jobs

`IntegrationSync`, `WebhookDeliveryRetry`, `CatalogSync`, `PartnerHealthCheck`, `ExternalIdentifierReconciliation`.

## Data Changes

Event registry and schemas; any job-checkpoint column the plan shows is needed (`SyncCheckpoint`).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following FIX-EVT-001 to 004 and the FIX-ENG-004 record. Metrics of section 19: delivery backlog, failures, outbox lag.

## Acceptance Criteria

- [ ] The eight events are active in the registry with schemas, and written in the same transaction as their state change.
- [ ] A duplicate event and a replayed job each deliver once (tested against real PostgreSQL and Redis).
- [ ] An unentitled event is never delivered (tested).
- [ ] With the scripted partner down, deliveries end `RETRYING` then `FAILED_FINAL` and reach the fallback; no other consumer is delayed (tested).

## Hand-off from FIX-ECO-001 (2026-11-28)

Carried from the FIX-ECO-001 review (`docs/implementation/FIX-ECO-001-plan.md`, sections 6 and 7). They add to the criteria above; nothing above is changed, and the dependencies and scope of this requirement are unchanged.

- [ ] The consumer that creates a delivery checks "entitlement current at creation" (the FIX-ECO-003 rule) in the same transaction as `createDeliveryForEvent`, reading the entitlement row `FOR SHARE` or by version, so a revocation cannot race the create (FIX-ECO-001 plan section 7, item 2).
- [ ] Name the test event type and the integration-health subset of Ecosystem's eight events (G-ECO-001-2); the test event is admitted by an expand migration on `partner_entitlements_entitlement_key_check` and `webhook_deliveries_event_type_check`.
- [ ] (G-ECO-DEL-1, 2026-11-29) The Ecosystem held report (`ecosystem.erasure-held-report`) reports every table held and erases nothing, which is enough only while no stored record can carry personal text. If this requirement stores any outbound or inbound payload, state in the plan whether it can carry personal text; if it can, an ADR-0017 participant that erases or tombstones it is part of this requirement, not the report.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Any real partner or real data (OD-W10-03, 04, 05: each answered A in founder round 24).
- Home Intelligence consumers of partner data (FIX-HOME-010 is not added: OD-W10-05 A, founder round 24).

## Open Decisions

OD-W10-04, OD-W10-05, OD-W10-11, OD-W10-14, OD-W10-16.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan written and recorded before it starts, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
