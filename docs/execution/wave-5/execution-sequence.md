# FIXORA
# Wave 5 Execution Sequence

> **APPROVED.** The founder approved this sequence, the outline, the lane split, the entry gates and the corrections W5-C1 to W5-C8 in founder round 17 on 2026-11-16 (`docs/01-business/founder-decisions/founder-round-17.md`), deciding OD-W5-01 to OD-W5-16 in the same round. The 23 drafts in `docs/requirements/wave-5/` are READY for planning. Approval does not approve any draft's body, and each still needs its plan. Round 17 approved no early start of lane A; the owner then approved one on 2026-11-23 (entry gate 1): FIX-SVC-001 onward may start before FIX-VS-004 Part 2, and FIX-VS-005 still waits for FIX-VS-004 to be DONE.

**Status:** APPROVED (founder round 17, 2026-11-16). Drafted 2026-11-16.
**Requirements:** the 24 catalog rows of Wave 5 (outline section 2): FIX-SVC-001 to 005, FIX-RISK-007, FIX-TECH-007 to 012, FIX-TECH-014 to 019, FIX-TECH-022, FIX-HO-011 and 012, FIX-CON-009, FIX-VS-005 and 006.
**Amended 2026-12-02 (owner decision on gap G-P2a-1, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-1-work-task-screen.md`):** one row added, FIX-TECH-022 (the technician records a work task), as sequence 22; the former 22 and 23 are now 23 and 24. Nothing else in the approved order changed.
**Wave:** 5 - Service Execution / Scope Change
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-5/outline.md`, not the catalog's dependency column (corrections W5-C1 to W5-C5, applied 2026-11-16).

## Purpose

A technician at an assigned visit records their own findings, confirms the scope, proposes versioned scope changes the homeowner approves or rejects, records parts and evidence and completes the work, with a person resolving what automation cannot. Exit gate (revised roadmap section 13, Phase G): "Scope changes are versioned, approved, auditable, and tied to payment adjustments." The payment-adjustment half depends on Commerce (Wave 6); see outline section 6 and W5-C6.

## Count reconciliation

The catalog has 227 rows, 23 in Wave 5: FIX-SVC (5), FIX-RISK-007 (1), FIX-VS-005 and 006 (2), FIX-HO-011 and 012 (2), FIX-TECH-007 to 012 (6), FIX-TECH-014 to 019 (6), FIX-CON-009 (1). Since 2026-12-02 (owner decision on gap G-P2a-1) the catalog has 256 rows, 24 in Wave 5: FIX-TECH-022 (1) was added.

## Entry gates

1. Wave 4 exit gate met (`FIX-VS-004` DONE, including Part 2). An early start of lane A needs the owner's approval; FIX-VS-005 cannot start before FIX-VS-004 is DONE. The owner approved the early start of lane A (FIX-SVC-001 onward) on 2026-11-23, before FIX-VS-004 Part 2 (`docs/01-business/founder-decisions/founder-round-17.md`, Addendum 2026-11-23 (owner)).
2. The founder approves this sequence and the outline.
3. OD-W5-01 decided (catalog corrections and specification amendments); OD-W5-03 and OD-W5-08 decided before sequence 03 is planned for build; OD-W5-02 decided before sequence 05.
4. Each requirement's plan approved before it starts.

## Ordered sequence (APPROVED 2026-11-16)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-SVC-001` | Service Execution: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-SVC-003` | Service Execution: state-machine and invariant enforcement | FIX-SVC-001 |
| 03 | `FIX-SVC-002` | Service Execution: command/query application layer | FIX-SVC-001, FIX-SVC-003, FIX-FUL-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014, OD-W5-03, OD-W5-08 |
| 04 | `FIX-SVC-004` | Service Execution: canonical events and consumers | FIX-SVC-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-FUL-004 |
| 05 | `FIX-SVC-005` | Service Execution: authorization, policy, audit and failure tests | FIX-SVC-002, FIX-SVC-004, FIX-ID-005, FIX-RISK-002, OD-W5-02 |
| 06 | `FIX-TECH-007` | Record findings | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-005, FIX-TECH-006 |
| 07 | `FIX-TECH-008` | Confirm scope | FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 |
| 08 | `FIX-HO-011` | Current scope review | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-HO-009, FIX-TECH-008, OD-W5-10 |
| 09 | `FIX-TECH-009` | Request scope change | FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, OD-W5-06 |
| 10 | `FIX-HO-012` | Scope-change approval/rejection | FIX-HO-011, FIX-TECH-009, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-ID-005, ADR-0014, OD-W5-05 |
| 11 | `FIX-TECH-010` | Evidence capture/upload | FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-DATA-004, FIX-DEP-005, FIX-SEC-002, OD-W5-08 |
| 12 | `FIX-TECH-011` | Parts recording | FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 |
| 13 | `FIX-TECH-012` | Complete work | FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, OD-W5-08 |
| 14 | `FIX-RISK-007` | Trust & Risk: incidents | FIX-RISK-002, FIX-RISK-004, FIX-SVC-004, OD-W5-14 |
| 15 | `FIX-CON-009` | Job/performance reporting | FIX-CON-001, FIX-CON-003, FIX-FUL-002, FIX-FUL-004, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, OD-W5-15 |
| 16 | `FIX-TECH-014` | Credential alerts | FIX-TECH-001, FIX-SUP-002, FIX-SUP-004, FIX-RISK-010 |
| 17 | `FIX-TECH-016` | Offline mutation queue | FIX-TECH-001, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-010, FIX-TECH-012, FIX-API-003, FIX-API-004, OD-W5-12 |
| 18 | `FIX-TECH-017` | Reconnect/conflict Sync Center | FIX-TECH-016 |
| 19 | `FIX-TECH-015` | PWA install/update behavior | FIX-TECH-001, FIX-HO-001, FIX-TECH-016 |
| 20 | `FIX-TECH-018` | Location/ETA permission behavior | FIX-TECH-005, FIX-TECH-016, OD-W4-05, OD-W4-06 |
| 21 | `FIX-TECH-019` | Accessibility and field observability | FIX-TECH-007, FIX-TECH-008, FIX-TECH-009, FIX-TECH-010, FIX-TECH-011, FIX-TECH-012, FIX-TECH-014, FIX-TECH-015, FIX-TECH-016, FIX-TECH-017, FIX-TECH-018, FIX-OBS-002, OD-W5-16 |
| 22 | `FIX-TECH-022` | Technician: record a work task (owner decision 2026-12-02, gap G-P2a-1) | FIX-TECH-008, FIX-TECH-009, FIX-TECH-011, FIX-TECH-016, FIX-SVC-002, FIX-SVC-003, FIX-SVC-004, FIX-SVC-005 |
| 23 | `FIX-VS-005` | Service execution end-to-end Vertical Slice | FIX-SVC-001, FIX-SVC-002, FIX-SVC-003, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-TECH-012, FIX-TECH-016, FIX-TECH-017, FIX-TECH-022, FIX-HO-011, FIX-VS-004, OD-W5-02 |
| 24 | `FIX-VS-006` | Scope change approval end-to-end Vertical Slice | FIX-VS-005, FIX-TECH-009, FIX-HO-012, FIX-HO-022 (Wave 6, for Part 2b; owner decision 2026-12-02 on gap G-P2a-2), OD-W5-02 |

## Notes on the order

- **Service Execution pattern.** FIX-SVC-001, 003, 002, 004, 005: the order Waves 1 to 4 used. FIX-SVC-001 goes first and alone: it sets the `service` layout.
- **FIX-SVC-005 before any screen.** The Wave 4 convention: the test matrix is what makes it safe to put technicians and homeowners on the endpoints. A founder who prefers speed may approve starting FIX-TECH-007 after FIX-SVC-004; the proposed order does not.
- **Scope before change.** FIX-TECH-008 (confirm scope) and FIX-HO-011 (read it) precede FIX-TECH-009 and FIX-HO-012 because a change is a delta against a confirmed, versioned scope.
- **Two app lanes in parallel.** After FIX-SVC-005, `apps/technician` (06, 07, 09, 11, 12, 13, 17, 18, 19, 20, 21) and `apps/homeowner` (08, 10) are disjoint packages and may run side by side, each with one owner at a time; FIX-CON-009 (15) is a third. The numbering shows dependency order, not a requirement to run serially.
- **FIX-RISK-007 (14) and FIX-CON-009 (15)** need only FIX-SVC-004 and FIX-SVC-005 respectively; they may run any time after those and are placed here so they do not hold the technician lane.
- **FIX-TECH-014 (16)** has no Service Execution dependency and may start any time after the entry gates; it sits here only to keep the numbering dependency-ordered.
- **FIX-TECH-015 (19) after the queue (17).** The update strategy must "migrate or safely reject incompatible pending local state" (Client Experience Standard section 11), which needs the queue to exist.
- **FIX-TECH-018 (20)** inherits the open Wave 4 location and ETA decisions; with them unanswered it ships the no-location behaviour.
- **The row added on 2026-12-02 (22).** FIX-TECH-022 depends only on DONE rows, so it may start now. It is in `apps/technician` with an additive Service Execution read, one owner at a time. It must be DONE before FIX-VS-005 and FIX-VS-006 Part 2b, whose browser journey records the task on its screen.
- **Slice last, in two parts each.** Server-side in CI, then browser and Staging with a forced-failure run, as FIX-VS-001, 003 and 004 did. FIX-VS-005 waits for FIX-VS-004 Part 2 (an arrived technician on Staging).
- **No payment is built.** The roadmap's payment-adjustment half is Wave 6 evidence unless W5-C6 is decided otherwise.
- **Not in this wave:** the homeowner sign-off screen (FIX-HO-014) and notifications (Wave 7), payment (Wave 6), the Digital Twin learning slice (FIX-VS-008, Wave 7), the Operations workbenches (Wave 8).

## What the founder approves

The order above, the lane split, the entry gates and the corrections W5-C1 to W5-C8 of the outline, as the round decides each. Approval moves the 23 drafts from DRAFT to READY for planning. Approval does not approve any draft's body and does not decide any `OD-W5-nn` value.

## What approval does not settle

No requirement has started. Each draft needs a plan. Prompts and a manifest may be cut for Wave 5 as each is planned after approval.
