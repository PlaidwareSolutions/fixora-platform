# Owner Decision 2026-12-01: Payment Provider (Stripe Connect) and the Platform Fee Percentage (15%)

| Record | |
| --- | --- |
| Date | 2026-12-01 (UTC) |
| Decided by | The owner, by two decision cards in the project thread |
| How reached | (1) OD-W6-17: at 20:23 UTC the owner chose **Stripe Connect** from the options on a decision card; the recommended option was based on the evidence table `payment-provider-evidence-2026-12.md` (four candidates, 14 criteria, sources read 2026-12-01). (2) OD-W6-05: at 20:24 UTC the owner set the platform fee percentage on a decision card: **15% of the job** |
| Related | `docs/execution/wave-6/founder-decisions-needed.md` (OD-W6-17, OD-W6-05); `docs/01-business/founder-decisions/payment-provider-evidence-2026-12.md`; `FD-11-merchant-of-record.md`; `founder-round-18.md` (the fee shape and the provider-selection process); `founder-round-34.md` (criteria 12 to 14); `docs/adr/ADR-0019-provider-call-idempotency.md`; FIX-COM-006 Part 2 (`docs/requirements/wave-6/FIX-COM-006.md`) |

## Decision

1. **OD-W6-17: the payment and payout provider is Stripe Connect.** Chosen from the evidence table. The choice is recorded as an ADR (the OD-W6-17 process, round 18), which engineering drafts with FIX-COM-006 Part 2 and the owner accepts.
2. **OD-W6-05: the platform fee is 15% of the job.** It is deducted from the contractor's share, and the contractor also absorbs the card processing fee (the shape decided in round 18 is unchanged).

## Options considered

1. OD-W6-17: the four candidates of the evidence table (Stripe Connect, Adyen for Platforms, PayPal multiparty, Finix). Chosen: Stripe Connect.
2. OD-W6-05: the percentage was offered on the card as a starting point. Chosen: 15%.

## Consequences (engineering reading)

- **The provider is chosen, not switched on.** Until the provider ADR is Accepted and the preconditions below hold, the OD-W6-17 placeholder stays in force in every deployable: the scripted fake only, no provider key in any environment, no webhook endpoint. Test money only (OD-W6-09).
- **Vendor confirmations stay open, as preconditions before live money.** The evidence table marks these as needing written confirmation from Stripe:
  - personal data stored in the US (the DPA allows transfers "on a global basis as necessary");
  - deletion of specific records during the term under the DPA (the DPA covers deletion only after termination);
  - incremental authorization on standard pricing for a home-services marketplace (the docs offer it "to users on IC+ pricing"; OD-W6-03 raises the hold on approved extra work).

  None blocks test-mode engineering; each blocks live money.
- **The 15% is the value of the first `commerce.platform-fee` policy version** (`feeRateBps: 1500`; the policy takes basis points, ADR-0018 M-10). No version is created or activated in code or migrations: entering, approving and activating the version stays an owner step in each environment (ADR-0010; FIX-COM-002 Part 1 plan D-11). Until then capture keeps refusing with `COMMERCE_POLICY_NOT_CONFIGURED`.
- **Notes on the 15%.**
  - It was offered as an unresearched starting point, not the result of a pricing study.
  - The owner can change it later with a new policy version; no code change is needed.

## Follow-ups

| Item | Owner | When |
| --- | --- | --- |
| ~~Accept the provider ADR drafted by FIX-COM-006 Part 2~~ Done 2026-12-01 (amendment below) | Owner | - |
| Create a Stripe test-mode account; add its test keys as environment secrets (never in the repository) | Owner, at engineering's cue | Before the adapter's sandbox run |
| Written confirmations from Stripe: US data storage, in-term deletion under the DPA, incremental authorization | Owner | Before live money |
| OD-W6-05 remainder: a minimum ticket | Owner | Before live money |
| OD-W6-05 remainder: any variation by trade or market | Owner | Before live money |
| Enter, approve and activate the `commerce.platform-fee` version (15%) per environment | Owner | When capture is exercised in that environment |
| Counsel and CPA questions OD-W6-10 to 14 (merchant of record, tax, disputes, retention) | Founder with counsel and a CPA | Before live money |

## Counsel status

Required before live money: the merchant-of-record and loss-allocation consequences of the chosen charge model (OD-W6-02, FD-11) and the DPA terms above go to counsel with the existing package (`counsel-cpa-package-2026-11-wave6.md`). Not required for test-mode engineering.

## Amendment 2026-12-01 (owner, two further decision cards)

1. **20:36 UTC: ADR-0021 accepted, with direct charges and an application fee** (`docs/adr/ADR-0021-stripe-connect-payments-adapter.md`, SC-2 option A). The contractor company's connected account carries the charge; Stripe takes its card fee from that account; Fixora's 15% is the application fee. Still open: a Stripe test-mode account and its keys as environment secrets; the vendor confirmations above; and, with Stripe and counsel, whether the contractor company is the merchant of record and who carries a negative connected-account balance.
2. **20:37 UTC: OD-W6-06, decided in part: the platform fee on a refund.** On a refund Fixora returns its 15% fee in proportion: a full refund returns all of it, a partial refund returns the same share. The rest of OD-W6-06 (when a homeowner may cancel and what is charged, when a refund is given, who may issue one, whether any refund is automatic, the payee's share on a refund after payout) stays open.

Consequences (engineering reading): the FIX-COM-006 Part 2 adapter sends every refund with Stripe's `refund_application_fee`, and Commerce records the fee Stripe reports as returned; the refusal of refunds that the draft ADR held until this was decided is withdrawn.
