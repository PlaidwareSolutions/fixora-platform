# FIXORA
# Wave 6 Execution Sequence

> **APPROVED.** The founder approved this sequence, the outline, the lane split, the entry gates and the corrections W6-C1 to W6-C8 in full in founder round 18 on 2026-11-23 (`docs/01-business/founder-decisions/founder-round-18.md`), including both new rows: FIX-COM-006 (the payments provider port, W6-C3) and FIX-SVC-006 (the price on the technician-confirmed scope version, W6-C4). The 14 drafts in `docs/requirements/wave-6/` are READY for planning. Approval does not approve any draft's body, and each still needs its plan. **Early start approved for sequences 01 and 02 only** (FIX-COM-001, FIX-COM-003), alongside Wave 5, once the money-representation decision record (OD-W6-23) is drafted and accepted by the founder; Wave 5 keeps priority. Wave 6 moves test money only (OD-W6-09).

**Status:** APPROVED (founder round 18, 2026-11-23). Drafted 2026-11-23.
**Requirements:** the 17 catalog rows of Wave 6: FIX-COM-001 to 006, FIX-SVC-006, FIX-RISK-008, 009 and 011, FIX-HO-013, FIX-TECH-021, FIX-HO-022, FIX-TECH-013, FIX-CON-010, FIX-VS-007, FIX-CON-013.
**Amended 2026-11-26 (founder round 21, `docs/01-business/founder-decisions/founder-round-21.md`):** one row added, FIX-TECH-021 (the technician's price entry), as sequence 12; the former 12 to 14 are now 13 to 15. Approved by the owner's merge of the pull request that made this amendment. Nothing else in the approved order changed.
**Amended 2026-12-02 (owner decision on gap G-P2a-2, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-2-change-price.md`):** one row added, FIX-HO-022 (the price of a scope change on the homeowner's change page), as sequence 13; the former 13 to 15 are now 14 to 16. Nothing else in the approved order changed.
**Amended 2026-12-30 (owner decision of 2026-12-24, `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`, OD-W6-21 option B):** one row added, FIX-CON-013 (a contractor company starts and follows its own payment setup), as sequence 17, last because no row depends on it. Recommended option taken under the part-owner's standing instruction. Nothing else in the approved order changed.
**Wave:** 6 - Commerce
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-6/outline.md`, not the catalog's former dependency column (corrections W6-C1 to W6-C4, applied 2026-11-23). `OD-W6-nn` names a decision of `founder-decisions-needed.md`; it stays unmet in the sequence tooling.

## Purpose

A homeowner authorizes payment for a technician-confirmed scope, an approved scope change adjusts it, the payment is captured under the founder's rule, Fixora records its fee and the payee's amount, the payout is released when eligible, and Fixora reconciles against the provider, with a person resolving what automation cannot. Exit gate (revised roadmap section 14, Phase H): "Controlled paid pilot can complete transaction, refund, scope-change, failed-payment, failed-payout, and reconciliation scenarios." The paid-pilot half needs Production (Wave 11); Wave 6 proves the six scenarios in provider test mode (outline section 6, W6-C5 applied, OD-W6-09 decided).

## Count reconciliation

The catalog has 229 rows (227 before round 18 added FIX-COM-006 and FIX-SVC-006), 14 in Wave 6: FIX-COM-001 to 006 (6), FIX-SVC-006 (1), FIX-RISK-008, 009, 011 (3), FIX-VS-007 (1), FIX-HO-013 (1), FIX-TECH-013 (1), FIX-CON-010 (1). FIX-CON-010 moved in from Wave 3 by W3-C3 (round 8). Since 2026-11-26 (round 21) the catalog has 242 rows, 15 in Wave 6: FIX-TECH-021 (1) was added. Since 2026-12-02 (owner decision on gap G-P2a-2) the catalog has 258 rows, 16 in Wave 6: FIX-HO-022 (1) was added. Since 2026-12-30 it has 272 rows, 17 in Wave 6: FIX-CON-013 (1) was added.

## Entry gates

1. Wave 5 exit gate met (`FIX-VS-006` DONE) before FIX-VS-007 starts, and the Wave 5 rows each Wave 6 row names are DONE (`FIX-SVC-002`, `FIX-SVC-004` and `FIX-SVC-005` before sequence 04; `FIX-SVC-002` before 05; `FIX-SVC-004` before 06 and 07; `FIX-HO-011`, `FIX-HO-012`, `FIX-TECH-012`, `FIX-CON-009` before 11, 13 and 14; `FIX-TECH-008` and `FIX-TECH-009` before 12). **Sequences 01 and 02 may start now, alongside Wave 5 (founder round 18), once the money-representation ADR is accepted; Wave 5 keeps priority.** No other early start is approved.
   **Note 2026-12-25 (FIX-VS-007 Part 1; the text above is kept):** the owner decision of 2026-12-01 (Waves 5 to 11 in parallel lanes, operating model section 13) and the part-owner's standing rule of 2026-12-24 (earliest wave first, work ahead when blocked) let FIX-VS-007 Part 1, the server-side proof in CI, be built now; `FIX-VS-006` waits only for Staging access. This gate stays in force for FIX-VS-007 Part 2 and for its DONE.
2. The founder approves this sequence and the outline (met 2026-11-23, round 18).
3. OD-W6-01, OD-W6-09 and OD-W6-02 decided (met 2026-11-23, round 18); the money-representation ADR (OD-W6-23) accepted before sequence 01 (met 2026-11-24: ADR-0018, accepted by the owner's merge of pull request #396).
4. OD-W6-03 decided before sequence 02 is planned (met, round 18); OD-W6-04 decided (met, round 18), the provider-call ADR (OD-W6-24) accepted and FIX-COM-006 Part 1 DONE before sequence 05 is planned for build; OD-W6-08 decided before sequence 09 (met, round 18); OD-W6-15 and OD-W6-16 decided, or their placeholders accepted, before sequences 06 and 07 are planned for build.
5. A provider chosen from the evidence table (OD-W6-17; process approved in round 18, no provider chosen), its ADR accepted, a test-mode account created at the owner's cue and FIX-COM-006 Part 2 DONE before FIX-VS-007 Part 2.
6. Each requirement's plan approved before it starts.

## Ordered sequence (APPROVED 2026-11-23)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-COM-001` | Commerce: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012, OD-W6-02, OD-W6-23 |
| 02 | `FIX-COM-003` | Commerce: state-machine and invariant enforcement | FIX-COM-001, OD-W6-03 |
| 03 | `FIX-COM-006` | Payments: provider port, scripted fake and webhook ingress (W6-C3) | FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007, OD-W6-17 |
| 04 | `FIX-SVC-006` | Service Execution: price on the technician-confirmed scope version (W6-C4) | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, OD-W6-04, OD-W6-23 |
| 05 | `FIX-COM-002` | Commerce: command/query application layer | FIX-COM-001, FIX-COM-003, FIX-COM-006, FIX-SVC-006, FIX-SVC-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014, OD-W6-04, OD-W6-05, OD-W6-24 |
| 06 | `FIX-RISK-008` | Trust & Risk: complaints | FIX-RISK-002, FIX-RISK-004, FIX-SVC-004, OD-W6-15 |
| 07 | `FIX-RISK-009` | Trust & Risk: claims | FIX-RISK-002, FIX-RISK-004, FIX-RISK-007, FIX-SVC-004, OD-W6-16 |
| 08 | `FIX-COM-004` | Commerce: canonical events and consumers | FIX-COM-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-API-005, FIX-SVC-004, FIX-RISK-009, FIX-RISK-010 |
| 09 | `FIX-COM-005` | Commerce: authorization, policy, audit and failure tests | FIX-COM-002, FIX-COM-004, FIX-ID-005, FIX-RISK-002, OD-W6-08 |
| 10 | `FIX-RISK-011` | Trust & Risk: fraud signals | FIX-RISK-002, FIX-RISK-004, FIX-COM-004, OD-W6-22 |
| 11 | `FIX-HO-013` | Payment authorization/status | FIX-HO-001, FIX-HO-011, FIX-HO-012, FIX-COM-002, FIX-COM-004, FIX-COM-005, FIX-COM-006, FIX-SEC-002, ADR-0013, ADR-0014, OD-W6-18, OD-W6-19 |
| 12 | `FIX-TECH-021` | Technician: price entry on the confirmed scope and on a scope change (round 21) | FIX-TECH-008, FIX-TECH-009, FIX-SVC-006, OD-W6-04, OD-SVC-006-02, OD-W6-12 |
| 13 | `FIX-HO-022` | Homeowner: the price of a scope change on the change page (owner decision 2026-12-02, gap G-P2a-2) | FIX-HO-012, FIX-SVC-006, FIX-TECH-021 |
| 14 | `FIX-TECH-013` | Earnings/payout status | FIX-TECH-001, FIX-TECH-012, FIX-COM-002, FIX-COM-004, FIX-COM-005, OD-W6-02, OD-W6-20 |
| 15 | `FIX-CON-010` | Earnings/payout reporting | FIX-CON-001, FIX-CON-003, FIX-CON-009, FIX-COM-002, FIX-COM-004, FIX-COM-005, OD-W6-20 |
| 16 | `FIX-VS-007` | Payment + payout foundation end-to-end | FIX-COM-001, FIX-COM-002, FIX-COM-003, FIX-COM-004, FIX-COM-005, FIX-COM-006, FIX-SVC-006, FIX-RISK-009, FIX-HO-013, FIX-TECH-013, FIX-TECH-021, FIX-CON-010, FIX-VS-006, OD-W6-08, OD-W6-09, OD-W6-17 |
| 17 | `FIX-CON-013` | Contractor: start and follow the company's payment setup (owner decision 2026-12-24, OD-W6-21 option B) | FIX-CON-001, FIX-CON-011, FIX-COM-002, FIX-COM-006, FIX-OPSW-008, OD-W6-21 |

## Notes on the order

- **Commerce pattern.** FIX-COM-001, 003, 002, 004, 005: the order Waves 3 to 5 used. FIX-COM-001 goes first and alone: it sets the `commerce` layout and the money representation.
- **The two rows added in round 18.** FIX-COM-006 (03) touches `platform/` only and may run beside 02; its Part 1 (port, scripted fake, webhook route with a test verifier) must be DONE before 05 is planned for build, its Part 2 (the chosen provider's adapter) follows OD-W6-17 and precedes FIX-VS-007 Part 2. Its dependency on OD-W6-17 applies to Part 2 only. FIX-SVC-006 (04) is a Service Execution change made by the Service Execution owner, after Wave 5's FIX-SVC-005; Commerce never writes `service` tables. The early-start approval does not extend to 03 or 04.
- **Claims before Commerce events (W6-C2).** FIX-COM-004 consumes `CLAIM_OPENED` and `CLAIM_CLOSED`; FIX-RISK-009 produces them and needs no Commerce fact, so 07 precedes 08. FIX-RISK-008 (06) has no Commerce link and sits beside it. Both may run beside 02 to 05 once Wave 5's FIX-SVC-004 is DONE; the numbering shows dependency order, not a requirement to run serially.
- **FIX-COM-005 before any screen.** The Wave 4 and 5 convention: the test matrix, including duplicate webhooks and unknown provider outcomes, is what makes it safe to put homeowners and technicians on payment endpoints.
- **Fraud signals after Commerce events (10).** FIX-RISK-011 consumes `PAYMENT_CAPTURED`; it may run beside the client lanes.
- **Three client lanes in parallel.** After 09, `apps/homeowner` (11), `apps/technician` (13) and `apps/contractor` (14) are disjoint packages, each with one owner at a time.
- **The row added in round 21 (12).** FIX-TECH-021 needs no Commerce row: it depends on the Wave 5 scope screens and FIX-SVC-006, all DONE, so it may start now beside the Commerce lanes. It is in `apps/technician` with a Service Execution contract change (the price becomes required, OD-SVC-006-02 option B), so it takes the technician lane before 13 and has one owner at a time there. It must be DONE before FIX-VS-007 Part 2, whose browser journey enters a price.
- **Slice last, in two parts.** Part 1 server-side in CI against the scripted fake: the six roadmap scenarios, duplicate and out-of-order webhooks, a provider timeout reconciled to its real outcome, and the scope-change adjustment carried from Wave 5 (W5-C6). Part 2 in browsers on Staging in the chosen provider's test mode, with a forced-failure run that ends in the interim fallback. Part 2 waits for OD-W6-17 and FIX-COM-006 Part 2.
- **No real money.** Under OD-W6-09 (decided) no live key is created; the paid-pilot half of the gate is Wave 11 evidence (W6-C5). A small Operations payment screen is built before any real money moves (OD-W6-08).
- **Not in this wave:** memberships, subscriptions and entitlements (W6-C7); tax calculation (OD-W6-10); receipts and payment notifications (Wave 7); the homeowner sign-off screen (FIX-HO-014, Wave 7); the payment and claim workbenches (FIX-OPSW-008, 009, Wave 8); pricing administration (FIX-MGMT-008, Wave 9); Production (Wave 11).

## What the founder approves

The order above, the lane split, the entry gates and the corrections W6-C1 to W6-C8 of the outline, together with OD-W6-09 (no real money in Wave 6): approved in full 2026-11-23 (round 18). Approval moves the 14 drafts from DRAFT to READY for planning. Approval does not approve any draft's body and does not decide any `OD-W6-nn` value beyond those recorded in round 18.

## What approval does not settle

No requirement has started. Approval chose the money flow at option level (the contractor sells, the payee is the contractor company, OD-W6-02) but chose no provider, fee percentage, refund rule, review window or payout timing, and answers no counsel or CPA question: each stays open with its fail-closed placeholder. The money-representation ADR (OD-W6-23), the provider-call ADR (OD-W6-24) and the provider ADR (OD-W6-17) are drafted after approval and each needs the owner's acceptance; OD-W6-23 gates FIX-COM-001. Each draft needs a plan. Prompts and a manifest may be cut for Wave 6 as each is planned after approval.
