# FIX-HO-004 - Start diagnostic intake

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 08 of 20  
**Priority:** P0  
**Owner:** client/homeowner  
**Participating domains:** Diagnosis & AI (commands and queries); Home Intelligence (property to diagnose); Trust & Risk (server-evaluated safety check, never called by the client)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-001, FIX-HO-003, FIX-DIAG-002, FIX-DIAG-005, FIX-HOME-005  
**Required reading:** Homeowner App Specification (sections 2 to 5, 7, 8, 10, 11, 14, 16, 17, 19 to 22); Client & Experience Architecture Standard (sections 3 to 8, 15 to 17, 21 to 26); API & Contract Specification sections 17 to 21; `apps/homeowner/README.md`; `packages/api-client/README.md`; `packages/auth-client/README.md`; FIX-HO-001 to FIX-HO-003 records (shell, generated client, E2E harness); Diagnosis & AI Domain Specification sections 5, 7, 8, 17; business plan section 8.3; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before the Wave 1 exit gate (FIX-VS-001), in the sequence as approved. Reason: it extends `apps/homeowner` and runs on the shell, generated client, session and E2E harness that FIX-HO-001 owns, and needs a signed-in household and an onboarded property (FIX-HO-002 and FIX-HO-003, merged with FIX-VS-001 last). Stacking it on FIX-HO-001's branch, as Wave 1 did for FIX-HO-002 (2026-11-03 Q5), would be a new owner decision; none was given. The owner has not approved any early start.

## Business Objective

Let a signed-in homeowner choose a property and an issue, answer the guided questions and the safety questions, and submit the case, so that the capture step (FIX-HO-005) can start. Journey: Homeowner App Specification section 7, "Diagnose a Problem": start diagnosis, guided questions, safety check.

## User / Actor

An authenticated homeowner or household member with a property they may edit.

## Preconditions

- FIX-HO-001, FIX-HO-003 and FIX-DIAG-002, FIX-DIAG-005 are DONE on `main`.
- The homeowner origin is allowed by the API CORS list (already for Wave 1).
- At least one placeholder intake question set exists as governed data (OD-W2-03 supplies the real one).

## Trigger

The homeowner opens `/diagnose` from the home screen or the property dashboard.

## Primary Flow

1. Show the start screen: pick the property (from the household's properties) and describe the issue in the homeowner's own words; show nothing about AI that the server has not stated.
2. Call `POST /api/v1/diagnostics` through `@fixora/api-client` with an idempotency key; keep the draft case id.
3. Show the intake questions the server returns for the case (dynamic by trade and problem; the client renders, it decides nothing), save each answer (`RecordIntakeAnswer`), preserving answers across reloads and session expiry (Homeowner App Specification section 10, 11).
4. Show the safety questions. The client never decides danger: a "stop" instruction appears only when the server returns it (the deterministic check runs at submit). Emergency wording is server data and a governed placeholder until counsel and the founder approve it (OD-W2-04, OD-W2-07).
5. Submit; on 200 move to `/diagnose/capture` (FIX-HO-005); on a safety escalation show the server's escalation screen instead (FIX-HO-007 owns the full result view; this requirement shows the stop message).

## Alternative Flows

- A homeowner with no property is sent to property onboarding (FIX-HO-002).
- A homeowner on an out-of-area property sees what the server says about service availability; the content is OD-W2-03.
- A member without edit permission sees the access-denied state.

## Failure Flows

- Every screen defines loading, empty, error, retry, conflict, access-denied, session-expired and offline states (Client Standard sections 8, 25, 26).
- Server unavailable: draft kept locally, retry offered, no duplicate case (same idempotency key).
- Policy port failing at submit: retryable message and a support path, nothing submitted.

## Owned / Referenced Entities

Reads: property, household. Writes only through Diagnosis commands.

## State Transitions

Server states `DRAFT` and `SUBMITTED` shown as "in progress" and "sent"; the client holds none.

## Business Rules / Invariants

- Business rules stay server-side; no safety or trade logic in the client.
- Preserve the distinction between AI preliminary guidance and technician-confirmed scope in every label.
- Draft answers are local UI state and non-authoritative (Client Standard section 3).

## Policy Decisions

Server-evaluated safety check at submit (FIX-DIAG-002). The client shows its outcome only.

## Authorization

Route guards improve UX only; the API authorises (permissions of FIX-DIAG-002).

## API Contracts

`POST /api/v1/diagnostics`, `GET /api/v1/diagnostics/{id}`, answer route, `POST /api/v1/diagnostics/{id}/submit`, from the generated client only.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

One key per intent: create, each answer, submit; reused on retry, replaced on user edit.

## Concurrency

Case version sent as expected version; conflict state shown.

## Audit Requirements

Server-side only.

## Observability

Funnel events defined by name (started, question answered, safety shown, submitted); no answer text, no address, no email in any event or log.

## Security / Privacy

No health or safety free text in URLs or analytics; no caching of case responses by service worker (none exists in Wave 2 for diagnosis data); `Cache-Control: no-store` on authenticated pages.

## Offline Behavior

Online-first. Allowed: keep a draft of answers locally; do not queue a submit offline (it is a safety-relevant mutation; Homeowner App Specification section 11).

## Realtime Behavior

None.

## Ops Fallback

A "contact support" path on every failure screen; the support channel is a governed placeholder (FD-15).

## Feature Flags

None: no client flag store exists. Rollout of AI result presentation by flag (Homeowner App Specification section 19) waits for a flag requirement.

## Acceptance Criteria

- [x] AC-01 A signed-in homeowner can create a case for their property and answer questions end to end against the real API in E2E.
- [ ] AC-02 Reload and session expiry preserve answers.
- [x] AC-03 A retried create or submit makes one case.
- [x] AC-04 A server stop instruction replaces the flow; nothing in the client can produce one.
- [x] AC-05 Every state of the list in Failure Flows has a screen and a test.
- [x] AC-06 No client call bypasses `@fixora/api-client`.
- [x] AC-07 Accessibility checks pass (keyboard, labels, error association; Client Standard section 22).
- [x] AC-08 No answer content in any log, analytics event or URL (capture test).
- [x] AC-09 A member without edit permission is denied by the API and the screen shows access denied.

## Unit Tests

Form and state tests; rendering of server-provided questions.

## Integration Tests

Client against the composed API with the test provider.

## Contract Tests

Generated client current.

## E2E Tests

Playwright: start, answer, submit; reload mid-way; denied member.

## Failure Tests

Server down; policy down; stale version; session expiry.

## Out of Scope

- Media capture and upload (FIX-HO-005).
- Status and result views (FIX-HO-006, FIX-HO-007).
- Booking (Wave 4).
- Real intake content and trades (OD-W2-03).
- Installability and offline queue (FIX-HO-018, FIX-HO-019).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-03 | Trades, supported job types and intake content | Founder (FD-02) | Real questions; placeholders are shown "not for release" |
| OD-W2-04 | Safety question set and emergency wording | Founder and counsel | Real safety screen |
| OD-W2-07 | Counsel review of consent and disclaimer wording | Counsel | Release |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge

## Scope addition (founder decision round 4, 2026-11-05)

Decision: a server safety check runs after the safety questions and before the camera opens; the check at submit stays the final record; submit moves after capture (FIX-HO-005). This requirement therefore (1) calls a new Diagnosis operation (specification amendment A-18) that runs the deterministic check on a draft case without changing it, (2) shows its outcome with the server's wording (`deny` replaces the flow, `allow` and `review` go to `/diagnose/capture`), and (3) no longer submits: Primary Flow step 5 is superseded, and "submit" in AC-03 is proved by the retry tests of the create and of the check, with the submit path left to FIX-HO-005. `RequestMediaUpload` refuses a `deny` on the server, so a stop is not client-only.

## Scope correction (2026-11-05, review)

AC-09 reads "A member without edit permission is denied by the API". ADR-0012 R20 and migration `0024` give both household roles (`owner` and `member`) the case permissions on their household's properties, so a household member is **not** denied. The ADR wins: AC-09 is read as "a principal with no grant on the property is denied by the API and the screen shows access denied". Stated as **not met as written** in the plan; met as corrected here.
