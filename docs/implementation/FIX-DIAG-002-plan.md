# FIX-DIAG-002 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-002.md` (Diagnosis & AI: command/query application layer; Wave 2, sequence 03 of 20, P0; owner `diagnosis-ai`). Prompt: `docs/prompts/wave-2/FIX-DIAG-002_CLAUDE_PROMPT.md`. Review tier HIGH.
**Branch and PR:** `req/FIX-DIAG-002-diagnosis-application`, worktree `/Users/nawaz/projects/fixora-diag002`, from `main` after FIX-DIAG-001 and FIX-DIAG-003 merged. Test database `fixora_test_diag002`, Redis database 5.
**Early start:** approved by the founder on 2026-11-04, ahead of the Wave 1 exit gate (FIX-ID-005 is merged, so the permission seed and the real `Authorizer` are stable).
**Binding:** FIX-DIAG-001 record (D-1, D-9, D-14, D-18, D-19, section 7a); FIX-DIAG-003 record (D-12, D-18 caller must roll back, D-19 `allowsResult`, D-24 release gate); ADR-0010 (PE-3, PE-22, PE-25), ADR-0011 (S2 to S6, P1 to P3, T1, T2), ADR-0012 (R8 to R11, R17, R20); FD-14 statements 1, 4, 5; domain specification sections 7, 8, 13 to 19, 24. The pattern is FIX-HOME-002 and FIX-RISK-005 (`./application` entry, audit in the transaction, permissions by migration).
**Open and not invented here:** OD-W2-01 (AI vendor: none, no SDK), OD-W2-02 (media limits: governed placeholder that refuses), OD-W2-03 (trades: nothing here names one), OD-W2-04 (safety rules: the policy has no hazard list, the reviewer cannot clear an escalation), OD-W2-06 (no figures: guarded).

## 1. Scope and shape

Everything FIX-DIAG-002 lists, in the FIX-HOME-002 layout:

- `domains/diagnosis-ai/src/application/` (new): `commands/`, `queries/`, `ports/`, request readers, permissions, governed media limits; entry `src/contracts/application.ts` (`./application`, imported by `apps/*` only).
- `domains/diagnosis-ai/src/policies/safety-check.ts`: the declaration of the one policy this requirement evaluates (ADR-0010 "Consequences": the first caller declares it), with its context schema under `contracts/schemas/policy-context/`.
- Migration `0023_diagnosis-application.sql` (owner `diagnosis-ai`): two append-only tables the plan found a gap for (D-9, D-10). Migration `0024_identity-diagnosis-permissions.sql` (owner `customer-identity`, R11): the permission rows and their grants.
- `apps/api`: `routes/diagnosis.ts`, `composition/diagnosis.ts` (ports over the Customer & Identity and Trust & Risk facades), bootstrap wiring, and `contracts/api/openapi.yaml` plus the generated client.
- System actor `diagnosis.ai-worker` (kind `job`) in the registry, the only actor of the worker-driven commands.

No AI call, no media processing, no event (hand-off marks for FIX-DIAG-004), no client screen, no Railway variable.

## 2. Operation table (Domain Specification section 24 checklist)

Every command takes an `operationId` (a uuid; the routes generate one per handler run), an `expectedVersion` where the case row changes, and an `actor`.

| Command | Actor | Permission / resource | Operation (FIX-DIAG-003) | Policy | Port or route input | Audit |
| --- | --- | --- | --- | --- | --- | --- |
| `CreateDiagnosticCase` | user | `diagnostic.create` on `property:<id>` | creates `DRAFT` | none | property context (route) | `diagnostic-case.create` |
| `RecordIntakeAnswer` | user | `diagnostic.create` on `property:<id>` | adds an answer, case version bump | none | none | none (content) |
| `SubmitDiagnosticCase` | user | `diagnostic.submit` on `property:<id>` | `submitCase` | `diagnosis.safety-check`, fresh operation id | safety port; scope and facts (route) | `diagnostic-case.submit` |
| `RequestMediaUpload` | user | `diagnostic.media.upload` on `property:<id>` | adds an unverified asset | none | consent port, object store, governed limits | none |
| `ConfirmMediaUpload` | user | `diagnostic.media.upload` | marks `verified` | none | object store `verifyUpload` | none |
| `StartMediaProcessing` (extra, internal) | `diagnosis.ai-worker` | system actor | `startMediaProcessing` | none | none | none |
| `StartAnalysis` | `diagnosis.ai-worker` | system actor | `startAnalysis` | none | none | none |
| `RecordAIAnalysis` | `diagnosis.ai-worker` | system actor | records the analysis then `applyAnalysisResult`, or `applyAnalysisFailure` | latest stored safety check (G-4) | validated version references | none |
| `RequestMoreEvidence` | reviewer | `diagnostic.review.complete` | `completeHumanReview(MORE_EVIDENCE_REQUIRED)` | none | none | `diagnostic-review.complete` |
| `EscalateSafety` | `diagnosis.ai-worker` | system actor | records an analysis with outcome `SAFETY_ESCALATION` then `applyAnalysisResult` | none | validated analysis | `diagnostic-case.escalate-safety` |
| `RequestHumanReview` | `diagnosis.ai-worker` | system actor | records an analysis with outcome `HUMAN_REVIEW_REQUIRED` then `applyAnalysisResult`; on a case already in `REVIEW_REQUIRED` returns the open review | none | validated analysis | none |
| `StartHumanReview` (extra, internal) | reviewer | `diagnostic.review.complete` | `startHumanReview` | none | none | `diagnostic-review.start` |
| `CompleteHumanReview` | reviewer | `diagnostic.review.complete` | `completeHumanReview` | none | none | `diagnostic-review.complete` |
| `PublishPreliminaryResult` | `diagnosis.ai-worker` | system actor | records the recommendation and scope, then `presentResult` | none | no-figures guard | `diagnostic-result.publish` |
| `CreateEstimateVersion` | `diagnosis.ai-worker` | system actor | appends a non-final estimate version | none | no-figures guard, finality guard | none |
| `CloseDiagnosticCase` | user | `diagnostic.submit` on `property:<id>` | `closeCase` | none | none | `diagnostic-case.close` |

| Query | Permission / resource | DTO |
| --- | --- | --- |
| `GetDiagnosticCase` | `diagnostic.read` on `property:<id>` of the case (404 when the caller cannot see it) | `DiagnosticCaseResponse` |
| `GetAnalysisStatus` | `diagnostic.read` | `AnalysisStatusResponse` (status, latest analysis outcome, open review status) |
| `GetPreliminaryResult` | `diagnostic.read` | `PreliminaryResultResponse`, labelled preliminary, no figure |
| `GetDiagnosticEvidence` | `diagnostic.evidence.read` on `diagnostic_case:<id>` (platform) | signed read links, audited |
| `GetAITrace` | `diagnostic.review.read` | analyses with their version references |
| `ListHumanReviewQueue` | `diagnostic.review.read` | `HumanReviewQueueResponse` |
| `GetTechnicianDiagnosticBrief` | none exposed (DTO contract only, no consumer in Wave 2) | `TechnicianDiagnosticBriefResponse` |

Routes (6 of API section 13, 5 under `/manage`; nothing else is exposed): `POST /diagnostics`, `GET /diagnostics/:id`, `POST /diagnostics/:id/submit` (202), `POST /diagnostics/:id/media/upload-requests`, `POST /diagnostics/:id/media/:assetId/confirm`, `GET /diagnostics/:id/result`; `GET /manage/diagnostic-reviews`, `POST /manage/diagnostic-reviews/:reviewId/start`, `POST /manage/diagnostic-reviews/:reviewId/complete`, `GET /manage/diagnostics/:id/evidence`, `GET /manage/diagnostics/:id/trace`.

## 3. Decisions (recommended option adopted inside the delegated boundary)

| #    | Decision | Adopted | Alternatives | What adopting it permits |
| ---- | -------- | ------- | ------------ | ------------------------ |
| D-1  | Layout | FIX-HOME-002's: domain `./application` entry, `createDiagnosisApplication(options)` returns `commands`, `queries`, `permissions`; routes in `apps/api/src/routes/diagnosis.ts` receive only this entry plus route-composed closures | commands behind the facade | the commands run in the request transaction (ADR-0011 T2) |
| D-2  | Ports (manifest `ports`) | `MediaConsent` (customer-identity `GetEffectiveConsent`, query), `SafetyPolicy` (trust-risk `EvaluatePolicy`, command, on the S3 allowlist), `RetentionHold` (trust-risk `GetRetentionHolds`, query). The graph stays acyclic: no domain depends on Diagnosis. `RetentionHold` is declared and its adapter composed, but no Wave 2 command consults it (no Diagnosis command deletes or releases data); FIX-DIAG-008 is its first consumer | omit the hold port | the requirement's three ports without inventing a use |
| D-3  | Property context | read by the route through a closure the bootstrap builds over Home Intelligence's application query `getProperty` (version, household, geography path), and passed in as input (S4). The route module imports only the Diagnosis entry | a Diagnosis to Home port | no Diagnosis to Home edge |
| D-4  | Resource and 404 | case routes authorise `diagnostic.<x>` on `property:<propertyId of the case>`. The resource function looks the case up through the application query `resolveCaseProperty`, then authorises `diagnostic.read` first; a deny or an unknown case is `DIAGNOSIS_CASE_NOT_FOUND` (404), so possessing an id reveals nothing (the FIX-HOME-002 D5 pattern) | 403 | AC-02 |
| D-5  | Permission keys (OD-DIAG-002-01) | `diagnostic.create`, `diagnostic.read`, `diagnostic.submit`, `diagnostic.media.upload` (property resource; household roles owner and member, R20), `diagnostic.review.read` (no resource), `diagnostic.review.complete` and `diagnostic.evidence.read` (`diagnostic_case` resource) held by `platform_admin` only (R12; "reviewer" is `platform_admin` in Wave 2). Migration `0024`. The AI worker holds no permission: it is a system actor checked against the registry (D-13) | a new reviewer role | no role invented (R12) |
| D-6  | Submit-time safety check | the command calls the `SafetyPolicy` port before any write, with a fresh operation id, the property's geography scope, and a context of facts only (counts, booleans, the property-context version). The result is stored as an append-only `safety_checks` row (D-10) in the request transaction after the state change, and returned in the response. The mapping to `allowsResult`: `allow` is `true`; `deny`, `review` and "no active policy" (`POLICY_UNRESOLVED`, `POLICY_NOT_DECLARED`) are `false`; any other failure refuses the submit with the retryable code `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE` and writes nothing (S6). This is FIX-DIAG-003's open mapping and OD-W2-04's; only `allow` ever permits a result | map `review` to `true` | AC-05, invariant 3 |
| D-7  | Where "review" takes effect | the submit moves the case to `SUBMITTED` (FIX-DIAG-003's table has no `SUBMITTED` to `REVIEW_REQUIRED` row and this requirement does not change it). `RecordAIAnalysis` reads the latest stored check and passes it as `SafetyPolicyRef`: anything but `allowsResult: true` sends `RESULT_READY` to `REVIEW_REQUIRED` (G-4, reasons `NO_ACTIVE_SAFETY_POLICY`, `SAFETY_POLICY_BLOCKS_RESULT`). A case with no stored check is `null`. Hand-off to FIX-DIAG-004: the orchestrator reads the latest safety check and may skip the provider call when it is not `allow` | amend the table | no table change |
| D-8  | Policy declaration | `diagnosis.safety-check`, one parameter `requireHumanReview: boolean`, context `{ intake_answer_count, media_asset_count, audio_present, property_context_version }`, reasons `HUMAN_REVIEW_REQUIRED_BY_VERSION`, `NO_REVIEW_REQUIRED_BY_VERSION`. The declaration holds structure only: no hazard code, threshold or DIY rule. A version that supplies `unresolved('OD-W2-04')` fails closed. A hazard list is a reviewed change to the definition once OD-W2-04 is answered | declare nothing until the founder answers | ADR-0010 is met; no founder value |
| D-9  | Migration `0023`, table `case_openings` | `(diagnostic_case_id primary key, property_context_version >= 1)`: the property-context version a case was opened against. A new table instead of a column on `diagnostic_cases`, so the FIX-DIAG-001 repository and its tests are untouched | `ALTER TABLE` | requirement step 3 |
| D-10 | Migration `0023`, table `safety_checks` | append-only (the guards of `0021`), unique `(case, operation_id)`, `outcome in (allow, deny, review)`, `allows_result = (outcome = 'allow')` by CHECK, policy name and version null only when no policy was active, reason codes closed text. The decision id is a bare Trust & Risk identifier, no foreign key | keep the check in memory | AC-05, D-7 |
| D-11 | Governed media limits (OD-W2-02) | `MediaLimits { allowedContentTypes, maxSizeBytes, maxAssetsPerCase, maxDurationSeconds }` or `null`. The placeholder is `null` and `RequestMediaUpload` answers `DIAGNOSIS_MEDIA_LIMITS_NOT_SET` (503) before any write. `assertReleaseMediaLimits` refuses `null`; with `assertReleaseSettings` (FIX-DIAG-003) it is called wherever the production composition builds the service. The only placeholder source is `settings.ts` (the release-gate test is extended). The duration is held for FIX-DIAG-004's processing and not enforced here | invent a limit | the fail-closed path; cannot reach production |
| D-12 | Release gate in composition | `apps/api/src/composition/diagnosis.ts` calls `assertReleaseSettings` and `assertReleaseMediaLimits` when `APP_ENV` is `production`, and passes the placeholders (through functions of `settings.ts`, never the constant) otherwise. Production does not exist yet; the composition refuses to start in it. A test holds the call beside `createTransitionService(` | read the limits from environment variables | no Railway change, no invented value |
| D-13 | System actor | `diagnosis.ai-worker` (kind `job`, owner `FIX-DIAG-002`) appended to `contracts/schemas/system-actors.json` (version 7) and its `SYSTEM_ACTORS` mirror; each worker-driven command names it and refuses any other actor with a `TypeError` naming the rule (the FIX-HOME-006 D10 form) | reuse a user | requirement "Authorization" |
| D-14 | `RecordAIAnalysis` shape validator | a closed reader `readAnalysisSubmission(raw: unknown)`: an object with exactly the allowed keys; `outcome` closed; the model, prompt and rule version ids uuids that exist; `providerKey` equal to the model version's; `inputReferences` a non-empty list of `{ kind, id }`; `propertyContextVersion` not lower than the version the case was opened against; hypothesis and finding codes opaque tokens. Anything else is not stored and not applied: the command runs `applyAnalysisFailure(MALFORMED_OUTPUT)` (the case goes to review) and returns `{ accepted: false, code: 'DIAGNOSIS_ANALYSIS_REJECTED' }` as a normal result, not a thrown refusal, so the transaction commits the routing (FIX-DIAG-003 D-18) | throw | AC-06, invariant 4 |
| D-15 | Refusals roll back | every command that throws from the transition service lets the transaction roll back; none catches a refusal and commits (FIX-DIAG-003 D-18). The two places that return instead of throwing (D-14) do their writes in the same transaction before returning | catch and continue | the contract holds |
| D-16 | OD-W2-06 no-figures guard | `guardNoFigures(content)` in the shape validator of `PublishPreliminaryResult` and `CreateEstimateVersion` (FIX-DIAG-001 plan 7a): content is a plain JSON object whose leaves are strings, booleans or null; a number leaf, a key naming a money term (`price`, `cost`, `amount`, `total`, `fee`, `rate`, `range`, `low`, `high`, `currency`, `usd`, `dollars`), or a string holding a currency amount is `DIAGNOSIS_ESTIMATE_FIGURE_REFUSED` (422). Conservative on purpose: a legitimate quantity is a string until the founder allows figures | allow numbers | AC-08 |
| D-17 | Object store | the `ObjectStore` port of `platform/storage`, passed to the application as an option. When the process composes none, `RequestMediaUpload`, `ConfirmMediaUpload` and the evidence read answer `DIAGNOSIS_STORAGE_UNAVAILABLE` (503, retryable) and write nothing. `fixora-api` composes none until a deployment wires the `storage` section (FIX-HO-005 and FIX-DEP-005's bucket); this requirement adds no variable | make the section required | the API keeps starting everywhere |
| D-18 | Media rules | purposes `diagnostic_original` (class `original`) and `diagnostic_audio` (class `audio`); retention `DIAGNOSTIC_RAW_MEDIA`; classification `RESTRICTED`; media only while the case is `DRAFT`; consent `media_capture` for both, `audio_narration` also for audio; the consent port is read first and any failure refuses (S6); the asset id and key are generated server-side; the link lifetime is the store's configured one; no object key, bucket or link reaches a log, an audit row or a DTO other than the one response that hands the link to the client | accept a client key | AC-03, AC-04, invariant 6 |
| D-19 | Concurrency of media | upload requests and confirmations carry no `expected_version` (a client uploads several files at once); the save is compare-and-set against the version read in the same transaction, so a concurrent change is `VERSION_CONFLICT` and the client retries. The asset id is the primary key, so a (case, asset) is unique | version every call | parallel capture |
| D-20 | Idempotency | HTTP `Idempotency-Key` on every `POST` (FIX-API-003) replays the stored response. Each handler run generates its own `operationId` for `case_operations`, so a replay never reaches the handler. A command called twice with one `operationId` (a job retry) replays through the transition service; the safety policy is evaluated again on every handler run with a fresh id (S3) | derive the operation id from the key (S3 forbids it for the policy) | AC-07 |
| D-21 | Evidence read | `GetDiagnosticEvidence` is reviewer-only in Wave 2 (`diagnostic.evidence.read`): it authorises on the case, lists only `verified` assets of the `original` and `audio` classes, signs a read link per asset, and writes the audit row `diagnostic-evidence.read` (case id and asset count, no key) in the read's own transaction before returning the links. A homeowner read of their own evidence is not exposed (not among the routes the requirement lists) | expose it | AC-10 |
| D-22 | Version seed (step 9) | `registerReviewedVersions(tx, list)` registers model, prompt and rule versions idempotently through the FIX-DIAG-001 repository; the reviewed list shipped here is empty, because every entry needs the vendor and the rules (OD-W2-01, OD-W2-04). A test registers fixtures | seed a placeholder model | no vendor named |
| D-23 | Observability | counters `diagnosis.commands` (`operation`, `result`, `error_code`), `diagnosis.consent_refusals`, `diagnosis.policy_outcomes` (`outcome`), `diagnosis.media_verifications` (`result`); a domain log line per command with closed values only. No answer, transcript, note, key, link or id in a label | none | observability |
| D-24 | Errors | stable codes owned by `FIX-DIAG-002` in `diagnosis-errors.ts`; the plan lists them in the code, the API contract carries them | reuse | the contract lists them |

## 4. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| AC-01 each command and query exists with DTOs and a test | `commands.integration.test.ts`, `queries.integration.test.ts`, `dto.test.ts` |
| AC-02 anonymous 401, no permission 403 with nothing written, someone else's case 404 | `apps/api/src/diagnosis-access.integration.test.ts` on the real `Authorizer` with seeded households |
| AC-03 consent missing, audio consent missing, consent port failing | `media.integration.test.ts` (fake port), `diagnosis-access.integration.test.ts` (real consent adapter) |
| AC-04 verified only when the object matches | `media.integration.test.ts` with the in-memory object store: matching, missing, wrong size, wrong type, provider failure |
| AC-05 no active safety policy yields review | `submit.integration.test.ts` (no policy, `deny`, `review`, `allow`, policy failure) and the downstream `RecordAIAnalysis` going to `REVIEW_REQUIRED` |
| AC-06 malformed output and missing version references | `analysis-submission.test.ts`, `commands.integration.test.ts` |
| AC-07 exact retry returns the prior result; a retried request re-evaluates | `diagnosis-idempotency.integration.test.ts` (HTTP), `submit.integration.test.ts` (fresh operation id per run) |
| AC-08 preliminary label, no final price | `figures-guard.test.ts`, `queries.integration.test.ts` |
| AC-09 contract current | `pnpm contracts:validate`, `api.contract.test.ts`, generated-client check |
| AC-10 reviewer evidence read writes an audit row | `queries.integration.test.ts`, `diagnosis-access.integration.test.ts` |
| AC-11 port graph acyclic | `pnpm test:architecture`; `pnpm db:validate` for the manifest |
| Failure tests | consent down, policy down, storage mismatch, stale version, refusal rolls back (no operation id kept), release gate |

## 5. Files

New (as built): `domains/diagnosis-ai/src/application/commands/{runtime,case-commands,media-commands,worker-commands,review-commands,versions}.ts` and their tests (`application.integration.test.ts`, `review-fixes.integration.test.ts`, `runtime.test.ts`); `src/application/queries/{dto,diagnosis-queries}.ts`; `src/application/ports/{media-consent,safety-policy,retention-hold}.ts`; `src/contracts/application.ts`; `src/policies/safety-check.ts`; `src/infrastructure/repositories/application-repository.ts`; `src/domain/value-objects/{figures-guard,analysis-submission}.ts` and tests; `platform/database/migrations/0023_diagnosis-application.sql` and `0024_identity-diagnosis-permissions.sql`; `contracts/schemas/policy-context/diagnosis.safety-check.schema.json`; `apps/api/src/routes/diagnosis.ts`, `composition/diagnosis.ts`, `test-support/diagnosis-api.ts`, `diagnosis-access.integration.test.ts`.

Changed: `domains/diagnosis-ai/{package.json,manifest.yaml,README.md}`, `src/domain/errors/diagnosis-errors.ts`, `src/domain/state-machines/settings.ts` and the release-gate test, the schema suite; `contracts/schemas/{system-actors.json,policy-definitions.json}`, `platform/events/src/actors.ts`, `platform/database/src/testing.ts`, `platform/security/{edge/baseline.json,README.md}`; `apps/api/src/{bootstrap.ts,policy-definitions.ts,routes/index.ts}` and the suites that enumerate seeds, routes and policies; `apps/worker/src/policy-definitions.ts`; `domains/customer-identity` seed expectations; `contracts/api/openapi.yaml`, its generated artefacts and the generated client; the Diagnosis specification (amendments, section 9 below).

Shared-file ownership with lanes running now: the migration numbers (FIX-EVT-003B keeps 0022; this requirement is 0023 and 0024), the `system-actors.json` version, `routes/index.ts` and `bootstrap.ts`.

## 6. Plan critique (fresh pass before code)

1. **The submit cannot reach `REVIEW_REQUIRED`.** The requirement says submit with no policy "yields review"; FIX-DIAG-003's table has no such row. Changing the table is FIX-DIAG-003's file and not this requirement's. Kept D-7: the check is stored and returned, and every later result is forced through review by G-4. The consequence is that a case with a non-allow check still reaches `ANALYZING`; FIX-DIAG-004 must skip the provider call. Stated as a hand-off and as proposed amendment A-7, not hidden.
2. **`EvaluatePolicy` refuses a system actor in Wave 1.** So the policy cannot be evaluated on the worker's `RecordAIAnalysis`; this is why the check is taken at submit, by the user, and stored (D-6, D-10). Re-evaluating at analysis time would need a system actor on the Trust & Risk allowlist: an ADR-0012 change, not made.
3. **Three of the 14 commands have no FIX-DIAG-003 operation** (`RequestMoreEvidence`, `EscalateSafety`, `RequestHumanReview`; FIX-DIAG-003 section 4). They are mapped to the operations that exist and say so in the table; a policy-triggered or human-triggered escalation outside `ANALYZING` is still unrecordable and stays under OD-W2-04 (release blocker carried from FIX-DIAG-003).
4. **`RecordIntakeAnswer` and a homeowner's evidence read have no route in the requirement's list.** The command and query exist; no route is added (the instruction is not to expose beyond the requirement). FIX-HO-004 needs a route for the intake answer: proposed amendment A-5.
5. **Two internal commands beyond the 14** (`StartMediaProcessing`, `StartHumanReview`) because two table rows have no named command. Proposed amendment A-6.
6. **A placeholder that refuses can still hide a mistake.** The media limits are `null` in every non-test composition, so `RequestMediaUpload` is unusable until the founder answers OD-W2-02; the alpha cannot capture media. That is the intended fail-closed outcome, named in the report, not worked around.
7. **A new table for the opening version** costs a join but leaves FIX-DIAG-001 untouched. Accepted.
8. **The object store is optional in the composition** (D-17), so the API starts on every environment. The cost is that the media routes answer 503 until a deployment composes storage; FIX-HO-005 owns that wiring.
9. **A verification call inside the transaction** (the `HEAD` to the store) holds a pool connection for one round trip. Confirmation is rare and bounded by the provider call deadline. Accepted.
10. **The no-figures guard may refuse a legitimate scope.** It is a conservative reading of a decided rule (OD-W2-06) and is loosened by a reviewed change when the founder allows figures.

## 7. Open decisions and proposed amendments

| ID | Decision | Owner | Effect here |
| -- | -------- | ----- | ----------- |
| OD-W2-01 | AI vendor and model | Founder | none: no adapter, no SDK, the reviewed version list is empty |
| OD-W2-02 | media types, sizes, count, duration | Founder | `RequestMediaUpload` refuses until set |
| OD-W2-03 | trades and job types | Founder | `UNSUPPORTED` is an outcome only; no trade named |
| OD-W2-04 | safety rules, who clears an escalation | Founder, counsel | the policy has no hazard list; FIX-DIAG-003 D-4 and D-5 stand |
| OD-DIAG-002-01 | permission key names and the reviewer mapping | Engineering | decided in D-5 |

Proposed amendments (specifications untouched): A-5 a `RecordIntakeAnswer` route; A-6 `StartMediaProcessing` and `StartHumanReview` as commands; A-7 `SUBMITTED` to `REVIEW_REQUIRED` when the submit-time safety check is not `allow` (FIX-DIAG-003's table).

## 9. Review fixes (independent reviews at 162bba9, 2026-11-04)

| # | Finding | Fix |
| - | ------- | --- |
| F1 | an issued link was treated as an upload | `SubmitDiagnosticCase` refuses while any non-rejected asset is unverified (`DIAGNOSIS_MEDIA_UNVERIFIED`); a confirmation needs a `DRAFT` case; the safety context counts verified assets only. A minimum-evidence rule is open item OD-DIAG-002-02 (founder) and is not invented |
| F2 | a retry got 409 because the version pre-check ran before the replay | `checkVersion` skips the pre-check for a committed operation id; `RecordAIAnalysis` replays with the case's real newest analysis id; tested for submit, media, analysis, publish |
| 3 | `FIX-DIAG-004` relied on a comment | `StartAnalysis` reads the latest stored check and refuses `DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED` unless `allowsResult`; a held case waits (OD-W2-04, A-7) |
| M2, M3 | links lived the store default | explicit 900 s upload and 300 s evidence lifetimes, shortened by the store if it is shorter; a replay returns the same link (the idempotency record), it mints none |
| F5 | audio sent as `diagnostic_original` skipped the audio consent | the audio content family only with `diagnostic_audio`, and none other |
| F3, F4 | reviewer had no case version; untested commands | `case_version` on the review and the queue; tests for escalate, request review, request more evidence, start, complete, trace over HTTP |
| F7 | escalation audited by command name | audited on outcome `SAFETY_ESCALATION` |
| F8 | foreign `media_asset` references | a `media_asset` reference must name an asset of the case |
| F12 | no intake route, answers not returned | `POST /diagnostics/{id}/intake-answers`; answers in the case DTO; none in a log or audit row (tested) |
| F13 | duplicate estimate versions | operation id and `expectedEstimateVersion` |
| L3 | equipment of another property, archived property | the composed Home reads decide both at create and submit |
| L2 | existence oracle on review ids | the resource of an unknown review resolves to a resource nobody holds; non-reviewers get 403 either way |
| F9, L1 | figures in prose | a string leaf with a digit or a number word is refused; comment corrected |
| AC-06, AC-07 | vacuous assertions | review persists after `accepted: false`; a fresh operation id re-evaluates after a policy failure; the `Set` assertion replaced |
| F11 | storage 503 was retryable | `DIAGNOSIS_STORAGE_UNAVAILABLE` (not configured) is not retryable; wrong content type and provider error on confirm tested |
| L4 | evidence readable at will | `REVIEW_REQUIRED`, `REVIEWING` or an open review |
| 17 | `runtime` exposed | the application object holds `commands`, `queries`, `permissions`, `retentionHold` only (tested) |
| F10 | abandoned upload held a slot and blocked the case | a mismatching object rejects its asset; `AbandonMediaUpload` (route `POST .../media/{assetId}/abandon`, amendment A-8) rejects any unverified one; a rejected asset holds no slot |

Amendments landed in the Diagnosis specification on 2026-11-04 because they transcribe what was built: A-2 (versions registered by a reviewed seed), A-5 (the intake route), A-6 (`StartMediaProcessing`, `StartHumanReview`), A-7 as built (a case whose stored check is not `allow` is not analysed), A-8 (`AbandonMediaUpload`). The decision they leave open, whether a reviewer may take a held case, is under OD-W2-04 and is **not** applied.

## 8. As built, battery and review

### 8.1 Deltas from the plan

- Layout follows the workspace validator: `src/application/` holds only `commands/`, `queries/` and `ports/`, so the runtime, the version registrar and the integration suite are under `commands/`, and the DTOs and the query module under `queries/`.
- The policy context names are camel case (`intakeAnswerCount`, `mediaAssetCount`, `audioPresent`, `propertyContextVersion`); the plan wrote them in snake case.
- The audit writer is an option of the application (`audit`, test-only, defaulting to `recordAuditEvent`), as Trust & Risk does, because the architecture suite refuses a literal `platform.` table in domain source. The platform audit table itself is read in `apps/api/src/diagnosis-access.integration.test.ts`.
- **Edge surface.** `platform/security/edge/baseline.json` held `api-upload-initiation` as `pending` ("no route yet"), and `apps/api/src/edge-coverage.test.ts` refuses a route that reaches a pending surface until it is confirmed and marked `active`. `POST /diagnostics/{id}/media/upload-requests` is that first route, so the status is now `active`. The thresholds of the surface stay `unresolved` (`OD-SEC-002-xx`): nothing was decided and nothing applied at the edge. This is a security-control status flag and is called out for the lead and the founder to accept or revert in review.
- Identity and permission suites that enumerate the seed were updated for the seven new keys (55 permission rows, platform_admin 35 links, household links 25, 75 routes, one declared policy in both deployables).
- Not done by design: events, jobs, a homeowner evidence route, a `RecordIntakeAnswer` route, the version list, any figure, any AI call, any storage wiring in a deployment, any Railway change.

### 8.2 Hand-offs

- FIX-DIAG-004: append the events at the commands' audit points; read the latest stored safety check and skip the provider call when it is not `allow` (D-7); register real versions through `registerReviewedVersions` once OD-W2-01 and OD-W2-04 are decided.
- FIX-HO-004/005: a `RecordIntakeAnswer` route (A-5); the Staging signed-upload check; composing the `storage` section so the media routes stop answering 503 (D-17).
- FIX-DIAG-008: the `RetentionHold` port is composed and unused (D-2).
- Founder: OD-W2-02 limits (until then no upload is accepted anywhere), OD-W2-04 rules and who may clear an escalation.

### 8.3 Review record

Independent reviews ran at `162bba9` (2026-11-04); all 18 items were closed, section 9. A separate `/security-review` pass was not run on this requirement, and no box claims it. The edge-surface status in section 8.1 is accepted under the owner's auto-adopt rule: `apps/api/src/edge-coverage.test.ts` requires `active` once a route reaches the surface, its thresholds stay `unresolved` (`OD-SEC-002-xx`), nothing is applied at the edge, and uploads are refused by the placeholder media limits.

### 8.4 Completion

Battery on `main` `be0e50c` merged in: 14 of 16 steps passed at first, integration on PostgreSQL 16 and 18 (1,283 tests each) and E2E (43 of 43) among them. Two failed and were fixed, then re-run and passed. `test`: the manifest's three added commands were in the specification's amendment but not in the form the workspace test reads, so the heading and three bullets now follow that form; no meaning changed. `test:contract`: the policy-context test still said the directory held only its README, and this requirement commits the first schema.

**After merge:** migrations 0023 and 0024 apply on deploy; no new Railway variables. Smoke on Development and Staging once main CI has finished and the deploy is done.

## Security review by hand, 2027-01-01

The code on `main` at `929c2453a` was reviewed by hand. This was not a run of the `/security-review`
command, and no box is ticked for it. The main code of the scope was read. Attacks on case
ownership, media links, consent and the worker boundary were tried against the running API with a
stand-in file store. No finding of medium severity or higher.
