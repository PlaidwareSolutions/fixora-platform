# FIXORA
# Wave 11 Execution Sequence

> **Approved by the owner, founder round 28 (2026-11-28), for its no-cost preparation.** The order, the lanes, the start timing, the entry gates and the corrections W11-C1 to W11-C10, with the new row FIX-PROD-008, are approved (OD-W11-01 A, OD-W11-02 A; `docs/01-business/founder-decisions/founder-round-28.md` on branch `docs/founder-round-23`). The catalog edit and FIX-PROD-008's requirement file land in the same change; the 10 drafts in `docs/requirements/wave-11/` are READY for planning. Nothing here creates, or proposes creating, a Production environment, account or key: whether and when Production exists is the owner's decision OD-W11-03, and every live account and key is OD-W11-06.

**Status:** Approved by the owner, founder round 28 (2026-11-28). Drafted 2026-11-27.
**Requirements:** the 9 catalog rows of Wave 11 (outline section 2): FIX-DEP-003, FIX-DEP-008 and FIX-PROD-001 to FIX-PROD-007; and the new row FIX-PROD-008 (W11-C5, approved in round 28; shown below without a sequence number, so 01 to 09 keep their numbers).
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Authority:** this plan follows `CLAUDE.md`'s order. Real dependencies come from the specifications, the merged records, the code and `docs/execution/wave-11/outline.md`, not the catalog's old dependency column, which was `-` for all nine rows (correction W11-C1, approved in round 28 and applied to the catalog as FIX identifiers: unprefixed and named-part entries; `live:` gates, ADRs and decisions stay here). The permission boundary is the operating model's section 6: Production credentials, deployments, destructive data operations and external spend are the owner's.

## Purpose

Put a Production environment the owner has created under a rehearsed release, rollback and restore; show by drills, a threat model, a load baseline and an operational privacy test that it fails closed and reaches a person; and hand the owner a complete, machine-checked checklist for a controlled paid pilot. Exit gates: the Deployment Manifest's "Production PostgreSQL backup and restore testing is mandatory before paid production" (`docs/06-build/railway-cloudflare-deployment-manifest.md:244`), IDS section 69's hardening items 28 to 33 ending "Controlled paid-pilot readiness" (`docs/02-architecture/initial-deployment-specification.md:2576-2584`), and the paid-pilot half of the Phase H gate carried here by W6-C5 (`docs/execution/wave-6/outline.md:151`), as OD-W11-12 decides.

## Count reconciliation

The catalog on `main` has 248 rows (Wave 8's six new rows merged with pull request #447 on 2026-11-28), 9 in Wave 11: FIX-DEP-003 and FIX-DEP-008 (2), FIX-PROD-001 to FIX-PROD-007 (7). With W11-C5 (round 28) Wave 11 holds 10 rows and this branch's catalog 249. With every pending package merged: 254 (248, plus FIX-ECO-006 of Wave 10, plus Wave 9's four new rows of round 27, plus FIX-PROD-008).

## Who does what (summary of outline section 3)

| Step | Engineering | Owner | Counsel, CPA, broker, vendors |
| --- | --- | --- | --- |
| Production environment | Configuration with `null` IDs, the rules that accept `production`, `apply` and `verify` at the owner's cue | Decides whether, when, where and the budget; creates the Railway project, the Cloudflare zone and the R2 bucket; seals every key | Railway, Cloudflare (vendor accounts) |
| Release and rollback | Promotion procedure, migration credential design, smoke check, rollback procedure and rehearsal on Staging | Approves each Production promotion; holds the migration credential | - |
| Backups and restore | Drill against a provider backup, timing, the production-readiness specification draft | Turns backups and PITR on and pays; sets RPO, RTO, frequency, retention | Counsel: deleted data in backups (OD-DATA-006-05) |
| Hardening evidence | Threat model, load baseline, failure drills, privacy test, runbooks, fixes | Accepts residual risk; names escalation owners (FD-15); approves every Production drill step | Counsel: what deletion must reach at processors |
| Activation | One reviewed change per release gate, citing its record | Creates live provider accounts, signs terms, seals keys, says yes to each switch | Counsel's wording and lists; vendors' live environments |
| Pilot | Checklist, executable gate check, evidence record | Pilot shape, money limits, evidence rule, go or no-go | Counsel, CPA and broker returns |

## Entry gates

1. ~~The founder approves this sequence and the outline (OD-W11-01).~~ **Met: OD-W11-01 A, founder round 28 (2026-11-28).**
2. ~~Start timing (OD-W11-02).~~ **Met: (b), founder round 28 (2026-11-28).** Group 1 of outline section 7 (no spend, no Production: FIX-DEP-003 Part 1, the written half of FIX-DEP-008 with the release and rollback procedure rehearsed on Staging, FIX-PROD-006's existing-dependency runbooks, the infrastructure half of FIX-PROD-002 and the checklist document) runs beside Waves 5 to 8, inside the shared slot limit the lead sessions run, earlier waves keeping priority.
3. ~~OD-W11-01 decided (catalog corrections and specification amendments).~~ **Met, founder round 28 (2026-11-28).**
4. Each requirement's plan approved before it starts.
5. Per-row gates: OD-W11-03 (Production exists, created by the owner), OD-W11-04 (domain), OD-W11-05 (backups and PITR on or off) and OD-W11-15 (who runs `apply`) before FIX-DEP-003 Part 2 (`docs/requirements/wave-11/FIX-DEP-003.md`, Preconditions); OD-W11-05's on/off part (backups on) before sequence 04 runs, and its values (RPO, RTO, frequency, retention) recorded from 04's measurement in the values round; OD-W11-07 and OD-W11-15 before the first Production promotion in sequence 02; OD-W11-09 (the FD-15 values, which round 23 left to before the pilot, OD-W8-05 B) before sequence 03 names escalation owners; OD-W11-10 (pilot volume) before sequence 06 measures; the answers to the OD-W11-14 tracker (decided in round 28: one tracker, sent by the owner) before sequence 08 can pass; OD-W11-06, OD-W11-10 to OD-W11-13 before sequence 09 is signed. OD-W11-16 to OD-W11-23 are adopted at the recommended option (round 28). Every other OD-W11 has a fail-closed placeholder and blocks no build.

## Ordered sequence (approved, founder round 28 (2026-11-28))

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-DEP-003` | Create Railway Production project and ten resources | FIX-DEP-001, FIX-DEP-002, FIX-DEP-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-001, FIX-SEC-002, FIX-DATA-006, ADR-0015, live: OD-W11-03, OD-W11-04, OD-W11-05, OD-W11-15 |
| 02 | `FIX-DEP-008` | Production promotion/rollback process | FIX-DEP-007, FIX-DATA-002, FIX-OBS-001, OD-W11-23, live: FIX-DEP-003, OD-W11-07, OD-W11-15 |
| 03 | `FIX-PROD-006` | Operational runbooks and escalation ownership | FIX-DATA-006, FIX-OBS-002, FIX-OBS-003, FIX-EVT-003B, FIX-HO-001, FIX-DIAG-007, OD-W11-19, payment and messaging: FIX-COM-006, FIX-ENG-006, Production rollback: FIX-DEP-008, live: OD-W11-09 |
| 04 | `FIX-PROD-001` | Production backup restore drill | FIX-DEP-003, FIX-DEP-008, FIX-DATA-006, OD-W11-05, OD-W11-16 |
| 05 | `FIX-PROD-002` | Security threat-model review and remediation | FIX-SEC-001, FIX-SEC-002, FIX-SEC-003, FIX-SEC-004, ADR-0013, ADR-0014, ADR-0015, OD-W11-18, application half: FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008, FIX-VS-010, FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011, FIX-SVC-007, FIX-OPSW-008, live: FIX-DEP-003, FIX-DEP-008, OD-W11-08 |
| 06 | `FIX-PROD-003` | Load/performance baseline for critical journeys | FIX-OBS-002, FIX-DEP-002, FIX-VS-002, FIX-VS-004, FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008, OD-W11-10, OD-W11-16, OD-W11-17 |
| 07 | `FIX-PROD-004` | Failure drills for AI/payment/messaging/R2/Redis/Postgres | FIX-PROD-006, FIX-PROD-001, FIX-DATA-006, FIX-EVT-003B, FIX-DEP-005, FIX-DIAG-007, FIX-COM-006, FIX-ENG-006, OD-W11-16 |
| 08 | `FIX-PROD-005` | Privacy export/deletion operational test | FIX-ID-006, FIX-DIAG-008, FIX-HOME-005, FIX-ENG-004, ADR-0017, FIX-PROD-001, OD-W11-14, OD-W11-21, OD-ENG-004-02 |
| 09 | `FIX-PROD-007` | Paid-pilot readiness checklist | sign-off: FIX-DEP-003, FIX-DEP-008, FIX-PROD-001, FIX-PROD-002, FIX-PROD-003, FIX-PROD-004, FIX-PROD-005, FIX-PROD-006, FIX-PROD-008, FIX-VS-007, FIX-VS-008, FIX-VS-010, FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011, FIX-SVC-007, FIX-OPSW-008, live: OD-W11-06, OD-W11-10, OD-W11-11, OD-W11-12, OD-W11-13, OD-W11-14 |

Approved with W11-C5 in round 28 (unnumbered, so 01 to 09 keep their numbers): FIX-PROD-008, "Production activation: release gates, live providers and approved content, one switch at a time". It needs sequence 05's prerequisites (FIX-SEC-001 to FIX-SEC-004, ADR-0013 to ADR-0015) and starts once 05 has started; it runs beside 06 to 08; R-12 (erasure) is lifted before sequence 08's Production leg; and it closes before 09. Per switch it needs its decision record (OD-W11-06, OD-W11-20 and the counsel returns of OD-W11-14) and FIX-PROD-002's review of the boundary that switch opens; `live:` FIX-DEP-003 and FIX-DEP-008; `closing:` FIX-PROD-002. Sequence 09 therefore also depends on FIX-PROD-008 (its sign-off entries).

Rows named above that are not DONE on `main` today: FIX-VS-005 and FIX-VS-006 (Wave 5, READY), FIX-COM-006 (Wave 6, IN PROGRESS) and FIX-VS-007 (Wave 6, READY), FIX-ENG-006, FIX-VS-008 and FIX-VS-010 (Wave 7, READY); FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011, FIX-SVC-007 and FIX-OPSW-008 (Wave 8, approved in founder round 23, not built; FIX-SEC-005 and FIX-SVC-007 are the new rows whose catalog edit merged with pull request #447). Those Wave 8 rows are the ones round 23 named (OD-W8-16 A): the first five before invited users, FIX-OPSW-008 before real money (W11-C6, W11-C9).

**Reading a dependency cell** (Wave 8's convention, extended; outline section 2): entries before any prefix gate the start of the row's first part; a prefix (`live:` for a Production step, an owner gate or live use; a named part such as `application half:`, `payment and messaging:`, `Production rollback:`, `sign-off:`) applies to every entry after it up to the next prefix and gates only that part. Prefixed entries are not counted for eligibility to start; every entry must be met before the row is DONE. Every OD-W11 token, and every prefixed token, is unmet to the progress tooling by construction (it reads an unrecognised token as unmet), so no tool reads a gated row as eligible before its decision is recorded and the token is replaced by the record.

## Notes on the order

- **FIX-DEP-003 first, in two parts.** Part 1 needs no spend and no Production: the configuration with `null` IDs and the rules that accept `production` only behind their checks. `apply` already refuses while an ID is `null` (`deploy/railway/README.md`, `workspace.id`, `project.id`, `environment.id` row), so Part 1 can merge without anything existing. Part 2 is the owner's creation followed by `apply` and `verify` at the owner's cue. The row is DONE only when Part 2 is (as FIX-SEC-004's owner part, `docs/requirements/wave-2/FIX-SEC-004.md`).
- **Release before data.** FIX-DEP-008 delivers the separate migration credential "no later than the first Production release" (`docs/implementation/FIX-DEP-007-plan.md:27`), so it precedes any migration on Production and therefore the restore drill.
- **Runbooks before drills.** FIX-PROD-006 writes what a person does; FIX-PROD-004 then breaks each dependency and follows the runbook, and each drill corrects its runbook. Escalation names wait for FD-15 (OD-W11-09); the runbooks can merge with the role named and the person left as the open placeholder.
- **Restore before privacy.** FIX-PROD-005 must show that a restore does not bring back an erased person, so it follows FIX-PROD-001 (`docs/runbooks/postgresql-restore.md:100`).
- **Threat model and load wait for features.** The threat model's infrastructure half may start in group 1; its application half and the load baseline review and measure the journeys the pilot uses, so they wait for the Wave 5 to 7 slices and the Wave 8 rows round 23 named.
- **Activation is many small switches.** FIX-PROD-008 lifts one refusal of outline section 5 per reviewed change (R-2 to R-6, R-8 to R-12, R-15), each citing its record; none is batched with another, so any switch can be reversed alone. It starts after sequence 05 starts, runs beside 06 to 08, lifts R-12 before 08's Production leg, and closes before 09.
- **The checklist last, and kept true.** FIX-PROD-007's executable gate check runs in CI, so a later merge that adds a refusal or placeholder shows up on the checklist instead of hiding behind a signed page.
- **Not in this wave:** creating any account, project, zone, bucket or key; choosing a vendor; any value the register gives the owner or counsel; the Operations workbenches (Wave 8); Growth, Intelligence and Ecosystem (Waves 9 and 10); expansion beyond FD-01's pilot ZIP codes.

## What the founder approved (founder round 28 (2026-11-28))

The order above, the lane split (outline section 6), the start timing (OD-W11-02), the entry gates and the corrections W11-C1 to W11-C10, including the new row FIX-PROD-008. Approval moved the 9 drafts and FIX-PROD-008's draft from DRAFT to READY for planning.

## What approval does not settle

Approval does not create Production, authorise any spend, choose any vendor, create or seal any key, set any number (budget, RPO, RTO, retention, pilot volume, money limits, thresholds), approve any wording for real people, or decide go or no-go for the pilot. Each of those is its own `OD-W11-nn`, and each draft still needs its plan.
