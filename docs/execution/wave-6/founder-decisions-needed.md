# FIXORA

# Founder Decisions Needed for Wave 6

**Status:** Decided in part. Founder round 18 (2026-11-23) decided OD-W6-01, 02 (option level), 03, 04, 05 (shape), 08 and 09, approved the provider-selection process (17) and sent OD-W6-10 to 14 to counsel and a CPA (`docs/01-business/founder-decisions/founder-round-18.md`); the lead adopted 18 to 22 and 25 under the owner's standing delegation; the wave is open. ADR-0018 (OD-W6-23) was accepted by the owner on 2026-11-24. ADR-0019 (OD-W6-24, drafted by FIX-COM-006) was accepted by the owner on 2026-11-25 with PC-5a option B (a person confirms). Founder round 25 (2026-11-28) decided OD-RISK-009-03 and OD-RISK-009-04, recorded the decision on OD-COM-004-01, and gave an interim ruling on OD-W6-15 and OD-W6-16 (status unchanged). On 2026-12-01 the owner chose Stripe Connect for OD-W6-17 and accepted its ADR, ADR-0021 (direct charges with an application fee; three vendor confirmations and the merchant-of-record and negative-balance questions stay open before live money), set OD-W6-05's percentage at 15% (no policy version activated; minimum ticket and trade or market variation open), and decided OD-W6-06 in part (a refund returns Fixora's fee in proportion). Still open: the rest of OD-W6-06, OD-W6-07 option B, 15 and 16, the vendor confirmations, the counsel and CPA answers, and every value marked the founder's (fee percentage, windows, periods, lists, thresholds), each with its fail-closed placeholder. The options and recommendations stay below as the record.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number, rule value, wording and vendor is the founder's (with counsel, a CPA or the broker where named); each decision has options, a recommendation where engineering can responsibly give one, and a fail-closed placeholder. Where engineering gives no recommendation it says so and why. Statements about how payment providers behave are questions to confirm in writing with the provider chosen, not facts asserted here.

## 1. What the founder must decide (needs-owner summary)

Wave 6 differs from Waves 2 to 5: its central design facts (merchant of record, money flow, price, fees, refunds, payout timing, tax, the provider) are founder, counsel and vendor decisions that the Constitution forbids engineering to invent (section 15 rule 8, section 33). The package is built so the domain can be built and proved in provider test mode with every such value a fail-closed placeholder.

**Blocks the first requirement (FIX-COM-001, the schema), four items:**

1. **Approve the sequence and outline** (`execution-sequence.md`, `outline.md`) with **OD-W6-01**, the catalog corrections W6-C1 to W6-C8 and the specification amendments.
2. **OD-W6-09**, no real money moves in Wave 6 (test mode only; the paid-pilot half of the exit gate is Wave 11).
3. **OD-W6-02**, the merchant of record, the money flow and who the payee is (FD-11): it decides what the fee, technician amount and payout tables mean.
4. **OD-W6-23**, the money representation ADR (engineering drafts; the owner accepts).

**Blocks a later step, not the start:**

5. **OD-W6-03** (when payment is authorized, adjusted and captured) before FIX-COM-003 is planned; **OD-W6-04** (where the price comes from) and **OD-W6-24** (the provider-call ADR) before FIX-COM-002 is planned for build.
6. **OD-W6-08**, the interim fallback and who may move money: before FIX-COM-005.
7. **OD-W6-17**, the provider: **decided 2026-12-01, Stripe Connect**; ADR-0021 accepted the same day (three vendor confirmations before live money). Earlier text: its selection process starts now, the pick is needed only before W6-C3 Part 2 and FIX-VS-007 Part 2 (Staging in test mode). Lane A to the clients runs on the scripted fake.
8. **OD-W6-15** and **OD-W6-16** (complaints, claims) before FIX-RISK-008 and 009 are planned for build; each has a staff-only placeholder.

**Blocks no build (placeholders stand):** OD-RISK-008-01 to 03 and G-RISK-008-1 (raised by FIX-RISK-008: free text on a complaint, step content and other arrows, retention of complaint records, party ids), OD-RISK-011-01 (raised by FIX-RISK-011: a fraud signal that needs a threshold), OD-W6-05, 06, 07 (fee, refund and payout values), 10 to 14 (counsel and CPA), 18 to 22 and 25 (product mechanics), and OD-COM-003-01 to 03 (raised by FIX-COM-003: a full refund in one step, a scope change that does not raise the hold, the states without an exit), OD-COM-002-01 to 04 (raised by FIX-COM-002: who creates the payment, a refund's reason, whether a payee-company member may capture or refund, whether one person may close a payout conflict and then retry) OD-COM-004-01 (raised by the FIX-COM-004 review: may a payment be created, held or raised after completion or close; **decided 2026-11-28**: allowed until closed), the lead items G-COM-004-1 to 8 (raised by FIX-COM-004: a cancelled work order's payment and hold (part a built), whether an eligibility block holds a payout, facts published before the consumers existed, an in-flight call read as unknown (built by Part 3), an item's fixed kind, held and kept webhook facts that reach no person before the Part 3 sweep (built by Part 3), a dispute webhook that cannot tell an opening from a resolution, an unknown item a webhook settled that stays open), G-COM-004-9 and 10 (raised by FIX-COM-004 Part 3: a webhook fact with no payment reaches a person only as a record; at most three automated reads of an unknown call), G-COM-005-1 (raised by FIX-COM-005 Part 1: a capture records no reason), G-COM-006-1 to 3 (raised by FIX-COM-006 Part 2: a hold that lapses before capture; the Stripe receipt-marker window, adopted; a verified event the verifier cannot map is retried by Stripe and reaches no person), and the lead items G-COM-002-1 to 4 (no command creates the payment entry; an authorization not sent cannot be asked again; applied answers are not audited or published until FIX-COM-004; an unresolved intent with no item is invisible until FIX-COM-004's sweep, which must exist before any provider is composed), G-COM-002-6 to 8 (raised by FIX-COM-002 Part 3: no payout is created; no command records a payee's provider reference; a later payout fact reaches a person only, a precondition before any payout provider is composed), and OD-SVC-006-02 and 03 (raised by FIX-SVC-006; both **decided 2026-11-25**, section 2: the price is optional until the price screen exists, and only the request's creator sees it; OD-SVC-006-01 was withdrawn as decided by W6-C4). Each value is needed before real money, never before code, and nothing is switched on until it is answered.

**Suggested interview order (round 1, the questions that unblock the most):** (1) OD-W6-01 with OD-W6-09; (2) OD-W6-02; (3) OD-W6-03; (4) OD-W6-04; (5) OD-W6-08; (6) OD-W6-17 (start the evidence table); (7) send OD-W6-10 to 14 to counsel and a CPA as one package; (8) OD-W6-05 (fee shape only). Round 2 before FIX-COM-002 is planned: OD-W6-06, 07, 18 to 22, 25 (product mechanics auto-adoptable under the owner's standing rule where the recommendation is clear, except where money moves). Round 3 before any real money (Wave 11): every value, the counsel and CPA returns, the signed provider terms.

Carried from earlier waves and relevant here (references only, section 3): OD-W2-06 (no estimate figures), OD-W3-05 and W3-C5 (`PAYMENT_PENDING` manual confirmation), OD-W4-08 (booking terms), OD-W4-10 remainder (cancellation and no-show), OD-W5-04 (no amount in Wave 5), OD-W5-05 (who approves), OD-W5-09 (sign-off by a person), W5-C6 (payment-adjustment half), FD-05, FD-07, FD-09, FD-13, FD-14 F-3.

## 2. Register

### (a) Founder and commercial decisions

### OD-W6-01 Catalog corrections W6-C1 to W6-C8 and the specification amendments (owner (catalog change; precedent OD-W5-01, OD-W4-13))

**Decided 2026-11-23 (founder, round 18): option A, approved in full.** The order, the lanes, the entry gates and corrections W6-C1 to W6-C8, including both new rows: the payments provider port row is FIX-COM-006 (W6-C3) and the price-on-confirmed-scope row is FIX-SVC-006 (W6-C4). W6-C1 to W6-C4 applied to the catalog the same day (229 rows, 14 in Wave 6); W6-C5 and W6-C7 recorded; the specification amendments (W6-C8) land as dated notes with wording closed at planning. Early start approved for FIX-COM-001 and FIX-COM-003 only, alongside Wave 5, after the money-representation ADR (OD-W6-23) is accepted; Wave 5 keeps priority.

- **Question.** May the 12 Wave 6 catalog rows carry the real dependencies of outline section 2, may the catalog gain the payments port row (W6-C3) and, if OD-W6-04 chooses it, the price-of-record row (W6-C4), may the claims cycle be reversed (W6-C2), may the paid-pilot half of the exit gate be Wave 11 evidence (W6-C5), may memberships be recorded as out of the wave (W6-C7), and may the Commerce, Trust & Risk, Supply, Service Execution and Data Architecture specifications be amended at planning (outline section 9)?
- **Why.** Ten of twelve rows have missing or wrong dependencies; no row carries the provider boundary; one pair is circular.
- **Blocks.** Opening the wave; FIX-COM-001.
- **Options.** (A) Approve W6-C1 to W6-C8 as proposed; amendments recorded as dated notes with wording closed at planning; new row ids assigned on approval. (B) Approve the dependency corrections (W6-C1, W6-C2) only and decide the new rows with OD-W6-04 and OD-W6-17. (C) Keep the catalog as it is and treat the outline as advisory.
- **Recommendation.** A, as OD-W5-01 settled the same shape. W6-C4 is conditional on OD-W6-04.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; no specification is amended; no new row exists.

### OD-W6-02 Merchant of record, money flow and the payee (FD-11; founder with counsel and a CPA)

**Decided at option level 2026-11-23 (founder, round 18): option B, payee the contractor company.** The contractor is the seller; the payment provider splits the payment and Fixora takes a platform fee. The payee is the contractor company, not the individual technician. Record: `docs/01-business/founder-decisions/FD-11-merchant-of-record.md`. The tax, terms and merchant-of-record legal consequences go to counsel and a CPA (OD-W6-10 to 14 stay open); who carries chargeback and refund losses and recovery after payout are not decided.

- **Question.** Who sells the repair to the homeowner and appears on the homeowner's card statement: Fixora, or the contractor with Fixora as a platform? Through whose provider account does the money pass, and who is paid out: the contractor organization (which then pays its technicians) or the individual technician? Sub-questions: who carries chargeback and refund losses; whether a refund after a payout is recovered from the payee.
- **Why.** Business plan section 6.4: this "affects accounting, terms, refunds, tax, chargebacks and payout design". It decides what `PlatformFee`, `TechnicianAmount` and `Payout` mean, which provider products qualify (OD-W6-17), what the technician may see (OD-W6-20) and which tax questions arise (OD-W6-10, 11). Supply's organization model (a sole proprietor is a one-person organization, OD-W3-07) and FD-05 (contractor classification) bear on the payee.
- **Blocks.** FIX-COM-001 (table meaning), FIX-COM-002, the provider criteria, FIX-TECH-013, FIX-CON-010, every counsel and CPA question.
- **Options.**

| Option | Engineering consequence (no legal or tax conclusion is drawn) |
| --- | --- |
| A. Fixora is the seller of record: it charges the homeowner the full amount and pays the contractor its share | Commerce holds the full charge, fee and payout; Fixora's provider account carries the chargebacks; payouts are transfers to payee accounts |
| B. The contractor is the seller of record; Fixora collects through a marketplace (platform) facility of its provider and keeps a platform fee | Commerce records the charge on the contractor's behalf; provider must support connected payee accounts; payee onboarding is a prerequisite to the first charge, not only to payout |
| C. The contractor bills the homeowner directly; Fixora invoices the contractor a fee | Most Commerce entities are unused for the homeowner flow; FIX-HO-013 shrinks to status; Phase H's journey does not hold as written |

For each: payee = contractor organization, or payee = technician.

- **Recommendation.** None on the choice: it is commercial, legal and tax. Engineering asks that the option-level answer come first, because the schema's meaning depends on it, and builds every table neutral where it can (amount, parties by reference, no assumption of who carries a loss). Engineering notes that a payee of "contractor organization" fits the merged Supply model without change, while "technician" would need a payee record per technician.
- **Placeholder until decided (fails closed).** The schema is built neutral; no live money; the provider is not selected; fee and payout tables record test values only in Development tests.

### OD-W6-03 When payment is authorized, adjusted and captured (founder; FD-10 in part; carried from OD-W4-08 and OD-W5-09)

**Decided 2026-11-23 (founder, round 18): authorization at on-site scope confirmation, adjustment on approved extra work, option D for capture in the alpha.** The card is held when the technician confirms the job on site; the hold rises when extra work is approved; for the alpha a named staff member presses charge. Later the charge moves to after homeowner sign-off or a review period the founder names; the period is not decided (FD-10, OD-W6-07).

- **Question.** At what moment is the homeowner's card authorized: at booking, when the technician confirms the scope on site, or at completion? How is an approved scope change applied (a larger authorization, a second authorization, or capture-and-charge the difference)? What triggers capture: technician completion, the homeowner's sign-off (the sign-off screen is Wave 7), the end of a review window (FD-10), or a person? Is a payment authorization a prerequisite to starting work?
- **Why.** Booking today commits the homeowner to nothing and shows no price (OD-W4-08, OD-W2-06); the first technician-confirmed scope is the first moment a price can exist (OD-W6-04). Phase H puts sign-off before capture (outline G-7). An authorization is valid only for a period set by the provider and card networks, which must be confirmed with the provider chosen; the gap between authorization and capture must fit inside it.
- **Blocks.** FIX-COM-003 (transitions), FIX-COM-002, FIX-COM-004 (which consumed event does what), the Service Execution `PAYMENT_AUTHORIZED` consumer (W6-C6), FIX-HO-013.
- **Options.** (A) Authorize at scope confirmation, adjust on each approved scope change, capture at technician completion. (B) Authorize at scope confirmation, adjust on change, capture after sign-off or a founder-named review window. (C) Authorize at booking with a founder-named hold amount (needs a price at booking: reopens OD-W2-06 and OD-W4-08). (D) For the alpha, every capture is a person's action through the fallback (OD-W6-08).
- **Recommendation (engineering, labelled).** Authorization at scope confirmation and adjustment on approved scope change (A and B agree): it is the first point with a technician-confirmed price and matches Day-4 journey 4. For capture, D for the alpha (a person captures, in test mode), then B once FD-10 names a window and the sign-off screen exists; the window length is the founder's. Work need not wait for authorization in the alpha (no Service Execution consumer), unless the founder wants it to.
- **Placeholder until decided (fails closed).** No automatic capture; no authorization at booking; work does not depend on payment; capture only by a person in test mode.

### OD-W6-04 Where the price comes from and where the approved price lives (founder; links FD-12 minimum ticket and OD-W2-06)

**Decided 2026-11-23 (founder, round 18): option A.** The technician enters the price in the confirmed job scope and the homeowner approves that exact price. This lifts the Wave 5 no-figures rule (OD-W5-04) only for technician-confirmed prices, never for the AI estimate (OD-W2-06 stands for the estimate). W6-C4 approved: FIX-SVC-006. Any minimum ticket or bound stays the founder's (FD-12); counsel confirms the approval wording.

- **Question.** Who sets the price the homeowner is charged: the technician on site (labour, parts, fees as line items), a founder-approved rate table, or the technician within founder-approved bounds? Does the homeowner see the price before approving the scope or a scope change? Where is the approved price stored so the approval covers exactly that amount?
- **Why.** No domain holds a price today (outline G-1). Business plan section 8.10 has the technician confirm "price"; Day-4 journey 4 has "Revised Price" inside the scope change and "Customer approval tied to exact scope/version"; the deployment specification lets Commerce read `ServiceExecution.getApprovedScopeVersion()`. Wave 5 deliberately has no amount (OD-W5-04).
- **Blocks.** FIX-COM-002, the proposed row W6-C4, FIX-HO-011 and FIX-HO-012 changes (showing a price), FIX-HO-013, the counsel wording of an approval.
- **Options.** (A) The technician enters price lines on the scope version (immutable with it); the homeowner sees and approves them; Commerce reads the approved amount from Service Execution and owns everything financial after (new row W6-C4, Service Execution amendment). (B) Commerce holds a separate quote record per scope version, keyed by its id (a Commerce amendment; the approval and the amount live in two domains and must be kept in step). (C) A founder-approved fixed price per job type, no on-site price (founder rate table; FD-12 values; the technician cannot change the price).
- **Recommendation (engineering, labelled).** A. It keeps the homeowner's approval and the amount in one immutable record, which is what "approval tied to exact scope/version" requires, and it matches the deployment specification's call. Any minimum ticket or bound is a policy value the founder names (FD-12); none is proposed. Showing a price lifts OD-W2-06 for confirmed scopes only, never for the AI estimate; counsel confirms the approval wording.
- **Placeholder until decided (fails closed).** No amount exists; there is nothing to authorize; Commerce is exercised with test amounts in tests only.

### OD-W6-05 Platform fee shape, minimum ticket and processor fees (FD-12; founder)

**Demo amounts only, 2026-12-29 (a part-owner):** asked for the lowest job price of the three pilot trades, the part-owner answered to go ahead with numbers that are not real. The demo list (plumbing $95, electrical $110, heating and cooling $120) holds examples chosen by engineering, each marked as a placeholder; Production refuses them. **The real amounts stay open.** Record `docs/01-business/founder-decisions/owner-decision-2026-12-29-demo-price-list.md`.

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Minimum job prices and "payment processing thresholds" must be configurable by trade and market. No value is named, so with no approved amount still no minimum applies. A minimum can be set by area, and since C-10 (its pull request) also for one trade. What a "payment processing threshold" is, and whether dispatch and diagnostic fees belong to Fixora or to the contractor (C-7), is not said.

**Placeholders only, 2026-12-26 (a part-owner):** for the lowest job price, and for blocking a job too small to cover the card fee. No amount was named, so both stay open. Engineering's reading, not the part-owner's words: a placeholder is marked, refused in Production and never an approved value. Record `docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`.

**Percentage decided 2026-12-01 (owner, decision card 20:24 UTC): 15% of the job**, deducted from the contractor's share; the contractor also absorbs the card processing fee (the round-18 shape, unchanged). Record `docs/01-business/founder-decisions/owner-decision-2026-12-01-payment-provider-and-platform-fee.md`. It is the value of the first `commerce.platform-fee` policy version (`feeRateBps: 1500`); **no version is created or activated in code or migrations**: entering, approving and activating it stays an owner step in each environment, and until then capture refuses as below. Notes: the 15% was offered as an unresearched starting point; the owner can change it later with a new policy version. **Still open:** a minimum ticket; any variation by trade or market.

**Decided in part 2026-12-24 (a part-owner):** a quote below the minimum job price is blocked. The amount stays open, and with no approved amount no minimum applies. Record `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`.

**The block, 2026-12-26 (G-SVC-006-1, `docs/implementation/G-SVC-006-1-plan.md`; it takes effect when its pull request merges).** The technician's price, on a confirmation and on every scope change, is refused below the active version of `service.minimum-job-price`. The sentence above stands: **with no active version no minimum applies, in every environment**. A minimum may be set for a country, a state, a market or a region, and since C-10 for one trade there; the most specific one for the job applies. A version marked as a placeholder acts outside Production only: Production refuses to approve or activate one, or one whose amount waits for a decision. If one is active there all the same it counts as no approved amount, with an audit entry and a record for staff, and an approved minimum of a wider area still applies. The part-owner's answers of 2026-12-26 were "just put a placeholder" for the amount and "put it on a placeholder" for jobs too small to cover the card fee; this one block answers both, and no card fee is computed. **Still open, before live money:** the amount, whether it differs by trade or market, and whether it is high enough to cover the card fee. **Also open:** a job approved at 40 before a minimum of 50 is set cannot be changed to 40 or 45, only to 50 or more. Should a job that is already approved keep the old rule?

**Decided in part 2026-11-23 (founder, round 18): the shape.** Fixora's fee is a percentage of the job, deducted from what the contractor receives; the contractor absorbs the card processing fee out of their share. The percentage is not decided (FD-12): it is a policy value set later, and with no active version the fee fails closed. Minimum ticket and any trade or market variation are not decided.

- **Question.** Is Fixora's fee a percentage of the job amount, a flat amount per job, or both? Is there a minimum ticket or service fee? Who bears the processor's fee? Are fees different by trade or market?
- **Why.** `PlatformFee` and `TechnicianAmount` are computed from a policy (Commerce section 14; no ungoverned constant). The shape decides the policy's parameters; the values decide real money.
- **Blocks.** The fee policy's definition in FIX-COM-002 (shape only); live money (values).
- **Options.** (A) Percentage only. (B) Flat only. (C) Percentage plus a minimum or flat component. Each held as a versioned policy (ADR-0010), resolved by the market and trade hierarchy.
- **Recommendation.** Engineering builds the policy with the founder's chosen shape and no default value; no number is proposed. If the shape is not chosen in round 1, the plan builds C's parameters, which can express A and B.
- **Placeholder until decided (fails closed).** No active fee policy: the fee cannot be computed, so capture and payout are refused with a stable code; Development tests use a test policy version only.

### OD-W6-06 Cancellation and refund rules (FD-12; founder with counsel; carried from OD-W4-10)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Free cancellation before "on the way" is confirmed, with release of the hold. After dispatch staff-assisted cancellation is wanted; engineering reads this as staff cancelling for the customer, and it is not built. A dispatch and a diagnostic fee must be configurable. Once work starts, payment for it is protected. Refunds need authorized handling, a reason, an audit record and no duplicates. **Still open:** who may cancel after dispatch, every amount, the refund policy, and how statement 3 fits the full release of 2026-12-24 (C-5 to C-8).

**Decided in part 2026-12-26 (a part-owner):** cancelling is free until the technician is on the way, and the payment is on hold until then. Record `docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`. **Still open:** the fee for a later cancellation (none was named), who may cancel then, the refund rules below, and counsel's review.

**Decided in part 2026-12-01 (owner, decision card 20:37 UTC): the platform fee on a refund.** On a refund Fixora returns its 15% fee in proportion: a full refund returns all of it, a partial refund returns the same share. Record `docs/01-business/founder-decisions/owner-decision-2026-12-01-payment-provider-and-platform-fee.md`; built as ADR-0021 SC-3 item 5 (Stripe's `refund_application_fee`; the returned amount is the provider's). **The rest stays open:** when a homeowner may cancel and what is charged, when a refund is given, who may issue one, whether any refund is automatic, and the payee's share on a refund after payout; the placeholder below stands for them.

**Decided in part 2026-12-26 (a part-owner, answer 5 of the owner record of that day): cancelling is free until the technician is on the way.** Nothing had to be built for it. The record also says that the payment is on hold until then. It can be on hold then: the technician may confirm the scope and price before setting out, and the card may be held from that moment; more often this happens on site (OD-W6-03). **Nothing releases a hold when a visit or a job is cancelled today.** That is step 3 of G-COM-004-1 (#910, #912); its rule was decided on 2026-12-28, see that entry. **No fee was named for a later cancellation**, so none exists and none is mentioned (`docs/implementation/G-HO-009-1-plan.md`).

- **Question.** When may a homeowner cancel and what is charged? When is a refund given, full or partial, and who may issue one (staff only, with what sign-in strength, with a second person above any amount)? Is a refund ever automatic? What happens to the payee's share on a refund after payout?
- **Blocks.** `RefundPayment` rules and its policy; FIX-COM-005's authorization matrix; live money.
- **Options.** (A) Alpha: refunds only by a person through the fallback, full or partial with a closed reason code, recent sign-in under ADR-0014; no automatic refund; no cancellation fee. (B) A founder-named refund and cancellation policy with amounts and windows (values the founder's and counsel's). (C) No refunds in test mode beyond the slice's scenarios.
- **Recommendation.** A for the alpha; B before real money. Whether a second person must approve above an amount is the founder's number; none is proposed.
- **Placeholder until decided (fails closed).** Refunds only by a staff person, audited, with reason; no fee; nothing automatic.

### OD-W6-07 Review window, payout eligibility and payout release (FD-10; founder)

**Decided 2026-12-01 (founder, round 34): option A for the alpha** (`docs/01-business/founder-decisions/founder-round-34.md`). Eligible once complete with no open claim, no open dispute, no risk hold and an active payee; a person releases each payout; nothing releases automatically. Option B, with the founder's window and schedule, is decided before the paid pilot; no number is named.

- **Question.** How long after completion may a homeowner raise a problem before the payee is paid? What makes a payout eligible (completion, sign-off, no open claim or dispute, no risk hold, an active payee), and is release automatic once eligible or a person's action? How often are payouts made?
- **Why.** Invariant 5; Day-4 section 24.4 ("Commercial timing and thresholds remain founder decisions"). The owner exhibit in the business plan proposes a 24-hour review; it is a proposal in the register, not a decision, and is not adopted here.
- **Blocks.** `EvaluatePayoutEligibility`, `ReleasePayout`, the `EvaluatePayouts` and `ReleaseEligiblePayouts` jobs (values only); live payouts.
- **Options.** (A) Eligibility = the conditions above; release by a person in the alpha; no automatic release. (B) A founder-named window after which eligible payouts release automatically on a founder-named schedule. (C) Payout only after sign-off (needs FIX-HO-014, Wave 7).
- **Recommendation.** A for the alpha; B before the paid pilot with the founder's numbers.
- **Placeholder until decided (fails closed).** No window is assumed; nothing releases automatically; an open claim, dispute or hold always blocks.
- **Built by FIX-COM-003 (2026-11-25), provisional.** The payout eligibility rule takes a release rule version shaped `{ policyName, policyVersion, requireCustomerSignoff, reviewPeriodSeconds }`, the period read from the completion instant. The shape is provisional: what the review period runs from (completion, sign-off or something else) is part of this decision and is not decided; the shape is replaced when it is. With no rule version nothing is eligible.
- **Built 2026-12-01 by FIX-COM-002 Part 3 (on its branch; `docs/implementation/FIX-COM-002-plan.md` P3-D1 to P3-D15).** The rule is the declared policy `commerce.payout-release` (`requireCustomerSignoff`, `reviewPeriodSeconds`) with **no version**: nothing is eligible and every release is refused until the owner enters, approves and activates option A's version `{ requireCustomerSignoff: false, reviewPeriodSeconds: 0 }` in an environment. A staff member evaluates one payout (`EvaluatePayoutEligibility`, `NOT_ELIGIBLE -> ELIGIBLE -> HOLD`) and a staff member releases one held payout (`ReleasePayout`, a power action, the conditions read again, the payee company's members refused); no job, consumer or sweep releases (`ReleaseEligiblePayouts` is not built). Not reachable in any environment yet: no payout is created (G-COM-002-6) and no payout provider is composed (OD-W6-17, G-COM-002-8). Option B stays open.

### OD-W6-08 Interim fallback for payment and payout exceptions, and who may move money (founder (sequence; money); precedent OD-W5-02)

**Decided 2026-11-23 (founder, round 18): option A now, option B before real money.** A named engineer uses the audited staff script, test money only, with a two-factor sign-in within 15 minutes, a reason and an audit record for every money action; a small Operations payment screen is built before any real money moves. Whether a second person confirms a money action is not decided.

- **Question.** Before the Operations workbenches (FIX-OPSW-008, 009; Wave 8), what does a person use to resolve a failed or unknown payment, a reconciliation mismatch, a refund, a dispute, a held or failed payout, a complaint or a claim, and who may do it?
- **Blocks.** FIX-COM-005 (the fallback test), FIX-RISK-008 and 009 (staff routes), FIX-VS-007's failure runs.
- **Options.** (A) The audited staff script or API client of OD-W5-02, run by a named engineer, calling only Commerce and Trust & Risk commands, in test mode. (B) Pull a minimal Operations payment-exception surface forward (catalog and sequence change; staff MFA and the Operations shell exist since Wave 2). (C) No exception handling until Wave 8; Wave 6 proves only the happy paths (does not meet the exit gate).
- **Recommendation.** A while no real money moves (OD-W6-09); B before any real money. Every money action under A requires staff two factors and a sign-in within 15 minutes (ADR-0014, round 8), carries a reason and is audited. Whether a second person must confirm a money action is the founder's choice; none is assumed beyond the placeholder.
- **Placeholder until decided (fails closed).** An exception waits in its state with a recorded reason and a reconciliation item; nobody force-sets a state.

### OD-W6-09 No real money in Wave 6 (founder; sequence and exit evidence; links W6-C5)

**Decided 2026-11-23 (founder, round 18): option A.** Wave 6 is test money only in Development and Staging; real money waits for Production in Wave 11. W6-C5 follows.

- **Question.** May Wave 6 run entirely in the chosen provider's test mode in Development and Staging, with no live keys, real cards or real payouts, and the "controlled paid pilot" half of the Phase H exit gate carried to Wave 11 (Production, FIX-PROD-004, FIX-PROD-007)?
- **Why.** Production is Wave 11; the deployment specification reserves real provider accounts for Production; every money value is open.
- **Blocks.** Sequence approval; FIX-VS-007's exit evidence.
- **Options.** (A) Test mode only; the paid-pilot half is Wave 11. (B) A small founder-funded live test before Wave 11 (needs Production or a live key in Staging, signed provider terms, every value and counsel's answers). (C) Hold Wave 6 until the counsel and CPA answers are in.
- **Recommendation.** A. It lets the domain be built and proved now without any money, legal or tax value.
- **Placeholder until decided (fails closed).** No live key exists anywhere; any live-mode configuration refuses to load.

### (b) Legal and counsel questions (with a CPA or the broker where named)

These go to counsel as one package, like the counsel brief of 2026-11 (`docs/01-business/founder-decisions/counsel-brief-2026-11.md`). Engineering builds the fail-closed placeholder for each and needs none of them before FIX-VS-007 Part 2; every one is needed before real money.

### OD-W6-10 Sales tax on services and parts (counsel with a CPA; depends on OD-W6-02)

**2026-11-23 (founder, round 18): sent for answer.** One package of tax, terms, dispute and record-keeping questions (OD-W6-10 to 14) is drafted by engineering (`docs/01-business/founder-decisions/counsel-cpa-package-2026-11-wave6.md`) and sent by the founder to counsel and a CPA now. The answer is open; the placeholder stands.

- **Question.** In the pilot's Texas market, is sales tax due on any home-repair service, on parts, or on Fixora's fee; who calculates, collects and remits it under the chosen money flow; does the provider calculate it?
- **Blocks.** Any tax line; real charges.
- **Options.** As counsel and the CPA advise. Engineering asks only whether a tax amount must be a separate line on the charge.
- **Recommendation.** None (legal and tax). Engineering will not build a tax calculation before the answer.
- **Placeholder until decided (fails closed).** No tax line; no live charge.

### OD-W6-11 Payee identity checks and payout tax reporting (counsel with a CPA; depends on OD-W6-02, FD-05)

**2026-11-23 (founder, round 18): sent for answer (with OD-W6-10).** One package of tax, terms, dispute and record-keeping questions (OD-W6-10 to 14) is drafted by engineering (`docs/01-business/founder-decisions/counsel-cpa-package-2026-11-wave6.md`) and sent by the founder to counsel and a CPA now. The answer is open; the placeholder stands.

- **Question.** What identity and tax information must be collected from a payee before payout, who collects it (Fixora or the provider), and what information returns follow from payouts?
- **Blocks.** Payee onboarding (OD-W6-21); real payouts.
- **Recommendation.** None (legal and tax). Engineering's preference is that the provider holds payee identity and tax documents so Fixora stores references only, which is a selection criterion (OD-W6-17).
- **Placeholder until decided (fails closed).** No real payee; no real payout; Fixora stores no tax identifier.

### OD-W6-12 Customer payment terms, authorization consent, refund and cancellation wording, receipt content (counsel)

**2026-11-23 (founder, round 18): sent for answer (with OD-W6-10).** One package of tax, terms, dispute and record-keeping questions (OD-W6-10 to 14) is drafted by engineering (`docs/01-business/founder-decisions/counsel-cpa-package-2026-11-wave6.md`) and sent by the founder to counsel and a CPA now. The answer is open; the placeholder stands.

- **Question.** What must the homeowner agree to before an authorization, on a scope change that changes the amount, and at capture; what must a receipt contain and when must it be sent; what do the interim contractor agreement's money terms need to say?
- **Blocks.** Release of FIX-HO-013 to real people.
- **Recommendation.** Engineering holds all wording as server data marked "not for release", as the Wave 2 safety text and OD-W5-04 did.
- **Placeholder until decided (fails closed).** Wording shown only in Development and Staging, marked not for release; no receipt is sent (Engagement is Wave 7).
- **Drafts added 2026-12-25 for the owners and counsel (FIX-HO-013 H-5, raising the hold after a new total was approved).** Shown in Development and Staging only, marked not for release:
  1. "You approved a new total. Your card still holds the earlier amount. You can ask the card provider to hold the new total. A hold is not a charge." Button: "Hold the new total".
  2. "Fixora asked the card provider to hold the new total and has no final answer yet. This request never charges your card."
  3. "Fixora has no confirmation that the new total is held. Nothing was charged." Button: "Try again".
  4. "Fixora did not get a clear answer about holding the new total. A person at Fixora is checking it. This request never charges your card."
  5. After the button: "Fixora asked the card provider to hold the new total. This page shows its answer once Fixora has it."
  6. No connection: "This needs a connection, and nothing was sent. Connect, then try again."
  7. The answer was lost: "Fixora could not confirm whether your request arrived. This page is reading what Fixora holds now. If it still offers to hold the new total, ask again; the same request is never sent twice."
  8. Old sign-in: "For your security, holding a new total needs a sign-in from the last 15 minutes. Sign in again, then ask once more."

### OD-W6-13 Disputes, chargebacks and the evidence Fixora may send (counsel; privacy)

**While testing, 2026-12-24 (a part-owner):** staff handle each dispute, and both results must be testable. Who carries a lost dispute, the evidence and the homeowner wording stay open, for counsel, before real money. Record `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`.

**Built 2026-12-02 (FIX-COM-002 Part 12).** The provider's verified report opens and resolves the dispute on its payment and records the outcome (`WON`, `LOST`, `OTHER`); each opening and closing is an item a staff member handles and closes with a reason; nothing is sent to the provider. The outcome is taken from the provider's report, not typed by staff (plan P12-D1; a dated note is on the owner record).

**Decided for now 2026-12-02 (owner, decision card 16:19 UTC): the placeholder is the rule.** Staff handle each dispute and record the provider's outcome; no evidence is sent automatically. Record `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`. Counsel's answer on evidence is still open and can widen this.

**2026-11-23 (founder, round 18): sent for answer (with OD-W6-10).** One package of tax, terms, dispute and record-keeping questions (OD-W6-10 to 14) is drafted by engineering (`docs/01-business/founder-decisions/counsel-cpa-package-2026-11-wave6.md`) and sent by the founder to counsel and a CPA now. The answer is open; the placeholder stands.

- **Question.** When a homeowner disputes a charge with their bank, who responds, and may Fixora send the provider service evidence (photos, scope approval, sign-in records) to contest it, given the media consents of FD-14 and OD-W4-15?
- **Blocks.** `OpenDispute` and `ResolveDispute` evidence; real disputes.
- **Recommendation.** None on the legal question. Engineering builds disputes as provider-driven records surfaced to a person, with no automatic evidence submission.
- **Placeholder until decided (fails closed).** No evidence leaves Fixora automatically; every dispute reaches a person.

### OD-W6-14 Retention of payment, tax and claims records, and account erasure (FD-14 F-3; counsel with a CPA)

**2026-11-23 (founder, round 18): sent for answer (with OD-W6-10).** One package of tax, terms, dispute and record-keeping questions (OD-W6-10 to 14) is drafted by engineering (`docs/01-business/founder-decisions/counsel-cpa-package-2026-11-wave6.md`) and sent by the founder to counsel and a CPA now. The answer is open; the placeholder stands.

**2026-12-24 (a part-owner), one table only:** the codes in `commerce.aggregate_operations`, saved so that a request for a charge, refund or payout is not done twice, are deleted after 30 days (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-operation-keys-30-days.md`). FD-14 statement 8 names stored HTTP idempotency keys, not these; treating them alike was engineering's reading until this decision. Every other Commerce class stays open here.

- **Question.** How long are payment, refund, payout, dispute, reconciliation and claims records kept, and what happens to them when a homeowner or technician erases their account (FD-14 statement 2 keeps records "the law or finance requires" with personal data removed)?
- **Blocks.** The retention classes of the `commerce` tables and the claims tables; Commerce's part in account erasure (W6-C6).
- **Recommendation.** Commerce stores no personal data beyond internal identifiers and provider references, so erasure needs no rewrite of financial rows; each table gets a deferred retention class until counsel and the CPA name periods.
- **Placeholder until decided (fails closed).** Deferred classes; nothing purged; erasure leaves Commerce rows (identifiers only) in place.

### OD-W6-15 Complaints: what a complaint is, who may open one, and what follows (founder with counsel; FIX-RISK-008; links FD-09)

**Owner decision 2026-12-02 (`docs/01-business/founder-decisions/owner-decision-2026-12-02-working-risk-lists.md`; status unchanged for Production):** a working complaint category list is approved for Development and Staging only (runbook `docs/runbooks/risk-working-lists.md`, not yet activated); Production stays refused until counsel has reviewed it.

**Interim ruling 2026-11-28 (owner, question round; `docs/01-business/founder-decisions/founder-round-25.md`; status unchanged, the real category list is still open): until counsel supply it, a clearly labelled TEST list drafted by the engineering lead is activated by the owner in Development and Staging only; Production stays refused; the test values carry no legal meaning.**

- **Question.** Who may open a complaint (homeowner, technician, staff), against what (a work order, a technician, a contractor), with which categories and severities, and does any complaint affect quality standing, eligibility or payout?
- **Blocks.** FIX-RISK-008 for build beyond the placeholder.
- **Options.** (A) Staff open complaints from a closed reason list the founder and counsel approve; no consequence follows. (B) Homeowners may also open one through a named flow (a client row, not in Wave 6). (C) Defer to Wave 8 with the workbench.
- **Recommendation.** A, as OD-W5-14 decided for incidents. Suspension thresholds remain FD-09.
- **Placeholder until decided (fails closed).** `OpenComplaint` accepts only a staff actor; no consequence, eligibility effect or notification.
- **Built 2026-11-27 (FIX-RISK-008, on its branch).** The placeholder as stated, plus "none is invented": the categories are the value of a `trust-risk.complaint-categories` policy version the founder and counsel approve, so until one is active every open is refused (`COMPLAINT_CATEGORIES_NOT_APPROVED`); no severity is taken. Follow-ups OD-RISK-008-01 to 03, G-RISK-008-1.
- **Built 2026-11-28 (FIX-RISK-009 plan section 12, on branch `feat/claim-withdrawal-and-decider-rule`).** Founder round 25's TEST list: drafted, not activated, in `docs/runbooks/risk-test-lists.md` (`TEST_COMPLAINT_CATEGORY_A` to `C`, the owner's commands for Development and Staging). Approval refuses any `TEST_` value in Production (`POLICY_TEST_VALUES_NOT_PERMITTED`).

### OD-W6-16 Claims and remediation policy (founder with counsel and the broker; FIX-RISK-009; links FD-07)

**Interim ruling 2026-11-28 (owner, question round; `docs/01-business/founder-decisions/founder-round-25.md`; status unchanged, the real outcome list is still open): until counsel and the broker supply it, a clearly labelled TEST list drafted by the engineering lead is activated by the owner in Development and Staging only; Production stays refused; the test values carry no legal meaning.**

- **Question.** What is a claim (damage, injury, defective work), who may open one, what evidence is gathered, who decides, what remediation is possible (rework, refund, insurance), and does an open claim hold the payee's payout?
- **Why.** Constitution section 33 lists "claims/remediation policy" as unresolved; invariant 5 makes claims a payout condition.
- **Blocks.** FIX-RISK-009 for build beyond the placeholder; the payout hold in FIX-COM-004.
- **Options.** (A) Staff open claims; any open claim holds the related payout; decisions by a person; no automatic remediation. (B) A founder and counsel-approved claims policy with categories, response targets and remediation rules. (C) Defer to Wave 8.
- **Recommendation.** A for the alpha; B before real money. No category, target or amount is proposed.
- **Placeholder until decided (fails closed).** Staff-only; an open claim always holds payout; `ClaimSLAMonitor` has no target and only reports.
- **Built 2026-11-28 (FIX-RISK-009 plan section 12, on branch `feat/claim-withdrawal-and-decider-rule`).** Founder round 25's TEST list: drafted, not activated, in `docs/runbooks/risk-test-lists.md` (`TEST_CLAIM_OUTCOME_A` to `C`, the owner's commands for Development and Staging). Approval refuses any `TEST_` value in Production (`POLICY_TEST_VALUES_NOT_PERMITTED`).

### (c) Vendor selection

### OD-W6-17 Payment and payout provider: criteria and process (founder; new data processor and possible spend; precedent OD-W2-01 and ADR-0016)

**Decided 2026-12-01 (owner): Stripe Connect.** Chosen by decision card (20:23 UTC) from the evidence table `docs/01-business/founder-decisions/payment-provider-evidence-2026-12.md`; record `docs/01-business/founder-decisions/owner-decision-2026-12-01-payment-provider-and-platform-fee.md`. The choice is recorded as ADR-0021, **accepted by the owner on 2026-12-01** (decision card 20:36 UTC: direct charges with an application fee). **Open vendor confirmations, each a precondition before live money (not before test-mode engineering):** US data storage; deletion of specific records during the term under the DPA; incremental authorization on standard pricing (OD-W6-03 raises the hold). Until a test-mode account exists at the owner's cue and its keys are environment secrets, the placeholder below still stands in every deployable.

**Criteria 12 to 14 adopted 2026-12-01 (founder, round 34)** (`docs/01-business/founder-decisions/founder-round-34.md`); engineering prepares the evidence table now (public pages, sources and dates, no ranking, no account, no spend). The pick stays open. **Evidence table prepared 2026-12-01:** `docs/01-business/founder-decisions/payment-provider-evidence-2026-12.md` (Stripe Connect, Adyen for Platforms, PayPal multiparty, Finix; candidate list for the founder to confirm; no ranking).

**Process decided 2026-11-23 (founder, round 18).** The provider is chosen from an evidence table against the criteria above; no provider is chosen. The placeholder stands until the founder picks and the ADR is accepted.

- **Question.** Which provider does Fixora use for payments and payouts? This round asks only to adopt the criteria and the process; the pick follows from an evidence table.
- **Why.** The adapter, the webhook scheme, the redelivery horizon (the `webhook-receipt-marker` retention class), the PCI scope and several design answers (outline section 11) depend on it.
- **Blocks.** W6-C3 Part 2, FIX-VS-007 Part 2, the webhook marker retention class. Not lane A, the clients or FIX-VS-007 Part 1, which use the scripted fake.
- **Criteria a selection needs (proposed for the founder to adopt; no provider is named or ranked here).**
  1. Supports the money flow of OD-W6-02 (seller-of-record model and payee model).
  2. Separate authorization and capture; adjusting an authorization or capturing less than authorized; partial refunds; stated authorization validity per payment method.
  3. Payouts to US payees, with payee onboarding and identity checks run by the provider (OD-W6-11), and payout failure reporting.
  4. A client-supplied idempotency key on every mutating call used, with a stated retention of that key.
  5. Signed webhooks with a stated signing scheme, event ids, a stated redelivery horizon and a way to list past events for reconciliation.
  6. Card entry that keeps card data on the provider's pages or fields (PCI scope, outline G-13).
  7. Disputes reported through the API and webhooks.
  8. A test mode with test cards and test payees, separate credentials per environment.
  9. US data processing, a data-processing agreement and a documented deletion route (the FD-14 pattern).
  10. Published, modellable pricing for card processing, payouts and disputes.
  11. Tax calculation support, recorded as information only until OD-W6-10.
  12. _(Proposed with ADR-0019 on 2026-11-25, pending the founder: the criteria list is the founder's, round 18.)_ A webhook about an object Fixora created reports the same provider reference and amount as the answer to Fixora's call. Fallback if not: a difference is a mismatch that reaches a person.
  13. _(Proposed with ADR-0019 on 2026-11-25, pending the founder: the criteria list is the founder's, round 18.)_ The provider's record of an operation can be looked up by the idempotency key Fixora sent (or the key is echoed in its webhooks). Fallback if not: every call whose answer was lost before it named the provider's reference goes to a person.
  14. _(Proposed with ADR-0019 on 2026-11-25, pending the founder: the criteria list is the founder's, round 18.)_ A stated retention of the idempotency key, or a list of recent operations, so a person can tell when a new operation is safe after "nothing found". Fallback if not: no new operation is started for a lost call until the provider confirms in writing that the old one cannot act.
- **Process (proposed).** Engineering prepares an evidence table from each candidate's public pages with sources and dates, no ranking, as `ai-vendor-evidence-2026-11.md` did; the founder confirms the candidates, picks, and the choice is recorded as an ADR. Every "unclear" cell is confirmed in writing with the vendor. No account is created and no spend occurs before the founder's yes.
- **Recommendation.** Adopt the criteria and the process; engineering makes no recommendation of a provider.
- **Placeholder until decided (fails closed).** The scripted fake only; no provider account, key or webhook endpoint; the marker class stays deferred.

### (d) Product mechanics the lead may auto-adopt (recommended option adopted and reported, under the owner's 2026-11-03 rule; the founder may overrule)

### OD-W6-18 Who pays, with what sign-in strength, and whether a payment method is kept (product mechanic; links OD-W5-05)

**Option A (lead-adopted under the owner's standing delegation (2026-11-03), recorded with round 18; the founder may overrule).**

- **Question.** Who may give the payment authorization for a work order, and must the payment method be stored at the provider for reuse?
- **Options.** (A) Only the homeowner who created the service request (as OD-W5-05), with a recent sign-in under ADR-0014; the method is used for this job only. (B) Any household owner. (C) Store the method at the provider for future jobs (needs counsel wording).
- **Recommendation.** A. C later with counsel.
- **Placeholder until decided (fails closed).** A.

### OD-W6-19 What the homeowner sees about payment, and how they learn before Engagement (product mechanic; precedent OD-W5-07)

**Option A (lead-adopted under the owner's standing delegation (2026-11-03), recorded with round 18; the founder may overrule).**

- **Question.** What does `/service/:id/payment` show (authorized amount, status, refunds), and how does the homeowner learn a payment needs them or a refund was made before Wave 7?
- **Options.** (A) Server-confirmed status in plain words, amounts only once OD-W6-04 shows prices, in-app only with a person as the backstop; no email receipt. (B) Pull a minimal receipt email forward (provider, spend, consent; Wave 7 row). (C) Status only, no amounts.
- **Recommendation.** A.
- **Placeholder until decided (fails closed).** Status only, no amounts, in-app only.

### OD-W6-20 Technician earnings and contractor payout report content (product mechanic; privacy; depends on OD-W6-02)

**Option A (lead-adopted under the owner's standing delegation (2026-11-03), recorded with round 18; the founder may overrule).** With the payee the contractor company (OD-W6-02), technicians see their own jobs' payout status only, not amounts.

- **Question.** What does a technician see on `/earnings` and a contractor administrator on `/contractor/payouts`; may a technician employed by a contractor see amounts; is the report exportable and in what format?
- **Options.** (A) Contractor administrators see own-organization payout amounts and statuses, exportable as CSV; technicians see their own jobs' payout status, and amounts only when the technician is the payee. (B) Technicians always see amounts. (C) Status only for both.
- **Recommendation.** A. It never shows another organization's data (as OD-W5-15).
- **Placeholder until decided (fails closed).** Status only for both; export off.

**Technician half built 2026-12-01 by FIX-TECH-013 (on its branch; `docs/implementation/FIX-TECH-013-plan.md` D-2).** `/earnings` and `getMyEarnings` show the technician's own completed jobs (newest first, at most 50) and each job's payout status for the technician's own company as payee, never an amount: the answer has no amount field, so nothing can leak if a reading changes. Option A's "amounts when the technician is the payee" is never true under OD-W6-02 option B (the payee is always the contractor company, FD-11), so option A and the placeholder build the same thing. No new item. The contractor administrator's `/contractor/payouts` and the export are not built.

**Contractor half built 2026-12-01 by FIX-CON-010 (on its branch; `docs/implementation/FIX-CON-010-plan.md` D-2, D-6, D-7).** `/payouts` and `listContractorPayouts` show the company's own payouts (newest first, at most 100) with each payout's status and the amount paid out, exportable as CSV (built in the browser from the current answer; formula cells escaped). Read by the `contractor_admin` role only (`contractor.payout-report.read`, migration 0126); a technician of the company and staff are refused. The amount is the payout's own recorded amount (the share less the processing fee), with no payout adjustment applied or listed (`commerce.payout_adjustments` is not read). The payee share and processing-fee breakdown is not shown (the narrow reading of "payout amounts"; it follows OD-W6-05 and the provider's fee). New lead items G-CON-010-1 and G-CON-010-2.

**Corrected 2026-12-29: the built answer follows option A again.** FIX-COM-005 had added to the report what the homeowner of an unfinished job was charged and got back. That is not a payout amount of the company, so it was wider than option A. It is gone from the query, the contract and the page (`listContractorPayoutsV2`): the company sees the job, what was decided and the date, and its own payout with its amount if there is one. The owner may widen it again.

**Decided 2026-12-30 (a part-owner):** a company may see `pay_waiting`, `unfinished_jobs` and, once it is built (G-CON-010-3), `payouts[].with_fixora`, with exactly the fields in `docs/01-business/founder-decisions/owner-decision-2026-12-30-company-payout-lists.md`. Never an amount of the customer.

### OD-W6-21 Payee onboarding in Wave 6 (product mechanic and sequence; links W3-C5, OD-W6-11)

**Option A confirmed 2026-12-02 (owner, decision card 16:19 UTC).** A staff member starts the provider's hosted onboarding for each contractor company; no contractor screen yet. Record `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`. B and C stay open before real payouts.

**Option B decided 2026-12-24 (a part-owner):** contractors start the hosted sign-up from the contractor app, before real payouts. Not built; A stands until it is. C stays open. Record `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`.

**Prepared 2026-12-30 (FIX-OPSW-008), not built:** a status beside that sign-up, so that a company knows where it stands. One read in Commerce for the company's own setup, with the permission `contractor.payout-report.read` (no migration), which asks no provider and names no account. Draft sentences, to approve with the screen: "Fixora has not started your payment setup yet."; "Your payment setup is being prepared."; "The payment provider still needs details from you."; "Your payment setup is finished."; and always "You enter your bank details only on the payment provider's own pages, never in Fixora, by email or by phone. Fixora can pay your company only after the provider says that the setup is finished." The last two states come from the provider's last answer, so the page has to say when that was. The sign-up itself (option B) needs a requirement of its own.

**Since 2026-12-30: FIX-CON-013** (row added for the owner decision of 2026-12-24, option B). Its Part 1 builds the status above, with its own draft sentences on the card; its Part 2 is the start from the Contractor app. Option C is still open.

**Option A (lead-adopted under the owner's standing delegation (2026-11-03), recorded with round 18; the founder may overrule).**

- **Question.** How does a payee get a provider account in Wave 6, and does the provider's onboarding status replace Supply's manual `PAYMENT_PENDING` confirmation?
- **Options.** (A) In test mode a person starts the provider's hosted onboarding for each test payee; the manual `PAYMENT_PENDING` confirmation stays; no client screen. (B) A contractor onboarding screen with the provider's hosted onboarding (a new client row). (C) Supply reads the provider's payee status through Commerce and the manual confirmation retires (Supply amendment, new work).
- **Recommendation.** A for Wave 6; B and C before real payouts. The auto-adopt rule covers A only; B and C add rows and need the owner.
- **Placeholder until decided (fails closed).** A.

### OD-W6-22 Fraud signals (product mechanic; invariant 6; founder for any consequence)

**Option A (lead-adopted under the owner's standing delegation (2026-11-03), recorded with round 18; the founder may overrule).**

- **Question.** Which signals are recorded (for example repeated authorization failures or a refund after payout), by whom, and may any signal cause an action?
- **Options.** (A) Record only, from a closed list of signal kinds named in the plan from Commerce events; no consequence, hold or block. (B) A founder-approved policy that places a payout hold on named signals. (C) Defer the row.
- **Recommendation.** A. Any consequence is B and the founder's.
- **Placeholder until decided (fails closed).** Signals recorded, never acted on.
- **Built 2026-12-01 (FIX-RISK-011, on its branch; `docs/implementation/FIX-RISK-011-plan.md`).** Option A as stated: three closed signal kinds named from Commerce events (`AUTHORIZATION_FAILED` per `PAYMENT_AUTHORIZATION_FAILED`, `CAPTURE_DECLINED` per `PAYMENT_CAPTURE_FAILED`, `CAPTURED_AFTER_AUTHORIZATION_FAILURE` per captured payment whose work order has a recorded authorization failure), recorded by the system actor `trust-risk.fraud-signals`, read by platform_admin only (audited with a count); no hold, block, refusal, event or call to another domain follows. A signal that needs a number ("repeated" failures) is not built: OD-RISK-011-01.

### OD-W6-25 Reconciliation cadence and mismatch handling (product mechanic)

**Option A (lead-adopted under the owner's standing delegation (2026-11-03), recorded with round 18; the founder may overrule).**

- **Question.** How often does `ReconcilePayments` compare Fixora's records with the provider's, and what happens on a mismatch?
- **Options.** (A) A scheduled run (interval set as configuration in the plan) plus a run on any unknown outcome; every mismatch creates a `ReconciliationItem` and reaches a person; nothing is corrected automatically. (B) Manual reconciliation only.
- **Recommendation.** A.
- **Placeholder until decided (fails closed).** A with mismatches reported, never corrected.

### (e) Architecture records the owner accepts (engineering drafts; ADRs need the owner)

### OD-W6-23 Money representation (ADR; owner)

**Decided 2026-11-24 (owner): option A, ADR-0018 accepted.** The owner merged pull request #396, which proposed `docs/adr/ADR-0018-money-representation.md`; its status line reads Accepted from the FIX-COM-001 branch on. FIX-COM-001 may start.

- **Question.** May engineering draft an ADR fixing how amounts are stored and carried (integer minor units with an ISO currency code, one rounding rule for derived amounts, sign conventions for refunds and adjustments, the contract shape), to be accepted before FIX-COM-001's migration?
- **Options.** (A) Draft now, accept before FIX-COM-001. (B) Decide inside FIX-COM-001's plan without an ADR (not offered: it is cross-cutting and binds contracts and clients, `CLAUDE.md` "material architecture changes require ADR").
- **Recommendation.** A. The representation carries a currency code even though the FD-01 pilot market is in one country, so a single currency is a fact of the pilot, not a limit of the design.
- **Placeholder until decided (fails closed).** FIX-COM-001 does not start.

### OD-W6-24 Provider-call idempotency and unknown outcomes (ADR; owner)

**2026-12-01 (note, pointer only):** for Stripe, ADR-0021 SC-4 (Accepted by the owner on 2026-12-01) narrows ADR-0019 PC-5's first "starting again" condition: Stripe's 24-hour key retention is never by itself the condition for a new operation (a lost hold may outlive it), only a bound read showing the old object can no longer act, a 30-day event list with nothing about Fixora's id, or Stripe's written confirmation. ADR-0019 itself is unchanged; the narrowing is in force for Stripe since ADR-0021's acceptance.

**Decided 2026-11-25 (owner): ADR-0019 accepted, with PC-5a option B (a person confirms) and the build order; OD-W6-17 criteria 12 to 14 were not put to the owner in that round and remain proposed. The status line of `docs/adr/ADR-0019-provider-call-idempotency.md` reads Accepted. FIX-COM-006 Part 1 was built to it as drafted (B) and may merge.**

As drafted before the decision (the record): **Drafted 2026-11-25 (engineering, option A), revised after its independent review the same day: `docs/adr/ADR-0019-provider-call-idempotency.md`, Status: Proposed. Not decided: only the owner accepts or rejects it, and makes the choices inside it (its "Question for the owner" box): the build order; PC-5a (may a call whose answer was lost, settled by a provider read or a matched webhook, move the payment on by itself, A, which would change OD-W6-25, or only after a named staff member confirms it, B; recommended B; built B); OD-W6-17 criteria 12 to 14 (proposed, pending); and the Data Changes deviation of FIX-COM-006.** FIX-COM-006 Part 1 could not be built correctly without it (its claim-then-complete record, the operation id on every mutating call and the recorded ask are this ADR's content), so the Part 1 branch drafts it and is built to it (`docs/implementation/FIX-COM-006-plan.md`); if the owner changes the record, that branch changes with it. Until acceptance the placeholder below still stands for FIX-COM-002: no Commerce command calls a provider.

- **Question.** May engineering draft an ADR defining the claim-then-complete protocol with a lease for external provider calls (deferred by FIX-EVT-004 decision D4), the use of the Fixora operation id as the provider idempotency key, reconciliation of `PROVIDER_OUTCOME_UNKNOWN` before any retry, and the isolation of Commerce jobs on the `payments` queue?
- **Options.** (A) Draft now, accept before FIX-COM-002 is planned for build. (B) Decide in FIX-COM-002's plan (not offered: it is a platform protocol other domains will reuse).
- **Recommendation.** A.
- **Placeholder until decided (fails closed).** No Commerce command calls a provider, fake or real.

### OD-COM-001-01 May a capture differ from the approved price, and what then happens to the fee and the payee's share (founder; raised by the FIX-COM-001 plan, reframed in its review; links OD-W6-03, OD-W6-05, OD-W6-17)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Dispatch and diagnostic fees, and payment for work done so far, may need a charge that differs from the approved price. The direction does not answer this question; it makes the answer necessary (C-5). The placeholder below stands.

**A second case, 2026-12-29 (G-HO-013-H5-1).** Dana approved $125.00, and later $185.50 with extra work. No card of hers holds the new total; the $125.00 is still held. May staff charge the $125.00, and who then carries the $60.50: Dana later, the company, or Fixora? A payment is charged once, so Fixora could not collect the rest. **Now (fails closed):** nothing is charged, the old hold stays until the bank lets it go, a person has an item, and Dana can enter another card at any time. **Recommendation (engineering, labelled):** staff may order the charge of the old total, with a reason, only while no request for a new hold is open or unclear, and the difference stays in sight as an open item. How it is paid is the owner's rule. **Not built.**

- **What is already answered.** The fee's basis is the exact price the homeowner approved for a named scope version: ADR-0018 M-12, accepted by the owner on 2026-11-24. FIX-COM-001 records each fee with that scope version and the approved price, and the database holds both.
- **Question.** May a capture ever be for a different amount than the approved price it was held for (a partial capture, or a capture after a price change the homeowner has not approved), and if so: is the fee still the stated percentage of the approved price, or does the capture change it, and who carries a shortfall (Fixora's fee or the contractor's share)?
- **Why.** OD-W6-03 lets the hold rise after the first authorization, and whether a provider can capture less than it holds is a selection criterion still to confirm (OD-W6-17 criterion 2). The schema takes a fee only on a capture equal to the approved price.
- **Blocks.** Any capture of an amount other than the approved price (FIX-COM-002 `CapturePayment`); live money. Not FIX-COM-001.
- **Options.** (A) A capture always equals the approved price; any difference is a refund or a new scope version the homeowner approves. (B) Partial captures are allowed; the fee stays the percentage of the approved price and the contractor's share carries the shortfall. (C) Partial captures are allowed; the fee and the share are reduced in proportion (an ADR-0018 amendment, since M-12 computes from the approved price).
- **Recommendation (engineering, labelled).** A for the alpha: one figure the homeowner approved, charged and split. B or C only if a real case needs a partial capture; the choice is commercial and the founder's.
- **Placeholder until decided (fails closed).** FIX-COM-002 captures only exactly the approved price of the latest approved scope version and refuses any other amount with a stable code; the database refuses a fee on a capture of another amount (`platform_fees_capture_fkey`).

### OD-COM-003-01 May section 5 gain `CAPTURED -> REFUNDED` for a single refund of the whole capture (lead; specification amendment; raised by the FIX-COM-003 plan)

- **Question.** Commerce specification section 5 reaches `REFUNDED` only through `PARTIALLY_REFUNDED` (`CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED`). May a single refund of the whole captured amount move a `CAPTURED` payment straight to `REFUNDED`?
- **Why.** Passing through `PARTIALLY_REFUNDED` for a full refund would record a move that did not happen; adding the arrow is a specification change, which FIX-COM-003 does not make on its own.
- **Blocks.** A full refund in one step (FIX-COM-002 `RefundPayment`, OD-W6-06's refund rule). Nothing else.
- **Options.** (A) Add the arrow by dated amendment; the refund rule (who, when, how much) stays OD-W6-06's. (B) Keep the chain as drawn; a full refund is always two or more partial refunds.
- **Recommendation (engineering, labelled).** A: a mechanical gap, since `REFUNDED` plainly covers a refund of everything. One table row and one test expectation change.
- **Placeholder until decided (fails closed).** A refund request equal to the whole capture of a `CAPTURED` payment is refused (`COMMERCE_PRECONDITION_NOT_MET`, `FULL_REFUND_FROM_CAPTURED`); partial refunds are unaffected.

### OD-COM-003-02 An approved scope change whose price is equal to or lower than the current hold (founder; raised by the FIX-COM-003 plan; links OD-W6-03, OD-COM-001-01)

- **Question.** OD-W6-03 decided that the hold rises when extra work is approved. What happens when the homeowner approves a scope change whose price is the same as, or lower than, the amount already held?
- **Why.** The capture takes exactly the approved price of the current approved scope version from the latest hold (OD-COM-001-01 placeholder); a newer approved scope version that is not held refuses the capture.
- **Blocks.** Capture after such a change; live money.
- **Options.** (A) An equal price carries the existing hold over to the new scope version (an authorization record with no provider call). (B) A lower price captures only the new price under the existing hold (needs OD-COM-001-01 option B or C). (C) The existing hold is released and a new hold is taken for the new price.
- **Recommendation.** None on the money: (A) for an equal price is mechanical; a lower price is a commercial choice about a partial capture, which is the founder's.
- **Placeholder until decided (fails closed).** The raised hold is refused (`COMMERCE_AMOUNT_NOT_ALLOWED`, `HOLD_NOT_RAISED`), so the capture is refused (`HOLD_NOT_CURRENT`) and the case reaches a person through the OD-W6-08 path.
- **On the homeowner's page (2026-12-25, FIX-HO-013 H-5).** After such a change the payment page offers nothing and says nothing about it: `hold_raise` is null. The homeowner sees the earlier hold beside the new total.

### OD-COM-003-03 States the specification gives no exit or no source (founder, with counsel for disputes; raised by the FIX-COM-003 plan; links OD-W6-06, OD-W6-07, OD-W6-13, FD-11 F-6)

**Decided in part 2026-12-02 (owner, decision card 16:19 UTC): the failed payout.** A staff member retries a failed payout, with a reason; two factors and a recent sign-in; audited; nothing retries by itself. Record `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`. Every other case below stays open with its placeholder.

**Answered in part 2026-12-24, for test money only: a dispute's outcome.** The payment keeps the state `DISPUTED`; when the homeowner lost, the payout may be released under the conditions of the Commerce specification's amendment of that date (part-owner's answer: `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition of 2026-12-24). Who bears a loss stays open (G-COM-005-6).

**Adopted in part 2026-12-24, for test money only: a declined refund.** Staff may send it again, same amount, with a reason; the first one is marked as failed. The lead took the recommended option under a part-owner's standing instruction; it was not a separate answer (`docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-refund-retry.md`). Built by FIX-COM-005 as `RetryDeclinedRefund` (Commerce specification, amendment of that date).

**Built 2026-12-02 by FIX-COM-002 Part 10 (on its branch; plan P10-D1 to P10-D7).** `RetryFailedPayout` (`POST /api/v1/manage/payouts/{payoutId}/retry`, permission `payout.release`) and two arrows by dated amendment: `FAILED -> RELEASE_PENDING` and `RELEASED -> FAILED` (the provider's report that a released payout failed, without which no payout the provider fails would reach `FAILED`). Not decided: a failure reported after `PAID`.

**Answered in part 2026-12-24, for test money only: a declined charge.** Staff may try it again, same card and same amount, with a reason each time; Fixora never tries by itself (part-owner's answer: `docs/01-business/founder-decisions/owner-decision-2026-12-24-declined-charge-retry.md`). Built by FIX-COM-005 as `RetryDeclinedCapture` (Commerce specification, amendment of that date). Still open: another card, and what follows when the second try fails too.

- **Question.** What follows: a capture the provider declines (`CAPTURE_PENDING`; section 9 names `PAYMENT_CAPTURE_FAILED` but section 5 has no state), a refund the provider declines (the refund stays `REQUESTED`; no refund failure status exists), a refund the provider completes after the payment became `DISPUTED` (no arrow leaves `DISPUTED`; the completion is refused and reaches reconciliation), a dispute on a partially refunded payment (no arrow), a dispute's outcome (`DISPUTED` has no exit), a failed payout's retry (`FAILED` has no exit; `RetryFailedPayout` has nothing to run), a payout reversed after payment (business plan `REVERSED`), and settlement (business plan `SETTLED`)?
- **Why.** Outline A-1 and A-2: FIX-COM-003 builds the specification's machines exactly and invents no state or arrow.
- **Blocks.** Automated handling of each case; live money. Not FIX-COM-002's happy paths.
- **Options.** Per case, a dated amendment adding the arrow its decided rule needs (for example `CAPTURE_PENDING -> AUTHORIZED` after a declined capture, `FAILED -> RELEASE_PENDING` for a retry), or leaving the case to a person.
- **Recommendation.** None: each depends on a provider behaviour to confirm (OD-W6-17) or on a money, dispute or recovery rule that is the founder's and counsel's.
- **Placeholder until decided (fails closed).** Each case stays in its state with a stable refusal and reaches a person through a reconciliation item (OD-W6-08, OD-W6-25); nothing is force-set.

### OD-COM-002-01 Who creates the payment of a work order (product mechanic, the lead may adopt; raised by the FIX-COM-002 plan; links OD-W6-03, OD-W6-18)

- **Question.** `CreatePayment` must run before the homeowner can authorize. Who runs it: the request's creator from the app when they open the payment, the `SCOPE_CONFIRMED` consumer as soon as the technician confirms a priced scope, or a staff member?
- **Why.** OD-W6-03 holds the card at on-site scope confirmation; the specification names `CreatePayment` as its own command and no client screen exists yet (FIX-HO-013).
- **Blocks.** Nothing in Part 1; FIX-COM-004 (the consumer) and FIX-HO-013 (the screen) build on the answer.
- **Options.** (A) The request's creator from the app (`POST /api/v1/work-orders/{id}/payments`). (B) The `SCOPE_CONFIRMED` consumer (FIX-COM-004), with A kept for a retry. (C) Staff only through the fallback.
- **Recommendation (engineering, labelled).** A now; B with FIX-COM-004, so the payment exists when the homeowner arrives at the screen.
- **Placeholder until decided (fails closed).** A, as built by FIX-COM-002 Part 1: only the request's creator, only for a work order whose current scope version carries an approved price, at most one live payment per work order.

### OD-COM-002-02 The reason a staff refund records (founder, with OD-W6-06; raised by the FIX-COM-002 plan)

- **Question.** OD-W6-06 option A asks refunds by a person "with a closed reason code". What are the codes?
- **Why.** No list exists, and a list of refund reasons is a commercial and wording choice, not engineering's.
- **Blocks.** Refund reporting by reason; live money.
- **Options.** (A) A founder-named closed list held as governed configuration. (B) Free text in the audit only.
- **Recommendation.** A before real money; the list is the founder's.
- **Placeholder until decided (fails closed).** B, as built by FIX-COM-002 Part 1: a required reason text of at most 500 characters, recorded in the audit row only; no code list is invented. Refunds stay refused anyway while `commerce.refund` has no active version.

### G-COM-002-1 No section 7 command creates the provider customer reference or the payment entry (lead item, catalog or amendment; raised by the FIX-COM-002 plan, D-9)

Not a founder decision; a gap for the lead to assign. `AuthorizePayment` sends the provider the payer's customer reference (`commerce.customer_payment_profile_references`) and the payment-method reference the provider's own page gave the client (FIX-COM-006 plan D-3). The payments port has `createCustomerReference` and `createPaymentEntry`, but specification section 7 names no command that calls them, and FIX-HO-013 needs a route that returns the provider's page or fields. **Now:** an authorization with no recorded customer reference is refused (`COMMERCE_PAYMENT_METHOD_NOT_READY`); tests record the reference directly. **Remedy (recommended):** a dated amendment adding one command (for example `PreparePaymentEntry`, which creates the customer reference once and a fresh payment entry under the ADR-0019 record) in FIX-COM-002 Part 2, before FIX-HO-013.

**Built 2026-12-01 by G-COM-002-1 (on its branch; `docs/implementation/G-COM-002-1-plan.md`, amendment 2026-12-01 of `docs/04-domains/07-commerce.md`):** `PreparePaymentEntry`, route `POST /api/v1/payments/{paymentId}/payment-entry` (`payment.authorize`, recent sign-in, the payer only). The customer reference is created once per payer, provider and payee (ADR-0021 direct charges: on the payee's connected account), each ask recorded under ADR-0019 before the call (migration 0127); each call makes a new entry and answers only the handle, the provider account and the expiry (or a hosted page address). **Remains for Stripe (FIX-COM-006 Part 2):** the adapter maps `createCustomerReference` with `payeeReference` to a customer on the connected account (ADR-0021 SC-3 item 1 is now in the port) and `createPaymentEntry` to a SetupIntent whose client secret is the handle, filling `accountReference` with the connected account; the publishable key comes from homeowner app configuration (P2-D9), never this answer. **Still open:** an unknown `createCustomerReference` outcome holds the payer with no way out (G-COM-002-9, which blocks live keys), and the FIX-HO-013 plan this serves was not found on any branch, so its client contract follows this specification.

### G-COM-002-2 An authorization that was never sent, or that the provider did not take, cannot be asked again (lead item, with OD-COM-003-03; raised by the FIX-COM-002 build)

Not a founder decision. No payment method is kept (FIX-COM-001 D-15, OD-W6-18 option A), so the method reference `AuthorizePayment` sends travels in memory to its call and is never stored. When that call was never made (the after-commit step was lost) or the provider did not take it (`PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`), the payment stays `AUTHORIZATION_PENDING`: the record cannot send it again and section 5 has no arrow back to `CREATED`. **Now:** a reconciliation item (`PROVIDER_CALL_NOT_SENT` or `PROVIDER_NOT_APPLIED`) reaches a person; nothing is force-set. **Remedy options:** (A) an arrow `AUTHORIZATION_PENDING -> AUTH_FAILED` applied from a recorded not-applied or never-claimed call, after which a new payment follows (an amendment with a FIX-COM-003 table row); (B) the homeowner re-enters the method and a new operation is asked under the same payment (a new arrow or operation). Recommendation: A.

**Checked again 2026-12-24 (lead). It needed the owner's answer: question I below, answered the same day. Built (`docs/implementation/G-COM-002-2-plan.md`).**

- **Asking again under the same id does not work.** ADR-0019 PC-3 allows only the identical request, card included. The card is not kept, and a card entered again makes another request, which the old id refuses. FIX-COM-002 D-4 works for a raise, a capture and a refund because they need no card.
- **Its item can be closed too.** `ResolveReconciliationItem` closes a `PROVIDER_NOT_APPLIED` item while the payment stays `AUTHORIZATION_PENDING`, and then nothing shows it.
- **Trust & Risk must hear nothing of it.** `PAYMENT_AUTHORIZATION_FAILED` gives a fraud signal about the homeowner. A provider that is down is not the homeowner's doing, so the build needs a step of its own that publishes no such event.

**Question I (part-owner, test money only). Answered 2026-12-24: option 1.** "A homeowner enters a card for a $300 repair, but Stripe is down for a minute. As far as Fixora can tell, nothing was held on the card. Today that homeowner can never pay for this job. What should happen?"

1. **They may enter a card again right away (recommended).** Only when Stripe clearly did not take the request. When Fixora is unsure, a staff member checks first, as today.
2. **A staff member must allow it each time.** One more check, but the homeowner waits.

**The risk of 1:** if Fixora is wrong that nothing was sent, there could be two $300 holds on the card until the bank drops one, about 7 days. Only one of them can be charged through Fixora.

**What shows that last sentence**

| Step | Code | Test |
| --- | --- | --- |
| A hold takes no money by itself | `platform/payments-stripe/src/adapter.ts`: `capture_method: 'manual'` | `adapter.test.ts` checks the sent field |
| A payment that failed never moves again | `transitions.ts`: `AUTH_FAILED` is terminal | `machines.test.ts`, "every (from, to) state pair is legal exactly when it is an arrow" |
| A late report about the first hold records no hold; a person gets an item. Staff cannot charge that payment. The second one is charged exactly once | `requestCapture` charges only a hold recorded on its own payment | `provider-webhook.integration.test.ts`, "G-COM-002-2: a hold reported after its payment failed can never be charged; only the hold of the next payment is" |

**Limits of that proof.** The test ends the first payment with a declined card, from before the rule was built; `untaken-hold.integration.test.ts` repeats it with the rule's own step. Someone with access to Stripe's own dashboard could still charge the first hold there. Nothing was run against Stripe.

**Answered and built 2026-12-24 (question I, part-owner, test money only; `docs/implementation/G-COM-002-2-plan.md`).** When the provider clearly did not take the request, or Fixora never sent it, the payment ends and the homeowner may enter a card again right away. Anything unclear stays with a person. Limits: plan section 5.

**How many tries (2026-12-24, review of #787).** Each further try that Fixora wrongly records as not taken can leave one more hold on the card, and the part-owner was told of two. **Built:** after two such holds for one booking, a new card entry waits until staff closed the items. This is the recommended option, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only. OD-RISK-011-01 (how many failed tries count as a fraud signal) stays open.

### G-COM-002-3 Applying a provider answer writes no audit row, and no transition is published (lead item; raised by the FIX-COM-002 review, MINOR-3)

Not a founder decision. A person's money command is audited when it asks; the application of the provider's answer after the commit is not a person's action and no Commerce system actor is registered, so it writes no audit row (it is recorded on the intent and in the transition records), and the transition records go to the pending sink. **Now:** `composeCommerceApplication` refuses to compose a payment provider with the pending sink (a start-up refusal), and no deployable composes a provider. **Remedy:** FIX-COM-004 registers the Commerce system actor, audits each applied answer under it, and composes the outbox writer.

**Built 2026-11-27 by FIX-COM-004 Part 1 (on its branch; `docs/implementation/FIX-COM-004-plan.md`, D-3, D-5, D-6, D-13 and the review fix round):** the outbox writer is composed in `fixora-api` and `fixora-worker` (the outbox is required, and a provider is admitted only with the writer or a test's sink). Covered: every answer applied with nobody confirming it is audited (`payment.provider-answer.apply`) under `commerce.provider-answer` (the after-commit step and a replay), `commerce.reconcile-payments` (the sweep) or the staff member whose READ caused it; a person's confirmation is that person's own audited command; eight events are published (the payment, hold, capture, refund and reconciliation-item facts). Not covered: dispute and payout moves, refused until Part 2 registers their events. The gap closes when that requirement's Part 1 is merged.

### G-COM-002-4 An unresolved intent with no reconciliation item is invisible until FIX-COM-004's sweep (lead item; raised by the FIX-COM-002 review, M1)

Not a founder decision. An intent whose first attempt committed but whose after-commit call never ran (a request deadline, a stop) and whose client never retried has no call record and no reconciliation item; nothing shows it to a person. A retry with the same key re-runs the advance (`afterReplay`, review M1; a replay never re-sends a call the provider did not take, review round 2), and a staff `READ` on the intent hands it to a person, but neither happens on its own. A staff `READ` that runs before a concurrent first call has claimed its record finds no record: it opens a `PROVIDER_CALL_NOT_SENT` item and leaves the intent open (review round 2, B1), so the first call's late answer is still applied, or confirmed by a person, and the item stays for a person to close. **Precondition (FIX-COM-004 acceptance, written into its requirement 2026-11-27):** the transition writer and the `ReconcilePayments` sweep of unresolved intents both exist before any deployable composes a payment provider.

**Built 2026-11-27 by FIX-COM-004 Part 1 (on its branch; plan D-7 and the review fix round, MAJOR-2):** `commerce-reconcile-payments` in `fixora-worker` (every 5 minutes, at most 100 intents a run) takes every unresolved intent with no item asked more than ten minutes earlier, record-only (no provider call or read), and leaves none of them without an item or a resolution: a call never claimed (`PROVIDER_CALL_NOT_SENT`), an unclear or in-flight call and a call the provider left `PENDING` (`PROVIDER_OUTCOME_UNKNOWN`), a decline, a not-taken call or a mismatch (their items) go to a person; a recorded answer is applied; an intent the advance throws on is handed to a person after one failed attempt (`SWEEP_ADVANCE_FAILED`, an engineering limit), so it cannot head every later batch. Not covered: settling an unclear call from the provider's own record (`resolvePaymentCall`), re-settling recorded webhook events and re-joining held facts, which are Part 2 on the `payments` queue. The gap closes when that requirement's Part 1 is merged. OD-W6-17 and OD-W6-09 still keep every provider out of every deployable.

### G-COM-002-5 A staff READ whose status read fails reports only a warning code (lead item; raised by the review of the CI-flake fix, draft PR #517)

Not a founder decision; behaviour unchanged. The bound status read a staff `READ` asks for (`resolvePaymentCall`, through `guarded` in `platform/payments/src/reads.ts`) turns ANY thrown value from the adapter into `PROVIDER_OUTCOME_UNKNOWN`: a provider that is down, but also a programming defect in the adapter or a lasting `PROVIDER_REJECTED` (bad credentials, a revoked key). Since the CI-flake fix a failed read settles nothing, so every such READ answers `resolved: false` with the intent's item open and one warning line (`commerce: a bound status read did not settle the call`, the error code only). A lasting fault would therefore look like an ordinary unclear call on every READ. **Now:** not reachable: no provider is composed in any deployable (OD-W6-17). **Owed before a provider is connected:** a counter or an alert on that warning (by error code), or a redacted `cause` carried to the log, so a lasting adapter fault is told apart from a provider that cannot answer. Owner: the lead. **Built 2026-12-29** (`docs/implementation/G-COM-002-5-plan.md`; test money only, nothing switched on): every read of the provider that the API makes and that fails is counted by read and stable error code, and a refused or unreadable one opens one record, `commerce-staff-provider-reads`, under Job failures in the Operations app; the next read the provider answers closes it.
**Partly answered 2026-12-25 (G-COM-002-31, on its branch):** when the worker's own checks get no answer from the provider five counted times in a row, staff see one record under Job failures. A staff `READ` that fails is still a log line only.

### G-COM-002-31 Nobody is told when a payment check keeps failing (lead item; registered 2026-12-25). **Blocks live keys until this fix is merged.**

Not a founder decision. Example: the check that looks at Ali's $87 payout breaks as a whole, every five minutes. Fixora only writes a line to a log, so nobody mends it and Ali waits.

- **What was there:** a single request, report or payout that fails already gets an item of its own. A check that breaks as a whole, an item that cannot be written, and a provider that answers nothing did not.
- **Built (its own pull request; `docs/implementation/G-COM-002-31-plan.md`):** after five counted failures in a row, at least 30 minutes apart, one record appears under Job failures in the Operations app. The first run that works closes it. The count survives a restart of the worker, now also for the check of one payout.
- **The number** is the one the provider check already uses for one dispute: the recommended option, taken under the part-owner's standing instruction. It sends no message to anybody (OD-W11-22 stays open).
- **It moves no money,** sends nothing again and changes no payout.
- **What stays open:** a worker that does not run at all, a payment check that hangs, or a database that is away, tells nobody. That needs a limit on the age of the last success (OD-DATA-007-01), and stays with Z-54 of the readiness checklist.
- **Three low points of the second review, open and none of them moves money:** the record about the provider can stand although the provider works again, when the only charge left still has no fee (L-1); one line of the payout check has no test of its own (L-2); a worker that restarts often closes a record later when more than 100 payouts wait (L-3). See section 4 of the plan.

### G-COM-002-6 No payout is created (lead item, with OD-W6-17 and OD-W6-05; raised by the FIX-COM-002 Part 3 plan, P3-1, P3-D1)

**Owner decision 2026-12-02 (decision card 16:19 UTC): a card fee at or above the payee share is decided by staff, case by case.** The `PAYOUT_NOT_CREATED` item below is the decided behaviour, not a placeholder. Record `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`. The wider FD-11 F-6 question stays open.

Not a founder decision by itself. A payout pays one payee share less the capture's processing fee (FD-11, FIX-COM-001 D-29). The share needs a `commerce.platform-fee` version (OD-W6-05: no percentage is decided) and the processing fee is the amount the provider reports for the capture, which no port answer carries (no provider is chosen, OD-W6-17). **Now:** nothing creates a payout in any environment; the Part 3 tests build payouts through the repositories. **Remedy:** the chosen provider's capture answer (or a balance read) carries the fee, FIX-COM-006 Part 2 normalises it, and a step after `confirmCapture` records it and creates the payout `NOT_ELIGIBLE`; the `EvaluatePayouts` job follows (P3-D12). Owner: the lead.

**Built 2026-12-02 by FIX-COM-002 Part 4 (on its branch; `docs/implementation/FIX-COM-002-plan.md` P4-D1 to P4-D7).** A pass of the `commerce.reconcile-provider-facts` job reads the provider's record of each confirmed capture by its reference, records the provider's card fee and creates the payout `NOT_ELIGIBLE`. It fails closed to one `PAYOUT_NOT_CREATED` item for a person, with no payout, when the provider shows another amount, when the payee share does not exceed the fee (F-6, open), or when the fee is still unreadable 24 hours after the capture. Nothing becomes eligible or is released by it. **Still open:** no environment composes a provider or has an active fee version, so no capture and no payout exists yet; a `PAYOUT_NOT_CREATED` item has no retry command; `EvaluatePayouts` (P3-D12) and G-COM-002-8 follow.

**`EvaluatePayouts` built 2026-12-02 by FIX-COM-002 Part 9 (on its branch; plan P9-D1 to P9-D7).** Each run of the `commerce.reconcile-payments` job evaluates the payouts still `NOT_ELIGIBLE` and holds the eligible ones for a person. It never releases (OD-W6-07 A).

**Seen by technicians since FIX-TECH-013 (on its branch):** while no payout exists, every completed job on `/earnings` reads "No payout recorded yet"; the screen's payout words were tested against payouts built through the repositories only (plan section 0).

**Seen by contractor administrators since FIX-CON-010 (on its branch):** while no payout exists, `/payouts` reads "No payout recorded yet" and offers no export (since 2026-12-30 it does when another list has a row); the amounts, states and the export were tested against payouts built through the repositories and mocked answers only (plan section 0).

### G-COM-002-7 No command records a payee's provider reference (lead item, with OD-W6-21; raised by the FIX-COM-002 Part 3 plan, P3-D4)

**Owner decision 2026-12-02: staff start the onboarding** (OD-W6-21 A confirmed; record `docs/01-business/founder-decisions/owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`). The remedy below is now to build.

Not a founder decision. OD-W6-21 option A has a person run the provider's hosted onboarding for each test payee; `commerce.payee_provider_references` (migration 0117) holds the resulting reference, and **the payee is active exactly when its reference is recorded**. No command writes it (section 7 names none); only tests do. A payee the provider restricts after its reference is recorded is seen only when the provider declines the payout (`FAILED`). **Remedy:** an onboarding command (`onboardPayee` through the port, a section 7 amendment) and a `getPayeeStatus` read at evaluation, outside any transaction, before any real payout. Owner: the lead.

**Onboarding command built 2026-12-02 by FIX-COM-002 Part 11 (on its branch; plan P11-D1 to P11-D8).** `StartPayeeOnboarding` (`POST /api/v1/manage/payees/{organizationId}/onboarding`, permission `payee.onboard`, staff, two factors, a recent sign-in, a reason) creates the company's account at the provider once and records its reference; the hosted address is answered once and never stored. Proven against the scripted provider only: the Stripe adapter still withholds `onboardPayee` until the connected-account configuration is decided. **Still open from the remedy:** the `getPayeeStatus` read at evaluation.

**Account settings, 2026-12-29 (owner item, with P2-O4; ADR-0021, amendment "a company's account is created through Accounts v2").** Stripe no longer accepts the old call that opened a company's account; the adapter uses the new one. It stays switched off. Stripe **refuses** the setting where Fixora carries a company's negative balance.

- **Question.** Which settings does a company's account get? Stripe takes them once, when the account is created.
- **Options.** (A) Express dashboard; Stripe carries losses and takes its card fee from the company. (B) The same with Stripe's full dashboard. (C) Stripe carries losses and bills the card fee to Fixora, which contradicts OD-W6-05.
- **Recommendation (engineering).** A. In A and B a company can still give refunds and answer disputes on Stripe's own page.
- **Before it is switched on.** Commerce reads the account's status at the provider and takes only `ACTIVE` (built, see below). The manual payout schedule is built (ADR-0021, amendment "Stripe never pays a company out by itself"): a company gets no sign-up page until Stripe has confirmed it. Counsel and Stripe's written answers of P2-O4 are still owed before live money.
- **Placeholder until decided (fails closed).** No company account is opened.

**The account's status is read, 2026-12-29 (on its branch; ADR-0021, amendment "a company is charged for and paid out only while Stripe says its account is active").** Recommended option taken under the part-owner's standing instruction. A company is charged for and paid out only on the provider's own recent answer `ACTIVE`. Payouts, card entry and first holds are covered. Refunds, releases of holds, charges and raises never wait for it. Proven against the scripted provider only.

- **Waits for approval:** the sentence the homeowner reads when a payment cannot start yet, and the text staff read on the item `PAYEE_NOT_READY`.
- **Still open, proposed:** tell staff **before** a homeowner is stopped, when a company without an active account has a job with an approved price. It needs a rule for companies that take jobs before payments are switched on. Until then a person is told at the first stopped payment.
- **Open before live keys:** should a first hold that is sent again ask for the account's status again? Today only a new request asks. A hold request the provider did not take may go out again later with the same key, and the provider does not decline it while charges are still enabled for the company. Owner: the lead.
- **Before it is switched on:** subscribe the endpoint to `account.updated` and see one arrive.

### G-COM-002-11 A started onboarding cannot be given a new hosted address, and an unclear onboarding call has no staff close (lead item; raised by the FIX-COM-002 Part 11 plan, P11-4)

Not a founder decision. (a) The payments port's `onboardPayee` creates the account and answers one hosted address; no operation issues another for a company that already has its account, so a lapsed address, or a company that did not finish, has no path in the product (a person uses the provider's own dashboard). **Remedy:** a port operation for a new onboarding address, bound to the recorded payee reference, and a staff route for it. (b) An onboarding call whose outcome is unclear leaves the ask open and every later request refused (`COMMERCE_PAYEE_ONBOARDING_HELD`); no reconciliation item is opened and no staff command closes it (as G-COM-002-9 for the payer's customer reference). **Remedy:** a bound status read of the account by its operation id, or a staff close with a reason. **Precondition:** both before real payouts. Owner: the lead.

**The item of (b) built 2026-12-24 by FIX-COM-002 Part 15 (on its branch).** It has no payment, so it is announced only once version 2 of `RECONCILIATION_EXCEPTION_CREATED` is in use (G-COM-004-9). The staff close of (b) and all of (a) stay open.

**Two parts of (b) added 2026-12-24 (review of #769).** **Now:** staff cannot act on such an item. **Remedy:**

1. The staff list of open items names the company of an onboarding item. Today no list shows an item without a payment, and the list in pull request #761 shows neither the company nor the operation.
2. Staff can close an onboarding item whose request has already ended, by a late answer. `ResolveReconciliationItem` needs a payment, so today that item stays open, and after a late refusal the company stays refused.

**(b) built 2026-12-24 for test money** (`RecoverPayeeAccount`; `docs/implementation/G-COM-002-9-plan.md`, section 6): both parts above, the announcement, and a command that looks for the account, confirms it or sends the same request again. **(a) stays open:** an account that was found gets no new hosted address, and the Stripe adapter still withholds the onboarding call.

**(a) built 2026-12-25 for test money** (`RenewPayeeOnboardingAddress`; `docs/implementation/G-COM-002-9-plan.md`, section 7). Staff ask for a new setup address on the company's page. Refused: a member of the company, a company without a stored account, one with an open item about its account, and one whose setup is finished. **Left of (a):** the Stripe adapter withholds this call together with the onboarding call, until the account configuration is decided. A sandbox run must then show it, and whether Stripe ends the earlier address.

**This still blocks live keys.** With a real provider, a company whose account was found, or whose address lapsed, cannot finish its setup until the Stripe adapter offers the calls of (a), and after 23 hours with nothing found it stays refused until the provider confirms in writing. When the provider answered with two different accounts and none is stored, the conflict item can be neither recovered nor closed either (as G-COM-002-9); no command says which account is right, and an engineer must act. Nothing is held today: no deployed service composes a payment provider.

### G-COM-002-8 After the release call, a later provider fact about a payout reaches a person only (lead item; raised by the FIX-COM-002 Part 3 plan, P3-D1, P3-D7)

Not a founder decision. The release's own answer is applied by its after-commit advance; nothing else applies a payout fact: no `RecordPayoutStatus` (a payout webhook joins no payment intent and is kept, G-COM-004-6), no payout half of `ReconcilePayment` (`READ`, `CONFIRM`; an unknown outcome or a fact that needs a person opens a reconciliation item a person can only close with `ResolveReconciliationItem`), no sweep of unresolved payout intents (an ask whose after-commit step never ran stays `RELEASE_PENDING` with no item until a replay of the same key), and `PAYOUT_PAID` stays pending. **Precondition (as G-COM-002-4 was for payments):** all of these exist before any deployable composes a payout provider. Owner: the lead.

**Half built 2026-12-02 by FIX-COM-002 Part 5 (on its branch; `docs/implementation/FIX-COM-002-plan.md` P5-D1 to P5-D5).** A verified webhook's payout fact that joins the release's recorded call is now applied in the receipt's transaction: a confirmed or declined release moves the payout to `RELEASED` or `FAILED`, and a paid report moves a released payout to `PAID` (`PAYOUT_PAID` version 1 registered). Every other payout fact opens one reconciliation item and moves nothing. **Still open, and still a precondition of composing a payout provider:** a held payout fact is not re-joined to its release by the sweep; no sweep of unresolved release intents; no person's `READ` or `CONFIRM` for a payout item.

**Sweep built 2026-12-02 by FIX-COM-002 Part 6 (on its branch; plan P6-D1 to P6-D3).** The `commerce-reconcile-payments` job now also advances unresolved payout releases record-only: a release never sent or still pending past 10 minutes opens one item and stays open; an answered call is applied from the record. **Still open:** the re-join of a held payout fact, and a person's `READ` or `CONFIRM` for a payout item.

**Re-join built 2026-12-02 by FIX-COM-002 Part 7 (on its branch; plan P7-D1 to P7-D3).** The provider sweep now re-joins a payout fact held at receipt to its release and applies it with the rules the webhook recorder uses. **Still open:** a person's `READ` or `CONFIRM` for a payout item.

**Person's READ and CONFIRM built 2026-12-02 by FIX-COM-002 Part 8 (on its branch; plan P8-D1 to P8-D6).** `ReconcilePayout` (`POST /api/v1/manage/payouts/{payoutId}/reconcile`, permission `payment.reconcile`, staff with two factors and a recent sign-in, never the payer or a payee member): `READ` sends nothing and reads the provider's record of an unknown release call after the commit; `CONFIRM` applies a fact that needs a person through the payout rules (`RELEASED` or `FAILED`) and closes the item. **G-COM-002-8 is built.** What remains is G-COM-002-10 below.

### G-COM-002-10 A release the provider answered `PENDING` and never reported on cannot be settled by a read (lead item; raised by the FIX-COM-002 Part 8 plan, P8-4)

**Decided 2026-12-24 (a part-owner):** staff may ask the provider, and a staff member confirms its answer, for payouts only. The rule is the ADR-0019 amendment of that date. Not built. The build must also cover two cases its review found: a payout already `RELEASED` that is never reported paid, and a `payout.paid` report that arrives before `payout.created`, which leaves the payout stuck today. Record `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`.

**Built 2026-12-24 (plan `docs/implementation/FIX-COM-002-plan.md`, Part 13, on its branch).** Both cases and the early `payout.paid` report are covered. A released payout nobody reports on reaches a person after 7 days, an engineering setting. Condition 1 of the amendment was corrected on 2026-12-24 (review of pull request #736): any released payout with no paid or failed result can be asked about, however its call was settled.

Not a founder decision. `createPayout` answers `PENDING` (ADR-0021 SC-7) and a webhook settles it. If no webhook ever arrives, the sweep opens one `PROVIDER_OUTCOME_UNKNOWN` item after 10 minutes and the release stays open; a late webhook is still applied. A person's `READ` cannot settle it: `resolvePaymentCall` reads only a call whose outcome is unknown or whose lease lapsed (ADR-0019 PC-5), and `ResolveReconciliationItem` refuses an item whose release is open. **Remedy:** an ADR-0019 amendment that lets a bound read by the recorded reference settle a `PENDING` money call, then the same `READ`. **Precondition of live keys, not of the Staging switch-on:** the provider retries a webhook for days, and the kept-fact sweep re-joins a late one.

### G-COM-002-12 A payout whose reports and reads never agree can drop out of sight (lead item with an owner question; raised by the review of pull request #736). **Blocks live keys.**

Example: Stripe pays a contractor, then the bank sends the money back. Staff ask and Stripe shows the payout failed. Stripe's "paid" report arrives late and disagrees; the "failed" report never comes. Every new read says failed, and `CONFIRM` always answers `REPORT_DISAGREES` (ADR-0019 PC-5, amendment 2026-12-24, condition 6). A failure that arrives before a delayed paid report ends here too: since the fix of review H1 neither is applied by itself.

**Now:** nothing moves, and each disagreement opens an item. Once the payout is `RELEASED`, staff can close those items, and the sweep that tells a person about a silent payout does not raise it a second time. The contractor is then unpaid and nobody is reminded. Acceptable while only test money moves.

**Question for the owner (it changes condition 6, so it is not built).** May a staff member confirm a read that **started after** the disagreeing report was recorded? Such a read is the provider's newer word. **Likely remedy: yes**, under the same people, reason and sign-in rules, with both the report and the read named in the audit.

**Built 2026-12-29 for test money (#1135):** two people settle such a payout from the provider's own record, also one that was recorded as paid or failed (`docs/01-business/founder-decisions/owner-decision-2026-12-29-payout-outcome-by-two-people.md`; G-COM-005-19). The question above is answered that way for test money only. **The owner confirms the rule before live keys.**

### G-COM-002-13 A provider answer that contradicts a report can be lost, and a second payout sent (lead item; raised by the review of pull request #762). **Blocks live keys.**

Not a founder decision. Example: a report says a contractor's payout failed. Stripe's own answer to the same request then says it was made. FIX-COM-002 Part 14 tells a person and holds the retry, but Commerce compares the two only once, in a step after the answer is saved. The review reproduced three ways to lose that comparison. Each ended with a second payout and no item:

- (a) The process stops after the answer is saved on the call record, before the comparison.
- (b) The process stops, and the report had already settled the call record. The contradicting answer is then stored nowhere.
- (c) **Nothing stops.** A database error while the item is opened makes the advance fail. Neither the sweep nor a repeated key compares again.

**The payment side has the same gap** (`answerOnResolvedIntent`), for a hold, a charge and a refund.

**Now:** the person is not told and staff may retry. Acceptable while only test money moves.

**Remedy (owed before any live provider key is composed):** the payments package saves the conflict with the call record, in the transaction that completes the call, and the sweep opens the item from it, for payouts and payments. **Not a remedy:** comparing at retry time. It misses (b) and blocks legitimate retries.

**Built 2026-12-24 (plan `docs/implementation/G-COM-002-13-plan.md`; on `main` since 2026-12-25, #815).** The provider's own answer is kept in the transaction that completes the call, for holds, raises, charges, refunds and payouts. The sweep compares each answer nobody compared and opens one item for a contradiction. A payout retry is refused as soon as a contradicting answer is saved, also before anyone was told; an answer that agrees delays no retry. The retry judges the saved answer, not the moment of the comparison, so (b) is covered and legitimate retries are not blocked.

**What stays open:** a contradicting answer from before this change was never stored and cannot be found again. And when the sweep itself does not run, no alert fires: the age of its last success is measured, but its alert limit is not set (OD-DATA-007-01). Staff then see a refused retry (`EARLIER_ANSWER_IN_CONFLICT`) and no item, until the sweep runs again. A limit for this job is owed before live keys. **Note of 2026-12-25 (G-COM-002-31, on its branch):** a sweep that runs and keeps failing is now told to staff; one that does not run at all is not.

### G-COM-002-14 A second hold, raise or refund can be sent while the first may still succeed (lead item; raised by the follow-up to pull request #762). **Blocks live keys.**

Not a founder decision. Example: a homeowner's card is asked for a $300 hold. Before Stripe answers, a report says it was declined. The homeowner enters a card again and a second $300 hold is sent. Then Stripe answers the first request: the hold was made. The card now carries two holds.

Tested on `main` at 1ada59e00 with a scripted provider and a real test database: the second request was sent in 48 of 48 cases, 16 each for a hold, a raised hold and a partial refund. It was sent before and after the late answer, and also while an open `PROVIDER_ANSWER_CONFLICT` item said the two disagreed. A charge has no such path on `main`: a declined charge cannot be tried again there.

**Payouts too.** #762 refuses a retry while a conflict item is open. A retry pressed after a declined report, but before the first call has answered for itself, is stopped only if that answer arrives before the send. Since proven by a test: **G-COM-002-19**.

**Two more gaps found with it.** After a declined refund, a late answer that it succeeded opens no conflict item when the call record was not settled first. For a hold and a raise, a late "pending" about another reference tells nobody in the same situation.

**Now:** acceptable while only test money moves. For refunds the captured amount remains the limit.

**Remedy (owed before any live provider key is composed):**

1. The payments package says whether a call answered for itself (`readPaymentCallStanding`). **Built** in the pull request that adds this entry.
2. Commerce sends no new hold, raise or refund while an earlier one of the same kind is undecided, was only reported declined, or has an open conflict. It checks at the request and again just before the send. A late answer that contradicts a declined report always opens an item, and a call that never answers reaches a person. **Built** (FIX-COM-002 plan, Part 17), with the limits below.
3. The same check for a payout retry (**G-COM-002-19**). **Built** (FIX-COM-002 plan, Part 18).

**Limits of item 2:**

- News that arrives between the last check and the send itself is not seen. That window cannot be closed on Fixora's side.
- A raise or refund Stripe answers with "pending" holds back the next one until Stripe reports the first. While the first is open, no person can clear it. A request that never arrived can be ended by two people since 2026-12-29: **G-COM-002-16**.
- A refund whose own answer was a decline and that is later reported as made now opens a conflict item, also while its decline item is open, so a second refund is held back. **Built** with the change for a declined refund (OD-COM-003-03). This entry can close once that change is on `main`.
- One person may close the item and then ask for the refund again (OD-COM-002-05, decided, not built). Since 2026-12-29 a refund that two people ended as never arrived is not asked for again by the one who confirmed that (FIX-COM-005 plan, PP-8). For a hold or a raise the homeowner asks, not the person who closed it.
- The sweep looks back seven days for a request that is still in the way. If the worker stood still for longer, no item is opened by itself; the next request is still refused.

**What tests cannot show without real Stripe:** whether Stripe itself refuses the second request, whether it ever sends a decline report before the answer, and how late an answer can come.

### G-COM-002-15 Staff could see an early report as the provider's own answer (lead item; raised by the follow-up to pull request #761). Built 2026-12-24.

Not a founder decision. Example: Fixora asks for a $300 charge. Before the provider answers, a report says it was declined. The staff view then said `DECLINED`, with nothing to confirm, although the call was still running and could still answer something else. An early success had the same fault. It was a display fault only: it freed nothing and sent nothing.

**Built:** the view says `IN_PROGRESS` until the call answers for itself or its lease of 120 seconds ends. From then it shows the answer, or the reported result. An answer that a person must confirm is still shown at once (`docs/implementation/FIX-OPSW-008-commerce-reads.md`, R-7b). The published contract is unchanged.

### G-COM-002-16 A hold, charge, raise or refund whose answer is lost, and that Stripe does not know, can never be cleared (lead item; raised by the review of pull request #803). **Blocks live keys.**

Not a founder decision. Example: staff refund $50 and Stripe's answer never arrives. Staff press READ, and Stripe has no record of the request. The refund stays open for good, and every later refund of that payment is refused.

- **Why.** `READ` leaves the request open when Stripe shows nothing (ADR-0019 PC-5: a lookup that finds nothing is not a confirmation). `CONFIRM` is refused, because there is nothing to confirm. Closing the item is refused (`INTENT_OPEN`). A raise or refund that Stripe answered with "pending" and never reports on ends the same way. Before G-COM-002-14 a later refund was still possible, which is the risk that rule removes. **A first hold is stuck the same way** (added 2026-12-28): the job then takes no other card, and the homeowner's page goes on saying that Fixora waits for the card provider.
- **Now.** Fails closed: a person has the item, and nothing more is sent. Test money only; an engineer must act.
- **Remedy (owed before any live provider key is composed).** A staff command that ends such a request once Stripe itself confirms that it never took it, with a reason, audited, and with another person than the one who then asks again (OD-COM-002-05).
- **Built 2026-12-29 (test money; recommended option under the standing instruction),** for a first hold, a raise, a charge and a refund. 23 hours after the first try, one person asks Stripe. If its own record shows that nothing arrived, another person confirms it with a reason. No money moves. Afterwards the homeowner can enter a card again, or the raise, charge or refund can be asked for again. It is refused when anything ever said that the money moved. A question no longer sends anything: sending again is an order of its own. A raise is also ended when Stripe shows its hold as gone and never charged; its payment ends with it, and the homeowner enters a card again.
- **Differs from the remedy above:** the second person is the one who confirms, not the one who asks again. Two people have then looked, before anything can be asked for.
- **Built 2026-12-30 (test money; same instruction):** a raise or a refund that Stripe answered with "pending" can be asked about. A refund is asked for by Stripe's own number, and a person confirms "paid" or "failed". For a raise the hold is read: when it names this raise and keeps the new amount, a person confirms the raise, also when its answer was lost. When the hold is gone and was never charged, two people end it. The page says since when a request is pending and when it was last asked about.
- **Still open:** a refund that Stripe goes on showing as "pending", or never shows clearly (an owner's question: how long to wait, and whether two people may end it). A raise that stays "pending" ends with its hold, which runs out by itself. A hold, a charge or a release that was answered with "pending" has the same way out since 2026-12-30 (G-COM-005-44). Also open: the sandbox run (Z-63). **These go on blocking live keys until they are done.**

### G-COM-002-17 After a stop, a refund's only item still says "declined" although Stripe answered that it was made (lead item; raised by the review of pull request #803). **Blocks live keys.**

Not a founder decision. Example: staff refund $50. A report says it was declined, and a person gets the item "declined". Then Stripe's own answer says the $50 was refunded. Fixora saves that answer and stops before it compares the two. The item still says "declined" only.

- **The risk.** Staff who close that item without looking at Stripe's records may then send the $50 a second time. A hold or a raise has no such item, so the sweep opens one that says the outcome is unclear.
- **Remedy (owed before any live provider key is composed).** The sweep opens `PROVIDER_ANSWER_CONFLICT` for such a request, also beside the open "declined" item. **Built with G-COM-002-13 (#815, on `main` 2026-12-25):** the sweep compares the saved answer and opens that item beside the "declined" one. Test: `second-request.integration.test.ts`, "refund: a report that settled the call, then "succeeded" and a stop".

### G-COM-002-18 The sweep's search for requests that hold back the next one is slow at volume (lead item; same review)

Not a founder decision, and it does not block live keys. Measured by the reviewer: 382 ms for 72 requests beside 20,000 provider reports. It runs in the background job only, but shares that job's time limit with the payout evaluation, so it can delay it. **Likely remedy:** a `UNION` instead of the `OR` in `listDoubtfulRequests`, and an index on `commerce.provider_event_fact_sweeps.restored_operation_id` (a migration).

### G-COM-002-19 A second payout is sent when a retry follows a reported failure before the first call has answered (lead item; proven while building G-COM-002-14). **Blocks live keys.**

Not a founder decision. Example: Ali is owed $400 and staff press Pay. Before Stripe answers, a report says the payout failed. Staff retry, and a second $400 is sent. Then Stripe answers the first call: that $400 went out too. Ali was paid $800.

- **Proven** with the payout code of `main` at 4b99c112e, a scripted provider and a real test database. The second payout was sent in both orders: with the first call's record settled before the retry, and after it. The payout ends as released, and the `PROVIDER_ANSWER_CONFLICT` item opens only afterwards.
- **Built 2026-12-25 (FIX-COM-002 plan, Part 18).** A retry waits until each earlier call has answered for itself. It is checked when staff press retry and again just before the send. The proof is now its first test.
- **When the call never answers** (lead-adopted at the recommended option under a part-owner's standing instruction of 2026-12-24, test money only): once no answer can come any more, about two minutes after the send, Stripe's own report that the payout failed is enough, if the payout was sent once. A lookup by Fixora that finds nothing is not.
- **Refused and not solved here:** a failed payout that was sent twice and never confirmed; one reported as paid after its last failure; one whose call was declined and that a report says was made; and one for which the reports name a second payout that did not fail. No second payout is sent, but no command moves that payout either; it belongs to G-COM-005-9.
- News that arrives between the last check and the send itself is not seen.
- **Not known:** whether real Stripe ever sends a failure report before its answer.

### G-COM-002-20 Nobody is told when a report names a second payout of the same request (lead item; raised by the review of pull request #811). **Blocks live keys.**

Not a founder decision. Example: staff send Ali $400. Stripe's report says that payout failed. Another report, about the same request, says that a different payout of $400 was paid. The two do not fit: Ali may have the money.

- **Part 1, built 2026-12-25 (FIX-COM-002 plan, Part 19).** Stripe's own "paid" and "failed" reports can arrive without our request number. Such a report now counts for a request when it names exactly a payout that the request's own answer or another report named. "Paid" stops the retry; only a later "failed" about the same payout lets it go, not a person who closes the item. The background job opens one conflict item that names the payout. The report itself moves nothing.
- **A report that does carry our request number but names another payout** is told to a person in the same way. One that arrives while the request is already with a person is kept with that person's item.
- **Part 2, built 2026-12-25 (FIX-COM-002 plan, Part 21; ADR-0021, amendment 2026-12-25).** Every payout Fixora makes carries our request number in Stripe's own record of it. Fixora now reads it there too. "Paid" about a payout that names our request stops the retry, and a person gets a conflict item on that payout. It never moves a payout, because that number can be edited at Stripe. A number that is not ours, disagrees with what Fixora recorded, or belongs to another company's request is not believed: a person gets the report instead.
  - **Still open:** a sandbox run must show that Stripe's "paid" and "failed" events carry the number.
- **A report that is still being saved while a retry goes out, closed 2026-12-25 (P21-D5), except one case.** The retry now waits until the report is saved, and then stops. One that Stripe delivers after the retry was sent cannot stop it.
  - **The case left open, closed 2026-12-29 with part 3:** two reports about a payout Fixora does not know were being saved at the same moment, the second without our number. The retry now also waits for every such report of the company.
- **Whose a payout is, when that is not clear (corrected 2026-12-30).** An earlier text here said that this case was only a missing alert. That was too little. It is G-COM-005-56 now, built for test money, in force once its pull request is merged.
- **One report, two payouts of the same company (registered 2026-12-25; built 2026-12-30 on its branch, `FIX-COM-005-alerts-plan.md` section 9: each of the two payouts gets its own alert).** As registered: One report links a payout at Stripe to the request of payout A, and the payout's own data names the request of payout B. Both retries are refused, but the item is opened on one of them only, so nobody is told why the other is refused. A second item needs a second lock and two items for one report in the background job, so it is a change of its own.
- **Part 3, built 2026-12-29 (on its branch; FIX-COM-002 plan, Part 22; ADR-0021 and Commerce amendments of that day).** A "made" or "paid" report of the company that names neither a request nor a known payout now holds back a second payout to it (`PAYOUT_REPORT_UNMATCHED`). **Waits for approval:** the staff texts. Its item (`UNMATCHED_PAYOUT`) names no payout.
  - **The same when the number was edited at Stripe.** A payout Fixora does not know, whose number was replaced by garbage or by one that is not ours, is held back in the same way.
  - **Design adopted 2026-12-25** by the engineering lead under a part-owner's standing instruction of 2026-12-24, not a separate answer; test money only. The payments port says whether a payout belongs to the paid company's account. A "paid" or "made" report for that company, not older than its earlier request, stops the retry. The amount need not match.
  - **What ends it:** the report is joined to a request; or a person closes the item with a reason, and a different person retries. This changes rule D-4 of `docs/implementation/G-COM-004-9-plan.md` for payouts.
  - **Risk:** a payout that Stripe makes by itself, or that somebody makes in Stripe's dashboard, stops that company's retries until a person looks. So does Stripe's own collection of a balance below zero.

### G-COM-002-21 No payment can be created once the work is completed, and one could name the wrong company (lead item; raised in review, reproduced on `main` at 55d752d16). **Built and merged (#864; its open end with #883).**

Not a founder decision. OD-COM-004-01 lets a payment be created through completion and customer review. Example: Ali's Plumbing finishes the repair and the homeowner has no card on file yet. She can never pay.

- **Why.** Completion ends the technician's assignment, and Commerce looked for the company of a live assignment only (`COMMERCE_PARTIES_UNAVAILABLE`).
- **Also found: the wrong company.** Staff take a priced job back from Ali and assign Ben. Until Ben's work order is made, Ali's is still open, and a payment created on it named Ben's company. Commerce looked by service request, not by work order.
- **Built 2026-12-25 (#864, merged).** The company comes from the work order's own assignment: a live one, or one ended by the completion. Any other end (takeover, cancellation, an unrecorded or unknown reason) names nobody and the payment is refused. Service Execution's `GetApprovedScopeVersion` now also answers the work order's assignment; Fulfillment answers how it ended. The rule is one function in Commerce, `assignmentStandingOf`, for G-COM-002-22 and the release of G-COM-004-1 too.
- **A request cancelled after the work was completed can still be paid**, once Fulfillment has received the completion event. The work was done, and the homeowner is the one who asks (lead-adopted at the recommended option under a part-owner's standing instruction of 2026-12-24; test money only).
- **Completed, then cancelled or taken over before Fulfillment has received the completion event:** refused until G-COM-002-22, which corrects it: the work was done, so the company is paid.

### G-COM-002-22 A payment made before a job was taken back can still be held and charged (lead item; proven while building G-COM-002-21). **Built and merged (#883). What remains is G-COM-002-27, which blocks live keys.**

Not a founder decision. Example: the homeowner's payment names Ali. Staff then take the job back from Ali, or the homeowner cancels it. The card can still be held, and staff can still press charge, for Ali.

- **Proven** over HTTP with the real takeover and the real cancellation, and a scripted provider (`payment-after-completion.integration.test.ts`; the fix turned that test round).
- **Why.** The hold and the charge read the approved price and the state of the work order. They do not ask how its assignment ended, and the work order stays open until the next one replaces it, or a person closes it. After that they are refused.
- **The contractor is not paid out:** the payout is set up but never becomes payable, because it needs the completion of that work order, which can no longer come.
- **Built 2026-12-25 (#883, merged; `docs/implementation/G-COM-002-22-plan.md`).** The card entry, the hold, the raise, the charge and another try of a declined charge ask the same question about the assignment, also just before the send. Work the company completed stays payable. A hold already made is G-COM-004-1.
- **What remains:** a takeover in the moment between the last check and the send. The charge is then made once and no payout becomes payable. A person is told since 2026-12-30: G-COM-002-27.

### G-COM-002-27 A charge can land on a job that was taken back during the call, and nobody is told (lead item; found in the review of #883). **Blocks live keys.**

Not a founder decision. Example: staff press charge for Ali's job. While the card provider is working, another staff member takes the job back from Ali. The homeowner is charged for a job that Ali no longer has.

- **Before:** the charge is recorded once, as it happened, and Ali's payout never becomes payable. No item was opened, so nobody was told that the homeowner paid for nothing.
- **Giving it back takes two steps.** A full refund of a payment that is only charged is refused (409, `FULL_REFUND_FROM_CAPTURED`, OD-COM-003-01), so staff need two partial refunds.
- **Built for test money 2026-12-30 (on its branch; Commerce amendment of that date):** the regular check looks at every charge without a completion and opens one item when the job was taken back or cancelled, during the charge or after it. The item stays until the homeowner has everything back or the completion is on record. Nothing is paid or given back by itself.
- **An owner's rule is missing:** what Ali is paid when he had started the work and it was not completed. Until then the payout stays refused and the item open. It is the same rule that checklist Z-100 waits for.
- **The opposite order, also rare (second review of #883, simulated):** a takeover lands while the technician's completion is still being saved, and both of Commerce's questions fall in between. Finished work is then closed as taken back: the payment stays `CAPTURE_PENDING`, a new charge is refused and an item is open. No money moves. **Built for test money 2026-12-28 (FIX-COM-005 box 4):** staff press "charge again" once the work reads completed. The held-back request was never sent, so nothing can be charged twice.

### G-COM-002-23 A refund of a closed or cancelled job was recorded and never sent (lead item; found while building G-COM-002-22). **Built and merged (#877). Its last part is built with G-COM-005-13, point 5; the sandbox run (checklist Z-63) still blocks live keys.**

Not a founder decision. Example: a job is closed and staff refund Maria $100. Fixora wrote the refund down, but just before the send it asked whether the job may still be charged. The answer was no, so Maria got nothing.

- **Before:** the refund ended with an item and could not be sent again. It also kept counting, so a new refund of the same money was refused as too much.
- **Built:** a refund is sent whatever became of the job, also when the job cannot be read. The rule is only for holds, raises and charges.
- **A refund that was already held back:** staff ask for it again with `RefundPayment` and then close the old item. A refund that ended without reaching the provider no longer counts. An open, unclear, declined or retried one still counts.
- **Paid twice, found in review and fixed on the branch.** The provider refused a refund of $120, staff asked again, and the first was then reported paid. The second was still sent: $240 on a charge of $125.50. Now all refunds that were or may be paid are added up once more just before the send, and a report that arrives before the send stops it.
- **What cannot be stopped:** a report that arrives after the second refund was sent. A person gets an item of its own about it.
- **A report with no usable name (built 2026-12-29, test money):** no further refund goes out before a staff member checked the earlier one at the provider: G-COM-005-13, point 5. What Stripe really sends must still be seen in the sandbox (checklist Z-63), and that blocks live keys.
- **Two more found in review, each with an entry of its own that blocks live keys:** G-COM-002-25 and G-COM-002-26.
- **Closing the old item:** a person closes it, before or after the new refund is sent. Nothing closes it by itself.
- **What stays:** the old request stays listed as asked for, and never completes.
- **Checked in reverse:** the check has one caller. A payout, its repeat, a read and a report from the provider do not pass through it. A payout has a check of its own, which asks about the payout and not about the job's price.
- **Not known:** nothing here was tried with real Stripe.
- **Added 2026-12-28, for test money (recommended option taken under the part-owner's standing instruction):** a refund that was asked for before news about an earlier one is not sent after a person dealt with that news. Staff ask for it again. `docs/implementation/G-COM-002-23-refund-news-plan.md`.

### G-COM-002-25 A refused refund that is later reported as declined can never be asked for again (lead item; proven in the review of #877). **Blocks live keys until this fix is merged.**

Not a founder decision. Example: staff refund Maria $120 and the provider refuses the request. A moment later its report says the same: declined. No money moved, but that $120 can no longer be refunded.

- **Before:** a refund that took nothing stopped counting only when no report at all was about it. A report that says "declined" is a report too, so the amount was stuck for good, also when staff had already asked again. Too little could be refunded, never too much.
- **Built 2026-12-25 (on its branch; `docs/implementation/G-COM-002-25-plan.md`).** For a refund that was never sent, or whose only try was refused, only a report that says something else than declined counts. The check before the send stays, so a later "paid" report still stops the second refund.
- **Stricter in two places.** A refund whose provider could not be reached now counts, also once its request is closed. And a "paid" report that names only a reference which an earlier "declined" report named is connected to that refund.
- **What remains:** the sandbox run (point 1 of G-COM-005-13). A "paid" report with no name Fixora knows now stops a further refund until a check was made after it (point 5).

### G-COM-002-26 A refund is still sent when the payment becomes disputed after staff asked for it (lead item; proven in the review of #877). **Blocks live keys until this fix is merged.**

Not a founder decision. Example: staff refund Maria $120. Before it is sent, her bank reports that she disputes the charge. The refund is sent anyway, and the bank may take the same money back as well.

- **Before:** a refund asked for on a payment that is already `DISPUTED`, or whose dispute was reported, was refused. That was not asked again just before the send. The refund went out once. Fixora then could not record it, because no refund leaves a `DISPUTED` payment: it stayed `REQUESTED`, and a person got the item `PROVIDER_FACT_REFUSED`.
- **Built 2026-12-25 (on its branch; `docs/implementation/G-COM-002-26-plan.md`).** It is asked again just before the send, under the payment's lock. Nothing is sent, and a person gets the item `PROVIDER_CALL_NOT_SENT`. A refund that was tried before, on a payment whose dispute was only reported, stays open, so a mistaken report cannot leave it stuck.
- **Also closed: a dispute Fixora could not record.** A partly refunded payment can never read `DISPUTED`, so its dispute is only an item for a person. A second refund was accepted and sent all the same. Now no refund is accepted or sent while such an item is open. Closing it, after a look at the provider, frees the refund. Recommended option, taken under the part-owner's standing instruction; it refuses more than before, never less.
- **What remains:** a dispute reported after the send cannot be stopped. What real Stripe does is not tested.

### G-COM-002-24 A false item holds a retry back when the sweep applied the report (lead item; found while following up pull request #762)

Not a founder decision. It never sends money twice; it only stops a retry until a person closes the item.

- **What happened.** Stripe reports that a payout failed, without our request number, before its answer to our request arrives, so the report waits. The answer then says "pending" about the same payout. The sweep applies the report, and staff retry at once. Fixora compared the answer only with reports applied on arrival, found none, and opened an item saying that the answers disagree.
- **Built 2026-12-25** (FIX-COM-002 plan, Part 14, P14-D6). Reports that the sweep applied are compared too. No money rule changes: another payout, or a report that names none, still opens the item.

### G-COM-002-29 A refund that was tried and not paid cannot be given up (raised by the reviews of #900 and #905; proven by test). **Built 2026-12-29 for test money. Blocks live keys until the sandbox run (Z-63) and the owner's answer below.**

**Built 2026-12-29 (test money; recommended option under the part-owner's standing instruction).** Each of the four cases now has an end in Fixora, each proven by a test that goes all the way (`refund-shown.integration`, "G-COM-002-29"):

- **The first three:** one person checks the refund with the provider, and another one confirms that it took nothing (`CONFIRM_NOT_TAKEN`, G-COM-002-16 and G-COM-005-20). It is possible once the 23 hours are over in which Fixora may send it, and only when the provider's own list of refunds agrees with Fixora's records. Then the refund no longer counts. In the first two cases exactly the rest can be refunded; after a real dispute nothing more goes out.
- **Declined, and it was too large:** a staff member closes its item as not owed. It then stops counting, under the same proof that sending it again needs, and what is really owed can be asked for. If the provider says later that it was paid after all, nothing more is sent and a person is told.
- **Not changed:** a refund that was sent is never withdrawn, and its record stays as it is.
- **Still open:** how far the provider's record can be trusted for this (Z-63), and the owner's answer to the question at the end of this entry. A refund for which that record never gets clear stays with a person and goes on counting.

**What was reported (the state before):** not a founder decision. No staff command ends a refund that was tried, not even when everybody knows it must not be paid. Three cases and a fourth one that was added later; the first two fail closed (too little can be refunded in Fixora, never too much):

- **Tried twice.** Example: the first try of Maria's $120 refund could not reach the provider, and the provider refused the second. The request is closed, staff close its item, and the $120 can never be refunded. `RefundPayment` answers `REFUND_EXCEEDS_REFUNDABLE`, `WithdrawUnsentRefund` `REFUND_SENT` and `RetryDeclinedRefund` `DECLINE_NOT_PROVEN`. A `READ` helps only if the provider shows the refund as paid. This was so before #905.
- **Tried once, and then an earlier refund was reported paid.** The second refund may never be sent, so its request is closed. Its amount goes on counting beside the paid one, so less of the rest can be refunded than is left. Before #905 it did not count. Keeping the request open does not solve this: its item could never be closed, and an open item also holds back the contractor's payout.
- **A real dispute of a partly refunded payment.** Example: Maria got $5 back, and a refund of $6 more could not reach the provider. Then she disputes the charge at her bank, and wins. Such a payment never reads `DISPUTED`, so the $6 request stays open. Its item cannot be closed (`INTENT_OPEN`) and the refund cannot be withdrawn (`REFUND_SENT`). **Changed 2026-12-29:** a `READ` never sends a refund any more. Sending it again is an order of its own (`SEND_AGAIN`), refused while an item of the dispute is open, and refused to whoever closed one. So the $6 goes out only if two people take the dispute for settled. Giving the refund up is still not possible.
- **Declined, and it was too large.** Example: staff refund $100 of a $125.50 charge by mistake, the card provider declines it, and the customer is owed only $50. The $100 goes on counting, so the $50 is refused (`REFUND_EXCEEDS_REFUNDABLE`), and only the $100 can be sent again. Too little can be refunded, never too much. **Until it is built:** give the $50 back at the provider.
- **Until it was built, in the first two cases:** do not close the item of such a refund. Give the money back at the provider.
- **In the third case, until it was built:** staff keep the dispute's item open and never send that refund again (`docs/runbooks/payment-dispute-item.md`). The contractor's payout waits as long.
- **Proposed then:** a staff command that gives up such a refund, by a second person, after a read at the provider that shows nothing was paid. How sure such a read is depends on the sandbox run (checklist Z-63). The time limit of G-COM-005-25 has to come together with it: a limit alone would leave a refund that can be neither sent nor ended.
- **Question for an owner (2026-12-28, not needed for test money):** may a staff member give up a refund that was sent, once 23 hours have passed and the provider's own record shows it as not paid? The lead adopted for test money that a refund which was sent is never withdrawn (C-20; no owner was asked). **Recommended, and built for test money on 2026-12-29:** yes, by a second person. The final rule stays the owner's, before live keys.

### G-COM-002-32 A refund that was sent again and paid can go out with no item that says so (raised by the second review of #900; proven by test; older than #900). **Built 2026-12-28 for test money.**

Not a founder decision. Example: Maria's refund could not reach the provider. Staff send it again, and this time the provider pays. While it does, her bank reports a dispute.

- **What happens:** the payment now reads `DISPUTED`, and no refund leaves a disputed payment, so Fixora cannot record it. The request has an item from the first try, "the provider did not take it" (`PROVIDER_NOT_APPLIED`), and a request has one item only (`openReconciliation` in `advance.ts`). No other item is opened.
- **Harm:** the item says the opposite of what happened. Once it is closed, no item says that the money went out, and the refund still reads as asked for. The bank may then give the same money back as well.
- **A refund that was never tried before** gets the right item (`PROVIDER_FACT_REFUSED`).
- **Remedy, not built:** when the answer to a request contradicts the item it already has, open one more item that says so, as for a request that had ended (`openUnlinkedItem`). Owner: the lead.

**Built 2026-12-28 (test money).** When the provider confirms a request whose item says that nothing was taken, and Fixora cannot record it, the payment gets a second item (`PROVIDER_FACT_REFUSED`) that says so. The first one keeps its kind.

### G-COM-002-33 An unclear look at an ended refund can hold back the rest of the payment (lead item; raised by the review of the duplicate-refund work, 2026-12-28; reproduced there). **Built 2026-12-28 for test money. Its rest blocks live keys.**

Not a founder decision. Staff may ask the provider what its record shows for a refund whose request has ended. Two cases have no way out in Fixora. Both fail closed: too little can be refunded, never too much.

- **Pending first, and then something else.** The provider shows the refund as pending once. After that only "paid, exactly as asked" or "not paid" ends the case. When it shows the refund as paid for another amount, as not found, or in an answer nobody can read, the item cannot be closed (`CONFIRMATION_WAITING`) and nothing more of the payment is refunded (`EARLIER_REQUEST_UNDECIDED`).
- **A declined refund whose own answer named no provider reference.** It was sent again, then shown as paid for another amount or in an answer nobody can read, and later as not paid. It goes on counting, because Fixora does not keep which refund the earlier answer was about, so the two cannot be compared. The Stripe adapter puts a reference on every refund answer it returns.
- **Built (migration `0166`, a provisional number):** Fixora keeps what every such answer showed and which refund of the provider's it was about (`platform.payment_closed_call_reads`, `showed` and `showed_reference`). A later "paid for another amount" of the same refund ends the pending state and opens an item that a person can close. A later "not paid" of the same refund, or of the one the call itself named, clears what an earlier answer showed: the refund stops counting, and the contractor's payout can go (G-COM-005-28).
- **Built 2026-12-30 (test money):** a refund that was shown as pending once, and that Stripe does not find by Fixora's number, is asked for once more by Stripe's own number.
- **Still open:** a refund that Stripe never shows clearly keeps its item, because it may still be paid. What ends it then is an owner's question. Owner of the preparation: the lead.

### G-COM-002-34 A second refund can be stopped without need when a person closed an item at the same moment (lead item; raised by the review of #1199, 2026-12-29). **Open, low.**

Not a founder decision. A refund is not sent when a person dealt with news about an earlier refund after it was asked for. Fixora compares the starts of the two steps. When both run at the same moment, it can stop a refund whose asker had seen the item closed. **Now:** nothing is sent, and staff ask for the refund again. No money goes out wrongly. **Cure:** keep the moment of the asking as well, as for a closing (`docs/implementation/G-COM-002-23-refund-news-plan.md`, section 1.1). Owner: the lead.

### G-COM-002-9 An unknown customer-reference outcome holds the payer with no reconciliation item and no staff close (lead item; raised by the G-COM-002-1 build and its review). **Blocks live keys.**

Not a founder decision. When `createCustomerReference` (G-COM-002-1, `PreparePaymentEntry`) ends unknown, answers invalidly, outlives its lease or conflicts with its call record, its ask in `commerce.customer_reference_intents` stays open. Every later request for that payer, provider and payee is refused `COMMERCE_PAYMENT_ENTRY_HELD` and sends nothing (ADR-0019 PC-5: a non-money call is never settled by a read). Nothing shows the held ask to a person: `RECONCILIATION_EXCEPTION_CREATED` version 1 and the reconciliation item require a payment and a money call, and no staff command can close the ask. **Now:** the payer cannot enter a card for that payee until an engineer acts; with a scripted provider only, nothing real is held. **Remedy (owed before any live provider key is composed):** (1) a reconciliation item kind for a held customer-reference ask, published as a new version of `RECONCILIATION_EXCEPTION_CREATED`; (2) a staff command that closes the ask, either recording the customer reference a person confirmed at the provider (`RECORDED`) or resolving it `NOT_APPLIED` so the payer asks anew, audited with a reason.

**(1) built 2026-12-24 by FIX-COM-002 Part 15 (on its branch):** an item of an existing kind, on the payment, so version 1 of the event carries it. **(2) still open**, and still blocks live keys. Before it is built, the plan settles how a restart avoids a second customer record when the first request did succeed.

**(2) built 2026-12-24 for test money (on its branch; `docs/implementation/G-COM-002-9-plan.md`, section 5; ADR-0019, amendment 2026-12-24, part B):** `RecoverCustomerRecord` looks for the record, confirms it, or sends the same request again under the same id within 23 hours, so Stripe answers a repeat with the first result and makes no second record. **Still blocks live keys:** the rule is accepted for test money only, the sandbox list in ADR-0019 has not been run, and after 23 hours with nothing found the payer stays held.

**Also still open: two different answers.** When Stripe answered with two different records and none is stored, the conflict item can be neither recovered nor closed (`NOT_RECOVERABLE`, `INTENT_OPEN`), and the payer stays held until an engineer acts. That is the safe side: nothing wrong is stored. It needs a staff command that says which record is right. **Not built; blocks live keys.** The different answer itself could also be lost: G-COM-002-28. **Since that fix one more case ends here:** the first answer arrives while staff send the request again, and the repeat names another record. Before, the second record was stored and the first was forgotten. Now neither is stored, and the homeowner or the company stays held until an engineer acts.

### G-COM-002-28 A second, different customer record or company account can go unnoticed (lead item; reproduced in the review of #884 and #885). **Blocks live keys.**

Not a founder decision. Example: Stripe's answer about Ana's customer record is lost. Staff look, find record A and confirm it. Then Stripe's late answer arrives after all and names record B.

- **Normally** a person is told: a conflict item opens, and Fixora keeps A.
- **The gap (before the fix).** If the server stops in the moment between comparing the two answers and opening that item, nothing is left of B: no item, no saved answer. Nobody learns that Stripe made two records.
- **Why.** Fixora saved such an answer only for calls that move money (G-COM-002-13), and nothing for a customer record or a company's account.
- **Harm.** No money moves. The unused record or account stays at Stripe, unknown to Fixora.
- **Built 2026-12-25 (on its branch; `docs/implementation/G-COM-002-28-plan.md`).** A second, different record or account is kept in the moment Fixora sees it. The background job then opens the item, also after a restart, once. While a difference is kept, no confirmation or repeat by staff stores either record. A server that is just storing its own answer still does, and the person is told as well. Fixora chooses nothing, sends nothing and removes nothing at Stripe.
- **Four more ways to the same loss were found and closed:** a record staff saw, when the request itself was answered with another before they confirmed (Fixora now reads Stripe's list again at the confirmation); the first answer arriving while the request is on its way again; staff confirming one record while Stripe answers with another; an answer that names a record another request holds. The one about a record staff saw needed no stop at all.
- **What remains, and blocks live keys. Not built:**
  - If the server stops after Stripe answered and before Fixora saved the answer, only Stripe knows the second record. Closing that needs a search at Stripe after each confirmation.
  - Looking keeps nothing. If staff saw a record and the request was then answered with another, Fixora compares only when they confirm what they saw. If they look again instead and confirm the answer that is shown as arrived, or close the item by hand, nobody is told.
  - If staff confirm what they saw and Stripe's list no longer shows it (removed there, or a late list), Fixora ends the item with its own record and nobody is told, although the time staff named shows they saw another one. Rare; found in the second review of #925.
  - A first answer that arrives while the request is sent again is kept, but no page shows it. If the repeat is lost too and Stripe lists nothing, staff read "none found" although Fixora knows a record. Showing it needs a new answer of the staff command and a change of the page.

### OD-COM-002-03 May a member of the payee company capture or refund (owner; raised by the FIX-COM-002 review, MINOR-5; beside OD-W6-08's second-person question)

**Decided for testing 2026-12-24 (a part-owner): option B, as built, for capture and refund.** To be decided again before real money. Payout release and retry keep refusing a member of the payee company. Record `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`.

- **Question.** The rules refuse the payer as the person who captures or refunds (FIX-COM-003 review m4), and a confirmation refuses a member of the payee company (ADR-0019 PC-5a option B). Must a capture or a refund also refuse a staff member who belongs to the company being paid?
- **Why.** OD-W6-08 option A names a Fixora engineer for every money action and leaves open whether a second person confirms; a staff member with a membership in the payee company would charge on that company's behalf.
- **Options.** (A) Refuse a member of the payee company (a Customer & Identity read, as the confirmation does). (B) No check beyond staff, two factors and the audit (today). (C) A second person for every money action (OD-W6-08's open item).
- **Recommendation.** None: who may move money is the owner's call (OD-W6-08).
- **Placeholder until decided.** B, as built: staff with two factors within 15 minutes, never the payer, audited; no payee-company check is built.
- **Extended 2026-12-01 by FIX-COM-002 Part 3 (P3-D6): the payout release.** `ReleasePayout` refuses a member of the payee company (as a confirmation does), the fail-closed reading: a person who releases a payout must not belong to the company paid. The owner's answer covers capture, refund and the release together.

### OD-COM-002-04 May one staff member close a payout conflict and then retry the payout alone (owner; raised by the review of pull request #762; beside OD-W6-08's second-person question)

- **Question.** A report says a $400 payout failed, and Stripe's own answer says it was made. Fixora holds the retry and shows the conflict to staff. Today one staff member can close the conflict and then send the $400 again. Should a second person have to do the retry?
- **Why.** If the first person is wrong, the contractor is paid twice. The two-person rule decided on 2026-12-24 covers disputes only.
- **Options.** (A) One person may do both (today). (B) The person who closed the conflict may not retry that payout; another staff member must.
- **Recommendation.** B, the same rule as for disputes.
- **Settled 2026-12-24 for test money: B. Built 2026-12-25** (FIX-COM-002 plan, Part 18), also for `StartPayoutAgain` (Part 20). Not a separate answer of a part-owner: the lead took the recommended option under a part-owner's standing instruction (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`). Looked at again before real money.
- **As before:** staff with two factors within 15 minutes and a reason, never a member of the payee company, audited.

### OD-COM-002-05 May the person who closed a refund or charge conflict then refund or charge again alone (beside OD-COM-002-04)

**Decided for testing 2026-12-24: option B.** The engineering lead took the recommended option under a part-owner's standing instruction of 2026-12-24; the part-owner did not answer this question separately. Test money only: to be decided again before real money.

**Built for charges 2026-12-24, and stricter than option B's wording.** Lead-adopted under the same standing instruction, not a separate answer.

- **After a conflict nobody may charge again,** not another staff member either. When two answers about a charge disagreed, one of them may be right that the customer paid, and no second person can rule that out in Fixora. How to record what happened is missing: G-COM-005-12.
- **After any other alert that a charge was in doubt,** for example an unclear answer, whoever closed it may not charge again; another staff member may, once the provider's own answer is a decline. The plain "declined" alert does not count.
- For refunds the rule is in the pull request for a declined refund (`RetryDeclinedRefund`).
- **2026-12-29, refunds that two people ended as never arrived:** the one who confirmed it does not ask for the money again; the one who asked the provider may (FIX-COM-005 plan, PP-8; test money only).

- **Question.** Stripe's answer to a refund contradicts a report about it, so a staff member checks and closes the item. May the same person then send the refund again?
- **Why.** If that person is wrong, the customer is refunded twice, or charged twice.
- **Options.** (A) The same person may do both. (B) Another staff member must send it again, as after a dispute.
- **Not covered.** A hold or a raised hold: the homeowner asks for it, not the staff member who closed the item.

### OD-COM-002-06 May one person both set up a company's account and release its payouts (owner; raised by the review of #885; beside OD-W6-08's second-person question). **To be answered before live keys.**

**For test money, 2026-12-29: option B, built** (FIX-COM-005 plan, last part, PP-1 to PP-7). Not an answer of the owner: the recommended option under the part-owner's standing instruction (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`). **The question stays open for real money.** The text below describes the state before.

- **Question.** Must the staff member who starts or recovers a company's account be another person than the one who releases that company's payouts?
- **Why.** Example: Sam is a platform administrator. Sam starts the setup of Ali's Plumbing and receives the setup address at Stripe. Whoever has that address enters the bank account. If Sam keeps it, enters another bank account and later releases the payouts, the money goes to the wrong place, and nobody else had to look.
- **Today.** The role `platform_admin` holds both permissions, `payee.onboard` and `payout.release`. Both actions need two factors, a recent sign-in and a reason, and are audited. Members of the company itself are refused for a payout and for recovering the account. Test money only, and the Stripe adapter still withholds the setup call.
- **Added 2026-12-25.** Making a new setup address (G-COM-002-11 a) gives one person more chances to receive an address.
- **Options.** (A) One person may do both (today). (B) A second person releases the payouts of a company whose account the first one set up. (C) Two roles, so that nobody holds both permissions.
- **Not covered elsewhere.** OD-COM-002-04 is about closing a conflict and then retrying; the owner decision of 2026-12-24 is about disputes and stuck payouts.

### OD-SVC-006-01 A version 2 of `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` carrying the approved price (raised by the FIX-SVC-006 plan; WITHDRAWN 2026-11-25)

**Withdrawn 2026-11-25: decided by correction W6-C4, which the founder approved in full in round 18** ("the amount carried on `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` (new event versions)"; `docs/01-business/founder-decisions/founder-round-18.md`). The first FIX-SVC-006 round registered it because the canonical catalog listed version 1 only and the FIX-SVC-004 amendment said no payload carries a price; the lead ruled in the FIX-SVC-006 review (M1) that those lower sources may not override the founder's approval (`CLAUDE.md` authority order). Built by FIX-SVC-006: both events at version 2 with `approved_total` (the ADR-0018 M-7 object, `null` for an unpriced version), version 1 still registered and no longer published, the catalog registry entries and the validator change, and a dated Service Execution amendment superseding the FIX-SVC-004 note for these two events only.

### OD-SVC-006-02 Must every confirmed scope carry a price (owner; raised by the FIX-SVC-006 plan, re-filed by its review; links OD-W6-03, OD-W6-04)

**Decided 2026-11-25 (owner, question round; `docs/01-business/founder-decisions/founder-round-21.md`): option B.** The price stays optional until the technician's price screen exists, and is required from then on through a new versioned operation with the old one retired in place. The requirement that builds the price screen (G-TECH-008-1, below) carries that change. Until then the placeholder below stands as built.

**Applied 2026-11-27 by FIX-TECH-021** (`docs/implementation/FIX-TECH-021-plan.md`, D-1 to D-4): every scope version must now carry a price (`PRICE_REQUIRED` otherwise, whatever the history); the priced operations are `confirmScopeV2` and `requestScopeChangeV2` (the price required by their contract); `confirmScope` and `requestScopeChange` are retired in place (deprecated, a body without a price refused); the scope read states `can_confirm_scope_with_price` and `can_request_scope_change_with_price`. Versions recorded before keep their recorded state; nothing is rewritten. The placeholder below no longer describes the server.

- **Question.** OD-W6-04 option A says the technician enters the price in the confirmed job scope. Must every confirmed scope and every scope change carry a price, or may a technician confirm one without (leaving nothing for the homeowner to pay)?
- **Facts (review m1).** The published `confirmScope` and `requestScopeChange` had no price, and making the field required is a breaking contract change (`OAS_BREAKING`) whose remedy is a new versioned operation with the old one retired in place. No client calls either operation yet, so requiring the price costs nothing today and more after the technician price screen (FIX-TECH-013) ships. Round 18 answers 3 (the card is held when the technician confirms the job on site) and 4 (the technician enters the price in the confirmed scope) sit badly with an optional price. The placeholder fails closed for the homeowner (nothing can be authorized or charged without a price) but work can proceed with no price and no hold.
- **Fact added 2026-11-25 by FIX-TECH-008 (engineering, no decision).** "No client calls either operation yet" no longer holds once FIX-TECH-008 merges: the Wave 5 scope screen calls `confirmScope` **without a price** (OD-W5-04: the Wave 5 screen shows and sends none), so an unpriced confirmation is now reachable from the technician app. Option A would make that screen's operation the retired one (the screen would move to the new versioned operation with whichever requirement builds price entry, G-TECH-008-1); option B is unaffected until the price screen exists. The screen never confirms an unpriced version after a priced one: the read offers no confirmation then and the command refuses it (`PRICE_REQUIRED`), which the screen reports as "cannot be confirmed from this screen" (`docs/implementation/FIX-TECH-008-plan.md`, D-10). Who builds the price screen is gap G-TECH-008-1.
- **Blocks.** Nothing in code; FIX-TECH-013 and the hold at confirmation (OD-W6-03) depend on the answer.
- **Options.** (A) Require the price now through a new versioned operation, the old one retired in place. (B) Keep it optional until the technician price screen (FIX-TECH-013) exists, then require it that way. (C) Leave it optional.
- **Recommendation.** B.
- **Placeholder until decided (fails closed).** As built by FIX-SVC-006: the price is optional; a scope confirmed without one has no price, so Commerce has nothing to authorize or capture; once a version is priced every later proposal must be priced (`SERVICE_PRECONDITION_NOT_MET`, `PRICE_REQUIRED`); `price: null` is refused.

### OD-SVC-006-03 May household members (not only owners) see the price (owner, privacy; raised by the FIX-SVC-006 review; links FIX-SVC-002 H-7, OD-W5-10)

**Decided 2026-11-25 (owner, question round; `docs/01-business/founder-decisions/founder-round-21.md`): option C, the request's creator only.** Household owners and members who did not create the request read the scope words (OD-HO-011-01) without the price. The server still serves the price to every holder of `work-order.read` (the placeholder below): the change that limits it to the creator is owed before any screen shows a price, and no screen shows one yet.

**Applied 2026-11-27 by FIX-TECH-021 (review MAJOR-1; `docs/implementation/FIX-TECH-021-plan.md`, section 9).** The household reads `GetCurrentScope`, `GetScopeHistory` and `GetCustomerApprovalStatus` serve the price (`price`, `base_price`, `proposed_price`, `price_change`) only to the request's creator; every other household reader (an owner or a member who did not create the request) reads the scope words with every price null, exactly as for a version without one. The creator is the fact the decision commands use (the Fulfillment port's request, after the read's transaction closed); when it cannot be read the scope reads withhold the price, never show it, and the approval status answers the retryable port error (one read of the creator serves its decision rights and its prices). The work order's technician (who enters the price) and Commerce's facade read are unchanged; no Service Execution staff route reads a scope or a price (staff read a payment's amount through Commerce's `getPaymentAsStaff`, which this rule does not govern). The placeholder below no longer describes the server.

**Hand-off (2026-11-27, FIX-TECH-021 review MINOR-1) to FIX-HO-013, FIX-COM-003 and FIX-COM-004.** A homeowner can approve a priced scope change today without seeing its price (the FIX-HO-012 screen shows none). No priced approval may count as the homeowner's consent to a charge until the price is shown to the request's creator at the decision (OD-W6-04 option A: the homeowner approves that exact price).

- **Question.** The homeowner reads of Service Execution are granted by `work-order.read`, which household owners and members hold, so members see the scope text (FIX-SVC-002 H-7, still to be confirmed with the owner; registered by FIX-HO-011 as OD-HO-011-01 in the Wave 5 register) and, since FIX-SVC-006, the price. May a member see the price of a job, or only the owners (or only the request's creator)?
- **Blocks.** Release of the price display (FIX-HO-011, FIX-HO-012, FIX-HO-013) to real households. Not the build.
- **Options.** (A) Members see what owners see (today's behaviour). (B) Only owners see the price; members see the scope without it. (C) Only the request's creator, who alone approves and pays (OD-W5-05, OD-W6-18), sees the price.
- **Recommendation.** None: a household privacy choice.
- **Placeholder until decided.** As built: members read the price as they read the scope text (A), in Development and Staging only; the client screens keep the price wording "not for release" (OD-W6-12) until the owner answers.

### G-TECH-008-1 No Wave 6 requirement builds the technician's price entry (lead item, sequence; raised by the FIX-TECH-008 review, m3)

**Assigned 2026-11-25 (owner, question round; `docs/01-business/founder-decisions/founder-round-21.md`): a new Wave 6 requirement**, not FIX-TECH-013 and not the card-hold requirement. The new row (catalog 241 to 242) and its place in the Wave 6 sequence are a governance change the owner approves in its own pull request; until that merges the items stay held here. **Drafted 2026-11-26 as FIX-TECH-021** (`docs/requirements/wave-6/FIX-TECH-021.md`, sequence 12 of 15): once that row is merged, the items below are its acceptance items and this gap is closed.

Not a founder decision; a gap for the lead or the owner to assign. OD-W6-04 option A has the technician enter the price in the confirmed job scope, and OD-W6-03 holds the card "when the technician confirms the job on site", so the hold depends on a technician screen that enters a price. FIX-SVC-006 built the server side and handed the client items to FIX-TECH-013, which is "Earnings/payout status" (it shows payouts and builds no scope or price entry); no other Wave 6 requirement row names a technician price screen. **Held here until assigned** (the requirement that takes it adopts them as acceptance items):

- From FIX-SVC-006 (its hand-off, written into `docs/requirements/wave-6/FIX-TECH-013.md`, which also needs this home): parse the typed amounts only with `@fixora/money` `parseDecimal` (ADR-0018 M-17) and show what was understood; send both the lines (`LABOR`, `MATERIALS`, at most one each) and the total the technician saw on `confirmScope` and `requestScopeChange`; always send a price, never `price: null` (OD-SVC-006-02).
- From FIX-TECH-008 (`docs/implementation/FIX-TECH-008-plan.md`, H-1): the Wave 5 scope screen (`/jobs/:id/scope`) sends `confirmScope` with no price and shows none (OD-W5-04); price entry either extends that screen or replaces its confirmation. The screen's `can_confirm_scope` is computed for a confirmation **without** a price, so it is false once any version is priced: a price screen needs its own server statement ("a confirmation with a price would be accepted now"), computed by `ConfirmScope`'s own steps as `scopeCommandOptions` does, never a client rule. Until then a priced work order shows its versions without any amount there, and a `PRICE_REQUIRED` refusal says only that the version cannot be confirmed from that screen.
- From FIX-TECH-009 (`docs/implementation/FIX-TECH-009-plan.md`, D-10 and H-1; 2026-11-25): the scope-change screen (`/jobs/:id/scope-change`) sends `requestScopeChange` with no price and shows none (OD-W5-04). Unlike a confirmation, this case is reachable today: once a scope is confirmed with a price (through the API) and work has started, `can_request_scope_change` (computed for a request **without** a price) is false, so no change can be requested from the app on that work order at all; the screen says only that the change cannot be requested from this screen and points to the company or Fixora, and a `PRICE_REQUIRED` refusal says the same with "Nothing was saved". Price entry must cover a change request too, with its own server statement computed by `RequestScopeChange`'s own steps (as `scopeChangeOptions` does).

**Now:** nothing enters a price from a client; a scope confirmed on the Wave 5 screen has no price, so Commerce has nothing to authorize (the OD-SVC-006-02 placeholder). **Remedy:** a requirement row for the technician's price entry (a catalog correction), owner: the lead with the owner.

**Built 2026-11-27 by FIX-TECH-021 on its branch** (`docs/implementation/FIX-TECH-021-plan.md`): the held items above are its acceptance items; the gap closes when that requirement is DONE.

### G-TECH-021-1 The currency of an entered price is the money table's only row (lead item, engineering; raised by the FIX-TECH-021 plan, D-5)

Not a founder decision. ADR-0018 M-2 holds one table of supported currencies with one row ("for the pilot that is always USD"), and no server read states the currency of a work order's price. **Now:** the technician screens take the table's one currency; if the table ever holds more or fewer than one row, the screens offer no price entry and say a price cannot be entered here (fail closed). **Remedy:** when a market adds a currency, the read that states the work order's market or currency, with the requirement that adds the row; owner: the lead.

### OD-RISK-008-01 May a complaint hold a staff description, and what account erasure does to it (founder with counsel; raised by the FIX-RISK-008 plan, D-1; links OD-W6-14, OD-W6-15)

- **Question.** `risk.complaints` holds references, a subject kind, the approved category code and the actors' internal ids, and no words about what happened. May staff write a description or notes on a complaint (free text about a homeowner, a technician or a contractor), who may read it, and what happens to it when that person erases their account?
- **Why.** Trust & Risk section 18 makes complaint content least-privilege and audited; FD-14 statement 2 keeps only what law or finance requires after erasure; no period or erasure rule exists for complaint text.
- **Blocks.** A description field on a complaint. Nothing else: the commands, steps and reads work without one.
- **Options.** (A) No free text; the Operations workbench (FIX-OPSW-009, Wave 8) keeps case notes under its own rules. (B) A RESTRICTED description on the complaint, never in a log, event, audit row or list read, removed or redacted on erasure. (C) Defer to Wave 8.
- **Recommendation (engineering, labelled).** A until counsel answers OD-W6-14 and OD-W6-15.
- **Placeholder until decided (fails closed).** No free text is accepted anywhere: the request body and every step refuse any field beyond the closed ones (`RISK_REQUEST_INVALID`).

### OD-RISK-008-02 What a triage, an investigation and a resolution record, and whether the complaint machine has other arrows (founder; raised by the FIX-RISK-008 plan, D-5 and D-6; links OD-W6-15, FD-09)

- **Question.** Section 5 draws `OPEN -> TRIAGED -> INVESTIGATING -> RESOLUTION_PENDING -> RESOLVED -> CLOSED`. Does a triage set a severity (from which list), does a resolution carry an outcome (from which list, and does any outcome reach a technician's or contractor's standing, which is FD-09), may a pending resolution go back to investigation, may a complaint be withdrawn or closed without a resolution, and does a different person have to resolve than the one who triaged?
- **Why.** No decision names any of these; a severity or outcome list would be a founder value, and a new arrow is a specification change.
- **Blocks.** Content on the steps and any arrow beyond section 5's chain. The chain itself is built.
- **Options.** (A) Keep the chain content-free until the Operations workbench (Wave 8) and FD-09 are decided; add lists then as policy versions, as the category list is. (B) Decide severities and outcomes now as governed lists. (C) Add a withdrawal arrow now.
- **Recommendation (engineering, labelled).** A.
- **Placeholder until decided (fails closed).** Each step records only who moved it and when; no severity, finding or outcome is taken; no other arrow exists (`COMPLAINT_TRANSITION_INVALID`); one permission (`risk.complaint.advance`, platform_admin) covers the five steps; nothing follows a resolution but `COMPLAINT_RESOLVED`, which nothing consumes.

### OD-RISK-008-03 How long complaint records and their step history are kept, and what account erasure does to them (founder with counsel; raised by the FIX-RISK-008 review, MINOR-1; links OD-W6-14, OD-RISK-008-01)

- **Question.** `risk.complaints` keeps references to a work order and its service request, the subject kind, the approved category code and its list version, the status and the opener's internal id; `risk.complaint_transitions` keeps each step with the acting person's internal id. How long are they kept, does a complaint extend the retention of the work order it names, and what does account erasure do to them?
- **Why.** Trust & Risk invariant 5 preserves risk evidence "according to retention/legal policy". OD-W6-14 and the counsel and CPA package of 2026-11-23 cover payment, tax, payout, dispute, reconciliation and claims records and never name complaints, so no question in flight answers this.
- **Blocks.** Nothing to build or run: complaints are refused until a category list is approved (OD-W6-15), and once one is, the placeholder keeps every row.
- **Options.** (A) Keep complaints as long as the work order they name (OD-W5-11 period, when set). (B) A founder and counsel-named period of their own. (C) The period OD-W6-14 sets for claims, if counsel extends it to complaints.
- **Recommendation.** None on the period.
- **Placeholder until decided (fails closed).** The retention classes `risk-complaint` and `risk-complaint-transition` are deferred: every row is kept, never purged, and the schema refuses DELETE. Account erasure removes nothing, because the rows hold no personal content beyond actors' internal user ids, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3).

### G-RISK-008-1 Complaints name the subject kind, not the technician or contractor id (lead item; raised by the FIX-RISK-008 plan, D-1)

Not a founder decision. The requirement says a complaint references "the work order, technician or contractor by id". Service Execution's public facade answers a work order's id and its service request, but not the technician or contractor on it, and no public read of Marketplace Supply or Fulfillment answers that for a work order; adding one changes another domain, which this lane does not do, and an id typed by staff could not be verified. **Now:** a complaint is always held against a work order and says whether it is about the job, the technician on it or the contractor on it (`subject_kind`); a complaint about a technician or contractor with no job is not possible, which OD-W6-15 ("against what") may confirm or change. Two consequences (review NOTE-1): `subject_kind` fixes all three options of the open OD-W6-15 question ("against what") in a CHECK of `risk.complaints`, so a narrower answer needs a migration as well as a code change; and `CONTRACTOR` is accepted for any work order without verifying that the work order has a contractor (or a technician), because nothing this domain may read says so. **Remedy:** when a requirement needs the party id (the Operations workbench, or a standing rule under FD-09), add a public read of the work order's technician and organization to the owning domain's facade and store the id as command input; a lead item to assign.

### G-SVC-003-02-1 A cancelled work order's approved price still reaches Commerce (lead item, hand-off to FIX-COM-004 and OD-SVC-004-01; raised by the OD-SVC-003-02 review, NOTE-3)

Not a founder decision; a note for the owners of FIX-COM-004 and OD-SVC-004-01. Commerce reads the authorised price through Service Execution's `getApprovedScopeVersion` (`apps/api/src/composition/commerce.ts`, `createApprovedScopeAdapter`), and that view carries no work-order state. So a work order that is `CANCELLED` (by `ConfirmRejectionPath` with `CANCEL`, by supersession, or by the OD-SVC-003-02 staff close) and that holds a priced approved scope can still have a payment created or authorized, and an existing authorization hold is not released by the cancellation. **Now:** no price is entered from a client and every staff close is refused until the reasons exist (OD-SVC-003-03), so the path is not reachable today. **Remedy (before invited users):** the view states the work order's state (or refuses a terminal one) and Commerce refuses to create or authorize against it; the hold's release on cancellation is FIX-COM-004's with OD-SVC-004-01 (a cancellation fact). Owner: the lead.

### OD-RISK-009-01 The arrows the claim machine lacks (lead, with the founder for the rule; specification amendment; raised by the FIX-RISK-009 plan; links OD-W6-16)

- **Question.** Section 5 draws one chain, `OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED`. May a claim decided with nothing to remedy close from `DECISION` (`DECISION -> CLOSED`), and may a claim in `REVIEW` go back for more evidence (`REVIEW -> EVIDENCE_GATHERING`)?
- **Why.** FIX-RISK-009 builds the chain as drawn and adds no arrow. Every claim therefore passes `REMEDIATION` (a person starts and closes it, with no content), and no evidence can be added once review starts.
- **Blocks.** Nothing in Wave 6 (no claim is decided until OD-W6-16's outcome list exists). The claim workbench (FIX-OPSW-009) would want both.
- **Options.** (A) Add both arrows by dated amendment, each with its own command; which outcomes may skip remediation is OD-W6-16's. (B) Add `DECISION -> CLOSED` only. (C) Keep the chain as drawn.
- **Recommendation (engineering, labelled).** Decide together with OD-W6-16's outcome list: whether an outcome needs remediation is a property of the outcome, so the arrow follows from the list.
- **Placeholder until decided (fails closed).** The chain as drawn: every claim passes `REMEDIATION`; evidence only in `OPEN` and `EVIDENCE_GATHERING` (`CLAIM_TRANSITION_INVALID` otherwise).

### OD-RISK-009-02 Does an open claim have any consequence for the technician or contractor (founder; raised by the FIX-RISK-009 plan; links FD-09, OD-W6-16, W6-C6)

- **Question.** Correction W6-C6 had Supply consume `CLAIM_OPENED`. Should an open (or a decided) claim affect a technician's or contractor's standing, eligibility, matching or suspension, and if so, which outcome, after which decision, and who lifts it?
- **Why.** Supply's specification lists the consumed event but names no consequence; Trust & Risk's business rule says no suspension or eligibility block follows automatically. The consumer is built and does nothing (FIX-RISK-009 D-13).
- **Blocks.** Any Supply or Trust & Risk effect of a claim on a person. Not the payout hold (Commerce, FIX-COM-004, OD-W6-16).
- **Options.** (A) No consequence; claims inform people only (the workbench). (B) A person may place an eligibility block by hand when a claim is decided against the technician (the existing `CreateEligibilityBlock` with a new closed reason, founder-named). (C) A governed automatic consequence under FD-09 thresholds.
- **Recommendation.** None on the rule: it is the founder's (FD-09). Engineering notes that (B) needs no new mechanism beyond a reason code.
- **Placeholder until decided (fails closed).** Supply's `supply.claim-opened` reads nothing and writes nothing; no block, suspension or matching effect follows a claim.

### OD-RISK-009-03 Who may decide and close a claim: a second person, and whether it is a money action (owner, with the founder for OD-W6-16; raised by the FIX-RISK-009 review, MAJOR-1 and MINOR-6; links OD-W6-08, OD-W6-16) DECIDED 2026-11-28

**Decided 2026-11-28 (owner, question round; `docs/01-business/founder-decisions/founder-round-25.md`): in Production the person who decides a claim must differ from the person who opened it; in Development and Staging one person may do both; a recent sign-in stays required to decide or close a claim in every environment.** Not chosen: a second person everywhere; one person may do both everywhere.

- **Question.** (1) Must the person who decides a claim differ from the person who opened it? (2) If so, may one person do both in Development, where one engineer may be the only staff member (the ADR-0010 PE-19 shape)? (3) Is deciding a claim, or closing one (which releases its payout hold, FIX-COM-004), a money action under OD-W6-08 option A, with its two factors and sign-in within 15 minutes?
- **Why.** OD-W6-16 asks "who decides" and is open; OD-W6-08 decided the staff script for money actions but did not decide that a second person is needed for one. FIX-RISK-009 had to apply something, and applied the stricter answer to each.
- **Consequence of the placeholder.** With one named engineer as the only staff member, every claim stops at REVIEW: that person opened it and cannot decide it. A second staff member is needed to test the decision in any environment.
- **Blocks.** Nothing in Wave 6 beyond that (no claim is decided until OD-W6-16's outcome list exists).
- **Options.** (1) A: a second person always (as built). B: a second person, except in Development when the decider is the sole holder of `risk.claim.decide` (PE-19 shape). C: no separation. (3) A: both are money actions (as built). B: only closing. C: neither (staff rules only).
- **Recommendation (engineering, labelled).** (1) B for Development convenience, A elsewhere; (3) A until the founder says otherwise, since closing releases money.
- **Placeholder until decided (fails closed).** The opener cannot decide (`CLAIM_DECISION_SEPARATION_REQUIRED`) in every environment; `decideClaim` and `closeClaim` need a sign-in within 15 minutes (`AUTH_RECENT_SIGN_IN_REQUIRED`), as the Commerce capture and refund routes do.
- **Built 2026-11-28 (FIX-RISK-009 plan section 12, R25-1 to R25-3, on branch `feat/claim-withdrawal-and-decider-rule`).** Founder round 25: in Production the opener may not decide (`CLAIM_DECISION_SEPARATION_REQUIRED`); in Development and Staging one person may do both. The route passes the configured `APP_ENV`; any value other than exactly `development` or `staging` is Production. The sign-in within 15 minutes for `decideClaim` and `closeClaim` stays in every environment, now as decided.

### OD-RISK-009-04 Withdrawing a claim opened by mistake (founder for the rule; lead for the arrow; raised by the FIX-RISK-009 review, MAJOR-2; links OD-W6-16, OD-RISK-009-01, FIX-COM-004) DECIDED 2026-11-28

**Decided 2026-11-28 (owner, question round; `docs/01-business/founder-decisions/founder-round-25.md`): option A, an "opened in error" withdrawal.** A staff action withdraws a claim that is still OPEN or EVIDENCE_GATHERING, audited with who did it, by a different person from the opener in Production; it releases the payout hold. It needs one new step in the claim machine (a specification amendment by the lead). Not chosen: an outcome usable at any stage; nothing until outcomes are decided.

- **Question.** How does a claim opened in error (a mis-keyed work order, a duplicate) leave the machine?
- **Why.** Section 5 has no withdrawal arrow. A claim cannot reach REVIEW without evidence, and with no outcome list nothing passes REVIEW, so a mistaken claim stays open for good. Once FIX-COM-004 holds the payout on `CLAIM_OPENED`, a mis-keyed work order blocks a payee's payout, and the only way out would be a table edit, which the Constitution forbids (section 15 rule 7).
- **Blocks.** Releasing a payout held by a mistaken claim (FIX-COM-004 and later); nothing before FIX-COM-004.
- **Options.**
  - (A) An "opened in error" withdrawal: a new arrow from OPEN or EVIDENCE_GATHERING to CLOSED (or a WITHDRAWN state), recorded by a second person, with a fixed reason and `CLAIM_CLOSED` published so the hold is released. Narrow, audited, mechanical; needs a specification amendment, an event decision (reuse `CLAIM_CLOSED` or a new catalogued event) and a migration.
  - (B) One outcome code of the approved list usable from any state ("withdrawn"). No new arrow for the outcome, but it depends on OD-W6-16's list and still skips states the machine draws, so it needs the arrows anyway.
  - (C) Nothing until OD-W6-16 is decided. Simplest; until then a mistaken claim keeps any hold FIX-COM-004 places.
- **Recommendation (engineering, labelled).** A, before FIX-COM-004 places real holds: it does not depend on the outcome list and keeps the two-person check. The founder decides whether withdrawal needs a second person and whether it publishes `CLAIM_CLOSED`.
- **Placeholder until decided (fails closed).** None built: a claim opened by mistake stays open. FIX-COM-004 must know this (hand-off H-2 of FIX-RISK-009).
- **Not built 2026-11-28 (FIX-RISK-009 plan section 12, R25-4).** Founder round 25 decided the withdrawal; building it stopped at the event: `CLAIM_CLOSED` version 1 requires `outcome_code` and `policy_version_id`, which a claim withdrawn from OPEN or EVIDENCE_GATHERING cannot have, and Commerce's consumer (pull request #479) accepts version 1 only. See OD-RISK-009-05. Migration `0084` stays reserved and unused.

### OD-RISK-009-05 Which event releases the payout hold of a withdrawn claim (owner; raised by FIX-RISK-009 plan section 12, R25-4; links OD-RISK-009-04, FIX-COM-004)

**2026-11-29 (founder, round 31): decided, option A** (`docs/01-business/founder-decisions/founder-round-31.md`).

- **Question.** The withdrawal decided under OD-RISK-009-04 must release the payout hold. Commerce releases a hold on `CLAIM_CLOSED`, whose version 1 schema requires an outcome code (from the approved list) and that list's version id. A withdrawn claim has neither, and no outcome code may be invented. Which event does the withdrawal publish?
- **Why.** A withdrawal with no event would close the claim and leave its hold in place; publishing `CLAIM_CLOSED` version 1 needs a code that does not exist.
- **Blocks.** Building the withdrawal (command, staff route, migration `0084`, the arrows OPEN -> CLOSED and EVIDENCE_GATHERING -> CLOSED).
- **Options.**
  - (A) `CLAIM_CLOSED` version 2: the version 1 payload with `outcome_code` and `policy_version_id` nullable and a required `closed_reason` (`DECIDED` or `WITHDRAWN_IN_ERROR`); a decided close carries both, a withdrawal neither. Catalog and registry entries for version 2 (catalog section 26; precedent W6-C4, FIX-SVC-006); version 1 retired at once since only Commerce consumes it; Commerce's `commerce.claim-closed` moves to version 2 (in pull request #479 or a follow-up). One release path for Commerce.
  - (B) A new catalogued event `CLAIM_WITHDRAWN` version 1 (`claim_id`, `work_order_id`, `service_request_id`, `status`), which only the owner can add to the catalog; Commerce adds a consumer that releases the hold. `CLAIM_CLOSED` keeps meaning "decided and closed".
- **Recommendation (engineering, labelled).** None chosen here (the lead's instruction). Engineering notes that (A) keeps one release path in Commerce and (B) keeps `CLAIM_CLOSED`'s meaning; both need a Commerce change.
- **Placeholder until decided (fails closed).** None built: a claim opened by mistake stays open and keeps any hold FIX-COM-004 places.
- **Lead rulings 2026-11-29 (the owner may reopen; `docs/implementation/FIX-RISK-009-withdrawal-plan.md` section 10).** The withdrawal reuses `risk.claim.progress`; a recent sign-in is required in every environment; no free text, the fixed code `WITHDRAWN_IN_ERROR` only; Commerce keeps versions 1 and 2; the build ships in two merges (Part A, the consumer; Part B, the producer), Part B deployed only after Part A's worker is live.
- **Built 2026-11-29, Part A (branch `req/FIX-RISK-009-claim-withdrawal`).** `CLAIM_CLOSED` version 2 registered (`claim_closed.v2.schema.json`, registry, canonical YAML, catalog amendment); Commerce's `commerce.claim-closed` reads versions 1 and 2 through one handler. The producer still publishes version 1, and no claim can be withdrawn yet: until Part B a claim opened by mistake stays open and keeps its hold.
- **Built 2026-11-29, Part B (branch `req/FIX-RISK-009-claim-withdrawal-b`, stacked on Part A; to be deployed only after Part A's worker is live, `docs/runbooks/claim-withdrawal.md`).** `WithdrawClaim` (OPEN or EVIDENCE_GATHERING -> CLOSED, no outcome; `risk.claim.progress`; recent sign-in; `CLAIM_WITHDRAWAL_SEPARATION_REQUIRED` for the opener in Production), the staff route `POST /api/v1/manage/claims/{claimId}/withdrawal`, migration `0099_risk-claim-withdrawal.sql` (provisional number), audit `risk.claim.withdraw`, and `CLAIM_CLOSED` version 2 for every close (version 1 retired).

### G-RISK-009-3 A settled event is never redelivered (pointer; raised by the FIX-RISK-009 withdrawal plan, section 11)

Restated 2026-11-29 (withdrawal review A-M1) as the platform gap **G-PLAT-EVT-REDELIVER-1** in `docs/execution/wave-8/founder-decisions-needed.md` (owner: platform (outbox/worker); blocks live payouts). The first statement here was too narrow: not only a version a worker refuses, but any published event whose consumer has an open failure record (a refused version or exhausted retries), or that passed the sweep's cutoff, is never redelivered, and clearing `redispatch_settled_at` alone would not help. For the withdrawal: a `CLAIM_CLOSED` that `commerce.claim-closed` fails leaves that claim's payout hold in place with no supported replay; no payout reads a hold yet. Owner of the pointer: the lead.

### G-RISK-009-2 Service Execution's `CLAIM_OPENED` consumer has no builder (engineering gap; raised by the FIX-RISK-009 plan, review NOTE-4)

Service Execution specification section 10 lists `CLAIM_OPENED` as consumed, and `domains/service-execution/src/contracts/events.ts` says it has no producer yet. Correction W6-C6 names a builder for Supply's consumer only; FIX-RISK-009 does not build Service Execution's, and its consumers test pins that nothing there consumes it. **Remedy:** the lead assigns a requirement (or records it as not consumed by amendment), with what it does set by Service Execution's own rules and no invented consequence. Owner: the lead.

### G-RISK-009-1 Media evidence on a claim cannot be referenced yet (engineering gap; raised by the FIX-RISK-009 plan)

The requirement names media ids as claim evidence. Work media live in `service.completion_evidence` (Service Execution) and `diagnosis.media_assets` (Diagnosis); neither public facade answers whether a media id exists, so a reference could not be checked. FIX-RISK-009 records work order and incident references only (`risk.claim_evidence.kind` CHECK: `WORK_ORDER`, `INCIDENT`). **Remedy:** a later requirement adds a facade read on the media owner (whether an id exists and belongs to the claim's work order) and a `MEDIA` kind with its own migration. Owner: the lead.

### OD-RISK-011-01 Signals that need a number: repeated authorization failures and the like (founder; raised by the FIX-RISK-011 plan, D-2; links OD-W6-22)

**Decided 2026-12-01 (founder, round 34): option C** (`docs/01-business/founder-decisions/founder-round-34.md`). Decided with OD-W6-22 option B; the placeholder stands until a signal has a consequence.

- **Question.** OD-W6-22's question names "repeated authorization failures" as an example signal. Should a signal be recorded when a work order (or a payer, or a payment method) has had more than N authorization failures, or N declined captures, within a window, and what are N and the window?
- **Why.** Any such signal is a threshold, which Trust & Risk section 14 says must be a governed policy value, never a constant, and which no decision names. FIX-RISK-011 records one signal per failure fact and one derived signal per capture after a failure; a person reading the signals of a work order sees the count, but no signal says "repeated".
- **Blocks.** A threshold signal kind only. Nothing else: the three closed kinds, the consumers and the staff read work without it.
- **Options.** (A) A declared policy `trust-risk.fraud-signal-thresholds` (a count and a window per kind), founder-approved and activated like the other lists, with a new signal kind and its migration. (B) Leave counting to the person reading the signals (Operations workbench, Wave 8). (C) Decide with OD-W6-22 option B, since a threshold matters only when a consequence follows.
- **Recommendation (engineering, labelled).** C: without a consequence the count is already visible in the read.
- **Placeholder until decided (fails closed).** No threshold signal kind exists (the `fraud_signals_kind_check` CHECK and the code's closed list refuse one); no number is in code or in a policy; nothing follows any signal.

### G-COM-004-1 A cancelled work order's payment and hold, handed on from G-SVC-003-02-1 (lead item; raised by the FIX-COM-004 plan, D-12)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Free cancellation comes with release of the hold; once work has started, payment for it is protected. How the two fit was open (C-1, C-8) and is **decided 2026-12-28, for test money only (recommended option, confirmed by the part-owner on 2026-12-28; `docs/01-business/founder-decisions/owner-decision-2026-12-28-card-hold-only-before-work.md`):** a hold is released by itself only when work never started, also when the technician was already on the way. In every other case a person decides. Real money stays a separate decision.

Not a founder decision. G-SVC-003-02-1 asked FIX-COM-004 to stop Commerce creating or authorizing a payment, or keeping a hold, for a cancelled work order. A work order reaches `CANCELLED` today (supersession on reassignment after a staff takeover; `ConfirmRejectionPath` with `CANCEL`).

- **(a) Built 2026-11-27 by FIX-COM-004 Part 1, review fix round (MAJOR-1).** Service Execution's facade already answers the work-order state (`workOrderState`); the Commerce adapter now carries it through the `ApprovedScope` port, and `approvedPriceFrom` (read by `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization` and `CapturePayment`) refuses a `CANCELLED` work order with `COMMERCE_APPROVED_PRICE_UNAVAILABLE` (`details.reason` `WORK_ORDER_CANCELLED`) and a state Commerce does not know with `WORK_ORDER_STATE_UNKNOWN` (fail closed), before any write or provider call. Since the re-review (N-1) no call is **sent** for such a work order either: immediately before a send (a call with no record yet, or a re-send of one the provider did not take, by a staff `READ` or a replayed key), the advance reads the state through the same port; on `CANCELLED` it sends nothing and closes the intent with a `WORK_ORDER_NOT_CHARGEABLE` item, and on an unknown or unreadable state (or no port) it sends nothing and leaves that item open for a person. **Not refused:** the answer to a call already sent before the cancellation is still applied (a hold or a capture can land after the cancel), `RefundPayment` reads no approved price and is unaffected, and the worker's sweep sends nothing at all. `CLOSED` refuses the same way since OD-COM-004-01 was decided (2026-11-28; reason `WORK_ORDER_CLOSED`).
- **(b) Open:** a cancellation fact Commerce consumes (OD-SVC-004-01; no cancellation event is catalogued and `WORK_ORDER_CLOSED` announces `CLOSED` only).
- **(c) Open:** a void or release operation on the `PaymentGateway` port and the arrow specification section 5 lacks (OD-COM-003-03), with the chosen provider (OD-W6-17).
- **Residual risk:** a hold already placed on a work order that is cancelled later is not released: it stays `AUTHORIZED` until a person acts, and from then on only new asks and sends are refused (create, authorize, raise, capture, and any send or re-send of their calls); a call already sent when the work order was cancelled is still applied when its answer arrives, so such a hold or capture can be recorded after the cancellation and reaches a person only through the payment's own state. **Deadline:** (b) and (c) before any deployable composes a payment provider. Owner: the lead.

**Drafted 2026-12-24, not built:** `docs/implementation/G-COM-004-1-plan.md` and the proposed ADR-0023. Proposal: when a job is cancelled before the card is charged, the whole hold is released and nothing is charged (test money). **Decided 2026-12-24 (owner; `docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`):** the whole hold is released with nothing charged, Fixora does it by itself, and the cancellation may be announced to Commerce. ADR-0023 is accepted for test money. A cancellation fee stays open under OD-W6-06, and no amount is proposed.

**Step 1 merged (2026-12-24, pull request #753):** Service Execution publishes `WORK_ORDER_CANCELLED` version 1 (`docs/implementation/G-COM-004-1-step-1-plan.md`). (b) stays open until Commerce consumes it (step 3), and (c) until step 2. The residual risk above is unchanged: a hold already placed is still not released.

**Step 2 merged (2026-12-25, pull request #896):** the provider call that ends a hold. Nothing calls it.

**Step 3, first part, built 2026-12-25 (on its branch; `docs/implementation/G-COM-004-1-step-3-plan.md`):** the states `VOID_PENDING` and `VOIDED`, the database rules, the whole release and what the screens show. Nothing starts a release yet.

**Step 3, second part, built 2026-12-25 (on its branch):** the news of a cancelled work order asks for the release, and a regular check sends it and finds every other ended job. The residual risk above ends in an environment when `docs/runbooks/card-hold-release.md` was followed there.

**Changed 2026-12-28 (founder direction 3; C-8):** a hold is freed by itself only when no work was started. Otherwise a person gets the case. Recommended option, confirmed by the part-owner on 2026-12-28 (F-2; `docs/01-business/founder-decisions/owner-decision-2026-12-28-card-hold-only-before-work.md`). Real money stays a separate decision.

**Left open by step 3:**

- **A job that ended after work was started. Decided 2026-12-28 for test money (recommended option taken under the part-owner's standing instruction; founder directions 3 and 5).** Staff will end such a case by one decision for each payment: free the whole hold, or charge once no more than the hold and the price the homeowner approved. A charge needs a reason, existing evidence of the work and a second person, and the homeowner and the company are told. **Built 2026-12-28 (FIX-COM-005 box 4; `docs/04-domains/07-commerce.md`, amendment of that day).** The alert cannot be closed before the decision (`REQUEST_STUCK`), also after the hold ran out.
- **Blocks live keys (owner, with counsel): the charge for unfinished work.** Four things are open. (1) The words the homeowner reads, and the legal side of such a charge. (2) A message: the homeowner is told on the payment page only, because Fixora sends no message about payments yet. (3) How the company is paid for it: the payout stays refused, because the work was not completed. Since 2026-12-30 one item tells staff so and stays (`PAY_WAITS_UNFINISHED_JOB`). (4) An objection goes through Fixora support, and the support line is not open yet. **Safe side meanwhile:** no payment provider is composed anywhere, so no such charge can be made.
- **For the owner, with OD-W6-12: the homeowner's sentences.** None is approved for "your card hold is being freed" and "your card hold was freed, nothing was charged". Until then the page shows what it shows for a held card, also while a refused release waits, and afterwards no hold at all, under its approved title "Not authorized yet".
- **Blocks live keys (engineering): a release that was sent and did not free the hold.** The provider refused it, or says that the hold was charged, or could not be reached and the work was completed meanwhile. The payment stays `VOID_PENDING` with an open item that cannot be closed, and it cannot be charged. After a refusal it ends by a later report that the hold is gone or, since 2026-12-28, by a person: staff ask the provider about the hold, and confirm the answer that shows it gone. **Built 2026-12-28 (FIX-COM-005 box 4), proven on the scripted provider:** when the provider says that the hold was charged, a person confirms a read that shows that charge, and it can be refunded; when the release certainly did nothing and the work was completed meanwhile, the release is taken back and the work is charged as usual. **Still needed before live keys:** the sandbox run of both, also of a refund of a charge that carried no Fixora fee (ADR-0023 RH-10).
- **Blocks live keys (engineering): the failures of the regular check are counted in the memory of one worker.** Frequent restarts, or several workers in turn, can delay or prevent the item that tells a person about a job that cannot be read. The check itself keeps trying. A shared count needs a table; `EvaluatePayouts` has the same limit.
- **Sandbox check:** whether Stripe sends `refund.*` events with the release's key.

### OD-COM-004-01 In which work order states payment steps are allowed (owner; raised by the FIX-COM-004 review fix round, MAJOR-1; DECIDED 2026-11-28)

**Decided 2026-11-28 (owner, question round; founder round 25, `docs/01-business/founder-decisions/founder-round-25.md`, item 7): creating a payment, holding or raising a hold, and capturing are allowed through completion and customer review, and refused once the work order is closed.** Options offered, in the round's words: through completion and customer review, refused once closed; allow in every state but cancelled; capture only after completion. Not chosen: allow in every state but cancelled; capture only after completion. The options were offered in those words and correspond to none of this entry's original lettered options A, B and C, which stay below as the record. **Built 2026-11-28 by FIX-COM-004 Part 1 (on its branch):** `CLOSED` refuses `CreatePayment`, `AuthorizePayment`, `AdjustAuthorization` and `CapturePayment` (`COMMERCE_APPROVED_PRICE_UNAVAILABLE`, `details.reason` `WORK_ORDER_CLOSED`) and withholds any call not yet sent (`WORK_ORDER_NOT_CHARGEABLE`); `COMPLETED` and `CUSTOMER_REVIEW` pass; an answer to a call sent before the close is still applied.

- **Question.** OD-W6-03 holds the card at on-site scope confirmation and has a named staff member press charge after the work; the capture after completion is the decided path. Must `CreatePayment`, `AuthorizePayment` and `AdjustAuthorization` be refused once the work order is `COMPLETED`, `CUSTOMER_REVIEW` or `CLOSED` (no hold first taken after the work), and may a capture still be pressed on a `CLOSED` work order?
- **Why.** Neither the Commerce nor the Service Execution specification nor any decision names a terminal state other than `CANCELLED` in which nothing may be charged; refusing one would invent a rule.
- **Options.** (A) Only `CANCELLED` refuses (as built). (B) Create, authorize and raise are also refused from `COMPLETED` on; capture stays allowed. (C) As B, and capture is also refused on `CLOSED`.
- **Recommendation (engineering, labelled).** B: a hold first asked after the work is done no longer protects anyone; capture after completion and close is OD-W6-03's path.
- **Placeholder until decided (superseded by the decision above).** A: only `CANCELLED` (and an unknown state) refuses; every other state passes to the price rules. **Deliberately not fail-closed** (re-review): refusing from `COMPLETED` or `CLOSED` by default would block the capture after completion that OD-W6-03 decided (a named staff member presses charge after the work), so the only decided path to the money would be shut by an undecided question; no real money moves in Wave 6 (OD-W6-09) and no provider is composed in any deployable (OD-W6-17), so the open window costs nothing until the owner answers.

### G-COM-004-2 Whether an eligibility block is a payout risk hold (lead item, with OD-W6-07; raised by the FIX-COM-004 plan, D-8)

Not a founder decision by itself; the rule is OD-W6-07's. Commerce section 10 consumes `ELIGIBILITY_BLOCK_CREATED`, a Trust & Risk block on a technician or contractor (credential or insurance expiry, a staff block) that governs matching. Recording it as a payout hold would invent a consequence, and a recorded block could never be lifted because `ELIGIBILITY_BLOCK_CLEARED` is not consumed. **Now:** the consumer `commerce.eligibility-block-created` reads and writes nothing, but the runner already stores its processed markers under that final name (review MINOR-3), so giving it an effect later needs a new consumer name (or a backfill of the events it skipped); payout eligibility (Part 2) has no source for `riskHold` and reads it as unknown (never eligible). **Remedy:** with OD-W6-07, either a section 10 amendment that also consumes `ELIGIBILITY_BLOCK_CLEARED`, or a synchronous Trust & Risk read of the payee's blocks at evaluation. Owner: the lead.

**Built 2026-12-01 by FIX-COM-002 Part 3 (on its branch, P3-D3): the synchronous read.** Each evaluation and each release asks Trust & Risk's `GetEligibilityBlockState` about the payee contractor company, on the decision pool: `BLOCKED` is a risk hold, `CLEAR` none, and `UNKNOWN`, a failure or no port is unknown (never eligible). The consumer still records nothing. Closed when that branch merges.

### G-COM-004-3 Facts published before the Commerce consumers were deployed never reach them (lead item; raised by the FIX-COM-004 plan; FIX-RISK-009 hand-off H-2 b)

Not a founder decision. The dispatcher completes an event with no consumer, so a `CLAIM_OPENED`, `WORK_COMPLETED` or `CUSTOMER_SIGNED_OFF` published before `fixora-worker` runs the Commerce consumers is never recorded in `commerce.payout_claim_holds` or `commerce.work_order_service_facts`. **Now:** no payout exists and no Staging claim is known; a claim closed later writes a released row, so nothing is held wrongly. The same holds for the three consumers that apply nothing by decision (`commerce.scope-confirmed`, `commerce.scope-change-approved`, `commerce.eligibility-block-created`): their processed markers are stored under their final names from the first delivery (review MINOR-3), so an effect added later needs a new consumer name or a backfill of what they skipped. **Remedy (Part 2):** `EvaluatePayoutEligibility` takes `claimOpen` true when Commerce's record or Trust & Risk's own read (a facade read of a work order's non-closed claims, the sync dependency "Trust & Risk for holds/claims") says so, and treats a missing completion or sign-off fact as unknown. Owner: the lead. **2026-11-28 (FIX-COM-004 Part 2):** not built there; its remedy lives in payout evaluation (`EvaluatePayoutEligibility`), which does not exist until FIX-COM-002 Part 2 creates payouts and OD-W6-07 is answered, so it moves to the payout part of FIX-COM-004.

**Half built 2026-12-01 by FIX-COM-002 Part 3 (on its branch, P3-D3):** a missing completion or sign-off fact is unknown, never "not completed", so such a payout is never eligible. **Still open:** Trust & Risk's own read of a work order's non-closed claims, for a claim opened before the consumer was deployed; not reachable while no payout exists (G-COM-002-6).

**Built 2026-12-24 (on its branch):** payout eligibility also asks Trust & Risk whether the work order has a claim that is not closed (`GetOpenClaimState`). Yes blocks the payout; no answer is unknown and blocks it too. **Still open, before real money:** a time limit for this read and for the risk-hold read beside it. Only the wait for a database connection is limited, so a query that hangs holds the payout command until the request or the job gives up; it can never release a payout. Owner: the lead.

### G-COM-004-5 A reconciliation item keeps the kind it was opened with (lead item; raised by the FIX-COM-004 review fix round, MAJOR-3)

Not a founder decision. When a capture decline is established on an intent that already holds an item (an unknown outcome, a confirmation, a sweep item), `PAYMENT_CAPTURE_FAILED` is now published once against that item, but the item keeps its first kind: the FIX-COM-001 schema fixes `kind` (`reconciliation_items_guard`) and the specification names no change of kind. **Now:** a person reads the outcome from the event and the call record, not from the kind. **Remedy:** if the workbench needs the current cause, a resolution code or a second item linked to the first (a schema change), decided with FIX-OPSW-008. A declined refund publishes no failure event: the catalog has none (`REFUND_REQUESTED` and `REFUND_COMPLETED` only), so its item and `RECONCILIATION_EXCEPTION_CREATED` are the record. Owner: the lead. **2026-12-01 (FIX-COM-004 Part 3 re-review MINOR-2):** a webhook fact that contradicts the call's own answer on an intent already holding an item does not reuse that item: it opens a `PROVIDER_ANSWER_CONFLICT` item of its own naming the event, so the conflict's kind is visible.

### G-COM-004-4 The sweep reads an in-flight call within its lease as unknown (lead item; raised by the FIX-COM-004 plan, D-7)

Not a founder decision. `readPaymentCall` answers an `IN_FLIGHT` call as `UNKNOWN` whether or not its lease lapsed, so a call claimed late (a replayed key, a person's re-send) and still in flight when the sweep runs gets a `PROVIDER_OUTCOME_UNKNOWN` item; its answer, applied afterwards, leaves that item open for a person to close. **Now:** expected noise only; the ten-minute margin makes it rare. **Remedy:** a lease-aware read in `@fixora/platform-payments` with FIX-COM-004 Part 2. Owner: the lead. **2026-11-28:** not built by FIX-COM-004 Part 2 (the webhook recorder); it moves to Part 3 (the provider-calling sweep). **2026-12-01: built by FIX-COM-004 Part 3** (plan P3-D7): `isPaymentCallInLease` in `@fixora/platform-payments`; an advance (and so the record-only sweep) reads a call still in flight within its lease as in progress and waits, with no item.

### G-COM-004-6 Held and kept webhook facts reach no person before the Part 3 sweep (lead item; raised by the FIX-COM-004 Part 2 plan, P2-D4)

Not a founder decision. Commerce's webhook recorder (FIX-COM-004 Part 2) keeps a fact that joins no call yet as `HELD` (a webhook ahead of its call's completion, a refund made on the provider's dashboard, a capture or raise whose webhook did not echo Fixora's operation id) and records as `KEPT` a dispute, a fact joined to a call Commerce never asked for (a payout's) and a fact about an intent already with a person, each with no new reconciliation item (ADR-0019 PC-7: a held fact is re-joined first, not handed over at once). **Now:** not reachable: no deployable composes the recorder and the webhook address stays off until FIX-COM-004's sweep is DONE (final check m5). **Remedy:** FIX-COM-004 Part 3, on the `payments` queue: re-join held facts oldest `occurred_at` first with `rejoinPaymentFact`, re-settle recorded facts with `settleFromRecordedEvent`, and hand every fact still held past a margin, and every kept fact, to a person. It needs a fact rebuilt from Commerce's kept record by the payments package (question P2-Q1 of the plan). Owner: the lead. **2026-11-28 (re-review):** surfacing should group the items and facts of one provider-call operation together (`reconciliation_item_operations`, `provider_event_facts.ask_operation_id`), so a person works one call at a time. A webhook amount of zero or below is kept nowhere: a confirmation becomes an `UNKNOWN` fact with no amount and a decline keeps its outcome with the amount dropped, so the person reads the raw value on the provider's side. **2026-12-01: built by FIX-COM-004 Part 3** (plan P3-D1 to P3-D12): `ReconcileProviderFacts` on the `payments` queue of `fixora-worker` restores each kept fact through `restoreRecordedWebhookFact` (the PC-7 amendment of 2026-12-01), settles a lost answer again, re-joins a held fact oldest `occurred_at` first and applies or reconciles it as the recorder would, joins a fact about an intent with a person to that person's item, and records every fact it concludes once (`commerce.provider_event_fact_sweeps`). A fact that has no payment reaches a person only as a recorded `AWAITING_PERSON` row: G-COM-004-9.

### G-COM-004-7 A dispute webhook cannot tell an opening from a resolution (lead item, with OD-W6-13 and OD-W6-17; raised by the FIX-COM-004 Part 2 plan)

**Closed 2026-12-02 (FIX-COM-002 Part 12).** The fact carries the stage and the disputed charge (FIX-COM-006 P2-D3); the recorder finds the payment by its capture and runs `openDispute` and `resolveDispute`; `DISPUTE_OPENED` and `DISPUTE_RESOLVED` are registered. A dispute whose charge no capture holds stays kept (G-COM-004-9).

Not a founder decision. The normalised payment webhook (`readPaymentWebhook`, FIX-COM-006 Part 1) carries `subject: DISPUTE` and an outcome only, and its reference is the dispute's own, not the disputed charge's: `OpenDispute` and `ResolveDispute` cannot be driven from it, and the payment it concerns cannot be found. **Now:** every dispute webhook is recorded and kept for a person (the OD-W6-13 placeholder: every dispute reaches a person; no evidence leaves Fixora); `DISPUTE_OPENED` and `DISPUTE_RESOLVED` stay `pending`. **Remedy:** with the chosen provider (OD-W6-17), the normalised payload gains the dispute stage and the disputed charge's reference (a FIX-COM-006 Part 2 change), and FIX-COM-002 Part 2's dispute commands consume it. Owner: the lead.

### G-COM-004-8 An unknown-outcome item a webhook settled stays open (lead item; raised by the FIX-COM-004 Part 2 review, MINOR-3)

Not a founder decision. When a verified webhook settles an intent that already holds an open `PROVIDER_OUTCOME_UNKNOWN` item (a call the sweep or the advance handed to a person), the payment moves and the intent is applied, but the item stays `OPEN`: the item's only move is `OPEN` to `RESOLVED` by a staff user (OD-W6-25 option A), and its identity columns are fixed. **Now:** the kept fact (`commerce.provider_event_facts`, disposition `APPLIED`) names the item, so a person sees which event settled it and closes it. **Remedy, if the noise matters:** a system resolution of an item (a specification amendment of section 17 and a schema change), decided with FIX-OPSW-008. Owner: the lead. **2026-11-28 (re-review):** the same holds more widely: no command closes an item on an intent that is already resolved, nor any unlinked item (an item opened for a resolved intent, recorded in `commerce.reconciliation_item_operations`), because `closeItem` runs only through `ReconcilePayment` `READ` or `CONFIRM` on an open intent and `ReconcilePayment` refuses a resolved intent (`reconcile.ts`). Those items stay `OPEN` for ever until a person-side resolve command exists. **Owed work (not built):** a staff `ResolveReconciliationItem` command (an audited person, recent sign-in, never the payer or the payee company, OD-W6-08 A) that resolves one item by id, with FIX-OPSW-008 or before any provider is composed. Owner: the lead. **2026-12-01: built by FIX-COM-002 Part 2** (`ResolveReconciliationItem`, plan P2-D3): a staff member closes such an item with a reason; an item whose call is still open is refused and settled through `ReconcilePayment`. The item a webhook settled still stays `OPEN` until a person closes it (no system resolution; the noise remedy above is unchanged).

### G-COM-004-9 A webhook fact with no payment reaches a person only as a record (lead item; raised by the FIX-COM-004 Part 3 plan, P3-D5)

Not a founder decision. The provider sweep records a fact it cannot tie to a payment (a dispute, a fact joined to a call Commerce never asked for, a held fact that never joined within the margin, a fact whose platform receipt is missing, a fact the sweep failed on) as `AWAITING_PERSON` with its reason in `commerce.provider_event_fact_sweeps`, with no reconciliation item and no event, because `RECONCILIATION_EXCEPTION_CREATED` version 1 requires a payment. **Now:** each run's warning counts them by reason (never an id), and `listFactsAwaitingPerson` reads them; no deployable composes a provider and the webhook address stays off. **Remedy:** a version 2 of the event with an optional payment, or a workbench read of the list (FIX-OPSW-008); before any provider is composed. Owner: the lead. **2026-12-01 (HIGH review m-9), follow-up:** the sweep's candidate read (`listSweepFacts`) is an anti-join over every kept fact and its sweep record; bound it (for example a partial index or a marker read first) before facts exist in volume.

**Sized 2026-12-24, not built.** No migration is needed (`reconciliation_items.payment_id` may already be empty), but published contracts change: version 2 of `RECONCILIATION_EXCEPTION_CREATED` with an optional payment, consumed by Operations before Commerce publishes it, and two new staff operations, one to list these items and one to close one (today's close route needs a payment id). It also touches the sweep that G-COM-005-2 changes, so it follows that merge.

**Built 2026-12-24, on `main` since 2026-12-25 (#760, #772)** (`docs/implementation/G-COM-004-9-plan.md`), in two pull requests. First (#760), the Operations timeline reads versions 1 and 2 of the event. Second, every such report opens one item that names no payment, Commerce publishes version 2, and a staff member closes the item with a reason. With the second one the gap above is closed. **Deployment order:** the worker that reads version 2 must be live, and every older one stopped, in an environment before Commerce publishes it there; plan section 6 has the check.

**Left open by it:** the list shows an item's kind and time, not which record at the provider it is about, nor the reported amount. Before a payment provider is composed, staff need enough to find it there. The same list does not say which payment's payout an open `UNMATCHED_DISPUTE` item holds; the refusal says only `DISPUTE_RECORDED`. Owner: the lead. **Built 2026-12-29** (`docs/implementation/G-COM-002-5-plan.md`): the staff list of open items names the provider's record, the reported amount and its time, for staff with the payment read only; no answer to a homeowner or a company holds it.

### G-COM-004-10 An unknown call is read at most three times by the sweep (lead item; raised by the FIX-COM-004 Part 3 plan, P3-D6, P3-D9)

Not a founder decision. The provider sweep reads an unknown call (an intent with a person whose call record is unknown or lapsed) with `resolvePaymentCall`, at most three times, an hour apart, each read claimed under the intent's lock and committed before it is made, then its outcome recorded (`commerce.provider_call_read_attempts`, HIGH review M-1), so concurrent runs read once and a crash after a read still counts it. A call still unsettled after the third read is left to a person's `ReconcilePayment READ`; its item stays open. **Now:** engineering constants (no provider is composed, OD-W6-17). **Remedy:** before a provider is chosen, check the limit and the spacing against that provider's rate limits. Owner: the lead.

### G-COM-004-11 The job that evaluates payouts was refused by Trust & Risk (lead item; found 2026-12-24 by the payment load run of FIX-PROD-003)

Not a founder decision. Every five minutes the worker looks at the payouts that wait and puts the eligible ones on hold for a person to release. For that it asks Trust & Risk for the release rule, under its own system actor (`commerce.reconcile-payments`). Trust & Risk admits only the system actors it lists (ADR-0012), and this one was never listed. **So in the real composition every payout whose other conditions held failed its evaluation.** After five counted failures a person got an item. No money could move wrongly: the job never releases, and staff could still evaluate the payout by hand.

**Why no test saw it.** Commerce's tests answered for Trust & Risk with a stand-in that admits everyone, and the worker's test with the real one had no payout to evaluate.

**Built 2026-12-24.** Trust & Risk admits this actor for the payout release policy only; it is refused for the other two rules Commerce has, the platform fee and the refund rule, and for any rule of another domain. A worker test now runs the job with the real Trust & Risk over a real payout: with no active rule, with a rule that says "not yet", and with a rule that says yes (the payout is held). It is the recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer.

**The same gap was looked for elsewhere and not found.** The policy question is the only call of a Commerce job or consumer that names who asks. The payee's block and the open claims are read with no actor, and the new test reads both from the real Trust & Risk. The sweeps that finish provider calls work from Commerce's own records only (`recordOnly`), and the consumers write only Commerce's own tables. The matching job of Fulfillment and the two jobs of Growth were already listed.

**Decision records (2026-12-25).** Each evaluation by Trust & Risk is kept as a decision record. How long those are kept is open for counsel (OD-0010-2), and until then nothing may purge them. With a rule that has a waiting period or needs a sign-off, one waiting payout would have added up to 288 records a day. So the job first reads the rule with the preview, which keeps no record (ADR-0010 PE-22), and asks for a recorded decision only when it is about to hold the payout. A waiting payout now leaves none. **This was a condition before such a rule version may be activated, and it is met once this is merged.** A new rule version, a closed dispute or a lifted block counts on the next run, within five minutes. "Not yet" keeps no record because it decides nothing: the payout stays as it is. The payout is held only on the recorded answer. A preview that keeps failing reaches a person like any other failed evaluation.

### G-COM-005-1 A capture records no reason (lead item, with OD-W6-08; raised by the FIX-COM-005 Part 1 plan, section 6)

Not a new founder decision: OD-W6-08 option A (founder round 18) already says every money action carries a reason and an audit record. `RefundPayment`, `ReconcilePayment`, `ResolveReconciliationItem` and `ReleasePayout` take a reason and audit it; `CapturePayment` takes none (its body is `expected_version` only), so its `payment.capture` audit row has the person, before, after and the fee policy version but no reason. **Now:** the capture is still staff only, two factors, a sign-in within 15 minutes, audited, and nothing can be captured in any environment until a fee version is activated (OD-W6-05). **Remedy:** a required `reason` on the capture body, read with `reasonText` and audited, which changes the published contract (`CapturePaymentRequest`, a breaking change for any caller) and every capture call site; before FIX-OPSW-008's payment screen and before any fee version is activated. Owner: the lead.

**Built 2026-12-24 (plan `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-1, on its branch).** The command refuses a capture without a reason and audits the reason. The published body could not gain a required property (`OAS_BREAKING`), so `capturePaymentV2` (`/capture/v2`) requires it and version 1 is retired in place: it always refuses.

### G-COM-005-2 A dispute reported before its capture is recorded does not stop the payout (lead item; raised by the FIX-COM-005 Part 2b review). **Blocks live keys.**

Not a founder decision: OD-W6-07 option A already says a payout with an open dispute is not eligible. A dispute joins its payment through the recorded capture. When the provider's report arrives while the capture is asked but its answer is not yet applied, no capture holds the charge: the report is kept with no payment (`KEPT`), and the provider sweep later records it `AWAITING_PERSON` and never joins it. The capture is then applied, the payment shows no dispute and no reconciliation item, and its payout is created, evaluated eligible and released. **Now:** no deployable composes a payment provider, capture is refused until a fee version is activated, and a person must release each payout, but nothing warns them. A test records the behaviour (`dispute-facts.integration`, "G-COM-005-2"). **Remedy:** join a kept dispute to its payment once the capture is recorded, and refuse to evaluate or release a payout while an unjoined dispute names its capture. Owner: the lead.

**Built 2026-12-24 (plan `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-2, on its branch).** The payout is refused from the moment the capture is recorded (`DISPUTE_RECORDED`), and the next provider sweep applies the kept dispute to its payment, with retries. A report the rules refuse stops the payout until a staff member closes its item. No refund is taken while a report waits to be joined. **A dispute that has ended (built for test money on its own branch):** a payout may be released when the homeowner lost, nothing contradicts that and staff closed every item (Commerce specification, amendment of 2026-12-24, decided by a part-owner for test money, record above). In every other case it stays refused. **Blocks live keys:** the owner confirms the rule with counsel first; see also G-COM-005-5 and G-COM-005-6.

### G-COM-005-3 Two simultaneous reports about one payment deadlock, and one relies on redelivery (lead item; raised by the FIX-COM-005 Part 2b review). **Blocks live keys.**

Not a founder decision. The insert of the provider event takes a shared lock on the payment through its foreign key; the payment's save then needs a stronger one. Two receipts at once each wait for the other, PostgreSQL ends one, and that request is answered 503 with nothing kept (`DATABASE_SERIALIZATION_FAILURE`). It is applied only if the provider delivers it again. **Remedy:** lock the payment row before the event is inserted, after checking the lock order against the capture, refund, payout and sweep paths. Owner: the lead.

**Built 2026-12-24 (plan `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-3, on its branch).** The payment is locked before the event is inserted, for a dispute and for every report joined to a payment call (capture, authorization, refund). Two simultaneous reports are both accepted on their first delivery; each pair raced is listed in the plan. **Closed 2026-12-24, by the pull request that adds the last two races.** A raise of a hold and the reports of a retried payout are raced too, and exposed no defect (same plan section).

### G-COM-005-4 Closing one item can free a payout although the dispute is real (lead item with an owner question; raised by the third review of G-COM-005-2). **Blocks live keys.**

When Fixora cannot record a reported dispute (its webhook receipt is gone, or the sweep failed five times), the payment shows no dispute and a person gets a `DISPUTE_NOT_RECORDED` item. **The same holds for a `PROVIDER_FACT_REFUSED` item:** a report the rules refused can also be a real dispute, for example one that states no amount, or one cent more than was charged. Closing either item lets the payout be evaluated and released. If the person closed it without checking, or by mistake, the contractor is paid while the homeowner's bank may take the money back.

**Now:** the item has a kind of its own, and `docs/runbooks/payment-dispute-item.md` says to close it only after seeing at the provider that no dispute of the charge is open. The payout stays refused and refunds are refused until then. The close is audited with its reason. Nothing checks it.

**Decided 2026-12-24 by a part-owner: yes, two people** (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, addition "two people for a disputed payout"). Built on its branch (plan `docs/implementation/FIX-COM-005-plan.md`, "Two people for a disputed payout"): the closer of any item about a dispute is refused the release and the retry. What a closer finds at the provider is still their word; a second person now has to release.

**The question as asked.** Should the person who closed such an item be refused the release of that payout, so that two people look? **Recommended: yes, before real money.** Today one staff member may close the item, evaluate the payout and release it. The question covers both kinds of item.

### G-COM-005-7 A dispute that names no charge does not stop its payout (lead item; raised by the review of #739; older than that pull request). **Blocks live keys.**

A dispute report finds its payment by the charge it names. One that names no charge is kept, and after a day it is listed for a person. The payment gets no item, and its payout stays eligible. A test records this (`dispute-facts.integration`, "G-COM-005-7"). **The same holds for a second dispute** with a new reference and a charge no capture holds, for example when the adapter falls back to the `ch_` reference: the ended-dispute rule does not see it. **And for a first dispute that names a charge but no PaymentIntent:** Commerce records a capture under the PaymentIntent (`pi_`), so the `ch_` reference never matches a capture. The report stays kept, the payment gets no item, and its payout stays eligible.

**Can Stripe send one?** Not through today's adapter: it takes the disputed PaymentIntent, or the charge when there is none, and refuses an event with neither (`WEBHOOK_PAYLOAD_INVALID`; since 2026-12-29 that event reaches a person as one that cannot be read, G-COM-006-3). Whether Stripe ever sends one with neither is unknown; ADR-0021 does not say. **Remedy, before live keys:** an unmatched dispute opens an item a person sees (with G-COM-004-9), and a rule for payouts while one is open. Owner: the lead.

**The question (2026-12-24):** may a contractor be paid while an unmatched dispute waits for a person? Example: the provider reports a $300 dispute that Fixora cannot match, and a staff member presses Pay on a $300 job that may be the same one. Options: (A) nothing stops, as today; (B) staff see a warning before they release any payout; (C) every payout waits until the item is closed. The options and their costs are in `docs/implementation/G-COM-004-9-plan.md` section 4.

**Decided 2026-12-24 for test money only, and built: (B).** Staff see a warning before they release any payout while a reported dispute matches no payment and nobody has closed its `UNMATCHED_DISPUTE` item (the warning does not wait for that item, which can open a day later); it does not block. It is the recommended option, taken under a part-owner's standing instruction of 2026-12-24, not a separate answer; pull request #764 holds the decision record. The payout's page and its confirmation show the warning. **It covers test money only: this gap is decided again before live keys.**

**Changed 2026-12-30, for test money: (C) replaces (B).** While such a dispute is open, no payout is released or sent: not by a release, a retry, a repeat or a new start, and not by a release already asked for. It ends when a person closes the item or a payment gets the dispute. Recommended option taken under the part-owner's standing instruction, because the owner's word for closing FIX-COM-005 says that Fixora stops the next payment in such cases. The item now opens 10 to 15 minutes after the report, not after a day, so that somebody can end the stop. Rules, cost and limits: `docs/implementation/G-COM-004-9-plan.md`, section 4. **Still to look at again before live keys.**

**Built 2026-12-24 (with G-COM-004-9, pull request #772):** a dispute that names no charge, or a charge no capture holds after a day, opens one `UNMATCHED_DISPUTE` item. Closing it never settles the dispute: when the capture arrives later, the dispute is joined and the payout is refused. After the dispute has ended, closing the last item can free the payout, and whoever closed it may not release it (G-COM-005-4).

### G-COM-005-5 A second dispute, and a changed outcome, are not recorded (lead item; raised by the ended-dispute amendment of 2026-12-24). **Blocks live keys.**

Fixora records one dispute per payment and one outcome per dispute. When the provider reports a second dispute of the same charge, or `LOST` after `WON`, the report is refused and a person gets a `PROVIDER_FACT_REFUSED` item. **Now (fails closed):** the payout is refused from then on, also after the item is closed, and no command lifts it. The payment screen does not show the second dispute or the new outcome. **Remedy:** record both, with the states and events they need, by a dated amendment to the Commerce specification. Owner: the lead.

**Built 2026-12-24 for test money (plan `docs/implementation/FIX-COM-005-plan.md`, section "Disputes that the reports cannot settle", on its branch; Commerce amendment of the same date).** A second dispute is recorded beside the first. A changed outcome is still refused with an item, and the payout waits; a staff member can now ask the provider for every dispute of the payment (`CheckPaymentDisputes`). Only when it shows all of them won may another person release the payout. **Three rules, each lead-adopted at the recommended option under a part-owner's standing instruction of 2026-12-24, not a separate answer:** (a) the provider's current record may outrank older or same-second reports, but only through that check, never by a report alone; (b) whoever asked is refused the release; (c) test money only. **Stays open and blocks live keys:** the owners look at the three rules again, and the check runs once against the Stripe sandbox. A lost dispute still waits for G-COM-005-6.

### G-COM-005-6 Who bears a lost dispute, and the provider's dispute fee (owner, with counsel; raised by the ended-dispute amendment of 2026-12-24; links OD-COM-003-03, OD-W6-13, FD-11 F-6). **Blocks live keys.**

When the homeowner wins, the bank takes the money back and the provider may charge a fee. **Now (fails closed):** the contractor's payout stays refused, and nothing is charged to anyone. The same for a charge that two people took into the record (G-COM-005-16, 2026-12-29): the disputed amount only counts as given back to the homeowner. If the payout was already sent, nothing takes it back. **Question for the owner:** when a homeowner wins a dispute, who carries the loss and the fee: Fixora, the contractor, or a split by the reason of the dispute? No option is recommended here: it depends on the contractor agreement and on counsel. **Since 2026-12-30 staff are told (test money only; closed when its pull request merges):** one item for each payment whose pay waits for this answer. The same for the pay after a refund that was paid (OD-W6-06) and after a charge that two people recorded (G-COM-005-16). It decides nothing. **Waits for approval:** the staff texts of the four items. **Also for the owner:** when the bank's inquiry ends without a decision and takes no money, may the company be paid as after a win? Until then its payout stays refused, and staff have an item that says so.

### G-COM-005-8 An update at the same second as a win refuses the payout for good (lead item; raised by the review of #740). **Blocks live keys.**

The provider's time has whole seconds, and the Stripe adapter reads every `charge.dispute.updated` as "still open" and drops its status. So an update sent in the same second as the win, or later, refuses the payout for good, even when that update itself says "won". **Now (fails closed):** nothing is sent, and one `PROVIDER_FACT_REFUSED` item tells a person. No command lifts the refusal.

**Remedy, before live keys.** (1) Check in the Stripe sandbox which events follow a win, in what order and with what status. (2) Proposed, not built: the adapter reads an update whose status is `won`, `lost` or `warning_closed` as the matching closing stage. It needs no migration and no published contract change; it does change the mapping in ADR-0021 SC-6, so it needs a dated note there. An update that really shows the dispute open still refuses. Late updates must not simply be ignored. Owner: the lead.

**Two rare refusals stay silent** (nothing is sent, and nobody is told): a second "won" report dated earlier than the first, which makes an update in between count as later than the win; and an update for the same dispute that names no charge, or one Fixora does not hold, which is kept without the payment. The remedy above should cover both.

**Built 2026-12-24 for test money, with G-COM-005-5 (same plan section and amendment).** An update that says the dispute is closed is read as its closing. An update that shows it open at or after a win still refuses the payout, and the staff check of G-COM-005-5 can end that. Both silent refusals now tell a person. **Stays open and blocks live keys:** part (1) of the remedy, the sandbox run, is not done, so the mapping is not proven against Stripe.

### G-COM-005-9 Payouts that no command moves (lead item; raised by the review of #740). **Blocks live keys.**

1. **Withheld at the last check.** A contradicting report that lands after the release withholds the send. The payout stays `RELEASE_PENDING`; release, retry and the read of the provider's answer are all refused.
2. **Never created.** A payment can get a `PAYOUT_NOT_CREATED` item instead of a payout, disputed or not. **The dispute is not the cause (corrected 2026-12-24, read in the code).** The item opens when the card fee cannot be read for 24 hours, when the provider's record shows another amount, or when the fee is as large as the payee share or larger (decided: staff, case by case). **Rule E (question E below) is built since 2026-12-24 for test money (`docs/implementation/G-COM-005-9-fee-read-again-plan.md`):** when only the card fee could not be read, Fixora keeps reading it, whether the item is open or closed, and sets the payout up. In the other two cases nothing is read again, no command creates the payout, and staff decide. **To settle before live keys: two checks of one payment that cross.** A later read that opens no new item (the same difference, or a record in another currency) does not stop an older equal read from setting up the payout. A possible fix records the time or number of each check, which needs a migration.
3. **Withheld because Trust & Risk gave no answer (G-COM-004-3).** Nothing was sent and the request stays open. Only the person who released can repeat it, with the same request key, while that key is kept (30 days). If the key is lost or gone, the payout stays `RELEASE_PENDING` and no command moves it.

4. **Not taken, refused or in conflict (added 2026-12-24, completion review of #768).** The provider was too busy, could not be reached or refused the request; its answers disagree or do not fit the payout; or the request's id was already used for another request (`PROVIDER_CALL_MISMATCH`). The release request ends, the payout stays `RELEASE_PENDING`, and release, retry, `READ` and `CONFIRM` are all refused.

**Now (fails closed):** a person has the item, and the contractor waits. **Remedy:** a staff command for each, by a dated amendment. Owner: the lead.

**Items 1 and 4 stay visible since 2026-12-24 (`docs/implementation/G-COM-005-9-plan.md`).** Until then staff could close the item, and nothing showed the payout again. Now the item cannot be closed while the payout is stuck, and the sweep opens a new one where it was closed before. **Many such payouts still have no command, so this still blocks live keys.** One whose answers disagree can be moved (way 1 below). For "too busy" and "could not be reached", a part-owner allowed a second person to send it again within 24 hours (question A, 2026-12-24, test money only; pull request #764). **Built since 2026-12-24** (`RepeatPayoutRelease`, `docs/implementation/G-COM-005-9-repeat-plan.md`). After the window, or after a repeat that was unclear, refused or declined, no command moves the payout. The `PAYOUT_NOT_CREATED` item of case 2 can still be closed. When only the fee could not be read, the next read that fails opens a new one, so the payout stays in sight (rule E). When the amount differs, staff can ask for one more read (`CheckCaptureAgain`, 2026-12-25, `docs/implementation/G-COM-005-9-check-capture-again-plan.md`): the payout is set up once the amounts are equal, and until then the item cannot be closed. **An amount that never becomes equal has no command and blocks live keys.** When the fee is as large as the share, nothing shows that payout once its items are closed.

**A stuck payout whose answers disagree, or that stays unclear (2026-12-24, `docs/implementation/G-COM-005-9-read-stuck-plan.md`).** A person can now ask Stripe about every payout named for the request and confirm what it shows: paid or failed (way 1, built). A lost answer, or a payout not taken, that is still unclear after 24 hours may be sent again once Stripe confirms in writing that it never went out (way 2, not built). The answers to its open points are recommended options taken under the part-owner's standing instruction of 2026-12-24, not separate answers from them; test money only, looked at again before live keys. **Three endings stay open and block live keys:** Stripe paid another amount, two payouts of one request are both paid, or a reported payout cannot be found at Stripe.

**Settled 2026-12-24 for test money. Only A and E are built.** Record: `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`. Each is looked at again before real money, and this entry still blocks live keys.

| Question | Rule | How it was settled |
| --- | --- | --- |
| A | Within 24 hours a second person may repeat the payout. **Built** (`docs/implementation/G-COM-005-9-repeat-plan.md`) | A part-owner answered a question card |
| B, a contractor company's account | Option 1: look for it, or repeat within 24 hours | A part-owner answered a question card |
| C | Option 1: once it is fixed, pay as a new payout, only when the refused request had exactly one attempt | A part-owner answered a question card |
| B, a homeowner's customer record | The same as for the account | **Not a separate answer.** The lead took the recommended option under a part-owner's standing instruction; not on a card |
| D | Option 1: staff may start it again, every check included, only when no provider-call record exists for any request of the payout | **Not a separate answer.** On a card, but the part-owner picked no option and told the lead to take the recommended ones |
| D, for a payout withheld for another reason, such as a new claim | The same rule, once that reason is settled | **Not a separate answer.** The lead's recommendation under the same instruction; not shown to the part-owner |
| C and D in one payout | A payout may be started again when every request of it is closed and either provably never sent (no provider-call record exists, read under the lock that a send takes) or settled as C says. The last request must be one of the two as well. Anything unclear, in conflict or still open refuses | **Not a separate answer.** The two lists below did not cover a payout that was refused once and withheld once. The lead took the recommended option on 2026-12-24 under the same instruction. Looked at again before live keys |
| E | Option 1, for a fee that could not be read: Fixora keeps checking by itself; a person releases. **Narrower than the text below:** a different amount stays with a person | **Not a separate answer.** The lead took the recommended option under the same instruction; not on a card; the lead told the part-owner afterwards |

**The questions as they were raised (2026-12-24).** Three kinds of payout stay stuck because no command moves them. FIX-COM-005 has the box "each exception kind is resolved by the fallback through commands only"; it needs all three built, and also A and B of the amendment to ADR-0019 (a payout Stripe was too busy to take or could not be reached for; a customer record or a company's account whose answer was lost, G-COM-002-9 and G-COM-002-11). All for test money only.

**C. Stripe refused the payout.** Staff press Pay to send a contractor $400, and Stripe says no because something in the setup is wrong. When that is fixed, may staff pay again as a new payout?

1. **Yes (recommended).** Staff write down what was fixed, and every check runs again. Not if Stripe has sent any report about that payout or that request: then a person looks first.
2. **No.** That $400 stays stuck, and an engineer looks at each case.

**The risk of yes:** the second payout has a new code, so Stripe cannot recognise a repeat. If Fixora mistook an unclear answer for a refusal, the contractor could be paid twice. Fixora already treats every answer that is not a clear no as unclear, and those are not covered.

**When C applies (corrected 2026-12-24, review of #764).** Every condition must hold:

- Stripe clearly refused the payout's last request, **and that request had exactly one attempt**. Example of why: a $400 release is recorded as "could not be reached", although Stripe received it. A second person repeats it, and Stripe refuses the repeat with `401`. The last result now reads "refused", but the first attempt may still pay. A new payout has a new id, so Stripe would pay twice.
- Every earlier request of the payout is settled too: refused or declined at its only attempt, or a payout that Stripe made and then reported as failed. A repeat that was declined does not count: it says nothing about the first attempt.
  - **Added 2026-12-25 (G-COM-005-19).** One more kind of earlier request counts as settled. The last request still needs exactly one attempt.
    - Sent more than once: Stripe answered every attempt, and reported the payout as failed. Decided by a part-owner on 2026-12-25 (option A), for test money only; looked at again before real money. Record: `docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`.
    - A request that Stripe never answered does **not** count, also when Stripe reported its payout as failed. That answer does not cover it. It is an open gap (G-COM-005-26).
- No provider report about the payout is recorded. **The one exception** is the reports of an earlier payout that Stripe made and that ended as failed.
- No `PROVIDER_ANSWER_CONFLICT` item is open, and the person is not the one who closed such an item about this payout (OD-COM-002-04).
- Every check runs again.

A refused or declined repeat stays under the ending of question A: blocked until Stripe confirms. **Note of 2026-12-25, an exception (G-COM-005-19):** when Stripe answered every attempt and then reports the payout as failed, staff may retry it; decided by a part-owner on 2026-12-25 (option A), for test money only; looked at again before real money. Record: `docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`. **C has nothing behind it** when a report carries neither Fixora's id nor a Stripe reference that Fixora knows: Fixora cannot link it to the payout, and the new id does not protect.

**D. Fixora stopped the payout at the last second** (item 1 above). Staff press Pay to send a contractor $400. At the same moment a report arrives that the homeowner disputes the charge, so Fixora sends nothing. Later the bank decides for the contractor. May staff start that payout again?

1. **Yes, from the beginning (recommended).** Only when Fixora's own record shows that no request for this payout, earlier ones included, was ever sent. It then needs everything a normal payout needs: the dispute closed, every alert closed, no open claim, and a second person if the first one closed the alert. While the bank's reports contradict each other it stays blocked.
2. **No.** The contractor won and is still not paid.

**When D applies (corrected 2026-12-24, review of #764).** Every condition must hold:

- **No provider-call record exists for any request of this payout,** earlier ones included. "Not sent" as a result is not enough: it also stands for "too busy" and "could not be reached".
- Its last request is closed.
- No `PROVIDER_ANSWER_CONFLICT` item is open.
- The person is not the one who closed such an item about this payout (OD-COM-002-04).
- Every check runs again, the two-person dispute rule included.

With exactly these conditions D also covers a payout withheld for another reason, such as a new claim, once that reason is settled.

**C and D are built (2026-12-24)** as `StartPayoutAgain`: `docs/implementation/FIX-COM-002-plan.md`, Part 20. A provider report about the payout blocks D as well as C (approved by the lead). A and E are built too, each in its own change. Not built: an end for a request that is still open.

**Two cases are excluded:**

- **A request that is still open** (item 3 above). It could still be sent. Whoever ends it must lock it, read the call record again, and close it only when there is still none. Only then can D apply.
- **A retry that Fixora stopped because an earlier payout may have been paid** (#762). The earlier request has a call record. It stays blocked with a person.

**The risk of yes:** if the homeowner opens another dispute later, the money is already with the contractor. That is so for every payout.

**E. The payout was never set up** (item 2 above; widened 2026-12-24). The homeowner's $400 was charged, but Fixora could not read Stripe's card fee within a day, or the numbers did not match. So it never set up the contractor's payout, and it does not look again. This can happen with or without a dispute. What should happen?

1. **Fixora keeps checking by itself (recommended).** It reads Stripe's record again from time to time and sets the payout up only if the numbers match. Nobody types an amount.
2. **Only when a staff member asks.** The same check, started by a person.
3. **An engineer looks at each case.** Until then the contractor is not paid.

**In 1 and 2 a person still releases the payout,** with every check. For a disputed payment that is possible only after the contractor wins (decided 2026-12-24).

**The risk of 1 and 2:** small; no money moves in this step. **Not included:** when Stripe's fee is as large as the contractor's share or larger. On 2026-12-02 the owner decided that staff handle those case by case.

**Already decided for a stuck payout** (2026-12-24, `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`): staff may send it again once Stripe confirms that the first one never went out; otherwise it stays blocked. Nothing is built from it yet. **Question A is answered (2026-12-24, same record):** inside 24 hours staff may repeat a payout Stripe was too busy to take or could not be reached for, without that confirmation, and only a second person may press it. Built since (`docs/implementation/G-COM-005-9-repeat-plan.md`). After 24 hours the first rule holds.

**Where a new id is still possible although an earlier attempt may have paid** (A, C, D and the ordinary retry read together, 2026-12-24):

- **A person closes a `PROVIDER_ANSWER_CONFLICT` item wrongly.** Then a retry, or C after it, is allowed. The guard is the second person of OD-COM-002-04, built since (FIX-COM-002 plan, Parts 18 and 20). It lowers this risk and does not remove it.
- **The conflict was never recorded** (G-COM-002-13). Nobody is told. Blocks live keys.
- **Stripe's contradicting answer arrives after the retry was sent.** Example: a report says a $400 payout failed, staff send it again under a new id, and only then does Stripe answer that the first one was made. A conflict item opens and a person is told, but the second $400 has left (`docs/implementation/FIX-COM-002-plan.md`, P14-4). The retry looks for an open conflict only; it does not ask whether the first call has answered for itself. Chosen by the lead on 2026-12-24, not built: a retry, or C, waits until the earlier call has answered for itself (`readPaymentCallStanding`, G-COM-002-14, pull request #785 and the payout pull request after it).
- **A report that Fixora cannot link** to the payout (above). G-COM-004-9 shows such a report to a person; it does not stop a payout (since 2026-12-30 one about a dispute does, G-COM-005-7).
- **Stripe's confirmation is wrong,** or is read wrongly: the way after the window rests on it alone. Before live keys it must be settled who reads it, what is kept as evidence and whether a second person is needed.
- **Stripe did not honour the reused id,** and the repeat of A made a second payout that later failed: the ordinary retry is then allowed. This needs both guards of A to fail, the remaining risk that ADR-0019 names.

**Each of these blocks live keys until its guard is built or an owner accepts the rest of the risk,** also after A, C and D are built. These cases were found by reading the text and the code. The list is not proven complete.

**The pull requests that build B, C, D and E, and #787, which comes before A and C** (read in the code and in the open pull requests on 2026-12-24; each builder checks it again). A is a build of its own and is not in this list.

| Order | Pull request | Migration | Waits for |
| --- | --- | --- | --- |
| 1 | **E.** The sweep that sets up payouts reads again when the fee could not be read | No | None of the seven |
| before A and C | **#787 (open).** The adapter's "refused" and "not sent" get stricter | No | The pull request that blocks a new hold while an earlier request is unclear (as #787 says itself) |
| 2 | **D.** One staff command that starts a withheld payout again under a new request, only under the conditions above | No | #762 (on `main` since 2026-12-24), #778 (what "stuck" means; its item) |
| 3 | **C.** The same command also accepts a payout whose last request Stripe clearly refused at its only attempt | No | Pull request 2, and so #778; also #787 and the build of A |
| 4 | **B, payments package and adapter.** The two list reads, and a repeat of an unclear call for these two operations only, inside the window | No | #769 and #785: both change `calls.ts` in the payments package |
| 5 | **B, a homeowner's customer record.** Staff look, confirm or repeat | No | Pull request 4, #769 (the item), #761 (the staff list) |
| 6 | **B, a contractor company's account.** The same; the staff list names the company, and an item whose request has already ended can be closed | No | Pull request 4, #769, #761, #772 (announces items that name no payment) |

- **Two lines can run side by side:** 1 to 3 (payouts) and 4 to 6 (records). #778 itself waits for #761 and #769; #772 waits for #761. #764 and #778 or #787 touch the same text; whichever merges second settles it. **None of the six needs #770.** It shows how to add an operation that does not change the state, which 2 and 3 also need.
- **Migration numbers.** `main` ends at 0150, #770 holds 0151, #815 holds 0152, A is planned as 0153, and card hold step 2 takes later numbers. None of the six takes a number while it uses the existing permissions (`payout.release`, `payment.reconcile`, `payee.onboard`). A new permission needs a migration.
- **1 (E).** The database lets only a named person close an item, so Fixora sets the payout up and a staff member closes the item. A capture that stays unreadable must not take the place of newer ones in each run; a stored "next check" time would need a migration. An item that a person already closed does not stop the checks. If a later read shows another amount, the item must show it and the checks stop.
- **2 (D).** The command reads the call records inside its own transaction, under the lock of the payout's requests, and closes the old item under the person who acts. Item 3 above is not covered.
- **3 (C).** After A is built, a repeat can be refused or declined too. The command must then refuse: it reads the number of attempts on the call record and any repeat of A, and accepts one attempt only. The same holds for each earlier request, except a payout that Stripe made and then reported as failed. A fix that needs another account at Stripe is not covered: a company's recorded account is never replaced.
- **6 (B, account).** The Stripe adapter still withholds this call, so it can be tested with the scripted provider only. Looking finds the account but gives no new setup address (G-COM-002-11, part a), and the contractor needs one to finish.
- **Before B, C or A is switched on anywhere:** the sandbox list of the ADR-0019 amendment.

**Two gaps of rule E that block live keys (added 2026-12-24, review of #794).**

- **A fee that is never readable leaves the contractor unpaid.** Fixora reads it for good, and no staff command sets the payout up or settles the case. **Remedy:** a staff step for it, by a dated amendment. Owner: the lead.
- **The payment screen must tell staff what to do.** For an open `PAYOUT_NOT_CREATED` item with difference zero it must say: "Fixora keeps trying. Do not pay outside Fixora. Leave this open." Today only the runbook says it, and a contractor paid outside Fixora could be paid a second time. **One exception for the builder:** when the fee is exactly as large as the share, the item shows zero too, but Fixora has recorded the fee and does not try again. The screen must not say "keeps trying" there. Owner: the lead; for the staff payment screen. **Built with the payment workbench (FIX-OPSW-008, on its branch).** The page does not know the card fee, so at zero it says both: Fixora usually keeps trying, and it has stopped when the fee is exactly as large as the share. Beside a difference it says that Fixora does not try again.

**LOW (same review): many new captures at once.** Each run reads at most 100 captures that have no item yet, oldest first. If more than 100 of them have a fee that cannot be read in their first 24 hours, newer captures wait until the older ones get an item. Nothing is lost; those payouts are set up later. Owner: the lead.

### G-COM-005-19 A payout reported failed after a refused repeat cannot be paid (lead item; raised by the join of G-COM-005-9 and G-COM-002-19). **Blocks live keys.**

Ana releases $400 and Stripe is too busy. Ben sends the same request again, and Stripe refuses or declines it. Then Stripe reports the payout of that request as failed.

**Built 2026-12-25 for test money.** Staff may then retry. The entry first said "not a looser guard"; a part-owner decided it on 2026-12-25 (option A: staff may pay again once Stripe has answered every attempt and reported the payout as failed), for test money only; looked at again before real money. Record: `docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`. The retry is allowed only when all of these hold:

- **Every attempt has its own kept answer** from Stripe (G-COM-002-13), and none of those answers says that a payout was made. The same conditions hold when a report settled the request while the repeat was under way. An attempt that never answered, or whose answer was not kept, still refuses.
- **Every payout that a report about the request names has failed**, by the last report about that payout, in the order Stripe dates them. Reported made and later failed is a failed payout (added after the review of pull request #869).
- **Every payout that one of Stripe's own answers names has its own "failed" report** (added 2026-12-27, after an outside review). Example: Stripe declines the repeat and names payout X, and then reports that payout Y failed. Until then the failure of Y alone let the retry through; now X must be reported failed too.
- **No attempt is left unexplained** (added 2026-12-27). Stripe answers a repeated request number with its first result, so one failed payout stands for every attempt. Two different payouts show that it did not. Then a request sent three times with two failed payouts refuses: the third attempt may have made a payout nobody named. This also holds after a person confirmed the failure of the named ones.
- **No report ever said that one of them was paid**, also not one that later failed. That is stricter than for a payout Stripe took, because here Stripe's own answers say that it made nothing.
- **Every report names its payout.**
- **Stripe reported the failure.** An answer to the repeat that says "declined" and names a payout is not that report: the payout is then `FAILED`, and retry refuses until the report comes.

**A request sent once and refused is judged as before:** any report about it refuses a new one, also one that says "failed", because the two statements contradict each other.

**When the allowed retry is refused or withheld too**, staff may start the payout again (`StartPayoutAgain`). It accepts a request that was sent more than once under the same conditions as the retry. **Since 2026-12-27** that includes a request that a report settled while the repeat was under way: the answers kept for every attempt count, as they do for the retry. Before, "start again" refused it for good, and no other way out existed: a person can read at Stripe only the last request of a payout, never one that failed and was replaced. The part-owner's answer of 2026-12-25 covers it by its words: Stripe answered every attempt and reported the payout as failed. It stays stricter in one point: a request that Stripe never answered refuses, also when its payout was reported failed (G-COM-005-26).

**Payouts that still get stuck, and what frees them:**

| What happened | What staff can do | What frees it |
| --- | --- | --- |
| The allowed retry finds Stripe too busy, or cannot reach it. The same holds after any failure that Stripe reported | Nothing. "Send again" refuses after any report about the payout (`PROVIDER_REPORTED`), and "start again" refuses because the retry may have arrived (`EARLIER_REQUEST_UNDECIDED`) | A report from Stripe that carries the retry's request number as its request key; a person then reads the payout at Stripe and confirms it. One that names the retry only in the payout's own data does not (G-COM-002-20). If the retry never arrived, no report comes and no command exists |
| Stripe was too busy once, a second person asked to send again, and the "failed" report arrives before that goes out | Nothing. The payout is `FAILED`. Retry refuses, because a report about a request sent once and not taken contradicts it (`EARLIER_REQUEST_UNDECIDED`); send again, start again and the read at Stripe refuse too | No command exists |
| The "failed" report came without our request key, after "made" had come with it, also when the payout's own data names our request: that data never moves a payout (G-COM-002-20) | Nothing. The payout stays `RELEASED`; retry and the read at Stripe are both refused, because the call's own record names no payout. A person gets an item | A "failed" report with our request key. **To check in the sandbox:** whether Stripe's own "failed" reports have it |
| The payout was reported paid, then failed | Nothing | No command exists |
| "Made" is dated after "failed", or at the same moment and received after it | Nothing | A later "failed" report about that payout |
| An attempt without its own kept answer; an own answer that says a payout was made; a report that names no payout | Nothing | No command exists |
| Stripe declined the repeat with an answer that names a payout, and no report says that it failed | Nothing. Retry refuses (`EARLIER_REQUEST_UNDECIDED`) | Stripe's "failed" report about that payout |
| Stripe was too busy once. Stripe's "made" report arrived before the answer to the repeat, that answer agreed ("pending", the same payout), and the payout then failed | Nothing | No command exists: G-COM-005-32 |
| Stripe never answered a request, its payout was reported failed, and the retry was then refused, withheld or too busy | Nothing | No command exists: G-COM-005-26 |
| Two or more payouts are named for one request that was sent more often than that | Nothing, also when all of them failed | No command exists |

**Remedy (owed before live keys):** one command for these payouts, that reads every payout named for the request at Stripe and lets a person confirm it, also when the payout is `FAILED` or `RELEASED`; and one for a retry that was too busy after a reported failure. **Owner:** the lead.

**Built 2026-12-29 for test money, in its own pull request: two people settle such a payout on the provider's own record** (`ReconcilePayout`; amendment of 2026-12-29 in `docs/04-domains/07-commerce.md`; `owner-decision-2026-12-29-payout-outcome-by-two-people.md`). The table above is the state before it. What is different now:

- One person asks Stripe about every payout named for the request, another one confirms what it shows. That works for any request of the payout, also when the payout reads `RELEASED`, `PAID` or `FAILED`.
- Found failed, another person may retry. Found paid, the payout reads `PAID`. Nothing is sent by the confirmation.
- "Send again" after a retry that was too busy is possible, unless a report is about that retry or names no request of the payout.
- An open item stays until the outcome is recorded; nobody can close it away.

**Built 2026-12-29 for test money, a second pull request:** a request sent more often than payouts are named for it, and a request for which nobody named a payout. One person asks Stripe for the complete list of the company's payouts since the request, another one confirms what it shows (the next amendment of that day in `docs/04-domains/07-commerce.md`). When the list shows no payout of the request, nothing is settled and the payout stays blocked.

**Still without a command:** a released payout that holds the reference of another one at Stripe; a payout of another amount; two that were paid; a payout that a report names for this request and its own data for another; and a payout of the same amount that somebody made by hand in Stripe's dashboard, which blocks the request for good unless it failed. Each needs a rule of the owner. While the payout is still being released it stays blocked and in sight. **Corrected 2026-12-30:** for a payout that is already recorded as released this text promised too much: that its alert stays in sight is not true in every case yet. That area gets a change of its own; the detail goes to the team privately. The same holds while Stripe's list shows no payout of the request. **Still needed before live keys:** the owner's confirmation, and the sandbox proof (Z-66).

**What Fixora cannot see (a way to pay twice):**

- Stripe answered wrongly "refused" to the repeat, made a second payout, and never reported it, **or reported it with nothing Fixora can recognise**: no request key, none of our numbers in the payout's own data (or an edited one), and a payout Fixora does not know. Such a "paid" report now holds the retry back until a person has looked (G-COM-002-20, part 3, built 2026-12-29); one that Stripe never sends cannot. One that names our request in the payout's own data now stops it (part 2). The same request number is the guard against the second payout: Stripe answers a repeated number with the first result (its documentation, not our proof).
- A "paid" report that is still being saved while the retry is claimed now makes that send wait, and stops it (G-COM-002-20). Since part 3 (2026-12-29) that is so also for a report that names nothing. One case stays: a report that Stripe delivers after the send was claimed.

### G-COM-005-26 A payout with a request that Stripe never answered cannot be started again (lead item; raised by the review of #869, 2026-12-25). **Blocks live keys.**

Ana releases $400 and no answer ever comes back. Stripe then reports that payout as failed. Ben retries, which is allowed, and Stripe refuses the retry because something in the setup is wrong. The setup is fixed. **Nobody can pay the $400:** "start again", retry and "send again" all refuse.

**Why it refuses.** Without an answer Fixora cannot know that the reported payout is the only one that request made. A part-owner decided on 2026-12-25 (option A) that staff may pay again once Stripe has answered every attempt **and** reported the payout as failed. A request without an answer is not covered, so Fixora fails closed. No money moves twice; the contractor waits.

**What staff see.** The payout's page offers no button and says to tell the commerce lead. If the refusal shows (`EARLIER_REQUEST_UNDECIDED`), it says that Stripe may never answer the earlier request and that pressing again does not help.

**What is not stricter.** The ordinary retry, while every request of the payout moved it: it accepts a request sent once, once no answer can come any more and Stripe reported the failure (G-COM-002-19, P18-D2). That was so before and is unchanged. Once a request of the payout was refused or withheld, the retry asks the stricter rule too.

**Remedy (owed before live keys):** the command named under G-COM-005-19, which reads every payout named for the request at Stripe and lets a second person confirm it. It must also settle a request that a later one replaced: the read of today works only on the last one. **Owner:** the lead. Not a question to the owner.

**Built 2026-12-29 for test money** with G-COM-005-19 (see "Built 2026-12-29" there): the unanswered request is read at Stripe by one person and confirmed by another, also after a retry replaced it. If nobody ever named a payout for it, Stripe's complete list of the company's payouts is read instead (second pull request, G-COM-005-19); it stays blocked only when that list shows none. Still needed: the owner's confirmation and the sandbox proof (Z-66).

### G-COM-002-30 An old answer that contradicted its record was never kept (lead item; raised by the review of #837)

Fixora keeps every own answer of Stripe since migration 0152 (G-COM-002-13). Before it, an answer that contradicted what a report had already settled was not saved. **Now:** for a payout request from before that migration, the check before a retry cannot see such an answer, for example one that named a second payout. Only calls made with test money, or with no real provider at all, are that old: no payment provider is selected in any environment. **Remedy:** before live keys, confirm that no real payout request predates the migration. If one does, a person reads it at Stripe before a retry. **The same gap in a request that was sent twice** (review of #869): when the last answer is "pending" or "succeeded", neither the retry nor "start again" checks that the answer to the first attempt was kept. Only a request from before the migration can lack it: since then the answer is saved together with the state that lets the request be sent again. That first answer was "too busy", and the repeat used the same request number. **Deadline:** before live keys. Owner: the lead.

### G-COM-005-23 A payout the provider was too busy for stays stuck when its releaser judged a dispute (lead item; raised by the second review of #826, 2026-12-25). **Built 2026-12-29 for test money; blocks live keys until the rule is looked at again.**

Ana releases $400 and Stripe is too busy. Then the homeowner disputes the charge, and Ana asks for a check of the disputes, or closes the item about it. The dispute ends in the company's favour. Ben cannot send the same request again: that is refused for everybody, because Ana released it and also judged the dispute (`SECOND_PERSON_NEEDED`). Ben cannot start it again either: nobody knows whether Ana's request reached Stripe (`EARLIER_REQUEST_UNDECIDED`). **Now:** no money can go out twice; the payout waits, and while Stripe reports nothing about it no command pays it. **Avoided by** letting somebody else ask for the check and close the items (`docs/runbooks/payment-dispute-item.md`). **What would settle it:** a rule for who may send the same request again in this case, or proof from Stripe that the first request never went out (way 2 of G-COM-005-9, not built). Not a looser guard. **Deadline:** before live keys. Owner: the lead.

**Built 2026-12-29** (Commerce specification, amendment "who may send a payout again when its releaser judged something"). The recommended option, taken under the part-owner's standing instruction, not a separate answer: a third person, who neither released the payout nor judged anything about it, may send the same request again, if they ask after the releaser's last judgement. In the example Ben can now press "send again". Ana stays refused. If Ana closes another item before the send, nothing goes out and somebody has to press again. **Still open:** after 23 hours nobody can send it again (G-COM-005-9). **Before live keys:** an owner looks at the rule again.

### G-HO-013-H5-1 A raise the card provider keeps declining has no other way (lead item; raised by FIX-HO-013 H-5). **Blocks live keys.**

Dana approves a new total of $185.50 while her card holds $125.00. Her card has no room for more, so the provider declines the raise. **Now:** the page says so plainly, and she can try again on the same card or ask support. She cannot use another card: the held payment stays the one live payment of the job, and nothing moves the job to a new one. The charge stays refused (`HOLD_NOT_CURRENT`), so no wrong amount is charged, but the job cannot be paid. **Since 2026-12-29 this is every job with approved extra work that costs more**, because raises are switched off (G-HO-013-H5-2): the page says that nothing confirms the new total, and shows support; staff get an item that the provider did not take the request, one for every press, because the page still offers a button that cannot work now; nobody can charge the old or the new total. **Likely remedy:** release the hold (G-COM-004-1, step 2), then a new payment with another card for the new total. It needs a plan for the time between the two. Owner: the lead.

**Part (i) built, 2026-12-29 (test money only; ADR-0023 RH-11 to RH-15; the paragraph above says what was before).** A new hold for the full new total is asked for, on the same card or on another one, and the old hold is freed once the new one is confirmed. The same way serves a hold that ran out. When every card declines, the old hold stays, a person has an item, and Dana can come back and enter a card later.

**Still open:**

- **Part (ii), the charge of the old total when no card holds the new one:** an owner's rule, the second case of OD-COM-001-01. Not built.
- **Both holds charged:** Fixora never asks for it. Should the provider show it, the first charge is recorded and the second stays with a person: how a second charge of one job is recorded and given back needs an owner's rule. Nothing is paid out or refunded by itself.
- **A replaced hold that was charged, for less than the approved total:** the charge is recorded as a fact and the new hold is freed. Who bears the difference is OD-COM-001-01.
- **A late report about a new hold that was declined:** it is kept with the request, and nobody is told of it by itself.
- **Freeing the earlier hold is asked for once by itself.** After a refusal a person looks (RH-13); one more try by itself is not built. The items that such a case leaves say when nothing is left to do, and a person closes them (OD-W6-25 A).
- **Not seen in the sandbox:** the same card after a hold that the provider ended by itself (seven days). When no card can be read, nothing is sent and a card is entered. The rest is proven on a connected test account.
- **A request for a new hold that was ended as "it never arrived", and several holds reported for it afterwards, one said to be charged:** no command settles it. A person keeps the item, and nothing is charged. Before live keys.
- **Card holds, several for one payment:** pull request #1275 must be on `main` before live keys.
- **The new sentences** wait for approval like the other payment sentences.

**Two states got a way out, 2026-12-29 (test money only):** a replaced hold that is said to be charged, and a new hold that the provider made for another amount than asked. One staff member asks the provider, another confirms (domain document 07, amendment "one of two card holds").

### G-HO-013-H5-2 Whether Stripe raises a hold at all on Fixora's pricing is not confirmed (vendor confirmation; ADR-0021). **Blocks live keys.**

Raising a hold uses Stripe's incremental authorization. Its availability on standard pricing is one of the open written confirmations of ADR-0021 (OD-W6-17), and it can also depend on the card. **Now, without it:** every raise would end as "not held" and every job with approved extra work would run into G-HO-013-H5-1. No money moves wrongly. **To do before live keys:** the written answer, and one raise in the provider's sandbox on a connected test account. Owner: an owner for the answer, the lead for the test.

**Sandbox run of 2026-12-29 (platform account, test money):** the account does not have it, and Stripe then refuses the hold itself when the hold asks for raises, also `if_available`. So no hold asks for them any more, and every raise is refused before any send (`holdRaises` in `PAYMENT_ENVIRONMENTS`, withheld). It is switched on by reviewed code once Stripe has switched the feature on for the accounts that charge; until then see G-HO-013-H5-1.

**Condition for ever switching raises on (2026-12-30; blocks raises, not live keys by itself).** A raise that arrived while its answer and its report were both lost can be told apart from one that never arrived only by the hold itself: the adapter answers "not found" to every read of the raise. It cannot happen while raises are withheld, because no raise is sent. Before `holdRaises` changes in any environment, every case below must be shown in the provider's test mode, on a connected account:

| Case | Do | Must show |
| --- | --- | --- |
| R0 | A hold that asks for raises (`if_available`), on a test card that allows them | Held, and `incremental_authorization.status` is `available` on its charge. Refused, as on 2026-12-29: stop |
| R1 | Raise it, throw the answer away, read the hold | The raise's operation id in the metadata and the new amount, at the first read |
| R2 | The same raise again, with the same key | The first answer again, the same amount |
| R3 | A raise that the card declines | The earlier amount, and the operation id is **not** in the metadata. This case decides: if it is there, the id proves nothing |
| R4 | A second raise with another operation id | Only the second id |
| R5 | The reports of R1 and R3 | R1: `payment_intent.amount_capturable_updated` with the key of the raise |
| R6 | Cancel the raised hold | Cancelled; whether the id stays is written down |

- **The way out, built 2026-12-30 (test money; `pending-end.integration.test.ts`). No case of the table above has been shown yet, so raises stay withheld.** A read of a raise by its hold and its operation id. Its id with the amount asked for: it arrived, and it is settled as a lost first hold is. Its id with another amount: a person looks. Another id, or none, with a changed amount: not proven. The earlier amount without its id: two people end it, as today. A hold that is gone: as today.
- **Limits in the provider's documentation (read 2026-12-30).** At most 10 raise attempts per hold, declined ones included. Each raise at most 500 USD, or 500%, above the amount held before, whichever is higher. The feature belongs to interchange-plus pricing; with standard pricing it must be asked for. Fixora has no rule for the two limits yet; it needs one before raises are switched on.
- **What holds it closed:** `environments.test.ts` fails when an environment has raises switched on while a case of `adjustAuthorization` is still in `unproven-cases.json`. It does not check R0 to R6 or the way out; whoever switches raises on shows both in that pull request.

### G-COM-005-10 A refused second-person attempt is not audited (lead item; raised by the review of #744)

Someone who closed a dispute item and then tries to release or retry that payout is refused with `SECOND_PERSON_NEEDED`. The attempt leaves no audit row. **Now:** the refusal is safe; only the trace is missing. **Remedy:** an audit row for the refused attempt, written outside the refused transaction. **Deadline:** before real money. Owner: the lead.

**Built 2027-01-01, in force once its pull request is merged** (`docs/implementation/G-COM-005-10-refused-second-person-plan.md`). When `SECOND_PERSON_NEEDED`, `PAYEE_SET_UP_BY_YOU` or `PAYOUT_SENT_BY_YOU` refuses somebody, an audit row says who, when, on what and which rule. The refusals are unchanged.

### G-COM-005-11 What a declined capture does at the provider is not proven (lead item; raised by the declined-charge plan of 2026-12-24; links ADR-0021 SC-8). **Blocks live keys.**

The provider's public documentation does not say what a refused capture answers, what happens to the hold, or whether it can be charged again. The mapping is tested only with examples written by hand from the provider's error format; none was seen from the provider. **Run in the provider's sandbox, on a connected test account, before live keys:**

1. Hold an amount with a test card whose later capture is refused. If the provider offers no such card, ask the vendor in writing and record the answer in the evidence table.
2. Capture it. Record the HTTP status, the error's `type` and `code`, and whether the error names the same PaymentIntent. Expected by SC-8: 402, `card_error`, the same id.
3. Read the PaymentIntent. Record its `status` and `amount_capturable`.
4. Capture again with a new idempotency key. Record the answer: charged, refused the same way, or `payment_intent_unexpected_state`.
5. List the account's events for the PaymentIntent. Record each type, its idempotency key and its order. Fixora's webhook check refuses a `payment_intent.payment_failed` event that carries a capture's key today; if one arrives, ADR-0021 SC-6 needs a row.
6. If step 3 or 4 shows that a refused capture ends the hold, a second try can never work: switch the command off and put the choice back to the owner (another card, or a new hold).

**Remedy to build with the proof (added after the independent review of the declined-charge pull request):** the adapter reads the PaymentIntent's `status` from the error, and a second try is offered only while that status says the hold can still be captured (`requires_capture`). The hand-written example of a refused capture uses `requires_payment_method`, which is an assumption and no evidence. If the sandbox answers that, the hold is gone and a second try on it can never work: the owner's answer then needs another way, such as a new hold. Until then a try on such a hold is refused by the provider and goes to a person.

Owner: the lead, with whoever holds the sandbox access.

### G-COM-005-12 A charge that worked although its attempt reads declined or unknown has no way to be recorded (lead item; raised by the declined-charge plan of 2026-12-24). **Blocks live keys.**

Four cases stop at a person with no command that finishes them. (a) The provider reports a charge for an attempt it had declined, and nobody tried again: the attempt is closed, so `ReconcilePayment` refuses it. (b) The second attempt's answer is unknown and no report of it arrives: the chosen provider's status read finds nothing for a capture (ADR-0021 SC-7), so `READ` settles nothing. This is also what a hold that is gone looks like (`payment_intent_unexpected_state`). (c) A capture the provider rejected for another reason than the card stays `CAPTURE_PENDING`. (d) A capture that was sent more than once and then declined is not proven declined, so it cannot be tried again. **Placeholder (fails closed):** the payment stays `CAPTURE_PENDING`, a person has an item, no further attempt is possible and no payout exists. **Remedy to design:** a staff `READ` of the hold itself that shows a completed or cancelled charge, confirmed by a person, as an amendment to ADR-0019 PC-5 and ADR-0021 SC-7. **Deadline:** before live keys, with G-COM-005-11. Owner: the lead.

**Built 2026-12-24 (its own pull request; test money only):** the remedy above, for a charge the hold shows as made. A staff member asks for the provider's record of the hold, and one staff member confirms it by name (ADR-0019 PC-5, third amendment; ADR-0021 SC-7). It covers all four cases when the money was taken. **Still open before live keys:** the sandbox proof (G-COM-005-11), and a hold shown as cancelled (G-COM-005-14).

**Changed 2026-12-25 (FIX-COM-005 box 4).** Case (c) is solved for test money: a charge that the provider rejected at its only send may be tried again by staff. Cases (a) and (d) stay, and the last item about them can no longer be closed (`REQUEST_STUCK`).

**Changed 2026-12-29 (FIX-COM-005 box 4).** Case (d) is solved for test money when the provider shows the hold still on the card and not charged: one staff member asks, another one confirms it, and the charge can be tried again by a person who did not confirm it (amendment of that day in `docs/04-domains/07-commerce.md`). Still needed before live keys: the sandbox proof (G-COM-005-11).

### G-COM-005-13 What a declined refund does at the provider is not proven, and two outcomes have no command (lead item; raised by the declined-refund plan of 2026-12-24). **Blocks live keys.**

1. **Not proven.** Whether the provider can still pay a refund whose request it declined. Try it in the sandbox: a refused refund, its status later, and every event about it. If it can, sending it again risks paying twice. The provider also lists a refund as pending first and may report its failure later. Such a report is no proof under the rule, so that refund cannot be sent again; whether it should be is part of this check. **The check must also establish which reference Stripe returns with a refusal** (point 5).
2. **A failed refund that was paid after all.** It counts again and a person has an item. No command records it as completed, so the payment's state does not show it.
3. **A new refund that was not sent,** because a report about the first one arrived in between. Its request is closed, it stays `REQUESTED` and kept counting. **Built:** a refund that was never sent no longer counts, so the rest can be refunded (G-COM-002-23, 2026-12-25), and staff can withdraw it with a reason, which also closes its item (`WithdrawUnsentRefund`, 2026-12-24, test money only). The first refund counts again, so nothing is paid twice.
4. **A declined refund while a charge amount differs** (added 2026-12-25, review of #795). While the item of `CheckCaptureAgain` about a charge with another amount is open, the refund cannot be sent again (`RECONCILIATION_ITEM_OPEN`), and staff cannot close that item until the amounts agree (`AMOUNT_DIFFERS`).
5. **An early "paid" report that nothing connects** (added 2026-12-25, review of #795). A report can come before the refund's call has answered and name only the provider's reference. When the decline then names no reference, or another one, nothing connects the two, and the homeowner could be paid twice. **Built 2026-12-29 (test money; recommended option under the standing instruction):** the provider's answer to a refund is no longer taken as proof.
   - A further refund of the payment goes out only after a staff member asked the provider about every earlier one that was sent and is not recorded as paid (`EARLIER_REFUND_NOT_CHECKED`). The provider must show that the request paid nothing, and its list of refunds must agree with Fixora's records.
   - The check must be newer than the last moment at which the provider could still answer, and newer than its latest report of a refund that nothing connects. No waiting time is invented.
   - If the outcome was ever in doubt, another person than the one who checked asks for the refund (`SECOND_PERSON_NEEDED`). A refund whose only request the provider itself declined or rejected needs no second person.
   - The same is asked again just before the refund is sent. A list that does not agree opens an item and stops every further refund until a later one agrees.
   - **What no check can show** is point 1, and it still blocks live keys.
6. **A refund shown as paid whose reference another refund of the payment already holds.** Its confirmation is refused, because one refund at the provider is one refund here. Then nothing records it, its alert stays open, and no other refund of that payment is possible. **Built 2026-12-29 (test money; recommended option under the standing instruction):** money went back once, and it is recorded. One staff member asks the provider, another one confirms that this refund took nothing of its own (`CONFIRM_NOT_TAKEN`). It then no longer counts and can be asked for again.

**Now (fails closed):** in case 4 nothing is refunded again until the amounts agree. Cases 2 and 6 are built.

**Case 2 built 2026-12-24 (its own pull request; test money only):** staff ask for the provider's record of the refund, and one staff member confirms it by name (ADR-0019 PC-5, second amendment). A refund that was replaced meanwhile counts again as soon as the record shows it as paid, and the new one is not sent.

### G-COM-005-14 A payment whose hold was cancelled at the provider waits for its charge for good (lead item; split from G-COM-005-12, 2026-12-24). **Built 2026-12-28 for test money.** **A rule for live money stays owed (G-COM-006-1).**

When staff ask about a charge and the provider shows the hold as cancelled, nothing was charged and nothing can be charged on it any more. Fixora keeps that finding and shows it, but no state or command records it. **Placeholder (fails closed):** the payment stays `CAPTURE_PENDING`, its item stays open, another try is refused by the provider and goes to a person, and no payout exists. **Remedy to decide:** a state for a payment whose hold ended before the charge, and what follows (a new hold with the homeowner present, or a person). It belongs with G-COM-006-1, a hold that lapses. **Deadline:** before live keys. Owner: the lead.

**Corrected 2026-12-25 (completion evidence of FIX-COM-005).** Until then the item could be closed by hand, and nothing showed the payment any more. It now stays (`REQUEST_STUCK`). **Still not in sight:** a charge that was declined once, or never sent, whose hold is then more than 7 days old. Its item may be closed (decision S-6 of the FIX-COM-005 plan), another try is refused (`HOLD_LAPSED`), and the payment stays `CAPTURE_PENDING` with nothing that shows it. No money moved. **Recommended:** the same remedy, a payment whose hold ended before the charge ends, and the homeowner enters a card again; until it is built, such an item stays open too.

**Built 2026-12-28 (test money; the recommended option above, under the standing instruction).** When a read shows the hold as cancelled, a person confirms that read and the payment ends as `AUTH_FAILED`; a card may then be entered again. When no charge was ever sent, closing the last item ends the payment once the hold is older than seven days. Until then the last item about a waiting charge stays, also after one decline or when nothing was sent. Nothing ends once anything said that the hold was charged.

### G-COM-005-15 A hold of another amount than asked leaves the payment waiting for good (lead item; raised by the review of FIX-COM-005 box 4, 2026-12-24)

Fixora asks for one amount and the provider holds another. Fixora never uses that hold, so the payment stayed `AUTHORIZATION_PENDING` and the homeowner could not enter a card again. **Built 2026-12-25 (test money only):** once Fixora has read at the provider that this hold is cancelled, a named staff member confirms that read with a reason and the payment ends (ADR-0019 PC-5, fourth amendment). **Still open before live keys:** the sandbox proof that a cancelled hold reads as in the hand-written examples (with G-COM-005-11). **Built 2026-12-29 (test money only):** two different holds for one request, and a hold told of without its name: one person reads the homeowner's whole list of holds, another one confirms that every hold of the request is gone, and the payment ends. While a second hold is reported that names nothing that Fixora knows, one person can no longer end the payment beside it. A raise to another amount needed nothing new: a person looks, and the raise can be asked for again. **Still without a way out, and owed before live keys:** a hold in this homeowner's own list that names no request of Fixora. The payment waits and the item stays. Example: Ben's card shows a second hold that nobody at Fixora asked for. Staff can cancel it at the provider, but Fixora does not end the payment by itself, because nobody can say what that hold was for. The lead decides such a case. The provider's test mode has shown the list with a cancelled hold and one that stands (2026-12-29, `docs/implementation/FIX-COM-006-plan.md`, fourth run); a list of more than one page and a hold that ended by itself were not shown. **Known limits, owed before live keys:** a reported hold that names nothing that Fixora knows does not stop the next card once the payment has ended, because it can belong to anybody (the list of unmatched reports shows it); and such a report, or one of a hold without its name, that is being saved at the very moment of the read can be missed by the confirmation. A second hold that is told of for a request whose first hold was recorded, after its payment ended, is shown only in the list of unmatched reports, by the regular check, and does not stop the next card. While any homeowner's hold is reported that way since the request, one person can no longer end the payment: two people and 23 hours are needed. **No ending yet, and owed before live keys:** a wrong hold that the provider reports as charged (added after the independent review, 2026-12-25). **Placeholder (fails closed):** the payment cannot end and no new card is held for the job, also when the report came after the payment ended; the payment keeps an open item that cannot be closed. Staff tell the commerce lead. **Remedy to design:** how such a charge is settled and recorded. **Built 2026-12-29 (test money only):** two people record it (G-COM-005-16), and it can then be refunded. Owner: the lead.

### G-COM-005-16 A charge or a refund of another amount than asked has no way out (lead item; raised by the completion evidence of FIX-COM-005, 2026-12-25). **Blocks live keys.**

The provider answers a charge or a refund with another amount. Nothing is recorded and a person gets an alert. **Now (fails closed):** the last alert about a charge cannot be closed while the payment waits (`REQUEST_STUCK`, #847), the charge stays `CAPTURE_PENDING` and no payout exists; a refund keeps counting. A refund's alert stays closable on purpose, because an open alert about a refund stops every further refund of the payment. **Known limit of #847 (its review, LOW):** a charge was declined once and its alert is closed; later a report of that charge arrives that matches no attempt. The payment then has no open alert of its own and every further try is refused (`CHARGE_REPORTED`); only the general list of unmatched reports shows it. Nothing is charged twice. The staff list also shows only the 50 oldest open items, so alerts that stay may push newer ones out of sight. **Remedy before live keys:** a rule for what is recorded, then a staff command, and an alert on the payment for such a late report. **Built 2026-12-28 for jobs that ended (test money only):** a hold that was to be freed, a kept hold and a charge that staff decided are recorded with the amount the provider shows, by two people, without a fee and without a payout. **Built 2026-12-29 for work that goes on or was completed, and for a payment that had ended (test money only):** two people record what was charged. What the homeowner authorized is the measure: what is above it is owed back by an ordinary refund, and nothing more is charged by itself. No fee, no share and no payout are recorded. When the homeowner disputes such a charge, what a lost dispute gave back counts as given back, and after a won one the refund is open again. When Fixora could not record the dispute, only a check at the provider settles what the bank gave back. **Still open, blocks live keys:** what the company is paid after such a charge (a named owner decides; until then its pay waits, also after a refund); and a refund of another amount. Owner: the lead.

### G-COM-005-17 A refund the provider refused to take, for another reason than a decline, had no way out (lead item; raised by the review of FIX-COM-005 box 4, 2026-12-24). **Built for test money 2026-12-29; what the provider really shows still needs the sandbox run (checklist Z-63), and that blocks live keys.**

Such a refund moved nothing, but it stayed `REQUESTED`, kept counting, and could not be sent again. **Built 2026-12-24 (test money only):** staff may send it again when it was sent exactly once (`RetryDeclinedRefund`). **Still open before live keys:** a refund that was sent more than once and is then refused or declined, and a refund the provider made for another amount. No command records, repeats or withdraws one. It stays `REQUESTED` and counts in full. While its alert is open, no other refund of the payment is possible; once staff have looked at it and closed the alert, the rest of a refund made for another amount can be refunded. The same holds for a declined refund of a payment whose charged amount Stripe shows differently (G-COM-005-9, `AMOUNT_DIFFERS`). It fails closed: less can be refunded, never more. Owner: the lead.

**The rest built 2026-12-29 (test money; recommended option under the standing instruction).** A refund that the provider made for another amount: one staff member asks the provider, another one confirms the amount it shows, and that amount counts from then on, so the rest can be refunded. One that was sent more than once and then declined: when the provider's whole list of refunds shows nothing that Fixora does not know, two people end it, and it can be asked for again. Nobody types an amount, and more than was charged is never recorded.

### G-COM-005-20 A request whose own answer and the provider's record name different amounts has no way on (lead item; raised by the review of G-COM-005-12, 2026-12-24). **Blocks live keys.**

The provider answered that it paid or charged one amount, and its record later shows another. Nothing can say which is right, so the confirmation is refused (`REPORT_DISAGREES`) for everybody. **Placeholder (fails closed):** the refund stays `REQUESTED` and nothing more of that payment is refunded, or the payment stays `CAPTURE_PENDING` and no payout exists; a person has the item, which shows the difference. **Remedy to design:** a second person establishes the amount at the provider, or the amount is corrected. **Built 2026-12-28 for a charge (test money only):** when the provider's record shows exactly what Fixora asked for, a second person confirms it. **Built 2026-12-29 for a refund (test money only):** the same, also for another amount than asked, when the read has the provider's whole list of refunds. Still open: a charge of another amount while the work goes on or was completed (G-COM-005-16). Owner: the lead.

### G-COM-005-21 Which fee the provider took is not known when a charge was tried twice with different fees (lead item; raised by the review of #888, 2026-12-25). **Blocks live keys.**

Example: a job costs $125.50. The first try carries a fee of $12.55 and is answered "declined", but the card was charged. The fee rule then changes to 20%, and a second try with $25.10 is refused. The hold shows that $125.50 was charged, not by which try. Recording the second fee would pay the contractor $12.55 too little. **Placeholder (fails closed):** nobody can record that charge (`FEES_DIFFER`). The payment stays `CAPTURE_PENDING`, a person keeps the item, the card is not asked again, and no payout exists. **Remedy to build, owed before live keys:** the read also returns the fee the provider really took (Stripe keeps it on the charge as `application_fee_amount`; Fixora reads only the card fee today), and the split is recorded from the request that carried exactly that fee. The sandbox run of G-COM-005-11 shows it first. **Built 2026-12-29 (test money only),** as described. When the record names no fee, or one that no try asked for, it stays refused, also when all tries asked for the same fee. **Changed 2026-12-30 (recommended option under the part-owner's standing instruction, test money only):** such a charge no longer waits for ever. One person asks the provider, another one confirms it, and the charge is recorded as in G-COM-005-16: with no fee, so no payout follows, and the company's pay waits for a named owner's rule. No fee is invented, nothing is sent to the provider, and one person alone is still refused. **Still open before live keys:** the sandbox run, and the rule for the company's pay (G-COM-005-16). Owner: the lead.

### G-COM-005-22 The staff timeline does not show that a refund was withdrawn (lead item; raised by the review of #836, 2026-12-25)

Staff refund $50, Fixora stops it before it is sent, and staff withdraw it. The timeline then shows "refund requested" and no end, because it is built from events and a withdrawal publishes none. The payment page and the audit record do show it, and no amount is wrong. A declined refund that was sent again leaves its first request open in the same way. None of Commerce's 15 event types says it: `REFUND_COMPLETED` would be false. **Remedy, not built:** a new event for a refund that ended without being paid, with its own contract and a line in the timeline (Commerce section 9). Owner: the lead.

### G-COM-005-24 A new card can be charged although the old, wrong hold is reported as charged afterwards (lead item; found and reproduced by the second review of #858, 2026-12-25). **Built 2026-12-28 for test money.**

Example: Fixora asks for a hold of $300 on Ben's card and the provider holds $280. The order that goes wrong:

1. Fixora reads at the provider that the $280 hold is gone, and a staff member confirms it. The first payment ends.
2. Ben enters a card again, and $300 is held for a second payment.
3. Only now the provider reports that the old $280 hold was charged.

The first payment gets an open item, which cannot be closed. But the second payment shows nothing, and charging it is accepted, so Ben can pay $280 and $300 for one job. It needs a provider that contradicts itself: it showed the hold as cancelled and later reports a charge of it. When the report comes before step 2, no new card is held (G-COM-005-15). **Today:** nothing stops the charge. Whoever sees the item on the first payment must look for a second payment of the job. **Remedy, not built:** a charge asks whether a wrong hold of an earlier payment of the same job was reported as charged, and is refused then; the second payment gets an open item too. Owner: the lead.

**Built 2026-12-28 (test money).** Once anything says that the hold of an ended payment of the job was charged, no other card is held and no other hold is charged for that job (`CHARGE_REPORTED`), asked at the button and again in the claim. A charge that was already sent when the news comes cannot be stopped; the item on the ended payment tells a person, also when the report names only the hold. Reports that name only the hold share one open item; a report that names the request of the charge opens its own. A **dispute** that names the hold of an ended payment does the same: it locks that payment, opens the item and refuses the new charge. The last open item of such a payment cannot be closed.

**A report that was wrong: built 2026-12-28 for test money (FIX-COM-005 box 4), as described here.** Before, the homeowner could not pay for the job with any card, and staff had no command to go on. The way out: in `ReconcilePayment`, on the ended payment: a `READ` of the old hold at the provider that is newer than the last such report and shows the hold as ended with nothing charged; then `CONFIRM` of that read by a second person, never the payer or a member of the company, with a reason and an audit row. From then on the reports up to that read no longer count, and any later one counts again. A dispute can never be set aside this way, because only a charge can be disputed. One stored fact says which read settled which reports (migration 0169). Two people are always needed; there is no exception for test surroundings. **Still needed before live keys:** a sandbox proof of what the provider shows for a cancelled hold.

**When the old hold really was charged: built 2026-12-29 (test money only, G-COM-005-16).** Two people record that charge on the ended payment. All of it is owed back, and the newer payment is not charged until all of it was given back.

**The same news about the payment's own hold, before its first charge: built 2026-12-29 (test money only).** The first charge asks for it at the button and again in the claim, and is not sent. Two people settle it as for a kept hold, also while the job goes on, and the homeowner's page no longer says that nothing was charged. A charge that was asked for and not sent stays owed after a false report, and an open item says so. Plan: `docs/implementation/FIX-COM-005-plan.md`, last part.

**An owner decision before live keys:** how a payment ends when a dispute was reported and the provider's record shows no charge. Until it is decided, such a payment waits with staff and nothing is charged.

### G-COM-005-25 A raise, a charge or a refund the provider did not take can be sent again without a time limit (lead item; found and reproduced by the second review of #863, 2026-12-25; older than that pull request). **Built 2026-12-28 for test money.** **The sandbox run stays owed before live keys.**

Example: staff refund $50, and Stripe answers that it did not take the request. The request stays open. Two days later a staff member presses "Send again what the provider did not take", and Fixora sends the same request under the same id. Stripe promises to treat an id as the same request only for 24 hours; after that it may be a new one (ADR-0019, amendment 2026-12-24). **Harm:** none while "not taken" is true. If the first request did arrive after all, the money can move twice.

**Today:** only a person's `READ` (`ReconcilePayment`) sends such a request again; the background job and a repeated key do not. The checks before a send (the job, reports, earlier requests, what may still be refunded) apply, but none looks at the time. The page tells staff to look at the provider first when the first try is older than 24 hours. A payout, a customer record and a company account have a limit: 23 hours from the first claim, checked in the claim by the database's clock. **Remedy, not built:** the same limit for these three requests, and a rule for what ends such a request after it. Owner: the lead.

**Built 2026-12-28 (test money; recommended option under the standing instruction).** A raise, a charge or a refund goes out again for 23 hours after its first claim only, by the database's clock, asked in the claim before every other check. After that nothing is sent: the request is closed, its item stays, and the same `READ` asks the provider's record about a charge or a refund. A refund that ends this way still counts, until two people confirm that it took nothing (G-COM-002-29).

### G-COM-005-27 A new card could be held although a dispute showed that the wrong hold was charged (lead item; found by the join of #826, 2026-12-25). **Built 2026-12-25 for test money.**

Example: Fixora asks for $300, the provider holds $280, and that hold is charged. The homeowner's bank disputes the $280, and only the dispute reaches Fixora. A read then shows the hold as cancelled. Until now staff could end the payment, and the homeowner could enter a card again: two charges for one job were possible.

**Now:** a dispute that names the wrong hold counts as a report that it was charged (G-COM-005-15). The payment cannot end (`CHARGE_REPORTED`), no new card is held for the job, and the last alert about the hold stays open. Recommended option taken under the part-owner's standing instruction; for test money only, looked at again before live keys.

**Still open, before live keys:**

- Built 2026-12-28: a dispute that comes after the payment ended opens an item on that payment at once, and the last one cannot be closed.
- The dispute comes after the new card was sent to the provider, or at the same moment: G-COM-005-24.
- The dispute names no payment of the provider's, only the charge made from it (Stripe's `ch_`): Fixora does not recognise the hold.

Owner: the lead.

### G-COM-005-28 A payout was refused for good after a refund that took nothing (lead item; found at the join of #826, 2026-12-25). **Built 2026-12-28 for test money. Its rest blocks live keys.**

Example: staff refund $50 by mistake and the provider says no. No money went back, and still the contractor's payout could never be released (`REFUND_RECORDED`).

**Now:** the release rule leaves out a refund that provably took nothing, once a person closed the items about it. The refund stays recorded as it is; one that was sent is never withdrawn. A report or a read that says it was paid refuses the payout again, also at the last moment before the send. Recommended option taken under the part-owner's standing instruction; `docs/implementation/G-COM-005-28-plan.md`.

**Still open, before live keys:**

- A refund the provider could not be reached for, that is unclear, or that was sent more than once still stops the payout, until two people confirm that it took nothing (G-COM-002-29). **The same for a refund that was tried and not taken, on a payment that became disputed,** when the provider could not be reached.
- What the contractor's share is after a refund that was paid has no answer yet (OD-W6-06). A refund that was paid while the dispute was being reported stays in the way on purpose.
- A report that the refund was paid, received after the payout was sent, stops nothing. A person gets an item about it.

Owner: the lead.

### G-COM-005-29 A hold whose answer and report disagree, or whose request id was already used, has no way out (lead item; reproduced in the completion evidence of FIX-COM-005, 2026-12-25). **Built 2026-12-29 for test money. Its rest blocks live keys.**

Example: Fixora asks for a hold of $300 on Ben's card. The provider reports that it holds the money, and its own answer says that the card was declined. Nobody can say which is true. The same happens when, through a defect, the request number already carried another request.

- **Until then (fails closed):** the payment stays `AUTHORIZATION_PENDING`, no new card is taken for the job (`COMMERCE_LIVE_PAYMENT_EXISTS`), and nothing can be charged.
- **Found and corrected 2026-12-25:** the item could be closed by hand, and then no list showed the payment. The last one now stays (`REQUEST_STUCK`), also for a charge that nothing proves took no money.
- **Built 2026-12-29 (test money).** One person asks the provider, and another one confirms what it showed. When the hold is gone, the payment ends and Ben enters a card again. The same when the request number had carried another request and the provider has no hold under it. A charge whose number was used is settled on the payment's own hold. Recommended option taken under the part-owner's standing instruction; `docs/implementation/FIX-COM-005-plan.md`, last part.
- **Two different holds are named, or a conflict names no hold:** two people can end it since 2026-12-29 (G-COM-005-15).
- **Still without a command:** the number was used for a request of another kind; the named hold is a valid one of another homeowner; a hold that only a search finds; two cases of a charge whose number was used. The plan names them. **For the owner:** when the other request's hold was charged, who gets the money back. In all of them the money stays blocked and the alert stays open. **Deadline:** before live keys. Owner: the lead.

### G-COM-005-32 A payout that failed cannot be paid again when Stripe's report beat its answer to the repeat (lead item; found and reproduced by the last review of #869, 2026-12-25). **Built 2026-12-28 for test money.**

Ana releases $400 and Stripe is too busy. Ben sends the same request again. Stripe's report "payout X was made" arrives first, and then its answer to Ben's request, "payout X is pending", which agrees. Later Stripe reports that payout X failed. **Nobody can pay the $400:** retry refuses for good (`EARLIER_REQUEST_UNDECIDED`), although every attempt answered and X failed. Had the answer come before the report, the same payout could be retried.

**Why it refuses.** The report settles the request while the repeat is out, so the answer is only kept beside it. Fixora then uses its strict rule, where an own answer that says a payout was made refuses a new one (G-COM-005-19). It fails closed, and `main` refused it before that rule too: nothing is paid twice, the contractor waits. **This order of events is ordinary, not rare.** **The same order for a request sent once (reproduced 2026-12-27):** the retry works there, but when that retry is refused or withheld, "start again" refuses for good, because the answer that came second is only kept beside the request. **Remedy, not built:** use the strict rule only when the last kept answer is a "no", or the command named under G-COM-005-19, which reads the payout at Stripe. **Deadline:** before live keys. Owner: the lead.

**Built 2026-12-28 (test money).** The strict rule holds only when the last kept answer is a "no". After a last "pending" or "succeeded" the request is judged as any other: every attempt answered, and every payout that was made failed. The same for a request sent once, when staff start the payout again.

### G-COM-005-33 A card hold could be made for a price that the page did not show (lead item; found by reading and proven by a test, 2026-12-29). **Built 2026-12-29 for test money.**

Example: Ben has the payment page open with $125. In another tab he approves extra work, and the new total is $150. On the first page he presses the button. The request named the payment and its version. Approving extra work does not change the payment, so Fixora held $150 although that page still said $125.

**Now:** asking for a hold, and asking to raise it, names the approved scope that the page showed. When another one stands, nothing is held: the page reads again, the buttons wait until the new price is shown, and the person decides again. No amount is sent, as before. Setting up a payment holds nothing and needs no such check. Recommended option taken under the part-owner's standing instruction; looked at again before live keys.

Owner: the lead.

### G-COM-005-34 Disputes of a payment that was partly refunded (lead item; raised by the review of the G-COM-005-16 change, 2026-12-29). **Blocks live keys.**

Area: ordinary payments, a dispute and a refund of the same charge. Test money only today, and no payment provider is composed. **Remedy:** a change of its own, next after the G-COM-005-16 change. The detail goes to the team privately. Owner: the lead. **Built 2026-12-29 (plan O-16, O-17; closed when its pull request merges):** the same rule as for a charge that two people recorded. The proof with the provider's sandbox stays open. **Left open by it, before live keys:** (a) how the item of a payout that a check holds back ends when the bank gave a part back and the rest was refunded (with G-COM-005-6); (b) a dispute that the provider's list never settles: since 2026-12-29 (plan O-19, test money) the part of the charge that is in no dispute can be refunded when the list lacks the dispute; what becomes of the disputed part, and of one that stays open or was never reported, is an owner decision (with G-COM-005-6); (c) what a report alone, without a check, means for the payout (with G-COM-005-4); (d) a check that could not be read to its end, or that a report overtook, is kept only as "not read". If it had shown an unreported dispute or a larger amount, the next check does not know that, unless its own list shows it again (raised by the review of 2026-12-29).

### G-COM-005-37 What a refund recorded as paid becomes when it fails at the provider later (lead item; seen in the sandbox run of 2026-12-29). **Blocks live keys.**

**Built 2026-12-29 for test money (its own pull request; `docs/implementation/FIX-COM-005-plan.md`, RF-1 to RF-15).** The report reaches a person and moves nothing. The homeowner reads that a person checks the refund. One staff member asks the provider about exactly that refund, another one confirms that it failed, and then it is owed and can be made again under the existing checks. No other refund of the payment goes out meanwhile. An answer that repeats an old "paid" after the failure was reported is not recorded (seen in the sandbox, 2026-12-29), and two people can end such a refund. **Still open before live keys:** what the real provider does on a connected account (Z-63), and a failure that the provider never reports. Owner: the lead.

### G-COM-005-35 What Fixora learns when a company's bank account changes later (lead item, 2026-12-29)

Not a founder decision yet. The bank account of a company is kept by the payment provider, not by Fixora. **Now:** payouts and setup are off for the real provider. **Remedy:** before they are switched on, decide with the sandbox run what the provider reports about such a change and what a payout then waits for. Beside TM-A-54 and OD-COM-002-06.

### G-COM-005-36 How many card setups and refused cards one person may have (lead item, 2026-12-29)

Waits for the owner: OD-SEC-002-01. **To be counted, per person:** card pages asked for, and cards refused. **The owner sets** for each how many in which time, and what then happens (wait, or a staff member looks). **Now:** no such limit is set, and none is assumed. **Remedy:** count them, with a configured limit, once the numbers are given. Beside TM-A-56.

### G-COM-005-38 Two refunds for different reasons can read as one (lead item; raised by the review of #1150, 2026-12-29)

**Now:** when a refund did not go through and a later one of at least the same amount did not either, the later one counts in the place of the earlier one, because staff mostly ask for the same money again. Staff never said that it was the same. Example: $25 for a late visit and $45 for a broken part are both declined; the pages then say that $45 is owed, not $70. The words no longer say that the refund "was asked for again", and tell staff how to give both. Likewise, a declined refund that was not sent again and turns out to be paid after all counts as if it had been paid at once, also when it comes out late. Never more than the charge is given back, but after such late news too much or too little can read as owed. The same when a part payment fails later (G-COM-005-37): $25 did not go through, $20 of it were paid with another refund and $5 are left, and then the $20 fail too. $45 then read as owed, not $25. **Remedy:** staff say, when they ask for a refund while another one is owed, whether it is in its place or beside it. **Deadline:** settled before live keys. Owner: the lead.

### G-COM-005-39 The order of a refund's reports and checks rests on the database's clock (lead item; raised by the checks of #1150, 2026-12-29). **Built 2026-12-30 for test money.**

Area: refunds and charges, the checks at the provider that people confirm. Whether a report is newer than such a check was decided by comparing two times of the database, and a clock that is set back can put the two in the wrong order. **Built 2026-12-30 (its own pull request; `docs/implementation/FIX-COM-005-plan.md`, EO-1 to EO-10):** a counter of the database gives the order, and in doubt the check is needed again. **Still open before live keys:** the comparisons that stay on a clock are listed there by area, and the lead judges them. **One is named (review of #1290, 2026-12-30):** which of several requests of one payout is the last one goes by the time it was asked for. When the database's clock is set back between two of them, the earlier request counts as the last. **Remedy:** number these requests like everything else, which needs a migration. **Deadline:** before live keys. Owner: the lead.

### G-COM-005-40 A refund that the provider cannot return to the card (lead item; seen in the sandbox run of 2026-12-29). **Blocks live keys.**

Area: refunds, one that the provider does not pay out in the end. The amount stays owed and visible, and an item stays open. **Remedy:** two different people record that it was given back outside the card provider, with the date, the amount and a reference. Fixora moves no money by it, never records more than is owed, and opens an item if the provider reports the refund as paid after all. **Built 2026-12-29 for test money only** (`docs/implementation/FIX-COM-005-plan.md`, RO-1 to RO-16). The page names no way of paying back. **Still open, a question for an owner:** which way is allowed (for example a bank transfer or a check), and who does it. **Also open, engineering:** a refund of which a part was given back another way still counts as a whole when a further refund is checked against the charge. Fixora then refuses more than it must, never less. **The order of two records:** G-COM-005-47. **Deadline:** before live keys. Owner: the lead; the rule is the owner's.

### G-COM-005-41 Fixora's fee stays returned when a refund fails later (lead item; seen in the sandbox run of 2026-12-29). **Blocks live keys.**

Area: Fixora's fee, in the record of a refund. A payout is not too high by it. **Remedy:** record the fee that each refund returned, also after it failed, and show staff what Fixora really kept. **Built 2026-12-30 for test money only** (`docs/implementation/FIX-COM-005-plan.md`, FE-1 to FE-6): staff read the provider's own numbers. The run in the provider's test mode of 2026-12-30 showed them as expected, with a full test key. **Still open:** the same read with a restricted key, and one question for an owner: whether the company gives it back. **Deadline:** before live keys. Owner: the lead.

### G-COM-005-42 A refund that Fixora never asked for, recorded and then really failed, stays in the record (lead item; raised by the review of #1225, 2026-12-29). **Blocks live keys.**

Area: refunds that somebody made by hand at the provider and that two people recorded. **Now:** when such a refund fails later, it no longer counts as money that the customer has back, no further refund goes out, and an item stays open. Nothing takes the record back, so it goes on counting against what can still be refunded, and paying again by hand at the provider does not end it. The payment has no way out until this is built. **Remedy:** two different people take the record back once the provider's list shows that refund as failed (missing from the list is no proof); what it covered is then owed again, once, and it counts against no limit any more. **Deadline:** before live keys, and before box 4 of FIX-COM-005 is ticked. Owner: engineering; no founder value is needed.

**Built 2026-12-30, in force once its pull request is merged** (`TAKE_BACK_FOUND_REFUND`; FR-12 and FR-13 of `docs/implementation/FIX-COM-005-plan.md`): somebody else than whoever looked and whoever recorded it takes the record back. **What is left:** if the provider goes on showing such a refund as paid once more after that, the payment stays held with a person, its item cannot be closed, and no step ends it. Nobody has seen the provider do that; it fails closed.

### G-COM-005-43 The list of waiting pay reads every given-back charge of a company (lead item; raised by the review of #1240, 2026-12-30). **Before live keys.**

For each charge beside another payment, the list asks one by one whether the homeowner really has the money back, and nothing limits how many a company can have. **To build,** once #1225 is on `main`, because it adds to that question: read the given-back state of a whole page in one go. Owner: the lead.

### G-COM-005-44 A card hold, a charge or a release that Stripe answered with "pending" has no way out for staff (lead item; found while G-COM-002-16 was built, 2026-12-30). **Built 2026-12-30 for test money.**

Area: first holds, new holds in place of another, charges and releases of a hold. Stripe normally answers these at once, so "pending" is unusual for a card. **Built (recommended option under the standing instruction):** staff ask Stripe what became of the request, and a person confirms what it shows: the hold was made, there is none, the card was charged, or the hold was freed. Nothing is sent again, and an unclear answer changes nothing. **Still open:** the sandbox run (Z-63), and what ends one that stays "pending" for good (the same owner's question as for G-COM-002-16). Owner of the preparation: the lead.

### G-COM-005-45 More was given back than Fixora can record (lead item; raised by the review of #1246, 2026-12-30). **Before live keys.**

Area: refunds that somebody made at the provider, beside money given back another way. **Now:** a refund that would take everything given back above the charge is not recorded. The found refund stays shown to staff, the customer's total reads too low, and further refunds and the company's payout stay held. When the provider reports a refund that Fixora did ask for as paid, money given back another way is not counted in the limit. **Remedy:** record what the provider really paid, and open an item for the part above the charge, in both cases. Owner of the preparation: the lead.

### G-COM-005-46 A card hold whose answer was lost, and that Stripe shows as cancelled, had no end (lead item; found while G-COM-005-44 was built, 2026-12-30). **Built 2026-12-30 for test money.**

Area: requests for a hold whose answer was lost and of which nothing ever told. Stripe's word "cancelled" was no proof, so nobody could end such a request, and the homeowner could not enter another card for that job. No money moved, and nothing was held. **Built (recommended option under the standing instruction):** a hold that Stripe shows as cancelled, with nothing received, counts as "keeps nothing on the card" in the way out of G-COM-002-16: two staff members, never before 23 hours have passed. No declined card is counted. The read was tried in Stripe's test mode on 2026-12-30: all 9 checks gave the expected result, and again on `47e913387`. Owner of the preparation: the lead.

### G-COM-005-47 Money given back another way, after a refund made by hand was recorded (lead item; raised by the review of #1246, 2026-12-30; part of G-COM-005-40 before). **Before live keys.**

Area: refunds that somebody made at the provider, beside money given back another way. **Before:** when a refund that Fixora never asked for was recorded first and covered what was owed, money that was also given back another way could not be written down, so Fixora believed that less was given back than really was. **Built 2026-12-30 for test money only, in force once its pull request is merged** (`docs/implementation/FIX-COM-005-plan.md`, RO-17 to RO-21): both can be recorded in either order, by two people, and never above the charge. **What is left:** more than the charge is not recorded (G-COM-005-45). Owner: the lead.

### G-COM-005-48 Two holds were named for one request that Stripe answered with "pending", and staff can ask about neither (lead item; raised by the review of #1301, 2026-12-30)

Area: requests for a hold that are still open. **Now:** one hold says nothing about the other, so nothing is settled. No money moves and no second hold is asked for, but the homeowner stays blocked, and staff can only look at Stripe and tell the commerce lead. **Remedy:** offer the step that exists for a request whose answer was lost (each hold is asked about by itself, and two people settle it; ADR-0023 RH-16) for an open one that was answered with "pending" too; for a first hold, the look at all holds of the homeowner. Owner of the preparation: the lead. **Built 2026-12-30 for test money, in force once its pull request is merged** (TH-1 to TH-7 of `docs/implementation/FIX-COM-005-plan.md`). A hold that stands has to be cancelled at Stripe by hand first.

### G-COM-005-51 A request for a hold whose lost answer was found later, with more than one hold named (lead item; raised by the review of #1330, 2026-12-30)

Area: a request for a hold whose lost answer was found later, with more than one hold named. **To be closed before live keys.** Older than G-COM-005-48. Owner of the preparation: the lead. **Built 2026-12-30 for test money, in force once its pull request is merged** (FA-1 to FA-11 of `docs/implementation/FIX-COM-005-plan.md`).

### G-COM-005-59 A new hold that was declined and is reported as made (lead item; found while FIX-COM-005 was closed, 2026-12-30). **Before live keys.**

Area: a new hold in place of an earlier one. **Built 2026-12-30 for test money, in force once its pull request is merged** (DM-1 to DM-3 of `docs/implementation/FIX-COM-005-plan.md`): a report that contradicts the provider's own "declined" gets an alert of its own, and nothing more is held or charged until two people settled it. A first hold, a raise, a charge and a refund had this already. **Still needed:** seen once in the sandbox, where possible. Owner: the lead.

### G-COM-005-60 Another hold is reported under the number of a decided request (lead item; raised by the review of #1344, 2026-12-31). **Before live keys.**

Area: requests for a hold that the provider has answered. **Built 2026-12-31 for test money, in force once its pull request is merged** (DM-4 and DM-5 of `docs/implementation/FIX-COM-005-plan.md`): staff get an alert on the payment at once, and nothing more is held or charged until two people settled it. Before, an item without a payment came days later, and nothing waited for it. **Left, rare:** a report that comes in the moment between the saved answer and its use, when the process stops there, is still told by that later item only. Owner: the lead.

### G-COM-005-49 The order of refund records when the clock is set back (lead item; raised by the review of #1310, 2026-12-30). **Before live keys.**

Area: what is still owed after refunds that failed, beside refunds made by hand. **Now:** the amount is worked out from the times of the records. After the clock was set back, and in rare mixes of several refunds that fail, the amount shown can be wrong. Test money only; Fixora sends nothing by itself, and staff compare with the provider. **Remedy:** the records of one payment get an order that does not depend on the clock, and the rare mixes are worked out again from it, among them refunds made by hand together with refunds that turn out paid after all (`docs/implementation/FIX-COM-005-plan.md`, RO-21). Owner: the lead.

### G-COM-005-50 When a closed refund opens again (lead item; raised by the review of #1310, 2026-12-30). **Before live keys.**

Area: the items of refunds that staff closed. **Now:** whether a closed refund opens again does not always follow what staff said about it. Test money only; Fixora sends nothing by itself, and two people settle money that was given back another way. **Remedy:** part of the change for G-COM-005-49. Owner: the lead.

### G-COM-005-52 An item about the setup of a company's account, when its number had carried another request, is ended by one person (lead item; raised by the review of #1318, 2026-12-30). **Before live keys.**

Area: items about a company's account at the provider. **Now:** one staff member ends such an item, while the same item about a customer record needs two. Test money only. **Remedy:** two people here too, with the steps that a report without a payment already has (`docs/implementation/FIX-COM-005-alerts-plan.md`, section 2). Owner: the lead.

### G-COM-005-53 Who had a part in a request before the two-person rule was deployed (lead item; raised by the review of #1318, 2026-12-30). **Before live keys.**

Area: ending an alert about money by two people. **Now:** who confirmed a request or sent it once more is kept from the first deploy of that rule on; for earlier ones partly only the audit record says so. Test money only. **Remedy:** the version with the rule runs in every process before the first live key is set. Owner: the lead.

### G-COM-005-54 A payout that did not pay was never seen in the provider's list (lead item; raised by the test-mode run for row 17, 2026-12-30). **Before live keys.**

Area: the daily comparison of payouts with the provider's list. **Now:** that a cancelled or failed payout is in the list as one that did not pay is held by prepared answers only. In test mode the provider had paid every test payout before it could be cancelled (2026-12-30). **Remedy:** see it once at the provider, with the check beyond the port suite (`--only=listPayouts`) or by hand, and compare it with what the adapter reads. Owner: the lead.

### G-COM-005-55 One record stands for all companies whose payouts are not compared (lead item; raised by the review of #1338, 2026-12-30). **Before live keys.**

Area: the daily comparison of payouts with the provider's list. **Now:** staff see one record for all companies, and it names none, which is right for privacy. A company that can never be read keeps it open, and a second one that starts to fail does not show. Until then the engineering lead looks with the query in `docs/runbooks/payment-provider-outage.md`. **Remedy:** a second company that fails is told of, still without a name on that page. Owner: the lead.

**Built 2027-01-01, in force once its pull request is merged.** Each company whose payouts were not compared for three days has its own record under Job failures, up to 20. The id of the record says nothing about the company; the engineering lead finds it with the query in the runbook. A record closes when a whole list of its company was read, whatever the others do. With more than 20, one more record says so, and the query shows them all. **Not covered:** a company that is no longer with Fixora and whose list can never be read keeps its record open, and nobody can end it by hand.

### G-COM-005-56 Whose a payout is, when that is not clear (lead item; found while the closing of FIX-COM-005 was prepared, 2026-12-30). **Before live keys.**

Area: payouts, the retry of a payout, and the alerts about both. **Built 2026-12-30 for test money, in force once its pull request is merged** (PN-1 to PN-8 of `docs/implementation/FIX-COM-005-plan.md`): nothing goes out while it is not clear, each payout has one alert, and two people settle it. Owner: the lead.

### G-COM-005-57 The alert that a company's pay waits, for a job that ended (lead item; found while the closing of FIX-COM-005 was prepared, 2026-12-30). **Before live keys.**

Area: pay that waits for an owner's rule (`PAY_WAITS_CHARGE_DIFFERS`). **Built 2026-12-30 for test money, in force once its pull request is merged** (PN-9 of the same plan). Owner: the lead.

### G-COM-005-58 A way out when the provider's data changes after two people have settled a payout (lead item; raised by the review of row 4, 2026-12-30). **Before live keys.**

Area: payouts, and how staff settle whose a payout is. **Now:** when a report contradicts what two people confirmed, nothing more is sent for the payouts concerned and their alert stays open; staff cannot end it themselves and tell the commerce lead. The same when the report came first and two people then confirm, for another payout, that it failed. The first order is held by a test. The same for a payout whose own answer named a payout that two people then found to be another one's. **Remedy:** a rule for how two people end it, without a way to pay twice. Owner: the lead.

### G-COM-005-61 The checks of payouts read whole tables (lead item; raised by the review of pull request #1349, 2026-12-31). **Before live keys.**

Area: the speed of the regular check of payouts. **Now:** the list of that check takes about 2 seconds at 20,000 payouts, and each question whose a payout is reads the provider's reports and the kept answers once from end to end (about 4 milliseconds at 20,000 payouts and 40,000 reports). Enough for test money. **Remedy:** an index on `commerce.provider_events (provider, provider_object_reference)` and one on `platform.payment_call_answers (provider_reference)`, and the list measured again. Owner: the lead.

### G-COM-005-63 The apps cannot say "not done, try again" (lead item; raised by the plan review of G-COM-005-62, 2027-01-01). Engineering, not blocking.

Area: what a person reads when the server answers that something was rolled back. **Now:** the apps count every answer of the kind "server failed" as one that may have been carried out, and say that it could not be confirmed. That is the safe side, because an earlier try with the same key may have gone through. **Remedy:** the server says for such an end that this try wrote nothing, and the app says "not done, try again" only when no earlier try of the same request is unclear. Nothing changes in what is sent or written. Owner: engineering.

### G-COM-006-1 A card hold that lapses before capture has no fact and no rule (lead item, with OD-W6-03 and OD-W6-17; raised by the FIX-COM-006 Part 2 plan, P2-D15)

Not a founder decision by itself. Under OD-W6-03 the card is held at on-site scope confirmation and a named staff member captures later; Stripe's card-not-present holds are valid for 7 days (evidence table criterion 2), after which Stripe cancels the PaymentIntent (`payment_intent.canceled`). The port has no subject for a released or lapsed hold, and Commerce has no rule for it (ADR-0021 SC-6, "not mapped yet"). **Placeholder (fails closed):** a hold that lapses creates no fact; a capture attempted on a lapsed hold is refused by Stripe and answered as the port maps it (ADR-0021 SC-8), never as success; every such refusal reaches a person through a reconciliation item (OD-W6-25 A); nothing re-authorizes on its own. **Remedy:** a port subject or outcome for a released hold, a Commerce rule for what follows (re-authorize with the homeowner present, or a person), and the event mapped, decided with Commerce before any environment composes the provider. Owner: the lead.

**Changed 2026-12-25 (FIX-COM-004 box 11; ADR-0021 amendment of that date).** The endpoint now reads the cancellation event. A hold that a person cancelled on Stripe's dashboard opens one item on its payment, and nothing moves. A hold that Stripe ended by itself is acknowledged only, so this entry stays open for it and for the rule that must follow both. The port also has the subject `AUTHORIZATION_RELEASE` (G-COM-004-1 step 2, built, not merged): it is the report of a release Fixora asked for, by its key, and opens nothing.

**Built 2026-12-31, on its branch (test money; recommended option taken under the part-owner's standing instruction): staff are told.** The worker looks at every hold that stands and is not charged. It tells staff once before the end that the provider names, and once when the hold ended (`HOLD_ENDS_SOON`, `HOLD_LAPSED`; Commerce amendment of that date). The homeowner's page stops saying that money is reserved. The provider's own time takes the place of the seven days. **Placeholder, open for the owners:** staff are told 24 hours before the end (one constant, `HOLD_ENDS_SOON_NOTICE_MS`). **Still open, before live keys:** the rule for what follows a hold that ended, above all when the work was already done. Fixora holds nothing again by itself.

### G-COM-006-2 The webhook receipt-marker window for Stripe (lead item; adopted under the owner's standing rule; raised by ADR-0021 SC-9 and the FIX-COM-006 Part 2 plan, P2-D12)

Not a founder decision; adopted 2026-12-01 by the lead under the owner's standing delegation (2026-11-03), the recommended option, the owner may overrule. FD-14 keeps a webhook receipt marker 30 days only if the provider's redelivery horizon is shorter. Stripe retries automatically for up to three days in live mode; manual resend reaches 15 days from the Dashboard and 30 days from the command line (evidence table criterion 5), so the command-line horizon is not shorter. **Adopted:** `webhook-receipt-marker` is activated at **30 days** by FIX-COM-006 Part 2 (a reviewed registry change citing the evidence table), with the operating rule that **the Stripe command-line resend is not used**; Dashboard resends stay within their 15 days. Commerce's own record of a provider event, unique per provider event id, is the second guard. **Until Part 2 merges:** the class stays deferred (markers keep a null `expires_at`, nothing purged). **Amended 2026-12-02 (Part 2 build):** the class covers every `webhook:*` marker (email and partner webhooks too) and no Stripe receipt exists while every manifest holds `PAYMENT_PROVIDER=unselected`, so the activation moves to the switch-on change that sets `stripe`, before any environment does (FIX-COM-006 plan P2-7). **Built 2026-12-24 (plan section P2-8, on its branch), ahead of the switch-on:** the class now covers payment receipts only (`webhook:payments.*`) and is active at 30 days; email and partner receipts are the new deferred class `other-webhook-receipt-marker`, because FD-14's condition needs their horizons and none is recorded. The operating rule is in `docs/runbooks/payment-webhook-resend.md`. Owner: the lead.

### G-COM-006-3 A verified Stripe event the verifier cannot read exactly reaches no person (lead item, with OD-W6-25; raised by the FIX-COM-006 Part 2 build, plan P2-7; narrowed by its independent review, 2026-12-02)

Not a founder decision. **Acknowledged, not applied (built):** a refund event whose refund is still `pending` (or `requires_action`), `payout.created` with no Fixora key (Stripe's own payout schedule; since 2026-12-25 not a payout reversal, which tells a person), and since 2026-12-25 a hold Stripe ended by itself, are answered 2xx with the receipt marked, no business record and no state change, and logged by event type and id only; a 400 on every redelivery would have Stripe retry for about three days and could disable the endpoint, which would also stop capture, refund and dispute events. The final status of a refund and a scheduled payout's `payout.paid` or `payout.failed` arrive as their own events. **Still refused (`WEBHOOK_PAYLOAD_INVALID`, open):** a signed, current-version event of a subscribed type that cannot be read exactly (an unknown status, a malformed id, an echoed key of another operation). Stripe retries it and then stops; nothing is applied, and the call it is about stays unclear for the bound read or a person (OD-W6-25 A). **Remedy:** a path for such an event to reach a person (a receipt with a held record), decided with Commerce before any environment sets `PAYMENT_PROVIDER=stripe`. Owner: the lead.

**Built 2026-12-29 (on its branch; ADR-0021, amendment "an event that cannot be read reaches a person").** Recommended option taken under the part-owner's standing instruction. An authentic event that cannot be read is answered 2xx. Commerce keeps its id, type and account and tells a person with one item; nothing moves. Every such event is kept and can be read by staff; only the number shown at once is bounded. Everything that is not authentic, of live mode or of another version is refused as before. **Waits for approval:** the text staff read on the item `UNREADABLE_PROVIDER_EVENT`. **Not seen yet:** one arriving at a real endpoint, because none exists.

### G-COM-006-4 The payment rules of an environment go by the `APP_ENV` a service runs with (lead item; raised by the review of #1176, 2026-12-29)

Not a founder decision. `PAYMENT_ENVIRONMENTS` says what each environment may do with the payment provider (ADR-0021 SC-10). A service picks its row by its own `APP_ENV`, so the rule for Production holds as far as that value is right on the running service. **Held today by:** the deployment rules, which refuse a manifest whose `APP_ENV` is not its environment's name, or that selects a payment provider or seals a payment secret in Production. **Remedy, with the first live key:** before a provider is selected in Production, compare the values on the running services with the manifest, as part of the change that opens it. Owner: the lead.

### G-CON-010-1 Who in a contractor company reads the payout report (lead item, with OD-W6-20; raised by the FIX-CON-010 plan, D-2)

Not a founder decision yet. The Contractor App Specification section 17 asks that "financial reports require appropriate role" without naming it, and the company has two partner roles only (`contractor_admin`, `technician`). **Now (fails closed):** `contractor.payout-report.read` is held by `contractor_admin` only; the amount shown is each payout's own amount, with no adjustment applied; the answer is all or nothing (amounts and statuses together), and a technician sees only their own jobs' statuses on `/earnings` (FIX-TECH-013). **Open:** whether an office or finance role should read the report, and whether a member without it should see statuses without amounts; either is a role or permission change (a migration, ADR-0012 R17) and a product decision. Owner: the lead, the founder if a new role is wanted.

### G-CON-010-2 The payout report's export is logged by the client only (lead item; raised by the FIX-CON-010 plan, D-12)

Not a founder decision. The specification asks that "download/export actions should be logged where appropriate" (section 17). **Now:** the CSV is built in the browser from the current answer; the client reports `payout_report_exported` (name only) and the server's read is not audited (no partner read is). **Remedy, if the lead wants a server record:** an audit row per `listContractorPayouts` read (the FIX-PLAT-009 staff-read pattern), or a server export route that audits; neither changes what the company sees. Owner: the lead.

### G-CON-010-3 A company does not see that Fixora is checking a payout (lead item; allowed by a part-owner 2026-12-30)

Decided, not built. A part-owner allowed that a company sees, yes or no, that Fixora has one of its payouts, so that it does not go on by itself (`docs/01-business/founder-decisions/owner-decision-2026-12-30-company-payout-lists.md`, third item: `payouts[].with_fixora`). **Now:** the page shows the payout's state only, also while a person at Fixora has it. **Remedy:** the field in `listContractorPayoutsV2`, a sentence on the page and in the file, and the tests, in a change of its own with a HIGH review; never why, and no amount. It stays open after FIX-CON-010 is DONE: no criterion asks for it. The same mark for a technician is not covered by that answer. Owner: the lead.

### G-HO-013-1 No homeowner screen raises the card hold after extra work is approved (lead item; raised 2026-12-25 by the FIX-VS-007 plan, P-2; first noted as H-5 of the FIX-HO-013 plan)

Not a founder decision: OD-W6-03 already says that the hold rises on approved extra work. **Now:** `AdjustAuthorization` has a route, only the payer may call it, and the homeowner application never sends it; its source scan forbids it. **Effect (fails closed):** after an approved change the hold keeps the earlier price, the charge for the new price is refused, and a person has to help. **Remedy:** the homeowner raises the hold on a screen, under FIX-HO-013. It is being built as H-5 of that plan (#868). Needed for FIX-VS-007 Part 2 (box 2, the scope change in the browser). An approved price equal to or below the hold stays OD-COM-003-02. Owner: the lead. **Built 2026-12-25** (#868): the payment page asks for the raise. A browser test shows it on Fixora's real server with a scripted card provider (`ho-013-payment-live.spec.ts`).

## 3. Carried from earlier waves (references only; each stays open in its own register)

- **OD-W2-06 (no estimate figures).** Stands for the AI estimate under every option; OD-W6-04 option A would show technician-confirmed prices only.
- **OD-W3-05 and W3-C5 (payment readiness).** `PAYMENT_PENDING` is satisfied by a recorded manual confirmation until Commerce; OD-W6-21 decides whether Wave 6 changes it. The FIX-CON-010 draft still cites OD-W3-05; on approval it takes OD-W6-20 instead (W6-C1).
- **OD-W4-08 (booking terms)** and **OD-W4-10 remainder (cancellation, no-show, unfulfilled requests)**, with counsel: OD-W6-03 and OD-W6-06 build on whatever they decide.
- **OD-W5-04, OD-W5-05, OD-W5-09 and W5-C6.** Wave 5 has no amount; only the request's creator approves; technician completion is the alpha's end state and sign-off is recorded only by a person at the homeowner's instruction; FIX-VS-007 carries the payment-adjustment half of the Phase G gate.
- **FD-05** (contractor classification, bears on the payee), **FD-07** (insurance minimums, bears on claims), **FD-09** (suspension thresholds, bears on complaints), **FD-13** (warranty and insurance advisory language, Wave 7), **FD-14 F-3** (payment, tax and claims retention, OD-W6-14).
- **The counsel package's open returns** (OD-W3-02, 03, 09 values and the rest of the round-14 queue): unchanged by Wave 6.

## 4. Ambiguities in the sources the founder may wish to clarify

- The Commerce specification and business plan sections 9.5 and 9.6 list different payment and payout states; the plan builds the specification's and records any amendment (outline A-1).
- The Phase H exit gate names a "controlled paid pilot", which the wave plan places in Wave 11 (W6-C5, OD-W6-09).
- The deployment specification names `TrustRisk.getPaymentHoldStatus()`, which the Trust & Risk specification does not have (outline A-6).
- The claims row depends on the Commerce events row while Commerce consumes the claims row's events (W6-C2).
- The progress report's dashboard row reads "0 / 11" for Wave 6 and its roadmap table "12"; the catalog has 12.
- Whether memberships belong in Wave 6 at all; no Wave 6 row names them (W6-C7).
