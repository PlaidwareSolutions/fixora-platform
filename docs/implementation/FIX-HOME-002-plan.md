# FIX-HOME-002 - Implementation Record

**Requirement:** `docs/requirements/wave-1/FIX-HOME-002.md` (Home Intelligence: command/query application layer; Wave 1, sequence 10 of 21, P0; owner `home-intelligence`; dependencies FIX-HOME-001 (#157), FIX-HOME-003 (#163), FIX-ID-002 (#164), FIX-API-003, FIX-API-004, all DONE on `main`, and ADR-0011, Accepted). Prompt: `docs/prompts/wave-1/FIX-HOME-002_CLAUDE_PROMPT.md`. Review tier **HIGH**: authorisation wiring and CONFIDENTIAL property data (addresses, serial numbers).
**Branch and PR:** `req/FIX-HOME-002-property-commands` (the prompt suggests `-home-application-layer`; only the name differs), from `main` `ba7eea5` (after #164), in the worktree `/Users/nawaz/projects/fixora-home002`; draft pull request #171, opened when work began (`e93a1af`). `main` holds migrations `0001` to `0015`, so this requirement's migration is `0016`. FIX-RISK-002 (#167) runs in parallel and may also claim `0016`; the lead renumbers an unapplied file at merge (FIX-ID-001 D3).
**Owner decisions that bind:** ADR-0010, ADR-0011 and ADR-0012, Accepted 2026-11-02. OD-0012-1 and OD-ID-005-01 (household roles `owner` and `member`; members view and edit property details; ADR-0012 R20). OD-HOME-006-01 (out-of-area creation allowed, no policy). OD-HOME-003-01 and -02 (activation, `DRAFT -> ARCHIVED`, `REPORTED`; specification amendment of #166) and OD-HOME-003-03's safe default. OD-ID-002-04 (the `./application` composition entry, confirmed by the founder as the standard pattern). OD-ID-002-03 (the `homeowner` role is assigned at sign-up, implemented by FIX-ID-005 and FIX-HO-001; tests use the fake authoriser). OD-HO-001-04 (Stytch chosen; every Wave 1 requirement still uses the `platform/auth` port and its test provider). FD-14 statements 2, 3 and 8.
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted. Reserved items are listed in section 1.4 and never decided here; only the part that depends on one stops. The two HIGH-tier plan critiques (feasibility, governance) are recorded in section 1.7.

## 1. Phase 1 plan (2026-11-03)

### 1.1 Understanding

FIX-HOME-002 turns the FIX-HOME-003 operations into application commands and queries with `/api/v1` routes, in the shape FIX-ID-002 set: the route authorises at its `access` declaration before any transaction (ADR-0011 S5); the command loads the `PropertyAggregate` in the request transaction, checks the expected version, calls one pure operation, saves it with `saveProperty`, writes one audit row and returns a purpose-built DTO; the pipeline makes it idempotent (FIX-API-003). Queries read on their own transaction. The "my properties" list is composed in the API layer from the Customer & Identity facade's `getPropertyAccess` and a Home by-ids read (ADR-0011 R1).

Facts that shape the work. **Operations** (`src/domain/state-machines/`): `createProperty`, `updatePropertyAddress`, `activateProperty`, `archiveProperty`, `addPropertySystem`, `addEquipment`, `identifyEquipment`, `disputeFact`, `supersedeFact` (and `recordFact`, `confirmFact`, not exposed). They are pure; ids and times are inputs; a malformed input is a `TypeError` naming the field, and a lifecycle refusal is a FIX-HOME-003 `AppError`. **Repository:** `createProperty`, `loadProperty`, `saveProperty` (locks the row; a stale save is `VERSION_CONFLICT` with `details.current_version`), `listFacts`; no by-ids read. **Errors:** thirteen `HOME_*` codes; no request-validation code. **Contracts:** `public.ts` and `events.ts` are empty; no `./application` entry. **Pipeline:** an authoriser `deny` answers 403 `AUTH_FORBIDDEN`; hiding as 404 is "the owning handler's decision" (`platform/auth/src/authorization-errors.ts`). A route's `resource` function runs before `authorize` and may throw its owner's 404 (`router.ts` `RouteAccess`). **Identity data:** `identity.permissions` holds FIX-ID-002's 23 keys, `identity.role_permissions` is empty, and no table stores household-role grants (FIX-ID-001 created none; FIX-ID-005's Data Changes say "Tables: none new"). **Request log:** carries `operation_id`, `actor_id` and `error_code`, not the aggregate; FIX-ID-002 put `domain`, `aggregate_type`, `aggregate_id` and `result` on a domain log line in the request context (its D14).

Sources read: the requirement and prompt; Home Intelligence specification sections 3 to 8, 11 to 15, 18 to 21 and the #166 amendment; API & Contract Specification sections 2 to 13 and 25 to 33; ADR-0011 (rules T1, T2, S2 to S5, P1, R1, the Wave 1 interaction table) and ADR-0012 (R9 to R20, Consequences); the Wave 1 execution sequence; FIX-ID-005 and FIX-HOME-005 requirement files (the 404 rule, the matrix); the FIX-HOME-001, FIX-HOME-003 and FIX-ID-002 records and code (`domains/home-intelligence`, `domains/customer-identity/src/application`, `src/contracts`); `apps/api` (`router.ts`, `pipeline.ts`, `request-log.ts`, `bootstrap.ts`, `composition/`, `routes/`, `test-support/`, `api.contract.test.ts`); `platform/auth` (`authorize`, testing); `platform/audit/src/record.ts`; migrations `0006`, `0007`, `0008`, `0014`, `0015`; `tests/architecture` rules for the application entry.

### 1.2 Decisions

| ID | Topic | Adopted (recommended) option | Alternatives | What adopting it permits |
| --- | --- | --- | --- | --- |
| D1 | Composition entry | OD-ID-002-04's pattern: `./application` (`src/contracts/application.ts`) exports `createHomeIntelligenceApplication({ database, logger, telemetry })` with `commands` taking `(tx, input)` and `queries` taking their arguments (own read transaction), the permission list and the error list. `public.ts` exports only DTO types (no runtime value, no `Transaction`): no other domain consumes a Home query in Wave 1, and FIX-HOME-006 adds the first facade function with its consumer. Requirement step 6 ("through `public.ts` only") is read as OD-ID-002-04 rewrote it. | Commands in `public.ts`: breaks ADR-0011 T2. A facade for queries with no consumer: speculative. | `ARCH_DOMAIN_APPLICATION_IMPORT` and `ARCH_ROUTE_SINGLE_APPLICATION` hold; one shape for every domain. |
| D2 | Permission keys (prompt item 1) | Eight keys, owner `home-intelligence`, declared in the command and query modules (`declareHomePermission`, mirroring FIX-ID-002 D2), exported as `HOME_PERMISSIONS`. Table in section 1.2.2. Beyond the requirement's indicative six: `property.list` (no resource type) for the composed list, because a `property`-bound key cannot authorise a request that names no property (R17); and `property.activate` (resource `property`), because activation is a lifecycle step, not "viewing or editing property details", so by the requirement's least-privilege reading it stays with owners like create and archive. `SupersedePropertyFact` and `AddPropertySystem` are editing details (`property.update`); `AddEquipment` and `IdentifyEquipment` are `equipment.write`. | Activation under `property.update` (members could activate): decides a member cell OD-ID-005-01 does not settle. `property.read` for the list with no resource: always denied under R17. | AC-13; FIX-ID-005 and FIX-HOME-005 test the matrix on fixed keys. |
| D3 | Landing the permission rows (ADR-0012 R11) | Migration `0016_identity-home-permissions.sql`, owner `customer-identity`, expand-only: one `identity.permissions` row per D2 key with its resource type (no R18 mark), and one `identity.role_permissions` row linking `platform_admin` to each key (requirement step 3; R17 (b)). **The household-role grants for `owner` and `member` are not landed here:** no table stores them, and choosing that storage is the design of FIX-ID-005's `Authorizer` (ADR-0012, FIX-ID-005 bullet: "the R20 owner and member permission sets"). The requirement allows "a FIX-ID follow-up"; the cells are recorded in section 1.2.2 and in the requirement's Authorization table, and handed to FIX-ID-005 (input I-1, section 1.4). `homeowner`'s `property.list` link is FIX-ID-005's with the other self-service links (FIX-ID-002 left those unlinked too). | Create `identity.household_role_permissions` now: pre-empts FIX-ID-005's model and adds an entity the specification's section 3 does not list. Seed nothing: AC-13 loses its permission and `platform_admin` rows, which nothing blocks. | AC-13 for the rows a table exists for; FIX-ID-005 seeds the household cells with its own. |
| D4 | Paths (prompt item 2) | Section 13 paths as written; the proposals of the requirement's table adopted unchanged, plus `POST /api/v1/properties/{id}/activate`. Route table in section 1.2.1. Actions are verb sub-resources (section 33: no status-field mutation). Every `POST` is `idempotency: 'required'`; every command on an existing property is `concurrency: 'expected-version'`; `CreateProperty` is not versioned. | `PATCH /properties/{id}`: a generic update section 33 refuses. | AC-03, AC-10; FIX-HO-002/003 target fixed paths. |
| D5 | 404 for an ungranted property | On every `property`-bound route the resource function first authorises `property.read` on `property:<id>` through `request.authorizer` (before any transaction; no P1 issue). A `deny` there throws `HOME_PROPERTY_NOT_FOUND` (404, the same code, status and body as an unknown id); an outage propagates as `AUTH_AUTHORIZER_UNAVAILABLE`. The pipeline then authorises the route's own permission: a caller who may see the property but lacks it gets 403. This is ADR-0011's "a denied or unknown property answers 404" and FIX-ID-005's stated rule ("a resource the actor can see but may not change answers 403"), applied in the Home route module only; the pipeline and the identity routes are unchanged. On the five read routes the two checks ask the same permission, so a caller without `property.read` gets 404, never 403 (reading R-1). An authorised id that names no property answers the same 404 from `loadProperty`. `CreateProperty`'s `household` resource is not hidden: a denied creation is 403 (household hiding is FIX-ID-005's). | Hide inside the pipeline for every route: decides FIX-ID-005's 404 rule for Customer & Identity routes too. Any deny on a property route as 404: a member refused `property.archive` would be told the property does not exist. | AC-05: 401, 403 and 404 per route; FIX-ID-005 may later move the rule into the pipeline without a contract change. |
| D6 | Application layer shape | `src/application/commands/*.ts` and `queries/*.ts`, in the FIX-ID-002 runtime pattern: a command reads a **closed body** (an unknown field, including `source_type` or `status`, is `HOME_REQUEST_INVALID` naming `body`), validates each field with the domain's own predicates (`addressViolation`, `isSystemCategory`, `isIdentifierValue`, `isFactValueFor`, ...) and refuses with `HOME_REQUEST_INVALID` (400, `details.fields` names only); then `loadProperty` (unknown: `HOME_PROPERTY_NOT_FOUND`), `expected_version` against the loaded version (stale: `VERSION_CONFLICT`, `details.current_version`, nothing written), the operation with server-generated ids (`randomUUID`) and the request time as `observedAt`, `saveProperty` at the loaded version (a concurrent change: `VERSION_CONFLICT` from its lock), one audit row, the DTO. Every assertion is `USER_PROVIDED` (status `REPORTED`) with the acting user as `created_by`; no input chooses a source or status (AC-11). The state-dependent input rules the operations check with a `TypeError` (superseding an `identifier.*` fact; a `category` correction outside its kind's vocabulary) are checked by the command on the loaded aggregate first and answer `HOME_REQUEST_INVALID`; any other `TypeError` is a programming error (500). Commands append no outbox row; each returns the operation's `TransitionRecord` beside the DTO for FIX-HOME-004. Domain log line `home command` (`domain`, `operation`, `aggregate_type`, `aggregate_id`, `result`, `error_code`) and counter `home.commands` (FIX-OBS-002), as FIX-ID-002 D14. | Map `TypeError` messages to fields: brittle. Accept `source_type` from the client: lets a homeowner assert a confirmed fact. | Handler order of section 7 holds; one tested unit per command. |
| D7 | Errors and DTOs (prompt item 3) | One new code, `HOME_REQUEST_INVALID` (VALIDATION 400, owner FIX-HOME-002, `details.fields` names only, `body` for an unknown key); the FIX-HOME-001/003 codes keep their statuses; `VERSION_CONFLICT` is FIX-API-004's. DTOs (section 25 naming, snake case, ISO-8601 UTC): `PropertyResponse` (id, household id, status, version, address or null, status-changed, created and updated times), `PropertyTwinResponse` (property, systems, equipment with current identifiers, current facts), `FactResponse` (id, subject, attribute, value, status, `category` of D5 FIX-HOME-001 as `USER_PROVIDED`/`CONFIRMED`/`TEMPLATE_DERIVED`/`INFERRED`, provenance: source type, asserted status, observed and recorded times, confidence, `created_by` `{ type, id }` internal id, supersedes; dispute: time and actor), `EquipmentResponse`, `PropertySystemResponse`, `ProvenanceHistoryResponse`, `PropertyListResponse`. An identifier fact's `value` stays `null`; the identifier appears only on the equipment's `identifiers` in reads, never in a command response, so no serial is stored in an idempotency record. A request field is never echoed in an error. | An enum `ErrorBody.code`: every new code breaks clients (FIX-ID-002 D13). | AC-07, AC-10, requirement invariant 6. |
| D8 | `UpdatePropertyAddress` on `DRAFT` (prompt item 4) | **Does not activate.** The amended section 5 says `DRAFT -> ACTIVE` "happens only through `ActivateProperty`"; the address command changes the address only. | Implicit activation: contradicts the amendment and moves status as a side effect. | `ActivateProperty` is its own route; FIX-HO-002 calls it at the end of onboarding. |
| D9 | Audit (prompt item 5) | One row per mutation, `recordAuditEvent(tx, ...)`, actor `{ type: 'user', id: <internal id> }`, resource `property:<id>`, actions `home.property.create`, `home.property.address.update`, `home.property.activate`, `home.property.archive`, `home.property_system.add`, `home.equipment.add`, `home.equipment.identify`, `home.fact.dispute`, `home.fact.supersede`. Summaries hold ids, statuses, versions and the source type only: `before { status, version }` (none at creation) and `after { status, version }` plus the new ids (system, equipment, fact, superseded fact) and fact statuses. Never an address line, a category value, a serial, a model or a fact value (section 15; FD-14 statement 3). No reason field (no privileged action in Wave 1). | Include `category_key`: not an id, status or version. | AC-09; the request's correlation id joins log and audit row. |
| D10 | Queries and the by-ids read | `GetProperty`, `GetPropertyTwin`, `ListEquipment`, `GetEquipment` and `GetProvenanceHistory` read the aggregate with `loadProperty` on their own transaction and map it to D7 DTOs. `GetPropertyTwin` returns current facts (not `SUPERSEDED`); `GetProvenanceHistory` returns every fact of the fact's subject and attribute in recording order, superseded and disputed included. **By-ids read:** a new repository method `listProperties(tx, ids)` (property plus address, `id = ANY($1)`, primary-key lookups, so **no new index**; ordered by creation then id), exposed as `listPropertiesByIds`. No pagination: a household's properties are not an operational collection likely to grow (section 10). The list route calls the identity facade's `getPropertyAccess(actorId)` and then Home with those ids (R1), never reading `identity` from Home code; an id with no Home row is omitted (the grant can precede nothing; FIX-HOME-004 window). | A Home port to Identity: ADR-0011 composes "my properties" in the API layer. | AC-07, AC-08. |
| D11 | Wiring in `apps/api` | `routes/home.ts` imports only Home's `./application` and receives `{ application, propertyAccess }`, where `propertyAccess(userId)` is a function the bootstrap builds from the Customer & Identity facade (`.` entry, not an application entry), so `ARCH_ROUTE_SINGLE_APPLICATION` holds. `composition/home-intelligence.ts` composes the application; `ApiDomains` gains `homeIntelligence`; `composeCustomerIdentity` also returns its facade. The contract test's stub domains and the edge-coverage test gain the Home routes. | Import the identity facade inside `routes/home.ts`: allowed, but a function input keeps the module testable without the identity package. | AC-08 composition; no T1 risk. |
| D12 | Vocabularies handed over by FIX-HOME-003 | **Attribute vocabulary:** no route records a new attribute; a homeowner creates only `category` facts (through `AddPropertySystem`, `AddEquipment`) and `identifier.model`/`serial` facts, and corrects existing facts under their own attribute, so no free-text attribute enters (FIX-HOME-001 hand-off). **Dispute reason codes:** none in Wave 1; `reason_code` is not a request field and the stored value is `null`, because no source names a reason vocabulary and a list would be product wording (follow-up HOME2-F1 for the Operations wave). `RecordFact` and `ConfirmPropertyFact` have no route (AC-11). | Invent reason keys: unsourced product vocabulary. | Requirement invariants 3 and 4. |
| D13 | Contract | Fifteen operations in `contracts/api/openapi.yaml` (section 1.2.1) with request and response schemas, `Idempotency-Key` (30 days, FD-14 statement 8; a retry after the window is a new request), `expected_version` in each versioned body, `x-fixora-error-codes` equal to each route's `errors` plus its pipeline codes (FIX-ID-002 D13), every code's status declared; `pnpm contracts:generate` refreshes `contracts/generated/api/operations.json`. The contract test's catalog adds `HOME_ERRORS`; the expected count of published operations rises from 23 to 38. | - | AC-10. |
| D14 | Manifest, README, docs | `manifest.yaml` unchanged in substance (sections 7 and 8 already list every operation, `ActivateProperty` included); its header comment notes the application entry. Domain README (operations exposed, permissions, entry points, not-exposed operations, inputs for FIX-HOME-004/005 and FIX-ID-005), `apps/api/README.md` (Home routes, the 404 rule of D5), `contracts/api/README.md` (operations), `platform/database/README.md` (`0016`), the requirement's Authorization table (fixed keys, R11). `package.json` gains the `./application` export and the runtime dependencies `@fixora/platform-audit`, `@fixora/platform-auth`, `@fixora/platform-observability`. | - | AC-12; DoD docs. |

#### 1.2.1 Route table (D4)

| Operation | Method and path | Permission on resource | Idempotent / version | Success |
| --- | --- | --- | --- | --- |
| Composed list | `GET /api/v1/properties` | `property.list`, none | no / no | 200 |
| CreateProperty | `POST /api/v1/properties` (`household_id`, optional `address`) | `property.create` on `household:<id>` | yes / no | 201 |
| GetProperty | `GET /api/v1/properties/{propertyId}` | `property.read` on `property:<id>` | no / no | 200 |
| GetPropertyTwin | `GET /api/v1/properties/{propertyId}/twin` | `property.read` | no / no | 200 |
| UpdatePropertyAddress | `POST /api/v1/properties/{propertyId}/address` | `property.update` | yes / yes | 200 |
| ActivateProperty | `POST /api/v1/properties/{propertyId}/activate` | `property.activate` | yes / yes | 200 |
| ArchiveProperty | `POST /api/v1/properties/{propertyId}/archive` | `property.archive` | yes / yes | 200 |
| AddPropertySystem | `POST /api/v1/properties/{propertyId}/systems` (`category_key`) | `property.update` | yes / yes | 201 |
| ListEquipment | `GET /api/v1/properties/{propertyId}/equipment` | `property.read` | no / no | 200 |
| AddEquipment | `POST /api/v1/properties/{propertyId}/equipment` (`system_id`, `category_key`) | `equipment.write` | yes / yes | 201 |
| GetEquipment | `GET /api/v1/properties/{propertyId}/equipment/{equipmentId}` | `property.read` | no / no | 200 |
| IdentifyEquipment | `POST .../equipment/{equipmentId}/identification` (`identifier_type`, `value`) | `equipment.write` | yes / yes | 201 |
| DisputePropertyFact | `POST .../facts/{factId}/dispute` | `fact.dispute` | yes / yes | 200 |
| SupersedePropertyFact | `POST .../facts/{factId}/supersede` (`value`) | `property.update` | yes / yes | 201 |
| GetProvenanceHistory | `GET .../facts/{factId}/provenance` | `property.read` | no / no | 200 |

#### 1.2.2 Permission table (D2, D3; ADR-0012 R11, R16, R17)

| Key | Resource type | `owner` | `member` | `platform_admin` (row in `0016`) | Other |
| --- | --- | --- | --- | --- | --- |
| `property.list` | none | - | - | yes | `homeowner` (link seeded by FIX-ID-005 with the self-service keys) |
| `property.create` | `household` | yes | no (OD-HOME-002-01) | yes | - |
| `property.read`, `property.update`, `equipment.write`, `fact.dispute` | `property` | yes | yes (OD-ID-005-01) | yes | - |
| `property.activate`, `property.archive` | `property` | yes | no (OD-HOME-002-01) | yes | - |

The `owner` and `member` cells are the household-role grants FIX-ID-005 lands (D3, input I-1). No key carries the R18 recovery mark.

None of D1 to D14 is a Constitution section 31 trigger: no new deployable, technology, schema owner, vendor or event change. D5 applies ADR-0011's stated rule inside one route module. **This plan proposes no ADR and no specification amendment.**

### 1.3 Phase 1 checklist (prompt items 1-13)

1. **Files/packages:** `domains/home-intelligence` (`src/application/commands/*`, `queries/*`, `src/contracts/application.ts`, `public.ts`, `home-errors.ts` (`HOME_REQUEST_INVALID`), `property-repository.ts` (`listProperties`), `package.json`, manifest comment, README, suites); `platform/database/migrations/0016_identity-home-permissions.sql` and `platform/database/README.md`; `domains/customer-identity` suites that count permission rows and role links (scoped to their own keys); `apps/api` (`routes/home.ts`, `routes/index.ts`, `composition/home-intelligence.ts`, `composition/customer-identity.ts` (facade returned), `bootstrap.ts`, `test-support/domains.ts`, new `test-support/home-api.ts`, suites, README, `package.json`); `contracts/api/openapi.yaml` and README, `contracts/generated/api/operations.json`; the requirement's Authorization table; this record.
2. **Owner/boundary:** `home` schema plus platform audit and idempotency rows per request transaction (T1); the `0016` identity migration is a Customer & Identity change reviewed as such (R11); no Home code reads `identity`.
3. **Data/migrations:** `0016` (D3), expand-only rows, no table, no index (D10), no backfill.
4. **HTTP/OpenAPI:** D4, D7, D13; section 1.2.1.
5. **Events/jobs:** none (FIX-HOME-004 appends from the returned `TransitionRecord`).
6. **Auth/authz/policy:** D2, D3, D5; no policy, as ADR-0010 requires a requirement declaring none to say (OD-HOME-006-01); the deployed API keeps the deny-all authoriser until FIX-ID-005.
7. **Idempotency/concurrency:** every `POST` idempotent; `expected_version` on every command on an existing property; `saveProperty`'s row lock under concurrency.
8. **Audit/observability:** D9; D6 log line and counter; the request line keeps `operation_id`, `actor_id`, `error_code` (FIX-ID-002 D4); no address, serial or value in any log or error.
9. **Failure/Ops:** fail closed on authoriser outage (both checks of D5) and database failure; a failure after the audit write rolls everything back; a deadline answers `API_REQUEST_TIMEOUT` and a retry with the key resolves it; no Operations client in Wave 1.
10. **Client impact:** FIX-HO-001's generated client gains the operations; FIX-HO-002 calls create, address, systems, equipment, identification and activate; FIX-HO-003 reads list, twin, history.
11. **Tests:** section 1.5.
12. **Environment/deployment:** no variable; `0016` runs in the API pre-deploy on Development and Staging (PostgreSQL 18); the smoke check after merge.
13. **ADR/open decisions:** none proposed; section 1.4.

### 1.4 Owner decisions and open decisions

| ID | Question | Status | Blocks here |
| --- | --- | --- | --- |
| OD-HOME-002-01 | May a household `member` create, activate or archive a property? (`property.activate` joins the requirement's two keys: D2) | Open (owner) | Nothing: the member cells deny until decided |
| OD-SEC-002-01, -08 to -10 | Rate-limit numbers | Open (owner) | Nothing: no bucket bound |
| FD-14 F-1 | Counsel review of statements 2 and 6 | Open (founder with counsel) | Nothing before beta |
| OD-HOME-003-03 | Which sources may supersede which | Open (specification owner) | Nothing: the safe default holds, so a homeowner cannot supersede a confirmed fact |
| FIX-HOME-001 OI-1 | A "historical" fact status for a replaced unit | Open (specification owner) | Nothing: a new serial reads as a correction |
| I-1 (input to FIX-ID-005) | Store and seed the household-role grants of section 1.2.2 (`owner`, `member`) with FIX-ID-005's own, and link `homeowner` to `property.list`; FIX-ID-005's "Tables: none new" meets no existing table for them | Recorded for FIX-ID-005 (D3) | Nothing here: the fake authoriser decides in tests; the deployed API denies until FIX-ID-005 |
| R-1 (reading) | AC-05 asks for 403 on every route; on the five read routes the permission is the visibility check, so its denial is 404 (D5) | Recorded deviation, owner-visible in the PR | Nothing |
| HOME2-F1 (follow-up) | Dispute reason vocabulary (D12) | Engineering follow-up, Operations wave | Nothing |
| OD-0012-1, OD-ID-005-01, OD-HOME-006-01, OD-ID-002-03, OD-ID-002-04 | Household roles; member rights; out-of-area creation; `homeowner` at sign-up; the application entry | Decided | Implemented |

**No reserved decision blocks any part of this requirement.**

### 1.5 Tests mapped to acceptance criteria

Integration suites run through the real pipeline (`createApiServer`, fake provider, switchable fake authoriser) over PostgreSQL with every bundled migration, in a new `test-support/home-api.ts` modelled on `identity-api.ts`; every response is checked with `assertResponseMatchesSchema` and its error code against `x-fixora-error-codes`; every command test asserts `assertSingleDomainWrites` (T1).

| AC | Test (kind) |
| --- | --- |
| AC-01 | `home-commands.integration.test.ts`: create with a household grant answers 201 `DRAFT`, version 1, with the address; one property row, one address row, one audit row, in one recorded transaction writing `home` and `platform` only. |
| AC-02 | Same suite: replay with the key answers the same body with `Idempotency-Replayed: true`, no second property or audit row; another body with the key answers `IDEMPOTENCY_KEY_REUSED`. |
| AC-03 | Same suite: one test per command (address, activate, archive, system, equipment, identification, dispute, supersede), each asserting the stored state the FIX-HOME-003 operation produces and one audit row; a domain unit test proves each command calls its operation. |
| AC-04 | Same suite: a stale `expected_version` answers 409 `VERSION_CONFLICT` with `details.current_version`, row counts unchanged. |
| AC-05 | `home-access.integration.test.ts`, route-table driven: per route anonymous 401, a caller who may read but lacks the permission 403 (on the command routes; the list and create routes with no grant), an ungranted property 404 identical to an unknown id (status, code, body); zero `home`, audit and idempotency rows in each. |
| AC-06 | Same suite: authoriser unavailable answers 503 `AUTH_AUTHORIZER_UNAVAILABLE` on the D5 check and on the route check, nothing written. |
| AC-07 | `home-queries.integration.test.ts`: the twin shows systems, equipment (identifiers on reads), current facts with category; history lists a superseded and a disputed fact in order. Unit: DTO mapping of every category. |
| AC-08 | Same suite: the list equals the facade's ids for the caller (grants made through the identity application), omits ungranted properties; `tests/architecture` passes (no Home `identity` reference, single application per route module). |
| AC-09 | `home-commands.integration.test.ts`: every audit row's actor is `user` with the internal id; no audit column and no log line of the memory sink contains the address line, the serial, the model or a fact value used in the run. |
| AC-10 | `pnpm contracts:validate`, `api.contract.test.ts` (38 published operations, codes, statuses, idempotency and version flags). |
| AC-11 | Unit: no route operation id is `confirmPropertyFact`; integration: a body with `source_type` or `status` is refused `HOME_REQUEST_INVALID`; every stored fact of the suites is `USER_PROVIDED`/`REPORTED`; superseding a `HUMAN_REVIEWED` fixture fact answers `HOME_FACT_TRANSITION_INVALID`. |
| AC-12 | Unit: the `./application` entry's exports contain no repository; `public.ts` exports types only; manifest test unchanged. |
| AC-13 | `home-permissions.integration.test.ts` (apps/api): each `HOME_PERMISSIONS` key has its row with its resource type and a `platform_admin` link, and no other role link; the household-role cells are I-1. |

Unit: body validation per command (each field rule, unknown field, no value echoed); handler order (authorise happens in the route before the command; the command loads before it calls the operation, and saves before it audits) with a fake repository; the D5 resource function (deny to 404, outage to 503, allow returns the resource). Failure tests: database unavailable 503 with nothing written; a failure thrown after the audit write leaves no change, audit or idempotency row; a stalled request answers `API_REQUEST_TIMEOUT` and a retry with the same key commits once; illegal transition (activate twice: 409 `HOME_PROPERTY_TRANSITION_INVALID`); archived property (every command 409 `HOME_PROPERTY_ARCHIVED`; reads still 200). Text ordering compared with JavaScript uses `COLLATE "C"`. All root commands at the final commit; integration with `DATABASE_URL=.../fixora_test_home002`, `REDIS_URL=.../3`, `--concurrency=1`; `pnpm test:integration:recovery`; the same integration run on a throwaway PostgreSQL 18 cluster.

### 1.6 Scope, size and risks

**Out of scope** (requirement): events (FIX-HOME-004); the full matrix and failure suite (FIX-HOME-005); geography and waitlist (FIX-HOME-006); `ConfirmPropertyFact`, `RecordFact` and the other section 7 commands; `GET .../maintenance`; client screens; rate-limit buckets; the household-role grants' storage (I-1). **Size:** about 3,500 lines including tests.

**Risks.** (1) The `0016` rows break FIX-ID-002 suites that count all permission rows and assert no role link: they are scoped to Customer & Identity keys, a Customer & Identity change reviewed as such. (2) Migration number collision with FIX-RISK-002: renumbered at merge. (3) D5 costs a second authoriser decision per property route; acceptable at Wave 1 volume, and FIX-ID-005 can move the rule into the pipeline. (4) The create and address responses carry the address, so the idempotency record holds it for 30 days (FD-14 statement 8; CONFIDENTIAL table); identifier values never enter a command response. (5) `loadProperty` per query reads the whole aggregate; fine for Wave 1 sizes, recorded for FIX-HO-003 load. (6) CI collation: `COLLATE "C"` in text ordering tests.

### 1.7 Critique round

Two critiques ran on the first draft of this plan before implementation, one per lens, each checked against the code or source it names.

**Feasibility (against the code).**

| # | Finding | Verdict | Change |
| --- | --- | --- | --- |
| F1 | `supersedeFact` and `checkCategoryValue` throw `TypeError` for state-dependent inputs (an identifier attribute; a category outside its kind), which would surface as 500 | Accepted (`fact-operations.ts`, `operation-support.ts`) | D6: the command checks both on the loaded aggregate first and answers `HOME_REQUEST_INVALID`; residual `TypeError` stays a programming error |
| F2 | A `property`-bound key cannot serve `GET /properties`, which names no property: R17 denies an omitted resource | Accepted (ADR-0012 R17; `authorize` passes no resource) | D2: `property.list` with no resource type |
| F3 | The pipeline turns every deny into 403, so AC-05's 404 needs a step the pipeline does not have | Accepted (`authorize.ts`, `authorization-errors.ts`) | D5: the resource function's `property.read` check, inside the Home route module |
| F4 | `routes/home.ts` would reach two application entries if it took `ApiDomains` | Accepted (`routeSingleApplicationRule` follows type-only imports) | D11: the route module takes only Home's application and a `propertyAccess` function |
| F5 | The first draft created an `identity.household_role_permissions` table; FIX-ID-002 suites assert no role link at all | Accepted in part | D3: no table (see G2); the suites are scoped to their own keys (risk 1) |
| F6 | `saveProperty` already raises `VERSION_CONFLICT`; a separate pre-check duplicates it | Rejected: the pre-check refuses a stale command before the operation runs, so a stale request on an archived property answers the version conflict the requirement's order (version before invariants) gives | D6 keeps both |

**Governance (against the sources).**

| # | Finding | Verdict | Change |
| --- | --- | --- | --- |
| G1 | The draft folded activation into `property.update`, granting members a lifecycle step OD-ID-005-01 does not name | Accepted (requirement Authorization: least-privilege reading) | D2: `property.activate`, member denied under OD-HOME-002-01 |
| G2 | A new `identity` table for household-role grants is FIX-ID-005's `Authorizer` design and an entity outside specification section 3 | Accepted (ADR-0012 FIX-ID-005 bullet; requirement step 3 allows a FIX-ID follow-up) | D3: rows only for tables that exist; input I-1 for FIX-ID-005 |
| G3 | Hiding in the shared pipeline would decide FIX-ID-005's 404 rule (Z-5) for identity routes | Accepted (FIX-ID-005 step 5) | D5 confined to `routes/home.ts` |
| G4 | A dispute reason list would be an unsourced product vocabulary | Accepted | D12: no reason field; HOME2-F1 |
| G5 | AC-05's literal "403 on every route" cannot hold on read routes under ADR-0011's 404 rule | Accepted as a recording gap | Reading R-1, owner-visible in the PR |
| G6 | Requirement step 6 says `public.ts` only; OD-ID-002-04 is the confirmed pattern | Accepted as a reading | D1 cites OD-ID-002-04; `public.ts` exports DTO types |

No finding reveals a reserved decision that blocks implementation.

## 2. Phase 2 implementation record

Implemented on `req/FIX-HOME-002-property-commands` (draft pull request #171). Commits: the plan `5e889ef`; the implementation `a294492`; the review fixes `148a4dd`; the merge of `main` at `2aac277` (FIX-RISK-002 #167, which adds no migration, the Trust & Risk amendment #172, the identity-provider founder decision #170 and tooling) as `068ad79`; this record and the requirement status follow. `ls platform/database/migrations` after the merge ends at `0016_identity-home-permissions.sql`, so the file keeps its number.

### 2.1 Files

- **`domains/home-intelligence`:** `src/application/commands/` (`permission.ts`, `command-support.ts` with `runOnProperty`, `property-commands.ts`, `equipment-commands.ts`, `fact-commands.ts`, `commands.test.ts`); `src/application/queries/` (`dto.ts`, types only; `mapping.ts`; `property-queries.ts`); `src/contracts/application.ts` (new `./application` entry) and `public.ts` (DTO types); `home-errors.ts` (`HOME_REQUEST_INVALID`) and its test; `aggregates/property.ts` (`PropertySummary`, `LoadOptions`, `listProperties`, `loadProperty` options); `property-repository.ts` (`listProperties`, `SELECT_PROPERTY_SHARE_SQL`) and the surface test; `package.json` (export, dependencies), `manifest.yaml` comment, README.
- **`platform/database`:** `migrations/0016_identity-home-permissions.sql` (owner `customer-identity`), README.
- **`domains/customer-identity`:** the seeds and identity-application migration suites scoped to their own permission keys and role links (a Customer & Identity change, reviewed as such).
- **`apps/api`:** `routes/home.ts` (15 routes, `visibleProperty`) and `home.test.ts`; `routes/index.ts` (`ApiDomains.homeIntelligence`); `composition/home-intelligence.ts` and its test; `composition/customer-identity.ts` (`propertyAccess`); `bootstrap.ts`; `test-support/domains.ts`, `identity-api.ts` (home routes composed, `requestTimeoutMs`), new `home-api.ts`; suites `home-commands`, `home-access`, `home-queries`, `home-permissions`, `home-failures` (`*.integration.test.ts`); `api.contract.test.ts` (catalog, 38 published operations); `bootstrap.integration.test.ts` (41 routes); `package.json`; README.
- **Contracts:** `contracts/api/openapi.yaml` (15 operations, 24 schemas), `contracts/generated/api/openapi.json` and `operations.json`, `contracts/api/README.md`.
- **Documents:** `docs/requirements/wave-1/FIX-HOME-002.md` (fixed permission table, status, acceptance notes, OD-HOME-002-02); `docs/requirements/wave-1/FIX-ID-005.md` (input I-1, step 4); this record.

### 2.2 Deviations from section 1, each inside the delegated boundary

| # | Deviation | Why |
| --- | --- | --- |
| DV-1 | D13 said twelve operations and 35 published; the contract has fifteen and the test expects 38 | Miscount in the plan (the requirement's table names fifteen); corrected in `a294492` |
| DV-2 | Queries read the root row `FOR SHARE` first (`loadProperty(..., { lock: 'share' })`; `listProperties` locks its rows), where D10 read without a lock | Review R2 (section 2.3) |
| DV-3 | `checkCorrection` refuses an `ARCHIVED` property before the correction rules | Review R1 |
| DV-4 | Reading R-1 is raised as open decision OD-HOME-002-02 for the founder, not only recorded | Review R4 |
| DV-5 | Input I-1 is written into FIX-ID-005's requirement (step 4), not only into this record; AC-13 stays unticked with a note | Review R3 |
| DV-6 | AC-01 runs with `createFakeAuthorizer` of `@fixora/platform-auth/testing`; the other suites use `home-api.ts`'s allowance authoriser (a principal, keys and resource ids), which expresses "may read this property but not archive it" | The fake authoriser cannot grant a key on every resource; both reach the pipeline through the same switchable authoriser |
| DV-7 | The deadline failure test shortens the request deadline through a new `requestTimeoutMs` option of `startIdentityApi` | No other way to make a request outlive its deadline in a suite |

### 2.3 Review

Three independent reviews of the complete change at tier HIGH: correctness and data, architecture and contracts, security and privacy. Security reported nothing. Four findings were confirmed; each fix has a regression test that failed before the fix and passes after it.

| # | Finding (severity) | Fix | Regression test (before, after) |
| --- | --- | --- | --- |
| R1 | `checkCorrection` ran before the operation's `refuseArchived`, so a supersede on an `ARCHIVED` property (an identifier fact, or a category of the wrong kind) answered 400 `HOME_REQUEST_INVALID` instead of 409 `HOME_PROPERTY_ARCHIVED` (low) | `checkCorrection` calls `refuseArchived` first, in the operation's own order | `commands.test.ts` "review R1": before, `expected 'HOME_REQUEST_INVALID' to be 'HOME_PROPERTY_ARCHIVED'`; after, passes for the identifier, wrong-kind and plain corrections, with only the load run |
| R2 | The queries and `listProperties` read the aggregate in several statements under READ COMMITTED, so a concurrent writer could show through as a mixed state (low) | **`FOR SHARE` on the property row(s) first**, chosen over REPEATABLE READ: `@fixora/platform-database` has no isolation option, and `SET TRANSACTION` must be a transaction's first statement, which the T1 recording wrapper's own statement precedes in tests. Every write to a property's children follows `saveProperty`'s `FOR UPDATE` on the same row, so while a reader holds the share lock no writer commits; a writer waits for the short read transaction, and readers never block one another | `home-queries.integration.test.ts` "review R2" (the read stalls after its first statement while a write runs): before, the twin answered `[3, 1, 'RACE-SERIAL-1']` (version 3 with the new serial fact) and the list version 1 with the new address line; after, both answer the state before the write, and the write commits after the read |
| R3 | AC-13's `owner`/`member` grants and the `homeowner -> property.list` link were handed over only in this record (medium, traceability) | Input I-1 written into `docs/requirements/wave-1/FIX-ID-005.md` step 4; AC-13 left unticked with "partly met" | Documentation; `home-permissions.integration.test.ts` proves the rows that did land |
| R4 | AC-05's 403 cannot occur on the five read routes (low, owner) | AC-05 ticked with a note naming reading R-1 and new open decision OD-HOME-002-02 for the founder | Documentation; `home-access.integration.test.ts` "reading R-1" proves the behaviour |

### 2.4 Tests and battery, at the PR head after the merge of `main` (`068ad79`)

Every command below ran at `068ad79` plus the requirement-file edits (documentation only) and passed.

| Command | Result |
| --- | --- |
| `pnpm lint` | exit 0, 77 of 77 tasks |
| `pnpm format:check` | exit 0 |
| `pnpm typecheck` | exit 0, 75 of 75 tasks |
| `pnpm test:architecture` | 23 passed |
| `pnpm test` | exit 0; Vitest 2,690 passed across 265 files (cache replays included) |
| `pnpm build` | exit 0, 51 of 51 tasks |
| `pnpm bundles:check` | OK, 5 web clients, 45 files |
| `pnpm contracts:validate` | OK, 41 operations, contract version 1.0.0, artefacts current, baseline compared |
| `pnpm test:contract` | 26 passed (events 11, retention 4, trust-risk 7, api-contract 1, api 3) |
| `pnpm events:validate` | OK, 161 catalogued event types, 1 registered contract |
| `pnpm db:validate` | OK, 16 migrations (`0001..0016`) |
| `pnpm secrets:scan` | OK |
| `check-planning-docs.mjs` | OK, 56 files |
| `pnpm test:integration --concurrency=1 --force`, PostgreSQL 16.14 (`fixora_test_home002`, Redis database 3) | 903 passed in 79 files, 38 of 38 tasks, every task run: `apps/api` 71, `domain-home-intelligence` 170, `domain-customer-identity` 209, `domain-trust-risk` 314, platform and worker suites 139 |
| `pnpm test:integration:recovery` | 9 of 9 |
| Integration on PostgreSQL 18.6 (throwaway `en_US.UTF-8` cluster, port 55471, `--force`) | 903 passed in 79 files, 38 of 38 tasks, the same per-package counts; the cluster was stopped and its data directory removed |

`node scripts/progress-metrics.mjs --check` fails on the progress report itself (`PROGRESS_NEXT_MISMATCH`, `PROGRESS_REPORT_STALE`); this branch does not touch the report, which the post-merge reconciliation updates.

### 2.5 Acceptance criteria to proof

| AC | Proof |
| --- | --- |
| AC-01 | `home-commands` "AC-01" with `createFakeAuthorizer`: 201 `DRAFT` version 1 with the address; tables `home.properties`, `home.property_addresses`, `platform.audit_events`, `platform.idempotency_records` in one recorded transaction (`assertSingleDomainWrites`); one audit row with the request's correlation id |
| AC-02 | `home-commands` "AC-02": replay with `Idempotency-Replayed: true`, equal body, counts unchanged; another body `IDEMPOTENCY_KEY_REUSED`; one property |
| AC-03 | `home-commands` "AC-03": all nine commands through their routes, stored statuses and provenance, ten audit actions in order; `commands.test.ts` proves the saved state equals the operation's output |
| AC-04 | `home-commands` "AC-04": three commands at a stale version answer 409 `VERSION_CONFLICT`, `details.current_version` 2, counts unchanged |
| AC-05 | `home-access`: 401 on all 15 routes; 403 on the list, creation and 8 commands; 404 identical to an unknown id on the 13 property routes; no row written. Read routes under reading R-1 (OD-HOME-002-02) |
| AC-06 | `home-access` "AC-06": 503 `AUTH_AUTHORIZER_UNAVAILABLE`, retryable, on all 15 routes, nothing written; `home.test.ts` for the D5 check |
| AC-07 | `home-queries` "AC-07": twin with identifiers and seven current facts in four categories; history of a superseded and of a disputed fact in order |
| AC-08 | `home-queries` "AC-08": the list equals the ids Customer & Identity grants that have a property; another household's property and an ungranted one are absent; `test:architecture` passes |
| AC-09 | `home-commands` "AC-09": audit rows and every log record free of the address lines, city, postal code, serial, model and category values; actor `user` with the internal id; no provider subject |
| AC-10 | `contracts:validate`; `api.contract.test.ts` (38 published operations, codes, statuses, idempotency and version flags) |
| AC-11 | `home.test.ts` (no confirm route); `home-commands` "AC-11" (a body with `source_type`, `status` or `created_by` is 400; a reviewed fact cannot be superseded, 409); `commands.test.ts` (every recorded fact `USER_PROVIDED`/`REPORTED`) |
| AC-12 | `commands.test.ts` (the entry exports no repository); `public.ts` exports types only; manifest suite unchanged |
| AC-13 | Partly met: `home-permissions` (eight rows with resource types, no recovery mark, `platform_admin` links only); household-role grants and `homeowner -> property.list` are FIX-ID-005 input I-1 |

Failure tests: `home-failures` (database unavailable 503 with nothing written; a failure after the audit write rolls back the change, the audit row and the idempotency record, then the key applies once; a request past its deadline answers `API_REQUEST_TIMEOUT` and a retry with the key replays its late commit, one property); `home-commands` (activation without an address, activation twice, every mutation of an archived property 409 with reads 200).

### 2.6 Lifecycle, open decisions and follow-ups

- **Lifecycle:** after merge, the post-merge reconciliation sets DONE in the progress report (the branch does not edit it). `node scripts/railway/smoke.mjs` for Development and Staging is posted on the merged PR; the migration ledger there must show `0016_identity-home-permissions`.
- **Open decisions:** OD-HOME-002-01 (may a member create, activate or archive; member cells deny); OD-HOME-002-02 (new: accept reading R-1); OD-HOME-003-03 (precedence; safe default); FIX-HOME-001 OI-1; OD-SEC-002-01, -08 to -10; FD-14 F-1.
- **Follow-ups:** I-1 (FIX-ID-005 lands the `owner`/`member` household-role grants of the requirement's table and the `homeowner -> property.list` link, now written in FIX-ID-005 step 4); HOME2-F1 (dispute reason vocabulary, Operations wave); FIX-HOME-004 appends events from each command's `TransitionRecord`; FIX-HOME-005 runs the full matrix against the real authoriser and may move the D5 rule into the pipeline with FIX-ID-005's 404 rule.

## Security review by hand, 2027-01-01

The code on `main` at `929c2453a` was reviewed by hand. This was not a run of the `/security-review`
command, and no box is ticked for it. The property commands and queries were read. Ids of another
home, extra fields and a repeated request after access was withdrawn were tried against the running
API. No finding of medium severity or higher.
