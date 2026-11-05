# FIX-DIAG-005 - Diagnosis & AI: authorization, policy, audit and failure tests

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 07 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI; Customer & Identity (the composed `Authorizer`); Trust & Risk (policy and hold query)  
**Client applications:** none  
**Dependencies:** FIX-DIAG-002, FIX-DIAG-004, FIX-ID-005, FIX-RISK-002, FIX-RISK-006, ADR-0010, ADR-0011, ADR-0012  
**Required reading:** Specification sections 15, 17, 18 and 22; ADR-0010 to ADR-0012; FIX-HOME-005, FIX-RISK-005 and FIX-ID-005 records (the pattern); Constitution sections 20, 21 and 23; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before FIX-ID-005 merges, because the proof is the matrix against the real `Authorizer`. After that it MAY start before the Wave 1 exit gate (it needs no client). It can be prepared against the test authoriser as FIX-HOME-005 part A was, with a "partly met until FIX-ID-005" note. The owner has not approved any early start.

## Business Objective

Prove and complete Diagnosis's server-side authorization, policy, audit and failure behaviour, so that the homeowner screens and the end-to-end slice run against enforced rules.

## User / Actor

Test actors: anonymous, homeowner, household member, a user of another household, reviewer, AI worker.

## Preconditions

- FIX-DIAG-002 and FIX-DIAG-004 Part A are DONE; FIX-ID-005 is merged.

## Trigger

FIX-DIAG-005 reaches sequence position 7.

## Primary Flow

1. Write the authorization matrix: every route and query against every actor, with the expected status (401, 403 with nothing written, 404 for a case the caller may not see, 200).
2. Fix any gap the matrix exposes in `domains/diagnosis-ai` or in route `access` declarations.
3. Prove audit completeness: each sensitive action (reviewer reads of evidence, human review, safety escalation, media deletion) writes an audit row naming the actor by internal id and no content.
4. Failure tests of specification section 22: AI timeout, malformed output, provider outage, storage mismatch, port failures (consent, policy, hold) all fail closed; outbox atomicity; duplicate delivery.
5. Policy version tests: a decision records the policy name and version, and a changed version changes the recorded reference.
6. Record the Operations fallback honestly: specification section 25 item 11 ("Ops fallback exists") cannot be met by an `OpsCase`, because the Operations domain is Wave 8. The plan states the interim fallback (human review queue plus job failure records plus a runbook `docs/runbooks/diagnosis-review.md`) and OD-W2-05 is decided (2026-11-03): an audited script run by a named engineer for the internal alpha; FIX-OPSW-001 and FIX-OPSW-005 before the invited beta.

## Alternative Flows

- A "partly met" item is recorded, not hidden.

## Failure Flows

- Any matrix cell that is wrong fails the build.

## Owned / Referenced Entities

None new.

## State Transitions

None.

## Business Rules / Invariants

- Authorization denies by default.
- Safety and access fail closed.
- Audit payloads name identifiers only.

## Policy Decisions

Verifies the policy-call behaviour of FIX-DIAG-002.

## Authorization

The matrix itself.

## API Contracts

OpenAPI response codes completed for every route.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Possibly seed fixes.

## R2 Objects

Tests that a signed link cannot be obtained for another household's case.

## Redis Usage

None.

## Idempotency

Retry tests.

## Concurrency

Concurrency tests on exclusive transitions.

## Audit Requirements

As above.

## Observability

Denial counters.

## Security / Privacy

Cross-household access, enumeration (404 not 403 for unknown case), link leakage, log content scans.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

Runbook.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01 The matrix covers every Diagnosis route and passes against the real `Authorizer`.
- [x] AC-02 A denied request writes no outbox row and no domain row.
- [x] AC-03 Each sensitive action writes one audit row with no content.
- [x] AC-04 A reviewer evidence read is audited; a homeowner read of own evidence is not required to be.
- [x] AC-05 All three cross-domain port failures fail closed with a stable retryable code.
- [x] AC-06 No media, transcript, signed link or object key appears in any log or error body (log-capture test).
- [x] AC-07 The interim Operations fallback is documented and the gap to specification section 25 item 11 is stated.
- [x] AC-08 No "partly met" note remains open.

## Unit Tests

Matrix helpers.

## Integration Tests

Full matrix on PostgreSQL with the real `Authorizer`.

## Contract Tests

Response-code coverage.

## E2E Tests

None.

## Failure Tests

As above.

## Scope addition (founder decision, 2026-11-05)

This row also builds the founder's OD-W2-04 decisions, with a dated amendment to the Diagnosis specification first:

- A named human reviewer closes a safety-escalated case with approved safety guidance, and the close is audited.
- A reviewer may take a case the safety check refused and close it with safety guidance, but may not clear the refusal or send it to AI analysis.
- No do-it-yourself outcome exists in Wave 2.

The guidance text is counsel's: this row uses a placeholder and invents no wording, hazard or threshold. Acceptance criteria for this addition are written in the plan before any code.

## Out of Scope

- New operations, other than the scope addition above.
- Client screens.
- Operations cases.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-05 | Reviewer surface and staffing | Founder | Decided 2026-11-03: alpha by audited script run by a named engineer; beta by FIX-OPSW-001 and FIX-OPSW-005. Staffing beyond the named engineer stays open. The operational half of AC-07 |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier HIGH (operating model section 3); `/security-review` run
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge

## Scope correction (2026-11-05, after the HIGH review)

Two items of this row cannot be proved here, because the command that would exercise them does not exist until `FIX-DIAG-008` (raw-media retention and deletion, Part D of the split of `FIX-DIAG-004`). They move to `FIX-DIAG-008`, with the carriers in `docs/requirements/wave-2/FIX-DIAG-004.md`:

- **The media-deletion audit** (Primary Flow step 3, AC-03): `FIX-DIAG-004.md` "Audit Requirements" (line 122: deletions, deletion consumer runs).
- **The hold-failure proof** (Primary Flow step 4, AC-05, the third port): `FIX-DIAG-004.md` AC-08 (D) (line 159) "Failure Tests" (line 187: hold query failure, R2 delete failure) and the rule at line 51 ("Hold query failing: no deletion, retried"). The stable retryable code AC-05 asks for moves with it: `FIX-DIAG-008` must prove that code.

With them moved, AC-03, AC-05 and AC-08 of this row read met when every other item is proved, and nothing is left open here. What this row proves instead: no command of the domain references the hold port (a static scan) and its adapter rejects when its facade fails. The detail is in `docs/implementation/FIX-DIAG-005-plan.md` sections 7.2 and 10.3.
