# FIX-ID-006 - Customer & Identity: homeowner privacy controls and data export

**Status:** IN PROGRESS (Parts A, B and C implemented and awaiting merge; DONE only by the reconciliation after the merge)  
**Wave:** 2 - Diagnosis  
**Sequence:** 16 of 20  
**Priority:** P0  
**Owner:** customer-identity  
**Participating domains:** Customer & Identity (consents, closure, deletion request, export); Home Intelligence and Diagnosis & AI (their export sections and deletion consumers, through events); Trust & Risk (hold query)  
**Client applications:** Homeowner (`apps/homeowner`, Account/Privacy screens)  
**Dependencies:** FIX-ID-004, FIX-ID-005, FIX-HOME-005, FIX-HO-001, FIX-DIAG-004, FIX-DIAG-008, FIX-DATA-007, FIX-RISK-002, ADR-0011, ADR-0014  
**Required reading:** Customer & Identity Domain Specification sections 5 to 10, 16 and the FIX-ID-004 amendment; Data Architecture section 25; Homeowner App Specification sections 4, 10 and 17; ADR-0011 ("Account closure", "Account deletion"); ADR-0014 (recent sign-in); FD-14 statements 1 to 3; counsel brief questions 1, 2 and 8; FIX-ID-002 to FIX-ID-004 and FIX-HO-001 records; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before the Wave 1 exit gate as a whole. Part of it could: the consent overview and withdrawal screens need only FIX-ID-005 and FIX-HO-001, but the screens live in `apps/homeowner` (the FIX-HO-001 file-ownership rule), and the export and deletion parts need counsel (OD-W2-07, OD-0011-2). The export of diagnosis media also needs FIX-DIAG-004. The catalog places it in Wave 2 "before the first invited homeowners". The owner has not approved any early start.

**Plan amendments (2026-11-12, `docs/implementation/FIX-ID-006-plan.md`):** the requirement ships in three parts. **Part A** (consent overview and history, closure behind a recent sign-in, `RequestAccountDeletion` / `CancelAccountDeletion` / `GetAccountDeletionStatus`, the workflow predicate, the Account/Privacy screens): built. **Part B** (Identity's ADR-0017 intent protocol, AC-07): built. **Part C** (export, AC-04 to AC-06, with founder round 15's values): built, switched off until the owner-cued composition (`docs/runbooks/account-erasure.md`). Closing an account opens a deletion request (counsel round 14, plan D5); an explicit request does not close the account.

## Business Objective

Give a homeowner the privacy controls the specification promises: see and withdraw each consent, close the account, ask for deletion, and ask for a copy of their data, with the server data-export operation (`PrivacyExportPreparation`) that gathers each domain's data, including diagnosis media. Needed before invited beta (FD-14: "required before beta").

## User / Actor

The signed-in homeowner (any household role for their own data); a platform administrator for support actions.

## Preconditions

- FIX-ID-004, FIX-ID-005, FIX-HOME-005 (part A), FIX-HO-001, FIX-DIAG-004 and FIX-DIAG-008 (raw-media retention and deletion) are DONE.
- Counsel's answers on deletion timing and rights are recorded, or the safe defaults below apply (OD-W2-07).
- Recent-sign-in (15 minutes) is enforced for closure, deletion and sign-in email change (ADR-0014).

## Trigger

The homeowner opens Account then Privacy.

## Primary Flow

1. Consent overview: show each of the five consents with its current state and history, from `GetEffectiveConsent`; grant or withdraw each independently (existing operations); show the placeholder purpose text "not for release".
2. Close account: requires recent sign-in; calls `CloseAccount`; the screen says that closure changes the account state and deletes nothing yet, unless counsel decides otherwise (OD-0011-2).
3. Request deletion: a new operation `RequestAccountDeletion` (proposed amendment A-5) records the request, requires recent sign-in, is cancellable during the delay, and feeds the `AccountDeletionWorkflow` of FIX-ID-004. The delay and selection predicate are the governed placeholder; in any real environment nothing is deleted until OD-0011-2 is decided.
4. Request export: `RequestDataExport` records the request and publishes an export-requested event; each domain's consumer builds its section from its own data and writes it to a private object under `exports/privacy/`; Customer & Identity assembles the manifest and `GetPrivacyExportStatus` reports progress; the homeowner downloads through a short-lived signed read. Format, contents and deadline wait for counsel (OD-W2-08); the placeholder export is clearly marked and contains only identifiers and a media list.
5. Expired exports are deleted by a retention class (30 days is a proposal, not a decision: OD-ID-006-02) registered in `@fixora/platform-retention`.
6. Staff can see request status and failures; they cannot read the export contents.
7. Mark the closure of the wave-1 note in FIX-HOME-005 part B (waitlist removal) as delivered with FIX-HOME-007, not here.

## Alternative Flows

- A last owner closing the account promotes the earliest member (existing rule, ADR-0012 R20); the screen warns first.
- A suspended account can still withdraw consents and close itself (existing invariant).

## Failure Flows

- Recent sign-in missing: step-up prompt, no change made.
- Hold query failing or hold active: deletion is not performed and the person is told the request is pending, without the reason if the hold is legal.
- Export section failing in one domain: export marked incomplete with a support path, never a silent partial.
- Duplicate request: the earlier one is returned.

## Owned / Referenced Entities

Consent, TermsAcceptance, User state (owned); new request records for deletion and export (owned by Customer & Identity); other domains' sections are theirs.

## State Transitions

Deletion request `REQUESTED -> CANCELLED | DUE -> COMPLETED | HELD`; export request `REQUESTED -> PREPARING -> READY | FAILED -> EXPIRED`. Proposed, the specification defines neither.

## Business Rules / Invariants

- Consent history is append-only; withdrawal never rewrites the past.
- Deletion respects FD-14 statements 2 and 3 and holds (ADR-0011).
- Export reaches other domains by events, not by reading their tables (T1, T3).
- Only the data subject (and a signed-in session with recent sign-in where required) can request or download.

## Policy Decisions

None evaluated; the hold query is consulted by the deletion consumers.

## Authorization

Own-data permissions for the signed-in user; staff view permission for status only.

## API Contracts

Consent overview and history routes (existing queries), deletion request and cancel, export request, status and download-link routes; all in `contracts/api/openapi.yaml`.

## Events Published

Export-requested, export-section-ready and export-ready events; deletion request events (names fixed by the plan, registered in the event registry).

## Events Consumed

Export-requested (by Home Intelligence and Diagnosis consumers); deletion due (existing).

## Background Jobs

Customer & Identity `PrivacyExportPreparation` (assembly, expiry); `AccountDeletionWorkflow` (existing, selection predicate now includes requests).

## Data Changes

New request tables in `identity`; retention class for export objects; seeds for permissions.

## R2 Objects

`exports/privacy/` private objects; downloads by short-lived signed read after authorisation; never public.

## Redis Usage

None.

## Idempotency

Request operations are idempotent per user and kind while one is open.

## Concurrency

Version on request records.

## Audit Requirements

Audit every request, cancellation, download link issue and completion, naming the actor by internal id (FD-14 statement 3).

## Observability

Request counts and ages; export duration per domain; overdue requests (relative to the deadline once counsel sets one).

## Security / Privacy

RESTRICTED handling of export objects; no export content in logs; downloads require authentication and recent sign-in is considered for the download (plan decision); data about other household members is excluded or marked per counsel.

## Offline Behavior

Online only.

## Realtime Behavior

None.

## Ops Fallback

Failed or overdue requests appear in the job failure list for staff; an Operations case arrives in Wave 8.

## Feature Flags

None.

## Acceptance Criteria

- AC-01 All five consents show state and history and can be changed independently from the screen.
- AC-02 Closure and deletion request require recent sign-in; without it nothing changes.
- AC-03 A deletion request can be cancelled before due; nothing is deleted in a real environment while OD-0011-2 is open.
- AC-04 An export request produces an export that includes sections from Customer & Identity, Home Intelligence and Diagnosis (including a media list) and fails visibly if one is missing.
- AC-05 The export object is private; the download link is short-lived and issued only to the requester.
- AC-06 Expired exports are deleted by the retention job.
- AC-07 A held subject is not deleted and the request stays pending.
- AC-08 Another user cannot request, see or download this user's export (404).
- AC-09 Audit rows exist for each request step with no content.
- AC-10 Screens have all required states and pass accessibility checks.
- AC-11 Placeholder texts are marked "not for release".

## Unit Tests

Request state machines; section assembly.

## Integration Tests

End to end on PostgreSQL and the memory object store across the three domains; hold and failure paths.

## Contract Tests

OpenAPI and event schemas.

## E2E Tests

Playwright: consent toggles, request deletion and cancel, request and download export.

## Failure Tests

Hold, missing section, step-up missing, duplicate.

## Out of Scope

- Deleting anything in a real environment before OD-0011-2.
- The content of consent and privacy text.
- Account recovery, sign-in email change screens (provider-hosted).
- Marketing preference screens beyond the consent (Engagement, Wave 7).
- Provider-side deletion at the identity vendor unless counsel requires it (brief question 1.4).
- Waitlist removal consumers (FIX-HOME-007).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0011-2 | Deletion timing and whether closure is a deletion request | Founder with counsel | Real deletion |
| OD-W2-08 | Export scope, format, deadline — DECIDED 2026-11-14 (round 15): JSON archive (per-domain JSON + index, zip), async with 24h target / 30-day outer deadline; other household members' personal data excluded | Counsel then founder | Real export content |
| OD-ID-006-02 | Retention of finished export files — DECIDED 2026-11-14 (round 15): 7 days | Founder | Expiry value |
| OD-W2-11 | Hold protocol | Founder (ADR) | Deletion consumers |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier HIGH (operating model section 3); `/security-review` run
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
