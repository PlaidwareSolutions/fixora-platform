# Founder Round 34: The Commerce, Operations, Feedback and AI-Rollout Backlog

| Record | |
| --- | --- |
| Date | 2026-12-01 (UTC) |
| Decided by | The owner (nine decision cards in the project thread, each with options, one-line consequences and an engineering recommendation; every answer the recommended option) |
| Related | `docs/adr/ADR-0019-provider-call-idempotency.md` (PC-7); `docs/adr/ADR-0016-ai-diagnosis-provider.md` (the FIX-DIAG-011 dated note); `docs/execution/wave-6/founder-decisions-needed.md` (OD-W6-07, OD-W6-17, OD-RISK-011-01); `docs/execution/wave-7/founder-decisions-needed.md` (OD-ENG-001-01, OD-ENG-003-02); `docs/execution/wave-8/founder-decisions-needed.md` (G-OPS-002-5, OD-OPS-002-01, G-OPSW-006-1, G-OPSW-007-1); `docs/execution/wave-9/founder-decisions-needed.md` (OD-W9-17); `docs/01-business/founder-decisions/founder-round-27.md` |

Engineering ranked the open owner items by how much remaining work each blocks and asked the nine that block a lane now. The rest are listed at the end and stay open with their fail-closed placeholders.

## The owner's answers

1. **ADR-0019 PC-7 amendment: accepted as drafted.** The payments package may rebuild a provider fact from Commerce's stored record of a verified webhook (`restoreRecordedWebhookFact`). It is the same source as that webhook, not a fourth source, under four conditions: the platform webhook receipt exists; the match and the needs-a-person flag are recomputed, never copied; the origin stays `PROVIDER_EVENT` with the original event id; one production caller (the Commerce sweep), held by a source scan. The dated note is added to PC-7 in the same pull request as this record. Unblocks FIX-COM-004 Part 3.
2. **OD-W6-07, payout release: option A for the alpha.** A payout is eligible once the work is complete and there is no open claim, no open dispute, no risk hold, and the payee is active. A person releases each eligible payout; nothing releases automatically. Option B (automatic release after a window and on a schedule the owner names) is to be decided before the paid pilot; no window or schedule is named here. Test money only (OD-W6-09).
3. **G-OPS-002-5, the manual-action keys: option B.** `ops_agent` holds propose, authorize and execute. Executing still needs the kind's owning permission and a recent sign-in, and the second-person rules of OD-W8-04 are unchanged. Replaces the placeholder (C, `platform_admin` only).
4. **Staff reason codes (OD-OPS-002-01, G-OPSW-006-1, G-OPSW-007-1): provisional lists adopted; the owner may edit them later** (the founder round 25 precedent for close reasons). Each list is configuration read by the screen and checked by the server (G-OPSW-006-1 and G-OPSW-007-1 option A).
   - Escalating an Operations case: `SAFETY_CONCERN`, `CUSTOMER_COMPLAINT`, `PAYMENT_ISSUE`, `TECHNICAL_FAULT`, `POLICY_QUESTION`, `DEADLINE_AT_RISK`, `NEEDS_ADMINISTRATOR`.
   - Escalating a manual dispatch: `NO_ELIGIBLE_TECHNICIAN`, `TECHNICIAN_UNRESPONSIVE`, `CUSTOMER_SCHEDULING_CONFLICT`, `OUTSIDE_SERVICE_AREA`, `SAFETY_CONCERN`.
   - Taking over a service request: `ASSIGNED_TECHNICIAN_SUSPENDED`, `TECHNICIAN_UNAVAILABLE`, `TECHNICIAN_DECLINED_LATE`, `CUSTOMER_REQUEST`, `SCHEDULE_AT_RISK`, `SAFETY_CONCERN`.
   - Rejecting a credential: `DOCUMENT_UNREADABLE`, `DOCUMENT_EXPIRED`, `NAME_MISMATCH`, `WRONG_DOCUMENT_TYPE`, `NOT_VERIFIABLE_WITH_ISSUER`.
   - Confirming payment readiness: `PAYEE_DETAILS_VERIFIED`.
   - Rejecting a technician: `REQUIREMENTS_NOT_MET`, `BACKGROUND_CHECK_NOT_CLEARED`, `APPLICATION_INCOMPLETE`, `OUTSIDE_LAUNCH_AREA`.
   - Suspending a technician: `CREDENTIAL_EXPIRED`, `INSURANCE_LAPSED`, `SAFETY_INCIDENT_UNDER_REVIEW`, `COMPLAINT_UNDER_REVIEW`, `CONTRACTOR_REQUEST`.
5. **OD-ENG-001-01, the private feedback questions: five questions, fixed choice only.** Every answer is optional; no star score (round 19), no free text; nothing is published or shown to the technician. With no free text, **OD-ENG-003-02 is answered option C** (no moderation; `SUBMITTED` stays terminal).
   1. Did the technician arrive in the scheduled window? Yes / No
   2. Was the work explained clearly before it started? Yes / Partly / No
   3. Is the problem fixed? Yes / Partly / No / Too early to tell
   4. Was the work area left clean? Yes / No
   5. Would you book us again? Yes / Maybe / No
6. **OD-W6-17, the payment provider: criteria 12 to 14 adopted, and the evidence table starts now.** Engineering prepares the table from each candidate's public pages with sources and dates and no ranking; no account is created and nothing is spent. The pick stays the owner's, recorded as an ADR.
7. **OD-RISK-011-01, a threshold for repeated payment failures: option C.** Decided together with OD-W6-22 option B, when a fraud signal is given a consequence. Until then no threshold signal kind exists; staff see the count in the signals read.
8. **The ADR-0016 dated note (FIX-DIAG-011, decision D-17): accepted.** The AI model, prompt and rule versions the diagnosis worker runs come from an audited rollout record (proposed by one staff member, approved by a second, OD-W9-17) instead of sealed environment variables; the worker sends nothing when no rollout is active. Provider, key, `DIAGNOSIS_AI_PROVIDER=none` and the beta gate are unchanged; a provider change still needs a founder decision and its own ADR. The note lands with the FIX-DIAG-011 pull request, which only the owner merges.
9. **OD-DIAG-011-01, how the owner's approval of a model switch is recorded: a decision reference.** The approving staff member cites the owner's recorded decision (a founder-round or decision record reference) on the rollout; without the citation a model-version rollout cannot activate. Carries out founder round 27 (the owner personally approves each model version switch).

## Not asked in this round (still open, placeholders stand)

- OD-W9-17: already decided in founder round 27; nothing to ask.
- OD-W8-13 (staff hostnames, Cloudflare Access, allow-lists): owner actions at the lead's cue once FIX-SEC-005 merges.
- OD-W8-09 (creating markets): deferred until a second market is planned.
- OD-W8-11 (minimum waitlist count), OD-ID-009-03 (staff account review interval), OD-W8-04 (the money amount for a second person): owner values; none blocks current work.
- G-SEC-005-3 (staff sign-outs after sleep or redeploy) and G-SEC-005-4 (email-code rate limit): before the FIX-SEC-005 live proof.
- Every retention period and every counsel, CPA and broker item.
