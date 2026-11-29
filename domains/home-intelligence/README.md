# @fixora/domain-home-intelligence

Home Intelligence domain module. Owning PostgreSQL schema: `home`. Specification:
[docs/04-domains/02-home-intelligence.md](../../docs/04-domains/02-home-intelligence.md).

> Own the Property Digital Twin: properties, systems, equipment, warranties, maintenance, documents, observations, service history projections and provenance.

## Status

FIX-REPO-004 created the skeleton. **FIX-HOME-001** added the persistent foundation: the `home`
tables (migrations `0008` and `0009` in `platform/database/migrations/`, owner
`home-intelligence`), the Property aggregate with its value types and repository interface, the
domain-private `PropertyRepository` and its domain errors, tested against a real PostgreSQL.
**FIX-HOME-003** added the lifecycles: the Property and fact transitions as eleven named, pure
domain operations in `src/domain/state-machines/`, the same rules applied again by `saveProperty`
and, for statuses and supersession, by the database (migration `0014`). **FIX-HOME-002** added the
application layer (section "Application layer" below): the Wave 1 commands and queries, their
permissions, the composition-root entry `./application` and the DTO types of the facade `.`.
**FIX-HOME-006** added the geography of FD-01 and the out-of-area waitlist (section "Geography and
the waitlist" below), the wave's first port and the facade's first function. **FIX-HOME-004** added
the canonical events (section "Events" below): the seven Wave 1 events registered under
`contracts/events/home-intelligence/` and appended by every property command through the
transactional outbox in the request transaction. The full authorization matrix and the consent and
account-deletion consumers are FIX-HOME-005's. Records: `docs/implementation/FIX-HOME-001-plan.md`,
`docs/implementation/FIX-HOME-003-plan.md`, `docs/implementation/FIX-HOME-002-plan.md`,
`docs/implementation/FIX-HOME-006-plan.md`, `docs/implementation/FIX-HOME-004-plan.md`.

## Geography and the waitlist (FIX-HOME-006)

Markets, service regions and communities are data in `home` (migration `0017`): names, the
ISO 3166-1 country, the ISO 3166-2 jurisdiction and the IANA time zone are rows, never code
constants, and a source scan fails if the launch market's zone name appears outside the seed and
tests. The seed is one placeholder market (`US`, `US-TX`, ids fixed in `0017`), one placeholder
service region (`CLOSED`, no coverage) and one placeholder community; pilot names and ZIP codes are
the founder's (FD-01 F-1, F-4) and arrive as data through the privileged commands.

- **Coverage** is a service region's list of five-digit ZIP codes (FD-01 statement 6); a ZIP belongs
  to at most one region; each replacement is kept, by version, in the append-only
  `home.service_region_coverage_versions`. A community's optional ZIP list only attributes a
  property; no Wave 1 command sets it (follow-up HOME6-F1).
- **Serviceability** (`CheckServiceability`) is ZIP-first: serviceable when an `OPEN` region of an
  `ACTIVE` market covers the ZIP (a ZIP+4 reads as its ZIP); otherwise out of area with the waitlist
  offered, naming the market when a closed region covers it. Read from PostgreSQL every time.
- **A property's market** is resolved from its address ZIP by `CreateProperty` and
  `UpdatePropertyAddress` (never a refusal, OD-HOME-006-01) and kept until the address changes; a
  coverage change never changes a recorded market. A property with **no** market whose US address
  ZIP a coverage replacement now covers gets the region's `ACTIVE` market in the same transaction,
  with one `home.property.market.record` audit row each and no event (amendment of 2026-11-26,
  FIX-VS-004 finding 1); re-applying a region's current list reaches a home created before its ZIP
  was covered. Region and community are derived on read. Every property
  response carries `geography` (market id and name, time zone, region and community), each part
  `null` when unknown.
- **Waitlist:** `JoinWaitlist` reads the homeowner's `waitlist` consent at decision time through the
  port `src/application/ports/waitlist-consent.ts` (declared in the manifest's `ports`; the API's
  composition-root adapter calls Customer & Identity's `getEffectiveConsent` on the decision pool,
  ADR-0011 S2 and P1). Not granted: `HOME_WAITLIST_CONSENT_REQUIRED`; failed, timed out or unknown:
  `HOME_WAITLIST_CONSENT_UNAVAILABLE` (503, retryable); nothing is written either way. A served ZIP
  is `HOME_WAITLIST_AREA_SERVED` for a new join only: a second join for a ZIP returns the existing
  entry whatever the coverage says today. The join response carries the entry id, the market and the
  time only, never the ZIP, because an idempotent success body is kept for 30 days. An entry holds the user
  id, the ZIP and the market only. `LeaveWaitlist` and `RemoveUserWaitlistEntries` (the user, or a
  system actor the operation names: none until FIX-HOME-005 registers its consumers) share one hard
  delete, one audit row per entry, with no ZIP. No command writes consent.
- **Administration** (`geography.manage`, `platform_admin` only in Wave 1): `UpdateMarket` (name and
  IANA time zone), `RenameServiceRegion`, `RenameCommunity`, `UpdateServiceRegionCoverage`,
  `OpenServiceRegion`, `CloseServiceRegion`, each versioned and audited with before and after
  summaries (names, state, time zone, versions, coverage version and size; never the ZIP list).
  Reads: `ListMarkets` (`geography.read`) and `GetWaitlistDemand` (`waitlist.read-demand`, counts by
  ZIP and market, never a user).
- **Facade** (`public.ts`): `createHomeIntelligenceFacade({ database }).getGeographyPath(id)`, for a
  market or service region: `{ found, level, path: { country, state, market, serviceRegion? } }`
  (ADR-0010 PE-3), read by FIX-RISK-005's routes; no `Transaction` in its types.
- **Permissions** (`HOME_GEOGRAPHY_PERMISSIONS`, no resource type): `serviceability.check`,
  `waitlist.join`, `waitlist.leave`, `waitlist.read` (held by `homeowner` and `platform_admin`) and
  `geography.read`, `geography.manage`, `waitlist.read-demand` (`platform_admin`), landed by the
  Customer & Identity migration `0018_identity-home-geography-permissions.sql` (ADR-0012 R11).
- **Observability:** the `home command` log line names `market_id` when known; counters
  `home.serviceability_checks` (`result`) and `home.commands`; gauge `home.waitlist.size`
  (`market_known`: a metric label never names an identifier, so the size of each market comes from
  `GetWaitlistDemand`), set by `observations.waitlistSize()` from committed rows after the request
  transaction has committed (the API route's `afterCommit` hook), never from inside it.
- **Errors:** `HOME_WAITLIST_CONSENT_REQUIRED` (422), `HOME_WAITLIST_CONSENT_UNAVAILABLE` (503),
  `HOME_WAITLIST_AREA_SERVED` (409), `HOME_WAITLIST_ENTRY_NOT_FOUND` (404),
  `HOME_GEOGRAPHY_NOT_FOUND` (404), `HOME_SERVICE_REGION_TRANSITION_INVALID` (409),
  `HOME_POSTAL_CODE_COVERED` (409); an invalid ZIP or time zone is `HOME_REQUEST_INVALID` naming the
  field, never the value.
- **Specification:** the `WaitlistEntry` entity and these operations join specification sections 3,
  7 and 8 (and the manifest lists) with the amendment OD-HOME-006-03, drafted in the record.

## Application layer (FIX-HOME-002)

Commands in `src/application/commands/`, queries in `src/application/queries/`, composed by
`createHomeIntelligenceApplication({ database, outbox, logger, telemetry, waitlistConsent })` of
the `./application` entry (`src/contracts/application.ts`; the pattern of OD-ID-002-04), which only
the bootstraps and route modules of `apps/*` import. The `outbox` (FIX-HOME-004 D5) is required: a
composition without one cannot drop events silently. Commands take `(tx, input)` and run in the API request transaction;
queries open their own read transaction. Nothing here authorises: each `apps/api` route declares
its permission and resource (ADR-0011 S5), and the domain checks no permission and branches on no
role.

| Command                 | Operation (FIX-HOME-003)                  | Permission (resource)            | Audit action                   |
| ----------------------- | ----------------------------------------- | -------------------------------- | ------------------------------ |
| `CreateProperty`        | `createProperty`                          | `property.create` (`household`)  | `home.property.create`         |
| `UpdatePropertyAddress` | `updatePropertyAddress` (never activates) | `property.update` (`property`)   | `home.property.address.update` |
| `ActivateProperty`      | `activateProperty`                        | `property.activate` (`property`) | `home.property.activate`       |
| `ArchiveProperty`       | `archiveProperty`                         | `property.archive` (`property`)  | `home.property.archive`        |
| `AddPropertySystem`     | `addPropertySystem`                       | `property.update` (`property`)   | `home.property_system.add`     |
| `AddEquipment`          | `addEquipment`                            | `equipment.write` (`property`)   | `home.equipment.add`           |
| `IdentifyEquipment`     | `identifyEquipment`                       | `equipment.write` (`property`)   | `home.equipment.identify`      |
| `DisputePropertyFact`   | `disputeFact`                             | `fact.dispute` (`property`)      | `home.fact.dispute`            |
| `SupersedePropertyFact` | `supersedeFact`                           | `property.update` (`property`)   | `home.fact.supersede`          |

Queries: `GetProperty`, `GetPropertyTwin`, `ListEquipment`, `GetEquipment`,
`GetProvenanceHistory` (`property.read` on `property`) and `listPropertiesByIds`, the by-ids read
behind the composed property list (`property.list`, no resource; ADR-0011 R1). Not exposed in Wave
1: `ConfirmPropertyFact`, `recordFact` and the other section 7 commands.

- **Order (specification section 7):** the closed body (`HOME_REQUEST_INVALID`, field names only),
  the load (`HOME_PROPERTY_NOT_FOUND`), the expected version (`VERSION_CONFLICT`,
  `details.current_version`), the operation (FIX-HOME-003 codes), `saveProperty`, the market
  record (FIX-HOME-006), one audit row (`recordAuditEvent`) and one canonical event
  (`outbox.append`, FIX-HOME-004: the last write) in the same transaction, then the DTO and the
  operation's `TransitionRecord`.
- **Assertions:** every fact a command records is `USER_PROVIDED` (status `REPORTED`), by the
  acting user, observed at the request time. No request field chooses a source or a status. A
  dispute carries no reason in Wave 1 (follow-up HOME2-F1).
- **Audit summaries:** status, version and new ids and statuses only; never an address line, a
  category value, a serial, a model or a fact value.
- **Observability:** one `home command` log line (`domain`, `operation`, `aggregate_type`,
  `aggregate_id`, `market_id`, `result`, `error_code`, and for a committed property command the
  `event_type` and `event_count` of the event it appended, never the payload) and the
  `home.commands` counter per command.

## Events (FIX-HOME-004)

The seven Wave 1 events of specification section 9 that a Wave 1 command produces are `registered`
in `contracts/events/registry.json` with strict payload schemas and examples under
`contracts/events/home-intelligence/` (`pii_classification` `INTERNAL`, `retention_class`
`delivered-outbox-event`; `contracts/events/README.md`). Identities, the producer
(`home-intelligence`) and the aggregate type (`Property`) are in `src/contracts/events.ts` (the
`./events` entry), the payload types in `@fixora/event-types` (re-exported there), the builders in
`src/application/commands/home-events.ts`.

| Command                                                        | Event                      | Payload (besides `property_id`, `property_version`)                                                                                   |
| -------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `CreateProperty`                                               | `PROPERTY_CREATED`         | `household_id`, `created_by_user_id`, `status` (ADR-0011 "Property creation": Customer & Identity grants access from it)              |
| `UpdatePropertyAddress`, `ActivateProperty`, `ArchiveProperty` | `PROPERTY_UPDATED`         | `changed` (`address` or `status`), `status { from, to }`; never the address                                                           |
| `AddPropertySystem`                                            | `PROPERTY_SYSTEM_ADDED`    | `system_id`, `fact_id` (the category fact, the provenance reference), `fact_status`, `source_type`                                    |
| `AddEquipment`                                                 | `EQUIPMENT_ADDED`          | `system_id`, `equipment_id`, `fact_id`, `fact_status`, `source_type`                                                                  |
| `IdentifyEquipment`                                            | `EQUIPMENT_IDENTIFIED`     | `equipment_id`, `identifier_type` (`model`, `serial`), `fact_id`, `fact_status`, `source_type`, `superseded_fact_id`; never the value |
| `DisputePropertyFact`                                          | `PROPERTY_FACT_DISPUTED`   | `fact_id`, `subject { type, id }`, `attribute`, `previous_status`, `fact_status`                                                      |
| `SupersedePropertyFact`                                        | `PROPERTY_FACT_SUPERSEDED` | `superseded_fact_id`, `previous_status`, `successor_fact_id`, `successor_status`, `source_type`, `subject`, `attribute`               |

- **Envelope:** `aggregate_type` `Property` and the property id; `occurred_at` the saved root's
  `created_at` or `updated_at` (the transaction time the audit row also carries); `actor_type`
  `user` with the acting user's internal id; `market_id` the property's market as recorded after
  the save (an address change carries the market it just resolved), or `null`; `causation_id`
  `null`; the correlation of the unit of work, which the API mints as a uuid.
- **Atomicity:** the append is the last write of the request transaction, so the state, the market
  record, the audit row and the event commit or roll back together; a payload the contracts refuse
  (`EVENT_CONTRACT_VIOLATION`), a failing append or a failure after it leaves nothing. An idempotent
  replay returns the committed response and appends nothing.
- **Payloads are facts, not rows:** identifiers, statuses, source types, attribute keys and the
  aggregate version; never a fact value, a category key, an identifier value, an address part, a
  name, an e-mail or a phone. The contract suite holds every payload string to a uuid, a closed enum
  or the attribute-key pattern.
- **Pending:** `PROPERTY_FACT_INFERRED`, `PROPERTY_FACT_CONFIRMED`, `WARRANTY_RECORDED`,
  `WARRANTY_EXPIRING`, `MAINTENANCE_DUE`, `MAINTENANCE_COMPLETED`, `PROPERTY_DOCUMENT_ATTACHED`: no
  Wave 1 command produces them. The geography and waitlist commands publish no event.
- **Consumed:** nothing in Wave 1. The specification's section 10 events are produced by later
  waves; the `CONSENT_WITHDRAWN` and account-deletion consumers are FIX-HOME-005's, on the consumer
  runner FIX-ID-004 delivers. The first consumer of `PROPERTY_CREATED` is Customer & Identity's
  (FIX-ID-004), which reads the payload through the registered schema (ADR-0011 E1).
- **DTOs** (`src/application/queries/dto.ts`, re-exported as types by `public.ts`): every fact shows
  its provenance and its category; an identifier fact's value is `null`, the model and serial
  appear only on an equipment item's `identifiers` in reads, never in a command response.
- **Permission rows:** the eight keys of `HOME_PERMISSIONS` are landed in `identity.permissions`, with
  `platform_admin` linked to each, by the Customer & Identity migration
  `0016_identity-home-permissions.sql` (ADR-0012 R11). The `owner` and `member` cells (members view
  and edit details; create, activate and archive stay with owners until OD-HOME-002-01) are an
  input to FIX-ID-005, which defines where household-role grants are stored.

## Property aggregate

One aggregate, one repository (decision D9). Types and the `PropertyRepository` interface in
`src/domain/aggregates/property.ts`; value types in `src/domain/value-objects/`; the implementation
in `src/infrastructure/repositories/property-repository.ts`.

| Table (`home.`)                             | Holds                                                                                               | Class        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------ |
| `properties`                                | the root: household reference (no foreign key), `DRAFT`/`ACTIVE`/`ARCHIVED`, `version`              | CONFIDENTIAL |
| `fact_disputes`                             | who disputed a stored fact and when, with an optional reason key; one row per fact; append-only     | CONFIDENTIAL |
| `property_addresses`                        | the current address only, replaced in place (D3)                                                    | CONFIDENTIAL |
| `property_systems`, `equipment`             | systems and their items, each created with an origin `category` fact (D6)                           | CONFIDENTIAL |
| `fact_provenance`                           | the immutable Data Architecture section 8 record of each fact; `UPDATE`/`DELETE`/`TRUNCATE` refused | CONFIDENTIAL |
| `facts`                                     | subject, attribute, scalar value and current status; only the status changes                        | CONFIDENTIAL |
| `equipment_identifiers`                     | model and serial numbers, each the typed value of one fact (D7); never rewritten                    | CONFIDENTIAL |
| `system_categories`, `equipment_categories` | category keys seeded by `0009` (D4), mirrored by `SYSTEM_CATEGORIES` and `EQUIPMENT_CATEGORIES`     | INTERNAL     |

- **Methods** (D9). `createProperty`, `loadProperty`, `saveProperty`, `listFacts(tx, id, { scope:
'current' | 'all' })`. `createProperty` stores `DRAFT` only. `saveProperty` first locks the stored
  row (`SELECT ... FOR UPDATE`) and checks the version (`VERSION_CONFLICT` of
  `@fixora/platform-database`, so a stale save writes nothing and two saves at one version commit
  once), the archived status, the property transition and the address, then runs the
  `versionedUpdate`; under that row lock it checks the fact rules of FIX-HOME-003 and writes only
  the difference, in this order: address upsert, new systems and items, dispute rows, changed fact
  statuses, then new provenance rows, facts and identifiers. Any other change to a stored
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
category. "Historical" has no status of its own yet (open item OI-1). A `USER_PROVIDED` fact is
always asserted `REPORTED` (FIX-HOME-003 D3), a status that reads neither as confirmed nor as
inferred or template; its category stays `USER_PROVIDED` in every status it can reach.

## Lifecycles (FIX-HOME-003)

Every state change is one of eleven pure, synchronous operations in `src/domain/state-machines/`:
`createProperty`, `updatePropertyAddress`, `activateProperty`, `archiveProperty`,
`addPropertySystem`, `addEquipment` (`property-operations.ts`) and `recordFact`, `disputeFact`,
`supersedeFact`, `confirmFact`, `identifyEquipment` (`fact-operations.ts`). Each takes a loaded,
frozen `PropertyAggregate` (`createProperty` its input only), an ADR-0012 actor and `options?: {
registry }`, and returns `{ state, transition }`: the next `PropertyState` for `saveProperty`, and a
transition record (operation, property id, version read, old and new property status, fact ids with
old and new statuses, source type, actor; never a value) for FIX-HOME-004's events. Times and ids are
inputs; no clock is read. A refusal throws and leaves the input unchanged. Operations do not chain on
unsaved state: a two-step command saves between steps and continues from the aggregate
`saveProperty` returns.

**Property** (`value-objects/property-lifecycle.ts`, `propertyTransition`):

| From \ to  | `DRAFT`                            | `ACTIVE`                             | `ARCHIVED`                         |
| ---------- | ---------------------------------- | ------------------------------------ | ---------------------------------- |
| creation   | `createProperty` (the only start)  | `HOME_PROPERTY_TRANSITION_INVALID`   | `HOME_PROPERTY_TRANSITION_INVALID` |
| `DRAFT`    | unchanged (an ordinary save)       | `activateProperty`, needs an address | `archiveProperty`                  |
| `ACTIVE`   | `HOME_PROPERTY_TRANSITION_INVALID` | unchanged (an ordinary save)         | `archiveProperty`                  |
| `ARCHIVED` | `HOME_PROPERTY_ARCHIVED`           | `HOME_PROPERTY_ARCHIVED`             | `HOME_PROPERTY_ARCHIVED`           |

`ARCHIVED` is terminal: every operation and every `saveProperty` of a stored archived property is
refused with `HOME_PROPERTY_ARCHIVED`. One exception is named and not built here: FD-14 statement 2
requires a deleted account's household reference to be removable from any property, archived or
not, through the path FIX-HOME-005 and FIX-HOME-006 own (D14). The database guards the status column
only (`properties_status_transition_check`); the archived refusal of other changes is the
repository's, so a later `home` write path applies it itself or is that exception.
`activateProperty` and the `DRAFT -> ARCHIVED` edge are not yet in the specification (open decision
OD-HOME-003-01).

**Facts** (`value-objects/provenance.ts`, `initialStatuses`, `factStatusChange`). A fact starts at
the status its source may assert:

| Source                                                                                     | Initial status                     |
| ------------------------------------------------------------------------------------------ | ---------------------------------- |
| `USER_PROVIDED`                                                                            | `REPORTED`                         |
| `BUILDER_TEMPLATE`                                                                         | `EXPECTED_TEMPLATE`                |
| `DOCUMENT_EXTRACTED`, `MANUFACTURER_DATA`, `PARTNER_DATA`, `AI_INFERRED`, `SYSTEM_DERIVED` | `INFERRED` or `EXPECTED_TEMPLATE`  |
| `HUMAN_REVIEWED`, `TECHNICIAN_CONFIRMED`                                                   | the same-named status, `user` only |

In place, a stored fact moves only to `DISPUTED` (from any live status, through `disputeFact`, with
its `fact_disputes` row) or to `SUPERSEDED` (from any status but `SUPERSEDED`, always with a
successor in the same save); `SUPERSEDED` is final and every other move is
`HOME_FACT_TRANSITION_INVALID`. The ladder `EXPECTED_TEMPLATE -> INFERRED -> HUMAN_REVIEWED ->
TECHNICIAN_CONFIRMED` is a lineage of facts linked by `supersedes_fact_id`, each with its own
provenance, never a rewrite. Rules:

- **One current fact** per subject and attribute; current means not `SUPERSEDED`, so a `DISPUTED`
  fact is current (D5). `recordFact` refuses a second one (`HOME_FACT_CURRENT_EXISTS`), a correction
  supersedes, and the unique partial index `facts_one_current_key` refuses any write that bypasses
  the domain.
- **Confirmation** (`confirmFact`) creates a successor with a `HUMAN_REVIEWED` or
  `TECHNICIAN_CONFIRMED` source, the target's value or a corrected one, and supersedes the target;
  only a `user` actor confirms (`HOME_FACT_CONFIRMATION_ACTOR_INVALID` for `anonymous` and every
  `system` actor, checked first). A `user` may also record a confirmed fact with no current
  predecessor (`recordFact`, a first `identifyEquipment`). No confidence is read (FD-03).
- **Precedence** (safe default of OD-HOME-003-03): a fact asserted as confirmed is superseded only
  through `confirmFact`, by a successor of higher rank, or equal rank with a corrected value, or
  equal rank keeping the value when the target is `DISPUTED` (a re-affirmation that resolves the
  dispute) (`EXPECTED_TEMPLATE`, `INFERRED`, `REPORTED` < `HUMAN_REVIEWED` < `TECHNICIAN_CONFIRMED`).
  `supersedeFact` and a repeat `identifyEquipment` take a non-confirming source only
  (`HOME_FACT_SOURCE_INVALID`).
- **Identification** (`identifyEquipment`) records an `identifier.model` or `identifier.serial` fact
  with its identifier row; a later one supersedes the earlier, whose row stays readable.
- **Categories.** `category_key` on a system or item stays the category as first recorded; the
  current `category` fact is the one a reader shows. An item's category must belong to its system's
  category, except `other` (`HOME_EQUIPMENT_CATEGORY_MISMATCH`).
- `REPORTED`, the lineage reading and the user-only confirming source are not yet in the
  specification (open decision OD-HOME-003-02).

**Check order.** Every operation but `createProperty` and `confirmFact`: the archived status, then
the actor (a confirming source first needs a `user`, then `actorViolation` with the given registry,
then the operation's system-actor list), then its own rules. `confirmFact`: the actor type, the
archived status, the actor's shape, then the target and the rank. `createProperty`: the actor only.

**System actors** (ADR-0012). `OPERATION_SYSTEM_ACTORS` names the registry keys each operation
accepts; every list is empty in Wave 1, so a registered `system` actor is refused with
`HOME_ACTOR_INVALID`. A requirement that adds a system-actor caller adds its key, with a test.

**Second layer.** `saveProperty` applies the same tables to the state it is given (a hand-built
state bypasses nothing), and `0014` adds named database refusals: `fact_provenance_initial_status_check`,
`fact_provenance_confirmed_actor_check`, `facts_one_current_key`, and in `home.facts_guard()`
`facts_initial_status_check`, `facts_superseded_final_check`, `facts_status_transition_check`,
`facts_dispute_record_check`, `facts_supersession_check` and `facts_supersession_precedence_check`;
`fact_provenance_supersedes_fact_id_key` (one successor per fact); and, checked at commit by
deferred constraint triggers, `facts_superseded_successor_check` (a fact moved to `SUPERSEDED` is
named by a successor, so a direct write cannot retire a confirmed fact and put an unlinked weaker
one in its place) and `fact_disputes_fact_status_check` (a dispute row is for a live fact that has
moved to `DISPUTED`, or was superseded by a second save in the same transaction). A database refusal reaches the caller as `HOME_WRITE_REJECTED` with the constraint on its cause.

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

`src/domain/errors/home-errors.ts`, fixed messages. Owner FIX-HOME-001, no `details`:
`HOME_PROPERTY_NOT_FOUND` (404) and `HOME_WRITE_REJECTED` (500, the platform constraint or
statement error on `cause`). Owner FIX-HOME-003 (`HOME_LIFECYCLE_ERRORS`): `HOME_PROPERTY_TRANSITION_INVALID`,
`HOME_PROPERTY_ARCHIVED`, `HOME_PROPERTY_ADDRESS_REQUIRED`, `HOME_FACT_TRANSITION_INVALID`,
`HOME_FACT_CURRENT_EXISTS` (409); `HOME_FACT_NOT_FOUND`, `HOME_SUBJECT_NOT_FOUND` (404);
`HOME_FACT_SOURCE_INVALID`, `HOME_FACT_CONFIRMATION_ACTOR_INVALID`,
`HOME_EQUIPMENT_CATEGORY_MISMATCH`, `HOME_ACTOR_INVALID` (422). Their `details` hold only
`current_status`, `target_status` and `operation` (`HOME_ERROR_DETAIL_KEYS`), each a closed-set
value. A malformed input is a `TypeError` naming the field, never its value. `DATABASE_UNAVAILABLE`, `DATABASE_COMMIT_UNKNOWN`,
`DATABASE_SERIALIZATION_FAILURE` and `VERSION_CONFLICT` pass through unchanged. The repository logs
nothing; no address line, serial number or fact value reaches an error or a log line. Owner
FIX-HOME-002: `HOME_REQUEST_INVALID` (400), whose `details.fields` names the fields at fault (`body`
for a field the operation does not define), never their values.

## Tests

`pnpm test` runs the hermetic unit suites (value types, the D5 mapping over every source and
status pair, address formats, actor checks, error translation, row mapping, a fake-transaction save
that loses its connection at every statement, and in `src/domain/state-machines/` the property and
fact transition tables, every operation's refusals and the redaction of error details). `pnpm test:integration` runs the real-PostgreSQL suites in
`src/infrastructure/repositories/` with `DATABASE_URL` set: `schema`, `seeds`,
`property-repository` (AC-02, AC-07), `provenance` (AC-03, AC-05), `supersession` (AC-06),
`category` (AC-04) and `failure` (AC-10), sharing `home.test-support.ts`, and the FIX-HOME-003
suites `transitions` (persisted transitions, both guard layers, concurrent transitions) and
`one-current` (one current fact per subject and attribute, also under concurrency). FIX-HOME-002 adds
`src/application/commands/commands.test.ts` (request validation, handler order, assertions, DTO
categories, the entry's surface); its API suites live in `apps/api` (`home-*.integration.test.ts`).
FIX-HOME-004 adds `home-events.test.ts` (the builders), `home-events.contract.test.ts` under
`pnpm test:contract` and `pnpm test` (the registered contracts and examples, the producer's envelopes
through the real outbox validation, the redaction rule over every payload schema) and
`home-events.integration.test.ts` (one event per command, the market on the envelope, atomicity);
its API suite is `apps/api/src/home-events.integration.test.ts`.

## Authorization matrix and audit inventory (FIX-HOME-005 part A)

Proved in `apps/api` (`home-matrix`, `home-audit`, `home-concurrency`, `home-failures`,
`home-policy-review`; plan `docs/implementation/FIX-HOME-005-plan.md` sections 1.2.1 to 1.2.4).
Every non-2xx cell writes no `home`, audit, outbox or idempotency row.

| Routes                                | anonymous | stranger                         | `market`-only     | member                    | owner | admin |
| ------------------------------------- | --------- | -------------------------------- | ----------------- | ------------------------- | ----- | ----- |
| `GET /properties`                     | 401       | 200                              | 403               | 200                       | 200   | 200   |
| `POST /properties`                    | 401       | 403                              | 403               | 403 (OD-HOME-002-01)      | 201   | 201   |
| 5 property reads                      | 401       | 404                              | 404               | 200                       | 200   | 200   |
| 6 property detail commands            | 401       | 404                              | 404               | 2xx                       | 2xx   | 2xx   |
| activate, archive                     | 401       | 404                              | 404               | 403 (OD-HOME-002-01)      | 200   | 200   |
| any command on an `ARCHIVED` property | 401       | 404                              | 404               | 409, or 403 where refused | 409   | 409   |
| serviceability, waitlist self-service | 401       | 2xx (own entries; another's 404) | 403               | 2xx                       | 2xx   | 2xx   |
| 8 administration routes               | 401       | 403                              | 403 (ADR-0012 R9) | 403                       | 403   | 200   |

A caller who may see a property but lacks a command's key answers 403; on the read routes the key is
the visibility check, so the refusal is 404 (OD-HOME-002-02, open, kept). The authoriser unavailable
or answering a malformed decision is 503 `AUTH_AUTHORIZER_UNAVAILABLE` on every route, and so is the
real `Authorizer` failing to read its permission data. The matrix runs under the test authoriser and
under the real Customer & Identity `Authorizer`. A user holding only a `market` assignment answers
403 on every route, `GET /properties` included (R9); one who also holds the automatic `homeowner`
assignment answers 200 with an empty list there.

Audit: exactly one row per material action, 19 actions - `home.property.{create, address.update,
activate, archive}`, `home.property_system.add`, `home.equipment.{add, identify}`, `home.fact.{dispute,
supersede}`, `home.market.update`, `home.service_region.{rename, coverage.replace, open, close}`,
`home.community.rename`, `home.waitlist_entry.{join, leave, remove}` and `home.property.market.record`
(amendment of 2026-11-26: the coverage command also writes one such row per property whose market it
records, beside its own `coverage.replace` row) - with the internal actor id, the request and
correlation ids and the resource, and no address part, ZIP code, serial, model, fact or
category value. Queries, a repeat join, refusals and failures write none; a denial is a request log
line, never an audit row. No Wave 1 Home command is policy-governed, so the domain declares no
`EvaluatePolicy` port.

## Boundary

- The public surface is the exports map only: `@fixora/domain-home-intelligence` resolves to
  `src/contracts/public.ts` (DTO types only), `@fixora/domain-home-intelligence/events` to
  `src/contracts/events.ts` and `@fixora/domain-home-intelligence/application` to
  `src/contracts/application.ts` (composition roots only; no repository is exported). The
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

## Waitlist deletion (FIX-HOME-007, ADR-0017)

The Home side of the two-phase deletion protocol for a user's waitlist entries, built and **not
switched on** (`docs/runbooks/home-waitlist-deletion.md`). Migration `0046` (provisional number;
renumbered at merge) adds `home.waitlist_deletion_intents` (the tombstone with its erasure cutoff `entries_cutoff_at`, separate from the veto-window anchor `requested_at`: reason
`CONSENT_WITHDRAWN` or `ACCOUNT_DELETION`, generation, state `REQUESTED`/`CLEARED`/`VETOED`/`DELETED`,
the end of the veto window; a guard keeps identity fixed, state moves one-way, `DELETED` final and
no row deletable). `./application` exports composable units; no deployable composes them.

| Export                                                                                        | What it does                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createWaitlistDeletionConsumers`                                                             | The five consumers under `consumeOnce`: `home-intelligence.account-deleted` (`USER_DELETION_DUE`), `.consent-withdrawn` (`CONSENT_WITHDRAWN`, waitlist consent only), `.deletion-cleared`, `.deletion-vetoed`, `.deletion-reopened` |
| `recordWaitlistAccountDeletionIntent`, `recordWaitlistConsentWithdrawalIntent`                | Phase 1: an intent when the user has entries, and `HOME_WAITLIST_DELETION_REQUESTED` through the outbox in the same transaction. No entry is touched                                                                                |
| `applyWaitlistDeletionClearance`, `applyWaitlistDeletionVeto`, `reopenWaitlistDeletionIntent` | Store Trust & Risk's answers; a stale generation is skipped                                                                                                                                                                         |
| `runWaitlistHardDeletePass`                                                                   | Phase 3: deletes the entries (created at or before the intent's `entries_cutoff_at`) of intents that are cleared and past their window, one audit row per entry (id and market, never the ZIP)                                      |

Home asks no hold question itself: the hold check is Trust & Risk's own consumer
(`trust-risk.home-deletion-requested`, then the existing sweep). `LeaveWaitlist` stays immediate and
is outside the protocol. Not built, open: clearing the household reference and provenance person
links on account deletion (`OD-HOME-007-01`). Nothing is deleted in a real environment while no
`trust-risk.deletion-veto-window` version is ACTIVE.

## Service history (FIX-HOME-008)

The completed-work learning projections (ADR-0011 R2; record `docs/implementation/FIX-HOME-008-plan.md`). Five consumers, composed by `fixora-worker` (`createServiceHistoryConsumers` on `./application`), each under its registered consumer actor:

| Consumer                                        | Event                             | Writes                                                                              |
| ----------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| `home-intelligence.service-requested`           | `SERVICE_REQUESTED` (Fulfillment) | `home.service_request_links`: the property and the creator of the request           |
| `home-intelligence.work-completed`              | `WORK_COMPLETED`                  | `home.service_history_entries`                                                      |
| `home-intelligence.technician-finding-recorded` | `TECHNICIAN_FINDING_RECORDED`     | `home.service_history_findings` (a reference, never the text)                       |
| `home-intelligence.part-installed`              | `PART_INSTALLED`                  | `home.installed_part_projections` (quantity and instants; no make, model or serial) |
| `home-intelligence.service-outcome-recorded`    | `SERVICE_OUTCOME_RECORDED`        | `home.service_history_outcomes` (the code, never the summary)                       |

- **Shape.** Code under `src/infrastructure/projections/` (`ARCH_PROJECTION_IMPORT`: no command or domain module imports it); FIX-HOME-008's migration. Every table is insert-only and keyed by the projected record's id; links (work order -> request -> property) and statuses (`CURRENT`, `SUPERSEDED` with the successor) are resolved on read, so duplicate and out-of-order delivery give one result. A different copy of a stored record throws (the runner retries, then records it in `platform.job_failures`).
- **Read.** `queries.listServiceHistory(propertyId, requestingUserId, after?)` (`ListServiceHistory`): newest first, pages of 50, no actor id and no text; only the entries whose linked request `requestingUserId` created (OD-W7-09 placeholder C, enforced in the query; an entry without a request link is never returned); unknown or archived property: `HOME_PROPERTY_NOT_FOUND`. Property access is authorised by the route, which FIX-HO-015 adds.
- **Not built here (FIX-HO-015).** No HTTP route: FIX-HO-015 adds it. The equipment facts (Part 2) are FIX-SVC-008's, below.
- **Retention and privacy.** Five deferred retention classes (`home-service-*`, `home-installed-part-projection`); outside the personal privacy export (FIX-ID-006 C10). `actor_id` on every table and `requester_user_id` on the request link are pseudonymous person references, kept unchanged on an account erasure until G-HOME-008-2 is decided (deciding it needs a migration relaxing the append-only triggers).

## Technician-confirmed equipment facts (FIX-SVC-008; FIX-HOME-008 Part 2)

The consumer `home-intelligence.part-installed-equipment-facts` of `PART_INSTALLED` versions 1 and 2 (`createEquipmentFactConsumer` on `./application`, composed by `fixora-worker`; record `docs/implementation/FIX-SVC-008-plan.md`). From a version 2 part that names an equipment item of the request's linked property it records the make (`manufacturer`), model (`identifier.model`) and serial (`identifier.serial`) through the FIX-HOME-003 operations: source `TECHNICIAN_CONFIRMED`, the technician as actor, `work_order:<id>` as source reference, one save and one `PROPERTY_FACT_CONFIRMED` per fact. The supersession rule is `planTechnicianConfirmation` (`src/domain/state-machines/technician-confirmation.ts`; OD-W7-22 option A). One ledger row per part in `home.part_equipment_fact_records` (dedupe, correction and outcome); a mismatch a person must resolve writes one `home.equipment-fact.needs-person` audit row with a closed code. It lives under `src/infrastructure/projections/` because it reads the request link (a projection) as a cross-check that can only refuse. Query `listEquipmentForTechnician(propertyId, caseEquipmentId)` (`ListEquipmentForTechnician`): every equipment item's id and category key and the systems' categories, nothing else (G-SVC-008-1 decided 2026-11-29, founder round 31: option A; `docs/01-business/founder-decisions/founder-round-31.md`). No make, model or serial number in a log line, an audit row, a metric label or an error.

## Warranty and maintenance records (FIX-HOME-009)

The homeowner's own warranty entries and maintenance records (FD-13 option A; OD-W7-05 placeholder; record `docs/implementation/FIX-HOME-009-plan.md`). Each is its own insert-only aggregate outside the `Property` aggregate: no property version step, no `expected_version`.

| Command                       | Routes (permission `property.update`, resource `property`)                                            | Audit action                     | Event                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------- | ----------------------- |
| `RecordWarranty`              | `recordWarranty`, `correctWarranty` (`.../warranties/{warrantyId}/correction`)                        | `home.warranty.record`           | `WARRANTY_RECORDED`     |
| `RecordMaintenanceCompletion` | `recordMaintenanceCompletion`, `correctMaintenanceRecord` (`.../maintenance-records/{id}/correction`) | `home.maintenance_record.record` | `MAINTENANCE_COMPLETED` |

- **What is stored.** A subject (the property, a system or an equipment item of the same property), and as entered: a warranty's provider name (1 to 200 characters) and optional start and end dates (an end before the start is refused); a maintenance record's date and description (1 to 4000 characters). Source `USER_PROVIDED`, status `REPORTED`, the acting user. No coverage, expiry, due, interval or insurance field exists, and nothing is computed from a date.
- **Corrections.** A complete new entry naming its predecessor (`HOME_RECORD_NOT_FOUND` when unknown or of another property, `HOME_RECORD_SUPERSEDED` when already corrected); a record has at most one successor, so of two concurrent corrections one is recorded. The predecessor is kept and reads `SUPERSEDED`.
- **Order.** The closed body before any statement; the property row `FOR SHARE` (the only lock; no ZIP lock, no market is recorded; `HOME_PROPERTY_NOT_FOUND`, `HOME_PROPERTY_ARCHIVED`); the subject (`HOME_SUBJECT_NOT_FOUND`); the predecessor; the insert; one audit row and one event with ids and codes only (never the entered text or a date).
- **Reads.** `queries.listWarranties(propertyId, after?)` and `queries.listMaintenanceRecords(propertyId, after?)` (`property.read`): newest first, pages of 50, superseded entries with their successor, no actor id. An archived property's entries are still read.
- **Not built.** `MaintenanceSchedule`, `CreateMaintenanceSchedule`, `GetWarrantyStatus`, `GetMaintenanceDue`, `MaintenanceDueScan`, `WarrantyExpirationScan`, `WARRANTY_EXPIRING`, `MAINTENANCE_DUE` (OD-W7-05, OD-W7-10; FD-13 statement 2). Completed-job maintenance (G-HOME-009-1) and part warranties (G-HOME-009-2).
- **Retention and privacy.** Two deferred classes (`home-warranty`, `home-maintenance-record`); outside the personal privacy export (FIX-ID-006 C10); kept with the house on an account erasure until G-HOME-009-3 is decided; the schema refuses UPDATE, DELETE and TRUNCATE.
