# FIXORA
# Wave 8 Execution Sequence

> **Approved by the owner, founder round 23 (2026-11-27).** The order, the lanes, the start timing, the entry gates, the proposed exit gate and the corrections W8-C1 to W8-C14 (with the six new rows, and FIX-MGMT-010 and 011 moved to Wave 9) are approved (OD-W8-01 A, OD-W8-02 A, OD-W8-16 A; `docs/01-business/founder-decisions/founder-round-23.md`). The catalog edit (W8-C1 to W8-C12: the real dependencies as FIX identifiers, the six new rows, FIX-MGMT-010 and 011 moved to Wave 9) and the six new rows' requirement files land in the same change as this text; the drafts in `docs/requirements/wave-8/` are READY for planning. The six new rows keep `-` in the Seq column so that sequences 01 to 28 keep their numbers (every draft and gate cites them); their place in the order is the row they stand in, and the progress tooling counts them in Wave 8 from the catalog. Sequences 29 and 30 (FIX-MGMT-010 and 011) left with W8-C9 and W8-C10; their drafts are in `docs/requirements/wave-9/`.

**Status:** Approved by the owner, founder round 23 (2026-11-27). Drafted 2026-11-27.
**Requirements:** the 34 catalog rows of Wave 8: the 28 that stay of the original 30 (outline section 2: FIX-OPS-001 to 005, FIX-VS-009, FIX-OPSW-002 to 004 and 006 to 015, FIX-MGMT-001 to 005 and 012 to 015) and the six new rows of W8-C3 to W8-C8, FIX-SEC-005, FIX-PLAT-009, FIX-ID-009, FIX-SUP-007, FIX-RISK-014 and FIX-SVC-007 (shown below with `-` in the Seq column). FIX-MGMT-010 and 011 moved to Wave 9 (W8-C9, W8-C10) with the catalog edit.
**Wave:** 8 - Operations Hardening
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph, the staff routes in `contracts/generated/api/operations.json` and `docs/execution/wave-8/outline.md`, not the catalog's dependency column (correction W8-C1, approved in founder round 23). No Wave 8 row depends on unmerged Wave 7 work (FIX-ENG-004, the one Wave 7 producer it needs, is DONE); three were planned on Wave 5 or 6 rows, of which two still wait (FIX-OPS-004 Part B on FIX-COM-004, FIX-OPSW-008 on FIX-COM-002, 004 and 005) and FIX-OPSW-009's producers (FIX-RISK-007, 008, 009) are now merged; and the staff-close kind of FIX-OPS-002 and FIX-OPSW-011 waited for the Wave 5 follow-up of OD-SVC-003-02 (outline section 5), which merged as pull request #462.

## Purpose

Every automation failure that needs a person becomes durable operational work and is resolved through the owning domain's operation, audited, by staff and administrators using the Operations and Management applications instead of the audited staff script. Revised roadmap section 4.13: "AUTOMATION FAILED -> OPS CASE -> HUMAN RESOLUTION". The exit gate is proposed in outline section 1 (W8-C13); the roadmap names none for this wave.

## Count reconciliation

The catalog has 242 rows, 30 in Wave 8: FIX-OPS-001 to 005 (5), FIX-VS-009 (1), FIX-OPSW-002 to 004 and 006 to 015 (13), FIX-MGMT-001 to 005 and 010 to 015 (11). W8-C3 to W8-C8 (six new rows) and W8-C9 and W8-C10 (two rows moved to Wave 9) are approved (founder round 23 (2026-11-27)): 34 rows in Wave 8, 17 in Wave 9 and 248 in the catalog, as the catalog edit in this change records. With the Wave 10 package (PR #473, founder round 24: FIX-ECO-006 added, FIX-MGMT-009 moved from Wave 9 to Wave 10) on top: Wave 9 = 16, Wave 10 = 8, catalog = 249; whichever of the two merges second states the combined figures.

## Entry gates

1. ~~The founder approves this sequence, the outline, the catalog corrections and the specification amendments (OD-W8-01).~~ **Met: OD-W8-01 A, founder round 23 (2026-11-27).**
2. ~~Start timing (OD-W8-02, with OD-W8-16).~~ **Met: (b), founder round 23 (2026-11-27).** Group 1 of outline section 5 runs beside Waves 5 to 7 inside the shared slot limit the lead sessions run, those waves keeping priority when both are ready; FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-011 (with FIX-SVC-007) come first as the screens needed before invited users (OD-W8-16 A).
3. Each requirement's plan written and recorded before it starts (the owner removed the per-requirement plan-approval gate on 2026-10-31).
4. Per-row decisions, as answered in founder round 23 (2026-11-27): OD-W8-03 B (`ops_agent` at platform scope beside `platform_admin`, seeded by FIX-ID-009 with the ADR-0012 amendment; OD-0012-3 not now, so sequence 06 admits `platform_admin` only); OD-W8-04 B (a second person for policy version approval and staff role changes; account closure and an eligibility override one person with a reason and a fresh sign-in) and OD-W8-17 A for sequences 03 and 15; OD-W8-06 A for sequences 16 and 17 and FIX-ID-009; OD-W8-08 A for sequences 18 and 22; OD-W8-05 B (age only) for sequence 19; OD-W8-14 A for sequence 04. **Still gating:** the money amount of OD-W8-04 before sequence 26 runs any money action on real money (until it is named, money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule); the waitlist minimum of OD-W8-11 before sequence 08 shows any count; the FD-15 values before sequence 19 shows anything beyond age; OD-W8-09 (deferred) before sequence 08 adds any market creation; OD-W8-13 (owner actions) before any Part 2 Staging run and before rule R-1 can be lifted. OD-W8-15 and OD-W8-17 to 28 are adopted at the recommended option.
5. **Rule R-1 binds every screen.** Any Operations or Management screen may be built, merged and proven on stubs (the FIX-OPSW-005 precedent), but no staff member uses real data in either application before FIX-SEC-005 is merged and its live proof recorded (`apps/operations/README.md`).

## Ordered sequence (approved, founder round 23 (2026-11-27))

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| - | FIX-SEC-005 (approved, W8-C3) | Staff session backend-for-frontend and edge access for both staff applications | FIX-SEC-004, FIX-OPSW-001, FIX-OPSW-005, ADR-0013, ADR-0014, ADR-0015, OD-W8-13, OD-W8-28 |
| 01 | `FIX-OPS-001` | Operations: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012, OD-W8-12 |
| 02 | `FIX-OPS-003` | Operations: state-machine and invariant enforcement | FIX-OPS-001 |
| 03 | `FIX-OPS-002` | Operations: command/query application layer | FIX-OPS-001, FIX-OPS-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, ADR-0014, staff-close kind: OD-SVC-003-02 follow-up (Wave 5), OD-W8-03, OD-W8-04, OD-W8-17 |
| 04 | `FIX-OPS-004` | Operations: canonical events and consumers | FIX-OPS-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-DIAG-004, FIX-FUL-004, FIX-SUP-004, FIX-ENG-004, FIX-COM-004, FIX-RISK-009, OD-W8-05, OD-W8-14, OD-W8-18 |
| 05 | `FIX-OPS-005` | Operations: authorization, policy, audit and failure tests | FIX-OPS-002, FIX-OPS-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-004 |
| 06 | `FIX-MGMT-001` | Privileged authentication/session shell | FIX-OPSW-001, FIX-SEC-002, FIX-SEC-004, FIX-ID-005, ADR-0013, ADR-0014, ADR-0015, live: FIX-SEC-005, OD-W8-28, OD-0012-3 (via OD-W8-03) |
| - | FIX-RISK-014 (approved, W8-C7) | Trust & Risk: staff routes for eligibility blocks, override history, policy version lists and (recommended) the policy preview | FIX-RISK-005, FIX-RISK-010, FIX-RISK-012, FIX-ID-005, ADR-0014, OD-W8-21, OD-W8-24 |
| - | FIX-SUP-007 (approved, W8-C6) | Marketplace Supply: reviewer reads and trade and skill retirement | FIX-SUP-002, FIX-SUP-004, FIX-SUP-006, FIX-DIAG-010, OD-W8-23 |
| 07 | `FIX-MGMT-003` | Trade/service category configuration | FIX-MGMT-001, FIX-SUP-006, FIX-SUP-007, OD-W8-23 |
| 08 | `FIX-MGMT-002` | Market/service-region management | FIX-MGMT-001, FIX-HOME-006, OD-W8-09, OD-W8-11 |
| 09 | `FIX-MGMT-004` | Policy version management | FIX-MGMT-001, FIX-RISK-005, FIX-RISK-014, OD-W8-21 |
| 10 | `FIX-MGMT-005` | Policy validate/activate/retire | FIX-MGMT-004, FIX-RISK-005, ADR-0010, simulation: FIX-RISK-014, OD-W8-21 |
| 11 | `FIX-OPSW-006` | Dispatch exception workbench | FIX-OPSW-001, FIX-FUL-002, FIX-FUL-005, FIX-FUL-007, FIX-FUL-008, FIX-SEC-004, case link: FIX-OPS-002, live: FIX-SEC-005, OD-W8-16 |
| 12 | `FIX-OPSW-007` | Credential review workbench | FIX-OPSW-001, FIX-SUP-002, FIX-SUP-005, FIX-RISK-012, FIX-SEC-004, FIX-SUP-007, FIX-RISK-014, live: FIX-SEC-005, OD-W8-16 |
| 13 | `FIX-OPSW-002` | Queue dashboard | FIX-OPSW-001, FIX-OPS-002, FIX-OPS-004, FIX-OPS-005, OD-W8-15 |
| 14 | `FIX-OPSW-010` | Ops case notes/assignment/escalation | FIX-OPS-002, FIX-OPS-003, FIX-OPS-005, FIX-OPSW-002, OD-W8-03, OD-W8-07 |
| - | FIX-SVC-007 (approved, W8-C8) | Service Execution: staff reads of needs-person records and of refused completions | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-FUL-008 |
| 15 | `FIX-OPSW-011` | Authorized manual actions | FIX-OPS-002, FIX-OPS-005, FIX-OPSW-010, FIX-FUL-008, FIX-SVC-007, ADR-0014, staff-close kind: OD-SVC-003-02 follow-up (Wave 5), OD-W8-04, OD-W8-17, OD-W8-24 |
| 16 | `FIX-OPSW-004` | Customer/property/service timeline | FIX-OPS-004, FIX-OPS-005, FIX-OPSW-010, OD-W8-06, OD-W8-18 |
| - | FIX-ID-009 (approved, W8-C5) | Customer & Identity: staff administration reads and the Wave 8 staff roles | FIX-ID-002, FIX-ID-005, FIX-SEC-004, ADR-0012, OD-W8-03, OD-W8-06 |
| 17 | `FIX-OPSW-003` | Unified operational search | FIX-OPS-002, FIX-OPS-005, FIX-ID-009, OD-W8-06, OD-W8-19 |
| - | FIX-PLAT-009 (approved, W8-C4) | Staff reads of platform records: audit events and job failures | FIX-SEC-003, FIX-EVT-003, FIX-ID-005, OD-W8-08 |
| - | FIX-OPS-006 (added 2026-12-02, gap G-OPS-002-4) | Operations: manual actions with recorded input | FIX-OPS-002, FIX-OPS-003, FIX-OPS-004, FIX-OPS-005, FIX-OPSW-011, FIX-FUL-005, FIX-FUL-008, FIX-SUP-004, FIX-SUP-007, FIX-ENG-004, OD-W8-04, OD-W8-17 |
| 18 | `FIX-OPSW-012` | Audit history UX | FIX-PLAT-009, FIX-OPS-002, FIX-OPSW-011, OD-W8-08 |
| 19 | `FIX-OPSW-013` | SLA-at-risk visibility | FIX-OPS-004, FIX-OPSW-002, OD-W8-05 |
| 20 | `FIX-OPSW-014` | Realtime queue refresh | FIX-API-006, FIX-OPS-004, FIX-OPSW-002, OD-W8-20 |
| 21 | `FIX-MGMT-012` | Access/role administration | FIX-MGMT-001, FIX-ID-009, OD-W8-03 |
| 22 | `FIX-MGMT-013` | Audit/change history | FIX-MGMT-001, FIX-PLAT-009, OD-W8-08 |
| 23 | `FIX-MGMT-014` | Rollback/confirmation UX | FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-005, FIX-MGMT-012, OD-W8-22 |
| 24 | `FIX-VS-009` | Operations exception handling | FIX-OPS-001, FIX-OPS-002, FIX-OPS-003, FIX-OPS-004, FIX-OPS-005, FIX-OPSW-002, FIX-OPSW-006, FIX-OPSW-010, FIX-OPSW-011, FIX-OPS-006, FIX-SEC-005, OD-W8-13, OD-W8-14 |
| 25 | `FIX-OPSW-009` | Complaint/claim workbench | FIX-RISK-007, FIX-RISK-008, FIX-RISK-009, FIX-OPS-004, FIX-OPSW-010, OD-W8-04, OD-W8-06 |
| 26 | `FIX-OPSW-008` | Payment/payout exception workbench | FIX-COM-002, FIX-COM-004, FIX-COM-005, FIX-OPS-004, FIX-OPSW-011, OD-W8-04, OD-W8-17, OD-W8-24 |
| 27 | `FIX-OPSW-015` | Accessibility/security baseline | FIX-OPSW-002, FIX-OPSW-003, FIX-OPSW-004, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-010, FIX-OPSW-011, FIX-OPSW-012, FIX-OPSW-013, FIX-OPSW-014, FIX-SEC-005, FIX-OBS-002, OD-W8-26 |
| 28 | `FIX-MGMT-015` | Privileged security baseline | FIX-MGMT-001, FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-012, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005, FIX-OBS-002, OD-W8-26 |

Rows of other waves named above that are not merged on `main` (checked against the progress report at `main` `b0b6381e`, 2026-11-28 UTC): FIX-COM-002, FIX-COM-004, FIX-COM-005 (Wave 6); FIX-RISK-007 (#448), FIX-RISK-008 (#457) and FIX-RISK-009 (#464) are DONE, and the OD-SVC-003-02 follow-up (the staff close, its list of frozen work orders and the `CANCELLED` edge) merged as pull request #462, so the staff-close kind of sequences 03 and 15 is no longer gated. Every other FIX identifier above is DONE. A `live:` dependency gates staff use of real data (rule R-1), not the build; a `case link:` dependency gates the part of the row that links its work to an `OpsCase`. The six new rows (approved with W8-C3 to W8-C8) appear as dependencies of catalog rows: until each is built and DONE it is an unmet token, so the rows that depend on it cannot finish. FIX-OPS-004 lists FIX-COM-004 and FIX-RISK-009 because the row is DONE only with Part B; its plan may land Part A first. Sequences 29 and 30 (FIX-MGMT-010 and 011) left Wave 8 with the catalog edit (W8-C9 and W8-C10).

## Notes on the order

- **FIX-SEC-005 first (approved, W8-C3; first of the minimal surface, OD-W8-16).** It is the only row whose absence keeps every staff screen offline (rule R-1). It shares no package with lane A, so it runs beside FIX-OPS-001. Its live proof needs the owner's hostname, Cloudflare Access and allow-list actions (OD-W8-13).
- **Operations domain pattern.** FIX-OPS-001, 003, 002, 004, 005: the order Waves 1 to 7 used. FIX-OPS-001 goes first and alone in `domains/operations`.
- **FIX-OPS-004 in two parts.** Part A consumes the events whose producers are merged (`HUMAN_REVIEW_REQUESTED`, `MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `NOTIFICATION_FAILED`, and the further registered signals OD-W8-14 confirms); Part B adds `PAYMENT_CAPTURE_FAILED`, `PAYOUT_FAILED` and `CLAIM_OPENED` when Wave 6 merges their producers. This is what lets lane A run with no Wave 6 dependency.
- **Management early.** FIX-MGMT-001 to 005 sit on routes that exist today (geography, trades, the policy lifecycle of FIX-RISK-005), so lane C can begin as soon as the wave opens and gives the founder the policy screens that every fixture version on Staging needs today (`docs/implementation/FIX-VS-003-plan.md`, line 175). FIX-MGMT-003's retire control waits for FIX-SUP-007; the rest of it does not.
- **Dispatch and credential workbenches before the domain screens.** FIX-OPSW-006's workbench needs only merged Fulfillment routes (its case link needs FIX-OPS-002); FIX-OPSW-007 needs FIX-SUP-007 and FIX-RISK-014. Both replace staff-script legs that every Staging run uses (H-2, H-3) and are the first candidates for the minimal surface before invited users (OD-W8-16). A later part of each links its work to an `OpsCase` once FIX-OPS-002 exists.
- **Queues, cases, then actions.** FIX-OPSW-002, 010, 011: the manual-action screen needs a case to hang on and the closed kinds of OD-W8-17. FIX-SVC-007 lands before FIX-OPSW-011 so that its needs-person and refused-completion lists are case sources. The staff close of a work order whose assignment ended is not built in Wave 8: it is the Wave 5 follow-up of OD-SVC-003-02, and it becomes a manual-action kind of FIX-OPS-002 and FIX-OPSW-011 once merged (no fee or refund consequence: round 21 left that undecided). Its closed list of reasons is asked of the founder by whichever builds the close first.
- **Timeline and search after cases.** Both are projections (invariant 4); they need the consumers of FIX-OPS-004 and the privacy answer OD-W8-06.
- **Audit last among the reads.** FIX-PLAT-009 (approved, W8-C4) gives FIX-OPSW-012 and FIX-MGMT-013 their read; it changes a platform package that every domain writes to, so it waits for a quiet slot.
- **Slice before the Wave 6 workbenches.** FIX-VS-009 proves the exit gate with failures whose producers exist (a matching failure, a credential rejection, a failed notice); it does not wait for Commerce.
- **FIX-OPS-006 before the slice (added 2026-12-02, gap G-OPS-002-4 A, under the owner's standing rule).** The slice's three named sources are resolved by a dispatch assign, a credential decision and a notice re-send, which need a recorded input on the manual action; the row adds them as kinds before FIX-VS-009 proves them. Unnumbered, as the W8-C3 to W8-C8 rows, so no other row is renumbered.
- **Wave 6 workbenches last.** FIX-OPSW-009 and 008 start when their Wave 5 and 6 producers merge; FIX-OPSW-008 is required before real money (Wave 11), not before the Wave 8 exit (W8-C11).
- **Baselines last in their lanes.** As FIX-TECH-019 and FIX-HO-020: they audit the screens that exist. If FIX-OPSW-008 or 009 is still waiting on Wave 6, FIX-OPSW-015 covers the merged screens and the late ones carry their own checks (the plan records it).
- **One owner per application.** `apps/operations` and `apps/management` each have one owner at a time; lanes B and C run in parallel with each other.
- **Not in this wave:** feature flags, AI rollout and pricing (Wave 9), partner administration (FIX-MGMT-009, Wave 10 since founder round 24, W10-C4), campaigns and analytics (Wave 9, W8-C9, W8-C10), Production (Wave 11).

## Could start early, alongside Waves 5 to 7

Approved to start now (founder round 23, 2026-11-27, OD-W8-02 A). Group 1 of outline section 5: 26 rows need nothing from Waves 5-7 or 9, counting FIX-OPS-004 Part A only, with the six new rows approved, each after its in-wave predecessors. About 12 of the 26 (12 directly and 13 transitively by the build dependencies above, `live:` entries not counted) wait for one of the six new rows, not built yet; the six new rows depend only on merged work. The heads that could start the day the wave opens: FIX-OPS-001 (lane A), FIX-MGMT-001 (lane C), the first part of FIX-OPSW-006 (lane B: the workbench over merged Fulfillment routes; the row depends on FIX-OPS-002 for its case link, so it finishes after sequence 03) and FIX-SEC-005, FIX-RISK-014 and FIX-SUP-007 (approved). Inside the shared slot limit the lead sessions run, shared with Waves 5 to 7, the order is FIX-SEC-005 and FIX-OPS-001 first (OD-W8-02 A, OD-W8-16 A), then FIX-MGMT-001 or FIX-OPSW-006 as a slot frees, Waves 5 to 7 keeping priority.

## What the founder approves

**Approved, founder round 23 (2026-11-27):** all of the below as proposed (OD-W8-01 A, OD-W8-02 A, OD-W8-16 A).


The order above, the lane split, the start timing (OD-W8-02), the entry gates, the proposed exit gate and the corrections W8-C1 to W8-C14 of the outline, as the round decides each, including whether the six proposed rows exist and whether FIX-MGMT-010 and 011 move to Wave 9. With the catalog edit in this change, the 28 drafts that stay in Wave 8 and the six new rows' requirements are READY for planning; FIX-MGMT-010 and 011 moved to `docs/requirements/wave-9/` as drafts.

## What approval does not settle

No requirement has started and approval does not approve any draft's body. Approval does not decide any `OD-W8-nn` value, name an SLA target, a support roster or a retention period, choose which markets open, approve any wording for real people, or lift rule R-1. Each draft needs its plan. Prompts and a manifest may be cut for Wave 8 as each is planned after approval.
