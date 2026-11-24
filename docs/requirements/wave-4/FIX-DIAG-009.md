# FIX-DIAG-009 - Diagnosis & AI: case processing on Staging without an AI provider

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 14 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI (owner of the `diagnosis` schema); platform queues and storage  
**Client applications:** none (`apps/ai-worker`)  
**Dependencies:** FIX-DIAG-006, FIX-DIAG-007, FIX-VS-002, FIX-EVT-003, FIX-DATA-004, FIX-DEP-007  
**Required reading:** Diagnosis & AI Domain Specification (`docs/04-domains/03-diagnosis-ai.md`) sections 5, 9, 10, 16, 17 and amendments A-13, A-20, A-27, A-51; Initial Deployment Specification sections 16 and 22; `docs/implementation/FIX-DIAG-006-plan.md` (D-9, D-14, review m3); `docs/implementation/FIX-DIAG-007-plan.md` (D-13, P2-1, P2-4); `docs/implementation/FIX-VS-002-plan.md` sections 7 to 10; `docs/runbooks/diagnosis-slice.md`; `docs/runbooks/diagnosis-review.md`; `docs/execution/wave-4/exit-readiness-plan.md` gap G-1

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

A homeowner's new diagnosis case on Staging reaches a person: the uploaded video is checked and processed, and the case moves to human review on its own, so a reviewer can publish a result the homeowner can book from. No AI provider is used.

## User / Actor

The registered AI worker actor (`diagnosis.ai-worker`); the homeowner (indirectly); the reviewer.

## Preconditions

- The owner's cue is given (founder round 20, D-3); at the lead's cue the owner seals the R2 credentials on `fixora-ai-worker` in Development and Staging before the variables are applied.
- No safety policy active on Staging (today's state: every case is held for a person).

## Primary Flow

1. Write `docs/implementation/FIX-DIAG-009-plan.md`, settling m3 first.
2. Build the real `MediaToolkit` adapter (probe, key frames, audio track) behind the existing port, and the real `DerivedObjectWriter` over the platform byte store (create-only).
3. Compose the media jobs in `apps/ai-worker/src/main.ts` from configuration, off unless an explicit processing switch is set; every operating value from variables, none defaulted in code.
4. Add a route-only orchestrator mode for `DIAGNOSIS_AI_PROVIDER=none`: `SUBMITTED -> MEDIA_PROCESSING -> REVIEW_REQUIRED` for any hold, after the media settles; a case whose check allows is never analysed and never stuck (the plan names the fail-safe path and its telemetry).
5. Route `media_uploaded` and `diagnostic_case_submitted` to `ai-media` in `EVENT_QUEUE_ROUTES`.
6. Fix FIX-DIAG-006 review m3: a configuration refusal does not make an asset terminally `FAILED`.
7. Manifests (`deploy/railway/development.json`, `staging.json`): the storage and worker-setting variables on `fixora-ai-worker`, the switch at off; the image carries FFmpeg.
8. Update the two Diagnosis runbooks; deploy; at the owner's cue switch it on for Staging and run one synthetic case to `REVIEW_REQUIRED`.

## Business Rules / Invariants

- No provider call, no AI analysis, no AI-published result in any environment by this requirement; `not-switched-on.test.ts` still pins `DIAGNOSIS_AI_PROVIDER=none`.
- A case held for a person waits for its media before review (FIX-DIAG-007 review M2); a refused case goes to a person at once.
- Every derived object is private R2; no key, link or frame reaches a log, event or error.
- Production composition unchanged.

## Policy Decisions

None new. Media limits are OD-W2-02 (decided, wired).

## Authorization

The worker acts as the registered `diagnosis.ai-worker` actor through the domain's commands only.

## API Contracts

None.

## Events Published

None new (the existing media and case events, now consumed).

## Events Consumed

`MEDIA_UPLOADED`, `DIAGNOSTIC_CASE_SUBMITTED` on `ai-media`.

## Background Jobs

The media jobs and the case-submitted job of FIX-DIAG-006 and FIX-DIAG-007, now composed.

## Data Changes

None in the database. Derived objects in the private bucket.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following FIX-DIAG-006 and FIX-DIAG-007 (step operation ids, per-case lease, the job and step bounds). A case the worker cannot move reaches a person through the held-case listing.

## Acceptance Criteria

- [ ] A synthetic case submitted on Staging reaches `REVIEW_REQUIRED` with its video `PROCESSED`, without any staff call, and the reviewer leg of `diagnosis-review.md` concludes it to a result the homeowner sees.
- [ ] With the switch off, the ai-worker is byte-for-byte today's placeholder.
- [ ] A configuration refusal leaves the asset retryable (m3), proven by test.
- [ ] No provider is composed; asking for analysis with a provider selected and no switch is refused at start-up as today.
- [ ] Integration tests of the real adapters against a local object store and a real FFmpeg where CI provides it (the plan states what CI can run).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The AI provider flip, registered versions, transcription vendor (OD-W2-01, OD-W2-09).
- Safety policy activation (OD-W2-04).
- Production.

## Open Decisions

None blocking. D-3 decided (founder round 20): processing is switched on for Staging without an AI provider, a person writes every result, Production is unchanged; the owner seals the storage keys on `fixora-ai-worker` at the lead's cue (seal, then apply), and the switch takes effect when this requirement merges. OD-W2-09 stays as it is.

## Definition of Done

As the Wave 2 Diagnosis requirement files: plan approved, independent review at tier HIGH, CI on the exact head, manifests and runbooks updated, the Staging switch-on recorded with the owner's cue, completion record. DONE only by the reconciliation after merge to `main`.
