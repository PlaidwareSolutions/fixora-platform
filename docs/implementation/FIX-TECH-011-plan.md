# FIX-TECH-011 - Phase 1 Plan and Implementation Record (technician: parts recording)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-011.md` (Wave 5, sequence 12 of 23, P1; owner platform (client); app `apps/technician`). Review tier **STANDARD** (presentation), with a **HIGH** look at the server read of D-3.
**Branch / worktree:** `req/FIX-TECH-011-parts-recording`, `/Users/nawaz/projects/fixora-tech011`, stacked on `req/FIX-TECH-009-request-scope-change` at `5822e269` (main `ad99fea4` plus FIX-TECH-009, pull request #432).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set.
**Lead ruling (2026-11-25).** The first version of this plan stopped before building (commit `28a61852`), because the lane brief says to add no route or operation unless the plan proves one unavoidable, and to stop and report if so. Section 1 proved it: no read of installed parts exists. The lead ruled **D-3 option A**: build the technician parts read, then the screen. The conditions were: the shared technician read table; a technician-only response; options from the command's own rule; a state cross-product; one set query; every pinned inventory moved; dated amendments; gaps G-TECH-011-2 to 4 registered; and no `RecordWorkTask`. No ADR is needed: this is an additive read under an existing permission inside one domain.
**Server, contract, migration, permission, event:** one new read route and operation (D-3): `GET /api/v1/technician/work-orders/{workOrderId}/parts` (`getInstalledPartsAsTechnician`, query `GetInstalledParts`), under the existing `technician.work-order.read`. No permission, policy, event, migration or state is added or changed.

## 1. Understanding

The assigned technician records the parts installed on the work order on `/jobs/:id/parts`. Each part shows in a list as the server confirmed it. A part is corrected by recording a new entry that supersedes it (invariant 6: installed parts are append-friendly history). The write side already existed: `RecordInstalledPart` (`POST /api/v1/technician/work-orders/{workOrderId}/parts`, FIX-SVC-002, proved over HTTP by FIX-SVC-005). The read side did not (F4), and D-3 builds it.

### 1.1 Facts from the code (base `5822e269`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **`RecordInstalledPart` body:** `{expected_version, description (1..4000), quantity (integer 1..2147483647), installed_at (date-time), work_task_id?, manufacturer?, model_number?, serial_number? (each null or 1..200), supersedes_installed_part_id?}`. `Idempotency-Key` is required; the permission is `technician.work-order.record`. **Answer:** 200 `WorkOrderCommandResponse` with `installed_part` (a replay carries the work order only). **Check order:** the actor (unknown, foreign, non-`ACTIVE`, ended: one 403 `AUTH_FORBIDDEN`), the live assignment, the operation claim, `expected_version` (409 `VERSION_CONFLICT`), the body (400 `SERVICE_REQUEST_INVALID` naming the field), an unknown `work_task_id` (400), then `prepareInstalledPart`. **`installed_at`:** the only bounds on it are `isDate` and the database's `isfinite`. No future or "before the work order" bound exists (lead condition 4) | `technician-commands.ts` `recordInstalledPartCommand`; `routes/service-execution.ts`; `InstalledPartRequest`; migration `0053` | The form is built from exactly these fields and bounds. The device clock is fixed at the tap; a 400 naming `installed_at` says "the time it was recorded" |
| F2 | `prepareInstalledPart`: only in `IN_PROGRESS` (`CHILD_WRITE_STATES.installedPart`; otherwise 409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`). A named task must be under the current authorised scope (`SERVICE_SCOPE_APPROVAL_REQUIRED`). A correction must name an existing part of this work order that nothing supersedes yet (409 `SERVICE_PRECONDITION_NOT_MET` with `SUPERSEDED_ROW_UNKNOWN` or `ROW_ALREADY_SUPERSEDED`). A task is optional (FIX-SVC-002 D-10) | `child-writes.ts`, `transitions.ts` | What may be recorded and which parts may be corrected are the command's own rule, so the read computes them with it (lesson 7) |
| F3 | No price, cost or amount field exists on the request or on `InstalledPartResponse` ("No price (OD-W5-04)") | `openapi.yaml` | AC-3 holds on the server; the screen sends and shows none |
| F4 | **No read of installed parts existed, for anyone.** The technician reads were `getWorkOrderAsTechnician`, `getCurrentScopeAsTechnician`, `getScopeHistoryAsTechnician`, `getTechnicianFindings` and `getCompletionEvidence`; the household and staff reads carry no parts either. `listInstalledParts` was called only inside the command. Section 8 of the specification named no parts query; FIX-SVC-004 D-3 and H-3 expect one later | routes, `queries.ts`, `manifest.yaml`, specification section 8 | D-3 |
| F5 | No read of work tasks exists. `RecordWorkTask` needs the current authorised version and records only in `IN_PROGRESS` | `prepareWorkTask` | D-9; gap G-TECH-011-4 |
| F6 | No command records "no parts used". Nothing stores a planned (not yet installed) part: `installed_at` is required and there is no status | the section 7 command list; `InstalledPartRequest` | Gaps G-TECH-011-2 and G-TECH-011-3 |
| F7 | `PART_INSTALLED` (version 1, INTERNAL) carries ids, quantity and instants only; **nothing consumes it in Wave 5** (Home Intelligence consumes it in Wave 7) | FIX-SVC-004 plan D-3 | The copy never says the part reaches the home's record |
| F8 | The sibling reads (`getTechnicianFindings`, `getCompletionEvidence`) are not paged. The command itself loads every part of the work order (`listInstalledParts`, one set query ordered by `installed_at, id`) | `work-order-repository.ts` | D-3's list is not paged either, so it never shows fewer parts than the rule sees and never drops the newest |

### 1.2 Decisions the requirement depends on (Wave 5 register)

- **OD-W5-04 (decided A; amended by round 18 for Wave 6 only):** no price or cost on Wave 5 screens (D-8). A technician may type anything in a free-text field, and the client does not filter it (a known limit, recorded under OD-W5-04 as FIX-HO-011 did).
- **OD-W5-12 (decided A):** nothing is queued offline, and local job data clears at sign-out (D-6, D-7).
- **A-7 (outline):** the part fields beyond the specification are set by the plan with Home Intelligence. FIX-SVC-002 already set them on the server, and round 19's OD-W7-08 (Wave 7) records installed parts as they are. This plan adds no field: the screen offers exactly the server's fields.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route and entry | `/jobs/[requestId]/parts`, built only by the UUID-guarded `partsPath`. **Entry:** "Parts used on this job" on the scope screen, drawn after the scope-change link (below the start of work and the history, so it cannot move a control above it). It is not drawn while a send or re-read is in flight (FIX-TECH-009 plan item (d)). **Links out:** the parts screen links to the scope and scope-change screens of the same job and to My jobs, below everything, and only while nothing is in flight | A My jobs link (not asked) |
| D-2 | Finding the work order | FIX-TECH-007's `findWorkOrder`, reused unchanged, then the parts read of D-3. **Not polled:** only this person's sends change the list, and "Read the parts again" re-reads by hand | A new route by request id; polling |
| D-3 | **Server: the parts read (HIGH look; lead ruling option A)** | See the D-3 details below the table | Fields on `TechnicianFindingsResponse` (option B: a findings read is not a parts read); fields on `CurrentScopeResponse` (option C: shared with the household and the unmerged FIX-HO-011 fixtures); a client-only list (option D: not a server-held list) |
| D-4 | The form | **Fields:** "Part used" (required, 1..4000 code points through `textProblem`), "Quantity" (required, digits only, 1..2147483647, `inputMode="numeric"`), and under the "Optional details" fieldset "Maker", "Model number" and "Serial number" (each 1..200 code points). An optional field holding only spaces is sent as `null`, never `""`; otherwise it is sent exactly as typed. **Installed time:** the device clock, fixed at the tap in the stored intent, as `observed_at` in FIX-TECH-007; the screen says exactly that ("The installed time sent is this device's clock when you tap Record; Fixora keeps the time it is sent", review m1). The server bounds it by nothing but finiteness and stamps no time of its own (gap G-TECH-011-5). **Labels and problems:** every control has a label and a description, `aria-invalid` on the control itself (never on the fieldset), and its own described problem; focus moves to the first problem. No `maxLength` (it counts UTF-16 units) | A free time picker; a task picker (no task read) |
| D-5 | The list and corrections | "Parts recorded on this job" lists every part of the read in the server's order: words, quantity, maker, model, serial number and installed time (UTC with the label), all server words in `part-text`. A part another part supersedes is marked "Corrected by a later entry", and the correcting part "This corrects an earlier entry", **only from `supersedes_installed_part_id`**; nothing is hidden or rewritten. "Correct this part" is offered exactly for `correctable_part_ids` and **only while every field of the form is empty** (rule 5). It fills the form with the earlier entry's words for the person to change; the correction is recorded as a new entry. A correction whose target the server no longer offers turns back into a new part, and the words are kept. With no parts: "No parts are recorded on this job.", a statement of what the server holds | Editing a row in place (invariant 6); a Correct tap that replaces typed words |
| D-6 | Idempotency and the persisted intent | A fourth kind of the generic store `lib/job-intents.ts`: `part-intents.ts` (`fixora.technician.part-intents.v1`, action `record`, the exact body). The FIX-TECH-008 D-6 rules are unchanged: one unresolved intent per job; bound to its owner; written at the tap before the send; resent unchanged only by "Check with Fixora" or "Try again"; resolved only on a definitive answer for its own key; cleared at every sign-out through a cleanup registered once in `app-context.tsx`; the 30-day engineering bound; "Forget it on this device". A double tap sends one request: `sendingRef` is the guard (a second tap while the first send runs starts nothing). The same body would not begin the same intent, because `installed_at` is taken fresh at each tap; a second tab or a later tap with different words is refused by the store (`blocked`) while one send is unresolved, and the unresolved one is shown (review m2) | Sharing another screen's store |
| D-7 | Offline | Not queued (OD-W5-12 A). A tap while the device says it is offline stores and sends nothing ("You are offline, so nothing was sent. Nothing was kept to send later"), and the words stay in the form. A send that fails in flight is "may or may not", with the key kept | A queue |
| D-8 | No money (OD-W5-04) | No price, cost or amount field is read, shown, stored or sent. The allowlist copies none, and the body is exactly the contract's fields (source scan). Free text is not filtered (known limit) | A client word filter |
| D-9 | `RecordWorkTask` | Not built (lead condition 3): no task read exists, and a part needs no task. Gap G-TECH-011-4 | A task form with no list |
| D-10 | Copy and completability (rule 7) | Sections 3 and 4. "Nothing was saved" appears only where the answer proves it. Every unknown outcome says "may or may not have been saved", keeps the key and never resends by itself. After any answer the parts are read again, and no control is offered until that read applies (`lib/read-gate.ts`). **Rule 6:** a failed background re-read keeps the last view with the notice "The latest check with Fixora failed ..." (`parts-reread-failed`); only a refused or unreadable answer replaces the view, since those are real server states. No sentence says the part reaches the home's record or what happens next | Statements the server does not guarantee |
| D-11 | Accessibility and selectors | Its own polite live region `parts-live` (no `role="status"`, `data-state` or `.state`, lesson 11); the result takes focus on every replaced state; headings per region; the links in a labelled `nav`; server words in `.part-text` (`pre-wrap`, `overflow-wrap: anywhere`; FIX-HO-011's edits to `text-bound.ts`, `blockquote` and `.finding-text` are not repeated); axe on every state of both browser specs | |

**D-3 details (the adopted option).**

- **Route:** `GET /api/v1/technician/work-orders/{workOrderId}/parts`, operation `getInstalledPartsAsTechnician`, query `GetInstalledParts`, under the existing `TECHNICIAN_WORK_ORDER_READ`.
- **Shared table:** it sits in the shared technician read table beside `/findings`, so it inherits the actor check, the live-assignment check and the byte-identical non-participant refusal (lessons 1 to 3).
- **Response:** the technician-only `InstalledPartsResponse`, with these fields, all required:
  - `work_order_id`;
  - `parts`: every `InstalledPartResponse`, superseded ones included, in the repository's order;
  - `work_order_version`;
  - `can_record_part`;
  - `correctable_part_ids`.
- **The options:** a new pure function, `installedPartWriteOptions(workOrder, parts, tasks, scope)`, beside `findingWriteOptions`. It **runs `prepareInstalledPart` itself** on a would-be part with no task, once as a first record and once per part as the part it would correct. Only `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` answers "no part now", and only `ROW_ALREADY_SUPERSEDED` answers "not correctable". Anything else is a defect and propagates.
- **Loads:** the read loads the parts, the tasks and the scope history with the same set queries the command uses, in the read's own transaction. There are no per-row loads and no call to another domain beyond the technician checks every sibling read makes (lesson 8). The list is not paged, as the siblings are not (F8).
- **Staff:** no staff route reaches this query (the shared table is `/technician/...`, audience `technician`). Inside the domain, a staff viewer gets the parts with `can_record_part: false` and no correctable part, as the sibling findings read answers (tested).
- **Household:** a household viewer gets the non-participant refusal (the homeowner's view of completed work is OD-W7-09).

None of D-1 to D-11 is a Constitution section 31 trigger. D-3 is an additive read under an existing permission inside one domain (lead ruling: no ADR), with contract, tests and pins.

## 3. The settle table (`lib/parts.ts`)

| Server answer | State | Copy (gist) |
| --- | --- | --- |
| 200 (first answer or replay) | `saved` | "Part recorded. Fixora confirmed it." The form empties and the list is read again |
| 403, 404 | `forbidden` | "Fixora did not let you record this part." Nothing was saved; no reason is claimed; the words are kept |
| 409 `SERVICE_WRITE_NOT_ALLOWED_IN_STATE` | `not_now` | "Parts cannot be recorded on this job right now." Nothing was saved; the scope screen shows where the job stands |
| 409 precondition `ROW_ALREADY_SUPERSEDED` or `SUPERSEDED_ROW_UNKNOWN` | `correction_stale` | "The part you were correcting has already been corrected." Nothing was saved; the history is read again |
| 409 `VERSION_CONFLICT`, another precondition or conflict (`SERVICE_SCOPE_APPROVAL_REQUIRED` included) | `changed` | "The job changed, so this request saved nothing" |
| a reused key, `SERVICE_IDEMPOTENCY_MISMATCH` | `key_reused` | "This request saved nothing" |
| 400 | `invalid` | "Fixora did not accept this part as written", naming the fields in plain words (`installed_at` as "the time it was recorded") |
| 503, rate limited, session expired, provider unavailable | `not_delivered` | "It was not saved." "Try again" resends the same key and body |
| timeout, offline in flight, in progress, unreadable, `DATABASE_COMMIT_UNKNOWN` | `unconfirmed` | "It may or may not have been saved." "Check with Fixora" resends the same key and body |
| `API_ACTOR_NOT_REGISTERED` | `refused` | "Fixora did not take this request." Nothing was saved; the key is resolved |
| anything else | `failed` | Unknown: the key is kept, "may or may not", with the support reference |
| (offline at the tap) | `offline` | "You are offline, so nothing was sent." Nothing is stored; the words are kept |

## 4. Completability (rule 7)

| Server state (as the screen reads it) | What the screen shows and offers |
| --- | --- |
| No work order of the job in the person's lists | "Fixora lists no work order of this job for you, so no part can be recorded here. My jobs shows the jobs Fixora holds for you." + Read the parts again + links to the scope, the scope change and My jobs |
| Not accepted, scope not confirmed, work not started, a change pending, a rejection waiting, cancelled (OD-SVC-004-01) | The list (read-only; a pending change and a rejection are not `IN_PROGRESS`) + "Fixora does not offer recording a part on this job right now. The scope screen shows where the job stands." (review m4: no copy restates the command's state rule) + the links; the typed words are kept and shown. The sentence is chosen from `can_record_part` alone |
| In progress | The form; Correct on the server's correctable parts |
| Completed, assignment ended, technician suspended, foreign, unknown | The one neutral refusal: "The parts of this job are not available to you. Fixora is not showing the parts of this job to you. My jobs shows the jobs Fixora holds for you." + Read again + links (the read answers 403 alike, lesson 1) |
| An outage | The error state with the support reference and "Try again", or, on a background re-read, the last view with the notice |

## 5. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 A part round-trips and appears in the list after server confirmation | Browser, **unmocked** `tests/e2e/src/specs/tech-011-parts.spec.ts` (no `page.route`), steps in order: <ul><li>the visit arrives through the real Fulfillment routes and the work order is created by the real staff route;</li><li>the scope is confirmed and work started on the scope SCREEN;</li><li>the parts screen is opened from the scope screen;</li><li>an empty part is refused on the page (`aria-invalid` on both required controls, focus on the first, nothing sent);</li><li>a double tap records ONE part (one POST, one key), and the list equals the real `getInstalledPartsAsTechnician`;</li><li>the device keeps nothing.</li></ul> Unit `parts.test.ts`, component `parts.test.tsx` |
| AC-2 A correction appends and never rewrites a prior entry | Unmocked: Correct fills the form, and Correct is then not offered over the typed words. The correction is recorded. The real read holds both parts with the first byte-for-byte unchanged and `correctable_part_ids` naming only the correction. The screen marks both from the link and offers Correct only on the correction. A second correction of the first part through the API is 409 `ROW_ALREADY_SUPERSEDED`, and a reload shows the same history. Mocked: a correction whose target was corrected meanwhile. Domain integration and API integration (below) |
| AC-3 No price field | Source scans (no money word in any parts file; the body is exactly the contract fields); unit (a body with a price copies nothing; the contract request has no money field); component (no money word in any state); unmocked (`main` holds no money word); mocked (the sent body's keys are exactly the contract's) |
| D-3 server read | Domain unit `child-writes.test.ts` (4 new): <ul><li>the state cross-product: every work-order state x four part histories x five scope histories answers without a defect and exactly as `prepareInstalledPart`, only `IN_PROGRESS` open;</li><li>a part is correctable exactly once;</li><li>nothing is correctable when no part may be recorded;</li><li>a defect propagates.</li></ul> Domain integration `application.integration.test.ts`: the list, version, options, correction, staff false and empty, pending change false. Domain `authorization-matrix.integration.test.ts`: the query in every per-viewer row; the household refused; colleague, another company, suspended, displaced and unknown get the one refusal. API integration `service-routes.integration.test.ts`: over HTTP, no money word, the second correction refused, and, for unknown id, other company, same-company colleague, homeowner, stranger, suspended assignee and ended assignment, the status, the body's top-level keys (exactly `error` and `meta`) and the whole `error` block are equal to the stranger's; `meta` (request ids) is the only part not compared (review m5). `service-matrix.integration.test.ts`: the row against 14 actor kinds |
| Rules 4 to 8 | Unit settle table, intent store, bounds; component per state; mocked contract-guarded `tech-011-parts-states.spec.ts` (signed-out, a lost send then the check with the same key and body, offline, four refusals, a stale correction, a failed background re-read, a closed state, a refused read, a 4000-code-point unbroken description and 200-code-point details at 360 px with no horizontal scroll); the whole technician browser project |

## 6. Open decisions and gaps

No founder decision is opened; nothing is invented. OD-W5-04 and OD-W5-12 are decided (section 1.2). Registered in `docs/execution/wave-5/founder-decisions-needed.md` as lead gaps:

- **G-TECH-011-2:** no record says that no parts were used. The screen says "No parts are recorded on this job" as a statement of what the server holds.
- **G-TECH-011-3:** planned parts are not recorded; only installed ones are.
- **G-TECH-011-4:** no read of work tasks exists and no screen records one (FIX-TECH-012 is the likely home).
- **G-TECH-007-2 (open):** the part store follows the same interim rules (noted in the register).
- **G-TECH-011-1** (the missing read) is closed by D-3.
- **G-TECH-011-5 (review m1):** no server bound or server stamp on `installed_at`; a correction from a skewed clock can be listed above the part it corrects (the marks stay right: they come from the link). No bound is invented.
- **G-TECH-011-6 (review N6):** no bound on parts per work order; the options are quadratic in the list. No value is invented.
- **G-TECH-011-7 (review N5, lead follow-up for the shared path):** every technician read, this one included, holds its transaction across the Supply and Fulfillment checks in `visibleWorkOrder` (inherited; this lane adds no call).
- **Review N10:** G-TECH-011-3 stays open. The Technician App Specification section 5's "used/planned" is only partly delivered, so the reconciliation must say "used parts only".

## 7. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | FIX-TECH-012 (completion checklist) decides whether completion needs a "no parts used" fact (G-TECH-011-2) and builds the task read and screen (G-TECH-011-4). The pattern is this plan's D-3 | FIX-TECH-012 / the lead |
| H-2 | FIX-TECH-016 (offline queue) must decide whether a part record may be queued. OD-W5-12 A says nothing is queued now; the specification lists parts among the "allowed mutations" only by that decision | FIX-TECH-016 |
| H-3 | FIX-VS-005 can drive the screen with the test ids of `tech-011-parts.spec.ts`: `scope-parts-link`, `part-description`, `part-quantity`, `part-manufacturer`, `part-model`, `part-serial`, `record-part`, `part-result`, `part`, `part-text`, `part-item-quantity`, `correct-part`, `part-corrected`, `part-corrects`, `parts-empty`, `parts-closed` | FIX-VS-005 |
| H-4 | Home Intelligence's equipment feed (FIX-SVC-004 H-3, FIX-VS-008) needs its own facade read of the part details; this technician read is not it (it authorises a technician) | FIX-VS-008 / FIX-HOME-008 |
| H-5 | **No published response another app builds was changed:** `InstalledPartsResponse` is new and technician-only. Nothing touches `CurrentScopeResponse` or the work-order bodies that the unmerged FIX-HO-011 branch (#430) constructs. FIX-TECH-009's H-5 hazard is unchanged by this branch | the lead at merge |

## 8. Completion record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`.

**Server (D-3; HIGH look).**
- **Rule:** `installedPartWriteOptions` and `acceptsUnless` in `domains/service-execution/src/domain/state-machines/child-writes.ts`.
- **Query:** `getInstalledParts` in `application/queries/queries.ts`.
- **Types and wiring:** `InstalledPartsDto` in `domain/aggregates/dto.ts`, exported from `contracts/public.ts`; the application entry `queries.getInstalledParts` in `contracts/application.ts`; the route row in `apps/api/src/routes/service-execution.ts`.
- **Contract:** `GET .../parts` and `InstalledPartsResponse` in `contracts/api/openapi.yaml`; regenerated `contracts/generated/api/openapi.json`, `operations.json` and `packages/api-client/src/generated/*`.
- **Manifest:** the query line `GetInstalledParts` in `domains/service-execution/manifest.yaml`.
- **Specification amendments of 2026-11-25:** the Service Execution specification (a "**Section 8, Query contract.**" bullet adding `GetInstalledParts`) and the API and Contract Specification (section 14, which lists technician routes).
- No permission, policy, event, migration or state. **No migration placeholder appears anywhere.**

**Client.**
- **New:** `lib/parts.ts`, `lib/part-intents.ts`, `components/parts.tsx`, `app/jobs/[requestId]/parts/page.tsx`, and their unit tests (`parts.test.ts`, `part-intents.test.ts`, `parts.test.tsx`).
- **Changed:**
  - `components/scope.tsx`: the "Parts used on this job" link, not drawn while busy.
  - `lib/routes.ts`: `partsPath`.
  - `lib/app-context.tsx`: the part sends clear at every sign-out.
  - `app/globals.css`: `.part-text`.
  - Tests: `lib/source-scan.test.ts`, `lib/routes.test.ts`, `components/scope.test.tsx`.
- **Browser:** `tests/e2e/src/specs/tech-011-parts.spec.ts` (unmocked) and `tech-011-parts-states.spec.ts` (mocked, contract-guarded).
- **Docs:** this plan; the Wave 5 register (G-TECH-011-2 to 4; G-TECH-007-2 names the part store); the requirement's note of 2026-11-25 and status IN PROGRESS.

**Pins (measured on this branch; old -> new).**

| Pin | Old | New | Where |
| --- | --- | --- | --- |
| API routes | 221 | 222 | `bootstrap.integration.test.ts` |
| Published operations | 221 | 222 | `contracts:validate` |
| Routes with access | 218 | 219 | `api.contract.test.ts` |
| Service Execution routes | 32 | 33 | `routes/service-execution.test.ts` and the FIX-SVC-005 HTTP matrix, both inventories |
| Service Execution technician routes | 17 | 18 | `routes/service-execution.test.ts` |
| Domain authorization matrix | 10 queries + 1 | 11 + 1 | `getInstalledParts` in the inventory and the per-viewer rows |
| Technician app operation allowlist | 34 | 36 named operations | `getInstalledPartsAsTechnician`, `recordInstalledPart` |
| `localStorage` allowlist | three files | three files | the new store uses `job-intents.ts` |
| Planning-docs check | 155 | 156 files | this plan |

- **Unchanged:** staff routes, the permission census, declared policies, retention classes and events (182 types, 105 contracts).
- **Other moves:** the FIX-TECH-004 derived set gains the three parts files as required members; the FIX-TECH-008 scope-screen link scan admits `parts`; the domain contract test lists `getInstalledParts` with the section 8 amendment.

### 8.1 Test evidence

| Suite | Result |
| --- | --- |
| Battery: `pnpm install --frozen-lockfile --offline`, `pnpm build` (54 tasks), `pnpm lint` (90 tasks; one pre-existing homeowner warning, no file of this branch), `pnpm format:check`, `pnpm typecheck` (88), `pnpm test:architecture` (31 passed), `contracts:validate` (222 operations, generated artefacts current, baseline compared), `test:contract` (47 tasks), `events:validate` (182 / 105), `bundles:check`, `check-planning-docs` (156 files), `workspace:test` (1446 passed, 0 failed) | all exit 0 |
| Service Execution unit (whole package) / contract | 24 files, 308 passed (`child-writes.test.ts` 37, 4 new) / 3 files, 56 passed |
| Service Execution integration (whole package; database `fixora_tech011`, Redis 8) | 17 files, 222 passed |
| API integration `service-routes`, `service-matrix`, `authorization-matrix`, `bootstrap` | 4 files, 68 passed |
| API unit (whole package) | 51 files, 1030 passed |
| `@fixora/api-client` unit | 3 files, 35 passed |
| Technician app unit (whole package) | 47 files, 875 passed, 1 todo |
| Browser, **unmocked** `tech-011-parts.spec.ts` (real E2E composition, no `page.route`: the visit arrives through the real Fulfillment routes, the work order is created by the real staff route; in the first test the scope is confirmed and work started on the scope SCREEN, and the part is recorded and corrected on the parts SCREEN; before work starts; a stranger) | 3 passed |
| Browser, mocked `tech-011-parts-states.spec.ts` (every 2xx held to the contract) | 12 passed |
| Browser, whole technician project (`--no-deps`, database `fixora_tech011_e2e`, Redis 9, ports 5510 to 5516) | 198 passed, 0 failed (FIX-TECH-009's record: 183; this lane adds 15; FIX-TECH-008's and FIX-TECH-009's double-tap tests pass with the new scope link) |

### 8.2 Break-by-hand (committed tree first; each restored with `git checkout -- <the one file>`; the tree was clean after each)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| S1 | `installedPartWriteOptions` always offers a part | unit "the state cross-product ...", "nothing is correctable when no part may be recorded" |
| S2 | every part correctable (supersession ignored) | unit "the state cross-product ...", "invariant 6: a part is correctable exactly once ..." |
| S3 | the read passes no parts to the rule | domain integration "FIX-TECH-011 D-3: GetInstalledParts lists every part ..." |
| S4 | the route row removed | API unit "the thirty-three operations ...", "technician routes are organization-typed ...", contract "declare the same operations ...", "each operation publishes exactly the codes ..." |
| S5 | the household not refused | domain integration "every per-viewer query: the assignee, the homeowner and staff read; ..." |
| C1 | a truthy non-boolean opens the form | unit "only the exact boolean true, with a usable version, opens the form ..." |
| C2 | the body carries a field beyond the contract's | unit "calls recordInstalledPart with exactly the contract fields ..."; source scans "restates no rule ...", "OD-W5-04: ... the body is exactly the contract fields" |
| C3 | an unknown answer resolves the key | unit "only a definitive answer resolves the key ..." |
| C4 | Correct offered over typed words | component "rule 5: Correct (which fills the form) is offered only while the form is empty" |
| C5 | the offline check removed | source scan "the store is fed only the typed words ... nothing is sent while offline ..." |
| C6 | the sign-out cleanup not registered | source scan "the sign-out clears the part data of this device ..." |
| C7 | a failed background re-read replaces the view | source scan "the sign-out clears the part data ... latest-read gate" (the rule 6 pin) |
| C8 | `aria-invalid` removed from the controls | component "a problem is on the control itself (aria-invalid) ..." |
| C9 | the scope screen's parts link drawn while busy | component "FIX-TECH-011 D-1 ... never while a send or a re-read is in flight" |
| C10 | an empty optional field sent as `""` | unit "an optional detail is absent when only spaces are typed ..." |
| C11 | a correction of an unlisted part accepted | unit "a correction of an unlisted part makes the whole answer unreadable" |
| B1 | a refusal clears the typed words | browser mocked: the four refusal tests and "a correction whose part was corrected meanwhile ..." |
| B2 | a stored send resent by itself on load | browser mocked "a lost record ... a reload sends nothing by itself ..." |

B1 and B2 were broken in one technician build (different code paths in `components/parts.tsx`): 6 of the 15 parts browser tests failed, each on its own assertion. The unmocked tests drive no refusal and no reload of a stored send, so they pass under both breaks.

### 8.3 Not run

- The repository-wide `pnpm test:integration` and `pnpm test:e2e` (by instruction).
- The chromium and pwa projects: no homeowner file changed, and the technician project ran with `--no-deps`.
- `platform/database` integration and `db:validate`: no migration.
- The other apps/api integration suites: the shared harness is unchanged.
- Anything deployed. No network use (no fetch, pull or push), no pull request.
- `apps/api/dist/e2e` was rebuilt by hand (`pnpm run build:e2e`), and the technician app rebuilt after the browser break and again at the end.
- A break of `acceptsUnless`'s precondition name is not caught: with valid data only `ROW_ALREADY_SUPERSEDED` can arise on a listed part, so no input distinguishes it. It is recorded, not tested.

## 9. Review record (tier STANDARD, with a HIGH look at the server read; one independent reviewer, 2026-11-25)

Draft PR #433 at `18b45515`. Verdict: no Blocker, no Major, five Minors and notes; all Minors fixed on the branch in `4c2e5232` and the commit after it. The server code was not changed in this round (one API integration assertion was added).

| Item | Finding | Outcome |
| --- | --- | --- |
| m1 | "Fixora records the part as installed at the time you record it" was not true: the time is this device's clock at the tap, and the server accepts any finite instant | The note now says "The installed time sent is this device's clock when you tap Record; Fixora keeps the time it is sent" (`part-time-note`). Lead gap G-TECH-011-5 is registered: no server bound or stamp on `installed_at`, and the list ordered by it can put a skewed correction above the part it corrects (the marks stay right: they come from the link). No bound is invented |
| m2 | D-6 and section 8 said a double tap sends one request because the same body begins the same intent; `installed_at` is fresh at each tap | D-6 now says `sendingRef` is the guard, and the store refuses (`blocked`) a second tab or a different send while one is unresolved |
| m3 | "Forget it on this device" restored the words as a new part (`correcting: null`), so re-recording a forgotten correction would add a second first record | `draftOfSent` (pure, unit-tested) refills the form from the stored body with `correcting` kept. Forget and a refusal both use it (source scan: three uses, forget through `setDraft(draftOfSent(mine.body))`). The re-read still drops a target the server no longer offers. Mocked browser test: a lost correction, a reload, then Forget gives back the correction form |
| m4 | "Parts are recorded while work on the job is in progress" restated the command's state rule in copy | The sentence is removed. The closed state says "Fixora does not offer recording a part on this job right now. The scope screen shows where the job stands." A component test pins that no "in progress" wording appears |
| m5 | The HTTP refusal comparison checked the status and the `error` block only | The shared `answer` helper of `service-routes.integration.test.ts` now also compares the body's top-level keys, and the parts test asserts they are exactly `['error', 'meta']`, so a 403 carrying `data` fails. Section 5 states what is compared (status, keys, the whole `error` block; `meta` request ids are not compared) |
| N1 | Reviewer note N1 | Recorded as the reviewer describes it in the PR #433 review; its text was not in this lane's instructions, so no change was made for it here |
| N5 | The read transaction spans the Supply and Fulfillment calls in `visibleWorkOrder`, inherited from every sibling read | Registered as a lead follow-up for the shared path: G-TECH-011-7 |
| N6 | No bound on parts per work order; the options are quadratic | Registered as gap G-TECH-011-6; no value is invented |
| N10 | "Used/planned" is only partly delivered | G-TECH-011-3 stays open; the reconciliation must say "used parts only" (section 6) |

### 9.1 Break-by-hand of the review (committed tree first; each restored with `git checkout -- <the one file>`)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| R1 | the time note claims a server time again | component "can_record_part true: labelled controls, each described ..." |
| R2 | "Forget it" refills the form as a new part (`correcting: null`) | source scan "the store is fed only the typed words ..." (the `draftOfSent` pin); browser mocked "review m3: a lost correction that is forgotten comes back as the correction ..." |
| R3 | `draftOfSent` drops the corrected part | component "a forgotten or refused correction comes back as the correction, not as a new part" |
| R4 | the state rule back in the closed-state copy | component "can_record_part false: no form, no Correct, a sentence that points to the scope screen ..." |
| R5 | a 403 body carries `data` (`toErrorResponse` in `platform/errors`, rebuilt for the run and rebuilt again after the restore) | API integration "FIX-TECH-011 D-3: the parts read over HTTP ... every non-participant answers exactly like the Authorizer deny" |

The first version of the m3 browser test did not catch R2: the words typed before the lost send were still in the form, so Forget did not need to refill it. The test now reloads first, so only the stored send can bring the words back, and it fails under R2.

### 9.2 Evidence of the review round

| Suite | Result |
| --- | --- |
| lint (90 tasks), format:check, typecheck (88), check-planning-docs (156 files), workspace:test (1446 passed, 0 failed) | all exit 0 |
| Technician app unit | 47 files, 876 passed, 1 todo (one new test) |
| API integration `service-routes.integration.test.ts` | 10 passed |
| Browser, `tech-011-parts.spec.ts` (unmocked) and `tech-011-parts-states.spec.ts` (mocked, contract-guarded) | 16 passed (3 + 13; one new) |
| Browser, whole technician project (`--no-deps`, database `fixora_tech011_e2e`, ports 5510 to 5516) | 199 passed, 0 failed (198 at the first record; one test added) |

Not run in this round: the Service Execution suites, `service-matrix` and the other apps/api integration suites, contracts:validate, test:contract and events:validate (no server, contract or event change in this round), the chromium and pwa projects, anything deployed.
