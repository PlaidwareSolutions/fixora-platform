# FIX-PLAT-005 - Implementation Record

**Requirement:** FIX-PLAT-005 - Authorization/permission framework
**Wave / Sequence:** 0 - Platform Foundation / 14 of 41
**Branch:** `req/FIX-PLAT-005` (created from `main` commit `e6ff007`, equal to `origin/main`)
**Plan approved:** 2026-10-03, Phase 1 human-reviewed with the binding amendments of section 1.24
**Status:** VERIFIED AND APPROVED; requirement record DONE, merge pending. Implemented and verified
on the branch on 2026-10-03 with the requirement status kept READY (AM-4); Phase 4 human review
approved the completion report on 2026-10-03 and the requirement record was then transitioned to
DONE with all six acceptance-criteria and all five Definition-of-Done boxes ticked (section 2.8),
in the ID-first implementation commit. The pull request and the merge to `main` are pending, and
the co-founder progress report is untouched; it marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan; section 2 will hold the Phase 2 implementation record after approval.

## 1. Proposed Plan (Phase 1, 2026-10-03)

### 1.1 Understanding

Give the backend one deny-by-default, server-side authorisation primitive that sits on top of the
authentication context of FIX-PLAT-004 and runs before any mutation: a handler or an owning-domain
operation states which declared permission an action needs, optionally on which resource, and
receives either an authorised result or a stable failure, never an implicit allow. Authentication
does not equal authorisation (Architecture Constitution section 16), so an authenticated principal
grants nothing by itself.

The documents agree on a division of labour that fixes the shape of this requirement:

- **Fixora owns business authorisation and its data lives in Customer & Identity.** Roles,
  permissions, role-permission assignments, household roles, property access grants and
  organisation memberships are entities of the Customer & Identity domain in the `identity`
  schema (its specification sections 1 and 3; Initial Deployment Specification section 10), and
  the mapping of a provider subject to an internal user is that domain's (API & Contract
  Specification section 12). That foundation work arrives with FIX-ID-001 in Wave 1. A platform
  package must not import a domain (Repository & Workspace Specification section 6).
- **Authorisation combines role, resource relationship and policy** (Day-4 Target Architecture
  section 34.2; Client & Experience Standard section 6); "possession of a property ID never grants
  access" (Customer & Identity specification section 6). Versioned business policy is FIX-PLAT-006
  and Trust & Risk; audit is FIX-SEC-003.

So FIX-PLAT-005 delivers the **mechanism**, not the data: declared permissions, a narrow
`Authorizer` port that a later identity-domain adapter implements, one `authorize` function that
fails closed on every path except an explicit allow, a deny-all authoriser as the safe default, two
stable errors, and a deterministic test authoriser. It defines no role, no business permission, no
table, no endpoint, no configuration and no policy, and wires nothing: the request handler that
calls it is FIX-API-001's, as with `authenticate`.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (all sections; 3, 5.6, 12.5, 12.6, 13, 16, 17.3, 17.5, 19,
20, 21, 23, 29 to 34 in particular); Claude Build System Reference (sections 1, 3, 8, 11 to 15,
17, 18, 20, 22); Claude Engineering Operating Manual (sections 1 to 7, 10, 12 to 16, 19 to 24);
Repository & Workspace Specification (sections 2 to 8, 11 to 14); Day-4 Target Architecture
(sections 3.3, 3.5, 7.1, 8.5, 8.6, 13.1, 25.3, 34, 36 to 39, 59 to 61, 69); Initial Deployment
Specification (sections 5.3, 5.5, 5A.4, 5A.6, 6, 10, 14, 21, 22, 26 to 30, 39, 46, 50, 51, 58,
59, 61, 69, 72, 73 and the 2026-09-27 amendment); API & Contract Specification (sections 4, 6, 7,
12, 17, 18, 24, 28 to 34); Data Architecture (sections 9, 11, 13, 14, 17, 18, 20); Canonical
Event Catalog (section 3 and the customer-identity events); Railway + Cloudflare Deployment
Manifest (sections 2, 4, 7, 9, 11, 12); Revised Roadmap (sections 8, 9, 31); Customer & Identity
Domain Specification (all sections) and its repository manifest; Trust & Risk and Operations
domain specifications; the operations, management, contractor, homeowner and technician
application specifications and the Client & Experience Architecture Standard; the role statements
of the Master Business Plan section 8.1 and Holistic Business Capabilities section 3; the
requirement and its prompt, the Wave 0 execution sequence and manifest, the catalog entry
(Markdown and YAML); the requirements that depend on this one (FIX-API-006) and its neighbours
(FIX-SEC-003, FIX-PLAT-006, FIX-API-001); the FIX-PLAT-001 to FIX-PLAT-004, FIX-DATA-001 to
FIX-DATA-003 and FIX-SEC-001 implementation records; the co-founder progress report and its
Appendix C; the sources and READMEs of `@fixora/platform-auth`, `@fixora/platform-errors` and
`platform/README.md`; `scripts/validate-workspace.packages.test.mjs`. No ADR exists. FIX-PLAT-004
is merged and its public contract is frozen.

### 1.3 Baseline verification (2026-10-03)

| Check                                       | Result                                                                                                                                                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git checkout main && git pull --ff-only`   | already up to date                                                                                                                                                                                                                     |
| `git rev-parse HEAD` / `origin/main`        | both `e6ff00739776fa428ba2d9739478b7ffc02c4c67` (merge of pull request #28, the FIX-PLAT-004 reconciliation)                                                                                                                         |
| working tree                                | clean; branch `req/FIX-PLAT-005` created                                                                                                                                                                                               |
| `node scripts/progress-metrics.mjs`         | catalog 208; DONE 13, IN PROGRESS 0, NOT STARTED 195, BLOCKED 0; last completed FIX-PLAT-004; next FIX-PLAT-005; awaiting merge none                                                                                                  |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites the substantive FIX-PLAT-004 merge `4d6faf2`, `main` is `e6ff007`). Known recursive-SHA condition, recorded in Appendix C; not touched here |
| ADRs                                        | none (`docs/adr` holds only its README)                                                                                                                                                                                                |

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-PLAT-005.md`)

| Field              | Value                                                                                                                                                                                                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title              | Authorization/permission framework                                                                                                                                                                                                                                                                          |
| Status             | READY                                                                                                                                                                                                                                                                                                       |
| Wave / sequence    | 0 - Platform Foundation; 14 of 41; priority P0                                                                                                                                                                                                                                                              |
| Owner              | `platform/authz`                                                                                                                                                                                                                                                                                            |
| Dependencies       | FIX-PLAT-004 (requirement file, execution sequence and execution manifest agree; DONE on `main`)                                                                                                                                                                                                            |
| Required reading   | Customer & Identity Domain Specification                                                                                                                                                                                                                                                                    |
| Business objective | "Implement deny-by-default server authorization primitives", reusable by later requirements without unapproved product, legal, commercial or distributed-systems decisions                                                                                                                                 |
| Authorization      | "Any HTTP/admin/privileged surface introduced must deny by default and enforce server-side authorization"                                                                                                                                                                                                  |
| Alternative flows  | vendor/library not fixed: interface and test fake; a choice that materially constrains architecture: ADR                                                                                                                                                                                                   |
| Failure flows      | material conflict: stop the portion; unsafe action: fail closed; dependency unavailable: explicit failure, never ambiguity as success                                                                                                                                                                      |
| Acceptance         | AC-01 unauthorized actors fail before mutation; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report records files, tests, config, security/observability, open decisions |
| Definition of Done | acceptance criteria pass; applicable lint/typecheck/architecture/unit/integration/contract/migration/build checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden architecture/commercial decision                             |
| Tests              | unit (validation/error/adapter behaviour); integration (real boundary where practical); contract (when affected); E2E (only for a deployable/cross-process foundation); failure (at least one negative path)                                                                                               |
| Out of scope       | Wave 1+ journeys; production Railway project (FIX-DEP-003); thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                                                                             |

### 1.5 Governing sources and the constraint each imposes

| Source                                                                                       | Constraint on FIX-PLAT-005                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Constitution 16; Day-4 8.6 rule 7; Client Standard 5, 6                                      | authentication is not authorisation; an authenticated principal grants nothing; UI hiding is not authorisation; a stale client role cache never grants access                                                                                                       |
| Constitution 20.1, 20.2; Initial Deployment Specification 27; API & Contract Specification 12 | Fixora owns business authorisation, enforced server-side; the identity provider is never the source of roles or permissions; "API authorization is resource/action specific"                                                                                          |
| Constitution 23; Day-4 3.5, 39.1; Customer & Identity specification 17                       | fail closed for authorisation; ambiguity never becomes success                                                                                                                                                                                                         |
| Customer & Identity specification 1, 3, 6, 7, 8; Initial Deployment Specification 10, 28     | roles, permissions, role-permission links, memberships and access grants are owned by Customer & Identity in `identity`; handler order is authenticate, authorise resource/action, load aggregate, ..., evaluate policy; queries are authorised too; permissions are finer than role names |
| Day-4 34.1, 34.2, 34.3; Operations specification 6.5                                         | role + resource relationship + policy; relationship facts narrow access and never widen it beyond the role; workers and integrations also need least privilege                                                                                                        |
| Constitution 3, 30; Workspace Specification 6                                                | a platform package never imports a domain; domains and apps depend on platform abstractions; the identity data must reach the primitive through an injected port                                                                                                     |
| Constitution 13, 13.1; Day-4 37; Build System Reference 14                                   | policy, configuration, feature flags and authorisation are distinct capabilities; flags never replace authorisation; versioned policy is FIX-PLAT-006                                                                                                                  |
| Constitution 12.5, 21; Day-4 25.3; Initial Deployment Specification 61                       | privileged actions and overrides record actor, authority, action, target and reason; the authorised result should carry what audit needs (FIX-SEC-003 persists it)                                                                                                    |
| Constitution 17.3, 17.5; Initial Deployment Specification 5A.4                               | replay re-authorises; a decision is evaluated at execution time and never stored as a durable grant                                                                                                                                                                  |
| Data Architecture 20                                                                         | no authorisation-sensitive caching without a revocation stance; the primitive caches nothing                                                                                                                                                                          |
| API & Contract Specification 6, 7; Initial Deployment Specification 50, 51                   | 403 is "authenticated but unauthorized/policy denied"; 404 may be "intentionally hidden"; the body code is authoritative; categories are `AUTH_*` to `INTERNAL_*` with no authorisation-specific category; "missing authorization" is not retryable                    |
| `@fixora/platform-errors` (FIX-PLAT-003)                                                     | the category and status lists are closed; 403 is a permitted status; a code is declared once by its owning requirement with an explicit category                                                                                                                     |
| `@fixora/platform-auth` (FIX-PLAT-004)                                                       | the `Principal` carries no actor identifier, role or permission; `AUTH_REQUIRED` already covers the anonymous case; the package is server-only by evidence (Node.js preset)                                                                                           |
| Constitution 31, 33; Operating Manual 5                                                      | a material security/auth pattern change needs an ADR; the identity provider is unresolved; no external authorisation engine is approved                                                                                                                              |
| Operating Manual 3, 4, 12 to 16, 20, 23, 24                                                  | pre-code plan; architecture gate; authorisation-negative and failure tests; checks before completion; ID-first commit; completion report with the `Progress report:` line; progress-report rules                                                                     |

### 1.6 Discrepancy table

| #   | Topic                             | Source A                                                                                                    | Source B                                                                                                                                       | Proposed interpretation                                                                                                                                                                                            | Human approval |
| --- | --------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| 1   | Package location                  | Requirement: owner `platform/authz`                                                                         | Workspace Specification 2 approves `platform/auth/` and no `authz/`; `platform/README.md` lists FIX-PLAT-005 on the `auth/` row; Initial Deployment Specification 6 names `AuthPlatformModule` only | treat `platform/authz` as an ownership label; implement inside the approved `platform/auth` directory as separate authorisation modules of `@fixora/platform-auth`; a new `platform/authz` package is the alternative and would deviate from the workspace layout | **yes (D-1)**  |
| 2   | Catalog metadata                  | Catalog: `deps: '-'`, owner `platform`                                                                      | Requirement, sequence, manifest: FIX-PLAT-004; owner `platform/authz`                                                                          | follow the requirement; extend the existing Appendix C catalog rows (finding Z-1); catalog untouched                                                                                                               | no (precedent) |
| 3   | No authorisation error category   | API & Contract Specification 6 and Initial Deployment Specification 50: twelve categories, none for authorisation | API & Contract Specification 7: 403 "authenticated but unauthorized/policy denied"                                                             | the denial code takes category `AUTH`, status 403, beside the FIX-PLAT-004 `AUTH_*` codes; `POLICY` stays for FIX-PLAT-006's policy denials; no category is added                                                   | **yes (D-3)**  |
| 4   | 403 or 404                        | API & Contract Specification 7: "404 not found or intentionally hidden"                                     | no source states when a resource is hidden rather than denied                                                                                   | the primitive only denies (403); hiding a resource as 404 is the owning handler's or domain's decision; recorded (Z-5)                                                                                              | **yes (D-3)**  |
| 5   | No internal actor identifier      | API & Contract Specification 12: provider subject maps to an internal user, then memberships/roles           | FIX-PLAT-004 `Principal`: provider label and subject only; mapping is Customer & Identity's (FIX-ID-001)                                        | the `Authorizer` port receives the authenticated principal and resolves the subject itself; the primitive defines no actor identifier and no mapping                                                              | no             |
| 6   | Role vocabulary                   | Initial Deployment Specification 28: eleven initial roles                                                   | Master Business Plan 8.1 and Holistic Business Capabilities 3 list different role and household-role sets                                      | no role is defined here: roles are identity-domain data and "permissions should be finer grained than role names"; recorded (Z-6)                                                                                  | no             |
| 7   | Step-up, MFA, separation of duties | Day-4 8.5 "MUST use stronger authorization"; Master Business Plan 8.1 "separation of duties"                | Operations application 17 "consider recent-auth"; Management application 17 "can be introduced"                                                | none implemented; no field is reserved speculatively; recorded (Z-7)                                                                                                                                                | no             |
| 8   | Authorisation deliverable         | Initial Deployment Specification 73: "Authorization framework works"; Revised Roadmap 8: "Authorization framework" | Initial Deployment Specification 69 and 72 list no authorisation item                                                                         | the completion criterion is met by the primitive and its tests; recorded only                                                                                                                                       | no             |
| 9   | Section reference                 | `platform/auth/src/principal.ts` cites Customer & Identity "sections 1 and 6.1"                             | the specification has invariant 1 of section 6, no 6.1 subsection                                                                               | a comment inaccuracy of FIX-PLAT-004; recorded (Z-10), not changed unless approved                                                                                                                                  | no             |
| 10  | Source-of-truth order             | Constitution 32 ranks the Constitution second                                                               | Build System Reference 20 omits it                                                                                                              | existing finding A-11; nothing to add                                                                                                                                                                               | no             |

### 1.7 Current-state inventory

| Area                                  | State                                                                                                                                                                                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/auth/` (FIX-PLAT-004)       | `@fixora/platform-auth`, server-only (Node.js preset), entries `.` (18 runtime exports) and `./testing` (the fake provider); runtime deps `@fixora/platform-errors`, `@fixora/shared-types`; 44 tests; README states "nothing here authorises (FIX-PLAT-005)" and "No 403 is defined" |
| `platform/authz/`                     | does not exist; not in the workspace layout                                                                                                                                                                                             |
| `platform/policy/`, `platform/audit/` | not created; FIX-PLAT-006 and FIX-SEC-003                                                                                                                                                                                               |
| `@fixora/platform-errors`             | twelve categories (no authorisation category), statuses include 403; `AUTH_*` codes exist only from FIX-PLAT-004; `DATABASE_UNAVAILABLE` is `INTERNAL`/503/retryable, the precedent for an in-process dependency outage               |
| `domains/customer-identity`           | skeleton: contracts export nothing; manifest transcribes `Role`, `Permission`, `RolePermission`, `PropertyAccessGrant`, `OrganizationMembership`, `GetPermissions`, `GetCurrentUserContext`, `AssignRole`, `RevokeRole`; no table      |
| `apps/api`                            | skeleton; no server, handler or bootstrap (FIX-API-001)                                                                                                                                                                                 |
| Events                                | `ROLE_ASSIGNED`, `ROLE_REVOKED`, `PROPERTY_ACCESS_GRANTED/REVOKED`, `USER_SUSPENDED` are customer-identity events; no authorisation-decision event exists; none is proposed                                                             |
| Configuration                         | no `authz` configuration category exists (Initial Deployment Specification 30); none is proposed                                                                                                                                        |
| Workspace validator snapshot          | `scripts/validate-workspace.packages.test.mjs` lists every package; unchanged under D-1, one line under the alternative                                                                                                                 |

### 1.8 Requirement dependency audit

| Kind                       | Value                                                                                                                         | Status                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Declared                   | FIX-PLAT-004                                                                                                                  | DONE on `main`             |
| Catalog                    | `-`                                                                                                                           | discrepancy 2 / Z-1        |
| Implied technical, runtime | `@fixora/platform-auth` (FIX-PLAT-004), `@fixora/platform-errors` (FIX-PLAT-003), `@fixora/shared-types` (FIX-REPO-003)       | DONE                       |
| Implied, tooling           | the shared presets and test utilities (FIX-REPO-003); the architecture suite and its browser rule (FIX-REPO-005, FIX-SEC-001) | DONE                       |
| Downstream consumers       | FIX-API-006 (depends on this); FIX-API-001 (calls it from the handler); FIX-ID-001 (implements the port); domains in Wave 1+ | not started                |
| Verdict                    | every prerequisite is DONE and merged; no metadata changes                                                                    |                            |

### 1.9 Ownership and architecture analysis

| Question                         | Answer                                                                                                                                                                                                                                                               |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package                   | `@fixora/platform-auth` at `platform/auth` (D-1), as new modules separate from the authentication modules                                                                                                                                                         |
| Level                            | platform cross-cutting mechanism; no aggregate, entity, state machine, business permission, role or policy                                                                                                                                                         |
| Who owns the authorisation data  | Customer & Identity (roles, permissions, role-permission links, memberships, access grants), delivered from FIX-ID-001 by implementing the `Authorizer` port; nothing here stores or caches it                                                                     |
| May import it                    | `apps/api`, `apps/worker`, `apps/ai-worker` handlers and bootstraps; domain application layers (declaring their permissions and calling `authorize`); later platform packages that need it                                                                         |
| Must not import it               | browser-bound code of the five web clients (fenced by `ARCH_BROWSER_SERVER_IMPORT` because the package extends the Node.js preset)                                                                                                                                  |
| It must not import               | any domain; `@fixora/platform-database` (no persistence); `@fixora/platform-observability` (no logging, as in FIX-PLAT-004); any vendor or authorisation-engine SDK                                                                                                |
| Dependency direction             | unchanged under D-1: `platform-auth -> platform-errors -> shared-types`; no new edge                                                                                                                                                                                 |
| Relationship and scope checks    | resolved by the port implementation, which receives the permission and the optional resource; the primitive never infers access from possession of an identifier                                                                                                  |
| Policy                           | not evaluated here; FIX-PLAT-006 runs after authorisation (Customer & Identity specification 7 handler order); a policy denial uses its own `POLICY` codes                                                                                                         |
| Audit                            | not written here; the authorised result is a frozen record of principal, permission and resource that FIX-SEC-003 can persist as the "authority" of an action                                                                                                      |
| Speculative abstractions not introduced | role types or catalogues, permission catalogues, permission inheritance or wildcards, resource scope fields (market, organisation, household), multiple authorisers, combinators, caching, step-up or recent-auth fields, approval workflows, impersonation, break-glass, system principals, HTTP middleware or route declarations |

### 1.10 Findings and hand-off audit

Inherited owners are copied verbatim from Appendix C of the progress report; nothing is
reassigned or marked resolved in Phase 1. No inherited finding names FIX-PLAT-005 as its owner;
the auth README and `platform/README.md` name FIX-PLAT-005 only for the authorisation primitives
themselves.

| ID   | Finding                                                                                                                                                         | Current owner                                                                    | FIX-PLAT-005 responsibility                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Z-1  | Catalog lists no dependencies and owner `platform` for FIX-PLAT-005 (extends the V4/D1/M3/T1/SEC-1/A-1 rows)                                                   | Requirements governance                                                          | not responsible; recorded; catalog untouched                                                                                    |
| Z-2  | Requirement owner `platform/authz` is not an approved directory                                                                                                | none recorded                                                                    | decided for this requirement by D-1; the specification is not changed                                                           |
| Z-3  | No internal actor identifier exists; a provider subject must be mapped to an internal user before roles apply                                                  | Customer & Identity, future identity-domain work (inherited hand-off of FIX-PLAT-004) | not responsible; the port receives the principal                                                                                |
| Z-4  | No system or worker actor for background jobs and integrations (inherits A-14)                                                                                 | none recorded (A-14)                                                             | not responsible; `authorize` accepts an authenticated principal only                                                            |
| Z-5  | No source states when a resource is hidden as 404 rather than denied as 403                                                                                    | none                                                                             | the primitive denies with 403 only; hiding is left to the owning handler or domain                                               |
| Z-6  | Three role vocabularies differ (Initial Deployment Specification 28, Master Business Plan 8.1, Holistic Business Capabilities 3)                               | none                                                                             | not responsible; no role is defined                                                                                              |
| Z-7  | Step-up, recent-auth, MFA and separation-of-duties statements differ in strength across documents                                               | none                                                                             | not responsible; nothing implemented or reserved                                                                                 |
| Z-8  | No automated rule guarantees that every privileged handler calls `authorize`                                                                                    | none                                                                             | provides the primitive and the deny-all default; route-level enforcement belongs to the handler composition of FIX-API-001      |
| Z-9  | Once an `Authorizer` throws a value that is not an application error, the primitive cannot tell a programming failure from an outage (the FIX-PLAT-004 limitation, carried over) | none                                                                             | fails closed as `AUTH_AUTHORIZER_UNAVAILABLE`; documented                                                                       |
| Z-10 | `platform/auth/src/principal.ts` cites a Customer & Identity section 6.1 that does not exist                                                                   | none                                                                             | recorded; changed only if approved (D-10)                                                                                        |
| Z-11 | Resource scope (market, organisation, household) is not modelled by the primitive                                                                              | none                                                                             | not responsible; the port implementation resolves scope from the resource; the first requirement that needs a scope field adds it |
| R1, R2 | Error categories as code prefixes; no category for an infrastructure dependency                                                                              | Specification governance (unchanged)                                             | restated: `AUTH_FORBIDDEN` is `AUTH`/403; `AUTH_AUTHORIZER_UNAVAILABLE` follows `DATABASE_UNAVAILABLE` as `INTERNAL`/503        |
| A-11 | Build System Reference 20 omits the Constitution                                                                                                                | none recorded                                                                    | unchanged                                                                                                                        |

### 1.11 Scope

**In scope (tied to the acceptance criteria)**

- Declared permissions: `definePermission` and `isPermissionDefinition` (AC-01, AC-03).
- The `Authorizer` port, its closed decision type and its runtime guard; the `DENY_ALL_AUTHORIZER`
  safe default (AC-01).
- `authorize`, deny by default and fail closed, returning a frozen authorised result; the
  authorisation resource reference (AC-01, AC-03).
- Two stable errors, `AUTH_FORBIDDEN` and `AUTH_AUTHORIZER_UNAVAILABLE`, exported with
  `AUTHORIZATION_ERRORS` (AC-03).
- A deterministic `createFakeAuthorizer` on the existing `@fixora/platform-auth/testing` entry
  (requirement alternative flow) (AC-03).
- Unit, negative, structural and "fails before mutation" tests (AC-01, AC-03); the existing
  architecture suite applied (AC-02).
- Documentation: the package README, `platform/README.md`, `apps/api/README.md`, the root README
  layout row, this record (AC-05, AC-06).

**Out of scope**

- Roles, permissions as business data, role-permission matrices, household roles, memberships,
  access grants, the provider-subject mapping and any internal actor identifier (Customer &
  Identity, FIX-ID-001).
- Any business permission: none is declared here; each owning domain declares its own.
- Policy evaluation, eligibility, suspension rules and policy denials (FIX-PLAT-006, Trust & Risk,
  Customer & Identity).
- Audit persistence (FIX-SEC-003); events and the outbox; logging and metrics.
- HTTP middleware, route permission declarations, anonymous-route policy, 404 hiding, OpenAPI
  security schemes (FIX-API-001, FIX-API-002, owning domains).
- Database tables, migrations, configuration, environment variables, caching, Redis.
- Step-up, recent authentication, MFA, separation of duties, approval workflows, impersonation,
  break-glass, system and worker principals.
- Browser code, `@fixora/auth-client`, client route guards.
- An external authorisation engine or library; an ADR.

### 1.12 Design: files (under D-1)

| Path                                         | Action | Purpose                                                                                                                                         | Required by    |
| -------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `platform/auth/src/permission.ts`            | create | `PermissionDefinition`, `definePermission`, `isPermissionDefinition`, `MAX_PERMISSION_KEY_LENGTH`                                              | AC-01          |
| `platform/auth/src/authorizer.ts`            | create | `AuthorizationResource`, `AuthorizationRequest`, `AuthorizationDecision`, `Authorizer`, `isAuthorizationDecision`, `DENY_ALL_AUTHORIZER`, resource bounds | AC-01          |
| `platform/auth/src/authorization-errors.ts`  | create | `AUTH_FORBIDDEN`, `AUTH_AUTHORIZER_UNAVAILABLE`, `AUTHORIZATION_ERRORS`; FIX-PLAT-004's `errors.ts` and `AUTH_ERRORS` stay unchanged             | AC-03          |
| `platform/auth/src/authorize.ts`             | create | `authorize`, `AuthorizeInput`, `AuthorizeDependencies`, `AuthorizedAction`                                                                      | AC-01, AC-03   |
| `platform/auth/src/testing.ts`               | modify | add `createFakeAuthorizer` and its option and authoriser types beside the fake provider                                                         | AC-03          |
| `platform/auth/src/index.ts`                 | modify | re-export the new runtime values and types; nothing from `testing.ts`                                                                           | AC-01          |
| `platform/auth/src/*.test.ts`                | create | `permission.test.ts`, `authorizer.test.ts`, `authorization-errors.test.ts`, `authorize.test.ts` (section 1.16)                                  | AC-01 to AC-04 |
| `platform/auth/src/index.test.ts`            | modify | the exact root export list grows by the new runtime exports; the testing-entry list adds `createFakeAuthorizer`                                 | AC-01          |
| `platform/auth/src/testing.test.ts`          | modify | add the fake authoriser cases                                                                                                                   | AC-03          |
| `platform/auth/package.json`                 | modify | `description` names authorisation (FIX-PLAT-005); no dependency, export-map or script change                                                    | AC-05          |
| `platform/auth/README.md`                    | modify | authorisation section: purpose, usage before a mutation, port, errors, fake, boundaries, non-claims                                             | AC-05          |
| `platform/README.md`                         | modify | `auth/` row and the "Authentication" contract bullet name the authorisation primitives                                                          | AC-05          |
| `apps/api/README.md`                         | modify | the "not here" entry: the handler of FIX-API-001 calls `authorize` before any mutation; no `Authorizer` adapter exists until FIX-ID-001          | AC-05          |
| `README.md` (root)                           | modify | the `platform/` layout row adds FIX-PLAT-005 (authorisation primitives)                                                                         | AC-05          |
| `docs/requirements/wave-0/FIX-PLAT-005.md`   | modify | Phase 2: status IN_PROGRESS; after Phase 4 approval: DONE and the boxes (D-9)                                                                    | lifecycle      |
| `docs/implementation/FIX-PLAT-005-plan.md`   | modify | this record                                                                                                                                     | AC-06          |

Under the alternative to D-1 the same modules move into a new `platform/authz` package
(`@fixora/platform-authz`, depending on `@fixora/platform-auth`, `@fixora/platform-errors` and
`@fixora/shared-types`), which adds a package scaffold, a lockfile importer, one line in
`scripts/validate-workspace.packages.test.mjs` and a new `platform/README.md` row, and leaves
`platform/auth/src/index.ts` and its tests untouched.

### 1.13 Design: public API

**`definePermission({ key, owner, description })`**

- Declares one permission once, in the package of the requirement or domain that owns it, the way
  `defineError` declares an error. Returns a frozen `PermissionDefinition`.
- `key`: lowercase dotted segments, at least two (for example `fixture.widget.update` in tests), at
  most 128 characters; an implementation convention, not a business vocabulary, and no key is
  declared outside tests in this requirement. `owner`: the owning requirement or domain label,
  non-blank. `description`: non-blank, for documentation and later administration.
- A mistaken declaration fails at module load with a `TypeError` that names the rule broken.
- `isPermissionDefinition(value)` is true only for an object `definePermission` produced (tracked
  internally), so `authorize` cannot be called with an ad-hoc string or a hand-built object.
- Deliberately absent: wildcards, hierarchies, implied permissions, role bundles, a catalog.

**`AuthorizationResource`**

- `{ type: string; id: string }`, optional on a request. `type`: lowercase letters, digits, `_`
  and `-`, at most 64 characters; `id`: non-blank, no control characters, at most 256 characters.
  Implementation safety bounds, not policy. Frozen copies; nothing else carried along.
- The resource names what the action targets so the port implementation can check relationships;
  possession of an identifier grants nothing.

**`Authorizer` (the port)**

- `{ readonly name: string; decide(request: AuthorizationRequest): Promise<AuthorizationDecision> }`
  where `AuthorizationRequest = { principal: AuthenticatedPrincipal; permission: PermissionDefinition; resource?: AuthorizationResource }`
  and `AuthorizationDecision = { kind: 'allow' } | { kind: 'deny' }`.
- An implementation answers only from server-side, current, authoritative data; it throws on
  operational failure. Created once by the process bootstrap and injected; no registry, default
  instance or discovery.
- `isAuthorizationDecision(value)`: accepts only a plain object whose own keys are exactly `kind`
  with one of the two values, reading it once; everything else fails closed.
- `DENY_ALL_AUTHORIZER`: a frozen authoriser named `deny-all` that denies every request. The safe
  default a bootstrap composes until the identity domain provides an implementation, so a
  deployable that forgets to compose one denies rather than allows.

**`authorize(input, deps): Promise<AuthorizedAction>`**

- `input: { principal: Principal; permission: PermissionDefinition; resource?: AuthorizationResource }`;
  `deps: { authorizer: Authorizer }`.
- Order, each step failing closed before the next:
  1. argument validation: a non-principal, an undeclared permission, an invalid resource or an
     invalid authoriser is a programming error (`TypeError`), before anything is consulted;
  2. anonymous principal: throws `AUTH_REQUIRED` (401, FIX-PLAT-004's code) without consulting the
     authoriser; anonymous access is never authorised by this primitive, and a public route simply
     does not call it;
  3. `authorizer.decide(...)`: a thrown `AppError` passes through unchanged (it is already a
     classified failure such as `DATABASE_UNAVAILABLE` and never success); any other thrown value,
     or a return value that is not a decision, becomes `AUTH_AUTHORIZER_UNAVAILABLE` whose cause
     names only the authoriser label and the thrown class name;
  4. `deny`: throws `AUTH_FORBIDDEN` (403);
  5. `allow`: returns a frozen `AuthorizedAction { principal, permission, resource? }`.
- The caller must await `authorize` before loading an aggregate, opening a transaction or
  performing any effect; AC-01 is proven by a test in which the mutation runs only after a
  successful `authorize` and is never reached on any failure path.
- Stateless: no cache, no memo, no retry; every call consults the authoriser, so a revocation
  applies on the next call (Data Architecture 20; Constitution 17.5).
- No error carries `details`, the resource identifier, the permission key or the subject.

**`createFakeAuthorizer(options)` (`@fixora/platform-auth/testing`)**

- `options: { name?: string (default 'fake-authorizer'); grants: readonly { provider: string; subject: string; permission: string; resource?: { type: string; id: string } }[] }`.
- Allows exactly a configured (identity, permission key, resource) match; a grant without a
  resource matches only requests without one; everything else is denied. Never allows by default.
- `setUnavailable(error)` / `setAvailable()`, `decisionCount`; deterministic; frozen; a
  misconfigured grant fails fast. Test-only by contract, never re-exported from `.`.

### 1.14 Design: errors

Declared with `defineError`, `owner: 'FIX-PLAT-005'`, no per-occurrence `details`, exported
individually and as `AUTHORIZATION_ERRORS`.

| Code                          | Category   | Status | Retryable | Public message                                          | Notes                                                                                                                  |
| ----------------------------- | ---------- | ------ | --------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `AUTH_FORBIDDEN`              | `AUTH`     | 403    | no        | "You do not have permission to perform this action."    | "authenticated but unauthorized" (API & Contract Specification 7); "missing authorization" is non-retryable (IDS 51) |
| `AUTH_AUTHORIZER_UNAVAILABLE` | `INTERNAL` | 503    | yes       | "Authorization could not be completed."                 | fail-closed path for a non-application failure or non-decision; follows `DATABASE_UNAVAILABLE` (`INTERNAL`/503)       |

The anonymous case reuses `AUTH_REQUIRED` (401). No `POLICY` code is defined: policy denials are
FIX-PLAT-006's. No 404 code is defined (Z-5).

### 1.15 Design: logging, metrics and audit

No log line, metric, event or audit record. The outcome reaches the request log line of
FIX-API-001 as the returned result or the thrown `AppError`; `describeError` records the code,
category, status and retryability and never the cause. Recording authorisation decisions as audit
events, and which decisions are privileged enough to require it, is FIX-SEC-003's; the frozen
`AuthorizedAction` gives it the actor, the permission and the target. Metrics for denials belong
to FIX-OBS-002.

### 1.16 Test matrix

| Evidence                       | Proves                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permission.test.ts`           | valid declaration frozen and copied; every rule of key, owner and description refused with a `TypeError`; `isPermissionDefinition` refuses look-alike objects and strings                                                                                                                                                              |
| `authorizer.test.ts`           | closed decision type; only exact decisions accepted as fresh frozen copies; extra, inherited or hostile values refused; `DENY_ALL_AUTHORIZER` denies everything and is frozen                                                                                                                                                         |
| `authorization-errors.test.ts` | the two definitions exactly; catalog composition with `INTERNAL_UNEXPECTED` and `AUTH_ERRORS` without a duplicate; only the unavailable code retryable; no details                                                                                                                                                                     |
| `authorize.test.ts`            | allow returns a frozen `AuthorizedAction`; deny is `AUTH_FORBIDDEN`; anonymous is `AUTH_REQUIRED` without consulting the authoriser; `AppError` passes through; other throws and non-decisions are `AUTH_AUTHORIZER_UNAVAILABLE`; programming errors are `TypeError` before consultation; **AC-01: a mutation spy runs only after allow and never on deny, anonymous, unavailable or invalid input**; no resource id, permission key or subject appears in any error surface; concurrency; no caching (a revocation in the fake applies on the next call) |
| `testing.test.ts`              | the fake authoriser allows only configured matches, denies everything else, resource matching is exact, unavailable and recovery, misconfiguration fails fast                                                                                                                                                                         |
| `index.test.ts`                | exact root export surface; the testing entry exposes both fakes and the root neither; runtime dependencies unchanged                                                                                                                                                                                                                  |
| `pnpm test:architecture`       | the package still passes every rule; browser-bound import remains fenced                                                                                                                                                                                                                                                                |
| Integration, contract, E2E     | **not applicable**: no infrastructure, contract or cross-process boundary is introduced; stated explicitly, no passing result claimed                                                                                                                                                                                                   |

### 1.17 Security, privacy and failure analysis

| Risk                                 | Control                                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Implicit allow                       | the only success path is an explicit `allow` decision from the composed authoriser; every other path throws                                  |
| Missing authoriser in a deployable   | `authorize` requires one; `DENY_ALL_AUTHORIZER` is the documented default; no permissive default exists                                      |
| Authentication mistaken for authorisation | an authenticated principal reaches `allow` only through the authoriser                                                                   |
| Anonymous access                     | refused with `AUTH_REQUIRED` before the authoriser is consulted                                                                               |
| Authoriser failure                   | fails closed: a classified `AppError` propagates, anything else becomes `AUTH_AUTHORIZER_UNAVAILABLE`; never allow                           |
| Forged permission                    | `authorize` accepts only definitions created by `definePermission`                                                                            |
| ID possession                        | the resource is passed to the authoriser for a relationship check; the primitive grants nothing from it                                      |
| Information disclosure               | errors carry no details, resource, permission or subject; 403 versus 404 hiding is the owner's decision                                      |
| Stale grants                         | no cache or memo; every call consults the authoriser                                                                                          |
| Fake reaching production             | separate `./testing` entry, never re-exported; denies everything not configured                                                              |
| Browser exposure                     | package stays on the Node.js preset; `ARCH_BROWSER_SERVER_IMPORT` fences it                                                                   |
| Secrets                              | none involved; fixtures are self-naming strings                                                                                               |

### 1.18 Change impact

Package dependencies, lockfile, workspace configuration, Turbo configuration, environment
templates, runtime configuration, migrations, schemas, CI, Railway, Cloudflare, deployment
manifests, frontend applications, backend bootstrap, API contracts and event contracts: **no
change** under D-1. Documentation: the rows of section 1.12. Progress report: untouched on the
branch and reconciled after merge (Operating Manual 24; FIX-PLAT-004 precedent).

### 1.19 Expected changed and untouched paths

Changed in Phase 2 (if approved): the `platform/auth` files of section 1.12; `platform/README.md`;
`apps/api/README.md`; `README.md`; the requirement file; this record.

Untouched: every other package's source and tests; FIX-PLAT-004's `principal.ts`, `credential.ts`,
`provider.ts`, `errors.ts` and `authenticate.ts` (unless D-10 is approved); `package.json` (root);
`pnpm-workspace.yaml`; `pnpm-lock.yaml`; `turbo.json`; every `.env.example`; `apps/*/src`;
`packages/**`; `domains/**`; `contracts/**`; `tests/architecture/**`; `scripts/**`; `docs/06-build/**`;
`docs/execution/**`; `docs/progress/**`; `docs/adr/**`; any Railway, Cloudflare, migration or CI
file.

### 1.20 Validation commands planned for implementation

```text
pnpm install --frozen-lockfile
pnpm lint                         # validator, secrets:scan, root eslint, turbo lint
pnpm format:check
pnpm typecheck
pnpm test                         # tooling tests, then every package's unit tests
pnpm test:architecture
pnpm build
pnpm bundles:check                # after build; expected unchanged
pnpm db:validate                  # unaffected; run to prove no regression
pnpm test:integration             # not applicable; reported as not run without DATABASE_URL
pnpm test:contract                # no package defines it; reported as such
pnpm contracts:validate           # does not exist yet (FIX-API-002)
pnpm events:validate              # does not exist yet (FIX-EVT-001)
node scripts/progress-metrics.mjs
node scripts/progress-metrics.mjs --check   # expected on the branch after IN_PROGRESS: the two
                                            # inherited PROGRESS_REPORT_STALE findings plus the
                                            # status and next mismatches caused by IN_PROGRESS
git diff --check
```

### 1.21 Open decisions requiring human approval

| #    | Decision                                                                                                                                                                                                                                                                         | Recommendation                                                                                                                                                                               |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | Location: authorisation modules inside the existing `platform/auth` package (`@fixora/platform-auth`), treating `platform/authz` as an ownership label; alternative: a new `platform/authz` package, which is outside the approved workspace layout                              | inside `platform/auth`: the only approved directory, the one `platform/README.md` already assigns to FIX-PLAT-005, no new package, edge or lockfile change; authentication and authorisation stay in separate modules |
| D-2  | Mechanism only: a declared-permission type, an `Authorizer` port, `authorize`, `DENY_ALL_AUTHORIZER`; no role, no business permission, no table, no relationship or scope model                                                                                                 | approve; the data and relationships are Customer & Identity's (FIX-ID-001)                                                                                                                   |
| D-3  | Errors: `AUTH_FORBIDDEN` (`AUTH`, 403, not retryable) and `AUTH_AUTHORIZER_UNAVAILABLE` (`INTERNAL`, 503, retryable); anonymous reuses `AUTH_REQUIRED`; the primitive never answers 404                                                                                         | approve; no category is added; hiding as 404 stays with the owner (Z-5)                                                                                                                       |
| D-4  | Permissions declared with `definePermission` and accepted only as such; dotted lowercase keys; no catalog, wildcard or hierarchy                                                                                                                                                 | approve; a catalog for duplicate detection is deferred to the first owner that composes many permissions                                                                                     |
| D-5  | Authoriser failure: a thrown `AppError` passes through unchanged; any other throw or a non-decision becomes `AUTH_AUTHORIZER_UNAVAILABLE`                                                                                                                                       | approve; carries the FIX-PLAT-004 limitation forward as Z-9                                                                                                                                  |
| D-6  | Export a `DENY_ALL_AUTHORIZER` safe default from the root entry                                                                                                                                                                                                                  | approve; it is the literal deny-by-default primitive for a bootstrap before FIX-ID-001                                                                                                       |
| D-7  | Anonymous principals are never authorised by this primitive (`AUTH_REQUIRED` before consultation); public routes do not call it                                                                                                                                                | approve                                                                                                                                                                                      |
| D-8  | No logging, metrics, audit or caching inside the primitive                                                                                                                                                                                                                       | approve; consistent with FIX-PLAT-004; FIX-SEC-003 and FIX-OBS-002 own the rest                                                                                                              |
| D-9  | Lifecycle: READY through Phase 1; IN_PROGRESS at the start of Phase 2; boxes unticked until Phase 4 approval; DONE and boxes in the ID-first implementation commit `FIX-PLAT-005 implement authorization permission framework`; progress report untouched on the branch        | approve (FIX-PLAT-004 precedent)                                                                                                                                                             |
| D-10 | Correct the comment in `platform/auth/src/principal.ts` that cites a non-existent Customer & Identity section 6.1 (comment only)                                                                                                                                                 | optional; recommend leaving it and recording Z-10, to keep FIX-PLAT-004 files untouched                                                                                                      |
| D-11 | Findings Z-1 to Z-11 recorded with inherited owners verbatim; none reassigned; none resolved                                                                                                                                                                                    | approve                                                                                                                                                                                      |
| D-12 | No ADR: no external engine, vendor, deployable, data ownership or new architectural pattern is introduced; the primitive implements what the Constitution (16, 20, 23), the Day-4 architecture (34) and the identity specification already require                               | approve; choosing an external authorisation engine, persisting decisions or adding a directory would be the ADR or specification trigger                                                   |

### 1.22 Architecture gate (prompt Phase 1 items; Operating Manual 3 and 4)

| Item                    | Answer                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | four new modules and four new test files in `platform/auth`; `index.ts`, `testing.ts`, two tests, `package.json` description and README modified; three READMEs; requirement file; this record |
| Owner/boundary          | `platform/auth` (D-1) for the mechanism; Customer & Identity for every piece of authorisation data                                                                                         |
| Data/migrations         | none                                                                                                                                                                                         |
| HTTP/OpenAPI            | none; `authorize` is called by the FIX-API-001 handler; OpenAPI security schemes are FIX-API-002's                                                                                          |
| Events/jobs             | none                                                                                                                                                                                         |
| Auth/authz/policy       | authorisation only, deny by default, after authentication and before policy and any mutation; no policy evaluated; no threshold                                                             |
| Idempotency/concurrency | pure apart from the port call, stateless, read-only, frozen results; nothing to deduplicate                                                                                                  |
| Audit/observability     | two stable codes; no log line; the frozen `AuthorizedAction` is audit-ready for FIX-SEC-003                                                                                                 |
| Failure behaviour       | fail closed on every path; a denial is 403 non-retryable; an authoriser outage is 503 retryable; anonymous is 401                                                                         |
| Tests                   | section 1.16                                                                                                                                                                                 |
| Environment/deployment  | none                                                                                                                                                                                         |
| ADR/open decisions      | no ADR; decisions D-1 to D-12                                                                                                                                                               |
| Constitution check      | 3 and 30 (no domain import, no domain data), 13 (not policy, not a flag), 14 (no SDK), 16 (authn is not authz), 17.5 (no stored grant), 20.1/20.2 (Fixora-owned, server-side), 23 (fail closed), 31/33 (no engine or vendor selected) |

### 1.23 Phase 1 validation (2026-10-03)

Only this record was created. `git status --short` shows it as the single untracked file;
`git diff --name-only` and `git diff --check` are empty; `pnpm format:check` passes;
`pnpm secrets:scan` passes over 715 indexed files and, because the index-based scanner cannot
see an untracked file (finding SEC-15), the scanner's own `scanContent` was run over this record
with 0 findings; `node scripts/progress-metrics.mjs` reports the baseline counts with next
FIX-PLAT-005; `--check` reports exactly the two inherited `PROGRESS_REPORT_STALE` findings. The
requirement record stays READY. Nothing is staged, committed or pushed; no pull request.

### 1.24 Approved amendments (review of 2026-10-03)

The Phase 1 review approved the plan as written with these binding clarifications. Where they
differ from sections 1.11 to 1.21, they govern.

| #    | Amendment                                                                                                                                                                                                                                                                                                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AM-1 | D-1 approved: authorisation lives inside `@fixora/platform-auth` under `platform/auth`, in modules separate from authentication; no `platform/authz` package                                                                                                                                                                                              |
| AM-2 | D-3 approved: `AUTH_FORBIDDEN` (403) and `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable); 404 and resource hiding stay outside the primitive                                                                                                                                                                                                              |
| AM-3 | D-5 and D-7 approved: an `AppError` thrown by the authoriser is preserved unchanged; anonymous principals never reach the authoriser                                                                                                                                                                                                                     |
| AM-4 | D-9 as reviewed: the requirement record is kept READY and progress data is not altered during implementation (this supersedes the IN_PROGRESS transition proposed in D-9; the transition to DONE after Phase 4 approval is decided then)                                                                                                                 |
| AM-5 | D-10: the stale comment in `principal.ts` is left untouched; Z-10 recorded; no documentation cleanup                                                                                                                                                                                                                                                     |
| AM-6 | D-12 approved: no ADR                                                                                                                                                                                                                                                                                                                                     |
| AM-7 | AC-01 at the primitive boundary: `authorize()` resolves successfully only for an explicit authoriser `allow`; every other path throws the specified failure before the caller receives an `AuthorizedAction`. The mutation test only demonstrates the intended handler composition; nothing here claims that the primitive controls mutations or guarantees that every handler invokes it (Z-8, FIX-API-001) |
| AM-8 | Phase 2 scope: no business permission, no Customer & Identity import, no configuration, persistence, events, logging or metrics, no progress-report change; the fake authoriser only under the existing testing entry; tests cover every acceptance-criterion and error path, malformed authoriser answers and unexpected throws in particular; FIX-PLAT-004 authentication behaviour preserved; stop for Phase 3 before any commit |

## 2. Phase 2 Implementation Record (2026-10-03)

Implemented on `req/FIX-PLAT-005` from `main` `e6ff007` under D-1 (AM-1). Verification ran on
Windows with LF checkouts (`core.autocrlf=false`, `core.eol=lf`), pnpm 12.6.0 and Node v24.21.0.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/auth/src/permission.ts` | `PermissionDefinition`, `definePermission`, `isPermissionDefinition`, `MAX_PERMISSION_KEY_LENGTH`; internal `isPermissionKey` |
| `platform/auth/src/authorizer.ts` | `AuthorizationResource`, `AuthorizationRequest`, `AuthorizationDecision`, `Authorizer`, `isAuthorizationDecision`, `DENY_ALL_AUTHORIZER`, the two resource bounds; internal `readDecision`, `readResource` |
| `platform/auth/src/authorization-errors.ts` | `AUTH_FORBIDDEN`, `AUTH_AUTHORIZER_UNAVAILABLE`, `AUTHORIZATION_ERRORS` (owner FIX-PLAT-005) |
| `platform/auth/src/authorize.ts` | `authorize`, `AuthorizeInput`, `AuthorizeDependencies`, `AuthorizedAction` |
| `platform/auth/src/*.test.ts` (four files) | `permission.test.ts` (4), `authorizer.test.ts` (7), `authorization-errors.test.ts` (5), `authorize.test.ts` (16) |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/auth/src/index.ts` | re-exports the eleven new runtime values and the new types; nothing from `testing.ts`; the FIX-PLAT-004 exports unchanged |
| `platform/auth/src/testing.ts` | adds `createFakeAuthorizer`, `FakeAuthorizer`, `FakeAuthorizerOptions`, `FakeAuthorizationGrant`; the fake provider unchanged |
| `platform/auth/src/index.test.ts` | the exact root export list (18 to 29) and the testing-entry list (both fakes); the package-contract tests unchanged |
| `platform/auth/src/testing.test.ts` | five fake-authoriser tests added; the fake-provider tests unchanged |
| `platform/auth/package.json` | `description` only |
| `platform/auth/README.md` | introduction, "What it does", the FIX-PLAT-004 "No 403" sentence, a new "Authorisation (FIX-PLAT-005)" section and the boundary owners |
| `platform/README.md` | the `auth/` row and an "Authorisation through `@fixora/platform-auth`" contract bullet; Prettier realigned the table |
| `apps/api/README.md` | an "Authorisation of a request" entry under what is not here |
| `README.md` | the `platform/` layout row adds FIX-PLAT-005 (authorisation primitives); Prettier realigned the table |
| this record | header, section 1.24 and section 2 |

Untouched, as approved: FIX-PLAT-004's `principal.ts`, `credential.ts`, `provider.ts`, `errors.ts`,
`authenticate.ts` and their tests (Z-10 left as recorded); the requirement record (READY, AM-4);
the progress report and tooling; `pnpm-lock.yaml`; every dependency, export map, configuration,
template, migration, domain, contract, architecture-suite and CI file.

### 2.3 Design as built

As section 1.13, with the amendments of section 1.24. `authorize` validates its arguments
(`TypeError` before anything is consulted), refuses an anonymous principal with `AUTH_REQUIRED`
without consulting the authoriser, passes the authoriser a frozen request carrying a frozen copy
of the authenticated principal, the declared permission and a frozen copy of the resource (the key
is absent when no resource is given), rethrows an `AppError` unchanged, maps any other throw or a
value that is not exactly a decision to `AUTH_AUTHORIZER_UNAVAILABLE` (cause: the authoriser label
and the thrown class name only), maps `deny` to `AUTH_FORBIDDEN`, and resolves only for `allow`,
with that frozen request as the `AuthorizedAction`. The fake authoriser rejects with an `Error` on
`setUnavailable`, matching the fake provider and the lint rule; non-`Error` throws are exercised
with inline authorisers.

### 2.4 Tests

`@fixora/platform-auth`: 11 files, 81 tests (44 FIX-PLAT-004, 37 FIX-PLAT-005), all passing. The
FIX-PLAT-005 tests cover: allow with and without a resource; every deny route, including the
deny-all default; anonymous without consultation; `AppError` passthrough (asynchronous and
synchronous throws); seven non-application throws, including a hostile value, mapped to the
outage with no leak of the thrown message, resource, subject or permission key; fifteen malformed
answers, including a hostile proxy and a throwing getter read once; fifteen programming errors
before consultation; the AC-01 handler composition (the mutation runs after an allow and is never
reached on deny, deny-all, anonymous, outage, malformed answer, classified error or invalid
input); the frozen request; no caching; concurrency; no disclosure on denial; and authenticate
followed by authorize with the FIX-PLAT-004 fake provider.

Deliberate-failure evidence (AC-03): two temporary edits of `authorize.ts`, each restored and
proven byte-identical by SHA-256: treating a malformed answer as an allow failed 2 tests;
returning an action for an anonymous principal failed 3 tests. No integration, contract or E2E
test applies (section 1.16).

### 2.5 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm lint` | passed: validator 34 rules / 38 packages / 0 findings; `secrets:scan` OK (715 indexed files); root ESLint; 43 tasks |
| untracked/modified secret check | the scanner's `scanContent` over the 18 untracked or modified files (finding SEC-15): 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 41 tasks |
| `pnpm test` | tooling 255 of 255; package tests 725, of which 724 pass: the one failure is `tests/architecture` `resolve.test.ts`, which compares a POSIX path and fails on Windows drive letters; it fails identically on clean `main` `e6ff007` and is unrelated to this change |
| `pnpm test:architecture` | passed, 13 of 13, 0 violations |
| `pnpm exec turbo run build --force` | passed, 36 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: 1 migration; unaffected |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` | DONE 13, IN PROGRESS 0, NOT STARTED 195, BLOCKED 0; next FIX-PLAT-005 (the requirement stays READY, AM-4) |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings |
| `pnpm test:integration`, `pnpm test:contract`, `pnpm contracts:validate`, `pnpm events:validate` | not run in Phase 2; scheduled for Phase 3 and expected to be not applicable or not yet existing (section 1.20) |

### 2.6 Lifecycle and git state

Requirement record READY (AM-4); 0 of 11 boxes ticked. Branch `req/FIX-PLAT-005` at `e6ff007`,
no commit. Modified: nine tracked files. Untracked: eight new source and test files and this
record. Nothing staged, committed or pushed; no pull request. Stopped for Phase 3 verification.

### 2.7 Phase 3 verification (2026-10-03)

Phase 2 was approved without changes; the Windows-only `resolve.test.ts` failure is documented as
pre-existing and the architecture tooling is not modified by this requirement.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed; lockfile up to date |
| `pnpm lint` | passed: validator 34 rules / 38 packages / 0 findings; `secrets:scan` OK (715 indexed files); 43 tasks |
| untracked/modified secret check | `scanContent` over the 18 untracked or modified files: 0 findings (SEC-15) |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 41 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 725 package tests, 724 passing; `@fixora/platform-auth` 81 of 81; the one failure is the pre-existing Windows-only `tests/architecture` `resolve.test.ts` |
| `pnpm test:architecture` | passed, 13 of 13, 0 violations |
| `pnpm exec turbo run build --force` | passed, 36 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: 1 migration; unaffected |
| `pnpm test:integration` | exit 1 by design: no `DATABASE_URL`, so the only suite, `@fixora/platform-database`'s, fails closed (3 files, 41 tests skipped). Not applicable to FIX-PLAT-005, which has no infrastructure boundary; no passing result is claimed |
| `pnpm test:contract`, `pnpm test:e2e` | no package defines either task; dependency builds only |
| `pnpm contracts:validate`, `pnpm events:validate` | do not exist yet (`Command not found`; FIX-API-002, FIX-EVT-001) |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` | DONE 13, IN PROGRESS 0, NOT STARTED 195, BLOCKED 0; next FIX-PLAT-005 |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings |

Acceptance-criteria evidence: AC-01 `authorize.test.ts` (resolves only for an explicit allow; the
handler-composition test) within the boundary of AM-7; AC-02 `pnpm test:architecture` 13 of 13 and
the gate of section 1.22; AC-03 the negative tests of section 2.4 and the two deliberate-failure
probes; AC-04 the root checks above, with the pre-existing Windows failure and the fail-closed
integration suite stated; AC-05 the documentation of section 2.2, no configuration, contract or
manifest affected, no secret; AC-06 this record. Final scope: nine tracked files modified (410
insertions, 50 deletions), eight new source and test files and this record. Requirement READY,
0 of 11 boxes ticked. Nothing staged, committed or pushed; no pull request.

### 2.8 Phase 4 approval and lifecycle finalization (2026-10-03)

- Phase 4 human review approved the implementation on 2026-10-03: AC-01 to AC-06 satisfied and
  the Definition of Done satisfied, with the pre-existing Windows-only `resolve.test.ts` failure,
  the fail-closed integration suite and the two inherited progress-check findings preserved as
  documented.
- Lifecycle finalization changed exactly two files: `docs/requirements/wave-0/FIX-PLAT-005.md`
  (status DONE, without trailing whitespace; 6 of 6 acceptance-criteria and 5 of 5
  Definition-of-Done boxes ticked) and this record. No implementation, test, package API,
  dependency, tooling or other documentation file changed.
- Box evidence: as section 2.7. DoD "checks pass" covers the applicable checks only: lint, format,
  typecheck, unit, architecture, build, bundle, migration validation and workspace tests. No
  integration, contract, E2E or PostgreSQL evidence is claimed; those are not applicable to this
  package or do not exist yet.
- Findings Z-1 to Z-11 stand as recorded; none was reassigned or resolved. Z-8 (no automated
  guarantee that every privileged handler calls `authorize`) stays with the handler composition
  of FIX-API-001, and Z-9 (an authoriser's non-application throw is not classified) stays a
  documented limitation with no owner assigned.
- Commit: `FIX-PLAT-005 implement authorization and permission framework`, ID-first per Operating
  Manual section 15. The progress report and progress tooling are untouched; the report is
  reconciled after merge (Operating Manual section 24).
