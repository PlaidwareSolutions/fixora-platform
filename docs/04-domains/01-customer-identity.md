# FIXORA
# Domain 1: Customer & Identity
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own people, households, memberships, access relationships, consent, preferences, roles and Fixora's mapping to the external authentication provider.

**Owning PostgreSQL schema:** `identity`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `identity` tables directly.

# 2. Responsibilities

The domain MUST:

- Maintain authoritative state for the entities listed below.
- Expose explicit commands and queries.
- Validate actor authorization and domain invariants.
- Invoke versioned policy where policy applies.
- Write canonical events through the transactional outbox for material state changes.
- Generate audit records for sensitive/manual/high-impact actions.
- Remain independent of client technology.
- Support later service extraction without redefining ownership.

# 3. Owned Entities

| Entity | Schema | Ownership |
|---|---|---|
| `User` | `identity` | Authoritative domain entity |
| `UserProfile` | `identity` | Authoritative domain entity |
| `Household` | `identity` | Authoritative domain entity |
| `HouseholdMember` | `identity` | Authoritative domain entity |
| `HouseholdRole` | `identity` | Authoritative domain entity |
| `PropertyAccessGrant` | `identity` | Authoritative domain entity |
| `OrganizationMembership` | `identity` | Authoritative domain entity |
| `Role` | `identity` | Authoritative domain entity |
| `Permission` | `identity` | Authoritative domain entity |
| `RolePermission` | `identity` | Authoritative domain entity |
| `Consent` | `identity` | Authoritative domain entity |
| `TermsAcceptance` | `identity` | Authoritative domain entity |
| `CommunicationPreference` | `identity` | Authoritative domain entity |
| `EmergencyContact` | `identity` | Authoritative domain entity |
| `AuthIdentityReference` | `identity` | Authoritative domain entity |

The Data Architecture Specification defines exact columns, keys, indexes and cross-domain reference conventions.

# 4. Aggregate Guidance

Claude SHOULD organize repositories around transactional aggregates rather than one repository per table.

Guidance:

- Keep aggregate transactions inside this domain.
- Load only data required to enforce the command's invariants.
- Cross-domain context comes through public interfaces or approved projections.
- Do not construct distributed aggregates across schemas.
- Version concurrency-sensitive aggregates.

# 5. State Machines

```text
Account:
PENDING_VERIFICATION -> ACTIVE -> SUSPENDED -> CLOSED

Household invitation:
CREATED -> SENT -> ACCEPTED
                \-> EXPIRED
                \-> REVOKED

Consent:
NOT_GRANTED -> GRANTED -> WITHDRAWN
Each change appends history; it does not rewrite the past.
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. One internal User may map to provider identities but internal user ID remains canonical.
2. Property access is explicit through household/access relationships; possession of a property ID never grants access.
3. Consent history is append-oriented and effective consent is derived from current valid records.
4. Communication preference cannot broaden legal consent.
5. Suspended/closed accounts cannot perform protected mutations except approved recovery/privacy flows.
6. Role/permission checks are server-side; client role caches are non-authoritative.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `RegisterUser` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `VerifyUser` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateHousehold` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `InviteHouseholdMember` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AcceptHouseholdInvitation` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `GrantPropertyAccess` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RevokePropertyAccess` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `GrantConsent` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `WithdrawConsent` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AcceptTerms` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `UpdateCommunicationPreference` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SuspendUser` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CloseAccount` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AssignRole` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RevokeRole` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

Each command handler follows:

```text
authenticate actor
  -> authorize resource/action
  -> load aggregate
  -> validate expected version/idempotency
  -> evaluate applicable policy
  -> validate domain invariants
  -> mutate aggregate
  -> persist state + outbox in one transaction
  -> return stable result/error
```

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetCurrentUserContext` | Query | Authorized projection/aggregate read |
| `GetHousehold` | Query | Authorized projection/aggregate read |
| `ListHouseholdMembers` | Query | Authorized projection/aggregate read |
| `GetPropertyAccess` | Query | Authorized projection/aggregate read |
| `GetEffectiveConsent` | Query | Authorized projection/aggregate read |
| `GetCommunicationPreferences` | Query | Authorized projection/aggregate read |
| `GetPermissions` | Query | Authorized projection/aggregate read |
| `GetOrganizationMemberships` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `USER_REGISTERED` | v1 | Published after authoritative state change where applicable |
| `USER_VERIFIED` | v1 | Published after authoritative state change where applicable |
| `USER_SUSPENDED` | v1 | Published after authoritative state change where applicable |
| `USER_CLOSED` | v1 | Published after authoritative state change where applicable |
| `HOUSEHOLD_CREATED` | v1 | Published after authoritative state change where applicable |
| `HOUSEHOLD_MEMBER_INVITED` | v1 | Published after authoritative state change where applicable |
| `HOUSEHOLD_MEMBER_JOINED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_ACCESS_GRANTED` | v1 | Published after authoritative state change where applicable |
| `PROPERTY_ACCESS_REVOKED` | v1 | Published after authoritative state change where applicable |
| `CONSENT_GRANTED` | v1 | Published after authoritative state change where applicable |
| `CONSENT_WITHDRAWN` | v1 | Published after authoritative state change where applicable |
| `TERMS_ACCEPTED` | v1 | Published after authoritative state change where applicable |
| `COMMUNICATION_PREFERENCE_CHANGED` | v1 | Published after authoritative state change where applicable |
| `ROLE_ASSIGNED` | v1 | Published after authoritative state change where applicable |
| `ROLE_REVOKED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `PROPERTY_CREATED`
- `CONTRACTOR_CREATED`
- `TECHNICIAN_CREATED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Auth provider adapter for identity/session verification.
- Trust & Risk for policy-sensitive access decisions when required.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `identity`.

Rules:

- Repository implementations live inside this domain.
- Other domains do not import these repositories.
- Use globally unique IDs for externally referenced records.
- Add `created_at`, `updated_at` where appropriate.
- Use explicit business timestamps.
- Use immutable/version records for historically significant decisions.
- Avoid universal soft-delete.
- Cross-domain IDs are references, not ownership.
- Index state/time/foreign-reference fields used by operational queries.

# 13. Concurrency and Idempotency

Commands that can be retried externally MUST accept/use an idempotency key or stable operation ID.

Concurrency-sensitive transitions MUST use one or more of:

- Aggregate version check.
- Unique constraint.
- Row-level lock.
- Compare-and-set update.
- Idempotency record.

A retry MUST return the prior committed result where safe rather than duplicate side effects.

# 14. Policy Integration

Policy evaluation is explicit and versioned.

A policy decision record SHOULD retain:

```text
policy_name
policy_version
subject/context references
decision
reason_codes
evaluated_at
```

Domain code MUST NOT scatter business/risk thresholds as ungoverned constants.

# 15. Audit Requirements

Audit material actions including:

- Privileged/manual actions.
- State overrides.
- Approvals/rejections.
- Access/eligibility/financial/risk changes where relevant.
- Policy-driven blocks and exceptions.

Audit payloads summarize change without copying unnecessary sensitive content.

# 16. Background Jobs

- `ExpireHouseholdInvitations`
- `ReconcileAuthIdentityReferences`
- `PrivacyExportPreparation`
- `AccountDeletionWorkflow`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Fail closed for authentication, authorization, consent and access relationships.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

PII and access-control data are sensitive. Never expose provider secrets. Audit role changes, suspension, access grants/revocations, consent and terms.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=customer-identity
operation
request_id
correlation_id
causation_id
actor_id
market_id
aggregate_type
aggregate_id
duration_ms
result
error_code
```

Domain health metrics SHOULD include state-machine backlog, command failures, event/outbox lag and business exceptions.

# 20. Operations Integration

Automation failure that requires human resolution creates or links an `OpsCase`.

Operations may invoke approved commands but MUST NOT directly edit `identity` tables.

# 21. Client Mapping

The Homeowner, Technician, Operations, Contractor and Management clients consume this domain only through API/query contracts appropriate to their authorization.

No client receives repository or database semantics.

# 22. Testing Requirements

Minimum:

- State transition unit tests.
- Invariant tests.
- Authorization negative tests.
- Policy version tests.
- Idempotency tests.
- Concurrency tests for exclusive transitions.
- Repository integration tests.
- Outbox atomicity tests.
- Consumer duplicate-delivery tests.
- Failure/retry tests.
- API contract tests.

# 23. Service Extraction Readiness

Likely remains core longer. Extract only for independent security/compliance ownership, very large auth traffic, or regional identity requirements.

Before extraction, an ADR MUST show evidence for scale, isolation, security/compliance, team ownership, technology specialization, release independence, stable data boundary or regional need.

# 24. Claude Build Rules

Before changing this domain Claude MUST identify:

```text
aggregate
command/query
state transition
invariants
authorization
policy
persistence owner
sync dependencies
published events
consumed events
idempotency
audit
failure behavior
tests
```

Claude MUST NOT add a cross-domain repository import to make implementation easier.

# 25. Initial Definition of Done

The domain foundation is complete when:

1. Domain manifest exists.
2. Schema migrations exist.
3. Aggregate/repository interfaces exist.
4. Commands and queries use explicit DTOs.
5. State transitions are tested.
6. Canonical events are registered.
7. Outbox integration works.
8. Authorization/policy hooks exist.
9. Audit requirements are implemented.
10. Idempotency/concurrency behavior is tested.
11. Ops fallback exists for material automation failure.
12. Architecture dependency tests pass.

# Amendment 2026-11-02: `ReinstateUser`

**Approved by the founder on 2026-11-02** under open decision OD-ID-003-02 (founder decision round of 2026-11-02, recorded in PR #146). This amendment adds to sections 5, 7 and 9; the text above is unchanged and reads together with it.

- **Section 5, Account state machine.** A transition `SUSPENDED -> ACTIVE` is added. `CLOSED` stays terminal, and no other state reaches `ACTIVE` through it.
- **Section 7, Command contract.** `ReinstateUser` (Mutation) performs that transition. It may be invoked only by a user holding `platform_admin` (ADR-0012), requires a reason, is idempotent when externally retryable, and writes an audit record in the same transaction (sections 15 and 18: suspension changes are audited).
- **Section 9, Published canonical events.** `USER_REINSTATED` v1 is published after the transition, through the outbox, like `USER_SUSPENDED`.
- **Not added.** Removing a household member is not part of this amendment: the founder deferred it on 2026-11-02 to the wave that ships household invitations.
- **Requirements.** FIX-ID-003 implements the transition, FIX-ID-002 the command and route, FIX-ID-004 the event, and FIX-ID-005 its authorization (`platform_admin` only).

# Amendment 2026-11-02: `HouseholdInvitation` and `RoleAssignment`

**Approved by the founder on 2026-11-02** under open decision OD-ID-001-02 (FIX-ID-001 plan, decision D5, PR #152), consistent with ADR-0012. This amendment adds to section 3; the text above is unchanged and reads together with it.

- **Section 3, Owned entities.** Two authoritative domain entities are added, both in schema `identity`:
  - `HouseholdInvitation`: an invitation to join a household with a household role (ADR-0012 R13, R20). It is part of the Household aggregate, because the invitation state machine (section 5) and the invitation commands (section 7) operate on a household.
  - `RoleAssignment`: a `Role` assigned to a user with its scope (ADR-0012 R8), created by `AssignRole` and ended by `RevokeRole` (section 7). It is part of the Role catalog aggregate with `Role`, `Permission` and `RolePermission`; a unique index, not an aggregate version, prevents a duplicate active assignment.
- **Requirements.** FIX-ID-001 creates the tables, FIX-ID-002 the commands and FIX-ID-003 the invitation state machine and assignment invariants.

# Amendment 2026-11-03: Customer & Identity events

**Names fixed by the FIX-ID-004 plan (decision D2), under the requirement's step 10 and ADR-0011 ("Account deletion"), which delegate the names to that plan.** This amendment transcribes those names; it decides nothing new. It adds to sections 9, 10 and 16; the text above is unchanged and reads together with it.

- **Section 9, Published canonical events.** `HOUSEHOLD_OWNER_PROMOTED` v1 is published through the outbox for each member promoted to owner when a last owner closes their account (ADR-0012 R20).
- **Section 9, Published canonical events.** `USER_DELETION_DUE` v1 is published through the outbox by `AccountDeletionWorkflow` when a user's deletion has become due. It states a fact (deletion is due), not a command to other domains; the name is a recorded exception to the past-tense rule of the canonical event catalog, on the precedent of `MAINTENANCE_DUE`. While OD-0011-2 is open the workflow publishes nothing.
- **Section 10, Consumed events.** `USER_DELETION_DUE` is consumed by this domain (consumer `customer-identity.account-deleted`), which erases the user's personal data unless a retention hold applies (ADR-0011).
- **Section 16, Background jobs.** `AccountDeletionWorkflow` publishes `USER_DELETION_DUE`; its delay and selection predicate stay governed placeholders (OD-0011-2).
- **Requirements.** FIX-ID-004 registers the events and implements the publisher and the consumer.

# Amendment 2026-11-07: Organization membership, partner roles and invitations

**Recorded by the FIX-ID-007 plan under the founder's decisions of 2026-11-07 (round 6, item 4: OD-SUP-001-02 option A, OD-W3-07 default and OD-W3-14 option A; round 7, item 1: the catalog row) and ADR-0012 R8 and its R9 amendment of the same date.** The invitation lifetime (OD-W3-08) and whether an organization may have more than one `contractor_admin` user are not decided; this amendment decides neither. It adds to sections 3, 7, 8, 9 and 16; the text above is unchanged and reads together with it.

- **Section 3, Owned entities.** `OrganizationMembership` is built as a user, an organization id and a start and an end time (active while the end time is empty). The organization id is `supply.contractors.id`, held as an opaque uuid with no foreign key and no read of the `supply` schema (ADR-0012 R9 amendment). `OrganizationInvitation` is an authoritative entity of schema `identity` that this amendment adds: an invitation to join an organization in named partner roles, with the state machine of section 5 (created, sent, accepted, expired, revoked), a version, and an acceptance secret stored only as a hash. The manifest lists entities from the table above only; this entity joins that list when the table itself is amended.
- **Section 7, Command contract.** `InviteToOrganization` (Mutation) creates an invitation and returns its one-time link once, to the inviter, who sends it themselves (OD-W3-14 option A); it is refused with a stable code while the lifetime setting is unset. It is idempotent when externally retried and audited.
- **Section 7, Command contract.** `AcceptOrganizationInvitation` (Mutation) starts the membership and assigns the invited roles in one transaction; a wrong, used, expired or revoked link gives one indistinguishable refusal.
- **Section 7, Command contract.** `RevokeOrganizationInvitation` (Mutation) ends a pending invitation.
- **Section 7, Command contract.** `RemoveOrganizationMember` (Mutation) ends a membership and revokes the member's roles in that organization in one transaction; the last administrator is never removed or demoted.
- **Section 8, Query Contract.** `ListOrganizationMembers` (Query) returns an organization's active members and their role keys, authorized by organization scope. `GetOrganizationMemberships` (above) returns the acting user's own.
- **Section 9, Published canonical events.** `ORGANIZATION_MEMBERSHIP_STARTED` v1, published through the outbox when an invitation is accepted.
- **Section 9, Published canonical events.** `ORGANIZATION_MEMBERSHIP_ENDED` v1, published through the outbox when a member is removed or their account closes.
- **Section 9, Published canonical events.** `ORGANIZATION_INVITATION_CREATED` v1, published through the outbox with the roles and the expiry, never the link, the secret or its hash.
- **Section 9, Published canonical events.** `ORGANIZATION_INVITATION_ACCEPTED` v1, published through the outbox when the membership starts.
- **Section 16, Background jobs.** `ExpireOrganizationInvitations` moves `SENT` invitations past their expiry to `EXPIRED`; it is composed only once the lifetime setting exists.
- **Section 6, Invariants.** An `organization` role grants only while the user has an active membership there (ADR-0012 R8), a membership ends only after its organization roles, and, until the founder decides otherwise, an organization has at most one active `contractor_admin`, who is never revoked while their account is open. The names of the four events and the shape of the invitation are engineering choices of the FIX-ID-007 plan, open to correction by the lead.
- **Requirements.** FIX-ID-007 implements all of the above; FIX-SUP-002 reads membership through the facade `GetOrganizationMemberships`; FIX-SUP-004 decides whether the closure of a contractor ends memberships by an event.

# Amendment 2026-11-09: Changing an organization member's roles and several administrators (FIX-CON-011)

**Recorded by the FIX-CON-011 plan under the founder's decision of 2026-11-08 (round 8, item 6: an organization may have more than one `contractor_admin` user) and OD-W3-07 (2026-11-07). It adds one command to section 7 and replaces the single-administrator invariant of the amendment of 2026-11-07; the text above is unchanged and reads together with**

- **Section 7, Command contract.** `ChangeOrganizationMemberRoles` (Mutation) sets the complete set of partner organization roles an active member holds, in one transaction: the roles named and not yet held are assigned, the roles held and not named are revoked. It requires at least one role (ending a membership is `RemoveOrganizationMember`), accepts only organization roles of a partner (the roles an invitation may name), is refused when it would leave the organization with no active `contractor_admin`, is idempotent when externally retried and audited per assignment. It publishes `ROLE_ASSIGNED` and `ROLE_REVOKED` for each assignment it makes or ends and nothing when the set is unchanged. The change applies on the member's next request. It is authorized by organization scope.
- **Section 6, Invariants.** An organization may have several active `contractor_admin` users (founder decision, 2026-11-08). At least one always remains: an active `contractor_admin` assignment is not revoked, and its holder is not removed, while no other active one exists in the organization, unless the holder's account is `CLOSED`. This replaces "at most one active `contractor_admin`" of the amendment of 2026-11-07; the database check that enforced it is lifted by migration `0040` and the last-administrator check stays.
- **Section 6, Invariants.** `RemoveOrganizationMember` (amendment of 2026-11-07) therefore refuses to remove only the last administrator, not every administrator.
- **Requirements.** FIX-CON-011 implements the above and the Contractor screen that uses it.

# Amendment 2027-01-01: a change of a member's roles names the roles it was based on (FIX-CON-011)

- **Change of member roles (section 7).** `ChangeOrganizationMemberRoles` takes `expected_role_keys`, the roles the change was based on, in any order. When the member holds other roles, the change is refused with `IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED` and writes nothing. The set is compared under the lock on the membership row, before the last-administrator rule. A member who already holds exactly what is asked for stays as they are, whatever was expected. Without the field nothing is compared.
- **Staff changes (section 7).** `AssignRole` and `RevokeRole` grant or end one role. A grant holds a share of that lock (the membership check of migration `0040`), so a role change waits for it and compares with its result. An ending does not: while it is not yet committed it is not part of the comparison, and the roles afterwards are those of the two changes one after the other. The last-administrator rule holds across all of these commands, by the database's lock per organization (migration `0030`).
- **Migration plan (API contract specification, section 31).** The field is optional on the server first, then the Contractor page sends it, then it is required. The last step is taken before the first Production release (gap G-5 of the FIX-CON-011 plan).

# Amendment 2026-11-07: passkey recent sign-in and verification order (FIX-HO-021)

Passkey registration and removal happen at the identity provider, so the API offers a recent-sign-in check (`GET /api/v1/me/recent-sign-in`) the client must pass first; the check is advisory until the founder decides on server-mediated registration, and it refuses any account that is not `ACTIVE`. Password and passkey credentials are created only after the account's address is proven (sign-up is email first).

# Amendment 2026-11-12: Homeowner privacy controls, Part A (FIX-ID-006, proposed amendment A-5)

**Recorded by the FIX-ID-006 plan (`docs/implementation/FIX-ID-006-plan.md`) for Part A of the requirement. It adds the deletion request and the consent history; the data-export operations (`RequestDataExport`, `GetPrivacyExportStatus` and their events) are Part C and are not recorded here.** Counsel approved the approach and the implemented defaults on 2026-11-11 (round 14); no concrete value is set by this amendment.

- **Section 7, Command contract.** `RequestAccountDeletion` (Mutation) records the acting user's own request for deletion and returns it; a repeat while one is open returns the earlier one. It erases nothing and does not close the account. It needs a sign-in within 15 minutes (ADR-0014) and is an own-context permission, open to a suspended or `CLOSED` account (a closed holder who cancelled the request their closure opened can ask again).
- **Section 7, Command contract.** `CancelAccountDeletion` (Mutation) cancels the acting user's own request while it is only requested; a request that is due is refused. Open to a `CLOSED` account (an own-context permission): cancelling does not reopen the account.
- **Section 6, Invariants.** `CloseAccount` also opens a deletion request for the user when none is open (counsel round 14, OD-0011-2: closing an account is a deletion request); it still erases nothing.
- **Section 8, Query Contract.** `GetConsentHistory` (Query) returns every grant and withdrawal recorded for the acting user, oldest first, from the append-only consent ledger.
- **Section 8, Query Contract.** `GetAccountDeletionStatus` (Query) returns the acting user's most recent deletion request, or none. A request held by Trust & Risk is shown as due, with no sign of a hold.
- **Section 9, Published canonical events.** `ACCOUNT_DELETION_REQUESTED` v1, published through the outbox with the request id, the user id, its `origin` (`REQUEST` or `CLOSURE`) and the instant, nothing else.
- **Section 9, Published canonical events.** `ACCOUNT_DELETION_CANCELLED` v1, published through the outbox with the request id, the user id and the instant, nothing else.
- **Section 16, Background jobs.** `AccountDeletionWorkflow` selects a user for `USER_DELETION_DUE` only when the user has an open `REQUESTED` deletion request, the account is `CLOSED` and both are older than the delay; it moves the request to `DUE` in the same transaction. The delay stays the governed placeholder (OD-0011-2: no value returned by counsel), so nothing is ever due in a real environment.
- **Requirements.** FIX-ID-006 implements Part A; Part B (the ADR-0017 intent protocol for the Identity erasure) and Part C (the export) follow.

# Amendment 2026-11-12: Account erasure under the two-phase protocol, Part B (FIX-ID-006)

**Recorded by the FIX-ID-006 plan (section 10) for Part B. It implements ADR-0017 for the Identity erasure and retires the check-then-act consumer; the text above is unchanged and reads together with it.**

- **Section 9, Published canonical events.** `ACCOUNT_ERASURE_REQUESTED` v1, published through the outbox when an erasure intent is recorded (and again, with the next generation, when a released hold re-opens it): the intent id, its generation, the user id, the closed reason `ACCOUNT_DELETION` and the instant, nothing else.
- **Section 10, Consumed events.** `USER_DELETION_DUE` (Customer & Identity's own event) now records the erasure intent instead of asking a hold port and erasing. Trust & Risk's decisions (`TRUST_RISK_DELETION_CLEARED`, `_VETOED`, `_REOPENED`) are applied to the intent and move the deletion request (`DUE`, `HELD`, `COMPLETED`).
- **Section 16, Background jobs.** The erasure pass erases the personal data of users whose intent is cleared and past its veto window, through `EraseUserPersonalData`. Trust & Risk owns the veto window (`trust-risk.deletion-veto-window`); Customer & Identity never computes it.

# Amendment 2026-11-14: The privacy export, Part C (FIX-ID-006; founder round 15)

**Recorded by the FIX-ID-006 plan (section 11) for Part C, under the founder's values of round 15 (`docs/01-business/founder-decisions/founder-round-15.md`: one zip of per-domain JSON files plus an index, generated asynchronously with a 24-hour target and a 30-day outer deadline, other members' personal data never included, the finished bundle kept 7 days); the text above is unchanged and reads together with it.**

- **Section 7, Command contract.** `RequestDataExport` (Mutation) records the acting user's own request for a copy of their data and publishes `PRIVACY_EXPORT_REQUESTED`; a repeat while one is open returns it. It needs a sign-in within 15 minutes (ADR-0014), is an own-context permission (open to a suspended or `CLOSED` account) and fails closed with a stable code when the deployment composes no export storage.
- **Section 7, Command contract.** `IssueExportDownloadLink` (Mutation, not idempotent: a stored response would keep the bearer link) hands the requester a short-lived signed read of their most recent finished bundle. It needs a sign-in within 15 minutes and is audited without the link. Another user, a missing, a failed and an expired export are one indistinguishable refusal.
- **Section 8, Query Contract.** `GetPrivacyExportStatus` (Query) returns the acting user's most recent export request (state and instants), or none; never a key or a link.
- **Section 9, Published canonical events.** `PRIVACY_EXPORT_REQUESTED` v1 (export id, user id, instant), consumed by the contributing domains to build their sections from their own data (Home Intelligence and Diagnosis & AI; Customer & Identity builds its own at assembly).
- **Section 9, Published canonical events.** `PRIVACY_EXPORT_READY` v1 (export id, user id, instant), published when the bundle is complete; the hook for the Wave 7 notification, which this requirement does not send.
- **Section 16, Background jobs.** `PrivacyExportPreparation` writes Identity's own section, collects the other domains' section objects and, only when every section is present, builds the bundle and marks the export ready; an export is COMPLETE or FAILED, never partial. Expiry is the retention class `identity-privacy-export` (7 days after ready) and a cleanup pass deletes the private objects.
- **Requirements.** FIX-ID-006 implements Part C; the household rule of round 15 is applied by content: the export lists the requester's own household references (household id and role) and no other member's record.

# Amendment 2026-11-25: The communication topics and the contact facts (FIX-ENG-002)

**Recorded by the FIX-ENG-002 plan (`docs/implementation/FIX-ENG-002-plan.md`, decisions D-5 and D-19) under the owner's standing delegation for specification amendments (2026-11-03). It closes follow-up IDN2-F2 with the vocabulary of OD-W7-18 option A (lead-adopted in founder round 19) and adds the one read Engagement's consent port needs; the text above is unchanged and reads together with it. No consent type is added and no founder or counsel value is set.**

- **Section 6, Invariants.** The communication topics are `marketing`, `service_updates` and `account_notices`. Only `marketing` needs the marketing consent to be enabled (invariant 4 unchanged); the two others are transactional topics a person may switch on or off. OD-W7-18 option A's "not switch-off-able while a job is open" is not applied: it decides which notices are essential, which counsel's OD-W7-12 answer settles (registered OD-ENG-002-02); meanwhile every topic can be switched off.
- **Section 8, Query Contract.** `GetContactFacts` (Query) answers, for one user, channel and topic, from current data: the consent (`GRANTED`, `NOT_REQUIRED`, `NOT_GRANTED` or `UNDECIDED`) and the stored preference (`ENABLED`, `DISABLED` or `NOT_SET`). For `marketing` the consent is the FD-14 marketing consent (`GRANTED` or `NOT_GRANTED`). For a transactional topic of the vocabulary on the `in_app` channel the answer is `NOT_REQUIRED`, never `GRANTED`: no consent record is required or claimed (OD-ENG-002-01, lead-adopted 2026-11-25; counsel annex M-1 item 5). It is given only to an `ACTIVE` account (otherwise `NOT_GRANTED`) that holds the permission to read its notifications through its own role assignments (otherwise `UNDECIDED`). Any other topic or channel is `UNDECIDED`. An unknown or erased user is `NOT_GRANTED` and `NOT_SET`. It is read by Engagement's `ContactFacts` port on the decision pool; no route exposes it.
- **Requirements.** FIX-ENG-002 implements both; counsel's OD-W7-12 answer may replace the in-app basis with a consent record.

# Amendment 2026-11-27: Contact addresses for delivery (FIX-ID-008)

**Recorded by the FIX-ID-008 plan (`docs/implementation/FIX-ID-008-plan.md`, decisions D-1 to D-13) under the owner's standing delegation for specification amendments (2026-11-03), within founder round 19 (OD-W7-03 option B: in-app plus email; no phone number, SMS or push token). No consent type is added, no verifier is chosen and no founder, legal or commercial value is set; the text above is unchanged and reads together with it.**

- **Section 3, Owned entities.** `ContactAddress` is an authoritative entity of schema `identity`: a user's own address on one delivery channel (email only), with its verification state (`UNVERIFIED` or `VERIFIED`), the instant it was verified and a version; at most one per user and channel. It is part of the User account aggregate and is erased with the account. The manifest lists entities from the table above only; this entity joins that list when the table itself is amended.
- **Section 7, Command contract.** `SetContactAddress` (Mutation) stores or replaces the acting user's own address on a channel; a new or changed address is `UNVERIFIED`, and the same address again changes nothing. Only an `ACTIVE` account may set one. It is idempotent when externally retried and audited without the address; its answer carries the state, never the address (the stored idempotency response would otherwise keep a copy).
- **Section 7, Command contract.** `VerifyContactAddress` (Mutation, system actors only, no route) records that a registered verifier proved an address: `UNVERIFIED -> VERIFIED` with the instant, only when the stored address is exactly the proven one. No production actor may invoke it until OD-ID-008-01 (the sign-in provider's verified email through an ADR-0014 amendment, or an email code through FIX-ENG-006) names a verifier, so no address is verified in a deployed environment meanwhile.
- **Section 8, Query Contract.** `GetContactAddresses` (Query) returns the acting user's own addresses, by channel, with their state.
- **Section 8, Query Contract.** `GetDeliveryAddress` (Query) answers, for one user and channel, the address only when it is `VERIFIED` and the account is `ACTIVE` and not erased; every other case is one answer, "no address", so nothing is sent. It is callable only by Engagement's registered delivery actors (`engagement.send-notification`, `engagement.retry-delivery`) through the facade, read at delivery time and never cached; Engagement keeps no copy.
- **Section 6, Invariants.** A contact address never appears in a log line, an audit row, an event or an error; audit rows name the user and the row by id, with the channel, state and version. Only Customer & Identity writes the address. No event is published for a contact-address change: Engagement reads the address when it delivers.
- **Section 18, Security and Privacy.** The address is `CONFIDENTIAL` customer contact data (Data Architecture section 9). It is included in the person's own privacy export and removed by the account erasure (`EraseUserPersonalData` under ADR-0017). Its retention class is deferred until OD-W7-14 names a period; nothing purges it by a job.
- **Requirements.** FIX-ID-008 implements all of the above; FIX-ENG-006 declares the Engagement port over `GetDeliveryAddress`; the requirement that answers OD-ID-008-01 adds the verifier.

# Amendment 2026-11-27: The communication-preference choices (FIX-HO-017 Part 2)

**Recorded by the FIX-HO-017 plan (`docs/implementation/FIX-HO-017-plan.md`, section 9, decisions D-13 to D-17) under the owner's standing delegation for specification amendments (2026-11-03), building G-HO-017-1 option A (lead-adopted 2026-11-27). No command, permission, event, consent type or table is added and no founder, legal or commercial value is set; the text above is unchanged and reads together with it.**

- **Section 8 (an existing query, extended).** `GetCommunicationPreferences` also returns `choices`: one per switched-on channel and per topic of the `UpdateCommunicationPreference` vocabulary, by channel then topic, each with `enabled` (the stored value, `false` when none is stored: a preference never set counts as off, the OD-W7-12 placeholder) and `can_enable` (whether `UpdateCommunicationPreference` with `enabled: true` would be accepted now, by the command's own steps in its order: the permission `communication-preference.update`, the input rules, the erasure check, the actor rule, the subject rule and, for `marketing`, the marketing consent). The command decides again when it is sent. The stored rows (`preferences`) are unchanged; a row on a channel that is not switched on is never a choice.
- **Section 8 (the switched-on channels).** The switched-on channels are one list in this domain, the channels on which `GetContactFacts` answers a basis for a transactional topic: `in_app` only while email stays off (OD-W7-03, OD-W7-15). The requirement that switches a channel on changes that list, and both reads follow it.
- **Section 6 (invariants, unchanged).** No choice claims a topic cannot be switched off (OD-ENG-002-02 placeholder A); a preference never broadens consent (invariant 4): `can_enable` for `marketing` is false without the marketing consent.
- **Requirements.** FIX-HO-017 Part 2 implements both and the homeowner preference screen over them.

# Amendment 2026-11-28: Staff administration reads, the operations-agent role and a second person for staff role changes (FIX-ID-009)

**Recorded by the FIX-ID-009 plan (`docs/implementation/FIX-ID-009-plan.md`, decisions D-1 to D-17) under the owner's standing delegation for specification amendments (2026-11-03), on founder round 23 (2026-11-27): OD-W8-03 option B, OD-W8-04 option B, OD-W8-06 option A, OD-0012-3 "not now". ADR-0012 is amended the same day. No founder, legal or commercial value is set; the text above is unchanged and reads together with it.**

- **Section 3, Owned entities.** `RoleChangeRequest` is an authoritative entity of schema `identity`: a proposed assignment or revocation of a `staff` role, with its proposer, its status (`PROPOSED`, `APPROVED`, `DECLINED`), who decided it and when, and the assignment it created or ended. Ids, codes and instants only; reasons are kept in the audit trail.
- **Section 7, Command contract.** `ProposeRoleChange` (Mutation, privileged, power action) records a proposed assignment or revocation of a staff role, with a reason; it grants nothing. A role of another kind is refused (it keeps the one-person `AssignRole` path).
- **Section 7, Command contract.** `ApproveRoleChange` (Mutation, privileged, power action) applies a proposal, with a reason, through the assignment or revocation rules of FIX-ID-002, in one transaction with their audit rows and the `ROLE_ASSIGNED` or `ROLE_REVOKED` event, the approver as actor. It is refused for the proposer; for an assignment it is also refused for its subject, while the subject of a revocation may approve it. It is refused, and the proposal stays open for a decline, when the proposer is no longer an `ACTIVE` account holding `role-change.propose`. `AssignRole` and `RevokeRole` refuse a staff role and are unchanged for every other role.
- **Section 7, Command contract.** `DeclineRoleChange` (Mutation, privileged) closes a proposal without applying it, with a reason; the proposer may withdraw their own, and the subject of a proposal they did not make may not decline it.
- **Section 8, Query Contract.** `ListUsers` (staff) answers a keyset page of users: identifiers, status, instants and active role assignments only, optionally by status or role.
- **Section 8, Query Contract.** `GetUser` (staff) answers one user in the same shape.
- **Section 8, Query Contract.** `FindUsersByEmail` (staff holding `user.find-by-email`, OD-W8-06's named permission) finds users by an exact stored email address and answers no address.
- **Section 8, Query Contract.** `RevealUserContactDetails` (staff holding `user.contact.reveal`) answers a person's contact addresses on an explicit, logged act. Since founder round 33 (OD-ID-009-02 point 2) it is a power action: the caller gives a reason, kept in the audit row only, and has signed in within 15 minutes.
- **Section 8, Query Contract.** `ListRoleAssignments` (staff) answers a keyset page of role assignments, active ones unless ended ones are asked for.
- **Section 8, Query Contract.** `ListRoleChangeRequests` (staff) answers a keyset page of role-change proposals, optionally by status. Every staff read above writes one audit row naming counts and filters, never an address.
- **Section 6, Invariants.** A change of a `staff` role takes two people: the person who applies it neither proposed it nor is its subject. A staff list of users carries no contact detail; a contact detail is shown only through the reveal.
- **Section 18, Security and Privacy.** The staff reads and the reveal are held by `platform_admin`. `ops_agent` is a `staff` role at `platform` scope holding exactly 22 keys: the dispatch keys (`dispatch.assign`, `dispatch.escalate`, `dispatch.exception.read`, `dispatch.match`) and the credential review keys (`credential.read`, `credential.verify`, `credential.reject`) of OD-W8-03 B; `credential.review.read` (founder round 32); `user.read` and `user.contact.reveal` (founder round 33, OD-ID-009-01 option C); four staff reads (`technician.read`, `technician.eligibility.read`, `risk.eligibility-block.read`, `risk.manual-override.read`, founder round 33); and the Operations case and queue keys (`ops-queue.read`, `ops-case.read`, `ops-case.create`, `ops-case.assign`, `ops-case.escalate`, `ops-case.note.add`, `ops-case.resolve`, `ops-case.close`), linked by FIX-ID-009 under OD-W8-03 B (lead ruling, 2026-11-30, adopted under the owner's standing rule; the owner may reopen). It holds no email lookup, no role-assignment read and no money, policy, role-change, account-closure, override-create or block-create permission. No `management` role exists.
- **Requirements.** FIX-ID-009 implements all of the above, including the `ops_agent` links of FIX-OPS-002's case and queue keys; FIX-MGMT-012 builds the screen over these routes.

# Amendment 2026-12-01: The role catalog read (FIX-MGMT-012)

**Recorded by the FIX-MGMT-012 plan (`docs/implementation/FIX-MGMT-012-plan.md`, decision D-2) under the owner's standing delegation for specification amendments.**

- **Section 8, Query Contract.** `ListRoles` (staff holding `role-assignment.read`) answers every role of the catalog, by key, with its kind (`customer`, `partner` or `staff`) and the scope type it is assigned at; no personal data. It writes one audit row (`identity.role.list`) naming the count. It lets a staff screen offer only the roles the server lists (ADR-0012 R10: roles are data).
- **Requirements.** FIX-MGMT-012 implements it with the access screens.

# Amendment 2026-12-02: The marketing opt-out of an unsubscribe link (FIX-ENG-007 Part B)

**Recorded by the FIX-ENG-007 plan (`docs/implementation/FIX-ENG-007-plan.md`, decision D-11, hand-off H-4 item 3) under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no founder, legal or commercial value is set.**

- **Section 7, Command contract.** `RecordMarketingOptOut` (Mutation, system actor `engagement.marketing-opt-out-forward` only; no route) switches a person's `marketing` communication preference off on every channel where it is on and was last changed at or before the instant the person used an unsubscribe link. It writes one audit row (`identity.communication_preference.marketing-opt-out`) and one `COMMUNICATION_PREFERENCE_CHANGED` event per preference it changed, in its own transaction. A repeat, an unknown person and a preference the person switched on after that instant are left alone and answer unchanged. It never touches the marketing consent record (withdrawing a consent stays the person's own act, FD-14 statement 1) or another topic.
- **Section 14, Dependencies.** Engagement calls it through its `MarketingOptOut` port (ADR-0011 amendment of 2026-12-02); Customer & Identity declares no port on Engagement.
- **Requirements.** FIX-ENG-007 Part B implements it, built in that pull request as the minimum supporting work the plan's hand-off H-4 item 3 named.

# Amendment 2026-12-02: The referral reference of a sign-up (FIX-ENG-008 Part B)

**Recorded by the FIX-ENG-008 plan (`docs/implementation/FIX-ENG-008-plan.md`, decision D-6; the requirement's named Customer & Identity part) under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no founder, legal or commercial value is set.**

- **The existing `RegisterUser` and `USER_REGISTERED`.** `RegisterUser` accepts an optional opaque `referral_reference` (a query parameter of `POST /api/v1/registrations`). Customer & Identity checks its shape only (27 base64url characters) and never learns whose it is or whether it exists: a value of the wrong shape, an unknown one and none at all give the same sign-up and the same answer. The reference is kept in the payload of `USER_REGISTERED` (version 2: version 1 plus the optional `referral_reference`) and in that event's outbox row, and nowhere else in Customer & Identity: no column, no audit detail, no log line. Version 1 stays registered and is no longer published.
- **Section 14, Dependencies.** None added: Engagement consumes the event (ADR-0011: no synchronous call from Customer & Identity to Engagement).
- **Requirements.** FIX-ENG-008 Part B implements it.

# Amendment 2026-12-24: The export's section question (G-PROD-004-1)

**Recorded by the G-PROD-004-1 plan (`docs/implementation/G-PROD-004-1-plan.md`) under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no founder, legal or commercial value is set.**

- **Section 14, Dependencies.** An internal read, not a published query: `exportSectionState` answers the three contributing domains, inside their own transaction and through a port the worker binds (ADR-0011 S4), whether an export still takes a section: `open`, `ready` or `closed` (failed, expired, unknown, or its person erased). It holds the request row in share mode until that transaction ends, so an erasure waits for a section being recorded and a section recorded after an erasure is refused. It returns no personal data.
- **Section 16, Background jobs.** `PrivacyExportPreparation` and the cleanup pass call the file store only with no transaction open.

# Amendment 2026-12-28: The issuer of an organization invitation does not accept it (OD-SEC-H-S1-01)

**Recorded by `docs/implementation/OD-SEC-H-S1-01-plan.md` under the founder's decision of 2026-11-10 (round 12).** It adds to section 6 and to the amendment of 2026-11-07; the text above is unchanged and reads together with it.

- **Section 6, Invariants.** Nobody accepts an organization invitation they issued themselves, whatever their role: `AcceptOrganizationInvitation` refuses it with the refusal of an unusable link (`IDENTITY_INVITATION_NOT_VALID`). Nothing is written and the invitation stays open for the person it is meant for. A person who already belongs to the organization is told so, as before.

# Amendment 2026-12-28 (FIX-PROD-005 Part 3: the copy also holds what the person booked)

Content decided under G-PROD-005-3 and OD-W2-08 (recommended option, confirmed by the part-owner on 2026-12-28). Plan: `docs/implementation/FIX-PROD-005-plan.md`, section 17.

- **Section 9, Published canonical events.** `PRIVACY_EXPORT_REQUESTED` v1 is unchanged and is now also consumed by Marketplace Fulfillment and Service Execution. The bundle is complete only with their sections.
- **In-process read, no route.** The worker's composition asks which homes a person can open now: those a household they belong to has an active grant for, and none unless the account is active. A grant made to a person directly does not count, as in the app's own authorisation (FIX-ID-005 reading R-D). Ids only, read in the asking consumer's transaction.

# Amendment 2026-12-29: The consent to voice input (FIX-ID-010)

**Recorded by the FIX-ID-010 plan (`docs/implementation/FIX-ID-010-plan.md`) under the owner's standing delegation for specification amendments (2026-11-03), after the founder direction of 2026-12-28 and the FD-14 amendment of 2026-12-29. The text above is unchanged; no wording and no founder, legal or commercial value is set.**

- **Section 5, State machines.** The consent machine gains one arrow, for a consent bound to its wording, which is `voice_input` only: `GRANTED -> GRANTED` when `GrantConsent` names another wording version than the effective grant. It appends a record and publishes `CONSENT_GRANTED`, like every other grant. The status and the version are read from one row under the user-row lock. The same version again is a repeat and writes nothing. A grant that names no version never replaces one. `WithdrawConsent` of such a consent records the version of the grant it withdraws. The other five types keep their rules (G-HO-CONSENT-1 stays open for them).
- **Section 6, Invariants.** `voice_input` can be granted only under the current wording version, which a composition names. No composition names one, and no environment variable can. Withdrawing is always open to whoever granted, also without a role and in a suspended account; a version sent with the withdrawal is ignored.
- **Section 8, Query Contract.** `GetVoiceInputConsent` (Query, `consent.read`) answers the person's own state: whether it is offered, the current version, and `NOT_GRANTED`, `GRANTED`, `WITHDRAWN` or `OUTDATED`.
- **Section 8, Query Contract.** `MayUseVoiceInput` (Query, facade only) answers whether a person's speech may be sent now, from current data and never cached: only for an active account whose latest record is a grant of the current wording. A failed read is an error, which the caller treats as no.
- **Section 9 (two existing events, one more value).** `CONSENT_GRANTED` and `CONSENT_WITHDRAWN` stay at version 1 and accept the value `voice_input`. No new event and no version 2.
- **Requirements.** FIX-ID-010 implements it. FIX-PLAT-012 asks `MayUseVoiceInput` before every send; FIX-TECH-024 and FIX-HO-024 bring the settings entry of their app.

# Amendment 2026-12-30: A system grant respects an earlier decision on the same home (FIX-ID-004, D9)

**Recorded with the FIX-ID-004 plan (`docs/implementation/FIX-ID-004-plan.md`, section 2.7) under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no command, route, permission, event or migration is added.**

- **Section 7, `GrantPropertyAccess`.** Called by a registered system actor, it grants access to a household only when no decision about that home and household is recorded. Otherwise it changes nothing and reports no change. Grants of one home to one household are judged one after the other. A privileged person can still grant access at any time.

# Amendment 2026-12-30: who administers a company now (FIX-CON-013 Part 3)

**Recorded with the FIX-CON-013 plan (`docs/implementation/FIX-CON-013-plan.md`) under the owner's standing delegation for specification amendments (2026-11-03). The text above is unchanged; no command, route, permission, event or migration is added.**

- **Section 8, Query Contract.** `ListOrganizationAdministrators` (Query, facade only) answers the accounts that administer one company now, from current data: the administrator role in that company and an active account. User ids only, never a role, a name or a way of contact. Engagement asks it when it writes a notice about the company, and keeps no copy. An unknown company has none.

# Amendment 2027-01-01: reading one's own consents needs no role (Z-131)

**Recorded with the Z-131 plan (`docs/implementation/Z-131-own-consent-read-plan.md`) under the part-owner's standing instruction of 2026-12-31, recommended option taken. The text above is unchanged; no wording, command, route, permission, role link, event, migration or retention value is added or changed.**

- **Who may ask the three consent queries of section 8.** `GetEffectiveConsent`, `GetConsentHistory` and `GetVoiceInputConsent` (`consent.read`) are open to every registered person for their own consents, also without a role that holds the key. Until now only withdrawing was. A suspended or closed account still reads none of them, and granting still needs the role. The answers are the same as before and are always about the signed-in person.
