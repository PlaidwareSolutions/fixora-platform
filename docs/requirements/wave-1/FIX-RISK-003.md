# FIX-RISK-003 - Trust & Risk: state-machine and invariant enforcement

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 06 of 21  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** none. The authoring-time conflict rule compares the versions' stored geography paths only, with no call to another domain (ADR-0010 PE-7; ADR-0011 S4).  
**Client applications:** none  
**Dependencies:** FIX-RISK-001, ADR-0010 Policy engine semantics  
**Required reading:** Trust & Risk Domain Specification sections 5, 6, 12, 13 and 17; ADR-0010 Policy engine semantics (PE-2, PE-7, PE-12 to PE-16, PE-19); the FIX-RISK-001 implementation record; `platform/policy/README.md` (`readVersion`, governed placeholders); `platform/database/README.md` (expected-version updates); founder decision FD-14, statement 5 and follow-up F-6

## Business Objective

Make the policy version lifecycle and the retention hold lifecycle impossible to break. Every legal transition is an explicit domain operation with a test; every illegal one is refused with a stable error code. A version cannot be changed after review, approved by its own author, back-dated, or activated into an ambiguous scope.

## User / Actor

No end-user surface. The aggregates of FIX-RISK-001 gain transition methods that the FIX-RISK-002 commands call. The actor of a transition (an internal `user` or `system` identifier, ADR-0012) is an input, so the rules that depend on who acts can be checked.

## Preconditions

- FIX-RISK-001 is DONE and ADR-0010 is Accepted. The Wave 1 entry gates hold.
- Rule numbers (PE-n, OD-0010-n) are those of ADR-0010, accepted on 2026-11-02; the plan maps each criterion to it.

## Trigger

Begin when this requirement reaches its sequence position and its dependencies and the entry gates are green.

## Primary Flow

1. Read the required sources; produce the plan with its decision list.
2. Implement the `PolicyVersion` state machine in `src/domain/state-machines/` (PE-12): `DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED`, plus abandonment from `DRAFT`, `VALIDATED` or `APPROVED` to `RETIRED`.
3. Implement the invariants as pure domain functions on the aggregates:
   - content immutability after `DRAFT` (PE-13);
   - validation of values against the code definition, listing placeholders (PE-15);
   - separation of duties: the approver is never the creator (PE-19), with the one exception of OD-0010-1 (decided by the founder on 2026-11-02): in Development, a sole `platform_admin` may approve their own version with a recorded reason, and the transition marks the approval as a self-approval for its audit row. The command input carries the environment and whether the approver is the sole `ACTIVE` holder of the approve permission (supplied by the FIX-RISK-005 route); Staging and Production never allow it;
   - effective dating: no back-dating, `effective_to` after `effective_from`, closing an open-ended predecessor at the same exact scope (PE-16);
   - the authoring-time conflict rule across scopes (PE-7(a) and (b)), comparing stored geography paths only.
4. Implement the `RetentionHold` state machine: `ACTIVE -> RELEASED`; `RELEASED` is terminal.
5. Define the Trust & Risk error codes in `src/domain/errors/` with `@fixora/platform-errors`, including `POLICY_SCOPE_CONFLICT` (named by ADR-0010).
6. Persist transitions through the FIX-RISK-001 repositories with expected-version updates.
7. Amend the Trust & Risk specification section 5 for the abandonment transitions and the hold state machine, citing ADR-0010 and FD-14 F-6, and update the manifest.
8. Run the checks and report.

## Alternative Flows

- **Ancestry.** The PE-7(b) check decides whether two versions could both apply to one subject from their stored geography paths: one path equal to, or a prefix of, the other (PE-2, PE-7). It takes no ancestry input and calls no other domain. If geography later changes, resolution still fails closed (PE-4, PE-5; FIX-RISK-002).
- **Trade scope.** No Trade entity exists in Wave 1 (Marketplace & Supply, Wave 3). A trade-scoped version cannot be created (PE-2; the FIX-RISK-001 scope value object), so no transition meets one.

## Failure Flows

- An illegal transition (for example `ACTIVE -> APPROVED`, `RETIRED -> ACTIVE`, or `DRAFT -> ACTIVE`): refused with a stable conflict code; nothing is written.
- A content change after `DRAFT`: refused in the domain, and refused again by the FIX-RISK-001 database guard.
- Approval by the version's creator: refused, except the Development self-approval of OD-0010-1 (decided by the founder on 2026-11-02) by a sole `platform_admin` with a reason. A creator's approval in Staging or Production, or in Development by an approver who is not the sole holder or gives no reason, is refused.
- Activation with `effective_from` before the activation time, or `effective_to` not after `effective_from`: refused.
- Activation or retirement that would break PE-7(a) or PE-7(b): refused with `POLICY_SCOPE_CONFLICT`.
- A stale aggregate version: `VERSION_CONFLICT`; nothing is written.
- Releasing a `RELEASED` hold, or a release without a reason: refused.

## Owned / Referenced Entities

- Owned: `PolicyVersion` (with `PolicyScope` and `PolicyCondition`), `PolicyDefinition`, `RetentionHold`, as defined by FIX-RISK-001.
- Referenced: the code policy definitions declared with `definePolicy` (read through `readVersion`); actor identifiers.

## State Transitions

`PolicyVersion` (PE-12):

| From | To | Operation | Guard |
| --- | --- | --- | --- |
| (none) | `DRAFT` | create | the policy name is declared in code |
| `DRAFT` | `DRAFT` | edit content | only while `DRAFT` |
| `DRAFT` | `VALIDATED` | validate | values match the definition exactly (PE-15); placeholders listed |
| `VALIDATED` | `APPROVED` | approve | approver is not the creator (PE-19); reason required |
| `APPROVED` | `ACTIVE` | activate | window valid and not back-dated (PE-16); PE-7(a) and (b) hold; reason required |
| `ACTIVE` | `RETIRED` | retire | reason required; PE-7(b) still holds for the remaining versions |
| `DRAFT`, `VALIDATED`, `APPROVED` | `RETIRED` | abandon | the version was never `ACTIVE`; reason required |

Every other pair is illegal. A version holding a placeholder may become `ACTIVE` and then fails closed at evaluation (PE-15).

`RetentionHold`:

| From | To | Operation | Guard |
| --- | --- | --- | --- |
| (none) | `ACTIVE` | place | subject reference, hold kind (`legal` or `claim`, FD-14 statement 5) and reason present |
| `ACTIVE` | `RELEASED` | release | reason required |

`RELEASED` is terminal; a new hold is placed instead. No hold expires on its own.

## Business Rules / Invariants

1. Every transition goes through an explicit domain operation; nothing sets a status field directly (Trust & Risk specification section 5).
2. After `DRAFT`, only `state` and a shortening of `effective_to` change (PE-13). Rollback is a new version with an earlier version's values.
3. Validation uses `readVersion` of `@fixora/platform-policy` against the deployed definition: exactly the declared parameters, of the declared kinds (PE-15).
4. The approver differs from the creator (PE-19), except a Development self-approval by a sole `platform_admin` with a recorded reason, marked as such (OD-0010-1, decided by the founder on 2026-11-02).
5. `effective_from` is at or after the activation time. Activating at the same exact scope as an open-ended `ACTIVE` predecessor sets the predecessor's `effective_to` to the new `effective_from` in the same transaction (PE-16).
6. PE-7(a): at most one `ACTIVE` version per exact scope at any instant. PE-7(b): two `ACTIVE` versions with overlapping windows and incomparable ranks that could both apply to one subject (one stored path equal to, or a prefix of, the other) require an `ACTIVE` version at their combined scope across the whole overlap.
7. Freezing code policy definitions from their first merge (PE-17) is FIX-RISK-002's snapshot check, not a domain transition rule.
8. A hold never expires by time; only a release ends it. The criteria for placing or releasing a hold are not encoded (FD-14 F-6 criteria are legal).
9. Safety-critical or ambiguous answers fail closed (Trust & Risk specification section 17).

## Policy Decisions

No business policy is declared. The rules are those of ADR-0010; no threshold, duration or scope precedence beyond ADR-0010 is introduced.

## Authorization

- **Actor:** the acting user or system identifier is an input to the transition.
- **Permission:** none declared here; FIX-RISK-002 declares the permissions and the FIX-RISK-005 routes authorize before a transition.
- **Resource relationship:** not applicable at the domain layer.
- **Negative cases:** separation of duties (rule 4) is a domain invariant, so it holds even for an actor who holds every permission.

## API Contracts

- **Method/path:** none.
- **Errors:** the stable domain error codes defined here, with their HTTP mapping (conflict 409 for illegal transitions, `POLICY_SCOPE_CONFLICT` and separation of duties; validation 400 or 422 for malformed windows). FIX-RISK-002 declares them on its commands and FIX-RISK-005 exposes them on its routes.
- **Expected version/concurrency:** each transition takes the expected aggregate version.

## Events Published

- **Event:** none. FIX-RISK-004 writes `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED` from the transitions.

## Events Consumed

- **Event:** none.

## Background Jobs

- **Job:** none.

## Data Changes

- **Owner schema:** `risk`.
- **Tables:** none new. A migration is added only if an invariant needs a database guard that FIX-RISK-001 did not create; the plan names it.
- **Retention/classification:** unchanged from FIX-RISK-001.

## R2 Objects

None.

## Redis Usage

- **Queue/cache/lock only:** none.
- **Authoritative?** No; not used.

## Idempotency

The domain operations are deterministic. Request-level idempotency (`Idempotency-Key`) is on the FIX-RISK-005 routes.

## Concurrency

- Every transition is an expected-version update; a stale version is `VERSION_CONFLICT`.
- Two concurrent activations at one exact scope: exactly one commits (domain check plus the FIX-RISK-001 constraint).
- Activation and the predecessor's window change commit in one transaction.

## Audit Requirements

No audit record is written by the domain layer. Each transition returns the before and after state, the reason and the policy and version references that FIX-RISK-002 records (PE-20).

## Observability

- **Logs:** a refused transition is logged at warning level with the error code, policy name and version identifier, never the values or context.
- **Metrics:** refused transitions by error code.
- **Trace/correlation:** the current unit of work.

## Security / Privacy

Hold reasons are minimal text; no document content. Actor references are internal identifiers (FD-14 statement 3).

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

A refused activation is fixed by a new or adjusted version through the commands, never by a table edit. In Staging and Production, approval needs a second person holding `platform_admin`; in Development a sole holder may approve their own version with a reason (ADR-0010 OD-0010-1).

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01: A unit table test covers every legal `PolicyVersion` transition and every illegal pair; each illegal pair is refused with its stable code and changes nothing.
- [x] AC-02: Any content change to a version after `DRAFT` is refused by the domain; rollback creates a new version.
- [x] AC-03: Validation refuses a missing, extra or wrongly typed parameter and lists every placeholder's decision reference.
- [x] AC-04: Approval by a different actor succeeds. Approval by the creator is refused in Staging and Production, and in Development when the approver is not the sole holder or gives no reason; a Development self-approval by a sole holder with a reason succeeds and carries the self-approval mark (unit table test over environment, sole-holder fact and reason).
- [x] AC-05: Activation with `effective_from` in the past is refused; `effective_to` not after `effective_from` is refused.
- [x] AC-06: Activating at the same exact scope as an open-ended predecessor closes the predecessor's window at the new `effective_from` in the same transaction (integration test).
- [x] AC-07: PE-7 table test over stored paths: same-scope overlap refused; incomparable overlapping scopes refused with `POLICY_SCOPE_CONFLICT` unless a combined-scope version covers the overlap; comparable scopes accepted.
- [x] AC-08: Hold transitions: place with kind, subject and reason; release with reason; a second release and a release without a reason are refused; no time-based expiry exists.
- [x] AC-09: Two concurrent activations at one exact scope against real PostgreSQL: exactly one commits; a stale expected version is `VERSION_CONFLICT`.
- [x] AC-10: Trust & Risk specification section 5 and the manifest are updated; checks green; completion report written. *Met on 2026-11-02: the section 5 amendment (abandonment of never-active versions per ADR-0010 PE-12; the hold lifecycle `ACTIVE -> RELEASED`, terminal, no expiry; OD-RISK-003-01) merged through pull request #166, approved and merged by the founder (merge commit `b2d6fbf`), recorded by the post-merge reconciliation; the manifest needs no change (recorded with its reason).*

## Unit Tests

The transition tables, every invariant function (AC-01 to AC-08), and the error code mapping.

## Integration Tests

Predecessor window closing (AC-06), concurrent activation and stale versions (AC-09) against real PostgreSQL.

## Contract Tests

The error codes are registered with `@fixora/platform-errors` conventions; a test fails if a code changes its category or status.

## E2E Tests

None.

## Failure Tests

Illegal transitions, separation of duties, back-dating, scope conflict and stale versions, as listed above.

## Out of Scope

- Commands, queries, permissions and the definition snapshot (FIX-RISK-002); the authoring routes (FIX-RISK-005).
- Events and the effective-date job (FIX-RISK-004).
- The authorization matrix and audit coverage (FIX-RISK-005).
- The criteria for placing or releasing a hold, and who may do it.
- State machines of complaints, claims and eligibility blocks.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| ADR-0010 | Policy engine semantics. Accepted by the founder on 2026-11-02 | Founder (acceptance) | Nothing |
| OD-0010-1 | Whether a recorded single-person exception to separation of duties exists while only one administrator exists. Decided by the founder on 2026-11-02: yes, in Development only, with a recorded reason, marked in the audit row; Staging and Production keep two-person approval | Founder | Nothing; AC-04 implements it |
| FD-14 F-6 (criteria) | When a legal or claim hold applies, and whether release needs a second person | Founder with counsel | Nothing: the mechanics are built; no criterion is encoded |
| OD-RISK-003-02 | The PE-7(b) `POLICY_SCOPE_CONFLICT` integration test of the ADR-0010 Verification list waits for trade scopes; unit-tested meanwhile | Owner | Nothing |

## Definition of Done

- [x] Architecture rules satisfied (state machines and lifecycles are domain modules importing only domain interfaces and `platform` abstractions; `test:architecture` green)
- [x] Migrations tested (if a guard migration is added) (`0013_risk-lifecycle-guards.sql`: `db:validate`, the `lifecycle-guards` and `schema` integration suites on PostgreSQL 16 and 18)
- [x] Contracts updated (the Trust & Risk error codes with their contract test; no event or OpenAPI change here)
- [x] Tests pass (all root commands of operating model section 4, the integration suite on PostgreSQL 16 and 18 and the recovery rehearsal, at the branch head)
- [x] Observability added (one warning line and one `trust_risk.policy_transition.refused` count per refused transition)
- [x] Failure/Ops behavior implemented (the failure tests of the implementation record, section 2.5)
- [x] Docs updated (`domains/trust-risk`, `platform/database` and `platform/policy` READMEs; the implementation record)
- [ ] Progress report updated per Operating Manual section 24 (DONE only after merge, by the reconciliation). Not ticked: the post-merge reconciliation makes this update; a feature branch never marks itself DONE.
