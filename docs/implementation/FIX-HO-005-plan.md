# FIX-HO-005 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-HO-005.md` (Guided video capture and upload; Wave 2, sequence 09 of 20, P0; owner `client/homeowner`) including its dated Scope correction (founder round 4, 2026-11-05). Review tier **STANDARD** (operating model section 3): media bytes stay in component memory and go straight to storage; the app persists nothing in the browser; the tier rises to HIGH if any raw media, link or answer is written to a browser storage area (none is).
**Branch and PR:** `req/FIX-HO-005-capture-upload`, worktree `/Users/nawaz/projects/fixora-ho005`, draft pull request #222, from `main` at `dcece01`.
**Not for release:** the consent purposes, the people-in-frame text, the guidance prompts and the declined-capture sentence are governed placeholders (FD-14, OD-W2-07). The media limits are OD-W2-02 and are not set in any deployed composition. A production composition refuses the placeholders (release gate).

## 1. Check of the requirement against what is built

Done before any plan or code. Each row is a step that cannot work as written, or works only with a stated adaptation.

| # | Requirement says | What is built | Decision |
| --- | --- | --- | --- |
| M1 | Step 1: consent step with "its purpose text from the server" | **No server read returns any consent or capture text.** `GET /me/consents` returns `consent_type`, `scope`, `status` only. | New Diagnosis-owned query `GetCaptureRequirements` (amendment **A-23**, `docs/04-domains/03-diagnosis-ai.md`), the wording as governed data (placeholder, not for release, refused by a production composition). The client holds no consent, people-in-frame or guidance wording. D1. |
| M2 | Step 4: "validate locally against limits the server returned" | **No route returns the media limits.** They exist only inside the application (`runtime.mediaLimits`, `null` while OD-W2-02 is open, so `RequestMediaUpload` answers `DIAGNOSIS_MEDIA_LIMITS_NOT_SET`). | Served by the same A-23 query (`media_limits`, `null` while not set). With `null` the client explains that upload is not available yet and offers nothing: it never invents a limit. D1, D9. |
| M3 | Step 2 / AC-03: the people-in-frame confirmation "is recorded with the case before the first asset" | **No operation records it.** The case has no field for it; a typed record would need a migration (migration `0029` belongs to the DIAG-007 lane). | Recorded by the existing `RecordIntakeAnswer` under a key the A-23 response names (`confirmation_key`), answer `true`. No migration, no new command. **Limit, stated:** the server does not refuse an upload request without it; the order is the client's (A-23 records this; whether the server should enforce it is a counsel question). D2. |
| M4 | Step 6: "request a new link for the same asset" | **`RequestMediaUpload` always creates a new asset;** no operation re-issues a link for an existing asset. | Resume = `AbandonMediaUpload` (A-8) on the unverified asset, then a new request. The abandoned asset is rejected and frees its slot, so the evidence holds one asset (AC-05). An unexpired link may be re-used for the same asset. Written into A-23. D6. |
| M5 | Step 5: "upload straight to storage with the signed link and headers unchanged" | `required_headers` carries `content-length`, which a browser forbids a script to set. The in-memory store (`memory://` links) cannot be reached by a browser at all. | The browser sets `content-length` from the body (the Cloudflare CORS rule already says so, `deploy/cloudflare/README.md`); every other header is sent unchanged. For E2E a test-support loopback storage server (a PUT endpoint over the memory store, with expiry and a refusal switch) replaces `memory://` links; test-only, in `apps/api/src/test-support`. D5, D10. |
| M6 | AC-01: consent "granted by the existing consent operation" and enforced per upload | The server enforces (`DIAGNOSIS_MEDIA_CONSENT_REQUIRED`), but the E2E composition uses a **static consent fake**, not the real ledger. | The E2E composition uses the real consent adapter over Customer & Identity (the production adapter `createMediaConsentAdapter`), so the browser grants through the real operation and the real upload gate reads it. D10. |
| M7 | Step 7: "move to `/diagnose/status` (FIX-HO-006)" | **`/diagnose/status` does not exist** (FIX-HO-006). The submit response carries the safety outcome; a submitted case's outcome cannot be read afterwards (HO-004 residual). | After an accepted submit the screen shows "Sent" with the **server's** notice for the returned outcome, then a link to `/diagnose/status`. A minimal honest placeholder page is added at that route (owned by HO-006, replaced by it). The screen does not auto-navigate, because the outcome would be lost. D4. |
| M8 | Preconditions: the case is "submitted"; trigger after intake | Scope correction: draft case past the safety check; submit last. A person can open `/diagnose/capture?case=` directly, skipping the check of the intake screen. | The capture screen runs the server safety check itself on load (A-18, once per load) before it offers consent or camera; `deny` is the server's stop and the camera never opens. `review` shows the server's wording and continues (neither stop nor all-clear). D3. |
| M9 | Step 8 / AC-08: smoke check writes and deletes an object through a **test actor** on Staging | `scripts/railway/smoke.mjs` is read-only and anonymous by design (header comment: no credential, no mutation). **No test actor exists on any deployed API** (test actors are `apps/api/src/test-support`, excluded from the build); there is no delete operation for an object; the R2 key is a sealed owner variable. | **Not built; hand-off.** See section 8. The smoke is unchanged. AC-08 is not met. |
| M10 | Security: `connect-src` allows the storage origin only | The CSP knows the API and provider origins only; `Permissions-Policy` is `camera=(), microphone=()`, which blocks `getUserMedia` outright. | `Permissions-Policy` becomes `camera=(self), microphone=(self), geolocation=()`; an optional public key `PUBLIC_STORAGE_ORIGIN` adds exactly one origin to `connect-src` (nothing else; no wildcard). Deployed value is a hand-off. D8. |
| M11 | "Submit is the last step"; "no minimum" | The submit refuses unverified assets (`DIAGNOSIS_MEDIA_UNVERIFIED`); how much verified evidence a case needs is open (OD-DIAG-002-02, no minimum). | The client enforces no minimum. "Send" is available whenever no asset is unfinished; with no asset the screen says that nothing was added. Stated as an open question for the lead. D4. |
| M12 | Media type | `MediaRecorder` yields `video/webm;codecs=...`; the server accepts a bare `type/subtype`. Production allowed types are not decided (OD-W2-02). | The client sends the part before `;` and checks it against the server's list; if the device's type is not in the list, the file is refused locally with the list shown. No type is assumed. |

Nothing above needs a founder, legal, vendor, spend or ADR decision; M1 to M3 are the delegated-amendment kind (A-17 precedent). M9 needs the owner (section 8).

## 2. Decisions

| ID | Decision |
| --- | --- |
| D1 | **A-23 `GetCaptureRequirements`** (`GET /api/v1/diagnostics/{id}/capture-requirements`, permission `diagnostic.read`): `media_limits` (or `null`), `consents[]` (purpose text per consent type), `people_in_frame` (`confirmation_key`, `text`), `declined_notice`, `guidance[]`, with `release_status`. Governed data like the intake set; placeholder refused by `assertReleaseCaptureWording` when `release: true`. No migration, no event, no new command. |
| D2 | **People-in-frame** recorded as intake answer `true` under `confirmation_key` through `recordIntakeAnswer` (one intent per payload at the case version). Read back from `intake_answers` on reload, so it is not asked twice. |
| D3 | **Order on `/diagnose/capture?case=`:** load case, capture requirements, question set (for the server's outcome wording) and effective consents; if the case is not `DRAFT` show the not-open view; run the server safety check (A-18); then consent, then people-in-frame, then capture/choose files with upload, then Send. Each step is derived from server data where it can be (consent from `getEffectiveConsent`, confirmation from the case, assets from `case.media`), so a reload resumes. |
| D4 | **Submit** (`submitDiagnosticCase`, intent per case and version) is the last action. A refused submit (`DIAGNOSIS_MEDIA_UNVERIFIED`, policy unavailable, conflict) keeps the screen and offers retry. The accepted result is shown through the existing `outcomeView` with the server's notice for the returned outcome; `review` has no success styling and no stop styling; no wording of the client names the safety answers as assessed. |
| D5 | **Upload** is `PUT` with the signed URL and the server's `required_headers` except the forbidden `content-length`; `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, no `Authorization`. A link is used only before its `expires_at` by the local clock; 412 (object exists, the store refuses overwrite) means a previous attempt landed and goes to confirm. The link is a credential: held in a local variable of the attempt, never stored, logged, reported, put in an error message or a URL, and dropped when the attempt ends. |
| D6 | **Attempts are bounded and never loop.** Per local file: at most 4 sends, at most `MAX_EXPIRIES` (2) links that end before use (by the local clock or refused as expired; the second fails the file with `attempts_exhausted`, so a device clock ahead of the server cannot ask for links for ever), and at most 3 re-reads after a version conflict; a retry that follows a failure or an expired link first abandons the old asset (best effort; a failed abandon is retried before the next request and the asset stays visible as "not finished"), then requests a new one with a **new** idempotency key. A `mismatch` (confirm answers the rejection) is a failed attempt, never "received". After the last attempt the file shows the failed state with "ask for help" (the support page, a placeholder until Operations). Retry is by the person's press; there is no timer. |
| D7 | **Client media states** (Client Standard section 16) kept apart from capture state: capture `idle, requesting, live, recording, denied, unavailable`; media `SELECTED_OR_CAPTURED, VALIDATING, UPLOAD_AUTHORIZED, UPLOADING, UPLOADED, FAILED, REMOVED`; `PROCESSING`/`READY` are the server's and show only as "received" until FIX-HO-006. `UPLOADED` is shown only after `ConfirmMediaUpload` succeeds (verified). Pure state machine with a transition table and tests. |
| D8 | **Camera and audio.** `getUserMedia` is called only from a button press, in context. Video capture asks for video only. Narration is a separate audio recording asked for only after the `audio_narration` consent is granted, uploaded with purpose `diagnostic_audio`. Denied or unavailable camera: an explanation and file selection (`<input type=file accept=...>` from the server's allowed types), progress kept (AC-09). Streams are stopped when recording ends and on unmount. Recording type comes from `MediaRecorder.isTypeSupported` over the server's list; none supported means file selection only. |
| D9 | **Limits.** `validateAsset(type, size, count, limits)` is pure: type in the list, size at most `max_size_bytes`, count below `max_assets_per_case`. `max_duration_seconds` stops a recording at that duration when set (a timer, not a bound on a test). `media_limits === null`: capture and file choice are not offered; the screen says upload is not available yet; this is the real state of every deployed environment until OD-W2-02. |
| D10 | **E2E support** (test-only, `apps/api/src/test-support`): the E2E composition uses the real media-consent adapter, E2E limits (`video/webm`, `audio/webm`, `image/jpeg`, `image/png`, small sizes: test data, not a decision), and a loopback storage server on `E2E_STORAGE_PORT` (default 4312) that implements the signed PUT over the memory store (checks method, `content-type`, `if-none-match`, size, and the link's expiry; CORS like the bucket rule; an expired or refused link answers 403 **without** CORS headers, like R2). Control endpoints: `POST /storage/expire-links`, `POST /storage/refuse` (next N uploads), `GET /storage/objects` (count and sizes, never keys). |
| D11 | **Reporting.** Funnel events (names only; state is a closed code): `capture_consent_granted`, `capture_permission_denied`, `upload_started`, `upload_retried`, `upload_confirmed`, `upload_failed` (state = a closed reason), `capture_submitted`. No key, link, file name, answer or case id. The reporter already drops unknown fields. |
| D12 | **No browser storage** of media, links, answers or consent. Blobs live in component state and are released on unmount or removal. `Cache-Control: no-store` unchanged. |
| D13 | **Shared files touched, minimum:** `routes.ts` (status + capture routes), `reporting.ts` (events), `security-headers.ts`, `public-config.ts`, `server-settings.ts`, `settings.ts`, `proxy.ts` (storage origin), `diagnose-screens.tsx` (`CapturePage`), `README.md` (a section), contracts (generated), `tests/e2e/src/harness/*` (storage control). No migration. No event. No ADR. |
| D14 | **Files wait on the device until the case is sent** (2026-12-27, asked for by the part-owner while testing). A chosen or recorded file stays in the memory of the page as "Ready to send": the person opens it, turns or crops a photo, exchanges it or removes it. "Send my case" uploads every waiting file and then submits (amends the upload moment of D3); "Upload now" sends them ahead. A send stops when a file does not arrive or is removed on its way, and a removal that came too late is shown again as received, never sent unseen. No file is taken in while a send runs, and a running recording holds the send back. The browser asks before a page with unsent files is closed. D12 holds: nothing is stored in the browser. A received file stays evidence and cannot be changed. For playback the capture page alone adds `media-src 'self' blob:` to its policy; `lib/capture/preview.ts` is the only maker of object URLs and revokes each one. |

## 3. Acceptance mapping (how each is proved)

| AC | Proof |
| --- | --- |
| AC-01 consent required, withdrawal blocks | Server: integration test (request refused `DIAGNOSIS_MEDIA_CONSENT_REQUIRED` before grant and after withdraw; allowed after grant, through the real Identity ledger via the generated client). Client: unit (consent gating) and E2E (grant in the browser, then withdraw through the API, the next upload shows the consent step again). |
| AC-02 audio only after narration consent | Unit (`getUserMedia` constraints never contain audio before the consent; narration controls absent); integration (audio request refused without `audio_narration`). |
| AC-03 people confirmation recorded by the client before the first asset, not enforced by the server | The screen offers capture only once the answer is on the case (unit `currentStep`, E2E: answer present in `intake_answers` before the first upload request). Server enforcement: **not built** (M3, A-23). |
| AC-04 video end to end | E2E with a fake camera stream: recorded video stored in the loopback store, case shows a verified asset. Staging private-storage half: **hand-off** (M9). |
| AC-05 interruption resumes without duplicates | Unit (resume logic) and E2E (storage refused once, retry, one verified asset; server shows no unfinished asset). |
| AC-06 mismatch retried, never received | Unit and integration (mismatch rejected asset; second attempt succeeds). |
| AC-07 no link, key or media in log, event or URL | Real reporter and real logger positive controls; E2E request, console and URL scan; source scan. |
| AC-08 Staging smoke | **Not met; hand-off** (M9). |
| AC-09 camera denied offers files | Unit and E2E (permission denied by the browser context, file input works). |
| AC-10 accessibility | axe on every screen in E2E; labels, focus, status announcements. |

## 4. Break-by-hand plan

Each is broken once after the commit, the test watched failing, restored with `git checkout`, and recorded in section 9: (a) submit last and once; (b) no link reuse after expiry; (c) consent before capture; (d) no link or media in a log, URL or report.

## 5. Plan critique (fresh pass before code)

1. *Is A-23 more than the minimum?* It is one query and a governed value; the alternative (wording in the client) breaks "text from the server" and FD-14. Kept.
2. *People-in-frame as an intake answer counts as an answer.* The safety input counts answers (A-18); one more answer changes a count the policy may read. Accepted: no policy is active and the count is not a decision input yet; noted for FIX-DIAG-007.
3. *Abandon-then-request for resume costs a request.* Correctness (no expired link reused, no duplicate evidence) outweighs it.
4. *The link must never reach a log.* The only code that holds it is the attempt function; errors are built from a closed code, never from the thrown value's message (a fetch error message can contain the URL). Tested by a throwing fetch whose message contains the link.
5. *Opaque failures.* A refused or expired link answers 403 without CORS headers, so the browser throws a generic `TypeError`; the client cannot tell offline from expired. The rule (new link after two failures on one link or at expiry) handles both.
6. *Clock skew.* The link's expiry is the server's timestamp compared with the local clock; a skewed clock could reuse an expired link once; the second failure forces a new link. Bounded.
7. *Dead ends.* Every failed state has a visible message and the support path; no automatic loop exists.
8. *Hidden coupling to the other lanes.* This lane touches `domains/diagnosis-ai` (queries, settings, application entry, manifest, one value object), `contracts/**`, `packages/api-client/src/generated/**`; the DIAG-007 lane's migration `0029` and orchestrator do not overlap with these lines but share `application.ts` and the OpenAPI file: merge conflicts are text-only.

## 6. Files

New: `domains/diagnosis-ai/src/domain/value-objects/capture-requirements.ts` (+ test), `apps/api/src/test-support/e2e-storage.ts`, `apps/api/src/ho-005-capture.integration.test.ts`, `apps/homeowner/src/lib/capture/*` (limits, media-state, uploader, flow, camera, steps and their tests, source scan), `apps/homeowner/src/components/capture/*`, `apps/homeowner/src/app/diagnose/status/page.tsx`, `tests/e2e/src/specs/ho-005-capture.spec.ts`. Changed: Diagnosis settings, queries, application entry, manifest and dto; the capture route; OpenAPI and its generated copies; the spec amendment A-23; the E2E composition (real consent adapter, loopback storage, limits) and harness (storage controls, ports, Chromium fake-device flags); the homeowner config, headers, proxy, routes, reporting; `Permissions-Policy` assertion of `ho-001-journeys.spec.ts`; the capture placeholder removed from the HO-004 views and its E2E line updated.

## 7. Changes of this lane that touch other work

- Amendment **A-23** (renumbered from A-19 at the coordinator's request; FIX-DIAG-007 holds A-19 to A-22). One query `GetCaptureRequirements`, one governed value `captureWording`; no migration, no event, no command.
- `Permissions-Policy` changes for every page of the app (camera and microphone to `self`); a prompt appears only when `getUserMedia` is called from a press.

## 8. Hand-offs and what is not done

- **AC-08 and Primary Flow step 8 (Staging signed-upload smoke): not built.** The smoke is anonymous and read-only by design, no deployed API has a test actor (test actors exist only under `apps/api/src/test-support`, excluded from the build), there is no delete operation for a stored object, and the proof needs the sealed R2 variables. To close it the owner would have to decide and do: (1) how a smoke actor exists on Staging (a dedicated registered account with a credential held by the engineering lead, or a route; either is a credential or a new deployed surface); (2) set the sealed `R2_*` variables on Staging (OD-DEP-005-05) and the CORS rule via `r2.mjs apply`; (3) set `PUBLIC_STORAGE_ORIGIN` on `homeowner-web` (the R2 S3 endpoint origin) and the Diagnosis media limits (OD-W2-02), without which no deployed environment offers upload; (4) agree how the proof object is deleted (a lifecycle rule under the fixed proof prefix, or a delete the smoke performs with the key). Then the smoke gains the check. No Railway, Staging or Development action was taken.
- **AC-04 Staging half** (private storage on Staging) waits on the same items.
- **Server enforcement of the people-in-frame order** is not built (A-23 states it): counsel question.
- **Minimum evidence before send** is not enforced (OD-DIAG-002-02 open): a case may be sent with no asset.
- The safety answers are not policy input; no screen says they were assessed.

## 9. Break-by-hand record

Each rule was broken once by hand after the code was committed, the tests run, and the file restored with `git checkout`.

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 9.1 | Submit last and once | `steps.ts`: `canSubmit` no longer refuses while submitting or after a send | 1 test failed (refused offline, while a send runs, and after one was accepted). Restored. |
| 9.2 | Consent before capture | `steps.ts`: the consent step removed from `currentStep` | 3 tests failed. Restored. |
| 9.3 | No link reuse after expiry | The expiry check removed from the flow **and** the uploader | 2 tests failed (flow: never reuses an expired link; uploader: never sends on an expired link). Restored. Broken in the flow alone, all 50 tests passed, because the uploader refuses an expired link on its own: the rule has two guards and the second one is what the uploader test proves. |
| 9.4 | No media or link in a log | `flow.ts`: `console.info(link url)` added before the send | 2 tests failed (the flow writes to no console; the source scan for logging). Restored. |

The reporter control: a report whose state is the link is dropped by the real `createReporter` (test in `flow.test.ts`), so a link put into a report would never leave, and a console write is what the break exercises.

## 10. Review fixes (STANDARD review at 84b1d25, no blocker)

| Item | Outcome |
| --- | --- |
| M-1 concurrent uploads collide on the case version | Done. `createCaptureFlow` keeps one promise chain per case, so uploads of one case run one at a time; a `conflict` on a request or a confirmation is a re-read and a retry with a new key (at most 3, then a retryable failure). Unit tests (no overlap, conflict, a conflict that never clears) and an E2E test selecting two files together (two requests, two verified assets, no unfinished). |
| M-2 withdrawal must stop what is in flight | Done. A withdrawal blocks new files, stops the recorders and streams, cancels (abort the send) and discards every non-uploaded item, then withdraws; a failed withdrawal unblocks. `addBlob` refuses when the step is not `capture`. Unit tests (cancel during a send, cancel while queued) and E2E tests during a recording and during an upload. **Limit:** `ConfirmMediaUpload` is unchanged, so a link issued before the withdrawal can still complete; stated in A-23, server check handed to FIX-DIAG-008. |
| M-3 bound the expired-link path | Done (D6 corrected above). `MAX_EXPIRIES = 2`, counted in the pre-send check and in the `expired` outcome. Unit test with a clock ahead of the server (2 requests, 2 abandons, no send). |
| M-4 a case sent with no evidence | Done. Send stays available; with no verified asset it needs an explicit confirmation of the server's `no_evidence_notice` (placeholder, not for release, part of A-23, OpenAPI, tests). The server rule stays OD-DIAG-002-02; founder round 5 (a reviewer's written result needs at least one verified asset and no upload in progress) is recorded in A-23 and is not built here. |
| m-2 | Done. `Permissions-Policy` allows camera and microphone to `self` on `/diagnose/capture` only; every other path keeps `camera=()`; unit and E2E tests. |
| m-3 | Done. With limits set and no `PUBLIC_STORAGE_ORIGIN` the screen shows the unavailable view (unit test of `currentStep`). Deploy checklist line in the app README. |
| m-5 | Done. The count of a multi-file selection reads one list updated at once (E2E: a selection larger than the limit takes exactly the room left and refuses the rest). |
| m-6 | Done. The XHR timeout is the time the link has left, the one upload setting there is (the server's link lifetime); no value of the client's own. |
| m-7 | Done. `run()` while a run is pending joins it (unit test). |
| AC-03 wording | Corrected: recorded by the client, not enforced by the server. |
| m-1 | Recorded, hand-off: a submit-time server check of the people-in-frame confirmation, for counsel's answer (OD-W2-07). |
| m-8 | Recorded: the release gate trusts the `GOVERNED` label; it cannot tell approved wording from wording someone labelled approved. |
| m-9 | Recorded: the matcher test emulates Next's matcher with a plain regular expression; a browser check of the real routes is the proof. |
| m-10 | Recorded: the Chromium fake-device flags apply to every E2E spec, not only this one. |
| Idempotency record | Recorded, hand-off to FIX-DATA or FIX-SEC: the HTTP idempotency record keeps the response of an upload request, signed URL included, for 30 days (FD-14). The link is a credential; its retention there should be shortened or the URL left out of the stored response. |

### Break-by-hand record, review fixes

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 9.5 | Uploads of one case run one at a time (M-1) | `enqueue` runs the work at once | 2 tests failed (no overlap; the queued cancel). Restored. |
| 9.6 | Withdrawal stops an upload (M-2) | `cancel()` does nothing | 2 tests failed (send aborted; queued cancel). Restored. |
| 9.7 | Expired links are bounded (M-3) | the bound raised by 100 | 1 test failed (clock ahead of the server). Restored. |

## 11. Re-review fixes (at 433fda7)

| Item | Outcome |
| --- | --- |
| N-1 (blocker) the camera was blocked on the main path | Done. `Permissions-Policy` belongs to the loaded document, and the only route into `/diagnose/capture` was a `Link` (a soft navigation), so the document kept `camera=()` until a reload. The link is now a plain `<a href>`. I searched every route in: the only reference is that link (`outcome.kind` views of the intake screen); no router push or replace goes to the capture path. New E2E: intake screen, click the link, open the camera, with no `goto` and no reload. Every earlier E2E used `page.goto`, which is why it was missed. |
| N-2 | Done. Only the code `VERSION_CONFLICT` is a re-read; `DIAGNOSIS_CASE_NOT_EDITABLE` (409) on a request or a confirmation ends at once with "this case can no longer take files". Unit tests for both calls and a view test for the message. |
| N-3 | Done. Every `cancelled` exit pushes the held asset to the abandon list and flushes it. Unit test: a cancel while the upload request is in flight frees the asset the late answer creates and sends nothing. |
| N-4 | Done. The splice in the abandon flush is guarded. |
| N-5 | Done. A withdrawal that succeeds but whose consent read fails shows a retryable state (retry reads the consents again). A failed withdrawal has **already discarded** the unfinished items and unblocked the screen: the person may add files again, and what was in flight is gone. |
| m-6 note | A stalled send can hold the case queue for as long as the link has left (the timeout is the link's remaining time). A Remove control now exists on a file being sent: it cancels the send and frees the asset. |
| Worker test | `apps/worker/src/retention-deferred.test.ts`: the one test with the cold dynamic import has an explicit 30 s timeout and a one-line comment. Nothing else changed there. |

### Break-by-hand record, re-review

| # | Rule | Break | Result |
| --- | --- | --- | --- |
| 9.8 | The way into capture is a hard navigation (N-1) | The plain link restored to a `Link` | The new E2E failed (the viewfinder never appeared). Restored. |

## 12. Completion

Independent STANDARD review at `84b1d25` (no blocker, 4 major, 10 minor) and re-review at `433fda7` (a new blocker, N-1: the review's own suggestion to limit the camera permission to the capture path blocked the camera on the main route in, and 2 major). The last round, ending at `d9830d8`, was read by the lead, not re-reviewed; N-1 is proved by an E2E that clicks through from intake and failed when broken by hand. Battery at `d9830d8`: all 16 steps exit 0; CI green on the same commit. The commit after it adds only this record and the requirement status.

AC-03, AC-04 and AC-08 stay unticked, as the requirement's dated Scope correction states. No real-device browser check was run.

**After merge:** no migration, no new Railway variable. Smoke on Development and Staging once main CI has finished and the deploy is done. A deployed environment offers no upload until OD-W2-02 and `PUBLIC_STORAGE_ORIGIN` are set.
