# FIX-RISK-005 - Trust & Risk: authorization, policy, audit and failure tests

**Status:** READY  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 17 of 21  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** Customer & Identity (implements the `Authorizer`, holds the role and permission data of ADR-0012 and answers the sole-holder query the approval route reads; Trust & Risk never writes it); Home Intelligence (its geography query, read by the authoring routes in the API layer); no Wave 1 domain calls `EvaluatePolicy` (OD-0011-1 and OD-HOME-006-01), so its fail-closed behaviour is tested from the Trust & Risk side  
**Client applications:** none  
**Dependencies:** FIX-RISK-002, FIX-RISK-003, FIX-RISK-004, FIX-HOME-006, FIX-ID-005, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary  
**Required reading:** Trust & Risk Domain Specification sections 6, 15, 17, 18 and 22; ADR-0010 Policy engine semantics (PE-2, PE-3, PE-9, PE-15, PE-18 to PE-25); ADR-0011 Cross-domain call pattern (rules S4, P1, S5, S6 and its Verification section); API & Contract Specification section 18 (`/api/v1/manage/`); `apps/api/README.md` (idempotency, `expected_version`); ADR-0012 Role vocabulary (actor types, system actors, scoped roles, permissions); Architecture Constitution sections 12, 20, 21, 23 and 29; `platform/auth/README.md`; `platform/audit/README.md`; the FIX-RISK-002, FIX-RISK-003, FIX-RISK-004, FIX-HOME-006 and FIX-ID-005 implementation records; founder decision FD-14, statement 3 and follow-ups F-3 and F-6

## Business Objective

Give Trust & Risk its authenticated authoring routes, and prove that Trust & Risk is safe to depend on before the homeowner screens and the vertical slice run on top of it:

- the authoring routes call the FIX-RISK-002 commands, with geography read from Home Intelligence in the API layer (ADR-0010 PE-15, PE-21; ADR-0011 S4);
- every route denies by default and refuses the wrong caller without writing anything;
- policy administration is privileged and separated between two people in Staging and Production, with a recorded Development-only exception for a sole administrator (OD-0010-1);
- every material action leaves an audit record that names the actor by internal identifier only;
- every policy failure stops the action instead of allowing it.

## User / Actor

- Administrators holding the Trust & Risk permissions through `platform_admin`, the only Wave 1 staff role (ADR-0012 R12). A `market` or `organization` assignment grants nothing in Wave 1 (R9).
- Authenticated users without those permissions, and anonymous callers.
- Calling domains through the facade, with `user` or `system` actors.
- The housekeeping job's system actor (FIX-RISK-004).

## Preconditions

- FIX-RISK-002, FIX-RISK-003 and FIX-RISK-004 are DONE. FIX-HOME-006 is DONE: Home Intelligence's geography query returns a node's full path and confirms that a Market or Service Region exists. FIX-ID-005 is DONE: the Customer & Identity `Authorizer` is composed in `apps/api`, and its facade answers whether a user is the sole `ACTIVE` holder of a platform-scope permission. ADR-0010, ADR-0011 and ADR-0012 are Accepted, and the Wave 1 entry gates hold.
- Rule numbers (PE-n, OD-0010-n) are those of ADR-0010, accepted on 2026-11-02.

## Trigger

Begin when this requirement reaches its sequence position and its dependencies and the entry gates are green.

## Primary Flow

1. Read the required sources; produce the plan with its decision list, including the permission table below.
2. Add the authenticated authoring routes under `/api/v1/manage/` (API & Contract Specification section 18), with their OpenAPI entries and error codes. Each route declares `access: { permission, resource }` (ADR-0011 S5), requires `Idempotency-Key` on mutations and `expected_version` on transitions, and calls the FIX-RISK-002 command (PE-21). Final paths are fixed in the plan and OpenAPI:
   - `GET /policies`;
   - `POST /policies/{id}/versions`;
   - `POST /policy-versions/{id}/validate`, `/approve`, `/activate`, `/retire`;
   - `GET /policy-versions/{id}`;
   - `GET /policy-decisions/{id}`;
   - `POST /retention-holds`;
   - `POST /retention-holds/{id}/release`;
   - `GET /retention-holds?subject_type=&subject_id=`.
3. For a version scoped to a Market or Service Region, the create route reads Home Intelligence's geography query (FIX-HOME-006) in the API layer, confirms the node exists and passes its full path to `CreatePolicyVersion` as command input (ADR-0010 PE-2, PE-3, PE-15; ADR-0011 S4, P1). A failed or unknown answer fails closed with a stable code and writes nothing (S6). Trust & Risk declares no port.
4. Define the resource each route passes to `authorize`: the version, decision or hold. In Wave 1 only `platform`-scoped authority exists, so no market descriptor is needed (ADR-0012 R9).
5. During planning, list in this file's Authorization section each Trust & Risk permission with its resource type and intended holder, `platform_admin` (ADR-0012 R11, R12). The grants are Customer & Identity data, applied through a Customer & Identity migration or command in this pull request or a FIX-ID follow-up and reviewed as a Customer & Identity change, never by a Trust & Risk write.
6. Add the authorization matrix tests over every Trust & Risk route and facade operation, against the composed Customer & Identity `Authorizer`.
7. Add the audit coverage and content tests for every command, for `deny` and `review` decisions, and for hold reads.
8. Add the policy failure tests and the decision replay test (PE-24).
9. Add the failure tests for the geography read, the database and concurrency.
10. Fix any gap the tests expose inside Trust & Risk, run the checks and report.

## Alternative Flows

- **Separation of duties.** Approval needs two people holding `platform_admin` in Staging and Production (PE-19; ADR-0012 R12). In Development a sole `platform_admin` may approve their own version with a recorded reason, marked in the audit row (OD-0010-1, decided by the founder on 2026-11-02). The approval route reads the sole-holder fact from the FIX-ID-005 facade query and the environment from configuration, and passes both to `ApprovePolicyVersion` as command input (ADR-0011 S4; "Sole-approver check for policy approval"). The tests use two `platform_admin` users, and one for the Development case.
- **A test exposes a defect in an earlier Trust & Risk requirement.** Fix it here with a regression test, inside Trust & Risk only, and record it in the completion report.

## Failure Flows

The behaviours under test:

- Anonymous: 401, nothing written.
- Authenticated without the permission: 403, nothing written, nothing audited as a change.
- A hold or decision the caller may not read: 404, so the existence of a hold is not revealed.
- Approval by the creator: refused, even for an actor holding every permission.
- An unlisted system actor invoking a job operation: refused.
- `EvaluatePolicy` fails closed:
  - no version, a placeholder or an ambiguous scope: `POLICY_UNRESOLVED`;
  - the source fails: `POLICY_SOURCE_UNAVAILABLE`;
  - the decision cannot be persisted: an error, and no `allow` is returned.
- The Home Intelligence geography read fails, times out or answers unknown: the create route fails closed, nothing written (ADR-0011 S6).
- A database failure in the middle of a command: full rollback of state, audit and outbox rows.

## Owned / Referenced Entities

Owned: all Trust & Risk entities of FIX-RISK-001 (tested, not changed). Referenced: `platform.audit_events` and `platform.outbox_events` (read in tests); the ADR-0012 role catalog and system-actor registry.

## State Transitions

None added. The routes drive the FIX-RISK-003 transitions through the FIX-RISK-002 commands.

## Business Rules / Invariants

1. Authorization is server-side and denies by default (Constitution section 20). Routes authorize declared permissions, never role names (ADR-0012 R16).
2. Roles in identity-provider claims grant nothing (ADR-0012 R1).
3. Separation of duties for policy versions has one exception, the Development self-approval of OD-0010-1 (ADR-0010 PE-19); Staging and Production have none.
4. Every lifecycle and hold command is audited in the same transaction as the change (PE-20). `deny` and `review` decisions are audited with the decision identifier (PE-22).
5. Reads of holds are audited: claim and legal information is least-privilege and audited (Trust & Risk specification section 18).
6. Audit records name actors by internal identifier only (FD-14 statement 3). They never hold context values, parameter values beyond the policy and version references, or document content.
7. A `review` outcome never applies an action automatically (PE-9).
8. Policy, safety and eligibility failures fail closed (Constitution section 23; Trust & Risk specification section 17).

## Policy Decisions

Trust & Risk declares no business policy in Wave 1, and this requirement adds none. It tests the evaluation path with test-only policy definitions, and versions created through the commands inside the tests (never seeded, PE-21).

## Authorization

- **Actor:** administrator (`user`), calling domain (`user` or `system`), job (`system`), anonymous.
- **Permission:** each declared Trust & Risk permission (FIX-RISK-002).
- **Resource relationship:** the descriptors of Primary Flow step 2.
- **Negative cases:** the matrix covers, for every route and facade operation:
  - anonymous;
  - authenticated without the permission;
  - a `market` assignment, which grants nothing in Wave 1;
  - the creator approving their own version;
  - an unlisted system actor;
  - a role carried only in provider claims.

### Permission table and matrix (FIX-RISK-005 plan, sections 1.2.2 and 1.2.3)

| Key | Resource type | Intended holder |
| --- | --- | --- |
| `policy-version.create`, `policy-version.read`, `retention-hold.place`, `retention-hold.read` | none | `platform_admin` |
| `policy-version.validate`, `policy-version.approve`, `policy-version.activate`, `policy-version.retire` | `policy_version` | `platform_admin` |
| `policy-decision.read` | `policy_decision` | `platform_admin` |
| `retention-hold.release` | `retention_hold` | `platform_admin` |

Landed by the Customer & Identity migration `identity-risk-permissions`. No `homeowner`, household-role or `market` holder (ADR-0012 R9). **Open founder decision (FD-14 F-6):** who may place, release or read a retention hold beyond `platform_admin`, and whether a release needs a second person; nothing here decides it.

| Caller | Every route |
| --- | --- |
| Anonymous | 401, nothing written |
| Authenticated without the permission | 403; 404 on `GET /policy-decisions/{id}` and `POST /retention-holds/{id}/release`, exactly as an unknown id |
| `platform_admin` | allowed |
| `market` or `organization` assignment only; a role in provider claims only | refused (403 or 404) |
| The creator approving their own version | 409 `POLICY_APPROVAL_SEPARATION_REQUIRED` in Staging and Production; in Development only a sole `ACTIVE` holder with a reason is accepted, marked `selfApproval` in the audit row (refused until FIX-ID-005 provides the sole-holder query) |
| An unlisted system actor on the job's retire; an `actor_type` outside ADR-0012 on the facade | refused before any statement |

## API Contracts

- **Method/path:** the routes of Primary Flow step 2, under `/api/v1/manage/`, extending API & Contract Specification section 18 (Management API Surface).
- **Request:** JSON; transitions carry `expected_version` and, where PE-20 requires it, `reason`. A version body carries the policy name, scope node, window and values, with placeholders as `{ kind: 'unresolved', decision }`; the route adds the stored path it read.
- **Response:** the standard envelope with DTOs, never persistence rows.
- **Errors:** the standard error envelope; FIX-RISK-003 codes, `POLICY_*` codes, `VERSION_CONFLICT`, idempotency codes, 401, 403, 404 and 503. The OpenAPI contract lists 401, 403 and 404 for every route; the contract test fails if one is missing. Reason codes are never returned raw (PE-10).
- **Idempotency:** every mutation is `idempotency: 'required'` (FIX-API-003).
- **Expected version/concurrency:** every transition requires `expected_version` (FIX-API-004).

## Events Published

- **Event:** none new. The tests assert that a refused or rolled-back command leaves no outbox row.

## Events Consumed

- **Event:** none.

## Background Jobs

- **Job:** none new. The system-actor refusal of the FIX-RISK-004 job is tested.

## Data Changes

- **Owner schema:** `risk`; no change expected.
- **Retention/classification:** unchanged. Audit rows follow FD-14 statement 3 and are not purged (FD-14 F-3). HTTP idempotency keys of these routes are kept 30 days (FD-14 statement 8) and expired by FIX-DATA-007.

## R2 Objects

None.

## Redis Usage

- **Queue/cache/lock only:** none. No authorization or access answer is cached (ADR-0011).
- **Authoritative?** No.

## Idempotency

Tested: a retried mutation with the same `Idempotency-Key` after a 403 is still refused; a retried successful mutation writes no second audit or outbox row.

## Concurrency

Tested: concurrent activation at one scope commits once; a stale `expected_version` writes nothing; the job and a retire command race to one retirement.

## Audit Requirements

The coverage test lists every Trust & Risk command and asserts one audit record per successful call, holding:

- actor type and internal identifier;
- action and resource;
- the required reason;
- before and after state;
- policy name and version where relevant;
- request and correlation identifiers.

A content test asserts the absence of context values, hold document content and personal data. Who may read audit records is not decided here (finding S-8, FIX-SEC-003).

## Observability

- **Logs:** refused calls are logged with the error code and correlation identifiers, without request bodies.
- **Metrics:** refusals by code and route.
- **Trace/correlation:** asserted on audit rows in the tests.

## Security / Privacy

This requirement is the security evidence for Trust & Risk. The plan classifies it HIGH (operating model section 3) and runs `/security-review` on the PR.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

Refusals are explicit and observable. No refusal is bypassed by a direct database action. An `OpsCase` for material failures arrives with Operations (Wave 8).

## Feature Flags

None. A flag never replaces authorization or policy (Constitution section 13).

## Acceptance Criteria

- [ ] AC-01: For every Trust & Risk route: anonymous gets 401; authenticated without the permission gets 403; neither writes a `risk`, audit, outbox or idempotency row (asserted by row counts).
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [ ] AC-02: A hold or decision the caller may not read answers 404 and reveals nothing about the subject.
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [ ] AC-03: A `market` or `organization` assignment grants no Trust & Risk permission in Wave 1 (ADR-0012 R9); `platform_admin` holds them.
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [ ] AC-04: In Staging and Production configuration, the creator cannot approve their own version through the route, even holding every permission; a second `platform_admin` can.
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [ ] AC-05: A role present only in identity-provider claims grants nothing.
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [x] AC-06: The FIX-RISK-004 job's retire operation refuses an unlisted system actor; the facade refuses an `actor_type` outside ADR-0012.
- [x] AC-07: Every Trust & Risk route declares `access` (ADR-0011 S5); a fixture route without it fails at `defineRoute`.
- [x] AC-08: The audit coverage and content tests pass for every command, for `deny` and `review` decisions and for hold reads.
- [x] AC-09: `EvaluatePolicy` fails closed in each case: no version, a placeholder, an ambiguous scope, the source unavailable and a persist failure. None returns `allow` or writes caller state.
- [x] AC-10: Replaying every stored decision from the tests, by loading its exact version and running the definition on the recorded context, gives the same outcome and reason codes (PE-24).
- [x] AC-11: A forced database failure after the state change in each command leaves no state, audit or outbox row.
- [ ] AC-12: No Trust & Risk source file compares a role or household-role member with a string literal (the FIX-ID-005 architecture rule).
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [x] AC-13: Each lifecycle route runs end to end against real PostgreSQL: `DRAFT` to `RETIRED`, and abandonment. A Market-scoped version is created with the path read from the FIX-HOME-006 geography query; an unknown node or a failed read is refused and writes nothing; a trade-scoped version is refused.
- [x] AC-14: Every mutating route requires `Idempotency-Key`; a retry returns the stored result and writes no second audit or outbox row; a reused key with another body is `IDEMPOTENCY_KEY_REUSED`; a stale `expected_version` is `VERSION_CONFLICT`.
- [ ] AC-15: Every Trust & Risk permission a route authorizes has a matching `identity.Permission` row with its resource type, held by `platform_admin` (the FIX-ID-005 integration test passes with these routes).
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*
- [x] AC-16: The ADR-0011 port-graph check shows no Trust & Risk port (ADR-0010 Verification).
- [x] AC-17: The plan records the permission table and the hold permissions as an open founder decision; checks green; completion report written.
- [ ] AC-18: In Development configuration, a sole `platform_admin` approves their own version through the route with a reason, and the audit row marks it as a self-approval; without a reason, or once a second `ACTIVE` `platform_admin` exists, the same approval is refused; a failed sole-holder read fails closed and writes nothing (OD-0010-1).
  *Partly met until FIX-ID-005: proved against the test authoriser or sole-holder double; re-run after FIX-ID-005 merges.*

## Unit Tests

Resource construction; route declarations; actor-type validation on the facade; the geography-read adapter in the API layer.

## Integration Tests

The authoring routes, the authorization matrix, the audit coverage and content tests, the fail-closed evaluation paths and the rollback tests, through the real API pipeline and the Customer & Identity `Authorizer` against real PostgreSQL.

## Contract Tests

- OpenAPI lists every route, its request, response and error codes, including 401, 403 and 404; `pnpm contracts:validate` passes.
- Decision replay (AC-10).

## E2E Tests

None. FIX-VS-001 runs the cross-domain journey. After merge, the `apps/api` route change triggers the smoke check on Development and Staging.

## Failure Tests

AC-09 and AC-11, plus a geography read timeout, stale version and concurrent activation.

## Out of Scope

- The Customer & Identity `Authorizer` and the role and permission data (FIX-ID-001 to FIX-ID-005).
- Business policies of other domains and their tests: none in Wave 1 (OD-0011-1 and OD-HOME-006-01, decided by the founder on 2026-11-02).
- Who may read audit records (finding S-8, FIX-SEC-003).
- Step-up authentication and MFA (finding Z-7, owned by the identity provider founder round, OD-HO-001-04).
- Operations cases (Wave 8).
- Complaints, claims and eligibility blocks.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| ADR-0010, ADR-0011, ADR-0012 | Policy engine semantics, cross-domain call pattern and role vocabulary. All three accepted by the founder on 2026-11-02 | Founder (acceptance) | Nothing |
| OD-0010-1 | Single-person exception to separation of duties. Decided by the founder on 2026-11-02: Development only, with a recorded reason, marked in the audit row; Staging and Production keep two-person approval | Founder | Nothing; AC-04 and AC-18 test it |
| FD-14 F-6 (authority) | Who may place and release a legal or claim hold, and whether release needs a second person. Recommended until decided: only `platform_admin` holds the hold permissions, with no second-person rule invented | Founder with counsel | Granting hold permissions to any other role |
| FD-14 F-3 | Retention of audit records | Founder with counsel and a CPA | Nothing; audit is not purged |
| Finding S-8 (FIX-SEC-003) | Who may read audit records | Engineering, with the owner if a business role is involved | Nothing in this requirement |
| Finding Z-7 | Step-up and MFA for privileged policy administration | Founder, in the identity provider founder round (OD-HO-001-04) | Nothing in Wave 1; recorded |

## Definition of Done

- [ ] Architecture rules satisfied
- [ ] Migrations tested (none expected)
- [ ] Contracts updated (OpenAPI routes and error responses)
- [ ] Tests pass
- [ ] Observability added
- [ ] Failure/Ops behavior implemented
- [ ] Docs updated
- [ ] Progress report updated per Operating Manual section 24 (DONE only after merge, by the reconciliation)
