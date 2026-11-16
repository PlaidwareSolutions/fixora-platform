# FIX-VS-002 - Video-first Diagnose end-to-end

**Status:** IN PROGRESS  
**Wave:** 2 - Diagnosis  
**Sequence:** 20 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI; Customer & Identity; Home Intelligence; Trust & Risk; Operations (interim fallback only)  
**Client applications:** Homeowner; reviewer path per OD-W2-05 (alpha script; FIX-OPSW-001 and FIX-OPSW-005 before the beta)  
**Dependencies:** FIX-DIAG-001, FIX-DIAG-002, FIX-DIAG-003, FIX-DIAG-004, FIX-DIAG-005, FIX-DIAG-006, FIX-DIAG-007, FIX-DIAG-008, FIX-RISK-006, FIX-HO-004, FIX-HO-005, FIX-HO-006, FIX-HO-007, FIX-ID-006, FIX-HOME-007, FIX-EVT-003B, FIX-VS-001, FIX-DATA-004  
**Required reading:** Revised roadmap section 10 (Phase D exit gate); FIX-VS-001 record (the model); Initial Deployment Specification section 67; `docs/runbooks/`; all Wave 2 requirement files; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before the Wave 1 exit gate. It is the Wave 2 exit proof and requires the Wave 1 vertical slice (FIX-VS-001) as evidence that the domain pattern works end to end. The owner has not approved any early start.

## Business Objective

Prove, in CI and on Staging, that a homeowner can submit an issue from a mobile browser and receive an auditable preliminary result, or a safe stop, with no unsafe automation. This is the Wave 2 exit gate in the revised roadmap: "An invited real user can submit an issue from a mobile browser and receive an auditable preliminary result with no unsafe automation."

## User / Actor

A test homeowner; a reviewer; later the first invited homeowners.

## Preconditions

- Every Wave 2 requirement is DONE; FIX-VS-001 is DONE.
- For the real-user part: the beta checklist below.

## Trigger

The last Wave 2 requirement before it has merged.

## Primary Flow

1. Part 1, server-side (CI): API case creation, consent, upload, event, worker job on the fake provider, analysis, review and publication, with one correlation id through the API log, audit row, outbox row, job log and consumer.
2. Part 2, browser and Staging: the Playwright run of the whole journey on a mobile viewport against Staging, real storage, the fake provider.
3. Part 3, safety paths: a scripted safety escalation shows the stop screen and creates a risk finding (FIX-RISK-006); a provider failure ends in review; no policy active ends in review; no path produces a result without versions recorded.
4. Part 4, privacy paths: consent withdrawal blocks upload; export includes the case; a deletion request stays pending where OD-0011-2 is open.
5. Part 5, real provider (only after OD-W2-01 and OD-W2-09): a controlled run on non-customer media.
6. Write `docs/runbooks/diagnosis-slice.md` and the beta entry checklist (below) and record the smoke check at the last Wave 2 merge.

### Delivery in two parts (plan decision, as FIX-VS-001 and FIX-VS-003)

- **Part 1, the CI half (built; `apps/api/src/diagnosis-journey.integration.test.ts`, plan `docs/implementation/FIX-VS-002-plan.md`):** Primary Flow step 1 (the server-side journey with one correlation identifier from the first request to the last row, on the fake provider and a stand-in for media processing), step 3 (the three safety paths: escalation with a risk finding through the real worker, provider failure, no active policy; plus a stored deny) and the consent-withdrawal half of step 4. AC-01, AC-04, AC-06 (CI half) and the consent half of AC-05 are met in CI. AC-03 is met in CI for the API, audit rows, outbox rows and the real worker's consumer; the AI job leg is a stand-in, proven by the orchestrator's own suite and by Part 2 on Staging.
- **Part 2, real provider and Staging (not built; open):** step 2 (the Playwright mobile run on Staging with real storage), step 4's export and deletion-pending paths, step 5 (the controlled real-provider run on synthetic media), step 6 (`docs/runbooks/diagnosis-slice.md`, the beta entry checklist and the smoke record), AC-02, AC-07, AC-08, AC-09 and the Staging half of AC-03 and AC-06. Gated on the owner's remaining OD-W2-09 steps (US-residency configuration and key sealing; synthetic media only, founder round 16), OD-W2-01, OD-W2-10, the real orchestrator consuming the queue on Staging, and the H-Result mapping (an AI result to a recommendation code). H-Result gap to close first: `publishPreliminaryResult` on the worker path has figure and do-it-yourself guards but no approved-code check (the release gate covers only the reviewer's conclude path); the approved-code check must extend to any AI publish path before one is ever switched on. **Built in the Part 2 branch (A-51):** the check now binds every AI publish in every environment and an absent or empty list approves nothing; the mapping itself stays open. The Staging browser spec, the controlled-run harness, the runbook and the beta checklist are written (`docs/runbooks/diagnosis-slice.md`); their runs on Staging and against the real provider are the lead's and are recorded when done. Because Part 2 is open, this requirement stays IN PROGRESS after Part 1 merges.

## Alternative Flows

- The invited real-user run is not performed by this requirement; it records which checklist items stand between the slice and that run.

## Failure Flows

- A failing part blocks the exit; nothing is waived by this requirement.

## Owned / Referenced Entities

None owned.

## State Transitions

Walks FIX-DIAG-003 end to end.

## Business Rules / Invariants

- No new business behaviour.
- Evidence is a test, command or recorded run.

## Policy Decisions

Exercises the safety policy path with no active policy, a placeholder policy in Development and a failing port.

## Authorization

Exercises the matrix at the slice level.

## API Contracts

None new.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## R2 Objects

Real private bucket on Staging; proof objects deleted after the run.

## Redis Usage

None.

## Idempotency

Retried calls in the slice.

## Concurrency

None.

## Audit Requirements

Asserts rows exist and name the actor by id only.

## Observability

Asserts the correlation chain and that no media, transcript or link appears in captured logs.

## Security / Privacy

Log-capture assertions.

## Offline Behavior

None.

## Realtime Behavior

Status stream in the browser run.

## Ops Fallback

The interim review path of OD-W2-05 is exercised.

## Feature Flags

None.

## Acceptance Criteria

- AC-01 The CI journey passes with the fake provider.
- AC-02 The Staging browser journey passes on a mobile viewport.
- AC-03 One correlation id links log, audit row, outbox row and job.
- AC-04 The three safety paths behave as listed and none produces an unsafe result.
- AC-05 The privacy paths behave as listed.
- AC-06 No raw media, transcript, object key or signed link appears in captured logs.
- AC-07 The smoke check passes on Development and Staging at the last Wave 2 merge.
- AC-08 The beta entry checklist is written, with each open item tied to its register ID.
- AC-09 Every open decision met by the wave is recorded with its register ID.

## Unit Tests

None.

## Integration Tests

The server-side journey.

## Contract Tests

None.

## E2E Tests

The browser journeys.

## Failure Tests

Provider failure, no policy, consent withdrawn, hold.

## Out of Scope

- Invited real users (the owner's call after the checklist).
- Booking and everything after the result (Wave 4).
- Evaluation against technician outcomes (Waves 5 to 7).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-01 | AI vendor | Founder | Part 5 |
| OD-W2-05 | Reviewer surface | Founder | The review half of Part 3 for real users. Decided 2026-11-03: FIX-OPSW-001 and FIX-OPSW-005 before the beta; the alpha uses the script |
| OD-W2-09 | Vendor terms meet FD-14 statement 7 | Founder with counsel | Beta checklist |
| OD-W2-10 | ADR-0013 and OD-0011-1 revisited before beta | Founder | Beta checklist |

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
