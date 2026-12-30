# FIX-HO-024 - Homeowner: speak the problem description and notes instead of typing

**Status:** READY
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 08 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** platform
**Participating domains:** Diagnosis & AI, Service Execution and Home Intelligence (the existing commands save); Customer & Identity (consent)
**Client applications:** Homeowner
**Dependencies:** FIX-PLAT-012, FIX-ID-010, FIX-HO-004, FIX-HO-014, FIX-HO-016; OD-W12-09, live: OD-W12-05, OD-W12-06, OD-W12-08, OD-W12-10
**Required reading:** Homeowner App Specification; Client Experience Standard; the FIX-HO-004, FIX-HO-005, FIX-HO-014 and FIX-HO-016 records; FD-14; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. READY for planning: it has no plan, and its body is a draft the plan may correct. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: STANDARD proposed.

## Business Objective

Let a homeowner speak the written answers of the diagnosis questions, a maintenance note and a comment at completion. It follows the technician screens and reuses what they prove.

## User / Actor

A household member who may fill the form.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. A microphone button stands beside each free-text field of the three forms.
2. The homeowner presses it, speaks, presses stop, then reads and corrects the text.
3. The homeowner submits with the existing button.

## Business Rules / Invariants

- The rules of FIX-TECH-024 on saving, adding text, the microphone and offline use apply.
- Choices with a fixed answer (yes or no, the safety questions) stay pressed, not spoken.
- Dictation is separate from narrating the video: neither consent stands in for the other unless OD-W12-06 says so.
- The emergency guidance never depends on voice.
- "Turn it off" is offered to a person who may withdraw but not read: without the `homeowner` role the state of the consent answers 403, while withdrawing still works (FIX-ID-010, ADR-0012 amendment of 2026-12-29).

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [ ] A homeowner answers a written diagnosis question by voice, corrects it and submits it.
- [ ] The safety questions offer no microphone.
- [ ] Every refusal or failure leaves a working typed form.
- [ ] The screens pass the accessibility baseline.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Voice on sign-in, address, payment and preference screens.
- A spoken assistant.

## Open Decisions

OD-W12-09, OD-W12-05, OD-W12-06, OD-W12-08, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
