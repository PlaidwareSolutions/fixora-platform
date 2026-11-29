# FIXORA
# Wave 11 Outline: Production Hardening / Controlled Paid Pilot

**Status:** Drafted 2026-11-27. **Approved by the owner, founder round 28 (2026-11-28), for its no-cost preparation** (OD-W11-01 A, OD-W11-02 A; `docs/01-business/founder-decisions/founder-round-28.md` on branch `docs/founder-round-23`): the order, the lanes, the start timing and corrections W11-C1 to W11-C10 with the new row FIX-PROD-008. Approval creates nothing: Production, every account and key, every spend and every value stay the owner's, counsel's, the CPA's or the broker's. This file is not a plan.
**Source of the wave:** Master Requirements Catalog (`docs/06-build/master-requirements-catalog.yaml`, 9 rows with `wave: 11`: lines 363-371, 408-416 and 2119-2181); Initial Deployment Specification (IDS, `docs/02-architecture/initial-deployment-specification.md`) sections 31, 32, 36, 37, 55 to 58, 67, 69 ("Hardening", items 28 to 33) and 73; Railway + Cloudflare Deployment Manifest (`docs/06-build/railway-cloudflare-deployment-manifest.md`) sections 1, 10, 14 to 16, 19 and 20; revised roadmap section 14 (Phase H exit gate, "Controlled paid pilot can complete transaction, refund, scope-change, failed-payment, failed-payout, and reconciliation scenarios", `docs/02-architecture/revised-roadmap.md:1000-1003`); Master Business Plan section 14 (release path "Sandbox -> internal alpha -> invited homeowner beta -> controlled paid pilot -> corridor expansion", `docs/01-business/master-business-plan.md:1006`) and section 16 (FD-15, FD-16); the operating model's permission boundaries (`docs/00-governance/claude-led-engineering-operating-model.md` section 6); every record that hands work to Wave 11 (section 4).
**Rule:** nothing here invents a founder, legal or commercial value, chooses a vendor, or creates or proposes creating an environment, account or key. Open decisions are `OD-W11-nn` in `founder-decisions-needed.md`. Where a source is silent this file says "the plan decides". Waves 5 to 7 are in progress. Wave 8 was opened by the owner in founder round 23 (2026-11-27; record `docs/01-business/founder-decisions/founder-round-23.md` on branch `docs/founder-round-23`); its package merged with PR #447 on 2026-11-28, but none of its rows is built. Waves 9 and 10 were opened in rounds 25 and 24 (PRs #482 and #473, not merged). Where this outline needs a fact from them it cites the row and says "not merged" or "not planned".

## 1. What Wave 11 is for

The catalog's words are "Production Hardening" (eight rows) and the progress report's roadmap adds "Controlled Paid Pilot" (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:258`, "The production environment, security and performance hardening, paid-pilot readiness checklist"). Three things:

1. **A Production environment that engineering has prepared and the owner has created.** Production is reserved to the owner: "production credentials, deployments and destructive data operations" and "external spend" (operating model section 6). Engineering writes the configuration, the rules that accept it, the release and rollback procedure and the checks; the owner decides whether, when and where it exists, pays for it and holds its keys (FIX-DEP-003, FIX-DEP-008).
2. **Evidence that Production is safe to put real people and real money on.** A restore from a real provider backup (FIX-PROD-001), a threat-model review (FIX-PROD-002), a measured load baseline (FIX-PROD-003), failure drills (FIX-PROD-004), an operational privacy test (FIX-PROD-005) and the runbooks with named escalation owners (FIX-PROD-006).
3. **A checklist the owner signs before a paid pilot (FIX-PROD-007).** It gathers every founder, counsel, CPA, broker and vendor item earlier waves deferred "before production", "before real money" or "before the paid pilot" (section 4) and every production refusal already in the code (section 5). Engineering can make the checklist complete and machine-checked; only the owner can tick most of it.

Domains built: none. Every row is platform, deployment or evidence work. Domain code changes only where a threat-model finding or a drill demands a fix, inside the owning domain (Constitution rules in `CLAUDE.md`).

## 2. The 9 catalog rows

Count check: the catalog on `main` has 248 rows (`grep -c '^- id:'` on the YAML; 242 until PR #447 added Wave 8's six rows on 2026-11-28), 9 with `wave: 11`: FIX-DEP-003, FIX-DEP-008 and FIX-PROD-001 to 007. The progress report's Wave 11 total (9, `COFOUNDER_DEVELOPMENT_PROGRESS.md:183`) agrees. Every row carried `deps: '-'`; this change fills the column (W11-C1) and adds FIX-PROD-008 (W11-C5), so this branch holds 10 Wave 11 rows and 249 in all (section 10.1).

"Real dependencies" come from the specifications, the merged records and the code. A named predecessor is DONE on `main` unless marked "Wave 5/6/7, not merged", "Wave 8, not merged" (approved in round 23, not built). Owner, counsel and vendor gates are `OD-W11-nn` tokens.

**Reading a dependency cell (Wave 8's convention, extended).** Entries before any prefix gate the start of the row's first part (its no-cost, no-Production part). A prefix applies to every entry after it in the cell, up to the next prefix: `live:` marks a Production step, an owner gate or live use (it gates the part that touches Production or real people, not the build); a named part (for example `application half:`, `payment and messaging:`, `Production rollback:`, `sign-off:`, `closing:`) gates only that part. Prefixed entries are not counted for eligibility to start, and every one of them must be met before the row is DONE. The progress tooling reads any token it does not recognise as unmet, so a prefixed entry can never make a row look eligible early.

### 2.1 What exists on `main` today (the starting point)

- **Environments.** Development and Staging only, each ten Railway services in US East, under one shared $50 monthly monitored budget (`deploy/railway/staging.json`, `budget.shared: [development, staging]`). Production does not exist: the Railway rules accept `development` and `staging` only (`scripts/railway/rules.mjs:83`), the Cloudflare and R2 rules say "production is FIX-DEP-003's and the owner's" (`scripts/cloudflare/rules.mjs:41`, `scripts/cloudflare/r2-rules.mjs:43-44`), the restore drill refuses `production` (`scripts/recovery/restore-drill-rules.mjs:33`), and the smoke and spend tools refuse it (`scripts/railway/smoke.test.mjs:632`, `scripts/railway/spend.test.mjs:949`).
- **Domain.** A temporary zone, `nawazcoded.me`, on the Cloudflare account owned by `solutions@plaidware.com` (`deploy/cloudflare/README.md:19`; OD-DEP-004-01, "until the product domain is chosen", `docs/implementation/FIX-DEP-004-plan.md:111`).
- **Release.** Every merge reaches Development and Staging after CI; the API's pre-deploy step runs the migrations with the application's own database login; the workers wait for the ledger; a read-only smoke check runs by hand (`deploy/railway/README.md`, "Release order on Development and Staging", lines 534-575; FIX-DEP-007). A Staging "bad deployment" procedure exists (`deploy/railway/README.md:675`); no Production rollback exists.
- **Backups.** None in either environment by decision (OD-DATA-006-02); the declared posture is `providerBackups: none`, `pitr: false` (`deploy/railway/staging.json`, `recovery`); a logical restore drill passed on both (FIX-DATA-006; `docs/runbooks/postgresql-restore.md:17-19`: item 16 "met at Production", RPO and RTO "Not set").
- **Runbooks.** Thirteen runbook files in `docs/runbooks/`, ten of them listed in its `README.md` index; of the twelve IDS section 57 requires (`initial-deployment-specification.md:2259-2275`), "PostgreSQL restore" and "R2 upload failure" exist, and "Bad deployment rollback" exists for Staging only. The index hands the rest to FIX-PROD-006 and the Production drill to FIX-PROD-001 (`docs/runbooks/README.md:19-20`).
- **Observability.** Vendor-neutral metrics, tracing and error reporting (FIX-OBS-002) and workflow health metrics (FIX-OBS-003); no vendor chosen (`COFOUNDER_DEVELOPMENT_PROGRESS.md:163`).
- **Providers.** Stytch in its test environments (`deploy/railway/README.md:72-118`); Anthropic adapter merged off, refused in production (`apps/ai-worker/src/analysis/real-provider/config.ts:93`); payment port with a scripted fake only (FIX-COM-006 IN PROGRESS, `docs/requirements/wave-6/FIX-COM-006.md`); no email adapter (FIX-ENG-006 READY, not built); background checks behind a refusing port in every environment (`apps/api/src/composition/supply.ts:222`).
- **Privacy.** Export and erasure built (FIX-ID-006 DONE), erasure **switched off** until the owner's activation steps (`docs/runbooks/account-erasure.md`, "Switching it on").
- **Threat model.** No threat-model document exists in `docs/` (the term appears only in the catalog row). Several merged requirements record their `/security-review` box as open (`COFOUNDER_DEVELOPMENT_PROGRESS.md`, section 4 entries for FIX-HO-001, FIX-HO-002, FIX-DIAG-003, FIX-HO-003).
- **Load.** No load tool, no target: every app specification says "Numeric SLOs should be finalized with production telemetry rather than invented here" (`docs/03-apps/homeowner-app-specification.md:323`, and the same line in the technician, operations, contractor and management specifications).

### 2.2 Lane A: Production environment and release

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-DEP-003 | Create Railway Production project and ten resources | - | FIX-DEP-001, FIX-DEP-002, FIX-DEP-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-001, FIX-SEC-002, FIX-DATA-006, ADR-0015; live: OD-W11-03, OD-W11-04, OD-W11-05, OD-W11-15 | Part 1 (engineering, no spend): `production` configuration for Railway, Cloudflare and R2 with every ID `null` and the owner's values (region, budget, `providerBackups`, `pitr`) left unset (`null`); the rules extended to accept it and to refuse `apply` on `production` while any ID or any of those values is unset; sealed-variable names only. Part 2 (owner): the owner creates the project, zone and bucket and seals the keys; engineering then runs `apply` and `verify` at the owner's cue. W11-C2 |
| FIX-DEP-008 | Production promotion/rollback process | - | FIX-DEP-007, FIX-DATA-002, FIX-OBS-001; OD-W11-23; live: FIX-DEP-003, OD-W11-07, OD-W11-15 | Promotion Staging to Production behind an owner approval, the separate migration credential (M8), the Production rollback and ahead-tolerance (M5), a read-only Production smoke check, the manifest/IDS wording (M13, OD-DEP-007-03). W11-C3 |
| FIX-PROD-001 | Production backup restore drill | - | FIX-DEP-003, FIX-DEP-008, FIX-DATA-006; OD-W11-05, OD-W11-16 | Restore from a real provider backup into a scratch target, measure the restore time as the RTO input, write the production-readiness specification's recovery section with the owner's values (W11-C4) |

### 2.3 Lane B: Hardening evidence

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-PROD-006 | Operational runbooks and escalation ownership | - | FIX-DATA-006, FIX-OBS-002, FIX-OBS-003, FIX-EVT-003B, FIX-HO-001, FIX-DIAG-007; OD-W11-19; payment and messaging: FIX-COM-006 (Wave 6, not merged), FIX-ENG-006 (Wave 7, not merged); Production rollback: FIX-DEP-008; live: OD-W11-09 (FD-15 values) | The nine missing IDS section 57 runbooks and the Production versions of the three that exist; an escalation owner per runbook from FD-15 |
| FIX-PROD-002 | Security threat-model review and remediation | - | FIX-SEC-001 to FIX-SEC-004, ADR-0013 to ADR-0015; OD-W11-18; application half: the pilot feature set, FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008, FIX-VS-010 (Waves 5 to 7, not merged), FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011, FIX-SVC-007, FIX-OPSW-008 (Wave 8, not merged; W11-C6); live: FIX-DEP-003, FIX-DEP-008, OD-W11-08 | A written threat model of the Production deployment and the pilot journeys; findings rated; the plan's remediation rule; residual risk accepted by the owner |
| FIX-PROD-003 | Load/performance baseline for critical journeys | - | FIX-OBS-002, FIX-DEP-002, FIX-VS-002, FIX-VS-004, FIX-VS-005, FIX-VS-006, FIX-VS-007, FIX-VS-008 (the IDS section 67 journeys); OD-W11-10, OD-W11-16, OD-W11-17 | Measured latency, throughput and queue behaviour at the pilot volume the owner states; a baseline, not a pass/fail target |
| FIX-PROD-004 | Failure drills for AI/payment/messaging/R2/Redis/Postgres | - | FIX-PROD-006, FIX-PROD-001, FIX-DATA-006, FIX-EVT-003B, FIX-DEP-005, FIX-DIAG-007, FIX-COM-006 (Wave 6), FIX-ENG-006 (Wave 7); OD-W11-16 | One drill per dependency following its runbook; the IDS section 67 failure list where a drill reaches it; each drill's finding amends its runbook |
| FIX-PROD-005 | Privacy export/deletion operational test | - | FIX-ID-006, FIX-DIAG-008, FIX-HOME-005, FIX-ENG-004, ADR-0017, FIX-PROD-001; OD-W11-14, OD-W11-21, OD-ENG-004-02 | Export and erasure run end to end on the Production configuration with a synthetic person, including every processor that holds personal data and the deletion-after-restore case |

### 2.4 Lane C: Pilot readiness

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-PROD-007 | Paid-pilot readiness checklist | - | none for the checklist document; sign-off: FIX-DEP-003, FIX-DEP-008, FIX-PROD-001 to FIX-PROD-006, FIX-PROD-008, FIX-VS-007 (Wave 6), FIX-VS-008, FIX-VS-010 (Wave 7), FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011 with FIX-SVC-007 (Wave 8, before invited users), FIX-OPSW-008 (Wave 8, before real money); live: OD-W11-06, OD-W11-10 to OD-W11-14 | The checklist (every deferred item of section 4 and every gate of section 5, each with its owner and evidence), an executable check of the release gates, and the pilot evidence record (OD-W11-12) |

### 2.5 The new row (section 10; approved in founder round 28 (2026-11-28); catalog row added in this change)

Its draft is `docs/requirements/wave-11/FIX-PROD-008.md` (READY for planning), moved from `docs/execution/wave-11/proposed-rows/` with the catalog edit.

| ID | Title | Real dependencies | Why |
|---|---|---|---|
| FIX-PROD-008 (W11-C5) | Production activation: release gates, live providers and approved content, one switch at a time | FIX-SEC-001 to FIX-SEC-004, ADR-0013 to ADR-0015 (sequence 05's prerequisites; it starts once 05 has started); per switch: its decision record (OD-W11-06, OD-W11-20, counsel returns of OD-W11-14) and FIX-PROD-002's review of the boundary that switch opens; live: FIX-DEP-003, FIX-DEP-008; closing: FIX-PROD-002 | Section 5 lists fifteen production refusals in code and tooling; eleven of them (R-2 to R-6, R-8 to R-12, R-15) have no row that lifts them. Each lifts only by a reviewed change citing a decision record (precedent: FIX-DIAG-007, "activation is a reviewed change at the owner's cue", `docs/requirements/wave-2/FIX-DIAG-007.md` status line). No other row owns those changes; FIX-DEP-003 holds variable names only and FIX-PROD-007 is a checklist (G-4) |

## 3. Who does what

Wave 11 is mostly not engineering. The split below is what every draft repeats in its own "Who does what" section.

| Actor | Does | Never does |
|---|---|---|
| **Engineering (the lead and reviewers)** | Writes configuration with `null` IDs and sealed-variable names; extends the rules and tools to accept `production` behind their checks; writes the release, rollback and smoke procedures, the runbooks, the threat model, the load and drill scripts, the privacy test, the checklist and its executable gate check; runs drills and tests on Staging; runs Production steps only at the owner's cue and only those the owner approves; fixes findings inside the owning domain | Creates an account, project, zone, bucket or key; chooses a vendor; sets a number the register marks as the owner's; touches Production without the owner's go; deletes data in Production; calls a check "passed" when a dependency was unreachable |
| **Owner (founder)** | Decides whether, when and where Production exists and its budget (OD-W11-03); buys or names the product domain (OD-W11-04); turns on and pays for backups and sets RPO, RTO and retention (OD-W11-05); creates every live provider account, signs its terms and seals its keys (OD-W11-06); approves each Production promotion and destructive step (OD-W11-15); decides the pilot shape, money limits, evidence and go/no-go (OD-W11-10 to OD-W11-13); names escalation owners and support hours (FD-15); sends the counsel, CPA and broker package (OD-W11-14); accepts residual security risk (OD-W11-18) | (no limit; the owner may also waive, which the checklist records as a waiver, not as met) |
| **Counsel** | Terms of service and privacy notice text and versioning (OD-ID-001-01); the open value lists (OD-W3-02 credentials, OD-W3-09 document retention); safety templates and recommendation codes (OD-W2-04, OD-W2-07); FD-13 wording; messaging consent and content (OD-W7-12 to OD-W7-14); payment terms, disputes, retention (OD-W6-12 to OD-W6-14); deletion in backups and after a restore (OD-DATA-006-05); deletion at processors (counsel brief question 1.4); holds on job records (OD-ENG-004-02); contractor agreement wording (OD-W3-01) | |
| **CPA** | Sales tax on repair, parts and fee (OD-W6-10, FD-11 F-1, FD-01 F-3); payee identity and payout tax reporting (OD-W6-11); retention of payment, tax and claims records (OD-W6-14, FD-14 F-3) | |
| **Insurance broker** | Contractor insurance minimums and additional-insured status (OD-W3-03, FD-07); with counsel, claims and remediation (OD-W6-16) | |
| **Vendors** | Live environments and production keys under signed terms: Stytch live (OD-HO-001-04 follow-ups), Anthropic production key with US geography (`anthropic-terms-acceptance-2026-11-14.md:37-41`), the payment provider (OD-W6-17, not chosen), the email provider (OD-W7-15, not chosen), the background-check provider (OD-W3-04, not chosen), an observability sink (none chosen); Railway and Cloudflare for the Production resources | |

## 4. Hand-offs, gaps and ambiguities inherited from earlier waves

**Hand-offs that name Wave 11, Production, real money or the paid pilot (each stays open in its own register; Wave 11 closes or re-hands each):**

- **H-1, FIX-DEP-003 is named as the owner of Production by every Wave 0 deployment row** ("Production Railway project creation (`FIX-DEP-003`, Wave 11)", the Out of Scope line of FIX-DEP-001, 002, 004, 005, 006 and 007 and FIX-SEC-001 to 003, e.g. `docs/requirements/wave-0/FIX-DEP-007.md:183`) and by the rules of section 2.1. The Railway README's "Before Production" section hands one item to it: automatic matching is refused in production and switching it on needs "a reviewed change ... and the owner's yes" (`deploy/railway/README.md:692-702`).
- **H-2, where Production lives (OD-DEP-001-06).** "Whether Production needs a workspace of its own with a real hard limit: a workspace limit stops every workload in that workspace, databases included" (`docs/implementation/FIX-DEP-001-plan.md:78`); answered for Staging only (`deploy/railway/README.md`, "Deliberately not here").
- **H-3, the product domain (OD-DEP-004-01).** The temporary zone stands "until the product domain is chosen" (`FIX-DEP-004-plan.md:111`).
- **H-4, the separate migration credential (finding M8).** The single application login is accepted for Development and Staging "until FIX-DEP-008 delivers the separate migration credential, no later than the first Production release" (`docs/implementation/FIX-DEP-007-plan.md:27`, `:119`).
- **H-5, Production rollback and the ahead-tolerance (finding M5).** The migration gate's tolerance of a ledger ahead of the build is "adopted for Development and Staging only, and its acceptance for Production stays FIX-DEP-008's" (`FIX-DEP-007-plan.md:29`); "the runbook and Production rollback stay FIX-DEP-008's" (`:34`); a database ahead of the code fails closed as drift and "would block a rollback deployment" (`docs/implementation/FIX-DATA-002-plan.md:384`).
- **H-6, release order wording (OD-DEP-007-03, finding M13).** Web clients redeploy alongside the API on the test environments, a recorded deviation; "the manifest section 14 and IDS section 36 text is reconciled when FIX-DEP-008 defines the Production release" (`FIX-DEP-007-plan.md:121`).
- **H-7, one immutable build (OD-DEP-007-05).** "Whether Production must reuse the exact tested build, which needs a container registry, a new kind of infrastructure and spend" (`FIX-DEP-007-plan.md:123`).
- **H-8, backups and recovery (OD-DATA-006-02 to -06).** IDS item 16 "Backups are configured" is met at Production; RPO, RTO, frequency and retention are "set in the production-readiness specification from FIX-PROD-001's restore times" (`docs/implementation/FIX-DATA-006-plan.md:93`, `:112`); deleted data in backups is counsel's (`:114`; counsel brief question 6, `counsel-brief-2026-11.md:40`); encryption "decided when backups are turned on" (`postgresql-restore.md:19`); "No real user file may be stored before Production's protection is chosen" (`docs/runbooks/r2-deletion-and-recovery.md:34`). The Deployment Manifest makes the restore test "mandatory before paid production" (`railway-cloudflare-deployment-manifest.md:244`).
- **H-9, the FIX-DATA-006 hand-offs.** FIX-PROD-001 reuses the drill against a provider backup and gives the RTO input; FIX-PROD-004 owns the failure drills; FIX-PROD-005 the deletion test after a restore; FIX-PROD-006 the remaining IDS section 57 runbooks, "Redis unavailable" included (`FIX-DATA-006-plan.md:38`; `postgresql-restore.md:117-122`). The drill's standing approval "is reviewed at FIX-PROD-001" (`docs/runbooks/restore-drill.md:20`).
- **FIX-PROD-005 note.** G-SVC-DEL-1 must be closed before this test can pass.
- **H-10, FD-14 F-5.** "No requirement before FIX-PROD-005 (Wave 11) owns retention or deletion" testing (`FD-14-retention-consent.md:69`).
- **H-11, erasure is switched off.** The owner's steps (compose the Trust & Risk consumer, activate a `trust-risk.deletion-veto-window` version, then the 14-day delay) are not done (`docs/runbooks/account-erasure.md`, "Switching it on"); Engagement's erasure with holds on related records is open (OD-ENG-004-02, `docs/execution/wave-7/founder-decisions-needed.md`).
- **H-12, bucket-wide storage credentials.** Accepted for Development and Staging; "a prefix-limited token or a separate export bucket is decided before Production" (`account-erasure.md:70`; `docs/implementation/FIX-ID-006-plan.md:214`); the media worker's reach and confinement "before Production" (`docs/implementation/FIX-DIAG-009-plan.md:79`, `:139`, lead item L-1).
- **H-13, the beta entry checklist.** Nineteen items, "Invited real users" being "the owner's call" (`docs/runbooks/diagnosis-slice.md:127-155`), item 19 "Before Production".
- **H-14, the AI provider.** `PRODUCTION_PROVIDER_TERMS_SIGNED = false` (`config.ts:93`); the terms were accepted on 2026-11-14 and the constant flips "citing this record", then "the production key (the founder's, never the bake-off key) is sealed" with US geography (`anthropic-terms-acceptance-2026-11-14.md:35-41`); the AI spend ceiling is revisited before beta (beta checklist item 7, OD-W2-12).
- **H-15, the identity provider.** A production process must use Stytch's live environment (`platform/auth-stytch/src/config.ts:97-104`); terms, DPA and prices "must be re-checked before the first production use" (`OD-HO-001-04-identity-provider.md:10`, `:51-55`).
- **H-16, staff access to real data (ADR-0015 rule R-1).** "Rule R-1 keeps `operations-web` offline, with no staff use of real data, until all four parts of FIX-SEC-004 are done" (`docs/adr/ADR-0015-staff-edge-access.md:7`); FIX-SEC-004 Part 2 is the owner's and not done, Part 4 is not built (`docs/requirements/wave-2/FIX-SEC-004.md` status line).
- **H-17, minimal Operations surfaces the founder required before invited users and real money.** OD-W5-02 option B, "a minimal Operations action surface is pulled forward before any invited homeowner has real work performed" (`docs/execution/wave-5/founder-decisions-needed.md:42`), and OD-W6-08 option B, "a small Operations payment screen is built before any real money moves" (`docs/execution/wave-6/founder-decisions-needed.md:118`). FIX-SVC-005 records the first "does not exist yet and is due before invited users" (`docs/requirements/wave-5/FIX-SVC-005.md:104`). **Founder round 23 (2026-11-27, OD-W8-02 with OD-W8-16, option A) named the rows:** staff sign-in (FIX-SEC-005), dispatch (FIX-OPSW-006), credentials (FIX-OPSW-007) and service exceptions (FIX-OPSW-011 with FIX-SVC-007) come first as the minimal Operations surface before invited users; the payment screen (FIX-OPSW-008) waits for real money (Wave 11). All are Wave 8, approved, not built (W11-C6).
- **H-18, real money waits for Production (OD-W6-09) and the paid-pilot half of Phase H is Wave 11 evidence (W6-C5).** `founder-round-18.md:18`; `docs/execution/wave-6/outline.md:85`, `:118`, `:151`. The payment provider is not chosen (OD-W6-17, `wave-6/founder-decisions-needed.md:208`). Live keys are "Wave 11" (`docs/requirements/wave-6/FIX-COM-006.md:103`).
- **H-19, counsel and CPA on money.** OD-W6-10 to OD-W6-14 (`counsel-cpa-package-2026-11-wave6.md`); FD-11 F-1 to F-6, "Before real money (Wave 11)" (`FD-11-merchant-of-record.md:40-45`); FD-01 F-3 sales tax "Before the paid pilot" (`FD-01-launch-corridor.md:71`); FD-14 F-3 payment and claims retention "Before the paid pilot" (`FD-14-retention-consent.md:67`).
- **H-20, Wave 7 content gates.** Email stays off until counsel answers OD-W7-12 and the founder picks a provider (OD-W7-03, OD-W7-15, `founder-round-19.md`); the Engagement release composition refuses unapproved template wording (`docs/implementation/FIX-ENG-002-plan.md:186`); the FD-13 release gate refuses interim warranty wording (`FD-13-warranty-insurance-language.md:36`); whether Fixora offers a workmanship guarantee is due "Before the paid pilot" (FD-13 F-2, `:43`).
- **H-21, supply gates.** Counsel and the broker owe the credential list, insurance minimums and document retention (OD-W3-02, 03, 09; `counsel-round-14.md`); the background-check provider is not chosen and the port refuses (`supply.ts:222`); the interim contractor agreement is `null` in production (`supply.ts:201`; `contractor-agreement-interim-2026-11.md:53-54`); licensing answers are "needed before the first real contractor onboards, which precedes the paid pilot" (`counsel-annex-licensing-2026-11.md:15`); a suspended technician's return path is "built before the paid pilot" (OD-SUP-003-02, `docs/implementation/FIX-RISK-012-plan.md:17`; FIX-RISK-012 DONE).
- **H-22, terms of service and privacy notice.** "Fixora has no terms of service and no privacy notice" (`counsel-brief-2026-11.md:173`); needed for "Any real user signing up" (`:37`, OD-ID-001-01).
- **H-23, founder register items due before pilot or launch.** FD-15 (support hours, escalation roster, incident ownership; "Required before pilot"; OPEN; earliest Wave 8; round 23, OD-W8-05 option B, kept Wave 8 to age only, so the FD-15 values land in Wave 11 before the pilot, OD-W11-09) and FD-16 (Day-100/200/300 thresholds; "Required before launch"; OPEN; earliest Wave 11) (`COFOUNDER_DEVELOPMENT_PROGRESS.md:159-160`); FD-03, FD-04 (before beta), FD-05, FD-06 (before activation), FD-07, FD-08, FD-12 (before paid pilot), FD-09, FD-10 OPEN (`:147-156`).
- **H-24, numeric SLOs** "should be finalized with production telemetry" (five app specifications, section 18 or equivalent; `homeowner-app-specification.md:323`).
- **H-25, the Redis key convention** `fixora:<environment>:<queue>` is "implemented in no environment (finding DEP2-1, owner unassigned)" (`deploy/railway/README.md`, "Deliberately not here").

**Gaps found while deriving dependencies:**

- **G-1, the catalog's dependency column is empty for all nine rows.** Every row carries `deps: '-'` (catalog YAML lines 369, 414, 2125, 2134, 2143, 2152, 2161, 2170 and 2179), although FIX-PROD-001 cannot run without a Production database (FIX-DEP-003) and FIX-PROD-007 gathers every other row. Correction W11-C1.
- **G-2, FIX-DEP-003's title names Railway only.** The Cloudflare zone, hostnames and edge baseline, the Production R2 bucket and the Stytch live configuration are all handed to FIX-DEP-003 by the rules (section 2.1, H-1) but not by its title. And "Create" reads as an action engineering may not take (operating model section 6). Correction W11-C2.
- **G-3, the production-readiness specification does not exist.** IDS section 56 says "The production-readiness specification should assign numeric RPO/RTO" (`initial-deployment-specification.md:2255`) and OD-DATA-006-03 points to it; no such document is in `docs/` (`ls docs/02-architecture docs/05-platform`). Correction W11-C4.
- **G-4, no row lifts the production refusals.** Section 5 lists them; each needs a reviewed change citing a decision record; FIX-PROD-007 is a checklist and FIX-DEP-003 holds variable names. FIX-PROD-008 (W11-C5, approved in founder round 28).
- **G-5, the minimal Operations surfaces of H-17 had no row; round 23 named them.** The invited-users set is FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-011 with FIX-SVC-007; the real-money screen is FIX-OPSW-008 (OD-W8-16 A). Correction W11-C6 records Wave 11's dependency on exactly those rows without pulling any of them into Wave 11.
- **G-6, Wave 11 has no vertical slice.** The Phase H gate's paid-pilot half (W6-C5) lands on FIX-PROD-007, whose catalog title is a checklist. Whether the six scenarios must happen with real money is undefined (A-2; OD-W11-12). Correction W11-C7.
- **G-7, nine of the twelve IDS section 57 runbooks are missing** (section 2.1); "Bad deployment rollback" exists for Staging only. FIX-PROD-006 writes them; FIX-DEP-008 owns the rollback one.
- **G-8, escalation ownership needs FD-15, which no Wave 11 row decides.** FIX-PROD-006's title includes "escalation ownership"; the roster is a founder decision (OD-W11-09), and round 23 left its values to before the pilot (OD-W8-05 option B). Correction W11-C8.
- **G-9, Production alerting needs a sink that does not exist.** FIX-OBS-002 is an abstraction; no vendor is chosen. A runbook that says "when the alert fires" needs something to fire (OD-W11-06, OD-W11-22).
- **G-10, no load tool and no volume input.** FIX-PROD-003 needs a stated pilot volume (OD-W11-10) and a load-generation tool; adding a tool is a dependency choice the plan records (Build System Reference rules), not a vendor.
- **G-11, no threat model and open security-review boxes.** Section 2.1. FIX-PROD-002 starts from nothing written, plus the open boxes and the "before Production" items H-12, H-13 item 19 and H-16.
- **G-12, the beta has no row.** The release path puts an invited, unpaid homeowner beta before the paid pilot (`master-business-plan.md:1006`), and "invited users are only ever on production" (`apps/ai-worker/src/analysis/real-provider/config.ts:91`). So Production would host the beta first. Neither the catalog nor any wave names the beta. Correction W11-C9; OD-W11-10.

**Ambiguities in the sources:**

- **A-1, "Create" against the permission boundary.** FIX-DEP-003's title says "Create Railway Production project"; operating model section 6 reserves "production credentials, deployments" and "external spend" to the owner and delegates "preparing deployment configuration for review". This outline reads FIX-DEP-003 as prepare plus apply at the owner's cue (W11-C2).
- **A-2, what "controlled paid pilot can complete ... failed-payment, failed-payout ... scenarios" requires.** Real money failures cannot be scheduled. Options in OD-W11-12.
- **A-3, where drills and load tests run.** FIX-PROD-001 says "Production"; FIX-PROD-003 and 004 do not. Running destructive drills where real people are is the owner's (OD-W11-16).
- **A-4, "remediation" is unbounded.** FIX-PROD-002 could absorb any amount of work. The plan sets a severity rule; residual risk is the owner's (OD-W11-18).
- **A-5, "immutable artifact".** IDS section 36 and Manifest section 15 say "build immutable artifact/image"; the test environments rebuild from the same commit (H-7; OD-W11-07).
- **A-6, "launch".** FD-16 and FD-13 are "Required before launch"; whether the paid pilot is the launch is not stated (OD-W11-13).
- **A-7, recovery tiers against deletion.** IDS section 56 asks for the lowest RPO for identity; FD-14 statement 2 deletes the person. A restore can bring an erased person back (`FIX-DATA-006-plan.md:35`). Counsel (OD-DATA-006-05) and FIX-PROD-005.

## 5. Production refusals already in the code and tooling

Every item below fails closed in production today. Four already have a row that lifts them: R-1 (FIX-DEP-003 Part 1 and FIX-DEP-008), R-7 (the background-check adapter row that follows OD-W3-04), R-13 (FIX-ENG-006) and R-14 (FIX-SEC-005 with the OD-W8-13 owner actions). The other eleven, R-2 to R-6, R-8 to R-12 and R-15, are lifted by no catalogued row; W11-C5 proposes FIX-PROD-008 to lift them one at a time, each by a reviewed change citing its record.

| # | Refusal | Where | What lifts it | Who decides |
|---|---|---|---|---|
| R-1 | Tools accept only `development` and `staging` | `scripts/railway/rules.mjs:83`; `scripts/cloudflare/rules.mjs:41`; `scripts/cloudflare/r2-rules.mjs:43-44`; `scripts/recovery/restore-drill-rules.mjs:33`; smoke and spend tests | FIX-DEP-003 Part 1 and FIX-DEP-008, behind their own checks | Owner (OD-W11-03) |
| R-2 | The real AI provider is refused in production until the signed-terms constant flips | `apps/ai-worker/src/analysis/real-provider/config.ts:93`, `:133-141` | A reviewed change citing `anthropic-terms-acceptance-2026-11-14.md`, then the owner's sealing session | Owner (key), engineering (change) |
| R-3 | The Diagnosis release gate refuses placeholder governance | `apps/api/src/composition/diagnosis.ts:155`; `apps/ai-worker/src/bootstrap.ts:383` | Counsel's safety values and codes (OD-W2-04, OD-W2-07) recorded as governed versions | Counsel |
| R-4 | Diagnosis media processing must not be on in production | `apps/ai-worker/src/media/processing-config.ts:303-308` | "a later, reviewed change" (founder round 20 D-3) | Owner |
| R-5 | Automatic matching refused in production | `apps/worker/src/fulfillment-config.ts:74-81` | Reviewed change and "the owner's yes" (`deploy/railway/README.md:692-702`) | Owner |
| R-6 | The contractor agreement reads as not available in production | `apps/api/src/composition/supply.ts:199-201` | Counsel's agreement wording as a governed version (OD-W3-01) | Counsel |
| R-7 | Background checks refuse in every environment | `apps/api/src/composition/supply.ts:222` | A provider pick (OD-W3-04, FD-08), its terms, an adapter | Owner (vendor), counsel (FCRA) |
| R-8 | Stytch must be `live` when `APP_ENV` is production | `platform/auth-stytch/src/config.ts:97-104` | The owner creates the live environment and seals its keys | Owner |
| R-9 | Engagement refuses template wording not approved before real users | `docs/implementation/FIX-ENG-002-plan.md:186` | Counsel's content rules (OD-W7-13) | Counsel |
| R-10 | Interim warranty wording refused for real users | `FD-13-warranty-insurance-language.md:36` | Counsel's FD-13 wording | Counsel |
| R-11 | Interim safety lists and templates refused by a release composition | `docs/01-business/founder-decisions/safety-wording-interim-2026-11.md:10`, `:129` | Counsel's lists (OD-W2-04, OD-W2-07) | Counsel |
| R-12 | Account and media erasure switched off | `docs/runbooks/account-erasure.md`, "Switching it on" | The owner's three steps, then FIX-PROD-005 | Owner |
| R-13 | Email delivery not built; off by decision | `docs/requirements/wave-7/FIX-ENG-006.md` (READY); OD-W7-03 | Provider pick (OD-W7-15), counsel (OD-W7-12), FIX-ENG-006 | Owner, counsel |
| R-14 | Staff hosts have no public address; staff use of real data refused | `docs/adr/ADR-0015-staff-edge-access.md:7`, `:19` | FIX-SEC-005 (Wave 8, approved in round 23; it carries FIX-SEC-004 Part 4) and the OD-W8-13 owner actions (hostnames, Cloudflare Access, allow-lists), then ADR-0015 rule R-1 lifts | Owner, engineering |
| R-15 | No live payment provider: the payment port has a scripted fake only, and any live key is Wave 11's | `docs/requirements/wave-6/FIX-COM-006.md:103` | A provider pick (OD-W6-17), its signed terms, the owner's sealing session, then a reviewed change composing the live adapter in production; real money only within OD-W11-11's limits | Owner (vendor, key, money), CPA and counsel (OD-W6-10 to OD-W6-14) |

**Permanent refusals (never lifted; not switches).** Two production refusals are test seams and stay closed for good; no row lifts them and FIX-PROD-007's executable gate check whitelists them by name, so they never read as an open item:

- `apps/ai-worker/src/bootstrap.ts:186`: an injected AI provider (a test seam) is refused in production.
- `apps/ai-worker/src/analysis/real-provider/controlled-run.ts:167`: the controlled one-request real-provider run is refused in production (and with `APP_ENV` unset).

The plan of FIX-PROD-007 confirms this list is complete by searching the code again when it starts; this table is the 2026-11-27 reading, not a guarantee.

## 6. Lanes (approved, founder round 28 (2026-11-28))

| Lane | Requirements, in order | Owner | Notes |
|---|---|---|---|
| A - Environment and release | FIX-DEP-003 (Part 1, then Part 2 at the owner's cue), FIX-DEP-008, FIX-PROD-001 | platform | Part 1 of FIX-DEP-003 and the written half of FIX-DEP-008 need no spend and no Production; everything live waits for OD-W11-03 |
| B - Hardening evidence | FIX-PROD-006, FIX-PROD-002, FIX-PROD-003, FIX-PROD-004, FIX-PROD-005 | platform | Mostly on Staging and in CI; each Production step at the owner's cue. FIX-PROD-006 before FIX-PROD-004 so drills follow written runbooks |
| C - Activation and pilot | FIX-PROD-008, FIX-PROD-007 | platform | FIX-PROD-008 is many small reviewed changes, each waiting on its own record; FIX-PROD-007 last |

Concurrency: Wave 11 runs inside the shared slot limit the lead sessions run, earlier waves keeping priority (the owner's maximum-parallelism instruction of 2026-11-27), with disjoint files, the integration mutex and reserved migration numbers of the lane tooling. Wave 11 rows touch `deploy/`, `scripts/`, `docs/runbooks/` and `docs/` mostly, so they conflict little with domain lanes.

## 7. What can start when

1. **No feature dependency, no spend; may start now (question 1 of the round, OD-W11-01 with OD-W11-02, approved in founder round 28 (2026-11-28)):** FIX-DEP-003 Part 1 (configuration with `null` IDs and the owner's values unset; the rules extended); the written half of FIX-DEP-008 (procedure, migration-credential design, the release and rollback procedure rehearsed on Staging, smoke check against a fixture); FIX-PROD-006's runbooks for dependencies that exist (PostgreSQL, Redis, R2, Railway, Cloudflare, authentication, AI); the threat model's infrastructure part (FIX-PROD-002); the checklist document (FIX-PROD-007, open items only). Each of these parts' build dependencies (the entries before any prefix in section 2, `live:` and later-part entries not counted) is DONE or accepted on `main` today; OD-W11-18, 19 and 23 were adopted with the round (register section 1.1 (b)). Their Production, owner and later-part entries keep each row from being DONE until they are met.
2. **Needs Production to exist (OD-W11-03 and the owner's creation):** FIX-DEP-003 Part 2, FIX-DEP-008's first Production promotion, FIX-PROD-001, the Production legs of FIX-PROD-004 and FIX-PROD-005.
3. **Needs the pilot's features merged (Waves 5 to 7, and the Wave 8 rows round 23 named: FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011 with FIX-SVC-007, and FIX-OPSW-008 for real money):** FIX-PROD-002's application part, FIX-PROD-003, the payment and messaging drills of FIX-PROD-004, FIX-PROD-006's payment and messaging runbooks.
4. **Needs the owner, counsel, the CPA, the broker and vendors:** FIX-PROD-008's switches (it starts once sequence 05 has started and runs beside 06 to 08; R-12 is lifted before FIX-PROD-005's Production leg; it closes before 09) and FIX-PROD-007's sign-off.

No Wave 11 row depends on Wave 9 (Growth, Intelligence) or Wave 10 (Ecosystem) by its real dependencies. The catalog's wave order puts them first; that is order, not dependency (Build System Reference: "A later wave may begin early only when dependencies are satisfied", `docs/00-governance/claude-build-system-reference.md:388`). Starting group 1 early is OD-W11-02, decided A in round 28.

## 8. Boundaries

**With Waves 5 to 7 (in progress).** Wave 11 changes no domain rule. It needs their exit slices merged to review, load-test and drill the pilot journeys. It switches on nothing they built except through FIX-PROD-008 and a decision record.

**With Wave 8 (Operations, opened in round 23, not built).** The Ops case, the payment and claim workbenches and the authorised manual actions are Wave 8's. Round 23 named the pilot's set (OD-W8-16 A): FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-011 with FIX-SVC-007 before invited users, FIX-OPSW-008 before real money. Wave 11 depends on exactly those rows (W11-C6); it does not build them. FD-15's values, which round 23 left to before the pilot (OD-W8-05 B), are asked in Wave 11 (OD-W11-09).

**With Waves 9 and 10.** None needed for the pilot. Analytics dashboards, campaigns, partner feeds are out.

**Not in this wave (explicit).** Creating any account, project, zone, bucket or key (the owner's); choosing any vendor; any number the register marks as the owner's or counsel's; marketing sends; automatic matching unless the owner says yes (R-5); any AI auto-approval; expansion beyond the pilot ZIP codes (FD-01); a second region; a disaster-recovery site; native apps.

## 9. Exit criteria (draft)

- Production exists because the owner created it, and its configuration in the repository matches it (`verify` clean); no secret is in the repository; no data store is public.
- A Production deployment is promoted from a build that passed Staging, behind the owner's approval, with migrations run by a separate migration login, and can be rolled back by a written, rehearsed procedure (FIX-DEP-008).
- A restore from a real Production provider backup has been performed and timed, and the owner's RPO, RTO, frequency and retention are recorded in the production-readiness specification (FIX-PROD-001, W11-C4).
- A written threat model exists; every Critical and High finding is fixed or the owner has accepted it in writing (FIX-PROD-002, OD-W11-18).
- A load baseline at the owner's stated pilot volume is recorded for each critical journey (FIX-PROD-003).
- Each of AI, payment, messaging, R2, Redis and PostgreSQL has been made to fail on purpose, the system failed closed, a person was reached, and the runbook was followed and corrected (FIX-PROD-004).
- A synthetic person's export and erasure have run end to end on the Production configuration, including the processors and the after-restore case, as counsel requires (FIX-PROD-005).
- Every IDS section 57 runbook exists with a named escalation owner (FIX-PROD-006).
- The paid-pilot checklist is complete; every item is met, waived in writing by the owner, or marked as blocking; the executable gate check matches section 5; the owner signs go or no-go (FIX-PROD-007). The pilot evidence is recorded as OD-W11-12 decides.

## 10. Catalog corrections (W11-C1 to W11-C10; approved in founder round 28 (2026-11-28); the catalog edit of section 10.1 lands in this change)

| # | Proposal | Reason |
|---|---|---|
| W11-C1 | Replace `-` for all nine rows with the real dependencies of sections 2.2 to 2.4 | G-1 |
| W11-C2 | FIX-DEP-003: record that it covers the Production Railway project, the Cloudflare zone, hostnames and edge baseline, the Production R2 bucket and the Stytch live configuration; and that "Create" means engineering prepares the configuration and applies it at the owner's cue, the owner creating every account, project and key (operating model section 6). Title unchanged | G-2, A-1 |
| W11-C3 | FIX-DEP-008: record that it carries M8 (separate migration credential), M5 (Production rollback and ahead-tolerance), M13 and OD-DEP-007-03 (release wording), OD-DEP-007-05 (immutable build) and a read-only Production smoke check | H-4 to H-7 |
| W11-C4 | Record that FIX-PROD-001 drafts the production-readiness specification (proposed path `docs/05-platform/production-readiness-specification.md`, a governance document the owner merges) with its recovery section; its numbers are the owner's (OD-W11-05) and are never filled by engineering | G-3 |
| W11-C5 | New row FIX-PROD-008, Wave 11, owner platform, P0: "Production activation: release gates, live providers and approved content, one switch at a time" (section 2.5) | G-4 |
| W11-C6 | Record that FIX-PROD-007 (and FIX-PROD-002's application half) depends on the Wave 8 rows founder round 23 named (OD-W8-16 A): FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-011 with FIX-SVC-007 before invited users, and FIX-OPSW-008 before real money; and on no Wave 9 or 10 row | G-5, H-17, section 7 |
| W11-C7 | Record that the Phase H paid-pilot evidence (W6-C5) is carried by FIX-PROD-007 as OD-W11-12 decides; no new slice row | G-6 |
| W11-C8 | Record that FIX-PROD-006's escalation ownership depends on FD-15 (OD-W11-09) | G-8 |
| W11-C9 | Record that Production hosts the invited beta before the paid pilot if the founder keeps the release path; that the beta on Production waits for the invited-users set of round 23 (FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011 with FIX-SVC-007); and that FIX-PROD-007's checklist absorbs the beta entry checklist of `docs/runbooks/diagnosis-slice.md` | G-12, H-13, H-17 |
| W11-C10 | Specification amendments (section 11), recorded as dated notes at planning | A-5, H-6, H-24 |

With W11-C5 Wave 11 holds 10 rows. The catalog has 248 rows on `main` (Wave 8's six rows merged with PR #447); this branch holds 249. With every pending package merged it holds 254: 248, plus FIX-ECO-006 (Wave 10, round 24, PR #473), plus Wave 9's four rows (round 27, PR #482: FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007, FIX-ENG-008), plus FIX-PROD-008. Checked 2026-11-28: FIX-PROD-008 collides with no new row of PRs #447, #473 or #482.

### 10.1 The catalog edit in this change, and its textual conflicts

This change edits `docs/06-build/master-requirements-catalog.md` and `.yaml`: the header total (248 to 249); FIX-PROD-008 after FIX-PROD-007 (Production Hardening, owner platform, P0, the priority of FIX-PROD-007, which depends on it); the dependency columns of the nine Wave 11 rows (W11-C1) as FIX identifiers, counting entries before any prefix and after a named-part prefix (`application half:`, `payment and messaging:`, `Production rollback:`, `sign-off:`, `closing:`), and leaving `live:` gates, ADRs and `OD-W11` tokens in the sequence (the Wave 8 convention, which kept `live:` gates out of the catalog); and one change-log line. FIX-PROD-007's column gains FIX-PROD-008.

Conflicts (checked with `git merge-tree` on 2026-11-28, each resolved by keeping both sides and recounting the total):

| Against | File | Hunk | Note |
|---|---|---|---|
| #482 (Wave 9) | `.md` | header total (249 here, 252 there) | textual conflict; recount |
| #482 | `.md` | the change-log line appended after round 23's | textual conflict; keep both, in date order |
| #473 (Wave 10) | `.md` | header total | **no textual conflict but a wrong result**: both branches change 248 to 249, so git merges them silently to 249 while the file then holds 250 rows; the second of the two to merge must recount |
| #473 | `.md` | the change-log line | merges cleanly (#473's line sits before round 23's) |

The `.yaml` merges cleanly against both: the Wave 11 rows are far from the rows #473 and #482 touch.

## 11. Specification amendments (approved with W11-C10 in founder round 28; wording closed at planning)

- **Deployment Manifest section 14 and IDS section 36:** the release order as FIX-DEP-008 defines it for Production, and the recorded test-environment deviation (OD-DEP-007-03).
- **Deployment Manifest section 15 and IDS section 36:** what "immutable artifact" means for Fixora, after OD-W11-07.
- **IDS section 56:** a pointer to the production-readiness specification (W11-C4).
- **IDS section 57:** each runbook's path and owner once FIX-PROD-006 and FIX-DEP-008 write them.
- **App specifications, performance sections:** a pointer to FIX-PROD-003's baseline as the first production telemetry; still no numeric SLO unless the owner sets one.
- **Deployment Manifest section 10 and the Railway README:** the Production sealed-variable list, names only.

## 12. Risks (engineering facts and questions)

- **Erasure in the production worker, and two stale comments on deletion holds.** Since FIX-ID-006 Part B (ADR-0017, Accepted, `docs/adr/ADR-0017-deletion-with-legal-holds.md:3`) the hold check is Trust & Risk's own consumer, and the worker's bootstrap says the old hold port "is accepted and ignored" (`apps/worker/src/bootstrap.ts:212-215`). Two comments still say the opposite: `apps/worker/src/retention-holds.ts:11-12` ("`startWorker` wires `UNRESOLVED_RETENTION_HOLDS`" because OD-RISK-002-04 is open) and `domains/customer-identity/src/application/ports/retention-holds.ts:12-16` ("the production compositions wire `UNRESOLVED_RETENTION_HOLDS`"). What gates erasure in Production is not a hold adapter but step 2 of the runbook's "Switching it on": the `trust-risk.identity-deletion-requested` consumer composed in `fixora-worker` (`docs/runbooks/account-erasure.md`). FIX-PROD-005 makes that composition a precondition and corrects both comments in one small change.
- **The first real data changes every acceptance.** Several test-environment acceptances end "if production-derived or real personal data enters" them (`FIX-DEP-007-plan.md:119`; `deploy/cloudflare/README.md:49`). Production must never feed Staging; sanitized fixtures are generated (IDS section 32).
- **Spend starts the day Production exists.** Ten services, backups and PITR, a domain, live provider minimums and a possible registry are recurring costs. No figure is proposed; the budget is the owner's (OD-W11-03). A hard limit in the shared client workspace would stop other clients' projects (H-2).
- **Engineering access to Production is a security decision.** Today the lead runs `apply`, smoke and drills with owner-created tokens on test environments. Holding a Production token, or not, decides who can read real data (OD-W11-15).
- **Backups re-create erased people.** Until counsel answers OD-DATA-006-05 and FIX-PROD-005 proves a re-application, a restore can undo an erasure (A-7).
- **Bucket-wide credentials.** The worker and the media tool can reach every object of a bucket (H-12); on Production that includes real homes and credential documents.
- **Live failure drills hurt real users.** Making payment or PostgreSQL fail where real people are is a destructive operation reserved to the owner; drills belong on Staging or before the first real user (OD-W11-16).
- **Load tests cost money and hit vendor limits.** Load against live Stytch, Anthropic or a payment provider would cost and could breach terms; providers are replaced by their test doubles under load (OD-W11-17).
- **"Ready" can drift.** The checklist is true the day it is signed; any later merge can add a refusal or a placeholder. The executable gate check runs in CI so the list cannot silently go stale.
- **The pilot waits on Wave 8 rows that are approved but not built.** Round 23 named them (H-17, W11-C6); until FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-011 with FIX-SVC-007 are DONE no invited user may join, and until FIX-OPSW-008 is DONE no real money moves.
- **Vendor terms change.** Anthropic's terms update on 30 days' notice and its DPA has a 15-day subprocessor objection window (`anthropic-terms-acceptance-2026-11-14.md:40-41`); the checklist re-checks every processor's terms at sign-off.

## 13. Open decisions (all with options in `founder-decisions-needed.md`)

> **Founder round 28 (2026-11-28)** decided 01, 02 and 14 (option A each: approve and start the no-cost preparation; one tracker, sent by the owner, drafted in `docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`); the lead adopted 16 to 23. Every other decision stays open for its own round.

OD-W11-01 approval and corrections; 02 start timing (asked with 01); 03 Production: whether, when, where, budget; 04 product domain; 05 backups, PITR, RPO, RTO, retention, encryption, storage protection; 06 live providers and keys for the pilot; 07 immutable build promotion; 08 independent security assessment; 09 incident ownership, support hours and paging (the FD-15 values, due before the pilot); 10 pilot shape (beta, participants, duration, volume); 11 real-money limits in the pilot and the amount above which a second person approves a money action (OD-W8-04 B); 12 paid-pilot evidence; 13 go/no-go authority and which open founder decisions must close first; 14 the consolidated counsel, CPA and broker package; 15 Production access, promotion and rollback authority; 16 where drills and tests run and synthetic data in Production; 17 what the load baseline measures; 18 threat-model method, severity and remediation rule; 19 runbook standard and drill cadence; 20 release-gate activation mechanics; 21 privacy-test scope; 22 Production observability minimum; 23 migration credential and release step.
