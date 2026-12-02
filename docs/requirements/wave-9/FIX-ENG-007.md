# FIX-ENG-007 - Engagement: promotional delivery from Growth

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** unnumbered row (`-`) after sequence 07 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Follows FIX-GROW-004 (the row is Part A) and precedes the follow-up FIX-GROW-004 Part B and FIX-VS-011. It depends on Part A only, so no row cycle exists with FIX-GROW-004.
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement; Customer & Identity (consent through its consent port, preferences, contact address; the `marketing` topic is its amendment, below); Growth (the send request)
**Client applications:** Homeowner (the inbox of FIX-HO-017 shows the notice; the `marketing` topic on the preferences screen is a homeowner client follow-up on FIX-HO-017, not this row's code)
**Dependencies:** FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ENG-006, FIX-ID-002 (the consent port `GetEffectiveConsent`), FIX-ID-008, FIX-HO-017, FIX-GROW-004 Part A; the Customer & Identity `marketing`-topic amendment (owner customer-identity)
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`, section 10 and the Wave 7 notes); `docs/implementation/FIX-ENG-004-plan.md` ("Not consumed", hand-off H-2); Architecture Constitution section 24; FD-14 statement 1; `docs/01-business/founder-decisions/counsel-annex-messaging-2026-11.md`; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Draft written with correction W9-C6 (`docs/execution/wave-9/outline.md` section 8), approved in founder round 27 (2026-11-28) (OD-W9-01 A; `docs/01-business/founder-decisions/founder-round-27.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Deliver a Growth send request as a promotional notice through the channels the founder switches on, rechecking consent, preference, suppression and frequency at delivery, with a working unsubscribe, and report the outcome back to Growth.

## Primary Flow

1. Consume `CAMPAIGN_SEND_REQUESTED` (today "not consumed ... (Growth, Wave 9)", FIX-ENG-004 plan), idempotently, creating one promotional notification per request.
2. Recheck immediately before delivery: marketing consent (read live through the Customer & Identity consent port, `GetEffectiveConsent`, FIX-ID-002, under ADR-0011's port graph), the `marketing` communication topic, suppressions, the frequency and quiet-hours policy (OD-W9-05); any uncertainty suppresses.
3. Deliver in-app and by email through the FIX-ENG-006 channel on the marketing stream (OD-W9-03 option C, founder round 27: built for both, information only, only to homeowners who granted the marketing consent). Both stay switched off for real people until counsel answers (OD-W9-22) and an email provider is picked (OD-W7-15, OD-W9-23, deferred); until then test addresses in the provider's test mode only.
4. A promotional template class with the unsubscribe or preference link counsel requires (OD-W9-22). The link carries a signed, single-purpose token naming only the recipient reference and the `marketing` topic, never a contact address; its lifetime follows counsel's opt-out timing (OD-W9-22) and is set by the plan with no value invented here. An unsubscribe creates a suppression at once and asks Customer & Identity, through its own command, to switch the `marketing` preference off; Engagement never writes `identity` tables.
5. Carry the campaign recipient reference on `NOTIFICATION_SENT` and `NOTIFICATION_FAILED` so Growth can move the recipient (outline A-1).

## Named parts outside this row

- **Customer & Identity amendment (owner customer-identity).** The `marketing` topic in the communication preference vocabulary (`identity.communication_preferences` holds `service_updates` and `account_notices` today; IDN2-F2 follow-up, Wave 7 outline H-9). Delivered by its owner as a Customer & Identity part with its own plan; this row depends on it and does not write it.
- **Homeowner client follow-up on FIX-HO-017.** Showing and changing the `marketing` topic on the preferences screen; owned by the homeowner client, after the Customer & Identity amendment.

## Business Rules / Invariants

- Engagement decides how, never who (Constitution section 24); a provider timeout is never delivered.
- Transactional notices are unaffected: a marketing suppression never stops a service notice.

## Security note

The unsubscribe link changes a person's preference without a session, so a forged, replayed or guessed token must change nothing: signed with a key held behind the secrets adapter (FIX-SEC-001), single-purpose, verified server-side before any change, and refused (with no hint whether the recipient exists) when invalid or expired. Independent review at tier HIGH and `/security-review` before ready.

## Out of Scope

SMS and push (kept out of Wave 9 (proposal), as round 19 did for Wave 7); audience selection (Growth); referrals (FIX-ENG-008); the `marketing` topic itself (Customer & Identity) and the preferences screen (homeowner client follow-up).

## Open Decisions

OD-W9-03, OD-W9-05, OD-W9-22, OD-W9-23.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
