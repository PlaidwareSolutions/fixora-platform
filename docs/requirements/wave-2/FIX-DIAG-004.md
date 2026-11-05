# FIX-DIAG-004 - Diagnosis & AI: canonical events and consumers

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 04 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI; Home Intelligence (events consumed); Customer & Identity (deletion event consumed, consent withdrawal); Trust & Risk (hold query; consumer of `SAFETY_ESCALATED` is FIX-RISK-006)  
**Client applications:** none  
**Dependencies:** FIX-DIAG-002, FIX-ID-004, FIX-HOME-004, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004, FIX-RISK-002 (Part A, this row). Parts B to D are catalog rows of their own with their own dependencies: FIX-DIAG-006 (media jobs: also FIX-DIAG-004, FIX-DATA-004, FIX-DEP-005, FIX-PLAT-008), FIX-DIAG-007 (AI provider: also FIX-DIAG-006, FIX-PLAT-008; Accepted AI provider ADR for the real adapter), FIX-DIAG-008 (retention and deletion: also FIX-DIAG-006, FIX-DATA-007, FIX-DATA-004)
**Required reading:** Canonical Event Catalog sections 3 to 10, 14 and 24 to 26; Initial Deployment Specification sections 22, 42, 65 and 66; `apps/ai-worker/README.md` ("What is deliberately not here"); `platform/retention/README.md`; `platform/queues`; `contracts/events/README.md`; FD-14 statements 5, 7 and 8; FIX-HOME-004 and FIX-ID-004 records; ADR-0011 (T3, E1, "Account deletion", "Retention expiry"); Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** FIX-DIAG-004 (Part A, events and the property consumers) CAN START before the Wave 1 exit gate, after FIX-DIAG-002 merges: FIX-ID-004 and FIX-HOME-004 are DONE, so the consumer runner and the Home event contracts exist. FIX-DIAG-006 (Part B, media jobs) CAN START on a fake provider once Part A has registered `MEDIA_UPLOADED` and `MEDIA_PROCESSING_COMPLETED`. FIX-DIAG-007 (Part C, AI provider adapter) CANNOT START until the AI vendor is chosen (OD-W2-01) and its ADR accepted. FIX-DIAG-008 (Part D, retention and deletion) CANNOT START until OD-W2-11 (hold protocol) is decided. The owner has not approved any early start.

## Business Objective

Publish Diagnosis's material state changes as registered canonical events through the outbox, consume the events it needs, and run the media and AI pipeline as idempotent jobs in the AI worker, with raw-media retention and deletion. This is the largest Wave 2 requirement: the catalog row says "events and consumers", but specification section 16 puts all eight jobs here too and no other row owns them. It is therefore delivered as four catalog rows, each its own pull request: Part A is this row, FIX-DIAG-004 (events and the property consumers); Part B is FIX-DIAG-006 (media processing jobs); Part C is FIX-DIAG-007 (AI provider adapters and orchestrator); Part D is FIX-DIAG-008 (raw-media retention and deletion). The split was approved by the owner on 2026-11-04 (catalog correction C-1). This file stays the one detailed requirement for all four until a part's plan starts; the part's own requirement file (`FIX-DIAG-006.md`, `FIX-DIAG-007.md`, `FIX-DIAG-008.md`) is then cut from it, with the acceptance criteria and tests of that part, before any code. This row is DONE when Part A is DONE, not the whole of this file.

## User / Actor

No end-user actor. System actors: the AI worker and the consumers, each registered in the system-actor registry (ADR-0012).

## Preconditions

- FIX-DIAG-002 is DONE (append call sites are marked there).
- FIX-ID-004 is DONE: the consumer runner, `USER_DELETION_DUE`, `CONSENT_WITHDRAWN` and `PROPERTY_CREATED` contracts exist.
- FIX-DEP-005 (private bucket) is DONE.
- FIX-DIAG-007 (Part C) needs OD-W2-01 and an Accepted AI provider ADR; FIX-DIAG-008 (Part D) needs OD-W2-11.

## Trigger

FIX-DIAG-004 reaches sequence position 4 and its dependencies are DONE; each later part reaches its own position (5, 13, 14) when its own row's dependencies are DONE.

## Primary Flow

1. PART A (FIX-DIAG-004). Register the 14 events of specification section 9 (`contracts/events/diagnosis-ai/*.v1.schema.json`, `registry.json` entries to `registered`, payload types in `@fixora/event-types`), payload minimums of Event Catalog section 14 (case id, analysis id, model, prompt and rule version references, result status, safety classification references; no raw media). Append each in the same transaction as the state change, with `pii_classification` and `retention_class` set (FIX-HOME-004 D9 fields). Consume `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` only if the plan shows a use (property context is read synchronously by the route; a projection is non-authoritative, ADR-0011 R2). The other consumed events of specification section 10 (`PROPERTY_FACT_CONFIRMED`, `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED`) have no registered contract (`PROPERTY_FACT_CONFIRMED` is `pending`) and no producer before Waves 5 to 7: out of scope here, proposed amendment A-3.
2. PART B (FIX-DIAG-006). In `apps/ai-worker`: the consumer of `MEDIA_UPLOADED` and the jobs `ValidateMedia`, `ExtractFrames`, `ExtractAudio`, `TranscribeMedia` (the last on the provider port), each with idempotency, timeout, retry, backoff, terminal failure handling and a job failure record (specification section 16; platform queue topology). Validation before expensive work: type, size, duration, corruption, ownership (Initial Deployment Specification section 66). Media processing adds FFmpeg to the worker image: a build change recorded for the owner (an infrastructure change, no new service). Publish `MEDIA_PROCESSING_COMPLETED`.
3. PART C (FIX-DIAG-007). Behind the provider adapter conventions of FIX-PLAT-008: the ports `TranscriptionProvider`, `VisionProvider`, `MultimodalReasoningProvider` (Initial Deployment Specification section 42) and the orchestrator capabilities `AnalyzeDiagnosticEvidence`, `ClassifySafetySignal`, `GenerateCustomerExplanation`. Jobs `RunMultimodalAnalysis`, `ValidateStructuredAIOutput`, `AIProviderRetry`: validate the structured result against a versioned schema; invalid, timed-out or unsupported output never becomes a result (Constitution section 11 rule 9); route to more evidence or human review; record version references; track cost and latency per call (section 65). CI runs only on a fake provider; a real adapter is added when the vendor ADR is accepted. `ModelEvaluationProjection` builds a non-authoritative projection of AI against human outcome.
4. PART D (FIX-DIAG-008). Add the raw diagnosis media retention class (deletes one year after the case closes, FD-14 statement 5) to `@fixora/platform-retention` as a reviewed registry change; the operation lives in Diagnosis, asks the hold query first and treats a failed query as held (ADR-0011 S6), deletes the R2 object and marks the `media_assets` row, writes the audit contract of FIX-DATA-007 D16. Add the consumers of `USER_DELETION_DUE` (personal media and personal data, keeping anonymised property facts, FD-14 statement 2; diagnosis photos are personal media and go with it, see "Diagnosis photos" in Business Rules) and of `CONSENT_WITHDRAWN` for media capture, audio and AI training (what withdrawal means for existing media is OD-DIAG-004-01). Nothing is deleted in any real environment until OD-0011-2 is decided.
5. Every consumer runs under `consumeOnce` with the name `<domain>.<handler>`; a duplicate delivery is processed once.

## Alternative Flows

- A job whose provider is unavailable retries with backoff and, at the terminal failure, moves the case to review and opens a job failure record visible to the Operations roster.
- A case whose media fails validation returns `MORE_EVIDENCE_REQUIRED` with a reason code the client can show.

## Failure Flows

- Provider timeout: not a diagnosis; case to review or more evidence.
- Malformed structured output: refused, version and raw output reference kept for evaluation, case unchanged.
- Hold query failing: no deletion, retried.
- R2 delete failing: row stays `deletion_pending`, retried; never marked deleted without confirmation.

## Owned / Referenced Entities

All Diagnosis entities by repositories; events and job failure records; R2 objects.

## State Transitions

Drives FIX-DIAG-003 operations from jobs: `MEDIA_PROCESSING -> ANALYZING -> REVIEW_REQUIRED | PRELIMINARY_RESULT_READY`.

## Business Rules / Invariants

- Events are written in the same transaction as the change (Constitution section 6).
- Consumers are idempotent (FIX-EVT-004).
- Jobs run in `runWithContext` with correlation and causation ids.
- A job that changes state does so through the owning application operation in one transaction.
- Raw media is never read into logs or events.

## Diagnosis photos (founder decision, 2026-11-04, round 2)

Diagnosis photos are treated like key frames: they are kept with the home record and are not subject to the one-year raw-media deletion of FD-14 statement 5; they are deleted, with the other personal media, when the homeowner's account is deleted (FD-14 statement 2), unless they are anonymised property facts. The retention class and the deletion consumer of Part D (FIX-DIAG-008) therefore separate three kinds of object: raw video (and its audio) deleted one year after close; key frames, **photos**, transcript and confirmed findings kept with the home record; everything personal deleted on account deletion. A legal or claim hold overrides all of it. Counsel may still review this reading (brief question 8; OD-DIAG-001-02). The media job of Part B stores a photo under `diagnostics/{case}/processed/` or the plan's own `photos/` prefix, and the record marks it as kept with the home record, not as raw.

**The extracted audio track stays open.** FD-14 statement 5 says "raw diagnosis video and audio are deleted one year after the job closes" and lists what is kept (key frames, the transcript and confirmed findings); the audio track extracted from a video is not in the kept list, so the default reading is that it is deleted at one year with the raw media and with personal media on account deletion. FD-14 does not name the extracted track, so the founder has not settled it; the default is stated, the question stays open in OD-DIAG-001-02 and counsel may confirm it.

## Policy Decisions

Safety classification during analysis evaluates the same submit-time safety policy as FIX-DIAG-002 with the analysis context; no policy value is chosen here.

## Authorization

System actors only; no end-user route is added. The jobs' system actors are registered.

## API Contracts

None.

## Events Published

The 14 events of specification section 9.

## Events Consumed

`PROPERTY_CREATED`, `EQUIPMENT_IDENTIFIED` (if used), `MEDIA_UPLOADED` (own), `USER_DELETION_DUE`, `CONSENT_WITHDRAWN`. Deferred: `PROPERTY_FACT_CONFIRMED`, `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED`.

## Background Jobs

ValidateMedia, ExtractFrames, ExtractAudio, TranscribeMedia, RunMultimodalAnalysis, ValidateStructuredAIOutput, AIProviderRetry, ModelEvaluationProjection (specification section 16), plus the retention operation. Queue name `ai-media` (Initial Deployment Specification section 22).

## Data Changes

Possibly processing-status columns and frame and transcript rows already created by FIX-DIAG-001; registry and contract files; retention registry entry.

## R2 Objects

Writes frames, audio and processed outputs under `diagnostics/{case}/frames|audio|processed/`; deletes `original` and `audio` objects at expiry; photos, key frames and processed outputs are kept with the home record and are deleted only on account deletion. All private.

## Redis Usage

BullMQ queue `ai-media` through `@fixora/platform-queues` (operational state, not truth).

## Idempotency

Each job has a stable operation id (case, asset, step, attempt-independent) so a retry produces the prior result; consumers use `consumeOnce`.

## Concurrency

Case version compare-and-set on every transition a job causes; at most one analysis in flight per case.

## Audit Requirements

Audit: deletions (FIX-DATA-007 contract), deletion consumer runs, reviewer-relevant safety escalations. System actor named by id.

FIX-DIAG-008 also takes over two proofs from FIX-DIAG-005 (its Scope correction, 2026-11-05): the audit row of a media deletion, and a hold query failure that fails closed with a stable retryable code.

## Observability

Queue depth and oldest-job age for `ai-media`, job duration, AI latency and cost per use case, provider error rates, outbox lag (specification section 19; Initial Deployment Specification section 65). Alerts on terminal failures.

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

- [x] AC-01 (A) Each of the 14 events has a registered contract and is appended in the same transaction as its change; a rolled-back change leaves no row.
- [x] AC-02 (A) A duplicate delivery of each consumed event is processed once.
- AC-03 (B) A set of invalid media (wrong type, oversize, corrupt, other owner) is rejected before any provider call.
- AC-04 (B) Each job is idempotent: a repeated run produces one result.
- AC-05 (C) Provider timeout, malformed output and unsupported content never produce `PRELIMINARY_RESULT_READY`.
- AC-06 (C) Every analysis row records provider, model, prompt, rule and context versions; cost and latency are recorded.
- AC-07 (C) CI passes with the fake provider only; no vendor name appears outside the adapter.
- AC-08 (D) The raw-media class deletes one year after close in integration tests, not while a hold is active or the hold query fails.
- AC-09 (D) Account deletion removes personal media and personal data and keeps anonymised property facts; nothing is deleted while OD-0011-2 is open in a real environment.
- [x] AC-10 `pnpm events:validate` passes with the new registered events.
- AC-11 The AI worker starts, processes a test job and stops cleanly in the integration smoke test.

**Recorded notes (2026-11-05, Part A; this row is DONE when Part A is DONE, and AC-03 to AC-09 and AC-11 belong to Parts B to D):**

- AC-01: thirteen of the fourteen events are appended by their commands. `MEDIA_PROCESSING_COMPLETED` is registered and proven through the real outbox, but nothing writes the per-asset result until FIX-DIAG-006, so it has no call site yet.
- AC-02: Part A adds no consumer. The primary flow allows `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` only if the plan shows a use, and that context is read synchronously (plan D-3). The duplicate-delivery proof belongs to the consumers of Parts B and D.

## Unit Tests

Event payload builders; job step logic; output validators; retention operation.

## Integration Tests

Outbox atomicity; consumer duplicate delivery; job retry and terminal failure; retention with hold query; deletion consumer. Real PostgreSQL and Redis.

## Contract Tests

Event schema and example validation.

## E2E Tests

None (FIX-VS-002).

## Failure Tests

Provider timeout, malformed output, hold query failure, R2 delete failure, worker crash mid-job.

## Out of Scope

- Real vendor selection (OD-W2-01).
- Estimate engine.
- Operations cases (Wave 8).
- Technician-side consumers (Waves 5 to 7).
- Training use of media (consent exists; no training pipeline in Wave 2).
- Home sale media pass-on (FD-14 statement 6).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-01 | AI vendor and model | Founder (vendor choice) | Part C (FIX-DIAG-007) real adapter |
| OD-W2-11 | Hold check-then-act protocol (OD-RISK-002-04) | Founder on an ADR amendment | Part D (FIX-DIAG-008) |
| OD-0011-2 | Deletion timing | Founder with counsel | Any real deletion |
| OD-DIAG-001-02 | Diagnosis photos: decided 2026-11-04, kept with the home record like key frames and deleted with personal media on account deletion; the extracted audio track stays open (FD-14 statement 5 names raw audio, not the extracted track; default deleted at one year) | Photos: founder, decided; audio track: founder with counsel | The retention class and deletion consumer of Part D (FIX-DIAG-008) |
| OD-DIAG-004-01 | What withdrawing media capture, audio or AI training consent does to media already stored | Founder with counsel (brief question 8) | The consent withdrawal consumer; default keeps data and blocks new use |
| OD-W2-12 | AI monthly spend ceiling | Founder | Enabling a paid provider |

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
