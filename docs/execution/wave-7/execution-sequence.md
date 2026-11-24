# FIXORA
# Wave 7 Execution Sequence

> **PROPOSED, not binding.** Drafted 2026-11-23 for the Wave 7 founder round. Nothing below is approved: the order, the lanes, the entry gates, the corrections W7-C1 to W7-C11 and every `OD-W7-nn` wait for the founder. The 14 drafts in `docs/requirements/wave-7/` stay DRAFT until then.

**Status:** DRAFT (PROPOSED). Drafted 2026-11-23.
**Requirements:** the 14 catalog rows of Wave 7 (outline section 2): FIX-ENG-001 to 005, FIX-HO-014 to 020, FIX-VS-008 and FIX-VS-010; and, only if the founder approves W7-C5 to W7-C8, the four proposed rows FIX-HOME-008, FIX-HOME-009, FIX-ENG-006 and FIX-ID-008 (shown below without a sequence number and without code formatting, so no tool reads them as catalog rows).
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, ADR-0011's port graph and `docs/execution/wave-7/outline.md`, not the catalog's dependency column (corrections W7-C1 to W7-C4, proposals). Wave 6 is not planned on `main`; no Wave 7 row depends on it once W7-C10 is accepted (outline section 5).

## Purpose

A completed professional job leaves structured, provenance-aware learning data in the Property Digital Twin; the homeowner sees completed work, signs it off and keeps a service history; and the Engagement domain turns business events into consent-checked, auditable notifications whose failure never undoes the business fact. Exit gate (revised roadmap section 15, Phase I): "Every completed professional job leaves behind structured, provenance-aware learning data." The rest of the Phase I journey is carried by W7-C9.

## Count reconciliation

The catalog has 227 rows, 14 in Wave 7: FIX-ENG-001 to 005 (5), FIX-VS-008 and FIX-VS-010 (2), FIX-HO-014 to 020 (7). With W7-C5 to W7-C8 approved, 18 rows and 231 in the catalog.

## Entry gates

1. The founder approves this sequence and the outline (OD-W7-01).
2. Start timing (OD-W7-02): either (a) Wave 7 opens after the Wave 5 exit gate (`FIX-VS-006` DONE), or (b) the owner approves group 1 of outline section 5 (lane A and FIX-HO-018) to run beside Wave 5. Without (b), gate (a) applies.
3. OD-W7-01 decided (catalog corrections and specification amendments).
4. Each requirement's plan approved before it starts.
5. Per-row gates: OD-W7-19 (delivery-failure fallback) before sequence 05; OD-W7-18 (notification catalogue and preference vocabulary) before sequence 03 is planned for build; OD-W7-07 and OD-W7-09 before sequence 07; OD-W7-08 and OD-W7-22 before FIX-HOME-008; OD-W7-03 and a provider ADR before FIX-ENG-006; FD-13 (OD-W7-04) and OD-W7-05 before FIX-HOME-009 and sequence 11. Every other OD-W7 has a fail-closed placeholder and blocks no build.

## Ordered sequence (PROPOSED)

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-ENG-001` | Engagement: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 |
| 02 | `FIX-ENG-003` | Engagement: state-machine and invariant enforcement | FIX-ENG-001 |
| 03 | `FIX-ENG-002` | Engagement: command/query application layer | FIX-ENG-001, FIX-ENG-003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012, OD-W7-18 |
| 04 | `FIX-ENG-004` | Engagement: canonical events and consumers | FIX-ENG-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, FIX-ID-004, FIX-ID-006, FIX-DIAG-004, FIX-FUL-004 (Part A); FIX-SVC-004 (Part B) |
| 05 | `FIX-ENG-005` | Engagement: authorization, policy, audit and failure tests | FIX-ENG-002, FIX-ENG-004, FIX-ID-005, FIX-RISK-002, OD-W7-19 |
| - | FIX-ID-008 (proposed, W7-C8) | Customer & Identity: contact addresses for delivery | FIX-ID-002, FIX-ID-004, FIX-ID-005, FIX-ID-006, OD-W7-03, OD-W7-12 |
| - | FIX-ENG-006 (proposed, W7-C7) | Engagement: delivery channels, provider adapters and delivery webhooks | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-PLAT-008, FIX-API-005, FIX-SEC-001, FIX-ID-008, OD-W7-03, OD-W7-15, OD-W7-16, OD-W7-17, provider ADR |
| 06 | `FIX-HO-018` | PWA install/update behavior | FIX-HO-001, OD-W7-20 |
| - | FIX-HOME-008 (proposed, W7-C5) | Home Intelligence: completed-work learning consumers, service history and installed-part projections | FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005, FIX-EVT-004, FIX-SVC-004, OD-W7-08, OD-W7-22 |
| 07 | `FIX-HO-014` | Completion/signoff | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-012, FIX-HO-011, FIX-ID-005, ADR-0014, OD-W7-07, OD-W7-09 |
| 08 | `FIX-HO-015` | Service history | FIX-HOME-008, FIX-HO-003, FIX-ID-005, OD-W7-09 |
| 09 | `FIX-VS-008` | Completion -> Digital Twin learning | FIX-VS-005, FIX-SVC-004, FIX-HOME-004, FIX-HOME-008, FIX-HO-015, OD-W7-08 |
| 10 | `FIX-HO-017` | Notifications/preferences | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ID-002, FIX-HO-001, OD-W7-18 |
| - | FIX-HOME-009 (proposed, W7-C6) | Home Intelligence: warranty and maintenance records | FIX-HOME-002, FIX-HOME-003, FIX-HOME-004, FIX-HOME-005, OD-W7-04, OD-W7-05 |
| 11 | `FIX-HO-016` | Maintenance and warranty center | FIX-HOME-009, FIX-HO-003, OD-W7-04, OD-W7-05, OD-W7-13 |
| 12 | `FIX-HO-019` | Offline/read-only resilience | FIX-HO-018, FIX-HO-003, FIX-HO-015, OD-W7-20 |
| 13 | `FIX-VS-010` | Transactional engagement/notifications | FIX-ENG-001, FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ENG-005, FIX-HO-017, FIX-SVC-004, FIX-FUL-004, FIX-DIAG-004, OD-W7-18, OD-W7-19 |
| 14 | `FIX-HO-020` | Accessibility and analytics baseline | FIX-HO-014, FIX-HO-015, FIX-HO-016, FIX-HO-017, FIX-HO-018, FIX-HO-019, FIX-OBS-002, OD-W7-21 |

Wave 5 rows named above (FIX-SVC-002, 004, 005, FIX-TECH-012, FIX-HO-011, FIX-VS-005) are READY on `main` and not merged. FIX-HOME-008 and FIX-HOME-009 appear as dependencies of catalog rows: until W7-C5 and W7-C6 are decided they are unmet tokens, so those rows cannot start, which is the intended fail-closed reading.

## Notes on the order

- **Engagement pattern.** FIX-ENG-001, 003, 002, 004, 005: the order Waves 1 to 5 used. FIX-ENG-001 goes first and alone: it sets the `engagement` layout.
- **FIX-ENG-004 in two parts.** Part A consumes the events whose producers are merged today (`DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `PRIVACY_EXPORT_READY`, and the Identity projection and deletion events); Part B adds `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED` and the other Service Execution events once FIX-SVC-004 merges. This is what lets lane A run with no Wave 5 dependency (outline section 5, group 1). Payment consumers wait for Commerce (W7-C10).
- **FIX-ENG-005 before any screen or slice uses the endpoints.** The Wave 4 and Wave 5 convention: the test matrix makes it safe to put homeowners on the inbox. FIX-ENG-005 runs on Part A; Part B's consumers join its duplicate-delivery battery as Part B lands.
- **External channels last in lane A, and possibly not at all.** In-app delivery is part of FIX-ENG-002 and 004. Proposed FIX-ENG-006 (and FIX-ID-008 before it) exist only if the founder chooses email, SMS or push (OD-W7-03), a provider is selected under criteria (OD-W7-15 to 17) and recorded by an ADR, as ADR-0016 did for AI. The adapter may merge switched off, as FIX-DIAG-007 part 2 did.
- **FIX-HO-018 early.** It has no domain dependency, gives push and offline their service worker, and may start as soon as the wave opens, even beside Wave 5, sharing the `apps/homeowner` owner slot with FIX-HO-011 and 012.
- **Learning before history, history before the slice.** FIX-HOME-008 (proposed) builds the consumers and projections, FIX-HO-015 shows them, FIX-VS-008 proves the chain. FIX-HO-014 does not gate learning: the twin learns from `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED`, not from sign-off (outline A-6).
- **Warranty and maintenance are founder-gated.** FIX-HOME-009 (proposed) and FIX-HO-016 wait for FD-13 and OD-W7-05; they block no other row, so the wave can otherwise finish around them.
- **FIX-HO-019 after the service worker and the reads it may keep.** It caches only reads the founder approves (OD-W7-20) and that exist when it starts.
- **Slices in two parts each.** Server-side in CI, then browser and Staging with a forced-failure run, as FIX-VS-001 to 005 did. FIX-VS-008 waits for FIX-VS-005 (an end-to-end completed job on Staging); FIX-VS-010 proves only channels that are switched on, in-app at minimum.
- **FIX-HO-020 last in lane C.** As FIX-TECH-019 in Wave 5: it audits the screens that exist. If FIX-HO-016 is still waiting on FD-13, FIX-HO-020 covers the merged screens and FIX-HO-016 carries its own checks (the plan records it).
- **No payment, no promotion.** No row builds a price, payment notice or marketing send (outline section 6).
- **Not in this wave:** Commerce (Wave 6), the Operations workbenches (Wave 8), Growth campaigns, referral attribution and AI evaluation (Wave 9), partner and manufacturer data (Wave 10).

## What the founder approves

The order above, the lane split, the start timing (OD-W7-02), the entry gates and the corrections W7-C1 to W7-C11 of the outline, as the round decides each, including whether the four proposed rows exist. Approval moves the 14 drafts (and any approved new rows, once their files are written) from DRAFT to READY for planning.

## What approval does not settle

No requirement has started and approval does not approve any draft's body. Approval does not decide any `OD-W7-nn` value, choose a messaging provider, authorise messaging spend, approve any wording for real people, or answer FD-13 or FD-10. Each draft needs its plan. Prompts and a manifest may be cut for Wave 7 as each is planned after approval.
