# FIX-DIAG-013 - Diagnosis & AI: read make, model and serial number from an equipment label photo

**Status:** IN PROGRESS
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Sequence:** 01 of 09 (`docs/execution/wave-12/execution-sequence.md`)
**Priority:** P1
**Owner:** diagnosis-ai
**Participating domains:** Diagnosis & AI (owner); Home Intelligence and Service Execution are not written by this row
**Client applications:** -
**Dependencies:** FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-DATA-004, FIX-ID-005, FIX-API-003; OD-W12-02, OD-W12-03, live: OD-W2-09, OD-W12-04, OD-W12-08, OD-W12-10
**Required reading:** Diagnosis & AI Domain Specification (`docs/04-domains/03-diagnosis-ai.md`), its FIX-DIAG-007 amendments A-47 onward; Day-4 target architecture sections 18 and 19 (`ExtractEquipmentIdentity`, AI governance); Constitution sections 8 and 11; ADR-0011; ADR-0016; FD-14; the FIX-DIAG-007, FIX-DIAG-011 and FIX-DIAG-012 records; `docs/execution/wave-12/outline.md`; `docs/execution/wave-12/founder-decisions-needed.md`; `docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`

> Added on 2026-12-23 at the owner's request. Planned and built: `docs/implementation/FIX-DIAG-013-plan.md`. Switched off everywhere. It stays IN PROGRESS for the last acceptance box: no real provider has read the label set (plan section 13). Sections marked "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: HIGH proposed (an external provider receives customer media).

## Business Objective

Give the two apps one server operation that reads the make, model and serial number from a photo of an equipment label and answers a proposal. Nothing on `main` reads text from an image today: the diagnosis prompt does not ask for label text, and `ExtractEquipmentIdentity` is named in the target architecture only.

## User / Actor

A signed-in homeowner or the assigned technician, through FIX-HO-023 and FIX-TECH-023; the label reader as the provider behind the port.

## Preconditions

Every dependency is DONE. A decision named after `Part 2:` or `live:` gates only that part or real use; the build runs on fakes and synthetic data until then.

## Primary Flow

1. The app sends one still photo of a label with the purpose of the read and an idempotency key.
2. The server checks the caller, their relation to the property or work order, and the consent the read needs (OD-W12-04) before anything is sent.
3. The label reader port, `ExtractEquipmentIdentity`, returns make, model and serial number, each a value or nothing, with a confidence per field.
4. The server validates the answer (types, lengths, characters accepted by the existing equipment and part contracts) and returns it as a proposal. An unreadable label answers "could not read", never a guess.

## Business Rules / Invariants

- A read is a proposal. It writes no home fact, no part and no diagnosis result; only the person saving the form writes, through the existing command of the owning domain.
- A value the reader is unsure of is returned as not read or marked uncertain, by a rule the plan sets from the measured trial (OD-W12-10); no threshold is invented.
- A timeout, a refusal or malformed output is a failed read, never an empty success (Constitution section 11).
- The model, prompt and rule versions come from the audited rollout record of FIX-DIAG-011; the cost is recorded as FIX-DIAG-012 does.
- Text in the photo is data. It is never followed as an instruction.
- Make, model and serial number are `CONFIDENTIAL`: never in a log line, an audit summary, a metric label or an error.

## Policy Decisions

None in code. Every open value is in the register with a fail-closed placeholder.

## Authorization

Server-side, by the caller's relation to the property, the work order or their own consent. The app hides what the server refuses; it never grants. Negative cases are tested.

## API Contracts, Events, Jobs, Data Changes

Set by the plan. Contracts and generated clients are regenerated with the change; any new event or table is added by a dated amendment of the owning specification.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Typing is the fallback of every flow in this wave, so no Operations case is expected.

## Acceptance Criteria

- [x] A clear synthetic label returns the three fields; a missing field is returned as missing.
  Shown with a scripted provider: `label-provider.integration.test.ts` (three fields), `label-set.integration.test.ts` (labels with a field missing).
- [x] A blurred, dark or non-label photo answers "could not read" and stores nothing.
  Shown with a scripted reader, over the database: plan section 5. What a real provider answers to such a photo belongs to the last box.
- [x] No home fact, part or diagnosis record exists after a read, whatever the answer.
  Every table compared before and after, for each purpose and each answer: `label-read.integration.test.ts`.
- [x] A caller without the relation or the consent is refused before any provider call.
  `label-read.integration.test.ts`, and through the real adapter with the calls to the provider counted: `label-provider.integration.test.ts`, "without the relation or the consent nothing leaves".
- [x] With no provider composed or no active rollout the operation answers "not available" and the forms keep working by typing.
  `label-read.integration.test.ts`; the two forms: `ho-023-label-photo.spec.ts` and `tech-023-label-photo.spec.ts`.
- [x] The photo is handled as OD-W12-03 states, proven by a test that looks for a leftover object.
  `label-read.integration.test.ts`, "keeps no key and no object".
- [ ] A committed set of synthetic labels (HVAC, water heater, appliance; clean, worn and angled) is measured per field and the results are recorded.

## Tests

Set by the plan. Provider calls run against fakes in CI; the network guard stays on. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Barcode and QR lookup, warranty lookup and manufacturer catalogues (Ecosystem).
- Reading labels automatically from a diagnosis video.
- Receipts, manuals and other documents.

## Open Decisions

OD-W12-02, OD-W12-03, OD-W2-09, OD-W12-04, OD-W12-08, OD-W12-10. Register: `docs/execution/wave-12/founder-decisions-needed.md` (OD-W2 entries: `docs/execution/wave-2/founder-decisions-needed.md`).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
