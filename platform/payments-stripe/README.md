# @fixora/platform-payments-stripe

The Stripe Connect adapter of the payments ports (FIX-COM-006 Part 2; ADR-0021). Server-only. The
only module of the repository that imports the Stripe server SDK (`src/transport.ts`,
`ARCH_VENDOR_SDK_SINGLE_MODULE`). Logs nothing.

| Export                                                                   | What it is                                                                                                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `createStripePaymentProviders`                                           | `PaymentGateway` and `MarketplacePayoutProvider` over direct charges with an application fee (SC-2 option A)             |
| `composeStripePaymentPorts`                                              | what a deployable composes in its environment; Production composes nothing                                               |
| `PAYMENT_ENVIRONMENTS`                                                   | the one table of what each environment may do: provider, kind of key, onboarding, payouts, raises                        |
| `createStripeWebhookVerifier`                                            | the `Stripe-Signature` verifier in Fixora code (`hmacSha256`, `signaturesEqual`, 300 s) and the SC-6 event mapping       |
| `paymentsSection`, `paymentApiSettingsFrom`, `paymentWorkerSettingsFrom` | the `payments` configuration section; live keys refused everywhere until OD-W6-09 is lifted, and in Production every key |

## What it does and never does

- Every object of a payment is created on the payee's connected account; references are composites
  `acct_…/<id>`.
- Every mutating call sends `Idempotency-Key: fixora.v1.<operation>.<operationId>` and
  `metadata.fixora_operation_id`. The SDK never retries (`maxNetworkRetries: 0`); a request times out
  after 30 s, and a test holds two requests plus a 30 s margin below the 120 s provider-call lease.
- Amounts are minor units on both sides (USD only); nothing is scaled or rounded.
- It never computes a fee: the platform fee comes from Commerce's active `commerce.platform-fee`
  version; refunds always set `refund_application_fee` so Stripe returns the fee in proportion.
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
- `onboardPayee` until the connected-account configuration is decided (P2-O4). It creates the account
  through Accounts v2 (`POST /v2/core/accounts`), the one request sent with a newer API version; no
  name and no email is sent (ADR-0021, amendment of 2026-12-29).
- No hosted page is given to a company before Stripe has confirmed the manual payout schedule of its
  account; Stripe's default pays out daily (ADR-0021, amendment "Stripe never pays a company out by
  itself").
- `createPayout` and `getPayoutStatus` until G-COM-002-8.

## One table for each environment

`PAYMENT_ENVIRONMENTS` (`src/environments.ts`) is code, never configuration.

| Environment          | May select a provider                                 | Key it takes | Onboarding, payouts, raises |
| -------------------- | ----------------------------------------------------- | ------------ | --------------------------- |
| Development, Staging | yes                                                   | test only    | withheld                    |
| Production           | no, until a reviewed change names the decision record | none today   | withheld                    |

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
