# FIX-ID-005 - Customer & Identity: authorization, policy, audit and failure tests

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 15 of 21  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** Trust & Risk (no runtime call: Customer & Identity declares no policy in Wave 1; the FIX-RISK-005 approval route reads this requirement's sole-approver facade query); Home Intelligence (its routes are authorised by this `Authorizer` for `household` and `property` resources)  
**Client applications:** none directly; the Homeowner, Operations and Management clients rely on it for every protected call (FIX-HO-001 onward)  
**Dependencies:** FIX-ID-002, FIX-ID-004, FIX-RISK-002 (declared, not called: Customer & Identity declares no policy and makes no runtime call to Trust & Risk in Wave 1), ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary  
**Required reading:** Customer & Identity Domain Specification sections 6, 14, 15, 17, 18 and 22 (`docs/04-domains/01-customer-identity.md`), Architecture Constitution sections 16, 20, 21, 23 and 29, `platform/auth/README.md` ("Authorisation"), `platform/audit/README.md`, ADR-0012 (R1 to R20, Verification), ADR-0011 (S5, S6, R2, Verification), ADR-0010 (PE-8 to PE-11, PE-19, PE-22, PE-25, and OD-0010-1, decided by the founder on 2026-11-02), Day-4 Target Architecture section 34 (`docs/02-architecture/day4-target-architecture.md`), the FIX-ID-001 to FIX-ID-004 implementation records

## Business Objective

Complete Customer & Identity's server-side authorisation before any client depends on it.

- Implement the platform `Authorizer` port (FIX-PLAT-005) from current, authoritative `identity` data.
- Compose it in `apps/api` in place of `DENY_ALL_AUTHORIZER`.
- Define the authorization matrix for every Customer & Identity permission.
- Decide and test when a resource is hidden as 404 rather than refused as 403 (finding Z-5).
- Prove audit coverage and the failure paths with tests.

This is the domain's "authorization, policy, audit and failure tests" row of the catalog. It runs before the homeowner screens, so that they run against complete server-side authorisation (execution sequence, "Notes on the order").

## User / Actor

- Every authenticated `user` actor, through the permissions its roles, household roles and access grants give it (ADR-0012 R8 to R20).
- Anonymous principals are refused before the `Authorizer` is consulted (`authorize` returns `AUTH_REQUIRED`).
- System actors do not pass through the `Authorizer` (ADR-0012, "System-actor registry"). Their allowed operations are tested here as a negative matrix.

## Preconditions

- FIX-ID-002 is DONE: commands, queries, declared permissions and routes exist. FIX-ID-004 (sequence 13) is DONE, so every mutation also writes its event.
- FIX-RISK-002 is DONE (Trust & Risk's facade, whose hold query FIX-ID-004 already uses). No Customer & Identity policy is declared in Wave 1: the founder decided on 2026-11-02 that registration is not risk-screened (ADR-0011 OD-0011-1).
- ADR-0010, ADR-0011 and ADR-0012 are Accepted on `main`.

## Trigger

The requirement reaches sequence position 15 and its dependencies are DONE on `main`.

## Primary Flow

1. Implement `Authorizer.decide({ principal, permission, resource })` in Customer & Identity.
   - Resolve the principal to the internal User through `AuthIdentityReference`. An unmapped principal is allowed only the registration and own-context permissions. A `SUSPENDED` or `CLOSED` account is denied every protected mutation whatever its roles, grants or household roles, except a permission carrying the R18 mark, which FIX-ID-002 sets on closure and consent withdrawal. The mark lifts the denial for a `SUSPENDED` account only; a `CLOSED` account is terminal (FIX-ID-003 invariant 5; ADR-0012 R18; AC-08). Once the FIX-ID-004 deletion path erases its identity link, its principal is unmapped.
   - Load the User's current active role assignments with their scope, household memberships with household roles, and property access grants.
   - Map them to permissions through `RolePermission` and the household-role grants.
   - Check that the resource lies inside the granting scope or relationship.
   - Answer exactly `allow` or `deny`. Throw on operational failure. No cache (`platform/auth/README.md`; ADR-0011 R2).
2. Support the resource types Wave 1 needs: `user` (self), `household`, `property` (through `PropertyAccessGrant` and household membership), and the `platform` scope of role assignments. A `market` or `organization` assignment grants nothing in Wave 1 (ADR-0012 R9).
3. Define the authorization matrix: for each Customer & Identity permission, the roles, household roles and relationships that grant it. Seed the `RolePermission` and household-role grants for these permissions by migration. Only rows the matrix approves are seeded (ADR-0012 R11, R12, R17). The household cells follow the founder's decision of 2026-11-02 (OD-ID-005-01; ADR-0012 R20): only `owner` holds inviting a member, revoking a property's access and closing the household's grants; `member` holds viewing the household and viewing and editing property details (the Home Intelligence keys of FIX-HOME-002); `ReinstateUser`, `SuspendUser`, `AssignRole` and `RevokeRole` are held by `platform_admin` only.
4. Permissions declared by other domains reach roles and household roles by the mechanism ADR-0012 R11 decides: the declaring requirement lists each key, its resource type and its intended holders, and the rows land through a Customer & Identity migration or command in that requirement's pull request or a FIX-ID follow-up, reviewed as a Customer & Identity change. Customer & Identity imports no other domain package (ADR-0011 S2), and no other domain writes `identity` tables. FIX-HOME-002, FIX-HOME-006 and FIX-RISK-005 land their own rows this way. The step 8 test proves that every route's permission has its row. **Input I-1 from FIX-HOME-002:** FIX-HOME-002 landed its eight permission rows and their `platform_admin` links (migration `0016_identity-home-permissions.sql`), but no table stores household-role grants, so FIX-ID-005 lands, as the FIX-ID follow-up R11 allows, the FIX-HOME-002 `owner` and `member` household-role grants of the table in `docs/requirements/wave-1/FIX-HOME-002.md` (Authorization) and the `homeowner -> property.list` link, together with its own household-role grants and self-service links.
5. Decide and implement the 404 rule: a `household` or `property` the actor has no relationship to answers 404, indistinguishable from a missing one. A resource the actor can see but may not change answers 403. Every Customer & Identity route applies it.
6. Compose the `Authorizer` in the `apps/api` bootstrap. The authentication provider stays unselected until the identity provider round (FIX-HO-001), so a deployed credential still answers 503.
7. Add the ADR-0012 architecture rule as its Verification defines it: in `apps/*/src` and `domains/*/src` outside `domains/customer-identity`, no comparison (`===`, `!==`, `includes`, `case`) of a member named `role`, `roles`, `householdRole` or `household_role` with a string literal (R10).
8. Add the API composition integration test of ADR-0012 Verification: every permission a route authorizes has an `identity.Permission` row with the same key and resource type, and every `RolePermission` row names a declared key.
9. Declare no Customer & Identity policy and no `EvaluatePolicy` port, and record that in the requirement report (ADR-0010 consequences). The founder decided on 2026-11-02 that sign-up is not risk-screened in Wave 1 and revisits it before beta (ADR-0011 OD-0011-1).
   - Export on the facade the query the FIX-RISK-005 approval route needs for ADR-0010 PE-19: whether a given user is the only `ACTIVE` user who holds a given platform-scope permission. It answers from the same data as the `Authorizer`, takes and returns no role key (ADR-0012 R10) and no `Transaction` (ADR-0011 T2).
10. Write the audit-coverage, authorisation-matrix and failure test suites below.

## Alternative Flows

- **A matrix cell is a business choice that neither the sources nor the founder's decisions of 2026-11-02 settle.** The cell is raised as an owner decision with its register ID. Until decided, it denies. The household cells that OD-ID-005-01 settles are not among them.

## Failure Flows

- The `Authorizer` cannot read its data: it throws, and `authorize` answers `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable). Nothing is written (ADR-0011 S6).
- A principal whose account is `SUSPENDED` or `CLOSED` gets `deny` for every protected permission except those invariant 5 allows (FIX-ID-003).
- Roles or groups carried in provider claims grant nothing (ADR-0012 R1).

## Owned / Referenced Entities

- Owned: `Role`, `Permission`, `RolePermission`, role assignments, `HouseholdRole` grants, `PropertyAccessGrant` (read here, written by FIX-ID-002 and FIX-ID-004), and the Customer & Identity `Authorizer` implementation.
- Referenced: permissions declared by other domains, as data. No Trust & Risk call: no Customer & Identity policy is declared in Wave 1.

## State Transitions

None new.

## Business Rules / Invariants

- Deny by default: only an explicit grant from current data allows.
- Permissions, never role names, are checked by handlers (ADR-0012 R16, R19). Roles map to permissions only inside this `Authorizer`.
- A grant never reaches outside its scope:
  - household H1 versus household H2, and H2's properties (ADR-0012 R13, R14);
  - a `market` or `organization` assignment grants nothing in Wave 1 (R9).
- A resource-bound permission is allowed only through a household role, a property grant, or a `staff` role whose scope contains the resource; `homeowner` holds only permissions with no resource type (R17).
- Property access and payment authority are separate. No household role implies payer permissions (R15).
- A revocation applies on the next request, because nothing is cached (Constitution section 16; ADR-0011 R2).
- Possession of a property id or household id grants nothing (specification invariant 2).
- Audit names the actor by internal id only (FD-14 statement 3; ADR-0012 R3).

## Policy Decisions

- Customer & Identity declares no policy in Wave 1. Registration is not risk-screened (ADR-0011 OD-0011-1, decided by the founder on 2026-11-02, to be revisited before beta). The requirement report states it.
- A Customer & Identity policy added after the revisit follows ADR-0010 (PE-8 to PE-11, PE-22, PE-25) in the requirement that adds it.

## Authorization

- **Actor:** every authenticated `user`.
- **Permission:** every Customer & Identity permission declared by FIX-ID-002, plus the permissions of other domains granted through the mechanism of Primary Flow step 4.
- **Resource relationship:** self (`user` resource equals the actor), household membership with household role, property access grant or membership of the household that holds it, and role scope (`platform` only in Wave 1).
- **Negative cases:** see Acceptance Criteria AC-02 to AC-09, which follow the ADR-0012 and ADR-0011 Verification lists.

## API Contracts

- **Method/path:** no new route. Every Customer & Identity route changes from deny-all to the real `Authorizer` in the deployed composition.
- **Request:** unchanged.
- **Response:** a hidden resource answers 404 with exactly the code and body of a missing one. The plan picks the domain's not-found code and uses it on every route.
- **Errors:** the OpenAPI contract lists 401, 403 and 404 on every protected operation, and 503 for authoriser outage.
- **Idempotency:** unchanged. Authorisation runs before the idempotent transaction opens, so a denied request stores no idempotency record.
- **Expected version/concurrency:** unchanged.

## Events Published

- **Event:** none new. Authorisation decisions are not events.
- **Version / Payload / Outbox required:** not applicable.

## Events Consumed

- **Event:** none.
- **Consumer behavior / Dedupe:** not applicable.

## Background Jobs

- **Job:** none.
- **Queue / Retry / Timeout / Dead-letter/Ops:** not applicable.

## Data Changes

- **Owner schema:** `identity`.
- **Tables:** none new.
- **Migration:** expand-only seeds of `Permission`, `RolePermission` and household-role grants for the approved matrix rows.
- **Indexes:** the lookups the `Authorizer` runs per request (assignments by user, memberships by user, grants by property). The plan shows their query plans.
- **Backfill:** none.
- **Retention/classification:** unchanged.

## R2 Objects

- **Prefix / Classification / Upload/read authorization / Retention:** none.

## Redis Usage

- **Queue/cache/lock only:** none. Authorisation answers are never cached (ADR-0011 R2).
- **TTL:** not applicable.
- **Authoritative? MUST be no.** Nothing is stored in Redis.

## Idempotency

Not applicable to authorisation. A replayed request is authorised again (FIX-PLAT-005), so a revoked actor cannot replay a stored result.

## Concurrency

- A revocation committed before a request is seen by that request.
- A request already authorised when a revocation commits completes. The plan records this window and does not try to close it with locks.

## Audit Requirements

- An audit-coverage test enumerates every mutating Customer & Identity operation. It asserts that each writes exactly one audit row with an ADR-0012 actor, the internal id (never a provider subject), the action, the resource, before and after summaries without personal data, and the request and correlation ids. A reason is present where FIX-ID-002 requires one.
- Denied attempts are not audit rows: they are logged with their `error_code` and counted. Policy-driven blocks are audited (specification section 15); Customer & Identity declares no policy in Wave 1, so none occurs here.
- Who may read audit records stays open (finding S-8) and is not built here.

## Observability

- **Logs:** the request log line carries `error_code` for 401, 403, 404 and 503. The `Authorizer` logs nothing per decision, and never the principal's subject.
- **Metrics:** authorisation outcomes (allow, deny, unavailable) by permission key, through the FIX-OBS-002 telemetry port. `Authorizer` latency.
- **Trace/correlation:** unchanged.
- **Business health:** the deny rate by permission, to surface a matrix mistake.

## Security / Privacy

- This requirement is a security control: review tier HIGH.
- Least privilege: the seeded matrix grants only what a Wave 1 flow needs.
- No role, permission or scope is ever read from the client or from provider claims.
- The 404 rule prevents probing for the existence of households and properties.
- Step-up authentication, recent authentication, MFA and separation of duties are not decided (finding Z-7, owned by the identity provider founder round, OD-HO-001-04). Privileged permissions (`AssignRole`, `SuspendUser`, `ReinstateUser`) are seeded only to `platform_admin`, and the gap is reported.

## Offline Behavior

None. Clients never decide access offline.

## Realtime Behavior

None. The FIX-API-006 stream routes, when mounted by a later requirement, authorise through this same `Authorizer`.

## Ops Fallback

An authorisation outage is a 503 visible in the request log and metrics. No bypass exists: no allow-all switch, no direct table edit. A wrong matrix cell is corrected by a migration through a PR.

## Feature Flags

None. Authorisation is never switched by a flag.

## Acceptance Criteria

- [x] AC-01: The deployed `apps/api` composition uses the Customer & Identity `Authorizer`. `DENY_ALL_AUTHORIZER` remains the default only where no implementation is composed (bootstrap test).
- [x] AC-02: For every Customer & Identity route: anonymous gets 401; authenticated without the permission gets 403 and writes no `identity`, audit, outbox or idempotency row; a household or property outside the actor's relationships gets 404 (route-table-driven test).
- [x] AC-03: A `market` or `organization` assignment grants nothing in Wave 1, and `platform_admin` is allowed through ADR-0012 R17 (b) (ADR-0012 R9 and Verification).
- [x] AC-04: A member of household H1 is refused on household H2 and on H2's properties, with 404. No household role holds a payer permission (ADR-0012 R15).
- [x] AC-05: After `RevokeRole` or `RevokePropertyAccess` commits, the next request is denied (ADR-0011 R2).
- [x] AC-19: After `CloseAccount` commits, the closing user's next request on their former household and on its properties is denied, and a household left with no member gives no access to anyone through its grants (ADR-0012 R20 and Verification; ADR-0011 R2; integration test with the real `Authorizer`).
- [x] AC-06: Roles or groups placed in provider claims grant nothing (fake provider with claims; ADR-0012 R1).
- [x] AC-07: A system-actor operation refuses an unlisted system actor (ADR-0012 Verification).
- [x] AC-08: A `SUSPENDED` actor is denied every protected permission except closure and consent withdrawal. A `CLOSED` or unmapped principal is denied everything except registration and its own context.
- [x] AC-09: `Authorizer` data unavailable gives 503 `AUTH_AUTHORIZER_UNAVAILABLE` with nothing written (ADR-0011 S6).
- [x] AC-10: The audit-coverage test passes for every mutating operation. No audit row anywhere in the suite contains a provider subject or e-mail address.
- [x] AC-11: The architecture rule refuses, outside `domains/customer-identity`, a comparison of a `role`, `roles`, `householdRole` or `household_role` member with a string literal (fixture-proven, ADR-0012 Verification).
- [x] AC-12: The seeded matrix contains only approved rows. Every cell that is a business choice is either recorded as decided, with its source, or denies and is listed as an open owner decision.
- [x] AC-13: The requirement report states that no Customer & Identity policy is declared (ADR-0010 consequences; OD-0011-1, decided 2026-11-02), and the Customer & Identity manifest declares no `EvaluatePolicy` port (its one port is FIX-ID-004's `RetentionHolds` query).
- [x] AC-14: Every permission a route authorizes has an `identity.Permission` row with the same key and resource type, and every `RolePermission` row names a declared key (API composition integration test, ADR-0012 Verification).
- [x] AC-15: Household-grant access follows the member's household role; a user grant allows only its own set; a resource-bound permission requested without a resource is denied (ADR-0012 Verification).
- [x] AC-16: The owner and member cells follow OD-ID-005-01 (ADR-0012 R20): an `owner` is allowed to invite, to revoke a property's access and to close the household's grants, and a `member` is refused each with 403; a `member` is allowed to view the household and to view and edit the details of a property the household holds (route-table-driven test with one owner and one member). Note: the clause "close the household's grants" has no Wave 1 command or permission (implementation plan reading R-G, decision D5), so it is not tested and is proven when a requirement adds that command; no requirement names it yet. The invite cell is proven to the point of authorisation: the owner passes it and meets the invitation's own 422 while invitations are off (OD-ID-002-01, OD-ID-003-01).
- [x] AC-17: `ReinstateUser` is allowed to `platform_admin` only; a `homeowner`, an `owner` or a `member` gets 403 and nothing is written.
- [x] AC-18: The sole-holder facade query answers true for the only `ACTIVE` holder of a platform-scope permission, false when a second `ACTIVE` holder exists or the user does not hold it, and ignores `SUSPENDED` and `CLOSED` holders (integration test).

## Unit Tests

- `Authorizer.decide` over a table of principals, permissions, resources and data fixtures.
- The 404 versus 403 classification.
- The architecture rule fixtures.

## Integration Tests

- The `Authorizer` against PostgreSQL with seeded roles, memberships and grants.
- The route-table authorisation suite through the real pipeline (fake provider, real `Authorizer`).
- Revocation visibility on the next request, including the end of a membership at account closure and a household left with no member (AC-19).

## Contract Tests

- OpenAPI lists 401, 403, 404 and 503 for every protected Customer & Identity operation (`pnpm test:contract`).
- The `Authorizer` passes the shared port contract suite that the fake authoriser also passes, so the two cannot drift (ADR-0011 Verification, "Port contract tests").

## E2E Tests

None here. FIX-VS-001 exercises authorisation end to end. After merge, the `apps/api` composition change triggers the smoke check on Development and Staging.

## Failure Tests

- Database outage during `decide`: 503 and no write.
- A malformed `Authorizer` answer: `AUTH_AUTHORIZER_UNAVAILABLE` (the FIX-PLAT-005 guard).
- A command forced to fail after authorisation: no partial rows (re-run of the FIX-ID-002 atomicity cases with the real `Authorizer`).

## Out of Scope

- Selecting the identity provider, and browser sessions, cookies and CSRF (FIX-HO-001; finding A-13).
- Step-up, MFA and separation of duties (finding Z-7).
- Reading audit records and `GET /api/v1/manage/audit` (finding S-8).
- Authorisation of other domains' resources beyond `household` and `property`.
- Organization-scoped authority (Wave 3).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0012-1 | Household roles, several owners, tenant and guest. Decided by the founder on 2026-11-02 (ADR-0012 R20) | Founder | Nothing; the household rows of the matrix follow it |
| ADR-0011 OD-0011-1 | Gating or post-hoc risk screening of registration. Decided by the founder on 2026-11-02: no screening in Wave 1, revisited before beta | Founder | Nothing; no policy is declared |
| OD-ID-005-01 | Matrix cells that are business choices: whether a household member may invite, revoke access or close the household's grants. Decided by the founder on 2026-11-02: only owners invite, revoke a property's access or close the household's grants; members view and edit property details | Founder | Nothing; AC-16 tests it |
| Finding Z-7 | Step-up, recent authentication, MFA and separation of duties for privileged identity actions | Founder, in the identity provider founder round (OD-HO-001-04) | Nothing; privileged permissions go to `platform_admin` only meanwhile |
| Finding A-13 | Session and cookie mechanism | FIX-HO-001 with the identity provider round (OD-HO-001-04) | Nothing here |
| Finding S-8 | Who may read audit records | No owner named | Nothing here |
| FD-14 F-3 | Audit record retention | Founder with counsel and a CPA | Nothing; no purge |

## Definition of Done

- [x] Architecture rules satisfied (deny by default, no cache, ADR-0012 literal rule, `pnpm test:architecture`).
- [x] Migrations tested (matrix seeds; `pnpm db:validate`).
- [x] Contracts updated (OpenAPI responses; the `Authorizer` port contract suite).
- [x] Tests pass (all root commands of operating model section 4 at the PR head).
- [x] Observability added (authorisation outcome metrics and latency; `error_code` on every refusal).
- [x] Failure/Ops behavior implemented (fail-closed outage paths, no bypass).
- [x] Docs updated (`platform/auth/README.md` "Boundaries", `apps/api/README.md` composition, domain README with the matrix, progress report findings Z-5, Z-6, Z-8 and Z-11 updated by the reconciliation).
