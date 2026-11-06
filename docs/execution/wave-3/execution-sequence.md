# FIXORA
# Wave 3 Execution Sequence

**Requirements:** the 25 catalog rows of Wave 3, plus one proposed Identity row with no ID yet (W3-C1).
**Wave:** 3 - Supply / Technician Onboarding
**Status:** DRAFT. The owner has approved nothing here except the early start of FIX-SUP-001 and FIX-SUP-003 (session of 2026-11-06). The catalog is unchanged: W3-C1 to W3-C5 are proposals (outline section 8).
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-3/outline.md`, not the catalog's dependency column (W3-C2).

## Purpose

A licensed, insured technician, invited by a contractor company, is onboarded, verified, checked against policy-driven eligibility and activated, with a manual fallback when automation cannot decide. Exit gate (revised roadmap section 11): "Operations fallback".

## Count reconciliation

The catalog has 225 rows, 25 of them in Wave 3: FIX-SUP-001 to 005 (5), FIX-RISK-010, 012, 013 (3), FIX-VS-003 (1), FIX-TECH-001 to 004 (4), FIX-CON-001 to 012 (12). If W3-C3 is accepted, five rows leave and Wave 3 has 20; if W3-C1 is accepted, one row joins and it has 21.

## Entry gates (proposed)

1. Wave 2 exit gate met. The early start is the exception.
2. Pilot communities named and ZIP lists recorded (OD-W3-06; FD-01 F-1, F-4).
3. This sequence and its requirement files approved by the owner.
4. Counsel has answered classification (OD-W3-01) before any real contractor is invited. Not a gate for building.

## Ordered sequence (proposed)

| Seq | Requirement | Title | Dependencies |
| ---: | --- | --- | --- |
| 01 | `FIX-SUP-001` | Supply: schema, aggregate and repository foundation | FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-SUP-003` | Supply: state-machine and invariant enforcement | FIX-SUP-001 |
| 03 | proposed Identity row (W3-C1) | Organization membership, partner roles, invitations, the R9 amendment | FIX-ID-005, ADR-0012 amended, OD-W3-07, OD-W3-08, OD-SUP-001-02 |
| 04 | `FIX-SUP-002` | Supply: command/query application layer | FIX-SUP-001, 003, the Identity row, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-HOME-006, FIX-API-003, 004 |
| 05 | `FIX-SUP-004` | Supply: canonical events and consumers | FIX-SUP-002, FIX-ID-004, FIX-RISK-004, FIX-DATA-007, FIX-EVT-001, 002, 004 |
| 06 | `FIX-RISK-010` | Trust & Risk: eligibility blocks | FIX-RISK-002, 004, FIX-SUP-004 |
| 07 | `FIX-RISK-013` | Trust & Risk: compliance decisions | FIX-RISK-002, 010, FIX-SUP-004 |
| 08 | `FIX-RISK-012` | Trust & Risk: manual overrides | FIX-RISK-010, 013, ADR-0014 |
| 09 | `FIX-SUP-005` | Supply: authorization, policy, audit and failure tests | FIX-SUP-002, 004, FIX-ID-005, FIX-RISK-010, 013 |
| 10 | `FIX-CON-001` | Contractor authentication/org context | FIX-HO-001, FIX-SUP-002, FIX-ID-005, ADR-0013, the Identity row |
| 11 | `FIX-TECH-001` | Authentication and technician context | FIX-HO-001, FIX-SUP-002, FIX-ID-005, ADR-0013, ADR-0014, the Identity row |
| 12 | `FIX-CON-003` | Technician roster | FIX-CON-001, FIX-SUP-002 |
| 13 | `FIX-CON-002` | Company profile/onboarding | FIX-CON-001, FIX-SUP-002, OD-W3-01 |
| 14 | `FIX-CON-004` | Invite/remove technician | FIX-CON-003, FIX-SUP-002, OD-W3-08, OD-W3-14 |
| 15 | `FIX-CON-007` | Territories/service zones | FIX-CON-001, FIX-SUP-002, FIX-HOME-006, OD-W3-06 |
| 16 | `FIX-CON-005` | Credential/license management | FIX-CON-001, FIX-SUP-002, FIX-DATA-004, FIX-RISK-013, OD-W3-02, 09, 11 |
| 17 | `FIX-CON-006` | Insurance management | FIX-CON-005, OD-W3-03 |
| 18 | `FIX-CON-011` | Contractor user/role management | FIX-CON-001, FIX-ID-005, the Identity row, OD-W3-07 |
| 19 | `FIX-CON-008` | Availability overview | FIX-CON-001, FIX-SUP-002 |
| 20 | `FIX-CON-012` | Responsive/accessibility baseline | All FIX-CON screens built |
| 21 | `FIX-VS-003` | Technician onboarding end-to-end | All SUP rows, FIX-RISK-010, 012, 013, FIX-CON-001 to 007, FIX-TECH-001, the Identity row |

Proposed to leave Wave 3 (W3-C3, OD-W3-12): `FIX-TECH-002`, `003`, `004` to Wave 4; `FIX-CON-009` to Wave 5; `FIX-CON-010` to Wave 6.

## Notes on the order

- **Supply pattern.** FIX-SUP-001, 003, 002, 004, 005, the order Waves 1 and 2 used. FIX-SUP-001 goes first and alone: it sets the `supply` layout.
- **FIX-SUP-002 waits for the Identity row.** Decider scope (invariant 4) and organization authorization both need it. FIX-SUP-003 takes the scope as an input, so it did not have to wait.
- **FIX-SUP-005 after the Trust & Risk rows,** because its matrix needs blocks and compliance decisions. FIX-SUP-004 comes first because FIX-RISK-010 consumes `CREDENTIAL_EXPIRED`.
- **Credential review tool.** The workbench is FIX-OPSW-007 (Wave 8), and the wave's exit is "Operations fallback". OD-W3-11 decides the interim path.
- **One `apps/contractor` owner at a time,** as `apps/homeowner` was in Wave 2.
- **No policy is active.** With no requirement set nobody is eligible and nobody activates. This is the built behaviour, not a defect.

## Lanes (proposed)

As outline section 4. Same concurrency convention as Waves 1 and 2: one requirement alone first, then up to three in implementation, disjoint packages, with file-ownership maps for `apps/api/src/bootstrap.ts`, the permission seed and `contracts/api/openapi.yaml`.

## What the early start does not settle

No requirement after FIX-SUP-003 has started. Each draft in `docs/requirements/wave-3/` still needs a plan, and these drafts have no Claude prompts or manifest yet: those wait for the owner's approval of this sequence.
