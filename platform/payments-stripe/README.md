# @fixora/platform-payments-stripe

The Stripe Connect adapter of the payments ports (FIX-COM-006 Part 2; ADR-0021). Server-only. The
only module of the repository that imports the Stripe server SDK (`src/transport.ts`,
`ARCH_VENDOR_SDK_SINGLE_MODULE`). Logs nothing.

| Export                                                                   | What it is                                                                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `createStripePaymentProviders`                                           | `PaymentGateway` and `MarketplacePayoutProvider` over direct charges with an application fee (SC-2 option A)                     |
| `composeStripePaymentPorts`                                              | what a deployable composes in its environment; Production composes nothing                                                       |
| `PAYMENT_ENVIRONMENTS`                                                   | the one table of what each environment may do: provider, kind of key, onboarding, payouts, raises                                |
| `UNPROVEN_PAYMENT_CASES`                                                 | the cases never reached in test mode (`src/unproven-cases.json`); while one is listed, no live key and no provider in Production |
| `createStripeWebhookVerifier`                                            | the `Stripe-Signature` verifier in Fixora code (`hmacSha256`, `signaturesEqual`, 300 s) and the SC-6 event mapping               |
| `paymentsSection`, `paymentApiSettingsFrom`, `paymentWorkerSettingsFrom` | the `payments` configuration section; live keys refused everywhere until OD-W6-09 is lifted, and in Production every key         |

## What it does and never does

- Every object of a payment is created on the payee's connected account; references are composites
  `acct_…/<id>`.
- Every mutating call sends `Idempotency-Key: fixora.v1.<operation>.<operationId>` and
  `metadata.fixora_operation_id`. The SDK never retries (`maxNetworkRetries: 0`); a request times out
  after 30 s, and a test holds two requests plus a 30 s margin below the 120 s provider-call lease.
- Amounts are minor units on both sides (USD only); nothing is scaled or rounded.
- It never computes a fee: the platform fee comes from Commerce's active `commerce.platform-fee`
  version. A refund first reads the charge, and sets `refund_application_fee` when the charge has a fee, so
  Stripe returns it in proportion. Stripe refuses that option for a charge without one, so a fee of zero is
  never sent (ADR-0021, amendment 2026-12-29).
- It has no call that writes a dispute (SC-11).
- A payout or a refund looked up by operation id is searched on every page of its list since the call was
  claimed, up to 50 pages of 100. Past that the lookup fails as unknown; it never says "not found".
  There is no limit on the total time yet: 50 pages of at most 30 seconds each.
- `findCustomerReferences` and `findPayees` read every page of Stripe's list since the claim and compare
  `metadata.fixora_operation_id`. A list that fails, or does not end within 50 pages, is a failure, never
  "none" (SC-7, amendment 2026-12-24).
- No Stripe message, request id or key is put in a failure; only the static labels.

## Withheld until decided (fail closed, nothing sent)

- `capture` without `platformFee`, `createCustomerReference` without `payeeReference`, and a status
  read by operation id without `accountReference` (the port on `main` lacks them; see the plan).
- `onboardPayee` and `createOnboardingAddress` where the environment has no connected-account
  configuration: everywhere but Staging, which has one for test money only since 2026-12-31. For real
  money it is not decided (P2-O4). `onboardPayee` creates the account
  through Accounts v2 (`POST /v2/core/accounts`), the one request sent with a newer API version; no
  name and no email is sent (ADR-0021, amendment of 2026-12-29).
- No hosted page is given to a company before Stripe has confirmed the manual payout schedule of its
  account; Stripe's default pays out daily (ADR-0021, amendment "Stripe never pays a company out by
  itself").
- `createPayout` and `getPayoutStatus` until G-COM-002-8.

## One table for each environment

`PAYMENT_ENVIRONMENTS` (`src/environments.ts`) is code, never configuration.

| Environment | May select a provider                                 | Key it takes | Onboarding          | Payouts, raises |
| ----------- | ----------------------------------------------------- | ------------ | ------------------- | --------------- |
| Development | yes                                                   | test only    | withheld            | withheld        |
| Staging     | yes                                                   | test only    | on, test money only | withheld        |
| Production  | no, until a reviewed change names the decision record | none today   | withheld            | withheld        |

A service that is set otherwise refuses to start. It names the setting, never its value.

## Configuration (`payments`)

| Key                       | Service                       | Kind                                               |
| ------------------------- | ----------------------------- | -------------------------------------------------- |
| `PAYMENT_PROVIDER`        | `fixora-api`, `fixora-worker` | manifest value, `unselected` (default) or `stripe` |
| `PAYMENT_PROVIDER_SECRET` | `fixora-api`, `fixora-worker` | sealed; a test restricted key `rk_test_…`          |
| `PAYMENT_WEBHOOK_SECRET`  | `fixora-api`                  | sealed; the endpoint's `whsec_…`                   |
| `PAYMENT_PUBLISHABLE_KEY` | `fixora-api`                  | sealed name, not a secret; `pk_test_…`             |

## Sandbox smoke run (manual, never in CI)

```sh
pnpm --filter @fixora/platform-payments-stripe build
STRIPE_SMOKE_SECRET_KEY=… STRIPE_SMOKE_WEBHOOK_SECRET=… \
  pnpm --filter @fixora/platform-payments-stripe smoke --require-credentials
```

Without both variables it prints `SKIPPED` (and fails with `--require-credentials`). Optional:
`STRIPE_SMOKE_CONNECTED_ACCOUNT`, an onboarded test connected account, without which the payment
steps are recorded as skipped. The events step gives each listed event the version of the endpoint
(`STRIPE_WEBHOOK_API_VERSION`) and fails the run when the verifier refuses a type the endpoint
subscribes to. The endpoint itself is created with exactly that version
(`docs/runbooks/payment-webhook-resend.md`). The printed record has step names, outcomes and timings only.

## The port suite in Stripe's test mode (manual, never in CI)

The same suite the fake passes, with this adapter and Stripe's test mode (plan P2-10). It needs a test key
and a test connected account in the US that finished its sign-up and has a bank account.

```sh
pnpm --filter '@fixora/platform-payments-stripe...' build
STRIPE_SMOKE_SECRET_KEY=… STRIPE_SMOKE_CONNECTED_ACCOUNT=… \
  pnpm --filter @fixora/platform-payments-stripe port-suite:test-mode > port-suite-record.txt
```

A pull request that adds cases to the suite needs a new recorded run in Stripe's test mode, or an entry in
`src/unproven-cases.json` for each new case that no recorded run has reached. The test of that list compares it
with a stand-in and cannot see whether a real run took place, so the reviewer asks for the record.

- `--only=createPayout,getPayoutStatus` runs some methods only, for example when Stripe has marked an
  earlier payout paid.
- Exit code 1: a case failed, or nothing was run. `INCOMPLETE`: no case failed and some were not reached.
- `madeBy` says who made an outcome:
  - `STRIPE`: Stripe's own answer.
  - `LINE`: the connection failed on our side, on purpose.
  - `ALTERED`: a real Stripe answer changed in one field on our side. Stripe did not send that outcome.
  - `SPOILED`: Stripe's own refusal of the adapter's request, to which the run added a field Stripe does not
    know. It shows how a refusal is told, not that Stripe finds a fault in the adapter's own request.
- Stripe may pay a test payout before it can be read or cancelled. The two cases that need one still on its way
  are then `ALTERED`.
- `beyond` lists checks that are not cases of the suite and are never counted as such: a wrong key, an unknown
  company, refunds of charges without a fee, Fixora's fee beside the refunds, a cancelled payout in the list of
  payouts, until when Stripe keeps a hold, and a hold looked for by the number of its request. One that goes another way fails the run;
  `not reached` does not, with its `reason`: only the cancelled payout may say it, and only when Stripe showed
  each payout as paid after it refused the cancellation. **The cancelled payout was never seen at Stripe**
  (2026-12-30: Stripe had paid every test payout before it could be cancelled), and running it again will
  probably not change that. Only the adapter's test with prepared answers holds how it is read (G-COM-005-54,
  before live keys).
- The record holds no id, key, message or address. `fixtures` compares Stripe's answers with
  `src/fixtures/*.json` by field and kind.
- **It leaves test objects behind:** about seven new test companies, some customers, charges, holds, refunds and
  disputes. It may pay out the account's whole available test balance. For one case it sets the account's
  payout schedule to daily, then back to manual. If the run is stopped in between, run it again with
  `--only=getPayeeStatus`.
