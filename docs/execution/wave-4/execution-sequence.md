# FIXORA
# Wave 4 Execution Sequence

> **APPROVED.** The founder approved this sequence, the outline, the lane split, the entry gates and the corrections W4-C1 to W4-C4 by merging pull request #291 on 2026-11-09, and decided OD-W4-13 (catalog corrections and specification amendments, option A) and OD-W4-01 (audited script for the alpha, option A) in founder round 11 on 2026-11-10. The early start of lane A (FIX-FUL-001, 003, 002, 004, 005) is approved. The 14 drafts in `docs/requirements/wave-4/` are READY for planning. Approval does not approve any draft's body, and each still needs its plan.

**Requirements:** the 14 catalog rows of Wave 4 (outline section 2): FIX-FUL-001 to 005, FIX-TECH-002 to 006, FIX-HO-008 to 010, FIX-VS-004.
**Wave:** 4 - Booking / Matching / Dispatch
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-4/outline.md`, not the catalog's dependency column (correction W4-C1, applied 2026-11-10).

## Purpose

A homeowner's diagnosis becomes a service request; eligible technicians are found, offered the job, one accepts, an appointment is made and the technician travels and arrives, with a manual fallback when automation cannot decide. Exit gate (revised roadmap section 12): "Fixora can fulfill a real job with automated matching and a manual Operations fallback."

## Count reconciliation

The catalog has 227 rows, 14 in Wave 4: FIX-FUL (5), FIX-VS-004 (1), FIX-HO-008 to 010 (3), FIX-TECH-002 to 006 (5).

## Entry gates

1. Wave 3 exit gate met (`FIX-VS-003` DONE). An early start of lane A needs the owner's approval: **given 2026-11-10 (round 11)**.
2. The founder approves this sequence and the outline: **done 2026-11-09 (pull request #291)**.
3. OD-W4-13 decided (catalog corrections): **done 2026-11-10, option A**; OD-W4-01 decided before sequence 05: **done 2026-11-10, option A (audited script)**.
4. Each requirement's plan approved before it starts.

## Ordered sequence (approved 2026-11-09)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-FUL-001` | Fulfillment: schema, aggregate and repository foundation | FIX-DATA-002, 003, 004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-FUL-003` | Fulfillment: state-machine and invariant enforcement | FIX-FUL-001 |
| 03 | `FIX-FUL-002` | Fulfillment: command/query application layer | FIX-FUL-001, 003, FIX-SUP-005, FIX-RISK-002, 010, FIX-HOME-006, FIX-ID-005, FIX-API-003, 004 |
| 04 | `FIX-FUL-004` | Fulfillment: canonical events and consumers | FIX-FUL-002, FIX-EVT-001 to 004, 003B, FIX-DIAG-004, FIX-SUP-004, FIX-RISK-004 |
| 05 | `FIX-FUL-005` | Fulfillment: authorization, policy, audit and failure tests | FIX-FUL-002, 004, FIX-SUP-005, FIX-RISK-010; OD-W4-01 |
| 06 | `FIX-TECH-002` | Job-offer inbox | FIX-FUL-001 to 005, FIX-TECH-001 |
| 07 | `FIX-HO-008` | Create service request / booking | FIX-FUL-002, 004, 005, FIX-HO-007, FIX-DIAG-005, FIX-HOME-006 |
| 08 | `FIX-TECH-003` | Job-offer accept/decline | FIX-FUL-002, 004, FIX-TECH-002 |
| 09 | `FIX-HO-009` | Assignment and appointment tracking | FIX-HO-008, FIX-FUL-002, 004 |
| 10 | `FIX-TECH-004` | Schedule and appointment detail | FIX-FUL-002, 004, FIX-TECH-002, 003; OD-W4-11 |
| 11 | `FIX-TECH-005` | En-route/arrival workflow | FIX-TECH-004, FIX-FUL-002, 003, 004; OD-W4-05 |
| 12 | `FIX-HO-010` | Technician ETA/status | FIX-HO-009, FIX-TECH-005, FIX-FUL-004, FIX-API-006; OD-W4-06 |
| 13 | `FIX-TECH-006` | Technician diagnostic brief | FIX-TECH-003, FIX-FUL-002, FIX-DIAG-002, 005, FIX-HOME-002, FIX-HO-007 |
| 14 | `FIX-VS-004` | Book + Match + Dispatch end-to-end | All Wave 4 rows, FIX-VS-003, FIX-VS-002, OD-W4-01 path |

## Notes on the order

- **Fulfillment pattern.** FIX-FUL-001, 003, 002, 004, 005: the order Waves 1 to 3 used. FIX-FUL-001 goes first and alone: it sets the `fulfillment` layout.
- **FIX-FUL-005 before any screen.** This is the catalog's own dependency for FIX-TECH-002. The test matrix is what makes it safe to put technicians and homeowners on the endpoints. A founder who prefers speed may approve starting FIX-HO-008 after FIX-FUL-004; the proposed order does not.
- **Two app lanes in parallel.** After FIX-FUL-005, `apps/technician` (06, 08, 10, 11, 13) and `apps/homeowner` (07, 09, 12) are disjoint packages and may run side by side, each with one owner at a time. The numbering interleaves them to show the dependency order, not a requirement to run serially.
- **FIX-TECH-006 is late** because it needs an assignment and, per ambiguity A-6, a backend read that may need adding; it is P1 and does not block the slice's core journey, but the slice includes it.
- **Slice last, in two parts.** Server-side in CI, then browser and Staging with a forced-failure run, as FIX-VS-001 and FIX-VS-003 did.
- **No policy is active.** With no matching policy nothing is offered and every request reaches a person. This is the built behaviour, not a defect, as with Wave 3.
- **Not in this wave:** Service Execution handoff consumer (Wave 5), notifications (Wave 7), payment (Wave 6), the Operations dispatch workbench (Wave 8).

## What the founder approved

The order above, the lane split, the entry gates and the corrections W4-C1 to W4-C4 of the outline. Approval does not decide any `OD-W4-nn` value.

## What approval does not settle

No requirement has started. Each draft needs a plan. Prompts and a manifest may be cut for Wave 4 as each is planned after approval.
