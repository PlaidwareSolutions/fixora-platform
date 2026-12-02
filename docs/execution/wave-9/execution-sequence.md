# FIXORA

# Wave 9 Execution Sequence

> **Approved by the owner, founder round 27 (2026-11-28).** The order, the lanes, the start timing, the entry gates and the corrections W9-C1 to W9-C13, with the four new rows FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007 and FIX-ENG-008, are approved (OD-W9-01 A, OD-W9-02 A, OD-W9-19 A; `docs/01-business/founder-decisions/founder-round-27.md` on branch `docs/founder-round-23`). The catalog edit and the four new rows' requirement files land in the same change; the 14 drafts in `docs/requirements/wave-9/` and the four new rows' drafts are READY for planning, and the FIX-MGMT-010 and 011 drafts (moved here by pull request #447, merged) follow the same rule. Approval does not approve any draft's body; each still needs its plan.

**Status:** Approved by the owner, founder round 27 (2026-11-28). Drafted 2026-11-27.
**Requirements:** 16 catalog rows once the recorded moves land (`docs/execution/wave-9/outline.md` sections 2 and 2.7): the catalog's 15 (FIX-GROW-001 to 005, FIX-INT-001 to 005, FIX-MGMT-006 to 009, FIX-VS-011), plus FIX-MGMT-010 and FIX-MGMT-011 (moved here by W8-C9 and W8-C10, approved in founder round 23), less FIX-MGMT-009 (moved to Wave 10 by founder round 24). The four new rows FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007 and FIX-ENG-008 (corrections W9-C4 to W9-C7, approved in round 27) and the follow-up FIX-GROW-004 Part B are listed in their own table below with their positions and without a sequence number, so 01 to 16 keep their numbers (the Wave 8 convention). Their drafts are in `docs/requirements/wave-9/`, moved there with the catalog change. The FIX-MGMT-010 and 011 drafts were moved by pull request #447 (merged) to `docs/requirements/wave-9/`.
**Wave:** 9 - Growth + Intelligence
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph, the code on `main` and `docs/execution/wave-9/outline.md`, not the catalog's old dependency column (corrections W9-C1 to W9-C3, approved in round 27 and applied to the catalog as FIX identifiers; ADRs, decisions and the named follow-up stay here). Wave 8 rows named here were approved in founder round 23 (`docs/01-business/founder-decisions/founder-round-23.md` on branch `docs/founder-round-23`) and are drafts on pull request #447, not on `main`; round 24 (`founder-round-24.md`, same branch) moved FIX-MGMT-009 to Wave 10, and round 27 (`founder-round-27.md`, same branch) approved this sequence.

## Purpose

Fixora can run one governed, consent-checked lifecycle campaign end to end, Growth deciding who, why and when and Engagement deciding how, with every recipient rechecked immediately before the send, failures isolated from service operations, and conversions recorded as facts; and Fixora gains a derived, rebuildable analytics layer that never becomes business truth, including the AI evaluation records that keep the AI's prediction, the human review, the technician's finding and the final outcome apart. Exit gate as the outline's section 7 states it; the Phase J measures are carried by W9-C11.

## Count reconciliation

The catalog has 242 rows (`docs/06-build/master-requirements-catalog.md`), 15 in Wave 9: FIX-GROW-001 to 005 (5), FIX-INT-001 to 005 (5), FIX-MGMT-006 to 009 (4), FIX-VS-011 (1). The progress report agrees (Wave 9, 0 / 15). Founder round 23 moved FIX-MGMT-010 and 011 here and founder round 24 moved FIX-MGMT-009 to Wave 10: 15 + 2 - 1 = 16 catalog rows, numbered 01 to 16 below. With the four new rows (round 27), Wave 9 holds 16 + 4 = 20. FIX-MGMT-008 stays in the count (W9-C9). Pull request #447 (merged 2026-11-28) moved FIX-MGMT-010 and 011 here; on this branch the catalog goes from 248 to 252 and Wave 9 from 17 to 21, and FIX-MGMT-009 leaves with pull request #473 (Wave 9 then 20). With every pending package merged the catalog holds 242 + 6 (round 23's new Wave 8 rows) + 1 (FIX-ECO-006, round 24) + 4 (this package) + 1 (FIX-PROD-008, round 28) = 254.

## Entry gates

1. ~~The founder approves this sequence and the outline (OD-W9-01, question 1).~~ **Met: OD-W9-01 A, founder round 27 (2026-11-28).**
2. ~~Start timing (OD-W9-02, folded into question 1).~~ **Met: A, founder round 27 (2026-11-28).** Lanes A, B, B' and C (group 1) start beside Waves 5 to 8 inside the shared slot limit the lead sessions run, those waves keeping priority when both are ready.
3. Each requirement's plan approved before it starts.
4. Per-row decisions, as answered in founder round 27 (2026-11-28): OD-W9-06 (role: `platform_admin` only, lead-adopted; a second staff member approves each campaign send) and OD-W9-07 (the closed allowlist: open service region, marketing consent, communication preference, equipment type and past service) for sequence 03; OD-W9-12 and OD-W9-13 (adopted A) for sequence 06; OD-W9-14 A (consenting homeowners only, no video or audio) for sequence 08; OD-W9-18 A with a second staff member for FIX-PLAT-010 and sequence 13; OD-W9-17 (the owner approves each model version switch; a second staff member each prompt or rule change) for FIX-DIAG-011 and sequence 14; OD-W9-19 A for sequence 15; OD-W9-04 (i), the seasonal maintenance reminder, for sequence 16; OD-W9-03 C with OD-W9-08 A (in-app and email, information only, consenting homeowners only) for FIX-ENG-007 and sequence 16; OD-W9-09 B (a share link, no reward) for FIX-ENG-008. **Still gating (fail-closed):** the minimum group size of OD-W9-15 before sequence 06, 12 or 14 shows any count; counsel's purpose-limitation answer before a segment uses equipment type or past service (sequence 03); counsel's yes before evaluation records are kept de-identified after a withdrawal (sequence 08; until then a withdrawal deletes them); a price list before sequence 15; OD-W9-05 and OD-W9-23 (deferred), counsel's answers to the marketing-and-analytics annex (OD-W9-22) and, for email, the Wave 7 provider choice (OD-W7-15) before sequence 16 or FIX-ENG-007 sends to anyone but test addresses; the referral reward, a later money decision, before FIX-ENG-008 qualifies anything. OD-W9-10 (deferred) is not a send gate: its placeholder records facts only. OD-W9-11, 12, 13, 16, 18 (except the second person), 20, 24, 25 and 26 are adopted at the recommended option.

## Ordered sequence (approved, founder round 27 (2026-11-28))

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-GROW-001` | Growth & Demand Orchestration: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-GROW-003` | Growth & Demand Orchestration: state-machine and invariant enforcement | FIX-GROW-001 |
| 03 | `FIX-GROW-002` | Growth & Demand Orchestration: command/query application layer | FIX-GROW-001, FIX-GROW-003, FIX-ID-002, FIX-ID-005, FIX-HOME-002, FIX-HOME-006, FIX-RISK-002, FIX-PLAT-006, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014, OD-W9-06, OD-W9-07 |
| 04 | `FIX-INT-001` | Intelligence Platform: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 |
| 05 | `FIX-INT-003` | Intelligence Platform: state-machine and invariant enforcement | FIX-INT-001 |
| 06 | `FIX-INT-002` | Intelligence Platform: command/query application layer | FIX-INT-001, FIX-INT-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012, OD-W9-12, OD-W9-13, OD-W9-15 |
| 07 | `FIX-GROW-004` | Growth & Demand Orchestration: canonical events and consumers (Part A; Part B is the follow-up below) | FIX-GROW-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-SVC-004, FIX-ENG-004 |
| 08 | `FIX-INT-004` | Intelligence Platform: canonical events and consumers | FIX-INT-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-002, FIX-ID-004, FIX-DIAG-004, FIX-SUP-004, FIX-FUL-004, FIX-SVC-004, FIX-ENG-004, FIX-GROW-004, OD-W9-14 |
| 09 | `FIX-GROW-005` | Growth & Demand Orchestration: authorization, policy, audit and failure tests | FIX-GROW-002, FIX-GROW-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-003 |
| 10 | `FIX-MGMT-010` | Campaign/growth configuration (moved here, W8-C9, round 23) | FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005, FIX-GROW-002, FIX-GROW-005 |
| 11 | `FIX-INT-005` | Intelligence Platform: authorization, policy, audit and failure tests | FIX-INT-002, FIX-INT-004, FIX-ID-005, FIX-RISK-002 |
| 12 | `FIX-MGMT-011` | Analytics/marketplace-health dashboards (moved here, W8-C10, round 23) | FIX-MGMT-001, FIX-SEC-005, FIX-INT-002, FIX-INT-005, FIX-OBS-003, OD-W9-15 |
| 13 | `FIX-MGMT-006` | Feature flag management | FIX-MGMT-001, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005, FIX-PLAT-007, FIX-PLAT-010, OD-W9-18 |
| 14 | `FIX-MGMT-007` | AI/model rollout management | FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005, FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-INT-002, FIX-INT-004, FIX-INT-006, ADR-0016, OD-W9-17 |
| 15 | `FIX-MGMT-008` | Pricing/configuration administration (held until a price list exists, W9-C9) | FIX-MGMT-001, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-014, FIX-SEC-005, OD-W9-19 |
| 16 | `FIX-VS-011` | Lifecycle growth campaign | FIX-GROW-001, FIX-GROW-002, FIX-GROW-003, FIX-GROW-004, FIX-GROW-004 Part B, FIX-GROW-005, FIX-ENG-005, FIX-ENG-006, FIX-ENG-007, FIX-ID-008, FIX-HO-017, FIX-MGMT-010, OD-W9-03, OD-W9-04, OD-W9-05, OD-W9-22, OD-W9-23, OD-W7-15 |

### The four new rows and the named follow-up (approved, founder round 27 (2026-11-28); unnumbered so 01 to 16 keep their numbers)

| Position | Requirement | Title | Dependencies (real) |
| --- | --- | --- | --- |
| before 13 | FIX-PLAT-010 (approved, W9-C4) | Feature flag store and governed write path | FIX-PLAT-007, FIX-DATA-002, FIX-DATA-003, FIX-SEC-003, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0012, ADR-0014, OD-W9-18 |
| before 14 | FIX-DIAG-011 (approved, W9-C5) | Diagnosis & AI: version registration and AI rollout record | FIX-DIAG-002, FIX-DIAG-005, FIX-DIAG-007, FIX-ID-005, FIX-SEC-003, ADR-0016, OD-W9-17 |
| before 14 | FIX-DIAG-012 (added 2026-12-02, gap G-MGMT-007-1) | Diagnosis & AI: AI provider cost record and its staff read | FIX-DIAG-002, FIX-DIAG-005, FIX-DIAG-007, FIX-DIAG-011, FIX-ID-005, FIX-SEC-003, ADR-0016, ADR-0018 |
| before 14 | FIX-INT-006 (added 2026-12-02, gap G-MGMT-007-1) | Intelligence Platform: model evaluation agreement read | FIX-INT-002, FIX-INT-004, FIX-INT-005, FIX-ID-005, OD-W9-14, OD-W9-15 |
| after 07 | FIX-ENG-007 (approved, W9-C6) | Engagement: promotional delivery from Growth | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ENG-006, FIX-ID-002, FIX-ID-008, FIX-HO-017, FIX-GROW-004 Part A; the Customer & Identity `marketing`-topic amendment |
| after FIX-ENG-007 | FIX-GROW-004 Part B (follow-up of sequence 07) | Growth: recipients move to `SENT` or `FAILED` from Engagement's outcome | FIX-GROW-004 Part A, FIX-ENG-007 |
| after 07 | FIX-ENG-008 (approved, W9-C7; OD-W9-09 B) | Engagement: referrals | FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ID-005, FIX-GROW-004; the Customer & Identity sign-up change; OD-W9-09 |

"FIX-GROW-004 Part A" is the row FIX-GROW-004 itself (sequence 07): the row is DONE with Part A, and Part B is a named follow-up, so FIX-ENG-007 depends on FIX-GROW-004 and nothing in FIX-GROW-004 depends on FIX-ENG-007. No row cycle exists once FIX-ENG-007 is a catalog row.

Rows named above and not on `main`: FIX-ENG-006 is Wave 7, READY, and FIX-HO-017 is Wave 7, IN PROGRESS (Part 1 merged, #458) (`docs/requirements/wave-7/`); FIX-ENG-005 (#451) and FIX-ID-008 (#452) are DONE. FIX-MGMT-001, 004, 005, 013, 014 and FIX-SEC-005 are Wave 8, approved in founder round 23 (`docs/execution/wave-8/execution-sequence.md` on pull request #447), not built. FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007 and FIX-ENG-008 are the four new rows (W9-C4 to W9-C7, approved in round 27; catalog rows added in this change).

## Notes on the order

- **Domain pattern.** FIX-GROW-001, 003, 002, 004, 005 and FIX-INT-001, 003, 002, 004, 005: the order Waves 1 to 8 used. FIX-GROW-001 goes first and alone: it sets the `growth` layout. FIX-INT-001 may start as soon as FIX-GROW-001 merges; the two lanes touch disjoint packages (`domains/growth`, `domains/intelligence`).
- **FIX-GROW-004 and its follow-up.** The row (Part A) registers the Growth events and consumes the producers that exist today (`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `WORK_COMPLETED`, and the Identity consent, preference and deletion events by amendment A-2); the named follow-up FIX-GROW-004 Part B moves recipients to `SENT` or `FAILED` from Engagement's outcome once FIX-ENG-007 merges (amendment A-1). FIX-GROW-005's duplicate-delivery battery gains Part B's consumers when Part B lands. `MAINTENANCE_DUE`, `WARRANTY_EXPIRING` and `REVIEW_SUBMITTED` have no producer and their consumers wait (W9-C12).
- **The four new rows.** FIX-PLAT-010 (flag store) and FIX-DIAG-011 (AI versions and rollout) depend only on merged work and start early, before the screens that use them (sequences 13 and 14). FIX-ENG-007 follows FIX-GROW-004 (Part A), FIX-ENG-006, FIX-HO-017 and the Customer & Identity `marketing`-topic amendment. FIX-ENG-008 (referrals, OD-W9-09 B: a share link, no reward built) follows FIX-GROW-004.
- **The safety tests before any screen or slice.** FIX-GROW-005 and FIX-INT-005 before the Management screens and the slice use their routes, the Wave 4 to Wave 8 convention.
- **Management rows wait for the Wave 8 shell.** FIX-MGMT-006, 007, 008, 010 and 011 are built on FIX-MGMT-001 and, for real data, FIX-SEC-005 (Wave 8, round 23); all but FIX-MGMT-011 also use the FIX-MGMT-014 confirmation pattern. They share the `apps/management` owner slot with Wave 8 lane C. FIX-MGMT-010 follows FIX-GROW-005 and FIX-MGMT-011 follows FIX-INT-005 (W9-C10, recorded move).
- **FIX-MGMT-008 is held, FIX-MGMT-009 has left.** FIX-MGMT-008 has nothing to administer today (outline G-7, OD-W9-19); it stays in Wave 9 blocked until a price list exists, because a move needs a destination wave and none has a price list (W9-C9). FIX-MGMT-009 moved to Wave 10 in round 24 (W9-C8, W10-C4); its draft stays in `docs/requirements/wave-9/` until the catalog edit, with no position here.
- **The slice last, in two parts.** Part 1 server-side in CI with real PostgreSQL and Redis; Part 2 browser and Staging with a forced-failure run. The staff steps run through FIX-MGMT-010. Email in Part 2 needs the Wave 7 provider choice (OD-W7-15). Until counsel answers and the founder switches marketing on (OD-W9-03, OD-W9-22), Part 2 uses synthetic homeowners with test addresses and the provider's test mode only, as FIX-VS-010 does for email.
- **No money, no warehouse.** No row builds a discount, credit, price book or fee (outline section 6); no row adds a warehouse, analytics vendor or new database technology (OD-W9-12; Constitution section 31).
- **Not in this wave:** SMS or push marketing (kept out of Wave 9 (proposal), as round 19 did for Wave 7), capacity campaigns tied to economics, forecasts unless OD-W9-16 brings them in, public ratings, partner integrations (Wave 10), Production (Wave 11).

## What the founder approved (founder round 27 (2026-11-28))

The order above, the lane split, the start timing (OD-W9-02), the entry gates and the corrections W9-C1 to W9-C13 of the outline other than W9-C8 and W9-C10 (decided by rounds 24 and 23), including the four new rows. Approval moved the sequenced drafts and the four new rows' drafts from DRAFT to READY for planning.

## What approval does not settle

No requirement has started. Approval does not approve any draft's body, decide any `OD-W9-nn` value beyond those the round records, switch marketing on for real people, choose or change a vendor, authorise spend, approve any wording, or reopen the cross-wave moves W8-C9 and W8-C10 (decided in round 23) or W10-C4 (decided in round 24). Each draft needs its plan.
