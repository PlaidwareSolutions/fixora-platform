# FIX-TECH-006 - Technician diagnostic brief

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 13 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Diagnosis & AI and Home Intelligence through the API; Marketplace Fulfillment for the assignment check  
**Client applications:** Technician  
**Dependencies:** FIX-TECH-003, FIX-FUL-002, FIX-DIAG-002, FIX-DIAG-005, FIX-HOME-002, FIX-HO-007 (for the wording rules)  
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show an assigned technician what the homeowner's diagnosis said (clearly labelled as an AI hypothesis, not a finding) and the property context they are allowed to see, before they travel.

## User / Actor

Technicians with an assignment to that service request.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. On an assigned job, fetch the diagnostic brief projection from Diagnosis & AI and the property context from Home Intelligence through their read APIs.
2. Render the preliminary result with the same labels FIX-HO-007 uses: preliminary, not a confirmed scope, no price unless the DTO carries one.
3. Show any safety instruction first and alone, as FIX-HO-007 does.
4. Show media only through short-lived private links the server issues for this assignment.

## Business Rules / Invariants

- Technician finding stays separate from AI analysis (Technician App Specification journey 3); recording findings is Wave 5.
- Access exists only for the assigned technician and ends as the server states (OD-W4-09 for retention of access).
- Raw media is private (Constitution; FD-14 one-year raw media); no public URL.
- A new read projection may be needed: the catalog row has no backend dependency for it, so the plan records which domain adds the technician-scoped read (ambiguity A-6).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

Read projections owned by Diagnosis & AI and Home Intelligence; a technician-scoped authorisation on them is added by the plan if missing.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] Only an assigned technician can read the brief; other technicians and other organizations are refused (negative tests).
- [ ] Labels and safety-first rule match FIX-HO-007.
- [ ] No media is reachable without a short-lived server-issued link.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Confirming or changing the diagnosis (Wave 5).
- Scope and scope change (Wave 5).
- Any AI call (the brief reads stored results).

## Open Decisions

OD-W4-09; ambiguity A-6.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
