# Counsel Annex: Messaging, Advisory Wording, Private Feedback and Retention (Texas)

| Record | |
| --- | --- |
| Prepared | 2026-11-24 (first draft; founder round 19 of 2026-11-23, register OD-W7-12 to OD-W7-14) |
| For | The founder's outside counsel (Texas; supplements the Counsel Brief of 2026-11-02/08 and the Licensing Annex of 2026-11-08) |
| From | Fixora engineering, for the founder |
| Purpose | Five questions about the messages Fixora will send homeowners, the wording around homeowner-entered warranty information, the private feedback homeowners give after a job, and how long these records are kept |
| Status | DRAFT, not yet sent. Questions only. Nothing here is a legal conclusion. The options listed are the business and engineering options recorded in Fixora's documents, not legal advice. Fixora's systems fail closed on every question until it is answered. |

## Context in five lines

1. Fixora is a home-services marketplace launching in Fort Bend County, Texas (Richmond-area pilot, ZIP codes 77406 and 77407). The current build phase (Wave 7) adds notifications, the homeowner's sign-off of completed work, a service history and a maintenance and warranty view.
2. **Channels.** On 2026-11-23 the founder chose **in-app notices and email only**. There are **no text messages (SMS) and no phone push notifications** in this phase. Email stays switched off for real people until counsel answers this annex and the founder picks an email provider; no provider is chosen.
3. **No marketing.** Nothing in this phase sends a marketing or promotional message. The separate, withdrawable marketing consent already exists (counsel brief, background, FD-14 statement 1) and stays unused.
4. **Where consent lives today.** A person can grant and withdraw five separate consents (media capture, audio narration, AI training use, marketing, waitlist) and set communication preferences. No consent type covers transactional messages. Fixora holds no phone number. The sign-in email address is held by the identity provider (Stytch); Fixora will hold its own verified copy of an email address only for sending (a planned requirement).
5. **No real users yet.** Every account is a test account. Test environments may use interim wording, labelled "INTERIM — pending counsel review"; a release gate refuses interim wording for real users (founder round 16).

## The five questions

### M-1. Transactional versus non-essential messages (register OD-W7-12)

**What Fixora plans to send**, in-app and later by email, all about the homeowner's own account or job: the diagnostic result is ready; a technician has been assigned; an appointment is scheduled; a technician has proposed a change to the agreed work and it waits for the homeowner's approval; the work is marked completed; the homeowner's copy of their data is ready to download.

1. Which of these count as transactional (or "relationship") messages, and which, if any, would be treated as commercial or marketing messages under federal or Texas rules?
2. Does the answer change if a message also mentions Fixora's other services, or invites the homeowner to give feedback?
3. May Fixora send these to a household member who did not book the job but shares the property?
4. Fixora's architecture distinguishes "essential" from "non-essential" delivery and rechecks consent and preferences before non-essential ones. Which of the messages above may be sent regardless of a preference setting while a job is open?
5. Fixora shows these notices in the app to an active account holder who has switched the topic on, with no separate consent record. Is that sufficient, or is a recorded consent needed?

**What Fixora does today.** In-app notices only; nothing is emailed to a real person.

### M-2. Consent, opt-out and sender identity for email (register OD-W7-12)

1. Does transactional email to a homeowner need a separate consent, a recorded consent, only an opt-out, or nothing beyond the account terms? Should FD-14's consent list gain a sixth consent type for it?
2. What must each email contain (sender identification, a physical address, an unsubscribe or preferences link) for each class of message in M-1, and how quickly must an opt-out take effect?
3. Do any legal limits on the time of day or frequency of messages apply to email?
4. Any requirement on the sending domain or on how Fixora identifies itself, given that sign-in emails already come from the identity provider?

**What Fixora does today.** Every external channel is off; preferences default to off where a message is not essential.

### M-3. Homeowner-entered warranty information and disclaimers (register OD-W7-13, founder decision FD-13)

On 2026-11-23 the founder decided (FD-13, at the level of rules): Fixora records **only the warranty information the homeowner types in**, labelled as the homeowner's own entry; it **shows the dates** the homeowner entered; it **never says or implies that a repair is covered, not covered or claimable**; it **says nothing about the homeowner's insurance**.

1. What label and disclaimer wording should accompany homeowner-entered warranty details, so that showing them is not read as Fixora's statement of coverage?
2. Is showing an entered end date, without any "active" or "expired" status, itself a statement Fixora should qualify?
3. Does recording maintenance the homeowner enters, or maintenance a technician recorded on a completed job, need any disclaimer?
4. What may a message preview (an email subject line or the first line shown on a lock screen) contain: the technician's name, the address, the trade, a scope or safety detail?

**What Fixora does today.** No warranty record or warranty wording exists; a source scan proves it. Interim wording appears only in test environments.

### M-4. Private feedback after a job (register OD-W7-13, founder round 19 answer on OD-W7-06)

After a completed job the homeowner may give **private feedback to Fixora**: no star score, nothing published, nothing shown to the contractor or technician as a rating. Referrals are not part of this phase.

1. What terms or notices should accompany the feedback request (who sees it, how it is used, whether it may later inform decisions about a technician)?
2. If feedback names or describes a technician, does Fixora owe that technician anything (notice, access, correction) when the feedback is kept privately?
3. Does any rule on consumer reviews or endorsements apply to private feedback that is never published?

**What Fixora does today.** No feedback is requested; the feature is not built.

### M-5. Retention and deletion of notification, delivery and feedback records (register OD-W7-14, FD-14 follow-up F-4)

Records involved: notifications and their delivery attempts (including the email provider's message identifiers), suppression entries ("do not email this address"), the verified email address used for sending, and private feedback.

1. Minimum and maximum retention for each record type, if any.
2. On account deletion (counsel approved the deletion approach in round 14), what must be erased, and may a suppression entry outlive the account (for example as a one-way hash) so a deleted person is never emailed again?
3. What must the email provider's contract say about its own logs and their deletion, and what must the privacy notice disclose about it?
4. (Added 2026-11-24, register OD-ENG-001-03.) Lifting a suppression: who may lift one (the person, Fixora staff, or nobody) and how; whether a suppression attaches to the person or to the specific address (so that a bounce on an old address does not block a newly verified one); and whether a person must be able to opt back in after a stop or a complaint, and how that is recorded.

**What Fixora does today.** These records would be kept under a deferred retention class and never purged automatically; nothing is deleted by a job; no external provider holds any real person's data.

## What Fixora asks counsel to return

1. For M-1 and M-2: the classification of each listed message and the consent, opt-out and content requirements for email, with any timing limits.
2. For M-3: label and disclaimer wording for homeowner-entered warranty and maintenance information, and the rule for message previews.
3. For M-4: the notice wording for the private feedback request and any duty owed to a named technician.
4. For M-5: a retention table for the five record types and the deletion and provider-contract requirements.

Each answer is recorded as a founder decision or an amendment to FD-13 or FD-14, and the system's placeholders are replaced with the recorded values. Nothing is switched on for real people until then.

## Sources

- `docs/execution/wave-7/founder-decisions-needed.md`: OD-W7-03, 04, 06, 12 to 14 and their round 19 records
- `docs/01-business/founder-decisions/founder-round-19.md`
- `docs/01-business/founder-decisions/FD-13-warranty-insurance-language.md`
- `docs/01-business/founder-decisions/FD-14-retention-consent.md` (statements 1, 2, 8; follow-up F-4)
- `docs/01-business/founder-decisions/counsel-brief-2026-11.md` (state-law item 5, marketing contact)
- `docs/04-domains/09-engagement.md` (invariants 1 to 6)
