# FIX-DIAG-002 - Diagnosis & AI: command/query application layer

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 03 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI; Customer & Identity (consent query, permissions); Home Intelligence (property context, read by the route); Trust & Risk (`EvaluatePolicy` for the safety check, the hold query)  
**Client applications:** none directly; backs FIX-HO-004 to FIX-HO-007  
**Dependencies:** FIX-DIAG-001, FIX-DIAG-003, FIX-ID-002, FIX-HOME-002, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0011, ADR-0012  
**Required reading:** API & Contract Specification sections 4 to 9, 12, 17 to 21 and 24; Home Intelligence Domain Specification (the property facade); ADR-0010 (PE-3, PE-22), ADR-0011 (S2 to S6, P1 to P3), ADR-0012 (R8 to R11); `platform/storage/README.md`; `platform/policy/README.md`; FIX-ID-002, FIX-HOME-002 and FIX-RISK-002 records (the pattern); FD-14 statements 1, 4 and 5; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** PLAN CAN START now; IMPLEMENTATION SHOULD WAIT for FIX-ID-005 to merge, then may start before the Wave 1 exit gate. Reason: the `diagnostic.*` permission rows and the homeowner role grant are seed data owned by Customer & Identity (ADR-0012 R11), and FIX-ID-005 owns the seed migration and the real `Authorizer` until it merges; two requirements editing that seed at once is the conflict the 2026-11-03 file-ownership map exists to avoid. The owner has not approved any early start.

## Business Objective

Implement the commands and queries of specification sections 7 and 8 with explicit DTOs, authorisation through the route `access` declaration, the safety policy call, consent checks and signed media upload, behind the `/api/v1/diagnostics` routes of the API contract.

## User / Actor

A homeowner or household member acting on their own property; a platform reviewer (`platform_admin` in Wave 2) for the review commands; the AI worker as a registered system actor for `RecordAIAnalysis` and `StartAnalysis`.

## Preconditions

- FIX-DIAG-001 and FIX-DIAG-003 are DONE.
- FIX-ID-002 (`GetEffectiveConsent`, permissions), FIX-HOME-002 (property facade), FIX-RISK-002 (`EvaluatePolicy`, hold query) are DONE.
- FIX-ID-005 is merged before implementation starts (see Early start).

## Trigger

FIX-DIAG-002 reaches sequence position 3 and its dependencies are DONE.

## Primary Flow

1. Write the plan: for each of the 14 commands and 7 queries, the DTOs, permission, resource, idempotency and expected-version rule, the policy it evaluates, and the port or route-composed input it needs (Domain Specification section 24 checklist).
2. Declare the Diagnosis ports under `src/application/ports/` (ADR-0011 S2): consent (`GetEffectiveConsent` of Customer & Identity), safety policy (`EvaluatePolicy`, `kind: command`, S3) and the hold query. The property context is read by the route from Home Intelligence's facade and passed in as input (S4, R1), which avoids a Diagnosis to Home port; the plan confirms the port graph stays acyclic (Diagnosis depends on three domains, none depends on it).
3. `CreateDiagnosticCase`: access is `diagnostic.create` on `property:<id>`; the case records the property-context version it was opened against.
4. `RecordIntakeAnswer`, `SubmitDiagnosticCase`: deterministic safety check at submit (business plan section 8.3, "immediate deterministic safety checks before AI recommendations") by calling `EvaluatePolicy` with the case context; with no active policy the result is `review` (fail closed, ADR-0010), never `allow` by default.
5. `RequestMediaUpload`: requires the media capture consent (and the audio narration consent for audio) through the consent port; fails closed if the port fails (ADR-0011 S6). Inserts the `media_assets` row (`verified_at` null), signs a short-lived upload link with the purpose's exact type and size, publishes nothing yet. Limits come from governed settings (OD-W2-02).
6. `ConfirmMediaUpload`: runs `verifyUpload`; only `verified` moves the asset on; `missing` or `mismatch` keeps it unverified and returns a stable code. An issued link is not an upload (Constitution section 23).
7. `StartAnalysis`, `RecordAIAnalysis`, `RequestMoreEvidence`, `EscalateSafety`, `RequestHumanReview`, `CompleteHumanReview`, `PublishPreliminaryResult`, `CreateEstimateVersion`, `CloseDiagnosticCase` call the FIX-DIAG-003 operations. `RecordAIAnalysis` accepts only a validated structured result with its version references; anything else is refused and routed to review.
8. Queries return purpose-built DTOs: `GetDiagnosticCase`, `GetAnalysisStatus`, `GetPreliminaryResult` (labels the result as preliminary and not technician-confirmed), `GetDiagnosticEvidence` (signed read links on demand, short-lived; reviewer reads are audited), `GetAITrace`, `ListHumanReviewQueue`, and `GetTechnicianDiagnosticBrief` as the DTO contract only (no consumer in Wave 2).
9. Model, prompt and rule versions are registered by a reviewed seed (no command in the specification creates them; proposed amendment A-2).
10. Add the routes of API & Contract Specification section 18 (`POST /diagnostics`, `GET /diagnostics/{id}`, `POST .../submit`, `POST .../media/upload-requests`, `POST .../media/{asset_id}/confirm`, `GET .../result`) and the review routes under `/manage`, to `contracts/api/openapi.yaml`; long-running calls return 202 with a status URL (section 20).

## Alternative Flows

- A household member who is not an owner may create cases for a property they can edit (ADR-0012 R20); the plan states the permission rows.
- A case for an out-of-area property is allowed (OD-HOME-006-01 spirit) but the plan asks Home whether the market is open; whether an out-of-area case may be served is OD-W2-03.

## Failure Flows

- Consent missing or consent port failing: `RequestMediaUpload` refused, nothing written.
- Policy call failing: submit refused with a retryable code, nothing written (S6).
- Storage provider failing: `PROVIDER_*` code; never `verified`.
- Stale version, duplicate request, illegal state: stable codes of the taxonomy.

## Owned / Referenced Entities

All Diagnosis entities, by repositories; references to user, household, property, equipment.

## State Transitions

Those of FIX-DIAG-003, driven by commands.

## Business Rules / Invariants

- Distinct AI, human and technician records (invariant 1).
- Every AI result records versions and the property-context version (invariant 2).
- Safety policy may block routing regardless of model confidence (invariant 3).
- Malformed output cannot mutate state (invariant 4).
- Preliminary scope and estimate are versioned and non-final (invariant 5).
- Raw media private, signed access short-lived (invariant 6).
- A mutating handler never calls an AI provider inside a transaction (jobs do, FIX-DIAG-004).

## Policy Decisions

One policy is evaluated: the submit-time safety check (ADR-0010 PE-3). Its definition, scope path, parameters and hazard list are data in Trust & Risk; none exists yet. With no active policy the decision is `review`. Declared here with its context schema, as ADR-0010 requires of the first caller (section "Consequences").

## Authorization

New permission keys `diagnostic.create`, `diagnostic.read`, `diagnostic.submit`, `diagnostic.media.upload`, `diagnostic.review.read`, `diagnostic.review.complete` and the reviewer evidence read, declared by this requirement and seeded through the Customer & Identity seed (R11). Homeowner role: create, read, submit, upload on properties of their household. Platform reviewer: review permissions. The AI worker is a system actor of kind `job` registered in the system-actor registry. The exact key names are plan decisions.

## API Contracts

See Primary Flow. Every route declares `access: { permission, resource }` (ADR-0011 S5). A case on a property the caller cannot see answers 404.

## Events Published

None (FIX-DIAG-004 registers and appends; this requirement leaves the append call sites as marked hand-offs, as FIX-HOME-002 did for FIX-HOME-004).

## Events Consumed

None.

## Background Jobs

None; commands enqueue nothing directly (FIX-DIAG-004 reacts to events).

## Data Changes

Possibly the seed rows above and the model, prompt and rule version seeds; no new tables unless the plan finds a gap.

## R2 Objects

Writes `media_assets` metadata and signs links for `diagnostics/{case}/original` and `audio`. No object is read except through short-lived signed reads after authorisation.

## Redis Usage

None.

## Idempotency

Every mutation accepts the `Idempotency-Key` (FIX-API-003); the safety policy call uses a fresh operation id per handler run (S3).

## Concurrency

`expected_version` on case mutations (FIX-API-004); unique (case, asset) for confirmation.

## Audit Requirements

Audit: case creation, submission, safety escalation, human review completion, reviewer evidence reads, result publication. Payload names identifiers and state change, not content.

## Observability

Handler spans with the specification section 19 context; counters for consent refusals, policy outcomes, verify results.

## Security / Privacy

Authorization server-side only. Media links short-lived and scoped to one object and one method. No raw media, transcript or signed link in logs (FD-14 statement 4; Constitution section 20). The case DTO never returns the object key.

## Offline Behavior

Server-side only; the client keeps drafts (FIX-HO-004).

## Realtime Behavior

Status via polling or the SSE foundation of FIX-API-006 (the route exists from FIX-HO-006).

## Ops Fallback

A command failing for provider reasons returns a code the client can show with a support path; review-required cases appear in `ListHumanReviewQueue`. Operations case linkage is Wave 8 (see FIX-DIAG-005).

## Feature Flags

None: no flag store exists (Wave 1 decision of 2026-11-02).

## Acceptance Criteria

- [x] AC-01 Each of the 14 commands and 7 queries exists with DTOs and is covered by a test.
- [x] AC-02 Anonymous 401, no permission 403 with nothing written, someone else's case 404.
- [x] AC-03 `RequestMediaUpload` is refused without the media capture consent, and without the audio consent for audio; a consent port failure refuses.
- [x] AC-04 `ConfirmMediaUpload` marks an asset verified only when the object matches size and type.
- [x] AC-05 Submit with no active safety policy yields review, not allow.
- [x] AC-06 `RecordAIAnalysis` refuses malformed output and a result lacking version references.
- [x] AC-07 An exact retry returns the prior result; a retried request re-evaluates policy (S3).
- [x] AC-08 `GetPreliminaryResult` is labelled preliminary and carries no final price.
- [x] AC-09 `contracts/api/openapi.yaml` is current and the contract suite passes.
- [x] AC-10 Reviewer evidence reads write an audit row.
- [x] AC-11 The port graph is acyclic and the architecture suite passes.

## Unit Tests

Handlers with fake ports; DTO validation; permission table.

## Integration Tests

Real PostgreSQL: each command end to end with the in-memory object store; rollback; idempotent retry; concurrency on exclusive transitions.

## Contract Tests

OpenAPI diff and generated-client staleness.

## E2E Tests

None (FIX-VS-002).

## Failure Tests

Consent port down; policy port down; storage mismatch; stale version.

## Out of Scope

- Publishing events (FIX-DIAG-004).
- Media processing and AI calls (FIX-DIAG-004).
- The authorization matrix and failure tests (FIX-DIAG-005).
- Estimate pricing and any figure (OD-W2-06, decided 2026-11-03: the versioned estimate record is built by FIX-DIAG-001 to 003; no price or range is computed or shown in Wave 2).
- Any client screen.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-02 | Media limits (type, size, duration, count) | Founder | Real limits; a governed placeholder is used |
| OD-W2-03 | Supported trades and job types | Founder (FD-02) | What `UNSUPPORTED` covers |
| OD-W2-04 | Safety rules and thresholds | Founder (FD-03, FD-04) | Any real policy version |
| OD-DIAG-002-01 | Names of the permission keys and the reviewer role mapping | Engineering within ADR-0012 vocabulary | Nothing |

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
