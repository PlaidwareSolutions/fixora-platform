# FIX-TECH-007 - Phase 1 Plan and Implementation Record (technician: record findings)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-007.md` (Wave 5, sequence 06 of 23, P1; owner platform (client); app `apps/technician`). Review tier **STANDARD** (presentation).
**Branch / worktree:** `req/FIX-TECH-007-record-findings`, `/Users/nawaz/projects/fixora-tech007`, from `origin/main` at `d54a475a` (FIX-SVC-001 to 005, FIX-TECH-005, 006 and 020 merged).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option, **lead-adopted**, implemented at once. No founder, legal or commercial value is set.
**Server, contract, migration, permission, event:** one additive read change only (D-3): three fields on `TechnicianFindingsResponse` that state what `RecordTechnicianFinding` already enforces, computed by the command's own pure rules. No route, operation, permission, policy, event, migration or state is added or changed.

## 1. Understanding

The assigned technician records what they find on site as their own finding (Service Execution invariant 1), on `/jobs/:id/findings`, shown apart from the AI preliminary diagnosis of the diagnostic brief (FIX-TECH-006). The server side exists: `RecordTechnicianFinding` (`POST /technician/work-orders/{id}/findings`) and `GetTechnicianFindings` (`GET .../findings`), FIX-SVC-002; FIX-SVC-005 proved every refusal over HTTP.

### 1.1 Facts from the code (base `d54a475a`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `RecordTechnicianFinding`: body `{expected_version, description (1..4000), observed_at (date-time), supersedes_finding_id?}`, `Idempotency-Key` required, 200 `WorkOrderCommandResponse` (`work_order`, `finding`; **a replay carries the work order only**). Refusal order: actor (unknown work order, another technician, a non-`ACTIVE` row, an ended assignment: **one 403 `AUTH_FORBIDDEN`**, the same body for each, FIX-SVC-002 review m1), body (400 `SERVICE_REQUEST_INVALID`), version (409 `VERSION_CONFLICT`), state (409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`, `details {record, state}`), the corrected row (409 `SERVICE_PRECONDITION_NOT_MET`, `details.precondition` `SUPERSEDED_ROW_UNKNOWN` or `ROW_ALREADY_SUPERSEDED`) | `technician-commands.ts`, `child-writes.ts` `prepareFinding`, `context.ts` `asAssignedTechnician`, route `service-execution.ts` | The settle table of section 3 reads each code; the 403 claims no reason |
| F2 | A finding may be written only while the work order is `TECH_REVIEW`, `ARRIVED` or `IN_PROGRESS` (`CHILD_WRITE_STATES.finding`, `requireChildWriteState`); a finding already corrected cannot be corrected again and the corrected one must exist (`requireSupersedable`) | `transitions.ts`, `common.ts`, `child-writes.ts` | **No response states either rule** to the technician; the client may not restate them (gap closed by D-3) |
| F3 | `GetTechnicianFindings` returns `{work_order_id, findings[]}` (superseded ones included, ordered by `observed_at`); the read applies the same actor checks as the command (`ACTIVE` own row, live assignment) | `queries.ts` `getTechnicianFindings`, `visibleWorkOrder` | A successful read proves the caller passes the command's actor checks at that moment |
| F4 | The technician finds a work order only through `listMyWorkOrders` (`GET /technician/contractors/{contractorId}/work-orders`): the work orders of the caller's `ACTIVE` rows in that company, newest first, at most 50 (no cursor). At most one open work order per request (migration 0054) | `queries.ts` `listMyWorkOrders`, repository | The screen is keyed by the request (as `/jobs/:id/brief`) and finds the request's newest work order in the caller's own list (D-2) |
| F5 | A work order is born `CREATED` (the `TECHNICIAN_ASSIGNED` consumer or the staff `CreateWorkOrder` route) and only `AcceptWorkOrder` moves it to `TECH_REVIEW`; **no technician screen calls `AcceptWorkOrder`** and no client requirement row names it | `transitions.ts`, `acceptWorkOrderCommand`, requirement files | Until a screen accepts the work order no finding can be recorded through the app (gap G-TECH-007-1, registered, not built: D-9) |
| F6 | The E2E composition runs the real Service Execution routes but composes only the property-created consumer (FIX-SVC-004 H-9): no work order is created by an assignment there | `e2e-server.ts` | The unmocked browser proof creates the work order through the **real staff route** `POST /manage/work-orders` and accepts it through the **real technician route** `POST /technician/work-orders/{id}/accept` (no test-only endpoint) |
| F7 | The brief (`getTechnicianDiagnosticBrief`) is read in component memory only and never persisted (specification amendment of 2026-11-15); `parseBrief` reads it as an allowlist | `lib/brief.ts`, `components/brief.tsx` | The findings screen reuses `loadBrief` and shows the preliminary result in its own labelled block; nothing of it is stored |
| F8 | The intent stores (`action-intents.ts`, `pending-intents.ts`) hold ids, actions, instants and reason codes only, "no answer" text; nothing on the device is cleared at sign-out | `lib/action-intents.ts`, `components/app-shell.tsx` | A finding's text is free text about a property: it gets its own store with a sign-out clear (D-6; OD-W5-12) |
| F9 | Source scans: operations allowlist; `localStorage` only in the two intent stores; the TECH-004 scans apply to every new file; the brief screen's only link is a route of the app | `lib/source-scan.test.ts` | Extended deliberately for the new store and the brief's link to findings (section 4) |

### 1.2 Decisions the requirement depends on (Wave 5 register)

- **OD-W5-12 (decided, option A):** only the four listed types queue offline (the queue is FIX-TECH-016, out of scope); local job data clears on sign-out and when the server says the assignment ended; the brief is never cached; the device retention window stays the founder's (FD-14 F-4). Built: nothing queues; the only persisted item is the unresolved send of a finding (its key and exact body, needed so a retry, a reload or a second tab cannot record it twice), cleared at sign-out and at the 30-day key expiry; the brief is held in memory only. "When the server says the assignment ended" has no server signal the client can read (every refusal is the one neutral 403): registered as G-TECH-007-2 with the interim "Forget it on this device" control.
- **OD-W4-10 / round 17 GAP-1 (decided for Service Execution):** a non-`ACTIVE` assignee is refused (FIX-SVC-002 D-13). The refusal is the neutral 403; the screen says the save was refused and nothing was saved, and claims no reason (the requirement: "the client does not guess").
- **OD-W4-15, OD-W4-16 (open):** brief media and facts stay exactly as FIX-TECH-006 shows them; this screen shows no media.
- **OD-W5-10:** the homeowner sees a status, not the technician's notes (unchanged; homeowner reads of findings stay refused).

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route and entry points | `/jobs/[requestId]/findings` (specification section 5 names `/jobs/:id/findings`; keyed by the request like `/jobs/:id/brief`). Entry: a "Findings" link on each My jobs card and a "Record findings" link on the brief screen (the requirement: "from the active job and the brief") | Keying by work-order id (no other technician screen knows it; the brief and My jobs are request-keyed) |
| D-2 | Finding the work order | The technician context (`loadTechnicianContext`), then `listMyWorkOrders` for each company the person holds a record in, and the **first** work order of the request in the server's order (newest first). None: "Fixora lists no work order of this job for you" (one answer for not yours, not created yet, a suspended record and an ended job; no oracle). Not polled: findings change only by this person's own saves; the person refreshes by hand. Calls per load: memberships + 2 per company + 1 per company + findings + brief | Choosing by a state word (open versus closed: a rule copy); a new server route by request id (not needed) |
| D-3 | **Server: what may be recorded now** (additive read fields) | `TechnicianFindingsResponse` gains, all required: `work_order_version` (the version the command compares, read in the same transaction as the findings), `can_record_finding` (boolean: true only for the work order's technician, and only when `prepareFinding`'s own state rule accepts now) and `correctable_finding_ids` (the findings `prepareFinding`'s own `requireSupersedable` would accept as `supersedes_finding_id`; empty when `can_record_finding` is false). Computed by one new exported pure function beside `prepareFinding` (`findingWriteOptions`) that **calls the command's own** `requireChildWriteState` and `requireSupersedable` (lesson 7). Precedent: FIX-TECH-020's `arrival_window_minutes` | Showing the form always and letting the server refuse (offers what the server refuses); restating `TECH_REVIEW`/`ARRIVED`/`IN_PROGRESS` in the client; a per-finding flag on `TechnicianFindingResponse` (shared with the command answer) |
| D-4 | What the screen shows | Two separate labelled regions, never mixed: **"Your findings"** (only rows whose `source_type` is exactly `TECHNICIAN_CONFIRMED`; text, observed and recorded instants in UTC with the label as the other technician lists; a row another finding corrects is marked "Corrected by a later finding", from the server's links) and **"AI hypothesis: not a finding"** (from the brief: the safety notice as text, then "Preliminary: this is not a confirmed finding and not a scope of work." and the governed preliminary label, recommendations and notices exactly as the brief screen shows them, with a link to the full brief). The brief's states (not ready, stopped, refused, unreadable, failed) are said in that region only and never block the findings | Rendering the brief component itself (it takes focus for its safety block); copying AI text into the form (invariant 1) |
| D-5 | Confirm or modify | The technician's own finding is the confirmation or modification of the diagnosis: no "agree with the AI" control exists (no server field records agreement, and it would merge AI output into a finding). "Correct this finding" on each finding the server lists as correctable opens the form with that finding's text to edit and sends it with `supersedes_finding_id` | An "I agree" button (invents a server meaning; invariant 1) |
| D-6 | Idempotency and the persisted intent | New store `lib/finding-intents.ts` (`fixora.technician.finding-intents.v1`, `localStorage`), one unresolved intent per work order: the key, the correlation id and the **exact body** (`expected_version`, `description`, `observed_at`, `supersedes_finding_id`), written before the send and resent unchanged on every retry, reload and in a second tab (read-merge-write). `observed_at` is the tap's instant, fixed in the intent. A stored intent found on load is shown as not confirmed and never resent by itself (FIX-TECH-004 D7); "Check with Fixora" resends it. A different finding while one is unresolved is refused locally ("blocked"). Cleared: on a definitive answer, at sign-out (OD-W5-12), at 30 days (FD-14 statement 8), or by "Forget it on this device" (undoes nothing on the server) | Reusing `action-intents.ts` (its contract is "no answer text"; free text needs the sign-out clear); a new key per tap |
| D-7 | Drafts | The text being written lives in the page's memory only and is kept on every refusal and unknown outcome (the form is shown again with it); the page says plainly that unsaved text is lost if the page is left. No draft is persisted before the tap (offline drafts and the queue are FIX-TECH-016) | Persisting every keystroke (device retention beyond need; FIX-TECH-016's) |
| D-8 | Refusals and unknown outcomes | Section 3. "Not saved" only where the server's answer proves nothing was written; "may or may not have been saved" for every unknown outcome; after a save the findings are read again (allowed: FIX-SVC-004 H-8 concerns the work order after completion). Focus moves to the result heading; the form's text area is marked `aria-invalid` and focused for an empty finding | Copy keyed on message text |
| D-9 | Accepting the work order | **Superseded by D-11 (lead ruling before review, 2026-11-25).** First round: not built; registered (G-TECH-007-1). When the server says no finding can be recorded now the screen says so in neutral words ("Findings cannot be recorded on this job right now") without naming a state. Who builds the technician's `AcceptWorkOrder` entry is the lead's call (FIX-TECH-008 is the next Service Execution screen) | Building an accept button here (a second command outside the requirement's API list) |
| D-10 | Accessibility and selectors | One polite live region of its own (`findings-live`, no `role="status"`, no `.state` reuse for always-present UI, lesson 11); labelled text area with a description; headings per region; focus to the result on every replaced state; axe on the empty screen, with findings, the form and the refused state | |

| D-11 | Accepting the work order on the screen (lead ruling on G-TECH-007-1) | `TechnicianFindingsResponse` gains a fourth required field, `can_accept_work_order`, computed by `mayAcceptWorkOrder` (`work-order-operations.ts`), which runs `AcceptWorkOrder`'s own pure steps (`acceptWorkOrder`, then `beginTechnicianReview` on its result) and answers false only on `SERVICE_INVALID_STATE_TRANSITION`. Standing (round 17 GAP-1) and the live assignment are not re-asked: the read applies the command's own checks first (`technicianActorFor`: an `ACTIVE` own row; `requireLiveAssignment`), so no extra call to another domain is made, and a caller who fails them gets the read's 403. The screen offers "Accept this job and start your review" only on it (accepting also begins the review, FIX-SVC-002 D-5), under the same intent store (one unresolved intent per job, action `accept`, body `{expected_version}` from the read). Outcomes: started (the findings are read again and the form appears without a reload), not accepted (403/404, state or version conflict, invalid; no reason claimed), "Fixora could not take your request" (503, rate limited, signed out: not accepted, the key kept), "may or may not have been accepted" (no answer). No state word is restated | A client rule on `CREATED` (restates the server); a separate accept screen |
| D-12 | A re-read during a send (found by the double-tap proof) | The second click of a double tap could land on "Read the findings again" (the form hides while sending), and the re-read applied its stale copy of the stored send over the newer answer ("may or may not" after a confirmed save). Now the re-read reads the store again at the moment it applies, never while a send is in flight, and the re-read button is not offered while sending | |

None of D-1 to D-12 is a Constitution section 31 trigger: D-3 is an additive read field stating an enforced rule, with contract, tests and pins.

## 3. The settle table (`lib/findings.ts` `settleFinding`)

| Server answer | State | Copy (gist) and way forward |
| --- | --- | --- |
| 200 (first answer or replay) | `saved` | "Finding saved. Fixora confirmed it." The findings are read again |
| 403 (`AUTH_FORBIDDEN`), 404 | `forbidden` | "Fixora did not let you record this finding. Nothing was saved." Text kept; no reason claimed; back to My jobs |
| 409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` | `not_now` | "Findings cannot be recorded on this job right now. Nothing was saved." Text kept; read again |
| 409 `SERVICE_PRECONDITION_NOT_MET`, `SUPERSEDED_ROW_UNKNOWN` / `ROW_ALREADY_SUPERSEDED` | `correction_stale` | "The finding you were correcting has already been corrected. Nothing was saved." Text kept; read again |
| 409 `VERSION_CONFLICT`, any other conflict or a reused key | `changed` | "The job changed before your finding was saved. Nothing was saved." Text kept; read again; save again |
| 400 validation | `invalid` | "Fixora did not accept this finding as written. Nothing was saved." Text kept |
| 503, rate limited, session expired | `not_delivered` | "Fixora could not take your finding right now. It was not saved." "Try again" resends the same key and body |
| timeout, offline, in progress, unreadable, `DATABASE_COMMIT_UNKNOWN` | `unconfirmed` | "We could not confirm whether your finding was saved. It may or may not have been saved." "Check with Fixora" resends the same key and body (it cannot record twice) |
| anything else | `failed` | The shared failure view with the support reference; text kept |

## 4. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 A finding round-trips and is shown separately from the AI brief | Browser, **unmocked** `tests/e2e/src/specs/tech-007-findings.spec.ts` (no `page.route`): an offer accepted, the work order created by the real staff route and accepted by the real technician route, the screen opened from My jobs, a finding saved by a double tap (one POST, one key), the finding shown under "Your findings" and equal to the real `getTechnicianFindings`, never inside the AI region; a correction supersedes it and the first is marked corrected. Component `findings.test.tsx` (regions separate, AI text never in the findings region) |
| AC-2 A refused save shows its reason and loses no draft | Unmocked: the technician is suspended through the real staff route while the form is open; the save is refused 403, "Nothing was saved", the text is still in the form. Mocked (contract-guarded) `tech-007-findings-states.spec.ts`: every row of section 3, a lost response then the check with the SAME key and body, a reload with the stored intent sends nothing by itself, a second tab uses the same key. Unit `findings.test.ts` (every row) |
| AC-3 Accessibility baseline | axe in both browser specs (empty, with findings, the form, a refusal) |
| D-3 server fields | Domain unit `child-writes.test.ts` (`findingWriteOptions` per state; corrected rows; the command's own rules), domain integration (the read states the fields; a refused state reads false), API route test (the contract shape) |
| No rule restated, no storage of the brief | Source scans extended: operations list (`listMyWorkOrders`, `getTechnicianFindings`, `recordTechnicianFinding`), the new store is the third file allowed `localStorage`, the findings files never name a work-order state, the brief stays in memory |
| Sign-out clears findings data (OD-W5-12) | Unit `finding-intents.test.ts`; component test of the shell's sign-out |

## 5. Open decisions

None blocking. Registered in `docs/execution/wave-5/founder-decisions-needed.md` section 2 (engineering gaps, block no build):

- **G-TECH-007-1 (closed 2026-11-25 by D-11):** no technician screen called `AcceptWorkOrder`, so a work order created by the `TECHNICIAN_ASSIGNED` consumer stayed `CREATED` and no finding could be recorded through the app.
- **G-TECH-007-2:** OD-W5-12 says local job data clears "when the server says the assignment ended"; no technician response says that (every refusal is the one neutral 403). Interim: the sign-out clear, the 30-day key expiry and the person's own "Forget it on this device".

Carried, unchanged: OD-W4-10 (the rest), OD-W4-15, OD-W4-16.

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | **Closed by D-11** (the accept entry is on the findings screen) | - |
| H-2 | `listMyWorkOrders` has no cursor (50 newest per company); a technician with more than 50 work orders in one company would not find an old one here | Service Execution contract owners |
| H-3 | FIX-TECH-016 (offline queue) can queue the "draft finding updates" type over this store's intent (same key and body) | FIX-TECH-016 |
| H-4 | FIX-VS-005 can drive the screen with the test ids of `tech-007-findings.spec.ts`: `job-findings`, `finding-input`, `save-finding`, `finding-result`, `findings-list`, `finding-text`, `correct-finding`, `ai-hypothesis` | FIX-VS-005 |

## 7. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`.

**Server (D-3, additive read only).** `findingWriteOptions` (`domains/service-execution/src/domain/state-machines/child-writes.ts`) beside `prepareFinding`, calling its `requireChildWriteState` and `requireSupersedable` (the corrected-row accessor is now one shared `findingSupersedes`); `getTechnicianFindings` returns `work_order_version`, `can_record_finding` (false for any non-technician viewer) and `correctable_finding_ids` from its existing transaction (no new statement, no outside call); `TechnicianFindingsResponse` in `contracts/api/openapi.yaml` (three required fields), regenerated `contracts/generated/api/openapi.json` and `packages/api-client/src/generated/types.ts`. No route, operation, permission, policy, event, migration or state.

**Client.** New: `lib/findings.ts`, `lib/finding-intents.ts`, `components/findings.tsx`, `app/jobs/[requestId]/findings/page.tsx`, their unit tests. Changed: `lib/routes.ts` (`findingsPath`), `components/my-jobs.tsx` (the "Findings" link), `components/brief.tsx` (the "Record findings" link on a ready or not-ready brief), `components/app-shell.tsx` (sign-out clears the finding intents), `app/globals.css`, `lib/source-scan.test.ts` (operations list; the third `localStorage` store; the brief's findings link; new FIX-TECH-007 scans). Browser: `tests/e2e/src/specs/tech-007-findings.spec.ts` (unmocked), `tech-007-findings-states.spec.ts` (mocked, contract-guarded); `tech-006-brief.spec.ts` deliberately narrowed (the ready brief's links are now the findings and the schedule). Docs: Service Execution and Technician App specification amendments of 2026-11-25; register G-TECH-007-1 and 2; requirement status.

**Pins.** No route, published operation (221, unchanged), staff route, permission, declared policy, retention class or matrix count moved. Moved only inside the technician app's own scans: the operation allowlist gains `listMyWorkOrders`, `getTechnicianFindings`, `recordTechnicianFinding` (client calls of existing operations); the `localStorage` allowlist 2 -> 3 files; the brief screen's allowed hrefs 1 -> 2 (`ROUTES.` and `findingsHref`). The architecture library's tests are unchanged and pass.

### 7.1 Test evidence

| Suite | Result |
| --- | --- |
| Battery: `pnpm install --frozen-lockfile --offline`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `contracts:validate` (221 operations), `test:contract`, `events:validate`, `bundles:check`, `check-planning-docs` (152 files), `workspace:test` (1445 passed, 0 failed) | all exit 0 |
| Whole unit step `pnpm exec turbo run test --concurrency=1` | 79 of 79 tasks |
| Service Execution unit (whole package) / contract | 23 files, 272 passed (`child-writes.test.ts` 24, 4 new) / 54 passed |
| Service Execution integration (whole package) | 15 files, 202 passed |
| API integration `service-routes.integration.test.ts` (the three fields over HTTP through CREATED, TECH_REVIEW, a finding and a correction) | 8 passed |
| Technician app unit (whole package) | 36 files, 569 passed, 1 todo (new: `findings.test.ts`, `finding-intents.test.ts`, `findings.test.tsx`; extended: `source-scan`, `routes`, `my-jobs`, `brief`) |
| Browser, **unmocked** `tech-007-findings.spec.ts` (real E2E composition, no `page.route`; the work order created by the real staff route and accepted by the real technician route) | 3 passed, three consecutive runs |
| Browser, mocked `tech-007-findings-states.spec.ts` (every 2xx held to the contract) | 13 passed, three consecutive runs (16 per run with the unmocked spec) |
| Browser, whole technician project (`--no-deps`, database `fixora_test_tech007_e2e`, ports 5450 to 5456) | 151 passed (after the 7.3 fix) |

### 7.2 Break-by-hand (each reverted; tree clean)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S1 | `canRecord` ignores the state rule | unit "canRecord is exactly the states in which prepareFinding accepts a finding", "nothing is correctable when no finding may be recorded" |
| S2 | a corrected finding offered for correction | unit "a finding is correctable exactly when prepareFinding would accept it ..." |
| S3 | the read states `can_record_finding: true` whatever the state | API integration "the technician path through the routes ..." (`can_record_finding` expected false at CREATED) |
| C1 | a truthy non-boolean opens the form | unit "only the exact boolean true, with a usable version, opens the form ..." |
| C2 | a retry gets a new key | unit "calls recordTechnicianFinding with the stored body and key ..." |
| C3 | an unknown outcome resolves the key | unit "only a definitive answer resolves the key ..." |
| C4 | a row that is not `TECHNICIAN_CONFIRMED` is shown as a finding | unit "invariant 1: a row that is not the technician's own record ..." |
| C5 | a 503 read as "may or may not" | unit settle row "unavailable SERVICE_PORT_UNAVAILABLE -> not_delivered" |
| C6 | the form offered whatever the server says | component "can_record_finding false: no form ..." and "where no form is offered ... the unsaved text is still shown" |
| C7 | the 403 copy claims a reason | component "the forbidden refusal claims no reason" |
| C8 | sign-out does not clear the device | source scan "the sign-out clears the findings data of this device" |
| C9 | a work-order state word read in the client | source scan "restates no rule of the server ..." |
| B1 | a refusal clears the draft | browser mocked: the four refusal rows and the stale correction (5 failed); unmocked AC-2 |
| B2 | a stored send resent by itself on load | browser mocked "a reload with an unresolved send ... sends nothing by itself ..." |
| B3 | double-tap protection | with only the ref guard removed, and with the form also kept while sending, every test still passed: a second tap carries a new `observed_at`, so the store answers "blocked". With all three layers removed, the new mocked test "two submits in one task send ONE request ..." failed (2 requests). The ref guard alone is not reachable from the screen (React replaces the form within the same event) and stays as defence in depth |
| G1 | a mocked findings body without `can_record_finding` | the contract guard: "response /data/can_record_finding: is required and missing" |

B1 and B2 were broken in one build (different code paths), and each named browser test failed on its own assertion.

### 7.3 Whole technician project and not run

The first whole-project run (149 passed, 1 failed) found `tech-006-brief.spec.ts` "ready: ... no link" expecting only `/schedule`: the findings link is deliberate (D-1), so that assertion now lists both links (9 passed). The final whole-project run: 151 passed, 0 failed.

Not run: the repository-wide `pnpm test:integration` and `pnpm test:e2e` (by instruction); the chromium project (no homeowner file changed); `platform/database` integration (no migration); the other apps/api integration suites (the shared harness is unchanged); anything deployed. `apps/api/dist/e2e` was rebuilt by hand (`tsc -p tsconfig.e2e.json`).

## 8. Second round: the lead ruling on G-TECH-007-1 (2026-11-25)

**Ruling.** A findings screen on which no finding can ever be recorded is not a completable journey; `AcceptWorkOrder` exists, so the accept is added in this lane as minimum supporting work, offered only on a server-stated boolean computed by the accept command's own rule. Built as D-11 and D-12 (section 2). G-TECH-007-1 is closed in the register; G-TECH-007-2 and H-2 stay open.

**Can the read evaluate the accept rule without a new cross-domain call?** Yes. `AcceptWorkOrder` checks, in order: an `ACTIVE` own technician row (`technicianActorFor`, the Supply port), a live assignment (`requireLiveAssignment`, the Fulfillment port), the expected version, then the pure state steps. The findings read already runs the first two (`visibleWorkOrder`, the same functions) and refuses with the same 403 otherwise; the field adds only the pure steps (`mayAcceptWorkOrder`). No call is added.

**Files.** `domains/service-execution/src/domain/state-machines/work-order-operations.ts` (`mayAcceptWorkOrder`) and its test; `application/queries/queries.ts`, `domain/aggregates/dto.ts`; `contracts/api/openapi.yaml` (fourth required field) and the regenerated `contracts/generated/api/openapi.json`, `packages/api-client/src/generated/types.ts`; `apps/api/src/service-routes.integration.test.ts`; technician `lib/finding-intents.ts` (an `action` per intent), `lib/findings.ts` (`sendAccept`, `settleAccept`, `resolvesAccept`, `canAccept`), `components/findings.tsx`, their tests, `lib/source-scan.test.ts`; `tests/e2e/src/specs/tech-007-findings.spec.ts` (accepts on the screen), `tech-007-findings-states.spec.ts` (accept states, in-flight re-read); the register, both specification amendments.

**Pins.** Published operations 221 (unchanged); no route, permission, policy or matrix count moved. The technician app's operation allowlist gains `acceptWorkOrder`; the source scan's `store.begin` allowlist is two exact calls (`'record'` and `'accept'`).

### 8.1 Evidence

| Suite | Result |
| --- | --- |
| Battery (install, build, lint, format:check, typecheck, test:architecture, contracts:validate 221, test:contract, events:validate, bundles:check, check-planning-docs 152, workspace:test 1445 passed) | all exit 0 |
| Whole unit step `turbo run test --concurrency=1` | 79 of 79 tasks |
| Service Execution unit / integration | 23 files, 274 passed / 15 files, 202 passed |
| API integration `service-routes.integration.test.ts` | 8 passed |
| Technician app unit | 36 files, 589 passed, 1 todo |
| Browser: `tech-007-findings.spec.ts` (3, unmocked: the accept on the screen, one request, then the form and the finding; the already-accepted refusal case; the stranger) and `tech-007-findings-states.spec.ts` (16, mocked, contract-guarded) | 19 passed in each of three consecutive runs |
| Browser, whole technician project (`--no-deps`) | 154 passed, 0 failed |

### 8.2 Break-by-hand (each reverted to the committed tree)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S4 | `mayAcceptWorkOrder` true in every state | unit "mayAcceptWorkOrder is exactly the states in which accept then review both move"; API integration "the technician path through the routes ..." |
| C11 | a truthy non-boolean offers the accept | unit "only the exact boolean true (with a usable version) offers the accept" |
| C12 | an accept retry gets a new key | unit "sends acceptWorkOrder with the stored version and key on every retry" |
| C13 | the accept offered whatever the server says | component "offered only when the server says so ..." and "can_record_finding false: no form ..." |
| C14 | an unknown accept resolves the key | unit "a 200 (first answer or replay) is started; only a definitive answer resolves the key" |
| B4 | a stored accept resent by itself on load | browser mocked "accept ...: a lost answer is 'may or may not' ..." (the reload sent it) |
| B5 | D-12 reverted (stale stored send applied; re-read offered while sending) | browser mocked "while a save is in flight no re-read is offered ..."; unmocked "from My jobs ..." (the double tap showed "may or may not" after a confirmed save) |

B4 and B5 were broken in one build (different code paths).
