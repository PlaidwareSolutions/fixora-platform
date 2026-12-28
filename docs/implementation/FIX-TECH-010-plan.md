# FIX-TECH-010 - Phase 1 Plan and Implementation Record (technician: evidence capture and upload)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-010.md` (Wave 5, sequence 11 of 23, P1; owner platform (client); app `apps/technician`). Review tier: **HIGH** for the server read of D-3 (a contract change to `GetCompletionEvidence`) and the storage path, **STANDARD** for the screen.
**Branch / worktree:** `req/FIX-TECH-010-evidence-capture`, `/Users/nawaz/projects/fixora-wt-tech010`, from `origin/main` at `b87e7eba`.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set.
**Server, contract, migration, permission, event:** two additive fields on an existing read (D-3): `can_add_evidence` and `evidence_limits` on `CompletionEvidenceListResponse` (`GET /api/v1/technician/work-orders/{workOrderId}/evidence`, `getCompletionEvidence`). No route, operation, permission, policy, event, migration or state is added. The E2E composition gains the object store and E2E evidence limits for Service Execution (test-only).

## 1. Understanding

The assigned technician adds photos to the work order on `/jobs/:id/evidence`, each labelled as before, after, scope-change or completion evidence. A photo is not evidence until the server attaches it: the screen asks Fixora for an upload slot, sends the photo straight to private storage with the short signed link, then asks Fixora to attach it; Fixora checks the stored object and only then lists it as attached. The server side exists (FIX-SVC-002 D-17, proved over HTTP by FIX-SVC-005). The read of it does not say whether evidence may be added now or what files Fixora takes (F6), and D-3 adds that.

### 1.1 Facts from the code (base `b87e7eba`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **Step 1, `requestCompletionEvidenceUpload`:** `POST /technician/work-orders/{id}/evidence`, body exactly `{evidence_kind, content_type, size_bytes}` (`EvidenceUploadRequest`: kind one of `BEFORE`, `AFTER`, `SCOPE_CHANGE`, `COMPLETION`; type 3..255 characters; size an integer of at least 1), `Idempotency-Key` required, **no `expected_version`**, permission `technician.work-order.record`. Answer 201 `WorkOrderCommandResponse` with `evidence` (metadata) and `upload` (`method` PUT, `upload_url`, `expires_at`, `required_headers`). **Check order:** actor and live assignment (one 403), kind, type, size (400 naming the field), limits unset (`SERVICE_EVIDENCE_LIMITS_NOT_SET`), no store (503 `SERVICE_STORAGE_UNAVAILABLE`), type or size outside the limits (`SERVICE_EVIDENCE_LIMIT_EXCEEDED`), then `prepareEvidence` (state, `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`) | `evidence-commands.ts` `requestCompletionEvidenceUpload`; `routes/service-execution.ts`; `openapi.yaml` | The screen sends the file's own type and size and nothing else |
| F2 | **One unconfirmed slot per work order:** a new request abandons (`REJECTED`) every earlier `PENDING_UPLOAD` row of the work order. The route makes a fresh evidence id per handler run, so a request with a new key is a new slot; an HTTP replay (same key and body) returns the stored answer, **signed link included** (FIX-SVC-002 review m3 (b); FIX-HO-005 hand-off on the idempotency record) | `evidence-commands.ts`; `FIX-SVC-002-plan.md` D-17, m3 | Photos go one at a time. A retry after a lost answer may ask again with a new key: the old slot is abandoned, nothing is attached twice |
| F3 | **Step 2, `attachCompletionEvidence`:** `POST .../evidence/{evidenceId}/attach`, empty body, key required. The server inspects the stored object: missing is `SERVICE_EVIDENCE_NOT_UPLOADED`, a different size or type is `SERVICE_EVIDENCE_MISMATCH` (fields named), a slot no longer pending is `SERVICE_EVIDENCE_NOT_PENDING`, a store that cannot answer is 503. An `UPLOADED` row answers 200 unchanged, so **attach is idempotent in the domain**, whatever the key | `attachCompletionEvidence` | Re-attaching is safe: "Check with Fixora" on a pending slot sends attach again and cannot attach twice |
| F4 | **The state rule** is `CHILD_WRITE_STATES.evidence`: `ARRIVED`, `IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED`, `CUSTOMER_REJECTED`. Both steps run it (`prepareEvidence` in the first, `requireChildWriteState` in the second); only the work order's own technician passes `prepareEvidence` | `transitions.ts`, `child-writes.ts` | D-3 computes `can_add_evidence` by running `prepareEvidence` itself (lesson 7) |
| F5 | **Limits** are configuration (`SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES`, `SERVICE_EVIDENCE_MAX_SIZE_BYTES`, both or neither), OD-SVC-001-01 decided: JPEG, PNG, HEIC, 20,971,520 bytes, set on `fixora-api` in Development and Staging. With them unset `runtime.evidenceLimits` is `null` and no link is issued | `apps/api/src/config.ts`; `FIX-SVC-002-plan.md` D-17 | D-3 states them (or `null`); the screen holds no type or size of its own |
| F6 | **`GetCompletionEvidence`** answers `{work_order_id, evidence[]}`: metadata only (id, kind, type, size, `processing_status` of `PENDING_UPLOAD`, `UPLOADED` or `REJECTED`, `uploaded_at`, version), every row, never the key or the bucket; the household is refused; staff reach no route of it. No statement of what the commands accept and no limits | `queries.ts`; `CompletionEvidenceListResponse` | D-3 |
| F7 | **No read link exists** for work-order evidence: who may view it is undecided (OD-W5-10 keeps the homeowner's view separate; FIX-SVC-002 m3) | `evidence-commands.ts` | The screen lists what is attached but cannot show the photo itself (gap G-TECH-010-1) |
| F8 | **The E2E composition** composes Service Execution with no store and no limits ("nothing configured"), so every upload request there is `SERVICE_EVIDENCE_LIMITS_NOT_SET`. The loopback storage of FIX-HO-005 D10 (`e2e-storage.ts`, CORS for every app origin of `E2E_WEB_ORIGIN`, the technician's included) already runs for Diagnosis and Supply | `test-support/e2e-server.ts`, `e2e-storage.ts`, `harness/servers.ts` | The E2E composition passes `storage.store` and E2E limits (test data) to Service Execution; the technician app gets `PUBLIC_STORAGE_ORIGIN` under test |
| F9 | **The technician app** has no storage origin in its CSP (`connect-src` is self, the API and the sign-in provider), no uploader, no service worker, and `Permissions-Policy: camera=()` | `lib/security-headers.ts`, `lib/public-config.ts` | D-6 and D-7 |
| F10 | **No event** is published by either step; `CompletionEvidence` moves are handed over as transition records and audited (`work-order.evidence.request`, `work-order.evidence.attach`) | `evidence-commands.ts` | The screen promises nothing beyond "Fixora confirmed it" |

### 1.2 Decisions the requirement depends on (Wave 5 register)

- **OD-SVC-001-01 (decided 2026-11-23):** photos only (JPEG, PNG, HEIC), 20 MB each, as configuration. The screen reads them from the server (D-3) and never names a number or a type in code.
- **OD-SVC-002-01 (open, blocks nothing; placeholder: no total):** no count is applied by the server or the screen. The one structural guard (one unconfirmed upload per work order) is why photos go one at a time.
- **OD-W5-08 (decided B; the list's content has not arrived):** which evidence completion needs is the governed list's, read by `CompleteWork` (FIX-TECH-012). This screen states no minimum and never says that the evidence is enough.
- **OD-W5-10 (decided A):** evidence shown to the homeowner is a separate privacy decision; nothing here changes what the homeowner sees.
- **OD-W5-11 (decided A):** nothing is deleted; an abandoned slot keeps its `REJECTED` row. The screen offers no delete.
- **OD-W5-12 (decided A):** evidence metadata may queue offline only through the queue of FIX-TECH-016 (out of scope). Here nothing is queued; local job data clears at sign-out, and this screen keeps none on the device at all (D-5).

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route and entry | `/jobs/[requestId]/evidence`, built only by a UUID-guarded `evidencePath`. **Entry:** "Photos of this job" on the scope screen, drawn after the parts link and, like it, not while a send or re-read is in flight. **Links out:** the scope and parts screens of the same job and My jobs, below everything, only while nothing is in flight | A link from My jobs (not asked) |
| D-2 | Finding the work order | FIX-TECH-007's `findWorkOrder`, unchanged, then the evidence read. **Not polled:** only this person's sends change the list; "Read the photos again" re-reads by hand | Polling |
| D-3 | **Server: what the evidence read states (HIGH look)** | `CompletionEvidenceListResponse` gains two required fields. **`can_add_evidence`:** a new pure function `evidenceWriteOptions(workOrder)` beside `installedPartWriteOptions` runs `prepareEvidence` ITSELF on a would-be photo for the work order's own technician; only `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` answers false, anything else is a defect and propagates. True only for a technician viewer; staff false (as the sibling reads). It covers both steps, since attach runs the same state rule. **`evidence_limits`:** `{allowed_content_types, max_size_bytes}` from the environment's configuration, stated only when the upload request could issue a link: null while the limits are unset or no object store is composed (review m1: `issuableEvidenceLimits`, the command's own two configuration steps in its order; the FIX-HO-005 A-23 `media_limits` precedent). Not a rule of the read: the commands' answers stay final. The household is still refused | A new route (option B: the read exists and is the evidence read); limits in the technician app's configuration (option C: two copies of one value); the client trying a request to learn the state (option D: a request abandons the open slot) |
| D-4 | The capture | **Two controls**, both `<input type="file">` with `accept` from the server's `allowed_content_types` and no `multiple`: "Take a photo" (`capture="environment"`: the device's own camera, opened only by the person's tap) and "Choose a photo from this device". **Camera permission:** the page calls no camera interface itself and asks nothing at load; the device asks when the camera opens. When the camera returns no photo (the `cancel` event or an empty choice) the screen says "No photo was taken. If the camera is blocked for this app, allow it in the device settings, or choose a photo from this device instead." and keeps everything else (Client Experience Standard section 17). **Kind:** a required choice of the contract's four kinds, in plain words ("Before work", "After work", "Scope change", "Completion"), pinned to the contract's enum. **No compression or resizing:** the photo is sent as the device made it (Technician App Specification section 18: only when evidence requirements allow, and OD-W5-08's list has not said so). **No preview:** the CSP allows no `blob:` image and the screen shows the photo's type and size only (gap G-TECH-010-1 covers viewing) | `getUserMedia` with a live view (re-encodes the photo, needs `camera=(self)`); client resizing |
| D-5 | **The upload and its recovery (the pure rules in `lib/evidence.ts`: `nextStep`, `problemOf`, `slotOf`, `isAttached`, `localRefusal`; the step loop `run` in `components/evidence.tsx`)** | The media states of Client Experience Standard section 16 with `CAPTURED_LOCAL`: `captured` (on this page, not evidence) -> (the server-stated type and size checked on the device, review m2) -> `requesting` -> `uploading` (progress) -> `attaching` -> the server's attach answer. **What is shown from what (review n7):** the notice "Fixora confirmed the photo is attached" comes from the attach answer, and only when that answer holds this slot as attached (`isAttached`, review n6); "Photo attached. Fixora confirmed it. It is listed under Photos on this job" and the list row come only from the re-read that lists the slot as attached; while the re-read runs the notice says the list is being read again, and if it fails or does not list the slot the notice says the list does not show it yet. **Leaving the screen (review m3)** abandons the attempt: the upload is aborted and no further step, attach or report runs; an attach already sent before leaving may still complete at Fixora. **One work order (review m4):** an attempt carries the work order it was started on; a run refuses another, and a read naming another work order drops the attempt with a notice. Every step answers into one closed outcome by code (section 3). **"Try again" is one step chosen by `nextStep`:** attach again when the photo reached storage (`stored` or 412 `exists`) and the attach failed retryably or unknowably; send the photo again on the held link when it has not expired by the device clock and has failed at most once; otherwise ask for a new slot (a new key; the server abandons the old one). Nothing runs by itself: every try is a tap. **Metadata is never lost:** the photo, its kind and the server's evidence id stay on the page through every failure until it is attached or the person removes it. **The link** lives in a ref of the running attempt only: never in state shown on the page, a URL, a log, a report, browser storage or an error message (the thrown value of a failed send is never read) | A persisted intent (the photo cannot be kept on the device, and a stored key would replay a stored link) |
| D-6 | Storage origin and CSP | Optional `PUBLIC_STORAGE_ORIGIN` in the technician public section and settings (https; http only on loopback in development; review m5: a plain host and nothing after the origin), added alone to `connect-src` (the FIX-CON-005 D-10 copy). With it unset the screen offers no capture and says that photo upload is not available in this app yet. `Permissions-Policy` stays `camera=()`, since the page never calls a camera interface. The uploader (`putObject`, `xhrTransport`) is copied from the contractor app as FIX-CON-005 copied it; no shared package is changed | A shared upload package (a larger change than this row) |
| D-7 | Offline | Not queued (OD-W5-12 A; FIX-TECH-016). A tap while the device says it is offline sends nothing ("You are offline, so nothing was sent. The photo stays on this page"). A send that fails in flight keeps the photo for "Try again" | A queue |
| D-8 | Server-held list | "Photos on this job" lists, from the read and in its order: attached photos (`UPLOADED`: kind, type, size, attached time in UTC with the label, "Attached. Fixora confirmed it."); the one open slot (`PENDING_UPLOAD`: "Started, not confirmed by Fixora. It is not evidence yet."), with "Check with Fixora" (attach) offered only when `can_add_evidence` is true and no photo of this page is in flight; and slots that were not attached (`REJECTED`: "Not attached"). Nothing is hidden or rewritten. With no row: "No photos are attached to this job." | Hiding abandoned slots |
| D-9 | Copy and completability | "Attached" is said only after the server's attach answer confirmed this slot, and the list row and "listed" only from the re-read (D-5, review n7). Every unknown outcome says "may or may not". The screen never says the photos are enough to complete, never names a minimum, never says who will see them (OD-W5-10) | |
| D-10 | Accessibility and selectors | Its own polite live region `evidence-live`; the result takes focus; headings per region; links in a labelled `nav`; labelled controls with descriptions; the kind choice is a `fieldset` of radio buttons with a legend and its own problem; progress as text ("Sending the photo: 40%") and a `progress` element with a label; axe on every state of both browser specs | |

None of D-1 to D-10 is a Constitution section 31 trigger. D-3 is two additive fields on an existing read under an existing permission inside one domain (the FIX-TECH-007 and FIX-TECH-011 D-3 precedent: no ADR), with contract, tests and pins.

## 3. The outcome table (`problemOf` in `lib/evidence.ts`)

| Step and answer | Outcome | Copy (gist) | Try again does |
| --- | --- | --- | --- |
| request 201 | link held | "Sending the photo" | |
| (on the device, before any request: type not in the server's list, or size above its largest; review m2) | `file_refused`, local | "Fixora does not take this file", "Nothing was sent", with the server's types and size | nothing; choose another photo |
| request 400 | `not_accepted` | "Fixora did not accept this file" (the fields named in plain words) | nothing; choose another photo |
| request `SERVICE_EVIDENCE_LIMITS_NOT_SET` | `not_set_up` | "Fixora is not taking photos yet" | nothing |
| request `SERVICE_EVIDENCE_LIMIT_EXCEEDED` | `too_large_or_type` | "Fixora does not take this file", with the server's types and size | nothing; choose another photo |
| `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` (either step) | `not_now` | "Photos cannot be added to this job right now"; the list is read again | nothing |
| 403, 404 (either step) | `forbidden` | "Fixora did not let you add this photo" | nothing |
| attach `SERVICE_EVIDENCE_NOT_UPLOADED` | `not_stored` | "The photo did not reach Fixora" | send again (or a new slot) |
| attach `SERVICE_EVIDENCE_MISMATCH`, `SERVICE_EVIDENCE_NOT_PENDING`, `SERVICE_COMPLETION_EVIDENCE_NOT_FOUND` | `start_over` | "This upload cannot be finished" | a new slot |
| 503 `SERVICE_STORAGE_UNAVAILABLE`, unavailable, rate limited, session expired | `not_taken` | "Fixora could not take it right now. It is not attached" | the same step |
| timeout, offline in flight, in progress, unreadable, `DATABASE_COMMIT_UNKNOWN` | `unknown` | "We could not confirm whether the photo was attached" | the same step (attach is idempotent; a new request abandons the old slot) |
| storage PUT 2xx or 412 | stored | then attach | |
| storage PUT expired by the clock, refused, network | `upload_failed` | "The photo could not be sent to storage" | per D-5 |
| (offline at the tap) | `offline` | "You are offline, so nothing was sent" | |
| anything else | `failed` | unknown, with the support reference | the same step |

## 4. Completability (rule 7)

| Server state (as the screen reads it) | What the screen shows and offers |
| --- | --- |
| No work order of the job in the person's lists | "Fixora lists no work order of this job for you, so no photo can be added here." + Read again + links |
| `can_add_evidence` false | The list (read-only) + "Fixora does not offer adding photos to this job right now. The scope screen shows where the job stands." A photo already on the page stays shown, unsent |
| `evidence_limits` null (no limits, or no object store: review m1), or no storage origin in the app | The list + "Photo upload is not available yet." No capture control and no "Check with Fixora" |
| `can_add_evidence` true with limits and a storage origin | The capture controls, the kind choice, the list with "Check with Fixora" on an open slot |
| Completed, assignment ended, suspended, foreign, unknown | The one neutral refusal: "The photos of this job are not available to you." + Read again + links (the read answers 403 alike) |
| An outage | The error state with the support reference and "Try again"; on a background re-read, the last view with a notice |

## 5. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 An upload round-trips and the attachment is shown only after server confirmation | Browser, **unmocked** `tests/e2e/src/specs/tech-010-evidence.spec.ts` (no `page.route`): the visit through the real Fulfillment routes, the work order by the real staff route, work started through the real routes, the evidence screen opened from the scope screen; a photo chosen with a kind; the page says it is not evidence yet; one upload request, one PUT to the loopback storage, one attach; "Attached" only after the attach answer; the list equals the real `getCompletionEvidence` (one `UPLOADED` row). Unit `lib/evidence.test.ts` (the parsers, the outcome table, `nextStep`), component `components/evidence.test.tsx` (attached comes only from the read; the n7 notice cases); mocked n6 (a 200 attach that is not attached) and n7 (confirmed but not listed) |
| AC-2 A failed upload shows recovery and loses no metadata | Unmocked: the storage refuses the next PUT; the screen shows the failure with the photo's kind, type and size kept and "Try again"; one tap finishes it; the server holds one `UPLOADED` row. Unmocked: a link that keeps failing (two refusals by the storage); the second Try again asks for a new slot; the server holds one `REJECTED` and one `UPLOADED` row. Expiry by the device clock is unit-tested in `nextStep`. Unit: `nextStep` for every outcome; the photo, its kind and the slot survive every failure (`withFailure`, `cleared`, `withSlot` in `lib/evidence.ts`) |
| AC-3 No link or object key persists in client storage | Unmocked: after each journey `localStorage`, `sessionStorage` (beyond the fixture session), IndexedDB, Cache Storage, cookies and the page URL hold no upload link, no storage origin path and no `work-orders/` key; no console message holds them. Source scans: the evidence files use no storage API, no `console`, and the link is read in one place. Unit: the read's allowlist copies no key, bucket or link; a failed send's thrown message is never read |
| D-3 server read | Domain unit `child-writes.test.ts`: the state cross-product (every work-order state answers without a defect and exactly as `prepareEvidence`), a defect propagates. Domain integration `application.integration.test.ts`: the read states true in progress, false before arrival and after completion, false for staff, and the limits or `null`. `authorization-matrix.integration.test.ts` unchanged rows still pass. API integration `service-routes.integration.test.ts`: over HTTP the two fields, the household refused, a non-participant answers as the stranger |
| Rules 4 to 8 | Unit outcome table, settings, CSP; component per state; mocked contract-guarded `tech-010-evidence-states.spec.ts` (limits unset, `can_add_evidence` false, a type refused, storage unavailable, a lost attach answer then Check with Fixora, the camera returning no photo, offline at the tap, a refused read, 360 px with no horizontal scroll) |

## 6. Open decisions and gaps

No founder decision is opened; nothing is invented. Registered in `docs/execution/wave-5/founder-decisions-needed.md` as lead gaps:

- **G-TECH-010-1:** no read link exists for work-order evidence, so the technician cannot see an attached photo again (who may view evidence is OD-W5-10's separate privacy decision). The screen lists kind, type, size and time only.
- **G-TECH-010-2:** the signed upload link is kept for 30 days in the HTTP idempotency record of the upload request (FIX-SVC-002 m3 (b), the FIX-HO-005 hand-off, inherited by this route). The client keeps it in memory only; the server copy is the open part.
- **G-TECH-010-3:** whether `capture` on a file input is affected by `Permissions-Policy: camera=()` on every target phone browser is not proved by the desktop browser suite; a real-device check belongs to FIX-VS-005 or FIX-TECH-019.
- **G-TECH-010-4 (review m5 and n1):** the contractor app's copy of the storage origin check (and the homeowner app's) accepts a wildcard, CSP punctuation and a path, which the technician app now refuses; the uploader exists in three copies. Lead-owned: fix the other two copies and move both to a shared package.
- **G-TECH-007-2 (open):** this screen keeps no job data on the device, so it adds nothing to that gap.

## 7. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | `PUBLIC_STORAGE_ORIGIN` on `technician-web` in `deploy/railway/development.json` and `staging.json` (the contractor's value) with the key uncommented in `apps/technician/.env.example` (the manifest rules require every named key; the e4da7404 shape), and the bucket CORS rule allowing `PUT` from the technician origin, before any deployed technician app offers upload. Not set here (the FIX-CON-005 precedent) | the lead / owner |
| H-2 | FIX-TECH-012 reads what completion needs (OD-W5-08) and may link to this screen | FIX-TECH-012 |
| H-3 | FIX-TECH-016 decides whether evidence metadata queues offline (OD-W5-12 A allows it) | FIX-TECH-016 |
| H-4 | FIX-VS-005 can drive the screen with the test ids of `tech-010-evidence.spec.ts` | FIX-VS-005 |

## 8. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`.

**Server (D-3; HIGH look).**
- **Rule:** `evidenceWriteOptions` in `domains/service-execution/src/domain/state-machines/child-writes.ts` (runs `prepareEvidence` itself; only `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` answers false).
- **Query:** `getCompletionEvidence` in `application/queries/queries.ts` states `can_add_evidence` (technician viewer only) and `evidence_limits` (from `runtime.evidenceLimits`, or null).
- **Types:** `CompletionEvidenceListDto` gains both fields and `EvidenceLimitsDto` is new in `domain/aggregates/dto.ts`, exported from `contracts/public.ts`.
- **Contract:** `CompletionEvidenceListResponse` in `contracts/api/openapi.yaml` (two required fields, the operation description); regenerated `contracts/generated/api/openapi.json` and `packages/api-client/src/generated/types.ts`. No route, operation, permission, policy, event, migration, state or manifest name is added (223 operations, unchanged).
- **Specification amendments of 2026-11-26:** Service Execution specification (`GetCompletionEvidence` bullet), API and Contract Specification (sections 14 and 19), Technician App Specification (sections 5, 11 and 18).
- **E2E composition (test-only):** `apps/api/src/test-support/e2e-server.ts` gives Service Execution the loopback store and E2E limits (`image/jpeg`, `image/png`, 100,000 bytes: test data, not the decided values).
- **No migration** (0068 stays free).

**Client.**
- **New:** `lib/evidence.ts` (allowlist read, the two steps, the outcome table, `nextStep`), `lib/uploader.ts` (the FIX-CON-005 copy), `components/evidence.tsx`, `app/jobs/[requestId]/evidence/page.tsx`, and the tests `lib/evidence.test.ts`, `lib/uploader.test.ts` (copied), `lib/settings.test.ts`, `components/evidence.test.tsx`.
- **Changed:** `lib/public-config.ts`, `lib/settings.ts`, `lib/server-settings.ts`, `lib/security-headers.ts`, `proxy.ts` (the optional storage origin, alone in `connect-src`); `lib/routes.ts` (`evidencePath`); `components/scope.tsx` (the "Photos of this job" link, not drawn while busy); `app/globals.css` (`.evidence-text`); `.env.example` (the key, commented out); tests `lib/source-scan.test.ts`, `lib/routes.test.ts`, `lib/security-headers.test.ts`, `components/scope.test.tsx`.
- **Browser:** `tests/e2e/src/specs/tech-010-evidence.spec.ts` (unmocked) and `tech-010-evidence-states.spec.ts` (mocked, contract-guarded); `tests/e2e/src/harness/servers.ts` gives the technician app the loopback storage origin.
- **Docs:** this plan; the Wave 5 register (G-TECH-010-1 to 3); the requirement's note of 2026-11-26 and status IN PROGRESS.

**Pins (measured on this branch; old -> new).**

| Pin | Old | New | Where |
| --- | --- | --- | --- |
| Published operations | 223 | 223 | `contracts:validate` |
| Technician app operation allowlist | 36 | 39 named operations | `getCompletionEvidence`, `requestCompletionEvidenceUpload`, `attachCompletionEvidence` |
| `localStorage` allowlist | three files | three files | no evidence file touches device storage |
| Planning-docs check | 161 | 162 files | this plan |
| Migrations | 67 | 67 | `db:validate` |

### 8.1 Test evidence

| Suite | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline`, `pnpm build` (55 tasks), `pnpm typecheck` (90), `pnpm lint` (92 tasks; one pre-existing homeowner warning, no file of this branch), `pnpm format:check`, `pnpm test:architecture` (33 passed), `pnpm contracts:validate` (223 operations, generated artefacts current, baseline compared), `pnpm test:contract` (48 tasks), `pnpm events:validate` (182 / 111), `pnpm db:validate` (67 migrations), `check-planning-docs` (162 files) | all exit 0 |
| `pnpm test` (workspace:test 1449 passed; turbo 81 tasks) | exit 0. Technician app 51 files, 954 passed, 1 todo; Service Execution unit 26 files, 320 passed; API unit 52 files, 1040 passed; `@fixora/api-client` 35 passed |
| `pnpm test:integration --concurrency=1` (database `fixora_test_tech010`, Redis 12) | exit 0, 56 tasks. Service Execution 18 files, 230 passed (2 new); API 78 files, 747 passed, 1 todo (1 new) |
| Browser, **unmocked** `tech-010-evidence.spec.ts` (real E2E composition, no `page.route`) | 6 passed |
| Browser, mocked `tech-010-evidence-states.spec.ts` (every 2xx held to the contract) | 9 passed |
| Browser, whole technician project (`--no-deps`, database `fixora_test_tech010_e2e`, ports 5520 to 5526) | 217 passed, 0 failed |

### 8.2 Break-by-hand (committed tree first; each restored with `git checkout -- <the one file>`; the tree was clean after each)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S1 | `evidenceWriteOptions` always offers a photo | unit "the state cross-product ..."; domain integration "FIX-TECH-010 D-3: GetCompletionEvidence states what the evidence commands accept now ..." |
| S2 | staff told a photo may be added (viewer check dropped) | domain integration "FIX-TECH-010 D-3: GetCompletionEvidence states ..." |
| S3 | the configured limits never stated (always null) | domain integration "FIX-TECH-010 D-3: GetCompletionEvidence states ..."; API integration "FIX-TECH-010 D-3: the evidence read over HTTP ..." |
| C1 | a truthy non-boolean opens the controls | unit "only the exact boolean true opens the controls ..." |
| C2 | a stored photo is sent again instead of attached | unit "a photo that reached storage is attached again, never sent again" |
| C3 | a final answer offers Try again | unit "a final answer runs nothing ..."; component "a final answer offers no Try again ..." |
| C4 | `SERVICE_EVIDENCE_LIMIT_EXCEEDED` read as retryable | unit "problemOf ... SERVICE_EVIDENCE_LIMIT_EXCEEDED -> file_refused" |
| C5 | an open slot shown as attached | component "AC-1: attached is said only for rows the server holds as attached ..." |
| C6 | the offline check removed | source scan "nothing is sent while offline ..." |
| C7 | the link written to `sessionStorage` | source scans "AC-3: no evidence file touches device storage ..." and "AC-3: the upload link is read in one place ..." |
| C8 | the storage origin left out of `connect-src` | unit "FIX-TECH-010 D-6: adds exactly the one storage origin ..." |
| C9 | a failure drops the photo | unit "AC-2: no failure loses the photo ..." and two `nextStep` tests |
| C10 | the scope screen's evidence link drawn while busy | component "offers the link after the parts link ... never while a send or a re-read is in flight" |
| B1 | a failed step clears the photo from the page (browser build, with B2) | mocked "a type or size Fixora does not take ...", "final refusals ...", "AC-1: while the attach answer is outstanding ..."; unmocked "AC-2: a refused upload shows recovery ..." (the serial describe then skipped the remaining unmocked tests) |
| B2 | "attached" announced when storage took the photo, before the server attached it (browser build, alone) | mocked "AC-1: while the attach answer is outstanding nothing says attached ..."; unmocked "AC-2: a refused upload ..." |

The first run of B2 was built together with B1 and was not caught by its own assertion: the check matched "Attached" with a capital letter, and the notice says "Photo attached". The check is now case-insensitive (commit `db56df3d`) and B2 alone fails it.

### 8.3 Not run

- The chromium and pwa browser projects (no homeowner file changed; the technician project ran with `--no-deps`).
- Anything deployed. No network use (no fetch, pull or push), no pull request.
- A real phone camera (G-TECH-010-3).

## 9. Review record (independent review at `c162e175`: approve with minor fixes, no Major)

Lead rulings on the open questions: H-1 (the storage origin on `technician-web` and the bucket CORS) is a separate configuration change after merge; offering all four kinds is accepted; G-TECH-010-2 stays registered and the lead takes it for the three upload routes.

| Item | Finding | Outcome | Commit |
| --- | --- | --- | --- |
| m1 | The read could offer a photo while the upload request, with no object store composed, always answers 503 | The read states the limits only when the command could issue a link: `issuableEvidenceLimits` (in `evidence-commands.ts`) applies the command's own two configuration steps in its order (no limits, then no store); with either missing `evidence_limits` is null. `can_add_evidence` stays the state rule. **Why null limits and not `can_add_evidence: false`:** the screen then says "Photo upload is not available yet" (a configuration fact) instead of "Fixora does not offer adding photos to this job right now. The scope screen shows where the job stands" (a job fact, wrong here); and "Check with Fixora" on an open slot is no longer offered, since attaching needs the store too. OpenAPI description of `evidence_limits` changed and regenerated (`openapi.json`; the response shape is unchanged). **Bootstrap refusal not added:** both Railway manifests (`deploy/railway/development.json` and `staging.json`) carry `SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES`, `SERVICE_EVIDENCE_MAX_SIZE_BYTES` and the storage keys (`R2_ACCOUNT_ID`, `R2_BUCKET`, `STORAGE_SIGNED_URL_TTL_SECONDS`, sealed `R2_ACCESS_KEY` and `R2_SECRET_KEY`) on `fixora-api` only, and the optional storage section already refuses a partial set at boot, so no manifest-described environment runs the limits without a store. The guard would add a new deployable refusal and a new platform error shared in shape with the Supply and Diagnosis limits, which have the same gap; the read now tells the truth either way. Left to the lead as a follow-up for all three. Manifests not changed | `55cd58b3`, `3aba73c0` (the client's check offer) |
| m2 | No type and size check on the device before the request | `localRefusal` (in `lib/evidence.ts`) checks the photo against the server's stated `allowed_content_types` and `max_size_bytes` before anything is stored or sent; the refusal is `file_refused` marked `local`, says "Nothing was sent" and names the server limits. The server stays final (its 422 has its own case). The plan's earlier claim that the screen sends without checking was corrected (D-5, section 3) | `3aba73c0`, `8321d5d0` |
| m3 | Leaving the screen did not stop the upload; the photo could be attached unseen | One `AbortController` per run, passed to `putObject`, aborted on unmount; every awaited step is followed by a liveness check, so no further step, attach or report runs after leaving. An attach already sent before leaving may still complete at Fixora (stated in D-5) | `3aba73c0` |
| m4 | An attempt was not bound to its work order | `Attempt.workOrderId`; a run refuses a photo started on another work order; a read naming another work order drops the attempt and the chosen photo and says "This job now has another work order ... nothing was attached to the new one" | `3aba73c0` |
| m5 | The storage origin check passed a wildcard and CSP punctuation and dropped a path | The technician check now refuses a host that is not plain (`[a-z0-9.-]`, or the loopback forms) and any path, query, fragment or credentials. The contractor and homeowner copies and the three uploader copies: gap G-TECH-010-4 | `3aba73c0`, `8321d5d0` |
| n5 | Record drift (`lib/evidence-upload.ts`, a state reducer, the AC-2 expiry case) | D-5, sections 3 and 5 corrected to the real files and cases | `8321d5d0` |
| n6 | No proof of the `isAttached` guard | Mocked case: attach answers 200 with the slot still pending; the screen says "may or may not" and shows no confirmation | `3aba73c0` |
| n7 | The notice said "listed" while the list showed the old read | The notice "Photo attached ... It is listed under Photos on this job" appears only once the re-read lists the slot as attached; while the re-read runs it says "Fixora confirmed the photo is attached. The list of photos is being read again."; if the re-read fails or does not list it, "The list below does not show it yet. Read the photos again to check." (with the existing re-read failure notice). D-5 and D-9 now say exactly what is shown from what | `3aba73c0` |

### 9.1 Break-by-hand of the review (committed tree first; each restored with `git checkout -- <the one file>`; the tree was clean after each)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| F1 | the read states the configured limits with no store (`runtime.evidenceLimits` directly) | domain integration "FIX-TECH-010 review m1: limits set but no object store ..."; API integration "the read states no limits and the command refuses with the storage code ..." |
| F2u | `localRefusal` ignores the size | unit "refuses a type outside the list and a size above the largest ..." |
| F2 | the device check skipped before the request (browser build B-R, with F4b, F6 and F3b) | mocked "review m2: a type or size outside the server-stated limits is refused on the device ..." |
| F3a | the unmount does not abort | source scan "review m3: leaving the screen aborts the upload ..." |
| F3 | no abort, no signal and no liveness check (browser build alone) | mocked "review m3: leaving the screen during the upload abandons the attempt: no attach is sent". In build B-R only the liveness check was broken and this test passed: the abort on unmount alone already ends the send, so the check is the second guard |
| F4a | the run's work-order guard removed | source scan "review m4: a run refuses a photo started on another work order" |
| F4b | the read no longer drops an attempt of another work order (build B-R) | mocked "review m4: a re-read naming another work order drops the photo ..." |
| F5 | the plain-host check removed | unit "review m5: refuses a wildcard host", "... CSP punctuation in the host", "... an underscore" |
| F5b | the path check removed | unit "review m5: refuses a path", "... a loopback path in development" |
| F6 | `isAttached` dropped from the step loop (build B-R) | mocked "review n6: an attach answered 200 with the photo NOT attached is not a confirmation" |
| F7 | the notice says "listed" whatever the list holds | component "review n7: after the attach the notice and the list agree ..." |

### 9.2 Evidence of the review round

| Suite | Result |
| --- | --- |
| `pnpm build` (55 tasks), `pnpm typecheck` (90), `pnpm lint` (92 tasks; the same pre-existing homeowner warning), `pnpm format:check`, `pnpm test:architecture` (33 passed), `pnpm contracts:validate` (223 operations, generated artefacts current, baseline compared), `pnpm test:contract` (48 tasks), `pnpm events:validate`, `pnpm db:validate` (67 migrations), `check-planning-docs` (162 files) | all exit 0 |
| `pnpm test` (workspace:test 1449 passed; turbo 81 tasks) | exit 0. Technician app 971 passed, 1 todo (was 954); Service Execution unit 320; API unit 1040; `@fixora/api-client` 35 |
| `pnpm test:integration --concurrency=1` (database `fixora_test_tech010`, Redis 12) | exit 0, 56 tasks. Service Execution 18 files, 231 passed (1 new); API 79 files, 748 passed, 1 todo (1 new file, `service-evidence-no-store.integration.test.ts`) |
| Browser, mocked `tech-010-evidence-states.spec.ts` | 14 passed (5 new: m2, n6, m3, m4, n7) |
| Browser, whole technician project (`--no-deps`, database `fixora_test_tech010_e2e`, ports 5520 to 5526) | 222 passed, 0 failed (217 before; 5 new) |

Not run in this round: the chromium and pwa projects, anything deployed. No network use.

## Amendment 2026-12-27: several photos in a row, a small preview, the step list

Engineering amendment under the delegated authority for plan amendments; the text above is unchanged and reads together with it.

- **D-4, `multiple`:** "Choose a photo from this device" now takes up to four files at once (the number the owner's mobile app uses; a screen limit, not a policy value: OD-SVC-002-01 stays open). "Take a photo" still takes one. F2 is unchanged: the photos are sent one after another, each through the whole request, upload and attach, so at most one upload is unconfirmed. A photo that fails stops the sending; the ones behind it stay on the page, unsent, and the page says how many of the sending Fixora already attached.
- **D-4, no preview:** a chosen photo is shown as a small copy (240 px wide, a `data:` picture, which the Content Security Policy already allows). The copy is for the eye only and stays in the page's memory. "No compression or resizing" is unchanged: what is sent is the photo as the device made it.
- **D-1, links:** the list of the job's steps above the screen follows the same rule as the links below it. It leads nowhere while a send or a re-read is in flight, on every job screen, and after the completion is confirmed (FIX-TECH-012 D-1).
