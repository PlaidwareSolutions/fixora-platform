# FIX-HO-006 - Diagnostic processing status

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 10 of 20  
**Priority:** P1  
**Owner:** client/homeowner  
**Participating domains:** Diagnosis & AI (status query and stream)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-005, FIX-DIAG-002, FIX-DIAG-004, FIX-API-006  
**Required reading:** Homeowner App Specification (sections 2 to 5, 7, 8, 10, 11, 14, 16, 17, 19 to 22); Client & Experience Architecture Standard (sections 3 to 8, 15 to 17, 21 to 26); API & Contract Specification sections 17 to 21; `apps/homeowner/README.md`; `packages/api-client/README.md`; `packages/auth-client/README.md`; FIX-HO-001 to FIX-HO-003 records (shell, generated client, E2E harness); FIX-API-006 plan; Diagnosis & AI Domain Specification section 5; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before the Wave 1 exit gate: it follows FIX-HO-005 in `apps/homeowner` and needs the SSE route of FIX-DIAG-004 and a signed-in client. The owner has not approved any early start.

## Business Objective

Show the homeowner where the case is while the media and AI pipeline runs, including the waits for more evidence and for a person, without keeping a request open and without ever implying a result that does not exist.

## User / Actor

The homeowner who submitted the case.

## Preconditions

- FIX-HO-005 is DONE.
- `GET /api/v1/diagnostics/{id}/events` exists or the plan chooses polling (Homeowner App Specification section 12).

## Trigger

Upload completes, or the homeowner reopens an active case.

## Primary Flow

1. Fetch `GetAnalysisStatus`; show a plain-language step list derived from the server state (received, processing, analysing, with a person, ready, more evidence needed).
2. Use the SSE stream or polling; on every reconnect refetch the authoritative state and never assume events were not missed (section 12).
3. On `MORE_EVIDENCE_REQUIRED` show what is needed and return to capture with the server's reason code.
4. On review states say a person is looking at it; show a turnaround only if the server provides one (the target is the founder's: OD-W2-05).
5. On `PRELIMINARY_RESULT_READY` link to the result (FIX-HO-007); on a safety escalation show the stop message at once.
6. Show a failure state with a support path when the case is stuck beyond a server-provided age.

## Alternative Flows

- The homeowner may leave and come back; the status page is resumable from the home screen ("resume active issue").

## Failure Flows

- Stream drops; server error; case not found (404); access denied; session expired; offline (read-only last status marked stale).

## Owned / Referenced Entities

Reads case status.

## State Transitions

Displays, never changes, server states.

## Business Rules / Invariants

- Status is derived and non-authoritative; refetch on reconnect.
- No copy suggests a diagnosis before `PRELIMINARY_RESULT_READY`.

## Policy Decisions

None.

## Authorization

API authorises; stream routes declare permission and resource (FIX-API-006).

## API Contracts

`GET .../diagnostics/{id}`, `GET .../events`.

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

Reads only.

## Concurrency

None.

## Audit Requirements

None.

## Observability

Time-in-state shown to support via server metrics, not client events with content; client events: status viewed, stream reconnected.

## Security / Privacy

No case content in the stream payload beyond status and ids.

## Offline Behavior

Read-only last known status, marked stale.

## Realtime Behavior

SSE as convenience, polling fallback.

## Ops Fallback

A stuck-case path to support.

## Feature Flags

None: no client flag store exists. Rollout of AI result presentation by flag (Homeowner App Specification section 19) waits for a flag requirement.

## Acceptance Criteria

- [x] AC-01 Each server state maps to one visible step; a table test covers all states.
- [x] AC-02 After a dropped stream the screen refetches and shows the current state.
- [ ] AC-03 `MORE_EVIDENCE_REQUIRED` returns to capture with the reason.
- [x] AC-04 A safety escalation replaces the status with the stop screen.
- [x] AC-05 No request stays open for the analysis.
- [x] AC-06 Offline shows the last status marked stale.
- [x] AC-07 Accessibility: status changes announced to assistive technology.

## Unit Tests

State to step mapping.

## Integration Tests

Client with the API and a scripted pipeline.

## Contract Tests

Generated client current.

## E2E Tests

Status through each state using the fake provider; stream drop.

## Failure Tests

Stream failure, 404, expiry.

## Dated scope note (2026-11-06, FIX-HO-006 plan M4)

AC-03 is met **without a reason code**: no reason for a return to capture exists in the system (review notes are confidential, the analysis keeps an outcome only), and a reason vocabulary is the founder's and counsel's. The status shows the server's wording for the step and returns to capture; a reason is added with that vocabulary. Primary Flow 5 links to the result only when FIX-HO-007 exists (the result read answers in `CUSTOMER_DECISION`, not `PRELIMINARY_RESULT_READY`). SSE is not used; polling is (Preconditions allow it).

## Out of Scope

- The result view (FIX-HO-007).
- Push or email notifications (Engagement, Wave 7).
- Booking.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-05 | Turnaround target for human review | Founder (FD-15) | Whether any time estimate is shown; none is shown by default. The reviewer surface is decided (2026-11-03: alpha script, then FIX-OPSW-001 and FIX-OPSW-005 before the beta); the target stays open |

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
