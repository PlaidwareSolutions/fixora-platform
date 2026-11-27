# FIX-HOME-006 - Home Intelligence: geography, market model and out-of-area waitlist

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 11 of 21  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** Customer & Identity (the homeowner's consent to keep waitlist details, read through a port per ADR-0011); Trust & Risk (its authoring routes, FIX-RISK-005, read this requirement's geography query in the API layer; Trust & Risk declares no port, ADR-0011 S4)  
**Client applications:** Homeowner, through FIX-HO-002 (serviceability check and waitlist); no Management client in Wave 1  
**Dependencies:** FIX-HOME-001, FIX-HOME-002, FIX-ID-002, ADR-0011 Cross-domain call pattern  
**Required reading:** FD-01 Launch Corridor and Initial Communities (`docs/01-business/founder-decisions/FD-01-launch-corridor.md`), FD-14 Data Retention, Deletion and Media Consent ("Waitlist entries" row), Home Intelligence Domain Specification sections 3 and 11, Data Architecture Specification sections 9, 15 and 23, Architecture Constitution sections 13, 26 and 33, Revised Roadmap sections 4.7 and C2, Initial Deployment Specification section 44 (geospatial ports), Day-4 Target Architecture (market configuration without source-code forks), ADR-0011 and ADR-0012 (accepted on 2026-11-02), FIX-HOME-001 and FIX-HOME-002 records

## Business Objective

Place the geography of FD-01 in Home Intelligence:

- markets, service regions and communities, held as data;
- service coverage defined as a list of ZIP codes (FD-01 statement 6);
- one placeholder market in Texas on America/Chicago (FD-01 statement 5 and consequences);
- a ZIP-first serviceability check;
- a waitlist for homeowners outside the open areas, which is demand evidence for expansion (FD-01 statement 7).

Fixora must not encode a city as an assumption (Revised Roadmap section 4.7). Market configuration must not need a code change, and the time zone is market data, never a code constant (FD-01). This requirement is new scope decided by the founder on 2026-11-02 (FD-01 follow-up F-2).

## User / Actor

- **Homeowner:** an authenticated `user` actor (ADR-0012). Checks whether a ZIP code is served, and joins or leaves the waitlist. FD-01 statement 7 lets an out-of-area homeowner create an account; the waitlist is therefore not anonymous in Wave 1.
- **Platform administrator:** a `user` holding `platform_admin`, the only Wave 1 staff role (ADR-0012 R12). A `market` assignment grants nothing in Wave 1 (R9). Reads geography, renames the placeholders, sets a region's ZIP coverage and opens or closes it. There is no Management client in Wave 1; these routes are used through the API.

## Preconditions

- FIX-HOME-001 and FIX-HOME-002 are merged. The application-layer and route patterns exist.
- FIX-ID-002 is merged. Customer & Identity exposes `GetEffectiveConsent` on its facade, and FIX-ID-001 has seeded the waitlist consent type: a fifth FD-14 consent whose purpose is "contact me when Fixora serves my area" (OD-0011-3, decided by the founder on 2026-11-02; FD-14 amendment note).
- ADR-0011 and ADR-0012 are Accepted.

## Trigger

FIX-HOME-006 reaches sequence position 11 and its dependencies are DONE on `main`.

## Primary Flow

1. Read FD-01, FD-14 and the required sources.
2. Write `docs/implementation/FIX-HOME-006-plan.md` with the decision list (see Open Decisions).
3. Amend Home Intelligence Domain Specification sections 3, 7 and 8 first, then the manifest: add the `WaitlistEntry` entity and the geography and waitlist commands and queries. The founder's decision of 2026-11-02 assigned them to Home Intelligence.
4. Add the `home` migrations: markets, service regions with ZIP coverage and an open or closed state, communities, waitlist entries, and the property's market reference (additive and nullable).
5. Seed by migration one placeholder market (country code `US`, state code `US-TX` as ADR-0010 PE-1 requires, time zone `America/Chicago`) with one placeholder service region and one placeholder community. The ZIP coverage is empty and the region is closed. No pilot community name and no ZIP code is seeded.
6. Implement the serviceability check behind a Home Intelligence interface, shaped so that the `ServiceZoneEvaluator` port of Initial Deployment Specification section 44 can back it later. There is no geocoder.
7. Resolve and store the property's market reference in `CreateProperty` and `UpdatePropertyAddress` (FIX-HOME-002) from the address ZIP code. Add the property's geography to the FIX-HOME-002 property and twin responses: market reference and display name, IANA time zone, and service region and community when known. Clients read these and hold no geography constant.
8. Implement the waitlist commands and queries. `JoinWaitlist` reads consent through a Home Intelligence port, `src/application/ports/`, that a composition-root adapter backs with Customer & Identity `GetEffectiveConsent` (ADR-0011 S2, port graph). This is the first port of the wave, so this requirement also builds the shared port machinery and is the single owner of these ADR-0011 checks (Verification):
   - the manifest `ports` key (`{ port, provider, operation, kind }`) and its validator: the provider is in `APPROVED_DOMAINS` and the operation is in the provider's `operations`;
   - the `kind: command` allowlist, which cites ADR-0011 and holds only `trust-risk` `EvaluatePolicy`; any other `kind: command` entry fails validation;
   - `ARCH_DOMAIN_CYCLE` extended from import edges to the declared port graph, so a port that closes a cycle fails, and a check that `trust-risk` declares no ports (S3, S4);
   - the decision pool with a bounded acquire wait and its settings with their rationale in `@fixora/platform-database` (P1 to P3);
   - the port contract test pattern, run with a decision pool of one connection;
   - the P1 pool-saturation integration test: more concurrent mutating requests than the request pool holds, each making a port call (`JoinWaitlist`), each completing or failing with the retryable code, none outliving the deadline plus the acquire bound.

   The projection import rule of ADR-0011 R2 is not built here: it is added by the first requirement that creates a module under `src/infrastructure/projections/`, and no Wave 1 requirement plans one.
9. Implement the privileged geography commands and queries, with routes and OpenAPI.
10. Export the geography query on the public facade: for a market or service region id, whether it exists and its full geography path (country code, state code, market, service region). The FIX-RISK-005 authoring routes read it in the API layer (ADR-0010 PE-3, PE-15; ADR-0011 S4). No port is bound for Trust & Risk.
11. Land the permission rows of this requirement under ADR-0012 R11: a Customer & Identity migration in this pull request (or a FIX-ID follow-up) adds an `identity.Permission` row for each key under Authorization, with its resource type, and the `RolePermission` rows for `homeowner` and `platform_admin`. It is reviewed as a Customer & Identity change, as FIX-RISK-005 does for Trust & Risk.
12. Add tests, run every root check and write the completion report.

## Alternative Flows

- **ZIP inside an open region of an active market:** serviceable. The response names the market and the region.
- **ZIP outside every open region:** not serviceable, and the waitlist is offered. The response names the market when the ZIP lies in a closed region of a known market.
- **Joining twice for the same ZIP code:** the existing entry is returned. There is never a second entry.
- **A homeowner leaves the waitlist:** the entry is deleted (Data Architecture section 15, hard delete; FD-14 statement 2).
- **An administrator replaces a region's ZIP list:** versioned and audited. It takes effect on the next check. Properties keep their recorded market reference unless their address changes (see Open Decisions).
  *Amendment of 2026-11-26, following the FIX-VS-004 Staging finding (section 10.6, finding 1):* in the same transaction, a property with no market reference, not archived, whose United States address ZIP the region now covers is given the region's market, with one audit row each and no event. A recorded market reference is still kept until the address changes. Record: `docs/implementation/home-market-after-coverage-change-plan.md`.

## Failure Flows

- The user has no effective waitlist consent: `HOME_WAITLIST_CONSENT_REQUIRED`, nothing written.
- Consent query unavailable or unknown: fail closed with a stable code, nothing written (ADR-0011).
- Invalid ZIP code: a stable 400 code, without echoing the value.
- An invalid time zone on a market update: refused. Time zones are validated against the runtime's IANA list.
- A stale version on a privileged update: `VERSION_CONFLICT`.
- Unauthorized callers: 401 or 403. Nothing is written.

## Owned / Referenced Entities

Owned (Home Intelligence Domain Specification section 3, amended):

- **`Market`:** id, display name, country code, jurisdiction code, IANA time zone, status, version.
- **`ServiceRegion`:** id, market, display name, ZIP coverage list, open or closed, version.
- **`Community`:** id, service region, display name, optional ZIP list used to attribute a property to a community.
- **`WaitlistEntry` (new to the specification):** id, internal user id, ZIP code, the market if known, `created_at`. No name, e-mail, phone or street address.
- **The property's market reference** on `Property` (FIX-HOME-001).

Referenced: internal user ids, and the Customer & Identity consent read per ADR-0011.

Country and state are codes on the market, not entities. GeoCell and coordinates are out of scope because there is no geocoder (Revised Roadmap C2 lists them; Data Architecture section 23 stores coordinates "where required").

Marketplace & Supply owns `ServiceZone` (technician service zones, `SERVICE_ZONE_CHANGED`; FD-01 consequences). This requirement does not create an entity of that name. Home Intelligence's ZIP list is the region's coverage for homeowner serviceability.

## State Transitions

- **Service region:** `CLOSED -> OPEN -> CLOSED` through `OpenServiceRegion` and `CloseServiceRegion`. Each is an explicit, audited, privileged command. Opening a real region is a launch action for the founder; Wave 1 opens regions only in test data.
- **Market status:** the seeded market is active. No market lifecycle command exists in Wave 1.
- **Waitlist entry:** created by `JoinWaitlist`, deleted by `LeaveWaitlist` or by the removal path below. No intermediate state.

## Business Rules / Invariants

1. Market time zone, names and ZIP coverage are data. The literal `America/Chicago` appears only in the seed migration and in tests. A test enforces this.
2. Serviceability is ZIP-first: a ZIP code is serviceable when it is in the coverage of an `OPEN` region of an active market (FD-01 statement 6). Drawn boundaries are a later, additive change.
3. The seed invents nothing:
   - the placeholder names read as placeholders;
   - coverage is empty;
   - the region is closed.

   The pilot community names and ZIP codes are FD-01 F-1 and F-4. Renaming the placeholder market to the corridor of FD-01 statement 1 is a data change through the privileged command, not code.
4. A waitlist entry requires the homeowner's effective waitlist consent (FD-14, "Waitlist entries"), the fifth FD-14 consent type decided by the founder on 2026-11-02 (OD-0011-3). The consent is read through Customer & Identity's `GetEffectiveConsent` at decision time, per ADR-0011, never from a cache or projection. Granting or withdrawing it is a Customer & Identity command; this requirement never writes consent.
5. Waitlist data is minimised to the internal user id, the ZIP code and the market. A user has at most one entry per ZIP code.
6. `LeaveWaitlist` and the removal of all of a user's entries share one deletion path, invocable by the user or by a named system actor (ADR-0012 registry). The FIX-HOME-005 consumers of `CONSENT_WITHDRAWN` and the account-deletion event call it.
7. Demand evidence is aggregate only: counts by ZIP code and market, never user ids.
8. `CreateProperty` is not refused for an out-of-area address: the founder decided on 2026-11-02 that an out-of-area homeowner may create their property record while on the waitlist (OD-HOME-006-01). No policy and no Home Intelligence `EvaluatePolicy` port exist for it in Wave 1. The property records a null market reference when its ZIP code is in no known market.
9. The property's market reference becomes `market_id` in logs and, through FIX-HOME-004, in the event envelope.
10. Home Intelligence exports one geography query on `src/contracts/public.ts`. It answers whether a market or service region exists and returns its full path (country code, state code, market, service region). It accepts no `Transaction` and returns no persistence row (ADR-0011 T2). The FIX-RISK-005 authoring routes read it and pass the path to Trust & Risk as command input (ADR-0010 PE-3, PE-15).

## Policy Decisions

- Serviceability is coverage data, not a policy threshold.
- An out-of-area homeowner may create a property record while waitlisted (OD-HOME-006-01, decided by the founder on 2026-11-02); this is not a policy. Whether service eligibility will depend on more than coverage is not decided and is not needed in Wave 1; a later policy would follow ADR-0010 and ADR-0011 in the requirement that adds it.
- No threshold is introduced.

## Authorization

- **Actor:** a homeowner `user` for the check and the waitlist; a `platform_admin` for geography administration (ADR-0012 R12).
- **Permission:** indicative keys in the ADR-0012 R16 form `<resource>.<action>`, fixed in the plan. Each has no resource type (R17), and its intended holder is listed (R11):

  | Key | Holder |
  | --- | --- |
  | `serviceability.check` | `homeowner` |
  | `waitlist.join`, `waitlist.leave`, `waitlist.read` | `homeowner`; the handler limits each to the actor's own entries |
  | `geography.read`, `geography.manage`, `waitlist.read-demand` | `platform_admin` |

  Fixed by the plan (`docs/implementation/FIX-HOME-006-plan.md`, decision D4 and section 1.2.2): these seven keys as listed, each with no resource type; `platform_admin` also holds the four homeowner keys (ADR-0012 R12). Landed by the Customer & Identity migration `0018_identity-home-geography-permissions.sql` (R11).

- **Resource relationship:** a waitlist entry is visible only to its user.
- **Negative cases:**
  - anonymous: 401;
  - a homeowner on an administration route: 403;
  - a `market` assignment on an administration route: 403, because it grants nothing in Wave 1 (ADR-0012 R9);
  - a user reading another user's entry: 404.

  Nothing is written in any of them. FIX-HOME-005 completes the matrix.

## API Contracts

Paths from API & Contract Specification section 18 are used as given; the rest are proposals fixed in the plan and `contracts/api/openapi.yaml`.

| Method and path | Operation | Source |
| --- | --- | --- |
| `GET /api/v1/manage/markets` | `ListMarkets` (with regions and communities) | section 18 |
| `GET /api/v1/serviceability?postal_code=` | `CheckServiceability` | proposal |
| `POST /api/v1/waitlist-entries`, `GET /api/v1/waitlist-entries` | `JoinWaitlist`, `ListMyWaitlistEntries` | proposal |
| `POST /api/v1/waitlist-entries/{id}/leave` | `LeaveWaitlist` | proposal |
| `POST /api/v1/manage/markets/{id}`, `.../service-regions/{id}`, `.../communities/{id}` | rename the placeholders | proposal |
| `POST /api/v1/manage/service-regions/{id}/coverage` | `UpdateServiceRegionCoverage` (replace the ZIP list) | proposal |
| `POST /api/v1/manage/service-regions/{id}/open`, `.../close` | `OpenServiceRegion`, `CloseServiceRegion` | proposal |
| `GET /api/v1/manage/waitlist-demand` | `GetWaitlistDemand` | proposal |

- `POST /api/v1/manage/markets` (create a market) is out of scope: Wave 1 has one market.
- Every `POST` declares `idempotency: 'required'`. Privileged updates declare `concurrency: 'expected-version'`.

## Events Published

None. The canonical event catalog has no geography or waitlist event. Adding one is a catalog change for the requirement that first needs a consumer. Property events carry `market_id` in the envelope through FIX-HOME-004.

## Events Consumed

None here. Removing a user's waitlist entries on `CONSENT_WITHDRAWN` and on the Identity account-deletion event is FIX-HOME-005's consumer work, which runs after the consumer runner of FIX-ID-004 (ADR-0011, "Waitlist"). `USER_CLOSED` deletes nothing (ADR-0011, "Account closure"). This requirement provides the deletion path those consumers call.

## Background Jobs

None.

## Data Changes

- **Owner schema:** `home`.
- **Tables:** markets, service regions (with ZIP coverage), communities, waitlist entries; a nullable market reference on properties.
- **Migration:** forward-only, in the FIX-ID-001 layout. The seed rows have fixed identifiers so that every environment shares the placeholder market's id. The migrations are tested on an empty database and on the schema at `main`.
- **Indexes:**
  - coverage lookup by ZIP code;
  - waitlist entries by user and by ZIP code;
  - a unique index on user and ZIP code;
  - properties by market.
- **Backfill:** none. Properties created before this requirement keep a null market reference until their address changes. *Amendment of 2026-11-26:* or until a coverage replacement covers their ZIP (Alternative Flows); still no backfill migration.
- **Retention/classification:**
  - Geography is INTERNAL reference data with no expiry.
  - Waitlist entries are CONFIDENTIAL personal data, kept while the user's consent stands and the account exists. They are deleted on leave (here), and on consent withdrawal or account deletion through the FIX-HOME-005 consumers (FD-14 statement 2 and the "Waitlist entries" row).
  - Waitlist entries have no time-based expiry, so nothing is registered with the FIX-DATA-007 registry. No duration is invented.

## R2 Objects

None.

## Redis Usage

None. Serviceability reads PostgreSQL, and coverage is not cached.

- **Queue/cache/lock only:** not applicable.
- **TTL:** not applicable.
- **Authoritative?** No.

## Idempotency

Every mutation requires `Idempotency-Key` (FIX-API-003). `JoinWaitlist` is also idempotent by its unique user and ZIP code: a second join returns the existing entry.

## Concurrency

Privileged updates use `expected_version`. Coverage replacement is versioned, so two administrators cannot silently overwrite each other. The waitlist's unique index prevents duplicates when two joins race.

## Audit Requirements

Every privileged geography command writes an audit row with before and after summaries: names, open or closed state, and coverage size. ZIP lists are recorded by version reference.

`JoinWaitlist` and `LeaveWaitlist` write audit rows with the internal user id, the entry id and the action, and no ZIP code in the summary.

All audit rows carry request and correlation ids (FIX-SEC-003).

## Observability

- **Logs:** `market_id` added to Home Intelligence request logs where a property or region is known. No ZIP code, user contact or address in logs.
- **Metrics:**
  - serviceability checks by result (`serviceable`, `out_of_area`);
  - waitlist joins and leaves;
  - waitlist size by market.
- **Trace/correlation:** as FIX-HOME-002.
- **Business health:** out-of-area demand by market.

## Security / Privacy

- Waitlist data is minimised, consent-gated and deleted on request.
- The demand query returns no personal data.
- Geography administration is privileged (`platform_admin` only in Wave 1, ADR-0012 R9 and R12), deny by default.
- The check and the waitlist are authenticated. An anonymous check would need rate-limit numbers, which are open (OD-SEC-002-01, OD-SEC-002-08 to -10).

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

There is no Operations client in Wave 1. Coverage and names change only through the privileged commands, never by direct table edits or code changes.

## Feature Flags

None. Flags may target the market by its identifier later (FD-01 consequences), but no database-backed flag store exists in Wave 1.

## Acceptance Criteria

- [x] AC-01: After `pnpm db:migrate` on an empty database there is exactly one market (country code `US`, state code `US-TX`, time zone `America/Chicago`) with one service region and one community. The coverage is empty, the region is closed, and no seeded name is a pilot community name or contains a ZIP code.
- [x] AC-02: A test fails if the string `America/Chicago` appears in source outside the seed migration and tests.
- [x] AC-03: With fixture coverage, a ZIP code in an open region answers serviceable with its market and region. A ZIP code in a closed region, or in none, answers out of area with the waitlist offered. An invalid ZIP code answers a stable 400 without echoing the value.
- [x] AC-04: `CreateProperty` and `UpdatePropertyAddress` record the market reference resolved from the ZIP code, or null when it is in no known market. Neither refuses an out-of-area address.
- [x] AC-05: With the waitlist consent type seeded by FIX-ID-001 (OD-0011-3): effective consent creates one entry and a second join for the same ZIP code returns it; without consent it answers `HOME_WAITLIST_CONSENT_REQUIRED`; with the consent query unavailable it fails closed. No failure writes anything (integration tests; ADR-0011 Verification).
- [x] AC-06: `LeaveWaitlist` does not change the user's consent. Consent is withdrawn only through Customer & Identity (test asserts no `identity` write and no consent call other than the read).
- [x] AC-07: `LeaveWaitlist` deletes the entry, and the user-removal path deletes all of a user's entries. Both are audited without the ZIP code. A system actor not named for the removal path is refused.
- [x] AC-08: `GetWaitlistDemand` returns counts by ZIP code and market and never a user id.
- [x] AC-09: Each privileged command works for `platform_admin` and is refused for a homeowner and for a user holding only a `market` assignment (403). Nothing is written when it is refused. Each success writes an audit row with before and after summaries. *The `market`-only case runs against the fake authoriser as a user with no platform grant; FIX-HOME-005 runs it against the real authoriser (ADR-0012 R9).*
- [x] AC-10: Replacing a region's ZIP list with a stale version answers `VERSION_CONFLICT`. A successful replacement changes the next serviceability answer.
- [x] AC-11: An update with a time zone outside the IANA list is refused.
- [x] AC-12: The specification (sections 3, 7 and 8) and the manifest list `WaitlistEntry` and the new operations; `pnpm workspace:validate` and the OpenAPI contract test pass. *The specification amendment merged through pull request #179 (OD-HOME-006-03).*
- [x] AC-13: Logs and audit rows contain no ZIP code, address or contact data for waitlist actions (memory sink test).
- [x] AC-14: The facade's geography query returns existence and the full path (`US`, `US-TX`, market, region) for the seeded market and region, and "not found" for an unknown id. It imports no `Transaction` (ADR-0011 T2).
- [x] AC-15: The property and twin responses of FIX-HOME-002 carry the market reference and name, the IANA time zone, and the region and community when known; a property in no known market carries nulls.
- [x] AC-16: The consent port is declared in the manifest `ports` key and accepted by the validator; the port contract suite passes against the fake and the real adapter with a decision pool of one connection; a decision-pool acquire timeout fails closed with the retryable code (ADR-0011 P1 to P3 and Verification).
- [x] AC-17: Fixtures prove the port checks: a port naming an unknown provider or operation fails the validator; a `kind: command` port not on the allowlist fails; a port that closes a cycle in the declared port graph fails `ARCH_DOMAIN_CYCLE`; a `trust-risk` port fails (ADR-0011 Verification, "Declared ports").
- [x] AC-18: The P1 pool-saturation integration test passes: with more concurrent `JoinWaitlist` requests than the request pool holds, each completes or fails with the retryable code, and none outlives the deadline plus the acquire bound (ADR-0011 Verification, "Pools").
- [x] AC-19: Every permission a FIX-HOME-006 route authorizes has an `identity.Permission` row with its resource type and the `RolePermission` rows for its intended holders, landed through a Customer & Identity migration (ADR-0012 R11).

## Unit Tests

- ZIP and time-zone validation.
- The serviceability rule.
- Waitlist invariants.
- Permission declarations.
- The `America/Chicago` source scan.

## Integration Tests

Against PostgreSQL through the API pipeline:

- seed contents
- serviceability with fixture coverage
- the property's market reference
- the waitlist with a consent fake
- the privileged commands
- version conflict
- audit rows

## Contract Tests

- The OpenAPI operations, their stable error codes, idempotency and version declarations.
- Workspace validation of the amended manifest.

## E2E Tests

None. FIX-HO-002 and FIX-VS-001 cover the journey.

## Failure Tests

- Consent missing or unavailable.
- Invalid ZIP code and invalid time zone.
- Stale version.
- Duplicate join under concurrency.
- Unauthorized administration.

## Out of Scope

- Pilot community names and ZIP codes (FD-01 F-1, F-4; before Wave 3).
- Creating further markets, regions or communities.
- Drawn boundaries, GeoCell, coordinates and any geocoder or maps vendor.
- Technician service zones (Marketplace & Supply, Wave 3).
- Anonymous serviceability checks.
- Geography or waitlist events.
- The consumers that remove waitlist entries on `CONSENT_WITHDRAWN` or account deletion (FIX-HOME-005).
- Notifying waitlisted homeowners when an area opens (Engagement; marketing consent).
- The homeowner screens (FIX-HO-002).

## Open Decisions

| Register ID | Item | Blocks |
| --- | --- | --- |
| FD-01 F-1 | Name the two pilot communities | Replacing the placeholder community; Wave 3 supply onboarding |
| FD-01 F-4 | The ZIP codes of each zone | Real coverage and opening a real region; before Wave 3 |
| OD-0011-3 | Which consent covers keeping waitlist details. Decided by the founder on 2026-11-02: a fifth FD-14 consent type ("contact me when Fixora serves my area"), amending statement 1 | Nothing; joining works once FIX-ID-001 has seeded the type |
| FD-14 F-1 | Counsel review of the consent wording | Nothing in Wave 1; before beta |
| OD-HOME-006-01 | Whether a homeowner outside the open areas may create a property record while waitlisted (FD-01 statement 7 is silent). Decided by the founder on 2026-11-02: yes, with no policy | Nothing |
| OD-HOME-006-02 | Geocoder, maps and address-validation vendor (Constitution section 33; Initial Deployment Specification section 44) | Nothing: the check is ZIP-first |
| OD-SEC-002-01, OD-SEC-002-08 to -10 | Rate-limit numbers | An anonymous check; nothing here |
| OD-DATA-006-05 | Deleted data in backups | Nothing before beta |

Engineering decisions for the plan:

- Whether coverage belongs to the service region (recommended) or to the community.
- Whether the property also stores its region and community or derives them on read.
- Whether a coverage change re-resolves existing properties.
- The placeholder display names.
- The fixed seed identifiers.
- Permission keys, paths and error codes.

## Definition of Done

- [x] Acceptance criteria pass, each mapped to a test or recorded evidence in the PR body.
- [x] Migrations and seed tested on an empty database and on the schema at `main`.
- [x] Applicable lint, format, typecheck, architecture, unit, integration, contract, migration and build checks pass at the final commit.
- [x] Specification, manifest, OpenAPI, README and implementation record are current.
- [x] Audit, observability and failure behaviour are implemented and tested.
- [x] No pilot community name, ZIP code, vendor, consent type or eligibility rule was invented; open decisions carry their register IDs.
- [ ] Independent review recorded at tier HIGH (personal data, authorization, migrations); `/security-review` run; progress report row updated on the branch; reconciliation and smoke check follow the merge. *Review recorded (plan section 2.3); the progress report is updated only by the post-merge reconciliation; the smoke check follows the merge.*
