# FIXORA
# Founder Decisions Needed for Wave 11

**Status:** OPEN beyond the first round. Drafted 2026-11-27 for the Wave 11 founder round. Round (a) was answered in founder round 28 (2026-11-28), recorded in `docs/01-business/founder-decisions/founder-round-28.md` on branch `docs/founder-round-23`: OD-W11-01, 02 and 14 decided (option A each); OD-W11-16 to 23 adopted at the recommended option. Every other entry, and every value the round did not name, keeps its fail-closed placeholder until its own round (c), (d) or (e).
**Rule:** nothing here invents a founder, legal or commercial value, chooses a vendor, or creates or proposes creating an environment, account or key. Every number, budget, window, list and wording is the founder's, counsel's, the CPA's or the broker's. Each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such; none is given on whether to spend, which vendor, or any value), and a fail-closed placeholder that stands until it is decided. Each entry is tagged **Must ask** (spend, vendor, legal, money, privacy, security boundary, governance) or **Adopt recommended** (sequencing, evidence, process, product mechanics, under the owner's standing rule of 2026-11-03, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md:64`; the owner may still overrule).

## 1. What the founder must decide (needs-owner summary)

> **Round (a) answered in founder round 28 (2026-11-28).** The summary and the rounds below are kept as asked; the register entries in section 2 carry their **Decided** or **Adopted** line. Still open: rounds (c) Pre-Production, (d) Pre-pilot and (e) Values, and every answer the tracker asks of counsel, the CPA and the broker.

**Asked now (round (a) below):** OD-W11-01 with OD-W11-02 (approve the plan and start the no-cost preparation; blocks FIX-DEP-003 Part 1, which needs no spend) and OD-W11-14 (the "before real customers" tracker to counsel, the CPA and the broker; the terms of service and privacy notice are needed before any real user, the invited beta included).

**Adopted and reported with round (a):** OD-W11-16 to OD-W11-23 (process, evidence and mechanics; the owner may object).

**Blocks anything live in Production (round (c), before Production is created):** OD-W11-03 (whether, when, where and with what budget Production exists), OD-W11-07 (one immutable build), OD-W11-04 (product domain), OD-W11-05's on/off part (backups and point-in-time recovery), OD-W11-15 (who may touch Production), and the first half of OD-W11-10 (whether an unpaid invited beta comes first).

**Blocks the pilot, not the build (round (d), before the pilot):** OD-W11-06 (AI in the pilot; live-key sessions), the rest of OD-W11-10 (participants, duration, volume), OD-W11-11 (money limits, including the amount above which a second person approves), OD-W11-12 (paid-pilot evidence), OD-W11-13 (go/no-go and what must close first), OD-W11-08 (independent security assessment), OD-W11-09 (the FD-15 values).

**Set from a measurement (round (e), after FIX-PROD-001's restore drill):** OD-W11-05's values (RPO, RTO, backup frequency and retention).

Every item not yet asked keeps its fail-closed placeholder (section 2) until its round.

### 1.1 The question rounds

Each round is asked in the founder-decision interview format, each question with the options and the engineering view of section 2. **Must ask** questions need the owner's answer; **Adopt recommended** items are reported so the owner can object, and otherwise the recommended option is adopted.

#### (a) The round to ask now (two questions)

| # | Question (plain language) | Options | Register | Kind |
| ---: | --- | --- | --- | --- |
| 1 | Do you approve the Wave 11 plan, and may its no-cost preparation start now, beside Waves 5 to 8? The preparation is: the production configuration with blank IDs (nothing is created or paid for); the release and rollback procedure, rehearsed on Staging; the runbooks; the infrastructure security review; the readiness checklist. Approval also covers the catalog corrections and the one new row that switches each production lock off, by its own reviewed change, only once that lock's decision exists. | (A) Approve and start now (engineering recommends A). (B) Approve, and wait for the Wave 7 exit gate before starting. (C) Approve and start now, without the new row (each lock is then switched off inside the checklist row or its domain's own row). | OD-W11-01, OD-W11-02 | **Must ask** (governance, sequence) |
| 2 | Send counsel, the CPA and the insurance broker one "before real customers" tracker now? It lists what each still owes and what it blocks: the terms of service and privacy notice (needed before any real user, the invited beta included); what happens to erased people inside old backups; deletion at the processors that hold personal data; holds on job records; and the other returns already owed (safety lists, credential list, insurance minimums, messaging, payments, tax, retention, licensing). | (A) Send it now. (B) Send only the beta-critical items now (terms of service, privacy notice), the rest later. (C) Later. | OD-W11-14 | **Must ask** (legal) |

#### (b) Adopted and reported (no question; the owner may object)

| Register | Adopted option, in one line |
| --- | --- |
| OD-W11-16 | Drills and tests on Staging; on Production only the restore drill into a scratch target and one pass of each drill before the first real user, each step approved by the owner |
| OD-W11-17 | The load baseline is a measurement with no pass/fail thresholds; providers replaced by their test doubles under load |
| OD-W11-18 | STRIDE threat model; four severities; Critical and High fixed before the pilot or accepted in writing by the owner, per finding |
| OD-W11-19 | One runbook template; each IDS section 57 runbook drilled once before the pilot and after every change |
| OD-W11-20 | Each production lock lifted by one reviewed change citing its record, reversible alone; no runtime flag |
| OD-W11-21 | The privacy test covers every store and processor holding personal data; counsel's proof per processor stays an open column |
| OD-W11-22 | Minimum Production alerts before any real user, each naming its runbook; no vendor implied |
| OD-W11-23 | A separate migration login for the pre-deploy step; no ahead-tolerance on Production |

#### (c) The Pre-Production round (asked before the owner creates Production)

| # | Question (plain language) | Register | Kind |
| ---: | --- | --- | --- |
| P1 | Production itself: do you want it, when should it exist, in Fixora's own Railway workspace or the shared client workspace, in which region, with what monthly budget, and monitored or with a hard limit? | OD-W11-03 | **Must ask** (spend, infrastructure) |
| P2 | Should Production run the exact build Staging tested (a container registry: new infrastructure, more spend, an ADR) or rebuild the same commit with a recorded version check? | OD-W11-07 | **Must ask** (spend, infrastructure) |
| P3 | Which domain name will real customers see, and will you buy or move it onto the Fixora Cloudflare account? | OD-W11-04 | **Must ask** (spend, brand) |
| P4 | Backups: turn on automatic backups in Production (how often is your call, asked with the numbers in round (e)), and point-in-time recovery (spend)? On or off only now; how much data may be lost, how fast service must be back and how long backups are kept are set after the restore drill measures a real restore. | OD-W11-05 (on/off) | **Must ask** (spend, privacy) |
| P5 | Who may touch Production: does engineering get any access (none, read-only logs, deploy), who approves each release, and may engineering roll back alone in an incident? | OD-W11-15 | **Must ask** (security, privacy) |
| P6 | Does an unpaid invited homeowner beta come before the paid pilot, both on Production? | OD-W11-10 (first half) | **Must ask** (commercial) |

#### (d) The Pre-pilot round (asked before any real person is invited)

| # | Question (plain language) | Register | Kind |
| ---: | --- | --- | --- |
| L1 | Sign-in (Stytch) and AI (Anthropic) are already chosen. Is AI in the pilot at all, or does a person write every result? When are the live-key sessions held (Stytch's live environment with its terms re-check; the Anthropic production key with US geography and the AI spend ceiling revisit)? The other vendors (payment, email, background checks, monitoring) are picked in their own evidence-table rounds, not here. | OD-W11-06 | **Must ask** (vendor, spend, privacy) |
| L2 | The pilot: how many homeowners and contractors, for how long, and roughly how many jobs per week? | OD-W11-10 (rest) | **Must ask** (commercial) |
| L3 | Real money: is there a cap per job, per day or in total, and above what amount must a second person approve a money action (the rule is already yours from round 23; only the amount is open)? | OD-W11-11 | **Must ask** (money) |
| L4 | Must every Phase H scenario (charge, refund, scope change, failed payment, failed payout, reconciliation) happen with real money, or may the failure cases be shown in the payment provider's test mode on Production? | OD-W11-12 | **Must ask** (money) |
| L5 | Who signs go or no-go for the beta and for the paid pilot; which open founder decisions must be decided first and which may be waived in writing for a controlled pilot; is the paid pilot "launch"; and which production locks must be switched off for the pilot? | OD-W11-13 | **Must ask** (legal, commercial) |
| L6 | Should an outside firm test Fixora's security before the pilot (spend)? | OD-W11-08 | **Must ask** (spend, vendor) |
| L7 | Who is woken up when something breaks, in which support hours, with which response targets, and through which tool (the FD-15 values round 23 left to before the pilot)? | OD-W11-09 | **Must ask** (FD-15) |

#### (e) The Values round (after FIX-PROD-001's restore drill)

| # | Question (plain language) | Register | Kind |
| ---: | --- | --- | --- |
| V1 | Given the measured restore time: how much data may Fixora lose (RPO) and how fast must service be back (RTO) per IDS section 56 tier, how often are backups taken, and how long are they kept? | OD-W11-05 (values) | **Must ask** (spend, privacy) |

The vendor picks follow their own evidence tables (payment OD-W6-17, email OD-W7-15, background checks OD-W3-04, observability), and the go/no-go sign-off itself comes at the end of the wave.

Carried from earlier registers and relevant here (references only, section 3).

## 2. Register

### (a) Governance and sequencing

### OD-W11-01 Approve the package, catalog corrections W11-C1 to W11-C10 and the specification amendments (owner; governance; precedent OD-W7-01, OD-W6-01) — **Must ask** (asked now, question 1, with OD-W11-02)

- **Decided, founder round 28 (2026-11-28): A.** W11-C1 to W11-C10 approved, including the new row FIX-PROD-008 (W11-C5). The catalog edit lands with this change: the nine rows' dependency columns carry the real dependencies as FIX identifiers (unprefixed and named-part entries; `live:` gates, ADRs and decisions stay in the sequence) and FIX-PROD-008 is added (248 to 249). Specification amendments land as dated notes with wording closed at planning.
- **Question.** May the 9 Wave 11 rows carry the real dependencies of outline section 2 (W11-C1); may FIX-DEP-003 be read as "engineering prepares and applies at the owner's cue" and cover Cloudflare, R2 and the Stytch live configuration (W11-C2); may FIX-DEP-008 carry M5, M8, M13 and the immutable-build question (W11-C3); may FIX-PROD-001 draft the production-readiness specification with the owner's numbers (W11-C4); may a new row FIX-PROD-008 own the production switches (W11-C5); may FIX-PROD-007 and FIX-PROD-002's application half depend on the Wave 8 rows founder round 23 named (FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-011 with FIX-SVC-007 before invited users; FIX-OPSW-008 before real money; OD-W8-16 A) and on no Wave 9 or 10 row (W11-C6); may the paid-pilot evidence sit with FIX-PROD-007 (W11-C7); may FIX-PROD-006 depend on FD-15 (W11-C8); may the beta be recorded as hosted on Production first, gated on that invited-users set (W11-C9); and may the specifications be amended at planning (W11-C10)?
- **Why.** The catalog lists `-` for all nine rows (outline G-1); eleven of the fifteen production refusals (R-2 to R-6, R-8 to R-12, R-15) have no row that lifts them (outline section 5, G-4); the production-readiness specification is named by IDS section 56 but does not exist (G-3).
- **Blocks.** Opening the wave; FIX-DEP-003.
- **Options** (question 1's A and B are option A here with OD-W11-02's two timings; its C is option B here). (A) Approve W11-C1 to W11-C10 as proposed. (B) Approve the dependency and scope records (W11-C1 to W11-C4, W11-C6 to W11-C10) and leave W11-C5 for later: each switch then rides inside FIX-PROD-007 or its domain's own row. (C) Keep the catalog and treat the outline as advisory.
- **Engineering recommendation.** A. Without W11-C5 the switches have no home and FIX-PROD-007 would mix a checklist with code changes in many domains.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; no row is added; no specification is amended; Production stays refused by every rule.

### OD-W11-02 Start timing: may the no-spend preparation begin beside Waves 5 to 8 (owner; sequence; precedent OD-W7-02) — **Must ask** (asked now, folded into question 1 with OD-W11-01)

- **Decided, founder round 28 (2026-11-28): A.** Group 1 starts now beside Waves 5 to 8, inside the shared slot limit the lead sessions run, earlier waves keeping priority. Nothing in group 1 creates or pays for anything.
- **Question.** Group 1 of outline section 7 needs no spend, no Production and no unmerged feature. May it start once this round approves the package, inside the shared slot limit the lead sessions run, earlier waves keeping priority (the owner's maximum-parallelism instruction of 2026-11-27)?
- **Why.** "A later wave may begin early only when dependencies are satisfied and architecture remains stable" (`docs/00-governance/claude-build-system-reference.md:388`). Group 1's build dependencies (the entries before any prefix in outline section 2; `live:` and later-part entries not counted) are DONE or accepted on `main`; FIX-DEP-008's written half runs beside FIX-DEP-003 Part 1, and OD-W11-18, 19 and 23 are adopted with this round (section 1.1 (b)). The Production, owner and later-part entries still keep every row from being DONE. Waiting serialises group 1 behind four waves.
- **Blocks.** When FIX-DEP-003 Part 1 may start.
- **Options** (asked as question 1's A and B). (A) Start group 1 now, earlier waves taking priority when both are ready. (B) Wait for the Wave 7 exit gate.
- **Engineering recommendation.** A: group 1 touches `deploy/`, `scripts/` and `docs/`, disjoint from the domain lanes.
- **Placeholder until decided (fails closed).** B.

### (b) The Production environment (owner; spend; infrastructure)

### OD-W11-03 Production: whether, when, where and with what budget (owner; spend; new environment; carries OD-DEP-001-06) — **Must ask** (Pre-Production round, P1)

- **Question.** Does Fixora create its Production environment; if so when, in which Railway workspace (the shared client workspace "Plaidware Solutions's Projects" that holds Development and Staging, or a workspace of Fixora's own), under which monthly budget, monitored or with a hard limit, and in which region?
- **Why.** The operating model reserves "production credentials, deployments" and "external spend" to the owner (section 6). A hard limit in the shared workspace "stops every workload in that workspace, databases included" (`docs/implementation/FIX-DEP-001-plan.md:78`), so the current rules refuse one (`deploy/railway/README.md`, `budget` row). Development and Staging share one $50 monitored budget (`deploy/railway/staging.json`). Production adds ten services, backups (OD-W11-05) and possibly a registry (OD-W11-07). The Deployment Manifest lists "Fixora Production" as the third project (section 1).
- **Blocks.** FIX-DEP-003 Part 2 and everything that runs on Production (sequence 02 promotion, 04, the Production legs of 07 and 08, 09). Not FIX-DEP-003 Part 1.
- **Options.** (A) Create Production when the owner chooses, in a Fixora-owned workspace where a hard limit stops only Fixora. (B) Create it in the shared client workspace under a monitored budget, as Development and Staging. (C) Not yet: engineering prepares everything that needs no Production; the owner decides later. Timing sub-options: as soon as group 1 is ready; when the Wave 7 exit gate is met; only when the pilot date is fixed.
- **Engineering recommendation.** None on whether, when or how much: these are spend decisions. Engineering facts for the choice: a separate workspace is the only way to have a hard limit that cannot stop other clients' work; earlier creation gives more time for drills on an empty Production and costs more months of hosting; region US East matches the two existing environments and the data-residency choice is the owner's (FIX-DEP-005 left "default jurisdiction" to Production, `docs/implementation/FIX-DEP-005-plan.md:33`).
- **Placeholder until decided (fails closed).** C: no Production exists; `production` stays refused by every rule and tool (outline section 5, R-1).

### OD-W11-04 The product domain and its Cloudflare zone (owner; spend; brand; carries OD-DEP-004-01) — **Must ask** (Pre-Production round, P3)

- **Question.** Which registrable domain do real customers see, and is it held on the Cloudflare account owned by `solutions@plaidware.com`, where all Fixora hosting and storage live?
- **Why.** Development and Staging run on a temporary zone "until the product domain is chosen" (`docs/implementation/FIX-DEP-004-plan.md:111`; `deploy/cloudflare/README.md:19`). The Manifest's illustrative hostnames are `app.`, `tech.`, `ops.`, `contractor.`, `manage.` and `api.` under one domain (`railway-cloudflare-deployment-manifest.md:65-78`); the exact domain "is a deployment configuration decision". Sign-in redirects, email sender identity (Wave 7 risk "Sending identity") and the Stytch live environment's authorised domains all depend on it; `plaidware.com` is refused as a zone by the rules (`deploy/cloudflare/README.md:100`).
- **Blocks.** FIX-DEP-003 Part 2 hostnames; the Stytch live configuration; email sending once chosen.
- **Options.** (A) A new Fixora domain for Production only, the temporary zone kept for Development and Staging. (B) A new domain for all three environments with environment-prefixed non-production hosts. (C) Keep the temporary zone for Production (not recommended: it names a person, not the product).
- **Engineering recommendation.** A or B are both supported by the rules; the brand and the purchase are the owner's. A keeps non-production changes away from the customer zone.
- **Placeholder until decided (fails closed).** No Production hostname exists; the Production Cloudflare configuration's `zone` is `null` and `apply` refuses.
- **Owner's stated direction, not a decision (2026-11-29, relayed by session A).** The owner has bought `homendly.com` and intends to rename Fixora to Homendly and host there instead of the temporary zone, at a time they choose. Nothing is renamed or configured now; the question above stays open and is still asked in the Pre-Production round (P3). The name change (brand, legal entity, sign-in and email sender identity, counsel documents) is not scoped by any requirement yet; `plaidware.com` remains refused as a zone.

### OD-W11-05 Production data protection: backups, point-in-time recovery, RPO, RTO, retention, encryption, storage protection (owner, with counsel on deletion; spend; privacy; carries OD-DATA-006-03, -04, -05, -06) — **Must ask** (on or off in the Pre-Production round, P4; the values in the Values round, V1, after FIX-PROD-001's measurement)

- **Question.** Are Railway's automatic backups and point-in-time recovery switched on for Production PostgreSQL; how much data may be lost (RPO) and how fast must service be back (RTO) per IDS section 56 tier; how often are backups taken and how long kept; how are R2 objects protected against accidental deletion; and how long may a backup keep data of a person who has since been erased?
- **Why.** "Production must have: Automated backups; Point-in-time recovery if supported/selected; Retention policy; Periodic restore tests" (`initial-deployment-specification.md:2187-2196`); "Exact RPO/RTO values should be finalized before production launch" (`:2218`). The owner decided these are set "in the production-readiness specification from FIX-PROD-001's restore times" (`docs/implementation/FIX-DATA-006-plan.md:93`, `:112`). "No real user file may be stored before Production's protection is chosen" (`docs/runbooks/r2-deletion-and-recovery.md:34`). Deleted data in backups is counsel brief question 6 (`counsel-brief-2026-11.md:40`).
- **Blocks.** FIX-PROD-001 passing (it needs a provider backup to restore); any real data in Production.
- **Options.** (A) Backups and PITR on from creation; numbers set after FIX-PROD-001 measures a real restore. (B) Backups on, PITR off; numbers as A. (C) Numbers set first as targets, FIX-PROD-001 then proves them.
- **Engineering recommendation.** On mechanics only: switch protection on before any data, and set the numbers after a measured restore (A or B), because the logical drill on Staging "measures a logical restore duration, not an RTO" (`FIX-DATA-006-plan.md:103`). Whether to pay for PITR, and every number, are the owner's; the backup-and-erasure question goes to counsel with OD-W11-14.
- **Placeholder until decided (fails closed).** No real data or real file enters Production; FIX-PROD-001 cannot pass; the production-readiness specification's values read "Not set".

### OD-W11-07 One immutable build promoted across environments (owner; infrastructure; possible spend; carries OD-DEP-007-05) — **Must ask** (Pre-Production round, P2)

- **Question.** Must Production run the exact build artefact Staging tested (a container image pushed to a registry and promoted), or may it rebuild the same commit with the same frozen lockfile, as Development and Staging do?
- **Why.** IDS section 36 and Manifest section 15 say "build immutable artifact/image"; FIX-DEP-007 "does not adopt" the rebuild as meeting it, and reusing the build "needs a container registry, a new kind of infrastructure and spend" (`docs/implementation/FIX-DEP-007-plan.md:35`, `:123`).
- **Blocks.** FIX-DEP-008's promotion design; the specification amendment of outline section 11.
- **Options.** (A) Registry and promoted image (new infrastructure; an ADR). (B) Rebuild the same commit and lockfile, with a recorded check that the built version matches the Staging-tested commit, and a specification amendment saying so. (C) B for the pilot, A before corridor expansion.
- **Engineering recommendation.** None: A and C add infrastructure and spend, which are the owner's (rule above). Engineering facts only: B's risk is a build that does not reproduce, and the recorded version check detects a mismatch between the Production version and the Staging-tested commit; A is the specification's wording (IDS section 36, Manifest section 15); a registry adopted while there are three environments has fewer environments to move than one adopted later; A needs an ADR.
- **Placeholder until decided (fails closed).** No Production promotion; FIX-DEP-008's written half proceeds with both designs described.

### OD-W11-15 Production access, promotion approval and rollback authority (owner; security boundary; privacy) — **Must ask** (Pre-Production round, P5)

- **Question.** Who may read Production logs and data, who may deploy, who approves each promotion, and may engineering roll back a bad Production deployment without asking first during an incident? Does the engineering lead (an AI agent working through owner-created tokens today) hold any Production token at all?
- **Why.** "Production credentials, deployments and destructive data operations" are reserved to the owner (operating model section 6). Today the lead runs `apply`, smoke and drills on test environments with tokens the owner created (`deploy/railway/README.md`, `apply.mjs` and `smoke.mjs` sections). On Production a token reaches real personal data. IDS section 59 asks for "No broad shared admin account" and the "Ability to revoke operator access quickly".
- **Blocks.** FIX-DEP-003 Part 2 (who runs `apply`), FIX-DEP-008's approval gate, every Production drill step.
- **Options.** (A) No engineering access: every Production action is the owner's, at the lead's cue, in a joint session (the sealing-session pattern, `anthropic-terms-acceptance-2026-11-14.md:37-39`). (B) A read-only token for the lead (metadata and logs, no variables, no data), every write in a joint session. (C) A deploy-only token for promotion after the owner's approval, with rollback allowed without prior approval and reported within the hour.
- **Engineering recommendation.** None on the access level: it is the owner's security and privacy call. Engineering notes that A is the safest and slowest in an incident, that a rollback is the most time-critical action, and that any token given is recorded by name, scope and expiry in the Production manifest's notes.
- **Placeholder until decided (fails closed).** A: the lead holds no Production token; nothing is deployed to Production.

### (c) Providers, security and operations (owner; vendor; spend)

### OD-W11-06 Live providers and keys for the pilot (owner; vendor; spend; privacy) — **Must ask** (Pre-pilot round, L1)

- **Question.** Sign-in (Stytch, OD-HO-001-04) and AI (Anthropic, ADR-0016) are already chosen. Is AI in the pilot at all, or does a person write every result? And when are the live-key sessions held: Stytch's live environment (`platform/auth-stytch/src/config.ts:97-104`) with its terms, DPA and price re-check (`OD-HO-001-04-identity-provider.md:51-55`); the Anthropic production key with US geography (`anthropic-terms-acceptance-2026-11-14.md:35-39`) with the AI spend ceiling revisit (OD-W2-12)? Nothing else is asked here: the payment provider (OD-W6-17), the email provider (OD-W7-15), the background-check provider (OD-W3-04) and an observability sink are picked in their own evidence-table rounds (precedent ADR-0016), and their live sessions follow those picks.
- **Why.** Every live provider is a data processor and spend, and the owner creates each live account and seals each key. Each adapter refuses or is absent in production today (outline section 5).
- **Blocks.** Proposed FIX-PROD-008's provider switches; FIX-PROD-004's live-path drills; FIX-PROD-007's sign-off.
- **Options.** AI: (A) in the pilot; (B) not in the pilot, a person writes every result (as founder round 20 D-3 did on Staging). Sessions: (a) as soon as Production exists; (b) before the beta; (c) before the paid pilot. Sign-in is always in: it cannot be replaced by a person.
- **Engineering recommendation.** None on vendors or spend. Engineering facts: a pilot without AI is possible (human review writes every result, founder round 20 D-3); a pilot without email is possible (in-app only, the OD-W7-03 placeholder); real money cannot move without a payment provider; real technicians cannot be activated without background checks unless FD-08 says otherwise.
- **Placeholder until decided (fails closed).** Every adapter stays `none` or refusing in production; no live key exists anywhere.

### OD-W11-08 Independent security assessment before the pilot (owner; spend; vendor) — **Must ask** (Pre-pilot round, L6)

- **Question.** Is the engineering threat model (FIX-PROD-002, reviewed by the independent review stack of the operating model) enough for a controlled pilot, or does an outside firm test Fixora before real people use it?
- **Why.** FIX-PROD-002 is "review and remediation"; nothing names who reviews. An outside test is spend and a vendor with access to the system.
- **Blocks.** FIX-PROD-002's DONE definition; FIX-PROD-007's security line.
- **Options.** (A) Engineering threat model and the independent review stack only. (B) A plus an outside penetration test of Production before the pilot. (C) A for the pilot, B before corridor expansion.
- **Engineering recommendation.** None on spend or vendor. Engineering notes that an outside test of Production needs Production to exist (OD-W11-03) and a written scope and rules of engagement, which FIX-PROD-002 would draft.
- **Placeholder until decided (fails closed).** A, and FIX-PROD-007 lists "independent assessment: not decided" as an open line.

### OD-W11-09 Incident ownership, support hours and paging (founder register FD-15; owner; possible spend) — **Must ask** (Pre-pilot round, L7)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Support is designed as AI-first, with a person for safety, disputes and financial exceptions in every case. The idea of 2026-12-26 is now a design direction, not a requirement. Supplier, channel, hours, people and wording stay open (C-18, C-19).

**Answered in part 2026-12-26 (a part-owner):** an injury or safety incident alerts staff on the staff screens and opens a case. An AI agent that answers customers first is an idea, not a decision. Record `docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`. **Still open:** every question below. Nobody is paged by an incident (G-OPS-004-10).

- **Question.** During the pilot, who is the escalation owner for each runbook, in which hours is Fixora supported, who is woken up for what, and through which tool?
- **Why.** FD-15 is "Required before pilot" and OPEN (`COFOUNDER_DEVELOPMENT_PROGRESS.md:159`). Founder round 23 (OD-W8-05 option B) kept Wave 8 to case age only and left the FD-15 values (support hours, escalation roster, incident ownership, response targets) to before the pilot, so they land in Wave 11. FIX-PROD-006's title includes "escalation ownership". Every interim fallback so far is "a named engineer" with the audited staff script (OD-W5-02, OD-W6-08, OD-W7-19). A paging tool is a vendor.
- **Blocks.** FIX-PROD-006's escalation column; FIX-PROD-007's operations line. Not the runbooks' steps.
- **Options.** (A) The founder is the escalation owner for every runbook during the pilot, business hours stated by the founder, alerts by email or phone from the observability sink. (B) A roster of named people per area. (C) Decided with Wave 8 (FD-15's earliest wave): moot, since round 23 left the values to before the pilot.
- **Engineering recommendation.** None on people, hours or tools. Engineering notes that a runbook can name a role now and a person later, and that a pilot with no one reachable outside business hours must say so to customers (counsel, with OD-W11-14).
- **Placeholder until decided (fails closed).** Runbooks name roles with the person "not named (FD-15)"; FIX-PROD-007's operations line is blocking.

### (d) The pilot (founder; money; commercial)

### OD-W11-10 Pilot shape: beta first, participants, duration, volume (founder; commercial) — **Must ask** (beta first or not in the Pre-Production round, P6; the rest in the Pre-pilot round, L2)

- **Question.** Does an unpaid invited homeowner beta come before the paid pilot, as the release path says ("Sandbox -> internal alpha -> invited homeowner beta -> controlled paid pilot", `master-business-plan.md:1006`)? How many homeowners and contractors take part, for how long, and roughly how many jobs per week does the pilot expect?
- **Why.** Production hosts invited users (`apps/ai-worker/src/analysis/real-provider/config.ts:91`); the beta has no row (outline G-12). FIX-PROD-003 needs a volume to measure against (outline G-10). The Day 1-100 objective is "learning velocity, not geographic reach ... 1-2 communities with concierge support" (`master-business-plan.md:1024-1027`); FD-01 fixed ZIP codes 77406 and 77407.
- **Blocks.** FIX-PROD-003's load level; FIX-PROD-007's scope; W11-C9.
- **Options.** (A) Beta then paid pilot, both on Production, each with its own entry checklist. (B) Paid pilot directly, the beta checklist folded into it. (C) Beta only in Wave 11; the paid pilot later.
- **Engineering recommendation.** On mechanics only: whichever is chosen, the beta entry checklist (`docs/runbooks/diagnosis-slice.md:127-155`) is absorbed into FIX-PROD-007. Counts, duration and volume are the founder's.
- **Placeholder until decided (fails closed).** No real person is invited; FIX-PROD-003 measures at an engineering test load labelled "not the pilot volume".

### OD-W11-11 Real-money limits during the pilot (founder; money) — **Must ask** (Pre-pilot round, L3)

- **Question.** Is there a ceiling per job, per day or in total on real money during the pilot, and what is it? Above what amount must a second person approve a money action?
- **Why.** Founder round 23 (OD-W8-04 option B) decided the rule: a second person, different from the proposer, approves a money action above an amount the owner names before real money moves; until then money is test money only. The amount is the open leftover asked here. No other money value exists (FD-12 OPEN except the fee shape, `COFOUNDER_DEVELOPMENT_PROGRESS.md:156`); a cap limits loss while chargeback and refund losses are unallocated (FD-11 F-6, `FD-11-merchant-of-record.md:45`).
- **Blocks.** FIX-PROD-007; the payment switch of FIX-PROD-008.
- **Options.** (A) A per-job ceiling enforced by policy. (B) A total exposure ceiling watched by a person. (C) No ceiling.
- **Engineering recommendation.** On mechanics only: any ceiling is a governed policy value enforced server-side, never a code constant. Every number, the second-person amount included, is the founder's.
- **Placeholder until decided (fails closed).** No real money moves; money is test money only (round 23).

### OD-W11-12 Paid-pilot evidence for the Phase H gate (founder; money; carries W6-C5) — **Must ask** (Pre-pilot round, L4)

- **Question.** Phase H's gate reads "Controlled paid pilot can complete transaction, refund, scope-change, failed-payment, failed-payout, and reconciliation scenarios" (`revised-roadmap.md:1002-1003`). Must each scenario occur with real money in the pilot, or may failures be shown in the provider's test mode on Production while real jobs show the successful paths?
- **Why.** A real failed payment or payout cannot be scheduled and causing one harms a real person. W6-C5 carried the paid-pilot half to Wave 11 (`docs/execution/wave-6/outline.md:151`). Wave 11 has no slice row (outline G-6).
- **Blocks.** FIX-PROD-007's evidence record.
- **Options.** (A) Every scenario with real money, waiting until each occurs. (B) Real money for transaction, scope change, refund and reconciliation; failed payment and failed payout in provider test mode on Production, before real users or with a test account. (C) All six in test mode on Production; real money only for successful jobs.
- **Engineering recommendation.** None, because each option moves real money differently. Engineering facts: B and C need a provider whose test and live modes can coexist safely in one environment, a vendor criterion for OD-W6-17; A could leave the gate open for the whole pilot.
- **Placeholder until decided (fails closed).** The Phase H paid-pilot half stays open; FIX-PROD-007 records it as not met.

### OD-W11-13 Go/no-go authority and what must be closed first (founder; legal; commercial) — **Must ask** (Pre-pilot round, L5)

- **Question.** Who signs go or no-go for the beta and for the paid pilot; which open founder decisions must be DECIDED first and which may be waived in writing for a controlled pilot (FD-03, FD-04 before beta; FD-05, FD-06 before activation; FD-07, FD-08, FD-12 before paid pilot; FD-09, FD-10; FD-15 before pilot; FD-16 before launch; FD-13's wording); is the paid pilot "launch" for FD-13 and FD-16; and which of FIX-PROD-008's in-scope production locks (outline section 5: R-2 to R-6, R-8 to R-12, R-15) must be switched off for the pilot?
- **Why.** The register gives each FD a timing (`COFOUNDER_DEVELOPMENT_PROGRESS.md:145-161`) but no one has said which timing the pilot triggers (outline A-6). The Wave 8 rows the pilot needs are no longer asked: founder round 23 named them (OD-W8-16 A; W11-C6). FIX-PROD-008 is DONE when every lock named here is switched off or waived.
- **Blocks.** FIX-PROD-007's sign-off; FIX-PROD-008's DONE.
- **Options.** (A) The founder signs; every listed FD decided. (B) The founder signs; a written waiver allowed per FD for the pilot only, each waiver naming its risk.
- **Engineering recommendation.** None: which decisions must close first, and which locks the pilot needs, are the founder's.
- **Placeholder until decided (fails closed).** No go; every FD's own placeholder stands; FIX-PROD-007 lists each as blocking.

### OD-W11-14 The consolidated counsel, CPA and broker package (owner; legal; tax; insurance) — **Must ask** (asked now, question 2)

- **Decided, founder round 28 (2026-11-28): A, one tracker, now.** Engineering prepares one "before real customers" tracker for counsel, the CPA and the broker (`docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`, DRAFT, not sent); **the owner sends it**. Sending it answers nothing: every legal text stays a placeholder marked not for release, and every gate waiting on counsel stays shut, until each answer is recorded.
- **Question.** May engineering draft, and the owner send, one "before real customers" package that lists every return still owed, with what each blocks?
- **Why.** Returns are owed across five documents: terms of service and privacy notice (OD-ID-001-01, `counsel-brief-2026-11.md:169-195`); credential list, insurance minimums, document retention and agreement wording (OD-W3-02, 03, 09, OD-W3-01; `counsel-round-14.md`); safety lists and templates (OD-W2-04, OD-W2-07); messaging consent, content and retention (OD-W7-12 to 14, `counsel-annex-messaging-2026-11.md`); payments, tax and retention (OD-W6-10 to 14, `counsel-cpa-package-2026-11-wave6.md`); deletion in backups (OD-DATA-006-05); deletion at processors (brief question 1.4); holds on job records (OD-ENG-004-02); workmanship guarantee (FD-13 F-2, `FD-13-warranty-insurance-language.md:43`); licensing (`counsel-annex-licensing-2026-11.md`).
- **Blocks.** FIX-PROD-005's pass criteria; FIX-PROD-008's content switches; FIX-PROD-007.
- **Options.** (A) One tracker of every open item, sent now. (B) Send only the beta-critical items now (terms of service and privacy notice, needed before any real user, the invited beta included), the rest later. (C) Wait until the build is further along.
- **Engineering recommendation.** A, as a tracker that adds no new legal question beyond the deletion and processor items Wave 11 raises; the decision to engage counsel, a CPA and a broker and its cost are the owner's.
- **Placeholder until decided (fails closed).** Every legal text stays a placeholder marked not for release; every release gate of outline section 5 that waits on counsel stays shut.

### (e) Engineering mechanics (lead-adoptable)

### OD-W11-16 Where drills and tests run; synthetic data in Production (evidence; process) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Question.** Do the restore drill, failure drills, load tests and privacy test run on Staging, on Production before any real user, or on Production during the pilot?
- **Why.** FIX-PROD-001 names Production; FIX-PROD-003 and 004 do not (outline A-3). Destructive operations in Production are the owner's (operating model section 6).
- **Options.** (A) Everything on Staging; on Production only the restore drill (into a scratch target) and one pass of each drill before the first real user, with synthetic accounts removed afterwards, each step approved by the owner. (B) Staging only. (C) Production during the pilot.
- **Engineering recommendation.** A. B leaves the Production configuration unproven; C harms real people.
- **Placeholder until decided (fails closed).** B.

### OD-W11-17 What the load baseline measures (evidence) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Question.** Is FIX-PROD-003 a measured baseline with no pass/fail thresholds, and are external providers replaced by their test doubles under load?
- **Why.** "Numeric SLOs should be finalized with production telemetry rather than invented here" (`homeowner-app-specification.md:323`). Load on live Stytch, Anthropic or a payment provider costs money and may breach terms.
- **Options.** (A) Baseline only: p50/p95 latency, error rate, queue depth and oldest age per IDS section 47 metric, at OD-W11-10's volume and a stated multiple; doubles for providers. (B) A with thresholds the owner sets. (C) Live providers in the load.
- **Engineering recommendation.** A; B whenever the owner names thresholds.
- **Placeholder until decided (fails closed).** A.

### OD-W11-18 Threat-model method, severity scale, remediation rule and residual risk (process; residual-risk acceptance is the owner's) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Question.** Which method does FIX-PROD-002 use, how are findings rated, which are fixed before the pilot, and who accepts what remains?
- **Options.** (A) STRIDE per trust boundary of the Production deployment and each pilot journey; four severities; Critical and High fixed before the pilot or accepted in writing by the owner; Medium and Low tracked with an owner and date. (B) A with every Medium fixed too. (C) A checklist review only.
- **Engineering recommendation.** A. The owner's acceptance of a residual risk is recorded per finding, never in bulk.
- **Placeholder until decided (fails closed).** A, with no finding accepted until the owner accepts it.

### OD-W11-19 Runbook standard and drill cadence (process) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Options.** (A) One template for every runbook (symptom, detection, first five minutes, steps marked "owner approval", verification, escalation role, last drilled), each IDS section 57 runbook drilled once before the pilot and after every change to it. (B) A without the re-drill rule. (C) Free-form runbooks.
- **Engineering recommendation.** A, matching the existing runbooks' owner-approval markers (`docs/runbooks/README.md`: "Each names its owner, its implementation record and the steps that need the owner's approval").
- **Placeholder until decided (fails closed).** A.

### OD-W11-20 Release-gate activation mechanics (process; with W11-C5) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Options.** (A) Each refusal of outline section 5 lifts by one reviewed change that cites its decision record, flips one gate, adds a test that the gate is open only in the environment named, and is reversible alone. (B) Gates lifted in batches per domain. (C) A runtime flag per gate.
- **Engineering recommendation.** A, the FIX-DIAG-007 precedent ("activation is a reviewed change at the owner's cue"). C would make a legal or vendor gate switchable without review.
- **Placeholder until decided (fails closed).** No gate is lifted.

### OD-W11-21 Privacy-test scope (process; what counts as proof per processor is counsel's) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Options.** (A) FIX-PROD-005 covers every store and processor that holds personal data (PostgreSQL schemas, R2, Redis, Stytch, the AI provider, the email and payment providers if live, logs and the observability sink, backups), with "what proof counsel requires" an open column filled by OD-W11-14. (B) Fixora's own stores only. (C) Database only.
- **Engineering recommendation.** A. FD-14 statement 2 and ADR-0017 require deletion to reach processors or be disclosed.
- **Placeholder until decided (fails closed).** A, with every processor line open until counsel answers.

### OD-W11-22 Production observability minimum (process; the sink is a vendor in OD-W11-06) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Options.** (A) Before any real user: alerts on readiness failure, outbox backlog and oldest age, dead-lettered jobs, failed payments and notifications (FIX-OBS-003 metrics), error-rate spikes, backup failure; each alert naming its runbook. (B) Logs only. (C) A with dashboards first.
- **Engineering recommendation.** A; no vendor implied.
- **Placeholder until decided (fails closed).** A as a checklist line; blocking until a sink exists.
- **A value for the owner (2026-12-31, G-PROD-006-5).** After how many minutes staff see that an expected payment report is missing: `PAYMENT_REPORT_WAIT_MINUTES`, 10 minutes to 3 days. 60 is a demo value, used until the owner decides.

### OD-W11-23 Migration credential and Production release step (mechanics; carries M8, M5) — Adopt recommended

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 28 (2026-11-28): A.**
- **Options.** (A) A separate migration login that owns the schemas, used only by the pre-deploy step; the application login granted least privilege; a ledger ahead of the build refused on Production (no ahead-tolerance) so a rollback across a migration is a roll-forward or a planned expand/contract. (B) A, with the ahead-tolerance kept on Production. (C) The single login, as the test environments.
- **Engineering recommendation.** A; C ends no later than the first Production release by the owner's own decision (`docs/implementation/FIX-DEP-007-plan.md:27`).
- **Placeholder until decided (fails closed).** No Production release.

### (f) Engineering gaps raised by the plans (lead items)

### G-DEP-008-1 The migration credential sits in the API service's environment (lead item; raised by the FIX-DEP-008 plan, D-2)

- **Question.** Railway runs the pre-deploy command inside `fixora-api`, so `DATABASE_MIGRATION_URL` must be a variable of that service and is present in the running API's environment, although no runtime code reads it. Should the migration step move to a separate service or job that holds the credential alone?
- **Options.** (A) Keep it on `fixora-api`, sealed, read only by `db:migrate`, for the pilot. (B) A dedicated migration service or one-off job (an eleventh Railway resource: spend and new infrastructure, decided with FIX-DEP-003 and OD-W11-03).
- **Engineering recommendation.** A for the pilot, B before the first scale-up.
- **Placeholder (fails closed).** A: no service is added; `db:migrate` refuses to run in Production without the migration login or with the application login's URL.

### G-DEP-008-2 An approval record cannot tell the owner from a session using the owner's token (lead item; raised by the FIX-DEP-008 plan, D-1)

- **Question.** `promote.mjs check` requires the approval record to reach `main` through a `needs-owner` pull request merged by the repository owner's account. Sessions working for the owner act through that same account, so `merged_by` alone cannot prove a person approved.
- **Options.** (A) Keep the operating rule that only the owner merges a `needs-owner` pull request, and let OD-W11-15 name who presses deploy. (B) A second GitHub account for engineering sessions, so the owner's account means the owner (no spend; an owner action).
- **Engineering recommendation.** B before the first Production promotion.
- **Placeholder (fails closed).** A: no Production release happens before OD-W11-15 is answered, and that answer names the person who deploys.

### G-DEP-008-3 The Production file would deploy every commit by itself (lead item; raised by the FIX-DEP-008 plan, D-7)

- **Kind.** Lead decides (engineering), before the first `apply` on Production.
- **Background.** Production is to release one commit at a time, after the owner's recorded approval (FIX-DEP-008 D-1). `deploy/railway/production.json` connects each service to `main` with "wait for the checks", as Development and Staging do, and the rule `RAILWAY_SOURCE` asks for exactly that. Applied as it is, every green commit on `main` would go to Production without an approval.
- **Options.** (A) In Production no service follows a branch; a release deploys the approved commit by name, and the rule asks for that. (B) Keep it and rely on people.
- **Engineering recommendation.** A, with FIX-DEP-003 Part 2, where it can be tried on the real project.
- **Placeholder (fails closed).** Production does not exist, and `apply` refuses its file while the owner's values are open.

### G-PROD-006-1 to 4 Gaps the incident runbooks name (lead items; raised by the FIX-PROD-006 plan, section 3)

- **Question.** Four tools or signals the runbooks rely on do not exist: (1) a Production target for the audited staff script; (2) a route or script to re-drive a parked consumer job (`retryParked`); (3) a failed-notification gauge; (4) an authentication log line or metric.
- **Options.** (A) Each becomes a small engineering row before the pilot, after FIX-DEP-003 (1) and FIX-OBS-002/003 (3, 4). (B) Accept them for the pilot and handle the cases by reading logs.
- **Engineering recommendation.** A.
- **Placeholder (fails closed).** The runbooks say the tool or signal is missing and route the case to the owner; nothing is repaired in Production by any other path.
- **State on 2026-12-25.** (3) is built (G-ENG-005-3). (2) is half built: an event that one consumer failed is delivered to it again with `requestEventRedelivery`.
- **G-PROD-006-2, asked of the owner (access); answered below.** An event that could not be put on the queue at all is parked, and no command starts it again. **Who may do that?** `event.redeliver` (`platform_admin`) was given for one published event to one named consumer; a parked event would go to every consumer, so using that right would widen it. (A) The same people and the same right, with a recent sign-in, a reason and an audit record. (B) A right of its own. (C) No command; engineering repairs each case. **Engineering recommendation: A.** It is the same small group and the same kind of repair, and an event that was never published reached no consumer in the usual case. Any command must refuse a parked event older than the 30 days for which a repeated delivery is recognised, because a publish that timed out may still have arrived.
- **G-PROD-006-2, decided on 2026-12-25: A** (statement 2 of `owner-decision-2026-12-25-three-answers.md`, founder decisions; recorded by pull request #915). Built as `restartParkedEvent` (`docs/implementation/G-PROD-006-2-plan.md`): `event.redeliver`, `platform_admin`, a recent sign-in, a reason, an audit record, and a refusal once the event is 30 days old less one hour. (2) is closed.

### G-DEP-003-1 The edge baseline does not cover Production (lead item; raised by the FIX-DEP-003 plan, D-7, hand-off H-2)

- **Question.** `platform/security/edge/baseline.json` admits Development and Staging only (FIX-SEC-002 decision D1). Production's Cloudflare configuration therefore binds no host. Who extends the baseline to Production, and with which thresholds?
- **Options.** (A) A FIX-SEC-002 follow-up adds `production` with its own decided thresholds before the first Production host is bound. (B) Reuse the non-production thresholds unchanged.
- **Engineering recommendation.** A.
- **Placeholder (fails closed).** Binding any Production host is `CLOUDFLARE_ENVIRONMENT`; nothing is published.

### G-PROD-005-1 Finished queue jobs keep the account id in Redis (lead item; raised by the FIX-PROD-005 drill)

- **Question.** A finished job stays in Redis with its whole event, account id included, for as long as a worker setting says (`EVENT_CONSUMER_JOB_RETENTION_MS`, one minute to 30 days, no default; one day, fixed, for Commerce's own queue). An erasure does not touch it. FD-14 statement 8 names the outbox, the duplicate-check markers, failure records and stored keys, not queue jobs. Which limit applies?
- **Options.** (A) The owner confirms that statement 8's 30 days covers queue jobs too, and the setting stays below it. (B) Finished jobs are removed at once.
- **Engineering recommendation.** A: the outbox keeps the same event for 30 days already.
- **Decided 2026-12-24 (A).** A part-owner answered directly: a finished job may keep an account id for at most 30 days, the same as sent events; counsel may shorten it later (`docs/01-business/founder-decisions/owner-decision-2026-12-24-finished-jobs-30-days.md`).
- **Status.** Decided, and enforced once the G-PROD-005-1 pull request is on `main` and deployed: every hour the worker removes the finished jobs, successful or failed, of every queue that ended more than 29 days ago, with or without traffic (`docs/implementation/G-PROD-005-1-plan.md`).
- **The settings (unchanged).** Both settings that keep an event's job (`EVENT_CONSUMER_JOB_RETENTION_MS` and `DIAGNOSIS_PROCESSING_JOB_RETENTION_MS`) already refuse a value above 30 days, and Commerce's own queue keeps one day.
- **Limits of A.** The 30 days count from the end of the job. A job that has not ended (waiting, delayed or running) has no limit. The clean-up needs a running worker and Redis: if either is away for more than a day, an old job can outlast the limit until the first clean-up after they return. Erasure stays switched off for real people for the other open reasons.

### G-PROD-005-2 The reason typed into an audit record can name a person (lead item; raised by the review of the FIX-PROD-005 drill)

- **Question.** Audit rows never change, and FD-14 statement 3 allows it because they "refer to a person only by an internal identifier". Some rows also hold a reason that a staff member typed, and it can name the person. An erasure does not touch it. May that text stay, and for how long?
- **Options.** (A) The text stays with its row for the audit period (F-3), and staff are told not to type names in it. (B) The erasure blanks the text; audit rows would then change, which needs an ADR. (C) Reasons are chosen from closed lists only.
- **Engineering recommendation.** A, for counsel to confirm together with F-3.
- **Placeholder (nothing changes).** The text stays. Erasure stays switched off for real people.

**Added 2026-12-25 (review of the FIX-OPSW-007 availability record).** Since the part-owner's decision of that day, the audit record of a change to a technician's working times also keeps the times before and after. After an erasure they stay beside the anonymous account id. FD-14 statement 3 speaks of internal ids only, and somebody who knows the schedule could match a pattern of times to a person. The rows stay as they are; counsel is asked about these times together with FD-14 F-3. Erasure is still switched off for real people, so nothing waits for this today.

### G-PROD-005-3 What a person's copy of their data must hold (owner, counsel to confirm; raised by the FIX-PROD-005 drill, Part 2)

- **Question.** The content of the copy was approved in November 2026 as it was built then (OD-W2-08). It holds the account, consents, contact addresses, messages, the waitlist, and a list of diagnosis cases and files. Not in it are requests and appointments, the job and its reports, payments, complaints and claims, the answers and transcripts of a diagnosis, and a technician's own company records. Some of these were built later. Others already existed and were not included: 21 of the 48 open tables are older than the copy, among them the requests, the answers and transcripts, and the company records. Which of them belong in it?
- **Options.** (A) Every record about the person that the person can already see in an app, one section per area, never another person's details. (B) A, and also the internal records about the person, such as findings and audit rows. (C) Leave the copy as it is and say in it what it does not hold.
- **Engineering recommendation.** A, one area at a time, each with its own review. Staff notes stay with counsel (OD-W8-07), and the home's shared records follow the household rule (FIX-ID-006 plan, C10).
- **Placeholder (nothing changes).** The copy stays as it is. The drill keeps the list of what it holds and fails when that changes (`apps/worker/src/test-support/privacy-drill-copy.ts`). **Production:** it does not exist yet. Its configuration already holds the copy's settings, and only the file storage is missing. As written, the programs would refuse to start; adding the storage would switch the copy on. So this question needs its answer before Production gets file storage.
- **Decided 2026-12-28, first area (recommended option, confirmed by the part-owner on 2026-12-28).** The copy also holds the person's requests, jobs and own problem reports. Somebody whose account is closed gets only what they wrote themselves. Built in FIX-PROD-005 Part 3 (`docs/implementation/FIX-PROD-005-plan.md`, section 17). **Not decided by this:** the other areas (each stays out until its own change and review), any retention time, any legal wording, and what counsel still has to confirm.
- **Added 2026-12-30, ids of staff members.** Twelve tables name the staff member who did something, or belong to a record that does: campaigns and their rules, partner access, the set-up of a company at the payment provider, and events sent again (list: `docs/implementation/FIX-PROD-005-plan.md`, section 20). Nobody has decided whether a staff member's own copy holds them, how long they are kept, or what happens when that account is closed. Nothing changes until then.

### G-DATA-002-1 A migration whose commit reply is lost is logged as rolled back (lead item; raised by the review of pull request #786)

- **Question.** When the connection is lost after PostgreSQL received the `COMMIT` of a migration, `db:migrate` logs `database migration failed and was rolled back`, although the migration may have been applied (`platform/database/src/migrations/runner.ts`). Older than that pull request. A rerun is safe: it reads the ledger, and a migration and its ledger row commit together.
- **Options.** (A) Report that case as an unknown outcome and say to run `db:migrate --plan` or rerun. (B) Leave the message and rely on the rerun.
- **Engineering recommendation.** A.
- **Decided 2026-12-24 (lead).** A, fixed on branch `fix/G-DATA-002-1-migration-commit-unknown`: the command says the outcome is unknown and to run `db:migrate --plan`. It does not block the pilot: the release stops and a rerun reads the ledger.
- **Placeholder (fails closed).** The command still exits 1 and the release stops; whoever runs it reads the ledger with `db:migrate --plan` before deciding anything.

### G-PROD-004-1 Places that hold a database connection while waiting on an outside service (lead item; raised by the review of pull request #798)

- **Question.** Pull request #798 ends the wait for a silent file store with the request. Five other places ask an outside service inside an open transaction. Each is bounded, so none can wait forever, but each holds a connection meanwhile. Which must change, and before what?

  | Place | Longest wait | Proposal |
  | --- | --- | --- |
  | Building a privacy export (`privacy-export-preparation.ts`) | 10 seconds a storage call, set in `deploy/railway/`; about ten calls in one transaction, which also locks the request row. The job's run limit does not end a call in progress | **Blocks live use**: read and write the files outside the transaction |
  | The three section writers of that export (Home Intelligence, Diagnosis & AI, Engagement) | One call of 10 seconds in each consumer's transaction | **Blocks live use**, with the row above |
  | Testing an integration and syncing an external catalog (`testIntegration`, `syncExternalCatalog`) | 10 seconds a call, inside the request | Before a real partner is connected; none is today |
  | Confirming completion evidence (`attachCompletionEvidence`) | Ends with the request, as #798 does | Not blocking; it needs its own test with a silent store |
  | Deleting Diagnosis media (`deletion-operations.ts`) | One call with the job's storage limit; one file a transaction | Not blocking; the object must be gone before the row says so |

- **Options.** (A) As proposed in the table. (B) Accept all five for the pilot and watch the connection pools.
- **Engineering recommendation.** A.
- **Decided 2026-12-24 (lead, option A; an engineering choice).** The privacy export is changed in its own pull request before live use. Until then every wait keeps the limit it has.

### G-PROD-004-2 to 5 Gaps the provider drills found (lead items; raised by the FIX-PROD-004 plan, section 5)

- **Question.** The drills passed, but four things are missing. When must each be there?

  | Gap | What is missing | What it blocks |
  | --- | --- | --- |
  | G-PROD-004-2 | A way to send a refused or unknown email again. `FAILED_FINAL` is final and no command or script does it | Any service notice or real campaign by email |
  | G-PROD-004-3 | An alert for an email with an unknown outcome. Today it is a log line and, later, an audit row that late delivery reports share | The same |
  | G-PROD-004-4 | The provider's error code in the AI worker's log, to tell an outage from a rejected request or a case with nothing to send. **Built 2027-01-01** (`providerCallFailureCode`) | Nothing any more; it blocked running AI for real customers |
  | G-PROD-004-5 | `PROVIDER_UNAVAILABLE` in the published answers of the upload confirmations, which already return it | Nothing; it goes with the next contract change |

- **Options.** (A) Each is built before what it blocks. (B) Accept them and rely on people reading logs.
- **Engineering recommendation.** A.
- **Placeholder (fails closed).** No service notice goes by email, campaigns are switched off, and Production refuses the real AI provider. The runbooks say what is missing.

### G-PROD-004-6 A worker that cannot reach Redis did not stop (lead item; found on `main` on 2026-12-25)

- **What was wrong.** When Redis was unreachable or silent from the start, or was lost while the worker ran, `fixora-worker` did not end on the stop signal. It still ran after 35 seconds, so the platform had to kill it. The AI worker had the same fault with its media jobs switched on. Without them (its state today) it stops. The API does not use Redis.
- **Fixed (an engineering choice, with this entry's pull request).** From the stop signal on, a worker waits for Redis only while Redis answers. After about 2 seconds without an answer it says so in the log, ends its connections and closes. A connection lost for a moment during the stop is tried again until then. A job whose end could not be reported to Redis is delivered again after the next start, and a consumer that already applied it ignores the repeat.
- **Measured on 2027-01-02,** on one computer with the built workers, PostgreSQL 16 and Redis 7, from the stop signal to the end of the process. This is not a measurement of the hosted platform.

  | Case | Time |
  | --- | --- |
  | `fixora-worker`, nothing in progress (5 stops) | 1.0 to 1.1 s |
  | `fixora-worker`, Redis unreachable (5 stops) | 2.0 to 3.3 s |
  | `fixora-worker`, Redis silent (5 stops) | 2.3 to 2.5 s |
  | `fixora-worker`, a job that ends 1 s and 3 s after the signal (1 stop each) | 2.0 and 4.0 s |
  | `fixora-worker`, a job whose first statement cannot end, with a limit of 5 s (1 stop) | 6.0 s |
  | `fixora-ai-worker`, media jobs off (5 stops) | 1.0 s |

  So in these cases a stop takes about 1 second more than the job in progress. An attempt of a consumer is given up at `EVENT_CONSUMER_JOB_TIMEOUT_MS` (30 s in the manifests), which would make about 31 seconds when its first statement is the one that waits. **That is not an upper bound** (read in the code, not measured): the limit counts for each statement by itself, and the stop waits until the abandoned transaction has ended. When a later statement waits, a stop may take about twice the limit, and sometimes more. `worker-stop.integration.test.ts` holds two rules: a job in progress is finished first, and one whose statement cannot finish is given up and applied after the next start. The stop signal also reached the worker through the `start` command of the manifest.
- **Not bounded.** A scheduled job finishes its current unit of work, and its database statements have no time limit of their own. With a lock on a whole table, held on purpose all the time, the worker had not stopped after 20 seconds. The AI worker's media jobs may take 15 minutes (`DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS`); that was not measured.
- **Open: how long a stop may take.** Without a waiting time the platform waits 0 seconds between the stop signal and the end of the old process ([Railway, deployments](https://docs.railway.com/reference/deployments), read 2027-01-02). Nothing is lost: a job that was cut off is delivered again, but only after its lock has lapsed (twice its time limit) and the next check, every 30 seconds. Proposed (the recommended option): `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` = 45 on both workers, in the Development and Staging manifests. It covers the usual case, not every case. It takes effect when a person applies the manifest, and the Staging drill confirms it. **For the owners:** the value for Production; its manifest names none. Not blocking.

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
- **OD-W5-02 option B**, **OD-W6-08 option B** (minimal Operations surfaces): answered by founder round 23, **OD-W8-16 A** (FIX-SEC-005, FIX-OPSW-006, FIX-OPSW-007, FIX-OPSW-011 with FIX-SVC-007 before invited users; FIX-OPSW-008 before real money): W11-C6, W11-C9.
- **OD-W8-04 option B** (round 23; the money amount for a second person, still open): OD-W11-11. **OD-W8-05 option B** (round 23; age only, the FD-15 values due before the pilot): OD-W11-09. **OD-W8-13** (staff hostnames, Cloudflare Access and allow-lists; owner actions at the lead's cue once FIX-SEC-005 is merged): outline R-14.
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
