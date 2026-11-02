# FIX-ID-003 - Customer & Identity: state-machine and invariant enforcement

**Status:** READY  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 05 of 21  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** none  
**Client applications:** none directly; the Homeowner app sees the results through FIX-ID-002 error codes  
**Dependencies:** FIX-ID-001  
**Required reading:** Customer & Identity Domain Specification sections 5, 6, 13, 17 and 22 (`docs/04-domains/01-customer-identity.md`), Architecture Constitution sections 5, 10 and 29, FD-14 statements 1 to 3 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`), ADR-0012 R13 and R14, the FIX-ID-001 implementation record

## Business Objective

Make the Customer & Identity state machines and invariants impossible to bypass. Every transition the specification names has one explicit domain operation and a test. Every invalid transition is refused with a stable code, and controllers never set a status field (specification section 5).

FIX-ID-002 calls these operations from its commands; it does not re-implement them.

## User / Actor

- No end user acts directly. The callers are the FIX-ID-002 command handlers and the FIX-ID-004 consumers.
- The rules apply whatever the actor type (`user` or `system`, ADR-0012 R2).

## Preconditions

- FIX-ID-001 is DONE: the aggregates, repositories and closed status sets exist.
- The Wave 1 entry gates hold.

## Trigger

The requirement reaches sequence position 05 and FIX-ID-001 is DONE on `main`.

## Primary Flow

1. For each state machine below, implement one pure domain function per transition. It takes the aggregate state and the transition input, and returns the new state or a stable refusal.
2. Implement the invariant guards of specification section 6 as domain functions that commands call before they mutate.
3. Back the invariants that a database can hold with constraints or triggers in the `identity` schema (expand-only migrations under the FIX-ID-001 layout).
4. Declare the stable error codes with `defineError` (owner `customer-identity`).
5. Test every allowed transition, every refused transition and every invariant.

## Alternative Flows

- **A transition the specification does not name is needed by a later flow** (for example reinstating a suspended account, or removing a household member). It is not added here. The plan raises a specification amendment, and the transition stays refused until the amendment is accepted.
- **ADR-0012 OD-0012-1 not yet recorded.** The household-role invariants are written against the roles OD-0012-1 approves. Until then, the "at least one owner" invariant and the role checks are built behind the closed household-role set, which is empty, so no membership can be created. This blocks household creation in FIX-ID-002, which is visible and intended.

## Failure Flows

- An invalid transition returns a stable refusal (for example `IDENTITY_TRANSITION_NOT_ALLOWED`, with the current state in `details`). Nothing is written.
- A database-level guard (constraint or trigger) that fires is translated by the repository into the same domain code, never surfaced as `DATABASE_*`.
- An aggregate loaded with an unknown status value fails closed as an internal error. It is never treated as a valid state.

## Owned / Referenced Entities

Owned (schema `identity`): `User`, `Household`, `HouseholdMember`, household invitations, `Consent`, `TermsAcceptance`, `PropertyAccessGrant`, role assignments.

Referenced: none.

## State Transitions

From specification section 5. Allowed transitions only; anything else is refused.

| Machine | From | To | Operation |
| --- | --- | --- | --- |
| Account | `PENDING_VERIFICATION` | `ACTIVE` | `VerifyUser` |
| Account | `ACTIVE` | `SUSPENDED` | `SuspendUser` |
| Account | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED` | `CLOSED` | `CloseAccount` |
| Household invitation | `CREATED` | `SENT` | the delivery step (see Open Decisions) |
| Household invitation | `SENT` | `ACCEPTED` | `AcceptHouseholdInvitation` |
| Household invitation | `SENT` | `EXPIRED` | `ExpireHouseholdInvitations` |
| Household invitation | `CREATED`, `SENT` | `REVOKED` | revocation by the household |
| Consent (per user and type) | `NOT_GRANTED`, `WITHDRAWN` | `GRANTED` | `GrantConsent` |
| Consent (per user and type) | `GRANTED` | `WITHDRAWN` | `WithdrawConsent` |
| Property access grant | (none) | granted | `GrantPropertyAccess` |
| Property access grant | granted | revoked | `RevokePropertyAccess` |
| Role assignment | (none) | assigned | `AssignRole` |
| Role assignment | assigned | revoked | `RevokeRole` |

Readings recorded in the plan, because the section 5 diagram is not explicit:

- `CLOSED` is reachable from every non-closed account state. FD-14 statement 2 gives a homeowner account deletion, and invariant 5 allows privacy flows for a suspended account. `CLOSED` is terminal.
- `SUSPENDED -> ACTIVE` is not in the specification and has no command. It is refused.
- A consent grant after a withdrawal appends a new `GRANTED` record. No record is ever rewritten ("Each change appends history; it does not rewrite the past").
- Revoking a `CREATED` invitation is the reading of the diagram's branches; expiry applies to `SENT` only.

## Business Rules / Invariants

Specification section 6, each with a guard and a test:

1. One internal User may map to several provider identities; the internal id stays canonical. A mapping is never moved from one User to another.
2. Property access is explicit. A grant names the household or user and the property id; possession of a property id grants nothing.
3. Consent history is append-only, and effective consent is the latest record per user and type. Each of the four FD-14 statement 1 consents is granted and withdrawn on its own; a waitlist consent type joins them once OD-0011-3 is decided. Withdrawing one never changes another, and none is implied by terms acceptance.
4. A communication preference cannot broaden legal consent. A marketing channel cannot be enabled unless marketing consent is effective, and withdrawing marketing consent disables every marketing channel in the same transaction.
5. A `SUSPENDED` or `CLOSED` account cannot perform protected mutations. The approved exceptions are `CloseAccount` from `SUSPENDED` and consent withdrawal. Withdrawal must stay possible; the plan records this reading for counsel review under FD-14 F-1.
6. Role and permission checks are server-side only. Nothing here reads a client value.

Also enforced:

- A household always has at least one member holding the owner household role, if ADR-0012 OD-0012-1 approves that rule, together with what happens when the last owner closes their account.
- An invitation is accepted at most once, and only by an authenticated User who is not already an active member of that household.
- A role assignment grants nothing outside its scope id (ADR-0012 R8). An `organization`-scoped assignment is refused while `OrganizationMembership` does not exist (R8).
- No household role implies payment authority (R15).
- Closing an account erases nothing. A `CLOSED` account keeps its `AuthIdentityReference` and profile until the account-deletion path of FIX-ID-004 erases them, and that path deletes nothing until OD-0011-2 is decided (ADR-0011, "Account closure" and "Account deletion"). After erasure the User row stays as an anonymous identifier (FD-14 statement 3).

## Policy Decisions

None declared. Every rule here is structural. If a later business rule needs a threshold (for example an invitation validity period), it comes from a decided value, never a constant chosen here.

## Authorization

- **Actor:** not applicable. Domain functions do not authorise; authorisation happens at the API edge before the command (ADR-0011 S5; FIX-ID-002 and FIX-ID-005).
- **Permission:** none declared.
- **Resource relationship:** the invariants check membership and grant relationships as data, for example "already a member".
- **Negative cases:** the invariant tests are the negative cases of this layer.

## API Contracts

- **Method/path:** none.
- **Request / Response:** not applicable.
- **Errors:** the domain error codes declared here are the ones FIX-ID-002 maps to HTTP (409 for a refused transition or a version conflict, 422 for an invariant violation, or the plan's choice per API & Contract Specification section 6). They are added to the error catalog that the OpenAPI contract publishes when FIX-ID-002 exposes them.
- **Idempotency:** not applicable.
- **Expected version/concurrency:** see Concurrency.

## Events Published

- **Event:** none. Each transition returns enough data for FIX-ID-004 to build its event payload.
- **Version / Payload / Outbox required:** not applicable.

## Events Consumed

- **Event:** none.
- **Consumer behavior / Dedupe:** not applicable.

## Background Jobs

- **Job:** none. The `SENT -> EXPIRED` transition is the domain function the FIX-ID-002 job calls.
- **Queue / Retry / Timeout / Dead-letter/Ops:** not applicable.

## Data Changes

- **Owner schema:** `identity`.
- **Tables:** no new table.
- **Migration:** constraints and triggers only, expand-only:
  - partial unique indexes (one pending or sent invitation per invitee and household; one active grant per grantee and property; one active assignment per user, role and scope);
  - the append-only triggers if FIX-ID-001 did not already add them.
- **Indexes:** the partial unique indexes above.
- **Backfill:** none.
- **Retention/classification:** unchanged from FIX-ID-001.

## R2 Objects

- **Prefix / Classification / Upload/read authorization / Retention:** none.

## Redis Usage

- **Queue/cache/lock only:** none.
- **TTL:** not applicable.
- **Authoritative? MUST be no.** Nothing is stored in Redis.

## Idempotency

- Transitions are written so that a repeated identical request is recognisable. For example, granting a consent that is already effective is a no-op result, not a duplicate record.
- FIX-ID-002 decides whether such a request returns the prior result or a refusal; the domain function returns a distinct "already in state" outcome either way.

## Concurrency

- Transitions on the Account and Household aggregates run under the aggregate `version`, so a concurrent transition loses with a version conflict and writes nothing.
- Consent and grant streams rely on the partial unique indexes, so two concurrent identical grants produce one record.
- Integration tests run each race with two connections.

## Audit Requirements

None written here. Each transition returns the before and after summaries, with no personal data, that the FIX-ID-002 command records with `recordAuditEvent`.

## Observability

- **Logs:** none from domain functions. A refusal reaches the request log line as its stable `error_code`.
- **Metrics:** none new.
- **Trace/correlation:** unchanged.
- **Business health:** refused-transition counts become visible through the request log `error_code` once FIX-ID-002 exposes the commands.

## Security / Privacy

- Fail closed: an unknown state, an unknown consent type or an unknown role is refused, never defaulted.
- Refusal details carry state names and identifiers only, never personal data.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

None needed. No automation is introduced. A state that only an operator can resolve (for example a suspended account) is changed through the approved commands of FIX-ID-002, never by a direct table edit.

## Feature Flags

None.

## Acceptance Criteria

- [ ] AC-01: Every allowed transition in the table above has one domain function and a passing unit test. Every pair of states not in the table is refused with the stable transition code (generated table test).
- [ ] AC-02: `CLOSED` is terminal: every operation on a closed account is refused.
- [ ] AC-03: Each of the four FD-14 statement 1 consents is granted and withdrawn independently. Withdrawing one leaves the others unchanged, and accepting terms grants none of them. A waitlist consent type is added additively once OD-0011-3 is decided.
- [ ] AC-04: A re-grant after withdrawal appends a new record, and the earlier records are unchanged (integration test reading the history).
- [ ] AC-05: Enabling a marketing channel without effective marketing consent is refused. Withdrawing marketing consent disables every marketing channel in the same transaction (invariant 4).
- [ ] AC-06: A `SUSPENDED` account is refused every protected mutation except `CloseAccount` and consent withdrawal (invariant 5).
- [ ] AC-07: `CloseAccount` removes no `AuthIdentityReference`, profile or audit row (integration test); only the FIX-ID-004 deletion path calls the FIX-ID-001 erase operation.
- [ ] AC-08: An invitation cannot be accepted twice, cannot be accepted after `EXPIRED` or `REVOKED`, and cannot be accepted by a User who is already an active member.
- [ ] AC-09: An `organization`-scoped role assignment is refused. A `market`-scoped assignment without a scope id is refused.
- [ ] AC-10: Two concurrent transitions of one Account at the same version: exactly one commits (integration test).
- [ ] AC-11: Two concurrent identical consent grants produce one effective record (integration test).
- [ ] AC-12: The household-owner invariant is enforced exactly as ADR-0012 OD-0012-1 records it. If OD-0012-1 is not recorded, the requirement report says so and the invariant is pending.

## Unit Tests

- The transition table, generated over every machine's state pairs.
- Each invariant guard with its allowed and refused inputs.
- Error definitions: code, category, status and retryability.

## Integration Tests

- Database constraints and triggers: append-only refusal and the partial unique indexes.
- The concurrency races of AC-10 and AC-11 on two connections.

## Contract Tests

None. The error codes enter the OpenAPI contract with FIX-ID-002.

## E2E Tests

None.

## Failure Tests

- A row with an unknown status value loaded from the database fails closed.
- A constraint violation is translated to the domain code and the transaction rolls back.

## Out of Scope

- Commands, routes and the API mapping of codes (FIX-ID-002).
- Events (FIX-ID-004).
- Authorisation (FIX-ID-005).
- Reinstating a suspended account, removing a household member, and organization memberships: none has a command in the specification.
- Invitation delivery (Engagement domain, not in Wave 1).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0012-1 | Household roles, the several-owners rule and the last owner's account closure | Founder | AC-12 and household creation in FIX-ID-002 |
| OD-0011-3 | Which consent covers keeping waitlist details | Founder | The waitlist consent type; nothing else here |
| OD-0011-2 | When deletion follows a deletion request or closure, and whether `CloseAccount` counts as one | Founder | Nothing here; closure stays a state change |
| OD-ID-003-01 | What marks an invitation `SENT` in Wave 1, while no messaging channel exists (the Engagement domain and a messaging vendor arrive later) | Founder | The `CREATED -> SENT` transition and therefore acceptance in FIX-ID-002 |
| OD-ID-003-02 | A reinstatement transition (`SUSPENDED -> ACTIVE`) and member removal: specification amendments | Specification owner, founder approval | Nothing in Wave 1 |
| FD-14 F-1 | Counsel review, including whether consent withdrawal must stay open to suspended accounts | Founder with counsel | Nothing; due before beta |

## Definition of Done

- [ ] Architecture rules satisfied (domain functions are pure; no import outside the domain and `platform` abstractions).
- [ ] Migrations tested (`pnpm db:validate`; constraint integration tests).
- [ ] Contracts updated (error definitions; no event or OpenAPI change here).
- [ ] Tests pass (all root commands of operating model section 4 at the PR head).
- [ ] Observability added (refusals carry stable codes for the request log).
- [ ] Failure/Ops behavior implemented (failure tests above).
- [ ] Docs updated (domain README: state machines, invariants and the readings recorded in the plan).
