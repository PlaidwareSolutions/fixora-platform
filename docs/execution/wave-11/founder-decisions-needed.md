# FIXORA
# Founder Decisions Needed for Wave 11

**Status:** OPEN. Drafted 2026-11-27 for the Wave 11 founder round. Nothing below is decided.
**Rule:** nothing here invents a founder, legal or commercial value, chooses a vendor, or creates or proposes creating an environment, account or key. Every number, budget, window, list and wording is the founder's, counsel's, the CPA's or the broker's. Each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such; none is given on whether to spend, which vendor, or any value), and a fail-closed placeholder that stands until it is decided. Each entry is tagged **Must ask** (spend, vendor, legal, money, privacy, security boundary, governance) or **Adopt recommended** (sequencing, evidence, process, product mechanics, under the owner's standing rule of 2026-11-03, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:64`; the owner may still overrule).

## 1. What the founder must decide (needs-owner summary)

**Blocks the first requirement (FIX-DEP-003 Part 1, which needs no spend):**

1. **OD-W11-01**, approve the sequence, the outline and the corrections W11-C1 to W11-C10 (owner; governance: execution sequences need the founder).
2. **OD-W11-02**, only if Wave 11's no-spend preparation is to start before Waves 5 to 8 finish.

**Blocks anything live in Production (nothing exists until the owner decides):**

3. **OD-W11-03** (whether, when, where and with what budget Production exists), **OD-W11-04** (product domain), **OD-W11-05** (backups and recovery values), **OD-W11-15** (who may touch Production).

**Blocks the pilot, not the build:**

4. **OD-W11-06** (live providers and keys), **OD-W11-09** (FD-15), **OD-W11-10 to OD-W11-13** (pilot shape, money limits, evidence, go/no-go), **OD-W11-14** (counsel, CPA and broker returns), **OD-W11-08** (independent security assessment).

**Everything else (OD-W11-07, 16 to 23) blocks no build.** Each has a fail-closed placeholder.

### 1.1 The proposed question round (twelve plain-language questions)

Asked as one round in the founder-decision interview format, each with the options and the engineering view below. **Must ask** questions need the owner's answer; **Adopt recommended** questions are shown so the owner can object, and otherwise the recommended option is adopted and reported.

| # | Question (plain language) | Register | Kind |
| ---: | --- | --- | --- |
| 1 | Do you approve the Wave 11 plan, the ten catalog corrections and the one new row (switching on Production features one at a time)? | OD-W11-01 | **Must ask** (governance) |
| 2 | May engineering start the parts that cost nothing and need no Production (configuration with blank IDs, runbooks, the threat model's infrastructure half, the checklist) beside Waves 5 to 8? | OD-W11-02 | Adopt recommended (sequencing) |
| 3 | Production itself: do you want it, when should it exist, in Fixora's own Railway workspace or the shared client workspace, and with what monthly budget and whether a hard limit? Should Production reuse the exact build Staging tested (needs a container registry, more spend) or rebuild the same commit? | OD-W11-03, OD-W11-07 | **Must ask** (spend, infrastructure) |
| 4 | Which domain name will real customers see, and will you buy or move it onto the Fixora Cloudflare account? | OD-W11-04 | **Must ask** (spend, brand) |
| 5 | Backups: turn on daily backups and point-in-time recovery in Production (spend), and how much data may Fixora lose, how fast must it be back, how long are backups kept? Send counsel the question of erased people inside old backups? | OD-W11-05 | **Must ask** (spend, privacy) |
| 6 | Which live providers go into the pilot (sign-in, AI, payment, email, background checks, monitoring), and will you create each live account, sign its terms and seal its key at the agreed session? | OD-W11-06 | **Must ask** (vendor, spend, privacy) |
| 7 | The pilot: is there first an unpaid invited beta, how many homeowners and contractors, for how long, how many paid jobs, and is there a cap per job or in total on real money? | OD-W11-10, OD-W11-11 | **Must ask** (money, commercial) |
| 8 | Must every Phase H scenario (charge, refund, scope change, failed payment, failed payout, reconciliation) happen with real money in the pilot, or may the failure cases be shown in the payment provider's test mode on Production? | OD-W11-12 | **Must ask** (money) |
| 9 | Before the first paid job, which open founder decisions must be decided (FD-03 to FD-10, FD-12, FD-15, FD-16), which Operations screens must exist first, and who signs go or no-go? | OD-W11-13 | **Must ask** (legal, commercial) |
| 10 | Send counsel, a CPA and the insurance broker one consolidated "before real customers" package now (terms of service, privacy notice, all owed lists and wording, tax, retention, insurance)? Should an outside firm test Fixora's security before the pilot (spend)? | OD-W11-14, OD-W11-08 | **Must ask** (legal, spend, vendor) |
| 11 | Who may touch Production: does engineering get any access (none, read-only logs, deploy), who approves each release and may engineering roll back alone in an incident? Who is woken up when something breaks, and during which hours (FD-15)? | OD-W11-15, OD-W11-09 | **Must ask** (security, privacy, FD-15) |
| 12 | Engineering mechanics: drills and load tests on Staging, Production only before the first real user and step by step with you; a load baseline without pass/fail targets; a severity rule for security findings; one runbook format; release gates lifted one per reviewed change; the privacy test covering every processor; minimum Production alerts; the migration credential design | OD-W11-16 to OD-W11-23 | Adopt recommended (process, evidence, mechanics) |

Suggested later rounds: the values each answer leaves open (budget figure, RPO and RTO numbers, money limits, pilot dates), the vendor picks from evidence tables (payment OD-W6-17, email OD-W7-15, background checks OD-W3-04, observability), and the go/no-go sign-off itself at the end of the wave.

Carried from earlier registers and relevant here (references only, section 3).

## 2. Register

### (a) Governance and sequencing

### OD-W11-01 Approve the package, catalog corrections W11-C1 to W11-C10 and the specification amendments (owner; governance; precedent OD-W7-01, OD-W6-01) — **Must ask**

- **Question.** May the 9 Wave 11 rows carry the real dependencies of outline section 2 (W11-C1); may FIX-DEP-003 be read as "engineering prepares and applies at the owner's cue" and cover Cloudflare, R2 and the Stytch live configuration (W11-C2); may FIX-DEP-008 carry M5, M8, M13 and the immutable-build question (W11-C3); may FIX-PROD-001 draft the production-readiness specification with the owner's numbers (W11-C4); may a new row FIX-PROD-008 own the production switches (W11-C5); may FIX-PROD-007 depend on the Wave 8 rows the founder names and on no Wave 9 or 10 row (W11-C6); may the paid-pilot evidence sit with FIX-PROD-007 (W11-C7); may FIX-PROD-006 depend on FD-15 (W11-C8); may the beta be recorded as hosted on Production first (W11-C9); and may the specifications be amended at planning (W11-C10)?
- **Why.** The catalog lists `-` for all nine rows (outline G-1); no row lifts the fourteen production refusals (outline section 5, G-4); the production-readiness specification is named by IDS section 56 but does not exist (G-3).
- **Blocks.** Opening the wave; FIX-DEP-003.
- **Options.** (A) Approve W11-C1 to W11-C10 as proposed. (B) Approve the dependency and scope records (W11-C1 to W11-C4, W11-C6 to W11-C10) and leave W11-C5 for later: each switch then rides inside FIX-PROD-007 or its domain's own row. (C) Keep the catalog and treat the outline as advisory.
- **Engineering recommendation.** A. Without W11-C5 the switches have no home and FIX-PROD-007 would mix a checklist with code changes in many domains.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; no row is added; no specification is amended; Production stays refused by every rule.

### OD-W11-02 Start timing: may the no-spend preparation begin beside Waves 5 to 8 (owner; sequence; precedent OD-W7-02) — Adopt recommended

- **Question.** Group 1 of outline section 7 needs no spend, no Production and no unmerged feature. May it start once this round approves the package, inside the shared three-in-implementation limit, with earlier waves keeping priority?
- **Why.** "A later wave may begin early only when dependencies are satisfied and architecture remains stable" (`docs/00-governance/claude-build-system-reference.md:388`). Group 1's dependencies are DONE. Waiting serialises it behind four waves.
- **Blocks.** When FIX-DEP-003 Part 1 may start.
- **Options.** (A) Start group 1 now, earlier waves taking priority when both are ready. (B) Start only FIX-DEP-003 Part 1 and FIX-PROD-006's existing-dependency runbooks. (C) Wait for the Wave 7 exit gate and the Wave 8 rows OD-W11-13 names.
- **Engineering recommendation.** A: group 1 touches `deploy/`, `scripts/` and `docs/`, disjoint from the domain lanes. Under the owner's standing rule the lead adopts A unless the owner objects.
- **Placeholder until decided (fails closed).** C.

### (b) The Production environment (owner; spend; infrastructure)

### OD-W11-03 Production: whether, when, where and with what budget (owner; spend; new environment; carries OD-DEP-001-06) — **Must ask**

- **Question.** Does Fixora create its Production environment; if so when, in which Railway workspace (the shared client workspace "Plaidware Solutions's Projects" that holds Development and Staging, or a workspace of Fixora's own), under which monthly budget, monitored or with a hard limit, and in which region?
- **Why.** The operating model reserves "production credentials, deployments" and "external spend" to the owner (section 6). A hard limit in the shared workspace "stops every workload in that workspace, databases included" (`docs/implementation/FIX-DEP-001-plan.md:78`), so the current rules refuse one (`deploy/railway/README.md`, `budget` row). Development and Staging share one $50 monitored budget (`deploy/railway/staging.json`). Production adds ten services, backups (OD-W11-05) and possibly a registry (OD-W11-07). The Deployment Manifest lists "Fixora Production" as the third project (section 1).
- **Blocks.** FIX-DEP-003 Part 2 and everything that runs on Production (sequence 02 promotion, 04, the Production legs of 07 and 08, 09). Not FIX-DEP-003 Part 1.
- **Options.** (A) Create Production when the owner chooses, in a Fixora-owned workspace where a hard limit stops only Fixora. (B) Create it in the shared client workspace under a monitored budget, as Development and Staging. (C) Not yet: engineering prepares everything that needs no Production; the owner decides later. Timing sub-options: as soon as group 1 is ready; when the Wave 7 exit gate is met; only when the pilot date is fixed.
- **Engineering recommendation.** None on whether, when or how much: these are spend decisions. Engineering facts for the choice: a separate workspace is the only way to have a hard limit that cannot stop other clients' work; earlier creation gives more time for drills on an empty Production and costs more months of hosting; region US East matches the two existing environments and the data-residency choice is the owner's (FIX-DEP-005 left "default jurisdiction" to Production, `docs/implementation/FIX-DEP-005-plan.md:33`).
- **Placeholder until decided (fails closed).** C: no Production exists; `production` stays refused by every rule and tool (outline section 5, R-1).

### OD-W11-04 The product domain and its Cloudflare zone (owner; spend; brand; carries OD-DEP-004-01) — **Must ask**

- **Question.** Which registrable domain do real customers see, and is it held on the Cloudflare account owned by `solutions@plaidware.com`, where all Fixora hosting and storage live?
- **Why.** Development and Staging run on a temporary zone "until the product domain is chosen" (`docs/implementation/FIX-DEP-004-plan.md:111`; `deploy/cloudflare/README.md:19`). The Manifest's illustrative hostnames are `app.`, `tech.`, `ops.`, `contractor.`, `manage.` and `api.` under one domain (`railway-cloudflare-deployment-manifest.md:65-78`); the exact domain "is a deployment configuration decision". Sign-in redirects, email sender identity (Wave 7 risk "Sending identity") and the Stytch live environment's authorised domains all depend on it; `plaidware.com` is refused as a zone by the rules (`deploy/cloudflare/README.md:100`).
- **Blocks.** FIX-DEP-003 Part 2 hostnames; the Stytch live configuration; email sending once chosen.
- **Options.** (A) A new Fixora domain for Production only, the temporary zone kept for Development and Staging. (B) A new domain for all three environments with environment-prefixed non-production hosts. (C) Keep the temporary zone for Production (not recommended: it names a person, not the product).
- **Engineering recommendation.** A or B are both supported by the rules; the brand and the purchase are the owner's. A keeps non-production changes away from the customer zone.
- **Placeholder until decided (fails closed).** No Production hostname exists; the Production Cloudflare configuration's `zone` is `null` and `apply` refuses.

### OD-W11-05 Production data protection: backups, point-in-time recovery, RPO, RTO, retention, encryption, storage protection (owner, with counsel on deletion; spend; privacy; carries OD-DATA-006-03, -04, -05, -06) — **Must ask**

- **Question.** Are Railway's automatic backups and point-in-time recovery switched on for Production PostgreSQL; how much data may be lost (RPO) and how fast must service be back (RTO) per IDS section 56 tier; how often are backups taken and how long kept; how are R2 objects protected against accidental deletion; and how long may a backup keep data of a person who has since been erased?
- **Why.** "Production must have: Automated backups; Point-in-time recovery if supported/selected; Retention policy; Periodic restore tests" (`initial-deployment-specification.md:2187-2196`); "Exact RPO/RTO values should be finalized before production launch" (`:2218`). The owner decided these are set "in the production-readiness specification from FIX-PROD-001's restore times" (`docs/implementation/FIX-DATA-006-plan.md:93`, `:112`). "No real user file may be stored before Production's protection is chosen" (`docs/runbooks/r2-deletion-and-recovery.md:34`). Deleted data in backups is counsel brief question 6 (`counsel-brief-2026-11.md:40`).
- **Blocks.** FIX-PROD-001 passing (it needs a provider backup to restore); any real data in Production.
- **Options.** (A) Backups and PITR on from creation; numbers set after FIX-PROD-001 measures a real restore. (B) Backups on, PITR off; numbers as A. (C) Numbers set first as targets, FIX-PROD-001 then proves them.
- **Engineering recommendation.** On mechanics only: switch protection on before any data, and set the numbers after a measured restore (A or B), because the logical drill on Staging "measures a logical restore duration, not an RTO" (`FIX-DATA-006-plan.md:103`). Whether to pay for PITR, and every number, are the owner's; the backup-and-erasure question goes to counsel with OD-W11-14.
- **Placeholder until decided (fails closed).** No real data or real file enters Production; FIX-PROD-001 cannot pass; the production-readiness specification's values read "Not set".

### OD-W11-07 One immutable build promoted across environments (owner; infrastructure; possible spend; carries OD-DEP-007-05) — **Must ask** (asked with question 3)

- **Question.** Must Production run the exact build artefact Staging tested (a container image pushed to a registry and promoted), or may it rebuild the same commit with the same frozen lockfile, as Development and Staging do?
- **Why.** IDS section 36 and Manifest section 15 say "build immutable artifact/image"; FIX-DEP-007 "does not adopt" the rebuild as meeting it, and reusing the build "needs a container registry, a new kind of infrastructure and spend" (`docs/implementation/FIX-DEP-007-plan.md:35`, `:123`).
- **Blocks.** FIX-DEP-008's promotion design; the specification amendment of outline section 11.
- **Options.** (A) Registry and promoted image (new infrastructure; an ADR). (B) Rebuild the same commit and lockfile, with a recorded check that the built version matches the Staging-tested commit, and a specification amendment saying so. (C) B for the pilot, A before corridor expansion.
- **Engineering recommendation.** C as an engineering view: B's risk (a non-reproducible build) is small for a pilot and detectable by the version check; A is the specification's intent and is cheaper to adopt before more environments exist. The spend and the ADR are the owner's.
- **Placeholder until decided (fails closed).** No Production promotion; FIX-DEP-008's written half proceeds with both designs described.

### OD-W11-15 Production access, promotion approval and rollback authority (owner; security boundary; privacy) — **Must ask** (asked with question 11)

- **Question.** Who may read Production logs and data, who may deploy, who approves each promotion, and may engineering roll back a bad Production deployment without asking first during an incident? Does the engineering lead (an AI agent working through owner-created tokens today) hold any Production token at all?
- **Why.** "Production credentials, deployments and destructive data operations" are reserved to the owner (operating model section 6). Today the lead runs `apply`, smoke and drills on test environments with tokens the owner created (`deploy/railway/README.md`, `apply.mjs` and `smoke.mjs` sections). On Production a token reaches real personal data. IDS section 59 asks for "No broad shared admin account" and the "Ability to revoke operator access quickly".
- **Blocks.** FIX-DEP-003 Part 2 (who runs `apply`), FIX-DEP-008's approval gate, every Production drill step.
- **Options.** (A) No engineering access: every Production action is the owner's, at the lead's cue, in a joint session (the sealing-session pattern, `anthropic-terms-acceptance-2026-11-14.md:37-39`). (B) A read-only token for the lead (metadata and logs, no variables, no data), every write in a joint session. (C) A deploy-only token for promotion after the owner's approval, with rollback allowed without prior approval and reported within the hour.
- **Engineering recommendation.** None on the access level: it is the owner's security and privacy call. Engineering notes that A is the safest and slowest in an incident, that a rollback is the most time-critical action, and that any token given is recorded by name, scope and expiry in the Production manifest's notes.
- **Placeholder until decided (fails closed).** A: the lead holds no Production token; nothing is deployed to Production.

### (c) Providers, security and operations (owner; vendor; spend)

### OD-W11-06 Live providers and keys for the pilot (owner; vendor; spend; privacy) — **Must ask**

- **Question.** For each provider the pilot needs, does the owner create its live account or environment, sign or re-check its terms, and seal its production key: Stytch live (`platform/auth-stytch/src/config.ts:97-104`; terms, DPA and price re-check, `OD-HO-001-04-identity-provider.md:51-55`); the Anthropic production key with US geography (`anthropic-terms-acceptance-2026-11-14.md:35-39`) and the AI spend ceiling revisit (OD-W2-12); the payment provider (OD-W6-17, not chosen); the email provider (OD-W7-15, not chosen); the background-check provider (OD-W3-04, not chosen); an observability and error-tracking sink (none chosen)?
- **Why.** Every live provider is a vendor decision, a data processor and spend. Each adapter refuses or is absent in production today (outline section 5). The vendor picks themselves follow their evidence tables (precedent ADR-0016); this question is about which providers the pilot includes and the owner's live-account actions.
- **Blocks.** Proposed FIX-PROD-008's provider switches; FIX-PROD-004's live-path drills; FIX-PROD-007's sign-off.
- **Options.** Per provider: (A) live for the pilot; (B) not in the pilot, its function done by a person (sign-in cannot be; AI can, as founder round 20 D-3 did on Staging; email can, as OD-W7-03 placeholder in-app only); (C) decided later.
- **Engineering recommendation.** None on vendors or spend. Engineering facts: sign-in cannot be replaced by a person; a pilot without AI is possible (human review writes every result, founder round 20 D-3); a pilot without email is possible (in-app only); real money cannot move without a payment provider; real technicians cannot be activated without background checks unless FD-08 says otherwise.
- **Placeholder until decided (fails closed).** C for all: every adapter stays `none` or refusing in production; no live key exists anywhere.

### OD-W11-08 Independent security assessment before the pilot (owner; spend; vendor) — **Must ask** (asked with question 10)

- **Question.** Is the engineering threat model (FIX-PROD-002, reviewed by the independent review stack of the operating model) enough for a controlled pilot, or does an outside firm test Fixora before real people use it?
- **Why.** FIX-PROD-002 is "review and remediation"; nothing names who reviews. An outside test is spend and a vendor with access to the system.
- **Blocks.** FIX-PROD-002's DONE definition; FIX-PROD-007's security line.
- **Options.** (A) Engineering threat model and the independent review stack only. (B) A plus an outside penetration test of Production before the pilot. (C) A for the pilot, B before corridor expansion.
- **Engineering recommendation.** None on spend or vendor. Engineering notes that an outside test of Production needs Production to exist (OD-W11-03) and a written scope and rules of engagement, which FIX-PROD-002 would draft.
- **Placeholder until decided (fails closed).** A, and FIX-PROD-007 lists "independent assessment: not decided" as an open line.

### OD-W11-09 Incident ownership, support hours and paging (founder register FD-15; owner; possible spend) — **Must ask** (asked with question 11)

- **Question.** During the pilot, who is the escalation owner for each runbook, in which hours is Fixora supported, who is woken up for what, and through which tool?
- **Why.** FD-15 is "Required before pilot" and OPEN (`COFOUNDER_DEVELOPMENT_PROGRESS.md:159`). FIX-PROD-006's title includes "escalation ownership". Every interim fallback so far is "a named engineer" with the audited staff script (OD-W5-02, OD-W6-08, OD-W7-19). A paging tool is a vendor.
- **Blocks.** FIX-PROD-006's escalation column; FIX-PROD-007's operations line. Not the runbooks' steps.
- **Options.** (A) The founder is the escalation owner for every runbook during the pilot, business hours stated by the founder, alerts by email or phone from the observability sink. (B) A roster of named people per area. (C) Decided with Wave 8 (FD-15's earliest wave).
- **Engineering recommendation.** None on people, hours or tools. Engineering notes that a runbook can name a role now and a person later, and that a pilot with no one reachable outside business hours must say so to customers (counsel, with OD-W11-14).
- **Placeholder until decided (fails closed).** Runbooks name roles with the person "not named (FD-15)"; FIX-PROD-007's operations line is blocking.

### (d) The pilot (founder; money; commercial)

### OD-W11-10 Pilot shape: beta first, participants, duration, volume (founder; commercial) — **Must ask**

- **Question.** Does an unpaid invited homeowner beta come before the paid pilot, as the release path says ("Sandbox -> internal alpha -> invited homeowner beta -> controlled paid pilot", `master-business-plan.md:1006`)? How many homeowners and contractors take part, for how long, and roughly how many jobs per week does the pilot expect?
- **Why.** Production hosts invited users (`apps/ai-worker/src/analysis/real-provider/config.ts:91`); the beta has no row (outline G-12). FIX-PROD-003 needs a volume to measure against (outline G-10). The Day 1-100 objective is "learning velocity, not geographic reach ... 1-2 communities with concierge support" (`master-business-plan.md:1024-1027`); FD-01 fixed ZIP codes 77406 and 77407.
- **Blocks.** FIX-PROD-003's load level; FIX-PROD-007's scope; W11-C9.
- **Options.** (A) Beta then paid pilot, both on Production, each with its own entry checklist. (B) Paid pilot directly, the beta checklist folded into it. (C) Beta only in Wave 11; the paid pilot later.
- **Engineering recommendation.** On mechanics only: whichever is chosen, the beta entry checklist (`docs/runbooks/diagnosis-slice.md:127-155`) is absorbed into FIX-PROD-007. Counts, duration and volume are the founder's.
- **Placeholder until decided (fails closed).** No real person is invited; FIX-PROD-003 measures at an engineering test load labelled "not the pilot volume".

### OD-W11-11 Real-money limits during the pilot (founder; money) — **Must ask** (asked with question 7)

- **Question.** Is there a ceiling per job, per day or in total on real money during the pilot, and what is it? Does a second person confirm a money action (left open by OD-W6-08)?
- **Why.** No money value exists (FD-12 OPEN except the fee shape, `COFOUNDER_DEVELOPMENT_PROGRESS.md:156`); a cap limits loss while chargeback and refund losses are unallocated (FD-11 F-6, `FD-11-merchant-of-record.md:45`).
- **Blocks.** FIX-PROD-007; the payment switch of FIX-PROD-008.
- **Options.** (A) A per-job ceiling enforced by policy. (B) A total exposure ceiling watched by a person. (C) No ceiling.
- **Engineering recommendation.** On mechanics only: any ceiling is a governed policy value enforced server-side, never a code constant. The number, and whether a second person confirms, are the founder's.
- **Placeholder until decided (fails closed).** No real money moves.

### OD-W11-12 Paid-pilot evidence for the Phase H gate (founder; money; carries W6-C5) — **Must ask**

- **Question.** Phase H's gate reads "Controlled paid pilot can complete transaction, refund, scope-change, failed-payment, failed-payout, and reconciliation scenarios" (`revised-roadmap.md:1002-1003`). Must each scenario occur with real money in the pilot, or may failures be shown in the provider's test mode on Production while real jobs show the successful paths?
- **Why.** A real failed payment or payout cannot be scheduled and causing one harms a real person. W6-C5 carried the paid-pilot half to Wave 11 (`docs/execution/wave-6/outline.md:151`). Wave 11 has no slice row (outline G-6).
- **Blocks.** FIX-PROD-007's evidence record.
- **Options.** (A) Every scenario with real money, waiting until each occurs. (B) Real money for transaction, scope change, refund and reconciliation; failed payment and failed payout in provider test mode on Production, before real users or with a test account. (C) All six in test mode on Production; real money only for successful jobs.
- **Engineering recommendation.** None, because each option moves real money differently. Engineering facts: B and C need a provider whose test and live modes can coexist safely in one environment, a vendor criterion for OD-W6-17; A could leave the gate open for the whole pilot.
- **Placeholder until decided (fails closed).** The Phase H paid-pilot half stays open; FIX-PROD-007 records it as not met.

### OD-W11-13 Go/no-go authority and what must be closed first (founder; legal; commercial) — **Must ask**

- **Question.** Who signs go or no-go for the beta and for the paid pilot; which open founder decisions must be DECIDED first and which may be waived in writing for a controlled pilot (FD-03, FD-04 before beta; FD-05, FD-06 before activation; FD-07, FD-08, FD-12 before paid pilot; FD-09, FD-10; FD-15 before pilot; FD-16 before launch; FD-13's wording); is the paid pilot "launch" for FD-13 and FD-16; and which Wave 8 rows must exist first (at least the minimal Operations action surface of OD-W5-02 option B and the Operations payment screen of OD-W6-08 option B)?
- **Why.** The register gives each FD a timing (`COFOUNDER_DEVELOPMENT_PROGRESS.md:145-161`) but no one has said which timing the pilot triggers (outline A-6). The two Operations surfaces are founder decisions with no row (outline H-17, G-5): FIX-SVC-005 records the first as "due before invited users" (`docs/requirements/wave-5/FIX-SVC-005.md:104`).
- **Blocks.** FIX-PROD-007's sign-off; W11-C6.
- **Options.** (A) The founder signs; every listed FD decided; the two Operations surfaces built as Wave 8 rows pulled forward. (B) The founder signs; a written waiver allowed per FD for the pilot only, each waiver naming its risk; the two surfaces as A. (C) As B, with staff-script fallbacks accepted in place of the two surfaces for the pilot.
- **Engineering recommendation.** A or B on the FDs is the founder's. On the surfaces, engineering notes that C contradicts OD-W5-02 and OD-W6-08 as decided, so C would be a new decision replacing them.
- **Placeholder until decided (fails closed).** No go; every FD's own placeholder stands; FIX-PROD-007 lists each as blocking.

### OD-W11-14 The consolidated counsel, CPA and broker package (owner; legal; tax; insurance) — **Must ask** (asked with question 10)

- **Question.** May engineering draft, and the owner send, one "before real customers" package that lists every return still owed, with what each blocks?
- **Why.** Returns are owed across five documents: terms of service and privacy notice (OD-ID-001-01, `counsel-brief-2026-11.md:169-195`); credential list, insurance minimums, document retention and agreement wording (OD-W3-02, 03, 09, OD-W3-01; `counsel-round-14.md`); safety lists and templates (OD-W2-04, OD-W2-07); messaging consent, content and retention (OD-W7-12 to 14, `counsel-annex-messaging-2026-11.md`); payments, tax and retention (OD-W6-10 to 14, `counsel-cpa-package-2026-11-wave6.md`); deletion in backups (OD-DATA-006-05); deletion at processors (brief question 1.4); holds on job records (OD-ENG-004-02); workmanship guarantee (FD-13 F-2, `FD-13-warranty-insurance-language.md:43`); licensing (`counsel-annex-licensing-2026-11.md`).
- **Blocks.** FIX-PROD-005's pass criteria; FIX-PROD-008's content switches; FIX-PROD-007.
- **Options.** (A) One package tracking every open item, sent now. (B) Send only the items the pilot strictly needs. (C) Wait until the build is further along.
- **Engineering recommendation.** A, as a tracker that adds no new legal question beyond the deletion and processor items Wave 11 raises; the decision to engage counsel, a CPA and a broker and its cost are the owner's.
- **Placeholder until decided (fails closed).** Every legal text stays a placeholder marked not for release; every release gate of outline section 5 that waits on counsel stays shut.

### (e) Engineering mechanics (lead-adoptable)

### OD-W11-16 Where drills and tests run; synthetic data in Production (evidence; process) — Adopt recommended

- **Question.** Do the restore drill, failure drills, load tests and privacy test run on Staging, on Production before any real user, or on Production during the pilot?
- **Why.** FIX-PROD-001 names Production; FIX-PROD-003 and 004 do not (outline A-3). Destructive operations in Production are the owner's (operating model section 6).
- **Options.** (A) Everything on Staging; on Production only the restore drill (into a scratch target) and one pass of each drill before the first real user, with synthetic accounts removed afterwards, each step approved by the owner. (B) Staging only. (C) Production during the pilot.
- **Engineering recommendation.** A. B leaves the Production configuration unproven; C harms real people.
- **Placeholder until decided (fails closed).** B.

### OD-W11-17 What the load baseline measures (evidence) — Adopt recommended

- **Question.** Is FIX-PROD-003 a measured baseline with no pass/fail thresholds, and are external providers replaced by their test doubles under load?
- **Why.** "Numeric SLOs should be finalized with production telemetry rather than invented here" (`homeowner-app-specification.md:323`). Load on live Stytch, Anthropic or a payment provider costs money and may breach terms.
- **Options.** (A) Baseline only: p50/p95 latency, error rate, queue depth and oldest age per IDS section 47 metric, at OD-W11-10's volume and a stated multiple; doubles for providers. (B) A with thresholds the owner sets. (C) Live providers in the load.
- **Engineering recommendation.** A; B whenever the owner names thresholds.
- **Placeholder until decided (fails closed).** A.

### OD-W11-18 Threat-model method, severity scale, remediation rule and residual risk (process; residual-risk acceptance is the owner's) — Adopt recommended

- **Question.** Which method does FIX-PROD-002 use, how are findings rated, which are fixed before the pilot, and who accepts what remains?
- **Options.** (A) STRIDE per trust boundary of the Production deployment and each pilot journey; four severities; Critical and High fixed before the pilot or accepted in writing by the owner; Medium and Low tracked with an owner and date. (B) A with every Medium fixed too. (C) A checklist review only.
- **Engineering recommendation.** A. The owner's acceptance of a residual risk is recorded per finding, never in bulk.
- **Placeholder until decided (fails closed).** A, with no finding accepted until the owner accepts it.

### OD-W11-19 Runbook standard and drill cadence (process) — Adopt recommended

- **Options.** (A) One template for every runbook (symptom, detection, first five minutes, steps marked "owner approval", verification, escalation role, last drilled), each IDS section 57 runbook drilled once before the pilot and after every change to it. (B) A without the re-drill rule. (C) Free-form runbooks.
- **Engineering recommendation.** A, matching the existing runbooks' owner-approval markers (`docs/runbooks/README.md`: "Each names its owner, its implementation record and the steps that need the owner's approval").
- **Placeholder until decided (fails closed).** A.

### OD-W11-20 Release-gate activation mechanics (process; with W11-C5) — Adopt recommended

- **Options.** (A) Each refusal of outline section 5 lifts by one reviewed change that cites its decision record, flips one gate, adds a test that the gate is open only in the environment named, and is reversible alone. (B) Gates lifted in batches per domain. (C) A runtime flag per gate.
- **Engineering recommendation.** A, the FIX-DIAG-007 precedent ("activation is a reviewed change at the owner's cue"). C would make a legal or vendor gate switchable without review.
- **Placeholder until decided (fails closed).** No gate is lifted.

### OD-W11-21 Privacy-test scope (process; what counts as proof per processor is counsel's) — Adopt recommended

- **Options.** (A) FIX-PROD-005 covers every store and processor that holds personal data (PostgreSQL schemas, R2, Redis, Stytch, the AI provider, the email and payment providers if live, logs and the observability sink, backups), with "what proof counsel requires" an open column filled by OD-W11-14. (B) Fixora's own stores only. (C) Database only.
- **Engineering recommendation.** A. FD-14 statement 2 and ADR-0017 require deletion to reach processors or be disclosed.
- **Placeholder until decided (fails closed).** A, with every processor line open until counsel answers.

### OD-W11-22 Production observability minimum (process; the sink is a vendor in OD-W11-06) — Adopt recommended

- **Options.** (A) Before any real user: alerts on readiness failure, outbox backlog and oldest age, dead-lettered jobs, failed payments and notifications (FIX-OBS-003 metrics), error-rate spikes, backup failure; each alert naming its runbook. (B) Logs only. (C) A with dashboards first.
- **Engineering recommendation.** A; no vendor implied.
- **Placeholder until decided (fails closed).** A as a checklist line; blocking until a sink exists.

### OD-W11-23 Migration credential and Production release step (mechanics; carries M8, M5) — Adopt recommended

- **Options.** (A) A separate migration login that owns the schemas, used only by the pre-deploy step; the application login granted least privilege; a ledger ahead of the build refused on Production (no ahead-tolerance) so a rollback across a migration is a roll-forward or a planned expand/contract. (B) A, with the ahead-tolerance kept on Production. (C) The single login, as the test environments.
- **Engineering recommendation.** A; C ends no later than the first Production release by the owner's own decision (`docs/implementation/FIX-DEP-007-plan.md:27`).
- **Placeholder until decided (fails closed).** No Production release.

## 3. Carried from earlier waves (references only; each stays open in its own register)

- **OD-DEP-001-06** (where Production lives): OD-W11-03. **OD-DEP-001-03** and **OD-DEP-004-08** (infrastructure as code later): not reopened.
- **OD-DEP-004-01** (product domain): OD-W11-04.
- **OD-DEP-007-03**, **OD-DEP-007-05**, **M5**, **M8**, **M13**: FIX-DEP-008, OD-W11-07, OD-W11-23.
- **OD-DATA-006-02 to -06**: OD-W11-05 (the deletion part with counsel, OD-W11-14).
- **DEP2-1** (Redis key convention unimplemented): FIX-DEP-003's plan decides whether Production needs it.
- **FIX-DIAG-009 L-1**, the bucket-wide credential notes of FIX-ID-006 and the account-erasure runbook: FIX-PROD-002.
- **Beta entry checklist** (`docs/runbooks/diagnosis-slice.md:127-155`): FIX-PROD-007.
- **OD-W2-09** (AI terms; constant and sealing session) and **OD-W2-12** (AI spend before beta): OD-W11-06, proposed FIX-PROD-008.
- **OD-HO-001-04 follow-ups** (Stytch live, re-check terms, deletion at the provider): OD-W11-06, OD-W11-21.
- **ADR-0015 rule R-1**, **FIX-SEC-004 Parts 2 and 4**: FIX-PROD-002, FIX-PROD-007.
- **OD-W5-02 option B**, **OD-W6-08 option B** (minimal Operations surfaces): OD-W11-13.
- **OD-W6-09**, **W6-C5**: OD-W11-12. **OD-W6-17** (payment provider): OD-W11-06. **OD-W6-10 to 14**: OD-W11-14.
- **OD-W7-03**, **OD-W7-12 to 15**: OD-W11-06, OD-W11-14.
- **OD-W3-01 to 04, 09**, **OD-SUP-003-02** (built, FIX-RISK-012): OD-W11-13, OD-W11-14.
- **OD-ID-001-01** (terms of service and privacy notice): OD-W11-14.
- **OD-0011-2 activation**, **OD-ENG-004-02**: FIX-PROD-005.
- **FIX-FUL-009 D-2** (automatic matching refused in production): proposed FIX-PROD-008, the owner's yes.
- **FD-03 to FD-10, FD-12, FD-13 wording and F-2, FD-15, FD-16**, **FD-11 F-1 to F-6**, **FD-01 F-3**, **FD-14 F-3**: OD-W11-09, OD-W11-13, OD-W11-14.

## 4. Ambiguities in the sources the founder may wish to clarify

- Whether FIX-DEP-003's "Create" means engineering creates (it may not; outline A-1).
- Whether the paid pilot is the "launch" of FD-13 and FD-16 (outline A-6).
- Whether every Phase H scenario must happen with real money (outline A-2).
- Whether an invited unpaid beta still precedes the paid pilot (outline G-12).
- Whether "immutable artifact" requires a promoted image (outline A-5).
