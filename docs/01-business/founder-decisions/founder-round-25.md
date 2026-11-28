# Founder Round 25: Wave 9 Opened; Build Marketing for In-App and Email, Switched On Only After Counsel; a Seasonal Reminder First; a Referral Link With No Reward Yet; a Second Person for Campaigns, AI Changes and Flags

| Record | |
| --- | --- |
| Date | 2026-11-28 (US Central) |
| Decided by | The owner (founder decision interview, round 25, held in chat as question rounds; eight answers) |
| Related | The Wave 9 planning package on PR #482, branch `docs/wave-9-opening` (not yet on `main`): `docs/execution/wave-9/outline.md`, `execution-sequence.md` and `founder-decisions-needed.md` (OD-W9-01 to OD-W9-26), the drafts in `docs/requirements/wave-9/` and the four proposed-row drafts FIX-PLAT-010, FIX-DIAG-011, FIX-ENG-007 and FIX-ENG-008, each cited here as "on PR #482"; the Wave 8 package of PR #447 (founder round 23; merged 2026-11-28); the Wave 10 package on PR #473 (founder round 24); FD-14 (statement 1, the marketing and the AI training and evaluation consents); ADR-0012; ADR-0016; ADR-0017; round 18 (OD-W6-08); round 19 (OD-W7-06, referrals to Wave 9); round 23 (OD-W8-04, the second-person list; OD-W8-11) |

The owner answered the Wave 9 round in chat on 2026-11-28. Rounds 23 and 24 recorded the Wave 8 and Wave 10 answers on 2026-11-27, so this is round 25. The round opens Wave 9. No send to a real person, no reward, no spend, no vendor and no counsel answer is approved; each answer below fixes the rule, not a number, and every value the register marks as the founder's or counsel's keeps its fail-closed placeholder. No money rule is added: OD-W6-08 (round 18) and round 23's money answer are unchanged.

## Wave 9 is open

- **OD-W9-01, approved in full (option A)**: the order, the lane split, the entry gates and corrections W9-C1 to W9-C13 of the outline on PR #482 (W9-C8 and W9-C10 were already decided by rounds 24 and 23). The four new rows are added: **FIX-PLAT-010** (the database-backed feature-flag store and its governed write path; owner `platform`; this reverses, for Wave 9, the owner's rule of 2026-11-02 "No database-backed feature-flag store in Wave 1"), **FIX-DIAG-011** (version registration and the AI rollout record; owner `diagnosis-ai`), **FIX-ENG-007** (promotional delivery from Growth; owner `engagement`) and **FIX-ENG-008** (referrals; owner `engagement`, added because OD-W9-09 brings referrals in). The Wave 8 package (round 23: FIX-MGMT-010 and 011 in, six new Wave 8 rows) merged on 2026-11-28 (PR #447), so `main` holds 248 rows, 17 in Wave 9; with this round's four rows Wave 9 holds **21** and the catalog **252**. Once the Wave 10 package (round 24: FIX-MGMT-009 out, FIX-ECO-006 added) and the Wave 11 package (round 26: FIX-PROD-008 added) merge, Wave 9 = 15 + 2 - 1 + 4 = **20** and the catalog 242 + 6 + 1 + 4 + 1 = **254**. The specification amendments (W9-C13) land as dated notes with wording closed at planning.
- **OD-W9-02, start now (option A)**: group 1 of the outline (the Growth and Intelligence foundations, FIX-PLAT-010 and FIX-DIAG-011) may start in a free lane, inside the shared slot limit the lead sessions run; **every earlier wave keeps priority** when both are ready.
- **OD-W9-19, pricing administration (option A)**: FIX-MGMT-008 stays in Wave 9, **held until a price list exists**; fee and money values stay policy versions on the Wave 8 policy screens. No price or fee is named.

## The founder's answers

- **OD-W9-03 with OD-W9-08, marketing in the pilot: option C, build for in-app and email.** The chain is built for in-app notices and email, **switched on only after counsel answers and an email provider is picked**, **information only** (no discount, credit, free inspection or any monetary benefit: OD-W9-08 option A, `Offer` holds no amount and `CreateOffer` carries no value) and **only to homeowners who granted the marketing consent** (FD-14 statement 1). Until counsel answers and the owner switches marketing on, no promotional notice or email reaches a real person; FIX-VS-011 Part 2 uses synthetic homeowners, test addresses and the provider's test mode. SMS and push stay out of Wave 9.
- **OD-W9-04, the first campaign: option (i), a seasonal maintenance reminder.** Staff pick the date per run; no new trigger and no wait period. The deferred-diagnosis follow-up, the post-job message and capacity campaigns are not enabled.
- **OD-W9-09, referrals: option B, a share link now, a reward later.** A homeowner shares a referral link themselves; **Fixora never messages the neighbour** and **never tells the referrer who joined** (`GetReferral` returns the referrer's own link and its state only, never a name, an address or who used it); a sign-up through the link is attributed. **No reward is built now**: a reward, its amount and its qualifying event are a money decision the owner makes later. Technician referrals are not built. **FIX-ENG-008 is added.**
- **OD-W9-07, which facts may decide an audience: the broader allowlist.** The closed allowlist is **built** with open service region, marketing consent, communication preference, **equipment type** and **past service**. **Equipment type and past service stay gated (fail-closed) until counsel answers the purpose-limitation question** in the marketing-and-analytics annex: until then a segment that uses either is refused, and only region, consent and preference may choose recipients. Diagnosis outcomes are not on the list.
- **OD-W9-15, the minimum group size: not named.** **No count, rate or density is shown at any level until the owner names the minimum**, as round 23 did for waitlist counts (OD-W8-11).
- **OD-W9-14, AI evaluation: option A, consenting homeowners only, no video or audio.** Only cases whose homeowner granted the "AI training and evaluation use" consent are evaluated, structured fields only, no media, no transcript. **On withdrawal the owner chose to keep the person's past records de-identified**; that needs counsel's yes (the annex asks it), so **until counsel answers, a withdrawal deletes the person's existing evaluation records** (fail-closed).
- **OD-W9-17, AI model versions: the owner personally approves each switch.** Every change of the live model version (within the chosen provider, ADR-0016) needs the owner's recorded approval; a provider change stays a founder decision with its own ADR.
- **Second person (OD-W9-06, OD-W9-17, OD-W9-18): a second staff member approves.** Round 23's list (policy version approval, staff role changes) is extended: **a campaign send**, **an AI prompt or rule change** and **a feature-flag change** each need approval by a second staff member, different from the proposer. A model-version switch needs the owner's approval as above.
- **OD-W9-22 with OD-W9-21, counsel: option A.** Engineering drafts a short **marketing-and-analytics counsel annex now**, to be sent by the owner together with the messaging annex: opt-out rules for promotional email, in-app promotions, consent records, which home facts may be used (purpose limitation for equipment type and past service), referral privacy, AI evaluation use and de-identified records after a withdrawal, small-group display, and how long these records are kept. Meanwhile every Growth and Intelligence table is a deferred retention class (OD-W9-21 A).

## Lead-adopted under the founder's standing delegation (2026-11-03), not founder decisions

The recommended option of each, as the register on PR #482 states it:

- **OD-W9-06 (who builds and sends), as corrected: A for the role.** The campaign permissions are held by `platform_admin` only; the operations-agent role of round 23 (`ops_agent`) holds no campaign, flag or AI permission; no new role. The second-person part is the founder's answer above.
- **OD-W9-11 (experiments): A.** Deterministic assignment built and proved in tests; no live experiment on real people; each live experiment later needs the founder's approval.
- **OD-W9-12 (where analytics live): A.** PostgreSQL projections in the `intelligence` schema, rebuildable from the outbox history and the domains' read APIs; no warehouse, no vendor.
- **OD-W9-13 (the initial metric list): A.** A short list drawn from the sources whose inputs are registered events, values only, no target, band or colour.
- **OD-W9-16 (forecasts and geospatial cells): A.** Not in Wave 9.
- **OD-W9-18 (flag mechanics): A, except the second person.** `platform_admin` only; every change an audit row with a reason and an expected version; rollback restores the previous state as a new version; no canonical event. The second person is the founder's answer above.
- **OD-W9-20 (AI-written campaign content): A.** None in Wave 9; staff write templates under counsel-approved wording.
- **OD-W9-24 (failure fallback before Operations): A.** Once FIX-OPS-002 is merged a failure that needs a person opens or links an `OpsCase`; before that an audit row and a named engineer's check through the audited staff script.
- **OD-W9-25 (Management analytics and accessibility): A.** The section 15 administrative events through FIX-OBS-002, no vendor; WCAG 2.2 AA gates per screen.
- **OD-W9-26 (lifecycle states): A.** Only states derivable from registered events, recomputed, never a score.

**Deferred, not asked (each placeholder fails closed):** OD-W9-05 (frequency and quiet hours: every recipient is suppressed until decided), OD-W9-10 (attribution: conversions are recorded as facts, no "converted" claim), OD-W9-23 (marketing email provider and spend: no promotional email channel exists). They are asked in the round that switches marketing on.

## What follows (engineering, no further decision)

1. The Wave 9 package on PR #482 records these answers: the register marks each question decided, adopted or deferred, the sequence becomes approved with the OD-W9-01 and OD-W9-02 gates lifted, and the drafts move from DRAFT to READY for planning with their gate lines following the answers.
2. The catalog change on PR #482 (W9-C1 to W9-C7: the real dependencies of the Wave 9 rows and the four new rows), and the four new rows' requirement files moved to `docs/requirements/wave-9/`. FIX-MGMT-009 is moved by PR #473 and FIX-MGMT-010 and 011 were moved by PR #447 (merged); this change does not touch those rows.
3. The marketing-and-analytics counsel annex, drafted by engineering on PR #482 (`docs/execution/wave-9/counsel-annex-draft.md`) for the owner to send with the messaging annex; it moves beside the messaging annex after review.
4. The first starts in a free lane, earlier waves keeping priority: FIX-GROW-001 alone first; then FIX-INT-001, FIX-PLAT-010 and FIX-DIAG-011 as slots free.
5. The Management screens wait for the Wave 8 shell (FIX-MGMT-001, 014) and, for real data, FIX-SEC-005; FIX-ENG-007 waits for FIX-ENG-006 and FIX-HO-017 (Wave 7).

## Not decided

- **Any real send.** Counsel's answers, the email provider (OD-W7-15, OD-W9-23), the frequency and quiet hours (OD-W9-05) and the owner's switch come first; until then nothing promotional reaches a real person.
- **The referral reward**: whether there is one, its amount and its qualifying event. A money decision the owner makes later; nothing is built for it now.
- **Counsel's purpose-limitation answer** on equipment type and past service. Until it is given, neither may choose a recipient.
- **The minimum group size** (OD-W9-15). Until it is named, no count, rate or density is shown at any level.
- **Counsel's yes to de-identified evaluation records after a withdrawal** (OD-W9-14 (i)). Until it is given, a withdrawal deletes the person's evaluation records. Whether consent is judged at capture or at evaluation time (OD-W9-14 (ii)) was not asked; the placeholder stands (checked at evaluation time, the stricter reading).
- **Whether the second-person rule also binds test-mode runs on Staging** with synthetic homeowners. Not asked; until it is, the stricter reading applies: every campaign send, AI prompt or rule change and flag change needs a second staff member in every environment.
- **The retention period** of campaign, recipient, suppression, attribution, projection, evaluation and referral records (OD-W9-21). Counsel and the owner name it; until then each is a deferred class, nothing is purged by a job, and erasure follows ADR-0017.
- **OD-W9-05, OD-W9-10 and OD-W9-23** (deferred, above).
- Carried, not reopened here: OD-W7-05 (the maintenance source), OD-W7-10 (quiet hours), OD-W7-12 to 15 (messaging counsel and provider), OD-ENG-001-01 (the feedback questions), OD-ID-008-01 (who verifies a contact address), FD-12, FD-16, round 23's money amount, and any wording for real people.

## What this round does not settle

No Wave 9 requirement has started. Approval does not approve any draft's body, switch marketing on for a real person, name a reward, a group size, a frequency or a retention period, choose a provider, authorise spend, or answer any counsel question. Each requirement needs its plan.
