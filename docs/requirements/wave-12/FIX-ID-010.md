# FIX-ID-010 - Customer & Identity: consent to voice input for homeowners and technicians

**Status:** DONE
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 04 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** customer-identity
**Participating domains:** Customer & Identity
**Client applications:** -
**Dependencies:** FIX-ID-002, FIX-ID-004, FIX-ID-005; OD-W12-06, OD-W12-07
**Required reading:** Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`), the consent state machine; FD-14 and its amendments; the counsel brief, biometric and audio recording questions (`docs/01-business/founder-decisions/counsel-brief-2026-11.md`); the FIX-ID-001 to FIX-ID-006 records; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> DONE means built and closed: no composition names a current wording, so nobody can grant the consent and voice input is not offered. It opens in a later reviewed change with counsel's wording (OD-W12-06).

> Added on 2026-12-23 at the owner's request. Planned and corrected on 2026-12-29 (`docs/implementation/FIX-ID-010-plan.md`). Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: HIGH (consent).

## Business Objective

Record a person's consent to have their speech turned into text for a form. The five consents on `main` include `audio_narration`, which was written for the homeowner's narration of a diagnosis video. No consent covers a technician's voice.

## User / Actor

A homeowner or a technician, for their own voice.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. The consent type OD-W12-06 decides is added to the vocabulary, with versioned wording marked not for release until counsel approves it. The draft is kept in the repository with its version and that mark, and no composition uses it.
2. A person grants or withdraws it from the app that uses it, and from their settings. This row brings the operations; the screens and the settings entries come with FIX-TECH-024 and FIX-HO-024 (plan D-12).
3. The speech route of FIX-PLAT-012 reads it before every send.

## Business Rules / Invariants

- Separate and individually withdrawable (FD-14 statement 1); never a condition of using a form.
- Withdrawal stops the next send at once.
- An unknown, stale or unreadable consent answers no.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan (`docs/implementation/FIX-ID-010-plan.md`) and the amendment of 2026-12-29 to the Customer & Identity specification: one consent type, one read (`getVoiceInputConsent`), one facade question (`MayUseVoiceInput`), two refusals, both consent events at version 1 with the wider list, one migration of one row. No new event, table or permission.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The withdrawal and the renewed grant follow the plan's D-5 and D-6. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [x] Grant, withdraw and re-grant work for a homeowner and for a technician, each with its history and event.
- [x] No decision in OD-W12-06 means the type cannot be granted and voice input is not offered.
- [x] Export and account deletion cover the new consent.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The wording itself (counsel).
- Any voice recognition of a person: Fixora plans none.

## Open Decisions

OD-W12-06, OD-W12-07. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
