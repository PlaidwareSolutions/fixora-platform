# FIXORA
# Wave 3 Execution Sequence

**Requirements:** the 21 catalog rows of Wave 3: the original 25 plus `FIX-ID-007` (W3-C1, added 2026-11-07), minus the five rows correction W3-C3 moved to Waves 4 to 6 on 2026-11-08 (FIX-TECH-002 to 004, FIX-CON-009, FIX-CON-010).
**Wave:** 3 - Supply / Technician Onboarding
**Status:** Approved by the owner on 2026-11-07 (founder round 6, item 4), as it stands on `main`. **W3-C2 to W3-C5 applied 2026-11-08, round 8** (outline section 8). W3-C1 is applied as the catalog row `FIX-ID-007` (round 7, item 1). Earlier, the owner approved the early start of FIX-SUP-001 and FIX-SUP-003 (session of 2026-11-06); both are DONE, and FIX-ID-007 merged on 2026-11-08 (pull request #243, merge `88443f3`), followed the same day by FIX-SUP-002 (pull request #253, merge `40b7597`, migrations 0031 and 0032) and FIX-SUP-004 (pull request #258, merge `fcb52335`, migration 0033); FIX-RISK-010 followed on 2026-11-09 (pull request #262, merge `7d6dd6e1`, migrations 0034 and 0035), then FIX-RISK-013 the same day (pull request #264, merge `c1f73243`, no migration) and FIX-RISK-012 (pull request #266, merge `94fb3aba`, migrations 0036 and 0037); FIX-SUP-005 closed the backend rows (pull request #268, merge `779f3cfb`, no migration); the screens began the same day with FIX-CON-001 (pull request #270, merge `4fb283ed`, no migration) and FIX-TECH-001 (pull request #271, merge `8013e541`, no migration); FIX-CON-003 followed with the roster and the missing list route (pull request #273, merge `162cffd0`, no migration), then FIX-CON-002 with the profile and the fail-closed agreement (pull request #276, merge `36de7594`, migrations 0038 and 0039) and FIX-CON-007 with the service zones (pull request #278, merge `012a1b21`, no migration); then the overnight batch of 2026-11-10: FIX-CON-011 with the team-and-roles screen and the multi-administrator change (pull request #284, merge `053d7141`, migration 0040), FIX-CON-004 with the invitation and removal screens (pull request #290, merge `e4411be4`, no migration), and FIX-CON-008 with the read-only availability overview (pull request #292, merge `d47793b3`, no migration). The remaining rows (FIX-CON-005, 006, 012, FIX-VS-003) wait on the counsel answers. Approval of the sequence moved the 18 drafts among the 21 sequenced rows from DRAFT to READY for planning (FIX-SUP-001 and FIX-SUP-003 stay DONE); it does not approve any draft's body, and each still needs its plan. The five rows W3-C3 moved out of Wave 3 (FIX-TECH-002 to 004 to Wave 4, FIX-CON-009 to Wave 5, FIX-CON-010 to Wave 6; applied 2026-11-08) stay DRAFT in their new waves.
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-3/outline.md`, not the catalog's dependency column (W3-C2).

## Purpose

A licensed, insured technician, invited by a contractor company, is onboarded, verified, checked against policy-driven eligibility and activated, with a manual fallback when automation cannot decide. Exit gate (revised roadmap section 11): "Operations fallback".

## Count reconciliation

The catalog has 227 rows, 21 of them in Wave 3: FIX-SUP-001 to 005 (5), FIX-ID-007 (1), FIX-RISK-010, 012, 013 (3), FIX-VS-003 (1), FIX-TECH-001 (1), FIX-CON-001 to 008, 011 and 012 (10). W3-C1 and W3-C3 are applied (2026-11-08): FIX-TECH-002 to 004 are Wave 4, FIX-CON-009 Wave 5, FIX-CON-010 Wave 6.

## Entry gates

1. Wave 2 exit gate met. The early start is the exception.
2. Pilot communities named and ZIP lists recorded (OD-W3-06; FD-01 F-1, F-4).
3. This sequence approved by the owner (done, 2026-11-07) and each requirement's plan approved before it starts.
4. Counsel has answered classification (OD-W3-01) before any real contractor is invited. Not a gate for building.

## Ordered sequence (approved 2026-11-07)

| Seq | Requirement | Title | Dependencies |
| ---: | --- | --- | --- |
| 01 | `FIX-SUP-001` | Supply: schema, aggregate and repository foundation | FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-SUP-003` | Supply: state-machine and invariant enforcement | FIX-SUP-001 |
| 03 | `FIX-ID-007` | Customer & Identity: organization membership, partner roles and invitations (W3-C1) | FIX-ID-002, FIX-ID-003, FIX-ID-004, FIX-ID-005, FIX-SUP-001, ADR-0011, ADR-0012 (R9 amended 2026-11-07); OD-W3-07, OD-SUP-001-02 and OD-W3-14 decided 2026-11-07; OD-W3-08 a placeholder setting |
| 04 | `FIX-SUP-002` | Supply: command/query application layer | FIX-SUP-001, 003, FIX-ID-007, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-HOME-006, FIX-API-003, 004 |
| 05 | `FIX-SUP-004` | Supply: canonical events and consumers | FIX-SUP-002, FIX-ID-004, FIX-RISK-004, FIX-DATA-007, FIX-EVT-001, 002, 004 |
| 06 | `FIX-RISK-010` | Trust & Risk: eligibility blocks | FIX-RISK-002, 004, FIX-SUP-004 |
| 07 | `FIX-RISK-013` | Trust & Risk: compliance decisions | FIX-RISK-002, 010, FIX-SUP-004 |
| 08 | `FIX-RISK-012` | Trust & Risk: manual overrides | FIX-RISK-010, 013, ADR-0014 |
| 09 | `FIX-SUP-005` | Supply: authorization, policy, audit and failure tests | FIX-SUP-002, 004, FIX-ID-005, FIX-RISK-010, 013 |
| 10 | `FIX-CON-001` | Contractor authentication/org context | FIX-HO-001, FIX-SUP-002, FIX-ID-005, ADR-0013, FIX-ID-007 |
| 11 | `FIX-TECH-001` | Authentication and technician context | FIX-HO-001, FIX-SUP-002, FIX-ID-005, ADR-0013, ADR-0014, FIX-ID-007 |
| 12 | `FIX-CON-003` | Technician roster | FIX-CON-001, FIX-SUP-002 |
| 13 | `FIX-CON-002` | Company profile/onboarding | FIX-CON-001, FIX-SUP-002, OD-W3-01 |
| 14 | `FIX-CON-004` | Invite/remove technician | FIX-CON-003, FIX-SUP-002, OD-W3-08, OD-W3-14 |
| 15 | `FIX-CON-007` | Territories/service zones | FIX-CON-001, FIX-SUP-002, FIX-HOME-006, OD-W3-06 |
| 16 | `FIX-CON-005` | Credential/license management | FIX-CON-001, FIX-SUP-002, FIX-DATA-004, FIX-RISK-013, OD-W3-02, 09, 11 |
| 17 | `FIX-CON-006` | Insurance management | FIX-CON-005, OD-W3-03 |
| 18 | `FIX-CON-011` | Contractor user/role management | FIX-CON-001, FIX-ID-005, FIX-ID-007, OD-W3-07 |
| 19 | `FIX-CON-008` | Availability overview | FIX-CON-001, FIX-SUP-002 |
| 20 | `FIX-CON-012` | Responsive/accessibility baseline | All FIX-CON screens built |
| 21 | `FIX-VS-003` | Technician onboarding end-to-end | All SUP rows, FIX-RISK-010, 012, 013, FIX-CON-001 to 007, FIX-TECH-001, FIX-ID-007 |

Proposed to leave Wave 3 (W3-C3, OD-W3-12): `FIX-TECH-002`, `003`, `004` to Wave 4; `FIX-CON-009` to Wave 5; `FIX-CON-010` to Wave 6.

## Notes on the order

- **Supply pattern.** FIX-SUP-001, 003, 002, 004, 005, the order Waves 1 and 2 used. FIX-SUP-001 goes first and alone: it sets the `supply` layout.
- **FIX-SUP-002 waits for FIX-ID-007.** Decider scope (invariant 4) and organization authorization both need it. FIX-SUP-003 takes the scope as an input, so it did not have to wait.
- **FIX-SUP-005 after the Trust & Risk rows,** because its matrix needs blocks and compliance decisions. FIX-SUP-004 comes first because FIX-RISK-010 consumes `CREDENTIAL_EXPIRED`.
- **Credential review tool.** The workbench is FIX-OPSW-007 (Wave 8), and the wave's exit is "Operations fallback". OD-W3-11 decides the interim path. W3-C4 (applied 2026-11-08): the interim path, once defined, is recorded as the "Operations fallback" exit evidence; FIX-OPSW-007 is not pulled forward. W3-C5 (applied 2026-11-08): until Commerce, `PAYMENT_PENDING` is satisfied by a manual confirmation recorded by a person with authority (actor, reason, time).
- **One `apps/contractor` owner at a time,** as `apps/homeowner` was in Wave 2.
- **No policy is active.** With no requirement set nobody is eligible and nobody activates. This is the built behaviour, not a defect.

## Lanes (approved with the outline, 2026-11-07)

As outline section 4. Same concurrency convention as Waves 1 and 2: one requirement alone first, then up to three in implementation, disjoint packages, with file-ownership maps for `apps/api/src/bootstrap.ts`, the permission seed and `contracts/api/openapi.yaml`.

## What the early start does not settle

No requirement after FIX-SUP-003 has started. Each draft in `docs/requirements/wave-3/` still needs a plan (`FIX-ID-007` is the first to need one). The owner approved this sequence on 2026-11-07, so Claude prompts and a manifest may now be cut for Wave 3 requirements as each is planned; none exists yet.
