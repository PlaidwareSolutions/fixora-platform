# FIX-HO-023 - Homeowner: photograph an equipment label instead of typing it

**Status:** IN PROGRESS
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 02 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** platform
**Participating domains:** Diagnosis & AI (the read); Home Intelligence (the existing equipment commands save it)
**Client applications:** Homeowner
**Dependencies:** FIX-DIAG-013, FIX-HO-002, FIX-HO-003, FIX-HO-005, FIX-HOME-002; OD-W12-03, live: OD-W2-09, OD-W12-10
**Required reading:** Homeowner App Specification; Client Experience Standard; Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`) section 5 and the fact provenance rules; FD-14 statements 1 and 4; the FIX-HO-002, FIX-HO-003 and FIX-HO-005 records; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. Planned and built: `docs/implementation/FIX-HO-023-plan.md`. Built on made-up answers and switched off everywhere. It stays IN PROGRESS for the last part of the last acceptance box (nobody has listened to the panel with a screen reader) and until FIX-DIAG-013 is DONE. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: STANDARD proposed.

## Business Objective

Let a homeowner fill the model and serial number of an equipment item from a photo of its label. Today the "Add equipment" step has two typed fields for them, and the equipment page is read-only.

## User / Actor

A household member who may add or identify equipment on the property.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. On "Add equipment", and on the page of an item with no model or serial number, the homeowner presses "Read the label".
2. With the media capture consent in place, the app opens the camera or the photo picker and shows how to frame the label.
3. The app shows the values that were read beside the photo, each editable, with a missing or uncertain value marked.
4. The homeowner corrects and saves. The existing equipment commands (`POST .../equipment`, `POST .../identification`) record it.

## Business Rules / Invariants

- **Hard condition (review of FIX-DIAG-013, 2026-12-24):** the read is sent with `runCommand(..., { attempts: 1 })`. Each repeat is a second paid read. The person may press again. A test counts one request when the connection drops and when it times out.
- Nothing is saved without the homeowner pressing save.
- A saved value is the homeowner's statement (`USER_PROVIDED`, reported), never technician-confirmed.
- Typing always works: refused camera, refused consent, no signal, "could not read" and "not available" all lead back to the same fields.
- The make is shown only if the owning command can store it; the plan decides whether the equipment contract gains it by amendment.
- Camera access is asked for on a press, on the screens that use it only (`Permissions-Policy` stays closed elsewhere).

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [x] A homeowner adds an item with model and serial number read from a photo, without typing.
  `ho-023-label-photo.spec.ts`, both pages; the read is scripted, everything else is the real API.
- [x] An edited value is saved as edited.
  `ho-023-label-photo.spec.ts`, "a corrected one is saved as corrected".
- [x] Without the media capture consent no camera opens and nothing is sent; the fields still work.
  `ho-023-label-photo.spec.ts`, "AC-3" (two tests).
- [x] A failed read leaves whatever was already typed.
  `ho-023-label-photo.spec.ts`, "AC-4" (two tests: every refusal, and a server that never answers).
- [ ] The screens pass the accessibility baseline, screen reader and keyboard included. (Open: nobody has listened to the panel with a screen reader. Shown: axe, 390 and 320 pixels, text at 200%, dark, and the whole way with the keyboard alone, "AC-5" in `ho-023-label-photo.spec.ts`.)

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The server read (FIX-DIAG-013).
- Voice entry (FIX-HO-024).

## Open Decisions

OD-W12-03, OD-W2-09, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
