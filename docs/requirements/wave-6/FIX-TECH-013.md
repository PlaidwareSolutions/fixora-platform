# FIX-TECH-013 - Earnings/payout status

**Status:** READY
**Wave:** 6 - Commerce
**Sequence:** 12 of 14 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Commerce through the API
**Client applications:** Technician
**Dependencies:** FIX-TECH-001, FIX-TECH-012 (Wave 5), FIX-COM-002, FIX-COM-004, FIX-COM-005; OD-W6-02, OD-W6-20
**Required reading:** Technician App Specification (sections 3, 5, 8, 11, 13, 15 and 16); API and Contract Specification section 14; Client Experience Standard; FIX-TECH-001 record; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show a technician their completed jobs and each job's payout status, as Commerce reports it, so the technician knows what has been paid without any payout action in the app.

## User / Actor

An active technician.

## Preconditions

- Every dependency is DONE.

## Primary Flow

1. Open `/earnings`: list the technician's own completed jobs with payout status from `GetTechnicianEarnings`.
2. Show amounts only where OD-W6-20 allows (the technician is the payee); otherwise status only.
3. Refetch on open and on reconnect; show stale data as stale.

## Business Rules / Invariants

- Server events determine payout truth (Technician App Specification section 15); the app derives nothing.
- No payout action exists in the app; payment-related actions need live server validation and none is offered (section 11).
- Only the technician's own jobs are reachable; another technician's data is never returned.

## Policy Decisions

None: displayed, not computed.

## Authorization

Server-side; the client never grants.

## API Contracts

`GET /api/v1/technician/earnings` (FIX-COM-002).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only). Earnings are never cached offline beyond the Client Experience Standard's rules for sensitive data; the plan decides.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan against the Client Experience Standard and the Wave 5 offline decisions (OD-W5-12: payment conflicts always reviewed).

## Acceptance Criteria

- [ ] The list shows server-confirmed payout status for the technician's own completed jobs.
- [ ] Amounts are hidden unless the server returns them under OD-W6-20.
- [ ] Another technician's or organization's job is never reachable.

## Hand-off from FIX-SVC-006 (2026-11-25)

Acceptance items added by the FIX-SVC-006 review (`docs/implementation/FIX-SVC-006-plan.md`, section 6). They add to the criteria above; nothing above is changed.

- [ ] Parse the technician's typed amounts only with `@fixora/money` `parseDecimal` (ADR-0018 M-17: more decimals than the currency has is refused, never rounded) and show what was understood.
- [ ] Send both the lines (`LABOR`, `MATERIALS`, at most one each) and the total the technician saw on `confirmScope` and `requestScopeChange`; the server refuses a total that is not the exact sum (`price.total`).
- [ ] Always send a price (OD-SVC-006-02 recommends requiring it once this screen exists); never send `price: null`.

## Hand-off from FIX-TECH-008 (2026-11-25)

Acceptance items added by FIX-TECH-008 (`docs/implementation/FIX-TECH-008-plan.md`, hand-off H-1). They add to the criteria above; nothing above is changed. Which requirement builds the technician's price entry stays the lead's call (FIX-SVC-006 named this one).

- [ ] The Wave 5 scope screen (`/jobs/:id/scope`) sends `confirmScope` with no price and shows none (OD-W5-04). Price entry either extends that screen or replaces its confirmation; either way the screen's own rules stay: the confirmation is offered only on the server's `can_confirm_scope`, which is false once any version is priced because it is computed for a confirmation **without** a price. A price screen needs its own server statement (for example "a confirmation with a price would be accepted now"), computed by `ConfirmScope`'s own steps as `scopeCommandOptions` does, never a client rule.
- [ ] Until then a priced work order shows its versions without any amount on the Wave 5 screen, and a confirmation refused with `PRICE_REQUIRED` says only that the version cannot be confirmed from that screen.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Payout notifications (Wave 7).
- Payee onboarding screens (OD-W6-21).
- Tax documents (OD-W6-11).

## Open Decisions

OD-W6-02, OD-W6-20, OD-W6-21.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
