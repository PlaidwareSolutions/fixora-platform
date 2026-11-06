# FIX-HO-005 - Guided video capture and upload

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 09 of 20  
**Priority:** P0  
**Owner:** client/homeowner  
**Participating domains:** Diagnosis & AI (media commands); Customer & Identity (consent grant and read, by the existing consent operations)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-004, FIX-DIAG-002, FIX-DIAG-004, FIX-DATA-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-002  
**Required reading:** Homeowner App Specification (sections 2 to 5, 7, 8, 10, 11, 14, 16, 17, 19 to 22); Client & Experience Architecture Standard (sections 3 to 8, 15 to 17, 21 to 26); API & Contract Specification sections 17 to 21; `apps/homeowner/README.md`; `packages/api-client/README.md`; `packages/auth-client/README.md`; FIX-HO-001 to FIX-HO-003 records (shell, generated client, E2E harness); `platform/storage/README.md`; Client Standard sections 15 to 17; business plan sections 8.4 and 14.2; FD-14 statements 1, 4 and 7; FIX-DEP-007 record and plan D6, D8; `deploy/cloudflare/README.md`; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before the Wave 1 exit gate. Reason: it is a client requirement on `apps/homeowner` after FIX-HO-004, and its Staging proof needs FIX-ID-005 and the Stytch adapter. Its server side (FIX-DIAG-002 media commands) can be built earlier. The Staging signed-upload smoke check (OD-DEP-007-04) cannot run until an app uploads, so it belongs here. The owner has not approved any early start.

## Business Objective

Let a homeowner give the consents, capture or choose video, photos and optional narration with guidance, and upload them directly to private storage with progress, retry and resume, then confirm the upload. It also adds the Staging signed-upload check to the smoke (hand-off OD-DEP-007-04), because this is the first app that uploads files.

## User / Actor

An authenticated homeowner with a submitted case.

## Preconditions

- FIX-HO-004 is DONE.
- FIX-DIAG-002 media commands and FIX-DIAG-004 Part A (`MEDIA_UPLOADED`) are DONE.
- The bucket of the environment is provisioned (FIX-DEP-005); on Staging the `R2_*` variables are set by the owner as sealed variables (OD-DEP-005-05); the media limits are set (OD-W2-02).
- The consent wordings are governed placeholders marked "not for release" (OD-W2-07).

## Trigger

The homeowner reaches `/diagnose/capture` after submitting intake.

## Primary Flow

1. Show the consent step before any capture: media capture (and audio narration if the homeowner wants to narrate) as separate choices, each with its purpose text from the server; granting calls the existing consent operation. Declining media capture offers the no-video path (FD-14 statement 1: book without video intake; that booking path is Wave 4, so the screen explains and stops).
2. Show the people-in-frame guidance and the confirmation that the homeowner has permission for anyone visible (FD-14 statement 4). The wording is a governed placeholder.
3. Request camera permission in context only; if denied, explain and offer file selection (Client Standard section 17).
4. Guide the capture (framing, steady hold, slow pan, context prompts; business plan section 8.4); validate locally against limits the server returned.
5. For each asset: `POST .../media/upload-requests` with an idempotency key, upload straight to storage with the signed link and headers unchanged, show upload state separately from capture state (Client Standard sections 15, 16), then confirm.
6. Resume an interrupted upload by requesting a new link for the same asset; never re-use an expired link.
7. On the last confirmed asset show "received" and move to `/diagnose/status` (FIX-HO-006).
8. Add to `scripts/railway/smoke.mjs` the Staging signed-upload check: through the Staging API as a test actor, request a link, upload a small proof object, confirm, read it back with a signed read, and delete the proof; use the fixed proof prefix and the existing smoke conventions (FIX-DEP-007 D6). The owner types any R2 key as a sealed variable; Claude never reads or prints it.

## Alternative Flows

- Photos only, or file selection only, is allowed if the server's case type allows it.
- Narration is optional and has its own consent.

## Failure Flows

- Camera denied; storage unreachable; link expired; verification `mismatch` (retry the upload); size or type rejected locally and by the server; consent port failure (blocked with a retry); offline mid-upload (resume later); device storage full.
- Every failure has a visible state and a support path; none loops endlessly (Homeowner App Specification section 14).

## Owned / Referenced Entities

Reads case and media status. Writes through Diagnosis commands only.

## State Transitions

Client media states of Client Standard section 16 mapped from the server `MediaAsset` state.

## Business Rules / Invariants

- Upload authorisation and verification are server-side; the client's "uploaded" is not final until `ConfirmMediaUpload` succeeds.
- Do not cache media or signed links beyond the session; no raw media in client logs.
- Do not require precise location (Homeowner App Specification section 17).

## Policy Decisions

None in the client; the server checks consent per upload.

## Authorization

API authorises; guards are UX only.

## API Contracts

Media upload-request and confirm routes; consent grant routes (existing).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

One key per asset request and per confirm; reused on retry.

## Concurrency

Asset confirm is idempotent per asset.

## Audit Requirements

Server-side: consent grants are Customer & Identity records.

## Observability

Funnel and failure events (permission denied, upload started, retried, confirmed, failed with code); no media name, no signed link.

## Security / Privacy

Private bucket, scoped short-lived links, link treated as a credential and never logged; no third-party scripts on capture pages; Content Security Policy allows the storage origin only for `connect-src` (directive list is an engineering decision shown to the owner on the PR).

## Offline Behavior

Allowed resilience: recover an interrupted upload, keep unsent form work (Homeowner App Specification section 11). Not allowed: committing consent or confirmation offline.

## Realtime Behavior

None.

## Ops Fallback

A failed asset the homeowner cannot fix offers "ask for help", which records a support request path (placeholder until Operations).

## Feature Flags

None: no client flag store exists. Rollout of AI result presentation by flag (Homeowner App Specification section 19) waits for a flag requirement.

## Acceptance Criteria

- [x] AC-01 Granting media capture consent is required before the first upload request; withdrawing it blocks further requests.
- [x] AC-02 Audio is requested only after the audio narration consent.
- [ ] AC-03 The people-in-frame confirmation is recorded with the case before the first asset.
- [ ] AC-04 A video uploads end to end to the in-memory store in E2E and to private storage on Staging.
- [x] AC-05 An interrupted upload resumes without duplicating the asset.
- [x] AC-06 A `mismatch` is retried and never shows as received.
- [x] AC-07 No signed link, object key or media content in any log, event or URL.
- [ ] AC-08 The Staging smoke includes the signed-upload check and passes on Development and Staging; the OD-DEP-007-04 hand-off is closed in the completion report.
- [x] AC-09 Camera-denied path offers file selection.
- [x] AC-10 Accessibility checks pass.

## Unit Tests

Capture state machine; resume logic; consent gating.

## Integration Tests

Client with the composed API and the memory object store.

## Contract Tests

Generated client current.

## E2E Tests

Playwright with a fake camera stream: consent, capture, upload, interrupt, resume, deny, offline.

## Failure Tests

All failure flows above.

## Scope correction (2026-11-06, after the review)

Three criteria are not fully met here, and each is stated rather than hidden. AC-03 is recorded by the client, not enforced by the server, which is a question for counsel. AC-04's Staging private-storage half and AC-08, the Staging signed-upload check in the smoke script, move to `FIX-VS-002`: no deployed API has a test actor, there is no delete operation for a proof object, and the sealed R2 variables and the bucket CORS rule are owner actions (OD-DEP-005-05, OD-DEP-007-04). No deployed environment offers upload until the media limits are set (OD-W2-02).

## Out of Scope

- Processing status (FIX-HO-006).
- Result (FIX-HO-007).
- Client-side compression policy beyond what limits require (decided with OD-W2-02).
- Multipart upload for very large video, which would add an SDK and is an owner decision (`platform/storage/README.md`).
- Native capture.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-02 | Media limits | Founder | Final limits |
| OD-W2-07 | Wording of the media, audio and people-in-frame text | Counsel | Release |
| OD-DEP-005-05 | R2 variables on Staging, typed by the owner | Founder (owner action) | The Staging upload check |
| OD-DEP-007-04 | Staging signed-upload smoke (named here by the owner on 2026-11-01) | Closed by this requirement | AC-08 |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge

## Scope correction (founder decision round 4, 2026-11-05)

Preconditions are corrected: the case is a **draft case past the safety check** (FIX-HO-004 runs the server safety check, A-18, before this screen opens), and the Trigger is the homeowner reaching `/diagnose/capture` after that check, not after submitting. The order of the Primary Flow changes: **submit is the last step** of capture (`SubmitDiagnosticCase`, which stays the final record of the check) and replaces step 7's move to status only once the submit is accepted; media can be added only while a case is a draft, which is why submit cannot come first. `RequestMediaUpload` also refuses a safety `deny` (A-18), shown as the server's stop. The submit flow and its idempotency are to be built here (FIX-HO-004 no longer carries them).
