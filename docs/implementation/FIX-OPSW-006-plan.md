# FIX-OPSW-006 - Phase 1 Plan and Implementation Record (Dispatch exception workbench, Part 1)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-006.md` (Wave 8, sequence 11 of 30, P1; owner platform; client Operations; dependencies FIX-OPSW-001, FIX-FUL-002, FIX-FUL-005, FIX-FUL-007, FIX-FUL-008, FIX-SEC-004; case link: FIX-OPS-002; live: FIX-SEC-005). Review tier **HIGH** (staff authority over who serves a homeowner's request, an irreversible staff power action). `/security-review` before ready.
**Branch / worktree:** `req/FIX-OPSW-006-dispatch-workbench`, `/Users/nawaz/projects/fixora-wt-opsw006`, from `origin/train/3-base` at `e7d97821` (FIX-OPSW-007 Part 1 included).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option (sequencing, evidence, process and product mechanics auto-adopted, 2026-11-03). No founder, legal or commercial value is set: no reason-code list, no age threshold, no wording of a legal kind.
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs; no staff member uses real data before FIX-SEC-005 and its live proof); OD-W8-16 A (this row is in the minimal surface before invited users, after FIX-SEC-005); OD-W8-24 A (`takeOverServiceRequest` is already a power action, FIX-FUL-008); OD-W8-26 A (section 15 event names, identifiers and categories only; axe plus a recorded keyboard pass; Chromium only until G-MGMT-001-3); OD-W8-27 A (the staff script stays the current path for every dispatch leg until this screen is live on Staging and has passed its part of FIX-VS-009); OD-W8-03 B (until FIX-ID-009 seeds `ops_agent`, `platform_admin` holds every key used here); OD-W8-17 A (manual actions through FIX-OPS-002: the case link of Part 2).
**Server, contract, migration, event (Parts 1 and 2):** none (Part 3a adds one staff read, section 12). Client only: no route, operation, permission, table, event or configuration key is added. No count pin moves (section 6).

## 1. Split

| Part | Holds | Blocked by |
| --- | --- | --- |
| **1 (this branch)** | `/ops/dispatch` (the open exceptions) and `/ops/dispatch/{requestId}` (one request's workbench): candidates, start matching, generate candidates, offer, escalate, assign, the takeover with its fresh sign-in, the request's work orders, on stubs | nothing |
| 2 (built 2026-12-02, section 11) | Open or link the `OpsCase` of an exception and record the action as a `ManualAction` (primary flow step 5) | Was FIX-OPS-002 (DONE, #547). Part 1 leaves a fail-closed seam (`src/lib/dispatch/case-link.ts`, D-11): the screen says no case can be linked yet and calls nothing |
| 3a (built 2026-12-24, section 12) | One request by its identifier: the staff read `getDispatchRequest` and the workbench on it, so every dispatch leg of the staff script can be done from the screen | Closes G-OPSW-006-2 |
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
| D-3 | Workbench data | **Superseded in part 2026-12-24 (P3-4, P3-5): the request comes from `getDispatchRequest`, in any state.** On open, refresh, tab visible and back online: the exception list, the candidates and the work orders of the request, all or nothing. The request's entry is the list's; when the request is not in the list the screen says so and offers no command (F2). A failed re-read keeps what is shown, says so and switches actions off; actions are off while a read is in flight or offline (specification section 11, A-43). No timer | A single-request read (none exists; a server change); polling (OD-W8-20 A: no interval invented) |
| D-4 | What is offered | `dispatchOffer(state)` in `src/lib/dispatch/offer.ts`, a presentation copy of F4: `CREATED` start matching; `MATCHING` generate candidates, escalate; `OFFERING` offer, escalate; `MANUAL_DISPATCH` assign; `ASSIGNED`/`SCHEDULED` take over. `offer.test.ts` reads `transitions.ts` and the command sources and fails if they drift. The server decides every command | Offering every command always; importing domain code into the client |
| D-5 | Confirmation and versions | Every command through the existing `ActionPanel`: the effect stated first, nothing sent until "Confirm", fields locked while confirming, the panel keyed by the entry's version so a re-read that changes it closes the confirmation. The takeover sends the version the list returned; `VERSION_CONFLICT` and every state refusal re-read and nothing is resent automatically (AC-3) | A modal dialog |
| D-6 | Reason codes | Escalation and takeover reason codes are typed and checked locally against the server's pattern; no list is approved (G-OPSW-006-1). An invalid code is never sent | A pick list of invented codes; the runbook's example code as a default |
| D-7 | Refusals | `src/lib/dispatch/refusals.ts`: a closed id, an effect and plain text per Fulfillment code the routes answer (state, precondition with `VISIT_UNDER_WAY` named, open offer, not eligible with `details.reason_codes`, stale or undetermined eligibility, self-assignment, policy or port unavailable, not found, idempotency mismatch, write conflict or rejected, the fresh sign-in). Generic codes and client states fall back to the review screens' mapping, unmapped is `refused` with the reference (deny by default) | Server prose |
| D-8 | The takeover (power action) | **Superseded in part 2026-12-24 (P3-4): offered from the latest read of the request, listed or not.** Offered only for `ASSIGNED`/`SCHEDULED`, and only from the request's entry in the exception list, never from the server's answer to an earlier command (review I-2: the takeover needs the listed state and version; after an assignment the screen shows the result and no takeover). The statement says what it changes (open offers withdrawn, the assignment ended, every visit not yet under way cancelled, the request back to manual dispatch), that it needs a sign-in within 15 minutes, that it is refused while a visit is under way, and that it cannot be undone (the runbook's wording). On `AUTH_RECENT_SIGN_IN_REQUIRED`: FIX-OPSW-007 D-10 (notice, sign-in form in place, the typed code kept, the same key and body sent once after). The answer names the ended assignment and how many visits were cancelled, then assign is offered | A pre-check through `confirmRecentSignIn` |
| D-9 | Assign | A select of the non-withdrawn candidates (with rank and eligibility result, as the server listed them) or "Another technician" with a typed identifier (uuid checked locally); the statement says eligibility is checked again and never waived and that the server refuses assigning yourself | Filtering candidates by the client; assigning without a confirmation |
| D-10 | Analytics (OD-W8-26 A) | One success name for every action on purpose (review N-6): section 15 of the specification names one dispatch event, `dispatch_override_completed`, and defines no per-action name; the action is the closed state `<action>:ok`, so no event name is invented. Through the reporter only: `queue_opened` and `case_opened` (route `/ops/dispatch`), `dispatch_override_completed` (`<action>:ok`) and `dispatch_action` errors (`<action>:refused|failed` with the correlation id). No id, code, reason or ZIP | A vendor |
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
| AC-4 No page holds data outside the access gate | `source-scan.test.ts` (the two new pages are client components with no data import); `dispatch-workbench.test.tsx` (no command offered without the server's read of the request) |
| Seed | `seed.contract.test.ts` (the five keys declared with no resource type, granted to `platform_admin` only, in no household cell); `access.test.ts` (the navigation entry follows the server's list only) |

## 5. Open decisions and gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`, section 11)

- **G-OPSW-006-1** (owner list; lead mechanics): no list of escalation and takeover reason codes. Placeholder (as built): typed, pattern-checked.
- **G-OPSW-006-2** (closed 2026-12-24, section 12; lead; amended after the HIGH review): no staff read of one service request; the exception list (first 50, no paging) is the only source of a request's state and version. A request not in the list (an `ASSIGNED` request whose technician is still active that a person decides to take over, or one past the first 50) cannot be acted on from the screen. Placeholder: the screen says so; the staff script stays its path.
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

Built as decided (D-1 to D-13), one pull request for Part 1. No server, contract, migration, event, permission or configuration change; `pnpm contracts:generate` and the count pins were not needed (section 6).

### 9.1 What was added

- **Library** (`apps/operations/src/lib/dispatch/`): `dispatch-api.ts` (the nine calls; the takeover's fresh-sign-in refusal is never renewed and resent), `offer.ts`, `bodies.ts`, `refusals.ts`, `use-dispatch-data.ts` (the list, the all-or-nothing workbench read, offline and re-read state), `case-link.ts` (the Part 2 seam), `fixtures.ts` (synthetic test records, imported by tests only).
- **Screens** (`src/components/dispatch/`): `dispatch-list.tsx`, `dispatch-workbench.tsx`, `dispatch-forms.tsx`, `dispatch-notice.tsx`, `labels.ts`; pages `src/app/ops/dispatch/page.tsx` and `src/app/ops/dispatch/[requestId]/page.tsx`; the home link and the navigation entry (`dispatch.exception.read`, `src/lib/access.ts`).
- **BFF:** the nine operations added to `src/lib/server/forwarded-operations.ts` (the scan keeps it equal to the calls).
- **Docs:** `apps/operations/README.md`; the staff-script runbook note (the script stays current, OD-W8-27 A); register section 8 (G-OPSW-006-1 to G-OPSW-006-3); the requirement's status IN PROGRESS.

### 9.2 Found while building (D-3 amended)

A `MATCHING` request is never in the exception list (F1), so after "Start matching" the request left the list and "Generate candidates" could not be offered from the list alone, which would have broken AC-1. Every dispatch command returns the request's state and version, so the workbench keeps the request the server returned to this screen's last command and uses it only while the list does not hold the request. As amended by the HIGH review (I-1, section 9.7): every successful read started after the command (a refresh, the tab becoming visible, coming back online) judges the answer. A read that lists the request drops it (the list's entry is newer); a read that does not list it drops it when the answered state is one the list holds unless the list is full (`MANUAL_DISPATCH`, which the repository lists with no other condition, up to the server's cap: `ALWAYS_LISTED` in `offer.ts`, held to `service-request-repository.ts` by `offer.test.ts`; the client does not repeat the cap, and a full list that drops an answer fails closed). Only an answer in a state the list may not show (`MATCHING`, `OFFERING` with a live offer) outlives such a read, until a refusal that re-reads, a list entry, or another request. An answer never offers the takeover (I-2). A request in neither still has no action (G-OPSW-006-2). Rejected: inventing a state after a command (the client would hold a rule), and a server read of one request (a server change, out of scope).

Also found on self-review: the assign form could send a technician kept in the draft store that the refreshed candidate list no longer offers (the select would show another); it now sends what the select shows. And the page is keyed by the request id, so moving from one request to another on the same route starts a new workbench (nothing typed, answered or refused carries over).

### 9.3 Tests

- Unit and component (`apps/operations`, `vitest run`): 387 tests in 27 files (330 before; new files `offer.test.ts` 5, `refusals.test.ts` 7, `dispatch-api.test.ts` 12, `case-link.test.ts` 1, `dispatch-workbench.test.tsx` 23; `access.test.ts`, `seed.contract.test.ts` and `source-scan.test.ts` extended).
- Browser (`e2e/specs/dispatch.spec.ts`, Chromium, axe WCAG 2.2 AA tags on every data screen, port base 5640): 12 of 12; the whole operations suite 86 of 86.

| Criterion | Named tests that passed |
| --- | --- |
| AC-1 | browser "the dispatch legs (AC-1) ..." and "the takeover (AC-1) ..."; `offer.test.ts`; `dispatch-workbench.test.tsx` "the actions offered per request state" |
| AC-2 | browser "a takeover without a fresh sign-in (AC-2) ..."; `dispatch-api.test.ts` "a refusal for a fresh sign-in is not renewed or resent ..."; `refusals.test.ts` "AC-2 ..." |
| AC-3 | browser "a version conflict (AC-3) ..."; `dispatch-api.test.ts` "a version conflict is one request ..."; `refusals.test.ts` "AC-3 ..." |
| AC-4 | `source-scan.test.ts` (pages are client components with no data import); `dispatch-workbench.test.tsx` "AC-4 ..." and "the workbench page (AC-4 ...)" |
| Seed | `seed.contract.test.ts` "the dispatch screens: permissions and operations" (five keys, nine operations, each operation's stated permission) |

### 9.4 Break-by-hand (each from a committed state, restored with `git checkout`, `git status` clean after)

| # | Break | Named test that failed |
| --- | --- | --- |
| B1 | `ASSIGNED` also offers assign | `offer.test.ts` "every state offers exactly ..."; `dispatch-workbench.test.tsx` "ASSIGNED offers ..." |
| B2 | A request the server does not list falls back to a default state | `dispatch-workbench.test.tsx` "AC-4: a request the server does not list offers no action ..." |
| B3 | The step-up does nothing on `AUTH_RECENT_SIGN_IN_REQUIRED` | browser "a takeover without a fresh sign-in (AC-2) ..." |
| B4 | The command renews and resends on `AUTH_RECENT_SIGN_IN_REQUIRED` | `dispatch-api.test.ts` "a refusal for a fresh sign-in is not renewed or resent ..." |
| B5 | A `VERSION_CONFLICT` resends the same request by itself | browser "a version conflict (AC-3) ..." (two takeover requests instead of one) |
| B6 | `VISIT_UNDER_WAY` not named; `FULFILLMENT_PRECONDITION_NOT_MET` unmapped | `refusals.test.ts` "a visit under way is named ..." and "every Fulfillment code the nine routes declare ..." |
| B7 | The navigation entry keyed to a role name | `source-scan.test.ts` "holds no role name ..."; `access.test.ts` "shows the dispatch exceptions only when ..." |
| B8 | The navigation key changed to one not in the seed; the seed widened to another role (migration 0043 edited) | `seed.contract.test.ts` "the navigation key is one of the dispatch keys" and three "... granted to platform_admin only ..." |
| B9 | Offline no longer switches actions off | browser "offline: actions are switched off ..." |
| B10 | The case link seam made available | `case-link.test.ts` |
| B11 | A page imports the data module | `source-scan.test.ts` "every component file under app/ ... no data import" |
| B12 | The assign select sends a kept choice that is no longer offered | `dispatch-workbench.test.tsx` "a kept choice that is no longer offered is not what is sent ..." |

### 9.5 Checks run on this branch

Filtered runs only (lane rule), `--concurrency=2`; `pnpm install --frozen-lockfile --offline`.

- `pnpm exec turbo run typecheck lint test test:contract --filter=@fixora/operations-web`: 13 of 13 tasks; operations unit 387 of 387.
- `pnpm --filter @fixora/operations-web build` (Next.js production build): pass. Browser suite (`OPERATIONS_E2E_PORT_BASE=5640`): `dispatch.spec.ts` 12 of 12; the whole operations suite 86 of 86.
- Architecture suite whole: `pnpm --filter @fixora/architecture-tests run test` 251 of 251 (38 files); `pnpm test:architecture` 42 of 42 tasks.
- `node --test scripts/*.test.mjs` 240 of 240; `node scripts/validate-workspace.mjs` OK (60 packages, unchanged).
- `pnpm format:check` clean; `node scripts/engineering-control/check-planning-docs.mjs` OK (221 files); `pnpm contracts:validate` OK (286 operations, generated artefacts current, baseline compared); `pnpm events:validate` and `pnpm db:validate` pass (cache hits of unchanged inputs).
- Not run: integration suites (no package with database or API integration tests changed), the API count-pin files (nothing they count was added), the whole-repository build, test and e2e (CI on the exact head is the full gate), a second browser (G-MGMT-001-3), and a recorded screen-reader pass (OD-W8-26 A; to be recorded before the screen goes live, with Part 3).

### 9.7 HIGH review fix round (review of `5fb5b4e4`)

| Item | Change | Test | Break-by-hand (failed as required, restored) |
| --- | --- | --- | --- |
| I-1 | A successful read after a command drops its answer when the read lists the request, or when the answered state is one the list holds unless it is full (`MANUAL_DISPATCH`); the rule is `answerAfterRead` in `offer.ts`, run from the read's success callback of the latest run only (a read superseded by the command's refresh reports nothing), so a refresh, visibility and coming back online follow it alike | `offer.test.ts` "ALWAYS_LISTED is the state the repository lists unconditionally ...", "an answer outlives a read ...", "a read that lists the request always replaces the answer ..."; browser "review I-1: a later read that contradicts the server's answer drops it ..." (the reviewer's probe: escalate, another person assigns, refresh: no answer, no assign) | `answerAfterRead` keeps every answer: 1 failed; `ALWAYS_LISTED` emptied: 3 failed; the success callback not wired: the browser test failed |
| I-2 | The takeover is offered only from the listed entry (`answerOffer` drops it). The AC-1 browser test "the dispatch legs (AC-1) ..." asserted a takeover after the assignment; changed on purpose: it now asserts the answer is shown, the state is Assigned and no action is offered | `offer.test.ts` "an answer never offers the takeover ..."; `dispatch-workbench.test.tsx` "review I-2 ..."; the AC-1 browser test | `answerOffer` returns the takeover: 2 failed; the workbench offers from `dispatchOffer` for an answer: 1 failed |
| N-1 | None (the key was already forgotten on success); a test | `dispatch-api.test.ts` "a command that succeeded forgets its key ..." (offer, declined, offer again: a new key) | `forgetIntent` on success removed: the test failed |
| N-2 | None (the panel is keyed by version and state); a test | browser "review N-2: an open confirmation closes when the version it names changes" | the panel keyed by action only: the test failed |
| N-3 | None (`readingAgain` was wired); a browser test with a slow list read (`listDelayMs` on the stub) | browser "review N-3: actions are off while a read is in flight ..." | `readingAgain` forced false: the test failed |
| N-4 | Not changed (the precedent's behaviour, as the reviewer asked); noted here | | |
| N-5 | An invalid reason code shows its own text, tied to the field by `aria-describedby` (`.field-error`, text, not colour alone). The `maxLength` first added here was removed in the second pass (N-D): it cut a pasted code silently; the visible error and the pattern check keep an over-long code from being sent | `dispatch-workbench.test.tsx` "a code that is too long or malformed is shown whole, never cut, with its own visible error ..." | `maxLength` put back: the test failed |
| N-6 | One success name kept and documented (D-10; comment on `DISPATCH_REPORTS`) | | |

The first review's surviving mutations, as the second pass named them, are all now covered: **M3** (the key not forgotten after a successful command) by N-1's test; **M7** (a refusal that re-reads not clearing the answer) by the browser test "review M7: a refusal that re-reads drops the server's earlier answer" (break: `onRefetch` keeps the answer, the test failed); **M8** (the confirmation panel keyed without version and state) by N-2's test; **M13** (`readingAgain` forced false) by N-3's test.

Second pass (review of `6a34a2ca`, nits adopted under the owner's standing rule of 2026-11-30):

| Item | Change | Test | Break-by-hand |
| --- | --- | --- | --- |
| N-A | "always holds" corrected to "holds unless the list is full (the server caps it)" in `offer.ts`, the README, section 9.2 and G-OPSW-006-2; no cap is written in the client | | |
| N-B | None in code; a test | browser "review N-B: only the latest read is shown; an earlier slow read that answers after a later one is discarded" (per-read delays on the stub, `listDelays`) | the latest-run guard removed: the test failed |
| N-C | `refresh` supersedes a read in flight at once (`latest.current` bumped inside `refresh`), so a read started before a command never judges its answer | covered by the N-B and I-1 tests; the window is too narrow for a test of its own | |
| N-D | `maxLength` removed from the reason-code inputs | the N-5 test now asserts no `maxLength` and the whole over-long value shown | `maxLength` put back: the test failed |


Counts after the round: operations unit 394 of 394; `dispatch.spec.ts` 15 of 15; the whole operations browser suite 89 of 89 (port base 5640); architecture suite 251 of 251 and `pnpm test:architecture` 42 of 42; `node --test scripts/*.test.mjs` 240 of 240; `contracts:validate` OK (286 operations); `format:check` clean; planning docs OK.

Checks after the second pass: operations unit 394 of 394; `turbo run typecheck lint test test:contract --filter=@fixora/operations-web` 13 of 13; `format:check` clean; planning docs OK; `node --test scripts/*.test.mjs` 240 of 240; `dispatch.spec.ts` 17 of 17 (run before the coordinator's hold on browser runs). The whole operations browser suite on this head is pending the coordinator's go.

### 9.6 Review tier

HIGH, as the requirement states: staff authority over who serves a homeowner's request and an irreversible staff power action. No server rule changed; nothing outside `apps/operations` changed except documents.

## 10. Changes at stacking (train 4, 2026-12-01)

Merged onto `main` after train 3 and FIX-ID-009 (`docs/implementation/train-4.md`). Founder round 32 had added a page gate per Operations surface and an entry rule of two review keys after this branch was built, so: the two dispatch pages mount only inside `DispatchExceptionsOnly` (`dispatch.exception.read`); the shell entry is not widened to the dispatch key (`ops_agent` and `platform_admin` hold `credential.review.read`); the AI review entry keeps `diagnostic.review.read`; the home links the dispatch exceptions only for a holder of the dispatch key. The seed test admits the four dispatch keys 0102 grants to `ops_agent` (OD-W8-03 B). The register section of this plan moved from 8 to 11.

## 11. Part 2: the dispatch case link (plan and record, 2026-12-02)

Base `main` at `4bed50a8`. Client only: no route, operation, permission, table, event or configuration key is added, and no count pin moves. Review tier HIGH, as Part 1. Rule R-1 still applies (stubs only).

### 11.1 Facts verified in the code

- P2-F1: `createOpsCase` (`POST /api/v1/manage/ops/cases`, `ops-case.create`, not a power action) takes `{case_kind, subject_type, subject_id}`; the kind `DISPATCH` admits the subject `SERVICE_REQUEST` only (`domains/operations/src/domain/value-objects/catalogue.ts`). One working case per subject and kind (OD-W8-14 A): another is refused 409 `OPERATIONS_CASE_DUPLICATE` with `details.case_id` naming the working case (`case-commands.ts`).
- P2-F2: no staff read answers "the case about this subject". The search (`searchOperationalEntities`) answers records whose own identifier was typed, writes an audit row per search, and does not list a service request's cases.
- P2-F3: a `ManualAction` exists only through `proposeOpsManualAction` on a working case (FIX-OPS-002 Part 2, FIX-OPSW-011); the dispatch takeover's duty is `STANDARD`, so one person proposes, authorizes and executes it, with a recent sign-in at execution. Of the dispatch commands only the takeover is a manual-action kind (`DISPATCH_TAKEOVER`); the server calls the owning command at execution.
- P2-F4: `ops-case.create` and `ops-case.read` are seeded to `platform_admin` and `ops_agent` (migrations 0100, 0102), in no household role cell.

### 11.2 Decisions (each the recommended option)

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P2-1 | The command | One panel "Open or find the case" on the workbench sends `createOpsCase` with `DISPATCH`, `SERVICE_REQUEST` and the request id, through the existing confirmation step, idempotency key and renewal mechanics (`src/lib/dispatch/case-link.ts`). Shown only to a holder of `ops-case.create` (presentation; the server decides). It is offered whatever the request's state, also for a request the exception list does not show | A case opened by itself on every exception (a write nobody asked for) |
| P2-2 | "Open or link" | The server's duplicate refusal is the link: when it names a case that is a lower-case uuid, that case is shown as the existing one and nothing is resent. A duplicate that names nothing usable, and a case id in the details of any other code, link nothing | A lookup before the command (no read exists, P2-F2); using the audited search for it |
| P2-3 | What is shown | "case `<short ref>`" as a link to `/ops/cases/{id}` for a holder of `ops-case.read`, else the reference without a link; the panel is gone once a case is known. The link is held in the workbench's state until Refresh or a reload, which ask the server again (a case resolved since is then not shown as working); it is not stored |  A link built from anything but the server's answer |
| P2-4 | Refusals | The Operations codes of the route map to one closed id, `case_not_opened` (keep); staff and generic codes keep the review mapping (second factor, forbidden, retry). No server prose | Per-code texts for codes a person cannot act on differently |
| P2-5 | "Record the action as a ManualAction" | Done in the case workspace (FIX-OPSW-011): the case section says a takeover through the case is proposed there and needs a second person. The workbench does not propose, authorize or execute. The workbench's direct takeover (FIX-FUL-008 power action) writes no `ManualAction`, so while a case is linked it is withdrawn and the screen points to the case (G-OPSW-006-5, option A, section 11.9). Without a linked case it stays as Part 1 built it | A second propose form on the workbench (a second path to the same server command, with its own drift) |

### 11.3 Gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`, section 11)

- **G-OPSW-006-4 (lead).** No read finds a case by its subject, so the workbench learns an existing case only by asking to open one.
- **G-OPSW-006-5 (decided A, 2026-12-02, standing rule).** A dispatch action done on the workbench is not a `ManualAction` of the case. With a case linked the takeover is done in the case only (section 11.9). The other dispatch actions are not manual-action kinds; a row for manual actions with recorded input is proposed as FIX-OPS-006 in pull request #645.

### 11.4 What was built

- `src/lib/dispatch/case-link.ts` (replaces the seam): `openDispatchCase`, `existingCaseOf`, `dispatchCaseBody`, `OPS_CASE_CREATE_PERMISSION`. `src/components/dispatch/dispatch-case-link.tsx`: `DispatchCaseLinkSection`, mounted as the workbench's last section. `DispatchContext` gains `caseLink` and `onCaseLink`. `refusals.ts`: `case_not_opened`. The forwarder and the call inventory gain `createOpsCase`.
- Browser stub: `DispatchStub` answers `createOpsCase` (one working case per request, the duplicate with its case id, the closed body fields and the key checked).

### 11.5 Tests

- Unit (Operations app 603): `case-link.test.ts` 20 (what is sent, the opened case, the duplicate as the link, four unusable duplicates, seven other refusals that link nothing, a replayed 201, a 201 without a usable case id, the key kept after a refusal and new after an answer); `dispatch-workbench.test.tsx` (the panel for a holder, off when degraded, stale or reading, no control without the key, the link for both outcomes, the reference without `ops-case.read`); `seed.contract.test.ts` (the key is declared once, held by staff roles only, the operation states it and the duplicate code, the catalogue admits the subject); the call inventory.
- Browser (`dispatch.spec.ts` 20, three new): nothing sent until Confirm, one POST with the body and key, the request untouched, axe, and after Refresh the command again with a new key finding the same case; an existing case shown from the duplicate with nothing opened; no key no control, a refusal with a hostile case id links nothing and shows no server prose, the reference without a link.

### 11.6 Hand breaks (all caught, then restored)

1. A case id read from any refusal: 8 tests fail. 2. The identifier check removed: 2 fail. 3. The panel shown without `ops-case.create`: 4 fail. 4. A link without `ops-case.read`: 1 fails.

### 11.7 Status

FIX-OPSW-006 stays IN PROGRESS: Part 3 (the live proof on Staging, the staff-script legs moved to the screen, the "not for real data" notice removed) waits on FIX-SEC-005 Part 3 and the OD-W8-13 owner actions.

### 11.8 Independent review (HIGH, fresh context, 2026-12-02): approve with fixes

1. G-OPSW-006-5 named FIX-OPS-006 as if it were on `main`: it now says the row is proposed in pull request #645.
2. Step 5's "record the action as a `ManualAction`" is only partly met: the direct takeover writes none. Stated in P2-5, in G-OPSW-006-5, on the screen and in a note on the requirement; the row stays IN PROGRESS and the owner decides before DONE.
3. The opened case's id was not checked and a 201 without a case would have thrown inside the action: the id must be a lower-case uuid, else `case_not_opened` with the call's reference. Tests added.
4. The idempotency intent survived a duplicate answer: it is forgotten, so the next click has its own key. Test added.
5. The command was reported as `dispatch_override_completed`: it now reports the screen's own `dispatch_action` with the state `open-case:<outcome>`. Test added.
6. The stub answered two Operations codes with 409 where the server answers 400, and took a loose subject id: both corrected.
7. A link shown from an earlier answer could outlive the case: Refresh now drops it and the command asks again (browser test).
- Not changed: tests of a timeout followed by a duplicate, a renewed credential and the aborted path are `submitCommand`'s own, covered by `dispatch-api.test.ts` for every command that uses it.

### 11.9 G-OPSW-006-5 decided A (2026-12-02, the owner's standing rule)

- While `caseLink` is set, `DispatchWorkbenchBody` removes the takeover from the offered actions and shows "Take this request over in its case"; every other action is unchanged. The case section's text no longer says a second person is needed (the kind's duty is `STANDARD`; the first wording was wrong).
- Tests: unit, for `ASSIGNED` and `SCHEDULED` the takeover is offered without a link and absent with one, the pointer is shown, no confirm is enabled, and a linked case withdraws nothing else; browser, the panel disappears once the case is linked, no takeover is sent, the request is unchanged, and Refresh brings the direct path back until the case is found again. Operations unit 606; `dispatch.spec.ts` 21.
- Hand break: the filter removed; the two unit tests and the browser test fail.

## 12. Part 3a: one request by its identifier (plan and record, 2026-12-24)

Base: pull request #757 at `3a155f0b0`, since then on `main`, which was merged in at `bdb0326b4` on 2026-12-25. Review tier HIGH (staff authority). Rule R-1 still applies (stubs only).

### 12.1 Why

Acceptance box 1 says every dispatch leg of the staff script can be done from the screen. The runbook's takeover also covers a request "a person decides" to take over. The exceptions never list such a request while its technician is active, so the screen offered nothing for it (G-OPSW-006-2).

### 12.2 Facts checked before coding

- P3-F1: ADR-0011 asks for an audited staff read only for its refusal record (amendment of 2026-11-28). ADR-0012 and ADR-0014 set no audit rule for reads. The exceptions and the candidates, with the same permission, record no audit row.
- P3-F2: the Operations specification, sections 3, 5 and 11: every manual action states its change first; `/ops/dispatch/:id` is the matching and assignment screen; authoritative actions are off until a refetch after a lost connection. Nothing in them conflicts with this part.
- P3-F3: no Claude prompt exists for this row (`docs/prompts` ends at Wave 2); the requirement governs.

### 12.3 Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P3-1 | The read | `getDispatchRequest`, `GET /api/v1/manage/service-requests/{requestId}`, `dispatch.exception.read`, the staff session rules. Exactly the seven fields of an exceptions entry | Paging on the list (never shows an active assignment); the homeowner's `getServiceRequest` (scoped to a property, and it returns household data) |
| P3-2 | One mapping | `dispatchView` in Fulfillment's queries builds the list entry and the single answer; one contract schema, `DispatchRequestResponse` | A second copy of the reason rule |
| P3-3 | Audit | No audit row, as for the two reads of the same permission (P3-F1). Every command is audited | An audit row for this read alone |
| P3-4 | The workbench | State and version come from this read only. Supersedes D-3's list lookup and D-8's "only from the list" | Keeping the list lookup beside it |
| P3-5 | The kept answer | Removed (`answerOffer`, `answerAfterRead`, `ALWAYS_LISTED`): it stood in for a missing read. Its protections stay: after a command everything is read again, a superseded read is discarded, actions are off while a read is in flight, stale or offline, and nothing is resent | Keeping code no state needs |
| P3-6 | Opening a request | `/ops/dispatch` takes a full identifier, as the credential queue does. An invalid one gives no link | A search (FIX-OPSW-004 has it) |

### 12.4 What stays open

G-OPSW-006-3 (no read of a request's assignment, offers or visits), G-OPSW-006-4 (no case lookup by subject), OD-FUL-008-01 (a visit under way), G-OPSW-006-6 (closed by section 13), the recorded accessibility pass (FIX-OPSW-015 Part 2) and Part 3. None is an acceptance box of this row.

The reason shown for an assigned request is the last one recorded for sending it to a person, so it can be older than the assignment. The list has the same rule. For an assigned or scheduled request the workbench says so, and says that it cannot show the technician or whether they are on the way (G-OPSW-006-3).

### 12.5 Proof

| Claim | Test |
| --- | --- |
| Seven fields only; a request whose technician is active is in no list, the single read gives its state and version, and the takeover accepts that version | Fulfillment `takeover.integration.test.ts` |
| The shared mapping with the list; an unknown and a malformed identifier | Fulfillment `takeover.integration.test.ts` |
| The answer holds no requester, property, case or contact detail | Fulfillment `queries-matrix.integration.test.ts` |
| A person without the permission gets the same refusal for a real and an unknown request | API `fulfillment-matrix.integration.test.ts` |
| Staff route: permission, two factors, session age, each role | API `staff-routes.test.ts`, `fulfillment.test.ts`, `fulfillment-matrix.integration.test.ts` |
| The workbench reads the request and never the list; one failed read fails it whole | Operations `dispatch-api.test.ts`, `source-scan.test.ts` |
| The takeover a person decides on, from the identifier to the assignment; a closed and an unknown request; a bad identifier | Operations `e2e/specs/dispatch.spec.ts` |
| After a command only the newest read counts; a failed re-read switches actions off; a refusal re-reads and nothing is resent | the same |
| Reason tied to the identifier field, loading and refused states, accessibility scan | `e2e/specs/baseline.spec.ts` |

**Broken by hand, each caught by a named test and restored:** an eighth field in the answer; another reason rule; the route without its staff rule; the state and version from the list; actions left on after a failed re-read; no re-read after a refusal that says the state changed.

### 12.6 Security review (2026-12-25)

The `/security-review` skill ran on the exact head `fd81bb63aa8332ab16324a9daca66495b9b26537` (39 files), by reading the code only. No HIGH, MEDIUM or LOW finding. One observation, older than this part: G-OPSW-006-6. After that head came the merge of `main`, and from the independent review: a hint on the workbench for an assigned or scheduled request, one more API access test, and corrections of this record. The skill has not read those.

### 12.7 Status and the question for the part-owner

FIX-OPSW-006 stays IN PROGRESS. OD-OPSW-006-01 in the Wave 8 register asks whether it may be DONE before the live proof, with both readings and the engineering recommendation. Nothing in this part decides it.

## 13. An account that may not see the work orders (G-OPSW-006-6, 2026-12-25)

**Example.** An operations agent opens a request from the list of open problems. The role may dispatch, but may not read work orders. Before, the whole page was a refusal. Now the agent sees the request and the candidates and can act; the work order section says that this account may not see them.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P4-1 | Which failure is tolerated | Only the server's refusal of the work order read for a missing permission, while the other two reads succeeded. Every other failure (another read refused, no second factor, a session too old, a restricted account, no answer) still fails the workbench (D-3) | Tolerating any failed read: a page that hides an outage |
| P4-2 | What is shown | "Your account may not see the work orders": never "none exists" | An empty list |
| P4-3 | The takeover | Still offered. Its statement adds that the screen cannot say whether a visit is under way and that the server decides (it refuses one under way) | Withdrawing it: the role holds the key |
| P4-4 | The role | Unchanged. The key the server lists for the session only decides whether the work orders are asked for: a request known to be refused would count among the denials people watch in an outage. The server still decides, and its refusal for exactly the missing permission (`AUTH_FORBIDDEN`) is taken the same way | Seeding `work-order.staff-read` (a part-owner's decision) |

**Proof.** `dispatch-api.test.ts` "only the work orders may be hidden ..."; `dispatch-workbench.test.tsx` "an account that may not see the work orders ..."; `e2e/specs/dispatch.spec.ts` "an account that may not see the work orders still dispatches ..." with the accessibility scan. The other Operations screens, read against the seeds, are listed in the register under G-OPSW-006-6.

## 14. Completion evidence (2026-12-25)

**FIX-OPSW-006 is DONE with this pull request.** OD-OPSW-006-01 was decided A on 2026-12-25: built and tested in the repository is enough for DONE. This replaces the status in sections 11.7 and 12.7. Nothing here was run on Staging, and staff use no real data in the screens before FIX-SEC-005's live proof (rule R-1).

### 14.1 The four acceptance boxes

| Box | Proof (`apps/operations`) |
| --- | --- |
| Every dispatch leg from the screen, in a browser test | `dispatch.spec.ts`: "the open exceptions ..." (the list); "the dispatch legs (AC-1) ..." (start matching, generate, read candidates, offer, escalate, assign, with the paths, bodies and keys received); "the takeover (AC-1) ..." and "the takeover a person decides on (AC-1) ..." (read the request, take over, assign another). `runbook.test.ts`, new here: the screen calls every leg the runbook names, so a leg added later without its screen fails the test |
| A takeover without a recent sign-in | `dispatch.spec.ts` "a takeover without a fresh sign-in (AC-2) ..."; `refusals.test.ts` "AC-2 ..."; `dispatch-api.test.ts` "a refusal for a fresh sign-in ..."; that the real route needs one: API `staff-routes.test.ts` |
| A version conflict reads again and resends nothing | `dispatch.spec.ts` "a version conflict (AC-3) ..."; `dispatch-api.test.ts` "a version conflict is one request ..."; `refusals.test.ts` "AC-3 ..." |
| No page holds data outside the access gate | `baseline.spec.ts`, for `/ops/dispatch` and `/ops/dispatch/[requestId]`: "signed out ..." (no record in the document, nothing asked of the API) and "refused ..." (no record, no read); `source-scan.test.ts` "every component file under app/ ..." |

**Runs before the last join with `main` (2026-12-25, one machine under heavy load):** unit tests of the Operations app 1,063 of 1,063 in 63 files; `dispatch.spec.ts` and `baseline.spec.ts` 227 of 228. All 25 tests of `dispatch.spec.ts` passed. The one that failed is the focus test of the case page in `baseline.spec.ts`: after five seconds the page still said "Checking your access", so it had not opened yet; it is not one of the tests named above. The numbers of the exact head are in the pull request.

**`runbook.test.ts` broken by hand, each break found:** a leg added to the runbook that no screen has; the takeover taken off the list of forwarded operations; the assignment renamed in the calls of the screen.

### 14.2 What DONE does not say

- **A takeover done directly on the dispatch screen writes no manual-action record on a case** (G-OPSW-006-5). It is audited. With a case linked, the takeover is done in the case and is a manual action.
- The screen cannot show who is assigned or whether they are on the way (G-OPSW-006-3), nor find a case by its request (G-OPSW-006-4). A technician whose visit is under way cannot be replaced (OD-FUL-008-01, undecided).
- **No screen-reader pass by a person is recorded** (OD-W8-26 A). It is due before the screens go live, with Part 3 and FIX-OPSW-015 Part 2. It is not an acceptance box.
- Part 3, live use, waits for FIX-SEC-005. Until then the staff script stays the current path for every leg (OD-W8-27 A).

## 15. Reaching the customer, and closing because they asked (G-FUL-002-1, Q7a, on the screen; 2026-12-29)

**Example.** Nobody can take a job. A staff member calls the customer, who says: "Please close it, I found somebody." The server could record both and close the request, but only through the staff script, so staff at the screen were stuck. Now they record the call and close the request on its page.

**Review tier HIGH:** the screen offers a power action that already exists. No route, permission, contract, event, table or server rule is added or changed.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P5-1 | Where | The request's page, only while the request waits for a person (`MANUAL_DISPATCH`), as the server allows | The case page: a second place for the same step |
| P5-2 | Recording a try | Two lists, the way and what came of it. No field to type in, nothing chosen beforehand, and both are emptied after an answer. Whether a try was answered or not, it is shown in a list on the page | A note field: the server keeps no number, address or text |
| P5-3 | Closing because the customer asked | Switched on only while the last recorded talk is a wish to close. Otherwise the panel says what to do first. The server checks its own record again | Always on, with the server's refusal as the only help |
| P5-4 | "Not reached" | Not offered. The panel says that the owner has not approved how many tries it needs or how long to wait. The tries can be recorded all the same | A number made up here |
| P5-5 | What is said before the close | The reason; no visit and no technician are on it; nothing is charged; this step does not touch a hold on the card, which is freed afterwards by itself when no work had started, and a person at Fixora is told if that fails; an old work order stays open; the customer's page says that Fixora closed it, and why; it cannot be undone. **No notice is promised:** it needs an active template and the customer's settings | "The customer is told": not always true |
| P5-6 | Refusals | Own words and a next step for "did not ask", "work started" and "work finished"; the others have theirs already. A changed request is read again and nothing is sent again by itself. A try whose answer was lost is asked for under the same key, so it is not written twice. Once the page read again shows it, the choices and the key are dropped, so a second real try of the same kind is recorded as one | |
| P5-7 | Words | "Customer", as on every page of Operations. The server's codes keep their names | |

**Not here:** the customer's phone number or address. No staff read gives it, so this page does not say where to find it.

**Proof.** `contact.contract.test.ts` (the codes against the domain's source; which record allows the close), `offer.test.ts` (the state against the transition table), `dispatch-api.test.ts` (paths, bodies, keys), `refusals.test.ts`, `dispatch-workbench.test.tsx`; in the browser `dispatch.spec.ts` (five journeys, with the accessibility scan) and, with the real server, `tests/e2e/src/specs/ful-002-close-asked.spec.ts`.
