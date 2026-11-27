# FIXORA

# Wave 9 Execution Sequence

> **PROPOSED.** This sequence is a proposal for the founder's Wave 9 round (OD-W9-01). Nothing here is approved: not the order, the lanes, the entry gates, the corrections W9-C1 to W9-C13 or the four proposed rows. The 15 drafts in `docs/requirements/wave-9/` are DRAFT and move to READY for planning only when the founder approves this sequence. Approval would not approve any draft's body; each still needs its plan.

**Status:** PROPOSED (drafted 2026-11-27). Not approved.
**Requirements:** the 15 catalog rows of Wave 9 (`docs/execution/wave-9/outline.md` section 2): FIX-GROW-001 to 005, FIX-INT-001 to 005, FIX-MGMT-006 to 009 and FIX-VS-011. The proposed rows FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007 and FIX-ENG-008 (corrections W9-C4 to W9-C7) appear below only as dependencies and in the notes; they get a sequence position only if the founder adds them. Their early drafts are in `docs/execution/wave-9/proposed-rows/` and move to `docs/requirements/wave-9/` with the catalog change.
**Wave:** 9 - Growth + Intelligence
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph, the code on `main` and `docs/execution/wave-9/outline.md`, not the catalog's dependency column (corrections W9-C1 to W9-C3, proposals). Wave 8 rows named here are drafts on branch `docs/wave-8-opening` (Wave 8, proposed), not on `main`.

## Purpose

Fixora can run one governed, consent-checked lifecycle campaign end to end, Growth deciding who, why and when and Engagement deciding how, with every recipient rechecked immediately before the send, failures isolated from service operations, and conversions recorded as facts; and Fixora gains a derived, rebuildable analytics layer that never becomes business truth, including the AI evaluation records that keep the AI's prediction, the human review, the technician's finding and the final outcome apart. Exit gate as the outline's section 7 states it; the Phase J measures are carried by W9-C11.

## Count reconciliation

The catalog has 242 rows (`docs/06-build/master-requirements-catalog.md`), 15 in Wave 9: FIX-GROW-001 to 005 (5), FIX-INT-001 to 005 (5), FIX-MGMT-006 to 009 (4), FIX-VS-011 (1). The progress report agrees (Wave 9, 0 / 15). If the founder approves the outline's corrections, Wave 9 would hold between 16 and 21 rows depending on W9-C7 (referrals), W9-C8 (FIX-MGMT-009 to Wave 10), W9-C9 (FIX-MGMT-008) and W9-C10 (FIX-MGMT-010 and 011 from Wave 8); the outline's section 8 gives each count.

## Entry gates (proposed)

1. The founder approves this sequence and the outline (OD-W9-01).
2. Start timing (OD-W9-02): whether lanes A, B, B' and C may start beside Waves 5 to 8, those waves taking priority when both are ready.
3. Each requirement's plan approved before it starts.
4. Per-row gates: OD-W9-06 and OD-W9-07 before sequence 03 is planned for build; OD-W9-13 and OD-W9-15 before sequence 06; OD-W9-14 before sequence 08 evaluates any case; OD-W9-18 before sequence 11; OD-W9-17 before sequence 12; OD-W9-19 before sequence 13; FIX-ECO-002 and 005 (Wave 10) before sequence 14 unless W9-C8 moves it; OD-W9-03, 04, 05, 10 and the counsel answers of OD-W9-22 before sequence 15 sends to anyone but test addresses. Every other OD-W9 has a fail-closed placeholder and blocks no build.

## Ordered sequence (PROPOSED)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-GROW-001` | Growth & Demand Orchestration: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012, OD-W9-08, OD-W9-21 |
| 02 | `FIX-GROW-003` | Growth & Demand Orchestration: state-machine and invariant enforcement | FIX-GROW-001 |
| 03 | `FIX-GROW-002` | Growth & Demand Orchestration: command/query application layer | FIX-GROW-001, FIX-GROW-003, FIX-ID-002, FIX-ID-005, FIX-HOME-002, FIX-HOME-006, FIX-RISK-002, FIX-PLAT-006, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014, OD-W9-06, OD-W9-07 |
| 04 | `FIX-INT-001` | Intelligence Platform: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012, OD-W9-12, OD-W9-16, OD-W9-21 |
| 05 | `FIX-INT-003` | Intelligence Platform: state-machine and invariant enforcement | FIX-INT-001 |
| 06 | `FIX-INT-002` | Intelligence Platform: command/query application layer | FIX-INT-001, FIX-INT-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012, OD-W9-13, OD-W9-15 |
| 07 | `FIX-GROW-004` | Growth & Demand Orchestration: canonical events and consumers | FIX-GROW-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-SVC-004, FIX-ENG-004, FIX-ENG-007 |
| 08 | `FIX-INT-004` | Intelligence Platform: canonical events and consumers | FIX-INT-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-FUL-004, FIX-SVC-004, FIX-ENG-004, OD-W9-14 |
| 09 | `FIX-GROW-005` | Growth & Demand Orchestration: authorization, policy, audit and failure tests | FIX-GROW-002, FIX-GROW-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-003, OD-W9-24 |
| 10 | `FIX-INT-005` | Intelligence Platform: authorization, policy, audit and failure tests | FIX-INT-002, FIX-INT-004, FIX-ID-005, FIX-RISK-002 |
| 11 | `FIX-MGMT-006` | Feature flag management | FIX-MGMT-001, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005, FIX-PLAT-007, FIX-PLAT-010, OD-W9-18 |
| 12 | `FIX-MGMT-007` | AI/model rollout management | FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005, FIX-DIAG-007, FIX-DIAG-011, FIX-INT-002, FIX-INT-004, ADR-0016, OD-W9-17 |
| 13 | `FIX-MGMT-008` | Pricing/configuration administration | FIX-MGMT-001, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-014, OD-W9-19 |
| 14 | `FIX-MGMT-009` | Partner/integration administration | FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005, FIX-ECO-002, FIX-ECO-005 |
| 15 | `FIX-VS-011` | Lifecycle growth campaign | FIX-GROW-001, FIX-GROW-002, FIX-GROW-003, FIX-GROW-004, FIX-GROW-005, FIX-ENG-005, FIX-ENG-006, FIX-ENG-007, FIX-ID-008, FIX-HO-017, FIX-INT-004, OD-W9-03, OD-W9-04, OD-W9-05, OD-W9-10, OD-W9-22 |

Rows named above and not on `main`: FIX-ENG-005, FIX-ENG-006, FIX-ID-008 and FIX-HO-017 are Wave 7, READY (`docs/requirements/wave-7/`); FIX-MGMT-001, 004, 005, 013, 014 and FIX-SEC-005 are Wave 8, proposed (`docs/execution/wave-8/execution-sequence.md` on `docs/wave-8-opening`); FIX-ECO-002 and 005 are Wave 10; FIX-PLAT-010, FIX-DIAG-011 and FIX-ENG-007 are proposed here (W9-C4 to W9-C6). FIX-GROW-004 lists FIX-ENG-007 because the row is DONE only with Part B; its plan may land Part A first.

## Notes on the order

- **Domain pattern.** FIX-GROW-001, 003, 002, 004, 005 and FIX-INT-001, 003, 002, 004, 005: the order Waves 1 to 8 used. FIX-GROW-001 goes first and alone: it sets the `growth` layout. FIX-INT-001 may start as soon as FIX-GROW-001 merges; the two lanes touch disjoint packages (`domains/growth`, `domains/intelligence`).
- **FIX-GROW-004 in two parts.** Part A registers the Growth events and consumes the producers that exist today (`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `WORK_COMPLETED`, and the Identity consent, preference and deletion events by amendment A-2); Part B moves recipients to `SENT` or `FAILED` from Engagement's outcome once FIX-ENG-007 merges (amendment A-1). `MAINTENANCE_DUE`, `WARRANTY_EXPIRING` and `REVIEW_SUBMITTED` have no producer and their consumers wait (W9-C12).
- **Proposed rows, if added.** FIX-PLAT-010 (flag store) and FIX-DIAG-011 (AI versions and rollout) depend only on merged work and would start early, before the screens that use them (sequences 11 and 12). FIX-ENG-007 would follow FIX-GROW-004 Part A and the Wave 7 email rows. FIX-ENG-008 (referrals) exists only if OD-W9-09 brings referrals in and would follow FIX-GROW-004.
- **The safety tests before any screen or slice.** FIX-GROW-005 and FIX-INT-005 before the Management screens and the slice use their routes, the Wave 4 to Wave 8 convention.
- **Management rows wait for the Wave 8 shell.** FIX-MGMT-006 to 008 are built on FIX-MGMT-001 and the FIX-MGMT-014 confirmation pattern and, for real data, FIX-SEC-005 (Wave 8, proposed). They share the `apps/management` owner slot with Wave 8 lane C. If W8-C9 and W8-C10 (Wave 8 package, pull request #447) are approved, FIX-MGMT-010 follows FIX-GROW-005 and FIX-MGMT-011 follows FIX-INT-005 (W9-C10).
- **FIX-MGMT-008 and FIX-MGMT-009 may leave the wave.** FIX-MGMT-008 has nothing to administer today (outline G-7, OD-W9-19); FIX-MGMT-009 sits on the Ecosystem domain of Wave 10 (W9-C8), and the Wave 10 package proposes the same move (W10-C4; outline section 2.7). They are listed in catalog order so the sequence names every Wave 9 row.
- **The slice last, in two parts.** Part 1 server-side in CI with real PostgreSQL and Redis; Part 2 browser and Staging with a forced-failure run. Until counsel answers and the founder switches marketing on (OD-W9-03, OD-W9-22), Part 2 uses synthetic homeowners with test addresses and the provider's test mode only, as FIX-VS-010 does for email.
- **No money, no warehouse.** No row builds a discount, credit, price book or fee (outline section 6); no row adds a warehouse, analytics vendor or new database technology (OD-W9-12; Constitution section 31).
- **Not in this wave:** SMS or push marketing, capacity campaigns tied to economics, forecasts unless OD-W9-16 brings them in, public ratings, partner integrations (Wave 10), Production (Wave 11).

## What the founder is asked to approve

The order above, the lane split, the start timing (OD-W9-02), the entry gates and the corrections W9-C1 to W9-C13 of the outline, including the proposed rows. Approval would move the 15 drafts (and any added rows' drafts) from DRAFT to READY for planning.

## What approval would not settle

No requirement has started. Approval would not approve any draft's body, decide any `OD-W9-nn` value beyond those the round records, switch marketing on for real people, choose or change a vendor, authorise spend, approve any wording, or decide the cross-wave moves W8-C9 and W8-C10 (the Wave 8 round) or W10-C4 (the Wave 10 round). Each draft needs its plan.
