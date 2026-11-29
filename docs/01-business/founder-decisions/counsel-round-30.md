# Counsel Round 30: Marketing Annex and Before-Real-Customers Tracker, Approach and Defaults Approved

| Record | |
| --- | --- |
| Date | 2026-11-29 |
| Decided by | The owner (founder decision interview, round 30), relaying the review of outside counsel, the CPA and the insurance broker |
| Sent | The marketing, referrals, analytics and AI-evaluation counsel annex (`docs/execution/wave-9/counsel-annex-draft.md`, questions MA-1 to MA-8, drafted under founder round 27) and the "before real customers" tracker for counsel, the CPA and the broker (`docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`, drafted under founder round 28). The owner sent both on 2026-11-29. |
| Related | Counsel round 14 (the same form), OD-W9-03, OD-W9-07, OD-W9-14, OD-W9-21, OD-W9-22, OD-W11-14, FD-14 |

## What was sent

The owner sent the two documents as PDFs. Each question came with the approach and the safe default the platform already implements or proposes.

## What the professionals approved

The owner's words, in chat on 2026-11-29 (the owner's own report; the professionals' replies themselves are not in the repository): "all professionals have ok the approaches taken. we can proceed." Asked which gates that covers, the owner selected the four items below, and answered "No, approach and defaults only" to the question whether any of them gave concrete values or lists. Everything the owner did not explicitly select or answer is still fail-closed:

- **Audience facts (OD-W9-07, annex MA-3).** Equipment type and past service may be used as audience facts for a campaign, beside the open service region, marketing consent and communication preference chosen in founder round 27.
- **Withdrawn consent and evaluation records (OD-W9-14, annex MA-6).** After a withdrawal of the AI-evaluation consent, the existing evaluation records may be kept de-identified instead of deleted.
- **Real marketing sends (OD-W9-03, annex MA-1 and MA-2).** Information-only promotional messages by email and in-app notice, only to homeowners who granted the marketing consent, are approved in principle.
- **Terms of service and privacy notice for real users (tracker).** The approach to the terms and the notice is approved.

## What remains outstanding (fail-closed until it arrives)

No professional gave a value, a list or a wording. These stay OPEN, exactly as after counsel round 14:

- The final wording of the terms of service and the privacy notice. It arrives as a governed version; nothing is hard-coded, and no real user is onboarded before it exists.
- Frequency limits and quiet hours (OD-W9-05), the attribution window (OD-W9-10) and the marketing email provider and its cost (OD-W9-23, with OD-W7-15). Nothing is sent to a real person before they are decided.
- The dashboard's smallest group size (OD-W9-15) and the retention periods for cases, notes and these records (OD-W8-12).
- Every CPA and broker value in the tracker: sales tax and payee reporting rules, insurance minimums, payment, tax and claims record retention, safety lists, the contractor agreement wording.

## What it unblocks

- The two allowlist entries and the de-identified-retention rule are no longer held back by counsel: the Wave 9 requirements that build them (FIX-GROW-002 audience rules, FIX-INT-004 evaluation records) may implement them as the founder chose, as governed configuration, not hard-coded. Until they are built nothing changes in the running system.
- The marketing chain (FIX-GROW-002 to 005, FIX-ENG-007) may be planned for real sends. A real send still waits on OD-W7-15 (the email provider), OD-W9-05 and OD-W9-23.
- The Wave 11 tracker moves from "sent" to "approach approved": the pre-Production round (OD-W11-03 and the rest of that group) can use it. No Production environment, account or key is created by this record.

## What this record does not settle

- Nothing here changes a requirement, a specification, the catalog or the execution sequence.
- No value was invented. Where a professional named none, the placeholder in the register stands.
