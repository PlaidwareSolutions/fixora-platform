# FIX-TECH-024 - Technician: speak findings, tasks, parts and scope instead of typing

**Status:** READY
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 07 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** platform
**Participating domains:** Service Execution (the existing commands save); Customer & Identity (consent)
**Client applications:** Technician
**Dependencies:** FIX-PLAT-012, FIX-DIAG-014, FIX-ID-010, FIX-TECH-007, FIX-TECH-008, FIX-TECH-009, FIX-TECH-011, FIX-TECH-016, FIX-TECH-022; OD-W12-09, live: OD-W12-05, OD-W12-06, OD-W12-08, OD-W12-10
**Required reading:** Technician App Specification; Client Experience Standard; the FIX-TECH-007 to FIX-TECH-011, FIX-TECH-016, FIX-TECH-019 and FIX-TECH-022 records; FD-14; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. READY for planning: it has no plan, and its body is a draft the plan may correct. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: STANDARD proposed.

## Business Objective

Let a technician with full or dirty hands speak instead of type. Voice starts with technicians because they type the most in the field: what they found, the task done, the part used and the scope of work.

## User / Actor

The active technician assigned to the work order.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. A microphone button stands beside "What you found", "Task done", "The work you will do", "The scope of work after the change" and the parts form.
2. The technician presses it, speaks and presses stop. A clear sign shows while the microphone is on.
3. A single field receives the text. The parts form receives proposed values for its fields.
4. The technician reads, corrects and saves with the existing button.

## Business Rules / Invariants

- Nothing is saved, submitted or sent to the homeowner by voice.
- New text is added to what the field holds, never over it, and can be undone in one step.
- The microphone opens only on a press and closes on stop, on leaving the screen and at the length limit.
- Offline, the button says it needs a connection; typing and the offline queue work as today. No recording is kept on the phone.
- Prices are typed, not spoken.
- "Turn it off" is offered to a person who may withdraw but not read: without the `homeowner` role the state of the consent answers 403, while withdrawing still works (FIX-ID-010, ADR-0012 amendment of 2026-12-29).
- The microphone is allowed by `Permissions-Policy` on these screens only.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [ ] A technician records a finding, a task and a part by voice, correcting one value before saving.
- [ ] Refused microphone, refused consent, offline, failed and "not available" each leave a working typed form.
- [ ] Leaving the screen while recording stops the microphone and sends nothing.
- [ ] A trial with recorded synthetic speech over job-site noise is measured and its results recorded.
- [ ] The screens pass the accessibility baseline.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Hands-free activation by a wake word.
- Offline speech recognition.
- Contractor, Operations and Management screens.

## Open Decisions

OD-W12-09, OD-W12-05, OD-W12-06, OD-W12-08, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
