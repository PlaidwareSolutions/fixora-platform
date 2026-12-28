# FIXORA
# "Before Real Customers" Tracker: What Counsel, the CPA and the Insurance Broker Still Owe

| Record | |
| --- | --- |
| Prepared | 2026-11-28 (first draft; founder round 28 of 2026-11-28, register OD-W11-14 option A) |
| For | The founder's outside counsel (Texas), the founder's CPA and the founder's insurance broker |
| From | Fixora engineering, for the founder |
| Purpose | One list of every answer still owed before real customers, with who is asked, what is asked, which Fixora requirement waits for it, and whether the invited beta waits for it |
| Status | **DRAFT, not sent.** The owner sends it. After review it moves beside the other counsel documents in `docs/01-business/founder-decisions/`. It is drawn only from the Wave 11 planning package (`docs/execution/wave-11/outline.md` sections 3 to 5, `founder-decisions-needed.md` OD-W11-14) and the documents already prepared for counsel, the CPA and the broker; it asks no new question beyond the two Wave 11 raises (deletion in backups and at the processors, items 3 and 4). Nothing here is a legal, tax or insurance conclusion, and no value is proposed. Fixora's systems fail closed on every item until its answer is recorded. |

## How to read the table

- **Who**: the adviser asked; "counsel with the broker" or "counsel with the CPA" means the source document asks both.
- **What is asked**: in one line; the full question, its options and Fixora's current safe default are in the source document named.
- **Waits for it**: the Wave 11 requirement or production switch that cannot pass, or switch on, without the answer (switch numbers R-n are the production refusals of the Wave 11 outline, section 5, lifted one at a time by FIX-PROD-008); every item also appears on the paid-pilot readiness checklist (FIX-PROD-007).
- **Beta-critical**: "Yes" where the source says the answer is needed before any real user or invited user, which includes the unpaid invited homeowner beta; otherwise the source's own timing.
- **Fixora today**: what the system does until the answer is recorded.

## The tracker

| # | Who | What is asked | Source (where it is asked) | Waits for it | Beta-critical | Fixora today |
|---:|---|---|---|---|---|---|
| 1 | Counsel | The text of the terms of service and the privacy notice; accepted or acknowledged; which changes need re-acceptance; the version scheme and records kept; which FD-14 commitments the notice must disclose | Counsel brief question 3 (OD-ID-001-01); `counsel-brief-2026-11.md` | FIX-PROD-005, FIX-PROD-007; the content switches of FIX-PROD-008 | **Yes**: "any real user signing up" (counsel brief, summary) | No terms and no notice exist; no real user can sign up |
| 2 | Counsel | Approved safety templates and recommendation-code lists, safety wording and disclaimers for AI-assisted guidance | Counsel brief question 9 (OD-W2-07 item 6), OD-W2-04; outstanding per `counsel-round-14.md` | FIX-PROD-008 switch R-11 | **Yes**: "for invited users" (`counsel-round-14.md`); "any invited user reaching a result; the beta" (counsel brief, summary) | Interim lists and templates are refused by the release composition |
| 3 | Counsel | How long a backup may keep data of a person who has since been erased, and what must happen after a restore | Counsel brief question 6 (OD-DATA-006-05); OD-W11-05 | FIX-PROD-001, FIX-PROD-005 | Before real data enters Production (Production hosts the beta, W11-C9) | No real data or real file enters Production |
| 4 | Counsel | Whether deletion must reach the processors that hold a person's data (the sign-in provider, the AI provider, and the email and payment providers once chosen), and what proof counsel requires per processor | Counsel brief question 1, sub-question 4; OD-W11-21 | FIX-PROD-005 (the open "proof" column per processor) | Before FIX-PROD-005 passes | Every processor line stays open |
| 5 | Counsel | Engagement's erasure where related records are under a hold | OD-ENG-004-02 (`docs/execution/wave-7/founder-decisions-needed.md`) | FIX-PROD-005; FIX-PROD-008 switch R-12 | Before erasure is switched on | Account and media erasure is switched off |
| 6 | Counsel | The per-trade licence and credential list for the pilot trades, per trade and per person | Licensing annex A-2 (OD-W3-02, FD-06); outstanding per `counsel-round-14.md` | FIX-PROD-007 | Before the first real contractor onboards, which precedes the paid pilot (licensing annex) | No technician can be activated |
| 7 | Counsel with the broker | Contractor insurance types, minimum limits, additional-insured status and the proof standard | Licensing annex A-3 (OD-W3-03, FD-07); outstanding per `counsel-round-14.md` | FIX-PROD-007 | Before the first real contractor onboards | No active policy; nobody is eligible |
| 8 | Counsel | Retention of licence documents, insurance certificates and background-check outcomes | Licensing annex A-4 (OD-W3-09, FD-14 F-4); outstanding per `counsel-round-14.md` | FIX-PROD-005, FIX-PROD-007 | Before the first real contractor onboards | Everything kept, nothing deleted |
| 9 | Counsel | The contractor agreement wording, as a governed version | Licensing annex A-1 (OD-W3-01, FD-05); `counsel-round-14.md` (approach approved, wording outstanding) | FIX-PROD-008 switch R-6 | Before the first real contractor onboards | The agreement reads as not available in production |
| 10 | Counsel | Which planned notices are transactional; consent, opt-out, content and sender rules for email | Messaging annex M-1, M-2 (OD-W7-12); `counsel-annex-messaging-2026-11.md` (drafted, not yet sent) | FIX-PROD-008 switches R-9 and R-13 | Before any email to a real person; M-1 items 4 and 5 also ask about in-app notices to account holders | In-app only; nothing is emailed to a real person |
| 11 | Counsel | Label and disclaimer wording for homeowner-entered warranty and maintenance information, and what a message preview may contain | Messaging annex M-3 (OD-W7-13, FD-13) | FIX-PROD-008 switches R-9 and R-10 | Before real users see the warranty view (the FD-13 release gate) | Interim warranty wording is refused for real users |
| 12 | Counsel | Notice wording for private feedback after a job, and any duty owed to a technician it names | Messaging annex M-4 (OD-W7-13) | FIX-PROD-008 switch R-9 | Before feedback is requested from a real person | No feedback is requested |
| 13 | Counsel | Retention and deletion of notifications, delivery attempts, suppressions, the sending address and feedback; lifting a suppression | Messaging annex M-5 (OD-W7-14, OD-ENG-001-03) | FIX-PROD-005 | Before any expiry or deletion of these records | Deferred retention class; nothing purged |
| 14 | Counsel (with the founder) | Whether Fixora offers any workmanship guarantee, and what technicians may say about parts or workmanship warranties | FD-13 follow-up F-2 (`FD-13-warranty-insurance-language.md`) | FIX-PROD-007 | Before the paid pilot (FD-13) | No guarantee is stated anywhere |
| 15 | Counsel | Customer payment terms, consents, refund and cancellation wording, receipts; the contractor agreement's money terms | Wave 6 package item 3 (OD-W6-12); `counsel-cpa-package-2026-11-wave6.md` | FIX-PROD-008 switch R-15; FIX-PROD-007 | Before real homeowners reach the payment screen | Test money only |
| 16 | Counsel | Disputes and chargebacks, and what evidence Fixora may send | Wave 6 package item 4 (OD-W6-13) | FIX-PROD-007 | Before any real dispute | Test money only |
| 17 | Counsel with the broker | Claims and remediation policy | OD-W6-16 (`docs/execution/wave-6/founder-decisions-needed.md`; links FD-07) | FIX-PROD-007 | Before the paid pilot | No value set; claims handled by a person |
| 18 | Counsel with the CPA | Sales tax on the repair, the parts and Fixora's fee | Wave 6 package item 1 (OD-W6-10; FD-11 F-1; FD-01 F-3) | FIX-PROD-008 switch R-15; FIX-PROD-007 | Before any real charge (before the paid pilot) | No real charge |
| 19 | Counsel with the CPA | Payee identity checks and payout tax reporting | Wave 6 package item 2 (OD-W6-11) | FIX-PROD-008 switch R-15; FIX-PROD-007 | Before any real payout | No real payout |
| 20 | Counsel with the CPA | Retention of payment, tax and claims records, and how account deletion treats them | Wave 6 package item 5 (OD-W6-14); FD-14 F-3 | FIX-PROD-005, FIX-PROD-007 | Before any expiry or deletion of those records (before the paid pilot) | Kept; nothing expired or deleted |

**Counts.** 20 items: counsel alone 14 (items 1 to 6, 8 to 13, 15, 16), counsel with the founder 1 (item 14), counsel with the broker 2 (items 7 and 17), counsel with the CPA 3 (items 18 to 20). Beta-critical: items 1 and 2.

**Added 2026-12-27 (consent wording; not sent, nothing decided).** Two more questions go with OD-W2-07 item 1, the purpose text of the photo, video and voice consents:

- **An outside AI provider.** Must the consent say that photos, video and the written-down voice go to an AI provider outside Fixora, and must it name the provider? The draft says only "automated analysis".
- **Technician access.** Must the consent say that the technician who comes to the home may see the photos and video, and is that the same purpose or a separate choice? The draft says only "a person".

**Sent separately.** The Wave 9 marketing-and-analytics annex (drafted on pull request #482, founder round 27) goes with the messaging annex; marketing stays off for real people until it is answered, and no Wave 11 requirement waits for it.

**Note 2026-11-29 (added after the draft; not in the counts above).** The homeowner's "report a problem" statements (FIX-HO-014 Part 3, `service.customer_concerns`) are the person's own free text kept under the OD-W5-11 deferral: never deleted, so an account-deletion request cannot remove them today (OD-HO-014-02, `docs/execution/wave-7/founder-decisions-needed.md`). Counsel is asked, with item 20's sibling question for service records (FD-14 F-4), what erasure must do to them, and whether the 30-day copy of the statement in the HTTP idempotency record (FD-14 statement 8) is acceptable. Waits for it: FIX-PROD-005. Fixora today: rows kept, erasure off for real people.

## What Fixora asks each adviser to return

1. **Counsel**: items 1 to 20 as each source document's "What Fixora asks counsel to return" section states it; items 1 and 2 first, because the invited beta waits for them.
2. **The CPA**: items 18 to 20, as the Wave 6 package states them.
3. **The broker**: items 7 and 17, as the licensing annex and the Wave 6 register state them.

Each answer is recorded as a founder decision or an amendment to the founder decision it belongs to, and the system's placeholders are replaced with the recorded values by one reviewed change per switch (OD-W11-20). Nothing is switched on for real people until then.

## Sources

- `docs/execution/wave-11/outline.md` (section 3, who does what; section 4, H-8, H-11, H-19 to H-22; section 5, refusals R-6 to R-15)
- `docs/execution/wave-11/founder-decisions-needed.md` (OD-W11-05, OD-W11-14, OD-W11-21; round 28)
- `docs/01-business/founder-decisions/counsel-brief-2026-11.md`, `counsel-round-14.md`, `counsel-annex-licensing-2026-11.md`, `counsel-annex-messaging-2026-11.md`, `counsel-cpa-package-2026-11-wave6.md`
- `docs/01-business/founder-decisions/FD-13-warranty-insurance-language.md` (F-2), `FD-14-retention-consent.md` (F-3, F-4)
- `docs/execution/wave-6/founder-decisions-needed.md` (OD-W6-16), `docs/execution/wave-7/founder-decisions-needed.md` (OD-ENG-004-02)
