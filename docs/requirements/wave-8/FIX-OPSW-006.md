# FIX-OPSW-006 - Dispatch exception workbench

**Status:** DONE
**Wave:** 8 - Operations Hardening
**Sequence:** 11 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Its workbench part needs only merged Fulfillment routes and may start first in lane B (OD-W8-02, OD-W8-16); its case-link part needs FIX-OPS-002, so the row finishes only after sequence 03.
**Priority:** P1
**Owner:** platform
**Participating domains:** Marketplace Fulfillment (staff routes); Operations (case link, once FIX-OPS-002 exists)
**Client applications:** Operations
**Dependencies:** FIX-OPSW-001, FIX-FUL-002, FIX-FUL-005, FIX-FUL-007, FIX-FUL-008, FIX-SEC-004; case link: FIX-OPS-002; live: FIX-SEC-005 (approved, W8-C3)
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Marketplace Fulfillment Domain Specification with its amendments; `docs/runbooks/dispatch-staging-run.md` and `docs/runbooks/staff-script.md` (the dispatch and takeover legs); the FIX-FUL-005 and FIX-FUL-008 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give staff a screen for the dispatch exceptions they work through the staff script today: see the requests automation could not match, inspect candidates, offer, assign, escalate, and take over a request whose technician can no longer serve it.

## User / Actor

Staff holding the `dispatch.*` permissions (today `platform_admin`; `ops_agent` if OD-W8-03 seeds it).

## Preconditions

- Every dependency is DONE.
- OD-W8-16 decided in founder round 23 (2026-11-27) (A): this row is in the minimal surface before invited users, after FIX-SEC-005.

## Primary Flow

1. `/ops/dispatch`: the open exceptions from `listOpenDispatchExceptions`, with each entry's state, version and closed reason code.
2. A request's workbench: candidates (`generateMatchCandidates`, `getMatchCandidates`), offer (`offerJob`), assign (`assignTechnician`), escalate (`escalateManualDispatch`), each with the effect stated first.
3. Take over a request in `ASSIGNED` or `SCHEDULED` (`takeOverServiceRequest`, a power action: a sign-in within 15 minutes), with a closed reason code, then assign another technician; the screen says it cannot be undone (the runbook's wording of the effect).
4. Read the request's work orders (`listWorkOrdersForServiceRequestAsStaff`).
5. Once FIX-OPS-002 exists: open or link the `OpsCase` for the exception and record the action as a `ManualAction` (a later part; the plan decides whether it is one pull request or two).

> **Note (Part 2, 2026-12-02).** Built: the workbench opens or finds the request's dispatch case (`docs/implementation/FIX-OPSW-006-plan.md` section 11). An action done on the workbench is not a `ManualAction`; the takeover is one when it is done in the case. Gap G-OPSW-006-5, decided A on 2026-12-02 under the owner's standing rule: while a case is linked, the workbench withdraws its own takeover and points to the case.

## Business Rules / Invariants

- "Ops uses owning-domain operations, never direct DB updates" (journey 2).
- Eligibility is checked again on every assignment and never waived (the takeover runbook).
- Reason codes are closed upper-case codes, never free text (the takeover runbook).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`listOpenDispatchExceptions`, `startMatching`, `generateMatchCandidates`, `getMatchCandidates`, `offerJob`, `assignTechnician`, `escalateManualDispatch`, `takeOverServiceRequest`, `listWorkOrdersForServiceRequestAsStaff` (all under `/api/v1/manage/`). No new route unless the plan shows one is needed (a server change in Fulfillment, recorded).

> **Note (Part 3a, 2026-12-24).** One was needed: `getDispatchRequest` (`GET /api/v1/manage/service-requests/{requestId}`), one request in any state, so that a takeover a person decides on can be done from the screen (G-OPSW-006-2; plan section 12).

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; drafts and caches follow amendment A-43 and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-required for authoritative work: no offline mutation queue; on disconnect authoritative actions are switched off and the workspace refetches before re-enabling them (specification section 11; amendment A-43).
- Every action states what it will change and asks for confirmation (section 3); every refusal has its own text; a version conflict refetches.
- Idempotency keys per submission and correlation ids per user action, as the FIX-OPSW-005 screens do; set by the plan.
- Accessibility, analytics events (section 15, identifiers and categories only) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [x] Every dispatch leg of `docs/runbooks/staff-script.md` can be done from the screen against the stubbed API, in a browser test.
- [x] A takeover without a recent sign-in shows the server's `AUTH_RECENT_SIGN_IN_REQUIRED` and a path to sign in again.
- [x] A `VERSION_CONFLICT` refetches and shows the current state; nothing is resent automatically.
- [x] No page holds data outside the access gate (the FIX-OPSW-001 rule, "Pages hold no data").

Evidence, box by box: `docs/implementation/FIX-OPSW-006-plan.md`, section 14. DONE before the Staging proof follows a part-owner's decision of 2026-12-25 (OD-OPSW-006-01); rule R-1 above still holds.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Changing matching rules or eligibility.
- The suspended technician whose visit is under way (OD-FUL-008-01, not decided).
- Booking on a homeowner's behalf (the staff script refuses `createServiceRequest` by design).

## Hand-offs Carried In

- FIX-FUL-008 H-4: "The takeover is a staff-script action only (OD-W4-01); a screen comes with the Operations surface" (`docs/implementation/FIX-FUL-008-plan.md`).
- FIX-VS-004 finding 8: "The staff script's commands are slow to drive by hand ... the Operations workbench (FIX-OPSW-006) removes this" (`docs/implementation/FIX-VS-004-plan.md`, section 10.6).
- OD-W4-01: pulling FIX-OPSW-006 forward "returns to the owner later as its own sequencing decision" (`docs/execution/wave-4/founder-decisions-needed.md`): OD-W8-16.

## Open Decisions

OD-W8-03, OD-W8-16, OD-W8-17, OD-W8-24, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. The pull request that completes it sets it DONE (owner decision of 2026-11-29).
