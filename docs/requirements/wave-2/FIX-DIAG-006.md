# FIX-DIAG-006 - Diagnosis & AI: media processing jobs (Part B)

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 05 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI; Customer & Identity (system-actor registry only)  
**Client applications:** none  
**Dependencies:** FIX-DIAG-002, FIX-DIAG-004, FIX-ID-004, FIX-EVT-004, FIX-DATA-004, FIX-DEP-005, FIX-PLAT-008  
**Required reading:** Canonical Event Catalog sections 3 to 10, 14 and 24 to 26; Initial Deployment Specification sections 22, 42, 65 and 66; Diagnosis specification sections 9, 10, 16 and 17; `apps/ai-worker/README.md` ("What is deliberately not here"); `platform/queues`; `platform/storage`; `contracts/events/README.md`; FD-14 statements 5, 7 and 8; the FIX-DIAG-002 and FIX-DIAG-004 records (`docs/implementation/FIX-DIAG-002-plan.md`, `docs/implementation/FIX-DIAG-004-plan.md`, hand-offs H-2 and H-3); Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CAN START on a fake provider once Part A (FIX-DIAG-004) has registered `MEDIA_UPLOADED` and `MEDIA_PROCESSING_COMPLETED`; it has, and FIX-DIAG-004 is DONE. It touches the AI worker and the Diagnosis domain only. FFmpeg in the worker image is a build change for the owner. The owner has not approved any early start; this lane runs under the engineering lead's delegation.

This file is Part B of `docs/requirements/wave-2/FIX-DIAG-004.md`, cut from it as that file's Business Objective requires, with the acceptance criteria and tests of this part. Nothing is added to the scope of Part B.

## Business Objective

Run the media half of the Diagnosis pipeline as idempotent jobs in the AI worker: validate the uploaded media before any expensive work, extract frames and audio, transcribe on the provider port, and publish `MEDIA_PROCESSING_COMPLETED`. Parts C (AI provider and orchestrator, FIX-DIAG-007) and D (raw-media retention and deletion, FIX-DIAG-008) are separate catalog rows.

## User / Actor

No end-user actor. System actors: the AI worker and the `MEDIA_UPLOADED` consumer, each registered in the system-actor registry (ADR-0012).

## Preconditions

- FIX-DIAG-002 and FIX-DIAG-004 (Part A) are DONE (`MEDIA_UPLOADED` and `MEDIA_PROCESSING_COMPLETED` are registered).
- FIX-ID-004 is DONE (the consumer runner), FIX-DEP-005 (private bucket) and FIX-DATA-004 (storage port) are DONE.
- The provider is a port with a fake: no AI vendor is chosen (OD-W2-01). The media limits are the placeholder of OD-W2-02 until the founder sets them.

## Trigger

FIX-DIAG-006 reaches sequence position 5 and its dependencies are DONE; `MEDIA_UPLOADED` is delivered for a verified upload.

## Primary Flow

1. In `apps/ai-worker`: the consumer of `MEDIA_UPLOADED` and the jobs `ValidateMedia`, `ExtractFrames`, `ExtractAudio`, `TranscribeMedia` (the last on the provider port), each with idempotency, timeout, retry, backoff, terminal failure handling and a job failure record (specification section 16; platform queue topology).
2. Validation before expensive work: type, size, duration, corruption, ownership (Initial Deployment Specification section 66). A rejected asset reaches no provider call.
3. Media processing adds FFmpeg to the worker image: a build change recorded for the owner (an infrastructure change, no new service).
4. Publish `MEDIA_PROCESSING_COMPLETED`, appended in the same transaction as the per-asset result (Part A registered the contract and left the call site to this part).
5. Every consumer runs under `consumeOnce` with the name `<domain>.<handler>`; a duplicate delivery is processed once.

## Alternative Flows

- A job whose provider is unavailable retries with backoff and, at the terminal failure, moves the case to review and opens a job failure record visible to the Operations roster.
- A case whose media fails validation returns `MORE_EVIDENCE_REQUIRED` with a reason code the client can show.

## Failure Flows

- Provider timeout: not a diagnosis; case to review or more evidence.
- Worker crash mid-job: a redelivery resumes and produces the one result.

## Owned / Referenced Entities

`MediaAsset` and `Transcript` by repositories; events and job failure records; R2 objects.

## State Transitions

Per asset: `UPLOADED -> PROCESSING -> PROCESSED | REJECTED | FAILED`. Drives FIX-DIAG-003 operations from jobs where the state machine allows (`MEDIA_PROCESSING -> ANALYZING -> REVIEW_REQUIRED | PRELIMINARY_RESULT_READY` belongs to the analysis, Part C).

## Business Rules / Invariants

- Events are written in the same transaction as the change (Constitution section 6).
- Consumers are idempotent (FIX-EVT-004).
- Jobs run in `runWithContext` with correlation and causation ids.
- A job that changes state does so through the owning application operation in one transaction.
- Raw media is never read into logs or events.
- A photo is kept with the home record, not as raw media (see "Diagnosis photos" in `docs/requirements/wave-2/FIX-DIAG-004.md`); the extracted audio track stays open (OD-DIAG-001-02), default reading: deleted at one year with the raw media.

## Policy Decisions

None. The media limits are governed placeholders (OD-W2-02); no value is chosen here.

## Authorization

System actors only; no end-user route is added. The jobs' system actors are registered.

## API Contracts

None.

## Events Published

`MEDIA_PROCESSING_COMPLETED` (registered by Part A).

## Events Consumed

`MEDIA_UPLOADED` (own).

## Background Jobs

ValidateMedia, ExtractFrames, ExtractAudio, TranscribeMedia (specification section 16). Queue name `ai-media` (Initial Deployment Specification section 22).

## Data Changes

Possibly processing-status columns and frame and transcript rows already created by FIX-DIAG-001; derived-asset rows; registry and contract files.

## R2 Objects

Writes frames, audio and processed outputs under `diagnostics/{case}/frames|audio|processed/`. All private.

## Redis Usage

BullMQ queue `ai-media` through `@fixora/platform-queues` (operational state, not truth).

## Idempotency

Each job has a stable operation id (case, asset, step, attempt-independent) so a retry produces the prior result; consumers use `consumeOnce`.

## Concurrency

Case version compare-and-set on every transition a job causes; at most one analysis in flight per case.

## Audit Requirements

System actor named by id.

## Observability

Queue depth and oldest-job age for `ai-media`, job duration, provider error rates, outbox lag (specification section 19; Initial Deployment Specification section 65). Alerts on terminal failures.

## Security / Privacy

Provider calls send the minimum media needed; the contract with the vendor must meet FD-14 statement 7 before real customer media is sent (OD-W2-09). No media, transcript or signed link in logs, events or error messages. The worker has no public ingress.

## Offline Behavior

None.

## Realtime Behavior

Publishes the state the SSE stream of FIX-API-006 reads.

## Ops Fallback

Terminal job failures create a job failure record and move the case to human review; the `OpsCase` link of specification section 20 arrives with the Operations domain in Wave 8 (see FIX-DIAG-005).

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-03 A set of invalid media (wrong type, oversize, corrupt, other owner) is rejected before any provider call.
- [x] AC-04 Each job is idempotent: a repeated run produces one result.

Recorded note (AC-03): "other owner" is read as **cross-case**: an asset that is not in the case the `MEDIA_UPLOADED` event names is refused and nothing changes. The uploader is not compared with the case user, because a household member may upload to the household's case (FIX-DIAG-002 D-5).

Recorded notes (2026-11-05): the pipeline is built on fakes and is not switched on in any environment (plan section 8). Not built: the alternative flows that move the case to review or to more evidence, which go with the founder's OD-W2-04 decisions in FIX-DIAG-005 (proposed A-10); the oldest-job age gauge, which needs a change to shared queue packages; and alerts, whose thresholds nobody has set.

AC-01 and AC-02 of the parent file concern Part A. Part B makes the 14th event (`MEDIA_PROCESSING_COMPLETED`) appended; it carries the duplicate-delivery proof of its own consumer.

## Unit Tests

Job step logic; validators.

## Integration Tests

Outbox atomicity; consumer duplicate delivery; job retry and terminal failure. Real PostgreSQL and Redis.

## Contract Tests

Event schema and example validation (`MEDIA_PROCESSING_COMPLETED`).

## E2E Tests

None (FIX-VS-002).

## Failure Tests

Provider timeout, worker crash mid-job.

## Out of Scope

- Real vendor selection (OD-W2-01) and the AI provider adapter (Part C).
- The analysis jobs (`RunMultimodalAnalysis`, `ValidateStructuredAIOutput`, `AIProviderRetry`, `ModelEvaluationProjection`).
- Raw-media retention and deletion; the consumers of `USER_DELETION_DUE` and `CONSENT_WITHDRAWN` (Part D).
- Estimate engine; operations cases (Wave 8); training use of media.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-02 | Media limits (types, size, number, duration) | Founder | Release; AC-03 is proven with test-configured limits |
| OD-W2-01 | AI vendor and model | Founder (vendor choice) | The real transcription adapter (Part C) |
| OD-DIAG-001-02 | The extracted audio track: kept or deleted at one year (default deleted) | Founder with counsel | Retention class of the extracted track (Part D) |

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
