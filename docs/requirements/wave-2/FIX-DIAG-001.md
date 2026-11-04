# FIX-DIAG-001 - Diagnosis & AI: schema, aggregate and repository foundation

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 01 of 20  
**Priority:** P0  
**Owner:** diagnosis-ai  
**Participating domains:** Diagnosis & AI (owner of the `diagnosis` schema); Customer & Identity and Home Intelligence by reference only (identifiers, no foreign keys across schemas)  
**Client applications:** none  
**Dependencies:** FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-ID-001, ADR-0011, ADR-0012  
**Required reading:** Data Architecture sections 5 to 8, 16, 17 and 25; Canonical Event Catalog section 14; `platform/storage/README.md`; `docs/implementation/FIX-DATA-004-plan.md` (follow-ups: the first owning domain creates `diagnosis.media_assets`); FIX-ID-001 and FIX-HOME-001 records (the pattern to repeat); ADR-0011 and ADR-0012; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (approved 2026-11-03, lane A):** Starts alongside Wave 1 as lane A (approved 2026-11-03; needs a free implementation slot). Every input is DONE on `main`: the migration layout and system-actor registry (FIX-ID-001), the storage metadata contract (FIX-DATA-004), the repository transaction helper (FIX-DATA-003). It touches only `domains/diagnosis-ai`, a package no Wave 1 lane edits. Wave 1 merges come first; this lane pauses first if usage limits bite.

## Business Objective

Give Diagnosis & AI its own schema, aggregates and repositories, so that later requirements can add commands, state rules and events without redefining ownership. This repeats the pattern FIX-ID-001, FIX-RISK-001 and FIX-HOME-001 set, and it creates the `diagnosis.media_assets` table that FIX-DATA-004 left to the first owning domain.

## User / Actor

No end-user actor. Callers are the application layer of FIX-DIAG-002 and the AI worker through that layer.

## Preconditions

- Wave 1 domain foundations are DONE: FIX-ID-001 (migration layout, repository test pattern, system-actor registry) and the pattern in FIX-HOME-001 and FIX-RISK-001.
- FIX-DATA-004 (`ObjectMetadata`, `verifyUpload`) and FIX-SEC-003 (audit) are DONE.
- The `diagnosis` schema exists from FIX-DATA-001 (the fourteen-schema baseline).

## Trigger

FIX-DIAG-001 reaches sequence position 1 of Wave 2 and the entry gates are met.

## Primary Flow

1. Read the required sources; write `docs/implementation/FIX-DIAG-001-plan.md` with the decision list.
2. Define the aggregates around transactions, not tables (specification section 4): `DiagnosticCase` (with `IntakeAnswer`), `MediaAsset` with its `Transcript`, `AIAnalysis` (with `AIHypothesis` and `SafetyFinding`), `HumanReview`, `Recommendation`, `PreliminaryScope`, `Estimate` with `EstimateVersion`, and the version records `ModelVersion`, `PromptVersion` and `RuleVersion` (immutable once referenced; Data Architecture section 7).
3. Write migrations in the layout FIX-ID-001 fixed: every owned entity of specification section 3, state as constrained text, a `version` column on the case, version records without update paths, `media_assets` carrying the Data Architecture section 17 columns, provenance fields on AI-derived records (Data Architecture section 8: `source_type` `AI_INFERRED`, `HUMAN_REVIEWED`).
4. Record on every `AIAnalysis` row the provider, model version, prompt version, rule version, input references and property-context version (invariant 2), and keep it separate from `HumanReview` and from any technician finding (invariant 1: technician and final-outcome records belong to Service Execution and are never columns here).
5. Write repository interfaces and the PostgreSQL implementations inside the domain; export nothing but identifiers and DTO types through `contracts/public.ts`.
6. Update `domains/diagnosis-ai/manifest.yaml` only where the specification already says it; no new entity.
7. Add repository integration tests on a real PostgreSQL, the architecture checks and the README.

## Alternative Flows

- A column whose meaning the specification does not define is omitted and recorded as a plan decision; none is invented.

## Failure Flows

- A migration that fails the migration validator (`pnpm db:validate`) blocks the merge.
- A repository write outside a transaction is refused by the transaction helper (FIX-DATA-003).

## Owned / Referenced Entities

All fifteen entities of specification section 3, owned. References only: `user_id`, `household_id`, `property_id`, `equipment_id` as opaque identifiers.

## State Transitions

The `DiagnosticCase` status column and its allowed values are created here (`DRAFT`, `SUBMITTED`, `MEDIA_PROCESSING`, `ANALYZING`, `REVIEW_REQUIRED`, `REVIEWING`, `PRELIMINARY_RESULT_READY`, `CUSTOMER_DECISION`, `CLOSED`, `CANCELLED`); transitions are FIX-DIAG-003's. The business plan also lists `SERVICE_REQUESTED`, `DIY_RESOLVED` and `ESCALATED` (section 9.1); the specification omits them. Plan decision D-1: add no value that Wave 2 cannot reach; the `SERVICE_REQUESTED` value belongs to Wave 4. Proposed amendment A-1.

## Business Rules / Invariants

- The five invariants of specification section 6 that concern data shape: distinct AI, human and technician records; recorded versions; non-final estimate versions; private media.
- Version records and estimate versions are append-only.
- No cross-schema foreign key and no write to another schema (Constitution section 3).
- Raw media bytes are never stored in PostgreSQL.

## Policy Decisions

None in this requirement.

## Authorization

None: repositories take an already-authorised context. Authorization is FIX-DIAG-002 and FIX-DIAG-005.

## API Contracts

None.

## Events Published

None (FIX-DIAG-004).

## Events Consumed

None (FIX-DIAG-004).

## Background Jobs

None.

## Data Changes

New tables in `diagnosis` for every entity of section 3, indexes on case status and time and on property and user references, a retention-class column on `media_assets` (see below). Expand-then-contract rules of FIX-DATA-002 apply.

## R2 Objects

Table `media_assets` records objects under `diagnostics/{diagnostic_case_id}/original|frames|audio|processed/` (Data Architecture section 16). No object is written here. `retention_policy` and `deletion_status` use a vocabulary this requirement defines and FIX-DIAG-008 binds to the FD-14 statement 5 class. The vocabulary distinguishes raw media (video and its audio, deleted one year after close) from objects kept with the home record (key frames and diagnosis photos, OD-DIAG-001-02).

## Redis Usage

None.

## Idempotency

Repositories expose a unique key per (case, operation id) so FIX-DIAG-002 commands can be retried; the HTTP idempotency store is FIX-API-003's.

## Concurrency

Version column on `DiagnosticCase` and on `HumanReview`; compare-and-set repository methods.

## Audit Requirements

Repositories write no audit row; commands do (FIX-DIAG-002).

## Observability

Repository operations carry `domain=diagnosis-ai`, `aggregate_type`, `aggregate_id` (specification section 19) and never log media or transcript text.

## Security / Privacy

Classify columns: transcripts and media metadata CONFIDENTIAL, safety findings and reviewer notes CONFIDENTIAL, media objects RESTRICTED (Data Architecture section 9). Transcript text is personal data and is deleted with the account (FD-14 statement 2, statement 5 keeps the transcript with the home record: plan decision D-2 records how the two statements are reconciled for the founder).

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

None.

## Feature Flags

None.

## Acceptance Criteria

- [x] Migrations create every owned entity; `pnpm db:validate` passes statically and against PostgreSQL 16 and 18.
- [x] No foreign key crosses a schema; the architecture suite refuses a cross-domain table write or repository import.
- [x] An `AIAnalysis` row cannot be stored without provider, model, prompt and rule versions, input references and property-context version.
- [x] Version records and estimate versions have no update path (test).
- [x] A human review and an AI analysis of the same case are separate rows; no column mixes them.
- [x] `media_assets` carries the section 17 columns and a unique object key.
- [x] Repository integration tests cover create, load, compare-and-set conflict and rollback.
- [x] Public contract exports no repository or persistence type.

## Unit Tests

Aggregate construction and DTO mapping; vocabulary validation.

## Integration Tests

Repository tests on PostgreSQL 16 and 18 following FIX-ID-001's pattern; rollback and conflict tests; migration validation.

## Contract Tests

Public contract surface snapshot.

## E2E Tests

None.

## Failure Tests

Rolled-back write leaves nothing; conflicting version is refused with the stable conflict code.

## Out of Scope

- Commands, queries and routes (FIX-DIAG-002).
- State transition rules (FIX-DIAG-003).
- Events and consumers (FIX-DIAG-004).
- Any provider adapter or job.
- Any technician finding or final outcome record (Service Execution).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-DIAG-001-01 | Whether a transcript can ever be an anonymised property fact (FD-14 F-1 counsel item 6). FD-14 "Consequences by data class" already settles statement 2 against 5: account deletion deletes the transcript | Founder with counsel | Nothing; it does not block the deletion of transcripts by FIX-DIAG-008 |
| OD-DIAG-001-02 | Diagnosis photos and the extracted audio track. Decided 2026-11-04 (founder, round 2): photos are treated like key frames, kept with the home record and deleted with personal media on account deletion. The extracted audio track stays open: FD-14 statement 5 names raw audio deleted at one year and lists key frames, transcript and findings as kept, so the default reading is that the track is deleted with the raw media; counsel may confirm | Photos: founder, decided. Audio track: founder with counsel | The `media_assets` retention vocabulary of this requirement (photos use the `DIAGNOSTIC_DERIVED` class with key frames, plan D-13) and the deletion consumer of FIX-DIAG-008 |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [x] Migrations tested (or none, stated)
- [x] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [x] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [x] Observability added; no sensitive content in logs, events or analytics
- [x] Failure and Ops behaviour implemented as stated
- [x] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [x] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
