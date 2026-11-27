# FIX-PROD-008 - Production activation: release gates, live providers and approved content, one switch at a time

**Status:** PROPOSED (not a catalog row; exists only if the founder approves correction W11-C5)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** none until approved; would sit between 08 (FIX-PROD-005) and 09 (FIX-PROD-007) in `docs/execution/wave-11/execution-sequence.md`.
**Priority:** P0 (proposed)
**Owner:** platform; each switch is reviewed with its owning domain
**Participating domains:** Diagnosis & AI, Marketplace Supply, Marketplace Fulfillment, Engagement, Customer & Identity, Commerce, Trust & Risk (each only for its own gate)
**Client applications:** - (the operations scope view of `apps/operations/src/components/review/action-forms.tsx:164-165` only if its gate is lifted)
**Dependencies:** FIX-DEP-003, FIX-DEP-008, FIX-PROD-002; per switch, its decision record (OD-W11-06, OD-W11-20, and the counsel returns gathered by OD-W11-14)
**Required reading:** `docs/execution/wave-11/outline.md` section 5 (refusals R-1 to R-14); the FIX-DIAG-007 record (activation "a reviewed change at the owner's cue"); `docs/01-business/founder-decisions/anthropic-terms-acceptance-2026-11-14.md`; `deploy/railway/README.md` ("Sealed variables", "Before Production"); `docs/runbooks/account-erasure.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Draft of a **proposed** row (outline section 2.5, correction W11-C5). It is kept here, not in `docs/requirements/wave-11/`, because it has no catalog row; if the founder approves W11-C5 it moves there as DRAFT with the next free number confirmed. No founder, legal or commercial value is invented here; no switch is lifted by this draft.

## Business Objective

Lift each production refusal already in the code only when its decision record exists, by one small reviewed change per refusal that can be reversed alone, so that nothing reaches real people in Production before the owner, counsel or the vendor terms allow it.

## User / Actor

The owner (gives each decision and its go; creates and seals live keys); counsel (approves wording and lists); the engineering lead (writes each change).

## Who Does What

| Engineering | Owner | Counsel | Vendors |
| --- | --- | --- | --- |
| One reviewed change per gate: cites its record, flips only that gate, adds a test that it is open only in the environment named, records the rollback | Decides each provider for the pilot (OD-W11-06); creates live accounts, signs terms, seals keys in a joint session; says yes per switch (automatic matching, media processing, erasure steps) | Wording and lists for R-3, R-6, R-9, R-10, R-11 (OD-W11-14) | Live environments: Stytch, the AI provider, the payment, email and background-check providers once chosen |

## Preconditions

- The row exists (W11-C5) and FIX-DEP-003, FIX-DEP-008 and FIX-PROD-002 are DONE.
- For each switch: its record is on `main` (a decision record, a filed signed term, or counsel's return recorded as a founder decision).

## Primary Flow

1. Re-read the refusals (outline section 5 is the 2026-11-27 reading) and list the switches in the order the pilot needs them.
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

## Out of Scope

- Choosing any provider; setting any value; writing any legal text.

## Open Decisions

OD-W11-06, OD-W11-14, OD-W11-15, OD-W11-20; carried OD-W2-09, OD-W3-01, OD-W3-04, OD-W7-13, OD-W7-15, OD-W6-17, FIX-FUL-009 D-2, founder round 20 D-3.

## Definition of Done

As any HIGH-tier requirement (external providers, security): plan, independent review per switch, CI on the exact head, completion record. DONE only by the reconciliation after merge to `main`.
