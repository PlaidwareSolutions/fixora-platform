# FIX-TECH-021 - Technician: price entry on the confirmed scope and on a scope change

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 12 of 15 (row added 2026-11-26, founder round 21; see `docs/execution/wave-6/execution-sequence.md`). May start as soon as its dependencies are DONE, beside the Commerce lanes.
**Priority:** P0
**Owner:** platform (client), with service-execution for the server part
**Participating domains:** Service Execution through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-008, FIX-TECH-009 (Wave 5), FIX-SVC-006; OD-W6-04, OD-SVC-006-02, OD-W6-12
**Required reading:** Technician App Specification (sections 3, 5, 8, 11, 13, 15 and 16); Service Execution domain specification; API and Contract Specification; Client Experience Standard; ADR-0018 (money representation); `docs/implementation/FIX-SVC-006-plan.md` (section 6), `docs/implementation/FIX-TECH-008-plan.md` (D-10, H-1), `docs/implementation/FIX-TECH-009-plan.md` (D-10, H-1); `docs/01-business/founder-decisions/founder-round-18.md` and `founder-round-21.md`; `docs/execution/wave-6/founder-decisions-needed.md` (OD-SVC-006-02, gap G-TECH-008-1)

> Draft. The owner decided in founder round 21 (2026-11-25) that the technician's price entry is a new Wave 6 requirement, and that the price becomes required once this screen exists (OD-SVC-006-02, option B). The row and its place in the sequence are approved by the owner's merge of the pull request that adds this file. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal or commercial value is invented here.

## Business Objective

Let the technician enter the price of the job when confirming the scope on site, and the new price when requesting a scope change, so the homeowner approves an exact price and Commerce has an amount to hold (OD-W6-03, OD-W6-04 option A, round 18).

## User / Actor

The active technician assigned to the work order.

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. On the scope screen (`/jobs/:id/scope`), the technician enters a labor amount and a materials amount; the screen shows the total and what the server will receive.
2. The technician confirms the scope with that price. The server accepts it only when its own rule says a priced confirmation is allowed now.
3. On the scope-change screen (`/jobs/:id/scope-change`), the technician enters the new amounts with the change and requests it with that price.
4. After a refusal, the screen says what was refused and that nothing was saved.

## Business Rules / Invariants

- Amounts are typed text parsed only with `@fixora/money` `parseDecimal` (ADR-0018 M-17): more decimals than the currency has is refused, never rounded. The screen shows what was understood.
- The request carries the lines (`LABOR`, `MATERIALS`, at most one each) and the total the technician saw; the server refuses a total that is not the exact sum.
- A price is always sent from these screens; `price: null` is never sent.
- Whether a priced confirmation or a priced change request is possible now is stated by the server, computed by the command's own steps (as `scopeCommandOptions` and `scopeChangeOptions` do for the unpriced case); the client holds no such rule.
- From this requirement on, a confirmation or a change request without a price is refused (OD-SVC-006-02, option B): the priced operations are new versioned operations and the unpriced ones are retired in place. The plan sets the exact contract change and how the Wave 5 screens move to it.
- No fee, tax, deposit or discount is entered or computed here.

## Policy Decisions

None known. If the plan finds a limit on the amount a technician may enter, it is an open decision, never a value chosen here.

## Authorization

Server-side; the client never grants. Only the work order's assigned technician may confirm or request, as today.

## API Contracts

Set by the plan: the versioned `confirmScope` and `requestScopeChange` with a required price, and the additive read fields that state whether each is possible now.

## Events Published

None new. `SCOPE_CONFIRMED` and `SCOPE_CHANGE_REQUESTED` / `SCOPE_CHANGE_APPROVED` as built by FIX-SVC-004 and FIX-SVC-006 (version 2 carries `approved_total`).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Set by the plan. None is expected: the price tables exist (migration 0065).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan against the Client Experience Standard, the Wave 5 offline decisions (OD-W5-12) and the existing command rules (expected version, idempotency key).

## Acceptance Criteria

- [ ] A technician confirms a scope with a labor and a materials amount; the stored price equals what the screen showed.
- [ ] A technician requests a scope change with a new price on a work order whose scope is priced; today that is refused from the app (`PRICE_REQUIRED`).
- [ ] Typed amounts are parsed only with `parseDecimal`; an amount with too many decimals is refused and nothing is sent.
- [ ] The lines and the total are both sent; a total that is not the sum is refused by the server and reported.
- [ ] A price is always sent; `price: null` is never sent.
- [ ] The screen offers a priced confirmation or change only when the server's own statement says it would be accepted now.
- [ ] After this requirement, a confirmation or change request without a price is refused, and no shipped screen sends one.
- [ ] The price wording is marked not for release until counsel answers (OD-W6-12).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Showing the price to the homeowner (FIX-HO-012, FIX-HO-013) and limiting who in the household may read it (OD-SVC-006-03, decided: the request's creator only; its own change).
- The card hold at confirmation (Commerce, FIX-COM-002 and FIX-COM-003).
- Fees, tax and payout amounts (OD-W6-05, OD-W6-10, FIX-TECH-013).
- A price list or suggested prices.

## Open Decisions

OD-W6-12 (counsel's wording for an approval with a price). OD-SVC-006-02 is decided (option B) and applied here.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier HIGH (a contract change and money amounts). DONE only by the reconciliation after merge.

## Planning note (2026-11-27)

Planned and built on `req/FIX-TECH-021-price-entry`; record: `docs/implementation/FIX-TECH-021-plan.md`. The sections left "Set by the plan" are set there: API contracts D-2 to D-4 (`confirmScopeV2` and `requestScopeChangeV2` with a required price; `confirmScope` and `requestScopeChange` retired in place, deprecated and refusing a body without a price; `can_confirm_scope_with_price` and `can_request_scope_change_with_price` on the technician's scope read); data changes: none (no migration); idempotency, concurrency, audit and security: the existing command rules unchanged (expected version, one idempotency key per confirmed send, the audit rows' `priced` and currency); tests: section 3 of the record. New engineering gap G-TECH-021-1 (the currency of an entered price) in the Wave 6 register. Review tier HIGH.
