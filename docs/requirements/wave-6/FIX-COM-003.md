# FIX-COM-003 - Commerce: state-machine and invariant enforcement

**Status:** DRAFT
**Wave:** 6 - Commerce
**Sequence:** 02 of 12 (PROPOSED; see `docs/execution/wave-6/execution-sequence.md`).
**Priority:** P0
**Owner:** commerce
**Participating domains:** Commerce
**Client applications:** -
**Dependencies:** FIX-COM-001; OD-W6-03
**Required reading:** Commerce Domain Specification sections 5, 6 and 17; business plan sections 9.5 and 9.6 (for the differences, outline A-1); Architecture Constitution sections 15 and 23; FIX-FUL-003 and FIX-SVC-003 records (the pattern); `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **DRAFT: the Wave 6 sequence is a PROPOSAL and the founder has not approved it.** On approval this draft moves to READY for planning, as the Wave 3 to Wave 5 drafts did. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W6-C1 and W6-C2, proposals). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Encode the `Payment` and `Payout` state machines of specification section 5 and invariants 1 to 6 of section 6 as pure, tested rules with explicit operations, so no controller or job can set a financial state directly.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-COM-001 is DONE.
- OD-W6-03 is decided, or its placeholder (no automatic capture) is built.

## Primary Flow

1. Write the plan: every transition, the operation that causes it (command, provider event or job; outline A-2) and its test.
2. Implement `Payment`: `CREATED -> AUTHORIZATION_PENDING -> AUTHORIZED -> CAPTURE_PENDING -> CAPTURED`, `AUTHORIZATION_PENDING -> AUTH_FAILED`, `CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED`, `CAPTURED -> DISPUTED`; the authorization adjustment of an approved scope change as the plan maps it.
3. Implement `Payout`: `NOT_ELIGIBLE -> ELIGIBLE -> HOLD -> RELEASE_PENDING -> RELEASED -> PAID`, `-> FAILED`, and the eligibility conditions of invariant 5 as inputs.
4. Record whether the business plan's `SETTLED` or `REVERSED` states need a specification amendment (outline A-1); invent none.

## Business Rules / Invariants

- Financial state is separate from service state (invariant 4): no transition reads or writes a work-order state.
- A pending provider operation whose outcome is unknown stays pending; no rule treats a timeout as success (section 17; Constitution section 23).
- Captured and paid states are reached only from a provider-backed fact or a reconciliation (invariant 6).
- Payout eligibility requires completion (and sign-off where OD-W6-03 and OD-W6-07 require it), no open claim or dispute, no risk hold and an active payee (invariant 5); with any input unknown the payout is not eligible.
- No window, amount or threshold is a constant (section 14).

## Policy Decisions

The rule definitions name the policy each value comes from (fee, refund, payout release); values are versions (ADR-0010) and none is set here.

## Authorization

None: pure rules.

## API Contracts

None.

## Events Published

None (FIX-COM-004 attaches outbox rows to the transition records).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None beyond FIX-COM-001's tables unless the plan finds a transition record is missing.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-003 and FIX-SVC-003 records. Concurrency on payment and payout uses the aggregate version (section 13).

## Acceptance Criteria

- [ ] Every specified transition has an operation and a passing test; every unspecified transition is refused with a stable code.
- [ ] A capture before authorization, a second capture and a refund above the captured amount are refused.
- [ ] An unknown provider outcome cannot reach `CAPTURED`, `REFUNDED`, `RELEASED` or `PAID`.
- [ ] A payout with any eligibility input missing or adverse is not eligible.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands, routes and provider calls (FIX-COM-002).
- Events and jobs (FIX-COM-004).
- Membership state (W6-C7).

## Open Decisions

OD-W6-03, OD-W6-06, OD-W6-07.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
