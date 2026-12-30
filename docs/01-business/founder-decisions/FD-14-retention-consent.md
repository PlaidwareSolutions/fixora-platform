# FD-14 Data Retention, Deletion and Media Consent

| Record | |
|---|---|
| ID | FD-14 |
| Register timing | Required before beta (`master-business-plan.md` section 16: "Property/media data is sensitive and long-lived") |
| Decided | 2026-11-01 |
| Decided by | Founder (Nawaz) |
| How | Structured interview: each question gave the background, the options and their trade-offs; the founder chose one option per question |
| Status | DECIDED as the business position; counsel review recommended before beta (see Counsel status); amended 2026-11-02 and 2026-11-14 (see the amendments at the end) |

## Background

Before this decision no retention period, deletion rule or consent list existed anywhere in the repository. The governing rules required one: "Data classification and retention MUST be explicit" and "Privacy export/deletion MUST respect domain ownership and legal/retention constraints" (`docs/00-governance/architecture-constitution.md:313-314`), and retention durations were listed among the values code must not invent (`:557`). Every Wave 0 foundation that stores data deferred its retention to this decision. Fixora captures video of home interiors, which may show people (`docs/04-domains/03-diagnosis-ai.md:260`), and optional audio narration (`master-business-plan.md:595`).

## Decision

1. **Separate consents.** Four consents are separate, individually withdrawable choices, not bundled into the terms of service: **media capture** (home video and photos), **audio narration** (voice and other sound, with transcription), **AI training and evaluation use** (the homeowner's media and reviewers' corrections used to evaluate or improve models), and **marketing**. Without media capture a homeowner can still book, without video intake. Without AI training consent the data serves only that customer.
2. **Account deletion.** When a homeowner deletes their account, their personal data and personal media are deleted. The property keeps its anonymised service history (equipment, serial numbers, repairs, warranties), which stays with the house. Records the law or finance requires (payments, audit, claims) are kept with personal data removed where possible, until their own retention period ends.
3. **Audit records.** Audit rows stay unchanged. They refer to a person only by an internal identifier; on deletion the record linking that identifier to the person is erased, so the audit history remains intact and anonymous.
4. **People in media.** Capture screens tell the homeowner to keep people out of frame; the homeowner confirms they have permission for anyone visible; reviewers can flag and restrict media that shows people. No automatic blurring.
5. **Raw diagnosis media.** Raw diagnosis video and audio are deleted one year after the job closes. Key frames, the transcript and confirmed findings are kept with the home record. A legal or claim hold overrides the deletion.
6. **Home sale.** When a home is sold, equipment and repair facts pass to the new owner's home record. Photos and video pass only if the seller explicitly agrees.
7. **AI vendors.** An AI vendor may keep customer media for safety and abuse monitoring for at most 30 days, under contract, and never for training. The privacy notice discloses this.
8. **Technical records.** Delivered outbox rows and consumer and webhook duplicate-check markers are kept 30 days; resolved failure records one year; stored HTTP idempotency keys 30 days. The idempotency window **supersedes** the founder decision of 2026-10-31 to keep idempotency keys "unlimited for now" (`docs/implementation/FIX-API-003-plan.md` decision D6).

## Options considered

| Question | Options offered | Chosen |
|---|---|---|
| Which consents are separate (several allowed) | Media capture; audio narration; AI training use; marketing | All four |
| Account deletion | Delete and keep the legal minimum; delete the person, keep the home record; deactivate only | Delete the person, keep the home record |
| Audit records on deletion | Remove the link to the person; a controlled scrub of audit rows (would need an ADR); keep audit as it is | Remove the link to the person |
| People in media | Guidance and human review; automatic blurring; wait for counsel | Guidance and human review |
| Raw diagnosis media | Raw one year, derived kept; raw 90 days; kept while the account is open | Raw one year, derived kept |
| Home sale | Equipment and repairs only; facts, plus media if the seller agrees; nothing passes | Facts, plus media if the seller agrees |
| AI vendors | Nothing kept; short safety retention | Short safety retention (30 days, never training) |
| Technical records | Short windows (30 days, one year); longer windows (90 days, two years); left to engineering | Short windows |

## Consequences by data class (engineering reading)

| Data class | Where it lives today | What the decision sets | Implemented by |
|---|---|---|---|
| Consent records | Customer & Identity consent state machine and its events (`docs/04-domains/01-customer-identity.md:80-92`; `docs/05-platform/canonical-event-catalog.md:330-338`) | The four `consent_type` values of statement 1, plus terms acceptance | FIX-ID-001 to 005 (Wave 1) |
| Account deletion and export | `AccountDeletionWorkflow`, `PrivacyExportPreparation` (`01-customer-identity.md:246`); `docs/05-platform/data-architecture.md` section 25 | Statement 2: person deleted, anonymised property history kept | Customer & Identity and Home Intelligence requirements (Wave 1); FIX-PROD-005 tests it (Wave 11) |
| Property digital twin and its history | Home Intelligence (`docs/04-domains/02-home-intelligence.md:264`) | Statements 2 and 6: facts stay with the house; media passes on a sale only with the seller's consent | FIX-HOME-001 to 005 (Wave 1) |
| Audit events | `platform.audit_events`, append-only (FIX-SEC-003) | Statement 3: rows unchanged, the identity link erased; no schema change, no ADR | The identity domain's mapping of internal identifiers (Wave 1). Resolves the decision part of FIX-SEC-003 finding S-7; the audit retention period itself is follow-up F-3 |
| Raw diagnosis video and audio | R2 `diagnostics/{case}/original` and `audio` (`data-architecture.md:278-300`); metadata `retention_policy`, `deletion_status` (FIX-DATA-004) | Statement 5: deleted one year after the job closes unless held | FIX-HO-005 and FIX-DIAG-001 to 005 (Waves 1 and 2) |
| Frames, transcripts, findings | R2 `frames` and `processed`; Diagnosis records | Statement 5: kept with the home record; deleted with personal media on account deletion unless they are anonymised property facts | FIX-DIAG-001 to 005 |
| Media showing people | Capture screens; review tooling | Statement 4 | FIX-HO-005 (Wave 1), FIX-DIAG review (Wave 2) |
| AI training and evaluation data | Evaluation datasets (`docs/02-architecture/day4-target-architecture.md:1326,1744`) | Statement 1: only with AI training consent | Diagnosis & AI requirements (Wave 2 onward) |
| Media sent to AI vendors | AI provider adapters | Statement 7: vendors with at most 30-day safety retention and no training, by contract | AI provider selection (an ADR) and its adapter |
| Marketing messages | Engagement and Growth (`marketing_consent`) | Statement 1 | Growth and Engagement requirements |
| Outbox rows | `platform.outbox_events` (FIX-EVT-002) | 30 days after delivery | A future clean-up requirement; the scheduled job is foreseen in `initial-deployment-specification.md:2367` |
| Consumer and webhook dedupe markers | `platform.idempotency_records` rows written by FIX-EVT-004 consumers and FIX-API-005 webhooks, `expires_at` null today | 30 days, provided the dispatcher's redelivery horizon (FIX-EVT-003) is shorter: a marker must outlive the last possible redelivery of its event | The same clean-up requirement |
| Job failure records | `platform.job_failures` (FIX-EVT-003) | Resolved records one year | The same clean-up requirement |
| HTTP idempotency keys | `platform.idempotency_records` rows written by FIX-API-003, `expires_at` null today | 30 days; supersedes "unlimited" | The same clean-up requirement, which sets `expires_at` |
| Event registry `retention_class` | `canonical-event-catalog.md:444-447` | Unblocked: classes follow the table above | Each owning domain as it registers events |
| Waitlist entries (FD-01) | Property onboarding | Consent to keep the details; deletion as statement 2 | FIX-HO-002, FIX-VS-001 (Wave 1) |

## Follow-ups

| ID | Follow-up | Owner | Needed by |
|---|---|---|---|
| F-1 | Counsel review of statements 1 to 7 against the checklist below | Founder with counsel | Before beta |
| F-2 | A clean-up requirement for outbox rows, dedupe markers, failure records and idempotency keys (statement 8); until it merges, nothing expires and the routes keep returning identifiers rather than personal data | Engineering, sequence change for the owner | Before beta |
| F-3 | Retention periods for payments, audit records and claims evidence: the legal minimums | Founder with counsel and a CPA | Before the paid pilot (with FD-10 to FD-12) |
| F-4 | Retention of other media classes (property documents, work-order evidence, contractor and technician credentials), of observability data and of data stored on devices | Founder; engineering proposes values | With the owning requirements (Waves 1 to 5) |
| F-5 | No requirement before FIX-PROD-005 (Wave 11) owns retention or deletion; each owning domain's requirements must carry the rules above when they are written | Engineering, requirement authoring | When Wave 1 requirements are written |
| F-6 | Legal and claim hold mechanics | Trust & Risk requirements (FIX-RISK-001 to 005) | Wave 1 |

## Counsel status

Recommended before beta. The repository records no legal analysis of these questions:

1. Applicability of the Texas Data Privacy and Security Act and any other state law to Fixora's data, and the consumer rights it requires.
2. Audio recording consent when narration may capture other people in the home.
3. Images of children, guests and other people in home video; whether guidance, confirmation and review (statement 4) is sufficient.
4. Passing photos and video to a home's next owner with the seller's consent (statement 6).
5. Disclosure of AI vendor safety retention (statement 7) and the contract terms that enforce it.
6. Keeping anonymised property history after account deletion (statement 2) and its disclosure.
7. Minimum retention for payment, tax, audit and claims records (F-3).

## Amendment 2026-11-02: a fifth consent for the waitlist

| Record | |
|---|---|
| Amends | Statement 1 (separate consents), which lists four consents |
| Decided | 2026-11-02 |
| Decided by | Founder (Nawaz), in the founder decision round of 2026-11-02 (ADR-0011 open decision OD-0011-3), recorded in PR #146 |

**Decision.** A new, fifth consent is added to the separate, individually withdrawable consents of statement 1: the **waitlist** consent, whose purpose is "contact me when Fixora serves my area". It covers keeping an out-of-area homeowner's waitlist details, which the consequences table ("Waitlist entries") already required a consent for. Statement 1 above is not rewritten; it now reads together with this amendment.

**Consequences (engineering reading).** FIX-ID-001 seeds the consent type with the other four; joining the waitlist (FIX-HOME-006, FIX-HO-002) works once the type exists and the homeowner has granted it; withdrawing it removes the homeowner's waitlist entries (FIX-HOME-005). The consent wording is legal text for counsel under F-1 and is not invented; until counsel reviews it, it is a governed placeholder marked "not for release".

## Amendment 2026-11-14: statement 7, the vendor safety-flag exception

| Record | |
| --- | --- |
| Amends | Statement 7 (AI vendors), which caps vendor retention of customer media at 30 days |
| Decided | 2026-11-14 |
| Decided by | Founder (Nawaz), in the owner session of 2026-11-14, choosing option 2 of the three options recorded in `anthropic-terms-review-2026-11-14.md` |
| Related | OD-W2-09; ADR-0016; the filed Anthropic terms and DPA (`anthropic-commercial-terms-2025-06-17.pdf`, `anthropic-dpa-2025-02-24.pdf`) |

**Decision.** Statement 7 reads, as amended: "An AI vendor may keep customer media for safety and
abuse monitoring for at most 30 days, under contract, and never for training — except content
flagged by the vendor's automated safety systems, which the vendor may retain longer under its
contract terms. The privacy notice discloses both the 30-day rule and the flagged-content
exception."

**Why.** The selected vendor's published terms (OD-W2-09 review) delete API content within 30 days
by default but retain safety-flagged content up to 2 years (classification scores up to 7 years),
and the DPA's end-of-agreement deletion excepts data "necessary to combat harmful use of the
Services" (H.1.b.iii) with no stated bound. The founder weighed obtaining a cap or zero-data
retention, amending the statement to disclose the exception, or leaving the item open, and chose
disclosure: it is honest, immediate, and the exception applies only to content the vendor's safety
systems flag.

**Consequences (engineering reading).** The "Media sent to AI vendors" row of the consequences
table reads with this exception. The privacy-notice wording that discloses it follows the governed
interim path of round 16 (owner-reviewed interim, counsel supersedes); follow-up 5 (counsel review
of the statement-7 disclosure) now covers the exception too. No code changes: the vendor's
retention is the vendor's; nothing in the platform stores a vendor retention value.

## Amendment 2026-12-29: a sixth consent for voice input

| Record | |
| --- | --- |
| Amends | Statement 1 (separate consents), read with the amendment of 2026-11-02 |
| Decided | 2026-12-28 |
| Decided by | The founder direction of 2026-12-28, statement 7 (`founder-direction-2026-12-28-business-policies.md`). This amendment transcribes it and decides nothing more |

**Decision, transcribed.** "Voice input requires separate, explicit, revocable consent. Preserve non-voice alternatives."

**Consequences (engineering reading).**

- One key, `voice_input`, joins the separate, individually withdrawable consents of statement 1. Its one purpose is turning a person's own speech into text for a form. `audio_narration` keeps its own purpose; neither stands in for the other.
- One key serves homeowners and technicians (OD-W12-06 option A, "for homeowners and technicians"; the owner's request of 2026-12-23).
- **No wording is decided.** It is legal text for counsel (F-1). Until it exists the consent cannot be granted, voice input is not offered, and a draft marked not for release is kept in the repository and shown nowhere.
