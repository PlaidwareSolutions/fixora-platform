# FIXORA
# Wave 7 Execution Sequence

> **APPROVED.** The founder approved this sequence, the outline, the lane split, the entry gates and the corrections W7-C1 to W7-C11, including the four new rows, in founder round 19 on 2026-11-23 (`docs/01-business/founder-decisions/founder-round-19.md`), deciding OD-W7-01 to 04 and 06 to 08 in the same round. The 18 drafts in `docs/requirements/wave-7/` are READY for planning. Approval does not approve any draft's body, and each still needs its plan. The messaging foundation (sequence 01 to 03) may start beside Wave 5, with Wave 5 taking priority when both are ready (OD-W7-02).

**Status:** APPROVED (founder round 19, 2026-11-23). Drafted 2026-11-23.
**Requirements:** the 19 catalog rows of Wave 7 (outline section 2): FIX-ENG-001 to 006, FIX-ID-008, FIX-HOME-008 and 009, FIX-SVC-008, FIX-HO-014 to 020, FIX-VS-008 and FIX-VS-010. The four rows FIX-ENG-006, FIX-ID-008, FIX-HOME-008 and FIX-HOME-009 were added by corrections W7-C5 to W7-C8 in round 19; FIX-SVC-008 by correction W7-C12 on 2026-11-27.
**Amended 2026-11-27 (owner question round, `docs/01-business/founder-decisions/founder-round-22.md`, gap G-HOME-008-1):** one row added, FIX-SVC-008 (equipment identifiers on an installed part and the technician-confirmed equipment facts they teach the Digital Twin; it carries FIX-HOME-008 Part 2), as sequence 12; the former 12 to 18 are now 13 to 19, and FIX-VS-008 depends on it. Approved by the owner's merge of the pull request that made this amendment. Nothing else in the approved order changed.
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-7/outline.md`, not the catalog's dependency column (corrections W7-C1 to W7-C4, applied 2026-11-23). Wave 6 is not planned on `main`; no Wave 7 row depends on it once W7-C10 is accepted (outline section 5).

## Purpose

A completed professional job leaves structured, provenance-aware learning data in the Property Digital Twin; the homeowner sees completed work, signs it off and keeps a service history; and the Engagement domain turns business events into consent-checked, auditable notifications whose failure never undoes the business fact. Exit gate (revised roadmap section 15, Phase I): "Every completed professional job leaves behind structured, provenance-aware learning data." The rest of the Phase I journey is carried by W7-C9.

## Count reconciliation

The catalog has 231 rows since round 19 (227 before; four Wave 7 rows added by W7-C5 to W7-C8), 18 in Wave 7: FIX-ENG-001 to 006 (6), FIX-ID-008 (1), FIX-HOME-008 and 009 (2), FIX-VS-008 and FIX-VS-010 (2), FIX-HO-014 to 020 (7). Since 2026-11-27 (round 22) the catalog gained one row (249 with the six Wave 8 rows of round 23), 19 in Wave 7: FIX-SVC-008 (1) was added (W7-C12).

## Entry gates

1. The founder approves this sequence and the outline (OD-W7-01): met 2026-11-23.
2. Start timing (OD-W7-02, decided): sequence 01 to 03 may run beside Wave 5, Wave 5 taking priority when both are ready; every other row starts when its real dependencies are DONE.
3. OD-W7-01 decided (catalog corrections and specification amendments): met 2026-11-23.
4. Each requirement's plan approved before it starts.
5. Per-row gates: OD-W7-19 (lead-adopted) before sequence 05; OD-W7-18 (lead-adopted) before sequence 03 is planned for build; OD-W7-07 (decided) and OD-W7-09 (OPEN, placeholder) before sequence 10; OD-W7-08 (decided) and OD-W7-22 (lead-adopted) before sequence 09; a provider picked from the evidence table (OD-W7-15) and its ADR before sequence 07 switches email on; G-HOME-008-1 (decided 2026-11-27, round 22) before sequence 12; FD-13 (decided at the rule level, wording with counsel) and OD-W7-05 (OPEN, placeholder) before sequence 15 and 16. Every other OD-W7 has a fail-closed placeholder and blocks no build.

## Ordered sequence (APPROVED 2026-11-23)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-ENG-001` | Engagement: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-ENG-003` | Engagement: state-machine and invariant enforcement | FIX-ENG-001 |
| 03 | `FIX-ENG-002` | Engagement: command/query application layer | FIX-ENG-001, FIX-ENG-003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, OD-W7-18 |
| 04 | `FIX-ENG-004` | Engagement: canonical events and consumers | FIX-ENG-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-ID-006, FIX-DIAG-004, FIX-FUL-004, FIX-SVC-004 |
| 05 | `FIX-ENG-005` | Engagement: authorization, policy, audit and failure tests | FIX-ENG-002, FIX-ENG-004, FIX-ID-005, FIX-RISK-002, OD-W7-19 |
| 06 | `FIX-ID-008` | Customer & Identity: contact addresses for delivery | FIX-ID-002, FIX-ID-004, FIX-ID-005, FIX-ID-006, OD-W7-12 |
| 07 | `FIX-ENG-006` | Engagement: delivery channels, provider adapters and delivery webhooks | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-PLAT-008, FIX-API-005, FIX-SEC-001, FIX-ID-008, OD-W7-15 |
| 08 | `FIX-HO-018` | PWA install/update behavior | FIX-HO-001, OD-W7-20 |
| 09 | `FIX-HOME-008` | Home Intelligence: completed-work learning consumers, service history and installed-part projections | FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005, FIX-EVT-004, FIX-SVC-004, OD-W7-08, OD-W7-22 |
| 10 | `FIX-HO-014` | Completion/signoff | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-012, FIX-HO-011, FIX-ID-005, ADR-0014, FIX-ENG-002, FIX-ENG-005, OD-W7-07, OD-W7-09 |
| 11 | `FIX-HO-015` | Service history | FIX-HOME-008, FIX-HO-003, FIX-ID-005, OD-W7-09 |
| 12 | `FIX-SVC-008` | Service Execution: equipment identifiers on an installed part, and the technician-confirmed equipment facts they teach the Digital Twin (W7-C12, round 22) | FIX-HOME-008 Part 1, FIX-TECH-011, FIX-SVC-004, FIX-SVC-002, FIX-TECH-006, OD-W7-08, OD-W7-22, G-HOME-008-1 |
| 13 | `FIX-VS-008` | Completion -> Digital Twin learning | FIX-VS-005, FIX-SVC-004, FIX-HOME-004, FIX-HOME-008, FIX-SVC-008, FIX-HO-015, OD-W7-08 |
| 14 | `FIX-HO-017` | Notifications/preferences | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ID-002, FIX-HO-001, OD-W7-18 |
| 15 | `FIX-HOME-009` | Home Intelligence: warranty and maintenance records | FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005, OD-W7-04, OD-W7-05 |
| 16 | `FIX-HO-016` | Maintenance and warranty center | FIX-HOME-009, FIX-HO-003, OD-W7-04, OD-W7-05, OD-W7-13 |
| 17 | `FIX-HO-019` | Offline/read-only resilience | FIX-HO-018, FIX-HO-003, FIX-HO-015, OD-W7-20 |
| 18 | `FIX-VS-010` | Transactional engagement/notifications | FIX-ENG-001, FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ENG-005, FIX-ENG-006, FIX-ID-008, FIX-HO-017, FIX-SVC-004, FIX-FUL-004, FIX-DIAG-004, OD-W7-18, OD-W7-19 |
| 19 | `FIX-HO-020` | Accessibility and analytics baseline | FIX-HO-014, FIX-HO-015, FIX-HO-016, FIX-HO-017, FIX-HO-018, FIX-HO-019, FIX-OBS-002, OD-W7-21 |

Wave 5 rows named above (FIX-SVC-002, 004, 005, FIX-TECH-012, FIX-HO-011, FIX-VS-005) are READY on `main` and not merged (FIX-SVC-001 merged 2026-11-23, #392). FIX-ENG-004 lists FIX-SVC-004 because the row is DONE only with Part B; its plan may land Part A first.

## Notes on the order

- **Engagement pattern.** FIX-ENG-001, 003, 002, 004, 005: the order Waves 1 to 5 used. FIX-ENG-001 goes first and alone: it sets the `engagement` layout.
- **FIX-ENG-004 in two parts.** Part A consumes the events whose producers are merged today (`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `PRIVACY_EXPORT_READY`, and the Identity projection and deletion events); Part B adds `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED` and the other Service Execution events once FIX-SVC-004 merges. This is what lets lane A run with no Wave 5 dependency (outline section 5, group 1). Payment consumers wait for Commerce (W7-C10).
- **FIX-ENG-005 before any screen or slice uses the endpoints.** The Wave 4 and Wave 5 convention: the test matrix makes it safe to put homeowners on the inbox. FIX-ENG-005 runs on Part A; Part B's consumers join its duplicate-delivery battery as Part B lands.
- **Email last in lane A, switched off.** In-app delivery is part of FIX-ENG-002 and 004. Round 19 chose in-app plus email (OD-W7-03): FIX-ID-008 (06) holds the contact address and FIX-ENG-006 (07) the email adapter, behind a provider the owner picks from the evidence table (OD-W7-15) and records by an ADR, as ADR-0016 did for AI. Email stays switched off until counsel answers on consent and the provider is picked; the adapter may merge switched off, as FIX-DIAG-007 part 2 did. No SMS or push adapter is built in Wave 7.
- **FIX-HO-018 early.** It has no domain dependency and gives offline reads their service worker. Round 19 approved only the messaging foundation to run beside Wave 5; the founder approved FIX-HO-018's early start beside Wave 5 on 2026-11-24 (addendum to `founder-round-19.md`). It shares the `apps/homeowner` owner slot with FIX-HO-011 and 012 and starts when that slot is free.
- **Learning before history, history before the slice.** FIX-HOME-008 builds the consumers and projections, FIX-HO-015 shows them, FIX-VS-008 proves the chain. FIX-SVC-008 (12, added 2026-11-27) carries FIX-HOME-008 Part 2, the technician-confirmed equipment facts: Service Execution publishes the part's make, model and serial number and the home equipment id in a new `CONFIDENTIAL` event version, the technician picks the equipment on the parts screen, and Home Intelligence lists the new version before or with the producer. It may run beside FIX-HO-014 and FIX-HO-015; it takes the `apps/technician` owner slot when free, and FIX-VS-008 waits for it. FIX-HO-014 does not gate learning: the twin learns from `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED`, not from sign-off (outline A-6).
- **Warranty and maintenance are founder-gated.** FIX-HOME-009 and FIX-HO-016 carry FD-13 (decided at the rule level in round 19, wording with counsel) and OD-W7-05 (OPEN: maintenance records only); they block no other row, so the wave can otherwise finish around them.
- **FIX-HO-019 after the service worker and the reads it may keep.** It caches only reads the founder approves (OD-W7-20) and that exist when it starts.
- **Slices in two parts each.** Server-side in CI, then browser and Staging with a forced-failure run, as FIX-VS-001 to 005 did. FIX-VS-008 waits for FIX-VS-005 (an end-to-end completed job on Staging); FIX-VS-010 proves in-app delivery and, while email is switched off, email only in test mode with test addresses.
- **FIX-HO-020 last in lane C.** As FIX-TECH-019 in Wave 5: it audits the screens that exist. If FIX-HO-016 is still waiting on FD-13, FIX-HO-020 covers the merged screens and FIX-HO-016 carries its own checks (the plan records it).
- **No payment, no promotion.** No row builds a price, payment notice or marketing send (outline section 6).
- **Not in this wave:** Commerce (Wave 6), the Operations workbenches (Wave 8), Growth campaigns, referral attribution and AI evaluation (Wave 9), partner and manufacturer data (Wave 10).

## What the founder approved

The order above, the lane split, the start timing (OD-W7-02), the entry gates and the corrections W7-C1 to W7-C11 of the outline, including the four new rows (round 19, 2026-11-23). Approval moved the 18 drafts from DRAFT to READY for planning.

## What approval does not settle

No requirement has started and approval does not approve any draft's body. Approval does not decide any `OD-W7-nn` value beyond those the round recorded, choose a messaging provider, authorise messaging spend, approve any wording for real people, or settle FD-13's wording or FD-10. Each draft needs its plan. Prompts and a manifest may be cut for Wave 7 as each is planned after approval.
