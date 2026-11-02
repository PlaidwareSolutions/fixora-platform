# FIX-RISK-001 - Trust & Risk: schema, aggregate and repository foundation

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 03 of 21  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** none write. Customer & Identity supplies the internal user identifiers stored as actor references (ADR-0012). Home Intelligence (Market, Service Region) and Marketplace & Supply (Trade) identifiers appear only as scope references.  
**Client applications:** none  
**Dependencies:** FIX-PLAT-006, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001, ADR-0010 Policy engine semantics  
**Required reading:** Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`); ADR-0010 Policy engine semantics; `platform/policy/README.md` and the FIX-PLAT-006 implementation record (`docs/implementation/FIX-PLAT-006-plan.md`, decisions D-2 to D-6, findings P-1 to P-15); `platform/database/README.md`; the FIX-ID-001 implementation record (domain migration layout, repository test pattern); Data Architecture Specification sections 11, 25 and 27; founder decision FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), statements 2, 3 and 5 and follow-ups F-3 and F-6

## Business Objective

Give Trust & Risk its own `risk` schema, aggregates and repositories for versioned policy and for legal and claim holds, so that the `PolicySource` adapter of FIX-RISK-002 can give the Wave 0 policy engine real, scoped, effective-dated policy versions instead of a test source.

No policy value, threshold or version is created by this requirement. While no version exists, every policy evaluation fails closed with `POLICY_UNRESOLVED`, as it does today.

## User / Actor

No end-user surface. The callers are internal:

- the Trust & Risk application layer (FIX-RISK-002), which reads and writes through these repositories;
- the `PolicySource` adapter of FIX-RISK-002, which reads versions through these repositories.

Stored actor references are internal identifiers only: a `user` id from Customer & Identity or a `system` id from the system-actor registry (ADR-0012). A provider subject, e-mail or phone number is never stored (FD-14 statement 3).

## Preconditions

- Every dependency is DONE on `main` and ADR-0010 is Accepted. The Wave 1 entry gates of `docs/execution/wave-1/execution-sequence.md` hold.
- FIX-ID-001 has merged and fixed the domain migration layout (finding M2) and the real-database repository test pattern (finding T9). This requirement reuses both and defines neither.
- Rule numbers cited here (PE-n, OD-0010-n) are those of ADR-0010, accepted on 2026-11-02; the plan maps each acceptance criterion to it.

## Trigger

Begin when this requirement reaches its sequence position and its dependencies and the entry gates are green.

## Primary Flow

1. Read the required sources and this requirement; produce the plan with its decision list (operating model section 2).
2. Add the `risk` schema migration in the FIX-ID-001 layout, expand-only.
3. Define the aggregates and value objects in `src/domain/`: policy definition registration, policy version (scope, values, effective window, lifecycle state, version counter), policy decision record and retention hold.
4. Define the repository interfaces in the domain layer and their PostgreSQL implementations in `src/infrastructure/repositories/`, written through the `Transaction` of `@fixora/platform-database`.
5. Store each version's scope as its deepest node per dimension plus the full geography path to that node, fixed at creation (ADR-0010 PE-2). The scope value object rejects a missing ancestor, a malformed ISO 3166 code and any trade node with `POLICY_SCOPE_INVALID`.
6. Add the architecture check that no migration or seed file inserts into the `risk` policy tables (ADR-0010 PE-21).
7. Update the domain manifest and README, and the Trust & Risk specification section 3 for the retention hold entity, citing FD-14 F-6.
8. Run the checks and report.

## Alternative Flows

- **ADR-0010 amended.** ADR-0010 was accepted on 2026-11-02; if it is amended later, follow the amended text. Nothing in this file overrides it.
- **Exclusive-activation constraint.** ADR-0010 lets this requirement choose between a PostgreSQL exclusion constraint and a locked check for "at most one ACTIVE version per exact scope at any instant" (PE-7(a)). An exclusion constraint over a time range needs the `btree_gist` extension. The plan checks that the migration role can create it on CI PostgreSQL 16 and Railway PostgreSQL 18 (OD-DEP-001-07, FIX-DEP-001); if not, it uses a locked check.
- **Scope representation.** `PolicyScope` may be columns of the version row or its own table. The plan decides; ADR-0010 PE-2 (deepest node per dimension and the full geography path to it, fixed at creation) applies either way.

## Failure Flows

- A migration failure stops the pre-deploy migration gate (FIX-DEP-007); no partial schema is left.
- A malformed scope path is refused with `POLICY_SCOPE_INVALID` before any write (PE-2).
- A stored version holding a governed placeholder is returned unchanged by the repository. No default is substituted.
- An `UPDATE` of a non-draft version's content, or a `DELETE` of any version, value, decision or hold row, is refused by the database.

## Owned / Referenced Entities

Owned, schema `risk`:

- `PolicyDefinition`: one row per declared policy name and owning domain. The logic, parameters and reasons stay in code (ADR-0010 PE-17).
- `PolicyVersion` with its `PolicyScope` (deepest geography node, the stored geography path to it, trade node) and effective window.
- `PolicyCondition`: the version's parameter values, including governed placeholders `{ kind: 'unresolved', decision: 'FD-nn' }`. Never executable logic or a rule language (PE-17).
- `PolicyDecision`: the decision record of FIX-PLAT-006 D-5 plus a decision identifier, the `service_version`, request and correlation identifiers and a unique operation identifier (PE-22).
- `RetentionHold` (working name, fixed in the plan): a legal or claim hold on a subject reference. New under FD-14 F-6, which assigns hold mechanics to the Trust & Risk requirements; the specification's entity list is amended to record it.

Referenced, never owned: internal user and system actor identifiers; Market and Service Region identifiers (Home Intelligence); Trade identifiers (Marketplace & Supply, Wave 3); the subject of a hold, as `{ type, id }` of another domain's aggregate. All are plain references with no foreign key into another schema.

The other Trust & Risk entities (`RiskFinding`, `Incident`, `Complaint`, `Claim`, `EligibilityBlock`, `FraudSignal`, `ManualOverride`, `ComplianceDecision`) are out of scope.

## State Transitions

None are executed here. The state columns store only the values of ADR-0010 PE-12 for a version (`DRAFT`, `VALIDATED`, `APPROVED`, `ACTIVE`, `RETIRED`) and `ACTIVE`, `RELEASED` for a hold, enforced by check constraints. Transition rules are FIX-RISK-003's; the commands that drive them are FIX-RISK-002's.

## Business Rules / Invariants

1. Only Trust & Risk writes `risk`. No other package imports its repositories or infrastructure.
2. A version's policy, scope, stored path, values and identifier are fixed once it leaves `DRAFT`. Afterwards only `state` and a shortening of `effective_to` may change. The database enforces this (PE-13).
3. No row of versions, values, decisions or holds is ever deleted.
4. At most one `ACTIVE` version per policy and exact scope at any instant (PE-7(a)).
5. The version identifier is `v<n>`, a per-policy sequence across all scopes that is never reused (PE-14).
6. Decision records are append-only, and the operation identifier is unique.
7. No policy definition, version, value or decision is inserted by a migration or seed (PE-21).
8. A governed placeholder is stored as itself and never replaced by a default (Constitution section 13.6).
9. A subject is held while at least one `ACTIVE` hold names it. A hold has no expiry date and no default duration.
10. The schema stores what resolution needs and nothing more. Resolution itself is the FIX-RISK-002 adapter (PE-3 to PE-6).

## Policy Decisions

This requirement declares no business policy and seeds no version. It stores what the ADR-0010 resolution semantics need. Policy scope starts with one jurisdiction, Texas (`US-TX`), and the one placeholder market of FIX-HOME-006 (FD-01 consequences); the schema assumes neither, and no scope value is a code constant. Every threshold remains a version parameter supplied later through the FIX-RISK-002 commands, or a governed placeholder naming its open decision (for example FD-06, FD-07, FD-08, FD-12).

## Authorization

- **Actor:** none; no command, route or job is added.
- **Permission:** none declared here (FIX-RISK-002 declares, FIX-RISK-005 tests).
- **Resource relationship:** not applicable.
- **Negative cases:** the architecture suite refuses an import of `domains/trust-risk` internals from any other package and any literal SQL on `risk` outside the domain (`ARCH_DOMAIN_INTERNAL_IMPORT`, `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`).

## API Contracts

- **Method/path:** none. No HTTP route and no public facade operation are added; `contracts/public.ts` stays as it is until FIX-RISK-002.
- **Request / Response / Errors:** not applicable.
- **Idempotency:** not applicable.
- **Expected version/concurrency:** version and hold rows carry an integer `version` column for the `versionedUpdate` convention of FIX-API-004, used by FIX-RISK-002.

## Events Published

- **Event:** none. `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED` are registered by FIX-RISK-004.
- **Outbox required:** not applicable.

## Events Consumed

- **Event:** none.

## Background Jobs

- **Job:** none. `PolicyEffectiveDateActivation` is FIX-RISK-004's.

## Data Changes

- **Owner schema:** `risk`.
- **Tables:** policy definitions, policy versions (with scope and window), policy values (conditions), policy decisions and retention holds. Names and columns are fixed in the plan.
- **Migration:** forward-only and expand-only, in the FIX-ID-001 layout. It runs on CI PostgreSQL 16 and on Railway PostgreSQL 18 (OD-DEP-001-07); the plan names any feature that differs between them.
- **Indexes:** version lookup by policy, state and window; decisions by policy and version, by subject and by evaluation time; a unique index on the decision operation identifier; holds by subject where `ACTIVE`.
- **Backfill:** none.
- **Retention/classification:**
  - Versions, values and decisions are not purged. Their retention is open founder decision OD-0010-2; nothing is registered for expiry with FIX-DATA-007.
  - Hold records are kept; no retention period is invented.
  - A decision's scope and context hold references and facts, never secrets or unnecessary personal data, within the 16 KiB bound of `@fixora/platform-policy` (FD-14 statement 2).
  - A hold's reason is legally sensitive: least privilege, minimal text, no document content (Trust & Risk specification section 18).
  - Actor columns hold internal identifiers only (FD-14 statement 3).

## R2 Objects

- **Prefix / Classification / Upload/read authorization / Retention:** none. No object is stored.

## Redis Usage

- **Queue/cache/lock only:** none. Versions are not cached in Wave 1 (ADR-0010 PE-23).
- **TTL:** not applicable.
- **Authoritative?** No; Redis is not used.

## Idempotency

No command is added. The unique operation identifier on decision rows lets FIX-RISK-002 make `EvaluatePolicy` idempotent within one attempt, as ADR-0011 S3 and ADR-0010 PE-22 prescribe.

## Concurrency

- Exclusive activation per exact scope (rule 4) holds under concurrent writers: two concurrent inserts or state changes that would leave two `ACTIVE` versions at one scope and overlapping windows cannot both commit.
- Version and hold rows carry the aggregate version used by expected-version updates.

## Audit Requirements

No audit record is written here: there is no command. The schema stores the creating, approving and releasing actor references that FIX-RISK-002 audits.

## Observability

- **Logs:** repositories log nothing on success. The `database.transaction` summary line of FIX-DATA-003 is the record. The resolution error log is FIX-RISK-002's adapter.
- **Metrics:** none new; lookup metrics are FIX-RISK-002's.
- **Trace/correlation:** the current unit of work's identifiers.
- **Business health:** not applicable until commands exist.

## Security / Privacy

- Least privilege: repositories are internal to the domain.
- Data minimisation as in Data Changes. No secret, token or document content is stored.
- Policy is server-only; nothing here is importable by browser code.

## Offline Behavior

None. No offline authority is introduced.

## Realtime Behavior

None.

## Ops Fallback

An ambiguous scope is fixed by authoring a version at the combined scope through the lifecycle commands (FIX-RISK-002) and the authoring routes (FIX-RISK-005), never by a direct table edit (Trust & Risk specification section 20). Until Operations exists (Wave 8), the error log is the signal.

## Feature Flags

None. A flag never replaces a policy (Constitution section 13).

## Acceptance Criteria

- [x] AC-01: The `risk` migration applies on an empty database and on top of the Wave 0 migrations; `pnpm db:validate` passes; nothing is created outside `risk`.
- [x] AC-02: The tables for definitions, versions, values, decisions and holds exist with the plan's columns. State check constraints accept only the ADR-0010 lifecycle values for versions and `ACTIVE`, `RELEASED` for holds.
- [x] AC-03: Repository integration tests against real PostgreSQL, in the FIX-ID-001 pattern, round-trip every aggregate. A version holding `{ kind: 'unresolved', decision: 'FD-09' }` is read back unchanged.
- [x] AC-04: An `UPDATE` of a non-draft version's policy, scope, stored geography path, values or identifier fails in the database. A `DELETE` on versions, values, decisions or holds fails. A state change and a shortening of `effective_to` succeed.
- [x] AC-05: Two concurrent writers that would leave two `ACTIVE` versions of one policy at one exact scope with overlapping windows: exactly one commits.
- [x] AC-06: Each version stores the full geography path to its deepest node, fixed at creation (ADR-0010 PE-2), and reads it back unchanged.
- [x] AC-07: The scope value object rejects with `POLICY_SCOPE_INVALID` a path with a missing ancestor, a malformed ISO 3166 code and any trade node (PE-2), with a table test over each case.
- [x] AC-08: Version identifiers are `v<n>`, unique per policy across all scopes, and not reused after retirement (PE-14; integration test).
- [x] AC-09: A second decision row with an existing operation identifier is refused, and an `UPDATE` of a decision row is refused.
- [x] AC-10: A subject with one `ACTIVE` hold reads as held; a subject with only `RELEASED` holds reads as not held.
- [x] AC-11: The architecture suite passes. A fixture migration that inserts into a `risk` policy table fails the new PE-21 check. No cross-schema foreign key exists.
- [ ] AC-12: The manifest, the domain README, `platform/database/README.md` and Trust & Risk specification section 3 are updated; no committed secret. *Partly met, so left unticked: the domain README and `platform/database/README.md` are updated and the secret scan is clean, but the specification section 3 and the manifest's entity line wait on OD-RISK-001-01, the owner's amendment pull request for `RetentionHold`, which is not yet open (implementation record section 2.6).*
- [x] AC-13: The completion report records files, tests, migrations, open decisions and the review tier.

## Unit Tests

- The scope value object as a table test (AC-07).
- Aggregate construction and validation: version identifier format, placeholder values, hold subject references.

## Integration Tests

- Repository round trips, immutability triggers, delete refusal, the exclusive-activation constraint under concurrency, version-identifier uniqueness and decision uniqueness, all against real PostgreSQL.

## Contract Tests

None. The `PolicySource` contract suite is FIX-RISK-002's.

## E2E Tests

None. No deployable path changes beyond the migration, which the migration gate and the Development and Staging smoke check cover.

## Failure Tests

- Malformed scope path (AC-07).
- Forbidden update and delete (AC-04).
- Concurrent conflicting activation (AC-05).

## Out of Scope

- Commands, queries, the public facade, permission declarations, the `PolicySource` adapter and its contract suite (FIX-RISK-002).
- The authoring HTTP routes (FIX-RISK-005).
- Transition rules, separation of duties and the authoring-time conflict check across scopes (FIX-RISK-003).
- Events and the effective-date job (FIX-RISK-004).
- The authorization matrix and audit coverage tests (FIX-RISK-005).
- The other Trust & Risk entities listed under Owned / Referenced Entities.
- Any policy value, seeded version or business policy.
- When a legal or claim hold applies, and who may place one.
- Geography entities (Home Intelligence, FIX-HOME-001 and FIX-HOME-006).
- Policy administration screens (FIX-MGMT-004 and FIX-MGMT-005, Wave 8).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| ADR-0010 | Policy engine semantics. Accepted by the founder on 2026-11-02 | Founder (acceptance) | Nothing |
| OD-0010-2 | Retention of policy decision records and versions; a legal minimum that FD-14 F-3 does not cover | Founder with counsel | Nothing now: nothing is purged |
| FD-14 F-6 (criteria) | When a legal or claim hold applies. F-6 assigns the mechanics to Trust & Risk; the criteria are legal (FD-14 counsel status) and are not invented | Founder with counsel | Nothing in Wave 1: holds are placed by an authorized person with a reason (FIX-RISK-002, FIX-RISK-005) |
| FIX-PLAT-006 P-10 | Catalog owner of FIX-MGMT-004 and FIX-MGMT-005 (`platform` versus Trust & Risk) | Founder (catalog) | Nothing in Wave 1 |
| Plan decision | Exclusion constraint with `btree_gist` or a locked check (PE-7(a)); OD-DEP-001-07 | Engineering lead | Nothing; either satisfies AC-05 |
| Plan decision | Name of the hold entity and table; scope as columns or a table | Engineering lead | Nothing |

## Definition of Done

- [x] Architecture rules satisfied (`pnpm test:architecture` 15 / 15, including the new `ARCH_POLICY_BACKDOOR_WRITE`; no cross-schema foreign key).
- [x] Migrations tested (`pnpm db:validate`, 10 migrations; integration suites on PostgreSQL 16 and 18.6; `0010` applied on top of `main`'s `0001..0009`).
- [x] Contracts updated (none required: no route, event, command or permission; `contracts:validate`, `test:contract` and `events:validate` pass unchanged).
- [x] Tests pass (every root command of operating model section 4, the integration suites and the recovery rehearsal at the PR head; counts in the implementation record section 2.4).
- [x] Observability added (repositories log nothing of their own; no subject, hold reason or SQL in a log line, proven by test).
- [x] Failure/Ops behavior implemented (malformed scope, forbidden update and delete, concurrent conflicting activation: failure tests above).
- [ ] Docs updated. *Left unticked: `domains/trust-risk/README.md`, `platform/database/README.md`, `tests/architecture/README.md` and the implementation record are updated, but the Trust & Risk specification section 3 and the manifest entry for `RetentionHold` wait on OD-RISK-001-01 (see AC-12).*
- [ ] Progress report updated per Operating Manual section 24 (DONE only after merge, by the reconciliation). *Left unticked: this branch sets only its own rows to IMPLEMENTED / AWAITING MERGE; the DONE update is the post-merge reconciliation's.*
