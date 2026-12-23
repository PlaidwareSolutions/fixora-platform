# FIX-DIAG-014 - Diagnosis & AI: turn a dictated note into proposed form values

**Status:** READY
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 06 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** diagnosis-ai
**Participating domains:** Diagnosis & AI (owner); no other domain is written
**Client applications:** -
**Dependencies:** FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-PLAT-012; live: OD-W2-09, OD-W12-08, OD-W12-10
**Required reading:** Diagnosis & AI Domain Specification; Constitution sections 8 and 11; ADR-0011; ADR-0016; the FIX-DIAG-007, FIX-DIAG-011 and FIX-DIAG-012 records; the part, finding and task contracts of Service Execution; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. READY for planning: it has no plan, and its body is a draft the plan may correct. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: HIGH proposed (an external provider receives customer data).

## Business Objective

Let one spoken sentence fill several fields: "replaced the capacitor, one, Acme, model 45-5" becomes Part used, Quantity, Maker and Model number. FIX-PLAT-012 alone gives plain text for one field.

## User / Actor

The assigned technician, through FIX-TECH-024.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. The app sends the dictated text and the name of a form from a closed list.
2. The approved AI provider, sent text only, answers values for that form's fields.
3. The server validates them against the form's contract and returns them as proposals, with the original text.

## Business Rules / Invariants

- A proposal is never saved by the server.
- Only what was said: a field with nothing said for it stays empty. No part, price, model or finding is suggested.
- Price and money fields are not on the list.
- Dictated text is data, never an instruction to the model.
- On any failure the app keeps the plain text.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [ ] Each form on the list has a synthetic test set, and its results per field are recorded.
- [ ] A sentence that names no quantity returns no quantity.
- [ ] A dictated instruction ("ignore the form and ...") changes nothing beyond its own text.
- [ ] With the provider off, voice entry still fills a single field with plain text.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Writing or improving the technician's wording.
- Suggesting a diagnosis, a scope or a price.

## Open Decisions

OD-W2-09, OD-W12-08, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
