# FIX-CON-013 - Contractor: start and follow the company's payment setup

**Status:** IN PROGRESS
**Wave:** 6 - Commerce
**Sequence:** 17 of 17 (row added 2026-12-30 for the owner's decision of 2026-12-24; see `docs/execution/wave-6/execution-sequence.md`)
**Priority:** P1
**Owner:** platform (client)
**Participating domains:** Commerce, Customer & Identity (one permission; who administers a company), Engagement (the notice)
**Client applications:** Contractor
**Dependencies:** FIX-CON-001, FIX-CON-011, FIX-COM-002, FIX-COM-006, FIX-OPSW-008; OD-W6-21 option B
**Required reading:** `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`; Contractor App Specification; Client Experience Standard; Commerce domain specification (sections 7, 8 and 15 and the amendments about a company's account); ADR-0014, ADR-0019, ADR-0021

> The owner decided on 2026-12-24 (statement 1) that contractors start their bank sign-up from the Contractor app, before any real payout. The row, its wave and its three parts are the recommended option taken under the part-owner's standing instruction. The plan is `docs/implementation/FIX-CON-013-plan.md`. No founder, legal or commercial value is invented here.

## Business Objective

A company can be paid only when its account at the payment provider is ready. Its administrator sees how far that is, and starts it without waiting for a person at Fixora.

## User / Actor

The company's administrator (`contractor_admin`). No technician, no other company, no staff member on these routes: staff have their own page (FIX-OPSW-008).

## Preconditions

- The company exists, and the caller is its administrator.

## Primary Flow

1. The administrator opens the payouts page and reads how far the payment setup is.
2. They start it, or go on with it, and enter the company's details on the payment provider's own page.
3. Back in the app they see the provider's last answer and when it was given.
4. Every administrator of the company finds a notice of such a request in the app, under Notifications, and gets from there to the payouts page (Part 3).

## Business Rules / Invariants

- Fixora never asks for, sees or stores the bank details.
- One company has one account. The company's start and the staff's start use the same recorded request.
- The page only repeats what the provider said and when. It promises no payment.
- The setup address is never stored, logged, audited or sent by email.
- Whoever sets a company up never releases its payouts (OD-COM-002-06).

## Policy Decisions

None new. An environment in which the setup of companies is withheld says so.

## Authorization

Server-side, for the company named in the path. The status: `contractor.payout-report.read`. The start and a new address: a permission of its own, held by the administrator only, and a sign-in of the last 15 minutes.

## API Contracts

One read (Part 1) and two commands (Part 2), set by the plan.

## Events Published

None in Parts 1 and 2. Part 3: `PAYEE_SETUP_REQUESTED` version 1 (Commerce), the company and the instant. Engagement takes it and tells every administrator of the company in the app.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Part 1: none. Part 2: one permission (`payee.onboard-own`) in one identity migration.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As the staff commands of FIX-COM-002 (Part 11) and G-COM-002-11. Staff can still start the setup for a company, and settle an account whose answer is unclear.

## Acceptance Criteria

- [x] A company administrator sees how far the company's setup is, with the time of the provider's last answer, and never an account number.
- [x] The administrator starts the setup, or gets a new address, with a sign-in of the last 15 minutes. The address opens the provider's own page and is not stored, logged or audited.
- [x] Repeated, simultaneous, lost and unclear requests never make a second account, also together with a start by staff.
- [x] A technician of the company, an administrator of another company, a homeowner and staff are refused on these routes.
- [x] Where the setup is withheld or an item about the account is open, the page says so and offers no button.
- [x] Browser specs prove it, mocked against the contract and unmocked.
- [ ] One company finishes the setup in the provider's test mode on Staging.

What proves each ticked box: the plan, section "The acceptance boxes on 2026-12-31".

## Tests

As the plan: integration tests of each state and refusal, the authorization matrix, unit tests of the views, and browser specs. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The provider's status in place of Supply's manual payment confirmation (OD-W6-21 option C, open).
- The account settings that decide who bears fees and losses, and any environment's setting.
- Changing the bank details of a finished setup: the company does that at the provider.
- Any payout action.

## Open Decisions

Before live keys, not decided here: sign-in strength (G-CON-013-1); the notice to every administrator (Part 3, G-CON-013-2): when, that it cannot be switched off (OD-W7-12), only in the app; a staff screen for notices that could not be made (G-CON-013-4); the final wording.

## Definition of Done

As the Wave 6 client requirement files, with independent review at tier HIGH. DONE in the pull request that completes it (owner decision 2026-11-29); the last criterion waits for the Staging settings.
