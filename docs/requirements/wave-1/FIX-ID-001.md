# FIX-ID-001 - Customer & Identity: schema, aggregate and repository foundation

**Status:** READY  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 01 of 21  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** none (platform packages only: `platform/database`, `platform/auth`, `platform/audit`, `platform/outbox`, `platform/events`)  
**Client applications:** none directly; the Homeowner app consumes this domain through FIX-ID-002 and FIX-HO-001  
**Dependencies:** FIX-PLAT-004, FIX-PLAT-005, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-API-001, ADR-0012 Role vocabulary  
**Required reading:** Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`), Data Architecture Specification sections 5 to 11, 14, 15, 25, 27 and 29, ADR-0012, ADR-0011 Cross-domain call pattern (T1, T2), FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), `platform/auth/README.md`, `platform/audit/README.md`, `platform/database/README.md`, `domains/README.md`, `docs/implementation/FIX-DATA-002-plan.md` (M2), `docs/implementation/FIX-DATA-003-plan.md` (T9)

## Business Objective

Give Customer & Identity its persistent foundation: the `identity` schema, the aggregates the specification names, and repositories tested against real PostgreSQL. Map a verified provider identity (provider label and subject from the `platform/auth` port) to a canonical internal User identifier, which becomes the actor of every audit row and event (FD-14 statement 3; findings A-8, Z-3).

This requirement also settles three shared contracts that later Wave 1 requirements reuse: the domain migration layout (finding M2 of FIX-DATA-002), the real-database repository test pattern (finding T9 of FIX-DATA-003) and the system-actor registry (ADR-0012). FIX-DATA-007, FIX-RISK-001 and FIX-HOME-001 wait for its merge.

## User / Actor

- No end user acts in this requirement. Its callers are the application layer of FIX-ID-002 and the tests.
- The actor vocabulary is ADR-0012 R2: `user`, `system`, `anonymous`. A `user` actor id is the internal `identity` User id, never a provider subject, e-mail address or phone number (ADR-0012 R3).

## Preconditions

- The Wave 1 entry gates hold (`docs/execution/wave-1/execution-sequence.md`, "Entry Gates"), including ADR-0012 Accepted on `main`.
- FIX-PLAT-004 (`Principal`), FIX-SEC-003 (`recordAuditEvent`), FIX-DATA-002 (migration runner) and FIX-DATA-003 (`Transaction`, `versionedUpdate`, `@fixora/platform-database/testing`) are DONE.
- `domains/customer-identity` exists as the FIX-REPO-004 skeleton (`src/contracts/public.ts`, `src/contracts/events.ts`, empty `domain/`, `application/`, `infrastructure/`).

## Trigger

The requirement reaches sequence position 01 and its dependencies are DONE on `main`. It is the first requirement of the wave and runs alone (execution sequence, "Parallel Lanes").

## Primary Flow

1. Decide and document the domain migration layout (M2). It keeps one migration ledger and one deterministic apply order across `platform` and every domain schema, and it keeps `pnpm db:validate`, the FIX-DEP-007 migration gate and the FIX-DATA-006 restore drill (`migrate --plan`) working unchanged.
2. Add the `identity` tables for the Wave 1 aggregates (see Data Changes) as migrations under that layout.
3. Define the aggregate types and repository interfaces in `domains/customer-identity/src/domain` and implement the repositories under `src/infrastructure/repositories/`, one per transactional aggregate (`domains/README.md`, "Data access").
4. Implement the identity mapping in the domain: look up the internal User for a `(provider, subject)` pair and add a mapping for a User. Exposing it to the API is FIX-ID-002's.
5. Seed the two Wave 1 roles of ADR-0012 R12, `homeowner` (kind `customer`, scope type `platform`) and `platform_admin` (kind `staff`, scope type `platform`), with no permission links, and the two household roles `owner` and `member` (ADR-0012 R20; OD-0012-1, decided by the founder on 2026-11-02). Permission rows and role-permission links are added by the requirements that declare permissions (R11) and by FIX-ID-005.
6. Create the system-actor registry of ADR-0012: one versioned JSON contract under `contracts/schemas/`, its schema (`key`, `actor_id`, `kind`, `owner`, description) and the single `anonymous` entry (R7). This requirement fixes its path. Each requirement that adds a system actor appends its entry. ADR-0012 names these: `retention-expiry` (FIX-DATA-007); one per Customer & Identity consumer and one for the `AccountDeletionWorkflow` job (FIX-ID-004); one per Home Intelligence consumer (FIX-HOME-005); `trust-risk.policy-effective-date-activation` (FIX-RISK-004). The `VerifyUser` actor's entry comes with the identity provider adapter, as FIX-ID-002 records.
7. Apply the ADR-0012 minimum supporting work: the event envelope's `actor_type` becomes the enum `user | system | anonymous`; `recordAuditEvent` and `outbox.append` validate actors against R2 to R5, refusing any other value, a `system` id that is not in the registry or is the `anonymous` entry, `anonymous` with any other id, and `user` with a registry id. Test fixtures and examples that use `homeowner`, `operations` or `technician` as an actor type change to `user`.
8. Document the repository test pattern in `domains/README.md` and prove it with integration suites against real PostgreSQL.
9. Run every root check and update the manifest, READMEs and contracts that changed.

## Alternative Flows

- **A later requirement needs a system actor.** It appends its entry to the registry in its own pull request; entries are append-only and never removed (ADR-0012 R7). This requirement adds only `anonymous`.
- **The chosen migration layout needs a runner change.** The change is made in `@fixora/platform-database` with its own tests, and no migration already applied on any environment is renamed or reordered.

## Failure Flows

- A migration that the FIX-DATA-002 static rules refuse (destructive statement, `DELETE`, non-transactional DDL) is rewritten, never exempted.
- A migration that works on PostgreSQL 16 (CI) but not on 18 (Railway), or the reverse, is a defect (OD-DEP-001-07; `docs/implementation/FIX-DEP-001-plan.md`). Only SQL valid on both is used.
- A repository write that would break a database constraint surfaces the FIX-DATA-003 `DATABASE_*` code, translated by the repository into a domain-safe code. An untranslated `DATABASE_*` error never reaches a caller as success.
- A mapping lookup that finds no User returns "not mapped" explicitly. It never creates a User as a side effect.

## Owned / Referenced Entities

Owned, in schema `identity` (specification section 3):

| Aggregate | Entities in Wave 1 |
| --- | --- |
| User account | `User`, `UserProfile`, `AuthIdentityReference`, `CommunicationPreference` |
| Household | `Household`, `HouseholdMember`, `HouseholdRole`, household invitations |
| Property access | `PropertyAccessGrant` |
| Consent ledger | `Consent`, `TermsAcceptance` |
| Role catalog | `Role`, `Permission`, `RolePermission`, role assignments |

- Household invitations and role assignments are not in the section 3 entity list, but sections 5 and 7 need them. The plan records how they are modelled and raises the specification amendment.
- Deferred to the requirement that first uses them: `OrganizationMembership` (Wave 3 supply onboarding, ADR-0012 R8) and `EmergencyContact` (no Wave 1 flow).

Referenced only, by identifier, never by foreign key: a property id (Home Intelligence), a market id (the scope of a `market` role assignment, Home Intelligence).

## State Transitions

None enforced here. The status columns carry the states of specification section 5 as a closed set (database `CHECK`), so no invalid value can be stored. The transition rules and invariants are FIX-ID-003's.

## Business Rules / Invariants

- The internal User id is canonical. One User may have several `AuthIdentityReference` rows; one `(provider, subject)` pair maps to at most one User (unique constraint). Specification section 6, invariant 1.
- Property access exists only as an explicit `PropertyAccessGrant` or household relationship. Possession of a property id grants nothing (invariant 2).
- Consent and terms records are append-only. Effective consent is derived from the latest record, never stored by overwriting (invariant 3). The database refuses `UPDATE` and `DELETE` on them.
- Consent types are the five separate choices of FD-14 statement 1 as amended on 2026-11-02: media capture, audio narration, AI training and evaluation use, marketing, and the waitlist consent, whose purpose is "contact me when Fixora serves my area" (OD-0011-3, decided by the founder on 2026-11-02; FD-14 amendment note). Each is its own record stream and is never bundled with terms acceptance.
- This requirement seeds the waitlist consent type with the other four. Its wording is legal text for counsel (FD-14 F-1); the schema stores the type key only, never wording, as for terms (OD-ID-001-01).
- The plan fixes the stored keys of the consent types (lowercase snake case, as the registered `consent_granted` v1 schema requires). Adding a type later is additive.
- Role keys are lowercase snake case. Each role has a kind (`customer`, `partner` or `staff`) and one scope type (`platform`, `market` or `organization`). An assignment names its scope id, none for `platform` (ADR-0012 R8). Role keys are data and are not exported from `contracts/public.ts` as constants (R10).
- Each `Permission` row records no resource type or exactly one, and carries the recovery mark of R18 (ADR-0012 R17, R18). This requirement marks no permission.
- A `PropertyAccessGrant` names one property and one grantee, a household or a user (R14).
- Household roles are never `Role` rows (R13). No household role implies payment authority (R15).
- Repositories name only `identity.*` tables. Outbox, audit and idempotency rows are written by the platform packages through the same `Transaction` (`domains/README.md`).
- No public contract of this domain accepts or returns a `Transaction` (ADR-0011 T2).

## Policy Decisions

No policy is declared or evaluated. No unresolved threshold is stored as a constant. Values that sources leave open (invitation validity, terms versions) are data supplied later, never defaults invented here. The household-role set is decided (OD-0012-1).

## Authorization

- **Actor:** not applicable. No route or operation callable by a client is added.
- **Permission:** none declared here. Permissions are declared by the operations that need them (FIX-ID-002) and granted by the `Authorizer` of FIX-ID-005.
- **Resource relationship:** stored as data (household membership, property access grants, scoped role assignments), so that FIX-ID-005 can answer from current, authoritative rows.
- **Negative cases:** `apps/api` keeps composing `DENY_ALL_AUTHORIZER`. This requirement must not change that.

## API Contracts

- **Method/path:** none. No HTTP route is added or changed.
- **Request / Response / Errors:** not applicable.
- **Idempotency:** not applicable.
- **Expected version/concurrency:** the repositories expose a versioned save for each concurrency-sensitive aggregate (User account, Household) through `versionedUpdate`, so that FIX-ID-002 can honour `expected_version` (FIX-API-004).

## Events Published

- **Event:** none. Events are FIX-ID-004's.
- **Version / Payload:** not applicable.
- **Outbox required:** not applicable. Only the `actor_type` validation of `outbox.append` changes (Primary Flow step 6).

## Events Consumed

- **Event:** none.
- **Consumer behavior / Dedupe:** not applicable.

## Background Jobs

- **Job:** none. The specification's jobs (section 16) belong to later requirements: `ExpireHouseholdInvitations` to FIX-ID-002, `AccountDeletionWorkflow` to FIX-ID-004 (it deletes nothing until OD-0011-2 is decided), `ReconcileAuthIdentityReferences` to the requirement that adds a provider adapter, `PrivacyExportPreparation` out of Wave 1.
- **Queue / Retry / Timeout / Dead-letter/Ops:** not applicable.

## Data Changes

- **Owner schema:** `identity`.
- **Tables:** one per owned Wave 1 entity, plus invitation and role-assignment tables. Common columns follow Data Architecture section 6: `id` (uuid), `created_at`, `updated_at`, and `version` where optimistic concurrency is needed. Explicit business timestamps (`effective_at`, `accepted_at`, `revoked_at`, `expires_at`) are used, and `updated_at` is never business history.
- **Migration:** under the layout this requirement decides (M2). Expand-only; no destructive statement. Seeds are limited to the two ADR-0012 R12 roles, the household roles `owner` and `member` (R20) and the five consent types.
- **Columns ADR-0012 assigns here:** role kind and scope type; the assignment's scope id; the permission's resource type and recovery mark; the access grant's grantee type.
- **Indexes:** unique `(provider, subject)` on `AuthIdentityReference`; lookups by user, by household and by property id; status and time columns used by the expiry and deletion paths.
- **Backfill:** none (no data exists).
- **Retention/classification** (Data Architecture section 9):
  - `UserProfile`, contact details and `AuthIdentityReference` are CONFIDENTIAL personal data. No credential or token is stored.
  - On account deletion, personal data is erased and the internal User id survives only as an anonymous identifier, so audit rows stay intact and anonymous (FD-14 statements 2 and 3). This requirement provides the repository erase operation. Only the account-deletion path of FIX-ID-004 calls it, and that path deletes nothing until OD-0011-2 is decided. `CloseAccount` never calls it: closure does not trigger deletion (ADR-0011, "Account closure").
  - Consent and terms records are kept as history. How long they are kept is not decided (see Open Decisions).

## R2 Objects

- **Prefix / Classification / Upload/read authorization / Retention:** none. This domain stores no object in Wave 1.

## Redis Usage

- **Queue/cache/lock only:** none. No identity data, role or access decision is cached.
- **TTL:** not applicable.
- **Authoritative? MUST be no.** Nothing is stored in Redis.

## Idempotency

No externally retryable operation is added. The unique constraints (one mapping per `(provider, subject)`, one active household membership per user and household) are the database guarantees that FIX-ID-002's idempotent commands rely on.

## Concurrency

- The User account and Household aggregates carry a `version` column and are saved through `versionedUpdate` (FIX-API-004 convention).
- A lost update is shown impossible by an integration test: two saves at the same version, and exactly one succeeds.
- No isolation level other than PostgreSQL's default is introduced (finding T3).

## Audit Requirements

- No audited business action is added.
- After this requirement the audit `actor` must be an ADR-0012 actor: `recordAuditEvent` refuses another `actor_type` and a `system` id not in the registry.
- An integration test records an audit event with a mapped internal User id and proves the provider subject appears nowhere in the row.

## Observability

- **Logs:** repositories log nothing on success. The `database.transaction` summary line of FIX-DATA-003 is the record. No SQL, parameter, row, e-mail address, phone number or provider subject is logged.
- **Metrics:** none new.
- **Trace/correlation:** unchanged; repositories run inside the caller's unit of work.
- **Business health:** not applicable yet.

## Security / Privacy

- Personal data is minimised: the profile holds only fields a Wave 1 flow uses, and the plan lists each with its purpose.
- The provider subject is integration metadata (`platform/auth/README.md`, "The principal"). It is stored only in `AuthIdentityReference`, and business rules never branch on the provider label.
- Roles or groups in provider claims grant nothing (ADR-0012 R1). No claim is stored.
- The `identity` schema is written only by this domain (`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`).

## Offline Behavior

None. Identity state is server-side only.

## Realtime Behavior

None.

## Ops Fallback

No automation is added, so no Ops case path is needed. Operations never edit `identity` tables directly (specification section 20).

## Feature Flags

None. No database-backed feature-flag store exists in Wave 1 (founder decision 2026-11-02).

## Acceptance Criteria

- [ ] AC-01: The domain migration layout is decided, documented in `platform/database/README.md` and `domains/README.md`, and `pnpm db:validate` applies `platform` and `identity` migrations in one deterministic order under one ledger.
- [ ] AC-02: The `identity` schema holds the Wave 1 tables listed under Owned / Referenced Entities, with the columns ADR-0012 assigns here (role kind and scope type, assignment scope id, permission resource type and recovery mark, grant grantee type). Each status column refuses a value outside specification section 5 (integration test per column).
- [ ] AC-03: One `(provider, subject)` pair cannot map to two Users. One User can hold two mappings. A lookup of an unmapped pair returns "not mapped" and creates nothing.
- [ ] AC-04: `UPDATE` and `DELETE` on consent and terms records are refused by the database. Effective consent per type is derived from the latest record.
- [ ] AC-05: The consent types are exactly the five of FD-14 statement 1 as amended on 2026-11-02 (the four original consents and the waitlist consent of OD-0011-3), and each type is stored and read on its own.
- [ ] AC-06: The role catalog contains exactly `homeowner` (`customer`, `platform`) and `platform_admin` (`staff`, `platform`), with no permission links. The household roles are exactly `owner` and `member`, and neither is a `Role` row (ADR-0012 R13, R20).
- [ ] AC-07: `outbox.append` and `recordAuditEvent` refuse an `actor_type` outside `user | system | anonymous`, a `system` id not in the registry or equal to the `anonymous` entry, `anonymous` with any other id, and `user` with a registry id (unit tests). Every changed example and fixture validates.
- [ ] AC-08: Two concurrent saves of one Household at the same version: exactly one commits, and the other surfaces the domain's version-conflict code (integration test).
- [ ] AC-09: Repository integration suites run against real PostgreSQL in the existing CI step `pnpm test:integration`, using `@fixora/platform-database/testing`. No in-memory `Transaction` double is introduced (T9 decided and documented).
- [ ] AC-10: No file in `domains/customer-identity/src` names another schema in SQL, imports another domain, or imports a vendor SDK (`pnpm test:architecture`).
- [ ] AC-11: The User account repository's erase operation removes the profile, contact details and every `AuthIdentityReference` of a User, keeps the anonymous User row, issues no statement on `platform.audit_events`, and leaves the audit rows that name that User id unchanged (integration test).
- [ ] AC-12: The system-actor registry exists at the path this requirement fixes, holds exactly one `anonymous` entry, and its contract test refuses duplicate keys or UUIDs, an unknown `kind`, a missing owner and a removed entry.

## Unit Tests

- Aggregate construction and validation: closed consent-type set, role key format, scope types.
- The `actor_type` enum and the R2 to R5 actor checks in `platform/events`, `platform/audit` and `platform/outbox`.

## Integration Tests

- Each repository against PostgreSQL: save and load round-trips, unique-mapping refusal, append-only refusal, versioned save conflict.
- A migration applied on an empty database and then re-planned shows no drift.

## Contract Tests

- `pnpm test:contract` and `pnpm events:validate`: the envelope schema rejects an `actor_type` outside ADR-0012 R2, and every example in `contracts/events/` validates after the fixture changes.
- The system-actor registry contract test of ADR-0012 Verification: unique keys and UUIDs, a valid `kind`, exactly one `anonymous` entry, an owner, and no entry removed between versions.

## E2E Tests

None. No deployable behaviour changes. The Development deploy runs the new migrations through the FIX-DEP-007 gate, and the smoke check after merge is the evidence.

## Failure Tests

- A forced constraint violation inside a repository save rolls back the whole transaction, with no partial row.
- An audit write with `actor_type: 'homeowner'` is refused before any statement.
- A mapping insert racing an identical one: one succeeds, the other surfaces a domain-safe duplicate code, and no second User exists.

## Out of Scope

- Commands, queries, routes and the facade (FIX-ID-002).
- Transition rules and invariant guards beyond database constraints (FIX-ID-003).
- Event contracts, the outbox writes of commands, and consumers (FIX-ID-004).
- The `Authorizer` implementation, permission grants and the authorization matrix (FIX-ID-005; ADR-0012).
- `OrganizationMembership`, `EmergencyContact`, privacy export, provider reconciliation.
- Any identity provider adapter or configuration.
- Expiry of `platform` rows (FIX-DATA-007).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0012-1 | Household roles: decided by the founder on 2026-11-02 (`owner` and `member`, several owners, promotion when the last owner closes their account; ADR-0012 R20) | Founder | Nothing; seeded here |
| OD-0011-3 | Waitlist consent: decided by the founder on 2026-11-02 (a fifth FD-14 consent type; FD-14 amendment note) | Founder | Nothing; seeded here. Its wording is counsel's (FD-14 F-1) |
| OD-0011-2 | How long after a deletion request, or after closure, deletion happens, and whether `CloseAccount` counts as a deletion request | Founder | When the erase operation is called (FIX-ID-004); nothing here |
| OD-HO-001-04 | Final identity provider (Constitution section 33), chosen in the identity provider founder round before FIX-HO-001 | Founder | Nothing here; the mapping is provider-neutral |
| FD-14 F-1 | Counsel review of statements 1 to 7, including keeping consent history after account deletion | Founder with counsel | Nothing here; due before beta |
| FD-14 F-3 | Retention of audit records, and whether consent and terms history follows it | Founder with counsel and a CPA | Nothing here; no purge is built |
| OD-DATA-006-05 | How long deleted personal data may survive in backups, and what must happen after a restore | Founder with counsel | Nothing here; due before beta |
| OD-ID-001-01 | Terms of service and privacy notice text and version identifiers (legal; no source owns them) | Founder with counsel | Nothing here; the schema stores version identifiers only, never text |
| OD-0012-2, OD-0012-3 | Contractor roles and a `management` role | Founder | Nothing here; those catalog rows are not seeded |

## Definition of Done

- [ ] Architecture rules satisfied (`pnpm test:architecture`, no cross-domain SQL or import).
- [ ] Migrations tested (`pnpm db:validate`, integration suites, PostgreSQL 16 in CI with SQL valid on 18).
- [ ] Contracts updated (envelope `actor_type`, examples, fixtures, the system-actor registry; `pnpm test:contract`, `pnpm events:validate`).
- [ ] Tests pass (all root commands of operating model section 4 at the PR head).
- [ ] Observability added (nothing sensitive logged, proven by test).
- [ ] Failure/Ops behavior implemented (failure tests above).
- [ ] Docs updated (`domains/README.md`, `platform/database/README.md`, domain README and manifest, specification amendments raised for invitations and role assignments).
