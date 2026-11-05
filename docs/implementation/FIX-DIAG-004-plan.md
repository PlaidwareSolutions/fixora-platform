# FIX-DIAG-004 - Implementation Record (Part A: canonical events and the property consumers)

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-004.md` (Diagnosis & AI: canonical events and consumers; Wave 2, sequence 04 of 20, P0; owner `diagnosis-ai`). Prompt: `docs/prompts/wave-2/FIX-DIAG-004_CLAUDE_PROMPT.md`. Review tier HIGH. **This record covers Part A only.** Parts B (FIX-DIAG-006, media jobs), C (FIX-DIAG-007, AI provider) and D (FIX-DIAG-008, retention and deletion) are separate catalog rows and are not built here.
**Branch and PR:** `req/FIX-DIAG-004-events-consumers`, worktree `/Users/nawaz/projects/fixora-diag004`, draft PR #214, from `main` `147b8e4`. Test databases `fixora_test_d4` and `fixora_test_d4e`, Redis database 7.
**Early start:** Part A may start before the Wave 1 exit gate (requirement, "Early start"); the owner has approved no early start, and this lane is run under the engineering lead's delegation. FIX-DIAG-002 (#207) is merged on `main`; FIX-ID-004, FIX-HOME-004 and FIX-RISK-002 are DONE.
**Binding:** FIX-DIAG-002 record (D-13 `diagnosis.ai-worker`, D-20 operation ids, section 8.2 hand-offs); FIX-DIAG-003 (`CaseTransitionRecord`); FIX-HOME-004 (D4 to D9: event identities, payload types in `@fixora/event-types`, required outbox, registry fields) and FIX-ID-004 (consumer pattern); ADR-0011 (T3, E1, R2), ADR-0012 (R2 to R5); Canonical Event Catalog sections 3 to 10, 14, 24 to 26; Diagnosis specification sections 9 and 10; FD-14 statement 8.
**Decision rule:** the owner removed the per-requirement plan approval; every recommendation below lies inside the delegated boundary and is adopted. Nothing here sets a founder, legal or commercial value, selects a vendor, adds spend or an environment, or changes the sequence.

## 1. Understanding and scope

Part A registers the fourteen events of specification section 9 (`contracts/events/diagnosis-ai/*.v1.schema.json` and examples, registry entries to `registered` with `pii_classification` and `retention_class`, payload types in `@fixora/event-types`) and appends each in the same transaction as the state change that causes it, through the process outbox, at the points FIX-DIAG-002 marked ("the append call sites are the commands' `audit` points").

Facts read on `main` `147b8e4`:

- The commands run in the route's request transaction and never open one. The transition service returns `TransitionOutcome { replayed, aggregate, transition, review }`; on a replay `transition` is absent, so a retry appends nothing (events follow the first commit only).
- `CaseTransitionRecord` carries `from`, `to`, `fallbackReasons`, `reviewRequested`, `failureReason`, `analysisId`, `reviewId`: closed values and ids, exactly what the payloads need.
- The outbox is `createOutbox({ contracts })`, one per process, built by `apps/api/src/bootstrap.ts` for Home, Identity and Trust & Risk. The envelope actor is checked against ADR-0012: users by internal id, the AI worker by `diagnosis.ai-worker` (already registered, registry version 7). No new system actor is needed.
- No command today records the end of media processing (`MEDIA_PROCESSING_COMPLETED`): `StartMediaProcessing` moves the case in, `StartAnalysis` moves it out, and the per-asset `PROCESSED` or `FAILED` status has no writer. That writer is the media job of Part B (FIX-DIAG-006).
- Diagnosis consumes `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` per specification section 10. The route reads property and equipment context synchronously from Home Intelligence (`PropertyContext`, FIX-DIAG-002 D-3, L3). `PROPERTY_FACT_CONFIRMED` is `pending` and `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED` have no registered contract and no producer before Waves 5 to 7.
- Founder decisions of 2026-11-05 (`docs/execution/wave-2/founder-decisions-needed.md` section 1) concern the escalated case; its operations need a specification amendment and are not built here. This part publishes `SAFETY_ESCALATED` for the escalation the analysis already records (FIX-DIAG-002) and adds no way to clear one.

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives | What adopting it permits |
| --- | --- | --- | --- | --- |
| D-1 | Command-to-event map | `CreateDiagnosticCase` -> `DIAGNOSTIC_CASE_CREATED`; `SubmitDiagnosticCase` -> `DIAGNOSTIC_CASE_SUBMITTED`; `RequestMediaUpload` -> `MEDIA_UPLOAD_AUTHORIZED`; `ConfirmMediaUpload` (verified) -> `MEDIA_UPLOADED`; `StartAnalysis` -> `AI_ANALYSIS_STARTED`; every recorded analysis (`RecordAIAnalysis`, `EscalateSafety`, `RequestHumanReview`) -> `AI_ANALYSIS_COMPLETED`, plus `SAFETY_ESCALATED` when its outcome is `SAFETY_ESCALATION`; any transition that creates the `REQUESTED` review (an analysis routed to review, an analysis failure, the safety fallback) -> `HUMAN_REVIEW_REQUESTED`; any transition that returns the case to `DRAFT` (analysis or review outcome `MORE_EVIDENCE_REQUIRED`) -> `MORE_EVIDENCE_REQUESTED`; `CompleteHumanReview` and `RequestMoreEvidence` -> `HUMAN_REVIEW_COMPLETED`; `PublishPreliminaryResult` -> `DIAGNOSTIC_RESULT_READY` and, when it stores a scope, `PRELIMINARY_SCOPE_CREATED`; `CreateEstimateVersion` -> `ESTIMATE_CREATED` (one per appended version). A replay appends nothing; a refusal appends nothing because the handler throws first. | Deriving events from the saved state in one generic step after every command: hides which command published what and cannot tell a replay. | Requirement rule 1; AC-01. |
| D-2 | `MEDIA_PROCESSING_COMPLETED` | **Contract registered, builder and tests written, no append call site in Part A.** There is no state change to attach it to until the media job records the per-asset result (Part B, FIX-DIAG-006, which adds that command). Publishing it from `StartAnalysis` would announce processing that never ran. The contract is minimal (asset id, class, final status, closed reason code); Part B may replace the schema before the first append because no producer and no consumer exists; once a v1 row exists a change is a v2. | Add a `CompleteMediaProcessing` command now: that is Part B's job logic. Leave the event `pending`: the requirement and `publishes` list it, and Part B is allowed to start once Part A has registered it. | Part B can start on a fake provider (requirement, "Early start"). **Recorded deviation from AC-01** ("appended in the same transaction as its change"): 13 of 14 are appended; the 14th is registered and proven valid through the real outbox, and its call site is Part B's. |
| D-3 | Consumers | **None in Part A.** The requirement allows `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` only "if the plan shows a use". Property and equipment context is read synchronously from Home Intelligence at the command (an event copy would be a second, stale source: ADR-0011 R2, Constitution "non-authoritative projections"), nothing in Diagnosis changes when a property is created (no case can exist yet), and equipment identification does not alter an open case. A projection would need a table, a migration and a system actor for no reader. `manifest.yaml` `consumes` stays as the specification lists it. AC-02 is therefore **not applicable to Part A** (no consumed event); the duplicate-delivery proof arrives with the consumers of Parts B and D (`MEDIA_UPLOADED`, `USER_DELETION_DUE`, `CONSENT_WITHDRAWN`), which use the same `consumeOnce` runner. Proposed amendment A-3 (below) records the deferral of the three events with no producer. | Build `diagnosis.property-created` and `diagnosis.equipment-identified` consumers writing a context projection: speculative, adds a migration and a registry entry for no reader. | No new system actor, no registry bump, no migration. If a later requirement shows a use (for example a case list by property), it adds the consumer then. |
| D-4 | Payloads | Strict schemas (`additionalProperties: false`), every field required, identifiers, closed statuses and counts only. All carry `diagnostic_case_id` and `case_version` (the saved case version: per-aggregate ordering). Model, prompt and rule version references are the three record ids, never the provider key (a vendor name) or a model label. Safety classification references are the ids of the `SafetyFinding` rows and the stored safety check id, never a finding code or a reason code (codes are founder-owned vocabulary: OD-W2-04). No intake answer, transcript, review note, object key, signed link, media byte, hypothesis or recommendation code, estimate content or scope content. Media events carry the content type and size of the asset, which are not personal data. | Include recommendation and hypothesis codes: they describe a home's fault and are founder vocabulary; consumers can read them through the owning domain. | Catalog section 14 minimums; AC-01; requirement "no raw media". |
| D-5 | Envelope | `producer` `diagnosis-ai`; `aggregate_type` `DiagnosticCase`; `aggregate_id` the case id for all fourteen (a review and an estimate are children of the case); `occurred_at` the saved row's server instant (case `updatedAt`, `createdAt` at creation, the estimate version's `createdAt` for `ESTIMATE_CREATED`); `actor_type` `user` with the internal user id for user commands and `system` with the `diagnosis.ai-worker` registry id for worker commands; `market_id` `null` (the diagnosis commands are not given a market id; Home resolves it, hand-off H-1); `causation_id` `null`. | A market id read from Home on every command: a new cross-domain read. | Catalog section 3. |
| D-6 | Registry fields | `pii_classification` `INTERNAL` for all fourteen (identifiers, statuses, counts, content type and size: the FIX-HOME-004 D9 reading), `retention_class` `delivered-outbox-event`. | `CONFIDENTIAL` for the media events because of content type and size: neither is a personal-data value. | `platform/retention/src/event-registry.test.ts` holds the class. |
| D-7 | Where the code lives | Identities and the producer constants in `domains/diagnosis-ai/src/contracts/events.ts`; payload types in `@fixora/event-types` (`packages/event-types/src/diagnosis-ai.ts`, re-exported by the domain entry, the FIX-HOME-004 D4 pattern); pure builders in `src/application/commands/diagnosis-events.ts`; appends in the commands, after the state change and the audit row. | Types only in the domain (FIX-RISK-004 placement): the requirement names `@fixora/event-types`. | Both paths agree. |
| D-8 | Outbox in the application | `createDiagnosisApplication` takes a **required** `outbox: Outbox` (a `TypeError` otherwise, FIX-RISK-004 D4 and FIX-HOME-004 D5: an optional outbox would let a composition drop events silently). `apps/api` passes the bootstrap's one outbox; `composeDiagnosis` gains `outbox`. | Optional outbox: rejected. | AC-01 atomicity: a failed append rolls the request transaction back. |
| D-9 | Migration | **None.** Outbox rows go to `platform.outbox_events` through `append` only; nothing in `diagnosis` changes. The next free migration number stays 0025 and the registry stays at version 7. | - | Requirement Data Changes. |
| D-10 | Observability | The existing `diagnosis command` log line gains `event_types` (the constants, never a payload); no new metric (outbox backlog and lag are FIX-EVT-003's). | A Diagnosis events counter: the outbox and dispatcher already count. | Requirement Observability. |
| D-11 | Escalated case | `SAFETY_ESCALATED` is appended where the analysis that records the escalation commits. No operation to clear, review or resolve an escalation is added (founder decisions of 2026-11-05 need a specification amendment first). | - | FIX-RISK-006 can consume the event later. |

None of D-1 to D-11 is a Constitution section 31 trigger: no new technology, deployable, database, queue, vendor or cross-domain dependency (the new workspace dependency is a platform package). No new ADR.

## 3. Acceptance criteria mapped to tests

| AC | Test (kind) |
| --- | --- |
| AC-01 | `pnpm events:validate`, `pnpm test:contract`; `diagnosis-events.contract.test.ts`: 14 files load, every example validates, a required field removed or an extra field refused; the 13 appended events through the real outbox in `diagnosis-events.integration.test.ts` (one row per command, aggregate, actor, correlation); `MEDIA_PROCESSING_COMPLETED` built and appended through the real outbox in a transaction that is rolled back and one that commits; a failing append rolls the case change back |
| AC-02 | Not applicable to Part A (D-3: no consumed event). The runner's duplicate behaviour is proven by FIX-ID-004 and is reused by Parts B and D |
| AC-10 | `pnpm events:validate`; `scripts/event-registry-mirror.test.mjs` |
| Redaction | Contract test walks the fourteen schemas: every string property is a uuid, date-time or a closed enum or a content-type pattern; the examples and a built payload from a fixture holding sentinel values contain none of them |
| Replay | A retry of each worker command with its committed operation id appends nothing |
| Rollback | A throw after the state change leaves no case row change and no outbox row |
| Others | AC-03 to AC-09 and AC-11 belong to Parts B to D |

## 4. Files

New: `contracts/events/diagnosis-ai/*.v1.schema.json` and `*.v1.examples.json` (28 files); `packages/event-types/src/diagnosis-ai.ts`; `domains/diagnosis-ai/src/application/commands/diagnosis-events.ts` and its unit, contract and integration tests.
Changed: `contracts/events/registry.json`, `contracts/events/README.md`; `packages/event-types/src/index.ts`; `domains/diagnosis-ai/{package.json,README.md}`, `src/contracts/{events,application}.ts`, `src/application/commands/{runtime,case-commands,media-commands,worker-commands,review-commands}.ts` and the existing test setups (a real outbox); `apps/api/src/{bootstrap.ts,composition/diagnosis.ts,test-support/diagnosis-api.ts,test-support/domains.ts}`; the suites that count registered events.
Shared files with lanes running now: `contracts/events/registry.json`, `packages/event-types/src/index.ts`, `apps/api/src/bootstrap.ts` (one line). No migration, no `system-actors.json` change.

## 5. Plan critique (fresh pass before code)

1. **AC-01 is only partly met.** The 14th event has no state change to attach to (D-2). The alternative (a command in this part) is Part B's logic, and a call site added early would be an untested guess. Kept, and reported as a deviation, not hidden.
2. **AC-02 is vacuous for this part.** Saying "duplicate delivery proven" would be false. D-3 states there is no consumed event and no consumer; the claim is recorded as not applicable, with the reason.
3. **A strict v1 schema for `MEDIA_PROCESSING_COMPLETED` may not fit Part B.** Mitigated: no appender or consumer exists until Part B, which may change the schema in its own pull request before any row is written; recorded in the README.
4. **An event per recorded analysis can carry a stale `case_version` if the append precedes the later save.** Every append reads the version from the saved aggregate returned by the transition service, after the save, in the same transaction.
5. **A failing append must undo the state change.** The commands never catch around the append; the integration test injects a contract failure after the change and shows the rollback.
6. **`SAFETY_ESCALATED` and `HUMAN_REVIEW_REQUESTED` come from one transition.** Two or three rows with different types, the same `case_version` and the same correlation, appended in a fixed order (analysis completed, escalated, more evidence, review requested). The platform does not preserve that order: outbox rows sort by `recorded_at` (millisecond) then random id, so a consumer must treat events of one `case_version` as a set. Stated in the README; the integration tests compare such groups as sets (found when the first test run saw the order reversed).
7. **Payload leakage.** Free strings are limited to the content type of a media asset (a pattern-restricted token). Redaction test enumerates every string property of every schema.
8. **No market id.** `market_id` is `null`; a consumer that needs the market reads Home. Stated as hand-off H-1, not guessed.
9. **The consumed-event deferral (A-3) edits a specification the prompt says not to edit.** It stays a proposed amendment here; the specification is untouched.
10. **Mirror and count tests** (registered counts, the mutation test that expects one `EVT_EXAMPLE_INVALID` per registered contract) are updated because their premise is a number, not a rule; each is named in section 6.

## 6. Open decisions, hand-offs and proposed amendments

| ID | Item | Owner | Effect |
| --- | --- | --- | --- |
| OD-W2-04 | Safety rules and who clears an escalation (founder, 2026-11-05 round) | Founder, counsel | no escalated-case operation here |
| H-1 | `market_id` is `null` on Diagnosis events | FIX-HO / consumers | a consumer reads Home if it needs the market |
| H-2 | `MEDIA_PROCESSING_COMPLETED` call site | FIX-DIAG-006 | adds the command and the append; may change the unused v1 schema |
| H-3 | Consumers `diagnosis.media-uploaded`, `diagnosis.account-deleted`, `diagnosis.consent-withdrawn` | FIX-DIAG-006, -008 | each needs a registry entry (version 8 onwards) |
| A-3 (proposed) | Specification section 10: mark `PROPERTY_FACT_CONFIRMED`, `WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED` as deferred to Waves 5 to 7, and `PROPERTY_CREATED` and `EQUIPMENT_IDENTIFIED` as read synchronously | Engineering lead | none in code |
| A-9 (proposed) | Specification section 9: add the command-to-event map of D-1 | Engineering lead | none in code |

## 7. As built

### 7.1 Deltas from the plan

- Built as planned: 14 contracts and examples, 14 registry entries (`INTERNAL`, `delivered-outbox-event`), payload types in `@fixora/event-types`, builders, required `outbox`, 13 appended events, no migration, no registry bump, no consumer.
- `public.contract.test.ts` asserted that the `./events` entry exports nothing "until FIX-DIAG-004"; that premise is now out of date, so the test names the new exports and still refuses repository or persistence references (not weakened).
- Ordering: events of one transition share a `case_version` and are not ordered by the platform (critique 6); tests compare such groups as sets.
- Existing Diagnosis and API test setups now pass a real outbox (`testOutbox()`; `diagnosisRoutesForTests` takes `outbox`).
- Not run: a separate `/security-review` pass and the independent HIGH-tier review (the lead runs them); no box claims them. No Railway, Staging or Development action. Progress report untouched.

### 7.2 Battery (final commit, Redis db 7)

secrets:scan, lint, format:check, typecheck, test:architecture (27), test (3,465 vitest and 1,315 node tests), build, bundles:check, contracts:validate, test:contract (69), events:validate (41 registered contracts), db:validate, test:integration on PostgreSQL 16 (1,291) and 18 (1,291), test:integration:recovery, check-planning-docs, test:e2e (43): all exit 0.

### 7.3 Review record

An independent HIGH-tier review found no blocker and no major item; its four minor items are closed. `/security-review` ran on the branch diff and reported no findings.

- **Two racing runs of one analysis operation could publish twice.** Both can pass the unlocked pre-check, and the loser's second analysis row and events were committed. `recordAndApply` now throws `DIAGNOSIS_IDEMPOTENCY_MISMATCH` when the transition reports a replay, so the loser rolls back and a retry replays the winner. This also removes the existing duplicate analysis row. Tested with two concurrent runs.
- **Estimate events share one `case_version`,** because `CreateEstimateVersion` does not bump the case. The README tells consumers to use `estimate_version_id` or `version_number`.
- **A test comment said the platform orders events by `case_version`.** Corrected.
- **The refused-command test proved only the version check and could leak its script.** It is split: a version refusal; a failing safety evaluation (`DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE`, nothing appended); and an unresolved policy, which is not a refusal but a hold: the case is submitted and `StartAnalysis` refuses it. Scripts are reset in `finally`.

`SAFETY_ESCALATED` needs no `property_id` for FIX-RISK-006: its requirement names the case id as the subject. FIX-DIAG-006 must confirm that `object_class` and `failure_code` of `MEDIA_PROCESSING_COMPLETED` fit its model before the first row, because a v1 schema does not change after that.

Battery on this tree after the fixes, all 16 steps exit 0: integration on PostgreSQL 16 and 18 (1,294 tests each), E2E (43 of 43).

**After merge:** no migration and no new Railway variables. Smoke on Development and Staging once main CI has finished.
