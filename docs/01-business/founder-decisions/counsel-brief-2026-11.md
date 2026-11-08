# Counsel Brief: Open Legal Questions Before Beta

| Record | |
|---|---|
| Prepared | 2026-11-02; Wave 2 additions and question 10 added 2026-11-07; facts refreshed 2026-11-08 (identity provider chosen; pilot communities named) |
| For | The founder's outside counsel (United States; launch in Texas) |
| From | Fixora engineering, for the founder |
| Purpose | Get counsel's answers to ten open questions before Fixora's beta, the first release to real users: the original eight, the Wave 2 additions (question 9) and one new question about closing a case with no safety concern (question 10) |
| Status | Questions only. Nothing in this brief is a legal conclusion. The options listed are the business and engineering options recorded in Fixora's documents, not legal advice. |

## How to read this brief

Each question section has the same five parts:

1. **The question** in plain terms.
2. **What Fixora does today.** The safe default the system applies until counsel answers. Each default either keeps everything or deletes nothing, and refuses any action that depends on the answer.
3. **Options recorded.** The options the founder and engineering have written down, with their trade-offs as the documents state them.
4. **What it blocks, and by when.** All ten questions must be answered before beta. None of them stops the current build.
5. **Sources.** The document paths, relative to the Fixora repository. Documents under `docs/adr/` are architecture decisions that the founder accepted on 2026-11-02.

"Statement n" refers to a numbered statement of founder decision FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`). The section "State-law areas" at the end lists law that may apply, as questions only.

## Fixora in five lines

1. Fixora is a home-services marketplace that connects homeowners with licensed, insured technicians and contractors. It launches in West and Southwest Greater Houston: Katy, Fulshear, Richmond and Sugar Land, in Fort Bend County and the neighbouring parts of Harris and Waller counties, Texas (FD-01). On 2026-11-08 the founder named the pilot: a six-community cluster around Richmond (Aliana, Old Orchard, Windsor Estates, Shiloh Lake Estates, Harvest Green and Pecan Grove), service area ZIP codes 77406 and 77407.
2. A homeowner app lets a person create an account, form a household with other members, add a property with its systems and equipment, and keep a service history that stays with the house. Homeowners outside the service area can join a waitlist.
3. A later release adds video diagnosis. The homeowner records video and photos inside the home, optionally with spoken narration, and AI services and human reviewers use them to diagnose a problem. Other people, including children and guests, may appear or be heard.
4. Data categories: account and profile data; household membership; property address, equipment and repair facts; consent and terms-acceptance history; audit records and policy decision records, which name people only by internal identifier; home video, photos and audio (later); payments, complaints and claims evidence (later).
5. Today no real person’s data is held. Sign-in runs through the chosen identity provider (Stytch) in the Development environment only, used by the founders for testing; every account is a test account, and the Staging environment still rejects sign-in. The identity, property and business-rule foundations are complete; the current build phase (Wave 2: the video-diagnosis journey) runs on placeholders for every legal text and every legal period.

## Summary

| # | ID | Question | What waits for the answer |
|---|---|---|---|
| 1 | OD-0011-2 | When deleted data is actually erased; whether closing an account counts as a deletion request | All personal-data deletion, in every environment |
| 2 | OD-0011-3 | Wording of the new waitlist consent | Release of the waitlist consent text |
| 3 | OD-ID-001-01 | Terms of service and privacy notice text, and how versions are identified | Any real user signing up |
| 4 | FD-14 F-6 | When a legal or claim hold must be placed, and who may place or release it | Hold authority beyond the platform administrator; any automatic hold |
| 5 | FD-14 F-3 | Legal minimum retention for audit, consent and terms history (payments later) | Any expiry of these records |
| 6 | OD-DATA-006-05 | How long backups may keep deleted data; what must happen after a restore | Production backups; production restore procedure |
| 7 | OD-0010-2 | Retention of policy decision records and policy versions | Any purge of these records |
| 8 | FD-14 F-1 | Review of FD-14 statements 1 to 7 | Release of all consent text; beta |
| 9 | OD-W2-07 item 6 | Wave 2 additions: safety wording and disclaimers; liability for AI-assisted guidance; voice or face as a biometric concern; who may see media; export format and deadline | Release of safety wording; any invited user reaching a result; the export; the beta |
| 10 | OD-OPSW-005-03 (a) | What a household reads, and what is recorded, when a reviewer closes a case with no safety concern | Invited users reaching a closed case |

Engineering suggests one counsel engagement covering all ten, because they share facts and several answers depend on each other (FD-14 F-1 entry in the Wave 1 decision register). That is a cost suggestion, not a legal view.

## Background the questions share

On 2026-11-01 the founder decided FD-14, Fixora's data retention, deletion and media consent position. In short:

1. **Separate consents.** Media capture, audio narration, AI training and evaluation use, and marketing are four separate, individually withdrawable consents, never bundled into the terms of service. On 2026-11-02 the founder decided to add a fifth, for keeping waitlist details (question 2).
2. **Account deletion.** Deleting an account deletes the person's personal data and personal media. The property keeps an anonymised service history (equipment, serial numbers, repairs, warranties). Records that law or finance require (payments, audit, claims) are kept, with personal data removed where possible, until their own retention period ends.
3. **Audit records.** Audit records are never changed. They name a person only by an internal identifier. On deletion the record that links that identifier to the person is erased, so the history stays intact and anonymous.
4. **People in media.** Capture screens tell the homeowner to keep people out of frame; the homeowner confirms they have permission for anyone visible; reviewers can flag and restrict such media. There is no automatic blurring.
5. **Raw diagnosis media.** Raw video and audio are deleted one year after the job closes. Key frames, the transcript and confirmed findings stay with the home record. A legal or claim hold overrides the deletion.
6. **Home sale.** Equipment and repair facts pass to the next owner's home record. Photos and video pass only if the seller explicitly agrees.
7. **AI vendors.** An AI vendor may keep customer media for safety and abuse monitoring for at most 30 days, under contract, and never for training. The privacy notice discloses this.
8. **Technical records.** Short fixed windows (30 days, one year) for delivery and duplicate-check records.

Three mechanisms matter for several questions:

- **Consent and terms records are append-only.** Each grant, withdrawal and terms acceptance adds a record; the database refuses changes and deletions. The current state is read from the latest record (`docs/requirements/wave-1/FIX-ID-001.md`, AC-04).
- **Closing an account is not deleting it.** Closure only changes the account's state; a separate deletion process erases personal data (`docs/requirements/wave-1/FIX-ID-002.md`, `CloseAccount` and AC-07).
- **Holds stop deletion.** Before any deletion, each part of the system that holds the person's data asks whether a legal or claim hold applies. If the answer is yes, or the check fails, nothing is deleted and the deletion is retried later (`docs/adr/ADR-0011-cross-domain-call-pattern.md`, "Account deletion").

---

## 1. OD-0011-2: When deleted data is erased, and whether account closure is a deletion request

### The question

FD-14 statement 2 says what is deleted when a homeowner deletes their account. It does not say when. Counsel is asked:

- How long after a deletion request may Fixora take to erase the person's data? Is there an outer limit under applicable law, and a required way to confirm completion to the person?
- Does closing an account count as a deletion request, or must the person ask for deletion separately?
- May Fixora keep a grace period during which a deletion can be cancelled, and how long?

### What Fixora does today

- `CloseAccount` sets the account to `CLOSED` and erases nothing. The profile, the link to the sign-in provider and all audit records remain (`FIX-ID-002.md`, AC-07; `FIX-ID-003.md`, "Closing an account erases nothing").
- The deletion process is built and tested with a test-only delay, but in every real environment the delay is an unresolved placeholder: it publishes nothing and deletes nothing (`FIX-ID-004.md`, AC-13).
- When deletion does run, it erases the profile and sign-in links, keeps the anonymous internal identifier and every audit record (statements 2 and 3), removes waitlist entries and the household reference, and skips any person under a hold (`FIX-ID-004.md`, step 11; `FIX-HOME-005.md`, AC-13).
- A suspended account can still close itself and withdraw consents (`FIX-ID-003.md`, invariant 5).
- No Wave 1 screen lets a homeowner request deletion or a copy of their data. On 2026-11-02 the founder approved catalog row FIX-ID-006 (Wave 2, before the invited homeowner beta): homeowner privacy controls for consent overview and withdrawal, closing the account, requesting deletion and requesting an export, with a server data-export operation (`docs/06-build/master-requirements-catalog.md`; `docs/execution/wave-1/execution-sequence.md`). Their exact legal shape waits for counsel's answers to question 5 of this section and to section 8.

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| A. Closure is not a deletion request. Deletion needs an explicit request, followed by a delay | Matches the current design. There is no deletion entry point in a Wave 1 screen yet. |
| B. Closure counts as a deletion request, after a grace period | One user action. An accidental closure can be undone during the grace period. |
| C. Immediate deletion on request | Simplest to explain, but no undo, and backup copies remain (question 6). |

The documents make no recommendation on the length of any delay; they note that the outer limit depends on state privacy law.

### Questions for counsel

1. Which option, or what constraints on the options, does applicable law require or allow?
2. What is the maximum delay between a verified request and erasure, and must the person be told when it is done?
3. How must Fixora verify that a deletion request comes from the account holder?
4. Must deletion also reach vendors that hold the person's data (for example the sign-in provider, once chosen, and AI vendors under statement 7)?
5. What consumer rights besides deletion (for example access, correction or a copy of the data) must the app offer at beta?

### What it blocks, and by when

Every personal-data deletion in every environment. The exit of the current build phase accepts "deletes nothing", but beta cannot. Needed before beta.

### Sources

- `docs/adr/ADR-0011-cross-domain-call-pattern.md`: "Account closure", "Account deletion", OD-0011-2
- `docs/requirements/wave-1/FIX-ID-002.md`: `CloseAccount`, AC-07, Open Decisions
- `docs/requirements/wave-1/FIX-ID-003.md`: invariant 5, AC-07
- `docs/requirements/wave-1/FIX-ID-004.md`: Primary Flow steps 10 and 11, AC-13
- `docs/requirements/wave-1/FIX-HOME-005.md`: AC-13
- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statements 2 and 3, counsel checklist item 1

---

## 2. OD-0011-3: Wording of the waitlist consent

### The question

A homeowner outside the service area can join a waitlist for their area; the waitlist is evidence of demand for expansion (FD-01 statement 7). FD-14 requires consent to keep those details, but its four consents did not cover it. On 2026-11-02 the founder decided that a fifth, separate consent type covers it. Counsel is asked to review and supply its wording, and to say what the wording must cover.

### What Fixora does today

- The fifth consent type is seeded with the other four (`FIX-ID-001.md`). Joining the waitlist works once the homeowner grants that consent; without it, or when the consent cannot be confirmed, joining is refused with `HOME_WAITLIST_CONSENT_REQUIRED` and nothing is kept (`FIX-HOME-006.md`, AC-05; `FIX-HO-002.md`, AC-03; `FIX-VS-001.md`, AC-10). The consent wording shown is a placeholder marked "not for release" until counsel supplies it.
- A waitlist entry holds only the internal user identifier, the ZIP code, the market and the date. It holds no name, e-mail address, phone number or street address (`FIX-HOME-006.md`, `WaitlistEntry`). The person does have an account, which holds their profile.
- The consent is asked on its own, not pre-selected, and not combined with the terms or any other consent. The waitlist screen offers no marketing opt-in, and out-of-area homeowners are not sent marketing without the separate marketing consent (`FIX-HO-002.md`, Alternative Flows and Security / Privacy).
- Leaving the waitlist deletes the entry without changing the consent. Withdrawing the consent deletes all of the person's waitlist entries (`FIX-HO-002.md`, AC-04; `FIX-HOME-005.md`, AC-12).
- All consent text stays a placeholder marked "not for release" until counsel review (`FIX-HO-002.md`, Security / Privacy).

### Options recorded

The choice of a separate consent type is made. The options the founder weighed were:

| Option | Trade-off as recorded | Status |
|---|---|---|
| A fifth consent type, for example "contact me when Fixora serves my area" | Keeps the consent tied to one purpose; amends FD-14 statement 1; counsel must review the wording | Chosen 2026-11-02 |
| Reuse the marketing consent | No new type, but it bundles purposes and contradicts the waitlist screen design and FD-14's purpose separation | Not chosen |
| No consent; keep the details on another lawful basis | Contradicts FD-14; would need counsel and an FD-14 amendment | Not chosen |

The documents record only the one example wording above.

### Questions for counsel

1. Proposed wording for the consent, and any short notice that must accompany it.
2. Should the wording cover keeping the details as demand evidence, contacting the person when service opens, or both? If it covers contact, is that contact "marketing" for the purposes of the separate marketing consent, or of applicable law, and which channels may be used?
3. Must the wording state how long details are kept if the area never opens?
4. Is a single consent sufficient for a person who joins the waitlist for more than one ZIP code?

### What it blocks, and by when

The waitlist consent type can now be added during the current build. Releasing its text, and so the waitlist itself to real users, waits for counsel. Needed before beta.

### Sources

- `docs/01-business/founder-decisions/FD-01-launch-corridor.md`: statement 7
- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statement 1, "Waitlist entries" row
- `docs/adr/ADR-0011-cross-domain-call-pattern.md`: "Waitlist", OD-0011-3
- `docs/requirements/wave-1/FIX-HOME-006.md`: Business Rules 4 to 6, `WaitlistEntry`, AC-05
- `docs/requirements/wave-1/FIX-HO-002.md`: Alternative Flows, Security / Privacy, AC-03, AC-04
- `docs/requirements/wave-1/FIX-HOME-005.md`: AC-12
- `docs/requirements/wave-1/FIX-ID-001.md` and `FIX-ID-003.md`: AC-05 and AC-03 (the type is added alongside the four)

---

## 3. OD-ID-001-01: Terms of service and privacy notice, and their versioning

### The question

Fixora has no terms of service and no privacy notice. No Fixora document owns their text. Counsel is asked for both documents and for a versioning approach.

### What Fixora does today

- The app shows a placeholder marked "not for release" and stores its version identifier as server data (`FIX-HO-001.md`, Open Decisions).
- When a person has not accepted the current version, the app shows the version the server names and records acceptance (`FIX-HO-001.md`, step 6). The server records a document type and a version identifier; it never stores the text itself (`FIX-ID-002.md`, `AcceptTerms`; `FIX-ID-001.md`, Open Decisions).
- Acceptance records are append-only; the database refuses changes and deletions (`FIX-ID-001.md`, AC-04).
- Accepting the terms never grants any consent. The consents are always separate choices (`FIX-HO-001.md`, step 6; FD-14 statement 1).

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| Counsel drafts before beta | Required for any real user |
| Adapt a template with counsel review | Cheaper, but still needs counsel |

### Questions for counsel

1. The text of the terms of service and the privacy notice.
2. Must the privacy notice be accepted, or only presented and acknowledged? The system can record either, per document type.
3. What change to either document requires a person to accept again, and what change needs only notice?
4. What version identifier scheme, and what record of each published text, should Fixora keep, and for how long (linked to question 5)?
5. Which FD-14 commitments must the privacy notice disclose? The documents already commit to disclosing AI vendor safety retention (statement 7). Counsel may also wish to consider: anonymised property history kept after deletion (statement 2), raw media kept one year (statement 5), photos and video passed to a later owner with the seller's consent (statement 6), and backup copies (question 6).

### What it blocks, and by when

Any real user. The build proceeds on the placeholder. Needed before beta.

### Sources

- `docs/requirements/wave-1/FIX-ID-001.md`: business rules, AC-04, Open Decisions
- `docs/requirements/wave-1/FIX-ID-002.md`: `AcceptTerms`, Open Decisions
- `docs/requirements/wave-1/FIX-HO-001.md`: Primary Flow step 6, Open Decisions
- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statements 1 and 7

---

## 4. FD-14 F-6: Legal and claim holds

### The question

A hold stops deletion of a person's or a property's data while a legal matter or a claim needs it (statement 5). Counsel is asked:

- When must Fixora place a hold? What events trigger one, and what scope of data must it cover?
- Who may place a hold and who may release it? Does a release need a second person's approval?

### What Fixora does today

- A hold has a subject, a kind (`legal` or `claim`) and a required reason. It is `ACTIVE` until released; release needs a reason and is final. A hold never expires by time (`FIX-RISK-003.md`, hold state machine, rule 8, AC-08).
- Only the platform administrator role may place, release or read holds, and each action, including each read, is recorded in the audit log. A person who may not see a hold gets the same answer as if it did not exist (`FIX-RISK-005.md`, Business Rules 4 and 5, AC-02).
- Hold reasons are short text with no document content (`FIX-RISK-003.md`).
- Every deletion checks for a hold first. If a hold applies, or the check fails, nothing is deleted and the deletion is retried later (`FIX-ID-004.md`, step 11; `FIX-HOME-005.md`, AC-13).
- No rule places a hold automatically, and there is no second-person rule. The criteria for placing or releasing a hold are deliberately not encoded (`FIX-RISK-003.md`, rule 8).

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| Keep platform administrator only until counsel sets the criteria | Safe; adds no current work |
| Add a second-person release rule now | Stronger, but needs two people holding the administrator role |

Engineering recommends the first until counsel decides.

### Questions for counsel

1. Which events require a hold (for example a claim filed with Fixora, notice of a dispute, a regulator inquiry, a legal request for records)?
2. What must a hold cover: the person, the property, a specific job or case, and which data classes?
3. Who may place and release a hold, and must a release be approved by a second person?
4. What record must accompany a hold, and must holds be reviewed periodically?
5. How should Fixora respond to a person whose deletion request is delayed by a hold?
6. Does a hold extend to backup copies (question 6)?

### What it blocks, and by when

Granting hold permissions to any role other than the platform administrator, and any automatic hold rule. Before raw diagnosis media is deleted on its one-year schedule (a later release), the criteria must exist. Needed before beta.

### Sources

- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statement 5, follow-up F-6
- `docs/requirements/wave-1/FIX-RISK-003.md`: `RetentionHold`, rule 8, AC-08
- `docs/requirements/wave-1/FIX-RISK-005.md`: Business Rules, AC-02, AC-17, Open Decisions
- `docs/requirements/wave-1/FIX-RISK-001.md` and `FIX-RISK-002.md`: hold entity and hold query
- `docs/adr/ADR-0011-cross-domain-call-pattern.md`: "Account deletion", rule S6

---

## 5. FD-14 F-3: Legal minimum retention for audit, consent and terms records

### The question

What is the legal minimum, and any maximum, retention period for:

- audit records (who did what, when, named by internal identifier);
- consent history and terms-acceptance history, including after the person's account is deleted;
- later: payment and tax records and claims evidence (with a CPA)?

### What Fixora does today

- Audit records are never expired. The scheduled clean-up job writes audit records of its own and never removes any (`FIX-DATA-007.md`, Business Rules and Audit Requirements).
- Consent and terms records are kept as append-only history; how long is not decided (`FIX-ID-001.md`, Data Changes).
- After account deletion, audit records remain and only the link from the internal identifier to the person is erased (statement 3). Whether the person's consent and terms history is kept after deletion, as proof of consent, is part of question 8.
- No payments are taken yet.

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| Counsel and a CPA set the minimum | Required |
| Keep everything until decided | Costs storage only |

### Questions for counsel

1. Minimum and maximum retention for audit records.
2. Whether consent and terms history follows the audit period, and whether it may or must be kept after the person's account is deleted.
3. Whether records that name a person only by an internal identifier, after the link is erased, are still personal data for this purpose.
4. With a CPA: minimum retention for payment, tax and claims records, before the paid pilot.

### What it blocks, and by when

Any expiry of these records; none exists today. FD-14 records the payment and claims periods as due before the paid pilot; the audit, consent and terms periods are needed before beta.

### Sources

- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statements 2 and 3, follow-up F-3, counsel checklist item 7
- `docs/requirements/wave-1/FIX-DATA-007.md`: Business Rules, Audit Requirements, Open Decisions
- `docs/requirements/wave-1/FIX-ID-001.md`: Data Changes, Open Decisions

---

## 6. OD-DATA-006-05: Deleted data in backups, and what follows a restore

### The question

After a person's data is deleted, copies may survive in database backups until those expire, and restoring a backup can bring the data back. Counsel is asked:

- How long may backup copies of deleted data survive?
- What must Fixora do after a restore, for example re-apply every deletion made since the backup was taken, before the system is used again?

### What Fixora does today

- The development and test environments have no database backups by the founder's decision. Production backup frequency and retention are not yet set; they will be set in a production-readiness specification (`docs/implementation/FIX-DATA-006-plan.md`, section 1 and "Open").
- Data that expires by time (technical records) removes itself again after a restore, because the clean-up job runs again (`FIX-DATA-007.md`, Security / Privacy).
- Person deletions are different. No record of deletions survives a restore today, so they cannot be re-applied. A restore could bring back deleted personal data and media (statement 2), the erased link that makes anonymous audit records identifiable again (statement 3), and raw media past its one-year deletion (statement 5). The restore runbook lists this as an open gap, not a step (`FIX-DATA-006-plan.md`, decision D8).
- In file storage (photos and video), deletion cannot be undone: the storage service has no versioning, so a deleted file is gone (`FIX-DATA-006-plan.md`, section 1).

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| Short backup retention, plus a re-deletion step after any restore, driven by a durable deletion log | Strong privacy, with a runbook step |
| Backups expire on their own schedule, disclosed in the privacy notice | Simpler, but counsel must accept it |

The FIX-DATA-006 plan notes that the usual answer is a short fixed backup cycle plus a deletion log re-applied after any restore, and recommends adding this as a new FD-14 follow-up. It is not covered by question 8.

### Questions for counsel

1. The maximum period backup copies of deleted data may survive.
2. Whether disclosure in the privacy notice is enough, or whether deletions must be re-applied after a restore before the restored system is used.
3. Whether a deletion log, which must itself hold the internal identifiers of deleted people, is acceptable, and for how long it may be kept.
4. Whether a hold (question 4) must also preserve backup copies.

### What it blocks, and by when

Production backup settings and the production restore procedure. Nothing in the current build. Needed before beta or production, whichever comes first.

### Sources

- `docs/implementation/FIX-DATA-006-plan.md`: section 1 ("Five facts"), decision D8, OD-DATA-006-05
- `docs/requirements/wave-1/FIX-DATA-007.md`: Security / Privacy, Open Decisions
- `docs/requirements/wave-1/FIX-ID-002.md`: Open Decisions
- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statements 2, 3 and 5

---

## 7. OD-0010-2: Retention of policy decision records

### The question

Fixora evaluates business rules (for example eligibility checks) through a policy engine. Each evaluation stores a decision record, and each rule has versions. Counsel is asked:

- How long must or may policy decision records and policy versions be kept?
- Does keeping them after a person's account is deleted satisfy the deletion promise of statement 2?

### What Fixora does today

- Decision records hold only internal identifiers and non-personal facts (codes, counts, true/false values, dates, fixed choices). Names, contact details, addresses, free text and media are refused by contract test (`docs/adr/ADR-0010-policy-engine-semantics.md`, rule PE-25).
- When an account is deleted, erasing the identifier link (statement 3) anonymises decision records the same way it anonymises audit records.
- Nothing is purged. The clean-up job is forbidden to register these records (`ADR-0010`, Consequences; `FIX-RISK-001.md`, Open Decisions).
- No business rule that decides anything about a person is declared in the current build, so few or no such records exist before beta.

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| Keep for a counsel-set legal minimum, then purge | Limits stored data, but needs a legal value |
| Keep indefinitely while they hold no personal data | Simplest, but counsel must confirm it satisfies statement 2 |

The documents recommend asking this together with question 5. FD-14 F-3 does not cover it.

### Questions for counsel

1. A retention period for decision records and for policy versions.
2. Whether anonymised decision records may be kept after the person's account is deleted.
3. Whether records of decisions adverse to a person (a refusal or a referral for review) need a different period, or must be available to the person.

### What it blocks, and by when

Any purge of decision records or versions. Nothing in the current build. Needed before beta.

### Sources

- `docs/adr/ADR-0010-policy-engine-semantics.md`: Context ("Deployment and privacy"), PE-22, PE-25, Consequences, OD-0010-2
- `docs/requirements/wave-1/FIX-RISK-001.md` and `FIX-RISK-004.md`: Open Decisions

---

## 8. FD-14 F-1: Review of FD-14 statements 1 to 7

### The question

FD-14 is the founder's business position on retention, deletion and media consent. It was decided without legal analysis, and the record recommends counsel review before beta. Counsel is asked to review statements 1 to 7 (summarised under "Background" above) against the record's checklist, and to supply wording for all consents.

### What Fixora does today

- All consent text is a placeholder marked "not for release". The build proceeds.
- Statement 1: each consent is its own record stream, granted and withdrawn on its own; withdrawing one never changes another; accepting the terms grants none (`FIX-ID-003.md`, invariant 3, AC-03).
- Withdrawing marketing consent switches off every marketing channel at once (`FIX-ID-003.md`, invariant 4).
- A suspended account can still withdraw consents and close itself (`FIX-ID-003.md`, invariant 5). The requirement records this reading for counsel review.
- Statements 4 to 7 concern video diagnosis and AI vendors, which arrive in a later release; nothing in the current build captures media.

### Checklist from FD-14, with the items added since

From the FD-14 record (counsel status):

1. Whether the Texas Data Privacy and Security Act or any other state law applies to Fixora's data, and which consumer rights it requires.
2. Consent for audio recording when narration may capture other people in the home.
3. Images of children, guests and other people in home video: whether guidance, the homeowner's confirmation and human review (statement 4) are sufficient.
4. Passing photos and video to a home's next owner with the seller's consent (statement 6).
5. Disclosure of AI vendor safety retention (statement 7) and the contract terms that enforce it.
6. Keeping anonymised property history after account deletion (statement 2), and its disclosure.
7. Minimum retention for payment, tax, audit and claims records (question 5).

Added by the Wave 1 requirements:

8. Wording of all five consents, including the waitlist consent (question 2).
9. How the waitlist handles personal data (`FIX-HO-002.md`; `FIX-HOME-006.md`).
10. Whether consent history is kept after an account is deleted (`FIX-ID-001.md`).
11. Whether a suspended account must keep the ability to withdraw consent (`FIX-ID-003.md`, invariant 5).

### Options recorded

| Option | Trade-off as recorded |
|---|---|
| One counsel engagement before beta covering this item and questions 1, 3, 5, 6 and 7 | One review covers all the legal items |
| Item by item | Slower and more expensive overall |

### What it blocks, and by when

Release of any consent text, and so beta. Needed before beta.

### Sources

- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: Decision, follow-up F-1, Counsel status
- `docs/requirements/wave-1/FIX-ID-001.md`: business rules, Open Decisions
- `docs/requirements/wave-1/FIX-ID-003.md`: invariants 3 to 5, Open Decisions
- `docs/requirements/wave-1/FIX-HO-002.md`: Security / Privacy, Open Decisions

---

## 9. OD-W2-07 item 6: Wave 2 additions (video diagnosis, review and export)

Added 2026-11-07. Wave 2 builds the video diagnosis journey, so these five questions, listed in the Wave 2 register (`docs/execution/wave-2/founder-decisions-needed.md`, OD-W2-07 item 6), join the brief. The Wave 1 sections above stand unchanged.

### The question

1. **Safety wording and disclaimers (FD-13).** What must the homeowner-facing wording of safety guidance and any disclaimer say, or not say, before an invited homeowner reads it?
2. **Liability (FD-04).** What liability follows from AI-assisted guidance, and from any do-it-yourself outcome? (Wave 2 offers no do-it-yourself outcome: every non-trivial case is reviewed by a person; the question concerns the guidance and any later outcome.)
3. **Voice or face as a biometric concern.** Is capturing or storing a voice or a face in a homeowner's video or audio a biometric matter under Texas law? The state-law list below already asks it as a question; this item asks for an answer, because the capture screen depends on it.
4. **Who may see the media.** May the media be shown to Fixora reviewers, and sent to the AI vendor, under the consents as worded?
5. **Export format and deadline.** In what format, and by what deadline, must Fixora give a person a copy of their data, including diagnosis media? (The wider list of consumer rights is question 1.)

### What Fixora does today

- Every consent text, safety text and disclaimer is a placeholder marked "not for release". The build proceeds, and a release gate refuses reviewer free text for invited users until counsel approves a template or wording.
- Wave 2 offers no do-it-yourself outcome. A named human reviewer closes a safety-escalated case with approved guidance, and the close is audited.
- No real customer media goes to an AI vendor; test media only. No AI vendor is chosen.
- The export is a placeholder, clearly marked, until counsel names its scope and timing.

### Options recorded

The documents record no option for items 1 to 4; they are open legal questions. For item 5 the Wave 2 register records a machine-readable archive with a media list, a human-readable summary, or both (OD-W2-08); it is a business and engineering option, not a legal view.

### Questions for counsel

Items 1 to 5 above are the questions. Counsel is also asked whether any answer changes the consent wording in question 8.

### What it blocks, and by when

Release of any safety wording; an invited homeowner reaching a result; sending real media to an AI vendor; the export in FIX-ID-006; the invited beta. Needed before beta.

### Sources

- `docs/execution/wave-2/founder-decisions-needed.md`: OD-W2-04, OD-W2-07 item 6, OD-W2-08, OD-W2-09
- `docs/01-business/founder-decisions/FD-14-retention-consent.md`: statements 1, 4, 5 and 7

---

## 10. OD-OPSW-005-03 (a): A case a reviewer closes with no safety concern

Added 2026-11-07. This is a question for counsel, and for the founder. Fixora has not written any wording for it, and none is proposed here.

### The question

What should a household read, and what should Fixora record, when a reviewer closes a case and finds no safety concern?

### What Fixora does today

A reviewer can end a case held for a person with nothing usable by the safety close (founder decision of 2026-11-06). The household then reads the safety-stop notice, which is the notice used when the safety check refuses a case, and the review records the outcome as a safety escalation, the closure basis as "safety check not allowed", and a "safety closed" event, although no refusal or escalation was stored. The screen for the reviewer says what really happens. No separate step or wording exists for a close with no safety concern.

### Options recorded

None. A separate step with its own wording is what the question would need; no source defines it.

### Questions for counsel

1. What must a household be told, and in what words, when its case is closed and no safety concern was found?
2. What may Fixora record about that close, and what must it not record (for example, may the record say "safety" at all)?
3. Does the answer depend on why the case was closed (nothing usable, no active policy, a policy's `review` outcome)?
4. Does the household need a way to ask for the case to be looked at again?

### What it blocks, and by when

An invited homeowner reaching a closed case. Needed before invited users.

### Sources

- `docs/execution/wave-2/founder-decisions-needed.md`: OD-OPSW-005-03 and section 1 (rounds 3 to 5)
- `docs/requirements/wave-2/FIX-OPSW-005.md`: Open Decisions (hand-off H-13f)

---

## State-law areas counsel may wish to consider

These are questions, not conclusions. Fixora's documents record no legal analysis of any of them.

1. **Texas Data Privacy and Security Act.** Does it apply to Fixora at launch? If so, which consumer rights must the app offer (questions 1 and 3), what response periods and appeal steps apply, and does any Fixora data fall into a category that requires a particular form of consent?
2. **Recording conversations.** Do Texas or federal rules on recording conversations affect audio narration that may capture other people in the home (checklist item 2)?
3. **Biometric identifiers.** Fixora plans no face or voice recognition. Does capturing or storing faces and voices in home video and audio raise any question under Texas law on biometric identifiers?
4. **Children.** The app is for adult homeowners, but children may appear in home video. Do any state or federal rules on children's data apply to such incidental capture?
5. **Marketing contact.** Do state or federal rules on e-mail, text or phone marketing affect the marketing consent or contact with waitlist members (question 2)?
6. **Breach notification.** Do Texas breach-notification rules bear on how long backups and deletion logs should keep personal data (question 6)?
7. **Other states.** Fixora's architecture supports markets beyond Texas. Should the privacy notice and consumer-rights handling be written for Texas only at beta, or to a broader standard?

## What Fixora asks counsel to return

1. A short answer or a set of constraints for each of questions 1 to 10.
2. Draft text: terms of service, privacy notice, and the five consent wordings.
3. A list of the consumer rights the app must support at beta, with any response deadlines.
4. A table of minimum (and, where relevant, maximum) retention periods for audit, consent, terms, policy decision and backup data, with payment, tax and claims periods to follow with a CPA before the paid pilot.
5. Hold criteria and hold authority.

Each answer will be recorded as a founder decision or an amendment to FD-14, and the system's placeholders will be replaced with the recorded values.
