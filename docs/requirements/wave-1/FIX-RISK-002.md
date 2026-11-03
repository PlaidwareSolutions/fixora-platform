# FIX-RISK-002 - Trust & Risk: command/query application layer

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 09 of 21  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** Customer & Identity and Home Intelligence call `EvaluatePolicy` and the hold query through the facade (ADR-0011 port graph). Trust & Risk calls no other domain: it declares no port (ADR-0011 S4).  
**Client applications:** none in Wave 1; policy administration screens are FIX-MGMT-004 and FIX-MGMT-005 (Management Web, Wave 8)  
**Dependencies:** FIX-RISK-001, FIX-RISK-003, FIX-API-003, FIX-API-004, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern  
**Required reading:** Trust & Risk Domain Specification sections 7, 8, 11, 13, 14 and 17; ADR-0010 Policy engine semantics (PE-2 to PE-6, PE-10, PE-12, PE-15, PE-17, PE-18, PE-20 to PE-25, Verification); ADR-0011 Cross-domain call pattern (S3, S4, T2, P1); `platform/policy/README.md`; `platform/auth/README.md` (`definePermission`, `authorize`); `platform/audit/README.md`; the FIX-RISK-001 and FIX-RISK-003 implementation records; founder decision FD-14, statements 3 and 8 and follow-up F-6

## Business Objective

Expose the Trust & Risk operations: authoring, validating, approving, activating and retiring policy versions; evaluating a policy and recording the decision; placing and releasing legal and claim holds; and the queries the other domains and administrators need.

`EvaluatePolicy` becomes the one path for a policy decision that gates a state change in any domain (ADR-0010 PE-22). This requirement also implements the `PolicySource` adapter and its port contract suite (ADR-0010 Consequences). No business policy is declared and no version is created by this requirement.

## User / Actor

- **Administrators:** authenticated users holding the Trust & Risk permissions declared here, reaching the commands through the authoring routes of FIX-RISK-005. Policy versions may not be created by migration or seed (ADR-0010 PE-21), and the Management Web screens arrive in Wave 8. `platform_admin` is the intended holder of every permission (ADR-0012 R12).
- **Other domains:** call `EvaluatePolicy` and the hold query through the Trust & Risk public facade, per ADR-0011. The actor they pass is their own request's internal `user` or `system` identifier.

## Preconditions

- FIX-RISK-001, FIX-RISK-003, FIX-API-003 and FIX-API-004 are DONE. ADR-0010 and ADR-0011 are Accepted. The Wave 1 entry gates hold.
- The commands call the FIX-RISK-003 transition methods and do not reimplement them.
- Trust & Risk declares no port in Wave 1 (ADR-0011 S4). Facts from another domain arrive in the caller's context snapshot or as command input from the route.
- Rule numbers (PE-n, OD-0010-n) are those of ADR-0010, accepted on 2026-11-02.

## Trigger

Begin when this requirement reaches its sequence position and its dependencies and the entry gates are green.

## Primary Flow

1. Read the required sources; produce the plan with its decision list.
2. Declare the Trust & Risk permissions with `definePermission`: one per lifecycle command, one to read decisions (PE-18), and the hold permissions. List each key, its resource type and its intended holder, `platform_admin`, under Authorization (ADR-0012 R11).
3. Implement the commands in `src/application/commands/`, each following the Trust & Risk command pipeline (specification section 7):
   - `CreatePolicyVersion`, `ValidatePolicyVersion`, `ApprovePolicyVersion` (added by ADR-0010 PE-12), `ActivatePolicyVersion`, `RetirePolicyVersion`;
   - `EvaluatePolicy`;
   - `PlaceRetentionHold` and `ReleaseRetentionHold` (working names; added under FD-14 F-6).
4. Implement the queries in `src/application/queries/`:
   - `GetEffectivePolicy`;
   - `GetPolicyDecision`;
   - list policies and versions;
   - `GetRetentionHolds`, which answers "is this subject held".
5. Implement the Trust & Risk `PolicySource` adapter over committed data: applicability, winner selection, whole-version override and the fail-closed cases of ADR-0010 PE-3 to PE-6, including a moved ancestor (PE-4).
6. Add the port-level `PolicySource` contract suite to `@fixora/platform-policy/testing` (one version or `undefined`, throws on failure, no caching between calls). The in-memory test source and the Trust & Risk adapter both pass it. The port signature is unchanged; the `platform/policy` README and `source.ts` comment point to ADR-0010.
7. Accept the code policy definitions each composition root hands over from each domain's public contract (PE-17). Reject a version for an undeclared policy name. Add the committed snapshot of each declared definition's name, owner, parameters, reasons and a SHA-256 of its module source, which fails CI when an existing entry changes or disappears: a definition is frozen from its first merge to `main`. This requirement is the single owner of that rule and of three further ADR-0010 checks (Verification):
   - `ARCH_POLICY_PURITY` (PE-23): modules under `domains/*/src/policies/` reference no `Date`, `Math.random`, `crypto`, `performance` or `process`, and import only `@fixora/platform-policy`, `@fixora/shared-types` and sibling policy modules;
   - the policy-version write rule (PE-12): only the lifecycle command modules under `src/application/commands/` import the policy-version write repository;
   - the policy-context schema contract test (PE-25): each declared policy's context schema lives under `contracts/schemas/policy-context/` and allows only identifier, enumerated, numeric, boolean and date values, with no property on the personal-data list (name, email, phone, address, free text). It is vacuous until a policy is declared, and a fixture proves it fails.
8. Publish the facade in `src/contracts/public.ts`: `EvaluatePolicy` (the one synchronous command of ADR-0011 S3) and the hold query. List both in the manifest `operations`. No `Transaction` crosses the facade.
9. Amend Trust & Risk specification sections 7, 8 and 11 and the manifest (commands, queries, operations; no `ports`), citing ADR-0010, ADR-0011 and FD-14 F-6.
10. Run the checks and report.

## Alternative Flows

- **Scope geography.** `CreatePolicyVersion` takes the scope's full geography path as command input (PE-2). That a Market or Service Region exists is confirmed by the authoring route of FIX-RISK-005 through Home Intelligence's geography query before it calls the command (PE-15). Trust & Risk declares no port to Home Intelligence (ADR-0011 S4). Global, Country and State scopes need no lookup, because their codes are ISO codes.
- **Trade scope.** No Trade entity exists until Wave 3, so a trade-scoped version is refused with `POLICY_SCOPE_INVALID` (PE-2).
- **Preview evaluation.** A caller that gates nothing may evaluate without persistence (PE-22); any later mutation evaluates again.

## Failure Flows

- A command invoked without the permission is refused before it runs; the route-level 401 and 403 are FIX-RISK-005's.
- A missing or stale expected version on a transition: `VERSION_CONFLICT`, nothing written.
- A domain refusal from FIX-RISK-003 is returned with its stable code; nothing is written.
- `EvaluatePolicy`:
  - no version: `POLICY_UNRESOLVED`;
  - a placeholder: `POLICY_UNRESOLVED`;
  - an ambiguous scope or a moved ancestor: `POLICY_UNRESOLVED`, with an error log naming the versions (PE-4, PE-5);
  - an incomplete subject path: a `TypeError` before the source is asked (PE-3);
  - a context that fails its policy-context schema: refused before evaluation (PE-25);
  - the source fails: `POLICY_SOURCE_UNAVAILABLE`;
  - the decision cannot be persisted: an error, and the caller must not act (PE-22).
- The hold query cannot answer: it throws, and its callers treat that as "held" (ADR-0011 S6).

## Owned / Referenced Entities

Owned: `PolicyDefinition`, `PolicyVersion`, `PolicyScope`, `PolicyCondition`, `PolicyDecision` and `RetentionHold` (FIX-RISK-001).

Referenced: actor identifiers; the subject and context snapshot an evaluating domain passes; geography and trade identifiers; hold subject references.

## State Transitions

Driven, not defined, here: every lifecycle command calls the FIX-RISK-003 transition. `EvaluatePolicy` creates a decision record, which has no states.

## Business Rules / Invariants

1. The route pipeline of FIX-RISK-005 authenticates, authorizes and checks the idempotency key (ADR-0011 S5). Each command then loads the aggregate, checks the expected version, validates the invariants, mutates, and persists the state and audit record in one transaction (specification section 7; ADR-0011 T1).
2. A decision that gates a state change goes through `EvaluatePolicy`, which:
   - resolves the version through the Trust & Risk `PolicySource` adapter;
   - runs `evaluatePolicy`;
   - persists the decision with its identifier, `service_version`, correlation identifiers and operation identifier;
   - writes an audit record for `deny` and `review`;
   - commits before returning.
   The caller stores the decision identifier (PE-22).
3. `EvaluatePolicy` is idempotent within one attempt only (ADR-0011 S3). The caller generates a fresh operation identifier each time its handler runs and reuses it only to retry the same call after a transport failure; a repeat of that identifier returns the stored decision. The identifier is never derived from the HTTP idempotency key, so a retried request is evaluated again.
4. Reason codes are returned to the calling domain, which translates them into its own stable codes. They are never sent raw to a client (PE-10).
5. The policy engine reads snapshots, not repositories: a caller passes the subject's scope path and context (PE-3). Trust & Risk never reads another domain's tables and declares no port (specification section 11; ADR-0011 S4).
6. Handlers authorize permissions, never role names (ADR-0012).
7. A hold is placed or released only by an authorized person with a reason. No automated rule places a hold, because when a hold applies is a legal decision (FD-14 F-6).
8. The hold query fails closed for its callers: a deletion workflow that cannot confirm "not held" does not delete (ADR-0011).

## Policy Decisions

No business policy is declared and no version is created. `EvaluatePolicy` applies ADR-0010: version resolution (PE-4 to PE-6), the closed outcome set `allow`, `deny`, `review` (PE-8), review handling (PE-9), determinism (PE-23) and no personal data in decisions (PE-25). Every threshold stays a version parameter or a governed placeholder (Constitution section 13.6).

## Authorization

- **Actor:** the administrator reaching a command through a FIX-RISK-005 route; for `EvaluatePolicy` and the hold query, the calling domain's actor.
- **Permission:** one declared permission per command and query, keys of the form `<resource>.<action>` (ADR-0012 R16), fixed in the plan (PE-18). Each has resource type `policy-version`, `policy-decision` or `retention-hold` (names fixed in the plan), and its intended holder is `platform_admin` (ADR-0012 R11, R12).
- **Resource relationship:** each command names the version, decision or hold as its resource.
- **Negative cases:** the route-level matrix (401, 403, 404, nothing written) is FIX-RISK-005's.

**Permission table (ADR-0012 R11; added by the FIX-RISK-002 plan, decision D3).** Declared with `definePermission` in `domains/trust-risk/src/application/commands/permissions.ts` (`PERMISSION_TABLE`, held equal to every command and query descriptor by a unit test), owner `trust-risk`. Resource types use the `identity.permissions.resource_type` grammar (underscores). "None" marks a permission whose request names no existing resource (create, place) or reads a catalogue, which ADR-0012 R17 cannot bind to one resource. The facade operations `EvaluatePolicy` and `GetRetentionHolds` and the non-persisting preview declare none: their caller is another domain whose own route authorized its action, and domain code holds no `Authorizer` (ADR-0011 S5). FIX-RISK-005 seeds the `identity.permissions` rows and their `platform_admin` links from this table (plan hand-off H-9). Listing `platform_admin` for the hold permissions does not decide FD-14 F-6.

| Key | Resource type | Intended holder | Commands and queries |
| --- | --- | --- | --- |
| `policy-version.create` | none | `platform_admin` | `CreatePolicyVersion` |
| `policy-version.validate` | `policy_version` | `platform_admin` | `ValidatePolicyVersion` |
| `policy-version.approve` | `policy_version` | `platform_admin` | `ApprovePolicyVersion` |
| `policy-version.activate` | `policy_version` | `platform_admin` | `ActivatePolicyVersion` |
| `policy-version.retire` | `policy_version` | `platform_admin` | `RetirePolicyVersion` (retire and abandon) |
| `policy-version.read` | none | `platform_admin` | `GetEffectivePolicy`, `ListPolicies`, `ListPolicyVersions` |
| `policy-decision.read` | `policy_decision` | `platform_admin` | `GetPolicyDecision` |
| `retention-hold.place` | none | `platform_admin` | `PlaceRetentionHold` |
| `retention-hold.release` | `retention_hold` | `platform_admin` | `ReleaseRetentionHold` |
| `retention-hold.read` | none | `platform_admin` | `GetRetentionHolds` |

## API Contracts

- **Method/path:** none. The authenticated authoring routes under `/api/v1/manage/` are FIX-RISK-005's, because they read the Home Intelligence geography query (ADR-0010 Consequences).
- **Request / Response:** not applicable to HTTP. Commands take the version, its expected version and, where PE-20 requires it, a reason. A version body carries the policy name, scope and stored path, window and values, with placeholders as `{ kind: 'unresolved', decision }`.
- **Errors:** FIX-RISK-003 codes, `POLICY_*` codes and `VERSION_CONFLICT`, declared with `defineError`.
- **Idempotency:** see Idempotency.
- **Expected version/concurrency:** every transition takes an expected version (FIX-API-004 convention).

The facade operations `EvaluatePolicy` and the hold query are typed TypeScript contracts in `contracts/public.ts`, not HTTP.

## Events Published

- **Event:** none here. FIX-RISK-004 adds `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED` to the activate and retire transactions.

## Events Consumed

- **Event:** none.

## Background Jobs

- **Job:** none.

## Data Changes

- **Owner schema:** `risk`.
- **Tables:** none new, unless the plan finds a column FIX-RISK-001 missed (for example the caller's decision reference). Any such migration is expand-only.
- **Retention/classification:**
  - Decisions and versions are not purged (OD-0010-2).
  - Context snapshots carry references and facts only.

## R2 Objects

None.

## Redis Usage

- **Queue/cache/lock only:** none. No version cache (ADR-0010 PE-23).
- **Authoritative?** No; not used.

## Idempotency

- Lifecycle and hold commands: the HTTP `Idempotency-Key` of the FIX-RISK-005 routes; a retry returns the stored result and writes nothing again.
- `EvaluatePolicy`: idempotent within one attempt by the caller's fresh operation identifier, unique on the decision row (ADR-0011 S3; PE-22).

## Concurrency

Expected-version updates on every transition. Exclusive activation as FIX-RISK-001 and FIX-RISK-003. A synchronous call to `EvaluatePolicy` commits on its own connection, from the caller's decision pool, and never joins the caller's transaction (ADR-0011 T2, P1).

## Audit Requirements

Every lifecycle command and hold command records an audit event through `@fixora/platform-audit` in the same transaction as the change (PE-20). The record holds:

- the actor (internal identifier);
- the action;
- the version, decision or hold as resource;
- a required reason (approve, activate, retire, place, release);
- the before and after state;
- the policy name and version.

`EvaluatePolicy` audits `deny` and `review` outcomes with the decision identifier. Summaries hold no context values or personal data.

## Observability

- **Logs:** each command logs `domain=trust-risk`, operation, result and error code, with correlation identifiers. No values, context or hold reasons are logged.
- **Metrics:** decisions by policy name and outcome; `POLICY_UNRESOLVED` and `POLICY_SOURCE_UNAVAILABLE` counts; command failures by code; `PolicySource` lookups by result (`found`, `none`, `conflict`, `error`). No subject or personal data in labels.
- **Trace/correlation:** the request's identifiers are stored on decision rows and audit rows.
- **Business health:** count of policies whose active version holds a placeholder.

## Security / Privacy

- Authorization is server-side and denies by default; the deployed authorizer denies everything until FIX-ID-005.
- Hold data is highly sensitive: least privilege, audited reads (FIX-RISK-005 decides read auditing).
- No secret or document content in any field.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

A failed or refused administration step is retried or corrected through these commands, never by a table edit. Material automation failures create an `OpsCase` once Operations exists (Wave 8); until then the logs and metrics are the signal.

## Feature Flags

None. A flag never replaces policy or authorization (Constitution section 13).

## Acceptance Criteria

- [x] AC-01: Each lifecycle command runs end to end through its handler against real PostgreSQL: `DRAFT` to `RETIRED`, and abandonment.
- [x] AC-02: `ApprovePolicyVersion` exists and takes the environment and the sole-holder fact as command input. Approval by the creator is refused except the Development self-approval of ADR-0010 PE-19 (OD-0010-1, decided by the founder on 2026-11-02), whose audit row carries the self-approval mark and the reason.
- [x] AC-03: A version for an undeclared policy name is refused. The committed definition snapshot fails CI when an existing entry changes or disappears (PE-17, fixture-proven).
- [x] AC-04: `EvaluatePolicy` through the facade persists one decision with policy name, version, subject, inputs, outcome, reason codes, evaluation time, `service_version` and correlation identifiers. It audits `deny` and `review`, and returns the decision identifier.
- [x] AC-05: A repeated operation identifier returns the stored decision and writes nothing new. A retried request with a fresh operation identifier is evaluated again: it is denied when its first attempt rolled back and the facts changed in between (ADR-0011 S3 behaviour test). A caller that rolls back after the call leaves the decision in place.
- [x] AC-06: `EvaluatePolicy` fails closed for each case:
  - no version: `POLICY_UNRESOLVED`;
  - a placeholder: `POLICY_UNRESOLVED`;
  - an ambiguous scope: `POLICY_UNRESOLVED`;
  - a context failing its schema: refused before evaluation;
  - a source failure: `POLICY_SOURCE_UNAVAILABLE`;
  - a decision persist failure: an error, with no `allow` returned.
- [x] AC-07: A resolution table test of the adapter covers the winner within each dimension, incomparable scopes failing closed with an error log naming both versions, no applicable version returning `undefined`, window edges (`effective_from` inclusive, `effective_to` exclusive), non-`ACTIVE` and `RETIRED` versions ignored, values never merged, a moved ancestor failing closed with `POLICY_UNRESOLVED`, and an incomplete subject path raising `TypeError` before any query (ADR-0010 Verification).
- [x] AC-08: The Trust & Risk adapter and the in-memory test source both pass the `PolicySource` contract suite of `@fixora/platform-policy/testing`.
- [x] AC-09: A trade-scoped version is refused with `POLICY_SCOPE_INVALID`; a stale expected version is `VERSION_CONFLICT`. Nothing is written in either case.
- [x] AC-10: Every lifecycle and hold command writes its audit record in the same transaction. A forced failure after the state change leaves neither the change nor the audit row.
- [x] AC-11: Place, query and release a hold through the commands; the hold query reports a held subject as held, and throws when Trust & Risk cannot answer.
- [x] AC-12: The facade imports no `Transaction`. The manifest lists `EvaluatePolicy` and the hold query as operations and adds no `ports` key. The validator check that `trust-risk` declares no ports arrives with the `ports` key in FIX-HOME-006 (its AC-17), which runs later (ADR-0011 Verification). Not ticked: the facade imports no `Transaction` (`public-facade.test.ts`) and the manifest adds no `ports` key, but the manifest lists `EvaluatePolicy` only; `GetRetentionHolds` is added with the section 8 row, which is specification text reserved to the owner (OD-RISK-002-01, drafted in the record, section 2.1). *Met on 2026-11-03: the Trust & Risk specification application-layer amendment (sections 7, 8 and 11) and the manifest's `ApprovePolicyVersion`, `PlaceRetentionHold`, `ReleaseRetentionHold`, `ListPolicies`, `ListPolicyVersions` and `GetRetentionHolds` lines, with no `ports` key, merged through pull request #172 (OD-RISK-002-01 and OD-RISK-002-02), approved and merged by the founder (merge commit `d9c0335`), recorded by the post-merge reconciliation.*
- [x] AC-13: Specification sections 7, 8 and 11, the manifest and the `platform/policy` README are amended; checks green; completion report written. Not ticked: the `platform/policy` README is amended, the checks are green and the completion report is written, but the specification and manifest amendment is reserved to the owner and waits for OD-RISK-002-01 (a separate `needs-owner` pull request; drafted text in the record, section 2.1). *Met on 2026-11-03: the specification sections 7, 8 and 11, the manifest and the Repository & Workspace Specification sentence admitting `src/policies/` merged through pull request #172 (OD-RISK-002-01 and OD-RISK-002-02), approved and merged by the founder (merge commit `d9c0335`), recorded by the post-merge reconciliation.*
- [x] AC-14: `ARCH_POLICY_PURITY` fails on fixture policy modules that reference `Date`, `Math.random`, `crypto`, `performance` or `process`, or import any other module, and passes on the repository (PE-23).
- [x] AC-15: The architecture suite fails on a fixture module outside the lifecycle commands that imports the policy-version write repository (PE-12).
- [x] AC-16: The policy-context contract test fails on fixture schemas holding a free-text string or a property on the personal-data list, and passes on a schema of identifiers, enumerations, numbers, booleans and dates (PE-25).

## Unit Tests

Command handlers with in-memory repositories: permission declaration, invariant refusals, reason requirements, `EvaluatePolicy` idempotency within one attempt; the adapter resolution table (AC-07).

## Integration Tests

Commands against real PostgreSQL: lifecycle, expected version, audit atomicity, decision persistence and the persist-failure path; the adapter over committed data, including the database-failure path.

## Contract Tests

- The `PolicySource` contract suite against the in-memory source and the Trust & Risk adapter.
- The definition snapshot check.
- The policy-context schema shape check (AC-16).

## E2E Tests

None. No route is added; the authoring routes and their tests are FIX-RISK-005's.

## Failure Tests

Source unavailable, persist failure, moved ancestor, ambiguous scope, stale version, hold query failure (AC-05 to AC-11).

## Out of Scope

- The transition rules themselves (FIX-RISK-003).
- Events, the outbox write and the effective-date job (FIX-RISK-004).
- The authoring routes, the full authorization matrix and audit-content tests (FIX-RISK-005).
- Any Trust & Risk port: Trust & Risk declares none in Wave 1 (ADR-0011 S4).
- Any declared business policy or version value.
- Risk screening of account registration: none in Wave 1 (ADR-0011 OD-0011-1, decided by the founder on 2026-11-02).
- Management Web screens.
- Complaints, claims, findings, eligibility blocks and overrides.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| ADR-0010, ADR-0011 | Policy engine semantics; cross-domain call pattern. Both accepted by the founder on 2026-11-02 | Founder (acceptance) | Nothing |
| ADR-0011 OD-0011-1 | Whether account registration is gated by risk screening. Decided: no screening in Wave 1, revisited before beta | Founder | Nothing |
| OD-0010-1 | Separation-of-duties exception. Decided: Development-only self-approval by a sole `platform_admin`, with a reason, marked in the audit row | Founder | Nothing; AC-02 |
| OD-0010-2 | Retention of decision records and versions | Founder with counsel | Nothing: nothing is purged |
| FD-14 F-6 (criteria) | When a legal or claim hold applies | Founder with counsel | Nothing: holds are manual, with a reason |
| FD-06, FD-07, FD-08, FD-12, FD-15 and others | Business policy values | Founder | Nothing here; no value is entered |

## Definition of Done

- [x] Architecture rules satisfied (`test:architecture` green with the three new rules `ARCH_POLICY_PURITY`, `ARCH_POLICY_VERSION_WRITE_IMPORT` and `ARCH_POLICY_DEFINITION_SNAPSHOT`)
- [x] Migrations tested (if any) (none added, decision D22; the integration suite on PostgreSQL 16 and 18 and the recovery rehearsal pass)
- [x] Contracts updated (OpenAPI, manifest ports, facade). Not ticked: the facade, the error contract, the definition snapshot and the policy-context directory are in place and no OpenAPI or `ports` change applies, but the manifest operations wait for OD-RISK-002-01. *Completed on 2026-11-03: the manifest operations merged through pull request #172 (OD-RISK-002-01 and OD-RISK-002-02), approved and merged by the founder (merge commit `d9c0335`), recorded by the post-merge reconciliation (see AC-12).*
- [x] Tests pass (all root commands of operating model section 4, the integration suite on PostgreSQL 16 and 18 and the recovery rehearsal, at the branch head)
- [x] Observability added (the `trust_risk.command` line, four counters and the placeholder gauge sampled by the worker)
- [x] Failure/Ops behavior implemented (the failure tests of the implementation record, section 2.4)
- [x] Docs updated (`domains/trust-risk`, `platform/policy`, `apps/api`, `apps/worker`, `tests/architecture`, `contracts` and `domains` READMEs; the implementation record; specification text drafted for the owner)
- [ ] Progress report updated per Operating Manual section 24 (DONE only after merge, by the reconciliation). Not ticked: the post-merge reconciliation makes this update; a feature branch never marks itself DONE.
