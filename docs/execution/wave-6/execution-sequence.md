# FIXORA
# Wave 6 Execution Sequence

> **PROPOSAL: the founder approves the sequence.** Nothing in this file, in `outline.md`, or in the 12 drafts in `docs/requirements/wave-6/` is approved. Until the founder approves, every draft stays DRAFT; on approval the drafts move to READY for planning, as the Wave 3 to Wave 5 drafts did. Approval moves drafts to READY without approving any draft's body, and each still needs its plan.

**Status:** PROPOSED, awaiting owner approval. Drafted 2026-11-23.
**Requirements:** the 12 catalog rows of Wave 6 (outline section 2): FIX-COM-001 to 005, FIX-RISK-008, 009 and 011, FIX-HO-013, FIX-TECH-013, FIX-CON-010, FIX-VS-007.
**Wave:** 6 - Commerce
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-6/outline.md`, not the catalog's dependency column (corrections W6-C1 to W6-C8, proposals). Tokens `W6-C3` and `W6-C4` name proposed rows that do not exist until the founder approves them; `OD-W6-nn` names an open decision; both stay unmet in the sequence tooling until resolved.

## Purpose

A homeowner authorizes payment for a technician-confirmed scope, an approved scope change adjusts it, the payment is captured under the founder's rule, Fixora records its fee and the payee's amount, the payout is released when eligible, and Fixora reconciles against the provider, with a person resolving what automation cannot. Exit gate (revised roadmap section 14, Phase H): "Controlled paid pilot can complete transaction, refund, scope-change, failed-payment, failed-payout, and reconciliation scenarios." The paid-pilot half needs Production (Wave 11); Wave 6 proves the six scenarios in provider test mode (outline section 6, W6-C5, OD-W6-09).

## Count reconciliation

The catalog has 227 rows, 12 in Wave 6: FIX-COM (5), FIX-RISK-008, 009, 011 (3), FIX-VS-007 (1), FIX-HO-013 (1), FIX-TECH-013 (1), FIX-CON-010 (1). FIX-CON-010 moved in from Wave 3 by W3-C3 (round 8).

## Entry gates

1. Wave 5 exit gate met (`FIX-VS-006` DONE) before FIX-VS-007 starts, and the Wave 5 rows each Wave 6 row names are DONE (`FIX-SVC-002` before sequence 03; `FIX-SVC-004` before 04 and 05; `FIX-HO-011`, `FIX-HO-012`, `FIX-TECH-012`, `FIX-CON-009` before 09 to 11). Sequences 01 and 02 need nothing from Wave 5 and may start earlier only on the owner's approval, as FIX-FUL-001 did.
2. The founder approves this sequence and the outline.
3. OD-W6-01 (catalog corrections and specification amendments), OD-W6-09 (no real money in Wave 6), OD-W6-02 (merchant of record, money flow and payee, at option level) decided, and the money-representation ADR (OD-W6-23) accepted, before sequence 01.
4. OD-W6-03 decided before sequence 02 is planned; OD-W6-04 decided, the provider-call ADR (OD-W6-24) accepted and, if approved, the payments port row (W6-C3 Part 1) DONE before sequence 03 is planned for build; OD-W6-08 decided before sequence 07; OD-W6-15 and OD-W6-16 decided, or their placeholders accepted, before sequences 04 and 05 are planned for build.
5. OD-W6-17 decided (provider chosen, ADR accepted, test-mode account created at the owner's cue) and W6-C3 Part 2 DONE before FIX-VS-007 Part 2.
6. Each requirement's plan approved before it starts.

## Ordered sequence (PROPOSED)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-COM-001` | Commerce: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012, OD-W6-02, OD-W6-23 |
| 02 | `FIX-COM-003` | Commerce: state-machine and invariant enforcement | FIX-COM-001, OD-W6-03 |
| 03 | `FIX-COM-002` | Commerce: command/query application layer | FIX-COM-001, FIX-COM-003, FIX-SVC-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014, W6-C3, W6-C4, OD-W6-04, OD-W6-05, OD-W6-24 |
| 04 | `FIX-RISK-008` | Trust & Risk: complaints | FIX-RISK-002, FIX-RISK-004, FIX-SVC-004, OD-W6-15 |
| 05 | `FIX-RISK-009` | Trust & Risk: claims | FIX-RISK-002, FIX-RISK-004, FIX-RISK-007, FIX-SVC-004, OD-W6-16 |
| 06 | `FIX-COM-004` | Commerce: canonical events and consumers | FIX-COM-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-API-005, FIX-SVC-004, FIX-RISK-009, FIX-RISK-010 |
| 07 | `FIX-COM-005` | Commerce: authorization, policy, audit and failure tests | FIX-COM-002, FIX-COM-004, FIX-ID-005, FIX-RISK-002, OD-W6-08 |
| 08 | `FIX-RISK-011` | Trust & Risk: fraud signals | FIX-RISK-002, FIX-RISK-004, FIX-COM-004, OD-W6-22 |
| 09 | `FIX-HO-013` | Payment authorization/status | FIX-HO-001, FIX-HO-011, FIX-HO-012, FIX-COM-002, FIX-COM-004, FIX-COM-005, FIX-SEC-002, ADR-0013, ADR-0014, W6-C3, OD-W6-18, OD-W6-19 |
| 10 | `FIX-TECH-013` | Earnings/payout status | FIX-TECH-001, FIX-TECH-012, FIX-COM-002, FIX-COM-004, FIX-COM-005, OD-W6-02, OD-W6-20 |
| 11 | `FIX-CON-010` | Earnings/payout reporting | FIX-CON-001, FIX-CON-003, FIX-CON-009, FIX-COM-002, FIX-COM-004, FIX-COM-005, OD-W6-20 |
| 12 | `FIX-VS-007` | Payment + payout foundation end-to-end | FIX-COM-001, FIX-COM-002, FIX-COM-003, FIX-COM-004, FIX-COM-005, FIX-RISK-009, FIX-HO-013, FIX-TECH-013, FIX-CON-010, FIX-VS-006, W6-C3, W6-C4, OD-W6-08, OD-W6-09, OD-W6-17 |

## Notes on the order

- **Commerce pattern.** FIX-COM-001, 003, 002, 004, 005: the order Waves 3 to 5 used. FIX-COM-001 goes first and alone: it sets the `commerce` layout and the money representation.
- **Proposed rows slot in without renumbering.** If W6-C3 (the payments port, fake and webhook ingress) is approved, its Part 1 runs beside sequence 02 (it touches `platform/` only) and must be DONE before 03 is planned for build; its Part 2 (the chosen provider's adapter) runs any time after OD-W6-17 and before FIX-VS-007 Part 2. If W6-C4 (price on the scope version, Service Execution) is approved, it runs after Wave 5's FIX-SVC-005 and before 03. Both get ids and drafts on approval; neither is in the table until it is a catalog row.
- **Claims before Commerce events (W6-C2).** FIX-COM-004 consumes `CLAIM_OPENED` and `CLAIM_CLOSED`; FIX-RISK-009 produces them and needs no Commerce fact, so 05 precedes 06. FIX-RISK-008 (04) has no Commerce link and sits beside it. Both may run beside 02 and 03 once Wave 5's FIX-SVC-004 is DONE; the numbering shows dependency order, not a requirement to run serially.
- **FIX-COM-005 before any screen.** The Wave 4 and 5 convention: the test matrix, including duplicate webhooks and unknown provider outcomes, is what makes it safe to put homeowners and technicians on payment endpoints.
- **Fraud signals after Commerce events (08).** FIX-RISK-011 consumes `PAYMENT_CAPTURED`; it may run beside the client lanes.
- **Three client lanes in parallel.** After 07, `apps/homeowner` (09), `apps/technician` (10) and `apps/contractor` (11) are disjoint packages, each with one owner at a time.
- **Slice last, in two parts.** Part 1 server-side in CI against the scripted fake: the six roadmap scenarios, duplicate and out-of-order webhooks, a provider timeout reconciled to its real outcome, and the scope-change adjustment carried from Wave 5 (W5-C6). Part 2 in browsers on Staging in the chosen provider's test mode, with a forced-failure run that ends in the interim fallback. Part 2 waits for OD-W6-17 and W6-C3 Part 2.
- **No real money.** Under OD-W6-09 no live key is created; the paid-pilot half of the gate is Wave 11 evidence (W6-C5).
- **Not in this wave:** memberships, subscriptions and entitlements (W6-C7); tax calculation (OD-W6-10); receipts and payment notifications (Wave 7); the homeowner sign-off screen (FIX-HO-014, Wave 7); the payment and claim workbenches (FIX-OPSW-008, 009, Wave 8); pricing administration (FIX-MGMT-008, Wave 9); Production (Wave 11).

## What the founder approves

The order above, the lane split, the entry gates and the corrections W6-C1 to W6-C8 of the outline, as the round decides each, together with OD-W6-09 (no real money in Wave 6). Approval moves the 12 drafts from DRAFT to READY for planning. Approval does not approve any draft's body and does not decide any `OD-W6-nn` value.

## What approval does not settle

No requirement has started. Approval chooses no merchant of record, provider, price rule, fee, refund rule, review window or payout timing, and answers no counsel or CPA question: each stays open with its fail-closed placeholder. The two proposed rows (W6-C3, W6-C4) exist only once the founder approves them and their ids are assigned. The three ADRs of outline section 10 are drafted after approval and each needs the owner's acceptance. Each draft needs a plan. Prompts and a manifest may be cut for Wave 6 as each is planned after approval.
