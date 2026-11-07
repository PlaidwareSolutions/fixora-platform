# FIX-HO-007 - Diagnostic result and safety guidance

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 11 of 20  
**Priority:** P1  
**Owner:** client/homeowner  
**Participating domains:** Diagnosis & AI (result query); Trust & Risk (safety decision, server-evaluated)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-006, FIX-DIAG-002, FIX-DIAG-005, FIX-RISK-006  
**Required reading:** Homeowner App Specification (sections 2 to 5, 7, 8, 10, 11, 14, 16, 17, 19 to 22); Client & Experience Architecture Standard (sections 3 to 8, 15 to 17, 21 to 26); API & Contract Specification sections 17 to 21; `apps/homeowner/README.md`; `packages/api-client/README.md`; `packages/auth-client/README.md`; FIX-HO-001 to FIX-HO-003 records (shell, generated client, E2E harness); business plan sections 4.5, 8.5, 8.7 and 11.2; Diagnosis & AI Domain Specification sections 5 and 6; Constitution sections 11 and 12; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before the Wave 1 exit gate: it follows FIX-HO-006 in `apps/homeowner`, and it needs counsel- and founder-approved safety wording (OD-W2-04, OD-W2-07) before any real use. The owner has not approved any early start.

## Business Objective

Show the homeowner the preliminary result: what Fixora thinks, how sure, what is not known, what to do next and, above all, any safety instruction, in words that never present AI output as a technician-confirmed scope or a final price.

## User / Actor

The homeowner who owns the case.

## Preconditions

- FIX-HO-006 is DONE and the result and safety DTOs are in the generated client.
- The safety wording is server data; a governed placeholder is shown "not for release" until approved.

## Trigger

The homeowner opens a result from the status page or home screen.

## Primary Flow

1. Fetch `GetPreliminaryResult`; render the sections the DTO carries: summary, confidence as the server words it, limitations, safety instruction, recommended next step.
2. If the DTO carries a safety escalation, show it first and alone with the server's emergency text; never show DIY guidance beside it (Homeowner App Specification section 7, journey 2).
3. Label every result "preliminary, not a technician-confirmed scope" and show no price or range unless the DTO carries one (OD-W2-06: none in Wave 2).
4. Show "insufficient evidence", "unsupported" and "being reviewed by a person" as normal outcomes, not errors.
5. Offer the next step the server allows: add evidence, ask for a person, or (Wave 4) get a professional; the booking action is hidden until Wave 4 and the screen says so.
6. Show the case close action (`CloseDiagnosticCase`) only if the server allows it.

## Alternative Flows

- A reviewed result shows that a person reviewed it, without internal reviewer details.
- A DIY outcome is never rendered in Wave 2 (OD-W2-04 recommendation); the DTO cannot carry one until an approved catalog exists.

## Failure Flows

- Result not ready (404-class code): back to status; access denied; stale version; session expired; offline (last result marked stale and still carrying its safety text).

## Owned / Referenced Entities

Reads the result.

## State Transitions

None changed except the optional close.

## Business Rules / Invariants

- Safety escalation overrides everything (invariant 3).
- No client-side wording logic: text comes from the server DTO and its versioned templates.
- Preliminary result is not final scope (invariant 5).

## Policy Decisions

The safety decision is the server's; the client displays it.

## Authorization

API authorises; a result of another household answers 404.

## API Contracts

`GET .../diagnostics/{id}/result`, close route.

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

Close uses a key.

## Concurrency

Expected version on close.

## Audit Requirements

Server-side only (result publication and read audit are Diagnosis's).

## Observability

Events: result viewed, safety shown, next step chosen; no content.

## Security / Privacy

No result text in URLs or analytics; no caching of the result DTO beyond session.

## Offline Behavior

Read-only last result, safety text always included.

## Realtime Behavior

None.

## Ops Fallback

A "this does not look right" link opens a support request (placeholder).

## Feature Flags

None: no client flag store exists. Rollout of AI result presentation by flag (Homeowner App Specification section 19) waits for a flag requirement.

## Acceptance Criteria

- [x] AC-01 A ready result renders all DTO sections with the preliminary label.
- [x] AC-02 A safety escalation renders alone, first, with no DIY or booking content.
- [x] AC-03 No price or range appears unless the DTO has one.
- [x] AC-04 Insufficient-evidence, unsupported and in-review outcomes each render a defined screen.
- [x] AC-05 The result of another household answers 404.
- [x] AC-06 Offline shows the last result and its safety text, marked stale.
- [ ] AC-07 Accessibility: safety text is announced first and has sufficient contrast.
- [x] AC-08 Approved wording replaces the placeholder through server data with no client change.

## Unit Tests

Rendering by outcome; label tests.

## Integration Tests

Client with the API.

## Contract Tests

Generated client current.

## E2E Tests

One path per outcome using the fake provider.

## Failure Tests

Not ready, denied, stale, offline.

## Out of Scope

- Booking (Wave 4).
- Estimate display (OD-W2-06, decided 2026-11-03: no figure in Wave 2).
- DIY guidance (OD-W2-04).
- Sharing a result.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-04 | Safety instructions and result wording | Founder and counsel | Real use |
| OD-W2-06 | Whether any price range is shown | Founder (FD-12) | Showing any figure. Decided 2026-11-03: none is shown in Wave 2 |
| OD-W2-07 | Disclaimer and advisory language (FD-13) | Counsel | Release |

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

## Dated scope note (2026-11-06, FIX-HO-007 plan M7 and the review)

The household close is **not built**: `CloseDiagnosticCase` has no route and no household permission, `diagnostic.submit` is not reused, and the new permission is decided when a wave needs the close (lead decision). Unmet and unticked: Primary Flow 6 (the close action), the close route, "Close uses a key" (Idempotency) and "Expected version on close" (Concurrency). An unsupported analysis reads as the in-review screen; a distinct screen needs counsel wording. See `docs/implementation/FIX-HO-007-plan.md`.
