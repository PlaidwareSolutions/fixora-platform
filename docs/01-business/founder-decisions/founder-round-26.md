# Founder Round 26: Wave 11 Opened for No-Cost Preparation; One "Before Real Customers" Tracker for Counsel, the CPA and the Broker

| Record | |
| --- | --- |
| Date | 2026-11-28 (US Central) |
| Decided by | The owner (founder decision interview, round 26, held in chat as question rounds; two answers) |
| Related | The Wave 11 planning package on PR #475, branch `docs/wave-11-opening` (not yet on `main`): `docs/execution/wave-11/outline.md`, `execution-sequence.md` and `founder-decisions-needed.md` (OD-W11-01 to OD-W11-23), the nine drafts in `docs/requirements/wave-11/` and the draft of the new row FIX-PROD-008, each cited here as "on PR #475"; the Wave 8 package of PR #447 (founder round 23, merged 2026-11-28; OD-W8-04, OD-W8-05, OD-W8-16); the operating model's permission boundaries (`docs/00-governance/claude-led-engineering-operating-model.md` section 6); the counsel brief and its annexes; the Wave 6 counsel and CPA package |

The owner answered the first Wave 11 round in chat on 2026-11-28, the same day as round 25 (Wave 9), so this is round 26. The round opens Wave 11 for its **no-cost preparation only**. No Production environment, account, zone, bucket or key is created or approved; no spend, vendor, number or wording is approved; each answer below fixes the rule, not a value, and every value the register marks as the owner's, counsel's, the CPA's or the broker's keeps its fail-closed placeholder. No money rule is added: OD-W6-08 (round 18) and round 23's money answer are unchanged.

## Wave 11 is open for its no-cost preparation

- **OD-W11-01, approved in full (option A)**: the order, the lane split, the entry gates and corrections W11-C1 to W11-C10 of the outline on PR #475, including the new row **FIX-PROD-008** ("Production activation: release gates, live providers and approved content, one switch at a time"; owner `platform`, P0; W11-C5), which lifts each production refusal R-2 to R-6, R-8 to R-12 and R-15 by its own reviewed change, only once that refusal's decision record exists. Wave 11 holds **10 rows**; relative to `main` (248 rows since the Wave 8 package, PR #447, merged on 2026-11-28) the catalog holds **249**; once the Wave 10 (round 24) and Wave 9 (round 25) packages merge too, 242 + 6 + 1 + 4 + 1 = **254**. The specification amendments (W11-C10) land as dated notes with wording closed at planning.
- **OD-W11-02, start now (option A)**: group 1 of the outline (section 7: FIX-DEP-003 Part 1, the configuration with every ID `null` and the owner's values unset; the written half of FIX-DEP-008 with the release and rollback procedure rehearsed on Staging; FIX-PROD-006's runbooks for dependencies that exist; the infrastructure half of FIX-PROD-002; the checklist document of FIX-PROD-007, open items only) may start beside Waves 5 to 8, inside the shared slot limit the lead sessions run; **every earlier wave keeps priority** when both are ready. Nothing in group 1 creates or pays for anything.

## The founder's answers

- **OD-W11-14, the "before real customers" tracker: option A, one tracker, now.** Engineering prepares **one tracker** of every return still owed by counsel, the CPA and the insurance broker, with what each blocks and which items are beta-critical (the terms of service and privacy notice are needed before any real user, the invited beta included). **The owner sends it.** It is drawn only from the Wave 11 package and the existing counsel, CPA and broker documents and adds no new legal question beyond the deletion and processor items Wave 11 raises. Until the answers arrive, every legal text stays a placeholder marked not for release, and every release gate that waits on counsel stays shut.

## Lead-adopted under the founder's standing delegation (2026-11-03), not founder decisions

The recommended option of each, as the register on PR #475 states it:

- **OD-W11-16 (where drills and tests run): A.** Everything on Staging; on Production only the restore drill into a scratch target and one pass of each drill before the first real user, synthetic accounts removed afterwards, each step approved by the owner.
- **OD-W11-17 (the load baseline): A.** A measurement with no pass/fail thresholds; external providers replaced by their test doubles under load.
- **OD-W11-18 (threat model): A.** STRIDE per trust boundary and pilot journey; four severities; Critical and High fixed before the pilot or accepted in writing by the owner, per finding, never in bulk.
- **OD-W11-19 (runbooks): A.** One template; each IDS section 57 runbook drilled once before the pilot and after every change to it.
- **OD-W11-20 (release-gate activation): A.** Each refusal lifted by one reviewed change citing its decision record, reversible alone; no runtime flag.
- **OD-W11-21 (privacy-test scope): A.** Every store and processor holding personal data; counsel's proof per processor stays an open column until the tracker's answers arrive.
- **OD-W11-22 (Production observability minimum): A.** The minimum alerts before any real user, each naming its runbook; no vendor implied.
- **OD-W11-23 (migration credential): A.** A separate migration login used only by the pre-deploy step; no ahead-tolerance on Production.

## What follows (engineering, no further decision)

1. The Wave 11 package on PR #475 records these answers: the register marks OD-W11-01, 02 and 14 decided and OD-W11-16 to 23 adopted, the sequence becomes approved with the OD-W11-01 and OD-W11-02 gates lifted, and the drafts move from DRAFT to READY for planning with their gate lines following the answers.
2. The catalog change on PR #475 (W11-C1: the real dependencies of the nine rows; W11-C5: the new row FIX-PROD-008), and FIX-PROD-008's requirement file in `docs/requirements/wave-11/`.
3. The "before real customers" tracker, drafted by engineering on PR #475 (`docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`) for the owner to send; it moves beside the other counsel documents after review.
4. The first starts in a free lane, earlier waves keeping priority: FIX-DEP-003 Part 1 first, then FIX-DEP-008's written half, FIX-PROD-006's existing-dependency runbooks, FIX-PROD-002's infrastructure half and the checklist document as slots free.

## Not decided

- **Production itself** (OD-W11-03): whether, when, in which workspace and region, and with what budget, monitored or with a hard limit. Until decided no Production exists and `production` stays refused by every rule and tool.
- **The rest of the Pre-Production round**: the immutable build (OD-W11-07), the product domain (OD-W11-04), backups and point-in-time recovery on or off (OD-W11-05), who may touch Production (OD-W11-15; the lead holds no Production token meanwhile), and whether an unpaid invited beta comes first (OD-W11-10, first half).
- **The Pre-pilot round**: AI in the pilot and the live-key sessions (OD-W11-06), the pilot's participants, duration and volume (OD-W11-10), real-money limits and the amount above which a second person approves a money action (OD-W11-11; round 23's rule stands, its amount is open; money stays test money only), the paid-pilot evidence (OD-W11-12), go/no-go authority and what must close first (OD-W11-13), an independent security assessment (OD-W11-08), and the FD-15 values (OD-W11-09).
- **The Values round**: RPO, RTO, backup frequency and retention (OD-W11-05's values), set after FIX-PROD-001 measures a real restore.
- **Every counsel, CPA and broker answer** the tracker asks for. Sending the tracker does not answer it.
- Carried, not reopened here: every vendor pick in its own evidence-table round (payment OD-W6-17, email OD-W7-15, background checks OD-W3-04, observability), FD-03 to FD-10, FD-12, FD-13's wording, FD-15, FD-16, and any wording for real people.

## What this round does not settle

No Wave 11 requirement has started. Approval does not create Production or any account, zone, bucket or key, authorise any spend, choose any vendor, set any number, approve any wording for real people, lift any production refusal, or decide go or no-go for the beta or the pilot. Each requirement needs its plan.
