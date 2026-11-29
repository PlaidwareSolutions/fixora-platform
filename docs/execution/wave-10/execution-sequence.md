# FIXORA
# Wave 10 Execution Sequence

> **Approved by the owner, founder round 24 (2026-11-27).** The order, the lane split, the start timing, the entry gates and the corrections W10-C1 to W10-C9 of `docs/execution/wave-10/outline.md`, including the new row FIX-ECO-006 (W10-C3) and the move of FIX-MGMT-009 from Wave 9 (W10-C4), are approved (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`). W10-C5 does not apply: OD-W10-05 was answered A, so FIX-HOME-010 is not added. OD-W10-03 was answered A (a scripted partner only), so FIX-ECO-006 has no Part 2 and is DONE after Part 1. The catalog edit lands in the same change, with the FIX-ECO-006 requirement (moved from `docs/execution/wave-10/proposed-rows/`) and a new FIX-MGMT-009 requirement in `docs/requirements/wave-10/`; the eight requirements there are READY for planning. Group 1 may start now in a free lane, every earlier wave keeping priority when both are ready.

**Status:** Approved by the owner, founder round 24 (2026-11-27). Drafted 2026-11-27.
**Requirements:** the 8 catalog rows of Wave 10 (outline section 2): FIX-ECO-001 to 006, FIX-MGMT-009 and FIX-VS-012. FIX-ECO-006 is the new row of W10-C3 and FIX-MGMT-009 moved from Wave 9 by W10-C4, both approved in founder round 24 (2026-11-27). The conditional row FIX-HOME-010 (W10-C5) is not added (OD-W10-05 A).
**Wave:** 10 - Ecosystem
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, the code on `main`, ADR-0011's port graph and `docs/execution/wave-10/outline.md`, and the catalog's dependency column carries them since corrections W10-C1 and W10-C2 (approved in founder round 24 (2026-11-27)) were applied. Wave 8 is planned in PR #447 (approved in founder round 23, 2026-11-27; not yet merged to `main`); Wave 9 is not planned. Only FIX-MGMT-009 and FIX-VS-012 Part 2 depend on Wave 8 rows (FIX-MGMT-001, and FIX-SEC-005 for live use).

## Purpose

Fixora can connect to an outside system without letting it reach the core: an integration is configured, tested, activated, watched and disabled through governed commands; inbound partner webhooks are verified and applied once; outbound deliveries are signed, entitled and never assumed delivered; and a partner outage never prevents a homeowner's job. Exit gate (revised roadmap section 17, Phase K): "Partner integration failure cannot normally prevent core Fixora service fulfillment." The rest of Phase K's capability list is carried by W10-C6.

## Count reconciliation

On `main` the catalog holds 242 rows, 6 in Wave 10: FIX-ECO-001 to 005 (5) and FIX-VS-012 (1). With W10-C3 and W10-C4 applied (approved in founder round 24 (2026-11-27)), Wave 10 holds 8 (the table below), Wave 9 holds 14 (15 on `main`, less FIX-MGMT-009) and the catalog 243. W10-C5 does not apply (OD-W10-05 A).

Combined with the Wave 8 package (PR #447, approved in founder round 23, 2026-11-27, not yet merged): Wave 8 adds six rows (242 to 248) and moves FIX-MGMT-010 and 011 to Wave 9 (15 to 17). With W10-C3 and W10-C4 on top: Wave 10 = 8, Wave 9 = 16 (17 less FIX-MGMT-009), catalog = 249. Whichever of the two packages merges second states the combined figures.

## Entry gates

1. ~~The founder approves this sequence and the outline (OD-W10-01).~~ **Met: OD-W10-01 A, founder round 24 (2026-11-27).**
2. ~~Start timing decided (OD-W10-02).~~ **Met: OD-W10-02 A, founder round 24 (2026-11-27).** Group 1 starts now in a free lane, inside the shared slot limit the lead sessions run; every earlier wave keeps priority when both are ready.
3. ~~Catalog corrections and specification amendments decided (OD-W10-01).~~ **Met: W10-C1 to W10-C9 approved, founder round 24 (2026-11-27); the catalog edit (W10-C1 to W10-C4) lands in this change; the specification amendments (W10-C8) land as dated notes with wording closed at planning.**
4. Each requirement's plan written and recorded before it starts.
5. Per-row decisions, as answered or adopted in founder round 24 (2026-11-27): OD-W10-09 A and OD-W10-10 A for sequence 03; OD-W10-06 A (one Railway variable per integration) and OD-W10-12 A (closed list, deny by default) for sequence 04; OD-W10-04 A (nothing about homeowners, homes or jobs leaves; only Ecosystem's own health events and a test event) and OD-W10-14 A (the audited-script fallback) for sequence 05; OD-W10-13 A for sequence 07; OD-W10-03 A (a scripted partner only; FIX-ECO-006 has no Part 2). **Still gating:** FIX-MGMT-001 (Wave 8) before sequence 07; FIX-SEC-005 (Wave 8) before sequence 07 is used with real data; the OD-W8-13 owner actions (hostnames, Cloudflare Access, allow-lists) before FIX-VS-012 Part 2's Staging run; a named policy value before any automatic degrade (OD-W10-11); counsel and a real partner before any real data crosses an integration (OD-W10-07 B).

## Ordered sequence (approved, founder round 24 (2026-11-27))

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-ECO-001` | Ecosystem Platform: schema, aggregate and repository foundation | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-001, FIX-SEC-003, ADR-0011, ADR-0017 |
| 02 | `FIX-ECO-003` | Ecosystem Platform: state-machine and invariant enforcement | FIX-ECO-001 |
| 03 | `FIX-ECO-006` | Integrations: partner port, scripted fake partner, inbound webhook ingress and signed outbound transport (W10-C3) | FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007, FIX-SEC-001, OD-W10-09, OD-W10-10 |
| 04 | `FIX-ECO-002` | Ecosystem Platform: command/query application layer | FIX-ECO-001, FIX-ECO-003, FIX-ECO-006, FIX-PLAT-005, FIX-PLAT-006, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014, OD-W10-06, OD-W10-12 |
| 05 | `FIX-ECO-004` | Ecosystem Platform: canonical events and consumers | FIX-ECO-002, FIX-ECO-006, FIX-EVT-001, FIX-EVT-002, FIX-EVT-003, FIX-EVT-003B, FIX-EVT-004, OD-W10-04, OD-W10-14 |
| 06 | `FIX-ECO-005` | Ecosystem Platform: authorization, policy, audit and failure tests | FIX-ECO-002, FIX-ECO-004, FIX-ECO-006, FIX-ID-005, FIX-RISK-002, OD-W10-14 |
| 07 | `FIX-MGMT-009` | Partner/integration administration (moved from Wave 9, W10-C4) | FIX-ECO-002, FIX-ECO-005, FIX-MGMT-001, FIX-SEC-004, ADR-0014, ADR-0015, OD-W10-13; live: FIX-SEC-005 (Wave 8, approved round 23) |
| 08 | `FIX-VS-012` | Partner integration/webhook flow | FIX-ECO-001, FIX-ECO-002, FIX-ECO-003, FIX-ECO-004, FIX-ECO-005, FIX-ECO-006, FIX-MGMT-009, FIX-VS-004, OD-W10-03, OD-W10-14; Part 2 live: FIX-SEC-005 (Wave 8, approved round 23), OD-W8-13 |

FIX-MGMT-001 and FIX-SEC-005 are Wave 8 rows of the package approved in founder round 23 (PR #447, not yet merged to `main`). FIX-VS-004 (Wave 4, DONE) is named because Part 2's forced-outage run replays a homeowner journey already proven on Staging. FIX-VS-012 lists FIX-MGMT-009 because the row is DONE only with Part 2; its plan may land Part 1 first.

## Notes on the order

- **Domain pattern.** FIX-ECO-001, 003, 002, 004, 005: the order Waves 1 to 7 used. FIX-ECO-001 goes first and alone: it sets the `ecosystem` layout.
- **The integration port before the commands.** `TestIntegration` and `DeliverWebhook` call the partner, and the adapter convention requires the port in a platform capability (`platform/adapters/README.md:20-24`). So FIX-ECO-006 merges before FIX-ECO-002 is planned for build, as FIX-COM-006 Part 1 precedes FIX-COM-002 in Wave 6. It may run beside FIX-ECO-003: they touch disjoint packages.
- **Scripted partner only (OD-W10-03 A, founder round 24 (2026-11-27)).** Every test, CI run and Staging run uses the scripted fake partner and a Fixora-controlled test receiver. FIX-ECO-006 has no Part 2: a real partner's adapter is a later new row, asked when a partner exists.
- **Events after commands; the authorization and failure battery before any screen.** The Wave 4 to 7 convention: FIX-ECO-005 makes the `/manage` routes safe to put behind a screen.
- **The screen waits for the shell.** FIX-MGMT-009 needs the privileged shell FIX-MGMT-001 (Wave 8). Until it merges, a named engineer administers integrations through the audited script (OD-W10-13).
- **Slice in two parts.** Part 1 server-side in CI against the scripted partner; Part 2 in the Management browser and on Staging, with the scripted partner forced down while a homeowner journey runs, ending in the interim fallback (OD-W10-14).
- **Nothing leaves, nothing enters the home record (OD-W10-04 A, OD-W10-05 A, founder round 24 (2026-11-27)).** Nothing about homeowners, homes or jobs goes to any partner, and no partner fact reaches Home Intelligence; FIX-HOME-010 is not added.
- **Not in this wave:** real partners and licensed data (OD-W10-03 A), a partner-facing API (OD-W10-08), partner people's screens, documents and document extraction, partner warranty data, Production activation.

## What the founder approved

**Approved, founder round 24 (2026-11-27):** all of the below as proposed (OD-W10-01 A, OD-W10-02 A).

The order above, the lane split (outline section 4), the start timing (OD-W10-02), the entry gates and the corrections W10-C1 to W10-C9, including the new row FIX-ECO-006 and the move of FIX-MGMT-009. Approval moves the drafts from DRAFT to READY for planning; with the catalog edit in the same change, the eight requirements are READY.

## What approval does not settle

Approval does not approve any draft's body, choose a partner, approve an agreement or data licence, authorise spend, approve any sharing of personal data, or name any retention period, retry count, health threshold or rate limit. Each draft still needs its plan. Prompts and a manifest may be cut for Wave 10 as each is planned after approval.
