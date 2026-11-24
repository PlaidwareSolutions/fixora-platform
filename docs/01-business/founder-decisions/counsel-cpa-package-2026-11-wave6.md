# Counsel and CPA Package: Payments Questions Before Real Money (Wave 6)

| Record | |
|---|---|
| Prepared | 2026-11-23 (first draft, founder round 18) |
| For | The founder's outside counsel and a certified public accountant (United States; pilot in Texas) |
| From | Fixora engineering, for the founder |
| Purpose | Get answers to five groups of questions (OD-W6-10 to OD-W6-14) before Fixora moves any real money |
| Status | Questions only. Nothing in this package is a legal, tax or accounting conclusion. The facts are Fixora's decisions and plans as recorded; the options listed are business and engineering options, not advice |

## How to read this package

Each section has the same parts: the question in plain terms, what Fixora does until it is answered, the questions for counsel or the CPA, and what waits for the answer. The earlier counsel brief (`counsel-brief-2026-11.md`) and its licensing annex stand; this package adds the payment questions. Engineering suggests answering the five groups together because they share the same facts. That is a cost suggestion, not a legal view.

## The facts you need

1. **What Fixora is.** A home-services marketplace that connects homeowners with licensed, insured contractors and their technicians. A homeowner describes a problem (optionally with video), books a visit, a technician confirms the work on site, and the homeowner approves the scope and any extra work in the app.
2. **Where.** The pilot is a six-community cluster around Richmond, Texas (Fort Bend County): Aliana, Old Orchard, Windsor Estates, Shiloh Lake Estates (ZIP 77407), Harvest Green and Pecan Grove (ZIP 77406). The service area is ZIP codes 77406 and 77407 (founder decision FD-01).
3. **Who sells (founder decision FD-11, 2026-11-23, at option level).** The contractor is the seller of the repair to the homeowner. A payment provider (not yet chosen) splits each payment: the contractor's share goes to the contractor, and Fixora takes a platform fee. Fixora is not intended to be the seller of the repair.
4. **Who is paid.** The payee is the contractor company, not the individual technician. A sole proprietor is a one-person company in Fixora's records. How the contractor pays its own technicians is outside Fixora.
5. **Fixora's fee (shape only).** The fee is a percentage of the job, deducted from what the contractor receives; the contractor absorbs the card processing fee out of its share. The percentage is not decided.
6. **The price.** The technician enters the price (for example labour and parts) in the confirmed job scope on site; the homeowner approves that exact price in the app. Any extra work is a new version with its own price, approved by the homeowner before it starts. Earlier AI-assisted estimates are never shown as a price.
7. **When the card is used.** The homeowner's card is authorized (held) when the technician confirms the job on site; the hold is increased when the homeowner approves extra work. During the internal alpha a named Fixora staff member triggers the charge; later the charge is planned to follow the homeowner's sign-off or a review period the founder will name.
8. **Card data.** Fixora intends card entry to happen on the payment provider's own pages or fields so card numbers never reach Fixora's systems. Fixora stores provider references only, no card numbers, bank account numbers or tax identifiers.
9. **Today.** No real money moves. Development and Staging use the provider's test mode only, with test cards and test payees; real money waits for the Production environment, planned for a later release with a controlled paid pilot. No payment provider has been chosen; selection follows an evidence table of criteria.
10. **Records.** Fixora keeps immutable records of payments, holds, charges, refunds, fees, payouts, disputes and reconciliation against the provider. Fixora's retention decision (FD-14) says records that law or finance require (payments, audit, claims) are kept with personal data removed where possible, for their own retention period, which is not yet set.

## Summary

| # | ID | Question | What waits |
|---|---|---|---|
| 1 | OD-W6-10 | Sales tax on the repair, parts and Fixora's fee | Any real charge |
| 2 | OD-W6-11 | Payee identity checks and payout tax reporting | Any real payout |
| 3 | OD-W6-12 | Customer payment terms, consents, refund and cancellation wording, receipts; contractor agreement money terms | Real homeowners reaching the payment screen |
| 4 | OD-W6-13 | Disputes and chargebacks, and what evidence Fixora may send | Any real dispute |
| 5 | OD-W6-14 | Retention of payment, tax and claims records, and account deletion | Any expiry or deletion of those records |

## 1. OD-W6-10: Sales tax

### The question

Under the flow above, is sales or use tax due on any part of a home-repair job in the pilot area (labour, parts, trip or service fees) or on Fixora's platform fee, and who must calculate, collect, report and remit it?

### What Fixora does until answered

No tax line exists on any charge, and no real charge is made.

### Questions for counsel and the CPA

1. Which parts of a typical repair job (labour, parts installed, diagnostic or trip fee) are taxable in the pilot area, and does the answer depend on the trade or type of work?
2. With the contractor as seller and Fixora taking a platform fee through a provider's split payment, who is responsible for collecting and remitting tax on the repair: the contractor, Fixora, or the provider? Does any marketplace-facilitator rule apply to Fixora?
3. Is Fixora's platform fee itself taxable, and to whom is it charged for tax purposes?
4. Must the tax be shown as a separate line on the homeowner's charge or receipt?
5. Does Fixora need any registration or permit before the paid pilot?

### What it blocks

Any real charge. The build does not wait for it.

## 2. OD-W6-11: Payee identity and payout tax reporting

### The question

What must be collected and verified about a contractor company before Fixora (through the provider) pays it, and what information returns follow from those payouts?

### What Fixora does until answered

No real payee and no real payout. Fixora stores no tax identifier; engineering prefers that the provider collects and holds payee identity and tax documents, with Fixora keeping references only.

### Questions for counsel and the CPA

1. What identity and tax information must be collected from a contractor company before payout, and may the payment provider collect and hold it on Fixora's behalf?
2. Which information returns, if any, arise from payouts to contractor companies under this flow, and who files them: Fixora, the provider, or neither?
3. Does anything change for a sole proprietor (a one-person company in Fixora's records)?
4. Does the contractor classification question already with counsel (FD-05) change any of these answers?

### What it blocks

Any real payout.

## 3. OD-W6-12: Customer payment terms, consents, wording and receipts

### The question

What must the homeowner see and agree to before the card hold, when extra work raises the hold, and at the charge; what must the refund and cancellation terms say; what must a receipt contain and when; and what must the contractor agreement say about money?

### What Fixora does until answered

All payment wording is held as server text marked "not for release" and shown only in Development and Staging. No receipt is sent (email and messaging come in a later release).

### Questions for counsel

1. What consent and disclosure must precede a card hold, a hold increase after approved extra work, and the final charge, given the contractor is the seller and Fixora takes a fee?
2. Must the homeowner be told that the contractor is the seller and that Fixora takes a fee, and how?
3. What must refund and cancellation terms cover before the founder sets the rules (the rules themselves are not decided)?
4. What must a receipt contain, who issues it (the contractor as seller, Fixora, or the provider), and within what time?
5. What money terms must the contractor agreement add to the interim agreement (`contractor-agreement-interim-2026-11.md`): the fee, the processing fee absorbed by the contractor, refunds and chargebacks, payout timing?

### What it blocks

Real homeowners reaching the payment screen.

## 4. OD-W6-13: Disputes and chargebacks

### The question

When a homeowner disputes a charge with their bank, who responds, who bears the loss, and what evidence may be sent to the provider to contest it?

### What Fixora does until answered

Disputes are recorded from the provider and surfaced to a person; no evidence leaves Fixora automatically.

### Questions for counsel

1. With the contractor as seller, who is the party to a chargeback and who bears a lost dispute? Can that be allocated by contract with the contractor?
2. May Fixora send service evidence (photos and video taken during the job, the homeowner's approval of the scope and price, sign-in records) to the provider to contest a dispute, given the separate media consents Fixora collects (FD-14)?
3. If a refund or chargeback happens after the contractor has been paid, may Fixora recover the amount from the contractor's later payouts, and what must the agreement say?

### What it blocks

Any real dispute response; any recovery from a payee.

## 5. OD-W6-14: Retention of payment, tax and claims records, and account deletion

### The question

How long must Fixora keep payment, refund, payout, dispute, reconciliation, tax and claims records, and what may happen to them when a homeowner or contractor deletes their account?

### What Fixora does until answered

Every such record is kept and nothing is purged. Payment records hold internal identifiers and provider references only, so deleting a person's account leaves them in place without rewriting them.

### Questions for counsel and the CPA

1. The minimum (and any maximum) retention period for each record type: payment holds and charges, refunds, payouts, disputes, reconciliation items, fee records, claims evidence.
2. Whether a deletion request may remove the link between a person and those records while the records stay, as Fixora does for audit records.
3. Whether a legal or claim hold must stop deletion of these records, and who may place one (the earlier brief's question 4 applies).

### What it blocks

Any expiry or deletion of these records.

## Sources

- `docs/01-business/founder-decisions/founder-round-18.md` (the decisions of 2026-11-23)
- `docs/01-business/founder-decisions/FD-11-merchant-of-record.md`
- `docs/01-business/founder-decisions/FD-01-launch-corridor.md`, `FD-14-retention-consent.md`
- `docs/execution/wave-6/founder-decisions-needed.md` (OD-W6-10 to 14)
- `docs/01-business/master-business-plan.md` sections 6.4, 8.11 and 16
- `docs/01-business/founder-decisions/counsel-brief-2026-11.md`
