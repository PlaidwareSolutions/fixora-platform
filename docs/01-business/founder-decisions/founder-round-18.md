# Founder Round 18: Wave 6 Opened; Merchant of Record Decided at Option Level; Test Money Only

| Record | |
| --- | --- |
| Date | 2026-11-23 (evening, US Central; 2026-11-24 UTC) |
| Decided by | The owner (founder decision interview in chat, round 18; eight questions) |
| Related | The Wave 6 planning package (`docs/execution/wave-6/`), OD-W6-01 to OD-W6-25, FD-11 (record `FD-11-merchant-of-record.md`), FD-12 (fee shape only), FD-10 (not decided), OD-W5-04 (amended in part), corrections W6-C1 to W6-C8 |

The owner held the Wave 6 round on the planning package of branch `docs/wave-6-plan`. The round opens Wave 6. Every value the register marks as the founder's (the fee percentage, windows, periods, lists, thresholds, wording) remains undecided; each decision below fixes the rule, not the numbers, and counsel and CPA answers still gate real money.

## Wave 6 is open

- **OD-W6-01, approved in full**: the sequence, the outline, the lanes, the entry gates and corrections W6-C1 to W6-C8, including both new rows. The two rows take the next free ids of the catalog's numbering: **FIX-COM-006** "Payments: provider port, scripted fake and webhook ingress" (W6-C3) and **FIX-SVC-006** "Service Execution: price on the technician-confirmed scope version" (W6-C4), both Wave 6. W6-C1 to W6-C4 applied to the catalog (`.md` and `.yaml`) the same day: 229 rows (227 before), 14 in Wave 6 (12 before). W6-C5 and W6-C7 recorded; the specification amendments (W6-C8) land as dated notes with wording closed at planning. The sequence is APPROVED (`docs/execution/wave-6/execution-sequence.md`, now 14 positions) and the 14 drafts in `docs/requirements/wave-6/` are READY.
- **Early start.** The first two Wave 6 requirements, FIX-COM-001 (Commerce schema) and FIX-COM-003 (state machines), may start now alongside Wave 5, after the money-representation decision record (OD-W6-23) is drafted and accepted by the founder. That ADR is the next step and gates FIX-COM-001. Wave 5 keeps priority. No other early start is approved.

## The founder's answers

1. **OD-W6-09 (with 01): test money only.** Wave 6 runs on test money only in Development and Staging; real money waits for Production in Wave 11. W6-C5 follows: the "controlled paid pilot" half of the Phase H exit gate is Wave 11 evidence.
2. **OD-W6-02 / FD-11: "Contractor sells, Fixora fee".** The contractor is the seller; the payment provider splits the payment and Fixora takes a platform fee. The payee is the contractor company, not the individual technician. Recorded as FD-11, decided at option level (`FD-11-merchant-of-record.md`). Tax, terms and the merchant-of-record legal consequences go to counsel and a CPA; OD-W6-10 to 14 stay open.
3. **OD-W6-03: hold on site, staff charges.** The card is held when the technician confirms the job on site; the hold rises when extra work is approved; for the alpha a named staff member presses charge. Later the charge moves to after homeowner sign-off or a review period the founder names; the period is not decided.
4. **OD-W6-04: option A.** The technician enters the price in the confirmed job scope and the homeowner approves that exact price. This lifts the Wave 5 no-figures rule (OD-W5-04) only for technician-confirmed prices, never for the AI estimate. W6-C4 is approved (FIX-SVC-006).
5. **OD-W6-08: staff script now, screen before real money.** A named engineer uses the audited staff script, test money only, with a two-factor sign-in within 15 minutes, a reason and an audit record for every money action; a small Operations payment screen is built before any real money moves.
6. **OD-W6-05: the fee shape.** Fixora's fee is a percentage of the job, deducted from what the contractor receives; the contractor absorbs the card processing fee out of their share. The percentage itself is not decided (FD-12 number open): it is a policy value set later, and until then the fee fails closed.
7. **OD-W6-17 and OD-W6-10 to 14.** The provider is chosen from an evidence table against the criteria; the process is approved and no provider is chosen. One package of tax, terms, dispute and record-keeping questions is drafted by engineering (`counsel-cpa-package-2026-11-wave6.md`) and sent by the founder to counsel and a CPA now; the answers are open.
8. **OD-W6-01**: the package approved in full with both new rows (recorded above, "Wave 6 is open").

## Lead-adopted under the owner's standing delegation (2026-11-03)

Not founder decisions: the lead adopted the recommended option of each product-mechanics question of group (d), and the founder may overrule any of them.

- **OD-W6-18** option A: only the homeowner who created the service request authorizes payment, with a recent sign-in under ADR-0014; the payment method is used for that job only.
- **OD-W6-19** option A: server-confirmed payment status in plain words, amounts shown once prices exist (OD-W6-04), in-app only with a person as the backstop; no email receipt.
- **OD-W6-20** option A: contractor administrators see their own organization's payout amounts and statuses, exportable as CSV; with the payee the contractor company, technicians see their own jobs' payout status only.
- **OD-W6-21** option A: in test mode a person starts the provider's hosted onboarding for each test payee; Supply's manual `PAYMENT_PENDING` confirmation stays; no client screen.
- **OD-W6-22** option A: fraud signals are recorded from a closed list of kinds and never acted on.
- **OD-W6-25** option A: scheduled reconciliation plus a run on any unknown outcome; every mismatch reaches a person; nothing is corrected automatically.

## Still open (fail-closed placeholders stand)

OD-W6-06 (cancellation and refund rules), OD-W6-07 (review window and payout release; FD-10), OD-W6-15 (complaints), OD-W6-16 (claims and remediation), OD-W6-23 (money-representation ADR, next step), OD-W6-24 (provider-call ADR), the provider pick (OD-W6-17), the counsel and CPA answers (OD-W6-10 to 14), the fee percentage and minimum ticket (FD-12), who carries chargeback and refund losses, and whether a second person confirms a money action.
