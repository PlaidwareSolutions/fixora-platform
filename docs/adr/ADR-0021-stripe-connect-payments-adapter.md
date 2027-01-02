# ADR-0021: Payments and payouts through Stripe Connect, behind the existing payments port

**Status:** Accepted (2026-12-01, by the owner, by decision card at 20:36 UTC: direct charges with an application fee, SC-2 option A; drafted the same day by engineering for OD-W6-17 inside FIX-COM-006 Part 2)
**Date:** 2026-12-01
**Deciders:** Owner (acceptance, and the choices in the box below). Engineering drafted the options and recommends the decisions below. Drafted by FIX-COM-006 Part 2 to record the owner's choice of provider (OD-W6-17).

Rules are cited as SC-1, SC-2 and so on, so they do not collide with the rule numbers of ADR-0010, ADR-0011, ADR-0012, ADR-0018 or ADR-0019 (PC-n).

> **Decided 2026-12-01 (owner, decision card, 20:36 UTC).** This record is accepted with **SC-2 option A, direct charges with an application fee**. At 20:37 UTC the owner also decided OD-W6-06 in part: on a refund Fixora returns its 15% fee in proportion (SC-3 item 5 as amended below). The merchant-of-record and negative-balance questions, and the vendor confirmations, stay open before live money.
>
> **The question as it was put to the owner: what accepting this record accepts.**
>
> 1. **The charge model (SC-2).** Recommended: **direct charges with an application fee**. The contractor company's Stripe account is the business on the homeowner's charge. Stripe takes its card fee from that account, and Fixora's 15% is the application fee. Disputes and refunds come out of the contractor's Stripe balance first. Alternative: destination charges, where Fixora's platform account carries the charge, Stripe's fee, refunds and disputes, and recovers them from the contractor. **Whether either model makes the contractor the merchant of record is a vendor and counsel confirmation, not an engineering conclusion** (OD-W6-02, FD-11).
> 2. **Port changes (SC-3).** The Part 1 port needs six changes to express a Connect charge: the payee on the customer reference, the platform fee on the capture, the card fee in the capture's answer, the return of the platform fee on a refund, the dispute stage in the normalised webhook, and the payee's account on a status read by operation id (SC-7). These are reviewed changes to the port package. They are not new business rules.
> 3. **The receipt-marker window (SC-9).** Recommended: **30 days**, with Stripe's 30-day command-line resend not used (the Dashboard's 15-day resend is enough).
> 4. **Test mode only (SC-10).** No live key in any environment until Wave 11, the vendor confirmations and counsel.
>
> Nothing in this record moves money. Accepting it lets FIX-COM-006 Part 2 build the adapter in test mode.

## Words used in this record

- **Connected account:** the Stripe account of one contractor company (the payee, FD-11), created and onboarded through Fixora's platform account.
- **Platform account:** Fixora's own Stripe account.
- **Application fee:** the amount Stripe moves from a connected account's charge to the platform account, set by the platform on the charge.
- **PaymentIntent:** Stripe's object for one payment; with manual capture it holds the card until it is captured or cancelled.
- **Snapshot event:** a Stripe webhook event whose `data.object` carries the whole object as it stood at the event (as opposed to a "thin" event carrying only an id).
- **Idempotency key:** the `Idempotency-Key` header Stripe uses to recognise a repeated request.

## Context

- **The owner chose Stripe Connect on 2026-12-01** (OD-W6-17; `docs/01-business/founder-decisions/owner-decision-2026-12-01-payment-provider-and-platform-fee.md`). The choice was made from the evidence table `payment-provider-evidence-2026-12.md`, which records Stripe Connect as Met on 13 of the 14 criteria. Criterion 9 is "Unclear, needs vendor confirmation" (US data storage, and deletion during the term under the DPA). Under criterion 2, incremental authorization is offered "to users on IC+ pricing", so it is a vendor confirmation too.
- **The binding decisions:**
  - FD-11 / OD-W6-02 option B: the contractor company is the seller and the payee; the provider splits the payment and Fixora takes a platform fee; who carries chargeback and refund losses is not decided.
  - OD-W6-03: the card is held at on-site scope confirmation, the hold is raised on approved extra work, and a named staff member captures in the alpha.
  - OD-W6-05: 15% of the job, deducted from the contractor's share; the contractor absorbs the card fee.
  - OD-W6-07 A: a person releases each eligible payout.
  - OD-W6-09: test money only.
  - OD-W6-13 placeholder: every dispute reaches a person; no evidence leaves Fixora automatically.
  - OD-W6-18 A: the payment method is used for this job only.
  - OD-W6-21 A: a person starts the provider's hosted onboarding for each test payee.
  - OD-W6-25 A: every mismatch reaches a person.
- **The port exists.** `@fixora/platform-payments` (FIX-COM-006 Part 1) declares `PaymentGateway` and `MarketplacePayoutProvider`, the provider-call record of ADR-0019, the scripted fake, provider facts, and the route `/webhooks/payments/<provider>`. The route is not composed in any deployable.
- **Lead items this record answers or shapes:**
  - G-COM-002-6: the capture's card fee is needed to create a payout.
  - G-COM-002-7: no command records a payee's provider reference.
  - G-COM-002-8: a payout fact after release reaches a person only.
  - G-COM-004-7: a dispute webhook cannot tell an opening from a resolution.
  - G-COM-004-10: three reads, one hour apart, to be checked against the provider's rate limits.
- **Every Stripe behaviour cited below comes from the evidence table** (pages read on 2026-12-01). A behaviour marked "(verify)" is engineering's reading of the vendor documentation and is proved in the sandbox smoke run of Part 2 before anything relies on it.

## Decision drivers

1. FD-11 holds: the contractor company is the seller and the payee, and Fixora's take is a platform fee.
2. OD-W6-05 holds exactly: Fixora takes 15%, and the contractor's share bears the card fee, with no estimate of Stripe's fee anywhere in Fixora.
3. ADR-0019 holds unchanged: one operation id per intended effect, nothing re-sent blind, every fact matched to its ask, and every unclear outcome reaches a person.
4. Only the adapter package imports the Stripe SDK (Constitution section 14); no Stripe type crosses the port.
5. Test mode only, with live keys refused in Development and Staging.
6. The provider stays replaceable by composing a different adapter.

## Decision

### SC-1 One adapter package behind the existing ports

- A new package, `platform/payments-stripe` (`@fixora/platform-payments-stripe`), implements `PaymentGateway`, `MarketplacePayoutProvider` and a `WebhookVerifier`. It follows the house pattern of `platform/auth-stytch`.
- It is the only module in the repository that imports the `stripe` server SDK, at an exact pinned version. `ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL` keeps `platform/payments` free of it. The vendor-SDK rules are extended so that no other package names it.
- The SDK runs with the following settings:
  - an explicit, pinned `apiVersion`, which is also the version of the webhook endpoint;
  - **automatic network retries off** (`maxNetworkRetries: 0`), so every send is one attempt that ADR-0019 records (PC-3, PC-5);
  - a request timeout below ADR-0019's 120-second lease. The value is an engineering constant set by the plan, and a test holds it below the lease (PC-6).
- Business code never sees a Stripe type. It sees the port's Fixora-shaped inputs and answers, `Money` (ADR-0018), and opaque references.

### SC-2 The charge model: direct charges with an application fee (recommended)

| Option | What it means | For | Against |
| --- | --- | --- | --- |
| **A. Direct charges (recommended)** | The PaymentIntent is created on the contractor's connected account (the `Stripe-Account` header), with `capture_method=manual` and `application_fee_amount` set at capture to Fixora's fee | The connected account is the business of the charge, which matches FD-11. Stripe's card fee is taken from the connected account by Stripe itself, so OD-W6-05 ("the contractor absorbs the card fee") holds without Fixora estimating a fee. The application fee is exactly the policy's 15%. Every event about the charge, refund, dispute and payout arrives on one Connect webhook endpoint with one signing secret. OD-W6-18 A (the method is used for this job only) removes the usual cost of direct charges, a customer per connected account | Every call names the connected account, so the adapter must carry it: SC-3 puts it in composite references. Refunds and disputes are debited from the contractor's balance first. Where Stripe makes the platform liable for negative connected-account balances (the account configuration), Fixora carries what the contractor cannot cover. Stripe's guides lean to destination charges for platform-managed accounts |
| B. Destination charges with `on_behalf_of` | The PaymentIntent is created on the platform account with `transfer_data.destination` set to the connected account, `on_behalf_of` set to make it the business of record, and `application_fee_amount` | The evidence table quotes Stripe naming "a business services marketplace ... that matches contractors with homeowners" as a destination-charge example. All objects live on the platform account, so reads and search need no account. One customer serves every contractor | Stripe's card fee is charged to the platform. Passing it to the contractor (OD-W6-05) needs the fee before capture, which is known only after it, so Fixora would either estimate it (an invented value) or claw it back by a second transfer reversal per job. Refunds and disputes are debited from the platform first and recovered by transfer reversal (a loss-allocation choice OD-W6-02 left open). Payment and payout events arrive on two endpoints with two signing secrets |
| C. Separate charges and transfers | The platform charges the homeowner, then transfers the contractor's share at release | Funds stay with the platform until a person releases them (OD-W6-07 A) | It uses no application fee. The platform is the business of the charge unless `on_behalf_of` is set. One payout to the bank batches many transfers, so `PAYOUT_PAID` cannot join one release. It has the card-fee problem of B |

**Recommendation: A.** It is the only option where both FD-11 and OD-W6-05 hold without Fixora computing or estimating Stripe's fee. B is the fallback if Stripe or counsel says direct charges do not fit a platform-onboarded contractor account. B's adapter differs only inside the package, except that it needs a second webhook secret and an answer to the card-fee question.

**For vendor and counsel confirmation before live money (not engineering conclusions):**
- whether, under A, the contractor company is the merchant of record on the homeowner's card statement;
- who carries a negative connected-account balance under the account configuration Fixora chooses (Stripe or the platform);
- whether incremental authorization is available on the connected account's pricing (it is the merchant of the charge under A).

**Payouts under A.** Each connected account is configured with a manual payout schedule controlled by the platform (verify: the configuration Stripe allows for platform-onboarded accounts). The funds of a captured charge, less Stripe's fee and Fixora's application fee, wait in the contractor's Stripe balance. `createPayout` is a payout from that balance to the contractor's bank account, made when a person releases it (OD-W6-07 A). One payout is one release, so `PAYOUT_PAID` joins it by its reference, as ADR-0019 PC-7 allows for payouts. The payout amount is Commerce's: the payee share less the capture's card fee (G-COM-002-6), which equals what the charge left in the balance.

### SC-3 Port changes (reviewed changes to `@fixora/platform-payments`)

Every option needs the payee before the authorization, and the port of Part 1 has none. Under A the following changes are needed. Each is vendor-neutral.

1. **The payee on the customer reference.** `createCustomerReference` gains `payeeReference`: the customer is created on that connected account.
2. **Composite references.** The adapter returns references that name the account, for example `acct_…/pi_…`. They are opaque to Fixora (`ProviderReference`, 1 to 255 visible ASCII characters), so `authorize`, `capture`, `refund` and the status reads need no new field. A webhook names the same composite (`event.account` plus the object id), so criterion 12 and PC-9 hold.
3. **The platform fee on the capture.** `CaptureInput` gains `platformFee: Money`, computed by Commerce from the active `commerce.platform-fee` version. The adapter sends it as `application_fee_amount` and never computes it. (Since 2026-12-29 a fee of zero is not sent; see the amendment "a charge without a fee".)
4. **The card fee in the capture's answer.** The capture answer gains `processingFee: Money | null`, Stripe's fee from the charge's balance transaction (`fee_details` of type `stripe_fee`, verify). A missing fee is `null` and is read later. A missing fee never makes the capture unclear: the capture's amount still decides that (G-COM-002-6).
5. **Refunds return the platform fee in proportion (OD-W6-06, decided in part by the owner on 2026-12-01).** A full refund returns all of Fixora's fee; a partial refund returns the same share of it as the share of the charge refunded. The adapter sends every refund with `refund_application_fee` set, which asks Stripe to refund the application fee in proportion to the amount refunded (verify, including Stripe's rounding, in the sandbox run). Fixora computes no returned fee of its own: the refund's answer carries the fee Stripe actually returned (`platformFeeReturned: Money | null`, from the application-fee refund), and Commerce records that amount. As drafted before the decision, `RefundInput` would have carried a required choice with no default and refunds were refused until OD-W6-06 decided it; that refusal is withdrawn. (Since 2026-12-29 the fee is asked back only when the charge has one; see the amendment "a charge without a fee".)
6. **The normalised webhook payload** gains, for `subject: DISPUTE`, a `stage` (`OPENED`, `UPDATED`, `FUNDS_WITHDRAWN`, `FUNDS_REINSTATED`, `CLOSED_WON`, `CLOSED_LOST`, `CLOSED_OTHER`) and the disputed charge's reference. This is G-COM-004-7's remedy.

The scripted fake and its port suite change with the port, so the fake and the adapter keep passing one suite (FIX-COM-006 acceptance).

### SC-4 Idempotency keys from operation ids (ADR-0019 PC-1, PC-3, PC-5, PC-8)

- **The key.** Every mutating call sends `Idempotency-Key: fixora.v1.<operation>.<operationId>`, where `<operation>` is the port method and `<operationId>` is the lower-case UUID of the call record. The key is at most 60 characters (Stripe allows 255). The operation name lets the webhook verifier tell an authorization from a raise on the same PaymentIntent (SC-6) without a database read.
- **Metadata.** Every object the adapter creates also carries `metadata.fixora_operation_id`, so a status read can find it by Fixora's id (SC-7).
- **Stripe's 24-hour retention is enough for ADR-0019 as accepted.** Fixora never re-sends a call whose outcome is unclear. A replay is answered from Fixora's own record (PC-8). A next attempt is allowed only after `PROVIDER_UNAVAILABLE`, which means the request provably did not act, so Stripe's memory of the key adds nothing that safety depends on.
- **Stripe's 24-hour retention is not enough to "start again" (PC-5).** A PaymentIntent whose answer was lost may still hold the card after its key is pruned (card-not-present holds are valid for 7 days, evidence criterion 2). Under this record a person may start a new operation only after a bound read (SC-7) finds the old object and shows it can no longer act (cancelled, or failed). If the read finds nothing, the person waits until the 30-day event list shows no event about Fixora's id, or Stripe confirms in writing. Key expiry alone is never the condition. This narrows PC-5's first condition for this provider (criterion 14), as PC-5 allows. It does not change ADR-0019. **Weakened for test money on 2026-12-29** for a hold, a raise, a charge and a refund that never arrived: see the last amendment of this record.
- A key reused with different parameters is an error from Stripe (`idempotency_error`). Fixora's fingerprint check (PC-3) refuses that case before any send, so if Stripe ever answers it, the adapter treats it as `PROVIDER_OUTCOME_UNKNOWN` (SC-8).

### SC-5 Webhook verification

- **One endpoint.** Under A there is one Connect webhook endpoint per environment, at `/webhooks/payments/stripe`, using **snapshot events** only (`data.object` is the full object; criterion 12). The endpoint subscribes only to the event types SC-6 maps.
- **The verifier** is Fixora code in the adapter package, not the SDK's helper, so the Constitution's rule "verified with `signaturesEqual`" holds:
  1. It parses `Stripe-Signature` (`t=<timestamp>`, one or more `v1=<hex>`). It ignores any other scheme, and a header without `v1` is refused.
  2. It computes HMAC-SHA256 over `<t>.<raw body>` with `PAYMENT_WEBHOOK_SECRET` (`hmacSha256` of `@fixora/platform-webhooks`).
  3. It accepts if any `v1` equals the result under `signaturesEqual`. Several `v1` values occur while a secret is being rolled.
  4. It refuses a timestamp more than **300 seconds** from Fixora's clock, in either direction. 300 seconds is the tolerance Stripe's libraries default to, and it is an engineering constant.
  5. Any failure is `WEBHOOK_SIGNATURE_INVALID`.
- **After the signature is checked:**
  - An event with `livemode: true` is refused as `WEBHOOK_PAYLOAD_INVALID` in every environment until live keys are allowed (SC-10).
  - The provider event id is `event.id` (deduplicated by `receiveOnce`).
  - The provider's time is `event.created`.
- **Echo.** The operation id comes from `event.request.idempotency_key` when its prefix is `fixora.v1.`. For an event that no API request caused (a dispute, a payout paid, an automatic cancellation), or a request made on the Dashboard, the field is absent or null. Such a webhook carries no operation id and is joined by reference only where PC-7 allows it, or else held. (Payouts: see the amendment of 2026-12-25.)

### SC-6 Event mapping into the port's facts

The verifier normalises a snapshot event into the payload of `readPaymentWebhook` (`subject`, `outcome`, `provider_reference`, `amount`, `occurred_at`, `operation_id`, plus SC-3's dispute fields). Event names follow the pinned API version (verify each in the sandbox run).

| Stripe event | Subject | Outcome and amount |
| --- | --- | --- |
| `payment_intent.amount_capturable_updated` with key operation `authorize`, or with no key | `AUTHORIZATION` | `CONFIRMED`, `amount_capturable` |
| `payment_intent.amount_capturable_updated` with key operation `adjustAuthorization` | `AUTHORIZATION_ADJUSTMENT` | `CONFIRMED`, the new `amount_capturable` (the total, as the port defines) |
| `payment_intent.payment_failed` | `AUTHORIZATION` | `DECLINED` |
| `payment_intent.succeeded` (after a capture) | `CAPTURE` | `CONFIRMED`, `amount_received` |
| the refund events of the pinned version (`refund.created`, `refund.updated`, `refund.failed`, or `charge.refund.updated`) | `REFUND` | `CONFIRMED` when `succeeded`; `DECLINED` when `failed` or `canceled`; pending otherwise; `amount` |
| `charge.dispute.created`, `.updated`, `.funds_withdrawn`, `.funds_reinstated`, `.closed` | `DISPUTE` | the SC-3 stage, `amount`, the disputed charge's reference |
| `payout.paid`, `payout.failed`, `payout.canceled` | `PAYOUT_PAID` | `CONFIRMED` / `DECLINED`, `amount`, joined by the payout's reference |
| `payout.created` | `PAYOUT_RELEASE` | `CONFIRMED`, `amount`, with the echoed key |

**Not mapped yet:**
- `payment_intent.canceled`, a hold released or expired (**mapped since: see the note of 2026-12-24 and the amendment of 2026-12-25 below**). A hold that lapses (7 days, card-not-present) is still a fact Commerce has no rule for. The Part 2 plan raises it as a lead item.
- `account.updated`, payee status (**mapped since 2026-12-29 as a reason to ask, never as a fact: see the amendment "a company is charged for and paid out only while Stripe says its account is active"**).

**Note, 2026-12-24 (G-COM-005-8, test money).** A `charge.dispute.updated` whose status is `won`, `lost` or `warning_closed` is read as the matching closing stage (`CLOSED_WON`, `CLOSED_LOST`, `CLOSED_OTHER`). Any other status stays `UPDATED`. Which events follow a win, in what order and with what status, is not yet checked in the Stripe sandbox. That run must come before live keys.

The endpoint is not subscribed to unmapped types. If one arrives anyway, it is answered `WEBHOOK_PAYLOAD_INVALID` and is visible in the logs by type, never by content (*since 2026-12-29 a person is told: see the amendment "an event that cannot be read reaches a person"*).

**Note, 2026-12-24 (ADR-0023 RH-9, RH-10; G-COM-004-1 step 2): a hold that ended.** To verify in the sandbox run: each answer named here.

- **Report.** `payment_intent.canceled` with the key operation `releaseAuthorization` is the report of that release: the subject `AUTHORIZATION_RELEASE`, `CONFIRMED`, with the intent's `amount` (the hold it had). Without a Fixora key it is not a release of Fixora's, and the amendment of 2026-12-25 says how it is read. A release joins by the echoed operation id only, because the release shares the hold's reference.
- **Call.** `releaseAuthorization` cancels the PaymentIntent on the connected account and sends no amount and no reason.
- **SC-8.** `payment_intent_unexpected_state` stays unclear, except on a release when Stripe attaches that same intent. `canceled` is then the result asked for (`SUCCEEDED`, the hold had already ended), and `succeeded` is `DECLINED` (it was charged).
- **SC-7.** A release creates no object of its own, so a read by operation id also needs the hold's reference and reads that intent. Only `canceled` or `succeeded` proves anything. A `cancellation_reason` of `automatic` or `expired` says that the hold expired.

### SC-7 Reads, payees and payouts

- **`getPaymentStatus` and `getPayoutStatus`.**
  - With a reference: the object is read on the connected account the composite names.
  - With an operation id only: PaymentIntents and charges are found with Stripe Search on `metadata['fixora_operation_id']`; refunds and payouts with a list call on the account, filtered by metadata.
  - Search is eventually consistent, so `found: false` is never proof of absence, as ADR-0019 PC-5 already requires.
  - **Amendment 2026-12-24 (G-COM-005-12; recorded under the engineering lead's delegated authority; the recommended options, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only, looked at again before live keys): a charge is read through its hold.** A capture creates no object that carries Fixora's id, so a search for one finds nothing, however often it is repeated. When a person asks about a charge, the PaymentIntent it was asked on is read by its reference. `succeeded` with exactly the held amount received shows the charge; `canceled` shows that the hold is gone and nothing was charged; any other status shows nothing. One PaymentIntent can be captured only once, so this answers for every attempt on it. Rules: ADR-0019 PC-5, third amendment. Not yet seen in the sandbox (G-COM-005-11).
  - A read by operation id needs the connected account. Commerce has it (the payee of the payment) and passes it through `StatusQuery`. This is the one further port addition, and the plan decides its shape.
- **`onboardPayee`** creates a connected account for a contractor company (since 2026-12-29 through Accounts v2, see the amendment of that date), with metadata of Fixora's operation id only (corrected 2026-12-24; it said "organization id", which the adapter never wrote), and returns a Stripe-hosted onboarding link (an Account Link, `account_onboarding`). That is OD-W6-21 option A: a person opens it. The link is short-lived and CONFIDENTIAL, so the call record never stores it (PC-8). Stripe collects identity, business and bank details; Fixora stores the account reference only (OD-W6-11).
- **`createOnboardingAddress`** (added 2026-12-25; G-COM-002-11 a) asks for another Account Link (`account_onboarding`) for an account that exists. Two requests since 2026-12-29 (the manual payout schedule first, then the link), without a Fixora key (ADR-0019 PC-1, note of the same date). It is withheld together with `onboardPayee`. To check in the sandbox: whether Stripe ends the earlier link.
- **`getPayeeStatus`** maps the account to:
  - `ACTIVE` when charges and payouts are enabled and nothing is currently due;
  - `RESTRICTED` when Stripe gives a disabled reason;
  - `PENDING` otherwise.
  - Since 2026-12-29 also `AUTOMATIC_PAYOUTS`, and a company that has not signed up is `PENDING` (see the amendment "Stripe never pays a company out by itself").
  Commerce asks before a first hold, before a staff decision about a payout and again just before a payout is sent (G-COM-002-7; amendment of 2026-12-29).
- **`createPayout`** is a payout on the connected account (SC-2), with the key of SC-4.
  - Insufficient available balance answers `DECLINED`, not a failure. The funds may still be pending with Stripe.
  - The answer is `PENDING` with the payout's reference. `payout.paid` or `payout.failed` then settles it, or a person's confirmed read does (ADR-0019 PC-5, amendment 2026-12-24).
  - G-COM-002-8 stays a precondition: nothing composes the payout provider until Commerce applies a later payout fact.
- **Rate limits (G-COM-002-5, G-COM-004-10).** A `429` is `PROVIDER_UNAVAILABLE` (SC-8). The sweep's three reads an hour apart are far below Stripe's published rate limits (verify the figure in the sandbox run and record it in the plan).

**Note, 2026-12-24 (G-COM-005-5, G-COM-005-8, test money): `listDisputes`.** One read is added for a person's use only: every dispute of one charge, from Stripe's dispute list on the connected account. It is complete only when read to its end. A list of more than one page is read twice, and both readings must match. A dispute listed twice, more than ten pages, or a change between the readings makes it not complete; a page that fails is a failure (SC-8). `won` is `WON`, `lost` is `LOST`, `warning_closed` is `OTHER`, and every other status, also one unknown to the adapter, is `OPEN`.

**Note, 2026-12-29 (G-COM-005-13 point 5, test money): `listRefunds`.** One read is added for a person's use only: every refund of one charge, from Stripe's refund list on the connected account, read under the same rules as `listDisputes`. It is compared with Fixora's own records. A refund that failed or was cancelled is `DECLINED`; every status that is not certainly over counts as money that may move.

**Note, 2026-12-29 (G-COM-005-19, test money): `listPayouts`.** One read is added for a person's use only: every payout of one connected account that Stripe created since the request (five minutes earlier, for clocks that differ), read under the same rules as `listDisputes`. The answer carries each payout's reference, status, amount, time and Fixora's operation id from the payout's metadata, and nothing else. A payout in another currency or with a negative amount (Stripe takes money back from the bank) is listed without an amount, so it can never count as the asked one. **Measured 2026-12-30, 6 payouts, Stripe's test mode:** each payout made the adapter's way was in the list at the first look, 115 to 150 ms after the create answered. Every report seen about them carried Fixora's metadata in the payout; reports are matched by that, never by the request key that some events carry (the created reports had none, and the key of the others was not compared with the one sent). **Limits:** six samples are no guarantee; a create whose answer was lost was not measured, so a list settles nothing within five minutes of the last attempt; no payout failed, so a failed one in the list and its report are still to be checked. A created event was read when its payout already said `paid`, so the status in an event never gives the order of events.

**Note, 2026-12-30 (G-COM-005-41, test money): the fee beside that list.** When the list was read to its end and names one charge, `listRefunds` also reads Fixora's own application fee of that charge (`application_fees`, by the charge, on the platform's account): `amount` and `amount_refunded`. A failure, no fee, more than one, or numbers that do not fit leave the fee out; the list of refunds counts all the same. Nothing is written, sent or worked out.

### SC-8 Failure mapping to the port's outcome kinds

| What Stripe answers | Port result | Why |
| --- | --- | --- |
| A card declined on `authorize` or `adjustAuthorization` (`card_error`, HTTP 402) | Answer `DECLINED` (not a failure) | The provider answered: no hold |
| A card refused on `capture` (`card_error`, HTTP 402) whose error names the PaymentIntent being captured (row added 2026-12-24, see the note below) | Answer `DECLINED` (not a failure) | The provider answered: this capture took no money. It does not say that the hold still stands |
| `requires_action` on `authorize` (the bank wants the homeowner) | Answer `DECLINED`, with the reason kept for a person | The homeowner is not present when Fixora authorizes. The payment entry (SC-3) runs the bank's check with the homeowner first, so this is rare. The Part 2 plan confirms it with FIX-HO-013. Added 2026-12-30 (G-COM-005-44): for the same reason a hold that Stripe shows in this status, or as waiting for a card or a confirmation, was not made and cannot be finished later: the adapter never hands out its client secret |
| `429` rate limited | `PROVIDER_UNAVAILABLE` | Stripe did not process it |
| The connection failed before the request was written (DNS, connection refused) | `PROVIDER_UNAVAILABLE` | Provably not sent (PC-3's strict reading) |
| `400` or `404` invalid request, `401` authentication, `403` permission | `PROVIDER_REJECTED` | Stripe refused the request and did not act |
| `409` (a concurrent request with the same key), `idempotency_error` | `PROVIDER_OUTCOME_UNKNOWN` | An earlier request under the key may have acted |
| `500` or any other `5xx`, a timeout, a connection dropped after sending, any unexpected throw | `PROVIDER_OUTCOME_UNKNOWN` | It may have acted (PC-4) |
| An answer whose shape the adapter cannot map (no amount on a success, an unknown status) | `PROVIDER_INVALID_RESPONSE` | Unclear by rule (Part 1 D-4) |

**Note on the capture row.** Adopted by the lead on 2026-12-24 to carry out the owner's answer of that day (staff may try a declined charge again); the mapping itself was not put to the owner; to verify in the sandbox before live keys (G-COM-005-11). Until then a capture refused this way answered `PROVIDER_REJECTED`. These keep that answer or the one their own row gives: a 402 of another type, a `card_error` with another status, and an error that names no PaymentIntent or a different one. A hold that is gone answers `payment_intent_unexpected_state`, which stays `PROVIDER_OUTCOME_UNKNOWN`.

No mapping reads a free-text message. Error messages and Stripe request ids are not logged with personal data. Only the failure code and Stripe's error type appear in a log.

### SC-9 Retention of the webhook receipt marker

- Stripe retries automatically for up to three days in live mode. Manual resends reach back 15 days from the Dashboard and 30 days from the command line, and events can be listed for 30 days (evidence criterion 5).
- FD-14 keeps a marker 30 days only if the provider's redelivery horizon is shorter. A 30-day command-line resend is not shorter. Recommended: **activate `webhook-receipt-marker` at 30 days**, with an operating rule that the command-line resend is not used and Dashboard resends are limited to their 15 days. Commerce's own record of a provider event, unique per provider event id, is the second guard.
- The activation is a reviewed registry change in Part 2 that cites the evidence table as its source (FIX-COM-006 acceptance).

### SC-10 Secrets, configuration and test mode only

- **The configuration section is `payments`.** Its fields:
  - `PAYMENT_PROVIDER`: `unselected` or `stripe`, default `unselected`, under which nothing is composed;
  - `PAYMENT_PROVIDER_SECRET`, `.secret()`: a Stripe restricted key with only the permissions the adapter uses (verify the list; since 2026-12-24 it includes reading disputes, for `listDisputes`; since 2026-12-29 the list of refunds, for `listRefunds`, and the list of payouts, for `listPayouts`; since 2026-12-30 the platform's application fees, for the fee beside that list, and without that permission only the fee is missing; expected from the documentation and not tried yet, because the test-mode run used a full key);
  - `PAYMENT_WEBHOOK_SECRET`, `.secret()`: the endpoint's signing secret;
  - the publishable key for FIX-HO-013's entry, which is not a secret.

  Every value is a sealed environment variable the owner creates per environment (Initial Deployment Specification sections 29 and 32). None is ever in the repository, a manifest, a log or an error.
- **Live keys are refused.** In Development and Staging the section refuses to load a key with a live prefix (`sk_live_`, `rk_live_`, `pk_live_`), and the adapter refuses a live-mode event (SC-5). OD-W6-09 extends the refusal to every environment until Wave 11: no environment holds a live key until the owner, counsel and the vendor confirmations allow it.
- **Amendment 2026-12-29: one table for each environment, and no provider in Production.** Recommended option taken under the part-owner's standing instruction; in force with the independent approval of the pull request that adds it. Nothing is switched on.
  - `PAYMENT_ENVIRONMENTS` (`platform/payments-stripe/src/environments.ts`) says for each environment whether a provider may be selected, which kind of key it takes, and whether onboarding, payouts and raises are on. It is code, never configuration. It replaces the constants `DEPLOYED_PAYEE_ONBOARDING`, `DEPLOYED_PAYOUTS` and `DEPLOYED_HOLD_RAISES`, which were one value for all environments. Every one of the three stays off everywhere. *Since 2026-12-31 onboarding is on in the row of Staging, for test money only (amendment of that date).*
  - Development and Staging take test keys only.
  - **Production may select no provider at all.** With `PAYMENT_PROVIDER=stripe` the API and the worker refuse to start there, with a test key and with a live key. Before this, a test key would have been taken. The rule of the deployment manifests (`unselected` in Production) stays as it was.
  - Opening Production takes these reviewed changes in the payment code: `PRODUCTION_PAYMENT_APPROVAL` names a decision record in `docs/01-business/founder-decisions/`, `LIVE_KEY_ENVIRONMENTS` lists Production, and the webhook check takes live events (SC-5). A test key stays refused there also then.
  - It takes a further change in the deployment rules (`scripts/railway/rules.mjs`): `PRODUCTION_ADAPTERS_OFF` holds `PAYMENT_PROVIDER` at `unselected`, and `PRODUCTION_SEALED_ALLOWED` names no payment secret. Neither changes here.
  - The table goes by the `APP_ENV` a service runs with (register G-COM-006-4).
- **Amendment 2026-12-29 (second): no live payment while a payment case is unproven.** In force with the independent approval of the pull request that adds it. Nothing is switched on, and no lock above is lifted or replaced.
  - `platform/payments-stripe/src/unproven-cases.json` lists the cases of the shared port suite that were never reached in Stripe's test mode: the five answers to `adjustAuthorization` (G-HO-013-H5-2) and `capture: DECLINED` (G-COM-005-11).
  - While it lists one, a live key is refused in every environment, also where `LIVE_KEY_ENVIRONMENTS` names it, and Production may select no provider, also with a `PRODUCTION_PAYMENT_APPROVAL`.
  - The deployment rules refuse a payment provider and every payment key in the Production manifest for the same reason (`checkProduction`), and the release gate RG-21 stays open.
  - A test holds the list to the suite and to what the test-mode run calls out of reach: an unknown case, a case that can be reached and a missing one each fail.
  - **Limits.** The list is written by hand from the runs, and its test uses a stand-in, not Stripe. It names only what was not reached at all. Cases shown with an answer changed on our side are not on it (plan, second run). An empty list opens nothing by itself.
  - Going live without a listed case being proven, for example without raises, needs a reviewed change of this rule with its own decision record.
- **Each environment has its own test-mode account or sandbox,** with its own keys and webhook secret (evidence criterion 8).

- **Note, 2026-12-02 (FIX-HO-013 Part 2; no rule above changes): the browser side.** The publishable key is served by the API on the card-entry answer (`PaymentEntry.client_key`, lead decision 2026-12-02; homeowner-web holds no Stripe variable), for hosted fields only, and is never stored, logged or audited by Commerce. The homeowner app loads Stripe's browser library from Stripe's own origin, never bundled, in `apps/homeowner/src/lib/payment/entry.ts` only (`ARCH_VENDOR_SDK_SINGLE_MODULE`), and opens it with that key, the payee's connected account (SC-2 option A) and the SetupIntent's client secret. The content security policy names these origins on `/service/:id/payment` only, and never in Production while SC-10 keeps it test-free of any provider: `script-src https://js.stripe.com https://*.js.stripe.com`; `frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com`; `connect-src https://api.stripe.com`. A change to that list is a change to this note (FIX-SEC-002; FIX-HO-013 invariant 4). The library's address and calls are unverified against the live library until the first Staging smoke (FIX-HO-013 plan section 9.2).

### SC-11 Disputes (OD-W6-13)

- Disputes are provider-driven. Every dispute event is verified, recorded and kept for a person, with its stage and disputed charge (SC-3, SC-6).
- The adapter has **no method that submits, updates or closes a dispute**. Neither the port nor the adapter can send evidence. A source scan in Part 2 holds that the adapter calls no dispute-writing endpoint.
- Who responds to a dispute, and whether any evidence may be sent, stays with counsel (OD-W6-13).

## Amendment, 2026-12-24 (accepted for test money; parts A and B built): what Stripe's memory of a key and its lists may be used for

**State: accepted for test money with parts A and B of ADR-0019 (2026-12-24; who decided what is written there); parts A and B built; the adapter still withholds `onboardPayee`, so for a company's account B cannot run against Stripe yet.** Looked at again before real money. It goes with the amendment of the same date in ADR-0019, which holds the rules, the evidence, the sandbox list and the two questions for the owner. Nothing that blocks live keys is lifted.

- **SC-4, with A or B.** Inside the window of that amendment (it ends an hour before 24 hours have passed since the first claim), a named person may repeat a payout that was not taken (A), or a customer-record or account call whose answer was lost (B), under the same key and with the same parameters. For A the key is a second guard: the failure already means, as far as the adapter can tell, that nothing was done. For B it is the main guard. "Key expiry alone is never the condition" for starting again stays true: after the window nothing is repeated. For the two calls of B, starting again needs Stripe's written confirmation; the 30-day event list is no longer enough for them, and stays as it is for every other call.
- **SC-7, with B.** Two reads are added, for a person's use only: customers of one connected account, and connected accounts of the platform, both listed by creation time and compared with `metadata.fixora_operation_id`. Stripe's lists have no metadata filter, so Fixora reads every page of the time range; a list it could not read to the end counts as unclear. Finding none is still never proof.
- **SC-8, one tightening with A.** Only a `429`, a connection that failed before the request was written, and a call Fixora cancelled before sending are `PROVIDER_UNAVAILABLE`. `EHOSTUNREACH` and `ENETUNREACH` count only when the failing step was the connect itself; otherwise they are unclear (pull request #787). A `409`, a `5xx` and a timeout stay unclear, and a payout with an unclear outcome is never repeated.

**Built 2026-12-24 (`docs/implementation/G-COM-002-9-plan.md`): the two reads and the repeat, in the payments package and the adapter. `RecoverCustomerRecord` uses them for a homeowner's customer record and `RecoverPayeeAccount` for a company's account.** A list that does not end within 50 pages (5,000 objects) counts as unclear. SC-7 said that a new connected account carries the organization id; the adapter writes the operation id only, as SC-4 says for every object, and SC-7 is corrected.

## Consequences

- FIX-COM-006 Part 2 builds SC-1 to SC-11 in test mode: the adapter package, the port changes of SC-3 with the fake and the shared port suite, the verifier, the configuration section, the receipt-marker activation, and the webhook operation in `contracts/api/openapi.yaml`.
- The webhook address stays off until the conditions below hold.
  - FIX-COM-004's reconciliation sweep is DONE (FIX-COM-006 final check m5).
  - G-COM-002-8 holds the payout side.
  - The owner's test keys exist in that environment.
- Commerce changes (separate rows, not this record):
  - the platform fee passed on capture;
  - the platform fee returned on a refund, recorded from the provider's answer (OD-W6-06 in part);
  - the payee's account passed to reads;
  - the dispute stage consumed (G-COM-004-7);
  - the card fee recorded for the payout (G-COM-002-6).
- If Stripe or counsel rules out A, the adapter moves to B by a change to this record. The port is unchanged by that move, except for a second webhook secret.

## What this record does not decide

| Question | Where it is decided |
| --- | --- |
| Merchant of record, loss allocation, recovery after payout | OD-W6-02 with counsel and a CPA; vendor confirmation |
| US data storage, deletion during the term, incremental authorization | Vendor confirmations, before live money |
| The rest of the refund and cancellation rules (when a refund is given, who may issue one, cancellation charges, recovery after payout) | OD-W6-06 remainder (the fee's return in proportion is decided) |
| Minimum ticket, variation by trade or market | OD-W6-05 remainder |
| Dispute response and evidence | OD-W6-13 (counsel) |
| Retention of payment records | OD-W6-14 |
| A hold that lapses before capture | Lead item raised by the Part 2 plan |

## Verification (in Part 2)

- Recorded-fixture contract tests of every mapping in SC-4 to SC-8, run without network: request shapes, the idempotency key, the account header, every answer and error mapping, and every mapped event.
- The verifier is tested with a good signature, a bad signature, two `v1` values, a stale or future timestamp, a missing header, and a live-mode event.
- The adapter and the fake pass one port suite.
- Configuration tests show a live key refused in Development and Staging.
- A source scan shows the SDK imported only by the adapter, and no dispute-writing call.
- A sandbox smoke run against Stripe test mode is gated on credentials that are absent by default. It skips with a stated reason, and it never passes silently.

## Amendment 2026-12-24: only Stripe's own answer counts, and "not sent" is proven (SC-8; G-COM-002-2)

Recorded under the delegated authority of the engineering lead. It makes SC-8 stricter and changes no other rule. It holds for **every** call the adapter makes, not only `authorize`.

- **Stripe's own answer.** The statuses of SC-8 count only when the answer carries Stripe's request id (`req_...`) and one of Stripe's error types (`api_error`, `card_error`, `idempotency_error`, `invalid_request_error`). Without both, something between Fixora and Stripe may have answered after passing the request on, so the result is `PROVIDER_OUTCOME_UNKNOWN`. The request id is only checked; it is not logged or stored.
- **One exception: a lock timeout.** A `429` with code `lock_timeout` and no request id is `PROVIDER_UNAVAILABLE`. Stripe writes that it does not process such a request, "which means they're not assigned a request ID" (<https://docs.stripe.com/rate-limits>, "Object lock timeouts", read 2026-12-24). So a missing request id alone does not show that something in between answered. Every other answer without one stays unclear.
- **No route or no network** (`EHOSTUNREACH`, `ENETUNREACH`) counts as "not sent" only when the connect itself failed. On a connection already in use the request may have gone out, so the result is `PROVIDER_OUTCOME_UNKNOWN`.
- **Effect on holds, raises, charges, refunds, payouts, customers and onboarding:** some answers that were "refused" or "not sent" become unclear, and an unclear answer goes to a person. Nothing that was unclear becomes clear.
- **To verify in the sandbox run:** that Stripe's `401` answers and its rate-limit `429` answers carry the request id. If one does not, it is treated as unclear. (Answered for the `401` on 2026-12-29: see the amendment "a charge without a fee, and refusals without a request id". The `429` was not seen.)
- **Note, 2026-12-29 (G-COM-002-5, test money): a wrong key.** Stripe refuses a wrong key (`401`) and an account the key may not use (`403`) without a request id (seen in the sandbox), so by this rule both stay `PROVIDER_OUTCOME_UNKNOWN`. The adapter marks such a failure when the error has one of Stripe's types (v2: a code). The mark holds nothing of the answer and changes no outcome; only the API's watch of its reads uses it, to show staff a refusal that waiting does not mend.

## Amendment 2026-12-25 (engineering lead under delegated authority; in force when the pull request that adds it has its independent approval; test money): what is done outside Fixora, on Stripe's dashboard or by Stripe (SC-6; FIX-COM-004 box 11)

**Example.** A contractor was paid $400. Somebody at Fixora takes the $400 back on Stripe's dashboard. Nobody told Fixora's own records. Now a staff member gets an item and looks.

**What a "reversal" is under SC-2 option A.** A payout goes from the contractor's Stripe balance to their bank. Fixora makes no transfer, so there is no transfer to reverse, and `transfer.reversed` cannot come from a payment of ours. It stays unmapped. The act that takes money back from a contractor is a **payout reversal**. Stripe makes it a payout of its own: its amount is below zero and `original_payout` names the first payout. Stripe sends `payout.created`, `payout.updated` and `payout.paid` for it, and sometimes `payout.failed` (<https://docs.stripe.com/connect/payout-reversals>, <https://docs.stripe.com/api/payouts/reverse>, read 2026-12-25).

| Event | Read as | What happens |
| --- | --- | --- |
| `payout.created`, no Fixora key, `original_payout` set: **a person reversed that payout** | `PAYOUT_RELEASE`, `CONFIRMED`, **no amount**, the reversal's own reference | The port makes it an unclear fact. It joins no payout. One `UNMATCHED_PAYOUT` item tells a person. Before, it was acknowledged only |
| `payout.created`, no Fixora key, an amount below zero and no `original_payout`: **Stripe's own debit** (next point) | The same | The same item, for a person. **Nobody took a payout back** |
| `payout.paid`, `.failed`, `.canceled` of either | `PAYOUT_PAID`, no amount (no change) | Joins the item that is open |
| `payment_intent.canceled`, no Fixora key, any other reason or none | `AUTHORIZATION`, `CONFIRMED`, **no amount** | An unclear fact about a hold Fixora knows. One `PROVIDER_OUTCOME_UNKNOWN` item on that payment tells a person. The payment does not move |
| `payment_intent.canceled` with `cancellation_reason` `automatic` or `expired` | Acknowledged only, `HOLD_ENDED_BY_PROVIDER` | Stripe ended the hold itself. No alarm, no record. **What must follow stays G-COM-006-1** |
| `payment_intent.canceled` with the key of a release (`releaseAuthorization`), any reason | `AUTHORIZATION_RELEASE`, `CONFIRMED`, with the amount held | The report of Fixora's own release (G-COM-004-1, step 2). No alarm |
| `payment_intent.canceled` with any other Fixora key | Refused | No other Fixora call cancels a hold |

- **A payout below zero is not always a reversal.** When a company's Stripe balance is below zero, Stripe debits its bank by itself. That is also a payout below zero, with the same events (<https://docs.stripe.com/payouts>, "Negative payouts"; <https://docs.stripe.com/connect/account-balances>, read 2026-12-25). Under direct charges, a refund or a dispute after the payout can cause it. Only `original_payout` tells the two apart. A person is told of both, because Fixora cannot explain either from its own records. The runbook says which is which.
- **When Fixora releases a hold itself (G-COM-004-1, step 2; ADR-0023 RH-10).** That step cancels the PaymentIntent with a Fixora key, and Stripe then sends the same `payment_intent.canceled`. It must not look like a person's act on the dashboard. **That step had to do three things in the same pull request, and it does:** (1) map a cancellation that carries the key of the release to the release's own fact; (2) keep the two rows above for one without a Fixora key: a person's cancellation opens the item, and a hold that lapsed opens none; (3) add a test for each of the three. One with the key of any other Fixora call is refused, never read as a dashboard act.
- **Why no amount.** A confirmed fact without an amount is unclear by rule (ADR-0019 PC-7), so nothing can apply it, and no call record is settled by it. The port does not carry an amount below zero.
- **One more subscribed type:** `payment_intent.canceled`.
- **Limit: the item does not say "taken back" or "cancelled".** The person finds that at Stripe. A subject and an item kind of their own need a migration and a new event kind; that belongs to G-COM-006-1.
- **Limit: Fixora's own fee.** A fee given back by hand, without a refund, is an event of the platform's account and does not reach this endpoint. The homeowner's and the contractor's payment do not change by it.
- **To verify in the sandbox run:** that a reversal made on the dashboard sends these events with no idempotency key of ours, and which `cancellation_reason` a dashboard cancellation and a lapsed hold carry. An unknown or missing reason tells a person. So do Stripe's invoice reasons (`failed_invoice`, `void_invoice`), because Fixora uses no invoices.

## Amendment 2026-12-25: the request a payout names in its own data (SC-5 "Echo", SC-6; G-COM-002-20, part 2)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recorded under the delegated authority of the engineering lead, who took the recommended option under a part-owner's standing instruction of 2026-12-24; not a separate answer. It adds to SC-5 for payout events only. Every other event is read as before.

- **Why.** SC-5 reads Fixora's operation id from the request key of the event. A payout that is paid or fails later is not caused by a request, so the key is absent. SC-4 already writes the same id into `metadata.fixora_operation_id` of every payout.
- **What is read.** For `payout.created`, `payout.paid`, `payout.failed` and `payout.canceled` the verifier also passes on the id in the payout's metadata and the event's account, apart from the echoed key. A `payout.created` without a key and without that metadata stays acknowledged only. One that takes money back (the amendment above) still carries no amount.
- **What it may do.** Stop a retry of the request it names, name that request in the item a person gets, and be shown to staff. **It never applies a report, settles a call or moves a payout.** That stays so until a sandbox run has shown that the events carry it, and a new decision.
- **When it is not believed.** The value is not a Fixora operation id; it is not the echoed key's; the recorded call that holds the payout's reference is another request's; or the request it names is unknown or belongs to a company with another provider account. The first three also stop the ordinary join by key or reference. Each goes to a person. **Changed 2026-12-30 (G-COM-005-56, test money):** a name that differs from the key's or the recorded call's is passed on as it is; Commerce keeps it after the check of the company's account and believes neither name. The report still joins nothing.
- **Evidence** (Stripe's public documentation, read 2026-12-25):
  - An event "includes the corresponding object and any metadata the object contains" (<https://docs.stripe.com/metadata>, "Events and webhook endpoints").
  - `payout.paid`, `payout.failed`, `payout.canceled` and `payout.created` carry the payout (<https://docs.stripe.com/api/events/types>).
  - A null `request.id` means that "the event was automatic" (<https://docs.stripe.com/api/events/object>).
  - Updating a payout "only accepts the metadata as arguments" (<https://docs.stripe.com/api/payouts/update>). So metadata can be changed after the payout was made, and is weaker than the key.
- **Not found in the documentation:** who else can change a payout's metadata on a connected account, for example in Stripe's dashboard. The limits above assume that somebody can.
- **To verify in the sandbox run:** that the three later events carry the metadata, and whether a payout Stripe makes by its own schedule ever does.

## Amendment 2026-12-29: a company's account is created through Accounts v2 (SC-1, SC-7, SC-8; P2-O4)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recommended option taken under the part-owner's standing instruction; not a separate answer. **Nothing is switched on:** `DEPLOYED_PAYEE_ONBOARDING` (since the same day the `payeeOnboarding` of each environment, SC-10) stays `null` and payouts stay withheld. *Since 2026-12-31 onboarding is on in the row of Staging, for test money only (amendment of that date).* Who carries fees and losses stays an owner item (below).

- **Why.** Stripe refuses `POST /v1/accounts` for Fixora's sandbox and names `POST /v2/core/accounts` instead. Without this change no company could get an account.
- **What is sent.** One request with the country, the dashboard, who collects fees, who carries losses, the request for card payments (the company is the seller, FD-11) and `metadata.fixora_operation_id`. Every value but the last two comes from the onboarding setting; none is fixed in the adapter as policy.
- **No email, no name (OD-W6-11).** Stripe accepted the creation without either, so neither is sent. Stripe's hosted page asks the company for them. Fixora still keeps the account reference only.
- **The API version (an exception to SC-1).** This one request is sent with `2026-12-16.endive`. At the pinned `2026-10-28.endive` Stripe refuses every account with the Express dashboard. Every other request and the webhook endpoint keep their versions. The SDK takes a version per request, so no dependency changes.
- **What stays on v1.** The hosted onboarding link, the read of an account and the list of accounts. Stripe answers v2 accounts there, with the creation time and the Fixora id (sandbox). The list of v2 cannot be filtered by time and may lag behind, so `findPayees` stays on v1.
- **Refusals (SC-8).** An error of the v2 API carries a code and no type. For this call Stripe's request id and a code show that Stripe itself answered; the HTTP status and the code then decide, as in SC-8. Without both, the outcome is unclear. `idempotency_error` is unclear with any status. A wrong key is answered with a `401` that has no request id, so it is unclear too: the call waits for a person, although nothing was made. That is the safe side, and it happens only when Fixora's own key is wrong.
- **Never a second account.** The key of SC-4 is unchanged. In the sandbox the same key and body answered the same account. Stripe documents that it keeps a v2 key for 30 days and carries out a failed request again under it (<https://docs.stripe.com/api-v2-overview>, read 2026-12-29). Fixora's window of 23 hours stays. Three limits:
  - A repeat with **other** settings under the same key can be refused for its settings before Stripe looks at the key (sandbox); if Stripe supports the other settings, it answers `409` `idempotency_error`. So a refused repeat never proves that the first request made nothing. The payments package already keeps such a call unclear.
  - A key counts per API. A request once sent to v1 must not be repeated on v2. None exists: onboarding was never switched on.
  - The settings must not change while an onboarding call is unclear.
- **`getPayeeStatus`.** The read stays on v1. Stripe gives a new account that has not signed up the reason `requirements.past_due`; the next amendment says how it is read. Only `ACTIVE` may ever allow a payout.
- **Webhooks.** Unchanged. Stripe documents that v2 accounts still send v1 events. The new events without an object ("thin") are not subscribed, and the verifier refuses them.

**Who carries fees and losses (owner item, P2-O4; proposed; since 2026-12-31 taken for Staging and test money only, not decided for real money).** Stripe takes these values once, at creation.

| Setting | What the sandbox answered | What it means |
| --- | --- | --- |
| Fixora carries losses | **Refused** (`account_creation_losses_collector_unavailable`) | Not available to Fixora today |
| Stripe carries losses, Fixora is billed the fees | Accepted | Fixora would pay Stripe's card fee. This contradicts OD-W6-05, and the company's charge would carry no card fee for the payout to subtract (SC-3 item 4) |
| **Proposed: Express dashboard, Stripe carries losses and takes its fees from the company** | Accepted at `2026-12-16.endive` | Fits OD-W6-05. Stripe bears a negative balance that the company does not cover |
| The same with the full dashboard | Accepted at both versions | The company has all of Stripe's dashboard. Stripe writes that it can still make payouts by hand unless Stripe agrees to restrict it, which works against OD-W6-07 A |

- **Limit of the proposal.** When Stripe carries losses, the Express dashboard also lets the company **give refunds and answer disputes** itself, and Stripe does not let the platform remove that (<https://docs.stripe.com/connect/express-dashboard>, read 2026-12-29). The Express choice narrows what a company can do outside Fixora; it does not end it. A refund made there reaches Fixora without a Fixora id, and a person gets it.
- **Payouts (P2-O4).** A new account pays out **every day by itself**. SC-2 needs the manual schedule. The sandbox accepted `manual` through the balance settings, for both dashboards. The next amendment sets it before a company can sign up. The platform's settings must not let a company change its schedule or pay itself out from the Express dashboard.
- **Seen in the sandbox, 2026-12-29 (test money).** With the adapter's own code, through the smoke run: an account and its hosted link. With requests written by hand: the settings of the table; the creation without an email or a name; the same key with the same body (the same account) and with another valid body (`409`); the form of the errors; the account in the v1 read and in the v1 list.
- **Not seen yet:** a `429` of the v2 API. An account that finished the hosted sign-up and took a charge is recorded in the next amendment.

## Amendment 2026-12-29: Stripe never pays a company out by itself, and a new account is "not finished" (SC-2, SC-7; P2-O4)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recommended option taken under the part-owner's standing instruction; not a separate answer. It builds on the amendment about Accounts v2. **Nothing is switched on:** onboarding and payouts stay withheld. *Since 2026-12-31 onboarding is on in the row of Staging, for test money only (amendment of that date).*

**Example.** A company signs up and earns its first $400. Stripe's default would send it to the bank the next day, before anybody at Fixora released it (OD-W6-07 A). Now the company cannot sign up until Stripe has confirmed that it pays out by hand only.

- **When it is set.** Before every hosted page: right after the account is created, and again each time another address is asked for. The adapter sets the schedule to `manual` through Stripe's balance settings, on the company's account.
- **What counts.** Only Stripe's own answer that the schedule is `manual`. A refusal, a lost answer or any other schedule gives **no hosted page**. A company that has not signed up can take no charge, so there is no money that Stripe could pay out.
- **What staff see then.** The account is recorded, so no second one is made, and the answer has no setup address. Asking for a new address sets the schedule again.
- **No Fixora key.** The request sets a value and makes nothing. Under a key of SC-4, Stripe would repeat an old failure for a day.
- **Deadlines.** `onboardPayee` now makes three requests. The first may take 30 seconds, the two after it 15 seconds each, so the whole still fits the lease as before.
- **`getPayeeStatus`** reads the account once, as before, and answers one of four:

| Status | When |
| --- | --- |
| `PENDING`, not finished | Something is still to do, and Stripe did not limit the account. **New:** also when the reason is `requirements.past_due` and the company has not sent its details (`details_submitted` is false), and when it is `requirements.pending_verification`: Stripe is checking what the company sent. Every new account goes through both |
| `RESTRICTED` | Any other reason Stripe gives, or `requirements.past_due` after the company sent its details, or when Stripe does not say whether it did |
| `AUTOMATIC_PAYOUTS` (new) | Ready at Stripe, but the schedule is not `manual`, or Stripe does not say. A person puts it right on Stripe's dashboard; Fixora gives no setup address for it and says why (`COMMERCE_PAYEE_PAYOUTS_NOT_HELD`) |
| `ACTIVE` | Ready, and the schedule is `manual`. **Only this one may ever allow a payment or a payout** |

- **What people see today.** No screen shows this status. The company app has no payment sign-up yet (OD-W6-21 B is not built), and staff see only whether a new setup address was made. A screen that shows `PENDING` says that the company still has to finish its details with Stripe, never that it is restricted.
- **Limits.**
  - Commerce reads this status since the amendment "a company is charged for and paid out only while Stripe says its account is active" below, for a payment as well as for a payout, and takes `ACTIVE` only (G-COM-002-7).
  - Somebody can change the schedule later on Stripe's side. The status shows it when it is read; nothing watches it. The platform's Stripe settings must not let a company change its schedule or pay itself out.
  - A restricted key needs the permission to write balance settings (SC-10).
- **Seen in the sandbox, 2026-12-29 (test money).** With the adapter's own code, through the smoke run:
  - A new account: the schedule reads `manual`, `details_submitted` is false, the reason is `requirements.past_due`, and Stripe carries losses and takes its fees from the company.
  - Right after a person finished the hosted sign-up: `details_submitted` is true, nothing is due, and the reason is `requirements.pending_verification`. About 25 seconds later charges and payouts were enabled, the reason was gone, and the schedule was **still** `manual`: `ACTIVE`.
  - On that account: a hold of 50.00, a raise refused before it was sent, a charge of 45.00 with a fee of 5.00 for Fixora, a refund of 9.00 with 1.00 of that fee returned, a released hold, a second release answered as already ended, and a release of the charged hold declined.
  - With requests written by hand: a charge of 200.00 with a fee of 20.00 for Fixora. Stripe took its own fee of 6.10 from the company, which kept 173.90 (OD-W6-05). A payout of 50.00 asked for by hand was paid within 10 seconds; one above the balance was refused (`balance_insufficient`).
  - No payout happened by itself **while it was watched, which was minutes only**. A longer look belongs before live keys.

## Amendment 2026-12-29: a company is charged for and paid out only while Stripe says its account is active (SC-6, SC-7; G-COM-002-7)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recommended option taken under the part-owner's standing instruction; not a separate answer. It replaces the earlier rule that a recorded account is enough. **Nothing is switched on:** onboarding and payouts stay withheld. *Since 2026-12-31 onboarding is on in the row of Staging, for test money only (amendment of that date).*

**Example.** A company began its sign-up at Stripe and never finished it. Before, a homeowner could enter a card for its work, and the payment failed at Stripe. Now Fixora asks Stripe first, asks for no card, says that nothing was charged, and tells a person at Fixora.

- **What counts.** Only Stripe's own answer `ACTIVE` from `getPayeeStatus`. Commerce stores each answer with the time it was asked. The answer that was asked for last counts, for 15 minutes (an engineering setting). A question without an answer stores nothing, so a short outage is bridged by a recent answer and a long one stops new money.
- **When Stripe is asked**, always outside a transaction:
  - before the card entry and before a first hold;
  - before staff evaluate, release, retry, repeat or start again a payout;
  - **again just before a payout is sent.** Here a stored answer is never enough;
  - in the job on the `payments` queue, for a company whose waiting payout lacks only this answer: at most once per company and run. The payout is evaluated right after the answer, in its own transaction, and is at most held for a person;
  - when a new setup address is asked for, and after `account.updated`.
- **How long is waited.** Before a first hold, a staff decision and a send, the question gets 3 seconds (an engineering setting), so that a Stripe that hangs does not use up the time of the request. After that a recent stored answer decides; just before a payout is sent there is then no answer. The two background questions, in the job and after `account.updated`, keep the adapter's own limit.
- **When the answer is not `ACTIVE`, or there is none.** A first hold is refused before anything is saved, so the homeowner can try again later. A payout is not eligible. A payout request that was about to be sent ends when Stripe says that the account is not active. With no answer it ends too, but only when no call of it was ever recorded, so nothing can have been sent. Staff then start it again with a new request, which makes every check once more. A request that was tried before is never ended as unsent for a missing answer (recommended option taken under the part-owner's standing instruction).
- **Who is told.** One open item per company (`PAYEE_NOT_READY`), opened when something was really stopped. For a payment it is open before the homeowner reads the refusal. Closing it does not make the account active, and nobody at Fixora can set the status by hand.
- **Never stopped by this rule,** also for a restricted company or when Stripe does not answer: refunds, the release of a hold, the charge of a held amount, a raise, a hold that replaces one for approved extra work under way, status reads, disputes, and every answer or report that arrives. Stripe's own answer decides there.
- **What is an answer (added 2026-12-29, SC-8).** Only an answer about the very account that was asked for, with the fields named here (charges, payouts, what is due and why it is off; `null` counts as stated). Two more are read and not required: without the payout settings the status is `AUTOMATIC_PAYOUTS`, and without the word whether the details were submitted a company with something past due is `RESTRICTED`; never `ACTIVE`. Any other answer is `PROVIDER_INVALID_RESPONSE`: a question without an answer, which stores nothing. Before, such an answer read as "not finished".
- **`account.updated` (SC-6)** is mapped as a reason to ask, never as a statement. Only the account's id is taken from it, and Commerce asks Stripe after the receipt is stored. A lost event costs time only, because Commerce asks again before anything depends on the answer.
- **Seen in the sandbox (2026-12-29):** Stripe sends `account.updated` for an account created through Accounts v2. Eleven real events of a test company that finished its sign-up were given to Fixora's verifier. At the pinned webhook version `2026-11-18.endive` all eleven are read as a reason to ask about that account. At the account's default version they are refused, as designed. During the sign-up the account first had a requirement past due, then a verification pending, then no open reason, with charges and payouts on. **Not seen:** delivery to a real endpoint, because none exists yet. The endpoint must be subscribed to the event and use the pinned version.
- **Limits.** Between the answer and the hold a few moments pass, and a stored answer can be up to 15 minutes old. Stripe may then decline the hold; it does not when charges are still enabled. A hold request that Stripe did not take (it was not reached, or it was busy) may be sent again later with the same key, and the company is not asked about again before that: the rule is checked when the request is made, and Stripe's own answer decides after that. Whether such a request should ask about the company again is open before live keys (register, G-COM-002-7). Nobody is warned before a homeowner is stopped (register, G-COM-002-7).

## Amendment 2026-12-29: an event that cannot be read reaches a person (changes SC-6; G-COM-006-3)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recommended option taken under the part-owner's standing instruction; not a separate answer. Nothing is switched on.

**Example.** Stripe starts to use a refund status that Fixora does not know. Before, each such event was refused, Stripe repeated it for days, and nobody at Fixora heard of it. Now Fixora takes the event, changes nothing, and tells a person which event to look up at Stripe.

- **Which events.** Only an event that passed every check of SC-5 and SC-10: the signature, its time, test mode, the pinned version, an event id and a connected account. It is unreadable when its type is not mapped, or when its object cannot be read exactly (an unknown status, a malformed id, the key of another operation).
- **Still refused, with nothing stored:** everything else, as before. Also an unreadable event whose id or type has a form that may not be stored.
- **What is kept.** The event's id, its type and its account. Never its content, an amount or anything about a person.
- **What follows.** The answer is 2xx, so Stripe stops repeating it and does not switch the endpoint off. Commerce opens one item for staff, or adds the event to the open one. **No money moves and no state changes**, and nothing is concluded from the event.
- **None is lost.** Every such event is kept with the open item, once, however many come, and each one moves the item's version, so nobody closes the item on a list that lacks one. The staff list shows at most 10 of one type and 50 in all, one of each type before a second of any, says of how many, and every one can be read page by page. Staff also see which company Fixora holds the account for, if it holds one.
- **A defect of Fixora's own code is not an unreadable event.** Only the rules' own `WEBHOOK_PAYLOAD_INVALID` is taken as one. Any other error is refused, so Stripe sends the event again and a repair or a rollback takes it. A `created` that no date can hold is refused with the rest of the envelope.
- **After a fix.** The receipt of an unreadable event is not the receipt of the event itself. Once the code can read it, a resend from Stripe's Dashboard is taken like any other report (`docs/runbooks/payment-webhook-resend.md`).
- **Limits.** Until a person has looked, Fixora does not know what the event said. An unreadable dispute stops no payout; the text of the item says so. An event of another API version is still refused, because that is a wrong setting of the endpoint, not an event.

## Amendment 2026-12-29: proof that a request never arrived (changes SC-4 "start again" for a hold, a raise, a charge and a refund; G-COM-002-16)

**Status: in force for test money only, with the independent approval of the pull request that adds it; looked at again before live keys.** Recorded under the delegated authority of the engineering lead, who took the recommended option under a part-owner's standing instruction; not a separate answer.

- **What it changes: this weakens SC-4.** SC-4 lets a person start again only when a bound read shows the old object as over. When the read finds nothing, it asks for one of two outside proofs: the 30-day event list shows no event about Fixora's id, or Stripe confirms it in writing. For these four requests neither is asked for any more. In their place stand the object's own list, or the hold itself, read once the 23 hours are over in which Fixora may send the request, and two people. The rest of SC-4 stays: **key expiry alone is never the condition**, and an unclear call is never sent again.
- **Why the object was taken as enough.** A hold or a refund that exists is in Stripe's list of the customer's PaymentIntents, or of the charge's refunds. These lists have no delay, unlike the search (ADR-0019, S10). What is given up is a second, independent source, and the longer wait.
- **A first hold.** The customer's list since the request was made is read to its end, and each entry is compared by the Fixora id in its metadata. Only a complete list without it proves it. A list that was not read to its end, or a failed read, proves nothing.
- **A refund.** The same for the charge's list of refunds. A refund of the request that failed or was cancelled, or one that Fixora recorded for another refund, proves it too (since the pull request for G-COM-005-17): it gave nothing back for this request. **Besides, every refund in that list must be one that Fixora knows**, with its amount and its state. A refund that names no request of Fixora may be this one, so one unknown entry stops it, and every further refund of the charge.
- **A charge.** The PaymentIntent still waits to be captured. This also holds when its last try was declined and an earlier one got no answer (G-COM-005-12 d): one PaymentIntent is captured at most once, so it answers for every try.
- **A raise.** The PaymentIntent still waits to be captured, and still holds its earlier amount. A PaymentIntent that is captured, or holds any other amount, proves nothing.
- **When the hold is gone.** For a raise, a PaymentIntent that is `canceled` is enough as well: it ran out or was cancelled, and Stripe never cancels one that was captured. Whether the raise arrived does not matter then, because nothing is held and nothing can be charged. Two people end it as above, unless anything ever said that the hold was charged. The payment ends with it, and the homeowner enters a card again. For a charge whose hold is gone, the way of ADR-0019 PC-5 stays (a person confirms the read).
- **When a hold was told of and no single one can be asked about (added 2026-12-29, G-COM-005-15).** The same list of the customer's PaymentIntents, taken whole: a list of more than one page is read twice and must be the same both times. A PaymentIntent counts as gone only when it is `canceled` and shows zero received. Every other status, also one that this version does not know, counts as still there.
- **Three conditions for all.** The read began after the 23 hours in which Fixora may send the request, and after its last answer could come. No report, answer or other read ever said that it arrived; the two exceptions are in ADR-0019 PC-5, amendment of 2026-12-29. Another staff member than the one who asked confirms exactly that read.
- **What is left, and blocks live keys.** After an incident Stripe may still create an object later (ADR-0019, S7). A late hold would hold the card a second time and charge nothing. A late charge or raise is limited by its one hold. **A late refund could be a second one:** Stripe never returns more than was charged, and once it is reported Fixora opens an item and stops every further refund.
- **To verify in the sandbox run (Z-63), before live keys:** that both lists show an entry at once, and that the metadata set on creation is in them.
- **Seen in the sandbox on 2026-12-29 (test money, a signed-up company, version `2026-10-28.endive`).**
  - The customer's list of PaymentIntents and the charge's list of refunds both showed the new entry at once (0.1 seconds after the answer), with `fixora_operation_id` in it.
  - A refund the balance could not cover was `pending`, with `pending_reason` `insufficient_funds`. The charge's `amount_refunded` and the returned fee counted it at once. `refund.created` and `charge.refunded` came at once, and `refund.updated` and `charge.refund.updated` with `succeeded` about 2 minutes later. A second refund under a new key was accepted while the first one was pending.
  - **`charge.refunded` comes for a refund that is only pending too,** so that event proves no payment.
  - **The same idempotency key gives the first answer back unchanged.** After 80 seconds a repeat still said `pending` or `succeeded`, as at first. A repeated answer can therefore be older than what was reported since. The rule for it is in the Commerce document, amendment of 2026-12-29 about a refund that failed later.
  - **A refund that fails later** (test card; a charge of 50.00 with a fee of 5.00, two refunds of 20.00). Each one first said `succeeded`. About 2 minutes later came `refund.updated` and `charge.refund.updated`, still `succeeded`; 3 to 4 seconds after that `refund.failed` and `charge.refund.updated` with status `failed`, `failure_reason` `expired_or_canceled_card` and a `failure_balance_transaction` of +20.00. There was **no** `refund.updated` for the failure. All of these events carried `fixora_operation_id`.
  - The charge's `amount_refunded` went back to 0. No `charge.refunded` or `charge.updated` said so.
  - **Fixora's returned fee did not come back:** the application fee's `amount_refunded` stayed 4.00 after both refunds had failed. The company then has the 40.00 back and 4.00 of Fixora's fee as well (G-COM-005-41).
  - **Every further refund of that charge was refused,** for any amount and under a new key: 400 `invalid_request_error` without a code, which is `PROVIDER_REJECTED` (SC-8). Sending it again cannot give this money back (G-COM-005-40). The error's text is not used as a rule.
  - Seen with one test card on one account. What other causes of a failure do, and how long after it one can come, is not known.

## Amendment 2026-12-29: raises of a hold are asked for only where the account has them (OD-W6-03; G-HO-013-H5-2)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recorded under the delegated authority of the engineering lead, who took the recommended option under a part-owner's standing instruction; not a separate answer.

- **What the sandbox showed (2026-12-29, platform account, test money, version `2026-10-28.endive`).** A hold that sends `request_incremental_authorization: if_available` on an account without the feature is refused whole: HTTP 400, `invalid_request_error`, `payment_intent_invalid_parameter`. The same request without the option is held (`requires_capture`). So `if_available` is not a wish that Stripe may ignore.
- **The rule.** `DEPLOYED_HOLD_RAISES` (since the same day the `holdRaises` of each environment, SC-10) is `withheld`, by reviewed code and never by configuration. While it is, no hold asks for the option and `adjustAuthorization` is refused before any send (`PROVIDER_REJECTED`).
- **No second try with other parameters.** The same key with another body is an error at Stripe, and another key could hold the card twice. For the same reason the constant changes only while no hold is being asked for.
- **What people see while it is withheld.** After approved extra work that costs more, the homeowner reads that nothing confirms the new total, and where to get help. Staff get an item. **The page still offers "Hold the new total" and "Try again", which cannot work now, and each press opens another item.** It is corrected with G-HO-013-H5-1. Neither total can be charged; the way to be paid is G-HO-013-H5-1, before live keys.
- **Two statuses without a rule.** Stripe's error text of this version names `requires_reauthorization` and `expired` for a PaymentIntent. An answer, a hold read or a webhook about a hold with one of them is unclear and goes to a person; a read about a charge or a release proves nothing by it. A webhook about a hold counts only while the PaymentIntent is in `requires_capture`.

**Other answers of the same run, as evidence for SC-8 and ADR-0023:**

| Request | Answer |
| --- | --- |
| A second capture after a part capture | 400 `payment_intent_unexpected_state`, the intent attached |
| Release of a charged hold; a second release; capture of a released hold | The same |
| A capture above the hold | 400 `amount_too_large`; the hold stands |
| A declined card at the hold | 402 `card_error`, the intent in `requires_payment_method` |
| A refund that fails later | First `succeeded`; about a minute later `refund.failed`, without an idempotency key (G-COM-005-37) |

**Not proven by it:** anything on a connected account, because Connect was not switched on yet; and a card refused at the capture (Z-66).

## Amendment 2026-12-29: a second hold on the same card (SC-4, SC-6, SC-7; ADR-0023 RH-11; G-HO-013-H5-1)

**Status: in force for test money only, with the independent approval of the pull request that adds it; looked at again before live keys.** Recommended option taken under the part-owner's standing instruction; not a separate answer.

- **A port operation of its own, `replaceAuthorization`,** with its own key and its own subject, `AUTHORIZATION_REPLACEMENT`. A replacement can so never be read as a first hold or as a raise.
- **The card.** Fixora stores no card reference. Without another card, the adapter reads the old PaymentIntent and takes its `payment_method` and `customer`. The read moves nothing. When the old intent does not show them, nothing is sent (`PROVIDER_REJECTED`). With another card, the homeowner enters it as for a first hold.
- **The new PaymentIntent** is asked for as a first hold is (SC-2, SC-6): full amount, manual capture, off session, Fixora's id in the metadata.
- **A lost answer** is looked for as a first hold is: in the customer's whole list of PaymentIntents since the request. That is proof in both directions, which a raise does not have.
- **Evidence (sandbox, 2026-12-29, platform account, version `2026-10-28.endive`).** A card saved with a SetupIntent was held twice at the same time: 5000, then 6500, both `requires_capture`. The intent shows the card and the customer. The first was cancelled, the second stayed as it was, and 6500 was captured. A hold can be captured for 7.0 days. A card that is declined later answers 402 `card_error`, `card_declined`.
- **The same on the connected account (sandbox, same day).** Two holds of 5000 and 6500 stood at once; the first was freed, and the second was charged with a fee of 650. A cancelled hold still showed its card and its customer, and a new hold with that card was made.
- **A declined hold shows no card,** only its last error does. The card is read from the hold that stood, never from a declined one, and never from an error.
- **Not seen:** a hold that Stripe ended by itself after 7 days. Its documentation says that it is then cancelled too. When no card can be read, nothing is sent and the homeowner enters a card.
- **Evidence on a connected account (sandbox, 2026-12-29, active test account).** Status, customer, card entry and card; hold 5000; the raise refused before anything was sent; charge 4500 with a fee of 500; refund 900 with 100 of the fee returned; a release, and a second release answered as already ended; the release of the charged hold declined; the read by operation id after about 20 seconds. All as this ADR expects. With raises switched on, the hold itself is refused on the connected account too, so they stay withheld.
- **The webhook endpoint** is created with exactly the version `2026-11-18.endive`; with it, every subscribed type is read. The smoke run now uses that version and fails when a subscribed type is refused.

## Amendment 2026-12-29: a payout report always says whose account it came from (SC-5 "Echo", SC-6; G-COM-002-20, part 3)

**Status: in force for test money with the independent approval of the pull request that adds it.** It builds the design adopted on 2026-12-25 under the part-owner's standing instruction; not a separate answer. Nothing is switched on.

**Example.** A payout of $400 to Ali's company failed. Stripe then reports that $400 was paid to that company's bank, in a payout Fixora does not know, with no request number. Before, staff could send the $400 again. Now they must first find out what that payout was.

- **What is read.** For `payout.created`, `payout.paid`, `payout.failed` and `payout.canceled` the verifier passes on the event's account, also when the payout's metadata names no request. Nothing more of the event crosses.
- **What it does.** Only Commerce knows whose account it is. A report "made" or "paid" of that company, about a payout that nothing ties to a request, stops a retry, a start again and a repeat (Commerce specification, amendment of the same day). It never applies a report and moves nothing.
- **Whose payout it can be.** Fixora turns Stripe's own payout schedule off, so a payout Fixora did not ask for is somebody's act in the dashboard, or Stripe's own collection of a balance below zero. Both hold that company's repeated payouts until a person has looked.
- **Not covered.** A payout that Stripe never reports; a report that arrives after the repeated payout was sent; an account Fixora does not hold.

## Amendment 2026-12-29: a charge without a fee, and refusals without a request id (SC-3 items 3 and 5; SC-8)

**Status: in force for test money with the independent approval of the pull request that adds it.** Recorded under the delegated authority of the engineering lead; not a separate answer of the owner. Source: the first run of the port suite in Stripe's test mode (FIX-COM-006 plan, P2-10).

**A charge without a fee**

- **What the run showed.** Five refunds of charges that had no application fee were refused: HTTP 400, `invalid_request_error`, without a code. Each asked for the fee back. Refunds of the same kind of charge that did not ask for it were taken, and so was the smoke run's refund of a charge with a fee. Stripe's documentation does not state the rule. The second run of the same day asked for it directly and was refused the same way; refunds of a charge without a fee and of one taken with a fee of zero succeeded.
- **Why it matters.** `commerce.platform-fee` allows a rate of 0, and a small amount can round down to a fee of 0. Every refund of such a charge would have been refused.
- **The rule.** A capture sends no `application_fee_amount` when the fee is 0. Before a refund the adapter reads the charge once, and sets `refund_application_fee` only when the charge has a fee. The owner's decision is unchanged: where there is a fee, every refund returns it in proportion.
- **When that read fails.** The refund has not been sent, so an unclear read is `PROVIDER_UNAVAILABLE`, not `PROVIDER_OUTCOME_UNKNOWN`. A charge that does not say whether it has a fee is `PROVIDER_INVALID_RESPONSE`. A refused read keeps its own row of SC-8. The fee of a charge does not change, so a repeat under the same key sends the same request.
- **Rejected.** Sending the refund again without the option after a refusal: the same key with another body is an error at Stripe, and another key could refund twice. Passing the fee from Commerce: a port change for something the charge itself says.

**Refusals without a request id**

- **What the run showed.** A company Stripe does not know (`403`, `account_invalid`) and a wrong key (`401`) were kept as `PROVIDER_OUTCOME_UNKNOWN`. Both came without a request id, as the second run recorded.
- **The mapping does not change.** Without the id Fixora cannot prove that Stripe itself answered. For a call that changes something, "unclear" is then the safe answer (amendment of 2026-12-24).
- **What follows.** A withdrawn or wrong key does not show as `PROVIDER_REJECTED`. Whatever watches for a refused key must look at unclear answers too.

## Amendment 2026-12-31: until when Stripe keeps a hold (SC-6, SC-7; G-COM-006-1)

**Status: in force for test money, once its pull request has its independent approval.** The port's answer about a hold that stands has one more optional field, `holdEndsAt`. No call, event or key is new.

- **Where it comes from.** `payment_method_details.card.capture_before` of the hold's latest charge, which the existing read of a hold already returns. Stripe calls it the time after which the hold can no longer be charged. A value that is missing or not a time is "not known", never a guess.
- **What Stripe documents.** For a payment made online most cards are held for seven days; the shortest time is four days and 18 hours (Visa, started by the merchant). Fixora uses the shortest one only to tell staff in time when no time is named. It never says that a hold ended.
- **Seen in test mode on 2026-12-31:** the field came with a hold of a Visa test card, 168 hours after it was made. **Not seen:** a hold that Stripe ended by itself.
- **The event `payment_intent.canceled` with the reason `automatic` or `expired`** is still acknowledged only. The daily look finds such a hold.

## Amendment 2026-12-31: Staging makes company accounts in test mode (SC-10; P2-O4)

**Status: in force for Staging and test money with the independent approval of the pull request that adds it.** Recommended option taken under the part-owner's standing instruction of 2026-12-31; not a separate answer ([record](../01-business/founder-decisions/owner-decision-2026-12-31-staging-company-account-settings.md)).

- **What changes.** One value: `payeeOnboarding` in the row `staging` of `PAYMENT_ENVIRONMENTS`. Express dashboard, Stripe takes its card fee from the company, Stripe carries losses, country US. The addresses back are the payments page of the company app on Staging.
- **What stays.** Payouts and raising a hold are withheld everywhere. Development makes no company account. Production may select no provider, and `PRODUCTION_PAYEE_ONBOARDING` is `null`.
- **It does nothing yet.** `PAYMENT_PROVIDER` is `unselected` on Staging, so no port is composed.
- **Before a provider is selected on Staging:** a person checks in Stripe's settings that a company can neither change its payout schedule nor pay itself out.
- **Do not change the values while an onboarding call is unclear** (amendment about Accounts v2, "Never a second account").
- **For real money the question is asked again.** The written answers of Stripe and counsel (P2-O4) are still owed.
