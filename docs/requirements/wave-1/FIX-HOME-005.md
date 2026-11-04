# FIX-HOME-005 - Home Intelligence: authorization, policy, audit and failure tests

**Status:** DONE (part A, PR #185; part B deferred to Wave 2, founder decision 2026-11-03 Q4)  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 16 of 21  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** Customer & Identity (the composed `Authorizer`, the consent read, and the `CONSENT_WITHDRAWN` and account-deletion events), Trust & Risk (the hold query; no policy evaluation, because no Wave 1 Home Intelligence command is policy-governed)  
**Client applications:** none directly; it completes the server-side authorization that FIX-HO-002, FIX-HO-003 and FIX-VS-001 run against  
**Dependencies:** FIX-HOME-002, FIX-HOME-004, FIX-HOME-006, FIX-ID-004, FIX-ID-005, FIX-RISK-002, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern, ADR-0012 Role vocabulary  
**Required reading:** Home Intelligence Domain Specification sections 6, 14, 15, 17, 18 and 22, Architecture Constitution sections 10, 13, 20, 21, 23 and 29, API & Contract Specification section 30, ADR-0010, ADR-0011 and ADR-0012 (accepted on 2026-11-02), `platform/auth/README.md`, `platform/audit/src/index.ts`, `platform/policy/README.md`, FIX-HOME-002, FIX-HOME-004 and FIX-HOME-006 records, FIX-RISK-002 record, FIX-ID-004 and FIX-ID-005 records

## Business Objective

Prove, before any homeowner screen is built, that Home Intelligence denies by default and fails closed. Every route and command is covered by negative authorization tests. Material actions leave complete, minimised audit records. Policy is applied exactly where a Wave 1 decision requires it and nowhere else. Infrastructure failures never become partial writes or assumed success.

Gaps found in FIX-HOME-002, FIX-HOME-004 or FIX-HOME-006 are fixed here.

This requirement also adds Home Intelligence's two Wave 1 consumers, which delete a user's waitlist entries on `CONSENT_WITHDRAWN` and on the Identity account-deletion event (FD-14 statement 2 and the "Waitlist entries" row; ADR-0011, "Waitlist" and "Account deletion"). They need the consumer runner of FIX-ID-004, which comes after FIX-HOME-004, so they sit here.

## User / Actor

- **Homeowner:** an authenticated `user` with and without access to a property, and with and without the needed permission.
- **Administrator:** a `platform_admin`, and a user holding only a `market` assignment, which grants nothing in Wave 1 (ADR-0012 R9, R12).
- **Anonymous caller.**
- **System actors** of the ADR-0012 registry where a path admits them: the two consumers, each with its own registry entry, on the waitlist removal path.

## Preconditions

- FIX-HOME-002, FIX-HOME-004 and FIX-HOME-006 are merged, so that outbox rows exist to assert on.
- FIX-ID-004 is merged: the consumer runner, `CONSENT_WITHDRAWN` and the account-deletion event are registered. FIX-ID-005 is merged: the Customer & Identity `Authorizer` is composed in `apps/api` (ADR-0011 Consequences make it a dependency of this requirement and exclude the FIX-HOME-002 to FIX-ID-005 edge, which would close a cycle).
- FIX-RISK-002 is merged: Trust & Risk's hold query (ADR-0011).
- ADR-0010, ADR-0011 and ADR-0012 are Accepted.

## Trigger

FIX-HOME-005 reaches sequence position 16 and its dependencies are DONE on `main`.

## Primary Flow

1. Read the required sources and the records of the requirements under test.
2. Write `docs/implementation/FIX-HOME-005-plan.md`. It contains the authorization matrix (every Home Intelligence route against every actor kind), the audit inventory (every mutation and its audit row), the policy applicability review (every Wave 1 command: does a business policy apply?) and the failure inventory.
3. Implement the matrix as tests. Fix every gap the tests expose in the owning code.
4. Record the policy applicability review. Its expected result is that no Wave 1 Home Intelligence command is policy-governed (see Policy Decisions), so this requirement declares no policy and no `EvaluatePolicy` port.
5. Add the consumers `home-intelligence.consent-withdrawn` and `home-intelligence.account-deleted` (ADR-0011 T3 names), each under `consumeOnce` with its own system-actor registry entry. Each reads its event through the registered schema (E1). Before deleting, each asks the Trust & Risk hold query through a declared port; a failed query means "do not delete" and the job retries (S6). It then deletes through the FIX-HOME-006 removal path in one `home` transaction. The consent consumer acts only on the waitlist consent type, the fifth FD-14 consent that FIX-ID-001 seeds (OD-0011-3, decided by the founder on 2026-11-02). The account-deletion consumer also clears the household reference where FD-14 statement 2 requires it, keeping the property's anonymised history.
6. Amend Home Intelligence Domain Specification section 10 and the manifest for the two consumed events.
7. Add the failure tests.
8. Run every root check and write the completion report.

## Alternative Flows

- **The review finds a command that a founder decision has made policy-governed since 2026-11-02:** the work stops for that command and the plan raises it; declaring the policy and Home Intelligence's `EvaluatePolicy` port is a scope change for the owner. As planned, none exists: the founder decided on 2026-11-02 that an out-of-area homeowner may create their property record while on the waitlist (OD-HOME-006-01), so `CreateProperty` evaluates no policy.

## Failure Flows

- `AUTH_REQUIRED` (401), `AUTH_FORBIDDEN` (403), `HOME_PROPERTY_NOT_FOUND` (404 for a hidden property), and `AUTH_AUTHORIZER_UNAVAILABLE` when the authorizer is unavailable. Nothing is written in any case.
- A database failure at any step: no partial state, audit or outbox row.

## Owned / Referenced Entities

- **Owned:** the Home Intelligence permission declarations and the tests. Fixes go in the owning Home Intelligence code.
- **Referenced:** `platform.audit_events`, `platform.outbox_events` and `platform.idempotency_records` (read only in tests); the Customer & Identity `Authorizer`; the Trust & Risk hold query.

## State Transitions

None new. The tests assert that a refused command causes no transition.

## Business Rules / Invariants

1. Deny by default. Every route declares a permission. A route without one fails `pnpm test:architecture` or the route contract test (the plan names which).
2. A property the caller may not see answers 404, the same as an unknown id, for reads and for every command.
3. A caller without the permission for an action answers 403 and nothing is written: no `home` row, audit row, outbox row or idempotency record.
4. A `market` or `organization` assignment grants nothing in Wave 1 (ADR-0012 R9).
5. A user sees only their own waitlist entries. The demand query returns no personal data.
6. Each material action writes exactly one audit row with:
   - the actor by internal id;
   - request and correlation ids;
   - the resource;
   - before and after summaries without addresses, ZIP codes, serial numbers or fact values (FD-14 statement 3).
7. Policy runs only where a decided policy exists, through Trust & Risk, never as a constant in Home Intelligence code (Constitution section 13).
8. Failures fail closed: authorization, access, consent and policy are never assumed on an unknown answer (ADR-0011).

## Policy Decisions

- **Policy name/versioning:** none is known for Wave 1 Home Intelligence commands. The plan's applicability review lists each command and records "no decided policy" or the policy's name.
- **Out-of-area property creation:** decided by the founder on 2026-11-02 (OD-HOME-006-01): an out-of-area homeowner may create their property record while on the waitlist. It is not a policy, and Wave 1 declares no Home Intelligence `EvaluatePolicy` port.
- **Not hardcoded:** no unresolved threshold is written into code.

## Authorization

- **Actor:** homeowner (granted and not granted), `platform_admin`, a user holding only a `market` assignment, anonymous, system.
- **Permission:** the keys declared by FIX-HOME-002 and FIX-HOME-006 under ADR-0012.
- **Resource relationship:** household for create; property for property routes; none for administration (platform scope only in Wave 1); owning user for waitlist entries.
- **Negative cases:**
  - every route anonymous: 401;
  - every route without the permission: 403;
  - every property route for a property not granted: 404;
  - administration with only a `market` assignment: 403;
  - another user's waitlist entry: 404;
  - an archived property's mutations: 409;
  - authorizer unavailable: fail closed.

  Each case asserts that no row is written.

## API Contracts

No new route. Error responses for every negative case are added to `contracts/api/openapi.yaml` where missing.

## Events Published

None new. Tests assert that a refused or failed command appends no outbox row, that each command FIX-HOME-004 maps to an event appends exactly one, and that the FIX-HOME-006 commands append none.

## Events Consumed

- **Event:** `CONSENT_WITHDRAWN` v1 and the Identity account-deletion event v1 (FIX-ID-004).
- **Consumer behavior:** the hold check, then deletion of the user's waitlist entries (and, for account deletion, the household reference) through the FIX-HOME-006 removal path, as the consumer's system actor (Primary Flow step 5).
- **Dedupe:** `consumeOnce` keyed by `event_id`, consumer names `home-intelligence.consent-withdrawn` and `home-intelligence.account-deleted`.

## Background Jobs

None.

## Data Changes

- **Owner schema:** `home`; normally nothing changes.
- **Tables:** none expected.
- **Migration:** only for a defect the tests expose.
- **Indexes:** none expected.
- **Backfill:** none.
- **Retention/classification:** unchanged.

## R2 Objects

None.

## Redis Usage

None.

- **Queue/cache/lock only:** not applicable.
- **TTL:** not applicable.
- **Authoritative?** No.

## Idempotency

The tests cover:

- a replay after success: same result, no second state, audit or outbox row;
- a replay after a failed handler: runs again;
- a key reused with another body: `IDEMPOTENCY_KEY_REUSED`;
- a request that outlives its deadline, then retried with the same key: one effect.

## Concurrency

The tests cover:

- two commands at the same `expected_version`: one commits;
- two waitlist joins for the same user and ZIP code: one entry;
- two coverage replacements at the same version: one commits.

## Audit Requirements

- An audit inventory test runs every material action and asserts exactly one audit row with the required fields and no sensitive content.
- Refused and failed commands write none.
- Authorization denials are security log events, not audit rows. A policy block or review outcome is audited by Trust & Risk with the decision (ADR-0010, ADR-0011).

## Observability

- **Logs:** denials log `error_code` and the actor's internal id with no resource contents.
- **Metrics:** command failures by operation and error code are visible for each negative path.
- **Trace/correlation:** each failure log carries the request and correlation ids.
- **Business health:** denial and failure rates per operation.

## Security / Privacy

- Every route and its negative cases are covered.
- 404 for hidden resources prevents probing.
- No sensitive value appears in errors, logs or audit rows.
- `/security-review` runs on this PR.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

There is no Operations client in Wave 1. A failure returns a stable code and the client retries with the same key. Unresolved policy placeholders are reported, never bypassed.

## Feature Flags

None. A test asserts that no Home Intelligence route branches authorization on a flag (Constitution section 13).

## Acceptance Criteria

- [x] AC-01: The authorization matrix in the plan covers every Home Intelligence route and actor kind, and each cell is a passing test.
- [x] AC-02: Every route answers 401 for an anonymous caller and 403 for a caller without the permission. Nothing is written in either case: no `home`, audit, outbox or idempotency row.
- [x] AC-03: Every property route answers 404 for a property the caller may not see, identical to an unknown id in status, code and body shape.
- [x] AC-04: Administration by a user holding only a `market` assignment answers 403 (ADR-0012 R9). Reading another user's waitlist entry answers 404. The demand query returns no user id.
- [ ] AC-05: With the authorizer, the consent read or the hold query unavailable, the command or consumer fails closed with a stable code and writes nothing. (Part A proves the authorizer and consent-read halves, including the real `Authorizer`'s outage; the consumer and hold-query half is part B, deferred to Wave 2, so the box stays open.)
- [x] AC-06: The audit inventory test shows exactly one audit row per material action, with the internal actor id, request and correlation ids and the resource, and with no address, ZIP code, serial number or fact value.
- [x] AC-07: Refused and failed commands append no outbox row. A successful command that FIX-HOME-004 maps to an event appends exactly one; a successful FIX-HOME-006 command appends none.
- [x] AC-08: The idempotency and concurrency cases above pass.
- [x] AC-09: The policy applicability review is recorded and shows no Wave 1 Home Intelligence command is policy-governed; `CreateProperty` for an out-of-area address succeeds and records a null market reference (OD-HOME-006-01), and the manifest declares no `EvaluatePolicy` port.
- [x] AC-10: A route declared without a permission fails the architecture or route contract test (a deliberate-violation fixture).
- [x] AC-11: Every negative response is documented in `contracts/api/openapi.yaml`; `pnpm contracts:validate` passes.
- [ ] AC-12 (part B, deferred to Wave 2; founder 2026-11-03 Q4): `CONSENT_WITHDRAWN` for the waitlist consent type (OD-0011-3) removes the user's waitlist entries, `CONSENT_WITHDRAWN` for another consent type removes nothing, and a duplicate delivery removes nothing more (ADR-0011 Verification).
- [ ] AC-13 (part B, deferred to Wave 2; founder 2026-11-03 Q4): The account-deletion event removes the user's waitlist entries and clears the household reference, and deletes nothing while a hold is active or while the hold query fails; the job retries (ADR-0011 Verification). Each consumer writes as its registered system actor, and an unlisted system actor is refused on the removal path.
- [x] AC-14: The property cells of the matrix follow OD-ID-005-01 (ADR-0012 R20) with the real `Authorizer`: a household `member` may read a property and update its details, equipment and fact disputes, and is refused `property.create` and `property.archive` with 403, the deny-until-decided default of open decision OD-HOME-002-01; an `owner` may do all of them.

## Part A / part B status (plan D1, D13)

- **Part A (this branch, draft PR #185):** the authorization matrix, audit inventory, policy applicability review, failure and concurrency tests (AC-01 to AC-11, AC-14). AC-01 to AC-04 and AC-14 are ticked: `home-matrix.integration.test.ts` passes under both actor providers, the test authoriser and the real Customer & Identity `Authorizer` (FIX-ID-005, merged). AC-05 stays open for its consumer and hold-query half (part B); AC-06 to AC-11 are ticked on this branch with their proof recorded in the plan section 2.3. The plan section 1.5 maps each criterion to its test.
- **Part B (deferred to Wave 2, founder decision 2026-11-03 Q4):** the two consumers `home-intelligence.consent-withdrawn` and `home-intelligence.account-deleted`, the hold query and the specification section 10 amendment: AC-12, AC-13 and the consumer half of AC-05. They wait on OD-0011-2 and OD-RISK-002-04.
- **Real-authoriser proof (done, FIX-ID-005 merged):** AC-01, AC-14 (household `owner` and `member` cells), AC-04 (a user holding only a `market` assignment) and the real authoriser's outage case of AC-05 (statement failure inside the authoriser: 503 `AUTH_AUTHORIZER_UNAVAILABLE` on all 27 routes, nothing written) are proved by provider B. A user holding only a `market` assignment answers 403 on `GET /properties`; a user who also holds the automatic `homeowner` assignment answers 200 with an empty list.

## Unit Tests

- The permission declaration for each route.
- Error mapping for each failure.
- Redaction of error details and audit summaries.

## Integration Tests

Through the API pipeline against PostgreSQL, with the Customer & Identity `Authorizer` composed (and the test authorizer where a case needs a precise deny):

- the full matrix
- the audit inventory
- outbox absence on refusal
- idempotency and concurrency cases
- consent and hold-query failure

## Contract Tests

- Negative responses in OpenAPI.
- Stable error codes.

## E2E Tests

None. FIX-VS-001 runs the journey.

## Failure Tests

- Authorizer, consent read and hold query unavailable.
- Database failure mid-command.
- Request deadline with a retried key.
- A deliberate route without a permission.

## Out of Scope

- New commands or routes. The two consumers are the only new operations.
- Policies without a founder decision.
- Rate-limit buckets (OD-SEC-002-01, -08 to -10).
- Step-up, MFA and separation of duties (ADR-0012 leaves them open; finding Z-7, owned by the identity provider founder round, OD-HO-001-04).
- Client screens.
- Who may read audit records (`GET /api/v1/manage/audit` has no owner yet).

## Open Decisions

| Register ID | Item | Blocks |
| --- | --- | --- |
| OD-HOME-006-01 | Whether `CreateProperty` is refused or conditioned for an out-of-area address. Decided by the founder on 2026-11-02: allowed while waitlisted, no policy | Nothing; AC-09 tests it |
| OD-0011-3 | Which consent covers keeping waitlist details. Decided by the founder on 2026-11-02: a fifth FD-14 consent type | Nothing; AC-12 tests it |
| OD-0011-2 | When deletion follows a request or closure | Nothing here; the account-deletion event is published only once it is decided |
| FD-14 F-1 (counsel review) | Wording of the waitlist consent | Nothing before beta |
| OD-SEC-002-01, OD-SEC-002-08 to -10 | Rate-limit numbers | Nothing here |
| OD-0012-1, OD-ID-005-01 | Which household roles exist and what each may do. Decided by the founder on 2026-11-02 (ADR-0012 R20) | Nothing; AC-14 tests the property cells |
| OD-HOME-002-01 | May a household `member` create or archive a property (`property.create`, `property.archive`)? Open; not settled by OD-ID-005-01 (FIX-HOME-002) | Nothing in Wave 1: the member cell denies until decided, and AC-14 tests the denial |
| FD-14 F-3 | Audit retention period | Nothing: no audit purge exists |


## Definition of Done

- [x] Acceptance criteria pass, each mapped to a test or recorded evidence in the PR body.
- [x] Applicable lint, format, typecheck, architecture, unit, integration, contract and build checks pass at the final commit.
- [x] OpenAPI negative responses, README and implementation record are current.
- [x] Every gap found is fixed in the owning code or recorded with its owner.
- [x] No hidden architecture, founder, legal or commercial decision was introduced; open decisions carry their register IDs.
- [ ] Independent review recorded at tier HIGH (authorization, audit, personal data); `/security-review` run; progress report row updated on the branch; reconciliation and smoke check follow the merge.
