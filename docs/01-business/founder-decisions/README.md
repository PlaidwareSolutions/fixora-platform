# Founder Decision Records

This folder records the founder decisions of the Founder Decision Register (`docs/01-business/master-business-plan.md` section 16). The register lists the decisions and their timing; a record here states what was decided. Under the CLAUDE.md authority order a recorded founder decision ranks first, above the Architecture Constitution, so a lower-level source that disagrees with a record is corrected, not followed.

| ID | Decision | Decided | Record | Counsel review |
|---|---|---|---|---|
| FD-01 | Launch corridor and initial communities | 2026-11-01 | [FD-01-launch-corridor.md](FD-01-launch-corridor.md) | Not required; sales tax obligations to an advisor |
| FD-11 | Merchant of record and payment flow, at option level (the contractor sells, Fixora takes a platform fee; the payee is the contractor company) | 2026-11-23 (round 18) | [FD-11-merchant-of-record.md](FD-11-merchant-of-record.md) | Required before real money; questions in `counsel-cpa-package-2026-11-wave6.md` |
| FD-13 | Warranty and insurance advisory language | 2026-11-23, rule level only (founder round 19) | [FD-13-warranty-insurance-language.md](FD-13-warranty-insurance-language.md) | Required before release: counsel approves the wording before real users |
| FD-14 | Data retention, deletion and media consent | 2026-11-01; amended 2026-11-02 (a fifth consent, for the waitlist) | [FD-14-retention-consent.md](FD-14-retention-consent.md) | Recommended before beta; checklist in the record |
| OD-HO-001-04 | Identity provider (Stytch), sign-in methods, MFA, recent sign-in and session rules (with Z-7, OD-ID-002-02/-03/-04) | 2026-11-02/03 | [OD-HO-001-04-identity-provider.md](OD-HO-001-04-identity-provider.md) | Counsel brief question 1.4 applies (deletion at the provider) |
| OD-W6-17, OD-W6-05 | Payment and payout provider: Stripe Connect; platform fee 15% of the job (deducted from the contractor's share; the contractor absorbs the card fee) | 2026-12-01 (owner, decision cards) | [owner-decision-2026-12-01-payment-provider-and-platform-fee.md](owner-decision-2026-12-01-payment-provider-and-platform-fee.md) | Required before live money (merchant of record, loss allocation, DPA terms) |
| OD-COM-003-03 (payout retry), OD-W6-13, G-COM-002-7, fee above the payee share | A staff member retries a failed payout with a reason; staff handle each dispute and no evidence is sent automatically; staff start the provider's onboarding for each contractor company; staff decide each case where the card fee reaches the payee share | 2026-12-02 (owner, decision cards) | [owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md](owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md) | Counsel's answer on dispute evidence and a contractor onboarding screen before real money |
| Wave 12 | Label reading and voice input for homeowners and technicians join the plan as Wave 12 | 2026-12-23 (owner, project chat) | [owner-decision-2026-12-23-label-reading-and-voice-input.md](owner-decision-2026-12-23-label-reading-and-voice-input.md) | Needed before real users: voice consent and technicians' photos in a customer's home |
| OD-W6-21, OD-W6-05 (minimum price), OD-SVC-002-02 | Contractors start their bank sign-up from the contractor app, on Stripe's page; a quote below the minimum job price is blocked (amount open); three job results, chosen by the technician | 2026-12-24 (a part-owner, question cards) | [owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md](owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md) | None needed for these choices |
| G-COM-002-10, OD-COM-002-03, disputes (while testing) | Staff may ask the provider about a payout it never reported on (ADR-0019 amendment); staff may charge or refund their own company's jobs for now; staff handle each dispute and both results are testable | 2026-12-24 (a part-owner, question cards) | [owner-decision-2026-12-24-payment-testing-rules.md](owner-decision-2026-12-24-payment-testing-rules.md) | Needed before real money: dispute losses, evidence and homeowner wording |
| G-OPSW-008-4 | Staff charge, refund or pay straight from the payment, with a two-step sign-in within 15 minutes, a reason and an audit record; not through a case | 2026-12-24 (a part-owner, question card) | [owner-decision-2026-12-24-staff-money-actions.md](owner-decision-2026-12-24-staff-money-actions.md) | Not asked; test money only |
| OD-W6-14 (one table only) | The codes saved for each charge, refund or payout request are deleted after 30 days; the payment, refund and payout records are kept | 2026-12-24 (a part-owner, question card) | [owner-decision-2026-12-24-payment-operation-keys-30-days.md](owner-decision-2026-12-24-payment-operation-keys-30-days.md) | None needed for this choice; every other Commerce period still waits for counsel |
| OD-COM-003-03 (a declined refund) | Staff may send a declined refund again, same amount, with a reason; the first one is marked as failed; test money only | 2026-12-24 (lead-adopted under a part-owner's standing instruction; not a separate answer) | [owner-decision-2026-12-24-declined-refund-retry.md](owner-decision-2026-12-24-declined-refund-retry.md) | None needed for test money |
| G-PROD-005-1 (the limit) | A finished background job may keep an account id for at most 30 days, the same as sent events; the worker enforces it every hour | 2026-12-24 (a part-owner, their own answer) | [owner-decision-2026-12-24-finished-jobs-30-days.md](owner-decision-2026-12-24-finished-jobs-30-days.md) | None needed for this choice; counsel may shorten it |

## Record format

Each record carries:

1. **Identity.** ID, title, date decided, decided by, how the decision was reached.
2. **Decision.** Numbered statements, each a choice the founder made. Nothing in this section is an engineering inference.
3. **Options considered.** For each statement, the options that were offered and the one chosen, so the reasoning can be revisited.
4. **Consequences.** What the decision means for the requirements and specifications, by requirement ID. These are engineering readings of the decision and are marked as such.
5. **Follow-ups.** What the decision leaves open, who owns it and when it is needed.
6. **Counsel status.** Whether legal, tax or insurance review is needed before the decision is relied on in production.

A record changes only by a later founder decision. A superseding change adds a dated amendment at the end of the record and does not rewrite the original statement.
