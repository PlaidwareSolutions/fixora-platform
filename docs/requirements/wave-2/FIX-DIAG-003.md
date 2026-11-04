# FIX-DIAG-003 - Diagnosis & AI: state-machine and invariant enforcement

**Status:** READY  
**Wave:** 2 - Diagnosis  
**Sequence:** 02 of 12  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI  
**Client applications:** none  
**Dependencies:** FIX-DIAG-001  
**Required reading:** Diagnosis & AI Domain Specification sections 5, 6, 13 and 17; business plan section 9.1 and 11.2; FIX-ID-003, FIX-RISK-003 and FIX-HOME-003 records (the pattern); Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (approved 2026-11-03, lane A):** Starts alongside Wave 1 once FIX-DIAG-001 has merged, or stacked on its branch. It needs nothing from the Wave 1 clients. Wave 1 merges come first; this lane pauses first if usage limits bite.

## Business Objective

Make every state transition of the diagnostic case, human review and estimate version an explicit domain operation that enforces the invariants of specification section 6, so that no controller or job sets a status directly.

## User / Actor

No end-user actor. Callers are the FIX-DIAG-002 command handlers.

## Preconditions

- FIX-DIAG-001 is DONE.

## Trigger

FIX-DIAG-003 reaches sequence position 2 and FIX-DIAG-001 is merged.

## Primary Flow

1. Write the plan with a transition table (from state, operation, to state, guard) for `DiagnosticCase`: `DRAFT -> SUBMITTED -> MEDIA_PROCESSING -> ANALYZING`, then `REVIEW_REQUIRED -> REVIEWING`, `PRELIMINARY_RESULT_READY -> CUSTOMER_DECISION -> CLOSED`, and `CANCELLED` from any non-terminal state the plan names.
2. Add the analysis outcome set (`RESULT_READY`, `MORE_EVIDENCE_REQUIRED`, `HUMAN_REVIEW_REQUIRED`, `SAFETY_ESCALATION`, `UNSUPPORTED`) and the rule that each outcome leads to exactly one next state.
3. Implement the guards: a malformed or unstructured provider output cannot change a case (invariant 4); a safety escalation cannot be reversed by a model result (invariant 3); an estimate version is never marked final (invariant 5).
4. Reject every transition not in the table with a stable error code; make terminal states terminal.
5. Property-test the table: every (state, operation) pair is either allowed or refused, never undefined.

## Alternative Flows

- `MORE_EVIDENCE_REQUIRED` returns the case to the capture step; the plan states which state and how many times (a count is a value, so it is a governed setting: OD-DIAG-003-01).

## Failure Flows

- A transition on a stale version is refused with the conflict code (FIX-API-004).
- An illegal transition returns the stable `INVALID_STATE_TRANSITION`-class code of the error taxonomy and writes nothing.

## Owned / Referenced Entities

DiagnosticCase, AIAnalysis, HumanReview, Recommendation, EstimateVersion.

## State Transitions

The specification's state machine (section 5), with the plan's guard table. Not added: `SERVICE_REQUESTED`, `DIY_RESOLVED`, `ESCALATED` (see FIX-DIAG-001 and proposed amendment A-1).

## Business Rules / Invariants

- Invariants 1 to 5 of specification section 6 are enforced in the domain layer.
- Safety and access fail closed (section 17): uncertainty moves to `REVIEW_REQUIRED`, never to a result.
- AI timeout is not a diagnosis (Constitution section 23; Initial Deployment Specification section 67).
- Every transition has a test.

## Policy Decisions

None evaluated here. Guards that need a policy decision take it as an input value with its policy name and version (FIX-DIAG-002 obtains it).

## Authorization

None.

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

No schema change except constraints the plan shows are needed (checked in a migration).

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

Each operation is a pure function of aggregate state and input; repeating a completed transition with the same operation id returns the prior result.

## Concurrency

Compare-and-set on the case version for every transition; exclusive transitions (`StartAnalysis`, `CompleteHumanReview`) are tested under concurrency.

## Audit Requirements

Transitions return a change summary for the command layer to audit; no sensitive content in it.

## Observability

Transition counters by (from, to, result).

## Security / Privacy

No media or transcript text in errors.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

None.

## Feature Flags

None.

## Acceptance Criteria

- Every legal transition is implemented once and tested.
- Every illegal (state, operation) pair is refused with a stable code and no write.
- A provider failure or malformed output leaves the case unchanged and routes it to more evidence or review, never to `PRELIMINARY_RESULT_READY`.
- A safety escalation cannot be cleared by any analysis result.
- Two concurrent `StartAnalysis` calls start one analysis (integration test).
- An estimate version cannot be set final in this domain.
- The transition table in the plan matches the code (a test reads both).

## Unit Tests

Table-driven transition tests; guard tests.

## Integration Tests

Concurrency tests on PostgreSQL for exclusive transitions.

## Contract Tests

None.

## E2E Tests

None.

## Failure Tests

Stale version; illegal transition; malformed output.

## Out of Scope

- Commands and routes (FIX-DIAG-002).
- Events (FIX-DIAG-004).
- Policy evaluation.
- Service Execution states.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-DIAG-003-01 | How many times a case may return for more evidence, and for how long a case may wait in a state before it is surfaced | Founder (operating value); engineering proposes a setting | The setting only; the build uses a governed placeholder |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
