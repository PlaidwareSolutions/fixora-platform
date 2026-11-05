# FIX-DIAG-005 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-005.md` (Diagnosis & AI: authorization, policy, audit and failure tests, with the scope addition of the founder decisions of 2026-11-05; Wave 2, sequence 07 of 20, P0; owner `diagnosis-ai`). Prompt: `docs/prompts/wave-2/FIX-DIAG-005_CLAUDE_PROMPT.md`. Review tier **HIGH** (authorization, audit, safety).
**Branch and PR:** `req/FIX-DIAG-005-authorization-safety`, worktree `/Users/nawaz/projects/fixora-diag005`, draft PR #219, from `main` `ec919a4`. Test database `fixora_test_d5dev` for targeted runs; the battery uses its own. Migration `0028` is the next free number; the next system-actor registry version is 10 and is **not used** (D-15).
**Binding:** the founder decisions of 2026-11-05 (`docs/execution/wave-2/founder-decisions-needed.md` section 1 and OD-W2-04); the Diagnosis specification with its amendments (the new amendment of 2026-11-05, A-12 to A-15, is written first); FIX-DIAG-003 plan (D-4, D-5, D-7 and the release blocker); FIX-DIAG-002 plan (D-7, A-7, section 9); FIX-DIAG-006 plan (D-15, proposed A-10, hand-offs); FIX-RISK-006 plan (H-1); FIX-ID-005 and FIX-HOME-005 plans for the matrix and negative-test pattern; ADR-0010 to ADR-0012.
**Decision rule:** the owner removed the per-requirement plan approval; every recommendation below lies inside the delegated boundary and is adopted. Nothing here sets a hazard, a severity, a review threshold or any guidance wording, chooses a vendor, adds spend, an environment, a Railway variable or a service, or changes the sequence. What would is listed in section 7 and not built.

## 1. Understanding and scope

FIX-DIAG-005 has two halves.

**Half 1: the original requirement.** Prove that every Diagnosis route denies by default and fails closed, that each sensitive action writes one audit row with no content, that the specification section 22 failures are closed, and that a policy version change changes the recorded reference. The routes on `main` are the 13 of `apps/api/src/routes/diagnosis.ts` (FIX-DIAG-002). FIX-DIAG-006 added **no route**: its four commands and the internal read `GetMediaProcessingPlan` are worker-only, so "every route including those of FIX-DIAG-006" is proved as an actor matrix over the commands (D-12): a user, a reviewer or an unregistered system actor is refused by every worker command, and no HTTP route reaches them.

**Half 2: the scope addition.** The founder decided on 2026-11-05 (OD-W2-04, in part):

1. A named human reviewer closes a safety-escalated case with approved safety guidance, and the close is audited. The reviewer is a recorded person, never a system actor.
2. A reviewer may take a case the safety check refused and close it with safety guidance, but may not clear the refusal and may not send it to AI analysis. A test proves both refusals.
3. No do-it-yourself outcome exists in Wave 2. `DIY_RESOLVED` stays unreachable; a test holds that.

Facts read on `main` `ec919a4`:

- `CASE_TRANSITIONS` has no row that leaves `MEDIA_PROCESSING` except `startAnalysis` and `cancelCase`. `StartAnalysis` (command) refuses a case whose latest stored check is not `allow` (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`, amendment A-7), so a refused case waits until cancelled. There is no command that cancels (`cancelCase` is service-only).
- An escalation exists only as an analysis with outcome `SAFETY_ESCALATION` (`escalationRecorded`); it sends the case to `REVIEW_REQUIRED` and the reviewer can start it. `completeHumanReview` refuses `RESULT_READY` on such a case and refuses `SAFETY_ESCALATION`, `HUMAN_REVIEW_REQUIRED` and `UNSUPPORTED` as unroutable, so the case cannot be concluded. It does allow `MORE_EVIDENCE_REQUIRED` (back to `DRAFT`) when `maxEvidenceReturns` allows, without checking for an escalation: a gap against "nothing but the close ends it".
- `EscalateSafety` and `RequestHumanReview` already exist as worker commands, but only as the recording of an analysis outcome (`SAFETY_ESCALATION`, `HUMAN_REVIEW_REQUIRED`) by the AI worker. No operation records a policy-triggered review request or a human-triggered one without an analysis.
- A rejected or failed media asset moves no case (FIX-DIAG-006 D-15). `AbandonMediaUpload` also sets `REJECTED`, with no failure code.
- `HUMAN_REVIEW_COMPLETED` v1 has `case_status` in `{PRELIMINARY_RESULT_READY, DRAFT}`; `HUMAN_REVIEW_REQUESTED` v1 has `analysis_id` and `analysis_outcome` nullable and `fallback_reasons` from a closed list that includes `NO_ACTIVE_SAFETY_POLICY` and `SAFETY_POLICY_BLOCKS_RESULT`.
- Reviewer access is the `diagnostic.review.complete` / `.read` / `diagnostic.evidence.read` permissions held by the platform staff role (`platform_admin`); no new permission is needed.
- Trust & Risk consumes `SAFETY_ESCALATED` and raises a finding (FIX-RISK-006). It exposes no facade query for the finding's state (hand-off H-1).

## 2. State machine: rows added

| From | Operation | To | Guard |
| --- | --- | --- | --- |
| `MEDIA_PROCESSING` | `routeHeldCaseToReview` | `REVIEW_REQUIRED` | the case is **held**: its latest stored safety check is not `allow` or none exists, or an uploaded asset is `FAILED` or `REJECTED` with a failure code; the service creates the `REQUESTED` review in the same transaction |
| `REVIEWING` | `closeWithSafetyGuidance` | `CLOSED` | the case is **safety-sticky** (an escalation analysis is recorded, or the safety check refused it); the review is `IN_PROGRESS` and its named reviewer is the acting user; the guidance reference is approved; exclusive on both versions |

Nothing else is added. In particular there is no row from `REVIEW_REQUIRED`, `REVIEWING` or `MEDIA_PROCESSING` to `ANALYZING`, `PRELIMINARY_RESULT_READY` or `CUSTOMER_DECISION` for a held case: the existing rows are kept and the guards of D-4 and D-6 refuse them. The review of a safety-sticky case completes `IN_PROGRESS` to `COMPLETED` with outcome `SAFETY_ESCALATION` only through the close. `DIY_RESOLVED`, `ESCALATED` and `SERVICE_REQUESTED` stay out of `CASE_STATUSES` (D-7 of FIX-DIAG-003; D-11).

## 3. Decisions (recommended option adopted inside the delegated boundary)

| ID | Topic | Adopted (recommended) | Alternatives | What adopting it permits |
| --- | --- | --- | --- | --- |
| D-1 | **A-7 and A-10: how a refused case and a media-failed case reach a reviewer** | One new operation, `routeHeldCaseToReview` (`MEDIA_PROCESSING` to `REVIEW_REQUIRED`), run by the registered AI worker (the automatic path) or by a reviewer (a human-triggered path, route `POST /api/v1/manage/diagnostics/{id}/route-to-review`). Both refused and media-failed cases take it. `StartAnalysis` keeps refusing a refused case with `DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`: that refusal is the proof of "not sent to AI analysis". A media-failed case goes to review, **not** to more evidence: a return to capture needs `maxEvidenceReturns` (OD-DIAG-003-01, open), and review is the fail-closed destination. | Move the refusal into `StartAnalysis` (route instead of throw): removes the proof test and mixes a refusal with a write. Return media-failed cases to `DRAFT`: needs the open limit. | A held case no longer waits forever. The automatic caller is the orchestrator of FIX-DIAG-007 (hand-off H-1); until it exists a reviewer or the audited script of OD-W2-05 makes the call. |
| D-2 | **Held, defined once** | `held` = the latest stored safety check is absent or `allowsResult` is not `true` (the rule `StartAnalysis` already applies), **or** the case has a non-derived asset that is `FAILED`, or `REJECTED` with a failure code. The two reasons are kept apart: `safetyHeld` (sticky, D-4) and `mediaFailed` (not sticky). `REJECTED` without a failure code is an abandoned upload and is not a failure. | Treat only an explicit `review`/`deny` check as held (an absent check would pass): fails open. | One definition shared by the route, the review guard and the close. |
| D-3 | **`EscalateSafety` and `RequestHumanReview`** | **Not rebuilt.** Both exist as recording of an analysis outcome by the AI worker and are unchanged. The policy-triggered review request is D-1. A *human-triggered escalation* (a reviewer declaring a normal case a safety case) is **not built**: no founder decision routes it, the hazard list is open, and it would need a new state or a new outcome path the decisions do not give. A reviewer who sees danger in a case can already complete the review; the founder's three decisions are fully served without it. Recorded in section 7. | Add a reviewer-escalate command: invents routing. | No new transition beyond section 2. |
| D-4 | **A safety escalation is sticky** | Nothing but the close ends it. Today's holes are closed: (a) `completeHumanReview` with `MORE_EVIDENCE_REQUIRED` on a case with a recorded escalation is refused `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE` (before: back to `DRAFT`); (b) `cancelCase` on a safety-sticky case is refused with the same code, so a future cancel command cannot hide a case from its reviewer; (c) `completeHumanReview` `RESULT_READY` stays refused (existing); (d) `applyAnalysisResult` already sends an escalated case to review. A held (refused) case is sticky by the same rule, with the code of D-6. | Leave (a) and (b) to later: leaves the sticky claim false. | A test per path proves the case is unchanged and nothing is written. |
| D-5 | **The close, `CloseWithSafetyGuidance`** | `REVIEWING` to `CLOSED`; review `IN_PROGRESS` to `COMPLETED`, outcome `SAFETY_ESCALATION`, stored guidance id and version (migration `0028`, D-8). Allowed only for a safety-sticky case. Not a result: no recommendation, no scope, no `DIAGNOSTIC_RESULT_READY`, never `PRELIMINARY_RESULT_READY`. | Reuse `closeCase` (`CUSTOMER_DECISION` to `CLOSED`): needs a result first. A new `ESCALATED` status: a `CHECK` change and a state the decisions do not ask for. | Decision 1. |
| D-6 | **A refused case: what a reviewer may and may not do** | A review of a case with `safetyHeld` may complete only through the close. `completeHumanReview` with `RESULT_READY` or `MORE_EVIDENCE_REQUIRED` on such a case is refused `DIAGNOSIS_CASE_HELD` (422, new), writes nothing, and leaves the check, the case and the review as they were. No operation clears a stored check, and a reviewer cannot start `ANALYZING` (no table row, no command). The review of a case held only for failed media follows the DIAG-003 outcomes (decision unchanged). | Let a reviewer mark the check overridden: that is clearing the refusal. | Decision 2. |
| D-7 | **The named reviewer** | `CloseWithSafetyGuidance` accepts only `{ type: 'user', userId }`; a system actor, a non-uuid, an absent actor or a user id that is a registered system actor id is refused before any read, and the acting user must equal the `reviewer_user_id` the review recorded when it was started (`DIAGNOSIS_ACTOR_NOT_PERMITTED` otherwise). The recorded reviewer is therefore a person, and the close can be traced to them by internal id in the review row, the audit row and the event. | Any `platform_admin` may close: the record would then name a different person than the one who read the case. | Decision 1, "recorded person, never a system actor". |
| D-8 | **Guidance reference and storage** | A reference is `{ id, version }`; `id` matches `^[A-Z][A-Z0-9_]{0,63}$`, `version` is an integer of 0 or more. The domain keeps a governed list `approvedSafetyGuidance` in `DiagnosisSettings` (optional field; absent or empty approves nothing). `placeholderGovernance()` lists one reference, `SAFETY_GUIDANCE_PLACEHOLDER_NOT_FOR_RELEASE` version 0, so the build and the tests have something to reference; `assertReleaseSettings` refuses a release composition whose list is empty or holds the placeholder, and the release-gate test scans non-test source for the placeholder name. **No guidance text exists anywhere**: a reference only. Migration `0028` adds `safety_guidance_id text` and `safety_guidance_version integer` to `diagnosis.human_reviews`, both null or both set, set only on a `COMPLETED` review whose outcome is `SAFETY_ESCALATION`. | A guidance table with text: counsel's wording is not available and none may be authored. | Counsel later supplies approved references through the governed list; no code change. |
| D-9 | **Events** | The route command publishes `HUMAN_REVIEW_REQUESTED` (it means exactly "the case entered `REVIEW_REQUIRED` and a `REQUESTED` review exists"): `analysis_id` null, `analysis_outcome` null, `failure_reason` null, `fallback_reasons` `NO_ACTIVE_SAFETY_POLICY` (the check names no policy) or `SAFETY_POLICY_BLOCKS_RESULT`; for a media-failed case the list is empty because the registered v1 list has no media reason (no schema change; section 7). The close publishes **one new event**, `DIAGNOSTIC_CASE_SAFETY_CLOSED` v1, because `HUMAN_REVIEW_COMPLETED` v1 cannot state `CLOSED` and a result-minded consumer must never read a safety close as a completed review that produced a result. Exact mapping: `RouteHeldCaseToReview` -> `HUMAN_REVIEW_REQUESTED`; `CloseWithSafetyGuidance` -> `DIAGNOSTIC_CASE_SAFETY_CLOSED`; no other command emits either. Payload: case id and version, review id, reviewer user id, guidance id and version, `closure_basis` in `{SAFETY_ESCALATION_RECORDED, SAFETY_CHECK_NOT_ALLOWED}`, `case_status` `CLOSED`. Appended through the outbox in the same transaction. | Widen the `HUMAN_REVIEW_COMPLETED` enum: an unversioned breaking change of a registered contract. | AC-03 and the outbox atomicity test. |
| D-10 | **Audit** | `diagnostic-case.route-to-review` (resource `diagnostic_case`, after: `status`, `version`, `basis` in the closed list, `review_id`) and `diagnostic-review.close-with-safety-guidance` (resource `human_review`, after: `case_status`, `outcome`, `guidance_id`, `guidance_version`). Actor by internal id (user, or the AI worker). No note, answer, key, link or name. | none | AC-03. |
| D-11 | **No DIY** | `DIY_RESOLVED` is not added. A test proves: it is not in `CASE_STATUSES`; the database `CHECK` refuses an insert; no row of `CASE_TRANSITIONS` names it; no outcome or command is named for it; the OpenAPI contract has no such value. Breaking any one of those makes the test fail. | none | Decision 3. |
| D-12 | **Authorization matrix** | `apps/api/src/diagnosis-matrix.integration.test.ts`, route-table driven, real pipeline, PostgreSQL and the **real composed `Authorizer`** (FIX-ID-005 is merged). Actors: anonymous, homeowner (owner), household member, user of another household, reviewer (`platform_admin`), plus a platform user without the reviewer permission. Each of the 15 routes (13 + 2 new) is called by each actor; every non-2xx cell asserts nothing was written (case, review, audit, outbox, idempotency rows). The AI worker is not an HTTP actor: a second table runs every worker command (including the four of FIX-DIAG-006) with a user, a reviewer and an unregistered system actor and expects a refusal that writes nothing. The route set is held equal to the contract's Diagnosis operations. | Test authoriser: the requirement asks for the real one. | AC-01, AC-02. |
| D-13 | **Failure tests** | Over the real pipeline: AI timeout, malformed output and provider outage (via `RecordAIAnalysis` failure input) route to review with no result; storage mismatch and storage unavailable on confirm and on evidence; consent port and safety port failures (retryable, stable codes, nothing written); outbox atomicity (a fault before commit leaves no case change, no audit, no event); duplicate delivery of the property consumers and of the media consumer (one effect). The retention-hold port is **not consulted by any Wave 2 Diagnosis command** (FIX-DIAG-002 D-2): a test with a throwing port proves no command reaches it, and AC-05's third port is recorded **not applicable until FIX-DIAG-008** (section 6). | Invent a hold check in a command: no command deletes. | AC-05 (two of three ports tested, the third stated). |
| D-14 | **Policy version tests** | A submit records the policy name and version of the decision; a changed version of the scripted policy changes the recorded reference (`safety_check` row and `DIAGNOSTIC_CASE_SUBMITTED` payload), and a replay of the same attempt does not re-evaluate. | none | Requirement flow 5. |
| D-15 | **System actors and the registry** | No new system actor. The route command uses `diagnosis.ai-worker`; the close is a user. The registry version stays 9 and `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts` are untouched. | A new consumer actor: nothing consumes. | No registry history change. |
| D-16 | **Log scan (AC-06)** | A suite captures the memory log sink and the error bodies across the media, review and evidence flows and asserts none contains a media key, a signed link, a transcript text, an intake answer, a reviewer note or a guidance reference text. The test is run on a marked positive (a planted forbidden string is found) so a scan that always passes cannot pass. | none | AC-06. |
| D-17 | **Operations fallback (AC-07)** | `docs/runbooks/diagnosis-review.md` (new): the queue, the audited script of OD-W2-05, the held-case route, the close, and the gap to specification section 25 item 11 (no `OpsCase` until Wave 8). No guidance wording. | none | AC-07. |

## 4. Acceptance criteria

### 4.1 Original requirement

| AC | Proof (test) |
| --- | --- |
| AC-01 matrix covers every route against the real `Authorizer` | `diagnosis-matrix.integration.test.ts` (15 routes x 6 actors), plus a contract test that the matrix route set equals the Diagnosis operations of `openapi.yaml` |
| AC-02 a denied request writes no outbox row and no domain row | every non-2xx matrix cell compares row counts of `diagnosis.*`, `platform.outbox_events`, `platform.audit_events` and idempotency before and after |
| AC-03 each sensitive action writes one audit row with no content | `diagnosis-audit.integration.test.ts`: reviewer evidence read, review start, review complete, close, route-to-review, safety escalation, media abandon; one row each; forbidden-content scan of the row |
| AC-04 a reviewer evidence read is audited; a homeowner read of own evidence is not required to be | the same file; the homeowner case read writes none |
| AC-05 port failures fail closed with a stable retryable code | consent and safety port tests (503 codes, nothing written); the hold port: not called by any command (partly met, section 6) |
| AC-06 no media, transcript, link or key in a log or error body | `diagnosis-logs.integration.test.ts` (D-16) |
| AC-07 interim Operations fallback documented, gap stated | `docs/runbooks/diagnosis-review.md`; a docs test that the runbook names section 25 item 11 |
| AC-08 no "partly met" note remains open | the final record lists each as met, partly met or not applicable; the hold port and the Operations case are stated, not hidden |

### 4.2 Scope addition (written before code)

| ID | Criterion | Proof (test) |
| --- | --- | --- |
| S-01 | Only a user who is the review's named reviewer can close; a system actor, a missing or malformed identity, a system-actor id presented as a user, and a different user are each refused and nothing is written | domain integration; unit over `closeWithSafetyGuidance` |
| S-02 | A safety-escalated case closes: case `CLOSED`, review `COMPLETED` with outcome `SAFETY_ESCALATION` and the guidance reference stored; exactly one audit row; exactly one `DIAGNOSTIC_CASE_SAFETY_CLOSED`; no `DIAGNOSTIC_RESULT_READY`, `PRELIMINARY_RESULT_READY` or `CUSTOMER_DECISION` ever recorded for the case; no recommendation or scope row | domain and API integration |
| S-03 | A guidance reference not in the approved list is refused and nothing is written; the placeholder is accepted only where the composition lists it; a release composition refuses the placeholder and an empty list | unit, integration, release-gate test |
| S-04 | The close is refused for a case that is not safety-sticky, from any state but `REVIEWING`, for a review that is not `IN_PROGRESS`, and (HTTP) for a homeowner; a repeat with the same operation id replays | unit (every state), integration, matrix |
| S-05 | Escalation is sticky: review `RESULT_READY`, review `MORE_EVIDENCE_REQUIRED`, `cancelCase` and a later analysis each fail to end it; each leaves case, review and records unchanged | unit and integration per path |
| S-06 | A refused case reaches a reviewer: `routeHeldCaseToReview` moves it to `REVIEW_REQUIRED`, creates the review, publishes `HUMAN_REVIEW_REQUESTED`, audits; a reviewer starts and closes it with approved guidance | domain and API integration |
| S-07 | A reviewer **cannot clear the refusal**: review `RESULT_READY` and `MORE_EVIDENCE_REQUIRED` on a refused case are each refused `DIAGNOSIS_CASE_HELD`; the stored check, case status and review are unchanged | integration (both outcomes) |
| S-08 | A reviewer **cannot send it to AI analysis**: `StartAnalysis` on the refused case before and after routing is refused (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`, then `DIAGNOSIS_INVALID_STATE_TRANSITION`); no `ANALYZING` row exists in the table for `REVIEW_REQUIRED` or `REVIEWING`; no analysis or `AI_ANALYSIS_STARTED` is written | table test and integration |
| S-09 | Diagnosis has no do-it-yourself outcome (D-11) | `no-diy.test.ts` (unit and database check) |
| S-10 | Fail closed: an unresolved policy at submit stores `review` and the case is held; a missing check is held; a missing or null reviewer identity refuses; a port failure refuses with nothing written | integration |
| S-11 | A media-failed case reaches a reviewer by the same route and publishes `HUMAN_REVIEW_REQUESTED` with no fallback reason; an abandoned upload is not a failure; a case with neither reason is refused `DIAGNOSIS_CASE_NOT_HELD` | integration |
| S-12 | Events and audit are atomic with the change: a fault after the change but before commit leaves no change, no audit row and no event | integration with the fault hook |
| S-13 | The break-by-hand check (section 5) was run for decisions 1 to 3 and recorded | completion record |

## 5. Break-by-hand plan (decisions 1 to 3)

Each rule is broken once in the source, the named test is run and must fail, the source is restored, and the result is written in section 8. Decision 1: remove the "acting user is the named reviewer" check; remove the "safety-sticky only" check; let the close set the case to `PRELIMINARY_RESULT_READY`. Decision 2: remove the held guard from `completeHumanReview`; add a table row `REVIEW_REQUIRED` to `ANALYZING`. Decision 3: add `DIY_RESOLVED` to `CASE_STATUSES`.

## 6. Requirement acceptance and honest gaps

- AC-05, hold port: no Wave 2 Diagnosis command consults it; "partly met until FIX-DIAG-008", stated in the record.
- Specification section 25 item 11 ("Ops fallback exists"): not met by an `OpsCase` (Operations is Wave 8); the runbook and the audited script of OD-W2-05 are the interim; stated, not hidden.
- The automatic caller of `RouteHeldCaseToReview` is the orchestrator of FIX-DIAG-007; until then the route is human-triggered.

## 7. Open decisions, hand-offs and proposed amendments

| ID | Item | Owner | Effect |
| --- | --- | --- | --- |
| OD-W2-04 | Hazard list, review thresholds | Founder | none built; the release blocker for a safety text remains with counsel |
| OD-W2-04 (counsel) | Guidance wording and its approval | Counsel | only a placeholder reference exists; `assertReleaseSettings` refuses a release composition until a counsel-approved reference is listed |
| H-1 (RISK-006) | Whether the close waits for the Trust & Risk finding to be closed | Founder | not asked by the decisions; the close does not read the finding. If wanted: a facade query in Trust & Risk, then a guard |
| A-16 (proposed) | A reason code for the review request of a media-failed case and a human-triggered escalation | Engineering lead, with OD-W2-04 | would be a `HUMAN_REVIEW_REQUESTED` v2 or a new event |
| H-FIX-DIAG-007 | The orchestrator calls `RouteHeldCaseToReview` on `DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED` and on a failed or rejected asset before `StartAnalysis` | FIX-DIAG-007 | automatic path |
| H-FIX-DIAG-008 | The hold port's first consumer | FIX-DIAG-008 | AC-05 third port |
| H-Ops | A cancel command, when added, must call the service and inherits the sticky refusal | whoever adds it | |

## 8. Plan critique (fresh pass before code)

1. **Is `routeHeldCaseToReview` "clearing the refusal"?** No. It stores no check, changes none and sets nothing that `StartAnalysis` reads; the refusal is read from the same stored check before and after, and a test proves it. The only thing the move changes is that a person can now see the case.
2. **Could a reviewer cancel a refused case by another route?** There is no cancel command; the service refuses cancel of a sticky case (D-4b), so adding one later does not reopen the hole.
3. **Is `MORE_EVIDENCE_REQUIRED` on a refused case "sending it to analysis"?** It returns the case to `DRAFT`, where a resubmit takes a fresh check. That would let a reviewer reach analysis by two steps, so it is refused (D-6) until a founder routes it. The cost is that a refused case can only be closed or left, which is what the decision says.
4. **"Held" derives from a stored check, so an old case with no check is held.** That is fail closed and equals what `StartAnalysis` does. Existing service-level tests that complete a review without a stored check must store an allow check as a fixture; that is a fixture precondition, not a weaker assertion.
5. **The close accepts the starting reviewer only.** A second administrator cannot close a case another started. For Wave 2 (one `platform_admin`, OD-W2-05) that is acceptable and fails closed; a hand-over is a later decision.
6. **The new event is a contract addition.** It needs a schema, examples, a registry row, a constant, a payload type and tests; no existing schema changes. Checked: `HUMAN_REVIEW_COMPLETED` cannot say `CLOSED` without a breaking edit.
7. **Migration `0028` adds nullable columns and two checks to an existing table**: expand only, valid on PostgreSQL 16 and 18, every existing row unchanged.
8. **The placeholder reference is data, not wording.** A reference id such as `SAFETY_GUIDANCE_PLACEHOLDER_NOT_FOR_RELEASE` is not advice and is never shown to a homeowner; the response of the close returns the reference only to the reviewer.
9. **The matrix must be able to fail.** Each non-2xx cell compares real row counts; a deliberate permission removal in the matrix fixture (kept as a test of the harness) must turn a 403 cell into a 2xx.
10. **Rate and enumeration.** An unknown review answers a non-reviewer 403 (existing L2), an unknown case answers a non-owner 404 on case routes; the new route follows the same shapes and is added to the matrix.

## 9. Files

New: `platform/database/migrations/0028_diagnosis-safety-close.sql`; `contracts/events/diagnosis-ai/diagnostic_case_safety_closed.v1.{schema,examples}.json`; `docs/runbooks/diagnosis-review.md`; domain `src/domain/state-machines/safety-operations.ts` (and tests), `src/application/commands/safety-commands.ts`; API suites `diagnosis-matrix.integration.test.ts`, `diagnosis-audit.integration.test.ts`, `diagnosis-failures.integration.test.ts`, `diagnosis-logs.integration.test.ts`; `no-diy.test.ts`.
Changed: `transitions.ts`, `operation-support.ts`, `case-operations.ts`, `review-operations.ts`, `transition-service.ts`, `settings.ts`, the review repository, `model.ts`, `rows.ts`, errors, `application.ts`, `runtime.ts` (no change expected), `diagnosis-events.ts`, `contracts/events.ts`, `registry.json`, `packages/event-types`, `manifest.yaml`, README, `routes/diagnosis.ts`, `contracts/api/openapi.yaml` and its generated artefacts, the edge baseline if it lists routes, suites that enumerate routes, events or commands, the specification amendment (done first), the requirement file.
Shared files with other lanes: `contracts/events/registry.json`, `pnpm-lock.yaml` (no new dependency expected). `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts` are not touched.

## 10. As built (deltas from the plan above, 2026-11-05)

- **Built as planned:** the amendment (A-12 to A-15, first), the two table rows, `routeHeldCaseToReview` and `closeWithSafetyGuidance` (pure, `safety-operations.ts`), their service cases, the commands `RouteHeldCaseToReview` and `CloseWithSafetyGuidance` (`safety-commands.ts`), migration `0028`, the event `DIAGNOSTIC_CASE_SAFETY_CLOSED` v1 (schema, examples, registry, payload type, builder), two routes (`POST /api/v1/manage/diagnostics/{id}/route-to-review`, `POST /api/v1/manage/diagnostic-reviews/{id}/close-with-safety-guidance`), the OpenAPI additions and generated artefacts, the matrix, the audit, failure and log suites, the runbook, the READMEs. No new system actor, no registry change (D-15), no new permission, no Railway variable.
- **Deltas found by the tests:**
  1. **A safety-closed case was served as a result.** `getPreliminaryResult` answered 200 for any `CLOSED` case, with an empty recommendation list. Both it and `getTechnicianDiagnosticBrief` now answer `DIAGNOSIS_RESULT_NOT_READY` when the case has no recommendation (changed `diagnosis-queries.ts`; proved in the domain and the API suites).
  2. **The migration check let a half reference through.** `(id IS NULL AND version IS NULL) OR (id ~ ... AND version >= 0 ...)` passes when only the version is null (`NULL >= 0` is `NULL`). The schema test refused to be written without catching it; the check now names `IS NOT NULL` for both.
  3. **`DIAGNOSIS_SAFETY_ERRORS` is its own list** (not in `DIAGNOSIS_TRANSITION_ERRORS`), so the four new codes are published only by the routes that can answer them and the `x-fixora-error-codes` of the other routes are unchanged.
  4. **The canonical event registry and catalog** (`docs/05-platform/canonical-event-registry.yaml`, `canonical-event-catalog.md`) each gained the one row, as FIX-ID-004 did for its three events; `scripts/validate-workspace.domains.test.mjs` requires it.
  5. **Fixtures that complete a review needed a stored check.** A case with no stored safety check is held (fail closed, D-2); `transition-service.integration.test.ts` now stores an allow check where it models a submitted case. No assertion was weakened; the new tests there cover the absent-check case.
  6. `assertReleaseSettings` also refuses an empty or placeholder `approvedSafetyGuidance` (D-8); its unit test gained the new cases and the old `not.toThrow` case now lists a counsel-approved test reference.
  7. The transition table test reads both plans (`plan-table.test.ts`); the review table has a third row (`closeWithSafetyGuidance`).
- **Changed behaviour of existing paths (all stated in A-13 and A-15):** a review cannot complete `MORE_EVIDENCE_REQUIRED` on an escalated case (it could, if a limit allowed); a cancel of a safety-sticky case is refused by the service (no cancel command exists).
- **EscalateSafety and RequestHumanReview (D-3):** unchanged. They record the outcome of an analysis for the AI worker. The review request that a policy refusal needs is `RouteHeldCaseToReview`. A human-triggered escalation is not built (section 7).
- **Not built, stated:** the automatic caller of the routing (FIX-DIAG-007); the hold-port failure test beyond "no command consults it" (FIX-DIAG-008); media deletion audit (no deletion command exists; FIX-DIAG-008); a reason code for a media-failed review request; any guidance text.

### 10.1 Tests added (names are the claims)

| File | What it proves |
| --- | --- |
| `domains/diagnosis-ai/src/domain/state-machines/safety-operations.test.ts` | the pure rules of A-12 to A-15; decision 3 (no DIY status, outcome, operation or row) |
| `domains/diagnosis-ai/src/application/commands/safety-close.integration.test.ts` | S-01 to S-12 through the commands on PostgreSQL, including both refusals of decision 2 |
| `domains/diagnosis-ai/src/application/commands/failures.integration.test.ts` | AI timeout, outage, malformed output; storage mismatch and outage; consent and safety port failures; the hold port is never consulted; outbox atomicity; policy versions; log scan with a positive control |
| `domains/diagnosis-ai/src/application/commands/transition-service.integration.test.ts` (added) | A-15 cancel and more-evidence refusals; an absent check is held |
| `domains/diagnosis-ai/src/infrastructure/repositories/schema.integration.test.ts` (added) | the database refuses `DIY_RESOLVED`; migration 0028 check |
| `apps/api/src/diagnosis-matrix.integration.test.ts` | 15 routes x 6 actors on the real `Authorizer`; nothing written on a refusal; the worker-driven commands refuse every other actor; the harness can fail |
| `apps/api/src/diagnosis-safety.integration.test.ts` | decisions 1 to 3 over HTTP; AC-03, AC-04, AC-06; a fault before commit |
| `apps/api/src/api.contract.test.ts` (added) | the Diagnosis response codes are published for every route |

### 10.2 Break-by-hand record (decisions 1 to 3)

Each rule was broken once in the source, the named tests were run and watched to fail, and the source was restored with `git checkout`.

| Break | Result |
| --- | --- |
| B1 the named-reviewer check removed from the close | unit `the reviewer must be the user the review names...` failed; integration S-01, S-04 and the transition-service absent-check test failed |
| B2 the safety-sticky check removed from the close | unit `a case that is neither escalated nor refused is not a safety case` failed; integration S-04 failed |
| B3 the close made to end in `PRELIMINARY_RESULT_READY` (table row and target) | 5 unit tests failed (the close, `no status reachable...`, the plan table, the DIY test); 8 integration tests failed |
| B4 the held guard removed from the review completion | unit `a refused case: RESULT_READY and MORE_EVIDENCE_REQUIRED are refused...` failed; integration S-06 to S-08, S-10 and the absent-check test failed |
| B5 `StartAnalysis` no longer refuses a refused case | unit untouched (the guard is in the command); integration S-06 to S-08 and S-10 failed |
| B6 `DIY_RESOLVED` added to the case statuses | 5 unit tests failed (`no do-it-yourself outcome`, D-7, reachability); integration `DIY_RESOLVED is refused by the database` and the vocabulary-equals-CHECK test failed |
| B7 (A-15) escalated `MORE_EVIDENCE_REQUIRED` guard removed | unit and integration S-05 and the transition-service A-15 test failed |

### 10.3 Acceptance criteria, stated plainly

| ID | Status | Note |
| --- | --- | --- |
| AC-01 | Met | 15 routes x 6 actors on the real `Authorizer`; the table is held equal to the running routes; the contract test publishes every response code |
| AC-02 | Met | every non-2xx cell compares `diagnosis`, audit and outbox row counts before and after (and the idempotency table for a pipeline refusal) |
| AC-03 | Partly met | reviewer evidence read, review start, review completion, safety escalation, routing and the safety close each write one audit row; **media deletion is not applicable until FIX-DIAG-008** (no deletion command exists) |
| AC-04 | Met | the evidence read is audited once per read; a household reading its own case writes none |
| AC-05 | Partly met | the consent and safety ports fail closed with a stable retryable code and write nothing; **the retention-hold port is consulted by no Wave 2 command**, so there is no failure to close until FIX-DIAG-008 |
| AC-06 | Met | domain log scan and API log scan, each with a positive control |
| AC-07 | Met (operational half partly) | `docs/runbooks/diagnosis-review.md` states the interim and the gap to specification section 25 item 11; no script is committed (OD-W2-05) |
| AC-08 | Not met as worded | two items are partly met, as named above, and recorded, not hidden |
| S-01 to S-12 | Met | section 10.1 |
| S-13 | Met | section 10.2 |

### 10.4 Review record and what was not run

No independent HIGH review and no `/security-review` ran in this lane (the lead runs them); no box claiming either is ticked. The battery results are in the lane report; the requirement file and the progress report are untouched (DONE comes from the reconciliation after merge).

### 10.5 Open items and proposed amendments

A-16 (a reason code for the review request of a media-failed case, and a human-triggered escalation: a `HUMAN_REVIEW_REQUESTED` v2 or a new event); RISK-006 H-1 (whether the close waits for the Trust & Risk finding); the automatic caller of `RouteHeldCaseToReview` (FIX-DIAG-007); the hold-port consumer (FIX-DIAG-008); a script for the named engineer (OD-W2-05); the hazards, review thresholds and guidance wording (OD-W2-04, counsel). Release: `assertReleaseSettings` refuses a release composition until counsel-approved guidance is listed, so no production API can start until then (stated in the README).
