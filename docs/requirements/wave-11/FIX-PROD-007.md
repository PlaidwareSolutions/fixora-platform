# FIX-PROD-007 - Paid-pilot readiness checklist

**Status:** IN PROGRESS (Part 1 of 2: the checklist document and the gate check, `docs/implementation/FIX-PROD-007-plan.md`; Part 2, the pilot evidence and the go or no-go, waits for the owner and the sign-off dependencies)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 09 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). The checklist document may start in group 1 with every item open; the sign-off is last.
**Priority:** P0
**Owner:** platform
**Participating domains:** every domain the pilot uses (their release gates are listed, not changed)
**Client applications:** all used in the pilot
**Dependencies:** none for the checklist document (it needs only the round's approval); sign-off: FIX-DEP-003, FIX-DEP-008, FIX-PROD-001, FIX-PROD-002, FIX-PROD-003, FIX-PROD-004, FIX-PROD-005, FIX-PROD-006, FIX-VS-007, FIX-VS-008, FIX-VS-010; with W11-C5, FIX-PROD-008; the Wave 8 rows founder round 23 named (OD-W8-16 A; W11-C6): FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011 with FIX-SVC-007 before invited users (the beta, W11-C9) and FIX-OPSW-008 before real money; live: OD-W11-06, OD-W11-10, OD-W11-11, OD-W11-12, OD-W11-13, OD-W11-14. The prefixes follow outline section 2
**Required reading:** revised roadmap section 14 (Phase H exit gate); Master Business Plan sections 14 and 16; IDS section 69 ("Hardening") and section 73; Deployment Manifest sections 19 and 20; the beta entry checklist (`docs/runbooks/diagnosis-slice.md:127-155`); every founder-decision record in `docs/01-business/founder-decisions/`; `docs/execution/wave-6/outline.md` (W6-C5); `docs/execution/wave-11/outline.md` (sections 3 to 5); `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give the owner one complete, current list of everything that must be true before real homeowners and real money, each item with who owns it and what proves it, and a check in CI that keeps the list honest, so that the go or no-go for the pilot is an informed signature rather than a guess.

## User / Actor

The owner (decides and signs go or no-go, OD-W11-13; waives items in writing if chosen); the engineering lead (compiles the checklist, keeps the gate check current, records the pilot evidence); counsel, the CPA, the broker and vendors (their items).

## Who Does What

| Engineering | Owner | Counsel, CPA, broker | Vendors |
| --- | --- | --- | --- |
| The checklist; the executable release-gate check against outline section 5; evidence links for every engineering item; the pilot evidence record (OD-W11-12) | Decides every founder item or waives it in writing; signs go or no-go | Their returns (OD-W11-14) | Live accounts and signed terms (OD-W11-06) |

## Preconditions

- The checklist document needs only OD-W11-01 (approved, founder round 28 (2026-11-28)).
- The sign-off needs every dependency DONE and OD-W11-06, OD-W11-10 to OD-W11-13 decided, and the answers to the OD-W11-14 tracker received (OD-W11-14 itself decided in founder round 28: one tracker, sent by the owner; `docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`).

## Primary Flow

1. Compile the checklist from outline sections 3 to 5: every hand-off (H-1 to H-25), every production refusal (R-1 to R-15), the beta entry checklist's nineteen items, the founder register's FDs with their "required before" timing, every counsel, CPA, broker and vendor return, and Wave 11's own exit criteria.
2. For each item: owner (engineering, owner, counsel, CPA, broker, vendor), state (met, waived by the owner in writing, blocking), and evidence (a merged record, a decision record, a signed document's filing, a drill record).
3. Build an executable gate check that reads the production composition and configuration and lists every gate still refusing or every placeholder still unset, with the permanent refusals of outline section 5 (the injected AI provider, `apps/ai-worker/src/bootstrap.ts:186`; the controlled real-provider run, `apps/ai-worker/src/analysis/real-provider/controlled-run.ts:167`) whitelisted by name so they never read as open items; it runs in CI and fails the checklist's "complete" claim if the list differs from the document (outline risk "'Ready' can drift").
4. Re-search the code for production refusals and placeholders when the plan starts; outline section 5 is the 2026-11-27 reading only.
5. Record the pilot's Phase H evidence per OD-W11-12 as jobs occur.
6. Present the checklist to the owner for go or no-go; record the decision as a founder-decision record.

## Business Rules / Invariants

- Engineering never marks an owner, counsel, CPA, broker or vendor item as met.
- A waiver is recorded as a waiver with its risk, never as met.
- The checklist states the date it was true; any later merge re-runs the gate check.

## Policy Decisions

None set here; every value is the owner's or counsel's in its own record.

## Authorization

Go or no-go is the owner's (OD-W11-13).

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None (the gate check is a CI step).

## Data Changes

Documentation and a CI check.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan.

## Acceptance Criteria

- [ ] The checklist lists every item of outline sections 3 to 5 and the beta entry checklist, each with owner, state and evidence.
- [ ] The executable gate check runs in CI and fails when a refusal or placeholder exists that the checklist does not list (tested by adding one by hand).
- [ ] The owner's go or no-go is recorded as a founder-decision record.
- [ ] The Phase H paid-pilot evidence is recorded as OD-W11-12 decides, or marked not met.

## Tests

Set by the plan. Each key rule of the gate check is broken by hand once and the named test must fail.

## Out of Scope

- Switching any gate (FIX-PROD-008 or the owning domain's row).
- Running the pilot's operations (Wave 8 surfaces and FD-15's people).

## Open Decisions

OD-W11-06, OD-W11-10 to OD-W11-14; carried every FD of the register with a "before pilot", "before paid pilot" or "before launch" timing, and the counsel, CPA and broker items of OD-W11-14.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan approved, independent review at the tier the plan assigns, CI on the exact head with the gate check, the checklist and the owner's decision record on `main`, completion record. DONE only by the reconciliation after merge to `main`.
