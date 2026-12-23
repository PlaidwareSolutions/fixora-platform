# FIX-PLAT-012 - Speech-to-text for forms: provider port, vendor adapter and dictation route

**Status:** READY
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 05 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** platform
**Participating domains:** None: a platform capability with no business record
**Client applications:** -
**Dependencies:** FIX-PLAT-008, FIX-DIAG-006, FIX-SEC-001, FIX-SEC-002, FIX-API-003, FIX-ID-010; Part 2: OD-W12-05 with its ADR, OD-W12-08, OD-W12-09, live: OD-W12-06, OD-W12-10
**Required reading:** `platform/adapters/README.md` (the adapter convention); Constitution sections 11, 14, 23, 30, 31 and 33; Day-4 target architecture section 18 (`TranscriptionModel`); ADR-0011; ADR-0016; FD-14 statement 7; the FIX-DIAG-006 record (the transcription port of the media pipeline); `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. READY for planning: it has no plan, and its body is a draft the plan may correct. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: HIGH proposed (an external provider receives voice).

## Business Objective

Turn a short recording into text for a form field. The media pipeline already declares a `TranscriptionProvider` port, with a test stand-in only: no speech vendor was ever chosen, and the approved diagnosis provider was recorded as taking no audio (FIX-DIAG-007 P2-2).

## User / Actor

A signed-in homeowner or technician; the speech vendor behind the port.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. Part 1: the speech port with a scripted fake, the dictation route, its limits and its refusals. No vendor.
2. Part 2: the adapter of the vendor the owner chose (OD-W12-05), under a new ADR, merged switched off.
3. The app sends a short recording; the server checks sign-in, consent, size and duration, sends it to the port and returns the text.

## Business Rules / Invariants

- The recording is not stored (OD-W12-07). The text is returned to the caller and is not stored by this row.
- Speech and text never reach a log line, an audit summary, a metric label or an error.
- No consent, no provider or a spent budget answers "not available" before anything is sent.
- Silence returns no text; nothing is made up.
- One speech port: the plan states how the media pipeline's port and this one become the same capability, so the vendor is integrated once. Switching on narration transcripts for diagnosis stays a separate decision.
- Limits on length and rate are configuration the owner or the plan's measurement sets, never invented here.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [ ] With the fake, a recording returns its text to its own caller only.
- [ ] Without consent, signed out, too long or over the limit: refused, and the port is not called.
- [ ] A vendor timeout or malformed answer is a failure, never empty text.
- [ ] A test proves no recording and no text is left in storage, logs or events.
- [ ] Part 2 is off by default and refuses production until its terms are recorded as signed.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Live captions while speaking, unless the plan shows the chosen vendor makes it cheap.
- Voice commands, voice sign-in and speaker recognition.

## Open Decisions

OD-W12-05, OD-W12-08, OD-W12-09, OD-W12-06, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
