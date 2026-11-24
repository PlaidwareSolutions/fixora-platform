# Founder Round 19: Wave 7 Opened; In-App Plus Email; Private Feedback; FD-13 at the Rule Level

| Record | |
| --- | --- |
| Date | 2026-11-23 (evening, US Central) |
| Decided by | The owner (founder decision interview, round 19, held in chat; six answers) |
| Related | The Wave 7 planning package (`docs/execution/wave-7/outline.md`, `execution-sequence.md`, `founder-decisions-needed.md`), OD-W7-01 to OD-W7-22, FD-13 (`FD-13-warranty-insurance-language.md`), FD-10 (open), the counsel annex `counsel-annex-messaging-2026-11.md` (draft) |

The owner answered the Wave 7 round in chat on 2026-11-23. The round opens Wave 7. Every value the register marks as the founder's (waiting periods, lead times, quiet hours, retention periods, wording) remains undecided; each decision below fixes the rule, not the numbers, and counsel-linked wording still gates release to real people.

## Wave 7 is open

- **OD-W7-01, approved in full**: the order, the lane split, the entry gates and corrections W7-C1 to W7-C11, including all four new rows. The new rows take the next free catalog numbers: **FIX-HOME-008** (Home Intelligence: completed-work learning consumers, service history and installed-part projections), **FIX-HOME-009** (Home Intelligence: warranty and maintenance records), **FIX-ENG-006** (Engagement: delivery channels, provider adapters and delivery webhooks) and **FIX-ID-008** (Customer & Identity: contact addresses for delivery). Wave 7 holds 18 rows. Corrections W7-C1 to W7-C8 are applied to the catalog (`.md` and `.yaml`) the same day; W7-C9 and W7-C10 are recorded (the Phase I exit gate is evidenced by the learning data; payment notices and payment status wait for Commerce, so Wave 7 has no dependency on Wave 6); the specification amendments (W7-C11) land as dated notes with wording closed at planning. The 18 drafts in `docs/requirements/wave-7/` move to READY.
- **OD-W7-02, the messaging foundation may start now**: the Engagement schema, state machines and in-app notifications (sequence 01 to 03, FIX-ENG-001, FIX-ENG-003, FIX-ENG-002) may start beside Wave 5. Wave 5 has priority whenever both are ready. Every other Wave 7 row starts when its real dependencies are DONE.

## The founder's answers

- **OD-W7-03, channels: in-app plus email.** Email stays switched off until counsel answers on consent (OD-W7-12) and the founder picks a provider (OD-W7-15). No text messages and no phone push in Wave 7.
- **OD-W7-06, reviews and referrals: private feedback only.** After a job the homeowner may give private feedback to Fixora. No star scores, nothing published, nothing shown to the contractor as a rating. Referrals move to Wave 9 with Growth.
- **OD-W7-07, sign-off.** Sign-off means "the work was done as described" and says nothing about payment. "Report a problem" goes to a person. A job the homeowner never answers stays open for a person: no automatic close until the founder names a waiting period (FD-10 stays open).
- **OD-W7-08, what a completed job teaches the twin.** Record the technician-confirmed equipment facts, the installed parts, the outcome and a history entry, each with its source. Compute no scores.
- **OD-W7-04, FD-13 (warranty and insurance).** Record only what the homeowner types in, labelled as theirs; show dates; never say a repair is covered; say nothing about insurance. Interim wording is for testing only; counsel approves the wording before real users. FD-13 is decided at this level only and recorded in `FD-13-warranty-insurance-language.md`.

## Lead-adopted under the founder's standing delegation (2026-11-03), not founder decisions

- **OD-W7-12 to 14 (counsel):** engineering drafts a short counsel annex on messaging consent, advisory wording and retention (`counsel-annex-messaging-2026-11.md`, draft); the founder sends it. The answers remain open, and every placeholder stands until they arrive.
- **OD-W7-15 (email provider):** the provider is chosen by the owner from an evidence table against the register's criteria. No provider is chosen.
- **OD-W7-16 and 17 (SMS and push vendors):** deferred: not needed in Wave 7 given OD-W7-03.
- **OD-W7-18 to 22 (product mechanics):** the recommended option of each: the Wave 7 notification list and topic vocabulary (homeowner in-app notices; technician notices deferred), the audited-script fallback for delivery failures, install offered after a completed first task with offline reads limited to the property summary and service history text, non-personal analytics only with no vendor, and technician-confirmed facts recorded with the technician as actor and the work order as source reference.

## Left open, each with its fail-closed placeholder

- **OD-W7-05** maintenance source: no schedule is created and no due state computed.
- **OD-W7-09** completion evidence and history visibility: only the request's creator sees findings, parts and outcome as text; no photo; nothing for a later owner.
- **OD-W7-10** reminders, quiet hours and frequency: no time-based send; no external message without a quiet-hours configuration.
- **OD-W7-11** conversations: none.
- **OD-W7-12 to 14**: counsel's answers (see above). **FD-10** (review window and payout release) stays open.

## What this round does not settle

No requirement has started. Approval does not approve any draft's body, choose a provider, authorise messaging spend, approve any wording for real people or name any period. Each draft needs its plan.

## Addendum 2026-11-24 (owner)

The owner approved the early start of FIX-HO-018 (homeowner PWA install and update, Wave 7 sequence 08) beside Wave 5, which OD-W7-02 above had not named. Wave 5 keeps priority when both are ready, and FIX-HO-018 still holds the `apps/homeowner` owner slot only when it is free. This changes only the start of FIX-HO-018: the sequence, the other entry gates and every decision above stand.
