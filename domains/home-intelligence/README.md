# @fixora/domain-home-intelligence

Home Intelligence domain module. Owning PostgreSQL schema: `home`. Specification:
[docs/04-domains/02-home-intelligence.md](../../docs/04-domains/02-home-intelligence.md).

> Own the Property Digital Twin: properties, systems, equipment, warranties, maintenance, documents, observations, service history projections and provenance.

## Status

FIX-REPO-004 created the skeleton. **FIX-HOME-001** added the persistent foundation: the `home`
tables (migrations `0008` and `0009` in `platform/database/migrations/`, owner
`home-intelligence`), the Property aggregate with its value types and repository interface, the
domain-private `PropertyRepository` and its domain errors, tested against a real PostgreSQL. Both
contract entry points stay empty: commands, queries and routes are FIX-HOME-002's, transition rules
and invariants FIX-HOME-003's, events FIX-HOME-004's, authorization and the account-deletion
consumer FIX-HOME-005's, geography FIX-HOME-006's. Record:
`docs/implementation/FIX-HOME-001-plan.md`.

## Property aggregate

One aggregate, one repository (decision D9). Types and the `PropertyRepository` interface in
`src/domain/aggregates/property.ts`; value types in `src/domain/value-objects/`; the implementation
in `src/infrastructure/repositories/property-repository.ts`.

| Table (`home.`)                             | Holds                                                                                               | Class        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------ |
| `properties`                                | the root: household reference (no foreign key), `DRAFT`/`ACTIVE`/`ARCHIVED`, `version`              | CONFIDENTIAL |
| `property_addresses`                        | the current address only, replaced in place (D3)                                                    | CONFIDENTIAL |
| `property_systems`, `equipment`             | systems and their items, each created with an origin `category` fact (D6)                           | CONFIDENTIAL |
| `fact_provenance`                           | the immutable Data Architecture section 8 record of each fact; `UPDATE`/`DELETE`/`TRUNCATE` refused | CONFIDENTIAL |
| `facts`                                     | subject, attribute, scalar value and current status; only the status changes                        | CONFIDENTIAL |
| `equipment_identifiers`                     | model and serial numbers, each the typed value of one fact (D7); never rewritten                    | CONFIDENTIAL |
| `system_categories`, `equipment_categories` | category keys seeded by `0009` (D4), mirrored by `SYSTEM_CATEGORIES` and `EQUIPMENT_CATEGORIES`     | INTERNAL     |

- **Methods** (D9). `createProperty`, `loadProperty`, `saveProperty`, `listFacts(tx, id, { scope:
'current' | 'all' })`. `saveProperty` runs the `versionedUpdate` first, so a stale save writes
  nothing (`VERSION_CONFLICT` of `@fixora/platform-database`) and two saves at one version commit
  once; under that row lock it writes only the difference (address upsert, new systems, items,
  provenance rows, facts and identifiers, changed fact statuses). Any other change to a stored
  child, a new system or item without its origin fact, or an identifier that does not match its
  fact is a `TypeError` before any child write. There is no update path for provenance, an
  identifier or a fact value: a correction is a new fact whose provenance supersedes the old one,
  inside the same property only.
- **Facts stay with the house** (FD-14 statements 2 and 6). Facts hang off the property, a system or
  an item; no `home` column holds a name, e-mail, phone or provider subject. The provenance actor is
  an internal id: a `user` (Customer & Identity User id) or a registered `system` actor, checked
  with `actorViolation` of `@fixora/platform-events`; `anonymous` is refused.
- **Confidence** is stored as supplied on the 0..1 scale, unrounded, and never compared with a
  threshold (FD-03). A `source_reference` is `document:<uuid>` or `template:<uuid>` (a closed set of
  internal kinds), never text or an external identifier, because provenance is never deleted.
- **Stored text is well-formed:** address lines, city, identifier values and string fact values
  with a lone UTF-16 surrogate are a `TypeError`, since they would not load unchanged.

### Category mapping (D5)

`factCategory(sourceType, status)` reads only the immutable provenance row, so a fact's category
never changes; `listFacts` returns it with every fact. Evaluated in order:

| Rule | Provenance                                                                                                 | Category           |
| ---- | ---------------------------------------------------------------------------------------------------------- | ------------------ |
| 1    | source `USER_PROVIDED`, any status                                                                         | `USER_PROVIDED`    |
| 2    | source `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED`                                                          | `CONFIRMED`        |
| 3    | source `BUILDER_TEMPLATE`, or status `EXPECTED_TEMPLATE`                                                   | `TEMPLATE_DERIVED` |
| 4    | anything else (`AI_INFERRED`, `DOCUMENT_EXTRACTED`, `MANUFACTURER_DATA`, `PARTNER_DATA`, `SYSTEM_DERIVED`) | `INFERRED`         |

Storage refuses a `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED` status from a machine or third-party
source, in provenance (`fact_provenance_confirmed_source_check`) and in a fact's current status
(`home.facts_guard()`). `DISPUTED` and `SUPERSEDED` are read from the current status beside the
category. "Historical" has no status of its own yet (open item OI-1).

### Deferred entities

| Entity                                                                                  | Arrives with                                                                                   |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `Market`, `ServiceRegion`, `Community`                                                  | FIX-HOME-006                                                                                   |
| `Warranty`, `Manual`                                                                    | a later requirement; warranty language is FD-13                                                |
| `Document`                                                                              | Wave 2 (private R2 upload; retention FD-14 F-4)                                                |
| `PropertyObservation`                                                                   | the Diagnosis domain (Wave 2)                                                                  |
| `MaintenanceSchedule`, `MaintenanceRecord`, `ServiceHistory`, `InstalledPartProjection` | the requirements that produce them (FIX-VS-008 and others)                                     |
| `Builder`, `FloorPlan`                                                                  | a builder or floor-plan source (none in Wave 1); `BUILDER_TEMPLATE` facts are already accepted |

## Errors

`src/domain/errors/home-errors.ts`, owner FIX-HOME-001, fixed messages and no `details`:
`HOME_PROPERTY_NOT_FOUND` (404) and `HOME_WRITE_REJECTED` (500, the platform constraint or
statement error on `cause`). `DATABASE_UNAVAILABLE`, `DATABASE_COMMIT_UNKNOWN`,
`DATABASE_SERIALIZATION_FAILURE` and `VERSION_CONFLICT` pass through unchanged. The repository logs
nothing; no address line, serial number or fact value reaches an error or a log line.

## Tests

`pnpm test` runs the hermetic unit suites (value types, the D5 mapping over all 54 pairs, address
formats, actor checks, error translation, row mapping, and a fake-transaction save that loses its
connection at every statement). `pnpm test:integration` runs the real-PostgreSQL suites in
`src/infrastructure/repositories/` with `DATABASE_URL` set: `schema`, `seeds`,
`property-repository` (AC-02, AC-07), `provenance` (AC-03, AC-05), `supersession` (AC-06),
`category` (AC-04) and `failure` (AC-10), sharing `home.test-support.ts`.

## Boundary

- The public surface is the exports map only: `@fixora/domain-home-intelligence` resolves to
  `src/contracts/public.ts` and `@fixora/domain-home-intelligence/events` to `src/contracts/events.ts`. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported
  by another package.
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3); how synchronous
  public-interface calls are wired between modules is not decided by FIX-REPO-004 (see
  `domains/README.md`).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/node.json` and linted with the `node` preset since FIX-HOME-001
  (Node-dependent repositories and test support), as `customer-identity`.
- Other domains never write the `home` schema, and this domain never writes theirs.
