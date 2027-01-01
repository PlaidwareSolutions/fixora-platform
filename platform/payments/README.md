# @fixora/platform-payments

The payments capability of the Fixora platform, created by **FIX-COM-006 Part 1** (plan
`docs/implementation/FIX-COM-006-plan.md`). Server-only and vendor-neutral: no payment provider is
chosen (OD-W6-17), so this package imports no SDK, reads no configuration, holds no key and makes no
network call. It is built to **ADR-0019 (Accepted by the owner on 2026-11-25, with PC-5a option B: a person confirms)**, the provider-call protocol of OD-W6-24.

| Item         | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Directory    | `platform/payments` (Initial Deployment Specification section 4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Entry points | `@fixora/platform-payments` and `@fixora/platform-payments/testing` (the scripted fake and the test fact builder, test-only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Preset       | `@fixora/tsconfig/node.json`: it holds SQL statements run in the caller's transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Tables       | `platform.payment_provider_calls`, `platform.payment_provider_call_amounts` (migration `*_payment-provider-calls.sql` of `@fixora/platform-database`), `platform.payment_payout_reads` (migration 0150, G-COM-002-10; the basis of a stuck payout's read, G-COM-005-9), `platform.payment_call_answers` (migration `*_platform-payment-call-answers.sql`, G-COM-002-13), `platform.payment_call_answer_amounts` and `platform.payment_closed_call_reads` (migration `*_platform-payment-closed-call-reads.sql`, G-COM-005-13; its column `hold_shown`, the status a pending hold was seen in, migration `*_platform-closed-call-hold-shown.sql`, G-COM-005-44), `platform.payment_closed_call_charges` (migration `*_platform-closed-call-charge-shown.sql`, FIX-COM-005 box 4), `platform.payment_closed_call_fees` (migration `*_platform-closed-call-platform-fee.sql`, G-COM-005-21); retention deferred to OD-W6-14 |
| Dependencies | `@fixora/money`, `@fixora/platform-adapters`, `@fixora/platform-database` (the `Transaction` type), `@fixora/platform-errors`, `@fixora/platform-webhooks`, `@fixora/shared-types`; no third-party module (`ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## The ports

`PaymentGateway` (`createCustomerReference`, `createPaymentEntry`, `authorize`, `adjustAuthorization`,
`releaseAuthorization`, `capture`, `refund`, `getPaymentStatus`, `listDisputes`, `listRefunds`) and `MarketplacePayoutProvider` (`onboardPayee`,
`getPayeeStatus`, `createPayout`, `getPayoutStatus`, `listPayouts`): the section 41 names plus `createPaymentEntry`,
the provider's own card entry (a provider-hosted page or provider-hosted fields; no Fixora page reads
card data). Each method takes a Fixora-shaped input and a `ProviderCallContext`; amounts are `Money`
(ADR-0018); every mutating input carries the Fixora `operationId`, which an adapter sends as the
provider's idempotency key (ADR-0019 PC-1). No port type names a card number, security code, bank
account, tax identifier or secret (a scan holds it). A concrete adapter arrives with Part 2.
Two more reads, `findCustomerReferences` and `findPayees`, list the records that carry an operation id
(G-COM-002-9, below). `createOnboardingAddress` answers another setup address for a payee's account that
exists (G-COM-002-11 a). It leaves nothing behind, so it carries no operation id and is not a recorded
call: `askOnboardingAddress` asks once each time.

Direct charges (ADR-0021 SC-2 option A; G-COM-002-1): `createCustomerReference` names the payee's
account (`payeeReference`, SC-3 item 1), on which the customer is created, and the hosted-fields
entry states the account it belongs to (`accountReference`, or `null` for the platform's own), which
the provider's browser library must be opened with. Both are references, never secrets.

`releaseAuthorization` (ADR-0023) frees a whole hold and charges nothing. Its `amount` is the recorded
hold, the ask the provider's answer is compared with; no part can be released. Only news of the
hold the release named settles it; news of another hold never does. A succeeded result says
in `holdAlreadyEnded` whether this call ended the hold (`false`), it had ended before or expired
(`true`), or the provider did not say (`null`). The call record keeps it, so a replay returns it.

## The provider-call record (ADR-0019)

```ts
// once, in a deployable's composition root (review C2)
const providers = registerPaymentProviders({ gateway, payouts });

// the one way to call the provider: claim, send, complete, each committing in a transaction of
// this package's own, in that order (PC-3, PC-4)
const outcome = await callPaymentProvider(database, providers, call, context);
// RESULT (with replayed), MISMATCH, IN_PROGRESS or RECONCILE

// the domain applies outcome.result.fact in its OWN later transaction; after a crash it reads the
// same result back (PC-8). ADR-0011 T1 is unchanged.
await database.transaction(async (tx) => readPaymentCall(tx, call.input.operationId));
```

- `callPaymentProvider(..., { beforeSend })`: `beforeSend(tx)` runs in the claim's transaction, only
  when the claim will be dispatched, and before it commits. It gets a narrowed handle (a plain
  `SELECT` only, sealed once it returns): it may read and lock the calling domain's own rows, writes
  nothing and calls no provider (ADR-0019 PC-4 amendment). It throws to withhold the send: the claim is rolled back and nothing is
  recorded or sent. The claim and that check therefore commit together. A domain that closes its ask
  under the same lock either sees the claim, or makes the check throw (FIX-COM-002 P3-7).
- Every answer is validated against the port contract; a success without the provider's reference
  or amount is `PROVIDER_INVALID_RESPONSE`, so **an ambiguous answer is unknown**. A thrown value that
  is not one of the four provider failures is `PROVIDER_OUTCOME_UNKNOWN`.
- The record stores the amount asked, the amount answered and **the provider's own time** of the
  answer beside Fixora's time; the two are never compared. The lease (120 s) is measured with
  `clock_timestamp()`; a lapsed lease never re-sends.
- A replay answers from the record without calling (PC-8); a retry is allowed only after
  `PROVIDER_UNAVAILABLE`; an unknown money call is settled only by `resolvePaymentCall`, from a read
  bound to that operation (its recorded reference, else its operation id) of its own subject and
  exactly the asked amount, or by a joined verified webhook; never re-sent (PC-5).
- **One exception: a lost customer or payee record** (G-COM-002-9; ADR-0019, amendment 2026-12-24, part
  B). These two calls move no money. When a person asks, `callPaymentProvider(..., { repeatUnclear: true })`
  sends the same request again under the same id, within 23 hours of the first claim. If that attempt is
  not taken or refused, the call stays unknown, because the earlier attempt may have made the record.
  `findCreatedRecord` looks for the record at any time and changes nothing; `confirmCreatedRecord` looks
  again and records the reference, only when it is the one record listed, the one the person was shown, and no
  other call holds its reference (`TAKEN`; one lock per reference decides between two at once). The
  outcome of a repeat says when the provider did not take it or refused it (`repeat`). Who may ask
  is the owning domain's rule; no command uses these yet.
- The provider's own answer to each attempt of a money call is also kept in
  `platform.payment_call_answers`, in the completion's transaction, even when it contradicts what had
  settled the call (PC-9, clarification 2026-12-24, G-COM-002-13). The domain calls
  `markAnswerCompared(tx, operationId, outcome)` in its own transaction, under its request's lock, when
  it deals with the answer; `listUncomparedAnswers` gives its sweep the answers without a mark, and
  `readUncomparedAnswer` tells whether one is waiting. `listOwnAnswers` gives every kept answer of a
  call with the reference, the time it was saved and, since 0159, the amount it named, compared or not (G-COM-002-19), and
  `findCallOfAnswer` the call that named a provider object (G-COM-002-20). The time it was saved also ends the wait that
  `readPaymentCallStanding` reports: from then on the call can answer nothing more.
- **A second, different customer or payee reference** is kept in the same table (G-COM-002-28,
  `src/record-answers.ts`), in the transaction that saw it: an answer the call's record does not show, or
  a record a person confirmed while the call was answered with another. An ordinary answer is not kept
  twice. `confirmCreatedRecord` reads the list again when the call was answered, and keeps what differs. `hasUncomparedRecord` tells whether one waits, `listUncomparedRecords` gives them to the domain's
  sweep, and `markRecordsCompared` is called in the transaction that tells a person. An answer that came
  while the request was on its way again counts once the call is settled with another reference.

## Provider facts

- `readPaymentWebhook` also answers `named`: the operation id a payout's own data holds, and the account
  that sent the event (ADR-0021, amendment 2026-12-25). It never joins or settles anything; when it
  disagrees with the key or the recorded call, the fact is held and `named.request` is `UNCLEAR`.

`PaymentProviderFact` is created only by this package and recognised by `isPaymentProviderFact`
(also on the pure `@fixora/platform-payments/facts` entry, which pulls in no SQL). A confirmed fact
always carries the provider's amount and time. A fact about an object Fixora asked for is joined to
its call record and carries the ask (`RECORDED`), or is `UNJOINED` and not applicable; a dispute
carries none (review A1). Facts come from the record, from `readPaymentWebhook` (an event the API
pipeline's `verifyDelivery` registered) and from `observeProviderFact` (a read through registered
ports). `src/sources.test.ts` holds the callers of each.

## Webhooks

A payment adapter's `WebhookVerifier` normalises its payload into
`{ subject, outcome, provider_reference, amount, occurred_at, operation_id }`; the API's
`/webhooks/payments/<provider>` route (composed only when a provider, the owning domain's recorder
and the database exist; none in Part 1) turns it into a fact. A malformed payload is
`WEBHOOK_PAYLOAD_INVALID`; a confirmed payload without an amount becomes an `UNKNOWN` fact.
`heldOperationIdOf(fact)` reads the operation id a held webhook fact carried (or `null`), so the
owning domain can keep it with its record of the webhook (ADR-0019 PC-7; FIX-COM-004 Part 2): a held
capture, raise or release can re-join by it only. It is a read and mints nothing.

`restoreRecordedWebhookFact(tx, record)` (FIX-COM-004 Part 3; ADR-0019 PC-7 as amended 2026-12-01)
rebuilds a fact from the owning domain's record of a verified webhook for its sweep, under four
conditions: only when the platform receipt of that event exists (`webhook:payments.<provider>`,
completed; otherwise `null`); with the match run again against the call records now and the person
flag recomputed from the row it joins, never copied; with the webhook as its origin; and from one
production caller, the Commerce provider sweep (`src/sources.test.ts`). A record no recorder could
have written is a `TypeError` before any read. `settleFromRecordedEvent` then runs the settlement
of a lost answer again from it, idempotently. Both `settleFromRecordedEvent` and `resolvePaymentCall` refuse to run inside a caller's transaction (ADR-0011 T1), as `callPaymentProvider` does. `isPaymentCallInLease(tx, operationId)` is true only
for a call recorded `IN_FLIGHT` within its lease (G-COM-004-4): the owning domain asks it before
reading an unknown record as a lost answer. `isPaymentCallInRepeatWindow(tx, operationId)` (G-COM-005-9;
ADR-0019, amendment 2026-12-24, part A) is true while the FIRST claim of an operation id is less than
23 hours old on the database clock; a later attempt does not restart it. `readPaymentCallStanding(tx, operationId)` says whether a
call answered for itself (G-COM-002-14): a webhook that beat the answer settles the record, but the
call may still answer something else, and `readPaymentCall` cannot show that. The owning domain asks it
before it sends another request of the same kind; it is one plain read, so it also runs in the claim's
`beforeSend`. `recordTestWebhookReceipt` (testing entry) writes the
receipt the API pipeline commits, for suites only.

## Commands

```text
pnpm --filter @fixora/platform-payments test
pnpm --filter @fixora/platform-payments test:integration   # DATABASE_URL of the dedicated test database
pnpm --filter @fixora/platform-payments typecheck
pnpm --filter @fixora/platform-payments lint
```
