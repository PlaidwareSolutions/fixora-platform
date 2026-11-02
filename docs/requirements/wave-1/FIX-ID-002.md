# FIX-ID-002 - Customer & Identity: command/query application layer

**Status:** READY  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 08 of 21  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** none. Registration is not risk-screened in Wave 1 (ADR-0011 OD-0011-1, decided by the founder on 2026-11-02)  
**Client applications:** Homeowner (through FIX-HO-001 to FIX-HO-003); Operations and Management reach the privileged commands later through their own requirements  
**Dependencies:** FIX-ID-001, FIX-ID-003, FIX-API-003, FIX-API-004, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary  
**Required reading:** Customer & Identity Domain Specification sections 7, 8, 11, 13, 16 and 17 (`docs/04-domains/01-customer-identity.md`), API & Contract Specification sections 3 to 9, 12, 13 and 33 (`docs/05-platform/api-contract-specification.md`), ADR-0011 (T1 to T3, S1 to S6, R1), ADR-0012 (R2 to R5, R10, R16, R19, R20), the amendment of 2026-11-02 to specification sections 5 and 7 (`ReinstateUser`), FD-14 statements 1 to 3 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), `apps/api/README.md` (pipeline steps 5 to 9 and 14), `platform/auth/README.md`, `platform/audit/README.md`, the FIX-ID-001 and FIX-ID-003 implementation records

## Business Objective

Expose the Customer & Identity commands and queries as explicit application operations and `/api/v1` routes. A homeowner can register, create a household, record consents and terms acceptance, set communication preferences and close their account. Invitation and acceptance of household members exist as operations but fail closed with a stable code until OD-ID-002-01 and OD-ID-003-01 are decided. Privileged actors can suspend and reinstate users and assign or revoke roles.

Every mutation is authorised at the API edge, idempotent, version-checked where it updates an aggregate, audited, and committed in one Customer & Identity transaction (ADR-0011 T1).

This requirement also publishes the domain's facade in `contracts/public.ts` and resolves the internal actor of every authenticated request, so that `actor_id` reaches the request context, the log line and every audit row.

## User / Actor

- **Homeowner:** an authenticated principal. Unmapped before `RegisterUser`, then a `user` actor (ADR-0012 R3).
- **Privileged operator:** a `user` holding `platform_admin`, the only Wave 1 staff role (ADR-0012 R12). A `market` or `organization` assignment grants nothing in Wave 1 (R9). Which role grants which permission is FIX-ID-005's matrix.
- **System actors:** registered system actors (ADR-0012 R4 and the system-actor registry) may invoke the operations that name them, for example `VerifyUser` from the provider integration and `GrantPropertyAccess` from the FIX-ID-004 consumer. Each requirement that adds a system actor adds its registry entry: the `VerifyUser` actor's entry is added by the requirement that delivers the identity provider adapter (FIX-HO-001 unless OD-HO-001-01 decides otherwise), and until then no registered actor invokes `VerifyUser` outside tests.

## Preconditions

- FIX-ID-001 and FIX-ID-003 are DONE. FIX-ID-003 is sequence 05; this requirement calls its transitions and guards and does not re-implement them.
- FIX-API-003 (`idempotency: 'required'`) and FIX-API-004 (`concurrency: 'expected-version'`) are DONE.
- ADR-0011 and ADR-0012 are Accepted on `main`.

## Trigger

The requirement reaches sequence position 08 and its dependencies are DONE on `main`.

## Primary Flow

Each command handler follows specification section 7:

1. The pipeline authenticates the principal.
2. The pipeline resolves the internal actor through the facade query `resolveActor(provider, subject)`, composed in the `apps/api` bootstrap. It adds `actor_id` to the request context.
3. The route declares `access: { permission, resource }`, and the pipeline calls `authorize` after it reads the body and before it opens any transaction (ADR-0011 S5). This is the first authenticated domain route of the wave, so this requirement builds the S5 declaration: `defineRoute` rejects an authenticated route without `access` (closes finding Z-8). Later routes reuse it.
4. The pipeline opens the idempotent transaction and checks `expected_version` where declared.
5. The handler loads the aggregate through the FIX-ID-001 repository.
6. The handler applies the FIX-ID-003 transition and invariant guards.
7. The handler persists the change and calls `recordAuditEvent` in the same transaction.
8. The handler returns a purpose-built DTO, never a persistence row.

Commands (specification section 7):

| Command | Actor | Notes |
| --- | --- | --- |
| `RegisterUser` | authenticated, unmapped principal | One transaction: `User` (`PENDING_VERIFICATION`), `AuthIdentityReference`, minimal profile, audit row. A principal already mapped gets its existing User (idempotent by `(provider, subject)`). By default it creates no household: the household is created by a separate `CreateHousehold` call, the flow FIX-HO-001 step 7 uses. Whether registration also creates the first household, in the same Customer & Identity transaction, is decided in this requirement's plan (ADR-0011 "Account registration", ADR-0012 R13). The default is the separate `CreateHousehold` call, and FIX-HO-001's flow follows this requirement's result. |
| `VerifyUser` | registered system actor | `PENDING_VERIFICATION -> ACTIVE`. The provider-specific trigger arrives with the identity provider adapter. In CI the tests invoke it directly. |
| `CreateHousehold` | `user` | The creator becomes a member with the `owner` household role (ADR-0012 R13, R20). |
| `InviteHouseholdMember` | `user` holding `owner` in that household (OD-ID-005-01) | Creates an invitation. An acceptance secret is stored only as a hash. Fails closed with a stable code until OD-ID-002-01 and OD-ID-003-01 are decided. |
| `AcceptHouseholdInvitation` | `user` | Single-use. Creates the membership. |
| `GrantPropertyAccess` | registered system actor (FIX-ID-004 consumer), or a privileged `user` | Grants the household access to a property id. |
| `RevokePropertyAccess` | privileged `user`, or a `user` holding `owner` in the household that holds the grant (OD-ID-005-01) | Takes effect on the next request (no cache, ADR-0011 R2). Revoking all of a household's grants is the same command per grant, owners only. |
| `GrantConsent`, `WithdrawConsent` | `user` (self) | One consent type per call. |
| `AcceptTerms` | `user` (self) | Records a document type and version identifier supplied as data. |
| `UpdateCommunicationPreference` | `user` (self) | Invariant 4. |
| `SuspendUser` | privileged `user` | A reason is required. |
| `ReinstateUser` | privileged `user` (`platform_admin` only) | `SUSPENDED -> ACTIVE` through the FIX-ID-003 transition. A reason is required, and the command is audited. Added by the specification amendment of 2026-11-02 that the founder approved under OD-ID-003-02. |
| `CloseAccount` | `user` (self), or privileged `user` | `CLOSED`, and the user's household memberships end. If the user was a household's last owner and another member remains, the same transaction promotes the remaining member with the earliest membership start to `owner` (FIX-ID-003; ADR-0012 R20). Closure erases nothing and does not trigger deletion (ADR-0011, "Account closure"). Deletion is the FIX-ID-004 account-deletion path, which deletes nothing until OD-0011-2 is decided. |
| `AssignRole`, `RevokeRole` | privileged `user` | Role key plus scope type and scope id (ADR-0012). A reason is required. |

Queries (specification section 8), each authorised and returning DTOs:

- `GetCurrentUserContext` (`GET /api/v1/me`): internal id, account status, households, and effective permissions for navigation (ADR-0012 R19). For an unmapped principal it returns "not registered".
- `GetHousehold`, `ListHouseholdMembers`.
- `GetPropertyAccess`: the property ids a user may access, for API-layer composition (ADR-0011 R1).
- `GetEffectiveConsent`, `GetCommunicationPreferences`, `GetPermissions`.

The facade in `contracts/public.ts` exports the queries other modules and the composition root need (`resolveActor`, `GetPropertyAccess`, `GetEffectiveConsent`). It accepts and returns no `Transaction` (ADR-0011 T2) and exports no role key (ADR-0012 R10).

This is the first domain facade of the wave, so this requirement adds the architecture rule `ARCH_DOMAIN_CROSS_IMPORT` (ADR-0011 S2 and Verification): no file in `domains/*/src` imports another `@fixora/domain-*` package, including its `.` and `./events` entry points. `REPO_DOMAIN_DEPENDENCY` stays. `tests/architecture/README.md` stops describing cross-domain public-entry imports as permitted.

## Alternative Flows

- **Replay.** A retry with the same `Idempotency-Key` and request returns the committed result with `Idempotency-Replayed: true` (FIX-API-003). A no-op transition, for example granting an already effective consent, returns the current state without a new record.
- **Unmapped principal.** Any route other than `RegisterUser` and `GetCurrentUserContext` answers a stable "not registered" refusal and writes nothing.
- **Pending account.** Until OD-ID-002-02 is decided, a `PENDING_VERIFICATION` account may read its own context, accept terms, grant or withdraw consents and close its account. Every other mutation is refused (fail closed).
- **No registration screening.** The founder decided on 2026-11-02 that sign-up is not risk-screened in Wave 1 and revisits it before beta (ADR-0011 OD-0011-1). `RegisterUser` calls no policy and this requirement declares no port.
- **Last owner closes their account.** Covered in the command table: closure always succeeds, and the promotion runs in the same transaction. In Wave 1 a household has only its creator, because invitations fail closed (AC-13), so the promotion path is exercised by tests.

## Failure Flows

- Authentication fails: 401 (`AUTH_REQUIRED`, `AUTH_CREDENTIAL_*`). The provider is unavailable: 503 (`AUTH_PROVIDER_UNAVAILABLE`). Nothing is written.
- Not authorised: 403 (`AUTH_FORBIDDEN`). The authoriser is unavailable: 503. Nothing is written. Hiding a resource as 404 is FIX-ID-005's.
- Stale `expected_version`: 409 `VERSION_CONFLICT` with `details.current_version`. Nothing is overwritten.
- A refused transition or invariant: the FIX-ID-003 code, with nothing written.
- Database unavailable: `DATABASE_UNAVAILABLE`, retryable. The client retries with the same key.
- A failure after the audit write but before commit rolls back the change and the audit row together.

## Owned / Referenced Entities

Owned: every FIX-ID-001 entity, written only through these operations.

Referenced: a property id (Home Intelligence) in `PropertyAccessGrant`, and a market id as a role scope. Neither is checked by a cross-schema read. Existence checks, where a command needs one, go through the owner's facade per ADR-0011.

## State Transitions

Those of FIX-ID-003, invoked by the commands above. No handler sets a status field directly.

## Business Rules / Invariants

- FIX-ID-003's invariants hold on every command.
- One transaction writes only `identity` plus `platform` audit and idempotency rows (ADR-0011 T1). An integration-test helper asserts this for every command (ADR-0011 Verification). The helper is added to `@fixora/platform-database/testing` if no earlier Wave 1 requirement added it.
- The audit `actor` is always `{ type: 'user', id: <internal id> }` or a registered `system` actor. Never a provider subject.
- Consents are individually granted and withdrawn (FD-14 statement 1). Terms acceptance never grants a consent.
- Account closure is a state change only. Personal data and the identity link are erased by the FIX-ID-004 deletion path, which keeps the anonymous User id and leaves audit rows unchanged (FD-14 statements 2 and 3). When deletion follows a request or a closure is OD-0011-2; until it is decided, nothing is deleted.

## Policy Decisions

- This requirement declares and evaluates no policy (ADR-0010 Consequences). Registration is not screened in Wave 1 (OD-0011-1, decided 2026-11-02).
- The invitation validity period is not a constant: see OD-ID-002-01.

## Authorization

- **Actor:** as in the command table.
- **Permission:** one `definePermission` per operation, keys of the form `<resource>.<action>` (ADR-0012 R16), owned by `customer-identity`. Handlers check permissions, never role names. The plan adds to this section a table of each key, its resource type (R17) and the roles or household roles meant to hold it (R11): `homeowner` for self-service; the household roles `owner` and `member` for household operations as OD-ID-005-01 decides them (only owners invite, revoke a property's access or close the household's grants; members view; FIX-ID-005 seeds the matrix); `platform_admin` for privileged commands, `ReinstateUser` included.
- **Permission table (ADR-0012 R11; plan decision D2, added by the implementation record of 2026-11-02).** Each key is declared with `definePermission` in the command or query module of its operation and has one `identity.permissions` row (the FIX-ID-002 migration `identity-application`, numbered after the last migration on `main` when it merges) with this resource type (R17) and R18 mark. FIX-ID-005 links the holders below; no `RolePermission` row is written by this requirement.

  | Key | Resource type | Intended holders (FIX-ID-005 seeds the links) | R18 mark |
  | --- | --- | --- | --- |
  | `account.register`, `account.read` | none | any authenticated principal, mapped or not | no |
  | `permission.list`, `property-access.list`, `consent.read`, `consent.grant`, `terms.accept`, `communication-preference.read`, `communication-preference.update`, `household.create` | none | `homeowner` | no |
  | `consent.withdraw`, `account.close` | none | `homeowner` | yes |
  | `household.read`, `household-member.list` | `household` | household roles `owner`, `member` | no |
  | `household.invite` | `household` | household role `owner` | no |
  | `household-invitation.accept` | none | `homeowner` | no |
  | `property-access.revoke` | `household` (the household that holds the grant; reading R-2 of the plan) | household role `owner`; `platform_admin` | no |
  | `property-access.grant` | `property` | `platform_admin` | no |
  | `user.suspend`, `user.reinstate`, `user.close` | `user` | `platform_admin` | no (`user.close`, the privileged closure, is unmarked: reading R-3 of the plan) |
  | `role.assign`, `role.revoke` | none | `platform_admin` | no |

- **Recovery mark (ADR-0012 R18):** the permissions of `CloseAccount` and `WithdrawConsent` carry the R18 mark on their `identity.Permission` rows, set by this requirement's migration, because FIX-ID-003 invariant 5 keeps closure and consent withdrawal open to a `SUSPENDED` account. No other permission is marked. The FIX-ID-005 `Authorizer` reads the mark.
- **Resource relationship:** `{ type: 'user', id }` for self-service operations, `{ type: 'household', id }` for household operations, `{ type: 'property', id }` for property access, and the scope id for role operations.
- **Negative cases:** anonymous gets 401; an authenticated principal without the permission gets 403 with no row written; an unmapped principal on any non-registration route is refused.
- The deployed API keeps composing `DENY_ALL_AUTHORIZER` until FIX-ID-005 provides the Customer & Identity `Authorizer`. Tests use `createFakeAuthorizer` of `@fixora/platform-auth/testing`.

## API Contracts

- **Method/path:** under `/api/v1`, declared in `contracts/api/openapi.yaml`. The four paths of API & Contract Specification section 13 are used as written: `GET /me`, `GET /households/{id}`, `POST /households`, `POST /households/{id}/members/invitations`. The plan fixes the remaining paths (registration, invitation acceptance, consents, terms, preferences, closure) under the resource principle of section 3. Privileged commands go under the management or operations surface (sections 17 and 18).
- **Request:** JSON bodies validated at the boundary. Unknown fields are refused.
- **Response:** the standard envelope of section 5, with DTOs only.
- **Errors:** the standard error contract of section 6. Every domain code is declared with `defineError` and listed in the contract.
- **Idempotency:** every mutating route declares `idempotency: 'required'`.
- **Expected version/concurrency:** routes that update the User account or Household aggregate declare `concurrency: 'expected-version'`.

## Events Published

- **Event:** none in this requirement. `outbox.append` refuses a `pending` event type, and every Customer & Identity event except `consent_granted` v1 is `pending` until FIX-ID-004 registers it.
- **Version / Payload:** not applicable.
- **Outbox required:** FIX-ID-004 adds the outbox append to these same transactions. Each command returns enough data to build its event payload, and leaves its transaction open for that append.

## Events Consumed

- **Event:** none (FIX-ID-004).
- **Consumer behavior / Dedupe:** not applicable.

## Background Jobs

- **Job:** `ExpireHouseholdInvitations` (`SENT -> EXPIRED`). Built only once OD-ID-002-01 sets the validity period, on the scheduler FIX-DATA-007 delivers. `AccountDeletionWorkflow` is FIX-ID-004's (ADR-0011, "Account deletion").
- **Queue:** none. The job runs on the in-process FIX-DATA-007 scheduler, with no queue.
- **Retry:** idempotent by invitation id and state. A second run finds nothing to expire.
- **Timeout:** bounded per run; the plan sets it.
- **Dead-letter/Ops:** a failed run records a `platform.job_failures` row (FIX-EVT-003) and is visible in the worker log.

## Data Changes

- **Owner schema:** `identity`.
- **Tables:** none new unless the plan finds a gap in FIX-ID-001. Any gap is added as an expand-only migration.
- **Migration:** expand-only, under the FIX-ID-001 layout.
- **Indexes:** any that a query here needs.
- **Backfill:** none.
- **Retention/classification:** `CloseAccount` deletes nothing. FD-14 statements 2 and 3 apply to `identity` through the FIX-ID-004 deletion path once OD-0011-2 is decided. HTTP idempotency keys of these routes expire after 30 days through FIX-DATA-007 (FD-14 statement 8).

## R2 Objects

- **Prefix / Classification / Upload/read authorization / Retention:** none.

## Redis Usage

- **Queue/cache/lock only:** none, unless the FIX-DATA-007 scheduler chose a Redis lease lock, which the expiry job then shares. No access, role or consent answer is cached.
- **TTL:** not applicable.
- **Authoritative? MUST be no.**

## Idempotency

- Every mutating route requires `Idempotency-Key` (FIX-API-003). The handler runs in `request.transaction`.
- `RegisterUser` is also idempotent by `(provider, subject)`: a second registration of a mapped principal returns the existing User.
- Commands invoked by system actors take a stable operation id. The FIX-ID-004 consumer uses `consumeOnce`.

## Concurrency

- `expected_version` on User account and Household updates (FIX-API-004 `versionedUpdate`).
- Unique constraints from FIX-ID-001 and FIX-ID-003 for mappings, memberships, grants and assignments.
- Integration races: concurrent `AcceptHouseholdInvitation` on one invitation, and concurrent `RegisterUser` for one principal.

## Audit Requirements

`recordAuditEvent` in the command transaction for every command except a pure no-op. Specification sections 15 and 18 name role changes, suspension, access grants and revocations, consent and terms.

- `action` is `identity.<resource>.<verb>`.
- The resource is the aggregate.
- Summaries carry states and identifiers only, never names, e-mail addresses, phone numbers or provider subjects.
- A reason is required for `SuspendUser`, `ReinstateUser`, `AssignRole`, `RevokeRole` and a privileged `CloseAccount`.
- A promotion inside `CloseAccount` records the promoted member and the household in the audit summary.

## Observability

- **Logs:** the request log line gains `actor_id` (the internal id) once resolved. The plan decides whether `auth_subject` stays on the line now that an internal identifier exists. The recommendation is to drop it (data minimisation, Constitution section 20). Domain context: `domain=customer-identity`, `operation`, `aggregate_type`, `aggregate_id`, `result`, `error_code` (specification section 19).
- **Metrics:** command outcome counts by operation and `error_code`, through the FIX-OBS-002 telemetry port.
- **Trace/correlation:** the request and correlation ids of the request context; the audit row carries both.
- **Business health:** registrations, households created, consents granted and withdrawn by type, and closures, as counts only.

## Security / Privacy

- All authorisation is server-side. A client role cache grants nothing (Client Experience Standard section 6; ADR-0012 R19).
- Fail closed for authentication, authorisation, consent and access (specification section 17).
- No route is bound to Turnstile or a rate-limit bucket. OD-SEC-002-11 and -12 (Turnstile) and OD-SEC-002-01 (rate-limit values) are open. If the owner decides them before this requirement starts, the challenged or limited routes are bound here as the first Customer & Identity flow (`docs/implementation/FIX-SEC-002-plan.md`, "Deferred").
- An invitation acceptance secret is never logged, stored in clear or returned twice.
- CORS and the request pipeline are unchanged (FIX-SEC-002, FIX-API-001).

## Offline Behavior

None. The Homeowner client must not queue identity mutations offline (Client Experience Standard; FIX-HO-001).

## Realtime Behavior

None.

## Ops Fallback

- Operators act only through the privileged commands, never by editing `identity` tables (specification section 20).
- A failed expiry run is a `platform.job_failures` row.
- No Operations case is created in Wave 1, because the Operations domain arrives later. The plan records the gap.

## Feature Flags

None. No database-backed feature-flag store exists in Wave 1.

## Acceptance Criteria

- [ ] AC-01: Every command and query in the tables above is reachable only through its declared route and permission. Each mutating route declares `idempotency: 'required'`, and each aggregate update declares `concurrency: 'expected-version'` (route-table test).
- [ ] AC-02: `RegisterUser` writes `User`, `AuthIdentityReference`, the profile and one audit row in one transaction. A replay returns the same User. A second registration of the same principal with a new key returns the existing User and writes nothing.
- [ ] AC-03: For an authenticated request the request context and the log line carry the internal `actor_id`. The audit row's actor is `user` and that id. The provider subject appears in no audit row.
- [ ] AC-04: Anonymous gets 401, an unpermitted principal gets 403, and an unmapped principal on a non-registration route is refused. In each case no `identity`, audit or idempotency row is written (row-count assertions).
- [ ] AC-05: A stale `expected_version` returns 409 `VERSION_CONFLICT` with `details.current_version`, and the aggregate is unchanged.
- [ ] AC-06: Each FD-14 statement 1 consent can be granted and withdrawn on its own through the API, and `GET /api/v1/me` or `GetEffectiveConsent` reflects each change at once.
- [ ] AC-07: `CloseAccount` sets `CLOSED` and deletes nothing: the profile, identity links and audit rows are unchanged (ADR-0011 Verification, "`USER_CLOSED` deletes nothing"). A closed account is then refused every protected mutation.
- [ ] AC-08: A `SUSPENDED` account is refused every protected mutation except closure and consent withdrawal. A `PENDING_VERIFICATION` account is limited as in Alternative Flows until OD-ID-002-02 is decided.
- [ ] AC-09: `AssignRole` refuses a role key that is not in the catalog, a missing scope id and an `organization` scope. `RevokeRole` takes effect on the next request (fake authoriser reading current data).
- [ ] AC-10: Every command integration test asserts that its transaction wrote only `identity` and `platform` rows (ADR-0011 T1 helper).
- [ ] AC-11: `contracts/public.ts` exports the facade queries, imports no `Transaction` and exports no role key. An architecture check fails on either (ADR-0011 T2, ADR-0012 R10), added here if not already present.
- [ ] AC-12: The OpenAPI contract lists every route, request, response and error code. `pnpm contracts:validate` and `pnpm test:contract` pass.
- [ ] AC-13: `InviteHouseholdMember` fails closed with its stable code while OD-ID-002-01 or OD-ID-003-01 is open, and the requirement report states which.
- [ ] AC-14: `RegisterUser` invokes no screening policy, and the Customer & Identity manifest declares no `ports` (ADR-0011 OD-0011-1, decided 2026-11-02: no screening in Wave 1).
- [ ] AC-15: An authenticated route declared without `access` fails at `defineRoute`, and a denied request answers 403 without running the handler (ADR-0011 S5 Verification).
- [ ] AC-16: The `identity.Permission` rows of the `CloseAccount` and `WithdrawConsent` permissions carry the ADR-0012 R18 mark, and no other row does (migration test).
- [ ] AC-17: `ARCH_DOMAIN_CROSS_IMPORT` fails on a fixture in which one domain's `src` imports another `@fixora/domain-*` package through its `.` or `./events` entry point, and passes on the repository (ADR-0011 S2 Verification).
- [ ] AC-18: `ReinstateUser` returns a `SUSPENDED` user to `ACTIVE` with a required reason and one audit row; a non-`platform_admin` caller gets 403 (fake authoriser); any other starting state is refused with the FIX-ID-003 code.
- [ ] AC-19: `CloseAccount` by a household's last owner succeeds, ends their memberships and promotes the earliest remaining member to `owner` in the same transaction; a household with two owners keeps the other owner and promotes nobody (integration tests).

## Unit Tests

- Request validation for each route body.
- Handler logic with a fake repository boundary: the FIX-ID-003 guards are called, and the DTO mapping is correct.
- `resolveActor`: mapped, unmapped and closed cases.

## Integration Tests

- Each command against PostgreSQL through the real pipeline (`apps/api` with the fake provider and fake authoriser): the rows written, the audit row and the single-domain assertion.
- The replay and conflict cases of AC-02 and AC-05.
- The races listed under Concurrency.

## Contract Tests

- The OpenAPI document validates, and each route's response matches its schema (FIX-API-002 tooling).
- The error catalog contains every code the routes can return.

## E2E Tests

None in CI beyond the integration suites. The deployed API still denies everything (unselected provider, deny-all authoriser). The smoke check after merge confirms that nothing regressed.

## Failure Tests

- Authoriser unavailable: 503, with nothing written.
- Database failure after the audit write: no row of the change and no audit row.
- Provider unavailable during `resolveActor`: 503, and never treated as anonymous.
- A replay while the first request is still running: `IDEMPOTENCY_REQUEST_IN_PROGRESS` (409).

## Out of Scope

- Event registration, outbox writes and consumers (FIX-ID-004).
- The `Authorizer` implementation, the authorization matrix and 404 hiding (FIX-ID-005).
- Browser authentication and the generated API client (FIX-HO-001).
- Invitation delivery by message (Engagement domain).
- Account deletion and `AccountDeletionWorkflow` (FIX-ID-004).
- Privacy export (`PrivacyExportPreparation`) (FIX-ID-006, Wave 2).
- Organization memberships and `GetOrganizationMemberships` (Wave 3).
- Provider reconciliation.
- Step-up authentication, MFA and separation of duties (finding Z-7, owned by the identity provider founder round, OD-HO-001-04).
- Removing a household member (deferred to the wave that ships invitations, OD-ID-003-02).
- Who may read audit records (finding S-8).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| ADR-0011 OD-0011-1 | Is account registration gated by risk screening? Decided by the founder on 2026-11-02: no screening in Wave 1, revisited before beta | Founder | Nothing |
| OD-0012-1 | Household roles, and what happens when the last owner closes their account. Decided by the founder on 2026-11-02 (ADR-0012 R20) | Founder | Nothing; `CreateHousehold` and `CloseAccount` implement it |
| OD-ID-003-02 | `ReinstateUser` and member removal. Decided by the founder on 2026-11-02: `ReinstateUser` approved; member removal deferred to the wave that ships invitations | Founder | Nothing |
| OD-0011-2 | When deletion follows a deletion request or a closure, and whether `CloseAccount` counts as a deletion request | Founder | Nothing here; closure stays a state change |
| OD-ID-002-01 | Invitation validity period: a security setting with no source value | Founder | `InviteHouseholdMember`, `ExpireHouseholdInvitations` |
| OD-ID-003-01 | What marks an invitation `SENT` while no messaging channel exists | Founder | Invitation acceptance |
| OD-ID-002-02 | What verification means and what a `PENDING_VERIFICATION` account may do. Depends on the identity provider round | Founder (identity provider round, OD-HO-001-04) | `VerifyUser`'s trigger; the household path of FIX-HO-001 on Staging |
| OD-SEC-002-11, OD-SEC-002-12 | Turnstile flows, mode and keys | Owner | Binding a challenge to registration or recovery |
| OD-SEC-002-01 | Rate-limit values per surface | Owner | Binding a rate-limit bucket |
| FD-14 F-1 | Counsel review of statements 1 to 7 (consent wording) | Founder with counsel | Nothing; due before beta |
| OD-DATA-006-05 | Deleted personal data surviving in backups | Founder with counsel | Nothing; due before beta |
| OD-ID-001-01 | Terms of service and privacy notice text and versions (legal) | Founder with counsel | Nothing; `AcceptTerms` records identifiers supplied as data |

## Definition of Done

- [ ] Architecture rules satisfied (ADR-0011 T1, T2, S2, S5; ADR-0012 R3, R10, R16, R18; `pnpm test:architecture`, including the new `ARCH_DOMAIN_CROSS_IMPORT`).
- [ ] Migrations tested (if any; `pnpm db:validate`).
- [ ] Contracts updated (OpenAPI, error catalog, facade, domain manifest operations).
- [ ] Tests pass (all root commands of operating model section 4 at the PR head).
- [ ] Observability added (`actor_id` in context and log, outcome metrics, no personal data in logs).
- [ ] Failure/Ops behavior implemented (failure tests; job failure records if the job is built).
- [ ] Docs updated (domain README, `apps/api/README.md` routes, `contracts/api/README.md`).
