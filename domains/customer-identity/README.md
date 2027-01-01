# @fixora/domain-customer-identity

Customer & Identity domain module. Owning PostgreSQL schema: `identity`. Specification:
[docs/04-domains/01-customer-identity.md](../../docs/04-domains/01-customer-identity.md).

> Own people, households, memberships, access relationships, consent, preferences, roles and Fixora's mapping to the external authentication provider.

## Status

FIX-REPO-004 created the skeleton. **FIX-ID-001** added the persistent foundation: the `identity`
tables (migrations `0006` and `0007` in `platform/database/migrations/`, owner
`customer-identity`), the five Wave 1 aggregates with their repository interfaces, the five
domain-private repositories and their domain errors, tested against a real PostgreSQL. Both
contract entry points stay empty: commands, queries, routes and the facade are FIX-ID-002's,
transition rules and invariants FIX-ID-003's, events FIX-ID-004's and the `Authorizer`
FIX-ID-005's. Record:
`docs/implementation/FIX-ID-001-plan.md`. **FIX-ID-003** added the state machines, the invariant
guards, the transition runners and the database backstop (migration `0012`); see "State machines
and invariants" below and `docs/implementation/FIX-ID-003-plan.md`. **FIX-ID-002** adds the
application layer: the commands and queries, the cross-domain facade (`.`), the composition-root
entry (`./application`), the permission declarations, migration `identity-application` (terms document type and
the permission rows) and the domain log line and counter; see "Application layer" below and
`docs/implementation/FIX-ID-002-plan.md`. Its 23 routes live in `apps/api`
(`apps/api/src/routes/identity.ts`; registration, `/api/v1/me`, `/api/v1/households`, invitation
acceptance, the property access revocation and the management surface `/api/v1/manage`), composed
by `apps/api/src/composition/customer-identity.ts` through `./application` and the facade's
`resolveActor`; the operations, DTOs and error catalogs are in `contracts/api/openapi.yaml`.

## Aggregates

Types and repository interfaces in `src/domain/aggregates/`, one repository per transactional
aggregate in `src/infrastructure/repositories/` (FIX-ID-001 D5):

| Aggregate       | Tables (`identity.`)                                                                      | Repository                 | Concurrency                                                |
| --------------- | ----------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------- |
| User account    | `users`, `user_profiles`, `auth_identity_references`, `communication_preferences`         | `userAccountRepository`    | `version` through `versionedUpdate`; user-row locks        |
| Household       | `households`, `household_members`, `household_invitations` (vocabulary `household_roles`) | `householdRepository`      | `version` through `versionedUpdate`; one active membership |
| Property access | `property_access_grants`                                                                  | `propertyAccessRepository` | one active grant per property and grantee                  |
| Consent ledger  | `consents`, `terms_acceptances` (vocabulary `consent_types`)                              | `consentLedgerRepository`  | append-only; order by `seq`                                |
| Role catalog    | `roles`, `permissions`, `role_permissions`, `role_assignments`                            | `roleCatalogRepository`    | one active assignment per user, role and scope             |

- **Identity mapping** (D9). `findUserIdByIdentity(tx, { provider, subject })` returns
  `{ mapped: true, userId }` or `{ mapped: false }` and writes nothing; it never creates a user.
  `addIdentityReference` links a verified `platform/auth` identity to a user under the user-row
  lock: `linked`, `already-linked` for the same user, `IDENTITY_ALREADY_MAPPED` (409, no details)
  for another user. One user may hold several identities; one pair maps to at most one user. The
  internal User id is the actor of every audit row and event (ADR-0012 R3); the provider subject is
  stored only in `auth_identity_references` and business code never branches on the provider.
- **Profile** (D7). `user_profiles` holds no personal field in Wave 1, because no Wave 1 flow uses a
  name, e-mail address or phone number; contact fields arrive with the first flow that uses them,
  each with its purpose. No provider claim, credential or token is stored (R1).
- **Contact addresses** (FIX-ID-008). `contact_addresses` holds a user's own email address for
  delivery with its state (`UNVERIFIED`, `VERIFIED`), one per channel, written by
  `runSetContactAddress` and `runVerifyContactAddress` (`contactAddressRepository`) under the user
  lock. `SetContactAddress` (route `PUT /api/v1/me/contact-addresses/{channel}`) answers the state
  only; `GetContactAddresses` returns the address to its owner; the facade's `getDeliveryAddress`
  answers it only to Engagement's two delivery actors, only when `VERIFIED` and the account is
  `ACTIVE`. `VerifyContactAddress` has no production actor until OD-ID-008-01 names a verifier. The
  address is never in a log line, an audit row, an event or an error; it is in the privacy export
  and deleted by the erasure.
- **Erasure** (D10; FD-14 statements 2 and 3). `erasePersonalData` locks the user row `FOR UPDATE`,
  deletes the profile, the identity references, the communication preferences and (FIX-ID-008)
  the contact addresses, and keeps the
  User row as an anonymous id with `erased_at` set; consent and terms history, memberships, grants
  and assignments stay as references to it, and no statement leaves `identity`, so audit rows are
  untouched. Erasure is final: every personal-data write (`addIdentityReference`, `ensureProfile`,
  `setCommunicationPreference`, `saveAccount`) locks the row `FOR SHARE` or carries the version the
  erase incremented, and is refused (`IDENTITY_USER_ERASED`). Only the FIX-ID-004 deletion path
  calls it, once OD-0011-2 is decided; `CloseAccount` never does (ADR-0011).
- **Effective consent** (D8). Per `(user, consent type, scope, household)`, the status of the
  record with the highest `seq`; `effectiveAt` is the stated business time and never decides the
  order; no record is `NOT_GRANTED`; a record on one scope or household never counts for another.
  The six consent types are the FD-14 keys `media_capture`, `audio_narration`,
  `ai_training_evaluation`, `marketing`, `waitlist` and `voice_input`, stored as keys only.
- **Voice input** (FIX-ID-010). `voice_input` can be granted only under the current wording, whose
  version a composition passes as `voiceInputWordingVersion`. None does and no environment variable
  can, so it is closed everywhere. The draft in `voice-input-wording.draft.ts` is marked not for
  release, is used by nothing, and its version is refused. Opening it is a reviewed change with
  counsel's wording, in a later release than the one that brings the key: a release that does not
  know the key cannot read the history or the export of a person who granted it, so after the first
  grant there is no going back to one.
- **Roles** (ADR-0012 R8 to R20). Seeded: `homeowner` (`customer`, `platform`) and
  `platform_admin` (`staff`, `platform`) with no permission link, and the household roles `owner`
  and `member`, which are never Role rows. Role keys are data, never exported constants (R10).
- **Expected duplicates are outcomes** (D11): `addMember`, `grantAccess` and `assignRole` return
  `already-active` with the existing id, and two concurrent calls both commit with one active row.

## State machines and invariants

FIX-ID-003 (decisions D1 to D11). Every transition is one pure function in
`src/domain/state-machines/` (no I/O, no clock, no logging; `now` is an input): it returns
`{ outcome: 'changed', state, audit: { before, after } }` or `{ outcome: 'refused', error,
alreadyInState }`. Every pair outside the table is refused with `IDENTITY_TRANSITION_NOT_ALLOWED`
(`details`: `machine`, `operation`, `current_state`), a same-state request included;
`alreadyInState` marks a repeat, which writes nothing. Audit summaries hold state names and ids only.

| Machine                                           | Allowed transitions (operation)                                                                                                                                                                                         |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account (`account.ts`)                            | `PENDING_VERIFICATION -> ACTIVE` (`VerifyUser`); `ACTIVE -> SUSPENDED` (`SuspendUser`); `SUSPENDED -> ACTIVE` (`ReinstateUser`, reason required); each non-closed state `-> CLOSED` (`CloseAccount`); `CLOSED` terminal |
| Household invitation (`invitation.ts`)            | `CREATED -> SENT` (`MarkInvitationSent`); `SENT -> ACCEPTED`; `SENT -> EXPIRED`; `CREATED, SENT -> REVOKED`                                                                                                             |
| Consent per key (`consent.ts`)                    | `NOT_GRANTED, WITHDRAWN -> GRANTED` (`GrantConsent`, always a new record); `GRANTED -> WITHDRAWN` (`WithdrawConsent`); `voice_input` only: `GRANTED -> GRANTED` for another wording version                             |
| Grants, assignments, memberships (`lifecycle.ts`) | `none -> active -> ended`; a membership ends only inside `CloseAccount`                                                                                                                                                 |
| Household role (`household-invariants.ts`)        | `member -> owner` only, as the R20 promotion; no demotion, no member removal (OD-ID-003-02)                                                                                                                             |

**Readings** (recorded in the requirement): `CLOSED` is reachable from every non-closed state and is
terminal; `SUSPENDED -> ACTIVE` is `ReinstateUser` only (amendment of 2026-11-02); a grant after a
withdrawal appends a new `GRANTED` record and no record is rewritten; revoking a `CREATED`
invitation is allowed and expiry applies to `SENT` only. Acceptance without `expires_at`
(OD-ID-002-01 open) is `IDENTITY_INVITATION_NOT_VALID` and expiry without it
`IDENTITY_INVITATION_NOT_EXPIRED`: both fail closed. No Wave 1 caller marks an invitation `SENT`
while OD-ID-003-01 is open.

**Guards.** The actor rule `accountMayAct` applies to the acting user only (a `system` actor has no
status). It is the ADR-0012 R18 list of recovery and privacy flows FIX-ID-003 approves: `ACTIVE`
performs everything; `SUSPENDED` only `CloseAccount` and `WithdrawConsent` (invariant 5);
`PENDING_VERIFICATION` only `AcceptTerms`, `GrantConsent`, `WithdrawConsent` and `CloseAccount`
(FIX-ID-002's fail-closed default until OD-ID-002-02); `CLOSED` nothing (FD-14 F-1 goes to counsel).
These exceptions cover the restricted account's own account only (`ownAccount`): a suspended
account never closes another account or withdraws another user's consent.
The subject rule `subjectAccountAllows` refuses only granting operations (`AssignRole`,
`GrantPropertyAccess`, a membership, a promotion, `GrantConsent`, `AcceptTerms`,
`EnableCommunicationPreference`) on a `CLOSED` subject, whoever acts, `system` included;
revocations, the end of a membership, a consent withdrawal and disabling a channel pass against any
subject, because they only narrow access. `assertOwnerRemains` and `assertNotActiveMember`
(R20, AC-08), `assertMarketingAllowed` (invariant 4) and `assertAssignableScope` (R8: no
`organization` and `market` scopes need a uuid, `platform` takes none; since FIX-ID-007 whether an
organization scope has an active membership is the runner's and the database's) complete the set.
Refusals are `IDENTITY_ACCOUNT_RESTRICTED`, `IDENTITY_HOUSEHOLD_OWNER_REQUIRED`,
`IDENTITY_ALREADY_MEMBER`, `IDENTITY_MARKETING_CONSENT_REQUIRED` and
`IDENTITY_ROLE_SCOPE_NOT_ALLOWED`.

**R20 closure** (`close-account.ts`). `CloseAccount` ends every active membership of the user; in
each household where the user is the last active owner and another active member remains, the
member with the earliest `started_at` (ties by lowest membership id) is promoted to `owner` in the
same transaction, whatever that member's account status (literal reading; OD-ID-003-03 raised to
the owner), except `CLOSED`: a `CLOSED` member with an active membership (reachable only by a direct
save) refuses the closure under the `PromoteMember` subject rule, and the backstop refuses such a
promotion too. Start times are compared as integer microseconds read in SQL, never as a millisecond
`Date`. With no other member the household is left without members, and an outstanding invitation
can no longer be accepted into it. Closure erases nothing: identity references, profile and audit
rows stay (ADR-0011, "Account closure").

**Marketing** (D7, a reading FIX-ID-002 must confirm with its channel and topic vocabulary): a
preference with topic `marketing` is a marketing channel on any channel. Enabling one needs the
account marketing consent (`marketing`, scope `homeowner_account`, no household) `GRANTED`; a
`WITHDRAWN` marketing record at any scope disables every marketing preference of the user in the
same transaction. `MARKETING_TOPICS` and `identity.is_marketing_topic` hold the same list and are
widened together.

**Runners** (`src/infrastructure/repositories/*-transitions.ts`, D8) take the caller's
`Transaction`, lock the user rows whose status they read (ascending id, then households by id),
load, run the pure function and its guards, and persist; they add no audit, outbox, idempotency or
authorisation (FIX-ID-002 wraps them). Account runners take the caller's `expectedVersion` and lock
the user `FOR NO KEY UPDATE` (AC-10). Consent and preference runners take that lock first, so two
identical grants serialise and the second is `alreadyInState` (AC-11; `consents` is append-only,
so no partial unique index can serve). Acceptance, assignment, grant and revocation runners lock
`FOR SHARE`. Household runners save the household at the version read before any other write.
Inputs FIX-ID-002 must honour: the acceptance takes the stored invitation's household role, never a
client value; the actor of every command; the marketing vocabulary above.

**Database backstop** (`0012_identity-invariants.sql`): status triggers on `users` and
`household_invitations`, `household_invitations_timestamps_check`, lifecycle guards on memberships,
grants and assignments (no reopening, no `DELETE`, no `TRUNCATE`), `household_members_transition_check`
(a membership ends only once its account is `CLOSED`; the household role moves only `member ->
owner`, never for a `CLOSED` account), `household_members_owner_check` (under the household-row
lock), the marketing consent guard and the withdrawal trigger (both under the user-row lock; the
trigger never refuses a withdrawal), an update ban on
`auth_identity_references` (invariant 1) and, until migration `0030` replaced it with the rule of R8,
`role_assignments_scope_type_organization_check`.
`sql.ts` maps each constraint name, and `role_assignments_scope_id_check`, to its domain code;
every other violation stays `IDENTITY_WRITE_REJECTED`. Not built: the requirement's "one pending or
sent invitation per invitee and household" index, because `household_invitations` has no invitee
column yet (D9, follow-up IDN3-F1 with the wave that ships invitations).

Row mappers fail closed: an unknown status, household role, grantee type, scope type or consent
value loaded from the database is `IDENTITY_STATE_INVALID` (500, no details), never a valid state.

## Application layer (FIX-ID-002)

`src/application/commands/` and `src/application/queries/`. A command takes the caller's
`Transaction` and an input built from the route (the resolved actor, path ids and the raw body),
validates a **closed** body (an unknown field is `IDENTITY_REQUEST_INVALID`, 400, with
`details.fields` `["body"]`: the key the client sent is never echoed, since the details reach the
request log), calls one FIX-ID-003 runner (or, for registration, the FIX-ID-001
repository) in that transaction, throws a refusal as its FIX-ID-003 code, writes **one**
`recordAuditEvent` row (`identity.<resource>.<verb>`, state and id summaries only, a reason for
suspend, reinstate, assign, revoke role and the privileged close), and returns
`{ outcome, aggregateId, data, event }`: a DTO and the facts FIX-ID-004 builds its event from. No
command appends to the outbox (every event type is `pending` until FIX-ID-004), authorises (the
route's `access` declaration did, ADR-0011 S5) or opens a transaction. Decisions D6 to D11 of the
plan record:

| Command                                                     | Runner / write                                                                  | Notes                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RegisterUser`                                              | advisory lock on `(provider, subject)`, `createAccount`, `addIdentityReference` | `PENDING_VERIFICATION`; idempotent by principal; no household, no role assignment (OD-ID-002-03), no policy (OD-0011-1)                                                                                  |
| `VerifyUser`                                                | `runVerifyUser`                                                                 | system actor only, from `VERIFY_USER_SYSTEM_ACTOR_KEYS` (empty)                                                                                                                                          |
| `SuspendUser`, `ReinstateUser`, `CloseAccount` (privileged) | `runSuspendUser`, `runReinstateUser`, `runCloseAccount`                         | `expected_version` and a reason                                                                                                                                                                          |
| `CloseAccount` (self)                                       | `runCloseAccount`                                                               | `expected_version`; R20 promotion listed in the DTO and audit                                                                                                                                            |
| `CreateHousehold`                                           | `runCreateHousehold`                                                            | the creator is `owner`; refused for a pending, suspended or closed account                                                                                                                               |
| `InviteHouseholdMember`, `AcceptHouseholdInvitation`        | none                                                                            | `IDENTITY_INVITATIONS_UNAVAILABLE` before any read or write (OD-ID-002-01, OD-ID-003-01)                                                                                                                 |
| `GrantConsent`, `WithdrawConsent`                           | `runGrantConsent`, `runWithdrawConsent`                                         | the five FD-14 types, scope `homeowner_account`; a repeat is the only no-op (after the actor and subject rules are re-checked)                                                                           |
| `AcceptTerms`                                               | `runAcceptTerms`                                                                | `document_type` and `version` identifiers                                                                                                                                                                |
| `UpdateCommunicationPreference`                             | `runSetCommunicationPreference`                                                 | channel token; topic `marketing` only (D11)                                                                                                                                                              |
| `AssignRole`, `RevokeRole`                                  | `runAssignRole`, `runRevokeRole`                                                | role by key (`IDENTITY_ROLE_NOT_FOUND`); scope type must be the role's                                                                                                                                   |
| `GrantPropertyAccess`                                       | `runGrantPropertyAccess`                                                        | privileged user, or a system actor from `GRANT_PROPERTY_ACCESS_SYSTEM_ACTOR_KEYS` (empty); household grantee only, a user grantee is `IDENTITY_REQUEST_INVALID` until the user-grant wave (ADR-0012 R14) |
| `RevokePropertyAccess`                                      | `runRevokePropertyAccess`                                                       | unknown grant `IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND`                                                                                                                                                 |

Every other `alreadyInState` refusal answers its FIX-ID-003 code. `IDENTITY_USER_VERSION_CONFLICT`
becomes FIX-API-004's `VERSION_CONFLICT` with `details.current_version`; a household conflict met
inside a closure becomes `VERSION_CONFLICT` with the user version the client sent. The system-actor
key lists are empty: the provider-adapter requirement adds its key to `VerifyUser`'s and FIX-ID-004
its consumer's to `GrantPropertyAccess`'s, each with its registry entry. Tests pass a test-only
`systemActors: { registry, keys }` to the application factory, and the audit row is then recorded
with `recordAuditEvent`'s test-only `{ registry }` argument.

Queries read on their own transaction: `GetCurrentUserContext` (`{ registered: false }` for an
unmapped or erased principal; otherwise status, version, active households with their household
roles as opaque strings, and the effective permissions), `GetPermissions` (keys reached through
active `platform`-scope assignments and `RolePermission` and, since FIX-ID-005 D10, through the
user's active household roles and `household_role_permissions`, for navigation only; distinct,
bytewise order), `GetHousehold`, `ListHouseholdMembers` (active members),
`GetPropertyAccess`, `GetEffectiveConsent` (the five types, `NOT_GRANTED` without a record) and
`GetCommunicationPreferences`. Nothing caches an access, role or consent answer.

**Permissions** (D2; ADR-0012 R11, R16 to R18) are declared in the module of their operation with
`declareIdentityPermission`, owner `customer-identity`, and listed in `IDENTITY_PERMISSIONS`; the
`identity-application-migration` suite holds each equal to its `identity.permissions` row. `account.close` and
`consent.withdraw` carry the R18 mark, `user.close` does not. The table, with intended holders, is
in section 1.2.2 of the plan record and in the requirement's Authorization section; FIX-ID-005
links roles to them. Registration and `account.read` carry the `ownContext` mark (FIX-ID-005 D3):
the `Authorizer` allows them to every authenticated principal, mapped or not.

**Authorization (FIX-ID-005;** record `docs/implementation/FIX-ID-005-plan.md`**).**
`createCustomerIdentityAuthorizer({ database, telemetry })` on `.` is the platform `Authorizer`
port's implementation, named `customer-identity`, composed by `apps/api` in place of
`DENY_ALL_AUTHORIZER`. Each decision opens one read transaction and reads current rows only (no
cache): the principal through `AuthIdentityReference` (unmapped or erased: only the own-context
keys); the permission row (none: deny); account status (`CLOSED`: own context only; `SUSPENDED`:
own context and the R18 recovery keys only); then the resource: a key with no resource type is
allowed on no resource or the user's own id when an active `platform`-scope assignment links it;
a resource-bound key needs a resource of its type and is allowed through a `platform`-scope `staff`
role (R17 (b); the former withholding of seven property write keys, FIX-SEC-004 HIGH review M-C,
was retired by grant-aware authorisation, ADR-0012 note of 2026-11-09) or, for `household` and `property`,
through the user's active membership and the household role's links in
`identity.household_role_permissions` (R17 (a); a property through an active household grant). The
relationship is tried first and the allow **names the grant that allowed** (`allowedBy`: role key, role
kind, scope type), so the staff factor and session rules follow a staff grant on any route. A `market` assignment, an `organization` assignment for a key that is not of resource type
`organization` (see "Organizations" below), a grant to a user directly and a
`customer` role's link to a resource-bound key grant nothing. A failure is thrown as
`AUTH_AUTHORIZER_UNAVAILABLE` (503). It records `identity.authorization.decisions` (`permission`,
`result`) and `identity.authorization.duration_ms`; a request marked `purpose: 'visibility'` (the
`apps/api` 404-rule probes) is counted on `identity.authorization.visibility_checks` instead, so a
probe never shows as a decision (review R2). The matrix is migration `0019` and the plan's
section 1.2.1; `platform_admin` holds no household key in Wave 1 (OD-ID-005-02).
`RegisterUser` assigns the `homeowner` role in `platform` scope in the same transaction
(OD-ID-002-03), audited with the registered system actor `customer-identity.registration`, and
appends `USER_REGISTERED` (the user as actor) and `ROLE_ASSIGNED` (the registration actor) through
the outbox in the same transaction (FIX-ID-004 D6). Since FIX-ENG-008 Part B it accepts an
optional opaque `referral_reference` (a query parameter of the route), checks its shape only and
carries it in the payload of `USER_REGISTERED` version 2 and nowhere else: no column, no audit
detail, no log line; a value of the wrong shape is treated exactly as none. The facade
query `isSoleActivePlatformHolder(userId, permissionKey)` answers whether the user is the only
`ACTIVE` holder of a platform-scope permission (ADR-0010 PE-19), naming no role.

**Entry points.** `.` (`src/contracts/public.ts`) is the cross-domain facade:
`createCustomerIdentityFacade({ database })` with `resolveActor(provider, subject)`,
`getPropertyAccess(userId)`, `getEffectiveConsent(userId)` and `isSoleActivePlatformHolder(userId,
permissionKey)` (FIX-ID-005), each on its own transaction; it
imports no `Transaction` and names no role key (`ARCH_FACADE_TRANSACTION`, `ARCH_FACADE_ROLE_KEY`).
`./application` (`src/contracts/application.ts`) is the composition-root entry, importable only
from `apps/*/src` (`ARCH_DOMAIN_APPLICATION_IMPORT`):
`createCustomerIdentityApplication({ database, logger, telemetry })` returns `commands` (each
`(tx, input)`), `queries` and `resources.propertyAccessGrantHolder` (the revoke route's resource
lookup: the holding household, `undefined` for an unknown grant so that no 404 precedes
authorisation), and the entry exports the permissions, DTO types and `IDENTITY_ERRORS`. Owner-visible as
OD-ID-002-04.

**Observability** (D14): one domain log line per command (`domain`, `operation`,
`aggregate_type`, `aggregate_id`, `result`, `error_code`) through the logger port, and the counter
`identity.commands` (labels `operation`, `result`, `error_code`, `consent_type`) through the
telemetry port; no personal data, no provider subject.

## Events and consumers (FIX-ID-004)

Every FIX-ID-002 command appends its events through the required outbox in the command transaction
(promotions and disabled preferences are their own events). Two consumers run in the worker, each as a
registered system actor: `customer-identity.property-created` (calls `GrantPropertyAccess` for the
household in the payload; a system grant respects an earlier decision on the same home) and `customer-identity.account-deleted` (hold query through a declared port,
then the erase operation; a failed or active hold means no deletion). `AccountDeletionWorkflow`
publishes `USER_DELETION_DUE` only once the delay of OD-0011-2 is decided; until then it publishes nothing.
Latent follow-up under OD-0011-2: a held user stays closed, unerased and due, so it is selected on every
run; 100 or more held users (`ACCOUNT_DELETION_BATCH`, a code constant) would starve those behind them.
The production predicate must decide how held users leave the batch; nothing publishes today.

## Privacy controls, Part A (FIX-ID-006)

`RequestAccountDeletion`, `CancelAccountDeletion` (commands, no body) and `GetAccountDeletionStatus`, `GetConsentHistory` (queries) over `identity.deletion_requests` (migration `0049`): states `REQUESTED`, `CANCELLED`, `DUE`, `HELD`, `COMPLETED`; Part A moves `REQUESTED` to `CANCELLED` (the user) or `DUE` (the workflow). Closing an account opens a request too (origin `CLOSURE`; counsel round 14); `account.deletion.request`, `.cancel` and `.read` are own-context keys so a closed holder can see, cancel and re-request (the account stays closed). A request erases nothing and an explicit request does not close the account. `AccountDeletionWorkflow` selects only a closed, not-erased user with an open `REQUESTED` request past the delay; the delay is the governed placeholder `OD-0011-2`, so nothing is due in any real environment. `POST /me/close` and `POST /me/deletion-request` need a sign-in within 15 minutes (ADR-0014). Events `ACCOUNT_DELETION_REQUESTED` and `ACCOUNT_DELETION_CANCELLED` carry ids and an instant only. Parts B (the ADR-0017 intent protocol for the erasure) and C (the export) are planned in `docs/implementation/FIX-ID-006-plan.md`.

## Account erasure under ADR-0017 (FIX-ID-006 Part B)

`USER_DELETION_DUE` (published by `AccountDeletionWorkflow` for a `DUE` request) is consumed by `customer-identity.deletion-due`, which records one intent in `identity.deletion_intents` (migration `0050`) and publishes `ACCOUNT_ERASURE_REQUESTED`. Trust & Risk's `trust-risk.identity-deletion-requested` and sweep decide (the veto window `trust-risk.deletion-veto-window` is enforced there, never here); `customer-identity.deletion-cleared`, `.deletion-vetoed` and `.deletion-reopened` apply the answer to the intent and move the request (`HELD` on a veto, back to `DUE` on a re-open). `runErasureHardDeletePass` (`customer-identity.hard-delete`, exposed on the worker object, scheduled by no composition) erases only a cleared intent past its window through `EraseUserPersonalData`, then marks the intent `DELETED` and the request `COMPLETED`. Since FIX-ID-008 the erasure transaction also deletes the person's HTTP idempotency records through `forgetHttpRecordsOf` of `@fixora/platform-idempotency` (G-ID-008-1), with the identity references read before the erase. The old consumer that asked a hold port then erased is retired; `createCustomerIdentityWorker` still accepts and ignores `retentionHolds`.

## Privacy export (FIX-ID-006 Part C)

`RequestDataExport`, `IssueExportDownloadLink` and `GetPrivacyExportStatus` over `identity.export_requests` (migration `0051`; states `REQUESTED`, `PREPARING`, `READY`, `FAILED`, `EXPIRED`). The request publishes `PRIVACY_EXPORT_REQUESTED`; Home Intelligence and Diagnosis & AI write their own sections as private objects; `PrivacyExportPreparation` assembles one zip (sections plus `index.json`) only when every section exists, so an export is COMPLETE or FAILED, never partial; `PRIVACY_EXPORT_READY` is the hook for the Wave 7 notification. The three permissions are own-context keys. Without a composed export storage the application answers `IDENTITY_EXPORT_UNAVAILABLE` and writes nothing. See `docs/runbooks/account-erasure.md`.

## Errors

`src/domain/errors/identity-errors.ts` (`IDENTITY_ERRORS`): `IDENTITY_ALREADY_MAPPED`,
`IDENTITY_USER_ERASED`, `IDENTITY_USER_NOT_FOUND`, `IDENTITY_HOUSEHOLD_NOT_FOUND`,
`IDENTITY_USER_VERSION_CONFLICT` and `IDENTITY_HOUSEHOLD_VERSION_CONFLICT` (with
`details.current_version`), and `IDENTITY_WRITE_REJECTED` (500) for a write PostgreSQL refuses
unexpectedly, with the FIX-DATA-003 error and its constraint name on `cause`. No raw `DATABASE_*`
code of a rejected write leaves the domain; availability and serialization failures keep their
FIX-DATA-003 codes, because they concern the whole unit of work. FIX-ID-002 lists the codes in the
API contract. Programming errors (a malformed id, key, status or identity) are `TypeError`s before
any statement, and no message repeats a value. FIX-ID-003 adds `IDENTITY_TRANSITION_NOT_ALLOWED`
(409), `IDENTITY_ACCOUNT_RESTRICTED`, `IDENTITY_HOUSEHOLD_OWNER_REQUIRED`, `IDENTITY_ALREADY_MEMBER`,
`IDENTITY_INVITATION_NOT_VALID`, `IDENTITY_MARKETING_CONSENT_REQUIRED` (422),
`IDENTITY_INVITATION_NOT_EXPIRED` (409), `IDENTITY_ROLE_SCOPE_NOT_ALLOWED`,
`IDENTITY_REASON_REQUIRED` (422, validation) and `IDENTITY_STATE_INVALID` (500), owner `FIX-ID-003`.
FIX-ID-002 adds `IDENTITY_REQUEST_INVALID` (VALIDATION 400), `IDENTITY_INVITATIONS_UNAVAILABLE`
(CONFLICT 422), `IDENTITY_ROLE_NOT_FOUND` (VALIDATION 422) and
`IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND` (NOT_FOUND 404), owner `FIX-ID-002`.

## Tests

```bash
pnpm --filter @fixora/domain-customer-identity test              # unit: vocabularies, consent rule, errors, state machines, guards
DATABASE_URL=postgres://... pnpm --filter @fixora/domain-customer-identity test:integration
```

The integration suites follow the repository test pattern of `domains/README.md` ("Repository
tests"): `schema` (AC-02), `seeds` (read-only; AC-05, AC-06), one suite per repository, and
`erase` (AC-11); FIX-ID-003 adds `invariants-schema` (the backstop by direct SQL) and one suite per
runner module (`account-`, `consent-`, `household-` and `access-transitions`). Races run behind the
barrier of `identity.test-support.ts`. FIX-ID-002 adds the application unit suites
(`command-support`, `commands` over a fake store, `queries` over a fake database) and four
integration suites through the application (`registration`, `account`, `consents`, `access`),
each command run through `recordTransactionWrites` with `assertSingleDomainWrites(…, { domain:
'identity' })` (ADR-0011 T1), plus the AC-16 check in `identity-application-migration`. The same commands
are proven through HTTP by the `apps/api` suites `identity-registration`, `identity-account`,
`identity-access` and `identity-failures` (`createApiServer`, the fake provider, a fake authoriser
and the AC-09 reading authoriser; every response checked against its OpenAPI schema), which assert
T1 on what each request committed, idempotency rows included.

## Organizations: membership, partner roles and invitations (FIX-ID-007)

The organization of ADR-0012 R8 is a contractor company of Marketplace Supply: its id is
`supply.contractors.id`, held here as an opaque uuid with no foreign key and no read of `supply`
(R9 amendment of 2026-11-07, mechanism (a)). Migration `0030` adds `organization_memberships`,
`organization_invitations`, the partner roles `technician` and `contractor_admin` (kind `partner`,
scope `organization`), six permissions and the triggers that hold the rules at the database.
`docs/implementation/FIX-ID-007-plan.md` is the record.

- **Authorizer.** A permission of resource type `organization` is decided from the request's
  `organizationId`, which the route confirmed through the Supply facade: none, malformed or
  contradicted by a resource denies; platform staff holding the key are allowed (R17 (b)); anyone
  else needs an active membership in exactly that organization and an active role assignment there
  that holds the key. A removed member is refused on the next request; nothing is cached.
- **Commands.** `InviteToOrganization`, `AcceptOrganizationInvitation`,
  `RevokeOrganizationInvitation`, `RemoveOrganizationMember`, `ChangeOrganizationMemberRoles`
  (FIX-CON-011: sets a member's partner roles; several `contractor_admin` users are allowed since
  migration `0040`, and the last one is never demoted or removed); `AssignRole` and `RevokeRole` accept an
  `organization` scope for these roles; `CloseAccount` ends the user's organization roles,
  memberships and pending invitations in its transaction. Queries: `GetOrganizationMemberships`
  (own), `ListOrganizationMembers`.
- **Invitations (OD-W3-14 option A).** The inviter receives a one-time link in the first answer
  only. Only the SHA-256 of its 256-bit secret is stored; the secret is in no row, event, audit
  record, log line or error, and an idempotent replay carries none. A wrong, malformed, used,
  expired or revoked secret is one refusal, `IDENTITY_INVITATION_NOT_VALID`.
- **Lifetime (OD-W3-08, undecided).** `organizationInvitationLifetimeMs` has no default: unset,
  creating an invitation fails closed with `IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE` before
  anything is read or written, and the worker composes no `ExpireOrganizationInvitations` job.
- **Administrators (decided 2026-11-08, migration `0040`).** An organization may have several
  `contractor_admin` users. At least one always remains: the database never revokes an active
  administrator assignment while no other active one exists, unless its holder's account is
  `CLOSED` (`organization_admin_last_check`), and `RemoveOrganizationMember` and
  `ChangeOrganizationMemberRoles` refuse the same case with `IDENTITY_ORGANIZATION_ADMIN_REQUIRED`.
  The rule counts assignments, not account status (see the FIX-CON-011 plan, G-1).
- **A role change names what it was based on.** `ChangeOrganizationMemberRoles` with
  `expected_role_keys` is made only while the member holds exactly those roles, else
  `IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED`. The field is optional until the first Production
  release (FIX-CON-011 plan, G-5).
- **Facade.** `getOrganizationMemberships(userId)` returns organization ids only (no role key) for
  the port FIX-SUP-002 declares.

## Boundary

- The public surface is the exports map only: `@fixora/domain-customer-identity` resolves to
  `src/contracts/public.ts`, `@fixora/domain-customer-identity/events` to
  `src/contracts/events.ts` and, for composition roots only,
  `@fixora/domain-customer-identity/application` to `src/contracts/application.ts`. The `domain/`, `application/` and `infrastructure/` layers are
  internal and cannot be imported by another package; no public contract accepts or returns a
  `Transaction` (ADR-0011 T2).
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3; ADR-0011).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/node.json` since FIX-ID-001 (the repositories run on the
  Node.js runtime through `@fixora/platform-database`).
- Repositories name only `identity.*` tables. Outbox, audit and idempotency rows are written by
  their platform packages through the same `Transaction`. Other domains never write the `identity`
  schema, and this domain never writes theirs; Operations never edits `identity` tables directly
  (specification section 20).
