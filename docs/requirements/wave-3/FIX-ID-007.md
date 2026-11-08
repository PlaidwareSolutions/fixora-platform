# FIX-ID-007 - Customer & Identity: organization membership, partner roles and invitations (W3-C1)

**Status:** DONE  
**Wave:** 3 - Supply / Technician Onboarding (the Identity organization work of gap G-1; the catalog row W3-C1 was added by the founder's decision of 2026-11-07, round 7 item 1)  
**Sequence:** 03 (approved with the Wave 3 sequence on 2026-11-07; see `docs/execution/wave-3/execution-sequence.md`)  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** Customer & Identity (owns every table and operation here); Marketplace Supply (the organization id is `supply.contractors.id`; read through a facade, never by table); Trust & Risk is not involved  
**Client applications:** none directly (the contractor and technician apps use it through the API)  
**Dependencies:** FIX-ID-002, FIX-ID-003, FIX-ID-004, FIX-ID-005, FIX-SUP-001, ADR-0011, ADR-0012 (R8 and R9 as amended 2026-11-07)  
**Review tier:** HIGH (authorization, personal data, a port change to the `Authorizer`). `/security-review` is required before the pull request is marked ready.  
**Required reading:** ADR-0012 (R8, R9 with its amendment of 2026-11-07, R10 to R12, R16, R17, R20 and the mapping table), ADR-0011 (port graph, S2 and S4, account closure and deletion), ADR-0014; Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`, the entity list, the command and query contracts, `OrganizationMembership`, `GetOrganizationMemberships`); Marketplace Supply Domain Specification (`docs/04-domains/04-marketplace-supply.md`, `InviteTechnician`) and `docs/requirements/wave-3/FIX-SUP-001.md`; `docs/requirements/wave-1/FIX-ID-002.md`, `FIX-ID-003.md`, `FIX-ID-005.md` (invitations that fail closed, OD-ID-002-01, OD-ID-003-01, OD-ID-003-02, OD-ID-005-01); `platform/auth` and the `Authorizer` port of FIX-PLAT-005; Architecture Constitution (sections 3, 6, 11, 16, 20, 31, 33); `docs/execution/wave-3/outline.md` (G-1, G-2, section 8) and `docs/execution/wave-3/founder-decisions-needed.md`; `docs/execution/wave-2/founder-decisions-needed.md` (OD-W3-07, OD-W3-08, OD-W3-14, section 1 for rounds 6 and 7)

**Plan (2026-11-07):** `docs/implementation/FIX-ID-007-plan.md` records the check against the code (mechanism (a) confirmed; twelve mismatches, among them that no `organization_memberships` table existed), the decisions, the two questions raised to the lead (more than one `contractor_admin`; household invitations) and the hand-offs. Migration `0030`. This file reads DONE on the branch; the progress report marks it DONE only by the reconciliation after merge.

**Early start (analysis, not an approval):** it needs FIX-SUP-001 (DONE) for the organization table and nothing else unmerged. It changes `domains/customer-identity`, `platform/auth` (the `AuthorizationRequest`), the permission and role seed, `apps/api/src/bootstrap.ts` and `contracts/api/openapi.yaml`; it must not run beside another requirement that owns those files unless a file-ownership agreement is recorded. FIX-SUP-002 waits for it. The owner approved the Wave 3 sequence on 2026-11-07; no plan exists yet.

## Business Objective

Let Fixora know which people belong to which contractor company, in which partner role, and let the platform's authorizer grant a permission only inside the company a person belongs to. Contractor companies, their administrators and their technicians cannot be invited, listed, removed or authorized without it, and Supply, the contractor app and the technician app all wait for it (outline gap G-1). Today an `organization`-scoped assignment is refused outright (ADR-0012 R9, Wave 1 behaviour; the repository check `role_assignments_scope_type_organization_check`), and invitations fail closed with a stable code.

## What the founder decided (rounds 6 and 7, 2026-11-07)

1. **OD-SUP-001-02, option A.** The `organization` scope id is `supply.contractors.id`. No separate organization record is created in Customer & Identity. Recorded as the amendment to ADR-0012 R9 of 2026-11-07, which this requirement implements.
2. **OD-W3-07, the proposed default.** One `contractor_admin` per organization as ADR-0012 states it (owner and office manager are not separate roles); a sole proprietor is a one-person organization that holds both roles (`technician` and `contractor_admin`). Whether one organization may have more than one `contractor_admin` **user** is not decided; the plan states the reading it builds and raises it.
3. **OD-W3-14, option A.** The inviter copies a one-time link and sends it themselves. No messaging vendor, no email service, no spend.
4. **OD-W3-08 stays open.** How long an invitation is valid is **a placeholder setting, undecided.** No value is proposed here.

## User / Actor

A platform administrator seeding or correcting roles; a contractor administrator inviting and removing members of their own organization; an invited person accepting; a technician. The API's `Authorizer` as consumer.

## Preconditions

- FIX-ID-002 to FIX-ID-005 and FIX-SUP-001 are DONE on `main` (they are).
- ADR-0012 carries the R9 amendment of 2026-11-07 (it does, on `main` once this documentation merges).
- The plan has checked the port change against the Architecture Constitution (see Primary Flow, step 2).

## Trigger

The lead names this requirement as sequence 03 of Wave 3, after FIX-SUP-001 and FIX-SUP-003.

## Primary Flow

1. **Organization membership.** Customer & Identity owns `OrganizationMembership` (specification section 3): a user, an organization id that is an opaque `supply.contractors.id` (no foreign key, no read of the `supply` schema), a state, and start and end times. The plan states whether the table FIX-ID-001 created is enough or an expand migration is needed. Membership is created through an owning-domain operation only, and ends when the member is removed, when the account closes (the `CloseAccount` transaction ends the closing user's memberships, as it does household memberships) and when the organization is closed.
2. **The authorizer's organization scope (R9 amendment).** Supply declares a port to Customer & Identity for organization membership (FIX-SUP-002), so ADR-0012 R9 option (b) is unavailable and the amendment's mechanism is **(a)**: the route resolves the contractor from the Supply facade and passes it in an extended `AuthorizationRequest` (a FIX-PLAT-005 port change). The plan confirms or corrects that reading, and **before any code checks the port change against the Architecture Constitution and ADR-0011** (the platform port is shared by every domain; an `organization` grant must be possible only while the user has an active membership there, R8). `platform` scope behaves as before; a `market` scope is not decided here and stays denied (R9).
3. **Partner roles.** Seed the `technician` and `contractor_admin` roles as `partner` kind with `organization` scope (R8; mapping table of ADR-0012), with their permissions declared under R16 and R17 by the requirements that own the routes. Roles are data (R10): outside Customer & Identity they appear only as opaque strings. `AssignRole` and `RevokeRole` accept an `organization` scope id for these roles and refuse a user with no active membership there; the repository check that refuses every `organization` scope is replaced by the rule of R8.
4. **A sole proprietor.** One contractor record, one user, one membership holding both roles. The plan states the invariants that make this safe (for example that removing the last `contractor_admin` is refused, as the last-owner rule of R20 refuses removing a household's last owner), without deciding the multi-admin question.
5. **Organization invitations.** An invitation to join an organization in a named partner role (the commands behind `InviteTechnician` and an invitation to a contractor administrator). The acceptance secret is stored only as a hash. The inviter's request returns the one-time link once for the inviter to copy and send themselves (OD-W3-14 option A); the plan names what records that the link was handed over, which is the answer to OD-ID-003-01 for organizations, and the state machine of the invitation (created, sent, accepted, expired, revoked).
6. **The lifetime setting.** The invitation lifetime is a governed setting with **no default in code** (OD-W3-08). While it is unset, creating an invitation fails closed with a stable code in every real environment, exactly as `InviteHouseholdMember` does in Wave 1; the tests use a test-only value. The expiry job runs only when the setting exists, on the scheduler FIX-DATA-007 delivers.
7. **Acceptance.** An invited, signed-in, verified person accepts with the link: the membership starts, the role is assigned inside the same Customer & Identity transaction, both are audited, and the events are written to the outbox. The link works once, and a wrong, used, expired or revoked link gives the same refusal as an unknown one (no enumeration).
8. **Removal.** A contractor administrator can end a member's membership in their own organization; the last `contractor_admin` cannot be removed (see step 4); the member's role assignment ends in the same transaction and takes effect on the next request (ADR-0012 verification).
9. **Queries.** `GetOrganizationMemberships` (specification section 8) and an organization member list for the contractor app, as purpose-built DTOs, authorized by organization scope.
10. **Household invitations.** Household invitations and member removal stay deferred to the wave that ships the homeowner screens for them (OD-ID-003-02). The plan states whether the shared invitation mechanism could also switch on household invitations and, if so, raises it for the lead; this requirement does not switch them on.

## Alternative Flows

- A person invited with a different email address than their account's: the plan states the matching rule (the link proves possession of the link, the verified account decides who accepts) and fails closed on doubt.
- A person already a member of the organization is invited again: a stable "already a member" refusal.
- An invitation to an organization that has been closed or does not exist at Supply: refused; the existence check goes through the Supply facade and a failed read refuses.

## Failure Flows

- The Supply facade is unavailable: the organization is unknown, so nothing is granted and nothing is written.
- The lifetime setting is unset: creating an invitation is refused with the stable code; nothing is stored.
- A role granted for an organization where the user has no active membership: refused (R8).
- A user who is `SUSPENDED` or `CLOSED`: denied protected mutations as everywhere (ADR-0012 verification).

## Owned / Referenced Entities

Owns `OrganizationMembership`, the organization invitation, and the partner `Role` and `RolePermission` rows. References `supply.contractors.id` as an opaque identifier only.

## State Transitions

Membership: active and ended, with start and end times. Invitation: created, sent, accepted, expired, revoked. The plan lists the legal transitions, the guard for each, and the database backstop, as FIX-ID-003 did for households.

## Business Rules / Invariants

- Authorization is server-side; the client, a provider claim or the cache never grants a role (ADR-0012 verification: provider-claim roles grant nothing).
- An `organization` role grants only while the user has an active `OrganizationMembership` in that organization, and nothing outside it (R8).
- No cross-domain table read or write; the organization is confirmed through the Supply facade only. The architecture rule on role string comparisons (R10) stays satisfied.
- The last `contractor_admin` of an organization is never removed or demoted (the plan states the exact rule).
- An invitation secret is never stored or logged in clear; the link is shown once to the inviter and is not retrievable afterwards.
- Account deletion: memberships and invitations for a deleted person follow the ADR-0011 deletion protocol and FD-14 statement 2; the identity link in audit records is erased, the history stays (the plan states the retention class; the safe default is to keep until the founder decides, as in Wave 1).
- No invented value: the invitation lifetime, any reminder interval, and the number of administrators are the founder's.

## Policy Decisions

None. The lifetime is a governed setting, not a policy threshold in code.

## Authorization

Permissions declared under R16 and R17: inviting and removing members need `contractor_admin` in that organization; accepting needs only the invited signed-in person; `platform_admin` is allowed through R17 (b). The matrix of FIX-ID-005 is extended: an administrator of company A is refused on company B; a technician cannot invite; a removed member loses access on the next request.

## API Contracts

New `/api/v1` routes for organization invitations (create, accept, revoke), membership list and removal, and the role assignment with an organization scope; OpenAPI and the generated client are updated; stable error codes for each refusal; no breaking change in place.

## Events Published

Registered events for membership started and ended, the organization invitation created and accepted, and the role assignment with an organization scope (`ROLE_ASSIGNED` and `ROLE_REVOKED` already carry scope type and scope id as opaque strings, ADR-0012 FIX-ID-004). Written through the outbox in the same transaction. The plan lists each name against the canonical catalog; none is invented here.

## Events Consumed

None expected. The plan states whether Supply's contractor closure (FIX-SUP-004) must end memberships by an event.

## Background Jobs

The invitation expiry job, built only once the lifetime setting exists (step 6).

## Data Changes

The plan states them: an expand migration if the existing `OrganizationMembership` table is not enough, the invitation table, the role seed, and the removal of the `organization`-scope refusal in favour of the R8 rule. Each migration is reversible in the expand and contract style the repository uses.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

Creating an invitation and accepting one carry idempotency keys; a replay returns the prior result and does not hand out a second link.

## Concurrency

Membership and invitation rows carry a version; two administrators removing the same member, or an acceptance racing a revocation, resolve to one outcome (the plan names the lock).

## Audit Requirements

Every membership change, role assignment, invitation creation, acceptance, revocation and refusal that matters is audited with actor, authority, reason where given, and before and after, without the link or secret.

## Observability

Counters by stable code; no link, secret, email address or token in any log, event or metric.

## Security / Privacy

The link is a high-entropy single-use secret stored hashed; responses do not reveal whether an organization or an invitation exists; rate limits of FIX-SEC-002 apply to acceptance. This requirement is security-sensitive and is reviewed at tier HIGH.

## Offline Behavior

Not applicable (API only).

## Realtime Behavior

None.

## Ops Fallback

A platform administrator can revoke an invitation, end a membership and correct a role through the existing audited paths; the audited script of the operating runbooks is the fallback until the Operations workbenches exist.

## Feature Flags

None.

## Acceptance Criteria

- AC-01 An `organization`-scoped assignment of `technician` or `contractor_admin` is accepted for a user with an active membership in that organization and refused otherwise; `platform` scope behaves as before; a permission held only through a `market` assignment is still denied.
- AC-02 The extended `AuthorizationRequest` carries the organization id resolved from the Supply facade; a failed or empty resolution denies; no handler resolves an organization by reading the `supply` schema.
- AC-03 The authorization matrix is extended and passes: an administrator of company A is refused on company B; a technician is refused the administrator actions; a removed member is refused on the next request; a `SUSPENDED` or `CLOSED` user is denied protected mutations.
- AC-04 A sole proprietor holds both roles in a one-person organization, and removing the last `contractor_admin` is refused.
- AC-05 Creating an invitation returns a one-time link once; the secret is stored only as a hash; a replay with the same idempotency key returns the same result and no second link.
- AC-06 With the lifetime setting unset, creating an invitation fails closed in every real composition with a stable code and writes nothing; no default lifetime exists in code; the expiry job does not run.
- AC-07 Accepting an invitation starts the membership and assigns the role in one transaction, audited, with its outbox events; a wrong, used, expired or revoked link gives one indistinguishable refusal.
- AC-08 A contractor administrator can remove a member of their own organization and no other; the member's role ends in the same transaction.
- AC-09 `CloseAccount` ends the closing user's organization memberships in its transaction, and the deletion workflow handles invitations and memberships per ADR-0011 and FD-14.
- AC-10 `GetOrganizationMemberships` and the organization member list return purpose-built DTOs authorized by organization scope.
- AC-11 The Constitution and ADR-0011 check of the `AuthorizationRequest` change is in the plan with its result; the port graph stays acyclic.
- AC-12 OpenAPI, the error catalog, the event registry and the generated client are current; the contract gate passes; the architecture suite passes (including the R10 string-comparison rule).
- AC-13 No invitation link, secret or token appears in any log, event, metric or error message (capture test).
- AC-14 The plan records its reading of the multi-administrator question and of the household-invitation question, each raised to the lead, neither decided here.

## Unit Tests

Membership and invitation state machines, the last-administrator rule, the hash and one-time properties of the secret, the setting guard.

## Integration Tests

Against PostgreSQL: the extended authorizer with real memberships, the transaction of acceptance, removal, `CloseAccount`, the database backstop for each rule, and the Supply facade stand-in failing closed.

## Contract Tests

OpenAPI, generated client, error catalog and event registry current.

## E2E Tests

None in a browser (no screen). The API-level journey: invite, copy the link, accept, act inside the company, be refused in another, be removed.

## Failure Tests

Supply facade down; setting unset; expired, used and revoked links; a race between acceptance and revocation; a role for a non-member; the last administrator.

## Out of Scope

- Sending the link by email or any message (OD-W3-14 option A: the inviter sends it; the Engagement domain is Wave 7).
- The invitation lifetime value (OD-W3-08, open) and any reminder.
- Household invitations and member removal screens (OD-ID-003-02).
- The contractor and technician screens (FIX-CON-001, FIX-CON-003, FIX-CON-004, FIX-CON-011, FIX-TECH-001).
- A `market` scope (R9 still denies it) and the `ops_agent` and `market_admin` roles.
- Contractor classification and the agreement (OD-W3-01), credentials, insurance and eligibility (Supply and Trust & Risk).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-SUP-001-02 | The organization scope id: decided 2026-11-07, `supply.contractors.id` (R9 amendment recorded) | Founder (decided) | Nothing; carried out here |
| OD-W3-07 / OD-0012-2 | Partner roles: decided 2026-11-07, the proposed default, a sole proprietor is a one-person organization. More than one `contractor_admin` user per organization: **not decided** | Founder | The plan's reading only |
| OD-W3-14 | Invitation delivery before Engagement: decided 2026-11-07, option A (the inviter copies a one-time link) | Founder (decided) | Nothing; carried out here |
| OD-W3-08 / OD-ID-002-01, OD-ID-003-01 | How long an invitation is valid: **open**, a placeholder setting with no default in code | Founder | Creating an invitation in a real environment |
| Port check | Whether the extended `AuthorizationRequest` of R9 option (a) passes the Constitution and ADR-0011 check | Lead, with the plan; owner if an ADR change is needed | The port change |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md` and `docs/execution/wave-3/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [x] Migrations tested (or none, stated)
- [x] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [x] Tests pass: unit, integration, contract and failure tests listed above
- [x] Observability added; no sensitive content in logs, events or analytics
- [x] Failure and Ops behaviour implemented as stated
- [x] Docs updated: package READMEs, the ADR-0012 verification notes, the permission seed, the Wave 3 sequence
- [x] Independent review recorded at tier HIGH (operating model section 3) and `/security-review` run
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge (the lead's reconciliation, not edited on this branch)

## Completion record (2026-11-08)

Acceptance criteria, each held by tests named in `docs/implementation/FIX-ID-007-plan.md` section 3:

- [x] AC-01 organization-scoped assignment only for an active member; `platform` as before; `market` still denied
- [x] AC-02 the extended `AuthorizationRequest` carries the Supply-confirmed organization; failed or empty resolution denies
- [x] AC-03 matrix extended: A refused on B, technician refused administrator actions, removed member refused next request, suspended or closed denied
- [x] AC-04 sole proprietor holds both roles; the last administrator cannot be removed or demoted
- [x] AC-05 one-time link returned once, stored only as a hash, replay returns no second link
- [x] AC-06 lifetime unset: creation fails closed, nothing written, no default in code, no expiry job
- [x] AC-07 acceptance in one transaction, audited, with events; every bad link one refusal
- [x] AC-08 administrator removes members of their own organization only; roles end in the same transaction
- [x] AC-09 `CloseAccount` ends organization roles, memberships and pending invitations; deletion keeps the history
- [x] AC-10 `GetOrganizationMemberships` and `ListOrganizationMembers` purpose-built DTOs authorised by scope
- [x] AC-11 port check recorded in the plan; port graph acyclic
- [x] AC-12 OpenAPI, error catalog, event registry and generated client current; contract gate and architecture suite pass
- [x] AC-13 no link, secret or token in any log, event, metric, row or error (capture tests)
- [x] AC-14 multi-administrator and household-invitation questions recorded and raised

Open and not decided here: OD-W3-08 (the lifetime value) and whether an organization may have more than one `contractor_admin`.
