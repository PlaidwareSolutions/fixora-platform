# FIX-COM-006 - Payments: provider port, scripted fake and webhook ingress

**Status:** DONE
**Progress:** Part 1 merged on 2026-11-26 (#424), built to ADR-0019 (accepted by the owner on 2026-11-25 with PC-5a option B, a person confirms). Part 2 (the Stripe Connect adapter; OD-W6-17 decided by the owner on 2026-12-01) is on `main`: the adapter, verifier, `payments` section with the live-key refusal, and the composition behind `PAYMENT_PROVIDER=stripe`, which every manifest keeps `unselected`. The Commerce hand-offs are done (the boxes below). The adapter ran the port suite in the provider's test mode on 2026-12-29 (plan P2-10). For test money only: the owner steps (the webhook secret, the fee version, the vendor confirmations) and every gap that blocks live keys stay open under their own numbers. Its ADR, ADR-0021, was Accepted by the owner on 2026-12-01 (direct charges with an application fee). Still open before live money: the vendor confirmations and the merchant-of-record and negative-balance questions with Stripe and counsel. Plan `docs/implementation/FIX-COM-006-plan.md` (Part 1, and the Part 2 section).
**Wave:** 6 - Commerce
**Sequence:** 03 of 17 (approved 2026-11-23; see `docs/execution/wave-6/execution-sequence.md`). Added by correction W6-C3 (founder round 18). Two parts: Part 1 (port, fake, webhook route) before FIX-COM-002 is planned for build; Part 2 (the chosen provider's adapter) after OD-W6-17 and before FIX-VS-007 Part 2. May run beside FIX-COM-003; the early-start approval does not cover it.
**Priority:** P0
**Owner:** platform
**Participating domains:** - (platform capability used by Commerce)
**Client applications:** - (the provider's payment entry is consumed by FIX-HO-013)
**Dependencies:** FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007; OD-W6-17 (Part 2 only), OD-W6-24
**Required reading:** Initial Deployment Specification sections 4, 29, 32 and 41; Architecture Constitution sections 14, 15 and 23; Commerce Domain Specification sections 6, 13, 17 and 18; API and Contract Specification section 22; `platform/adapters/README.md`; `platform/webhooks/README.md`; `platform/idempotency/README.md`; `platform/retention/src/registry.ts` (`webhook-receipt-marker`); FIX-PLAT-008 and FIX-API-005 records; `docs/execution/wave-6/outline.md` (G-2, G-3, G-13); `docs/execution/wave-6/founder-decisions-needed.md`

> **Boxes compared with the code on 2026-12-28:** every box but one was ticked, with its evidence below. The last one, the run of the adapter in the provider's test mode, was ticked on 2026-12-29 with the owner decision that amends its wording.

> Draft added by correction W6-C3 (`docs/execution/wave-6/outline.md` section 8). **READY for planning: the owner approved the sequence, OD-W6-01 and this row in founder round 18 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-18.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal, commercial or vendor value is invented here: every unknown is an `OD-W6-nn` stub in `docs/execution/wave-6/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give Commerce a provider-independent payments capability: the `PaymentGateway` and `MarketplacePayoutProvider` ports, a scripted fake every Commerce test runs against, and the `/webhooks/payments/<provider>` ingress, so Commerce never imports a vendor SDK and the provider can be replaced by composing a different adapter.

## User / Actor

Engineers and the Commerce domain; the provider calling Fixora back.

## Preconditions

- Every dependency is DONE; the provider-call ADR (OD-W6-24) is Accepted before Part 1 is planned for build.
- Part 2: a provider is chosen from the evidence table (OD-W6-17), its ADR is Accepted, and a test-mode account exists at the owner's cue.

## Primary Flow

1. Part 1: write the plan; create `platform/payments` (deployment specification section 4) declaring the two ports with capability-named methods (section 41: create a customer reference, authorize, adjust an authorization, capture, refund, read payment status; onboard a payee, read payee status, create a payout, read payout status), Fixora-shaped inputs and outputs in the money representation of OD-W6-23, and `ProviderCallContext`.
2. Part 1: a scripted fake on a test-only entry, following `@fixora/platform-adapters/testing`; the four provider failure codes for every method; a client-supplied operation id on every mutating call (the ADR).
3. Part 1: compose the webhook route `/webhooks/payments/<provider>` with a test verifier only; the receipt goes through `receiveOnce`; the business record is Commerce's (FIX-COM-004).
4. Part 1: the provider's payment entry contract for the homeowner app (a provider-hosted page or provider-hosted fields, per the provider ADR), so no Fixora page reads card data.
5. Part 2: the chosen provider's adapter and verifier, its configuration section with `.secret()` fields (`PAYMENT_PROVIDER_SECRET`, `PAYMENT_WEBHOOK_SECRET`, deployment specification section 29), test-mode credentials per environment (section 32), and the activation of the `webhook-receipt-marker` retention class with the provider's stated redelivery horizon.

## Business Rules / Invariants

- Only the adapter imports the vendor SDK (Constitution section 14); no business domain, route or client does.
- An adapter that cannot prove the provider did not act returns an `unknown` outcome; nothing reports it as success (`platform/adapters`).
- A webhook is verified with `signaturesEqual`, deduplicated by the provider's event id and normalised before it reaches Commerce (Constitution section 14 rule 5, section 15 rule 4).
- No card number, security code, bank account number, tax identifier or secret appears in a port type, a log, an error or an event.
- Live-mode configuration refuses to load in Development and Staging (OD-W6-09).

## Policy Decisions

None.

## Authorization

The webhook route is authenticated by its verifier only.

## API Contracts

The webhook route; no client route. `contracts/api/openapi.yaml` records the webhook path if the plan finds the contract carries webhook routes.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None (Commerce's jobs use the port).

## Data Changes

None in Part 1. Part 2: the retention registry entry `webhook-receipt-marker` moves from deferred to active with its window, through a reviewed registry change.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the provider-call ADR and the FIX-PLAT-008 and FIX-API-005 records.

## Acceptance Criteria

- [x] Part 1: the ports compile with no vendor import; the architecture suite refuses a vendor SDK import outside the adapter.
  - Evidence (2026-12-28): `tests/architecture/src/lib/rules/payments-vendor.test.ts` and `vendor-sdk.test.ts` (an import of the vendor SDK is refused everywhere but in the one client module of the adapter); the type check of `platform/payments`.
- [x] Part 1: the fake scripts every outcome, including `PROVIDER_OUTCOME_UNKNOWN`, for every method.
  - Evidence (2026-12-28): `platform/payments/src/testing.test.ts` (every method: a success and each of the four provider failures).
- [x] Part 1: a test webhook is verified once, a duplicate is answered as duplicate, a bad signature is refused with `WEBHOOK_SIGNATURE_INVALID`.
  - Evidence (2026-12-28): `apps/api/src/payments-webhook.integration.test.ts` (real pipeline and database).
- [x] Part 2: the adapter passes every case of the port suite that Stripe's test mode can give on this account, with 0 failed; live-mode keys are refused in Development and Staging. Exceptions: the five outcomes of `adjustAuthorization` (raises are withheld in every environment, G-HO-013-H5-2) and `capture: DECLINED` (G-COM-005-11). Both stay open and block live keys. Cases staged by us are counted apart.
  - Amended by `docs/01-business/founder-decisions/owner-decision-2026-12-29-port-suite-in-test-mode.md`. It read: "the adapter passes the same port suite as the fake in test mode; live-mode keys are refused in Development and Staging."
  - Evidence (third run of 2026-12-29 on commit `cb6cd777f`, plan P2-10): 125 of 131 cases passed, 0 failed, 6 not reached (the exceptions above; the same six as in the second run, on `f3d5a998e`). By who made the outcome: 56 Stripe's own answer, 10 Stripe's refusal of a request with an unknown field added, 27 a connection broken on our side, 31 a real answer changed on our side, 1 the suite's own table. The adapter changed once after that run (#1193, `transport.ts`): an answer that is no Stripe object, or an error status without an error, now counts as unclear; a genuine answer of Stripe is read as before, so the run was not repeated. Live keys: `platform/payments-stripe/src/config.test.ts`.
- [x] Part 2: the `webhook-receipt-marker` class carries the provider's stated horizon with its source.
  - Evidence (2026-12-28): `platform/retention/src/registry.ts`: active, 30 days, with the horizons the provider states and where they are recorded (G-COM-006-2); held by `registry.contract.test.ts`.

## Hand-off from FIX-COM-003 (2026-11-25)

Acceptance items added by the FIX-COM-003 review (`docs/implementation/FIX-COM-003-plan.md`, D-5, D-23 and section 8). They add to the criteria above.

- [x] Provider facts reach the Commerce rules only from the port (verified webhooks, the port's answers, reconciliation reads), as a branded fact type the rules accept, with a test-only builder for the rule tests; FIX-COM-003 did not brand the type because no production minting path exists yet.
  - Evidence (2026-12-28): `platform/payments/src/facts.test.ts` and `sources.test.ts`; in Commerce `provider-path.test.ts` and `invariants.test.ts` (a fact built by hand is refused).
- [x] Every confirmation that writes or settles a money row (hold, raised hold, capture, refund, dispute, payout release and payment) carries the provider's amount; an ambiguous answer is `UNKNOWN`.
  - Evidence (2026-12-28): Commerce `provider-path.test.ts` (every money confirmation without its amount is refused); `platform/payments/src/answers.test.ts` and `webhook-facts.test.ts` (without the amount it is unusable or `UNKNOWN`).
- [x] The provider's own time of each fact is stored durably in its event record (for a webhook `provider_events.occurred_at`; for a synchronous answer the provider-call record): the Commerce rows hold Fixora's applied time and never order by the provider's (FIX-COM-003 D-26).
  - Evidence (2026-12-28): `platform/payments/src/calls.integration.test.ts` (`provider_occurred_at`) for an answer; Commerce `provider-webhook.integration.test.ts` for a report. The capture row holds Fixora's time: `state-machines/invariants.test.ts` and `repositories/provider-facts.integration.test.ts` (both marked D-26). **By reading only:** no test holds that money rows are never ordered by the provider's time; on 2026-12-28 no query of those rows does.
- [x] A fact delivered twice (the synchronous answer, then the webhook) reaches the rules as the same reference and amount, which they answer `ALREADY_APPLIED` (FIX-COM-003 D-27).
  - Evidence (2026-12-28): Commerce `provider-facts.integration.test.ts` (the answer, then the webhook: applied, then `ALREADY_APPLIED`).
- [x] The provider-call record of OD-W6-24 persists the amount asked for each hold, raise, capture and refund, so a confirmation is checked against the recorded ask.
  - Evidence (2026-12-29): the table `platform.payment_provider_call_amounts` (migration 0067) and `platform/payments/src/calls.integration.test.ts`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commerce commands, events and jobs (FIX-COM-002, FIX-COM-004).
- The homeowner payment screen (FIX-HO-013).
- Choosing the provider (OD-W6-17) and any live key (Wave 11).

## Open Decisions

OD-W6-17, OD-W6-23, OD-W6-24.

Register: `docs/execution/wave-6/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 0 platform requirement files and the Wave 3 to Wave 5 domain files: plan approved, independent review at the tier the plan assigns (security-relevant), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Note 2026-11-25 (FIX-COM-006 Part 1, deviation recorded)

- **Data Changes.** This file says "None in Part 1". Part 1 adds one migration, `0067_payment-provider-calls.sql` (the provider-call record of ADR-0019, accepted by the owner on 2026-11-25: `platform.payment_provider_calls` and `platform.payment_provider_call_amounts`), and two deferred retention classes. The record is the content of the OD-W6-24 ADR this file names as Part 1's precondition and of the FIX-COM-003 hand-off items above, so it could not wait for Part 2. Expand only; nothing deleted. Recorded in `docs/implementation/FIX-COM-006-plan.md` (D-5, section 11).
- **Order.** Part 1 was built to ADR-0019 while it was Proposed. The owner accepted the record on 2026-11-25, with that order of work and PC-5a option B (a person confirms), which is what Part 1 built; Part 1 may merge.

## Note 2026-11-25 (FIX-COM-006 Part 1, final check)

- [x] **The reconciliation sweep before the webhook address (FIX-COM-006 final check m5).** The `ReconcilePayments` sweep (re-settling from recorded provider events, re-joining held facts, resolving unknown calls) is a hard dependency: Part 2 does not switch on `/webhooks/payments/<provider>` until it is DONE, because an after-commit settlement cut off by a crash or a shutdown is redone only by it.
  - Evidence (2026-12-28): FIX-COM-004 is DONE and holds the sweep (`sweep.integration.test.ts`, `provider-sweep.integration.test.ts`). Every environment file on `main` keeps the provider unselected.
