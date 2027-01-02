# FIXORA

# Founder Decisions Needed for Wave 9

**Status:** DECIDED for the opening round. Drafted 2026-11-27 with the Wave 9 outline and the sequence; the owner answered OD-W9-01 to 04, 07 to 09, 14, 15, 17, 19, 21 and 22 and the second-person parts of OD-W9-06 and OD-W9-18 in founder round 27 (2026-11-28), recorded in `docs/01-business/founder-decisions/founder-round-27.md` on branch `docs/founder-round-23`. The lead adopted OD-W9-06 (as corrected), 11, 12, 13, 16, 18 (except the second person), 20, 24, 25 and 26 at the recommended option under the standing rule. OD-W9-05, 10 and 23 are deferred to the round that switches marketing on. The values the round did not name (the minimum group size, the referral reward, frequency and quiet hours, attribution, every retention period) and every counsel answer keep their fail-closed placeholders.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number, window, list and wording is the founder's or counsel's; each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such), and a fail-closed placeholder that stands until it is decided. Each entry is tagged **ask** (spend, vendor, legal, money, privacy, governance or a founder value: it must be put to the founder) or **adopt** (sequencing, evidence, process or product mechanics: under the founder's standing rule of 2026-11-03 the lead adopts the recommended option and reports it; the founder may overturn it).

## 1. What the founder must decide (needs-owner summary)

> **Answered in founder round 27 (2026-11-28).** The summary and the interview below are kept as asked; each register entry in section 2 carries its **Decided**, **Adopted** or **Deferred** line. Still open: the minimum group size (OD-W9-15), counsel's purpose-limitation answer (OD-W9-07) and its yes to de-identified evaluation records (OD-W9-14), the referral reward (OD-W9-09, a later money decision), every counsel answer of the annex (OD-W9-22) and retention (OD-W9-21), and the deferred OD-W9-05, 10 and 23.

**Blocks the first requirement (FIX-GROW-001):**

1. **OD-W9-01**, approve the sequence, the outline and the catalog corrections W9-C1 to W9-C13 (owner; governance: execution sequences and catalog changes need the founder). W9-C8 (FIX-MGMT-009 to Wave 10) was decided in founder round 24 and W9-C10 (FIX-MGMT-010 and 011 here) in founder round 23; both are recorded, not asked.
2. **OD-W9-02**, whether Wave 9 starts beside the running waves (owner; governance and sequence: an ask, asked with OD-W9-01 in question 1).

Nothing else blocks FIX-GROW-001. OD-W9-08 (offers), OD-W9-11 (experiments) and OD-W9-21 (retention) shape which tables it creates, and each has a placeholder that lets it start.

**Blocks a later step, not the start:**

3. **OD-W9-06** (who may build, approve and send) and **OD-W9-07** (audience attributes) before FIX-GROW-002 is planned for build.
4. **OD-W9-12**, **OD-W9-13** and **OD-W9-15** before FIX-INT-002 (and OD-W9-15 before FIX-MGMT-011 shows a count); **OD-W9-14** before FIX-INT-004 evaluates any case.
5. **OD-W9-18** before FIX-MGMT-006 (and the proposed FIX-PLAT-010); **OD-W9-17** before FIX-MGMT-007 (and the proposed FIX-DIAG-011); **OD-W9-19** and a price list before FIX-MGMT-008.
6. **OD-W9-04** before FIX-VS-011 starts; **OD-W9-03**, **05**, **22** and **23**, and for email the Wave 7 provider choice (OD-W7-15), before FIX-VS-011 sends to anyone but test addresses and before the proposed FIX-ENG-007 is switched on. OD-W9-10 is not a send gate (its placeholder records facts only).
7. **OD-W9-09** decides whether the proposed FIX-ENG-008 (referrals) exists at all.

**Everything else (OD-W9-10, 11, 16, 20, 21, 24 to 26) blocks no build.** Each has a fail-closed placeholder; nothing is sent to or shown about real people until the founder and, where named, counsel answer.

### 1.1 The proposed question round: eight plain-language questions, in order

Asked as one short round (the founder-decision interview format). Each question gives the options, what each costs in plain terms, and the engineering recommendation where engineering can defend one. Question 7 carries no engineering recommendation: round 23 chose the second-person list itself, and extending it is the founder's call.

| # | Question (plain language) | Options and what each costs | Decisions | Tag |
| ---: | --- | --- | --- | --- |
| 1 | **Approve the Wave 9 plan and let it start now?** The plan adds four new pieces of work: (a) a stored on/off switch list for features, the "flag store" you kept out of Wave 1 on 2026-11-02 ("No database-backed feature-flag store in Wave 1"); (b) control over which AI model, prompt and rule version runs; (c) the delivery path for marketing messages; (d) neighbour referrals, only if you say yes in question 4. The partner screen has already moved to Wave 10 (your round 24 answer; nothing to decide). The pricing screen stays in Wave 9 but is held until a price list exists, since technicians price each job and no later wave has a price list either. Start the Growth and analytics foundations now, beside the running waves, with the earlier waves keeping priority? | **(A) Approve all, start now** (recommended): Wave 9 work shares the lead sessions' slots with Waves 5 to 8, which go first when both are ready; no outside cost; nothing reaches a customer until questions 2 to 8 allow it. **(B) Approve, start only the foundations** (tables and rules, no consumers or routes): the same cost, the wave ends later. **(C) Approve, wait for Wave 8 to finish**: no overlap, the wave starts weeks later. **(D) Approve without the flag store**: flags stay fixed in code and every change needs a deployment; the flag screen (FIX-MGMT-006) cannot be built | OD-W9-01, OD-W9-02, OD-W9-19 | ask (governance, sequence, money) |
| 2 | **Will Fixora send any marketing in the pilot?** Always only to homeowners who said yes to marketing, only after counsel answers, information only, with no discounts or credits | **(A) None in the pilot**: the chain is built and tested with made-up homeowners only; no cost; growth messages wait. **(B) In-app only**: no email cost; reaches only people who open the app. **(C) In-app and email** (recommended to build for; switched on only after counsel and a provider): reaches more people; adds email volume and possibly a provider marketing plan (question 8 and the deferred OD-W9-23) | OD-W9-03, OD-W9-08 | ask (legal, privacy, money) |
| 3 | **What should the first campaign be?** | **(A) A seasonal maintenance reminder** (recommended): staff pick the date; needs no new trigger and no wait period. **(B) A follow-up for people who got a diagnosis but did not book**: needs you to name a wait period; touches a sensitive moment. **(C) A message after a completed job**: needs no new trigger; may only ask for a referral if question 4 says yes. Capacity offers ("a technician has free time nearby") are not offered: they depend on the fee decision (FD-12) | OD-W9-04 | ask (product) |
| 4 | **Referrals: may a homeowner share a link with neighbours?** | **(A) A share link with no reward**: the homeowner shares it themselves; Fixora never messages the neighbour and never tells the homeowner who joined; small build (FIX-ENG-008 plus a sign-up change); no money. **(B) Rewards later**: as A now, a reward you name later (a money decision then). **(C) Not yet**: no build, no cost; round 19 moved referrals here, and they would move again | OD-W9-09 | ask (money, privacy) |
| 5 | **What may we use or show about a home?** (a) To choose who gets a campaign; (b) the smallest group a staff dashboard may show as a number | (a) **Area only** (recommended until counsel answers): open service region, marketing consent and preference; nothing about the house. **Also equipment type or past service**: more relevant messages, but using equipment facts recorded for service is a purpose-limitation question for counsel, and past service can reveal a household's circumstances. (b) **A number you name** (N): smaller groups show "fewer than N" at every level, region included; with two ZIP codes even a region can be small. Until you name N, no count is shown (as round 23 did for waitlist counts) | OD-W9-07, OD-W9-15 | ask (privacy) |
| 6 | **AI evaluation: compare the AI's answer with what the reviewer and technician found?** Only for homeowners who agreed to "AI training and evaluation use", with no video or audio copied. And if a homeowner later withdraws, do we delete their past comparison records? | **(A) Consenting homeowners only, no video or audio** (recommended): small build; lets you judge an AI version before switching. Then on withdrawal: **delete past records** (simplest to explain; past results lose that case) or **keep them de-identified** (results stay comparable; needs counsel's yes). **(B) Do not evaluate in Wave 9**: no build; AI version changes are judged without evidence | OD-W9-14 | ask (privacy) |
| 7 | **Who approves?** (a) Must you personally approve switching the AI to a different model version (same provider)? (b) Should a second staff member approve campaign sends, AI prompt and rule changes, and feature-flag changes? Round 23 required a second person only for policy version approval and staff role changes | (a) **You approve each model change**: slower, you stay in control of AI behaviour and cost under the $50 monthly ceiling. **Staff may switch**: faster, the cost risk sits with staff. (b) For each of the three: **a second staff member**: needs two staff in the pilot, slower; **one person with a reason and a fresh sign-in** (as round 23 did for account closure): faster, one person can act alone. No engineering recommendation | OD-W9-17, the second-person parts of OD-W9-06 and OD-W9-18 | ask (governance, vendor, spend) |
| 8 | **Send counsel a short marketing-and-analytics annex now, together with the messaging annex?** It asks about promotional email rules, in-app promotions, consent records, which home facts may be used, referrals, AI evaluation use, small-group display, and how long these records are kept | **(A) Now, with the messaging annex** (recommended): one counsel review; counsel's fee for one more short annex; the answers are the long pole for any real send. **(B) Later, when Wave 9 is built**: no cost now; real sends start later. **(C) No counsel**: marketing stays off for good | OD-W9-22, OD-W9-21 | ask (legal) |

**Deferred to the round that switches marketing on** (not asked now; each placeholder fails closed): OD-W9-05 (frequency and quiet hours: until decided every recipient is suppressed), OD-W9-10 (attribution: until decided conversions are recorded as facts with no "converted" claim), OD-W9-23 (marketing email provider and spend: until decided no promotional email channel exists).

**Adopted under the standing rule of 2026-11-03 and reported** (the founder may overturn any): OD-W9-06 as corrected (only `platform_admin` holds the campaign permissions; the operations-agent role of round 23 holds no campaign, flag or AI permission; the second-person part is question 7), OD-W9-11 (no live experiment on real people), OD-W9-12 (PostgreSQL projections, no warehouse or vendor), OD-W9-13 (the initial metric list, values only, no targets), OD-W9-16 (no forecasts or geospatial cells beyond what a count needs), OD-W9-18 except its second-person part (flag mechanics), OD-W9-20 (no AI-written campaign content), OD-W9-24 (failure fallback), OD-W9-25 (Management analytics and accessibility), OD-W9-26 (lifecycle states).

Carried from earlier registers and relevant here (references only, section 3): OD-W7-05 (maintenance source), OD-W7-10 (reminders, quiet hours, frequency), OD-W7-12 to 15 (messaging counsel and provider), OD-W7-21 (homeowner analytics), OD-ENG-001-01 (the feedback questions), OD-ID-008-01 (who verifies a contact address), FD-09, FD-12, FD-13, FD-14 statement 1, FD-16, HOME6-F2, and founder round 23's answers (OD-W8-01 with W8-C9 and W8-C10, OD-W8-03 and OD-0012-3, OD-W8-04, OD-W8-11, OD-W8-22, OD-W8-28) and round 24's (FIX-MGMT-009 to Wave 10, FIX-ECO-006, a pretend partner only).

## 2. Register

### (a) Founder, governance and commercial decisions

### OD-W9-01 Approve the package, catalog corrections W9-C1 to W9-C13 and the specification amendments (owner; governance; ask, question 1)

- **Decided, founder round 27 (2026-11-28): A.** W9-C1 to W9-C13 approved (W9-C8 and W9-C10 already decided by rounds 24 and 23), including the four new rows FIX-PLAT-010 (the database-backed flag store the owner kept out of Wave 1 on 2026-11-02), FIX-DIAG-011, FIX-ENG-007 and FIX-ENG-008 (OD-W9-09 B). The catalog edit lands with this change: the Wave 9 dependency columns carry the real dependencies as FIX identifiers and the four rows are added (248 to 252 on this branch after #447; 254 with #473 and #475). Specification amendments land as dated notes with wording closed at planning.
- **Question.** May the 16 Wave 9 rows (the catalog's 15, plus FIX-MGMT-010 and 011 moved here by round 23, less FIX-MGMT-009 moved to Wave 10 by round 24) carry the real dependencies of outline section 2; may the proposed rows FIX-PLAT-010 (the database-backed flag store the owner kept out of Wave 1 on 2026-11-02), FIX-DIAG-011, FIX-ENG-007 and, with OD-W9-09, FIX-ENG-008 be added; may FIX-MGMT-008 stay in Wave 9 held until a price list exists (W9-C9, OD-W9-19); may the exit gate be read as W9-C11 proposes; and may the specifications be amended at planning (outline section 9)? W9-C8 and W9-C10 are recorded moves (rounds 24 and 23), not part of this question.
- **Why.** The catalog's column lists `-` or only the domain's own foundation for every row (outline G-1); no row builds the flag store, the AI version commands or the promotional delivery path (G-2 to G-4). The flag store reverses the owner's rule "No database-backed feature-flag store in Wave 1" (`docs/execution/wave-1/execution-sequence.md` line 17; `docs/implementation/FIX-DIAG-007-plan.md` line 218), so it is the owner's to approve.
- **Blocks.** Opening the wave; FIX-GROW-001.
- **Options.** (A) Approve W9-C1 to W9-C13 as proposed (W9-C8 and W9-C10 already decided), amendments as dated notes with wording closed at planning. (B) Approve the dependency corrections (W9-C1 to W9-C3), W9-C9, W9-C11, W9-C12 and the two rows that need no product decision (W9-C4, W9-C5); decide W9-C6 and W9-C7 with OD-W9-03 and OD-W9-09. (C) Keep the catalog and treat the outline as advisory: the screens would then have to build server code inside a client row.
- **Engineering recommendation.** A if the founder answers questions 2 and 4 in the same round; otherwise B.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; the proposed rows are unmet tokens, so FIX-MGMT-006, FIX-MGMT-007, FIX-GROW-004 Part B and FIX-VS-011 cannot start; no specification is amended.

### OD-W9-02 Start timing: may Wave 9 begin beside Waves 5 to 8 (owner; governance and sequence; ask, in question 1; precedent OD-W7-02 and round 23's OD-W8-02)

- **Decided, founder round 27 (2026-11-28): A.** Group 1 starts now inside the shared slot limit the lead sessions run, earlier waves keeping priority when both are ready.
- **Question.** Group 1 of outline section 5 (Growth and Intelligence foundations, and the proposed FIX-PLAT-010 and FIX-DIAG-011) depends on nothing unmerged. May it start once the round approves the package, beside the running waves, or does Wave 9 wait for the Wave 8 exit?
- **Why.** "A later wave may start early only when its dependencies are satisfied and the architecture is stable" (progress report section 5).
- **Blocks.** When FIX-GROW-001 may start.
- **Options.** (A) Start group 1 now inside the shared slot limit the lead sessions run, earlier waves keeping priority when both are ready (the owner's maximum-parallelism instruction of 2026-11-27). (B) Start only FIX-GROW-001 to 003 and FIX-INT-001 to 003 (no consumers, no routes in use). (C) Wait for the Wave 8 exit.
- **Engineering recommendation.** A: disjoint packages (`domains/growth`, `domains/intelligence`, `platform/feature-flags`, `domains/diagnosis-ai`) and no external effect until the slice.
- **Placeholder until decided (fails closed).** C.

### OD-W9-03 Marketing in the pilot: whether, to whom and through which channels (founder with counsel; legal, privacy; ask, question 2)

- **Decided, founder round 27 (2026-11-28): C, with OD-W9-08 A.** Built for in-app and email, **switched on only after counsel answers and an email provider is picked**, information only, and only to homeowners who granted the marketing consent. Until then the placeholder below stands: no promotional notice or email reaches a real person.
- **Question.** Does Fixora send promotional or lifecycle messages to homeowners in the pilot at all? If so, only to people who granted the marketing consent (FD-14 statement 1), and through which channels: in-app only, or in-app and email (SMS and push kept out of Wave 9 (proposal), as round 19 did for Wave 7)?
- **Why.** The messaging annex states that nothing in Wave 7 sends a marketing message and the marketing consent "stays unused" (`counsel-annex-messaging-2026-11.md`, point 3); counsel's marketing-contact item is unanswered (H-15). Email needs FIX-ENG-006 (Wave 7, READY), FIX-ID-008 (DONE, #452, but no address counts as verified until a verifier exists, OD-ID-008-01) and the provider (OD-W7-15).
- **Blocks.** FIX-VS-011 Part 2 with real people; switching on the proposed FIX-ENG-007. Not the domain foundation.
- **Options.** (A) No marketing to real people in Wave 9: the chain is built and proved with synthetic homeowners in test mode only. (B) In-app promotional notices only, to consented homeowners, after counsel answers. (C) In-app and email to consented homeowners, after counsel answers and with the provider's marketing terms checked.
- **Engineering recommendation.** Build for C, switch on nothing until counsel answers; A stands meanwhile. No volume or spend figure is proposed.
- **Placeholder until decided (fails closed).** A: no promotional notice or email reaches a real person; only test addresses in the provider's test mode.

### OD-W9-04 The first campaign (founder; product; ask, question 3)

- **Decided, founder round 27 (2026-11-28): (i), a seasonal maintenance reminder.** Staff pick the date per run; `ValidateCampaign` accepts that type only and refuses every other with the stable "campaign type undecided" code.
- **Question.** Which campaign does FIX-VS-011 prove: (i) a seasonal maintenance reminder to homeowners in the open service region with a property on file, scheduled by staff; (ii) re-engagement of a homeowner who received a diagnosis result and did not book, after a founder-named wait; (iii) a post-job message after `WORK_COMPLETED` (for example a referral ask if OD-W9-09 allows); (iv) a capacity campaign when a technician has open time nearby?
- **Why.** Growth's maintenance and warranty triggers have no producer (outline G-8; FD-13 "show dates" with no computed state; OD-W7-05 open). Capacity campaigns must respect "economics rules" (Growth invariant 6) that depend on FD-12 (OPEN). Deferred-diagnosis re-engagement needs a wait period and touches a sensitive moment (holistic addendum F: "more relevant over time, not simply more frequent").
- **Blocks.** FIX-VS-011; which Growth consumers FIX-GROW-004 must build first.
- **Options.** As (i) to (iv).
- **Engineering recommendation.** (i): it needs no unbuilt producer, no economics rule and no founder wait period (staff pick the date per run). (ii) next if the founder names the wait. (iv) is not recommended before FD-12.
- **Placeholder until decided (fails closed).** No campaign type is enabled; `ValidateCampaign` refuses every campaign with a stable "campaign type undecided" code.

### OD-W9-05 Promotional frequency and quiet hours (founder; founder value; ask, deferred to the round that switches marketing on; links OD-W7-10)

- **Deferred in founder round 27 (2026-11-28), not asked:** asked in the round that switches marketing on. The placeholder below stands.
- **Question.** At most how many promotional messages may one household receive per period, per channel or in total; is there a minimum gap after a service visit or a complaint; and in which hours (and time zone) may nothing be sent?
- **Why.** "Promotional delivery MUST recheck applicable consent, preference, suppression, and frequency policy immediately before delivery" (Constitution section 24); no source sets a value; OD-W7-10 ("no external message without a quiet-hours configuration") is open. Holistic addendum U asks to suppress customers with a low rating, complaint, open claim or unresolved problem.
- **Blocks.** Any real send (FIX-VS-011 Part 2, FIX-ENG-007 switched on).
- **Options.** (A) A founder-named cap per period and a founder-named quiet window, held as a versioned Trust & Risk policy (outline A-7). (B) A plus a founder-named gap after any service visit, complaint or open claim. (C) One message per campaign and no repeat campaigns in the pilot, with a person approving each run.
- **Engineering recommendation.** B's shape as a policy, with every value the founder's; C is an acceptable pilot interim. No number is proposed.
- **Placeholder until decided (fails closed).** The frequency policy has no active version, so every recipient is `SUPPRESSED` with reason "frequency policy undecided"; quiet hours unset means no send.

### OD-W9-06 Who builds, approves and sends a campaign (owner; product mechanics; adopt for the role, ask for a second person in question 7)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A for the role, as corrected.** `platform_admin` only holds `campaign.draft`, `campaign.approve` and `campaign.run`; `ops_agent` holds no campaign, flag or AI permission. **Second person decided by the founder (question 7): a second staff member, different from the proposer, approves each campaign send.** Whether this also binds test-mode runs on Staging was not asked; the stricter reading applies (every environment).
- **Question.** Which staff may draft a campaign, who approves it before it is scheduled, and must the approver be a different person?
- **Why.** No staff role exists for campaigns (ADR-0012 classes such administrators as "permission sets held by staff roles, not roles"). Round 23 added only an operations-agent role (`ops_agent`: cases, queues, dispatch, credential reviews; "no money, policy, role-change or account-closure action"), seeded no `market_admin` and no separate `management` role (OD-0012-3: not now), and limited a second person to policy version approval and staff role changes (OD-W8-04). The Management specification requires separating "draft, validation, approval, activation, and rollback" (section 3).
- **Blocks.** FIX-GROW-002 planned for build.
- **Options.** (A) Permissions `campaign.draft`, `campaign.approve`, `campaign.run` held by `platform_admin` only; `ops_agent` holds no campaign, flag or AI permission. Whether the approver must be a second person is question 7. (B) A new `growth_admin` role (an ADR-0012 amendment, which round 23 did not make).
- **Engineering recommendation.** A for the role (adopted unless the founder objects). No recommendation on the second person: round 23 chose its list, and extending it to campaign approval is the founder's (question 7).
- **Placeholder until decided (fails closed).** No permission is seeded; every Growth staff route refuses. Until question 7 is answered, approval by the drafter is refused for real sends (the stricter reading); test-mode runs may be approved by one `platform_admin` with a recorded reason.

### OD-W9-07 Which facts may decide an audience (founder with counsel; privacy; ask, question 5)

- **Decided, founder round 27 (2026-11-28): the broader allowlist.** The closed allowlist is built with open service region, marketing consent, communication preference, **equipment type** and **past service** (option B's attributes, without "a property on file" or diagnosis outcomes, which the owner did not name). **Equipment type and past service stay gated, fail-closed, until counsel answers the purpose-limitation question** of the marketing-and-analytics annex (OD-W9-22): until then a segment using either is refused, and the placeholder below governs which facts may choose recipients.
- **Question.** Which attributes may an audience or segment use: open service region and ZIP; property on file; equipment type or age; a past diagnosis or its category; past service; household role?
- **Why.** "Segmentation must avoid inappropriate sensitive targeting; preserve consent and suppression evidence" (`10-growth.md` section 18). A segment built on a safety-related diagnosis or a recent repair can read as surveillance and raises consumer-protection questions for counsel.
- **Blocks.** FIX-GROW-002 (`CreateSegment`, `EvaluateRecipient`).
- **Options.** (A) A closed allowlist: marketing consent, communication preference, open service region, a property on file, equipment type as the homeowner or technician recorded it. (B) A plus past completed service by trade. (C) B plus diagnosis outcomes (counsel essential).
- **Engineering recommendation.** Open service region, marketing consent and communication preference only, until counsel answers (the placeholder below). Equipment type is not recommended yet: it was recorded to serve the home, and using it to choose marketing recipients is a purpose-limitation question for counsel (OD-W9-22). B and C only after counsel. The allowlist is a closed vocabulary in code reviewed by the founder, never free-form queries.
- **Placeholder until decided (fails closed).** A segment may use only marketing consent, communication preference and open service region; anything else is refused.

### OD-W9-08 Offers and promotions with money (founder; money; ask, question 2)

- **Decided, founder round 27 (2026-11-28): A (with OD-W9-03).** Information-only campaigns; no monetary offer. The placeholder below stands as the rule.
- **Question.** May a campaign carry a discount, a credit, a free inspection or any other monetary benefit; who funds it (Fixora or the contractor); and how is it applied to a payment?
- **Why.** `Offer` and `Promotion` are Growth entities (`10-growth.md` section 3) with no state machine and no Commerce counterpart (the Commerce specification names no discount or credit). The fee shape (FD-12) is "a percentage deducted from the contractor's share" (round 18, as the progress report's register records it, section 2); a funded discount changes it. Constitution section 33 lists "membership pricing/benefits" and "take rate" as unresolved.
- **Blocks.** Whether FIX-GROW-001 creates `offers` and `promotions` with any value column.
- **Options.** (A) Information-only campaigns in Wave 9: no monetary offer; `Offer` holds a description and a link only, or is not built. (B) A founder-funded fixed benefit, applied by a person through Commerce (needs a Commerce row). (C) Defer offers entirely.
- **Engineering recommendation.** A. No amount is proposed.
- **Placeholder until decided (fails closed).** No offer or promotion table holds an amount; `CreateOffer` is not built.

### OD-W9-09 Referrals and rewards (founder; money, privacy; ask, question 4; round 19 "Referrals move to Wave 9 with Growth")

- **Decided, founder round 27 (2026-11-28): B.** A share link now, Fixora never messages the neighbour and never tells the referrer who joined; **no reward is built now**: a reward, its amount and its qualifying event are a later money decision. FIX-ENG-008 is added. Technician referrals are not built.
- **Question.** Does Wave 9 build homeowner referrals (a homeowner shares a link or code with a neighbour), technician referrals (holistic addendum Q), both or neither; and is there any reward?
- **Why.** `Referral` (`CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED`) is Engagement's and attribution is Growth's (outline G-5). A reward is commercial. Fixora contacting the invitee would be a message to a person who never consented; a link the homeowner shares themselves is not.
- **Blocks.** Whether the proposed FIX-ENG-008 exists.
- **Options.** (A) Homeowner referral link with no reward: the homeowner shares it themselves, Fixora sends nothing to the invitee, a sign-up through the link is attributed, and Fixora never tells the referrer which neighbour joined (`GetReferral` returns the referrer's own link and its state, never who used it, a name or an address; a counsel annex point, OD-W9-22); technician referrals deferred. (B) A plus a founder-named reward on a founder-named qualifying event (for example a completed paid job). (C) Defer referrals past Wave 9.
- **Engineering recommendation.** A if the founder wants referrals in the pilot; C otherwise. No reward is proposed.
- **Placeholder until decided (fails closed).** C: no referral table, command, route or link exists.

### OD-W9-10 Attribution and how a campaign is judged (founder; founder value; ask, deferred to the round that switches marketing on; not a send gate)

- **Deferred in founder round 27 (2026-11-28), not asked:** asked in the round that switches marketing on. The placeholder below (facts only) stands; not a send gate.
- **Decided 2026-12-24 (a part-owner): A.** Record facts only: the send, and a later service request or completed job of the same household. No claim that the reminder caused it, and no window. Record `docs/01-business/founder-decisions/owner-decision-2026-12-24-reminder-results-as-facts.md`. Built by the FIX-VS-011 change of 2026-12-24 (its plan, section 10): two Growth consumers record the later request or completed job of the same home as a fact.
- **Question.** What counts as a conversion (a service request, a booking, a completed job), within how many days of a send, and which of the Phase J measures (incremental completed work, satisfaction, route density, contribution) the founder wants reported?
- **Why.** "Attribution is derived and never mutates transactional truth" (Growth invariant 5); roadmap Phase J's exit gate names four measures (outline G-12); no window exists in any source.
- **Blocks.** FIX-VS-011's conversion step; `AttributionProjection`.
- **Options.** (A) Record conversions as facts (the send, and later service requests and completed jobs by the same household with their event references) and compute no attribution until a window is named. (B) A plus attribution within a founder-named window to the last campaign sent. (C) B plus a held-out comparison group (needs OD-W9-11).
- **Engineering recommendation.** A now, B when the founder names the window. Satisfaction and contribution are not reportable until the feedback questions (OD-ENG-001-01) and FD-12 are decided.
- **Placeholder until decided (fails closed).** A: facts only, no "converted" claim, `RecordCampaignConversion` records the fact without an attribution window.

### OD-W9-11 Experiments on real people (owner; product mechanics; adopt)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Question.** Does Wave 9 run any experiment (A/B variants of a campaign or a screen) on real homeowners?
- **Why.** Intelligence owns deterministic assignment (invariant 4) and Growth owns `ExperimentVariant` (outline A-4); a variant shown to real people with promotional content inherits every OD-W9-03 and OD-W9-22 constraint.
- **Blocks.** Whether FIX-INT-001 creates `experiments` and `experiment_assignments` and FIX-GROW-001 `experiment_variants`.
- **Options.** (A) Build deterministic assignment and prove it in tests; run no live experiment; each live experiment later needs the founder's approval. (B) Allow one founder-approved experiment on a campaign. (C) Build nothing for experiments.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** No experiment can reach `RUNNING`.

### OD-W9-12 Where analytics live (owner; product mechanics, no vendor; adopt)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Question.** Are Wave 9 analytics PostgreSQL projections in the `intelligence` schema, or a warehouse or analytics vendor?
- **Why.** Day-4 section 30.1, early stage: "PostgreSQL projections, event-derived operational metrics, simple reporting"; a warehouse is "growth stage" and "final warehouse/search/workflow providers" are unresolved (Constitution section 33); a new database technology needs an ADR (section 31). OD-W7-21 kept homeowner client analytics on the observability abstraction with no vendor.
- **Blocks.** FIX-INT-001 and 002.
- **Options.** (A) PostgreSQL projections only, rebuildable from the outbox history and the domains' read APIs; no vendor; client analytics stay on FIX-OBS-002. (B) A plus an export to a warehouse later by ADR. (C) Choose a vendor now (vendor, spend).
- **Engineering recommendation.** A (adopted unless the founder objects). C is not recommended and would be an ask.
- **Placeholder until decided (fails closed).** A.

### OD-W9-13 The initial metric list (owner; product mechanics; adopt; values only)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.** No target, band or colour.
- **Question.** Which metrics does Intelligence define first?
- **Why.** "Metric definitions are versioned" (invariant 3). Sources name candidates: the business health metrics of the Initial Deployment Specification section 48 (cases stuck, AI failure rate, human review rate, safety escalations, requests waiting, no-technician count, offer acceptance rate, scope-change age, notification critical failures) and the business plan's "acceptance, booking conversion, repeat rate, referral rate" (`docs/01-business/master-business-plan.md`); FIX-OBS-003 already exposes workflow health.
- **Blocks.** FIX-INT-002 (`DefineMetric`).
- **Options.** (A) A short list drawn from those sources whose inputs are registered events, with no target, band or colour (FD-16 is Wave 11). (B) A plus founder-named business metrics (GMV, contribution) once Commerce is live. (C) Founder writes the list.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** No metric is defined; dashboards show nothing.

### OD-W9-14 AI evaluation data and consent (founder with counsel; privacy; ask, question 6)

- **Decided, founder round 27 (2026-11-28): A, consenting homeowners only, no video or audio.** On (i) the owner chose **de-identified retention after a withdrawal**, which needs counsel's yes (OD-W9-22); **until counsel answers, a withdrawal deletes the person's existing evaluation records** (fail-closed). (ii) was not asked: consent is checked at evaluation time, as the placeholder states.
- **Question.** May Intelligence compare the AI's preliminary answer with the human review, the technician's finding and the final outcome for every case, or only for cases whose homeowner granted the "AI training and evaluation use" consent; and may any media or transcript be copied into the evaluation dataset?
- **Why.** FD-14 statement 1 makes AI training and evaluation use a separate consent; Day-4 section 19.1 describes the loop; Intelligence invariant 5 keeps the stages separable; ADR-0016 keeps the provider from training on customer data.
- **Blocks.** FIX-INT-004 (`EvaluateModels`), FIX-MGMT-007's evaluation evidence.
- **Options.** (A) Consented cases only; structured fields only (classification, confidence, reviewer decision, technician finding codes, outcome), no media, no transcript, no free text; a withdrawal removes the case from future evaluations. (B) Aggregate counts over all cases with no per-case record, plus A for per-case records. (C) All cases (counsel essential).
- **Also asked (question 6).** (i) When a homeowner withdraws the consent, are their existing evaluation records deleted or de-identified (kept with no link to the home or person)? (ii) Is consent judged at capture (the consent in force when the case was analysed) or at evaluation time (the consent in force when the record is computed)? Engineering note, not a recommendation of a value: checking at evaluation time through the Customer & Identity consent port, and on `CONSENT_WITHDRAWN`, is the stricter reading; deletion is simpler to prove than de-identification, which needs counsel to confirm the result is no longer personal data.
- **Engineering recommendation.** A; B only if counsel confirms aggregate counts are not an "evaluation use".
- **Placeholder until decided (fails closed).** No evaluation record is created. Once records exist and until (i) and (ii) are answered: consent is checked at evaluation time, and a withdrawal deletes the person's existing evaluation records.

### OD-W9-15 Minimum group size for counts and density (founder with counsel; privacy; ask, question 5; HOME6-F2)

- **Decided, founder round 27 (2026-11-28): not named.** No count, rate or density is shown at any level until the owner names the minimum. The placeholder below stands.
- **Decided by the owner, 2026-12-02 (decision card in the Management lane's thread): B with N = 10.** A count, rate or density is shown only when each count it is made of is at least 10, at service region or market level only; no breakdown below the service region in the pilot. Counsel has not reviewed the number. Not yet composed: the server still answers every figure as withheld until the Intelligence composition sets the minimum, and the differencing questions that ride with this decision (G-INT-006-1: complements inside one answer, and the same figure read at two instants) are for the lane that composes it to settle first.
- **Question.** Below what number of households or homes must a count, rate, density or map cell be hidden on a staff dashboard?
- **Why.** The pilot zone is two ZIPs and six communities (FD-01 F-4); small cells can identify a household. HOME6-F2 left the question open.
- **Blocks.** FIX-INT-002 (`GetGeoDensity`, `GetDashboardProjection`), FIX-MGMT-011 (moved here by round 23) and FIX-MGMT-007's evaluation evidence.
- **Options.** (A) A founder-named minimum N at every level, the service region included; smaller groups show "fewer than N". (B) A plus no geographic breakdown below the service region in the pilot. (C) No minimum (not recommended).
- **Engineering recommendation.** B, with N applying at region level too: in a two-ZIP pilot a whole region can be a small group. No number is proposed.
- **Placeholder until decided (fails closed).** No count, rate or density is shown at any level until N is named (as round 23 did for waitlist counts, OD-W8-11); after that, counts only per service region or market, never per ZIP, community or cell, each under N.

### OD-W9-16 Forecasts and geospatial cells (owner; product mechanics; adopt)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Question.** Does Wave 9 build demand and supply forecasts and geospatial cells?
- **Why.** Roadmap Phase L: "Activate only after useful operational data exists"; the pilot has little history.
- **Blocks.** Whether FIX-INT-001 creates `demand_forecasts`, `supply_forecasts`, `geospatial_cells`.
- **Options.** (A) Not in Wave 9; the tables and commands wait. (B) Tables and the state machine only, no generation job. (C) Build forecasts.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** A.

### OD-W9-17 AI rollout authority and mechanics (founder; governance, vendor, spend; ask, question 7)

- **Decided, founder round 27 (2026-11-28): the owner personally approves each model version switch** (authority option A). **Prompt and rule changes: a second staff member, different from the proposer** (question 7). Mechanics as recommended (one version live per environment, no market or percentage staging, evaluation evidence attached, rollback a new governed change, `platform_admin` only). A provider change stays a founder decision with its own ADR.
- **Question.** Who may register a new prompt, rule or model version and switch the live analysis to it; must evaluation evidence (OD-W9-14) be attached; may a rollout be staged by market or percentage; and does a change of model version inside the chosen provider need the founder's approval?
- **Why.** ADR-0016 names one provider and model and the $50 monthly AI ceiling; today the version ids are environment variables on the AI worker (outline section 2.1). The Management journey: "Use case -> model/prompt version -> evaluation evidence -> staged rollout -> monitor -> rollback/expand". A different provider is a vendor decision; a different model can change cost.
- **Blocks.** Proposed FIX-DIAG-011; FIX-MGMT-007.
- **Options.** Mechanics: one version live per environment, no market or percentage staging in the pilot, evaluation evidence attached (OD-W9-14), rollback a new governed change, only `platform_admin` (never `ops_agent`). Authority, asked in question 7: (A) model version changes need the founder's recorded approval; (B) staff may switch model versions; and, for prompt and rule changes, a second staff member or one person with a reason and a fresh sign-in.
- **Engineering recommendation.** The mechanics above. No recommendation on authority or a second person (question 7). A provider change stays a founder decision with its own ADR (ADR-0016).
- **Placeholder until decided (fails closed).** No rollout command exists; the active versions stay the environment variables set at activation, `DIAGNOSIS_AI_PROVIDER=none` the default.

### OD-W9-18 Feature flag administration mechanics (owner; product mechanics; adopt, except the second person, asked in question 7)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A, except the second person.** **Second person decided by the founder (question 7): a second staff member, different from the proposer, approves each flag change.**
- **Question.** Who may change a flag; must a second person approve in Staging and Production; is a flag change audited and announced; which targeting is offered?
- **Why.** FIX-PLAT-007 F-8 ("no approval or audit step"), F-9 (no event), F-10 (route name); D-3 fixed the targeting to environment, market, trade, cohort and percentage (`docs/implementation/FIX-PLAT-007-plan.md`). Flags must not replace authorization, consent or safety (Constitution section 13).
- **Blocks.** Proposed FIX-PLAT-010; FIX-MGMT-006.
- **Options.** (A) `platform_admin` only (`ops_agent` holds no flag permission); every change an audit row with reason and expected version; rollback restores the previous state as a new version; no canonical event (an audit row suffices). (B) A plus a canonical `FEATURE_FLAG_CHANGED` event. Whether a second person approves a flag change is question 7 (round 23 did not put it on the list).
- **Engineering recommendation.** A (adopted unless the founder objects); no recommendation on the second person.
- **Placeholder until decided (fails closed).** No write path; every flag resolves off.

### OD-W9-19 Pricing and configuration administration scope (founder; money; ask, question 1)

- **Hold lifted 2026-12-29 (a part-owner), for demo and test money only.** Asked for the lowest job price of the three pilot trades, the part-owner answered to go ahead with numbers that are not real. A demo price list now exists, so the pricing half of FIX-MGMT-008 is built for that list. The amounts are examples chosen by engineering, not approved prices. Record `docs/01-business/founder-decisions/owner-decision-2026-12-29-demo-price-list.md`. **Not delivered:** any real price. General business configuration, which the answer did not cover, is Part 2 (G-MGMT-008-1).
- **Decided, founder round 27 (2026-11-28): A.** FIX-MGMT-008 stays in Wave 9, held until a price list exists; no price or fee is named.
- **Question.** What should FIX-MGMT-008 administer, given that no price list exists (technicians price each job: FIX-TECH-021, DONE, #459), the fee percentage is FD-12 (OPEN) and money policy values are entered as policy versions?
- **Why.** Outline G-7; no pricing route exists in the API specification.
- **Blocks.** FIX-MGMT-008.
- **Options.** (A) Keep the row in Wave 9, held until a price list, membership or other pricing configuration is decided (W9-C9); fee and money values stay policy versions on the Wave 8 policy screens. A move out of the wave is not offered: it needs a destination wave, and no later wave has a price list either. (B) Keep it as a read-only view of the Commerce policy versions (duplicates FIX-MGMT-004). (C) Define a configuration store for non-policy operational values now (a new platform row and ADR-level decision).
- **Engineering recommendation.** A. No price or fee is proposed.
- **Placeholder until decided (fails closed).** The row stays in the sequence (15) and cannot be planned for build; no pricing route or screen exists.

### G-MGMT-008-1 General business configuration, `/manage/config` (engineering; built)

- **Status: built by FIX-MGMT-008 Part 2, 2026-12-29; closed when pull request #1180 merges.** Plan `docs/implementation/FIX-MGMT-008-part-2-plan.md`, record ADR-0024.
- **What was missing.** A screen and a store for a business value that is neither a policy nor a feature flag: draft, validation, approval, activation and going back.
- **Recommended option taken under the part-owner's standing instruction:** option C of OD-W9-19, for one setting, the contact on the support pages. No owner was asked it separately.
- **Not decided here.** The real phone number, email address and hours (FD-15, OD-W11-09). Until then staff can enter an example marked "(Placeholder)", which Production refuses.

### G-MGMT-008-2 The price page treats every price as an example (engineering; before live money)

- **Status: OPEN.** Raised 2026-12-29 by the review of FIX-MGMT-008. Harmless while every amount is an example; wrong once an owner has approved a real one.
- **The notice at the top is fixed.** It says "example amounts" also beside a price that is not marked as a placeholder.
- **"Use again" makes an example.** An earlier real price, entered again, is saved with the placeholder mark, and Production then refuses it.
- **Close before live money.** The notice follows the prices shown, and a real price is entered and used again as a real one, by a rule the owners' approved amounts bring (OD-W6-05).

### G-MGMT-008-3 The support contact page can enter examples only (engineering; before the first real contact)

- **Status: OPEN.** Raised 2026-12-29 by the review of FIX-MGMT-008 Part 2. Harmless until the owners choose a contact.
- **What is missing.** `/manage/config` saves every contact with the placeholder mark and refuses a phone number or address that could be real. The server accepts a real contact; the page needs a code change and a release first.
- **Until then.** In Production the page offers nothing to set and says why; the support pages say that the support line is not open.
- **Close when a real contact is chosen** (FD-15, OD-W11-09): the page lets staff say that a contact is real, without the examples-only checks.

### OD-W9-20 AI-written campaign content (owner; product mechanics; adopt)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Question.** May an AI model draft campaign text?
- **Why.** "LLM-generated content may assist messaging but cannot independently determine legal/operational contact eligibility" (Growth invariant 3; Constitution section 24). Drafting adds a new AI use and cost.
- **Options.** (A) No AI-written content in Wave 9; staff write templates under counsel-approved wording. (B) AI suggestions a person must edit and approve (a new AI use under ADR-0016's terms).
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** A.

### (b) Counsel and vendor decisions

### OD-W9-21 Retention and deletion of growth and intelligence records (counsel with founder; legal, privacy; ask, question 8; precedent OD-W7-14)

- **Decided, founder round 27 (2026-11-28): A (with OD-W9-22).** Counsel is asked in the marketing-and-analytics annex; meanwhile deferred classes, as the placeholder below.
- **Question.** How long are campaign recipients, send requests, suppression evidence, attribution facts, projections and evaluation records kept, and how does an erasure (ADR-0017) reach them?
- **Why.** "Retention durations" are unresolved (Constitution section 33); FD-14 F-4 left other classes open; suppression evidence must outlive a send for consent proof.
- **Blocks.** No build: each table registers a deferred class (FIX-DATA-007 retention registry) and joins the erasure fan-out.
- **Options.** (A) Ask counsel in the OD-W9-22 annex; meanwhile deferred classes and erasure of person-linked rows on `USER_DELETION_DUE`. (B) Founder names periods now, counsel confirms.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts.

### OD-W9-22 The counsel marketing-and-analytics annex (founder sends; legal; ask, question 8)

- **Decided, founder round 27 (2026-11-28): A.** Engineering drafts the annex now (`docs/execution/wave-9/counsel-annex-draft.md`, DRAFT, not sent); the owner sends it with the messaging annex. Until counsel answers, the placeholder below stands.
- **Question.** Send counsel a short annex now on: promotional email content and opt-out timing (the messaging annex's M-2 asks it for transactional mail); whether in-app promotional notices are marketing; record-keeping of marketing consent; sensitive targeting and whether equipment facts recorded for service may choose marketing recipients (purpose limitation, OD-W9-07); referrals, including that the referrer is never told who joined (OD-W9-09); AI evaluation use and whether a de-identified record survives a withdrawal (OD-W9-14); small-group display (OD-W9-15); retention (OD-W9-21)?
- **Why.** Counsel's answers gate every real send (outline risks). The messaging annex is drafted but not sent (`counsel-annex-messaging-2026-11.md` header); the two could go together.
- **Blocks.** Any real send; FIX-VS-011 Part 2 beyond test mode.
- **Options.** (A) Engineering drafts the annex now; the founder sends it with the messaging annex. (B) Wait until Wave 9 is built. (C) No counsel; marketing stays off.
- **Engineering recommendation.** A.
- **To add to the annex before it is sent (raised 2026-12-24, FIX-VS-011 plan section 10).** Fixora records that a home asked for service, or had a job completed, after a marketing reminder. (1) If another person of the household asked, must that person also have the marketing consent? Until answered, engineering records nothing without it. (2) May the fact stay after the consent is withdrawn? Today it stays. (3) May it stay after the person who asked is erased? Today it stays, without their id but with the id of the event.
- **Placeholder until decided (fails closed).** No promotional message reaches a real person.

### OD-W9-23 Marketing email provider and spend (founder; vendor, spend; ask, deferred to the round that switches marketing on)

- **Deferred in founder round 27 (2026-11-28), not asked:** asked in the round that switches marketing on. The placeholder below stands.
- **Question.** Should promotional email go through the transactional provider the founder picks for Wave 7 (OD-W7-15), on a separate stream or sending identity, or through a different provider; and is any added monthly cost acceptable?
- **Why.** Mixing marketing and transactional traffic can harm the delivery of service messages; providers price and contract marketing differently; today's monitored budgets are hosting, CI and AI (progress report section 1; ADR-0016), none for messaging.
- **Blocks.** FIX-ENG-007 switched on for email.
- **Options.** (A) The Wave 7 provider, a separate marketing stream and sending subdomain, cost reported on the progress report. (B) A separate marketing provider (a vendor evidence table and ADR). (C) In-app only, no marketing email (OD-W9-03 B).
- **Engineering recommendation.** A once OD-W7-15 is picked, if its terms allow marketing; no figure is proposed. The apex domain's mail setup must not change.
- **Placeholder until decided (fails closed).** No promotional email channel is configured.

### (c) Product mechanics (adopted unless the founder objects)

### OD-W9-24 Campaign and analytics failure fallback before Operations (owner; process; adopt; precedent OD-W7-19)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Options.** (A) Once FIX-OPS-002 (Wave 8) is merged, a failure that needs a person opens or links an `OpsCase`; before that, an audit row and a named engineer's check through the audited staff script, as OD-W7-19. (B) Wait for Operations.
- **Engineering recommendation.** A. **Placeholder:** a campaign run that fails stops (`PAUSED`), sends nothing more, and records an audit row.

### OD-W9-25 Management analytics and accessibility on the Wave 9 screens (owner; product mechanics; adopt; precedent OD-W7-21 and Wave 8 OD-W8-26)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Options.** (A) The section 15 administrative events (`flag_changed`, `ai_rollout_started/expanded/rolled_back`, ...) with actor and action accountability through FIX-OBS-002, no vendor; WCAG 2.2 AA gates per screen. (B) Defer analytics.
- **Engineering recommendation.** A. **Placeholder:** no analytics event is emitted.

### OD-W9-26 Lifecycle state vocabulary (owner; product mechanics; adopt)

- **Adopted by the lead under the standing rule (2026-11-03), reported in founder round 27 (2026-11-28): A.**
- **Question.** Which lifecycle states does `LifecycleState` hold?
- **Why.** The holistic addendum V lists "Visitor -> Registered -> Property Created -> First Diagnosis -> ..."; Growth owns `UpdateLifecycleState` and `LIFECYCLE_STATE_CHANGED`.
- **Options.** (A) Only states derivable from registered events (registered, property created, first diagnosis, first service request, first completed job), recomputed by `LifecycleRecalculation`, never a score. (B) The full addendum list.
- **Engineering recommendation.** A. **Placeholder:** no lifecycle state is recorded.

### (d) Engineering gaps raised by the plans (lead items)

### G-GROW-001-1 The drafter and the approver of a campaign (lead item; raised by the FIX-GROW-001 plan, section 5)

- **Question.** OD-W9-06 asks for a second person (a staff member other than the drafter approves each send). No entity or state of the Growth specification names the approval step or records who drafted and who approved (outline section 9: "the approval step OD-W9-06 adds between `VALIDATED` and `SCHEDULED`, if any").
- **Blocks.** FIX-GROW-002 (the approval command). Not FIX-GROW-001.
- **Placeholder (fails closed).** No drafter or approver column exists in `growth`; FIX-GROW-002 adds them, or an approval record, by expand migration with the approval design. Until then no campaign can be approved (no permission is seeded, the OD-W9-06 placeholder).
- **FIX-GROW-003 (2026-12-01).** The approval step is `ScheduleCampaign` itself (`VALIDATED -> SCHEDULED`, no new state): the pure rule takes the version's drafters and the approver as inputs and refuses an approver who drafted (`GROWTH_APPROVER_IS_DRAFTER`), and the run must run the approved version (`docs/implementation/FIX-GROW-003-plan.md` D-4). No column was needed for the rule; recording drafter and approver stays FIX-GROW-002's.
- **FIX-GROW-002 (2026-12-01): recorded.** The expand migration `0126_growth-campaign-approval.sql` (number provisional) adds `created_by_user_id` to campaigns, versions, audience definitions and segments, and the validator and the approver to `growth.campaigns`, each written once; the commands always write them. `ScheduleCampaign` refuses an approver who drafted any part of the version or validated it (`GROWTH_APPROVER_IS_DRAFTER`), and a version with a part whose drafter is unknown (`GROWTH_DRAFTER_UNKNOWN`); the schema checks the approver is not the validator again (`docs/implementation/FIX-GROW-002-plan.md` D-4, D-5). The four permissions are seeded to `platform_admin` only (D-9).

### G-GROW-001-2 Which Engagement message a campaign version uses (lead item; raised by the FIX-GROW-001 plan, section 5)

- **Question.** "Growth decides WHO/WHY/WHEN; Engagement decides HOW": a campaign version must name the Engagement message it asks for, but the promotional template class is FIX-ENG-007's and does not exist yet.
- **Blocks.** FIX-GROW-002 and FIX-ENG-007 (the send request). Not FIX-GROW-001.
- **Placeholder (fails closed).** No template, channel or content column exists in `growth` (invariant 1; OD-W9-20 A). The reference is recorded later as an opaque template key on the version, by expand migration, once the promotional class exists.

### G-GROW-001-3 No `CampaignRun` state machine (lead item; raised by the FIX-GROW-001 plan, section 5)

- **Question.** The specification gives `Campaign` and `Recipient` machines but none for `CampaignRun`. Is a run's progress the campaign's state, or does a run need its own machine?
- **Blocks.** FIX-GROW-003 (the run rules). Not FIX-GROW-001.
- **Placeholder (fails closed).** A run stores only `scheduled_for`, `started_at` and `ended_at`, each written once; no run state is stored. FIX-GROW-003 reads the campaign's state (`RUNNING`, `PAUSED`, `COMPLETED`), and OD-W9-24's "a failed run stops (`PAUSED`)" as the campaign's state, or proposes a run machine by amendment.
- **FIX-GROW-003 (2026-12-01), proposed for the lead to ratify.** The first reading is adopted: no run machine; the campaign's `RUNNING`, `PAUSED`, `COMPLETED` are the state of its one run, with `RUNNING -> COMPLETED` added by the dated amendment of `10-growth.md` (plan D-3, D-6). After review (M-2) a pause is final: no resume (G-GROW-003-2).

### G-GROW-003-1 The consent-read freshness bound (lead item; raised by the FIX-GROW-003 plan, section 6)

- **Question.** Invariant 2 checks consent, preference and suppression "immediately before" a promotional send. How old may the live read be when the send is requested, and which governed policy or configuration holds that bound? No source names it.
- **Blocks.** Any send request (FIX-GROW-002 `RequestCampaignSend`). Not FIX-GROW-003, which takes the bound as an input.
- **Placeholder (fails closed).** No bound is passed, so no send is requested: the send request is refused (`GROWTH_SEND_NOT_PERMITTED`, `CONSENT_FRESHNESS_UNDECIDED`) and the recipient stays `ELIGIBLE` (review m-4). No number is proposed.
- **FIX-GROW-002 (2026-12-01, review m-3, m-7).** With no bound, `RequestCampaignSend` is refused before any port is read. Once a bound is named, the send request share-locks the campaign row before its port reads, so no pause or completion commits between the read and the decision, and the read age is measured against the clock read inside the transaction after the reads.

### G-GROW-003-2 Resuming a paused campaign (lead item; raised by the FIX-GROW-003 review, M-2)

- **Question.** May a paused campaign resume its run (`PAUSED -> RUNNING`)? If so, may a campaign that OD-W9-24 paused because its run failed (`RUN_FAILED`) resume, or only one a staff member paused; and who resumes (OD-W9-06 puts a second person on each campaign send)?
- **Why.** Without a resume, the recipients not yet sent are reached only by a new campaign, whose new run creates new recipients; a resume continues the same run and sends to no one twice.
- **Blocks.** A `ResumeCampaign` command. Not FIX-GROW-003 or FIX-GROW-002's other commands.
- **Placeholder (fails closed).** No resume: `PAUSED` leads only to `COMPLETED` (the machine has no `PAUSED -> RUNNING` row).

### G-GROW-003-3 Recording the validated and the approved version (lead item; raised by the FIX-GROW-003 review, M-1)

- **Question.** The approval must be tied to the content validated: `approveCampaign` refuses a version of another campaign (`VERSION_NOT_OF_CAMPAIGN`) or any version but the validated one (`VERSION_NOT_VALIDATED`), and `startCampaignRun` refuses a run of another campaign (`RUN_NOT_OF_CAMPAIGN`) or of any version but the approved one (`RUN_VERSION_NOT_APPROVED`). The rules take the validated and the approved version ids as inputs, but `growth.campaigns` has no column that remembers them, and a version stays editable between validation and the first run.
- **Blocks.** FIX-GROW-002 `ValidateCampaign`, `ScheduleCampaign`, `StartCampaignRun`. Not FIX-GROW-003.
- **Placeholder (fails closed).** FIX-GROW-002 records the validated version id at validation and the approved version id (with the approver, G-GROW-001-1) at approval, by expand migration with its commands, and freezes the content from validation: either a version guard that refuses edits once validated, or the run created at approval so the FIX-GROW-001 `*_run_started` guards freeze it then. Until recorded, no campaign can be validated or scheduled through a command (no permission is seeded, OD-W9-06).
- **FIX-GROW-002 (2026-12-01): recorded, the first option.** `ValidateCampaign` records the validated version, the validator and the instant; `ScheduleCampaign` records the approved version and the approver and creates the run of that version. A validated version is frozen from validation by the `*_validated` guards (no trigger, eligibility or suppression rule, no version row update), and the run then freezes it again (`docs/implementation/FIX-GROW-002-plan.md` D-5, D-6).

### G-GROW-002-1 The channel a campaign's consent and preference are read on (lead item; raised by the FIX-GROW-002 plan, section 5)

- **Question.** Customer & Identity answers consent and preference per channel and topic (`GetContactFacts`, FD-14 statement 1). Which channel does a campaign read? A campaign version names no channel or message (invariant 1; G-GROW-001-2).
- **Blocks.** A recipient whose audience has no communication preference segment. Not FIX-GROW-002's other rules.
- **Placeholder (fails closed).** The channels are the audience's `COMMUNICATION_PREFERENCE` segment values (`IN_APP` reads `in_app`, topic `marketing`); every one must be consented the same and `ENABLED` (`NOT_SET` is off, OD-W7-12). An audience with no such segment has no readable preference, so its recipients are `SUPPRESSED` (`CONSENT_UNKNOWN`). Resolved with G-GROW-001-2, when a version names its Engagement message and so its channel.

### G-GROW-002-2 Two new staff power actions (lead item; raised by the FIX-GROW-002 plan, section 5)

- **Question.** The requirement names scheduling and starting a run high-impact (ADR-0014). The route table's power actions are pinned and each new one is reported to the owner (OD-W8-24 A, lead-adopted).
- **Decision taken (lead-adopted rule, owner told).** `scheduleCampaign` and `startCampaignRun` require a sign-in within 15 minutes and two factors, as `approveRoleChange` and `executeManualAction` do; pause and complete do not (they stop sending). Pinned in `apps/api/src/staff-routes.test.ts`. Recorded here for the owner's report.

### G-GROW-002-3 The promotional frequency policy and the system actor that evaluates it (lead item; raised by the FIX-GROW-002 plan, section 5)

- **Question.** OD-W9-05 is deferred: no Trust & Risk definition `growth.promotional-frequency` is declared, and the Growth job actor that will evaluate it (FIX-GROW-004) is not in Trust & Risk's `EVALUATE_SYSTEM_ACTOR_KEYS`.
- **Blocks.** Any `ELIGIBLE` recipient. Not FIX-GROW-002.
- **Placeholder (fails closed).** The adapter reads `POLICY_NOT_DECLARED` and `POLICY_UNRESOLVED` (`NO_ACTIVE_VERSION`) as undecided: every recipient is `SUPPRESSED` (`FREQUENCY_POLICY_UNDECIDED`). A `review` answer, an actor Trust & Risk refuses or any fault is unknown and suppresses too (`FREQUENCY_DECISION_UNKNOWN`). FIX-GROW-004 registers its actor keys; it does not declare the definition (G-GROW-004-1); the founder's values arrive with its declaration.

### G-GROW-002-4 A validated campaign that cannot be approved (lead item; raised by the FIX-GROW-002 review, m-6)

- **Question.** A `VALIDATED` campaign whose approval keeps failing (no eligible second person, the proposer lost `campaign.draft`, a drafter unknown) has no way out: section 5 has no `VALIDATED -> DRAFT` or `VALIDATED -> CANCELLED` arrow, and a validated version is frozen (G-GROW-003-3). Should staff be able to send it back to draft or cancel it, and who may?
- **Blocks.** Nothing in FIX-GROW-002; the Management screen (FIX-MGMT-010) will show such a campaign with no action.
- **Placeholder (fails closed).** The campaign stays `VALIDATED` and sends nothing; staff create a new campaign. An edge needs a dated amendment of section 5 and a command.

### G-GROW-004-1 Declaring the promotional frequency policy (lead item; raised by the FIX-GROW-004 Part A plan, D-11)

- **Question.** G-GROW-002-3 expected FIX-GROW-004 to declare the Trust & Risk definition `growth.promotional-frequency` with no values. A declared definition is frozen from its first merge (`ARCH_POLICY_DEFINITION_SNAPSHOT`): its parameters, reasons and logic can never change. Its parameters are exactly OD-W9-05's open question (a cap per period, a quiet window, a gap after a visit). Should it be declared before OD-W9-05 is answered?
- **Blocks.** Nothing in FIX-GROW-004 Part A. Any `ELIGIBLE` recipient, as today.
- **Placeholder (fails closed).** Not declared. The adapter reads `POLICY_NOT_DECLARED` as undecided, so every recipient is `SUPPRESSED` (`FREQUENCY_POLICY_UNDECIDED`). The two Growth job actors are in `EVALUATE_SYSTEM_ACTOR_KEYS`. Recommended: the requirement that answers OD-W9-05 declares the definition with its parameters.

### G-GROW-004-2 No source of campaign candidates (lead item; raised by the FIX-GROW-004 Part A plan, D-9)

- **Question.** A campaign's audience is a service region (OD-W9-04 (i)), but no Home Intelligence operation lists the properties of a region with their owners. Growth declares the port `AudienceCandidates` in TypeScript only; it is not composed.
- **Blocks.** Selecting anyone for a run. Not FIX-GROW-004 Part A's other rules.
- **Placeholder (fails closed).** With no source, `growth-evaluate-campaign-audience` pauses a running campaign (`RUN_FAILED`, `AUDIENCE_SOURCE_UNAVAILABLE`) with one audit row; nothing is created or sent. Recommended: Home Intelligence adds a paged read of the active properties of a service region with their owners (plan hand-off H-3), by amendment and its own row.

### G-GROW-004-3 The lifecycle derivation rule (lead item; raised by the FIX-GROW-004 Part A plan, section 2)

- **Question.** OD-W9-26 A names lifecycle states but no rule that derives them from registered events. Without one, `LifecycleRecalculation` and `LIFECYCLE_STATE_CHANGED` cannot be built, though the requirement's primary flow step 3 lists the job.
- **Blocks.** `LifecycleRecalculation`, `LIFECYCLE_STATE_CHANGED`, `UpdateLifecycleState`. Not the rest of Part A.
- **Placeholder (fails closed).** No lifecycle state is written; the job is listed as not built with its reason (pinned by `deferred.test.ts`); the event stays `pending`. Recommended: the lead records the rule (each first qualifying event moves the state forward, never back) and a later row builds the job.

### G-GROW-004-4 `AttributionProjection` moves to Part B (lead item; raised by the FIX-GROW-004 Part A plan, section 2)

- **Question.** The requirement's step 3 lists `AttributionProjection` (facts only, OD-W9-10 placeholder) in Part A, but an attribution fact needs a `SENT` recipient, which only Part B (the send outcome from Engagement) produces; the `WORK_COMPLETED` consumer goes with it.
- **Blocks.** Recording attribution facts. Not Part A's events, consumers or jobs.
- **Placeholder (fails closed).** Not built; listed as not built with its reason (pinned by `deferred.test.ts`); no fact is recorded. Recommended: Part B builds the job and the `WORK_COMPLETED` consumer.

### G-GROW-004-5 The erasure pass re-sweeps one batch a pass (lead item; raised by the FIX-GROW-004 Part A review, 2026-12-02)

- **Question.** The re-sweep removes a row written for a person after their erasure (a delivery already running) for every `DELETED` tombstone inside the consumer redelivery horizon, but it reads at most `batchSize` of them a pass, newest first. With more erasures inside the horizon than one batch, the older ones are not re-swept by that pass, and while the newest batch stays inside the horizon never. Should the re-sweep page across the whole horizon?
- **Blocks.** Nothing in Part A; the account-erasure path is switched off (`docs/runbooks/account-erasure.md`).
- **Placeholder (fails closed).** Recorded, not changed. A late row stays until its person is re-swept; the person is never messaged (the tombstone suppresses, G-GROW-004-8). Recommended: page the re-sweep by keyset across the horizon.

### G-GROW-004-6 A tombstone opened again after DELETED (lead item; inherited from FIX-ENG-004, recorded by the FIX-GROW-004 Part A review)

- **Question.** `openIntent`'s conflict target covers only an open tombstone (`phase <> 'DELETED'`). A `USER_DELETION_DUE` redelivered after its marker expired, or an `ACCOUNT_ERASURE_REQUESTED` with an unseen intent id, for a person already `DELETED` opens a second, `REQUESTED` tombstone that no Trust & Risk decision may follow. Should a `DELETED` tombstone answer such an event instead?
- **Blocks.** Nothing in Part A.
- **Placeholder (fails closed).** Recorded, not changed (Engagement's copy behaves the same). The person stays suppressed; a stray `REQUESTED` row stays. Recommended: decide once for Engagement and Growth.

### G-GROW-004-7 A new account intent after a vetoed one (lead item; inherited from FIX-ENG-004, recorded by the FIX-GROW-004 Part A review)

- **Question.** `ACCOUNT_ERASURE_REQUESTED` with a new account intent id for a person whose open tombstone is `VETOED` under another intent is refused as a contract fault (`TypeError`), retried by the runner until dead-lettered, instead of re-opening or replacing the tombstone. May Customer & Identity open a new intent after a veto, and should the participants follow it?
- **Blocks.** Nothing in Part A.
- **Placeholder (fails closed).** Recorded, not changed. The person stays suppressed; the delivery needs an operator. Recommended: decide with Customer & Identity, then re-open under the new id in both participants.

### G-GROW-004-8 A vetoed tombstone still excludes the person (lead item; inherited from FIX-ENG-004, recorded by the FIX-GROW-004 Part A review)

- **Question.** `hasErasureIntent` counts every tombstone, a `VETOED` one included, so a person whose erasure was vetoed is never selected or sent to again (the audience job, and since the review `EvaluateRecipient` and `RequestCampaignSend`). Is that the intended reading?
- **Blocks.** Nothing in Part A.
- **Placeholder (fails closed).** The stricter reading: fewer messages, never more. Recommended: the lead confirms it, or narrows it to open, non-vetoed tombstones in both participants.

### G-GROW-004-9 Attribution is not built in Part B (lead item; raised by the FIX-GROW-004 Part B build, 2026-12-02)

- **Question.** Hand-off H-2 asked Part B to build `AttributionProjection` and the `WORK_COMPLETED` consumer "facts only". With OD-W9-10 deferred there is no rule relating a completed work to a send, so even a fact would link a person's work to a campaign by a rule nobody decided. Is leaving all three (the projection, the consumer, `CAMPAIGN_CONVERTED`) to the requirement that decides OD-W9-10 accepted?
- **Blocks.** Conversion reporting (FIX-MGMT-010's conversion column stays empty). Nothing in sending.
- **Placeholder (fails closed).** Nothing is recorded; `SENT` is the last state a recipient reaches. Recommended: decide OD-W9-10 (the attribution window and the qualifying event), then build the three together.
- **Closed 2026-12-24 (OD-W9-10 A; FIX-VS-011 plan section 10).** The facts are recorded by the consumers of `SERVICE_REQUESTED` and `WORK_COMPLETED`; with no window there is nothing to recompute, so `AttributionProjection` is no scheduled job. `CAMPAIGN_CONVERTED` stays pending and the conversion column stays empty: nothing claims a conversion.

### G-GROW-005-1 Engagement's suppression list is not read by Growth (lead item; raised by the FIX-GROW-005 plan, section 8)

- **Question.** Growth's suppression input is the campaign version's suppression rules (none can be written) and the FIX-GROW-004 consumers of a marketing withdrawal or switch-off. A suppression a staff member creates in Engagement (`createSuppression`) is not read by Growth, so a send can be requested for that person and is refused only at delivery. Is the delivery-side recheck the intended single point?
- **Blocks.** Nothing on `main` (no send is requested while G-GROW-003-1 and OD-W9-05 stand). FIX-ENG-007.
- **Placeholder (fails closed).** As built. Recommended: FIX-ENG-007 proves its recheck refuses an Engagement-suppressed person for a campaign send, so no promotional message is delivered whichever side reads it.

### G-GROW-005-2 A port that never answers holds its job (lead item; raised by the FIX-GROW-005 plan, section 8)

- **Question.** No per-port deadline and no idle-in-transaction timeout exist, so a port that never answers holds the job's transaction and one pooled connection until it answers, at the evaluation (region, contact, frequency) and at the send (contact, frequency) alike. Its locks are Growth's only (FIX-GROW-005 D-11), so no service path waits on it. Should a per-port deadline be set?
- **Blocks.** Nothing. The real region adapter and the candidate source (G-GROW-004-2).
- **Placeholder.** As built (the FIX-ENG-005 D-7 and FIX-FUL-005 H-F5-1 position). Recommended: a per-port deadline as an engineering setting when the candidate source is composed.

### G-GROW-005-3 A person of a campaign whose facts could not be read is left out for good (lead item; raised by the review of G-COM-005-62, 2027-01-01). **Before the first campaign.**

- **Question.** When a fact about a person cannot be read at that moment, the campaign leaves the person out and does not ask again; when the list of people cannot be read, the campaign pauses, and nothing resumes it (G-GROW-003-2). Should a failed read wait for the next run, within a limit of time?
- **Blocks.** Nothing now: no campaign sends.
- **Placeholder (fails closed).** As built: nobody gets a message that was not checked. Recommended: ask again in the next run, a few times, and only then leave the person out.

### G-INT-001-1 Metrics that count distinct households (lead item; raised by the FIX-INT-001 plan, section 5)

- **Question.** Some candidate metrics of OD-W9-13 (the business plan's "repeat rate", "referral rate") count distinct households or people, not events. A distinct count needs a stable key per household in `intelligence`, which OD-W9-15 and section 18 ("minimize PII") argue against, and the key would be person-linked (erasure, OD-W9-21).
- **Blocks.** FIX-INT-002 and FIX-INT-004 for those metrics only. Not FIX-INT-001.
- **Placeholder (fails closed).** No household, property or person column exists on facts or metric values; a metric is a count of events (or a ratio of two counts) per market or service region. A metric that needs distinct households is not defined until a decision names how a household is keyed (for example, a key held by the source domain and read through its port) and counsel's OD-W9-22 answer covers it.

### G-INT-001-2 Which variants an experiment offers (lead item; raised by the FIX-INT-001 plan, section 5)

- **Question.** Intelligence owns experiments and deterministic assignment (outline A-4); Growth's `ExperimentVariant` was not built (FIX-GROW-001 D-4). Where is the list of an experiment's variants, and their split, recorded?
- **Blocks.** FIX-INT-003 (the deterministic assignment rule) and the first founder-approved experiment (OD-W9-11). Not FIX-INT-001.
- **Placeholder (fails closed).** An assignment stores an opaque variant code; no variant list or split is stored, and no experiment can run (OD-W9-11 A). FIX-INT-003's pure rule takes the variant list as its input; the storage of that list arrives by expand migration with the first approved experiment.
- **Status (2026-12-01, FIX-INT-003).** Applied as the placeholder says: `assignmentFor` takes the variant list and split as an input and refuses `INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED` without one (plan D-9). When the list is stored, it is fixed per experiment version (a changed list is a new version), or the assignment of a subject could change within one version.

### G-INT-003-1 How an experiment ends other than by pause (lead item; raised by the FIX-INT-003 plan, section 6)

- **Question.** Section 5 draws `DRAFT -> RUNNING -> PAUSED -> COMPLETED` only. May a paused experiment resume, may a running one complete without a pause, and may a draft that will never run be closed? Likewise for projections: the only way out of `PENDING` is `completeBuild` (no abandoning or rebuilding a projection that never completed its first build).
- **Blocks.** Nothing while OD-W9-11 A stands (no experiment can run). The first founder-approved experiment.
- **Placeholder (fails closed).** The chain as drawn: a pause is final and leads only to `COMPLETED`; a draft stays `DRAFT`. No edge is added by engineering (the FIX-GROW-003 review M-2 lesson).

### G-INT-004-1 A rebuild re-derives only what the outbox still holds (lead item; raised by the FIX-INT-004 plan, section 10)

- **Question.** `RebuildAnalyticsProjection` replays the recorded outbox rows, which the platform keeps 30 days after delivery (FD-14 statement 8). Is a durable canonical event source needed before analytics are relied on, and who owns it (OD-W9-12)?
- **Blocks.** Nothing in FIX-INT-004. Any use of metric history older than 30 days after a rebuild.
- **Placeholder (fails closed).** A staff rebuild needs its own platform key (`analytics-projection.rebuild`, held by `platform_admin` only) and the staff session rules, is a power action since FIX-INT-005 (G-INT-005-3; the route was not one when this entry was written), is audited with a reason, and deletes the old facts and values; history older than the outbox holds is not re-derived and is not shown as if it were. No outbox index serves the replay order; the read is bounded by its page size (a known limit while volumes are small).

### G-INT-004-2 A case is evaluated only with consent at case creation and at every write (lead item; raised by the FIX-INT-004 plan, section 10)

- **Question.** Should a person who grants the AI training and evaluation consent after creating a case have that earlier case evaluated? It would need a read of the case's person from Diagnosis & AI.
- **Blocks.** Nothing. Fewer evaluation records until answered.
- **Placeholder (fails closed).** No: the case link is written only when the consent is granted at `DIAGNOSTIC_CASE_CREATED`, and every later write reads it live again. Nothing about a person who has not consented is stored. A service request made for the case by another person (`requester_user_id` differs from the case's person) is not linked, so that case's technician and outcome stages are not recorded (review m-11).

### G-INT-004-3 Metric values are per market only (lead item; raised by the FIX-INT-004 plan, section 10)

- **Question.** Only one of the eight counted events names a service region. Which events must carry one for `GetGeoDensity` to mean anything?
- **Blocks.** Per-region values and `GetGeoDensity` content. Not FIX-INT-004.
- **Placeholder (fails closed).** Every fact and value has a market (or none) and no service region; `GetGeoDensity` lists nothing.

### G-INT-004-4 No campaign, payment or notification metric (lead item; raised by the FIX-INT-004 plan, section 10)

- **Question.** The reviewed metric list (OD-W9-13 A) counts Diagnosis & AI and Marketplace Fulfillment events only. Should the owner or lead extend it with Growth, Commerce or Engagement metrics?
- **Blocks.** Consumption of those producers' events. Not FIX-INT-004.
- **Placeholder (fails closed).** Those events are not consumed (`INTELLIGENCE_CONSUMERS_NOT_BUILT`, pinned by `deferred.test.ts`). A new metric is a new catalogue entry (a new definition version) and its consumer, by a reviewed change.

### G-INT-004-5 The technician stage records only that a finding exists (lead item; raised by the FIX-INT-004 plan, section 10)

- **Question.** `TECHNICIAN_FINDING_RECORDED` carries no coded content, so the evaluation cannot say whether the technician agreed with the AI. Should Service Execution add a coded agreement field (a new event version)?
- **Blocks.** A meaningful AI-versus-technician comparison (FIX-MGMT-007 evidence). Not FIX-INT-004.
- **Placeholder (fails closed).** The stage stores the contract's one value (`TECHNICIAN_CONFIRMED`), its event and instant. Nothing is inferred.

### G-INT-004-6 Facts are not findable by person (lead item; raised by the FIX-INT-004 plan, section 10)

- **Question.** A fact names a canonical event, not a person. Erasure and withdrawal delete the facts of the events a person's evaluation rows named; the other facts of that person (for example a job offer) stay until their outbox row expires and the reference no longer resolves. Is that acceptable to counsel (OD-W9-22)?
- **Blocks.** Nothing in the build. The counsel annex.
- **Placeholder.** Kept: facts hold no person, case or payload, only an event reference, a constant, an instant and a market, and every count is withheld (OD-W9-15).
- **Two consequences found at review (M-1, m-10).** (i) Because nothing remembers which events were a person's once their rows are deleted, a projection consumer that delivers one of those events late, or a staff rebuild while the outbox still holds it (30 days), records that fact again; it is then one more fact of the kind described above, not a record of the person. A source-event suppression list would close it at the price of keeping a person-derived list after erasure; not built. (ii) The withdrawal's audit row names the `CONSENT_WITHDRAWN` event, whose outbox row names the person until it expires (30 days), so for that time the audit row is joinable to "this person had N evaluation records". Customer & Identity's own audit of the withdrawal is joinable in the same way.

### G-INT-004-7 Erasure-pass limits inherited from the Engagement and Growth shape (lead item; raised by the FIX-INT-004 review, m-8)

- **Question.** The Intelligence tombstone and pass are the FIX-ENG-004 and FIX-GROW-004 shape and carry the same four limits (G-GROW-004-5 to G-GROW-004-8). Should they be closed once, for the three domains together?
- **The limits.** (a) The re-sweep reads one batch of the most recently erased people per pass, so with more erasures in the redelivery horizon than the batch size, the oldest are not re-swept. (b) A `USER_DELETION_DUE` that arrives after the tombstone is `DELETED` opens a second, `REQUESTED` tombstone that nothing clears. (c) A new account intent for a user whose open tombstone follows another intent fails as a contract fault until it is dead-lettered. (d) A person with any tombstone, a `VETOED` one included, is never evaluated again, even if the veto stands and the account stays.
- **Blocks.** Nothing in the build; scheduling the pass (the runbook gate).
- **Placeholder (fails closed).** As built: each limit keeps data out or retries, none deletes without a clearance or writes about a tombstoned person.


### G-INT-005-1 A rebuild does not replay an event recorded behind its watermark (lead item; raised by the FIX-INT-005 record, section 7)

- **Question.** The rebuild replays the canonical events forward from its watermark. An event whose producer commits after the replay has passed its instant is not replayed; the rebuild completes at the head one fact short. Is the event's own delivery enough, or should the rebuild re-read a margin behind the head before it completes?
- **Blocks.** Nothing in the build.
- **Placeholder (fails closed).** As built: the delivery every recorded event gets records the fact, and `ComputeMetrics` marks the projection `STALE` when the day was already computed, so it is not served until staff rebuild (proved in `rebuild-battery.integration.test.ts`). The fact stays missing only if that delivery is dead-lettered and never redelivered. Recommended: keep, and revisit with the real load; a settle margin on the replay is the engineering fix if it is ever seen.

### G-INT-005-2 Nothing bounds a rebuild step that waits on its source (lead item; raised by the FIX-INT-005 record, section 7; corrected at its review, M-1)

- **Question.** While a rebuild step waits on its source it holds its transaction and the `FOR UPDATE` lock on the projection. The run bound is checked only between steps, the scheduler sets no statement timeout for a job, and the database driver sets none. Should a job step carry `SET LOCAL statement_timeout` (or the scheduler set one for every job)?
- **What waits.** No service path (proved in `isolation.integration.test.ts`). Intelligence's own projection consumers, a consent withdrawal and the erasure pass do: they lock the projection `SHARE`. The consumers run under the consumer runner's lock timeout, so they fail and are retried towards the failure record; a long enough stall is therefore the one way the "delivery never arrives" case of G-INT-005-1 is reached.
- **Blocks.** Nothing in the build. Relying on the rebuild at volume (the replay order has no index, G-INT-004-1).
- **Placeholder.** As built: unbounded. Recommended: a statement timeout on the job step as an engineering setting, set by the scheduler so every domain's jobs get it (FIX-DATA-007 owner).

### G-INT-005-3 `RebuildProjection` is a staff power action (owner list, ADR-0014 decision 2; raised by the FIX-INT-005 review, M-2)

- **Adopted by the lead under the owner's standing rule and OD-W8-24 option A (2026-12-02): yes. The owner is told, as the rule requires, and may overturn it.**
- **Question.** Must a staff member have signed in within 15 minutes to rebuild an analytics projection?
- **Why.** FIX-INT-002 (OD-INT-002-01, option A) made `DefineMetric` a power action and `RebuildProjection` not, because a rebuild re-derives the same content from the canonical events. That holds only while the event source still has them: after 30 days (G-INT-004-1) a rebuild deletes history that is not re-derived. A command that can delete for good is at least as governed as one that defines a version.
- **Options.** (A) Both commands are power actions. (B) As FIX-INT-002 built it: only `DefineMetric`.
- **Built (FIX-INT-005).** A: the route declares it, `POWER_ACTIONS` and the published contract name it (`AUTH_RECENT_SIGN_IN_REQUIRED` added to its answers), and the matrix pins it (10 allowed cells, 50 refused). This amends OD-INT-002-01's option A to B of that entry ("both").


### G-INT-006-1 Related figures of one agreement answer (part of OD-W9-15; raised by the FIX-INT-006 record, section 5)

- **Question.** `GetModelEvaluationAgreement` answers three figures of one version set. Each is withheld below the minimum group size, and the agreement also when the disagreeing remainder is. Two differences remain. Inside one answer: the evaluations minus the reviewed (not yet reviewed) and the evaluations minus the technician-confirmed (not confirmed) can be small while the figures are shown. Over time: the counts are live and the read is not audited, so the same set read before and after one review or one withdrawal differs by one household. Does the minimum group size apply to such differences?
- **Blocks.** Nothing in the build: no figure is shown until OD-W9-15 names a size.
- **Placeholder (fails closed).** Every figure withheld (`MINIMUM_GROUP_SIZE_UNDECIDED`). Recommended when the size is named: withhold a figure whenever a difference it allows inside the answer is below the size (the same answer the metric reads need for a market total against its regions), and serve figures bucketed by period or rounded so that two reads cannot isolate one household.
- **Settled 2026-12-02 (lead-adopted, with OD-W9-15 decided at 10; record `docs/implementation/OD-W9-15-minimum-group-size-record.md`).** Yes, the size applies to such differences. Each homeowner counts once, by their latest evaluation under the set, so every figure is a number of homeowners (R-1); every shown count is rounded down to a multiple of 10, the agreement's two terms each on its own (R-2), so two figures of one answer differ by no exact small number, and a figure read twice changes only when its count crosses a multiple (R-3). The answer carries `rounded_to`. One limit stays: G-INT-006-2.

### G-INT-006-2 A crossing of a multiple is visible to a repeated reader (lead item; raised by the OD-W9-15 record, L-1)

- **Question.** The agreement figures are live and rounded to tens. Someone who reads one set repeatedly sees a figure step by 10 when a multiple is crossed, and so learns that one evaluation, review, confirmation or withdrawal happened about then (never whose; when the agreement's numerator steps, that a review agreed). A figure also appears exactly when its group reaches 10 homeowners. Is that acceptable for a staff read on `analytics.read` (administrators only), or must figures be frozen for a period?
- **Blocks.** Nothing.
- **Placeholder.** Accepted as built. Freezing needs stored figures, which would outlive a withdrawal (FIX-INT-006 D-7), so it is a design change with OD-W9-14, not a setting.



## 3. Carried from earlier registers (references only; each stays open where it is)

- OD-W7-05 (maintenance source) and FD-13 (option A decided, no computed state): no maintenance-due or warranty-expiring trigger exists (outline G-8).
- OD-W7-10 (reminders, quiet hours, frequency): links OD-W9-05.
- OD-W7-12 to 14 (messaging counsel) and OD-W7-15 (email provider): gate FIX-ENG-006 and therefore any email in Wave 9.
- OD-W7-21 (homeowner analytics, non-personal, no vendor): unchanged by Wave 9.
- OD-ENG-001-01 (the feedback questions): `REVIEW_SUBMITTED` has no producer; satisfaction is not measurable.
- FD-09 (quality thresholds), FD-12 (take rate), FD-16 (Day-100 to 300 thresholds): no Wave 9 row computes a score, a contribution or a target.
- FD-14 statement 1 (marketing and AI training consents): the basis of OD-W9-03 and OD-W9-14.
- HOME6-F2 (minimum cell size): OD-W9-15.
- OD-0012-3 (a distinct `management` role): answered in round 23, not now; FIX-MGMT-001 admits `platform_admin`. OD-W9-06 follows it.
- Founder round 23 (Wave 8, `founder-round-23.md` on branch `docs/founder-round-23`): W8-C9 and W8-C10 approved (FIX-MGMT-010 and 011 move here); OD-W8-03 (an operations-agent role only, seeded at platform scope; no `market_admin`, no separate management role); OD-W8-04 (a second person only for policy version approval and staff role changes; money above an amount the owner has not named); OD-W8-11 (no waitlist count shown until a minimum is named); OD-W8-22 (rollback is a new governed change); OD-W8-28 (the shared staff shell and backend-for-frontend).
- Founder round 24 (Wave 10, `founder-round-24.md`, same branch): FIX-MGMT-009 moves to Wave 10 (W9-C8 decided), FIX-ECO-006 added, a pretend partner only.

## 4. Questions engineering cannot answer from the sources

- Whether the founder meant "Growth" in Wave 9 to include any real send during the pilot, or only the capability (OD-W9-03).
- Whether the founder still wants referrals now that round 19 moved them here (OD-W9-09).
- Whether "pricing administration" was meant for a price list Fixora does not have (OD-W9-19).
- Whether round 23's second-person list was meant to be complete or only the Wave 8 list (question 7).
- Whether a change of model version within Anthropic is a vendor decision for the founder or an operational one for staff (OD-W9-17).

## 5. Raised at planning: FIX-PLAT-010 (feature flag store and governed write path)

Registered by `docs/implementation/FIX-PLAT-010-plan.md` (section 4). Neither changes a decision above.

### OD-PLAT-010-01 Two new staff power actions: proposing and approving a flag rollout (owner; process; told under OD-W8-24 A)

- **Adopted by the lead under OD-W8-24 option A (2026-12-01); the founder is told, as the rule requires.**
- **Question.** Must a staff member have signed in within 15 minutes to propose or approve a feature flag rollout?
- **Why.** OD-W8-24 A makes every new command that changes a governed value a power action, added to `POWER_ACTIONS` (`apps/api/src/staff-routes.test.ts`) with the founder told. A flag state is a governed value under founder round 27. The staff role change, the precedent for the second person, does the same for its propose and approve.
- **Options.** (A) Propose and approve are power actions; a decline, which changes nothing, is not. (B) Approve only. (C) Neither.
- **Engineering recommendation.** A (built). **Placeholder:** A (the stricter rule).

### G-PLAT-010-1 The proposer's continued eligibility at approval (engineering)

- **Resolved 2026-12-01 in the FIX-PLAT-010 review (plan D-16).** At approval, the approver's own `feature-flag.decide` grant is share-locked and re-read, and the proposer must still hold `feature-flag.propose` through an active platform staff role on an `ACTIVE` account, as the staff role change does (FIX-ID-009 review m-2, m-A). Otherwise the approval is refused (`FEATURE_FLAG_APPROVER_INELIGIBLE` or `FEATURE_FLAG_PROPOSER_INELIGIBLE`, 409) and the rollout stays PROPOSED for a decline. Customer & Identity answers the check through its composition-root entry (`application.staffGrants.lockActiveStaffGrant`); the flag package reads no identity table (ADR-0012 R11).
- **Was.** The flag store did not re-check the proposer, so a rollout proposed by someone whose `platform_admin` role was later removed could still be approved.

## 6. Raised at planning: FIX-INT-002 (Intelligence commands and queries)

Registered by `docs/implementation/FIX-INT-002-plan.md` (section 6). Neither changes a decision above.

### OD-INT-002-01 A new staff power action: defining a metric version (owner; process; told under OD-W8-24 A)

- **Adopted by the lead under OD-W8-24 option A (2026-12-01); the founder is told, as the rule requires.**
- **Question.** Must a staff member have signed in within 15 minutes to define the next version of a metric?
- **Why.** OD-W8-24 A makes every new command that changes a governed value a power action, added to `POWER_ACTIONS` (`apps/api/src/staff-routes.test.ts`) with the founder told. A metric definition version changes what every later value of that metric means (as a message template version does). Rebuilding a projection re-derives the same content from the canonical events and changes no definition, so it is not one.
- **Options.** (A) DefineMetric is a power action; RebuildProjection is not. (B) Both. (C) Neither.
- **Engineering recommendation.** A (built). **Placeholder:** A.
- **Amended 2026-12-02 (FIX-INT-005, G-INT-005-3): B is built.** `RebuildProjection` is a power action too.

### OD-INT-002-02 Complement and secondary suppression before any count is shown (owner; privacy mechanics; ask, with OD-W9-15)

- **Question.** Once the minimum group size N is named, is "each count a value is made of reaches N" enough, or must complement and secondary suppression also be applied before any value is shown?
- **Why.** The primary rule alone leaks small groups. Complement: a ratio of 9 of 10 at N = 5 is shown (both terms reach 5) and reveals a group of 1 (the 10 - 9 who did not). Differencing: a market total minus the shown service regions of that market reveals a withheld region's count. Both were raised by the FIX-INT-002 review (M-2).
- **Blocks.** Showing any count once N is named.
- **Options.** (A) Require both: a ratio is shown only when its complement also reaches N, and a withheld cell forces enough related cells withheld that no total reveals it. (B) Complement only. (C) Neither (the primary rule alone).
- **Engineering recommendation.** A. **Placeholder (fails closed):** everything stays withheld (`MINIMUM_GROUP_SIZE` is `null`); naming N alone does not show a value until this is answered.
- **Adopted 2026-12-02: A (engineering recommendation, under the owner's standing rule).** Built for the evaluation agreement read (the complement of the agreement is a group; record `docs/implementation/OD-W9-15-minimum-group-size-record.md`). Not yet built for the metric reads, which therefore stay withheld: the complement of a metric ratio, and the rule that a market total never reveals a withheld service region, are built before any event count is shown (after G-INT-002-1).
- **Built for the metric reads 2026-12-02** (after the owner answered G-INT-002-1): a ratio's remainder reaches the minimum, and a market total is withheld while a service region value under it is below the minimum. One limit registered: G-INT-002-2.

### G-INT-002-1 Event counts and the minimum group size (lead item; raised by the FIX-INT-002 plan, section 6; DECIDED 2026-12-02, see the last line)

- **Question.** OD-W9-15's minimum N is about groups of people (households). Every Intelligence value is a count of canonical events per market or service region (FIX-INT-001 D-6; G-INT-001-1): one household can raise several events, so an event count of N can be fewer than N households. When the owner names N, is it applied to event counts as they are, or does a metric need a distinct-household count first?
- **Blocks.** Showing any count once N is named. Nothing now: N is not named, so every count is withheld.
- **Placeholder (fails closed).** `MINIMUM_GROUP_SIZE` is `null` and every value of every read is `WITHHELD` (`MINIMUM_GROUP_SIZE_UNDECIDED`). The row that records N changes that one constant; whether event counts qualify is asked with it, in the same round as OD-W9-15.
- **Still open after OD-W9-15 was decided (2026-12-02).** The owner named 10 for groups of homes; the card did not ask whether 10 may be applied to counts of events. It is put to the owner as its own question with the change that composes 10. Until answered, the metric reads compose no minimum (`EVENT_COUNT_MINIMUM_GROUP_SIZE` is `null`) and every metric value stays withheld; the evaluation agreement read counts homeowners and is not affected.
- **Decided by the owner, 2026-12-02 (decision card): yes, 10 events, rounded to tens.** The card stated that ten events can come from fewer than ten homes. Record: `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-int-002-1-event-counts.md`. Composed with OD-INT-002-02 A built for the metric reads (record `docs/implementation/OD-W9-15-minimum-group-size-record.md` section 3). Counsel has not reviewed it.

### G-INT-002-2 The part of a market total not covered by shown region values (lead item; raised by the OD-W9-15 record, L-6)

- **Question.** A market total is withheld while a region value under it is below 10. A region with no event in the period has no row, and events of the market that carry no region are in no region value, so neither withholds the total, and the rounded total beside the shown regions bounds that remaining part to a band (never an exact number). Should a total be shown only when every service region of the market has a value at or above 10 and the regions cover it? A region value must also always name its market (no schema rule forces it; one naming none is counted under every total).
- **Blocks.** Nothing now: every value is per market only (G-INT-004-3), so no region value exists.
- **Placeholder.** As built. To be answered before an event carries a service region.

### G-ENG-007-1 to G-ENG-007-7 The promotional delivery gaps (lead items; raised by the FIX-ENG-007 plan, section 12; registered at the Part A build, 2026-12-02)

- **G-ENG-007-1 The outcome carrier.** Growth reads the outcome on the settling `NOTIFICATION_DELIVERED` v2 or `NOTIFICATION_FAILED` v2 (`campaign_send_outcome`), not on `NOTIFICATION_SENT` as the requirement text says (on `EMAIL`, sent precedes the provider's answer). **Placeholder:** built as the settling v2 events (Lane 5 agreed the shape, hand-off H-2). A new catalogued event stays the fallback.
- **G-ENG-007-2 The unsubscribe token names the notice, not the person.** Part B. **Placeholder:** the notice id (D-10).
- **G-ENG-007-3 A quiet-hours refusal ends the notice.** Once OD-W9-05 names a window, deferring may be wanted. **Placeholder (fails closed):** ended `NOT_ELIGIBLE`, settled `REFUSED`; decided with OD-W9-05 (H-6).
- **G-ENG-007-4 Intake refusals never settle.** An unknown campaign type, or no promotional template on any channel, records a row for a person and sends nothing; Growth's recipient stays `SEND_REQUESTED`. **Placeholder:** Growth Part B treats an unsettled recipient at run completion as ambiguous, never `SENT`. **Built so by FIX-GROW-004 Part B (plan P-6):** the recipient stays `SEND_REQUESTED`, also after the campaign completes; no wait turns it into a failure, because no such value is decided. There is no sweep or count of such recipients beyond the run's counts by state; a wait after which one is reported to a person needs a decided value.
- **G-ENG-007-5 A complaint about a promotional email suppresses every email.** FIX-ENG-006 D-11 suppresses `ALL` on `EMAIL`. **Placeholder:** keep (stricter, less contact) until counsel's M-5 item 4.
- **G-ENG-007-6 A send request has no deliver-by instant.** One consumed late is still delivered if every recheck passes. **Placeholder:** the recheck still applies; Growth may add an expiry with OD-W9-05.
- **G-ENG-007-7 The marketing consent ignored the account status.** **Closed by the Part A build:** `GetContactFacts` answers `GRANTED` for `marketing` only for an `ACTIVE` account and, on `in_app`, only with `notification.read` (hand-off H-4 item 2), proven in the Customer & Identity consent suite.
- **Blocks.** Nothing reaches a real person in any case: `ENGAGEMENT_PROMOTIONAL_DELIVERY` is `off` everywhere, `PROMOTIONAL_SWITCH_ON` is `null` and no promotional contact policy version exists (every recheck refuses).

### G-ENG-007-8 to G-ENG-007-13 The unsubscribe link gaps (raised by the FIX-ENG-007 Part B build, 2026-12-02; plan section 15)

- **G-ENG-007-8 The unsubscribe routes are not rate-limited by client address (owner and lead).** The plan (D-10) asked for `createRateLimiter` by client address. The platform trusts no client address yet (OD-SEC-002-07: the origin lock is open, so a forwarded address can be forged) and no limit value exists (OD-SEC-002-01); a limit keyed on a forgeable address stops nobody, and a number would be invented. **Placeholder (fails closed where it matters):** the token's MAC is verified before any database statement, so only the holder of a validly signed link reaches the database, the body is bounded, and a valid link changes nothing after its first use. Built once OD-SEC-002-07 and a limit value are decided.
- **G-ENG-007-9 A second address and a second route for one-click unsubscribe (lead).** Mail providers post a form body to the address named in `List-Unsubscribe` (RFC 8058), which the JSON route cannot read. Added beyond the plan: `POST /api/v1/engagement/unsubscribe/one-click` (the token in the query, the body unread) and the setting `ENGAGEMENT_UNSUBSCRIBE_POST_URL`. A token in a URL can reach an intermediary's access log; the request log of the API records the route pattern only. **Placeholder:** kept; without the address no link is issued and no promotional email is sent.
- **G-ENG-007-10 ADR-0011 is amended (owner).** The plan said "No ADR". Engagement's call of Customer & Identity's `RecordMarketingOptOut` is a synchronous cross-domain command, which ADR-0011 S3 allows only by name. The amendment of 2026-12-02 ("the forwarded opt-out") records the exception for Engagement only, with its conditions and the event alternative. **For the owner's review with the pull request**; the alternative is a new canonical event that Customer & Identity consumes.
- **G-ENG-007-11 The Customer & Identity opt-out command was built in this row (lead).** Hand-off H-4 item 3 named it as Customer & Identity's own part with its own plan; no such part was scheduled and Part B cannot work without it. It is built here as the minimum supporting work, with the Customer & Identity specification amended the same day.
- **G-ENG-007-12 The unsubscribe footer wording (counsel, OD-W9-22).** `UNSUBSCRIBE_FOOTER_WORDING` is `null`: in `live` mode a promotional email is refused `UNSUBSCRIBE_LINK_UNCONFIGURED`. `test` mode uses an interim line marked not for release. No lifetime, sender or wording is set anywhere.
- **G-ENG-007-13 A second unsubscribe after a later opt-in is not forwarded again (with OD-ENG-001-03).** One opt-out request exists per person and a `MARKETING` suppression is never lifted, so a person who unsubscribed, switched marketing on again and used a link again stays suppressed in Engagement (nothing promotional is sent) while the preference in Customer & Identity stays on. **Placeholder (fails closed):** no promotional notice is sent. Decided with the lift rule (OD-ENG-001-03, counsel M-5 item 4). The same placeholder covers two narrow cases the reviews recorded: a forward that changes nothing because the API host's clock ran behind the database at the click, and a link issued before an opt-in that is used while Engagement's copy of the preference lags.
- **Not a gap, recorded.** The unsubscribe result is counted on the existing `engagement.commands` counter (operation `UnsubscribeFromMarketing`, result `applied`, `already` or `refused`) instead of a new metric; the stale age of an unforwarded opt-out reuses the delivery settings' stale age (engineering, 15 minutes).

### G-ENG-008-1 to G-ENG-008-5 The referral gaps (raised by the FIX-ENG-008 plan, section 4; registered at the Part A build, 2026-12-02)

- **G-ENG-008-1 The state `ATTRIBUTED` tells a referrer that someone joined (counsel, OD-W9-22).** A referrer who shared the link with one neighbour can infer who. OD-W9-09 says the state is returned, so it is. **Placeholder:** returned as decided; `GetReferral` holds no count and no time of attribution, a second sign-up changes nothing the referrer can see, and erasing a referred person does not move the state back. A referrer who asks repeatedly also learns roughly when (security review, 2026-12-02). Counsel may ask for it to be hidden or delayed; the change is one line (answer `SHARED` in place of `ATTRIBUTED`).
- **G-ENG-008-2 The reward, its amount and the qualifying event (owner, money).** **Placeholder (fails closed):** nothing qualifies; `QUALIFIED` is not stored and `REFERRAL_QUALIFIED` has no producer and stays `pending`.
- **G-ENG-008-3 An expiry of a referral link (owner).** **Placeholder:** none; `EXPIRED` is not stored and no job runs.
- **G-ENG-008-4 A staff view of referrals (owner with counsel).** **Placeholder:** none; no staff route or permission reads a referral or an attribution.
- **G-ENG-008-5 The retention period of referral and attribution records (counsel, OD-W9-21).** **Placeholder:** two deferred retention classes; rows leave only by account erasure (ADR-0017).
- **G-ENG-008-6 The reference travels as a query parameter of the sign-up call (lead; Part B build, 2026-12-02).** The application logs the path without its query, but an edge or proxy access log may keep the full address. The reference is not a credential and names no person; such a log would show that a sign-up came through some link, never whose. **Placeholder:** accepted; moved to a header or a body field if counsel's annex (OD-W9-22) asks.
- **G-ENG-008-7 The homeowner share screen and the sign-up landing (homeowner client, its own row).** Not built here. **Placeholder:** the server side is complete; until the landing passes the reference no real sign-up is attributed.
- **Blocks.** Nothing now.

## 7. Raised at planning: FIX-DIAG-011 (AI version registration and the AI rollout record)

Registered by `docs/implementation/FIX-DIAG-011-plan.md` (section 4). None changes a decision above; OD-W9-17 stays as decided in founder round 27.

### OD-DIAG-011-01 How the owner's approval of a model version switch is recorded (owner; governance, vendor, spend; ask)

- **Decided, founder round 34 (2026-12-01): A** (`docs/01-business/founder-decisions/founder-round-34.md`). The approving staff member cites the owner's recorded decision on the rollout; a model version rollout cannot activate without it. The ADR-0016 dated note is accepted as written in the same round. **Building the citation is the follow-up of plan H-2**; until it lands the placeholder below stays in force.

- **Question.** OD-W9-17 says the owner personally approves each model version switch. No owner role or owner-approval record exists. How is that approval recorded in the AI rollout record?
- **Why it blocks.** The first rollout of an environment sets a model, so it is a model switch too. Until this is decided, **no rollout can become active**, and the real AI provider sends nothing (each case goes to a person).
- **Options.** (A) **A second staff member's approval that must cite an owner decision record reference** (the id of a record under `docs/01-business/founder-decisions/`, for example a founder-round decision id), stored on the rollout and in the audit row. (B) An owner role in Customer & Identity that only the owner holds, required to approve a model switch. (C) The owner acts as a named `platform_admin` account and is the approver of every model switch.
- **Engineering recommendation.** A: it uses the record and the second-person rule that already exist, keeps the owner's decision where the owner's decisions are kept, and adds no role. **Not built yet**: the refusal stays until the citation is built (plan H-2).
- **Placeholder (fail closed).** Every model switch is refused (`DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED`), in the command and in the table.

### OD-DIAG-011-02 What counts as the evaluation evidence (owner, with OD-W9-14; ask)

- **Question.** OD-W9-17 asks for evaluation evidence to be attached to a rollout. No evaluation record exists (OD-W9-14; FIX-INT-004 later). What is attached, and must it be verified?
- **Built.** A required `evidence_reference`: an opaque document or ticket id (no spaces, at most 200 characters), stored and shown to the approver, not resolved. It must hold document or ticket ids only, never free text or personal data.
- **Engineering recommendation.** Keep the reference until FIX-INT-004 gives an evaluation record id, then require that id. **Placeholder:** as built.

### OD-DIAG-011-03 Five new staff power actions (owner; process; told under OD-W8-24 A)

- **Adopted by the lead under OD-W8-24 option A (2026-12-01); the founder is told, as the rule requires.**
- **What.** Registering a model, prompt or rule version, proposing an AI rollout and approving one need a sign-in within 15 minutes (`registerModelVersion`, `registerPromptVersion`, `registerRuleVersion`, `proposeAiRollout`, `approveAiRollout`); a decline, which changes nothing, does not.
- **Engineering recommendation.** As built. **Placeholder:** as built (the stricter rule).

## 8. Raised at planning: FIX-MGMT-006 (feature flag management)

Raised by `docs/implementation/FIX-MGMT-006-plan.md`. No founder value is set.

### G-MGMT-006-1 Flag exposure is not shown (lead item; raised by the FIX-MGMT-006 plan, D-11)

- **Question.** The requirement asks to show exposure "where FIX-OBS-002 telemetry provides it" (FIX-PLAT-007 F-12). No read of flag exposure exists: `resolveFlag` returns a `FlagResolution` a caller may record, but nothing records or serves it.
- **Blocks.** Nothing. The screen says exposure is not shown yet.
- **Placeholder (fails closed).** No number is shown or inferred. Closing it: a server read of recorded resolutions per flag (a later requirement), then a column on the screen.

## 9. Raised at planning: FIX-MGMT-007 (AI/model rollout management)

Raised by `docs/implementation/FIX-MGMT-007-plan.md`. No founder value is set.

### G-MGMT-007-1 Evaluation and cost evidence are not shown (lead item; plan D-7)

- **Question.** The requirement asks for evaluation evidence from Intelligence and the AI worker's cost against the monthly ceiling beside a candidate version. No evaluation can be recorded or computed (FIX-INT-004 is not built), every count is withheld until the minimum group size is named (OD-W9-15), and no route reads the AI worker's cost record.
- **Blocks.** FIX-MGMT-007 Part 2, so the requirement stays IN PROGRESS.
- **Placeholder (fails closed).** No figure is shown or inferred. A proposal carries an evidence reference the server records and does not check; the approver reads the evidence where it is kept. Closing it: FIX-INT-004, a server read of the cost record, then the figures on the screen.
- **Adopted 2026-12-02 (engineering recommendation, under the owner's standing rule; `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`).** Two new Wave 9 rows supply the reads: FIX-DIAG-012 (a stored record of each billed AI call and a staff read of a month's cost beside the OD-W2-12 ceiling) and FIX-INT-006 (agreement of the AI prediction with the human review for one version set, every figure withheld until OD-W9-15 names the minimum group size). FIX-MGMT-007 Part 2 follows them.
- **Closed 2026-12-02 (FIX-MGMT-007 Part 2).** Both figures are on `/manage/ai`: the evaluation figures of the set that runs and of the proposal waiting, each the server's answer and all withheld until OD-W9-15 names the minimum group size, and the month's recorded AI cost beside the ceiling.

### G-MGMT-007-2 The first version set and a model switch cannot be proposed from the screen (plan D-6)

- **Question.** None new: OD-DIAG-011-01 was decided in founder round 34 (the approver cites the owner's recorded decision). The mechanism is not built, so the server refuses every model version switch, the first rollout of an environment included.
- **Blocks.** Activating any version set through Management in an environment that has none.
- **Placeholder (fails closed).** The screen offers no model choice and says why. Closing it: the server mechanism (hand-off H-2 of the FIX-DIAG-011 plan), then a model choice and the owner decision reference on the proposal form.

### G-MGMT-007-3 A candidate version set has no evaluation figures before it runs (Part 2, plan section 8)

- **Question.** None for the owner yet. The requirement asks to "compare a candidate with the live version on evaluation evidence". The agreement read (FIX-INT-006) is of version sets that have run: a new prompt or rule has no evaluations until it is live, so the page has nothing to compare for it.
- **Blocks.** Nothing built. A decision to roll out a new prompt or rule still rests on the evidence the proposal's reference names, which the server records and does not check.
- **Placeholder (fails closed).** The page says a set that has not run has no figures of its own, shows its figures as the server answers them (withheld), and works nothing out. The figures serve a rollback (the set returned to has run) and the watch after a rollout. Closing it: an evaluation of a candidate on recorded, consented cases before it runs (a new requirement in Diagnosis & AI and Intelligence), then its figures beside the proposal.

### G-MGMT-007-4 Only the current month's AI cost is shown (Part 2, plan D-20)

- **Question.** None. The server reads any calendar month (`month=YYYY-MM`); the page asks for the current one only.
- **Blocks.** Reading last month's total from Management in the first days of a month.
- **Placeholder.** The current month, with its bounds in UTC. Closing it: a month choice on the page, client only.

## 10. Raised at planning: FIX-MGMT-010 (campaign/growth configuration)

Raised by `docs/implementation/FIX-MGMT-010-plan.md`. No founder value is set.

### G-MGMT-010-1 A validated campaign cannot be withdrawn and a scheduled one cannot be cancelled (plan D-9, D-13)

- **Question.** None new: G-GROW-002-4 records that no command returns a validated campaign to draft, and no route cancels a scheduled campaign (the state machine has the transition; nothing exposes it).
- **Blocks.** Nothing today: nothing is sent until a run is started by hand, and nothing promotional is delivered while marketing is off.
- **Placeholder (fails closed).** The screen offers neither control and says so on a validated and on a scheduled campaign. Closing it: the two server commands (a Growth requirement), then the controls.

### G-MGMT-010-2 The marketing switch is stated, not shown (plan D-13)

- **Question.** None new: OD-W9-03 C and OD-W9-22 hold promotional delivery until counsel answers and the owner switches marketing on. No read of the switch's position exists.
- **Blocks.** Nothing. Every screen and the statements of create, approve and start say that nothing promotional is delivered until then.
- **Placeholder (fails closed).** The rule is stated; no position is shown or inferred. Closing it: a server read of the switch, then its position on the screen.

### G-MGMT-010-3 The two list reads have no supporting index (engineering; review m-6)

- **Question.** None for the founder. `listCampaigns` and `listAudiences` order by creation time with no index for it, and the audience list reads each audience's criteria separately.
- **Blocks.** Nothing while these staff-only tables are small; a page is at most 100 rows.
- **Placeholder.** None needed. Closing it: an index migration and a single criteria read in a later Growth change.

## 11. Raised at planning: FIX-MGMT-011 (analytics/marketplace-health dashboards)

Raised by `docs/implementation/FIX-MGMT-011-plan.md`. No founder value is set.

### G-MGMT-011-1 Platform health has no staff read (plan D-1, F-2)

- **Question.** None for the founder. The Management specification's route table names a platform health page; FIX-OBS-003's workflow-health metrics are engineering telemetry with no staff HTTP read.
- **Blocks.** Nothing: engineering reads those metrics in the monitoring tool.
- **Placeholder (fails closed).** No health page and no navigation entry exist. Closing it: a staff read of workflow health (a platform requirement), then the page.

### G-MGMT-011-2 Waitlist demand has no metric (hand-off HOME6-F2; OD-W8-11)

- **Question.** None new: OD-W8-11 and OD-W9-15 ask the owner for the minimum group size. The reviewed metric list (OD-W9-13 A) holds no waitlist metric.
- **Blocks.** Nothing today: no waitlist figure is shown anywhere.
- **Placeholder (fails closed).** Nothing is shown. Closing it: a listed metric for waitlist demand, which then shows under the same small-group rule; HOME6-F2 stays open until then.

### G-MGMT-011-3 Places are shown by identifier (plan D-10)

- **Question.** None for the founder. A figure's market or service region is shown by a short identifier, not its name: the analytics reads carry identifiers only, and the names need `geography.read`, which an analytics reader may not hold.
- **Blocks.** Nothing while every figure is withheld; a reader can match the identifier on the Markets page.
- **Placeholder.** The full identifier is the cell's title. Closing it: names in the analytics answers, or a join on the screen for a holder of `geography.read`.

### G-MGMT-011-4 Only the newest page of figures is reachable (plan D-3)

- **Question.** None for the founder. The three value reads answer one page (50, at most 100) with `has_more` and no cursor.
- **Blocks.** Nothing while every figure is withheld.
- **Placeholder.** The screen says when only the newest are shown. The metric page shows the figures of the newest recorded version only; no metric has a second version today. Closing it: a cursor on the three reads (an Intelligence change), then "show older" and a version choice.

Related, already registered: G-INT-004-3 (values are per market only, so "By service region" lists nothing until an event carries a region) and OD-INT-002-02 (whether shown figures may reveal a withheld one; the screen adds no arithmetic and makes no promise).

## 12. Raised at planning: FIX-VS-011 (lifecycle growth campaign)

Raised by `docs/implementation/FIX-VS-011-plan.md` (section 5.2, on the FIX-VS-011 branch until its Part 1 merges). The two gaps that gate Part 2 and were decided on 2026-12-02 are registered here; the plan's other gaps (G-VS-011-1, 2, 4, 5, 6 and 8) are registered with its Part 1. No founder value is set.

### G-VS-011-3 No Operations case for a paused campaign run (lead item; FIX-VS-011 plan, L3; FIX-GROW-004 hand-off H-6)

**Decided 2026-12-02: option A** under the owner's standing rule (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-3-run-failure-case.md`); built as the new row FIX-GROW-006, before FIX-VS-011 Part 2.

- **Gap.** OD-W9-24 A asks that, once FIX-OPS-002 is merged, a failure that needs a person opens or links an `OpsCase`. FIX-OPS-002 is merged, but a run that a Growth job pauses (`RUN_FAILED`) publishes no event, so the Operations case intake opens no case: the only trace is the audit row `growth.campaign.run_failed` and the `PAUSED` campaign.
- **Options.** (A) A row adds a catalogued Growth run-failure signal and its Operations intake. (B) The interim person path (the audit row, the paused campaign, a staff member who completes it), recorded as a deviation.
- **Engineering recommendation.** A, a gate for FIX-VS-011 Part 2. Part 1 proves the interim and says so.

### G-VS-011-7 The deployed worker cannot deliver a campaign in any mode (lead item; FIX-VS-011 plan, L4)

**Decided 2026-12-02: option A** under the owner's standing rule (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-7-worker-fixture-composition.md`); built as the new row FIX-PLAT-011, before FIX-VS-011 Part 2.

- **Gap.** On `main` the `fixora-worker` composition has no candidate source (G-GROW-004-2), no frequency policy (G-GROW-004-1, OD-W9-05), no consent-read freshness bound (G-GROW-003-1) and an Engagement promotional contact policy port that answers only `null`, so Staging cannot show a promotional notice in an inbox.
- **Options.** (A) Its own HIGH row: a non-production fixture composition of `fixora-worker`, refused in production at start, every fixture named `*.fixture-*` and listed in the run record, with the V-5 constraint (the event-redispatch sweep must not replay the whole outbox history on Staging). (B) No Staging delivery leg in Part 2.
- **Engineering recommendation.** A, a gate for FIX-VS-011 Part 2. Part 2 then proves a fixture composition, not the product as deployed. Frequency, quiet hours, consent freshness and the candidate source stay fixtures; no owner value is set.

### G-VS-011-9 No index for reading reminded recipients by home (lead item; raised by the review of #755)

- **Gap.** `growth.service-requested` and `growth.work-completed` read `growth.campaign_recipients` by `property_id` for every service request and completed job. No index covers it, so each read scans the table.
- **Now.** Harmless while no reminder is sent to real people and the table is small.
- **Remedy.** An expand migration: an index on `growth.campaign_recipients (property_id)` for `SENT` rows. **Deadline: before marketing is switched on for real people.** Owner: the lead.

### G-VS-011-10 A reminder still goes when the home was archived or its region closed after the audience was chosen (raised by the review of #934)

- **Example.** A campaign is paused on Monday. On Tuesday Ana archives her home. On Wednesday the campaign goes on: Ana still gets the reminder, if she consents to marketing and has it switched on.
- **Now.** No rule is broken: Constitution section 24 asks for consent, preference, suppression and frequency right before a send, and those are read again. Nobody real is reached while promotions are closed.
- **Options.** (A) Read both again at the send. (B) Keep it as built.
- **Engineering recommendation.** A, before promotions are opened.
