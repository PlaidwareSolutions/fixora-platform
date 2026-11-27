# FIXORA

# Founder Decisions Needed for Wave 9

**Status:** OPEN. Drafted 2026-11-27 with the Wave 9 outline (`docs/execution/wave-9/outline.md`) and the PROPOSED sequence (`docs/execution/wave-9/execution-sequence.md`). Nothing here is decided. Every placeholder below stands, and fails closed, until the founder or counsel answers.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number, window, list and wording is the founder's or counsel's; each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such), and a fail-closed placeholder that stands until it is decided. Each entry is tagged **ask** (spend, vendor, legal, money, privacy, governance or a founder value: it must be put to the founder) or **adopt** (sequencing, evidence, process or product mechanics: under the founder's standing rule of 2026-11-03 the lead adopts the recommended option and reports it; the founder may overturn it).

## 1. What the founder must decide (needs-owner summary)

**Blocks the first requirement (FIX-GROW-001):**

1. **OD-W9-01**, approve the sequence, the outline and the catalog corrections W9-C1 to W9-C13 (owner; governance: execution sequences and catalog changes need the founder).
2. **OD-W9-02**, only if Wave 9 is to start before Wave 8 is complete (sequence; adopt).

Nothing else blocks FIX-GROW-001. OD-W9-08 (offers), OD-W9-11 (experiments) and OD-W9-21 (retention) shape which tables it creates, and each has a placeholder that lets it start.

**Blocks a later step, not the start:**

3. **OD-W9-06** (who may build, approve and send) and **OD-W9-07** (audience attributes) before FIX-GROW-002 is planned for build.
4. **OD-W9-12**, **OD-W9-13** and **OD-W9-15** before FIX-INT-002; **OD-W9-14** before FIX-INT-004 evaluates any case.
5. **OD-W9-18** before FIX-MGMT-006 (and the proposed FIX-PLAT-010); **OD-W9-17** before FIX-MGMT-007 (and the proposed FIX-DIAG-011); **OD-W9-19** before FIX-MGMT-008.
6. **OD-W9-03**, **04**, **05**, **10**, **22** and **23** before FIX-VS-011 sends to anyone but test addresses, and before the proposed FIX-ENG-007 is switched on.
7. **OD-W9-09** decides whether the proposed FIX-ENG-008 (referrals) exists at all.

**Everything else (OD-W9-11, 16, 20, 21, 24 to 26) blocks no build.** Each has a fail-closed placeholder; nothing is sent to or shown about real people until the founder and, where named, counsel answer.

### 1.1 The proposed question round: twelve plain-language questions, in order

Asked as one short round (the founder-decision interview format), each with the options and the engineering recommendation below. Items marked **ask** must be answered by the founder; items marked **adopt** are listed so the founder can object, and otherwise the recommended option is adopted and reported.

| # | Question (plain language) | Decision | Tag | Why it is in the round |
| ---: | --- | --- | --- | --- |
| 1 | Approve the Wave 9 plan, including moving the partner screen to Wave 10 and the four new pieces of work (flag storage, AI version control, marketing delivery, and referrals if you want them)? | OD-W9-01 | ask (governance) | Unblocks every row |
| 2 | May the Growth and analytics foundations start now, beside the waves still running, with the earlier waves keeping priority? | OD-W9-02 | adopt (sequencing) | Decides how early the wave begins; recommended yes, as for Wave 7 |
| 3 | Will Fixora send any marketing or "we thought you'd want to know" messages to homeowners in the pilot at all, and if so in the app only, or in the app and by email, and only to people who said yes to marketing? | OD-W9-03 | ask (legal, privacy) | Decides whether FIX-VS-011 can ever leave test mode |
| 4 | Which kind of campaign should be the first one: a seasonal maintenance reminder, a follow-up for people who got a diagnosis but did not book, a post-job message, or a "technician has free time nearby" offer? | OD-W9-04 | ask (founder product choice) | Shapes FIX-VS-011 and which events Growth must consume |
| 5 | How many marketing messages may one household get in a week or month, and are there hours when nothing is sent? | OD-W9-05 | ask (founder value) | No source sets any number (Constitution section 24) |
| 6 | Can a campaign ever carry money (a discount, a credit, a free inspection), or are messages information-only for now? | OD-W9-08 | ask (money) | Any monetary offer touches Commerce and the take rate |
| 7 | Referrals: should homeowners be able to share a link with neighbours now, with no reward; with a reward later; or not yet? | OD-W9-09 | ask (money, privacy) | Round 19 moved referrals here; decides whether FIX-ENG-008 exists |
| 8 | How do we decide a campaign worked: a booking within how many days of the message, and which measures matter to you (completed jobs, satisfaction, route density, contribution)? | OD-W9-10 | ask (founder value) | The attribution window is a number Fixora has not chosen |
| 9 | Which facts about a home may decide who gets a campaign (area, equipment type, past diagnosis, past service), and how small a group may a dashboard show before it must be hidden? | OD-W9-07, OD-W9-15 | ask (privacy) | Sensitive targeting and re-identification in a two-ZIP pilot |
| 10 | AI evaluation: compare the AI's answer with what the technician found only for homeowners who agreed to "AI training and evaluation use", without copying their videos? And who must approve switching the AI to a different model version? | OD-W9-14, OD-W9-17 | ask (privacy, vendor, spend) | FD-14 consent; a model change can change cost under the $50 AI ceiling |
| 11 | There is no price list to manage yet (technicians price each job; the fee is still open). Should the "pricing administration" screen wait until there is one? | OD-W9-19 | ask (money) | FIX-MGMT-008 has nothing to administer |
| 12 | Send counsel a short marketing-and-analytics annex now, and should marketing email go through the same email provider as service messages, accepting any added cost? | OD-W9-22, OD-W9-23, OD-W9-21 | ask (legal, vendor, spend) | Counsel's answers are the long pole for any real send |

**Adopted under the standing rule unless the founder objects (not in the twelve questions):** OD-W9-06 (who builds, approves and sends: a staff member builds, a second staff member approves), OD-W9-11 (no live experiment on real people in Wave 9), OD-W9-12 (PostgreSQL projections, no warehouse or vendor), OD-W9-13 (the initial metric list, values only, no targets), OD-W9-16 (no forecasts or geospatial cells beyond what a count needs), OD-W9-18 (flag mechanics), OD-W9-20 (no AI-written campaign content), OD-W9-24 (failure fallback), OD-W9-25 (Management analytics and accessibility), OD-W9-26 (lifecycle states). OD-W9-06 changes the role vocabulary only if a new role is needed; that ADR-0012 amendment would go to the founder as its own decision.

Carried from earlier registers and relevant here (references only, section 3): OD-W7-05 (maintenance source), OD-W7-10 (reminders, quiet hours, frequency), OD-W7-12 to 15 (messaging counsel and provider), OD-W7-21 (homeowner analytics), OD-ENG-001-01 (the feedback questions), FD-09, FD-12, FD-13, FD-14 statement 1, FD-16, HOME6-F2, OD-0012-3, the Wave 8 corrections W8-C9 and W8-C10 and OD-W8-03, OD-W8-04, OD-W8-22, OD-W8-28 (Wave 8, proposed).

## 2. Register

### (a) Founder, governance and commercial decisions

### OD-W9-01 Approve the package, catalog corrections W9-C1 to W9-C13 and the specification amendments (owner; governance; ask)

- **Question.** May the 15 Wave 9 rows carry the real dependencies of outline section 2; may the proposed rows FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007 and, with OD-W9-09, FIX-ENG-008 be added; may FIX-MGMT-009 move to Wave 10 (W9-C8) and FIX-MGMT-008 follow OD-W9-19 (W9-C9); may the exit gate be read as W9-C11 proposes; and may the specifications be amended at planning (outline section 9)?
- **Why.** The catalog's column lists `-` or only the domain's own foundation for every row (outline G-1); no row builds the flag store, the AI version commands or the promotional delivery path (G-2 to G-4); the partner screen sits on Wave 10's domain (G-6).
- **Blocks.** Opening the wave; FIX-GROW-001.
- **Options.** (A) Approve W9-C1 to W9-C13 as proposed, amendments as dated notes with wording closed at planning. (B) Approve the dependency corrections (W9-C1 to W9-C3), W9-C8, W9-C11, W9-C12 and the two rows that need no product decision (W9-C4, W9-C5); decide W9-C6, W9-C7 and W9-C9 with OD-W9-03, OD-W9-09 and OD-W9-19. (C) Keep the catalog and treat the outline as advisory: the screens would then have to build server code inside a client row.
- **Engineering recommendation.** A if the founder answers questions 3, 7 and 11 in the same round; otherwise B.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; the proposed rows are unmet tokens, so FIX-MGMT-006, FIX-MGMT-007, FIX-GROW-004 Part B and FIX-VS-011 cannot start; no specification is amended.

### OD-W9-02 Start timing: may Wave 9 begin beside Waves 5 to 8 (owner; sequence; adopt; precedent OD-W7-02)

- **Question.** Group 1 of outline section 5 (Growth and Intelligence foundations, and the proposed FIX-PLAT-010 and FIX-DIAG-011) depends on nothing unmerged. May it start once the round approves the package, beside the running waves, or does Wave 9 wait for the Wave 8 exit?
- **Why.** "A later wave may start early only when its dependencies are satisfied and the architecture is stable" (progress report section 5).
- **Blocks.** When FIX-GROW-001 may start.
- **Options.** (A) Start group 1 now inside the three-in-implementation limit, earlier waves taking priority when both are ready. (B) Start only FIX-GROW-001 to 003 and FIX-INT-001 to 003 (no consumers, no routes in use). (C) Wait for the Wave 8 exit.
- **Engineering recommendation.** A: disjoint packages (`domains/growth`, `domains/intelligence`, `platform/feature-flags`, `domains/diagnosis-ai`) and no external effect until the slice.
- **Placeholder until decided (fails closed).** C.

### OD-W9-03 Marketing in the pilot: whether, to whom and through which channels (founder with counsel; legal, privacy; ask)

- **Question.** Does Fixora send promotional or lifecycle messages to homeowners in the pilot at all? If so, only to people who granted the marketing consent (FD-14 statement 1), and through which channels: in-app only, or in-app and email (round 19 rules out SMS and push)?
- **Why.** The messaging annex states that nothing in Wave 7 sends a marketing message and the marketing consent "stays unused" (`counsel-annex-messaging-2026-11.md`, point 3); counsel's marketing-contact item is unanswered (H-15). Email needs FIX-ENG-006 and FIX-ID-008 (Wave 7, READY) and the provider (OD-W7-15).
- **Blocks.** FIX-VS-011 Part 2 with real people; switching on the proposed FIX-ENG-007. Not the domain foundation.
- **Options.** (A) No marketing to real people in Wave 9: the chain is built and proved with synthetic homeowners in test mode only. (B) In-app promotional notices only, to consented homeowners, after counsel answers. (C) In-app and email to consented homeowners, after counsel answers and with the provider's marketing terms checked.
- **Engineering recommendation.** Build for C, switch on nothing until counsel answers; A stands meanwhile. No volume or spend figure is proposed.
- **Placeholder until decided (fails closed).** A: no promotional notice or email reaches a real person; only test addresses in the provider's test mode.

### OD-W9-04 The first campaign (founder; product; ask)

- **Question.** Which campaign does FIX-VS-011 prove: (i) a seasonal maintenance reminder to homeowners in the open service region with a property on file, scheduled by staff; (ii) re-engagement of a homeowner who received a diagnosis result and did not book, after a founder-named wait; (iii) a post-job message after `WORK_COMPLETED` (for example a referral ask if OD-W9-09 allows); (iv) a capacity campaign when a technician has open time nearby?
- **Why.** Growth's maintenance and warranty triggers have no producer (outline G-8; FD-13 "show dates" with no computed state; OD-W7-05 open). Capacity campaigns must respect "economics rules" (Growth invariant 6) that depend on FD-12 (OPEN). Deferred-diagnosis re-engagement needs a wait period and touches a sensitive moment (holistic addendum F: "more relevant over time, not simply more frequent").
- **Blocks.** FIX-VS-011; which Growth consumers FIX-GROW-004 must build first.
- **Options.** As (i) to (iv).
- **Engineering recommendation.** (i): it needs no unbuilt producer, no economics rule and no founder wait period (staff pick the date per run). (ii) next if the founder names the wait. (iv) is not recommended before FD-12.
- **Placeholder until decided (fails closed).** No campaign type is enabled; `ValidateCampaign` refuses every campaign with a stable "campaign type undecided" code.

### OD-W9-05 Promotional frequency and quiet hours (founder; founder value; ask; links OD-W7-10)

- **Question.** At most how many promotional messages may one household receive per period, per channel or in total; is there a minimum gap after a service visit or a complaint; and in which hours (and time zone) may nothing be sent?
- **Why.** "Promotional delivery MUST recheck applicable consent, preference, suppression, and frequency policy immediately before delivery" (Constitution section 24); no source sets a value; OD-W7-10 ("no external message without a quiet-hours configuration") is open. Holistic addendum U asks to suppress customers with a low rating, complaint, open claim or unresolved problem.
- **Blocks.** Any real send (FIX-VS-011 Part 2, FIX-ENG-007 switched on).
- **Options.** (A) A founder-named cap per period and a founder-named quiet window, held as a versioned Trust & Risk policy (outline A-7). (B) A plus a founder-named gap after any service visit, complaint or open claim. (C) One message per campaign and no repeat campaigns in the pilot, with a person approving each run.
- **Engineering recommendation.** B's shape as a policy, with every value the founder's; C is an acceptable pilot interim. No number is proposed.
- **Placeholder until decided (fails closed).** The frequency policy has no active version, so every recipient is `SUPPRESSED` with reason "frequency policy undecided"; quiet hours unset means no send.

### OD-W9-06 Who builds, approves and sends a campaign (owner; product mechanics; adopt, except a new role)

- **Question.** Which staff may draft a campaign, who approves it before it is scheduled, and must the approver be a different person?
- **Why.** No staff role exists for campaigns (ADR-0012 classes such administrators as "permission sets held by staff roles, not roles"; OD-0012-3 is open at FIX-MGMT-001). The Management specification requires separating "draft, validation, approval, activation, and rollback" (section 3). The policy engine's second-person rule (ADR-0010; ADR-0012 R12) is the precedent.
- **Blocks.** FIX-GROW-002 planned for build.
- **Options.** (A) Permissions `campaign.draft`, `campaign.approve`, `campaign.run` held by `platform_admin` (and `market_admin` once Wave 8 seeds it); the approver differs from the drafter in Staging and Production, as R12. (B) A new `growth_admin` role (ADR-0012 amendment). (C) Only `platform_admin`, no second person.
- **Engineering recommendation.** A (adopted unless the founder objects); B only if the founder wants growth staff without platform authority, which is an ADR-0012 amendment the founder accepts separately.
- **Placeholder until decided (fails closed).** No permission is seeded; every Growth staff route refuses.

### OD-W9-07 Which facts may decide an audience (founder with counsel; privacy; ask)

- **Question.** Which attributes may an audience or segment use: open service region and ZIP; property on file; equipment type or age; a past diagnosis or its category; past service; household role?
- **Why.** "Segmentation must avoid inappropriate sensitive targeting; preserve consent and suppression evidence" (`10-growth.md` section 18). A segment built on a safety-related diagnosis or a recent repair can read as surveillance and raises consumer-protection questions for counsel.
- **Blocks.** FIX-GROW-002 (`CreateSegment`, `EvaluateRecipient`).
- **Options.** (A) A closed allowlist: marketing consent, communication preference, open service region, a property on file, equipment type as the homeowner or technician recorded it. (B) A plus past completed service by trade. (C) B plus diagnosis outcomes (counsel essential).
- **Engineering recommendation.** A for the pilot; B when the founder names a reason. C not recommended before counsel. The allowlist is a closed vocabulary in code reviewed by the founder, never free-form queries.
- **Placeholder until decided (fails closed).** A segment may use only marketing consent, communication preference and open service region; anything else is refused.

### OD-W9-08 Offers and promotions with money (founder; money; ask)

- **Question.** May a campaign carry a discount, a credit, a free inspection or any other monetary benefit; who funds it (Fixora or the contractor); and how is it applied to a payment?
- **Why.** `Offer` and `Promotion` are Growth entities (`10-growth.md` section 3) with no state machine and no Commerce counterpart (the Commerce specification names no discount or credit). The fee shape (FD-12) is "a percentage deducted from the contractor's share" (round 18, as the progress report's register records it, section 2); a funded discount changes it. Constitution section 33 lists "membership pricing/benefits" and "take rate" as unresolved.
- **Blocks.** Whether FIX-GROW-001 creates `offers` and `promotions` with any value column.
- **Options.** (A) Information-only campaigns in Wave 9: no monetary offer; `Offer` holds a description and a link only, or is not built. (B) A founder-funded fixed benefit, applied by a person through Commerce (needs a Commerce row). (C) Defer offers entirely.
- **Engineering recommendation.** A. No amount is proposed.
- **Placeholder until decided (fails closed).** No offer or promotion table holds an amount; `CreateOffer` is not built.

### OD-W9-09 Referrals and rewards (founder; money, privacy; ask; round 19 "Referrals move to Wave 9 with Growth")

- **Question.** Does Wave 9 build homeowner referrals (a homeowner shares a link or code with a neighbour), technician referrals (holistic addendum Q), both or neither; and is there any reward?
- **Why.** `Referral` (`CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED`) is Engagement's and attribution is Growth's (outline G-5). A reward is commercial. Fixora contacting the invitee would be a message to a person who never consented; a link the homeowner shares themselves is not.
- **Blocks.** Whether the proposed FIX-ENG-008 exists.
- **Options.** (A) Homeowner referral link with no reward: the homeowner shares it themselves, Fixora sends nothing to the invitee, a sign-up through the link is attributed; technician referrals deferred. (B) A plus a founder-named reward on a founder-named qualifying event (for example a completed paid job). (C) Defer referrals past Wave 9.
- **Engineering recommendation.** A if the founder wants referrals in the pilot; C otherwise. No reward is proposed.
- **Placeholder until decided (fails closed).** C: no referral table, command, route or link exists.

### OD-W9-10 Attribution and how a campaign is judged (founder; founder value; ask)

- **Question.** What counts as a conversion (a service request, a booking, a completed job), within how many days of a send, and which of the Phase J measures (incremental completed work, satisfaction, route density, contribution) the founder wants reported?
- **Why.** "Attribution is derived and never mutates transactional truth" (Growth invariant 5); roadmap Phase J's exit gate names four measures (outline G-12); no window exists in any source.
- **Blocks.** FIX-VS-011's conversion step; `AttributionProjection`.
- **Options.** (A) Record conversions as facts (the send, and later service requests and completed jobs by the same household with their event references) and compute no attribution until a window is named. (B) A plus attribution within a founder-named window to the last campaign sent. (C) B plus a held-out comparison group (needs OD-W9-11).
- **Engineering recommendation.** A now, B when the founder names the window. Satisfaction and contribution are not reportable until the feedback questions (OD-ENG-001-01) and FD-12 are decided.
- **Placeholder until decided (fails closed).** A: facts only, no "converted" claim, `RecordCampaignConversion` records the fact without an attribution window.

### OD-W9-11 Experiments on real people (owner; product mechanics; adopt)

- **Question.** Does Wave 9 run any experiment (A/B variants of a campaign or a screen) on real homeowners?
- **Why.** Intelligence owns deterministic assignment (invariant 4) and Growth owns `ExperimentVariant` (outline A-4); a variant shown to real people with promotional content inherits every OD-W9-03 and OD-W9-22 constraint.
- **Blocks.** Whether FIX-INT-001 creates `experiments` and `experiment_assignments` and FIX-GROW-001 `experiment_variants`.
- **Options.** (A) Build deterministic assignment and prove it in tests; run no live experiment; each live experiment later needs the founder's approval. (B) Allow one founder-approved experiment on a campaign. (C) Build nothing for experiments.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** No experiment can reach `RUNNING`.

### OD-W9-12 Where analytics live (owner; product mechanics, no vendor; adopt)

- **Question.** Are Wave 9 analytics PostgreSQL projections in the `intelligence` schema, or a warehouse or analytics vendor?
- **Why.** Day-4 section 30.1, early stage: "PostgreSQL projections, event-derived operational metrics, simple reporting"; a warehouse is "growth stage" and "final warehouse/search/workflow providers" are unresolved (Constitution section 33); a new database technology needs an ADR (section 31). OD-W7-21 kept homeowner client analytics on the observability abstraction with no vendor.
- **Blocks.** FIX-INT-001 and 002.
- **Options.** (A) PostgreSQL projections only, rebuildable from the outbox history and the domains' read APIs; no vendor; client analytics stay on FIX-OBS-002. (B) A plus an export to a warehouse later by ADR. (C) Choose a vendor now (vendor, spend).
- **Engineering recommendation.** A (adopted unless the founder objects). C is not recommended and would be an ask.
- **Placeholder until decided (fails closed).** A.

### OD-W9-13 The initial metric list (owner; product mechanics; adopt; values only)

- **Question.** Which metrics does Intelligence define first?
- **Why.** "Metric definitions are versioned" (invariant 3). Sources name candidates: the business health metrics of the Initial Deployment Specification section 48 (cases stuck, AI failure rate, human review rate, safety escalations, requests waiting, no-technician count, offer acceptance rate, scope-change age, notification critical failures) and the business plan's "acceptance, booking conversion, repeat rate, referral rate" (`docs/01-business/master-business-plan.md`); FIX-OBS-003 already exposes workflow health.
- **Blocks.** FIX-INT-002 (`DefineMetric`).
- **Options.** (A) A short list drawn from those sources whose inputs are registered events, with no target, band or colour (FD-16 is Wave 11). (B) A plus founder-named business metrics (GMV, contribution) once Commerce is live. (C) Founder writes the list.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** No metric is defined; dashboards show nothing.

### OD-W9-14 AI evaluation data and consent (founder with counsel; privacy; ask)

- **Question.** May Intelligence compare the AI's preliminary answer with the human review, the technician's finding and the final outcome for every case, or only for cases whose homeowner granted the "AI training and evaluation use" consent; and may any media or transcript be copied into the evaluation dataset?
- **Why.** FD-14 statement 1 makes AI training and evaluation use a separate consent; Day-4 section 19.1 describes the loop; Intelligence invariant 5 keeps the stages separable; ADR-0016 keeps the provider from training on customer data.
- **Blocks.** FIX-INT-004 (`EvaluateModels`), FIX-MGMT-007's evaluation evidence.
- **Options.** (A) Consented cases only; structured fields only (classification, confidence, reviewer decision, technician finding codes, outcome), no media, no transcript, no free text; a withdrawal removes the case from future evaluations. (B) Aggregate counts over all cases with no per-case record, plus A for per-case records. (C) All cases (counsel essential).
- **Engineering recommendation.** A; B only if counsel confirms aggregate counts are not an "evaluation use".
- **Placeholder until decided (fails closed).** No evaluation record is created.

### OD-W9-15 Minimum group size for counts and density (founder with counsel; privacy; ask; HOME6-F2)

- **Question.** Below what number of households or homes must a count, rate, density or map cell be hidden on a staff dashboard?
- **Why.** The pilot zone is two ZIPs and six communities (FD-01 F-4); small cells can identify a household. HOME6-F2 left the question open.
- **Blocks.** FIX-INT-002 (`GetGeoDensity`, `GetDashboardProjection`) and FIX-MGMT-011 if it moves here.
- **Options.** (A) A founder-named minimum; smaller groups show "fewer than N". (B) No geographic breakdown below the service region in the pilot. (C) No minimum (not recommended).
- **Engineering recommendation.** B now; A when the founder names N. No number is proposed.
- **Placeholder until decided (fails closed).** B: counts only per service region or market, never per ZIP, community or cell.

### OD-W9-16 Forecasts and geospatial cells (owner; product mechanics; adopt)

- **Question.** Does Wave 9 build demand and supply forecasts and geospatial cells?
- **Why.** Roadmap Phase L: "Activate only after useful operational data exists"; the pilot has little history.
- **Blocks.** Whether FIX-INT-001 creates `demand_forecasts`, `supply_forecasts`, `geospatial_cells`.
- **Options.** (A) Not in Wave 9; the tables and commands wait. (B) Tables and the state machine only, no generation job. (C) Build forecasts.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** A.

### OD-W9-17 AI rollout authority and mechanics (founder; vendor, spend; ask)

- **Question.** Who may register a new prompt, rule or model version and switch the live analysis to it; must evaluation evidence (OD-W9-14) be attached; may a rollout be staged by market or percentage; and does a change of model version inside the chosen provider need the founder's approval?
- **Why.** ADR-0016 names one provider and model and the $50 monthly AI ceiling; today the version ids are environment variables on the AI worker (outline section 2.1). The Management journey: "Use case -> model/prompt version -> evaluation evidence -> staged rollout -> monitor -> rollback/expand". A different provider is a vendor decision; a different model can change cost.
- **Blocks.** Proposed FIX-DIAG-011; FIX-MGMT-007.
- **Options.** (A) Prompt and rule versions: `platform_admin` with a second person and evaluation evidence attached; model versions: also the founder's recorded approval (an ADR-0016 note); one version live per environment, no percentage rollout in the pilot; rollback is a new governed change. (B) A with market or percentage staging. (C) Staff may change any version without the founder.
- **Engineering recommendation.** A. A provider change stays a founder decision with its own ADR.
- **Placeholder until decided (fails closed).** No rollout command exists; the active versions stay the environment variables set at activation, `DIAGNOSIS_AI_PROVIDER=none` the default.

### OD-W9-18 Feature flag administration mechanics (owner; product mechanics; adopt)

- **Question.** Who may change a flag; must a second person approve in Staging and Production; is a flag change audited and announced; which targeting is offered?
- **Why.** FIX-PLAT-007 F-8 ("no approval or audit step"), F-9 (no event), F-10 (route name); D-3 fixed the targeting to environment, market, trade, cohort and percentage (`docs/implementation/FIX-PLAT-007-plan.md`). Flags must not replace authorization, consent or safety (Constitution section 13).
- **Blocks.** Proposed FIX-PLAT-010; FIX-MGMT-006.
- **Options.** (A) `platform_admin` only; a second person in Staging and Production; every change an audit row with reason and expected version; rollback restores the previous state as a new version; no canonical event (an audit row suffices). (B) A plus a canonical `FEATURE_FLAG_CHANGED` event. (C) One person, no second approval.
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** No write path; every flag resolves off.

### OD-W9-19 Pricing and configuration administration scope (founder; money; ask)

- **Question.** What should FIX-MGMT-008 administer, given that no price list exists (technicians price each job, round 21), the fee percentage is FD-12 (OPEN) and money policy values are entered as policy versions?
- **Why.** Outline G-7; no pricing route exists in the API specification.
- **Blocks.** FIX-MGMT-008.
- **Options.** (A) Move the row out of Wave 9 until a price list, membership or other pricing configuration is decided (W9-C9); fee and money values stay policy versions on the Wave 8 policy screens. (B) Keep it as a read-only view of the Commerce policy versions (duplicates FIX-MGMT-004). (C) Define a configuration store for non-policy operational values now (a new platform row and ADR-level decision).
- **Engineering recommendation.** A. No price or fee is proposed.
- **Placeholder until decided (fails closed).** The row stays in the sequence and cannot be planned for build; no pricing route or screen exists.

### OD-W9-20 AI-written campaign content (owner; product mechanics; adopt)

- **Question.** May an AI model draft campaign text?
- **Why.** "LLM-generated content may assist messaging but cannot independently determine legal/operational contact eligibility" (Growth invariant 3; Constitution section 24). Drafting adds a new AI use and cost.
- **Options.** (A) No AI-written content in Wave 9; staff write templates under counsel-approved wording. (B) AI suggestions a person must edit and approve (a new AI use under ADR-0016's terms).
- **Engineering recommendation.** A (adopted unless the founder objects).
- **Placeholder until decided (fails closed).** A.

### (b) Counsel and vendor decisions

### OD-W9-21 Retention and deletion of growth and intelligence records (counsel with founder; legal, privacy; ask; precedent OD-W7-14)

- **Question.** How long are campaign recipients, send requests, suppression evidence, attribution facts, projections and evaluation records kept, and how does an erasure (ADR-0017) reach them?
- **Why.** "Retention durations" are unresolved (Constitution section 33); FD-14 F-4 left other classes open; suppression evidence must outlive a send for consent proof.
- **Blocks.** No build: each table registers a deferred class (FIX-DATA-007 retention registry) and joins the erasure fan-out.
- **Options.** (A) Ask counsel in the OD-W9-22 annex; meanwhile deferred classes and erasure of person-linked rows on `USER_DELETION_DUE`. (B) Founder names periods now, counsel confirms.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts.

### OD-W9-22 The counsel marketing-and-analytics annex (founder sends; legal; ask)

- **Question.** Send counsel a short annex now on: promotional email content and opt-out timing (the messaging annex's M-2 asks it for transactional mail); whether in-app promotional notices are marketing; record-keeping of marketing consent; sensitive targeting (OD-W9-07); referrals (OD-W9-09); AI evaluation use (OD-W9-14); small-group display (OD-W9-15); retention (OD-W9-21)?
- **Why.** Counsel's answers gate every real send (outline risks). The messaging annex is drafted but not sent (`counsel-annex-messaging-2026-11.md` header); the two could go together.
- **Blocks.** Any real send; FIX-VS-011 Part 2 beyond test mode.
- **Options.** (A) Engineering drafts the annex now; the founder sends it with the messaging annex. (B) Wait until Wave 9 is built. (C) No counsel; marketing stays off.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** No promotional message reaches a real person.

### OD-W9-23 Marketing email provider and spend (founder; vendor, spend; ask)

- **Question.** Should promotional email go through the transactional provider the founder picks for Wave 7 (OD-W7-15), on a separate stream or sending identity, or through a different provider; and is any added monthly cost acceptable?
- **Why.** Mixing marketing and transactional traffic can harm the delivery of service messages; providers price and contract marketing differently; today's monitored budgets are hosting, CI and AI (progress report section 1; ADR-0016), none for messaging.
- **Blocks.** FIX-ENG-007 switched on for email.
- **Options.** (A) The Wave 7 provider, a separate marketing stream and sending subdomain, cost reported on the progress report. (B) A separate marketing provider (a vendor evidence table and ADR). (C) In-app only, no marketing email (OD-W9-03 B).
- **Engineering recommendation.** A once OD-W7-15 is picked, if its terms allow marketing; no figure is proposed. The apex domain's mail setup must not change.
- **Placeholder until decided (fails closed).** No promotional email channel is configured.

### (c) Product mechanics (adopted unless the founder objects)

### OD-W9-24 Campaign and analytics failure fallback before Operations (owner; process; adopt; precedent OD-W7-19)

- **Options.** (A) Once FIX-OPS-002 (Wave 8) is merged, a failure that needs a person opens or links an `OpsCase`; before that, an audit row and a named engineer's check through the audited staff script, as OD-W7-19. (B) Wait for Operations.
- **Engineering recommendation.** A. **Placeholder:** a campaign run that fails stops (`PAUSED`), sends nothing more, and records an audit row.

### OD-W9-25 Management analytics and accessibility on the Wave 9 screens (owner; product mechanics; adopt; precedent OD-W7-21 and Wave 8 OD-W8-26)

- **Options.** (A) The section 15 administrative events (`flag_changed`, `ai_rollout_started/expanded/rolled_back`, ...) with actor and action accountability through FIX-OBS-002, no vendor; WCAG 2.2 AA gates per screen. (B) Defer analytics.
- **Engineering recommendation.** A. **Placeholder:** no analytics event is emitted.

### OD-W9-26 Lifecycle state vocabulary (owner; product mechanics; adopt)

- **Question.** Which lifecycle states does `LifecycleState` hold?
- **Why.** The holistic addendum V lists "Visitor -> Registered -> Property Created -> First Diagnosis -> ..."; Growth owns `UpdateLifecycleState` and `LIFECYCLE_STATE_CHANGED`.
- **Options.** (A) Only states derivable from registered events (registered, property created, first diagnosis, first service request, first completed job), recomputed by `LifecycleRecalculation`, never a score. (B) The full addendum list.
- **Engineering recommendation.** A. **Placeholder:** no lifecycle state is recorded.

## 3. Carried from earlier registers (references only; each stays open where it is)

- OD-W7-05 (maintenance source) and FD-13 (option A decided, no computed state): no maintenance-due or warranty-expiring trigger exists (outline G-8).
- OD-W7-10 (reminders, quiet hours, frequency): links OD-W9-05.
- OD-W7-12 to 14 (messaging counsel) and OD-W7-15 (email provider): gate FIX-ENG-006 and therefore any email in Wave 9.
- OD-W7-21 (homeowner analytics, non-personal, no vendor): unchanged by Wave 9.
- OD-ENG-001-01 (the feedback questions): `REVIEW_SUBMITTED` has no producer; satisfaction is not measurable.
- FD-09 (quality thresholds), FD-12 (take rate), FD-16 (Day-100 to 300 thresholds): no Wave 9 row computes a score, a contribution or a target.
- FD-14 statement 1 (marketing and AI training consents): the basis of OD-W9-03 and OD-W9-14.
- HOME6-F2 (minimum cell size): OD-W9-15.
- OD-0012-3 (a distinct `management` role): decided at FIX-MGMT-001 (Wave 8); OD-W9-06 follows it.
- Wave 8, proposed: W8-C9 and W8-C10 (FIX-MGMT-010 and 011 move here), OD-W8-03 (staff roles), OD-W8-04 (second-person authorization), OD-W8-22 (rollback), OD-W8-28 (the shared staff shell and backend-for-frontend).

## 4. Questions engineering cannot answer from the sources

- Whether the founder meant "Growth" in Wave 9 to include any real send during the pilot, or only the capability (OD-W9-03).
- Whether the founder still wants referrals now that round 19 moved them here (OD-W9-09).
- Whether "pricing administration" was meant for a price list Fixora does not have (OD-W9-19).
- Whether a change of model version within Anthropic is a vendor decision for the founder or an operational one for staff (OD-W9-17).
