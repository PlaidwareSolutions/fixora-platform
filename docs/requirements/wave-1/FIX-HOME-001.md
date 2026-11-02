# FIX-HOME-001 - Home Intelligence: schema, aggregate and repository foundation

**Status:** IN_PROGRESS  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 04 of 21  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** none (Customer & Identity identifiers are stored as references only)  
**Client applications:** none  
**Dependencies:** FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001  
**Required reading:** Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`), Data Architecture Specification sections 3 to 11, 15 and 25 (`docs/05-platform/data-architecture.md`), Architecture Constitution sections 3, 5, 7, 8 and 33, FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), the FIX-ID-001 implementation record (`docs/implementation/FIX-ID-001-plan.md`: domain migration layout and repository test pattern), Revised Roadmap Phase C (`docs/02-architecture/revised-roadmap.md`, "C3. Property Digital Twin foundation" and "Exit gate")

## Business Objective

Give Home Intelligence its persistent foundation in schema `home`: the Property aggregate with its Address, PropertySystem, Equipment and EquipmentIdentifier, and provenance-carrying facts, with repository interfaces and PostgreSQL implementations. Later requirements add commands (FIX-HOME-002), transitions and invariants (FIX-HOME-003), events (FIX-HOME-004), authorization tests (FIX-HOME-005) and geography (FIX-HOME-006) without redefining storage.

The storage must let Fixora tell user-provided, inferred, template-derived and confirmed facts apart (Revised Roadmap Phase C exit gate), and it must keep facts with the house rather than with a person (FD-14 statements 2 and 6).

## User / Actor

No end-user actor. The callers are Home Intelligence application code and its tests. Actors recorded in provenance are internal identifiers: a `user` actor is the internal User id from Customer & Identity (FIX-ID-001), and a `system` actor is a system-actor registry entry (ADR-0012 Role vocabulary, accepted on 2026-11-02). No provider subject, e-mail or phone number is stored.

## Preconditions

- FIX-ID-001 is merged. It fixes the domain migration layout and the real-database repository test pattern that this requirement reuses (`docs/execution/wave-1/execution-sequence.md`, notes on the order). This requirement does not define either.
- The Wave 1 entry gates hold (`docs/execution/wave-1/execution-sequence.md`, "Entry Gates").
- FIX-DATA-002 (migrations, `pnpm db:migrate`, `pnpm db:validate`) and FIX-DATA-003 (`transaction()`, `versionedUpdate`, stable database errors) are on `main`.

## Trigger

FIX-HOME-001 reaches sequence position 04 and its dependencies are DONE on `main`.

## Primary Flow

1. Read the required sources, this requirement and the FIX-ID-001 record.
2. Write `docs/implementation/FIX-HOME-001-plan.md` with the decision list (Open Decisions below names the decisions the plan must take).
3. Add the `home` migrations in the FIX-ID-001 layout: properties, addresses, property systems, equipment, equipment identifiers, and facts with their provenance.
4. Define the domain types under `domains/home-intelligence/src/domain/`: identifiers, the Property aggregate and its children, the provenance value types (source type, fact status, confidence as supplied), and the address value type.
5. Define repository interfaces in the domain layer, organised around aggregates (Home Intelligence Domain Specification section 4), and implement them under `src/infrastructure/` on `transaction()` of `@fixora/platform-database`.
6. Add real-database repository integration tests in the FIX-ID-001 pattern, including the failure paths below.
7. Update `domains/home-intelligence/manifest.yaml` only where the specification already says so, and update `domains/home-intelligence/README.md` (status, tables, deferred entities and their owners).
8. Run every applicable root check and write the completion report.

## Alternative Flows

- FIX-ID-001 has not merged, or its layout is still under review: stop. Defining a second layout is forbidden (operating model section 10).
- The plan finds that a specification entity cannot be stored without a choice the specifications do not make: record the choice as a plan decision when it is engineering-only. When it touches a founder, legal or vendor matter, record it as an open decision and store nothing that depends on it.

## Failure Flows

- Migration fails on an empty database or on the schema at `main`: the requirement is not done. Migrations are forward-only; nothing destructive is written (Data Architecture section 27).
- A stale aggregate version is saved: `VERSION_CONFLICT`, nothing written.
- A constraint violation (missing provenance, unknown source type, duplicate identifier): the stable `AppError` of `@fixora/platform-database`, translated by the repository into a stable Home Intelligence error code. Nothing is committed.
- Database unavailable: the platform error surfaces; the repository never reports success on an ambiguous commit.

## Owned / Referenced Entities

Owned and created here (Home Intelligence Domain Specification section 3):

- `Property`: identifier, household reference, lifecycle status column, aggregate version, `created_at`, `updated_at`.
- `Address`: the property's address (street lines, city, state or jurisdiction code, postal code, country code). Whether earlier addresses are kept as history is a plan decision.
- `PropertySystem`: a system of the house (for example heating and cooling, water heating), with a category from a reference list.
- `Equipment` and `EquipmentIdentifier`: an item of equipment in a system, and its identifiers (model, serial) as typed values.
- `ProvenanceRecord`: the provenance of each fact, with the fields of Data Architecture section 8: `source_type`, `source_reference`, `observed_at`, `recorded_at`, `confidence`, `status`, `created_by` (actor type and internal id), `supersedes_reference`. Whether a fact's value and its provenance share one row is a plan decision.

Referenced, never owned:

- Household identifier (schema `identity`, Customer & Identity). Stored as a reference with no cross-schema foreign key (Data Architecture section 10).
- Actor identifiers (internal User ids, system-actor ids).

Deferred to the requirements that first need them, and not created here:

- `Market`, `ServiceRegion`, `Community`: FIX-HOME-006.
- `Warranty`, `Manual`: no Wave 1 requirement records warranties; warranty language is FD-13.
- `Document`: needs private R2 upload (Wave 2) and a retention period (FD-14 F-4).
- `PropertyObservation`: arrives with the Diagnosis domain (Wave 2).
- `MaintenanceSchedule`, `MaintenanceRecord`, `ServiceHistory`, `InstalledPartProjection`: arrive with the requirements that produce them (FIX-VS-008 and others).
- `Builder`, `FloorPlan`: no builder or floor-plan source exists in Wave 1. The `BUILDER_TEMPLATE` source type is still accepted on facts, so template-derived facts remain distinguishable.

## State Transitions

None are enforced here. The status columns exist with their value sets constrained by the database:

- Property: `DRAFT`, `ACTIVE`, `ARCHIVED`.
- Fact status: the values of Home Intelligence Domain Specification section 5 (`EXPECTED/TEMPLATE`, `INFERRED`, `HUMAN_REVIEWED`, `TECHNICIAN_CONFIRMED`, `DISPUTED`, `SUPERSEDED`), spelled as the plan fixes them.

The transition rules and their tests belong to FIX-HOME-003. Repositories persist whole aggregate state under a version check; no repository method sets a status by name.

## Business Rules / Invariants

Structural rules this requirement enforces in storage:

1. Every object created is in schema `home`. No foreign key leaves `home`.
2. Every fact has provenance: `source_type`, `observed_at`, `recorded_at`, `status` and `created_by` are required. `source_type` is one of the nine values of Architecture Constitution section 8 (`USER_PROVIDED`, `DOCUMENT_EXTRACTED`, `BUILDER_TEMPLATE`, `MANUFACTURER_DATA`, `PARTNER_DATA`, `AI_INFERRED`, `HUMAN_REVIEWED`, `TECHNICIAN_CONFIRMED`, `SYSTEM_DERIVED`).
3. A recorded provenance row is not updated. The repository has no update path for it, and the database refuses an `UPDATE` of a recorded provenance row. Whether the database also refuses `DELETE` is a plan decision, weighed against future privacy deletion.
4. `supersedes_reference` points to a fact of the same property.
5. Facts are attached to the property, its systems or its equipment, never to a user or a household. They stay with the house (FD-14 statements 2 and 6).
6. No `home` table stores a homeowner's name, e-mail, phone or provider subject. Actors are internal identifiers only (FD-14 statement 3).
7. `confidence` is stored as the source supplies it. No code interprets it against a threshold; AI confidence policy is FD-03.
8. The four categories of the Phase C exit gate can be derived from `source_type` and `status`: user-provided, inferred, template-derived and confirmed. The plan writes down the mapping, and a repository query returns each fact under exactly one category.
9. The Property aggregate carries a version. Saves use `versionedUpdate` of `@fixora/platform-database`.
10. Identifiers are UUIDs generated by the server (Data Architecture section 5).

## Policy Decisions

None. No policy is evaluated in storage, and no threshold is introduced.

## Authorization

- **Actor:** none. Repositories are internal to the domain.
- **Permission:** none declared here.
- **Resource relationship:** none.
- **Negative cases:** the repositories and domain types are not exported from `src/contracts/public.ts`; another package importing them fails `pnpm test:architecture`.

## API Contracts

None. No route and no OpenAPI change. The first routes are FIX-HOME-002's.

## Events Published

None. FIX-HOME-004 registers the Home Intelligence events and writes them through the outbox.

## Events Consumed

None.

## Background Jobs

None. The jobs of Home Intelligence Domain Specification section 16 arrive with later requirements.

## Data Changes

- **Owner schema:** `home`.
- **Tables:** properties, property addresses, property systems, equipment, equipment identifiers, facts and provenance. The plan fixes the names and columns. Data Architecture section 6 applies to common columns.
- **Migration:** in the FIX-ID-001 layout, forward-only, validated by `pnpm db:validate`, applied by `pnpm db:migrate`, and tested on an empty database and on the schema at `main`.
- **Indexes:** property by household reference; equipment by property; current facts by subject and attribute; facts by `supersedes_reference`. The plan lists them with the query each one serves.
- **Backfill:** none.
- **Retention/classification:** property, address, equipment and identifiers are CONFIDENTIAL (Data Architecture section 9; serial numbers are sensitive, Home Intelligence Domain Specification section 18). Facts and their history stay with the house and have no expiry (FD-14 statements 2 and 6). Nothing here is registered with the FIX-DATA-007 retention registry, because no data class here expires.

## R2 Objects

None. The `properties/{property_id}/` prefixes of Data Architecture section 16 stay unused until a document requirement adds them. Their retention is FD-14 F-4.

## Redis Usage

None.

- **Queue/cache/lock only:** not applicable.
- **TTL:** not applicable.
- **Authoritative?** No.

## Idempotency

Request idempotency belongs to FIX-HOME-002 (FIX-API-003). In storage, a duplicate primary key or unique identifier is a stable error, never a silent second row.

## Concurrency

The Property aggregate is versioned. A save at a stale version writes nothing and fails with `VERSION_CONFLICT`. When two saves race at the same version, exactly one commits.

## Audit Requirements

None written here, because no command exists yet. FIX-HOME-002 writes audit rows for material actions. Provenance is a domain record, not a substitute for audit.

## Observability

- **Logs:** the transaction summary line of `@fixora/platform-database`. Repository errors carry stable codes. No address line, serial number or fact value appears in a log.
- **Metrics:** none added. Statement metrics are FIX-OBS-002's.
- **Trace/correlation:** inherited from the request context when a caller supplies one.
- **Business health:** none yet.

## Security / Privacy

- Data is CONFIDENTIAL and minimised: no personal contact data and no provider subject in `home`.
- Domain-private repositories. No cross-schema read or write, enforced by the architecture suite's guard.
- Facts stay with the house; the link between an internal actor id and a person is erased in Customer & Identity on account deletion (FD-14 statement 3), so `home` rows need no change for it.

## Offline Behavior

None. The server is authoritative.

## Realtime Behavior

None.

## Ops Fallback

None at this layer. Operations never edit `home` tables directly (Home Intelligence Domain Specification section 20). A failed migration stops the deploy through the migration gate (FIX-DEP-007).

## Feature Flags

None. No database-backed flag store exists in Wave 1 (founder decision, 2026-11-02).

## Acceptance Criteria

- [x] AC-01: `pnpm db:migrate` applies the Home Intelligence migrations on an empty database and on the schema at `main`; `pnpm db:validate` passes; every new object is in `home` and no foreign key leaves `home`.
- [x] AC-02: A Property with an address, a system, an equipment item with a model and a serial identifier, and facts of several source types saves and loads unchanged against real PostgreSQL (integration test in the FIX-ID-001 pattern).
- [x] AC-03: A fact without `source_type`, `observed_at`, `recorded_at`, `status` or `created_by` is refused by the database, and so is a `source_type` outside the nine Constitution section 8 values (one integration test per case).
- [x] AC-04: Fixture facts of the four Phase C categories (user-provided, inferred, template-derived, confirmed) each come back under exactly one category from the repository query, following the mapping recorded in the plan.
- [x] AC-05: A recorded provenance row cannot be updated: the repository exposes no update for it, and a direct `UPDATE` fails at the database (integration test).
- [x] AC-06: A fact whose `supersedes_reference` names a fact of another property is refused, and the superseded fact stays readable after a valid supersession is stored.
- [x] AC-07: Saving a Property at a stale version writes nothing and fails with `VERSION_CONFLICT`; of two concurrent saves at the same version, exactly one commits (integration test).
- [x] AC-08: A schema test shows that no `home` column holds a person's name, e-mail, phone or provider subject, and that facts reference the property, a system or equipment, never a user or household.
- [x] AC-09: `pnpm test:architecture` passes. The repositories are not exported from `src/contracts/public.ts`, and no `@fixora/domain-*` package is imported.
- [x] AC-10: When the database is unavailable during a save, the caller gets a stable error and nothing is committed. Failure logs carry no address line, serial number or fact value (memory log sink test).
- [x] AC-11: `domains/home-intelligence/README.md` records the tables, the category mapping and the deferred entities with their owners. The completion report lists files, tests, open decisions and the progress report line.

## Unit Tests

- Provenance value types: the nine source types, the fact statuses, and the category mapping.
- Address value type: required fields and format validation of postal and country codes as the plan fixes them.
- Repository error translation: platform constraint errors become stable Home Intelligence codes.

## Integration Tests

Against real PostgreSQL in the FIX-ID-001 pattern:

- migration on empty and on `main` schema
- aggregate round trip
- provenance required fields and source-type check
- provenance immutability
- supersession reference check
- stale version and concurrent save
- category query

## Contract Tests

None. No API or event contract changes. `pnpm db:validate` covers the migration set.

## E2E Tests

None.

## Failure Tests

- Stale version.
- Constraint violations.
- Database unavailable during save.
- Direct `UPDATE` of a provenance row.
- Cross-property supersession.

## Out of Scope

- Commands, queries, routes and OpenAPI (FIX-HOME-002).
- Transition rules and domain invariants beyond storage (FIX-HOME-003).
- Events and the outbox (FIX-HOME-004).
- Authorization, policy and audit tests (FIX-HOME-005).
- Geography, the placeholder market and the waitlist (FIX-HOME-006).
- The deferred entities listed above.
- The Home Intelligence side of account deletion: the consumer that clears the household reference and the waitlist entries (FIX-HOME-005).
- Defining the domain migration layout or the repository test pattern (FIX-ID-001).

## Open Decisions

Founder, legal and vendor items. None blocks this requirement:

| Register ID | Item | Blocks |
| --- | --- | --- |
| FD-14 F-4 | Retention of property documents and other media classes | `Document` (deferred); nothing here |
| FD-13 | Warranty and insurance language | `Warranty` (deferred); nothing here |
| FD-14 F-1 | Counsel review of statements 2 and 6 (facts stay with the house; media on a sale) | Nothing before beta |
| OD-DATA-006-05 | How long deleted data may survive in backups, and what a restore must re-apply | Nothing before beta |
| FD-03 | AI confidence and human-review thresholds | Nothing: `confidence` is stored as supplied and never interpreted |

Engineering decisions for the plan, inside the delegated boundary (operating model section 2 step 3):

- Whether a fact's value and its provenance share one row.
- Whether the database refuses `DELETE` of a provenance row.
- Whether earlier addresses are kept as history.
- The reference lists for system and equipment categories. These are data seeded by migration and are not FD-02: FD-02 decides which trades Fixora serves, not which systems a house has.
- The spelling of the fact statuses and the category mapping.

## Definition of Done

- [ ] Acceptance criteria pass, each mapped to a test or recorded evidence in the PR body.
- [x] Migrations tested on an empty database and on the schema at `main`.
- [x] Applicable lint, format, typecheck, architecture, unit, integration, migration and build checks pass at the final commit (operating model section 4).
- [x] Manifest, README and implementation record are current.
- [x] Security, observability and failure behaviour are explicit.
- [x] No hidden architecture, vendor, founder, legal or commercial decision was introduced; open decisions carry their register IDs.
- [ ] Independent review recorded at tier HIGH (personal data, migrations); progress report row updated on the branch; reconciliation follows the merge (operating model section 7).
