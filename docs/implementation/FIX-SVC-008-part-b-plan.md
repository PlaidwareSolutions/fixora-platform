# FIX-SVC-008 Part B - Phase 1 Plan (technician: "Fitted to" on the parts screen)

**Requirement:** `docs/requirements/wave-7/FIX-SVC-008.md` (IN PROGRESS), Primary Flow step 4 and the client-side acceptance criteria. Part A (server) is `docs/implementation/FIX-SVC-008-plan.md`; this is its hand-off H-1 (section 0, "Part B"). The requirement file has no Parts section: the split is recorded in the Part A plan, section 0, and the lead records it in the ledger. This plan does not touch the requirement's Status line.
**Branch / worktree:** `req/FIX-SVC-008-part-b-fitted-to`, `/Users/nawaz/projects/fixora-wt-svc008b`. The plan was written on `origin/train/2026-12-01` at `47a323b3` (the technician stack and Part A of batch PR #516). Verified on that head: `listTechnicianPropertyEquipment` is in `contracts/api/openapi.yaml` (line 17090) and in the generated client (`packages/api-client/src/generated/operations.ts`, `types.ts`). Plan only: nothing is built on these commits.
**Build base (lead ruling 4, session A, 2026-11-29):** Part B is built on top of the FIX-TECH-019 branch (`req/FIX-TECH-019-a11y-observability`, `238f5c26`) once train 1 lands. The base is the FIX-TECH-019 head after train 1. At build time this branch is rebased onto that head, and section 2 is re-verified there (Part A and FIX-TECH-019 both present). The FIX-TECH-019 follow-ups are part of Part B (D-12, D-13, section 4):
- the `lib/telemetry/server-codes.ts` row for `listTechnicianPropertyEquipment` (T-SC-0, T-SC-2);
- the rerun of the accessibility baseline's parts row, with the new "Fitted to" states as audit rows.

**Lead rulings folded in (session A, 2026-11-29):**
1. Only items that carry a category are offered, as a fail-closed placeholder: **OD-SVC-008-B1**, Wave 7 register, next to G-SVC-008-1.
2. The renewal retry on the job-intent screens is **G-OWNER-BIND-2** (Wave 5 register). It is not fixed here.
3. The pending and unsaved views show one "Fitted to" line with the picker's label.
4. Part B stacks on FIX-TECH-019 (above).
5. **Second ruling, on question 1 (option 2).** Part B may add an **optional** case equipment option to the E2E control server's `/fulfillment/offers` seed and to `seedVisit`. The limits:
   - only `apps/api/src/test-support/e2e-server.ts` and the `tests/e2e` seed helper may change;
   - no product route, contract or domain code;
   - absent means today's behaviour, so every existing spec is untouched;
   - the seed goes through the owning domains' operations;
   - the E2E guard (`assertLocalTestRun`, `e2e-guard.ts`) stays as it is.

   T-U-2 and audit row T-A-3 stay real-server tests. **If anything else in `apps/api` must change, the builder stops and tells the lead.** Checking the code at plan time found that the ruling as worded does not fit (F16), so that stop was reported at plan time; ruling 6 answered it. G-TECH-019-3 (the E2E API log level, in `e2e-server.ts`) is done by the lead after this branch is stacked, so the two do not conflict.
6. **Third ruling (way (a)).** The test-support scope widens by `apps/api/src/test-support/e2e-fulfillment.ts`:
   - an optional `diagnostic_case_id` on `/fulfillment/offers` (`e2e-server.ts`) is carried into the existing request insert in `seedFulfillmentWorld`; absent keeps `randomUUID()`;
   - **no new direct write is added**: the existing direct fixture writes are that file's established pattern, and the carried value is the only change.

   The conditions are written as build-time checks and stop conditions in section 7 (C-1 to C-4), and the files in section 6.

**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option or the lead's ruling. No founder, legal or commercial value is set.
**Server, contract, migration, permission, event, configuration key, route:** none. Part A published everything this part needs (F1 to F4). No migration number is taken. The only `apps/api` change is test support under rulings 5 and 6: `e2e-server.ts` and `e2e-fulfillment.ts` (section 6, C-1 to C-4).
**Review tier: HIGH.** It changes what is sent to the server: `recordInstalledPart` gains `equipment_id`, which makes Home Intelligence write technician-confirmed facts (`TECHNICIAN_CONFIRMED`, superseding homeowner facts, Part A D-8). It also changes a stored device body (`fixora.technician.part-intents.v1`).

## 1. Understanding

On `/jobs/[requestId]/parts` (FIX-TECH-011), the technician may say which home equipment item a part was fitted to. The choice is optional: "none" records no equipment and teaches no fact. The items come from `listTechnicianPropertyEquipment`. The chosen id goes out as `equipment_id` on `recordInstalledPart`, and the stored reference is shown from `getInstalledPartsAsTechnician`.

G-SVC-008-1 (founder, privacy, OD-W4-16) is open. Its placeholder is option C: every equipment id, a category key only for the case's own equipment, `null` for every other item. The screen never infers, guesses or carries a category the route withholds, and it holds no rule about which item is "the case's".

**Decision line, 2026-11-29 (founder round 31):** G-SVC-008-1 is DECIDED option A: the server will return every equipment item's id and category key (session B makes that server change). OD-SVC-008-B1 closes with it. The screen rule below stays as planned and will offer every item once that change is in; the pure-narrowing filter and its tests stay, and an item with a null category is still not offered.

**Empty picker, G-SVC-008-2 (session A ruling, 2026-11-29):** when the request's diagnostic case is unknown or STOPPED, the equipment route still answers 200 with ids only and null categories. The filter then offers nothing and the part is recorded without an equipment link (test C-8 covers this state). Part B is built on a base that includes session B's server change (`origin/req/FIX-SVC-008-technician-equipment-categories` at b5091579, train 2), so T-U-2 sees real categories for every item.

**OD-SVC-008-B1 (a fail-closed placeholder, not a decision):** the choice offers only the items whose `category_key` is not null, so no pick is blind. The filter is a **pure narrowing** of the server's list:
- it never adds an item;
- it never relabels one: an item's number N is its position in the server's whole list, so the same item has the same label in the picker, the stored reference and the pending and unsaved views;
- it keeps the server's order.

When the filter leaves nothing, the group shows only "None of these, or not listed", and a part can still be recorded. When the owner rules G-SVC-008-1 option A, every item carries a category and every item is offered, with no client change. The alternative, "offer all items by position", is registered with its trade-offs for the owner.

**The server stays the authority on membership.** Part A refuses an `equipment_id` outside the work order's property with 400 `SERVICE_REQUEST_INVALID`, `details.fields: ['equipment_id']`, and writes nothing. Verified in Part A's tests on this base:
- `apps/api/src/svc-008-equipment.integration.test.ts`, test "D-1, D-2: a part records the equipment of the work order's property; another property's equipment is SERVICE_REQUEST_INVALID and writes nothing" (line 303). It covers another property's equipment and a random id, asserts zero rows, and asserts the serial is absent from the answer.
- `domains/service-execution/src/application/commands/installed-part-equipment.integration.test.ts`, test "D-2: an equipment that is not one of the property's, no list read, or a malformed id is SERVICE_REQUEST_INVALID and writes nothing" (line 188).

So no server gap exists, and the client filter is presentation only.

## 2. Facts verified in code (base `47a323b3`; re-verified on the FIX-TECH-019 head at build time)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `GET /api/v1/technician/service-requests/{requestId}/equipment` (`listTechnicianPropertyEquipment`). 200: `{ data: { request_id, equipment: [{ equipment_id (uuid), category_key (string 1..64 or null) }], systems: [{ category_key }] }, meta }`, `additionalProperties: false`. Access is the brief's rule (`TECHNICIAN_DIAGNOSTIC_BRIEF_READ`, `technician: 'assigned'`, `proveActiveAssignee`). Every request that is not the caller's live assignment, and an archived or unknown property, gets one 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`. Declared errors also include `DIAGNOSIS_RESULT_NOT_READY` (409: the list reads the case's equipment through the brief) and the database and auth codes | `contracts/api/openapi.yaml` lines 17088 to 17148 and 28925 to 28947; `apps/api/src/routes/fulfillment.ts` lines 1104 to 1143 | The list is keyed by the screen's own `requestId`. The screen copies `equipment` only, never `systems` (D-4). 403, 404 and 409 become "not listed"; every other failure stays a failure (D-5) |
| F2 | `InstalledPartRequest.equipment_id`: `[string, null]`, uuid; "absent or null for none. Any other id is SERVICE_REQUEST_INVALID naming equipment_id". The generated type is `readonly equipment_id?: string \| null` | openapi lines 28948 to 28967; `packages/api-client/src/generated/types.ts` line 2621 | D-6, D-8 |
| F3 | `InstalledPartResponse.equipment_id` is **required**, `[string, null]` uuid | openapi line 29461; generated `types.ts` line 794 | The parts read can show the stored reference (D-7). The train already added `equipment_id: null` to the mocked fixtures in `tech-011-parts-states.spec.ts` (line 61) |
| F4 | The server checks the record's `equipment_id` after its actor checks, with its other input checks (Part A D-2, deviation note), against ids read on the decision pool (Part A section 9, MAJOR-1). Another property's id, an unknown id, or an archived property: 400 `SERVICE_REQUEST_INVALID`, `details.fields: ['equipment_id']`, nothing written. Proved by the two Part A tests named in section 1 | Part A plan D-2, section 9; the two test files | The server is the authority (section 1). The settle table gains one field name (D-9). The client checks only against the list it was given (D-8) |
| F5 | The idempotency fingerprint is SHA-256 over canonical JSON of the parsed body. Only `undefined` keys are dropped, so `{ equipment_id: null }` and `{}` are **different** fingerprints | `platform/idempotency/src/http.ts` `canonicalJson`, `requestFingerprint`; `apps/api/src/http/pipeline.ts` line 892 | A stored pre-Part-B body resent with `equipment_id: null` added would answer `SERVICE_IDEMPOTENCY_MISMATCH` (`key_reused`). D-6 sends the key only when an item is named |
| F6 | `lib/part-intents.ts` `bodyOf` reads exactly eight fields. `lib/parts.ts` `sendPart` builds the body field by field, and `source-scan.test.ts` pins that exact body by regex ("OD-W5-04 ... the body is exactly the contract fields"). The Sync Center seeds a stored part intent with no `equipment_id` (`tech-017-sync-center-states.spec.ts` around line 300) and lists the part store (`lib/sync-center.ts` line 86) | files named | Entries stored before Part B must stay readable (D-6). The pinned body regex changes (S-1) |
| F7 | `parseParts` / `partOf` is an allowlist that ignores unknown keys, so today it drops `equipment_id` silently. A part it cannot read whole makes the whole answer unreadable | `lib/parts.ts` | D-7 adds `equipmentId` with the same whole-or-nothing rule |
| F8 | The load effect in `components/parts.tsx` reads `findWorkOrder`, then `loadParts`, under one `ReadGate` token (`latest()`). It calls `setScreen` exactly twice (pinned: "`setScreen(` count 2"). A background re-read failure keeps the last view (`rereadFailed`, rule 6). No polling | `components/parts.tsx` lines 921 to 1008; `source-scan.test.ts` "the sign-out clears the part data ..." | The equipment read joins the same effect and token, after the parts read, and lands in the same `apply` (D-3). No new `setScreen` call |
| F9 | `Draft` has five text fields and `correcting`. `isEmptyDraft` gates "Correct this part" (rule 5). `draftOfSent` refills from a stored body (pinned: three uses). `save` checks `problemsOf` and `isOnline()` before `store.begin` (pinned order) | `components/parts.tsx` | D-2, D-10 |
| F10 | The parts screen sends through the raw `session` and the owner-bound job intent store (`store.get(requestId, owner)`, owner from `findWorkOrder`'s `userId`). The `ownerAllows` / `gate.session` gate of FIX-TECH-OWNER-BIND applies to the five action and pending-intent screens (appointment, visit time, offer, availability, profile), not to the job-intent screens (findings, scope, scope change, parts) | `lib/owner.ts`; `docs/implementation/FIX-TECH-OWNER-BIND-plan.md` F5, MINOR-1, section 10 | Part B keeps the parts screen's owner binding as it is (D-11). The renewal-retry window is G-OWNER-BIND-2 (registered; its own change after Part B) |
| F11 | Parts refuse offline and are not an allowlisted offline type (FIX-TECH-016 Part 1 F5, D-1: the queue holds `service.record_finding` only; Part 2 table: "parts ... refuse, nothing sent or kept") | `docs/implementation/FIX-TECH-016-plan.md` | Unchanged (D-10) |
| F12 | The mocked dispatcher of `tech-011-parts-states.spec.ts` answers 500 `INTERNAL_UNEXPECTED` for any path it does not know (line 141) | that spec | Every existing mocked test would read the equipment list as an outage. The dispatcher gains a default `equipment` handler (200, empty list), held to the contract |
| F13 | E2E precedent for real equipment: the homeowner adds a system and equipment through `POST /properties/{id}/systems` and `POST /properties/{id}/equipment` (`addEquipment`) in `ho-016-records-live.spec.ts` lines 57 to 71 and `ho-003-dashboard.spec.ts`. The request and its diagnostic case are seeded by the E2E control server (`POST /fulfillment/offers`, `apps/api/src/test-support/e2e-server.ts` line 1297), which takes a property but names no case equipment. The API suite names the case's equipment with SQL (`svc-008-equipment.integration.test.ts` line 162), which a browser spec may not do | specs and file named | Over the real E2E server every category is `null`, so under OD-SVC-008-B1 nothing is offered. Rulings 5 and 6 (way (a)) give the unmocked proof of a named round trip (T-U-2, section 7 C-1 to C-4) |
| F14 | **FIX-TECH-019 is not in the planning base.** It lives on `origin/req/FIX-TECH-019-a11y-observability` (`238f5c26`), not an ancestor of the train. It adds `lib/telemetry/events.ts` (catalog), `server-codes.ts` (the contract `errorCodes` of exactly the operations the app calls, pinned by T-SC-0 and T-SC-2), the strict reporter, `observeApi` (every API failure reports `api_failed`), and the A1 to A10 baseline in `tests/e2e/src/specs/tech-019-a11y-baseline.spec.ts`, whose parts row uses the marker `[data-testid="part-form"]` | `git show origin/req/FIX-TECH-019-a11y-observability:docs/implementation/FIX-TECH-019-plan.md` sections 2 to 4, 9, 10 | It becomes the build base (ruling 4). Its follow-ups are part of Part B (D-12, D-13) |
| F16 | **The offers seed (ruling 5), checked at plan time.**<ul><li>`e2e-server.ts` only parses the body (line 1297: `property_id`, `requester_token`, `with_region`) and calls `seedFulfillmentWorld`, which lives in **`apps/api/src/test-support/e2e-fulfillment.ts`** (line 48). The ruling does not name that file.</li><li>`seedFulfillmentWorld` writes every fixture row by **direct SQL** (`INSERT INTO fulfillment.service_requests`, `supply.*`, `identity.*`, lines 63 to 166), not through domain operations.</li><li>It sets the request's `diagnostic_case_id` to `randomUUID()`, a case that does not exist.</li><li>The equipment list names a category only for the case's equipment as the brief reads it. `getTechnicianDiagnosticBrief` (`domains/diagnosis-ai/src/application/queries/diagnosis-queries.ts` lines 298 to 305) answers `DIAGNOSIS_RESULT_NOT_READY` unless the case is published with a recommendation and not stopped. The composition treats an unknown case as no case (`apps/api/src/composition/technician-brief.ts` line 85).</li><li>A published case naming the equipment can be made through real routes and existing control steps: `POST /diagnostics` accepts `equipment_id` (`CreateDiagnosticCaseRequest`), and `tests/e2e/src/harness/review-flow.ts` (`concludedCase`, `allowedInReview`, `advanceCase(..., 'publish')`) drives it through the real review routes and the control server's `/diagnosis/advance`.</li><li>A fully real booking from such a case (`POST /service-requests`, matching, dispatch) is the `vs-004-book-match-dispatch.spec.ts` precedent.</li></ul> | files named | <ul><li>A literal "case equipment id" on the seed cannot name a category: the request must reference a **real, published case** that names the equipment. The equipment is named through the real routes, so the seed option is a case id.</li><li>Carrying that id into the request row changes a value in `e2e-fulfillment.ts`'s existing direct SQL write. That is outside ruling 5's file list, and not "through the owning domains' operations". The lead ruled way (a) (ruling 6).</li><li>Today's E2E world answers the list 200 with every category `null` (the unknown case is no case). That settles section 7's "verify first" for T-U-1.</li></ul> |
| F15 | The brief shows a category key as its raw server text (`equipment-category`, `components/brief.tsx` line 133). A radio group in a `fieldset` with a `legend`, `label htmlFor` per radio and the problem named by the fieldset's `aria-describedby` is the app's precedent (`components/evidence.tsx` lines 377 to 404; FIX-TECH-019 A7 reads a group's description) | files named | D-1 |

Nothing stops the work. No server, contract or migration change is needed.

## 3. Decisions

| ID | Topic | Adopted option | Alternatives rejected, and why |
| --- | --- | --- | --- |
| D-1 | **The control, and OD-SVC-008-B1** | Inside the form's "Optional details" fieldset, after the serial number, a nested `fieldset` `part-equipment` has the legend "Fitted to". **Radios** (name `part-equipment`): "None of these, or not listed" (`part-equipment-none`, checked by default), then one radio per **offered** item (`part-equipment-<n>`, value the item's id), each with a `label htmlFor`. **Offered** = `offeredEquipment(items)`, a pure function: the items whose `category` is not null, in the server's order, each keeping its own number. It never adds, reorders or relabels. **Label** (`equipmentLabel`): "Equipment item {n}, {category}", where n is the item's position in the server's whole list and the category is the server text in `part-text`, never mapped or translated. **Help** (`part-equipment-help`, named by the fieldset's `aria-describedby`): "Optional. Choose the home equipment item this part went on. If it is not listed here, choose None of these." When nothing is offered, the group holds only the none radio and the help | Offering every item by position (OD-SVC-008-B1 option B, registered for the owner: blind picks could write confirmed facts on the wrong item). A `select` (hides the options; no app precedent; FIX-TECH-019 found `select` has no 44 px minimum). Showing the equipment UUID (an identifier of the homeowner's record, useless to a person). Hiding the group when nothing is offered (the person would not learn that no item is listed; the none radio states it) |
| D-2 | **Draft and rule 5** | `Draft` gains `equipmentId: string \| null` (in memory). `EMPTY_DRAFT` has `null`. `isEmptyDraft` is false when an item is chosen, so "Correct this part" never replaces a choice. `draftOfSent` refills it from `body.equipment_id`. "Correct this part" fills it from the earlier part's `equipmentId`, but only when that id is **offered** now (else `null`, with the D-3 notice) | Leaving the choice out of `isEmptyDraft` (Correct would silently overwrite a pick) |
| D-3 | **Reading the list, bound to the read** | The list is read **inside the existing load effect, after the parts read, under the same gate token**. It is read only when the parts read is `parts` and the screen needs it: `view.canRecord` is true or a part has an `equipmentId` (least data). `Screen` `ready` becomes `{ phase: 'ready', view, equipment }`, where `equipment` is an `EquipmentAnswer` or `{ kind: 'not_read' }`. It is set by the same single `apply`, so the list and the parts come from one read and no new `setScreen` exists. A failed **background** re-read keeps the last view and list (rule 6, unchanged). **The choice is bound to the list it was made from.** After each applied read, a chosen id that is no longer offered is set back to `null`, and the notice `part-equipment-gone` reads: "The equipment item you chose is no longer listed by Fixora. Choose again, or record the part without it." Unlike the correction target (FIX-TECH-011 D-5), this is not silent: a silent drop would record a part without the item the person chose | A separate effect or attempt counter for the list (two reads that could apply out of step). Reading the list in parallel with the parts (it then runs even when the parts read refuses). Dropping a vanished choice silently (it changes what the Digital Twin learns) |
| D-4 | **The list as an allowlist** (`lib/parts.ts`) | `parseEquipment(raw, requestId)` returns unreadable when:<ul><li>`request_id` is not the screen's request id;</li><li>`equipment` is not an array, or an item is not a record;</li><li>an `equipment_id` is not a UUID, or ids repeat (case-insensitive);</li><li>a `category_key` is neither `null` nor server-held text of 1 to 64 code points (`serverHeldText`, the contract's bound).</li></ul>It copies **only** `{ id, number, category }` per item (`number` = 1-based position in the server's list), frozen, in order. **`systems` is never read or copied.** `loadEquipment(api, requestId, correlationId)` answers `{ kind: 'list', items }`, `{ kind: 'not_listed' }` (403, 404, or any 409 including `DIAGNOSIS_RESULT_NOT_READY`), `{ kind: 'unreadable' }`, or the failure as it came | Copying `systems` (the brief shows them; this screen has no use for them). Filtering inside the parser (the stored reference needs every item's number, D-7) |
| D-5 | **When there is no list** | The form is always offered when `can_record_part` is true: picking none is allowed, and a list failure must not block recording. Next to the none radio, in place of the item radios:<ul><li>an empty list, or one with nothing offered (`part-equipment-empty`): "Fixora lists no equipment item to choose for this home, so the part is recorded without naming one.";</li><li>`not_listed` (`part-equipment-not-listed`): "Fixora does not list this home's equipment here, so the part is recorded without naming one.";</li><li>a failure or `unreadable` (`part-equipment-unavailable`): "The home's equipment could not be read just now, so the part can only be recorded without naming one. Read the parts again to try again."</li></ul>In each case `equipment_id` is not sent and the draft's choice is `null` (with the D-3 notice if one was chosen) | Blocking the form until the list loads (an outage of a Home read would stop a Service Execution record). An error state for the whole screen (the parts read succeeded) |
| D-6 | **The body and the stored intent** | `PartBody` gains `equipment_id: string \| null`. `bodyOf` reads:<ul><li>a **missing** `equipment_id` as `null`, so entries stored before Part B, and the Sync Center's, stay readable;</li><li>a UUID as itself;</li><li>anything else as an unreadable entry (dropped, as any malformed entry).</li></ul>**`sendPart` sends the key only when it names an item:** `...(body.equipment_id === null ? {} : { equipment_id: body.equipment_id })`. `null` and "absent" mean the same to the server (F2) but fingerprint differently (F5), so a pre-Part-B stored body is resent byte-identical. The storage key stays `fixora.technician.part-intents.v1`. One key per confirmed action is unchanged: the choice is part of the stored body, so a different choice while a send is unresolved is `blocked` | Always sending `equipment_id: null` (a "Check with Fixora" of a pre-Part-B send becomes `key_reused`, F5). A new storage key `v2` (drops unresolved sends on upgrade, and the old key would need its own clear) |
| D-7 | **One label everywhere (ruling 3)** | The same `equipmentLabel` text ("Equipment item {n}, {category}"; with no category, "Equipment item {n}") is shown in three places. **The id is never rendered.**<ul><li>**Stored reference.** `PartView` gains `equipmentId: string \| null`, read from `equipment_id`; missing or malformed makes the whole parts answer unreadable (the field is required, F3). Each part with an id shows `part-equipment` "Fitted to: {label}", resolved against the current list by id. This covers an item that was named but is not offered now: it is a server fact of the part, and its label carries no category the route withheld. With an id the list does not hold: "Fitted to: a home equipment item that Fixora no longer lists". With no list read: "Fitted to: a home equipment item". A part with `null` shows nothing.</li><li>**Pending view** (`SentPart`, a stored send whose answer is not known): one line `part-sent-equipment` "Fitted to: {label}", from the stored body's `equipment_id` and the current list. With an id the list does not hold, or no list: "Fitted to: a home equipment item". With `null`: "Fitted to: none".</li><li>**Unsaved view** (`UnsavedPart`, the words kept where no form is offered): one "Fitted to: {label}" line when the draft has a choice.</li></ul> | Rendering the UUID. Hiding the reference when the list is unavailable. A separate label in each view (the same item would read differently) |
| D-8 | **Validation before the send** | Only against what the server stated: at `save`, a chosen id must be among the **offered** items of the current list (`offered(equipment, draft.equipmentId)`). If it is not, nothing is stored or sent, and the D-3 notice shows. That case is unreachable after D-3's reset; the check is a guard, pinned by the source scan. The membership rule itself (the work order's property) is the server's (section 1, F4) | Sending any chosen id and leaving it to the server (a vanished pick would be refused by 400 after the person moved on) |
| D-9 | **Settle table** | One row is added to FIX-TECH-011 section 3. `NamedField` gains `equipment_id`, with the words "the equipment it was fitted to". A 400 naming it is `invalid` and names it; the typed words and the choice are kept (`draftOfSent`); the parts and list are read again (the existing re-read). Every other row is unchanged | A new settled kind (the 400 already says "not accepted as written") |
| D-10 | **Offline and confirmation** | Unchanged: a tap while offline stores and sends nothing (parts are not an allowlisted type, F11). No in-place confirmation step is added. A part is correctable (invariant 6), and a technician-confirmed fact is superseded by the technician's own correction (Part A D-8, lead ruling (a)), so the action is not one that cannot be undone | A confirm step for a named item (adds a tap to every part; the correction path exists) |
| D-11 | **Owner binding** | Unchanged: the part store is owner-bound (`store.get(requestId, owner)`, with the owner from the same read), and `components/protected.tsx` remounts the screen on a person change. The list is held in screen state from that owner's read and is gone on remount. **Not in Part B:** the renewal retry on the job-intent screens is **G-OWNER-BIND-2** (Wave 5 register, lead item, ruling 2), its own small change right after Part B, with HIGH review | Adopting `ownerAllows` on parts here (ruling 2: not in Part B; a behaviour change across four screens) |
| D-12 | **Telemetry (on the FIX-TECH-019 base)** | **No new event and no new field.** `parts_viewed` and `installed_part_recorded` stay as they are, and no report carries an equipment id or category (S-4). The list read reports nothing of its own: it is not the screen's read, so `load_failed` would claim a screen failure. FIX-TECH-019's `observeApi` reports any list failure as `api_failed` with the operation id and a declared code. **Part of Part B:** `lib/telemetry/server-codes.ts` gains `listTechnicianPropertyEquipment` with exactly its contract `errorCodes` (from `contracts/generated/api/operations.json`; T-SC-0 pins the copy to the contract, T-SC-2 requires the literal `.call(` name). The catalog `events.ts` is unchanged (T-TS-1 stays equal both ways) | `equipment_list_failed` (a catalog row for what the observer already reports). A field on `installed_part_recorded` saying whether an item was named (not an OD-W5-16 option A field) |
| D-13 | **Accessibility (FIX-TECH-019's ten checks)** | The control is built to pass A1 to A10 on the parts form:<ul><li>A1: axe.</li><li>A2: no horizontal scroll at 320; labels wrap (`part-text`: `overflow-wrap: anywhere` for a 64-code-point category).</li><li>A3: radios are exempt; the existing 44 px rule covers the rest.</li><li>A4: no new heading.</li><li>A5: every radio is labelled.</li><li>A6: the radios are one Tab stop with arrow keys, and no `tabindex`.</li><li>A7: an optional choice has no local problem; a 400 naming `equipment_id` is announced by the result region.</li><li>A8: the gone notice and the D-5 sentences are inside the existing `parts-live` region's announcements.</li><li>A9: no motion. A10: no media.</li></ul>**Part of Part B:** the `tech-019-a11y-baseline.spec.ts` parts row is rerun, and the "Fitted to" states are added as audit rows (T-A-1 to T-A-3, section 4) | A new heading level for "Fitted to" (the `legend` names the group) |

None of D-1 to D-13 is a Constitution section 31 trigger. No ADR.

## 4. Acceptance criteria mapped to tests

The client-side criteria come from the requirement:
- AC-1: "A technician records a part, names the home equipment it was fitted to, and the stored part holds the reference".
- Step 4: "picking no equipment is allowed and records no equipment fact".
- Step 4: "the technician sees nothing of the property beyond what the brief already shows".

Every other criterion is Part A's and is evidenced there.

| Criterion / rule | Test |
| --- | --- |
| AC-1 named item round-trips | **Unmocked** `tests/e2e/src/specs/svc-008-fitted-to.spec.ts` (no `page.route`), test T-U-2. Setup, in order:<ul><li>the homeowner adds a system and two equipment items through the real Home routes;</li><li>the homeowner creates a diagnostic case on that property naming item 2 (`POST /diagnostics` with `equipment_id`), and it is published through the real review routes and the existing control steps (a `review-flow.ts` variant that takes the property and equipment; tests/e2e harness only);</li><li>`seedVisit({ requester: owner, propertyId, diagnosticCaseId })` (way (a), ruling 6): the seeded request is on the same home, the case's own property, and the seed refuses any other (C-2); then en route, arrived, the work order through the real staff route, the scope confirmed and work started on the scope SCREEN, as T-U-1.</li></ul> The page offers exactly "Equipment item 2, {its category}" (equal to the real `listTechnicianPropertyEquipment` answer). Choose it and record: exactly ONE POST, whose body's `equipment_id` is that id. The real `getInstalledPartsAsTechnician` holds it, and the screen shows "Fitted to: Equipment item 2, {category}". Then `checkAccessibility()`. **T-U-2 and T-A-3 are real-server tests (ruling 5).** Supporting evidence: Part A's API test (section 1), mocked T-M-1 and T-M-6, and unit U-4 |
| None is allowed; nothing offered still records (OD-SVC-008-B1) | **Unmocked** T-U-1, in the same spec, with no SQL:<ul><li>the homeowner adds a system and two equipment items through the real Home routes (F13);</li><li>`seedVisit` with that property, then the work order through the real staff route;</li><li>en route and arrived; the scope confirmed and work started on the scope SCREEN (the FIX-TECH-011 journey helper);</li><li>the real list read by the same technician has two items, both `category_key: null` (asserted on the server answer first);</li><li>the group shows only "None of these, or not listed" and `part-equipment-empty`;</li><li>record a part: exactly ONE POST with **no `equipment_id` key**, and the real read holds `equipment_id: null`;</li><li>`checkAccessibility()`.</li></ul>Component C-8. Unit U-4 |
| The filter is a pure narrowing (OD-SVC-008-B1) | Unit **U-8 `offeredEquipment` is a pure narrowing**, over a table of server lists (all null, all categorized, mixed, empty, one item):<ul><li>every output item is `===` an input item;</li><li>the output order is the input order;</li><li>each item's number is unchanged;</li><li>exactly the categorized items are kept;</li><li>the input is not mutated.</li></ul>Seeded fuzzing of 200 lists is run with the same assertions |
| Nothing beyond the brief; no category inferred (G-SVC-008-1 C) | Unit U-1 (only `{ id, number, category }` copied, `systems` never) and U-2 (the label is built from the number and the server's category only). Component C-1: in a list of three with one categorized, only that one is offered, labelled with its server number; a hostile category renders as text. Mocked T-M-1. Source scan S-3 |
| Stored reference, pending and unsaved views (ruling 3) | Component C-4 (the stored reference: an offered item, an item named but not offered, an id not listed, and no list; no UUID in the markup) and C-9 (the pending view's and the unsaved view's line equal the picker's label for the same item; `null` gives "Fitted to: none" in the pending view; no UUID). Mocked T-M-6 (the pending view's line after a lost send) |
| Bound to the list it was read with | Component C-6. Mocked T-M-5: a re-read whose list drops the chosen item, or now gives it no category, shows the gone notice; the choice goes back to none; zero POSTs until the person taps again. Source scan S-2 |
| One idempotency key per confirmed action; pre-Part-B intents | Unit U-4 and U-7. Mocked T-M-6: a lost send naming an item; "Check with Fixora" resends the SAME key and a byte-identical body, `equipment_id` included. Mocked T-M-7: a seeded pre-Part-B stored intent (no `equipment_id`) is shown, and "Check with Fixora" sends a body with no `equipment_id` key, equal to the stored one |
| The server's refusal shown as returned | Unit U-6 (a 400 naming `equipment_id` is `invalid` with that field). Mocked T-M-4: the copy names "the equipment it was fitted to", the words and the choice are kept, and the parts and list are read again |
| No list does not block the part | Component C-2 and C-3. Mocked T-M-2 (empty list) and T-M-3 (a 403 list, then a 500 list: the notices, then a part recorded whose body has no `equipment_id`) |
| Offline: nothing queued | Mocked T-M-8: offline with an item chosen; zero POSTs, nothing stored, the choice kept (extends the FIX-TECH-011 offline test) |
| Accessibility (FIX-TECH-019, D-13) | Component C-7 (fieldset, legend, `label htmlFor` per radio, `aria-describedby` help, no `tabindex`). In `tech-019-a11y-baseline.spec.ts` (unmocked, A1 to A10 at 320 and 1280), the existing parts row is rerun, and new rows are added, each with its marker asserted visible before any check:<ul><li>**T-A-1** "Fitted to" with nothing offered (marker `[data-testid="part-equipment-none"]` and `part-equipment-empty`);</li><li>**T-A-2** a stored reference shown (marker `[data-testid="part-equipment"]`, after T-U-1's record);</li><li>**T-A-3** an offered item chosen (marker `[data-testid="part-equipment-2"]:checked`), in the T-U-2 world (real server, ruling 5).</li></ul>Mocked T-M-9: 40 items, all categorized with 64-code-point categories, at 320 px; no horizontal scroll; axe |
| No money; no telemetry content | Source scans S-1 (the exact body) and S-4 (no report names `equipment` or `category`; the OD-W5-04 word scan still passes). FIX-TECH-019's T-SC-0 and T-SC-2 (the new operation's codes equal the contract's), and T-TS-1 and T-TS-5 (no new name or field) |

**Named unit and component tests.**

- `lib/parts.test.ts`:
  - U-1 `parseEquipment` allowlist: a request mismatch, a non-UUID id, a duplicate id, a 65-code-point or empty category, and a non-array are each unreadable; `null` stays `null`; numbers are 1-based in server order; no `systems` key.
  - U-2 `equipmentLabel` is built from the number and the server category only.
  - U-3 `parseParts` reads `equipment_id` (`null` or UUID); missing or malformed makes the whole answer unreadable.
  - U-4 `sendPart`: the key is present only when an item is named; the body keys are exactly the contract's.
  - U-5 `loadEquipment`: 403, 404 and 409 are `not_listed`; 503 stays a failure.
  - U-6 settle: a 400 naming `equipment_id`.
  - U-8 `offeredEquipment` is a pure narrowing (above).
- `lib/part-intents.test.ts` U-7: an entry with no `equipment_id` reads as `null`; a UUID is kept; any other value drops the entry; another choice while unresolved is `blocked`.
- `components/parts.test.tsx`:
  - C-1 the offered radios, the order, the numbers, none checked by default.
  - C-2 an empty list.
  - C-3 `not_listed`, failed and unreadable: the form is still offered with no item radios.
  - C-4 the stored reference.
  - C-5 Correct fills the choice when it is offered; a chosen item hides Correct (rule 5).
  - C-6 the gone notice.
  - C-7 the accessibility structure.
  - **C-8 nothing offered**: a list of only null categories shows only the none radio and `part-equipment-empty`, the form is offered, and save builds a body with `equipment_id: null`.
  - C-9 the pending and unsaved lines.

**Mocked states** `tests/e2e/src/specs/svc-008-fitted-to-states.spec.ts`. It uses the FIX-TECH-011 dispatcher extended with an `equipment` handler, and every 2xx is held to the contract by `checkMockedAnswer` (`takeContractViolations()` empty after each test). It covers T-M-1 to T-M-9 above; T-M-1 serves one categorized item among three, and only it is offered, with its server number. `tech-011-parts-states.spec.ts` gains only a default `equipment` answer (200, `equipment: []`), so its existing tests keep their meaning (F12).

**Source scans** (`lib/source-scan.test.ts`, FIX-TECH-011 block):
- S-1: the pinned body regex becomes the eight fields followed by `...(body.equipment_id === null ? {} : { equipment_id: body.equipment_id })`.
- S-2: in `save`, the offered-membership check comes before `store.begin`; `setScreen(` is still called twice; the list applies only inside `apply`.
- S-3: the parts files never read `systems` and never name a category literal; the radios are drawn only from `offeredEquipment(`.
- S-4: no `reporter.report` span names `equipment` or `category`.
- `PARTS_OPERATIONS` gains `listTechnicianPropertyEquipment`, and the operation allowlist test follows through the spread.

## 5. Break-by-hand (each on a committed tree, restored after)

1. `sendPart` always sends `equipment_id` (null too): U-4, T-M-7.
2. The send drops `equipment_id`: U-4, T-M-6, and T-U-2 if built.
3. `parseEquipment` copies `systems`: U-1, S-3.
4. A `null` category is rendered as a guessed word (for example the first system's category): C-1, T-M-1.
5. `offeredEquipment` keeps uncategorized items (option B): U-8, C-1, C-8, T-M-1, T-U-1.
6. `offeredEquipment` renumbers the kept items 1..k (relabels): U-8, C-1, C-9.
7. `offeredEquipment` sorts by category (reorders): U-8.
8. Nothing offered hides the whole form: C-8, T-U-1.
9. A vanished choice kept after a re-read: C-6, T-M-5.
10. The offered-membership check removed from `save`: S-2, and C-6 (the send then carries the vanished id).
11. `bodyOf` rejects an entry without `equipment_id`: U-7, T-M-7 (and the Sync Center state spec).
12. A list failure blocks the form: C-3, T-M-3.
13. `isEmptyDraft` ignores the choice: C-5.
14. The 400 field name `equipment_id` not mapped: U-6, T-M-4.
15. The equipment read applied outside the gate token (its own `setScreen`): S-2.
16. The pending view shows the UUID instead of the label: C-9.
17. `listTechnicianPropertyEquipment` left out of `server-codes.ts`: FIX-TECH-019 T-SC-0.

## 6. Files to touch (on the FIX-TECH-019 base)

- `apps/technician/src/lib/parts.ts`: `PARTS_OPERATIONS` gains `listTechnicianPropertyEquipment`; `EquipmentItem`, `EquipmentAnswer`, `parseEquipment`, `loadEquipment`, `offeredEquipment`, `equipmentLabel`; `PartView.equipmentId`; the `sendPart` body; `NamedField` `equipment_id`. These stay in this file, so no new file joins the scanned set or the FIX-TECH-004 derived set.
- `apps/technician/src/lib/part-intents.ts`: `PartBody.equipment_id` and `bodyOf`.
- `apps/technician/src/components/parts.tsx`: `Draft`, `draftOfSent`, `isEmptyDraft`, the `ready` screen's `equipment`, the load effect, `save`, the "Fitted to" fieldset, `PartItem`'s reference, `SentPart` and `UnsavedPart` (one "Fitted to" line each, D-7), `FIELD_WORDS`.
- `apps/technician/src/lib/telemetry/server-codes.ts`: the `listTechnicianPropertyEquipment` row with its contract `errorCodes` (D-12).
- Tests: `lib/parts.test.ts`, `lib/part-intents.test.ts`, `components/parts.test.tsx`, `lib/source-scan.test.ts`, and the FIX-TECH-019 telemetry tests only if a pin counts operations.
- E2E:
  - `tests/e2e/src/specs/svc-008-fitted-to.spec.ts` (new, unmocked; T-U-1 and T-U-2);
  - `svc-008-fitted-to-states.spec.ts` (new, mocked);
  - `tech-011-parts-states.spec.ts` (the default `equipment` answer only);
  - `tech-019-a11y-baseline.spec.ts` (rows T-A-1 to T-A-3).
- **Test support (rulings 5 and 6, way (a); the reviewer checks this).**
  - In `apps/api`, these two files and nothing else:
    - `apps/api/src/test-support/e2e-server.ts`, `/fulfillment/offers`: parses an optional `diagnostic_case_id` (a UUID; anything else is 400 as the other fields are). It passes the seed a case-property reader built on the Diagnosis owner's own query (`diagnosis.application.queries.getDiagnosticCase`, which returns the case's `propertyId`; `domains/diagnosis-ai/src/contracts/application.ts` line 448). No SQL.
    - `apps/api/src/test-support/e2e-fulfillment.ts`, `seedFulfillmentWorld`: `FulfillmentSeed` gains `diagnosticCaseId?` and `caseProperty?` (the reader). **Before the transaction opens**, it throws a test-support error, `TypeError('seedFulfillmentWorld: the diagnostic case is not on the seeded property')`, when a case id is given and either no `propertyId` is given, or the reader answers no case, or the case's property differs. The existing `INSERT INTO fulfillment.service_requests` takes `seed.diagnosticCaseId ?? randomUUID()` in place of `randomUUID()`. No new statement is added.
    - New unit test `apps/api/src/test-support/e2e-fulfillment.test.ts`, beside `e2e-guard.test.ts` (unit config, no database). Its database stub fails the test if `transaction` is ever called. It holds:
      - "seedFulfillmentWorld refuses a diagnostic_case_id whose property is not the seeded property" (another property; no `propertyId`; an unknown case): each throws, and zero transactions are opened;
      - "a diagnostic_case_id on the seeded property is carried into the request insert, and its absence keeps a random id" (the stubbed transaction records the insert's parameters).
  - The E2E guard (`assertLocalTestRun`, `e2e-guard.ts`) is unchanged. No product route, contract or domain code changes. **Anything else in `apps/api` means stop and tell the lead.**
  - In tests/e2e only:
    - `tests/e2e/src/harness/fulfillment-fixtures.ts`: `seedOffers` and `seedVisit` gain an optional `diagnosticCaseId` (absent sends nothing new, so every existing spec is untouched);
    - `tests/e2e/src/harness/review-flow.ts`: a published-case helper that takes an existing property and an equipment id (`POST /diagnostics` with `property_id` and `equipment_id`, then the steps of `concludedCase` and `advanceCase(..., 'publish')`; real routes and existing control steps only).
- Docs:
  - a dated amendment of `docs/03-apps/technician-app-specification.md` (parts: "Fitted to", OD-SVC-008-B1);
  - `docs/implementation/FIX-SVC-008-plan.md` H-1 status line;
  - the Wave 7 register's OD-SVC-008-B1 and G-SVC-008-1 entries gain a "built" note;
  - this plan's implementation record.
- Not edited: `docs/requirements/wave-7/FIX-SVC-008.md` (no Status edit, no Parts section) and nothing under `docs/progress/`.
- Not touched: the product server, `contracts/`, generated files, migrations, manifests, `lib/sync-center.ts` (its part label is unchanged), `lib/telemetry/events.ts`, and `app/globals.css` (unless A2 shows a need).

## 7. Checks for the build

Filtered to the touched packages, with `--concurrency=2`:
- `technician-web` and `e2e-tests`: `build`, `typecheck`, `lint`, unit `test` (FIX-TECH-019's telemetry tests included).
- `pnpm format:check`.
- `pnpm --filter @fixora/architecture-tests run test` and `pnpm test:architecture`, whole.
- `pnpm contracts:validate` (the contract is unchanged) and `pnpm events:validate`.
- `node scripts/engineering-control/check-planning-docs.mjs` and `node --test scripts/*.test.mjs`.
- The browser `technician` project (`--no-deps`, the lane's own ports and database): the two new specs, `tech-011-*`, `tech-017-sync-center-states` (a stored part intent), `tech-019-a11y-baseline` and `tech-019-field-telemetry`, then the whole project.
- **After the test-support change (C-4):**
  - `apps/api/src/test-support/e2e-guard.test.ts` and the new `e2e-fulfillment.test.ts`;
  - the whole `@fixora/api` unit suite, filtered (`pnpm --filter @fixora/api run test`);
  - the apps/api E2E build (`pnpm run build:e2e`);
  - then the **whole** technician browser project, because every spec that seeds a visit goes through the changed helper.

  No integration suite runs: no product server package changes.
- No count pin moves: no route, permission, table, actor or operation is added on the server.

The technician app's operation allowlist grows by one (`listTechnicianPropertyEquipment`).

**Build-time checks and stop conditions (ruling 6).**

- **C-1. The same home and household. Answered at plan time: yes, with no extra seed value.**
  - The seed does not create the home. `seedFulfillmentWorld` already takes an existing `propertyId` and `requesterSubject` (`FulfillmentSeed`, `e2e-fulfillment.ts` lines 22 to 27). It writes `seed.propertyId ?? randomUUID()` into the request (line 104), and `seedVisit({ requester, propertyId })` passes both (`fulfillment-fixtures.ts` lines 157 to 167).
  - The FIX-TECH-011 journey already makes the home first, through the real routes (`createHouseholdFor`, `createPropertyFor`, then `seedVisit`; `tech-011-parts.spec.ts` lines 81 to 88).
  - So the order is:
    1. the homeowner's household and property (real routes);
    2. the system and two equipment items on that property (real routes);
    3. the case on that property, naming one of those items (real route), published (existing steps);
    4. `seedVisit({ requester: owner, propertyId, diagnosticCaseId })`.
  - The household is the property's own (one property, one household), and the requester is the household's owner. Only `diagnostic_case_id` is added, in the two files ruling 6 names.
  - **Stop** if the case-create route accepts an `equipment_id` of another property. The spec then still uses only the property's own items, but the builder reports it to the lead as a Diagnosis finding.
  - **Stop** if keeping them consistent needs anything beyond this. Fallback: way (b) for T-U-2 only, or the mocked spec with the join registered as owed evidence.
- **C-2. A mismatched case is refused.** The seed throws the test-support error above for a case whose property differs from the seeded property, for a case id with no property, and for an unknown case. It does so before any write. The named tests are in `apps/api/src/test-support/e2e-fulfillment.test.ts` (section 6). **Stop** if the owner's query cannot answer a case's property without an actor. A direct read would be the only other way, and that needs the lead.
- **C-3. The brief returns the case's equipment.** Before T-U-2 is written, the published case's `getTechnicianDiagnosticBrief` must answer, through the real equipment route, with `equipment_id` equal to the named item and a state that is not `STOPPED`, so the list carries that item's category. **Stop** and tell the lead if it does not.
- **C-4. After-change checks** (above): `e2e-guard.test.ts`, `e2e-fulfillment.test.ts`, the `@fixora/api` unit suite, `pnpm run build:e2e`, then the whole technician browser project.
- T-U-1: the seeded request names no real case, so the list answers 200 with every category `null` (F16). If it answers otherwise, that is reported, not worked around.

## 8. Hand-offs and what it leaves open

| ID | Item | To |
| --- | --- | --- |
| H-1 | OD-SVC-008-B1 and G-SVC-008-1 go to the owner together. If G-SVC-008-1 is ruled A, every item carries a category, the filter keeps all of them, and OD-SVC-008-B1 closes with no client change. If OD-SVC-008-B1 is ruled B under C, `offeredEquipment` becomes the identity, a one-line change with U-8 and C-1 updated | owner / lead |
| H-2 | G-OWNER-BIND-2: the renewal retry on the job-intent screens, its own small change right after Part B, with HIGH review | lead |
| H-3 | FIX-TECH-019 Part 2 (`holdsUnsent`) must count a chosen item as unsent input | FIX-TECH-019 Part 2 |
| H-4 | FIX-VS-008 can drive the choice with `part-equipment-none`, `part-equipment-<n>` and `part-equipment` (the stored reference). On Staging, under OD-SVC-008-B1, only the case's equipment is offered | FIX-VS-008 |

Left open, nothing invented:
- G-SVC-008-1: placeholder C is in force.
- OD-SVC-008-B1 (new, Wave 7 register): placeholder A is in force.
- G-OWNER-BIND-2 (new, Wave 5 register): open, not built here.
- G-TECH-011-5 and G-TECH-011-6: unchanged.

## 9. Questions for the lead

None open. Ruling 6 (way (a)) answered question 1. Its conditions are C-1 to C-4 in section 7, and C-1 is answered there.

Answered by the lead's rulings (session A, 2026-11-29): blind picks (OD-SVC-008-B1, placeholder A); the renewal retry (G-OWNER-BIND-2, not in Part B); the "Fitted to" line in the pending and unsaved views (D-7); the test-support seed (rulings 5 and 6: way (a), with conditions C-1 to C-4).

## 10. Implementation record

**Built 2026-11-29** on `req/FIX-SVC-008-part-b-fitted-to`, base `origin/train/2-base` at `f06b3713` (Part A, session B's G-SVC-008-1 option A server change `b5091579`, and FIX-TECH-019). Not pushed. FIX-SVC-008 stays IN PROGRESS. Base check before any change: the technician unit suite (86 files, 1416 passed, 1 todo) and the browser specs `tech-011-*`, `tech-019-*` (95 passed) were green.

**Section 2 re-verified on the build base.** F1 to F16 hold, with one change from session B's server change: a published, not stopped case gives every item its category (G-SVC-008-1 option A); an unknown or stopped case gives ids only and null categories (G-SVC-008-2). C-1: the case-create route refuses another property's equipment (400 `DIAGNOSIS_REQUEST_INVALID`, `details.fields: ['equipment_id']`, probed once on the E2E server), so no Diagnosis finding. C-2: the Diagnosis owner answers a case's property without an actor. C-3: the published case's brief answers `READY` with the named item's category (asserted in T-U-2). No stop condition was met.

**What was built (section 6).**
- `apps/technician/src/lib/parts.ts`: `PARTS_OPERATIONS` gains `listTechnicianPropertyEquipment`; `EquipmentItem`, `EquipmentAnswer`, `EquipmentState`, `MAX_CATEGORY` (64, tested equal to the contract), `parseEquipment`, `loadEquipment`, `offeredEquipment` (the pure narrowing), `equipmentLabel`, `offeredItem`, `listedItem`; `PartView.equipmentId` (required, whole-or-nothing); `sendPart` sends `equipment_id` only when it names an item; `NamedField` `equipment_id`.
- `apps/technician/src/lib/part-intents.ts`: `PartBody.equipment_id`; `bodyOf` reads a missing field as none, keeps a UUID, drops any other value.
- `apps/technician/src/components/parts.tsx`: `Draft.equipmentId`, `isEmptyDraft`, `draftOfSent`, the `ready` screen's `equipment`, the list read in the load effect after the parts and under the same gate token (still two `setScreen` calls), the reset of a choice the new list no longer offers with the `part-equipment-gone` notice, the offered check in `save` before `store.begin`, the "Fitted to" fieldset, the stored reference, the pending and unsaved lines, `FIELD_WORDS.equipment_id`, and `correctionOf` (D-2).
- `apps/technician/src/lib/telemetry/server-codes.ts`: the `listTechnicianPropertyEquipment` row with exactly its contract `errorCodes` (T-SC-0 passes).
- Test support, in `apps/api` only these two files: `e2e-server.ts` parses an optional `diagnostic_case_id` (a UUID, else 400) and passes a reader built on `diagnosis.application.queries.resolveCaseProperty`; `e2e-fulfillment.ts` refuses, before the transaction opens, a case with no seeded property, an unknown case or another property's case, and otherwise carries the id into the existing request insert. No new statement. New unit test `e2e-fulfillment.test.ts` (2 tests). The E2E guard is unchanged.
- tests/e2e: `seedOffers` and `seedVisit` take `diagnosticCaseId`; `sentCase` and `concludedCase` take an optional existing property and equipment item (`CaseOn`); two new specs; `tech-011-parts-states.spec.ts` gains only the default empty equipment answer; `tech-019-a11y-baseline.spec.ts` gains the `fitted` persona and rows T-A-1 to T-A-3.
- Docs: a dated amendment of `docs/03-apps/technician-app-specification.md`; the Part A plan's H-1 line; built and decision lines on G-SVC-008-1 and OD-SVC-008-B1 in the Wave 7 register.

**Deviations from the plan, each the minimum the build needed.**
1. The case-property reader is `resolveCaseProperty` rather than `getDiagnosticCase`. Both are the Diagnosis owner's own queries on `diagnosis.application.queries`; `resolveCaseProperty` answers the property id or nothing, so it reads no intake answer (least data) and an unknown case needs no error mapping.
2. T-U-2: under G-SVC-008-1 option A both items carry a category, so both are offered. The test asserts the radios equal the server's categorized items, by the server's numbers, and chooses item 2 (the case's).
3. C-3 is asserted on the brief's `equipment.category_key` (the brief answer carries no equipment id) and the case status `CUSTOMER_DECISION`. `concludedCase` already publishes (conclude-with-result presents the result), so no `advanceCase(..., 'publish')` step is added.
4. `tests/e2e/src/playwright.config.ts`: `svc-008-*` specs run in the `technician` project and are ignored by `chromium` (the specs open the technician app).
5. `apps/technician/src/lib/location-eta.test.ts` (FIX-TECH-018's list of every form control per screen) names the two new radios.
6. T-A-2 audits a part recorded on the case's item through the real route in the new `fitted` persona (T-U-1's part names no item, so it shows no reference). T-A-3 also gets the A7 row (it has the form's submit).
7. The list is also read when the draft holds a choice, so the unsaved view can label it. A 409 of any code is "not listed" (by status).
8. The gone notice is spoken by the `parts-live` region (appended to the outcome's words); the D-5 sentences are named by the group's `aria-describedby`, not announced.
9. T-M-6: the lost send is retried by the client's own command runner before the person checks; the test asserts every POST carries the same key and body and that the check adds exactly one.

**Checks (all on this branch head, filtered with `--concurrency=2`).** See the lane report for the exact commands; results:
- `turbo run build typecheck lint test --filter=@fixora/technician-web --filter=@fixora/e2e-tests`: 12 tasks successful; technician unit 86 files, 1455 passed, 1 todo.
- `turbo run test build:e2e typecheck lint --filter=@fixora/api`: 41 tasks successful; api unit 62 files, 1328 passed.
- `pnpm --filter @fixora/architecture-tests run test`: 38 files, 251 passed. `pnpm test:architecture`: 36 passed (40 tasks).
- `pnpm format:check`, `pnpm contracts:validate`, `pnpm events:validate`: pass. `check-planning-docs.mjs`: OK (205 files). `node --test scripts/*.test.mjs`: 240 passed.
- Browser (`--no-deps`, ports 5940 to 5946, database `fixora_test_svc008b_e2e`): the whole `technician` project 413 passed (12.3 min; the two new specs, `tech-011-*`, `tech-017-sync-center-states`, `tech-019-a11y-baseline` with T-A-1 to T-A-3, and `tech-019-field-telemetry` included); `technician-pwa` 8 passed.
- Not run: integration suites (no product server package changed, section 7); no count pin moves.

**Break-by-hand (section 5), each on a committed tree, restored after.** All 17 made a named test fail: 1 U-4, the FIX-TECH-011 send test, S-1, and in the browser T-M-7 and T-U-1; 2 U-4, S-1; 3 U-1, S-3; 4 U-2, C-4; 5 U-8 (four rows), C-1, C-5, C-8, S-3, and in the browser T-M-1 and T-U-1; 6 U-8, C-1; 7 U-8; 8 C-2, C-8 and the FIX-TECH-011 form tests; 9 S-2, and in the browser both T-M-5 tests; 10 S-2; 11 U-7; 12 C-3, and in the browser T-M-3; 13 C-5, C-9; 14 U-6; 15 S-2 and the FIX-TECH-011 gate scan; 16 C-9; 17 T-SC-0. Break 4 does not fail C-1: an uncategorized item is never drawn as a radio, so its label cannot be. Break 2 was not run against T-U-2.

**Open, nothing invented.** G-SVC-008-2 placeholder A in force (stopped or unknown case: nothing offered). OD-SVC-008-B1 closed with G-SVC-008-1 option A; the filter stays. G-OWNER-BIND-2 open (H-2). H-3 and H-4 unchanged. No new register entry.
