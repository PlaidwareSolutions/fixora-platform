# FIX-HO-013 - Payment authorization/status

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 11 of 17 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Commerce, Service Execution and Customer & Identity through the API
**Client applications:** Homeowner
**Dependencies:** FIX-HO-001, FIX-HO-011 (Wave 5), FIX-HO-012 (Wave 5), FIX-COM-002, FIX-COM-004, FIX-COM-005, FIX-SEC-002, ADR-0013, ADR-0014; FIX-COM-006 (the provider's payment entry); OD-W6-18, OD-W6-19
**Required reading:** Homeowner App Specification (sections 3, 5 to 9, 11, 12, 14 to 17 and journey 6); API and Contract Specification section 13; Client Experience Standard; Architecture Constitution section 15; FIX-HO-001, FIX-HO-011 and FIX-HO-012 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-6/outline.md`; `docs/execution/wave-6/founder-decisions-needed.md`

> Early draft from the Wave 6 outline (`docs/execution/wave-6/outline.md`). **READY for planning: the owner approved the sequence and OD-W6-01 in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's former column (corrections W6-C1 to W6-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

> **Part 2, 2026-12-02 (`docs/implementation/FIX-HO-013-plan.md`, section 9).** The provider's own card fields are wired (hand-off H-2): the page asks `preparePaymentEntry`, opens the provider's fields with the answer, and sends only the provider's opaque reference with `authorizePayment`. The card-entry answer gains `client_key` (the provider's public browser key; lead decision 2026-12-02). **Still IN PROGRESS:** the first acceptance criterion needs a real test-mode round trip, which waits for Commerce's switch-on change and the owner's webhook secret. The "API Contracts" line below is read with `POST /api/v1/payments/{id}/payment-entry` added; "Data Changes: None" still holds.

## Business Objective

Let the homeowner give a payment authorization for the technician-confirmed scope through the provider's own payment entry, and see the authorization, capture and refund status the server confirms, so no card data touches a Fixora page and no payment is inferred from the browser.

## User / Actor

The homeowner entitled to pay (OD-W6-18).

## Preconditions

- Every dependency is DONE; the provider's payment entry is available through FIX-COM-006, in test mode.

## Primary Flow

1. From the service page, open `/service/:id/payment`: show what is being authorized (the approved scope, with an amount only once OD-W6-04 shows prices; OD-W6-19).
2. Hand the card entry to the provider's page or fields; require recent sign-in where ADR-0014 and the server demand it.
3. Show the server-confirmed result; on a provider failure show a plain recovery path and a person to contact, never an endless retry (Homeowner App Specification section 14).
4. Show later status changes (adjusted, captured, refunded) from the server, by polling or SSE (FIX-API-006), refetching on reconnect.

## Business Rules / Invariants

- Payment state is never inferred from browser success (Constitution section 15 rule 3); a redirect back from the provider is a prompt to refetch, not a result.
- No card number or security code is read, held or logged by Fixora code (Homeowner App Specification section 17; Commerce section 18).
- Payment is never treated as committed offline (Homeowner App Specification section 11); payment pages are never cached by the service worker.
- The provider origin is added to the content security policy only as the provider ADR states (FIX-SEC-002).
- Wording is server data marked not for release until counsel approves (OD-W6-12).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`GET /api/v1/payments/{id}`, `POST /api/v1/payments/{id}/authorize` and the status reads of FIX-COM-002; the provider entry from FIX-COM-006.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local state follows the Client Experience Standard and is non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour, accessibility, analytics (`payment_ui_opened`, never a payment outcome), feature flags and ops fallback are set by the plan against the Client Experience Standard. Every authorize call carries an idempotency key, so a double tap or retry authorizes once.

## Acceptance Criteria

- [ ] An authorization round-trips in provider test mode and shows the server-confirmed state.
- [x] A double submission authorizes once.
- [x] A provider decline and a provider timeout each show the right recovery path; a timeout never shows success.
- [x] A non-payer is refused with the non-participant answer; a stale sign-in is asked to re-authenticate.
- [ ] No card data appears in Fixora requests, logs or storage (a test inspects the traffic of the test run).

## Hand-off from FIX-SVC-006 (2026-11-25)

Acceptance items added by the FIX-SVC-006 review (`docs/implementation/FIX-SVC-006-plan.md`, section 6). They add to the criteria above; nothing above is changed.

- [x] The amount the homeowner authorizes is the `price.total` of the current approved scope version (Commerce reads it through `GetApprovedScopeVersion`); the screen shows `price`, `base_price`, `proposed_price` and `price_change` formatted by the client (ADR-0018 M-16) and never computes an amount itself.
- [ ] Payment and price wording is marked not for release until counsel answers (OD-W6-12).

What proves each ticked box, and what the open ones wait for: `docs/implementation/FIX-HO-013-plan.md`, "The acceptance boxes on 2026-12-31".

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Receipts and payment notifications (Wave 7; OD-W6-19).
- Stored payment methods (OD-W6-18 option C).
- Sign-off (FIX-HO-014, Wave 7).

## Open Decisions

OD-W6-03, OD-W6-04, OD-W6-12, OD-W6-18, OD-W6-19.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation) unless the plan raises it for the payment entry. DONE only by the reconciliation after merge.
