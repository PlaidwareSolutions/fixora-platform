# ADR-0012: Role vocabulary

**Status:** Accepted (2026-11-02, by the founder; proposed and merged through PR #147, merge commit `fac8cf7`)

## Context

Wave 1 builds the Customer & Identity domain (FIX-ID-001 to 005), which owns "roles, permissions, role-permission links, memberships and access grants" (`docs/04-domains/01-customer-identity.md:16,39-53`), and implements the `Authorizer` port of FIX-PLAT-005 (`platform/auth/src/authorizer.ts:97-112`). It covers the role vocabulary together with the actor and permission vocabularies that roles depend on. Four vocabularies that this work must use are undecided or in conflict.

1. **Three role lists disagree** (progress report finding Z-6, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:607`):
   - Initial Deployment Specification (IDS) section 28 lists eleven roles "at minimum", flat, including the household terms `HOUSEHOLD_MEMBER` and `AUTHORIZED_PAYER`, and states "Permissions should be finer grained than role names" (`docs/02-architecture/initial-deployment-specification.md:1459-1480`).
   - Master Business Plan section 8.1 lists nine roles: it adds "management" and omits the household member, the authorized payer and the market admin (`docs/01-business/master-business-plan.md:555-565`). Its surface table names "Contractor admin" and "Founders/admin" (`:378-398`).
   - Holistic Business Capabilities section 3 lists household roles only: "owner, spouse, tenant, property manager, family member, guest and authorized payer", and says "Property access and financial authority should not be assumed to be the same thing" (`docs/01-business/holistic-business-capabilities.md:62-78`).
   - The application specifications add audience terms: dispatch operators, contractor owners, office managers, market managers, policy/configuration owners (`docs/03-apps/*-specification.md:18`).
2. **No actor-type vocabulary exists** (finding S-5, `COFOUNDER_DEVELOPMENT_PROGRESS.md:616`). FIX-EVT-001 decision D5 fixed the envelope's flat `actor_type` and `actor_id` fields with founder approval but no value set (`docs/implementation/FIX-EVT-001-plan.md:23`); the schema accepts any non-blank string and a UUID (`contracts/events/envelope.v1.schema.json:35-36`). Today's values are role names: `homeowner` (`docs/05-platform/canonical-event-catalog.md:51`; `contracts/events/customer-identity/consent_granted.v1.examples.json:10`), `operations` (same file `:36`), `technician` (`platform/outbox/README.md:41`; IDS section 14, `initial-deployment-specification.md:999`). The audit package takes `{ type, id }` from its caller and states that no vocabulary is approved (`platform/audit/src/record.ts:22-31`).
3. **No system actor exists** (finding A-14, `COFOUNDER_DEVELOPMENT_PROGRESS.md:603`). A principal is `anonymous` or `authenticated` only (`platform/auth/src/principal.ts:34-50`), so a job, an event consumer or a signed webhook has no actor to write. FIX-DATA-007 and FIX-ID-004 are the first Wave 1 writers that need one.
4. **No internal actor identifier exists** (finding Z-3, `:600`): the provider subject must map to an internal `User` through `AuthIdentityReference` (`01-customer-identity.md:53,89`). Founder decision FD-14 statement 3 requires audit rows to refer to a person "only by an internal identifier" whose link to the person is erased on deletion (`docs/01-business/founder-decisions/FD-14-retention-consent.md:20`).

Governing rules: Fixora owns business authorization, enforced server-side (`docs/00-governance/architecture-constitution.md:306-307`); "role + resource relationship + policy", with "Household member may view a property" and "Only authorized payer may approve a charge" as examples (`docs/02-architecture/day4-target-architecture.md:1866-1875`); least privilege (`:1877-1879`); a stale client role cache never grants access (`docs/03-apps/client-experience-standard.md:94-96`); possession of a property ID never grants access, and suspended or closed accounts cannot perform protected mutations (`01-customer-identity.md:90,93`). An `AuthorizationRequest` carries only the principal, a declared permission and an optional `{ type, id }` resource (`authorizer.ts:24-27,56-60`). `Market` and `ServiceRegion` are Home Intelligence entities (`docs/04-domains/02-home-intelligence.md:41-43`), and ADR-0011 S5 runs the `Authorizer` in the API pipeline (`docs/adr/ADR-0011-cross-domain-call-pattern.md`), while ADR-0011's Wave 1 port graph gives Customer & Identity no port to Home Intelligence, and S4 forbids one that would close a cycle.

**Authority of the role sources.** CLAUDE.md and Constitution section 32 (`architecture-constitution.md:523-541`) rank recorded founder decisions first and the IDS fifth. FD-01 and FD-14 bind this ADR; neither names roles. Neither the Business Plan nor the Holistic document is in that order or is a recorded founder decision (`docs/01-business/founder-decisions/README.md:3`). So the IDS is the highest-ranked source that names roles; this ADR, once accepted, ranks fourth and may explicitly supersede IDS section 28. The business questions the sources leave open are put to the founder below.

## Decision drivers

- One meaning per term across audit, events, authorization and clients.
- Authority is scoped, and every scope check uses data the `Authorizer` can actually read: a household role must not reach another household, nor a customer role another customer's property.
- Property access and payment authority stay separate (Holistic `:76-78`; Day-4 `:1873`).
- Actor identifiers stay anonymous after deletion (FD-14 statement 3).
- Vendor-neutral: nothing depends on the identity provider, which is not chosen (`architecture-constitution.md:561`).
- Unblock FIX-ID-001, FIX-ID-004, FIX-DATA-007, FIX-RISK-005 and the homeowner clients without inventing business roles.

## Options considered

Roles:

| Option | Description | Consequences |
| --- | --- | --- |
| A. IDS section 28 roles as flat, unscoped assignments | Eleven role rows assigned platform-wide | A payer or member of one household holds that role everywhere; household and platform authority share one table; the Business Plan and Holistic terms stay unmapped |
| **B. Layered vocabulary (recommended)** | Scoped roles, household roles and access grants map to declared permissions inside the `Authorizer` | Every source term has one home and a defined scope; needs schema columns in FIX-ID-001 |
| C. Permissions only | No roles; permissions granted to users directly | Contradicts IDS section 28, Business Plan 8.1 and Day-4 34.2; per-permission administration of privileged access is error-prone |
| D. Defer to FIX-ID-001 | Implementation chooses as it goes | Constitution section 31 forbids implementation silently deciding auth architecture (`architecture-constitution.md:505-521`) |

Actor types: (i) role names as actor types, as today's examples do: a user with two roles has no single type, and audit would record authority rather than identity; (ii) **a closed set `user`, `system`, `anonymous` (recommended)**.

## Decision

Option B for roles and option (ii) for actor types.

**Principal (authentication).** R1: unchanged, `anonymous` or `authenticated` with provider label and subject only (`principal.ts:34-50`). A principal never carries a role, permission or User id. Roles or groups in provider claims are ignored.

**Actor (who performed a recorded action)**, used by `platform.audit_events`, the event envelope and the outbox:

- R2: `actor_type` is exactly one of `user`, `system`, `anonymous`. Adding a value amends this ADR.
- R3: `user` means `actor_id` is the internal `identity` User id, resolved from the principal through `AuthIdentityReference`, never a provider subject, e-mail or phone. A User id is never reassigned. Deleting a user erases the `AuthIdentityReference` and profile data that link the id to a person (FD-14 statement 3) and never rewrites `actor_id` in audit or outbox rows.
- R4: `system` means `actor_id` is a registry entry of a kind other than `anonymous`.
- R5: `anonymous` is allowed only on a public unauthenticated write that its requirement explicitly approves; `actor_id` is the registry's single `anonymous` entry. No Wave 1 requirement is known to need it: the FD-01 out-of-area waitlist is joined by a homeowner who has an account (`FD-01-launch-corridor.md:24`), so it writes `user`.
- R6: a role name is never an actor type. An operations agent acting on a homeowner's case is `user` with the agent's own id. The application specifications exclude unrestricted impersonation (`docs/03-apps/operations-app-specification.md:360`; `management-app-specification.md:359`). Any restricted impersonation or acting on behalf needs an amendment of this ADR, keeps `actor_type` `user` with the operator's id, and records the subject separately.

**System-actor registry.** One versioned JSON contract under `contracts/schemas/`, created by FIX-ID-001. Each entry: `key`, `actor_id` (a fixed UUID, never reused, never a User id), `kind` (`job`, `consumer`, `webhook`, `automation` or `anonymous`), `owner` (requirement or domain) and a description. Keys are lowercase kebab-case segments, dotted where needed, because a consumer's key equals its ADR-0011 T3 consumer name (`<domain>.<handler>`, domain directories being kebab-case); role keys differ (R8) because they follow the IDS names. R7: entries are append-only; exactly one entry has kind `anonymous`. Initial entries: `anonymous` (FIX-ID-001); `retention-expiry` (FIX-DATA-007); one per Customer & Identity consumer and one for the `AccountDeletionWorkflow` job (FIX-ID-004); one per Home Intelligence consumer (FIX-HOME-005); `trust-risk.policy-effective-date-activation` (FIX-RISK-004, ADR-0010 PE-16). Each requirement that adds a system actor adds its entry. An unauthenticated provider webhook writes as its adapter's `webhook` entry, which closes A-14. A system actor is not a principal and does not pass through `authorize`; the domain operation a job or consumer calls names which system actors may invoke it.

**Role (`identity.Role`)**, a named bundle of permissions assigned with `AssignRole`:

- R8: role keys are lowercase snake_case. Each role has a kind (`customer`, `partner`, `staff`) and one scope type (`platform`, `market`, `organization`). An assignment names its scope id (none for `platform`) and grants nothing outside it. An `organization` role grants only while the user has an active `OrganizationMembership` there (IDS section 27, `initial-deployment-specification.md:1438-1455`).
- R9: in Wave 1 the `Authorizer` resolves `platform` scope only and denies any permission held only through a `market` or `organization` assignment, because a request carries no market or organization and those entities belong to other domains. The first requirement that seeds such a role amends this ADR to choose either (a) the route resolves the resource's market or organization from the owning domain's facade and passes it in an extended `AuthorizationRequest` (a FIX-PLAT-005 port change), or (b) a declared Customer & Identity port to the owning domain, added to ADR-0011's port graph (S2, S4). Option (b) is unavailable where the owning domain already depends on Customer & Identity: Home Intelligence does (`GetEffectiveConsent`), so a `market` scope needs (a).
- R10: role and household-role keys are data. Outside `domains/customer-identity` they appear only as opaque strings in identity administration and invitation APIs, `ROLE_*` event payloads and display; the household-role values are an enum in the public invitation contract. No package outside `domains/customer-identity` makes an authorization decision by comparing them; `authorize` accepts only a permission declared with `definePermission` (`platform/auth/src/authorize.ts:116-117`).
- R11: `Role`, `Permission` and `RolePermission` rows are written only by Customer & Identity migrations or commands (ADR-0011 T1). A requirement that declares permissions lists, in its requirement file, each key, its resource type (R17) and the roles or household roles meant to hold it; the change that applies them lands in the Customer & Identity package, in that requirement's PR or a FIX-ID follow-up, and is reviewed as a Customer & Identity change.
- R12: Wave 1 seeds two roles: `homeowner` (customer, platform) and `platform_admin` (staff, platform). By default `platform_admin` holds the ADR-0010 PE-18 policy lifecycle and decision-read permissions (`docs/adr/ADR-0010-policy-engine-semantics.md`). ADR-0010 PE-19 still rejects an approver who created the version, so approving a policy needs two people holding `platform_admin` in Staging and Production; in Development a sole holder may approve their own version with a recorded reason (ADR-0010 OD-0010-1, decided by the founder on 2026-11-02). Other roles are classified below and seeded by their owning waves.

**Household role (`identity.HouseholdRole` on a `HouseholdMember`)** and **property access grant**:

- R13: household roles are never `Role` rows and never assigned with `AssignRole`. `CreateHousehold` grants the creator `owner` (inside the `RegisterUser` transaction if FIX-ID-002's plan has registration create the first household, ADR-0011 "Account registration"; FIX-HO-001 follows that result); anyone else gets a household role only through invitation and acceptance (`01-customer-identity.md:75-78,103-104`). A household role grants only on its own household and on properties for which that household holds an active household grant (R14).
- R14: a `PropertyAccessGrant` names one property and one grantee, either a household or a user. A household grant gives each active member the property permissions of their household role; the grant created on `PROPERTY_CREATED` (ADR-0011 "Property creation", sub-decision P-a) is a household grant to the household in the payload. A user grant carries its own limited permission set and is the mechanism for tenants and guests in a later wave; they are not household roles (OD-0012-1, decided 2026-11-02). Revoking a grant or ending a membership takes effect on the next request.
- R15: no household role implies payment authority. Payer authority, if Commerce needs it, is a separate household role (`authorized_payer`) added by amending this ADR in Commerce's wave; it is not a Wave 1 household role (OD-0012-1).
- R20: household roles and their rules, decided by the founder on 2026-11-02 (OD-0012-1 and FIX-ID-005's OD-ID-005-01, founder decision round of 2026-11-02, recorded in PR #146):
  - Wave 1 has exactly two household roles, `owner` and `member`. A household may have several owners. Tenant, guest and property manager are not household roles; they become grants in later waves (R14).
  - Removing or demoting a household's last owner is refused. The last owner may always close their account (FD-14 statement 2). `CloseAccount` ends the closing user's memberships in the same Customer & Identity transaction. If the user was a household's last owner and another member remains, that transaction promotes the remaining member with the earliest membership start (ties broken by the lowest membership id) to `owner`, and the promotion is published as an Identity event so that the member is notified. Delivering the notice needs a messaging channel, which arrives with the Engagement domain; no Wave 1 household can have a second member, because invitations fail closed (FIX-ID-002). If no member remains, the household is left without members and its grants give no access.
  - Only owners invite members, revoke a property's access or close the household's grants. Members view and edit property details.
  - No Wave 1 command removes or demotes a member: member removal is deferred to the wave that ships invitations (OD-ID-003-02, decided 2026-11-02). The last-owner rule is a domain invariant that those commands meet when they arrive.

**Permission.**

- R16: every handler and query authorizes a declared permission, never a role name. Keys follow the platform grammar (`platform/auth/src/permission.ts:12-13`: two or more lowercase dotted segments, hyphens allowed), conventionally `<resource>.<action>` as in `property.create` (ADR-0011 "Property creation"), owned by the declaring domain.
- R17: each `identity.Permission` row records either no resource type or exactly one (for example `household`, `property`). A resource-bound permission is allowed only when the request names a resource of that type and either (a) the user's household role on that household, or a grant to that property (R14), yields it; or (b) a `staff` role whose resolved scope contains the resource holds it. `customer` roles, including `homeowner`, hold only permissions with no resource type, so a customer reaches a household or property only through (a). A request that omits a required resource is denied.
- R18: the `Authorizer` denies every protected mutation to a `SUSPENDED` or `CLOSED` user whatever their roles, grants or household roles (`01-customer-identity.md:93`). A permission usable in an approved recovery or privacy flow is marked so on its `Permission` row by the requirement that declares it; this ADR marks none. The flows a mark opens to each account status are those FIX-ID-003 approves.
- R19: roles, household roles and grants map to permissions only inside the Customer & Identity `Authorizer`. Clients shape navigation from the effective permissions in `GetCurrentUserContext` (`01-customer-identity.md:134`), never from role names.

### Mapping of every source term

| Source term | Source | Canonical home | Status |
| --- | --- | --- | --- |
| `HOMEOWNER`, homeowner | IDS 28; BP 8.1; homeowner spec 18 | role `homeowner`, customer, platform; self-service permissions only (R17) | Wave 1 seed |
| `HOUSEHOLD_MEMBER`; family member; spouse | IDS 28; Holistic 3 | household role `member`: views and edits property details (R20); spouse and family member are relationship labels, not authority | Wave 1 seed (OD-0012-1, decided 2026-11-02) |
| owner (household) | Holistic 3 | household role `owner`: administers the household (R20); not legal title | Wave 1 seed (OD-0012-1, decided 2026-11-02) |
| `AUTHORIZED_PAYER` | IDS 28; Holistic 3; homeowner spec 18 | household role `authorized_payer` (R15), reserved for Commerce | not in Wave 1 (OD-0012-1); Commerce's wave |
| tenant, guest | Holistic 3 | user grant (R14), not a household role | decided 2026-11-02 (OD-0012-1); grants in a later wave |
| property manager | Holistic 3; Day-4 4.4 | partner organization, not a household role; an organization grantee is added by amendment in its wave | decided 2026-11-02 (OD-0012-1); later wave |
| `TECHNICIAN` | IDS 28; BP 8.1; technician spec 18 | role `technician`, partner, organization (R8, R9) | proposed default, Wave 3; OD-0012-2 |
| `CONTRACTOR_ADMIN`; contractor owner, office manager | IDS 28; BP 8.1, 389; contractor spec 18 | role `contractor_admin`, partner, organization | proposed default, Wave 3; OD-0012-2 |
| `OPS_AGENT`; dispatch operator | IDS 28; BP 8.1; operations spec 18 | role `ops_agent`, staff, market; dispatch is a permission set | proposed default, Wave 8 |
| `AI_REVIEWER` | IDS 28; BP 8.1 | role `ai_reviewer`, staff, market; AI output itself is a `system` actor | proposed default, owning wave |
| `FINANCE_OPERATOR` | IDS 28; BP 8.1 | role `finance_operator`, staff, platform | proposed default, owning wave |
| `RISK_CLAIMS_OPERATOR` | IDS 28; BP 8.1 | role `risk_claims_operator`, staff, market | proposed default, owning wave |
| `MARKET_ADMIN`; market manager | IDS 28; management spec 18 | role `market_admin`, staff, market | proposed default, Wave 8 |
| `PLATFORM_ADMIN` | IDS 28; BP 8.1 | role `platform_admin`, staff, platform (R12) | Wave 1 seed |
| management; Founders/admin | BP 8.1, 397 | not in IDS | OD-0012-3 |
| policy/configuration owners; product/AI/partner administrators | management spec 18 | permission sets held by staff roles, not roles | classified |
| `actor_type` `homeowner`, `operations`, `technician` | catalog 51; IDS 14; event examples; outbox README | `user` (R6) | decided |

A "proposed default" kind and scope type is confirmed or changed by the wave that seeds the role, by amending this ADR. Separation of duties for policy changes is decided by ADR-0010 PE-19; step-up, MFA and separation of duties for refunds, payouts and credential overrides stay open, so finding Z-7 is only partly closed; its owner is the identity provider founder round held before FIX-HO-001 (OD-HO-001-04 of the Wave 1 plan).

## Consequences

- **FIX-ID-001:** `Role` gains kind and scope type, assignments a scope id; `Permission` gains resource type and the recovery mark (R17, R18); `PropertyAccessGrant` gains a grantee type; seeds `homeowner` and `platform_admin`; `HouseholdRole` seeds `owner` and `member` (R20); creates the system-actor registry; `AuthIdentityReference` closes Z-3.
- **FIX-ID-001 minimum supporting work:** the envelope's `actor_type` becomes the enum of R2, narrowing FIX-EVT-001 D5; the founder's acceptance of this ADR covers that narrowing. `recordAuditEvent` and `outbox.append` validate actors against R2 to R5. Tightening v1 is safe because no producer exists outside tests (one registered event, `contracts/events/registry.json`); tests and examples change to `user`.
- **FIX-ID-002:** `AssignRole`/`RevokeRole` take role key and scope; `CreateHousehold` grants `owner`; `CloseAccount` applies the R20 promotion; invitations carry the household-role enum; `GrantPropertyAccess` takes a grantee; `GetCurrentUserContext` returns effective permissions.
- **FIX-ID-003:** the R20 invariants (several owners allowed, the last owner never removed or demoted, promotion when the last owner closes their account), the invitation state machine, and R18.
- **FIX-ID-004:** `ROLE_ASSIGNED`/`ROLE_REVOKED` payloads carry role key, scope type and scope id as opaque strings; the R20 promotion has its own event; the `PROPERTY_CREATED` consumer creates a household grant; each consumer and the `AccountDeletionWorkflow` job writes as its registered system actor.
- **FIX-ID-005:** the `Authorizer` (R8 to R20) with the R20 owner and member permission sets, and the tests under Verification.
- **FIX-HOME-002 and FIX-HOME-006:** declare permissions under R16 and R17 (resource-bound ones with `household` or `property`; those `homeowner` holds, such as FIX-HOME-006's, with no resource type) and pass the resource at the route; FIX-HOME-005's consumers write as their registered system actors.
- **FIX-RISK-001 to 005:** declare the ADR-0010 PE-18 permissions under R11 with `platform_admin` as intended holder; FIX-RISK-004's job writes as its registered system actor; FIX-RISK-005 tests PE-19 with two `platform_admin` users.
- **FIX-VS-001, FIX-HO-001 to 003:** sign-in yields a `user` holding `homeowner`; joining the FIX-HOME-006 waitlist from FIX-HO-002 writes `user`; household entry uses `owner` and `member` (R20); navigation follows R19.
- **FIX-DATA-007:** writes as `retention-expiry`.
- **Superseded or to amend (not edited here):** IDS section 28 (classification superseded; terms kept); IDS section 14 example (`initial-deployment-specification.md:999`); canonical event catalog section 3 example (`canonical-event-catalog.md:51`); `consent_granted.v1.examples.json:10,36`; `platform/outbox/README.md:41`; the comment in `platform/audit/src/record.ts:22-27`; progress report rows A-14, S-5 (resolved on acceptance), Z-6 (resolved for engineering; household roles decided by OD-0012-1; OD-0012-2 and OD-0012-3 still open) and Z-7 (partly). The Business Plan and Holistic documents are not changed; founder decision records reconcile them.

## Open founder decisions

| # | Question | Needed before | Recommendation |
| --- | --- | --- | --- |
| OD-0012-1 | Which household roles exist in Wave 1; whether a household may have several owners; whether tenant, guest and property manager are household roles or grants; what happens when the last owner closes their account | FIX-ID-001's household-role seed, FIX-ID-002 (`CreateHousehold`, invitations), FIX-ID-003, FIX-HO-001 | **Decided 2026-11-02 by the founder** (founder decision round of 2026-11-02, recorded in PR #146), recorded as R20: `owner` and `member`; several owners allowed; the last owner cannot be removed or demoted but may always close their account (FD-14 statement 2, `FD-14-retention-consent.md:19`), and on that closure a remaining member is promoted to owner and notified; tenant, guest and property manager are not household roles (grants later, R14). The member promoted is the one with the earliest membership start, an engineering rule stated in R20. `authorized_payer` stays reserved for Commerce |
| OD-0012-2 | Is the contractor company admin a distinct role from the technician; are owner and office manager separate; is a sole-proprietor technician also its company's admin | Wave 3 (FIX-SUP-001, FIX-CON-001); interacts with FD-05 (`master-business-plan.md:1123-1125`) | one `contractor_admin` per organization; owner and office manager not separate; a sole proprietor holds both roles in a one-person organization |
| OD-0012-3 | Is "management" (founders) a role distinct from `platform_admin` | FIX-MGMT-001 (Wave 8) | a distinct read-mostly `management` role, so dashboards carry no admin write authority (Day-4 `:1877-1879`) |

## Verification

- **Contract tests (`pnpm test:contract`):** the envelope rejects an `actor_type` outside R2; the registry has unique keys and UUIDs, a valid `kind`, exactly one `anonymous` entry, an owner, and no entry removed between versions.
- **Platform unit tests:** `recordAuditEvent` and `outbox.append` reject an unknown `actor_type`; `system` with an unregistered id or the `anonymous` id; `anonymous` with any other id; `user` with a registry id.
- **Architecture test (`pnpm test:architecture`), new rule added by FIX-ID-005:** in `apps/*/src` and `domains/*/src` outside `domains/customer-identity`, no comparison (`===`, `!==`, `includes`, `case`) of a member named `role`, `roles`, `householdRole` or `household_role` with a string literal (R10). It is a static guard like `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`, not proof. `ARCH_DOMAIN_INTERNAL_IMPORT` keeps the catalog repositories private.
- **Integration test (FIX-ID-005, API composition):** every permission a route authorizes has an `identity.Permission` row with the same key and resource type, and every `RolePermission` row names a declared key.
- **FIX-ID-005 authorization matrix:** a `homeowner` is refused on another household and on its property; a member of H1 is refused on H2's property; household-grant access follows the member's household role; a user grant allows only its own set; no household role holds a payer permission (R15); an owner may invite, revoke a property's access and close the household's grants, while a member may only view and edit property details (R20); when a household's last owner closes their account, the earliest remaining member becomes owner in the same transaction, and with no member left the household's grants give no access (R20); a resource-bound permission without a resource is denied; a `market` or `organization` assignment grants nothing in Wave 1; `platform_admin` is allowed through R17 (b); a `SUSPENDED` or `CLOSED` user is denied protected mutations whatever their roles; `RevokeRole`, grant revocation and the end of a membership at account closure take effect on the next request; provider-claim roles grant nothing; a system-actor operation refuses an unlisted system actor.
