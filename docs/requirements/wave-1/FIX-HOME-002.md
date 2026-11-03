# FIX-HOME-002 - Home Intelligence: command/query application layer

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 10 of 21  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** Customer & Identity (decides property and household access, reached per ADR-0011)  
**Client applications:** Homeowner, through the generated API client (FIX-HO-001) in FIX-HO-002 and FIX-HO-003  
**Dependencies:** FIX-HOME-001, FIX-HOME-003, FIX-ID-002, FIX-API-003, FIX-API-004, ADR-0011 Cross-domain call pattern  
**Required reading:** Home Intelligence Domain Specification sections 7, 8, 11, 13 and 15, API & Contract Specification sections 9, 12, 13 and 26 to 30 (`docs/05-platform/api-contract-specification.md`), Architecture Constitution sections 5, 9, 10, 16, 20 and 21, `apps/api/README.md` (pipeline steps 8 and 9), ADR-0011 Cross-domain call pattern and ADR-0012 Role vocabulary (both accepted on 2026-11-02), FIX-HOME-001 and FIX-HOME-003 records, FD-14 statement 8

## Business Objective

Expose the Wave 1 Home Intelligence commands and queries through the application layer and `/api/v1`. A homeowner can create a property for their household, record its address, systems and equipment, correct or dispute a fact, archive the property, and read the property, its Digital Twin and the provenance of each fact. Every command is:

- idempotent;
- version-checked when it changes an existing property;
- authorized server-side, deny by default;
- audited.

## User / Actor

- **Homeowner:** an authenticated `user` actor (ADR-0012) who belongs to the household. Membership and property access are decided by Customer & Identity.
- **No staff actor in Wave 1.** Operations and Management clients arrive in later waves; they will use the same commands under their own permissions.

## Preconditions

- FIX-HOME-001 and FIX-HOME-003 are merged: the commands call FIX-HOME-003's transitions.
- FIX-ID-002 is merged. It provides the ADR-0011 S5 route `access` declaration and the Customer & Identity facade (`GetPropertyAccess`). The real `Authorizer` that decides household and property access is FIX-ID-005's (sequence 15), after this requirement, so the tests here use the fake authorizer and FIX-HOME-005 re-runs the matrix against the real one. ADR-0011 (Consequences, "New dependency edges") excludes a FIX-HOME-002 to FIX-ID-005 edge because it would close a cycle (FIX-ID-005 needs FIX-ID-004, which needs FIX-HOME-004, which needs this requirement); FIX-HOME-005 carries the dependency.
- FIX-API-003 (idempotency) and FIX-API-004 (expected version) are on `main`.
- ADR-0011 and ADR-0012 are Accepted.

## Trigger

FIX-HOME-002 reaches sequence position 10 and its dependencies are DONE on `main`.

## Primary Flow

1. Read the required sources and the FIX-HOME-001, FIX-HOME-003 and FIX-ID-002 records.
2. Write `docs/implementation/FIX-HOME-002-plan.md` with the decision list.
3. Declare the Home Intelligence permissions in the ADR-0012 form, and land their rows under ADR-0012 R11: a Customer & Identity migration in this pull request (or a FIX-ID follow-up) adds an `identity.Permission` row for each key under Authorization, with its resource type, the `RolePermission` rows for `platform_admin`, and the household-role grants for `owner` and `member` listed under Authorization (ADR-0012 R20; OD-0012-1 and OD-ID-005-01, decided by the founder on 2026-11-02). It is reviewed as a Customer & Identity change, as FIX-RISK-005 does for Trust & Risk.
4. Implement each command handler in the order of Home Intelligence Domain Specification section 7, in `src/application/`:

   ```text
   authenticate -> authorize -> load aggregate -> expected version / idempotency
   -> invariants (FIX-HOME-003) -> mutate -> persist state + audit in one transaction
   -> stable result or error
   ```

5. Implement the queries with purpose-built DTOs, never persistence entities (section 8).
6. Export the commands and queries through `src/contracts/public.ts` only.
7. Add the routes to `apps/api/src/routes/index.ts` and the operations to `contracts/api/openapi.yaml`.
8. Compose the "my properties" list in the API layer per ADR-0011: Customer & Identity returns the property ids the caller may see, and Home Intelligence returns those properties.
9. Add unit, integration and contract tests, then run every root check and write the completion report.

## Alternative Flows

- **A replayed request:** the same `Idempotency-Key` with the same request returns the committed result with `Idempotency-Replayed: true`, and the handler does not run (FIX-API-003).
- **A just-created property:** access arrives when Customer & Identity consumes `PROPERTY_CREATED` (ADR-0011; FIX-HOME-004 and FIX-ID-004). A read before that answers 404. The create response carries the created property so that the client does not depend on an immediate read. Home Intelligence does not work around the window: no direct identity write and no cached grant.
- **An archived property:** reads still succeed; mutations are refused (FIX-HOME-003).

## Failure Flows

- Anonymous: `AUTH_REQUIRED` (401). Missing permission: `AUTH_FORBIDDEN` (403). Nothing is written in either case.
- A property the caller may not see, or an unknown id: `HOME_PROPERTY_NOT_FOUND` (404). The two cases are indistinguishable.
- Authorizer unavailable: `AUTH_AUTHORIZER_UNAVAILABLE`. The request fails closed and nothing is written (ADR-0011).
- Stale `expected_version`: `VERSION_CONFLICT` (409, `details.current_version`).
- Invalid input: a stable 400 code per field rule, without echoing the address or serial value.
- An illegal transition or an archived property: FIX-HOME-003's stable codes (409).
- Database failure: no partial write. A request that outlives its deadline answers `API_REQUEST_TIMEOUT`, and a retry with the same key resolves it (FIX-API-003).

## Owned / Referenced Entities

- **Owned:** Property, Address, PropertySystem, Equipment, EquipmentIdentifier, facts and provenance (FIX-HOME-001).
- **Referenced:** household id and internal user ids (Customer & Identity), and the request's correlation and request ids.

## State Transitions

Only through FIX-HOME-003's domain operations:

- `CreateProperty` creates the property in `DRAFT`, or as FIX-HOME-003 decided.
- The activation operation, if FIX-HOME-003 adopted one: `DRAFT -> ACTIVE`.
- `ArchiveProperty`: to `ARCHIVED`.
- `DisputePropertyFact`: to `DISPUTED`.
- `SupersedePropertyFact`: the old fact becomes `SUPERSEDED` and a new `USER_PROVIDED` fact is created.
- `IdentifyEquipment`: identifier facts, superseding earlier ones.

## Business Rules / Invariants

1. Commands in scope: `CreateProperty`, `UpdatePropertyAddress`, the activation operation if adopted, `AddPropertySystem`, `AddEquipment`, `IdentifyEquipment`, `DisputePropertyFact`, `SupersedePropertyFact` (a homeowner correcting a fact with a new user-provided value) and `ArchiveProperty`.
2. Queries in scope: `GetProperty`, `GetPropertyTwin`, `ListEquipment`, `GetEquipment`, `GetProvenanceHistory`, and a by-ids read that serves the composed list.
3. Every fact a homeowner enters is `USER_PROVIDED`, with the homeowner as `created_by`. No Wave 1 route can produce `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED`.
4. `ConfirmPropertyFact` is not exposed in Wave 1. No Wave 1 actor holds a confirming role; the reviewer and technician clients arrive in Waves 2 and 3.
5. Property access is never read from `identity` tables and never cached or projected (ADR-0011). Possessing a property id grants nothing (Customer & Identity Domain Specification section 6).
6. Every DTO shows each fact's provenance category (user-provided, inferred, template-derived, confirmed) so that FIX-HO-003 can display it.
7. Handlers return DTOs, never persistence rows. Clients receive no repository or database semantics (Home Intelligence Domain Specification section 21).

## Policy Decisions

This requirement declares no policy, as ADR-0010's Consequences require a requirement that declares none to say. No Wave 1 Home Intelligence command needs a business policy: the founder decided on 2026-11-02 that an out-of-area homeowner may create their property record while on the waitlist (OD-HOME-006-01), so `CreateProperty` is not refused for an out-of-area address and no Home Intelligence `EvaluatePolicy` port is declared in Wave 1. No threshold is introduced.

## Authorization

- **Actor:** an authenticated `user`.
- **Permission:** declared by Home Intelligence in the ADR-0012 R16 form `<resource>.<action>`. Indicative keys, fixed in the plan: `property.create` with resource type `household` (ADR-0011, "Property creation"); `property.read`, `property.update`, `property.archive`, `equipment.write` and `fact.dispute` with resource type `property` (R17). Intended holders (R11), through the household grant on the property (R14), follow OD-ID-005-01 (decided by the founder on 2026-11-02; ADR-0012 R20), with `platform_admin` holding all of them (R17 (b)):

  | Key | `owner` | `member` |
  | --- | --- | --- |
  | `property.read`, `property.update`, `equipment.write`, `fact.dispute` | yes | yes (members view and edit property details) |
  | `property.create`, `property.archive` | yes | no (denied until OD-HOME-002-01 is decided) |

  `property.create` and `property.archive` are not viewing or editing a property's details, so they stay with owners, the least-privilege reading of OD-ID-005-01. Whether a member may create or archive a property is open owner decision OD-HOME-002-01; the member cell denies until it is decided. `homeowner` holds none of these keys directly, because they carry a resource type (R17).
- **Permission keys as fixed by the plan** (`docs/implementation/FIX-HOME-002-plan.md` decisions D2 and D3, section 1.2.2; ADR-0012 R11). Rows: migration `0016_identity-home-permissions.sql` (owner `customer-identity`) lands each key with its resource type and links `platform_admin`; the `owner` and `member` cells are household-role grants that FIX-ID-005 stores and seeds (plan input I-1). No key carries the R18 recovery mark.

  | Key | Resource type | Operations | `owner` | `member` | `platform_admin` | Other holder |
  | --- | --- | --- | --- | --- | --- | --- |
  | `property.list` | none | the composed property list | - | - | yes | `homeowner` |
  | `property.create` | `household` | `CreateProperty` | yes | no (OD-HOME-002-01) | yes | - |
  | `property.read` | `property` | `GetProperty`, `GetPropertyTwin`, `ListEquipment`, `GetEquipment`, `GetProvenanceHistory` | yes | yes | yes | - |
  | `property.update` | `property` | `UpdatePropertyAddress`, `AddPropertySystem`, `SupersedePropertyFact` | yes | yes | yes | - |
  | `property.activate` | `property` | `ActivateProperty` | yes | no (OD-HOME-002-01) | yes | - |
  | `property.archive` | `property` | `ArchiveProperty` | yes | no (OD-HOME-002-01) | yes | - |
  | `equipment.write` | `property` | `AddEquipment`, `IdentifyEquipment` | yes | yes | yes | - |
  | `fact.dispute` | `property` | `DisputePropertyFact` | yes | yes | yes | - |

  `property.list` exists because a `property`-bound key cannot authorise a request that names no property (R17); `property.activate` is a lifecycle step, not "viewing or editing property details", so it stays with owners like create and archive, and OD-HOME-002-01 covers it too.
- **Resource relationship:** each route declares `access: { permission, resource }` (household or property), and the pipeline authorizes before any transaction opens or the domain operation runs (ADR-0011 S5). Customer & Identity decides household membership and property access (ADR-0011). The domain code does not hold the `Authorizer`.
- **Negative cases:** anonymous 401; no permission 403; a property not granted 404. Nothing is written in any of them. FIX-HOME-005 completes the full matrix; this requirement tests one negative per route.

## API Contracts

Paths listed in API & Contract Specification section 13 are used as given. The others are proposals that the plan and `contracts/api/openapi.yaml` fix.

| Method and path | Operation | Source |
| --- | --- | --- |
| `GET /api/v1/properties` | Composed list (Customer & Identity ids, then Home Intelligence by ids) | section 13 |
| `POST /api/v1/properties` | `CreateProperty` | section 13 |
| `GET /api/v1/properties/{id}` | `GetProperty` | section 13 |
| `GET /api/v1/properties/{id}/twin` | `GetPropertyTwin` | section 13 |
| `POST /api/v1/properties/{id}/equipment` | `AddEquipment` | section 13 |
| `GET /api/v1/properties/{id}/equipment`, `GET .../equipment/{equipment_id}` | `ListEquipment`, `GetEquipment` | proposal |
| `POST /api/v1/properties/{id}/address` | `UpdatePropertyAddress` | proposal |
| `POST /api/v1/properties/{id}/systems` | `AddPropertySystem` | proposal |
| `POST /api/v1/properties/{id}/equipment/{equipment_id}/identification` | `IdentifyEquipment` | proposal |
| `POST /api/v1/properties/{id}/facts/{fact_id}/dispute`, `.../supersede` | `DisputePropertyFact`, `SupersedePropertyFact` | proposal |
| `GET /api/v1/properties/{id}/facts/{fact_id}/provenance` | `GetProvenanceHistory` | proposal |
| `POST /api/v1/properties/{id}/archive` (and `/activate` if adopted) | `ArchiveProperty`, activation | proposal |

- **Request:** JSON request DTOs validated by the handler. Dates are ISO-8601 with time zone (API & Contract Specification section 26).
- **Response:** the standard envelope with DTOs.
- **Errors:** the standard error envelope with the stable codes above.
- **Idempotency:** every `POST` declares `idempotency: 'required'`.
- **Expected version/concurrency:** every command on an existing property declares `concurrency: 'expected-version'`.

`GET /api/v1/properties/{id}/maintenance` (section 13) is out of scope.

## Events Published

None in this requirement. FIX-HOME-004 adds the canonical events to these handlers through the outbox, in the same transaction.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

- **Owner schema:** `home`.
- **Tables:** none expected beyond FIX-HOME-001 and FIX-HOME-003.
- **Migration:** only if the plan finds a column missing; forward-only and tested.
- **Indexes:** as needed for the by-ids read and equipment listing, named in the plan.
- **Backfill:** none.
- **Retention/classification:** unchanged. Stored HTTP idempotency records follow FD-14 statement 8 (30 days, applied by FIX-DATA-007). A retry after that window is a new request; the OpenAPI description states this.

## R2 Objects

None. Documents and photos are not part of Wave 1.

## Redis Usage

None. No access decision or property read is cached.

- **Queue/cache/lock only:** not applicable.
- **TTL:** not applicable.
- **Authoritative?** No.

## Idempotency

Every mutation route requires `Idempotency-Key` (FIX-API-003). A replay returns the committed result and runs nothing, and the same key with a different body is `IDEMPOTENCY_KEY_REUSED`. The audit row and every state change commit in `request.transaction`, so a replay adds neither.

## Concurrency

Commands on an existing property require `expected_version` and apply `versionedUpdate` (FIX-API-004). A stale command overwrites nothing. On an idempotent route a retried command replays its own result instead of conflicting with itself.

## Audit Requirements

Every Wave 1 Home Intelligence mutation writes one audit row with `recordAuditEvent` (FIX-SEC-003) in the command's transaction. The row carries:

- `actor_type` `user` and the internal user id (ADR-0012), never a provider subject;
- the action;
- the resource type and id;
- request and correlation ids;
- before and after summaries made of ids, statuses and versions only.

No address line, serial number or fact value is copied into an audit row (Home Intelligence Domain Specification section 15; FD-14 statement 3).

## Observability

- **Logs:** the API request line carries `operation_id`, `actor_id` (internal), `domain=home-intelligence`, the aggregate type and id, `result` and `error_code` (Home Intelligence Domain Specification section 19). `market_id` is added by FIX-HOME-006. No address, serial or fact value is logged.
- **Metrics:** request count, duration and failures by operation and error code, through the existing API telemetry.
- **Trace/correlation:** one correlation id across the request log and the audit row.
- **Business health:** properties created and archived, and command failures by code.

## Security / Privacy

- Deny by default; authorization is server-side; a hidden property answers 404.
- Inputs are validated with size limits and no free-form HTML. Error details never echo addresses or serial numbers.
- No rate-limit bucket is bound: the numbers are open owner decisions (OD-SEC-002-01, OD-SEC-002-08 to -10). Binding one later is additive.
- Property data is CONFIDENTIAL (Data Architecture section 9).

## Offline Behavior

None. The Homeowner client does not queue Home Intelligence mutations offline in Wave 1. Client state is not authoritative.

## Realtime Behavior

None. No status stream is mounted.

## Ops Fallback

No Operations client exists in Wave 1. A failed command returns a stable code, and the client retries with the same key. There is no direct-database correction path (Home Intelligence Domain Specification section 20).

## Feature Flags

None. There is no database-backed flag store in Wave 1, and a flag never replaces authorization (Constitution section 13).

## Acceptance Criteria

- [x] AC-01: `POST /api/v1/properties` with a valid household, address and key creates a property in the state FIX-HOME-003 fixed, returns it, and writes the state and one audit row in one transaction (integration test against PostgreSQL through the API pipeline, with the test authorizer of `@fixora/platform-auth/testing`).
- [x] AC-02: Replaying that request with the same key returns the same result with `Idempotency-Replayed: true` and writes no second property or audit row. The same key with another body answers `IDEMPOTENCY_KEY_REUSED`.
- [x] AC-03: Each in-scope command succeeds through its route and changes state only through FIX-HOME-003's operation (one integration test per command).
- [x] AC-04: A command with a stale `expected_version` answers `VERSION_CONFLICT` with `details.current_version` and writes nothing.
- [x] AC-05: For each route: anonymous answers 401, a caller without the permission 403, and a caller without access to the property 404, identical to an unknown id. No state, audit or idempotency row is written in any of them. *Met under reading R-1 (plan D5; ADR-0011 "a denied or unknown property answers 404"): on the five read routes the permission is the visibility check itself, so a caller without `property.read` answers 404, never 403; every other route answers 401, 403 and 404 as written (`apps/api/src/home-access.integration.test.ts`). The reading awaits the founder's acceptance as OD-HOME-002-02.*
- [x] AC-06: When the authorizer is unavailable the request fails closed with `AUTH_AUTHORIZER_UNAVAILABLE` and writes nothing.
- [x] AC-07: `GetPropertyTwin` returns systems, equipment and current facts, each fact with its provenance category. `GetProvenanceHistory` returns superseded and disputed facts in order.
- [x] AC-08: `GET /api/v1/properties` returns exactly the properties Customer & Identity reports for the caller, composed in the API layer. No Home Intelligence code reads `identity`, and the architecture tests pass.
- [x] AC-09: Audit rows and log lines contain no address line, serial number or fact value, and name the actor by internal id only (tests with a memory log sink and an audit row read).
- [x] AC-10: `contracts/api/openapi.yaml` describes every new operation, its errors, its idempotency and its version requirement; `pnpm contracts:validate` and the API contract test pass.
- [x] AC-11: No route exposes `ConfirmPropertyFact`. A homeowner request cannot produce a `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED` fact (negative test).
- [x] AC-12: Manifest, README and the domain's public contract export only DTOs and operations, never repositories.
- [ ] AC-13: Every permission a FIX-HOME-002 route authorizes has an `identity.Permission` row with its resource type, and its `RolePermission` and approved household-role grant rows, landed through a Customer & Identity migration (ADR-0012 R11); FIX-ID-005's composition test then passes for these routes. *Partly met: permission rows and `platform_admin` links landed (migration `0016_identity-home-permissions.sql`, `apps/api/src/home-permissions.integration.test.ts`); the `owner` and `member` household-role grants and the `homeowner -> property.list` link are FIX-ID-005 input I-1 (stated in `docs/requirements/wave-1/FIX-ID-005.md` step 4), because no table stores household-role grants yet.*

## Unit Tests

- Request DTO validation and stable error codes.
- Permission declarations.
- DTO mapping, including provenance categories.
- Handler ordering: authorize before load, invariants before persist.

## Integration Tests

Through the real API pipeline against PostgreSQL:

- each command
- idempotent replay and key reuse
- version conflict
- the negative authorization paths
- audit row content
- the composed property list

## Contract Tests

- The OpenAPI document matches the routes (`apps/api/src/api.contract.test.ts`).
- Stable error codes.
- Idempotency and version requirements declared per operation.

## E2E Tests

None. The homeowner journey is FIX-VS-001.

## Failure Tests

- Authorizer unavailable.
- Database failure mid-command (no partial write).
- Request deadline with a retried key.
- Stale version.
- Illegal transition.
- Archived property.

## Out of Scope

- Events and the outbox (FIX-HOME-004).
- The full authorization matrix, policy hooks and failure suite (FIX-HOME-005).
- Geography, serviceability, the market reference on a property, and the waitlist (FIX-HOME-006).
- `ConfirmPropertyFact`, `RecordPropertyObservation`, `AttachPropertyDocument`, `RecordWarranty`, `CreateMaintenanceSchedule` and `RecordMaintenanceCompletion`.
- `GET .../maintenance`.
- The homeowner screens (FIX-HO-002, FIX-HO-003).
- Rate-limit buckets.

## Open Decisions

| Register ID | Item | Blocks |
| --- | --- | --- |
| OD-SEC-002-01, OD-SEC-002-08 to -10 | Rate-limit numbers per surface | Binding a rate-limit bucket; not this requirement |
| FD-14 F-1 | Counsel review of statements 2 and 6 | Nothing before beta |
| OD-0012-1, OD-ID-005-01 | Which household roles exist and what each may do. Decided by the founder on 2026-11-02 (ADR-0012 R20) | Nothing; the table under Authorization follows them |
| OD-HOME-006-01 | Out-of-area property creation. Decided by the founder on 2026-11-02: allowed while waitlisted, no policy | Nothing |
| OD-HOME-002-01 | May a household `member` create, activate or archive a property (`property.create`, `property.activate`, `property.archive`)? Open; not settled by OD-ID-005-01 | Nothing in Wave 1: the member cells deny until decided |
| OD-HOME-002-02 | Accept reading R-1: on the five read routes a caller without `property.read` answers 404, never the 403 of AC-05's wording (ADR-0011's 404 rule; plan D5). Open (founder) | Nothing: if rejected, the read routes answer 403 to a caller who holds another permission on the property, a change confined to `apps/api/src/routes/home.ts` |

Engineering decisions for the plan:

- Permission keys.
- The proposed paths.
- Error codes.
- Whether `UpdatePropertyAddress` on a `DRAFT` property also triggers activation.
- The DTO shapes.


## Definition of Done

- [ ] Acceptance criteria pass, each mapped to a test or recorded evidence in the PR body. *AC-01 to AC-12 pass (AC-05 under reading R-1, OD-HOME-002-02); AC-13 is partly met until FIX-ID-005 lands input I-1.*
- [x] Applicable lint, format, typecheck, architecture, unit, integration, contract, migration and build checks pass at the final commit.
- [x] OpenAPI, manifest, public contract, README and implementation record are current.
- [x] Audit, observability and failure behaviour are implemented and tested.
- [x] No hidden architecture, vendor, founder, legal or commercial decision was introduced; open decisions carry their register IDs.
- [ ] Independent review recorded at tier HIGH (authorization, personal data); `/security-review` run; progress report row updated on the branch; reconciliation and smoke check follow the merge. *Three independent reviews recorded, security among them with no finding (implementation record section 2.3); the progress report row and the smoke check follow the merge through reconciliation.*
