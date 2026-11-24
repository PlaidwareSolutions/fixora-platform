# FIX-DIAG-009 - Diagnosis & AI: case processing on Staging without an AI provider

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch (closes the Wave 4 exit gate; proposed in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Sequence:** PROPOSED (lane A of the exit-readiness plan, section 3)  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI (owner of the `diagnosis` schema); platform queues and storage  
**Client applications:** none (`apps/ai-worker`)  
**Dependencies:** FIX-DIAG-006, FIX-DIAG-007 (Parts 1 and 2), FIX-VS-002 (media limits and store wiring), FIX-EVT-003, FIX-DATA-004, FIX-DEP-007  
**Required reading:** Diagnosis & AI Domain Specification (`docs/04-domains/03-diagnosis-ai.md`) sections 5, 9, 10, 16, 17 and amendments A-13, A-20, A-27, A-51; Initial Deployment Specification sections 16 and 22; `docs/implementation/FIX-DIAG-006-plan.md` (D-9, D-14, review m3); `docs/implementation/FIX-DIAG-007-plan.md` (D-13, P2-1, P2-4); `docs/implementation/FIX-VS-002-plan.md` sections 7 to 10; `docs/runbooks/diagnosis-slice.md`; `docs/runbooks/diagnosis-review.md`; `docs/execution/wave-4/exit-readiness-plan.md` gap G-1

> DRAFT from the Wave 4 exit-readiness plan (owner decision of 2026-11-24, Option A). Not in the catalog yet: it moves to `docs/requirements/wave-4/` with its catalog row when the owner answers D-1. Its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented: the AI provider stays off, and the owner gives the Staging switch-on cue (decision D-3).

## Business Objective

A homeowner's new diagnosis case on Staging reaches a person: the uploaded video is checked and processed, and the case moves to human review on its own, so a reviewer can publish a result the homeowner can book from. No AI provider is used.

## User / Actor

The registered AI worker actor (`diagnosis.ai-worker`); the homeowner (indirectly); the reviewer.

## Preconditions

- Owner cue (D-3): R2 credentials sealed on `fixora-ai-worker` in Development and Staging; yes to the switch on Staging.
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

D-3 of the exit-readiness plan (owner cue). OD-W2-09 stays as it is.

## Definition of Done

As the Wave 2 Diagnosis requirement files: plan approved, independent review at tier HIGH, CI on the exact head, manifests and runbooks updated, the Staging switch-on recorded with the owner's cue, completion record. DONE only by the reconciliation after merge to `main`.
