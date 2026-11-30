# FIX-ECO-001 - Ecosystem Platform: schema, aggregate and repository foundation

**Status:** IN PROGRESS
**Wave:** 10 - Ecosystem
**Sequence:** 01 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`). Goes first and alone: it sets the `ecosystem` layout.
**Priority:** P0
**Owner:** ecosystem
**Participating domains:** Ecosystem Platform
**Client applications:** -
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-001, FIX-SEC-003, ADR-0011, ADR-0017
**Required reading:** Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`), sections 3, 4, 6, 12, 18 and 24; `domains/ecosystem/manifest.yaml`; Data Architecture Specification sections 5 to 12 and 25; Initial Deployment Specification, the `ecosystem` table list; ADR-0011 (T1), ADR-0017; `platform/retention/src/registry.ts` (the deferred classes); the FIX-ENG-001 and FIX-COM-001 records (the pattern); `docs/execution/wave-10/outline.md`; `docs/execution/wave-10/founder-decisions-needed.md`

> Early draft from the Wave 10 outline (`docs/execution/wave-10/outline.md`). **READY for planning: the owner approved the Wave 10 sequence in founder round 24 (2026-11-27) (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`), and the catalog edit lands in the same change.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (`-`; correction W10-C1, approved in founder round 24 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Create the `ecosystem` tables, the aggregates and the repositories for the ten entities of the specification, with no routes and nothing exposed, so that the later requirements build on one layout.

## User / Actor

Engineers building the domain; no end user.

## Preconditions

- Every dependency is DONE.
- The Wave 10 sequence is approved and OD-W10-01 is decided; OD-W10-02 decides when this may start.

## Primary Flow

1. Write `docs/implementation/FIX-ECO-001-plan.md` with the decision list of specification section 24, the column contract the Data Architecture Specification does not yet hold (outline G-9) and the reading of `Partner` versus `PartnerOrganization` (A-6).
2. Create one migration in the existing `ecosystem` schema (created by `platform/database/migrations/0001_approved-schema-baseline.sql:23`, empty today) for `Partner`, `PartnerOrganization`, `Integration`, `IntegrationCredentialReference`, `ExternalIdentifier`, `WebhookEndpoint`, `WebhookDelivery`, `PartnerEntitlement`, `ExternalCatalogReference` and `SyncCheckpoint`, at the migration number reserved for the lane.
3. Organize repositories around transactional aggregates (specification section 4), inside the domain, with an aggregate version column on the concurrency-sensitive aggregates (`Integration`, `WebhookDelivery`, `PartnerEntitlement`).
4. Register each table's retention class at the OD-W10-07 placeholder (OD-W10-07 B adopted in founder round 24: counsel waits for a real partner): deferred, never purged by a job, deleted only through the ADR-0017 erasure path.

## Business Rules / Invariants

- `IntegrationCredentialReference` holds a reference to a secret (under OD-W10-06 A, adopted in founder round 24: the name of a Railway variable), never the secret; no column of any table holds a credential, key or signing secret (invariant 5; outline G-10).
- `ExternalIdentifier` and `ExternalCatalogReference` keep external source, external id, source version and last-synced time (invariant 2).
- Other domains' records are references by id, not foreign keys across schemas (Data Architecture section 10; ADR-0011).
- Partner-specific ids are adapter metadata columns, never internal keys (Constitution section 14).
- No other domain imports these repositories; nothing writes `ecosystem` tables from outside the domain (specification section 1).

## Policy Decisions

None built here.

## Authorization

None: no route.

## API Contracts

None. No route and no OpenAPI change.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

One migration creating the `ecosystem` tables above. Set by the plan: column list, keys, indexes on state, time and external-reference fields (section 12), the uniqueness that makes an external identifier map once per source, and how a mapping that names a Fixora user or property is reached by erasure (outline G-12).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-ENG-001 and FIX-COM-001 records. The data classification of each table (Data Architecture section 9) is set by the plan; a credential reference is at least CONFIDENTIAL.

## Acceptance Criteria

- [ ] The migration applies and rolls forward on a clean database and on one with the latest merged data.
- [ ] Repositories exist for each aggregate and are tested against real PostgreSQL.
- [ ] A static or schema test proves no column is named or typed to hold a secret value.
- [ ] Every new table is in the retention registry, deferred under OD-W10-07.
- [ ] The domain manifest and architecture dependency tests pass; no cross-domain repository import.
- [ ] No client, route, event or job exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- State machines and invariants (FIX-ECO-003).
- Commands, queries and routes (FIX-ECO-002).
- Events, consumers and jobs (FIX-ECO-004).
- The partner port, fake, webhook ingress and outbound transport (FIX-ECO-006).
- Any real partner or data (OD-W10-03 A, founder round 24: a scripted partner only).

## Open Decisions

OD-W10-06 (what a credential reference points at), OD-W10-07 (retention).

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan written and recorded before it starts, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
