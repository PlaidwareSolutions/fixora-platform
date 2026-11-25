# @fixora/platform-payments

The payments capability of the Fixora platform, created by **FIX-COM-006 Part 1** (plan
`docs/implementation/FIX-COM-006-plan.md`). Server-only and vendor-neutral: no payment provider is
chosen (OD-W6-17), so this package imports no SDK, reads no configuration, holds no key and makes no
network call. It is built to **ADR-0019 (Proposed)**, the provider-call protocol of OD-W6-24.

| Item         | Value                                                                                                                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/payments` (Initial Deployment Specification section 4)                                                                                                                                                                                |
| Entry points | `@fixora/platform-payments` and `@fixora/platform-payments/testing` (the scripted fake and the test fact builder, test-only)                                                                                                                    |
| Preset       | `@fixora/tsconfig/node.json`: it holds SQL statements run in the caller's transaction                                                                                                                                                           |
| Tables       | `platform.payment_provider_calls`, `platform.payment_provider_call_amounts` (migration `*_payment-provider-calls.sql` of `@fixora/platform-database`); retention deferred to OD-W6-14                                                           |
| Dependencies | `@fixora/money`, `@fixora/platform-adapters`, `@fixora/platform-database` (the `Transaction` type), `@fixora/platform-errors`, `@fixora/platform-webhooks`, `@fixora/shared-types`; no third-party module (`ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`) |

## The ports

`PaymentGateway` (`createCustomerReference`, `createPaymentEntry`, `authorize`, `adjustAuthorization`,
`capture`, `refund`, `getPaymentStatus`) and `MarketplacePayoutProvider` (`onboardPayee`,
`getPayeeStatus`, `createPayout`, `getPayoutStatus`): the section 41 names plus `createPaymentEntry`,
the provider's own card entry (a provider-hosted page or provider-hosted fields; no Fixora page reads
card data). Each method takes a Fixora-shaped input and a `ProviderCallContext`; amounts are `Money`
(ADR-0018); every mutating input carries the Fixora `operationId`, which an adapter sends as the
provider's idempotency key (ADR-0019 PC-1). No port type names a card number, security code, bank
account, tax identifier or secret (a scan holds it). A concrete adapter arrives with Part 2.

## The provider-call record (ADR-0019)

```ts
// 1. claim, in a transaction that commits before the call
const claimed = await db.transaction((tx) => claimPaymentCall(tx, { provider, call }));
if (claimed.kind !== 'DISPATCH') return claimed; // RECORDED, MISMATCH, IN_PROGRESS or RECONCILE
// 2. dispatch, with no transaction open
const dispatched = await dispatchPaymentCall(providers, claimed.claim, context);
// 3. complete, in the transaction that applies the owning domain's effect
await db.transaction(async (tx) => {
  const result = await completePaymentCall(tx, dispatched);
  // result.fact: the provider fact the domain's rules accept
});
```

- Every answer is validated against the port contract; a success without the provider's reference
  or amount is `PROVIDER_INVALID_RESPONSE`, so **an ambiguous answer is unknown**. A thrown value that
  is not one of the four provider failures is `PROVIDER_OUTCOME_UNKNOWN`.
- The record stores the amount asked, the amount answered and **the provider's own time** of the
  answer beside Fixora's time; the two are never compared.
- A replay of the same request answers from the record without calling (PC-8); a retry is allowed
  only after `PROVIDER_UNAVAILABLE`; an unknown call, or one in flight past its 120-second lease, is
  resolved only by `resolvePaymentCall` from a status read (`readPaymentStatus`, `readPayoutStatus`),
  never re-dispatched (PC-5).

## Provider facts

`PaymentProviderFact` is created only by this package (from a completed or resolved record, a
verified webhook through `readPaymentWebhook`, or a status read through `paymentFactFromRead`) and
recognised by `isPaymentProviderFact`. A confirmed fact always carries the provider's amount and time.
Commerce's rules accept nothing else. `src/sources.test.ts` holds that no production source outside
this package mints a fact, that no production source names the testing entry, and that the API's
payments webhook route is the one production caller of `readPaymentWebhook`.

## Webhooks

A payment adapter's `WebhookVerifier` normalises its payload into
`{ subject, outcome, provider_reference, amount, occurred_at }`; the API's
`/webhooks/payments/<provider>` route (composed only when a provider and the owning domain's recorder
exist; none in Part 1) turns it into a fact in the receipt's transaction. A malformed payload is
`WEBHOOK_PAYLOAD_INVALID`; a confirmed payload without an amount becomes an `UNKNOWN` fact.

## Commands

```text
pnpm --filter @fixora/platform-payments test
pnpm --filter @fixora/platform-payments test:integration   # DATABASE_URL of the dedicated test database
pnpm --filter @fixora/platform-payments typecheck
pnpm --filter @fixora/platform-payments lint
```
