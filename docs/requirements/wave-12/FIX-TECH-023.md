# FIX-TECH-023 - Technician: photograph a part or equipment label instead of typing it

**Status:** IN PROGRESS
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 03 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** platform
**Participating domains:** Diagnosis & AI (the read); Service Execution (the existing part command saves it); Home Intelligence learns it through `PART_INSTALLED` version 2, unchanged
**Client applications:** Technician
**Dependencies:** FIX-DIAG-013, FIX-TECH-011, FIX-TECH-016, FIX-SVC-008; OD-W12-03, live: OD-W2-09, OD-W12-04, OD-W12-10
**Required reading:** Technician App Specification; Client Experience Standard; Service Execution Domain Specification and its FIX-SVC-008 amendment; the FIX-TECH-011, FIX-TECH-016 and FIX-SVC-008 records; FD-14; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. Planned on 2026-12-29: `docs/implementation/FIX-TECH-023-plan.md`, with the tests of each criterion. Built on made-up answers and switched off everywhere; it stays IN PROGRESS until FIX-DIAG-013 is DONE. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: STANDARD proposed.

## Business Objective

Let a technician fill Maker, Model number and Serial number on the parts screen from a photo of the label. These values become technician-confirmed facts of the home (FIX-SVC-008), so a mistyped serial number is a wrong fact in the home record.

## User / Actor

The active technician assigned to the work order.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. On the parts screen the technician presses "Read the label" and photographs it.
2. The app fills Maker, Model number and Serial number from the read, marks uncertain or missing values, and keeps the photo beside the fields while they are checked.
3. The technician corrects and records the part with the existing command.

## Business Rules / Invariants

- **Hard condition (review of FIX-DIAG-013, 2026-12-24):** the read is sent with `runCommand(..., { attempts: 1 })`. Each repeat is a second paid read. The person may press again. A test counts one request when the connection drops and when it times out.
- Nothing is recorded without the technician pressing record; the technician is the source of the saved value.
- Offline, the button says it needs a connection and typing works as today. No photo waits in the offline queue for a read.
- The label photo is not work-order evidence. Evidence stays the technician's own action on the evidence screen.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [x] A technician records a part with its three identifiers read from a photo, without typing.
  `tech-023-label-photo.spec.ts`, "AC-1" (with touch, and with the keyboard alone); the read is scripted, everything else is the real API.
- [x] The fact the home learns holds the values as the technician saved them, not as the reader returned them.
  `tech-023-label-photo.spec.ts`, "AC-2 from the photo to the home".
- [x] Offline, refused, failed and "not available" reads all leave a working typed form.
  `tech-023-label-photo.spec.ts`, "AC-3" (a server that never answers included) and "offline".
- [x] A technician not assigned to the work order is refused.
  `label-read.integration.test.ts`, "only the assigned technician the work order" and "a technician whose assignment has ended is refused".

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Offline label reading.
- Voice entry (FIX-TECH-024).

## Open Decisions

OD-W12-03, OD-W2-09, OD-W12-04, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
