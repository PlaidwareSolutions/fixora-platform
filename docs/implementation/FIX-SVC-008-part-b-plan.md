# FIX-SVC-008 Part B - Phase 1 Plan (technician: "Fitted to" on the parts screen)

**Requirement:** `docs/requirements/wave-7/FIX-SVC-008.md` (IN PROGRESS), Primary Flow step 4 and the client-side acceptance criteria. Part A (server) is `docs/implementation/FIX-SVC-008-plan.md`; this is its hand-off H-1 (section 0, "Part B"). The requirement file has no Parts section: the split is recorded only in the Part A plan, section 0.
**Branch / worktree:** `req/FIX-SVC-008-part-b-fitted-to`, `/Users/nawaz/projects/fixora-wt-svc008b`, from `origin/train/2026-12-01` at `47a323b3` (the technician stack and Part A of batch PR #516). Verified on that head: `listTechnicianPropertyEquipment` is in `contracts/api/openapi.yaml` (line 17090) and in the generated client (`packages/api-client/src/generated/operations.ts`, `types.ts`). Plan only: nothing is built on this commit.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set.
**Server, contract, migration, permission, event, configuration key, route:** none. Part A published everything this part needs (F1 to F4). No migration number is taken.
**Review tier: HIGH.** It changes what is sent to the server: `recordInstalledPart` gains `equipment_id`, which makes Home Intelligence write technician-confirmed facts (`TECHNICIAN_CONFIRMED`, superseding homeowner facts, Part A D-8). It also changes a stored device body (`fixora.technician.part-intents.v1`).

## 1. Understanding

On `/jobs/[requestId]/parts` (FIX-TECH-011), the technician may say which home equipment item a part was fitted to. The choice is optional: "none" records no equipment and teaches no fact. The items come from `listTechnicianPropertyEquipment`. The chosen id goes out as `equipment_id` on `recordInstalledPart`, and the stored reference is shown from `getInstalledPartsAsTechnician`. The server checks the id against the work order's property (Part A D-2), and Home Intelligence learns the make, model and serial (Part A D-6 to D-10). The screen decides none of that.

G-SVC-008-1 (founder, privacy, OD-W4-16) is open and its placeholder is option C: every equipment id, a category key only for the case's own equipment, `null` for every other item. The screen renders exactly what the route returns. It never infers, guesses or carries a category, and it holds no rule about which item is "the case's". When the owner rules option A, the server returns more categories and the screen shows them with no client change.

## 2. Facts verified in code (base `47a323b3`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `GET /api/v1/technician/service-requests/{requestId}/equipment` (`listTechnicianPropertyEquipment`). 200: `{ data: { request_id, equipment: [{ equipment_id (uuid), category_key (string 1..64 or null) }], systems: [{ category_key }] }, meta }`, `additionalProperties: false`. Access is the brief's rule (`TECHNICIAN_DIAGNOSTIC_BRIEF_READ`, `technician: 'assigned'`, `proveActiveAssignee`). Every request that is not the caller's live assignment, and an archived or unknown property, gets one 403 `FULFILLMENT_ACTOR_NOT_PERMITTED`. Declared errors also include `DIAGNOSIS_RESULT_NOT_READY` (409: the list reads the case's equipment through the brief) and the database and auth codes | `contracts/api/openapi.yaml` lines 17088 to 17148 and 28925 to 28947; `apps/api/src/routes/fulfillment.ts` lines 1104 to 1143 | The list is keyed by the screen's own `requestId`. The screen copies `equipment` only and never `systems` (D-4). 403, 404 and 409 become "not listed"; every other failure stays a failure (D-5) |
| F2 | `InstalledPartRequest.equipment_id`: `[string, null]`, uuid; "absent or null for none. Any other id is SERVICE_REQUEST_INVALID naming equipment_id". The generated type is `readonly equipment_id?: string \| null` | openapi lines 28948 to 28967; `packages/api-client/src/generated/types.ts` line 2621 | D-6, D-8 |
| F3 | `InstalledPartResponse.equipment_id` is **required**, `[string, null]` uuid | openapi line 29461; generated `types.ts` line 794 | The parts read can show the stored reference (D-7). The train already added `equipment_id: null` to the mocked fixtures in `tech-011-parts-states.spec.ts` (line 61) |
| F4 | The server checks the record's `equipment_id` after its actor checks, with its other input checks (Part A D-2, deviation note). The ids come from `workOrderEquipmentIds` on the decision pool (Part A section 9, MAJOR-1). Another property's, an unknown or an archived property's id: 400 `SERVICE_REQUEST_INVALID`, `details.fields: ['equipment_id']` | Part A plan D-2, section 9 | The settle table gains one field name (D-9). The client never pre-checks membership beyond the list it was given (D-8) |
| F5 | The idempotency fingerprint is SHA-256 over canonical JSON of the parsed body. Only `undefined` keys are dropped, so `{ equipment_id: null }` and `{}` are **different** fingerprints | `platform/idempotency/src/http.ts` `canonicalJson`, `requestFingerprint`; `apps/api/src/http/pipeline.ts` line 892 | A stored pre-Part-B body resent with `equipment_id: null` added would answer `SERVICE_IDEMPOTENCY_MISMATCH` (`key_reused`). D-6: the key is sent only when an item is named |
| F6 | `lib/part-intents.ts` `bodyOf` reads exactly eight fields. `lib/parts.ts` `sendPart` builds the body field by field, and `source-scan.test.ts` pins that exact body by regex ("OD-W5-04 ... the body is exactly the contract fields"). The Sync Center seeds a stored part intent with no `equipment_id` (`tech-017-sync-center-states.spec.ts` around line 300) and lists the part store (`lib/sync-center.ts` line 86) | files named | Entries stored before Part B must stay readable (D-6). The pinned body regex changes with this part (S-1) |
| F7 | `parseParts` / `partOf` is an allowlist that ignores unknown keys, so today it drops `equipment_id` silently. A part it cannot read whole makes the whole answer unreadable | `lib/parts.ts` | D-7 adds `equipmentId` with the same whole-or-nothing rule |
| F8 | The load effect in `components/parts.tsx` reads `findWorkOrder`, then `loadParts`, under one `ReadGate` token (`latest()`). It calls `setScreen` exactly twice (pinned: "`setScreen(` count 2"). A background re-read failure keeps the last view (`rereadFailed`, rule 6). No polling | `components/parts.tsx` lines 921 to 1008; `source-scan.test.ts` "the sign-out clears the part data ..." | The equipment read joins the same effect and token, after the parts read, and lands in the same `apply` (D-3). No new `setScreen` call |
| F9 | `Draft` has five text fields and `correcting`. `isEmptyDraft` gates "Correct this part" (rule 5). `draftOfSent` refills from a stored body (pinned: three uses). `save` checks `problemsOf` and `isOnline()` before `store.begin` (pinned order) | `components/parts.tsx` | D-2, D-10 |
| F10 | The parts screen sends through the raw `session` and the owner-bound job intent store (`store.get(requestId, owner)`, owner from `findWorkOrder`'s `userId`). The `ownerAllows` / `gate.session` gate of FIX-TECH-OWNER-BIND applies to the five action and pending-intent screens (appointment, visit time, offer, availability, profile), not to the job intent screens | `lib/owner.ts`; `docs/implementation/FIX-TECH-OWNER-BIND-plan.md` F5, MINOR-1, section 10 | Part B keeps the parts screen's owner binding exactly as it is (D-11). The renewal-retry window on the job intent screens is a lead question (section 9) |
| F11 | Parts refuse offline and are not an allowlisted offline type (FIX-TECH-016 Part 1 F5, D-1: the queue holds `service.record_finding` only; Part 2 table: "parts ... refuse, nothing sent or kept") | `docs/implementation/FIX-TECH-016-plan.md` | Unchanged (D-10) |
| F12 | The mocked dispatcher of `tech-011-parts-states.spec.ts` answers 500 `INTERNAL_UNEXPECTED` for any path it does not know (line 141) | that spec | Every existing mocked test would read the equipment list as an outage. The dispatcher gains a default `equipment` handler (200, empty list) held to the contract |
| F13 | E2E precedent for real equipment: the homeowner adds a system and equipment through `POST /properties/{id}/systems` and `POST /properties/{id}/equipment` (`addEquipment`) in `ho-016-records-live.spec.ts` lines 57 to 71 and `ho-003-dashboard.spec.ts`. No E2E fixture names the case's equipment. The API suite does that with SQL (`svc-008-equipment.integration.test.ts` line 162), which a browser spec may not do | specs named | In the unmocked journey every category is `null` (no case equipment). A category shown for one item only is proved in the mocked states spec, held to the contract (T-M-1) |
| F14 | **FIX-TECH-019 is not in this base.** It lives on `origin/req/FIX-TECH-019-a11y-observability` (`238f5c26`), not an ancestor of the train. It adds `lib/telemetry/events.ts` (catalog), `server-codes.ts` (the contract `errorCodes` of exactly the operations the app calls, pinned by T-SC-0 and T-SC-2), the strict reporter, `observeApi` (every API failure reports `api_failed`), and the A1 to A10 baseline whose parts row uses the marker `[data-testid="part-form"]` | `git show origin/req/FIX-TECH-019-a11y-observability:docs/implementation/FIX-TECH-019-plan.md` sections 2 to 4, 9, 10 | D-12 and hand-off H-2: whichever of the two merges second adds `listTechnicianPropertyEquipment` to `server-codes.ts`, and the baseline's parts row runs over the new control |
| F15 | The brief shows a category key as its raw server text (`equipment-category`, `components/brief.tsx` line 133). A radio group in a `fieldset` with a `legend`, `label htmlFor` per radio and the problem named by the fieldset's `aria-describedby` is the app's precedent (`components/evidence.tsx` lines 377 to 404; FIX-TECH-019 A7 reads a group's description) | files named | D-1 |

Nothing stops the work. No server, contract or migration change is needed.

## 3. Decisions

| ID | Topic | Adopted option | Alternatives rejected, and why |
| --- | --- | --- | --- |
| D-1 | **The control** | Inside the form's "Optional details" fieldset, after the serial number, comes a nested `fieldset` `part-equipment` with the legend "Fitted to". It holds radios named `part-equipment`, in this order: "None of these, or not listed" (`part-equipment-none`, checked by default), then one radio per listed item **in the server's order** (`part-equipment-<n>`, value the item's id). Each has a `label htmlFor`. A help paragraph (`part-equipment-help`, named by the fieldset's `aria-describedby`) reads: "Optional. Choose the home equipment item this part went on. Where Fixora gives no type, the item is listed by its place in the home's record." Item label: "Equipment item {n}", plus ", {category_key}" only when the server gave one, in `part-text`. The category is never mapped, translated or guessed | A `select` (hides the options; no app precedent; FIX-TECH-019 found `select` has no 44 px minimum). Offering only the items that carry a category until G-SVC-008-1 is decided (filters the server's list by a client rule; the register says the screen offers "the others by position only"; put to the lead, section 9). Showing the equipment UUID (an identifier of the homeowner's record, useless to a person) |
| D-2 | **Draft and rule 5** | `Draft` gains `equipmentId: string \| null` (in memory). `EMPTY_DRAFT` has `null`. `isEmptyDraft` is false when an item is chosen, so "Correct this part" never replaces a choice. `draftOfSent` refills it from `body.equipment_id`. "Correct this part" fills it from the earlier part's `equipmentId`, but only when that id is in the current list (else `null` and the D-3 notice) | Leaving the choice out of `isEmptyDraft` (Correct would silently overwrite a pick) |
| D-3 | **Reading the list, bound to the read** | The list is read **inside the existing load effect, after the parts read, under the same gate token**, and only when the parts read is `parts` and the screen needs it: `view.canRecord` or any part has an `equipmentId`. It needs no read otherwise (least data). `Screen` `ready` becomes `{ phase: 'ready', view, equipment }`, where `equipment` is an `EquipmentAnswer` or `{ kind: 'not_read' }`. It is set by the same single `apply`, so the list and the parts come from one read and no new `setScreen` exists. A failed **background** re-read keeps the last view and its last list (rule 6, unchanged). **The choice is bound to the list it was made from:** after each applied read, a chosen id the new list does not hold is set back to `null`, and a notice `part-equipment-gone` reads "The equipment item you chose is no longer listed by Fixora. Choose again, or record the part without it." This is not silent, unlike the correction target (FIX-TECH-011 D-5), because a silent drop would record a part without the item the person chose | A separate effect or attempt counter for the list (two reads that could apply out of step). Reading the list in parallel with the parts (it then runs even when the parts read refuses). Dropping a vanished choice silently (D-5 precedent: here it changes what the Digital Twin learns) |
| D-4 | **The list as an allowlist** (`lib/parts.ts`) | `parseEquipment(raw, requestId)`. Unreadable when: `request_id` is not the screen's request id; `equipment` is not an array; an item is not a record; an `equipment_id` is not a UUID; ids repeat (case-insensitive); a `category_key` is neither `null` nor server-held text of 1 to 64 code points (`serverHeldText`, the bound the contract states). It copies **only** `{ id, category }` per item, frozen, in order. **`systems` is never read or copied.** `loadEquipment(api, requestId, correlationId)` answers `{ kind: 'list', items }`, `{ kind: 'not_listed' }` (403, 404, or 409 `DIAGNOSIS_RESULT_NOT_READY` / any 409), `{ kind: 'unreadable' }`, or the failure as it came | Copying `systems` (the brief shows them; this screen has no use for them). Treating a `null` category as "unknown type" text (that would describe a withholding rule) |
| D-5 | **When there is no list** | The form is always offered when `can_record_part` is true. Picking none is allowed, and a list failure must not block recording. In place of the radios: empty list (`part-equipment-empty`): "Fixora lists no equipment for this home, so the part is recorded without naming one."; `not_listed` (`part-equipment-not-listed`): "Fixora does not list this home's equipment here, so the part is recorded without naming one."; failure or `unreadable` (`part-equipment-unavailable`): "The home's equipment could not be read just now, so the part can only be recorded without naming one. Read the parts again to try again." In each case `equipment_id` is not sent and the draft's choice is `null` (with the D-3 notice if one was chosen) | Blocking the form until the list loads (the requirement allows none; an outage of a Home read would stop a Service Execution record). An error state for the whole screen (the parts read succeeded) |
| D-6 | **The body and the stored intent** | `PartBody` gains `equipment_id: string \| null`. `bodyOf` reads a **missing** `equipment_id` as `null`, so entries stored before Part B, and the Sync Center's, stay readable. It reads a UUID as itself, and anything else makes the entry unreadable (dropped, as any malformed entry). **`sendPart` sends the key only when it names an item:** `...(body.equipment_id === null ? {} : { equipment_id: body.equipment_id })`. `null` and "absent" mean the same to the server (F2), but they fingerprint differently (F5), so a pre-Part-B stored body is resent byte-identical. The storage key stays `fixora.technician.part-intents.v1`. One key per confirmed action is unchanged: the choice is part of the stored body, so a different choice while a send is unresolved is `blocked` | Always sending `equipment_id: null` (a "Check with Fixora" of a pre-Part-B send becomes `key_reused`, F5). A new storage key `v2` (drops unresolved sends on upgrade; the old key would need its own clear) |
| D-7 | **The stored reference** | `PartView` gains `equipmentId: string \| null`, read from `equipment_id`. Missing or malformed makes the whole parts answer unreadable (the field is required, F3). Each part with an id shows `part-equipment` "Fitted to equipment item {n}[, {category}]", resolved against the current list by id. With an id the list does not hold: "Fitted to a home equipment item that Fixora no longer lists". With no list: "Fitted to a home equipment item". A part with `null` shows nothing. The UUID is never rendered | Rendering the UUID; hiding the reference when the list is unavailable (it is a server fact of the part) |
| D-8 | **Validation before the send** | Only against what the server stated: at `save`, a chosen id must be in the current list (`listed(equipment, draft.equipmentId)`). If it is not, nothing is stored or sent and the D-3 notice shows. That case is unreachable after D-3's reset; the check is a guard, pinned by the source scan. The membership rule itself (the work order's property) is the server's (F4) | Sending any chosen id and leaving it to the server (a vanished pick would be refused by 400 after the person moved on) |
| D-9 | **Settle table** | One row is added to FIX-TECH-011 section 3. `NamedField` gains `equipment_id`, with the words "the equipment it was fitted to". So a 400 naming it is `invalid` and names it, with the typed words and the choice kept (`draftOfSent`) and the parts and list read again (the existing re-read). Every other row is unchanged | A new settled kind (the 400 already says "not accepted as written") |
| D-10 | **Offline and confirmation** | Unchanged: a tap while offline stores and sends nothing (parts are not an allowlisted type, F11). No in-place confirmation step is added. A part is correctable (invariant 6), and a technician-confirmed fact is superseded by the technician's own correction (Part A D-8, lead ruling (a)), so the action is not one that cannot be undone | A confirm step for a named item (adds a tap to every part; the correction path exists) |
| D-11 | **Owner binding** | Unchanged: the part store is owner-bound (`store.get(requestId, owner)`, owner from the same read); `components/protected.tsx` remounts the screen on a person change. The list is held in screen state from that owner's read and is gone on remount. `ownerAllows` / `gate.session` is not adopted here: it belongs to the five other screens (F10) | Adopting `ownerAllows` on parts in this part (a behaviour change to FIX-TECH-011's send beyond this requirement; put to the lead, section 9) |
| D-12 | **Telemetry** | **No new event and no new field.** `parts_viewed` and `installed_part_recorded` stay as they are, and no report carries an equipment id or category (source scan S-4). The list read reports nothing of its own: it is not the screen's read, so `load_failed` would claim a screen failure. Once FIX-TECH-019 is merged, its `observeApi` reports any list failure as `api_failed` with the operation id and the declared code, and that needs the H-2 row in `server-codes.ts` | `equipment_list_failed` (a catalog row for something the observer already reports). A field on `installed_part_recorded` saying whether an item was named (not an OD-W5-16 option A field) |
| D-13 | **Accessibility (FIX-TECH-019 ten checks)** | The control is built to pass A1 to A10 on the parts form row. A1: axe. A2: no horizontal scroll at 320, because labels wrap (`part-text`: `overflow-wrap: anywhere` for a 64-code-point category). A3: radios are exempt and the existing 44 px rule applies to the rest. A4: no new heading. A5: every radio is labelled. A6: the radios are one Tab stop with arrow keys and no `tabindex`. A7: no local problem exists for an optional choice; the 400 naming `equipment_id` is announced by the result region. A8: the gone notice and the unavailable sentences are announced through the existing `parts-live` region. A9: no motion. A10: no media | A new heading level for "Fitted to" (the `legend` names the group) |

None of D-1 to D-13 is a Constitution section 31 trigger. No ADR.

## 4. Acceptance criteria mapped to tests

Client-side criteria come from the requirement: AC-1 ("A technician records a part, names the home equipment it was fitted to, and the stored part holds the reference") and the step 4 statements ("picking no equipment is allowed and records no equipment fact"; "the technician sees nothing of the property beyond what the brief already shows"). Every other criterion is Part A's and is already evidenced there.

| Criterion / rule | Test |
| --- | --- |
| AC-1 named item round-trips | **Unmocked** `tests/e2e/src/specs/svc-008-fitted-to.spec.ts` (no `page.route`; no SQL). Steps in order: <ul><li>the homeowner adds a system and two equipment items through the real Home routes (F13);</li><li>`seedVisit` with that property, then the work order through the real staff route;</li><li>en route and arrived, then the scope confirmed and work started on the scope SCREEN (the FIX-TECH-011 journey helper);</li><li>the parts screen lists "Equipment item 1" and "Equipment item 2" in the order of the real `listTechnicianPropertyEquipment` read by the same technician, with no type word for either (every `category_key` is `null`, asserted on the server answer first);</li><li>choose item 2 and record: exactly ONE POST, whose body's `equipment_id` equals the server's second id;</li><li>the real `getInstalledPartsAsTechnician` holds that `equipment_id`, and the screen shows "Fitted to equipment item 2";</li><li>`checkAccessibility()`.</li></ul> |
| None is allowed | Same spec: a second part with "None of these" sends a POST body with **no `equipment_id` key**, and the real read holds `equipment_id: null`. Unit U-4 |
| Nothing beyond the brief; no category inferred (G-SVC-008-1 C) | Unit U-1 (only `{ id, category }` copied, `systems` never), U-2 (label from position and the server's category only). Component C-1 (two `null` items render no type word, the one categorized item renders exactly the server text, a hostile category renders as text). **Mocked** T-M-1. Source scan S-3 |
| Stored reference shown | Component C-4; unmocked (above); mocked T-M-1 |
| Bound to the list it was read with | Component C-6; mocked T-M-5 (a re-read whose list drops the chosen item: the gone notice, the choice back to none, and zero POSTs until the person taps again). Source scan S-2 |
| One idempotency key per confirmed action; pre-Part-B intents | Unit U-4, U-7. Mocked T-M-6: a lost send naming an item, then "Check with Fixora" resends the SAME key and a byte-identical body, `equipment_id` included. Mocked T-M-7: a seeded pre-Part-B stored intent (no `equipment_id`) is shown, and "Check with Fixora" sends a body with no `equipment_id` key, equal to the stored one |
| Server refusal shown as returned | Unit U-6 (400 naming `equipment_id` is `invalid` with that field). Mocked T-M-4: the copy names "the equipment it was fitted to", the words and the choice are kept, and the parts and list are read again |
| No list does not block the part | Component C-2, C-3. Mocked T-M-2 (empty list), T-M-3 (403 list, then 500 list: the notices, then a part recorded whose body has no `equipment_id`) |
| Offline: nothing queued | Mocked T-M-8: offline with an item chosen, zero POSTs, nothing stored, the choice kept (the FIX-TECH-011 offline test extended) |
| Accessibility | Component C-7 (fieldset, legend, `label htmlFor` per radio, `aria-describedby` help, no `tabindex`). Mocked T-M-9: 40 items with 64-code-point categories at 320 px, no horizontal scroll, axe. After FIX-TECH-019 merges: its baseline parts row (H-2) |
| No money; no telemetry content | Source scans S-1 (the exact body), S-4 (no report names `equipment`/`category`; the existing OD-W5-04 word scan still passes) |

**Named unit and component tests.**

- `lib/parts.test.ts`:
  - U-1 `parseEquipment` allowlist: request mismatch, a non-UUID id, a duplicate id, a 65-code-point or empty category, and a non-array are each unreadable; `null` stays `null`; the result has no `systems` key.
  - U-2 the label of item n is built from n and the server category only.
  - U-3 `parseParts` reads `equipment_id` (`null` or UUID); missing or malformed makes the whole answer unreadable.
  - U-4 `sendPart`: the key is present only when an item is named; the body keys are exactly the contract's.
  - U-5 `loadEquipment`: 403, 404 and 409 are `not_listed`; 503 stays a failure.
  - U-6 settle: a 400 naming `equipment_id`.
- `lib/part-intents.test.ts` U-7: an entry with no `equipment_id` reads as `null`; a UUID is kept; any other value drops the entry; another choice while unresolved is `blocked`.
- `components/parts.test.tsx`:
  - C-1 the radios, the order, none checked by default, and categories as given.
  - C-2 the empty list.
  - C-3 `not_listed`, failed and unreadable: the form is still offered with no radios.
  - C-4 the stored reference: in the list, not in the list, and no list; no UUID in the markup.
  - C-5 Correct fills the choice when it is listed; a chosen item hides Correct (rule 5).
  - C-6 the gone notice.
  - C-7 the accessibility structure.

**Mocked states** `tests/e2e/src/specs/svc-008-fitted-to-states.spec.ts`. It uses the FIX-TECH-011 dispatcher extended with an `equipment` handler, and every 2xx is held to the contract by `checkMockedAnswer` (`takeContractViolations()` empty after each test). It covers T-M-1 to T-M-9 above; T-M-1 serves one categorized item among three. `tech-011-parts-states.spec.ts` gains only a default `equipment` answer (200, `equipment: []`), so its existing tests are unchanged in meaning (F12).

**Source scans** (`lib/source-scan.test.ts`, FIX-TECH-011 block):

- S-1: the pinned body regex becomes the eight fields followed by `...(body.equipment_id === null ? {} : { equipment_id: body.equipment_id })`.
- S-2: in `save`, the list membership check comes before `store.begin`; `setScreen(` is still called twice; the list applies only inside `apply`.
- S-3: the parts files never read `systems` and never name a category literal.
- S-4: no `reporter.report` span names `equipment` or `category`.
- `PARTS_OPERATIONS` gains `listTechnicianPropertyEquipment`, and the operation allowlist test follows through the spread.

## 5. Break-by-hand (each on a committed tree, restored after)

1. `sendPart` always sends `equipment_id` (null too): U-4, T-M-7.
2. The send drops `equipment_id`: U-4, the unmocked AC-1, T-M-6.
3. `parseEquipment` copies `systems`: U-1, S-3.
4. A `null` category is rendered as a guessed word (for example the first system's category): C-1, T-M-1.
5. A vanished choice kept after a re-read: C-6, T-M-5.
6. The list membership check removed from `save`: S-2, and C-6 (the send then carries the vanished id).
7. `bodyOf` rejects an entry without `equipment_id`: U-7, T-M-7 (the Sync Center state spec too).
8. A list failure blocks the form: C-3, T-M-3.
9. `isEmptyDraft` ignores the choice: C-5.
10. The 400 field name `equipment_id` not mapped: U-6, T-M-4.
11. The equipment read applied outside the gate token (its own `setScreen`): S-2.

## 6. Files to touch

- `apps/technician/src/lib/parts.ts`: `PARTS_OPERATIONS` gains `listTechnicianPropertyEquipment`; `EquipmentItem`, `EquipmentAnswer`, `parseEquipment`, `loadEquipment`, `equipmentLabel`; `PartView.equipmentId`; the `sendPart` body; `NamedField` `equipment_id`. It stays in this file, so no new file joins the scanned set or the FIX-TECH-004 derived set.
- `apps/technician/src/lib/part-intents.ts`: `PartBody.equipment_id` and `bodyOf`.
- `apps/technician/src/components/parts.tsx`: `Draft`, `draftOfSent`, `isEmptyDraft`, the `ready` screen's `equipment`, the load effect, `save`, the "Fitted to" fieldset, `PartItem`'s reference, `SentPart` (one "Fitted to" line), `UnsavedPart` (one line), `FIELD_WORDS`.
- Tests: `lib/parts.test.ts`, `lib/part-intents.test.ts`, `components/parts.test.tsx`, `lib/source-scan.test.ts`.
- E2E: `tests/e2e/src/specs/svc-008-fitted-to.spec.ts` (new, unmocked), `svc-008-fitted-to-states.spec.ts` (new, mocked), and `tech-011-parts-states.spec.ts` (the default `equipment` answer only).
- Docs: a dated amendment of `docs/03-apps/technician-app-specification.md` (parts: "Fitted to"); `docs/implementation/FIX-SVC-008-plan.md` H-1 status line; the Wave 7 register's G-SVC-008-1 entry gains "Part B built on the placeholder C"; this plan's implementation record. The requirement stays IN PROGRESS (it is already); nothing under `docs/progress/`.
- Not touched: the server, `contracts/`, generated files, migrations, manifests, `lib/sync-center.ts` (its part label is unchanged), `app/globals.css` (unless A2 shows a need).

## 7. Checks for the build

These are filtered to the touched packages, with `--concurrency=2`:

- `technician-web` and `e2e-tests`: `build`, `typecheck`, `lint`, unit `test`.
- `pnpm format:check`.
- `pnpm --filter @fixora/architecture-tests run test` and `pnpm test:architecture`, whole.
- `pnpm contracts:validate` (unchanged contract) and `pnpm events:validate`.
- `node scripts/engineering-control/check-planning-docs.mjs` and `node --test scripts/*.test.mjs`.
- The browser `technician` project: the two new specs, `tech-011-*`, `tech-017-sync-center-states` (stored part intent), and then the whole project (`--no-deps`, on the lane's own ports and database).
- No integration suite: no server package changes.
- No count pin moves: no route, permission, table, actor or operation is added on the server.

The technician app's operation allowlist grows by one (`listTechnicianPropertyEquipment`).

Verify first when building: the seeded visit's brief must answer the equipment route with 200, not 409 `DIAGNOSIS_RESULT_NOT_READY`, in the E2E world. `tech-006-brief.spec.ts` reads the brief on a seeded visit, so it should. If it does not, the unmocked journey cannot list equipment, and that is reported, not worked around.

## 8. Hand-offs and what it leaves open

| ID | Item | To |
| --- | --- | --- |
| H-1 | When G-SVC-008-1 is ruled A, the server returns every category and the screen shows them with no client change. The help sentence "Where Fixora gives no type ..." still reads true | owner / lead |
| H-2 | **FIX-TECH-019 merge order.** If FIX-TECH-019 merges first: this part, at rebase, adds `listTechnicianPropertyEquipment` with its contract `errorCodes` to `lib/telemetry/server-codes.ts` (T-SC-0, T-SC-2) and runs `tech-019-a11y-baseline` (parts row). If this part merges first: FIX-TECH-019's rebase does the same. FIX-TECH-019 Part 2 (`holdsUnsent`) must count a chosen item as unsent input | lead at merge |
| H-3 | FIX-VS-008 can drive the choice with `part-equipment-none`, `part-equipment-<n>` and `part-equipment` (the stored reference) | FIX-VS-008 |

Left open, nothing invented:

- G-SVC-008-1: placeholder C is in force.
- G-TECH-011-5 and G-TECH-011-6: unchanged.
- No new gap is registered by this plan. Section 9 holds the questions.

## 9. Questions for the lead

1. **Blind picks.** Under placeholder C, items other than the case's carry no type, so a pick among them is by position only (the register's "Why"). This plan offers them as the register describes (D-1). The alternative is to offer only items with a type until G-SVC-008-1 is ruled. That lowers the risk of a technician-confirmed fact on the wrong item, at the cost of filtering the server's list on the client. Which?
2. **Renewal retry on the job intent screens** (F10). The parts send, like findings, scope and scope change, retries after a renewal under whoever the renewal signed in. The server scopes keys by identity and refuses a non-assignee, so the risk is low. FIX-TECH-OWNER-BIND section 10 closed this window only for the five other screens. Should it be registered as a gap for the job intent screens? It is not changed here.
3. Whether one "Fitted to" line in the pending and unsaved views (D-7, section 6) is wanted, or the description and quantity alone, as today.

## 10. Implementation record

Not built. This commit holds the plan only.
