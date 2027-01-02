# FIX-VS-013 - Label reading and voice input end-to-end

**Status:** IN PROGRESS (Part 1, the label half only, in CI with a scripted label reader; the voice half waits for its dependencies and Part 2 for Staging; plan `docs/implementation/FIX-VS-013-plan.md`)
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 09 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** diagnosis-ai/platform
**Participating domains:** Diagnosis & AI, Home Intelligence, Service Execution, Customer & Identity
**Client applications:** Homeowner/Technician
**Dependencies:** FIX-DIAG-013, FIX-HO-023, FIX-TECH-023, FIX-ID-010, FIX-PLAT-012, FIX-DIAG-014, FIX-TECH-024, FIX-HO-024; Part 2: OD-W12-05, OD-W12-08, OD-W12-10
**Required reading:** Every Wave 12 record; the FIX-VS-005 and FIX-VS-008 records (the technician journey and the home record it teaches); `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. READY for planning: it has no plan, and its body is a draft the plan may correct. Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: HIGH proposed.

## Business Objective

Prove both journeys whole, and prove that the forms never depend on them.

## User / Actor

A synthetic homeowner and a synthetic technician.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. Part 1, in CI with the fakes: a homeowner adds equipment from a label photo; a technician records a finding by voice and a part from a label; the home record shows the part as the technician saved it.
2. Part 2, on Staging with the real providers and synthetic photos and speech only: the same journey, then both providers forced off and the journey repeated by typing.

## Business Rules / Invariants

- No customer photo or voice is used.
- The label half may be proven and switched on before the voice half exists; the record says which half each run proves.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [ ] Both journeys pass in CI and on Staging, traced by correlation id.
- [ ] With both providers off every form is completed by typing.
- [ ] No recording and no label photo remains after the run, as OD-W12-03 and OD-W12-07 state.
- [ ] No value reached a record without a person saving it.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Production activation: each provider is switched on by its own reviewed change, as FIX-PROD-008 does.

## Open Decisions

OD-W12-05, OD-W12-08, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
