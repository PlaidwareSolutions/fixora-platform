# FIX-ID-005 - Customer & Identity: authorization, policy, audit and failure tests

**Status:** READY  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 15 of 21  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** Trust & Risk (policy evaluation, only if a Customer & Identity policy is declared); Home Intelligence (its routes are authorised by this `Authorizer` for `household` and `property` resources)  
**Client applications:** none directly; the Homeowner, Operations and Management clients rely on it for every protected call (FIX-HO-001 onward)  
**Dependencies:** FIX-ID-002, FIX-ID-004, FIX-RISK-002, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary  
**Required reading:** Customer & Identity Domain Specification sections 6, 14, 15, 17, 18 and 22 (`docs/04-domains/01-customer-identity.md`), Architecture Constitution sections 16, 20, 21, 23 and 29, `platform/auth/README.md` ("Authorisation"), `platform/audit/README.md`, ADR-0012 (R1 to R19, Verification), ADR-0011 (S5, S6, R2, Verification), ADR-0010 (PE-8 to PE-11, PE-22, PE-25), Day-4 Target Architecture section 34 (`docs/02-architecture/day4-target-architecture.md`), the FIX-ID-001 to FIX-ID-004 implementation records

## Business Objective

Complete Customer & Identity's server-side authorisation before any client depends on it.

- Implement the platform `Authorizer` port (FIX-PLAT-005) from current, authoritative `identity` data.
- Compose it in `apps/api` in place of `DENY_ALL_AUTHORIZER`.
- Define the authorization matrix for every Customer & Identity permission.
- Decide and test when a resource is hidden as 404 rather than refused as 403 (finding Z-5).
- Prove audit coverage and the failure paths with tests.

This is the domain's "authorization, policy, audit and failure tests" row of the catalog. It runs before the homeowner screens, so that they run against complete server-side authorisation (execution sequence, "Notes on the order").

## User / Actor

- Every authenticated `user` actor, through the permissions its roles, household roles and access grants give it (ADR-0012 R8 to R19).
- Anonymous principals are refused before the `Authorizer` is consulted (`authorize` returns `AUTH_REQUIRED`).
- System actors do not pass through the `Authorizer` (ADR-0012, "System-actor registry"). Their allowed operations are tested here as a negative matrix.

## Preconditions

- FIX-ID-002 is DONE: commands, queries, declared permissions and routes exist. FIX-ID-004 (sequence 13) is DONE, so every mutation also writes its event.
- FIX-RISK-002 is DONE: Trust & Risk exposes `EvaluatePolicy` (ADR-0010 PE-22, ADR-0011 S3).
- ADR-0010, ADR-0011 and ADR-0012 are Accepted on `main`.

## Trigger

The requirement reaches sequence position 15 and its dependencies are DONE on `main`.

## Primary Flow

1. Implement `Authorizer.decide({ principal, permission, resource })` in Customer & Identity.
   - Resolve the principal to the internal User through `AuthIdentityReference`. An unmapped principal is allowed only the registration and own-context permissions. A `SUSPENDED` or `CLOSED` account is denied every protected mutation whatever its roles, grants or household roles (ADR-0012 R18). Once the FIX-ID-004 deletion path erases its identity link, its principal is unmapped.
   - Load the User's current active role assignments with their scope, household memberships with household roles, and property access grants.
   - Map them to permissions through `RolePermission` and the household-role grants.
   - Check that the resource lies inside the granting scope or relationship.
   - Answer exactly `allow` or `deny`. Throw on operational failure. No cache (`platform/auth/README.md`; ADR-0011 R2).
2. Support the resource types Wave 1 needs: `user` (self), `household`, `property` (through `PropertyAccessGrant` and household membership), and the `platform` scope of role assignments. A `market` or `organization` assignment grants nothing in Wave 1 (ADR-0012 R9).
3. Define the authorization matrix: for each Customer & Identity permission, the roles, household roles and relationships that grant it. Seed the `RolePermission` and household-role grants for these permissions by migration. Only rows the matrix approves are seeded (ADR-0012 R11, R12, R17).
4. Provide the mechanism through which permissions declared by other domains are granted to roles and household roles. It must work without Customer & Identity importing another domain package (ADR-0011 S2), and without another domain writing `identity` tables. The plan proposes it. If ADR-0012 does not cover it, an ADR amendment is raised for the founder and the affected part stops.
5. Decide and implement the 404 rule: a `household` or `property` the actor has no relationship to answers 404, indistinguishable from a missing one. A resource the actor can see but may not change answers 403. Every Customer & Identity route applies it.
6. Compose the `Authorizer` in the `apps/api` bootstrap. The authentication provider stays unselected until the identity provider round (FIX-HO-001), so a deployed credential still answers 503.
7. Add the ADR-0012 architecture rule as its Verification defines it: in `apps/*/src` and `domains/*/src` outside `domains/customer-identity`, no comparison (`===`, `!==`, `includes`, `case`) of a member named `role`, `roles`, `householdRole` or `household_role` with a string literal (R10).
8. Add the API composition integration test of ADR-0012 Verification: every permission a route authorizes has an `identity.Permission` row with the same key and resource type, and every `RolePermission` row names a declared key.
9. Declare a Customer & Identity policy only if ADR-0011 OD-0011-1 has been decided as gating screening. Its version, scope and parameters follow ADR-0010 (PE-8 to PE-11, PE-22, PE-25), and every unresolved value is a placeholder that fails closed. Otherwise the requirement records that it declares none (ADR-0010 consequences).
10. Write the audit-coverage, authorisation-matrix and failure test suites below.

## Alternative Flows

- **ADR-0012 OD-0012-1 not recorded.** The household-role rows of the matrix wait. Platform-scope and self-service rows proceed. FIX-HO-001 cannot start its household entry, and the report says so.
- **A matrix cell is a business choice the sources do not settle** (for example whether a household member may invite others, or revoke property access). The cell is raised as an owner decision. Until decided, it denies.

## Failure Flows

- The `Authorizer` cannot read its data: it throws, and `authorize` answers `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable). Nothing is written (ADR-0011 S6).
- A policy evaluation needed by a command fails or is unavailable: the command fails closed with a stable code and writes nothing (ADR-0011 S6, ADR-0010 PE-22).
- A principal whose account is `SUSPENDED` or `CLOSED` gets `deny` for every protected permission except those invariant 5 allows (FIX-ID-003).
- Roles or groups carried in provider claims grant nothing (ADR-0012 R1).

## Owned / Referenced Entities

- Owned: `Role`, `Permission`, `RolePermission`, role assignments, `HouseholdRole` grants, `PropertyAccessGrant` (read here, written by FIX-ID-002 and FIX-ID-004), and the Customer & Identity `Authorizer` implementation.
- Referenced: permissions declared by other domains, as data. Trust & Risk `EvaluatePolicy` through its port, only if a policy is declared.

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

- Customer & Identity declares no policy in Wave 1 unless OD-0011-1 chooses gating screening. The requirement report states which.
- If a policy is declared: it is defined with `definePolicy`, its decisions go through Trust & Risk `EvaluatePolicy` (ADR-0010 PE-22), the decision id is stored on the Customer & Identity side, a `review` outcome never applies the action automatically (PE-9), reason codes are not sent raw to clients (PE-10), its context holds no personal data (PE-25), and every threshold is an unresolved placeholder until the founder decides it (Constitution section 33).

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
- **Tables:** none new, unless the step 4 mechanism needs one.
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
- Denied attempts are not audit rows: they are logged with their `error_code` and counted. Only policy-driven blocks are audited (specification section 15), and only if a policy is declared.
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
- Step-up authentication, recent authentication, MFA and separation of duties are not decided (finding Z-7). Privileged permissions (`AssignRole`, `SuspendUser`) are seeded only to `platform_admin`, and the gap is reported.

## Offline Behavior

None. Clients never decide access offline.

## Realtime Behavior

None. The FIX-API-006 stream routes, when mounted by a later requirement, authorise through this same `Authorizer`.

## Ops Fallback

An authorisation outage is a 503 visible in the request log and metrics. No bypass exists: no allow-all switch, no direct table edit. A wrong matrix cell is corrected by a migration through a PR.

## Feature Flags

None. Authorisation is never switched by a flag.

## Acceptance Criteria

- [ ] AC-01: The deployed `apps/api` composition uses the Customer & Identity `Authorizer`. `DENY_ALL_AUTHORIZER` remains the default only where no implementation is composed (bootstrap test).
- [ ] AC-02: For every Customer & Identity route: anonymous gets 401; authenticated without the permission gets 403 and writes no `identity`, audit, outbox or idempotency row; a household or property outside the actor's relationships gets 404 (route-table-driven test).
- [ ] AC-03: A `market` or `organization` assignment grants nothing in Wave 1, and `platform_admin` is allowed through ADR-0012 R17 (b) (ADR-0012 R9 and Verification).
- [ ] AC-04: A member of household H1 is refused on household H2 and on H2's properties, with 404. A member without payer authority holds no payer permission.
- [ ] AC-05: After `RevokeRole` or `RevokePropertyAccess` commits, the next request is denied (ADR-0011 R2).
- [ ] AC-06: Roles or groups placed in provider claims grant nothing (fake provider with claims; ADR-0012 R1).
- [ ] AC-07: A system-actor operation refuses an unlisted system actor (ADR-0012 Verification).
- [ ] AC-08: A `SUSPENDED` actor is denied every protected permission except closure and consent withdrawal. A `CLOSED` or unmapped principal is denied everything except registration and its own context.
- [ ] AC-09: `Authorizer` data unavailable gives 503 `AUTH_AUTHORIZER_UNAVAILABLE` with nothing written. If a policy is declared, a policy port failure gives the stable fail-closed code with nothing written (ADR-0011 S6).
- [ ] AC-10: The audit-coverage test passes for every mutating operation. No audit row anywhere in the suite contains a provider subject or e-mail address.
- [ ] AC-11: The architecture rule refuses, outside `domains/customer-identity`, a comparison of a `role`, `roles`, `householdRole` or `household_role` member with a string literal (fixture-proven, ADR-0012 Verification).
- [ ] AC-12: The seeded matrix contains only approved rows. Every cell that is a business choice is either recorded as decided, with its source, or denies and is listed as an open owner decision.
- [ ] AC-13: The requirement report states whether a Customer & Identity policy was declared (ADR-0010 consequences). If one was, its decisions are persisted by `EvaluatePolicy` and replayable (PE-22, PE-24).
- [ ] AC-14: Every permission a route authorizes has an `identity.Permission` row with the same key and resource type, and every `RolePermission` row names a declared key (API composition integration test, ADR-0012 Verification).
- [ ] AC-15: Household-grant access follows the member's household role; a user grant allows only its own set; a resource-bound permission requested without a resource is denied (ADR-0012 Verification).

## Unit Tests

- `Authorizer.decide` over a table of principals, permissions, resources and data fixtures.
- The 404 versus 403 classification.
- The architecture rule fixtures.

## Integration Tests

- The `Authorizer` against PostgreSQL with seeded roles, memberships and grants.
- The route-table authorisation suite through the real pipeline (fake provider, real `Authorizer`).
- Revocation visibility on the next request.

## Contract Tests

- OpenAPI lists 401, 403, 404 and 503 for every protected Customer & Identity operation (`pnpm test:contract`).
- The `Authorizer` passes the shared port contract suite that the fake authoriser also passes, so the two cannot drift (ADR-0011 Verification, "Port contract tests").

## E2E Tests

None here. FIX-VS-001 exercises authorisation end to end. After merge, the `apps/api` composition change triggers the smoke check on Development and Staging.

## Failure Tests

- Database outage during `decide`: 503 and no write.
- A malformed `Authorizer` answer: `AUTH_AUTHORIZER_UNAVAILABLE` (the FIX-PLAT-005 guard).
- A command forced to fail after authorisation: no partial rows (re-run of the FIX-ID-002 atomicity cases with the real `Authorizer`).
- A policy port timeout, if a policy is declared.

## Out of Scope

- Selecting the identity provider, and browser sessions, cookies and CSRF (FIX-HO-001; finding A-13).
- Step-up, MFA and separation of duties (finding Z-7).
- Reading audit records and `GET /api/v1/manage/audit` (finding S-8).
- Authorisation of other domains' resources beyond `household` and `property`.
- Organization-scoped authority (Wave 3).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0012-1 | Household roles, several owners, tenant and guest | Founder | The household rows of the matrix; household entry in FIX-HO-001 |
| ADR-0011 OD-0011-1 | Gating or post-hoc risk screening of registration | Founder | Whether this requirement declares a screening policy |
| OD-ID-005-01 | Matrix cells that are business choices: whether a household member may invite, revoke access or close the household's grants | Founder | Those cells only; they deny until decided |
| Finding Z-7 | Step-up, recent authentication, MFA and separation of duties for privileged identity actions | Founder or ADR | Nothing; privileged permissions go to `platform_admin` only meanwhile |
| Finding A-13 | Session and cookie mechanism | FIX-HO-001 with the identity provider round | Nothing here |
| Finding S-8 | Who may read audit records | No owner named | Nothing here |
| FD-14 F-3 | Audit record retention | Founder with counsel and a CPA | Nothing; no purge |

## Definition of Done

- [ ] Architecture rules satisfied (deny by default, no cache, ADR-0012 literal rule, `pnpm test:architecture`).
- [ ] Migrations tested (matrix seeds; `pnpm db:validate`).
- [ ] Contracts updated (OpenAPI responses; the `Authorizer` port contract suite).
- [ ] Tests pass (all root commands of operating model section 4 at the PR head).
- [ ] Observability added (authorisation outcome metrics and latency; `error_code` on every refusal).
- [ ] Failure/Ops behavior implemented (fail-closed outage paths, no bypass).
- [ ] Docs updated (`platform/auth/README.md` "Boundaries", `apps/api/README.md` composition, domain README with the matrix, progress report findings Z-5, Z-6, Z-8 and Z-11 updated by the reconciliation).
