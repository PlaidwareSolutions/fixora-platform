# FIX-SUP-003 - Marketplace Supply: state-machine and invariant enforcement

**Status:** DONE  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 02 (approved 2026-11-07; see `docs/execution/wave-3/execution-sequence.md`)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply  
**Client applications:** none  
**Dependencies:** FIX-SUP-001  
**Required reading:** Marketplace Supply Domain Specification sections 5, 6, 13, 14, 17 and 18; business plan section 8.8; FIX-DIAG-003, FIX-ID-003 and FIX-RISK-003 records (the pattern); `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

**Early start (owner session of 2026-11-06):** Stacked on FIX-SUP-001. Wave 2 merges come first; this lane pauses first.

## Business Objective

Make every state transition of the technician and the credential an explicit domain operation that enforces the invariants of specification section 6, so that no controller or job sets a status directly.

## User / Actor

No end-user actor. Callers are the FIX-SUP-002 command handlers.

## Preconditions

- FIX-SUP-001 is merged, or this branch is stacked on it.

## Trigger

The owner's early start, or sequence position 2 of Wave 3.

## Primary Flow

1. Write the plan with a transition table (from state, operation, to state, guard) for the technician and the credential.
2. Implement each operation as a pure function of the loaded aggregate and its input.
3. Implement the guards: step gates that fail closed; invariant 4 (a contractor administrator cannot approve their own eligibility requirements); the eligibility-input check of invariants 1 and 3.
4. Reject every transition not in the table with a stable error code; make terminal states terminal.
5. Property-test the tables: every (state, operation) pair is either allowed or refused, never undefined.
6. Run each operation through one service inside the caller's transaction: operation id, compare-and-set, no write on refusal.

## Alternative Flows

- A step gate that cannot be decided refuses the move with a code that tells FIX-SUP-002 to send the case to Ops review (specification section 17). Nothing is written.

## Failure Flows

- A transition on a stale version is refused with the conflict code.
- An illegal transition returns a stable invalid-transition code and writes nothing.

## Owned / Referenced Entities

Technician, Credential.

## State Transitions

The specification's machines (section 5). The specification does not say from which states `REJECTED`, `SUSPENDED` and `INACTIVE` are entered, nor whether they can be left. The plan's table states the narrow reading and records it as a dated amendment and an open decision.

## Business Rules / Invariants

- Invariants 1, 3, 4 and 6 of specification section 6 are enforced in the domain layer. Invariant 2 needs no code here: Supply does no ranking. Invariant 5 is a data-shape fact of FIX-SUP-001.
- Eligibility and credential ambiguity fail closed (section 17).
- A credential counts as current only by its status and its expiry time together, so a stale status cannot keep a technician eligible.
- Every transition has a test.

## Policy Decisions

None evaluated here. Guards that need a policy decision take it as an input with its policy name and version (FIX-SUP-002 obtains it). Which credentials are required is an input (OD-W3-02).

## Authorization

None. Invariant 4 is a domain rule on a supplied actor scope, which is not an authorization check: FIX-SUP-002 obtains the scope and FIX-SUP-005 tests the whole path.

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None. The expiry operations take the time as an input; the scans are FIX-SUP-004's.

## Data Changes

None expected: the constraints the operations need are in FIX-SUP-001's migration.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

Repeating a committed transition with the same operation id returns the current state and applies nothing.

## Concurrency

Compare-and-set on the aggregate version for every transition; exclusive transitions (`approveTechnician`, `activateTechnician`, `verifyCredential`) are tested under concurrency.

## Audit Requirements

Transitions return a change summary for the command layer to audit, with the decider and the reason code; no sensitive content in it.

## Observability

Transition counters by (operation, from, to, result).

## Security / Privacy

No licence, policy or evidence value in an error.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

The undetermined refusal is the signal; creating the `OpsCase` is FIX-SUP-002 and FIX-SUP-005.

## Feature Flags

None.

## Acceptance Criteria

- [x] Every legal transition is implemented once and tested.
- [x] Every illegal (state, operation) pair is refused with a stable code and no write.
- [x] A step gate that is missing, not satisfied or undetermined never moves a technician forward.
- [x] A person acting for the technician's own contractor, or the technician, cannot approve the technician or decide its credentials; an unknown actor scope is refused too.
- [x] A credential past its expiry time, whatever its stored status, does not count towards eligibility.
- [x] No active requirement set, an unknown block state or an inactive technician yields "not eligible" with reason codes.
- [x] Two concurrent exclusive transitions apply once (integration test).
- [x] The transition tables in the plan match the code (a test reads both).

## Unit Tests

Table-driven transition tests; guard tests; eligibility tests.

## Integration Tests

Concurrency and no-write tests on PostgreSQL.

## Contract Tests

None.

## E2E Tests

None.

## Failure Tests

Stale version; illegal transition; refused gate; operation id reused for another operation.

## Out of Scope

- Commands and routes (FIX-SUP-002).
- Events and the expiry scans (FIX-SUP-004).
- Policy evaluation, eligibility blocks and manual overrides (FIX-RISK-010, 012, 013).
- Organization membership and partner roles.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W3-02 | Required credentials by trade | Founder with counsel | The input of the eligibility check; nothing here |
| OD-W3-05 | Payment readiness | Founder, counsel, tax adviser | What satisfies the `PAYMENT_PENDING` gate; the gate exists and refuses until told |
| OD-W3-10 | Training and sandbox | Founder | What satisfies the two gates |
| OD-W3-13 | Suspension thresholds | Founder | Nothing: suspension is manual |
| OD-SUP-003-01 | Invariant 3 names "revoked", and the credential machine has no such state | Founder | A revoked credential cannot be recorded until decided |
| OD-SUP-003-02 | Whether `SUSPENDED`, `INACTIVE` and `REJECTED` can be left, and by whom | Founder | Reinstatement and re-application; no such row exists |
| OD-SUP-003-03 | Whether any credential has no expiry | Founder with counsel | Such a credential cannot be verified until decided |

Register IDs and recommendations are in `docs/execution/wave-3/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier HIGH (operating model section 3): eligibility and credential decisions
- [ ] Progress report updated for this requirement by the lead; DONE only by the reconciliation after merge
