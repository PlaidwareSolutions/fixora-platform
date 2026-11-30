# FIX-OPSW-006 - Phase 1 Plan and Implementation Record (Dispatch exception workbench, Part 1)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-006.md` (Wave 8, sequence 11 of 30, P1; owner platform; client Operations; dependencies FIX-OPSW-001, FIX-FUL-002, FIX-FUL-005, FIX-FUL-007, FIX-FUL-008, FIX-SEC-004; case link: FIX-OPS-002; live: FIX-SEC-005). Review tier **HIGH** (staff authority over who serves a homeowner's request, an irreversible staff power action). `/security-review` before ready.
**Branch / worktree:** `req/FIX-OPSW-006-dispatch-workbench`, `/Users/nawaz/projects/fixora-wt-opsw006`, from `origin/train/3-base` at `e7d97821` (FIX-OPSW-007 Part 1 included).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option (sequencing, evidence, process and product mechanics auto-adopted, 2026-11-03). No founder, legal or commercial value is set: no reason-code list, no age threshold, no wording of a legal kind.
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs; no staff member uses real data before FIX-SEC-005 and its live proof); OD-W8-16 A (this row is in the minimal surface before invited users, after FIX-SEC-005); OD-W8-24 A (`takeOverServiceRequest` is already a power action, FIX-FUL-008); OD-W8-26 A (section 15 event names, identifiers and categories only; axe plus a recorded keyboard pass; Chromium only until G-MGMT-001-3); OD-W8-27 A (the staff script stays the current path for every dispatch leg until this screen is live on Staging and has passed its part of FIX-VS-009); OD-W8-03 B (until FIX-ID-009 seeds `ops_agent`, `platform_admin` holds every key used here); OD-W8-17 A (manual actions through FIX-OPS-002: the case link of Part 2).
**Server, contract, migration, event:** none. Client only: no route, operation, permission, table, event or configuration key is added. No count pin moves (section 6).

## 1. Split

| Part | Holds | Blocked by |
| --- | --- | --- |
| **1 (this branch)** | `/ops/dispatch` (the open exceptions) and `/ops/dispatch/{requestId}` (one request's workbench): candidates, start matching, generate candidates, offer, escalate, assign, the takeover with its fresh sign-in, the request's work orders, on stubs | nothing |
| 2 | Open or link the `OpsCase` of an exception and record the action as a `ManualAction` (primary flow step 5) | FIX-OPS-002 (lane A, not merged). Part 1 leaves a fail-closed seam (`src/lib/dispatch/case-link.ts`, D-11): the screen says no case can be linked yet and calls nothing |
| 3 | Live use: the live proof on Staging, the move of the staff-script dispatch legs to the screen (OD-W8-27 A), the "not for real data" notice removed | FIX-SEC-005 Part 3 (edge binding, AC-14 live proof), OD-W8-13 owner actions |

## 2. Facts verified in the code (base `e7d97821`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `listOpenDispatchExceptions` (`GET /api/v1/manage/dispatch-exceptions`, `dispatch.exception.read`) returns at most 50 (`LIST_LIMIT`), oldest state change first, no paging: `MANUAL_DISPATCH` requests, `OFFERING` with no live offer, `ASSIGNED`/`SCHEDULED` flagged `ASSIGNED_TECHNICIAN_UNAVAILABLE`, and `CREATED` with a `JOB_FAILED` decision. Each entry: id, state, `state_changed_at`, trade, ZIP, `reason` (closed code or null), `version`. No age threshold | `domains/marketplace-fulfillment/src/application/queries/queries.ts` `listOpenDispatchExceptions`; contract `DispatchExceptionsResponse` | The list screen renders these fields; no "overdue" band is invented |
| F2 | No staff route reads ONE service request. The list is the only staff source of a request's state and version | contract (searched `/api/v1/manage/service-requests`) | The workbench finds its request in the list (D-3); a request not in the list offers no command (G-OPSW-006-2) |
| F3 | `getMatchCandidates` (`dispatch.exception.read`): `candidates[]` of id, `technician_id`, `eligibility_result` (`ELIGIBLE`/`OVERRIDDEN`), `rank` (or null), `withdrawn`; 404 `FULFILLMENT_SERVICE_REQUEST_NOT_FOUND` | `queries.ts`; contract `MatchCandidatesResponse` | Shown on the workbench; the assign form offers the non-withdrawn ones |
| F4 | State rules of the commands. `startMatching`: `CREATED -> MATCHING`. `generateMatchCandidates`: from `MATCHING` (`beginOffering`), to `OFFERING` or to `MANUAL_DISPATCH` with a recorded reason. `offerJob`: `OFFERING` only (`REQUEST_NOT_OFFERING`), may route to `MANUAL_DISPATCH` after the policy count. `escalateManualDispatch`: `MATCHING`/`OFFERING` -> `MANUAL_DISPATCH`. `assignTechnician`: `MANUAL_DISPATCH` only (`REQUEST_NOT_MANUAL_DISPATCH`; the table's `OFFERING -> ASSIGNED` row is the accepted offer's). `takeOverServiceRequest`: `ASSIGNED`/`SCHEDULED` -> `MANUAL_DISPATCH` | `domain/state-machines/transitions.ts`; `application/commands/matching-commands.ts`; `domain/state-machines/assignment-operations.ts` `dispatchTechnicianManually` | `dispatchOffer(state)` (D-4), held to those sources by a contract test |
| F5 | Bodies: start, generate and offer take `DispatchCommandRequest` (`{}`); escalate `{reason_code}` (`isCode`, `^[A-Z][A-Z0-9_]{0,63}$`); assign `{assignee_technician_id}`; takeover `{expected_version, reason_code}` (the same pattern). Only the takeover carries a version. Every POST needs `Idempotency-Key` | contract; `apps/api/src/routes/fulfillment.ts`; `request-commands.ts` | D-5, D-6 |
| F6 | The takeover is a staff power action (a sign-in within 15 minutes, `POWER_ACTIONS` in `apps/api/src/staff-routes.test.ts`); `VERSION_CONFLICT` on a stale version; `FULFILLMENT_PRECONDITION_NOT_MET` with `details.precondition` `VISIT_UNDER_WAY` when a visit is en route or arrived (nothing written); `FULFILLMENT_INVALID_STATE_TRANSITION` outside `ASSIGNED`/`SCHEDULED`. It cannot be undone: the ended assignment stays ended, the request is assigned again, not restored | contract; `takeover-commands.ts`; `docs/runbooks/staff-script.md` (takeover table) | D-8 |
| F7 | Assign: a staff member is refused for themself (`FULFILLMENT_ACTOR_NOT_PERMITTED`, 403); eligibility is checked again and never waived (`FULFILLMENT_NOT_ELIGIBLE` with `details.reason_codes`, `FULFILLMENT_ELIGIBILITY_STALE`, `FULFILLMENT_ELIGIBILITY_UNDETERMINED`) | `dispatch-commands.ts`; `eligibility.ts` | D-7, D-9 |
| F8 | `listWorkOrdersForServiceRequestAsStaff` (`work-order.staff-read`): `work_orders[]` of id, request id, state, `state_changed_at`, version | contract `WorkOrderListResponse` | Read with the workbench (primary flow step 4) |
| F9 | Permissions: `dispatch.exception.read`, `dispatch.match`, `dispatch.escalate` (0043), `dispatch.assign` (0048), `work-order.staff-read` (0056), all `NULL` resource type, granted to `platform_admin` only; no `ops_agent` yet | `platform/database/migrations/` | Navigation key `dispatch.exception.read`; a contract test ties the five keys to the seed |
| F10 | The BFF forwards only `FORWARDED_OPERATION_IDS`, held equal to the operations the code calls by a source scan; the step-up of a power action is FIX-OPSW-007 D-10 (raise `recent_sign_in_required`, mark the session expired, keep the drafts, resend the same key and body); `withRenewal` must not renew on that refusal | `src/lib/server/forwarded-operations.ts`; `src/lib/credentials/credential-api.ts` `isExpiredForCommand` | Nine operations added; the same mechanics |

## 3. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Routes and navigation | `/ops/dispatch` and `/ops/dispatch/{requestId}` (specification section 5, `/ops/dispatch/:id`). A navigation entry "Dispatch exceptions" shown when the server's list holds `dispatch.exception.read` (presentation only, ADR-0012 R19); the home page links it | A queue under `/ops/queues` (FIX-OPSW-002's, not built) |
| D-2 | Calls | Every call through `src/lib/dispatch/dispatch-api.ts`, with the credential screens' mechanics: the generated client, renewal once (not on `AUTH_RECENT_SIGN_IN_REQUIRED`), one `Idempotency-Key` per submission from the in-memory draft store (reused on a retry of the same body, renewed when the body changes), the person-bound retry. Nine operations forwarded by the BFF | Sharing `credential-api.ts`'s private `submit` (an edit of merged code for a few lines) |
| D-3 | Workbench data | On open, refresh, tab visible and back online: the exception list, the candidates and the work orders of the request, all or nothing. The request's entry is the list's; when the request is not in the list the screen says so and offers no command (F2). A failed re-read keeps what is shown, says so and switches actions off; actions are off while a read is in flight or offline (specification section 11, A-43). No timer | A single-request read (none exists; a server change); polling (OD-W8-20 A: no interval invented) |
| D-4 | What is offered | `dispatchOffer(state)` in `src/lib/dispatch/offer.ts`, a presentation copy of F4: `CREATED` start matching; `MATCHING` generate candidates, escalate; `OFFERING` offer, escalate; `MANUAL_DISPATCH` assign; `ASSIGNED`/`SCHEDULED` take over. `offer.test.ts` reads `transitions.ts` and the command sources and fails if they drift. The server decides every command | Offering every command always; importing domain code into the client |
| D-5 | Confirmation and versions | Every command through the existing `ActionPanel`: the effect stated first, nothing sent until "Confirm", fields locked while confirming, the panel keyed by the entry's version so a re-read that changes it closes the confirmation. The takeover sends the version the list returned; `VERSION_CONFLICT` and every state refusal re-read and nothing is resent automatically (AC-3) | A modal dialog |
| D-6 | Reason codes | Escalation and takeover reason codes are typed and checked locally against the server's pattern; no list is approved (G-OPSW-006-1). An invalid code is never sent | A pick list of invented codes; the runbook's example code as a default |
| D-7 | Refusals | `src/lib/dispatch/refusals.ts`: a closed id, an effect and plain text per Fulfillment code the routes answer (state, precondition with `VISIT_UNDER_WAY` named, open offer, not eligible with `details.reason_codes`, stale or undetermined eligibility, self-assignment, policy or port unavailable, not found, idempotency mismatch, write conflict or rejected, the fresh sign-in). Generic codes and client states fall back to the review screens' mapping, unmapped is `refused` with the reference (deny by default) | Server prose |
| D-8 | The takeover (power action) | Offered only for `ASSIGNED`/`SCHEDULED`. The statement says what it changes (open offers withdrawn, the assignment ended, every visit not yet under way cancelled, the request back to manual dispatch), that it needs a sign-in within 15 minutes, that it is refused while a visit is under way, and that it cannot be undone (the runbook's wording). On `AUTH_RECENT_SIGN_IN_REQUIRED`: FIX-OPSW-007 D-10 (notice, sign-in form in place, the typed code kept, the same key and body sent once after). The answer names the ended assignment and how many visits were cancelled, then assign is offered | A pre-check through `confirmRecentSignIn` |
| D-9 | Assign | A select of the non-withdrawn candidates (with rank and eligibility result, as the server listed them) or "Another technician" with a typed identifier (uuid checked locally); the statement says eligibility is checked again and never waived and that the server refuses assigning yourself | Filtering candidates by the client; assigning without a confirmation |
| D-10 | Analytics (OD-W8-26 A) | Through the reporter only: `queue_opened` and `case_opened` (route `/ops/dispatch`), `dispatch_override_completed` (`<action>:ok`) and `dispatch_action` errors (`<action>:refused|failed` with the correlation id). No id, code, reason or ZIP | A vendor |
| D-11 | Case link seam (Part 2) | `src/lib/dispatch/case-link.ts`, `{ available: false, waitsFor: 'FIX-OPS-002' }`; the workbench says linking is not available and calls nothing; `case-link.test.ts` pins it | A disabled button |
| D-12 | Rule R-1 | Both screens show the existing "not for real data" notice | |
| D-13 | Browser suite | `e2e/dispatch-stub.ts`, a stateful real-shaped stub of the nine routes (bearer, `Idempotency-Key`, closed body fields, versions, replays, state rules, the self-assignment and eligibility refusals, the takeover's fresh sign-in and `VISIT_UNDER_WAY`), and `e2e/specs/dispatch.spec.ts` with axe on every data screen. Run at port base 5640 | Mocking in the page |

None of D-1 to D-13 is a Constitution section 31 trigger (no ADR): a client of existing routes.

## 4. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 Every dispatch leg of the staff script from the screen against the stubbed API (start matching, generate candidates, read candidates, offer, read the exceptions, escalate, assign; take over then assign another technician) | `dispatch.spec.ts` "the dispatch legs (AC-1) ..." and "the takeover (AC-1) ..." (paths, bodies, keys asserted); `offer.test.ts` |
| AC-2 A takeover without a recent sign-in shows `AUTH_RECENT_SIGN_IN_REQUIRED` and a path to sign in again | `dispatch.spec.ts` "a takeover without a fresh sign-in (AC-2) ..."; `dispatch-api.test.ts` "a refusal for a fresh sign-in keeps the key ..." |
| AC-3 `VERSION_CONFLICT` refetches and shows the current state; nothing is resent automatically | `dispatch.spec.ts` "a version conflict (AC-3) ..." (request counts); `refusals.test.ts` |
| AC-4 No page holds data outside the access gate | `source-scan.test.ts` (the two new pages are client components with no data import); `dispatch-workbench.test.tsx` (no command offered without the server's read; an absent entry offers none) |
| Seed | `seed.contract.test.ts` (the five keys declared with no resource type, granted to `platform_admin` only, in no household cell); `access.test.ts` (the navigation entry follows the server's list only) |

## 5. Open decisions and gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`, section 8)

- **G-OPSW-006-1** (owner list; lead mechanics): no list of escalation and takeover reason codes. Placeholder (as built): typed, pattern-checked.
- **G-OPSW-006-2** (lead): no staff read of one service request; the exception list (first 50, no paging) is the only source of a request's state and version. A request not in the list (an `ASSIGNED` request whose technician is still active that a person decides to take over, or one past the first 50) cannot be acted on from the screen. Placeholder: the screen says so; the staff script stays its path.
- **G-OPSW-006-3** (lead): no staff read of a request's assignment, offers or visits, so the screen cannot say before a takeover who is assigned or whether a visit is under way; the server's `VISIT_UNDER_WAY` refusal is shown. Placeholder: the refusal.
- Carried, unchanged: OD-FUL-008-01 (a visit under way during a suspension), OD-W8-03 (`ops_agent` grants, FIX-ID-009), G-MGMT-001-3 (one browser).

## 6. Count pins

No API route, permission key, staff route, published operation, table, retention class, system actor, workspace package or port edge is added; the BFF's forwarded list is app-local and pinned by the app's own scan. `pnpm contracts:generate` and `FIXORA_UPDATE_PINS` are not needed. The architecture suite is run whole.

## 7. Hand-break plan (each from a committed state, restored after)

| # | Break | Test that must fail |
| --- | --- | --- |
| B1 | `dispatchOffer('ASSIGNED')` also offers assign | `offer.test.ts`; `dispatch-workbench.test.tsx` |
| B2 | The workbench offers commands when the request is not in the server's list | `dispatch-workbench.test.tsx` "a request not in the list ..." |
| B3 | The takeover refusal for a fresh sign-in does nothing (no step-up) | browser "a takeover without a fresh sign-in (AC-2) ..." |
| B4 | The command renews and resends on `AUTH_RECENT_SIGN_IN_REQUIRED` | `dispatch-api.test.ts` |
| B5 | `VERSION_CONFLICT` resends automatically with the new version | browser "a version conflict (AC-3) ..." |
| B6 | `FULFILLMENT_PRECONDITION_NOT_MET` unmapped (or `VISIT_UNDER_WAY` not named) | `refusals.test.ts` |
| B7 | The navigation entry shown from a role name or without the key | `access.test.ts`; `source-scan.test.ts` (no role name) |
| B8 | The navigation key changed to one not in the seed | `seed.contract.test.ts` |
| B9 | Offline no longer switches actions off | browser "offline ..." |
| B10 | The case link seam made available | `case-link.test.ts` |

## 8. Out of scope

Part 2 and Part 3 of section 1; changing matching rules or eligibility; the suspended technician whose visit is under way (OD-FUL-008-01); booking on a homeowner's behalf; any server change.

## 9. Implementation record

To be written when the build is done.
