# Counsel Annex: Marketing, Referrals, Analytics and AI Evaluation (Texas)

| Record | |
| --- | --- |
| Prepared | 2026-11-28 (first draft; founder round 27 of 2026-11-28, register OD-W9-22 and OD-W9-21) |
| For | The founder's outside counsel (Texas; supplements the Counsel Brief of 2026-11-02/08, the Licensing Annex of 2026-11-08 and the Messaging Annex of 2026-11-24, with which it is to be sent) |
| From | Fixora engineering, for the founder |
| Purpose | Eight questions about the promotional messages, referral links, audience selection, staff analytics and AI evaluation records Fixora is building in its Wave 9, and how long these records are kept |
| Status | **DRAFT, not sent.** The owner sends it together with the messaging annex; after review it moves beside that annex in `docs/01-business/founder-decisions/`. Questions only. Nothing here is a legal conclusion. The options listed are the business and engineering options recorded in Fixora's documents, not legal advice. Fixora's systems fail closed on every question until it is answered. |

## Context in six lines

1. Fixora is a home-services marketplace launching in Fort Bend County, Texas (Richmond-area pilot, ZIP codes 77406 and 77407, a cluster of six communities). Wave 9 builds the capability to run lifecycle campaigns, staff analytics and AI evaluation. No real person has an account yet; every account is a test account.
2. **Marketing is built, not switched on.** On 2026-11-28 the founder chose to build promotional messages for **in-app notices and email only** (no text messages, no phone push), **information only** (no discount, credit, free inspection or other monetary benefit), and **only to homeowners who granted the separate, withdrawable marketing consent** (FD-14 statement 1). Nothing promotional reaches a real person until counsel answers this annex and the messaging annex and the founder picks an email provider; none is chosen.
3. **The first campaign** is a seasonal maintenance reminder whose date staff pick. Frequency limits, quiet hours and how a campaign's effect is judged are not yet decided by the founder; until they are, every recipient is suppressed.
4. **Referrals.** A homeowner may share a referral link themselves. Fixora never messages the neighbour and never tells the referrer who joined. No reward exists; a reward would be a later founder decision.
5. **Consents in place today.** Five separate consents (media capture, audio narration, AI training and evaluation use, marketing, waitlist) and communication preferences; withdrawing marketing consent switches off every marketing channel at once (counsel brief, citing FIX-ID-003 invariant 4).
6. **Staff analytics** are counts and rates computed inside Fixora's own database from its own records; no analytics vendor, no warehouse, no advertising network, no sale or sharing of data.

## The eight questions

### MA-1. Promotional email: content and opt-out (register OD-W9-03, OD-W9-22; extends messaging annex M-2)

The messaging annex asks these points for transactional email. For promotional email to a homeowner who granted the marketing consent:

1. What must each promotional email contain (sender identification, a physical address, a clear statement that it is promotional, an unsubscribe link) under federal and Texas rules?
2. How quickly must an unsubscribe take effect, and may the unsubscribe link lead to a preferences page rather than a single-click stop?
3. Is the separate marketing consent Fixora already records sufficient, or is more needed (for example a confirmed opt-in)?
4. Must promotional and transactional email come from different sending identities or streams?
5. Do any limits on the time of day, frequency or content of promotional email apply (the founder will set Fixora's own limits separately)?

**What Fixora does today.** No promotional email channel exists; every recipient would be suppressed; only test addresses in the provider's test mode are used.

### MA-2. In-app promotional notices (register OD-W9-03)

1. Is an in-app notice about Fixora's own services, shown inside the app to a signed-in homeowner who granted the marketing consent, a marketing communication for legal purposes?
2. If so, which of the MA-1 obligations (identification, opt-out, timing) apply to it, and is the in-app preference switch an adequate opt-out?
3. May an in-app promotional notice be shown to a household member who did not grant the marketing consent but shares the property with one who did?

**What Fixora does today.** No in-app promotional notice is shown to a real person.

### MA-3. Records of marketing consent and suppression (register OD-W9-03, OD-W9-21)

1. What must Fixora record to prove a marketing consent (time, wording shown, channel, version of the notice) and its withdrawal?
2. How long must consent, withdrawal and suppression evidence be kept, including after a campaign ends and after the account is deleted?
3. May a suppression ("never send marketing to this person or address") outlive the account, for example as a one-way hash, so a deleted person is never contacted again?

**What Fixora does today.** Consents and withdrawals are recorded with their time; every Growth record would be kept under a deferred retention class and never purged automatically.

### MA-4. Which home facts may choose who receives a campaign (register OD-W9-07; purpose limitation)

The founder chose a closed list of facts a campaign audience may use: **open service region, marketing consent, communication preference, equipment type, and past service** (the trade of a completed job). Equipment type is recorded by the homeowner or a technician to serve the home, and past service is recorded to run and document a job.

1. May Fixora use equipment type, recorded to serve the home, to choose recipients of a promotional message (purpose limitation)? If so, under what notice or consent?
2. The same question for past service (for example, "homeowners who had a water-heater job")? Can past service reveal a household's circumstances in a way that makes it sensitive?
3. Must the privacy notice name these uses specifically?
4. Are there categories Fixora must never use to target, beyond those already excluded (Fixora does not use diagnosis outcomes, safety findings or any AI output to choose recipients)?

**What Fixora does today.** The list is built, but equipment type and past service are refused until counsel answers; only service region, consent and preference may choose recipients.

### MA-5. Referral links (register OD-W9-09)

1. A homeowner shares a link themselves; when a neighbour signs up through it, Fixora records the link as the source of the sign-up. Is any notice or consent needed from the referrer, from the neighbour, or from both?
2. Fixora never tells the referrer who joined. Is recording the link-to-sign-up connection itself personal data about the neighbour that needs disclosure in the privacy notice?
3. If the founder later adds a reward (not decided), what rules on referral rewards, endorsements or disclosure would then apply, so that the design does not have to change?
4. Must Fixora say anything to the referrer about how they share the link (for example, not to send it in bulk)?

**What Fixora does today.** No referral link exists for a real person; no reward is built.

### MA-6. AI evaluation records and withdrawal (register OD-W9-14)

Fixora compares the AI's preliminary answer with the human reviewer's decision, the technician's finding and the final outcome, **only for homeowners who granted the separate "AI training and evaluation use" consent**, using **structured fields only** (classifications, confidence, reviewer decision, finding codes, outcome), **no photos, video, audio, transcript or free text**. The AI provider does not train on customer data (ADR-0016).

1. Is this comparison an "evaluation use" that the consent covers, and is the consent's wording adequate for it?
2. When a homeowner withdraws the consent, the founder would like to **keep their existing evaluation records de-identified** (with no link to the home, the person or the case), so past results stay comparable. Is that permitted, and what must "de-identified" mean for these records to no longer be personal data?
3. Should consent be judged at the time the case was analysed or at the time the evaluation record is computed?
4. Must the privacy notice say anything specific about evaluation records?

**What Fixora does today.** No evaluation record exists. Once built and until counsel answers question 2, a withdrawal **deletes** the person's evaluation records, and consent is checked at the time the record is computed.

### MA-7. Small groups on staff dashboards (register OD-W9-15)

The pilot covers two ZIP codes and six communities, so a count of homes or households for a small area, or a rate over a few homes, could point to one household.

1. Is there a legal or regulatory threshold below which Fixora should not show a count, rate or density to its own staff (the founder will name Fixora's own minimum separately)?
2. Does the answer differ for staff-only screens versus anything shown outside Fixora (nothing is shown outside Fixora today)?

**What Fixora does today.** No count, rate or density is shown at any level until the founder names a minimum.

### MA-8. Retention and deletion of these records (register OD-W9-21; FD-14 follow-up F-4)

Records involved: campaigns and their versions; the list of recipients of each run with the reason each was eligible or suppressed; send requests; suppression evidence; conversion facts (a later service request or completed job by the same household); referral links and their state; staff analytics projections; AI evaluation records.

1. Minimum and maximum retention for each record type, if any.
2. On account deletion (counsel approved the deletion approach in round 14), which of these must be erased, and which may be kept in de-identified form (for example counts that no longer identify anyone)?
3. Does any of these records need a legal-hold exception?

**What Fixora does today.** Every one of these records is kept under a deferred retention class, never purged by a job, and deleted only through the account-erasure path (ADR-0017); counts that no longer identify anyone are kept.

## What Fixora asks counsel to return

1. For MA-1 to MA-3: the content, opt-out, consent-record and timing requirements for promotional email and in-app promotional notices.
2. For MA-4: whether equipment type and past service may choose recipients, and under what notice or consent.
3. For MA-5: the notice and consent requirements for referral links, and the rules a later reward would bring.
4. For MA-6: whether the evaluation use is covered, whether de-identified records may survive a withdrawal, and when consent is judged.
5. For MA-7: any threshold for small-group display.
6. For MA-8: a retention table for the eight record types and the deletion requirements.

Each answer is recorded as a founder decision or an amendment to FD-14, and the system's placeholders are replaced with the recorded values. Nothing promotional is switched on for real people until then.

## Sources

- `docs/execution/wave-9/founder-decisions-needed.md`: OD-W9-03, 04, 07, 09, 14, 15, 21, 22 and their round 27 records
- `docs/01-business/founder-decisions/founder-round-27.md` (on branch `docs/founder-round-23`)
- `docs/01-business/founder-decisions/counsel-annex-messaging-2026-11.md` (M-1, M-2, M-5)
- `docs/01-business/founder-decisions/counsel-brief-2026-11.md` (state-law item 5, marketing contact)
- `docs/01-business/founder-decisions/FD-14-retention-consent.md` (statement 1; follow-up F-4)
- `docs/01-business/founder-decisions/FD-01-launch-corridor.md` (F-4, the pilot ZIP codes and communities)
- `docs/04-domains/10-growth.md` (invariants, section 18), `docs/04-domains/12-intelligence.md` (invariant 5, section 18)
- `docs/adr/ADR-0016-ai-diagnosis-provider.md`, `docs/adr/ADR-0017-deletion-with-legal-holds.md`
