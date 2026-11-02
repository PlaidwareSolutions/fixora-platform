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
FIX-ID-005's. `apps/api` keeps composing `DENY_ALL_AUTHORIZER`. Record:
`docs/implementation/FIX-ID-001-plan.md`.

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
- **Erasure** (D10; FD-14 statements 2 and 3). `erasePersonalData` locks the user row `FOR UPDATE`,
  deletes the profile, the identity references and the communication preferences, and keeps the
  User row as an anonymous id with `erased_at` set; consent and terms history, memberships, grants
  and assignments stay as references to it, and no statement leaves `identity`, so audit rows are
  untouched. Erasure is final: every personal-data write (`addIdentityReference`, `ensureProfile`,
  `setCommunicationPreference`, `saveAccount`) locks the row `FOR SHARE` or carries the version the
  erase incremented, and is refused (`IDENTITY_USER_ERASED`). Only the FIX-ID-004 deletion path
  calls it, once OD-0011-2 is decided; `CloseAccount` never does (ADR-0011).
- **Effective consent** (D8). Per `(user, consent type, scope, household)`, the status of the
  record with the highest `seq`; `effectiveAt` is the stated business time and never decides the
  order; no record is `NOT_GRANTED`; a record on one scope or household never counts for another.
  The five consent types are the FD-14 keys `media_capture`, `audio_narration`,
  `ai_training_evaluation`, `marketing` and `waitlist`, stored as keys only.
- **Roles** (ADR-0012 R8 to R20). Seeded: `homeowner` (`customer`, `platform`) and
  `platform_admin` (`staff`, `platform`) with no permission link, and the household roles `owner`
  and `member`, which are never Role rows. Role keys are data, never exported constants (R10).
- **Expected duplicates are outcomes** (D11): `addMember`, `grantAccess` and `assignRole` return
  `already-active` with the existing id, and two concurrent calls both commit with one active row.

## Errors

`src/domain/errors/identity-errors.ts` (`IDENTITY_ERRORS`): `IDENTITY_ALREADY_MAPPED`,
`IDENTITY_USER_ERASED`, `IDENTITY_USER_NOT_FOUND`, `IDENTITY_HOUSEHOLD_NOT_FOUND`,
`IDENTITY_USER_VERSION_CONFLICT` and `IDENTITY_HOUSEHOLD_VERSION_CONFLICT` (with
`details.current_version`), and `IDENTITY_WRITE_REJECTED` (500) for a write PostgreSQL refuses
unexpectedly, with the FIX-DATA-003 error and its constraint name on `cause`. No raw `DATABASE_*`
code of a rejected write leaves the domain; availability and serialization failures keep their
FIX-DATA-003 codes, because they concern the whole unit of work. FIX-ID-002 lists the codes in the
API contract. Programming errors (a malformed id, key, status or identity) are `TypeError`s before
any statement, and no message repeats a value.

## Tests

```bash
pnpm --filter @fixora/domain-customer-identity test              # unit: vocabularies, consent rule, errors
DATABASE_URL=postgres://... pnpm --filter @fixora/domain-customer-identity test:integration
```

The integration suites follow the repository test pattern of `domains/README.md` ("Repository
tests"): `schema` (AC-02), `seeds` (read-only; AC-05, AC-06), one suite per repository, and
`erase` (AC-11). Races run behind the barrier of `identity.test-support.ts`.

## Boundary

- The public surface is the exports map only: `@fixora/domain-customer-identity` resolves to
  `src/contracts/public.ts` and `@fixora/domain-customer-identity/events` to
  `src/contracts/events.ts`. The `domain/`, `application/` and `infrastructure/` layers are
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
