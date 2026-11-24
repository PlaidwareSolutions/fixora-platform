# FD-11 Merchant of Record and Payment Flow

| Record | |
|---|---|
| ID | FD-11 |
| Register timing | Required before payment design (`master-business-plan.md` section 16) |
| Decided | 2026-11-23, at option level |
| Decided by | Founder (Nawaz) |
| How | Founder decision interview, round 18 (`founder-round-18.md`), question OD-W6-02 of `docs/execution/wave-6/founder-decisions-needed.md`: each question gave the background, the options and their engineering consequences; the founder chose one option |
| Status | DECIDED at option level. The legal, tax and terms consequences are open with counsel and a CPA (OD-W6-10 to 14) |

## Background

Business plan section 6.4: "the founders [must] decide the commercial model and merchant-of-record treatment before implementation ... This decision affects accounting, terms, refunds, tax, chargebacks and payout design." The Architecture Constitution (section 15 rule 8, section 33) forbids implementation from inventing it. Engineering offered three options (Fixora as seller of record; the contractor as seller with Fixora taking a platform fee through the payment provider; the contractor billing the homeowner directly) and two payee choices (the contractor company or the individual technician), and gave no recommendation on the choice.

## Decision

1. **Seller.** The contractor sells the repair to the homeowner. The payment provider splits the payment and Fixora takes a platform fee ("Contractor sells, Fixora fee"; option B of OD-W6-02).
2. **Payee.** The payee is the contractor company, not the individual technician.

## Options considered

| Item | Options offered | Chosen |
|---|---|---|
| 1 | A. Fixora sells and pays the contractor its share. B. The contractor sells; the provider splits the payment and Fixora takes a platform fee. C. The contractor bills the homeowner directly; Fixora invoices the contractor a fee | B |
| 2 | The contractor company; the individual technician | The contractor company |

## Consequences (engineering readings, marked as such)

- Commerce records each charge as the contractor's sale with Fixora's platform fee, and pays out to the contractor company (FIX-COM-001 to 005). The schema's meaning of `PlatformFee`, `TechnicianAmount` and `Payout` follows this; columns stay neutral on who carries a loss.
- The provider must support splitting a payment between a connected payee and a platform fee; this is criterion 1 of the provider evidence table (OD-W6-17).
- A payee company needs a provider account; payee onboarding in Wave 6 is a person starting the provider's hosted onboarding for test payees (OD-W6-21, lead-adopted), and Supply's manual `PAYMENT_PENDING` confirmation stays.
- A payee of "contractor company" fits the merged Supply model (a sole proprietor is a one-person organization, OD-W3-07) without change. Technicians see their own jobs' payout status, not amounts (OD-W6-20, lead-adopted).
- The fee shape decided in the same round (OD-W6-05: a percentage of the job deducted from what the contractor receives, the contractor absorbing the card processing fee) builds on this flow; the percentage is open (FD-12).

## Follow-ups

| # | Item | Owner | Needed |
|---|---|---|---|
| F-1 | Sales tax on services, parts and the fee under this flow (OD-W6-10) | Counsel with a CPA | Before real money (Wave 11) |
| F-2 | Payee identity checks and payout tax reporting (OD-W6-11) | Counsel with a CPA | Before real payouts |
| F-3 | Customer payment terms, consent, refund and cancellation wording, receipts; contractor agreement money terms (OD-W6-12) | Counsel | Before FIX-HO-013 reaches real people |
| F-4 | Disputes and chargebacks, and what evidence may be sent (OD-W6-13) | Counsel | Before real money |
| F-5 | Retention of payment, tax and claims records (OD-W6-14; FD-14 F-3) | Counsel with a CPA | Before real money |
| F-6 | Who carries chargeback and refund losses, and recovery of a refund after payout | Founder with counsel | Before real money |

The questions are in `counsel-cpa-package-2026-11-wave6.md`.

## Counsel status

Required before the decision is relied on with real money. The merchant-of-record legal consequences, tax and terms go to counsel and a CPA; no legal or tax conclusion is drawn in this record. Wave 6 moves test money only (OD-W6-09).
