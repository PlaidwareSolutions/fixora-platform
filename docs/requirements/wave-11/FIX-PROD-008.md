# FIX-PROD-008 - Production activation: release gates, live providers and approved content, one switch at a time

**Status:** READY
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** unnumbered row (`-`) between sequences 05 and 09 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). It starts once sequence 05 (FIX-PROD-002) has started, needing only 05's prerequisites; runs beside 06 to 08 (FIX-PROD-003, FIX-PROD-004, FIX-PROD-005); lifts R-12 (erasure) before sequence 08's Production leg; and closes before 09 (FIX-PROD-007).
**Priority:** P0
**Owner:** platform; each switch is reviewed with its owning domain
**Participating domains:** Diagnosis & AI, Marketplace Supply, Marketplace Fulfillment, Engagement, Customer & Identity, Commerce, Trust & Risk (each only for its own gate)
**Client applications:** - (the operations scope view of `apps/operations/src/components/review/action-forms.tsx:164-165` only if its gate is lifted)
**Dependencies:** FIX-SEC-001 to FIX-SEC-004, ADR-0013 to ADR-0015 (sequence 05's prerequisites, all DONE or accepted on `main`); per switch: its decision record (OD-W11-06, OD-W11-20, and the counsel returns gathered by OD-W11-14) and FIX-PROD-002's review of the boundary that switch opens; live: FIX-DEP-003, FIX-DEP-008 (a switch takes effect in Production only once Production exists and releases through FIX-DEP-008); closing: FIX-PROD-002. The prefixes follow outline section 2
**Required reading:** `docs/execution/wave-11/outline.md` section 5 (refusals R-1 to R-15 and the permanent refusals); the FIX-DIAG-007 record (activation "a reviewed change at the owner's cue"); `docs/01-business/founder-decisions/anthropic-terms-acceptance-2026-11-14.md`; `deploy/railway/README.md` ("Sealed variables", "Before Production"); `docs/runbooks/account-erasure.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Draft written with correction W11-C5 (`docs/execution/wave-11/outline.md` sections 2.5 and 10), approved in founder round 28 (2026-11-28) (OD-W11-01 A; `docs/01-business/founder-decisions/founder-round-28.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. No founder, legal or commercial value is invented here; no switch is lifted by this draft, and each switch still waits for its own decision record.

## Scope: which refusals this row lifts

- **In scope (eleven switches):** R-2 (AI provider terms constant), R-3 (Diagnosis release gate governance), R-4 (Diagnosis media processing), R-5 (automatic matching), R-6 (contractor agreement), R-8 (Stytch live), R-9 (Engagement template wording), R-10 (FD-13 warranty wording), R-11 (safety lists and templates), R-12 (account and media erasure), and R-15 (the payment provider's live switch: no live key exists, `docs/requirements/wave-6/FIX-COM-006.md:103`; the provider pick OD-W6-17, its terms, the owner's sealing session and OD-W11-11's limits come first).
- **Excluded, lifted by their own rows:** R-1 (the tools' environment lists; FIX-DEP-003 Part 1 and FIX-DEP-008), R-7 (background checks; the adapter row that follows the provider pick OD-W3-04), R-13 (email delivery; FIX-ENG-006), R-14 (staff edge access and staff use of real data; FIX-SEC-005 with the OD-W8-13 owner actions).
- **Permanent refusals, never lifted by any row:** the injected AI provider refused in production (`apps/ai-worker/src/bootstrap.ts:186`, a test seam) and the controlled real-provider run refused in production (`apps/ai-worker/src/analysis/real-provider/controlled-run.ts:167`). FIX-PROD-007's gate check whitelists both by name.

## Business Objective

Lift each production refusal already in the code only when its decision record exists, by one small reviewed change per refusal that can be reversed alone, so that nothing reaches real people in Production before the owner, counsel or the vendor terms allow it.

## User / Actor

The owner (gives each decision and its go; creates and seals live keys); counsel (approves wording and lists); the engineering lead (writes each change).

## Who Does What

| Engineering | Owner | Counsel | Vendors |
| --- | --- | --- | --- |
| One reviewed change per gate: cites its record, flips only that gate, adds a test that it is open only in the environment named, records the rollback | Decides each provider for the pilot (OD-W11-06); creates live accounts, signs terms, seals keys in a joint session; says yes per switch (automatic matching, media processing, erasure steps) | Wording and lists for R-3, R-6, R-9, R-10, R-11 (OD-W11-14) | Live environments: Stytch, the AI provider, the payment provider once chosen (email and background checks are R-13 and R-7, lifted by their own rows) |

## Preconditions

- The row exists (W11-C5) and FIX-DEP-003, FIX-DEP-008 and FIX-PROD-002 are DONE.
- For each switch: its record is on `main` (a decision record, a filed signed term, or counsel's return recorded as a founder decision).

## Primary Flow

1. Re-read the refusals (outline section 5 is the 2026-11-27 reading) and list the in-scope switches in the order the pilot needs them; R-12 is lifted before FIX-PROD-005's Production leg.
2. For each switch whose record exists: the reviewed change (for example R-2, the `PRODUCTION_PROVIDER_TERMS_SIGNED` constant in `apps/ai-worker/src/analysis/real-provider/config.ts:93`, citing the acceptance record), then the owner's sealing session where a key is needed.
3. After each switch: smoke and the FIX-PROD-007 gate check; the checklist line moves to met with its evidence.
4. A switch without a record stays shut and is listed as blocking.

## Business Rules / Invariants

- One gate per change; never batched; each reversible alone (OD-W11-20).
- No runtime flag replaces a legal or vendor gate.
- No vendor SDK outside its adapter; no secret in the repository.

## Policy Decisions

None set here.

## Authorization

Production changes are the owner's (operating model section 6; OD-W11-15).

## API Contracts, Events, Background Jobs, Data Changes

None new; each switch changes composition or configuration only, unless its plan shows otherwise.

## Acceptance Criteria

- [ ] Every lifted gate has a change that cites its record and a test proving it open only where named.
- [ ] Every gate without a record is still shut and listed as blocking in FIX-PROD-007.
- [ ] Every in-scope switch that OD-W11-13 names as pilot-required is lifted, or waived by the owner in writing (recorded as a waiver, never as met); in-scope switches the pilot does not need may stay shut and are listed as such.
- [ ] The permanent refusals are untouched.

## Out of Scope

- Choosing any provider; setting any value; writing any legal text.

## Open Decisions

OD-W11-06, OD-W11-11 (R-15's money limits), OD-W11-13 (which switches the pilot requires), OD-W11-14, OD-W11-15, OD-W11-20; carried OD-W2-04, OD-W2-07, OD-W2-09, OD-W3-01, OD-W7-13, OD-W6-17, FIX-FUL-009 D-2, founder round 20 D-3. OD-W3-04 and OD-W7-15 belong to R-7 and R-13, which other rows lift.

## Definition of Done

As any HIGH-tier requirement (external providers, security): plan, independent review per switch, CI on the exact head, completion record. DONE when every in-scope switch OD-W11-13 names as pilot-required is lifted or waived and FIX-PROD-002 is DONE, and only by the reconciliation after merge to `main`.
