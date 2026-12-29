# FIX-HO-014 - Phase 1 Plan and Implementation Record (homeowner: completion and sign-off)

**Requirement:** `docs/requirements/wave-7/FIX-HO-014.md` (Wave 7, sequence 10 of 18, P1; owner platform; app `apps/homeowner`). Review tier **HIGH** proposed (section 8): two household routes are added to Service Execution and the household's read of the outcome is narrowed to the request's creator (an authorization and privacy change); the screen itself is presentation.
**Branch / worktree:** `req/FIX-HO-014-completion-signoff`, `/Users/nawaz/projects/fixora-wt-ho014`, from `origin/main` at `04534b13`. Not pushed; no pull request.
**Decision rule:** the owner removed the plan-approval gate (2026-10-31); every decision below is the recommended option, **lead-adopted**, implemented at once. No founder, legal or commercial value is set here.
**Split (D-1):** the requirement cannot be built whole without a migration and without a command no source names, both of which the lane brief says to stop on. **Part 1 (this branch):** the completion screen, read-only, exactly the OD-W7-07 placeholder screen ("the completed work read-only and no sign-off button"), over two new household reads of Service Execution restricted to the request's creator (OD-W7-09 placeholder C). **Part 2 (blocked, G-HO-014-2):** the homeowner's own sign-off, which needs a property-typed permission key seeded by an identity migration (none reserved for this lane). **Part 3 (blocked, G-HO-014-1):** "report a problem", which needs a command no specification names. **Part 4 (blocked, OD-ENG-001-01):** the review request, after FIX-ENG-002's `SubmitReview` accepts content.
**Server:** two routes and operations added (`getTechnicianFindingsAsHomeowner`, `getInstalledPartsAsHomeowner`), no new permission (both use `work-order.read`), no field, policy, event, job or migration. The household read of `getServiceOutcome` is narrowed to the request's creator.

## 1. Understanding

Once the technician has completed the work, the homeowner who made the request opens the completion page from the request page and reads what the technician recorded: the findings, the installed parts and, when a person has recorded one, the outcome, labelled as the technician's record and apart from the AI preliminary result. OD-W7-07 option A (founder, round 19) wants the homeowner to sign off ("the work was completed as described", nothing about payment) or report a problem (recorded on the work order, reaching a person); neither has a server command the homeowner can call today (sections 1.1 and 4), so Part 1 ships the read-only screen the OD-W7-07 placeholder describes and the work order stays `COMPLETED` until a person acts, as OD-W7-07 A and OD-W5-09 require.

### 1.1 Facts read on the branch (`04534b13`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **Sign-off has no homeowner route.** `RecordCustomerSignoff` is reachable only as the staff route `POST /manage/work-orders/{id}/customer-signoff` (`work-order.homeowner-instruction`, platform-typed, `platform_admin`; the OD-W5-09 person path, power action). The command is `asStaff`: it takes an `instruction_reference`, opens `COMPLETED -> CUSTOMER_REVIEW`, records the sign-off as signed by the request's creator and recorded by the person, and audits `work-order.signoff.recorded-for-homeowner`. The API specification section 13 lists `POST /api/v1/work-orders/{id}/signoff`; it was never built. The Service Execution specification (amendment, trigger bullet) says `COMPLETED -> CUSTOMER_REVIEW` is taken "only inside the audited path by which a person records the homeowner's sign-off" | `domains/service-execution/src/application/commands/staff-commands.ts` `recordCustomerSignoffCommand`; `apps/api/src/routes/service-execution.ts`; `docs/05-platform/api-contract-specification.md` section 13; `docs/04-domains/06-service-execution.md` | A homeowner sign-off needs a homeowner command, a route and a specification amendment (Part 2) |
| F2 | **Every route authorises one seeded permission key.** The household roles hold exactly `work-order.read` (owner and member) and `scope-change.decide` (owner), seeded by identity migration `0056`; a new key needs a new identity migration (precedent `0077`, one key) | `domains/service-execution/src/application/commands/permissions.ts`; `platform/database/migrations/0056_identity-service-execution-permissions.sql`, `0077_...` | A sign-off route needs a migration: **stop** (lane brief). Reusing `scope-change.decide` would widen a key whose description is the scope decision (rejected, D-2) |
| F3 | **No "report a problem" command exists anywhere.** The Service Execution command list (specification section 7) has no homeowner statement, concern or dispute; complaints (FIX-RISK-008, `openComplaint`) accept only a staff actor under the OD-W6-15 placeholder and refuse every open until a categories policy version is approved; the OD-W7-19 path is an engineer calling Engagement commands for failed notices, and the OD-W5-02 path an engineer calling Service Execution commands | `docs/04-domains/06-service-execution.md` section 7; `docs/requirements/wave-6/FIX-RISK-008.md` and `docs/execution/wave-6/founder-decisions-needed.md` OD-W6-15; Wave 7 register OD-W7-19; Wave 5 register OD-W5-02 | Nothing lets the homeowner record the statement server-side without a new contract: **stop** on it (lane brief), G-HO-014-1 |
| F4 | **The household reads of a work order.** `GET /work-orders/{id}` (state, version), `/scope`, `/scope-history`, `/approval-status`, `/outcome`, all `work-order.read` on the property of the request (owner and member). `GetTechnicianFindings`, `GetInstalledParts` and `GetCompletionEvidence` refuse every household viewer with the non-participant answer ("OD-W5-10: a separate privacy decision"), and their only routes are the technician's | `domains/service-execution/src/application/queries/queries.ts`; routes file | OD-W7-09 placeholder C lets the creator read findings, parts and outcome as text: D-2 adds the two household routes |
| F5 | **The outcome read is household-wide today** (owner and member, any state). It is called by no client (`apps/*/src`: no `getServiceOutcome`); the integration matrices read it as the creator | `queries.ts` `getServiceOutcome`; `authorization-matrix.integration.test.ts`, `service-matrix.integration.test.ts` | OD-W7-09 placeholder C: only the creator. Narrowed in D-2 |
| F6 | **The creator fact** is Fulfillment's `request(...)` through `requestParties` (a port failure throws the retryable `SERVICE_PORT_UNAVAILABLE`), asked after the read's transaction closes (lesson 8; `withDecisionRights`, `householdSeesPrice`) | `application/commands/runtime.ts`; `queries.ts` | D-2 asks it the same way |
| F7 | **The completed states.** `COMPLETED -> CUSTOMER_REVIEW -> CLOSED` is the only way into `CLOSED`; the ended-assignment close goes to `CANCELLED` | `domain/state-machines/transitions.ts`; `work-order-operations.ts` `closeAfterAssignmentEnded` | "Completed work" is exactly `COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED` (D-2) |
| F8 | **What the rows carry.** A finding: `id`, `source_type` (only `TECHNICIAN_CONFIRMED`), `description`, `observed_at`, `supersedes_finding_id`, `recorded_at`. A part: `description`, `manufacturer`, `model_number`, `serial_number`, `quantity`, `installed_at`, `supersedes_installed_part_id`, `work_task_id`. The outcome: `outcome_code`, `summary`, `recorded_at`. No row carries a price; the scope versions do (FIX-TECH-021: `price` `{ total, lines }`, money as `{ amount_minor, currency }`), and household readers who did not create the request read `price: null` | `domain/aggregates/dto.ts`; `domain/value-objects/price.ts`; `packages/money/src/wire.ts` | The screen reads no scope at all (D-3) and the scan bans every price field (D-6) |
| F9 | **The FIX-TECH-021 hand-off H-5:** "no priced approval may count as consent to a charge until the price is shown to the request's creator at the decision (OD-W6-04 option A)", owed to FIX-HO-013, FIX-COM-003 and FIX-COM-004 | `docs/implementation/FIX-TECH-021-plan.md` H-5 | No amount on this page, the creator included: showing a price here, outside the FIX-HO-013 decision, would be a price shown with no governed meaning (D-6) |
| F10 | **The request stays `SCHEDULED` after completion** (Fulfillment's `WORK_COMPLETED` consumer ends the assignment and leaves the request state), and the household reads are not tied to the assignment | `domains/marketplace-fulfillment/src/application/commands/consumers.ts`; `queries.ts` `visibleWorkOrder` | The FIX-HO-011 gating (`assigned` or `scheduled`) holds on the completion page |
| F11 | **Interim and release wording.** Founder round 16: interim artifacts carry "INTERIM — pending counsel review" and are active in test environments only; "a release composition still refuses interim wording". The server-side precedent is `interimAgreementVersion(APP_ENV)` (null in production). The homeowner precedents FIX-HO-011 and FIX-HO-012 mark placeholder wording "Placeholder text, not for release." on the screen | `docs/01-business/founder-decisions/founder-round-16.md`; `apps/api/src/composition/supply.ts`; `components/service-work/scope-change-view.tsx` | Part 1 has no sign-off statement, so no interim wording is shown; Part 2 carries the release refusal server-side (G-HO-014-2) |
| F12 | **The homeowner app's service screens** (FIX-HO-011, FIX-HO-012): `lib/service-work` (`readCurrentWorkOrder`, the work-status copy table, `load.ts` with pinned calls per refresh), `useRevalidatingLoad`, `createRefreshLoop` at `POLL.ceilingMs` while the work can move, the source scan over `lib/service-work`, `components/service-work` and `app/service`, the PWA page classification | `apps/homeowner/src/lib/service-work/*`, `lib/pwa/critical.ts` | The page follows them |
| F13 | **A completed work order in the browser.** `tech-012-complete.spec.ts` reaches `COMPLETED` through the real routes: `seedVisit`, the staff `createWorkOrder`, en-route and arrived, accept, `confirmScopeV2` (priced, test data), start, an after-work photo, the completion fixture of `service.completion-evidence`, `completeWork` | `tests/e2e/src/specs/tech-012-complete.spec.ts`, `harness` | The unmocked journey reuses these steps (D-9) and adds a finding and a part |

### 1.2 Decisions the requirement depends on

- **OD-W7-07 (founder, option A):** sign-off means "the work was completed as described", nothing about payment; "report a problem" records the homeowner's statement and reaches a person; no window, countdown or automatic close (FD-10 open); the work order stays `COMPLETED` until the homeowner acts or a person closes it with a reason. Part 1 shows no window or countdown and closes nothing; the commands are Parts 2 and 3.
- **OD-W7-09 (open; placeholder C):** only the request's creator sees findings, parts and outcome, as text; no photo or completion evidence; nothing for a later owner. Built server-side (D-2): another household member, a later owner or another household is refused.
- **OD-W7-06 (founder, option A) and OD-ENG-001-01 (open):** no review request is shown; Part 4.
- **OD-W7-13 (counsel, placeholder):** interim wording in test environments only, labelled "INTERIM — pending counsel review"; the release refuses it. Part 1 shows no statement wording (F11).
- **OD-W5-05 (founder, option A):** only the creator signs off, with a recent sign-in (ADR-0014). Part 1 offers no sign-off; the creator-only reads apply the same creator fact.
- **OD-W5-09 (founder):** until the homeowner can sign off in the app, a person may record sign-off solely at the homeowner's explicit instruction. The page says the app offers no sign-off and links support.
- **W7-C10 and FIX-TECH-021 H-5:** no price, payment, estimate or payment status anywhere on the page, the creator included (D-6).

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **Split** | Part 1 as the header states; Parts 2 to 4 wait on G-HO-014-2 (a reserved migration number and the lead's go), G-HO-014-1 (a decision on the command) and OD-ENG-001-01. Part 1 is the OD-W7-07 placeholder screen, so it is a coherent release on its own | Building the sign-off with a migration number nobody reserved (the brief: stop); reusing `scope-change.decide` (D-2); a client-side "report a problem" that sends a support message or `mailto:` (records nothing server-side, so it is not OD-W7-07 A's "records the homeowner's statement") |
| D-2 | **Server: the creator's reads of completed work** (the HIGH look) | Two household routes over the existing queries, in the homeowner block beside `getServiceOutcome`: `GET /work-orders/{id}/findings` (`getTechnicianFindingsAsHomeowner`) and `GET /work-orders/{id}/parts` (`getInstalledPartsAsHomeowner`), `work-order.read`, audience `homeowner`, the existing response schemas. In the query, a household viewer is admitted only while the work order is in a completed state (`COMPLETED_WORK_STATES`: `COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED`, F7), else the non-participant answer; the technician write options stay false for it. After the read's transaction closed, `forRequestCreator` asks Fulfillment for the creator (`requestParties`, F6): another viewer is the non-participant answer; a failed port read is the retryable `SERVICE_PORT_UNAVAILABLE`, never a pass. `getServiceOutcome` gets the same creator step for a household viewer (F5; no state rule, since an outcome is written only after completion). Technician and staff viewers are unchanged | A new composite `GetCompletedWork` operation (an operation no specification names; the requirement lists the existing reads); reusing the technician routes for the homeowner (organization-typed keys); a client-side creator check (the client holds no rule) |
| D-3 | **Route, entry, classification** | A new page `/service/[requestId]/complete` (`ROUTES.serviceComplete`), keyed by the request like the scope and change pages, protected, classified **non-critical** in `lib/pwa/critical.ts` ("read only"). Entry: the work-status card shows "See the completed work" while the server's state reads `completed` or `closed` (request page and scope screen) | A section of the scope screen (the route table names `/service/:id/complete`) |
| D-4 | **What the page reads** | `loadServiceCompletion`: the request (FIX-HO-009 gating), the work-order list (the current work order, FIX-HO-011 D-1), then, only when the work-status outcome is `completed` or `closed`, the three reads `getTechnicianFindingsAsHomeowner`, `getInstalledPartsAsHomeowner`, `getServiceOutcome` in parallel; before completion the page says the work is not recorded as complete and makes no fourth call. `parseCompletedWork` is an allowlist: per finding the id, the words and the observed instant; per part the description, manufacturer, model number, serial number, quantity and installed instant; the outcome's summary words and instant. Superseded rows are not shown (a row another row supersedes is the older record). A body naming another work order, a field it cannot read whole or a finding whose `source_type` is not `TECHNICIAN_CONFIRMED` makes the whole read unreadable. No `outcome_code` is shown (OD-SVC-002-02: no governed wording per code), no evidence is read (OD-W7-09 C) | Showing the outcome code as text (an engineering code, not homeowner wording); reading the scope for the words "as described" (the scope is linked instead, the scope screen owns it, and its read carries the price) |
| D-5 | **What the page shows** | h1 "Completed work"; the work-status card; a section "Recorded by your technician" with the findings and the installed parts (each part's words, the make and model and serial when present, the quantity), each with its recorded instant; a section "Outcome" with the summary when a person recorded one, else "No outcome is recorded yet."; the sentence "This is your technician's record of the visit. It is separate from the preliminary result of your diagnosis." (the FIX-HO-011 precedent); a section "Sign-off" with "This app does not offer a sign-off yet. Fixora support can help." and the support link; links to the scope screen and the request. No window, countdown or close is mentioned | A sign-off button disabled (suggests a rule the client holds); interim statement wording (no statement is offered, F11) |
| D-6 | **No price (W7-C10, FIX-TECH-021 H-5)** | The page reads no scope, approval or payment route (scan); the allowlist copies no field outside D-4; the lane's money-word scan covers the new files; the field scan is extended to every price field a Service Execution read returns (`price`, `base_price`, `proposed_price`, `price_change`, `amount_minor`, `currency`, `total`, `lines`); the mocked spec serves bodies with extra price-shaped fields and finds no amount | Showing the creator's price (H-5: a price shown outside the FIX-HO-013 decision has no governed meaning) |
| D-7 | **Refusals** | A 403 on any of the three reads (a household member, another household, a later owner) is the shared `forbidden` state ("You do not have access") with its reference, no reason (the server states none); 404 and the other failures are the shared states; an unreadable body is its own line with "Try again" | "Only the person who made the request can see this" (a reason the server did not state) |
| D-8 | **Realtime, offline and storage** | Polling only, the existing loop at `POLL.ceilingMs`, visible tab only, while the work can move (`workChanges`: until `closed`); per tick at most five calls, pinned by `load.test.ts`. Nothing is stored on the device and the service worker handles no API request (FIX-HO-018), so nothing is cached; offline the page shows the shared offline state, and nothing is committed offline because the page sends nothing | A stream (none mounted) |
| D-9 | **Browser proof** | Unmocked `tests/e2e/src/specs/ho-014-completion-live.spec.ts` in the `technician` project (its fixtures, F13): a real completed work order with a real finding and a real part; the creator opens the page from the request page and reads both, labelled, with no amount although the scope is priced; a household member gets the refusal on the page while the real route answers 403; before completion the page says so and calls no completed-work read; the page sends no POST. Mocked, contract-guarded `ho-014-completion-states.spec.ts` in `chromium`: superseded rows hidden, an outcome with a summary, no outcome, an unreadable body, a 403, offline, price-shaped extra fields with no amount on the page | Running the live spec in `chromium` (its fixtures break `vs-003`, FIX-HO-011 F11) |
| D-10 | **Accessibility** | One h1, headed sections, lists for rows, `<time dateTime>`, the work-status card's polite region (`aria-live="polite"`, no `role="status"`, the FIX-HO-012 and FIX-HO-017 lesson); axe on every main state. Focus-after-result is Part 2's (no action in Part 1) | |

None of D-1 to D-10 is a Constitution section 31 trigger: no permission, policy, state, event or migration is added; D-2 adds two read routes over existing queries and narrows a read.

## 3. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 The completed work is shown from the server and labelled apart from the AI result | Unmocked `ho-014-completion-live.spec.ts` "the creator reads the technician's finding and part ..."; unit `completion.test.ts` (the allowlist); component `completion-view.test.tsx` (the label sentence, the sections) |
| AC-2 Sign-off and report a problem confirmed by the server; stale version; offline never commits | **Not built in Part 1** (Parts 2 and 3). Part 1 proves the page sends nothing: unmocked (no POST), source scan (no command operation, no `submitCommand`), mocked offline (the shared offline state, nothing sent) |
| AC-3 Another homeowner's work order is unreachable; a household member who did not book sees the refusal | Domain integration `authorization-matrix.integration.test.ts` "FIX-HO-014 D-2 ..." (creator reads; member, other household refused; before completion refused; port failure retryable); API integration `service-matrix.integration.test.ts` (the two routes in the matrix); unmocked (a member sees the refusal; the real route answers 403); mocked (a 403 is the shared refusal) |
| AC-4 No payment or price text appears (source scan) | `source-scan.test.ts` (money words; every price field; no scope, approval or payment read on the page); unit (a priced-looking body copies nothing); mocked (no amount); unmocked (the scope is priced and no amount is on the page) |
| D-2 creator-only and completed states | Domain integration as AC-3; route unit `service-execution.test.ts` (permission per operation, route count) |
| D-8 call bounds | Unit `load.test.ts` (five calls when completed; two before; none of the three for an inactive request) |
| Accessibility | axe in both specs on the main states |

## 4. Open decisions and gaps

- **G-HO-014-1 (new, register): no command records the homeowner's "report a problem".** OD-W7-07 A needs the statement recorded on the work order and reaching a person; no source names such a command (F3). Placeholder: no control; the page links support. Blocks Part 3.
- **G-HO-014-2 (new, register): the homeowner sign-off route needs a migration.** A property-typed key (for example `work-order.signoff`, owner role, narrowed to the creator by the command) seeded by an identity migration, a homeowner variant of `RecordCustomerSignoff` (the creator, independence, recent sign-in, `expected_version`, the idempotency key; `COMPLETED -> CUSTOMER_REVIEW` then the sign-off, signed and recorded by the creator), the route `POST /work-orders/{id}/signoff` of API section 13, a server-stated `can_sign_off`, the OD-W7-13 release refusal (a production composition offers and accepts no sign-off while the statement is interim, the `interimAgreementVersion` precedent), and a Service Execution specification amendment of the trigger bullet. Needs a reserved migration number. Blocks Part 2.
- **OD-W7-09 (open):** placeholder C built (D-2). When decided, the household's reach widens in `forRequestCreator` and the evidence read follows.
- **OD-ENG-001-01 (open):** Part 4.
- **OD-W7-13 (open):** no interim wording in Part 1.
- **Lead rulings (2026-11-28, after the Part 1 review):** G-HO-014-1 option A and G-HO-014-2 option A are adopted. Both share one identity migration (the two property-typed keys) and are built as Parts 2 and 3 after Part 1 merges.
- **Conditions on Part 2 (sign-off), from the Part 1 review.** The homeowner sign-off command keeps, in the command's order: the creator (OD-W5-05, read through Fulfillment at the command, so a creator later removed from the household or demoted to member can no longer sign off: the route's key is the owner role's and the command reads the creator, so either failing refuses, fail closed; today a membership ends only when its account closes and the only role transition is member to owner (migration 0012 guards), so the demotion is not reachable yet and the Part 2 tests state the rule through a closed account and a member who is not the creator); independence from the work order's technician (`requireIndependentOf`, OD-SVC-005-01); the live-assignment check where the command requires it (`requireLiveAssignment`, as the decision commands; whether a completed work order's ended assignment refuses is stated in the Part 2 plan from Fulfillment's `WORK_COMPLETED` consumer, never assumed); the ADR-0014 recent sign-in on the route; `expected_version` and one idempotency key; the Service Execution specification amendment of the trigger bullet (`COMPLETED -> CUSTOMER_REVIEW` also inside the homeowner's sign-off); and the OD-W7-13 production refusal: a production composition neither states `can_sign_off` true nor accepts the command while the statement wording is interim.
- **Conditions on Part 3 (report a problem), from the Part 1 review.** The statement must reach a person: a staff read listing the work orders with an open homeowner statement, keyset paged (the `listUnconfirmedRejectionPaths` precedent, G-TECH-009-1), for the OD-W5-02 person path. It is kept apart from complaints: FIX-RISK-008 owns complaints, and the Service Execution specification amendment says so (a statement is not a complaint and opens none). No new event: the event catalog has no concern event, and none is added. The free text gets a retention-registry entry in the existing decided pattern of every Service Execution table (a `serviceRecord` class, deferred, as FIX-SVC-001 D-14 and each later service table); no new class is invented, and if that pattern does not fit the review of Part 3 registers a gap.

## 5. Out of scope

Sign-off, report a problem and the review request (Parts 2 to 4); evidence photos (OD-W7-09); payment status and every price (FIX-HO-013); service history (FIX-HO-015); complaints and claims.

Work tasks (review MINOR-4): the requirement's Primary Flow names "tasks", but no household read of work tasks exists and OD-W7-09 (and its placeholder C) names findings, parts and outcome only, so tasks are not shown; adding them needs OD-W7-09's answer or a register entry, not this requirement.

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Part 2 (G-HO-014-2, option A adopted): reserve one identity migration number for both keys; the build list is the register entry and section 4's conditions | the lead |
| H-2 | Part 3 (G-HO-014-1, option A adopted): built after Part 1 merges, under section 4's conditions | this lane |
| H-3 | FIX-HO-015 (service history) can reuse `forRequestCreator` and `COMPLETED_WORK_STATES` for the same placeholder | FIX-HO-015 |
| H-4 | FIX-VS-008 can drive the page with `service-work-complete-link`, `completion-findings`, `completion-finding`, `completion-finding-text`, `completion-parts`, `completion-part`, `completion-part-text`, `completion-outcome`, `completion-outcome-text`, `completion-no-outcome`, `completion-separate`, `completion-signoff`, `completion-not-complete` | FIX-VS-008 |
| H-5 | **No amount on this page, the creator included.** FIX-TECH-021 H-5: no priced approval counts as consent to a charge until the price is shown to the creator at the decision (FIX-HO-013, Wave 6). This page reads no scope or payment route, and the source scan bans every price field the Service Execution reads return (`price`, `base_price`, `proposed_price`, `price_change`, `amount_minor`, `currency`, `total`, `lines`, `amount`) and every payment read in the lane's files; FIX-HO-013 owns where a price is shown | FIX-HO-013 |

## 7. Contradictions with higher-authority sources

- **C-1.** The requirement says "Data Changes: None (client only)" and review tier STANDARD; OD-W7-09 placeholder C needs the creator to read findings and parts, which no household route served. Resolved as the lane brief allows: two additive read routes and the outcome narrowing (no migration), tier HIGH, a dated note on the requirement.
- **C-3 (review MINOR-2, left as is).** `outcome_code` stays in the household's `getServiceOutcome` answer although no governed wording exists for it (OD-SVC-002-02) and the page never shows it. `ServiceOutcomeViewResponse` lists it as a required property, and removing it (or making it nullable) is an `OAS_BREAKING` change under the contract pipeline's rules (`platform/api-contract/src/baseline.ts`: "property removed", "type changed"). The household learns only a governed engineering code that a person chose; the page's allowlist (`completion.ts`) and scan keep it off the screen. A versioned household outcome read can drop it when OD-SVC-002-02 is decided.
- **C-2.** The requirement's acceptance criterion 2 (sign-off and "report a problem" confirmed by the server) cannot be met without a migration (G-HO-014-2) and a command no source names (G-HO-014-1); the lane brief says to stop on both. Part 1 meets AC-1, AC-3 and AC-4; AC-2 is Parts 2 and 3.

## 8. Completion record (Part 1)

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. Review tier proposed: **HIGH** (two household routes, a narrowed household read: authorization and privacy); the screen is presentation.

**Server (Service Execution, additive; no migration).** `application/queries/queries.ts`: `COMPLETED_WORK_STATES`, `CreatorRead`, `forRequestCreator` (the creator step after the transaction), `requireCompletedForHousehold`; `getTechnicianFindings`, `getInstalledParts` and `getServiceOutcome` return the read for the step. `contracts/application.ts` composes them. `apps/api/src/routes/service-execution.ts`: `getTechnicianFindingsAsHomeowner`, `getInstalledPartsAsHomeowner` in the homeowner block. `contracts/api/openapi.yaml` (two paths; the outcome description), regenerated `contracts/generated/api/openapi.json`, `operations.json`, `packages/api-client/src/generated/operations.ts` and `types.ts`.

**Client.** New: `app/service/[requestId]/complete/page.tsx`, `components/service-work/completion-screen.tsx`, `completion-view.tsx`, `lib/service-work/completion.ts`; `load.ts` `loadServiceCompletion`, `completionRefreshes`; `work-status.ts` `workCompleted`. Changed: `work-status.tsx` (the "See the completed work" link), `scope-view.tsx`, `scope-screen.tsx`, `tracking-screens.tsx` (pass the link), `routes.ts`, `pwa/critical.ts` (non-critical, read only). Tests: `completion.test.ts`, `load.test.ts`, `completion-view.test.tsx`, `source-scan.test.ts` (three new scans), `fixtures.test-support.ts`.

**Tests outside the app.** Domain integration `authorization-matrix.integration.test.ts` ("FIX-HO-014 D-2 ...", 4 tests); API integration `service-completion-policy.integration.test.ts` (the creator reads completed work over HTTP; co-owner, member and stranger refused; the creator refused before completion), `service-matrix.integration.test.ts` (40 rows); route unit `service-execution.test.ts` (40 operations). Browser `tests/e2e/src/specs/ho-014-completion-live.spec.ts` (unmocked, `technician` project, 3 tests) and `ho-014-completion-states.spec.ts` (stubbed, contract-guarded, `chromium`, 6 tests); `playwright.config.ts` routes the live spec to the technician project.

**Docs.** This plan; the requirement (IN PROGRESS, the plan note); the Service Execution and Homeowner App Specification amendments of 2026-11-28; the Wave 7 register (G-HO-014-1, G-HO-014-2, a dated note under OD-W7-09).

**Pins (old -> new).** Service Execution routes 38 -> 40; homeowner pages classified 33 -> 34 (one non-critical). Permissions, policies, events, migrations: unchanged.

### 8.1 Break-by-hand (all work committed before each break; each restored with `git checkout`)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | `forRequestCreator` skips the creator comparison | domain integration "every other household viewer ... is refused alike for all three reads" and "the creator keeps reading in CUSTOMER_REVIEW and CLOSED ..." (the other household viewer read the outcome) |
| B2 | `requireCompletedForHousehold` admits any state | domain integration "the creator reads the findings, parts and outcome of completed work ...; before completion the findings and parts are refused" |
| B3 | the part's `price` field read in the allowlist (a price appearing) | `source-scan.test.ts`: the money-word scan, "reads no money field ..." and "FIX-HO-014 D-6 ... no file reads any price field ..." |
| B4 | the completion link and the record read from any state | `load.test.ts` "before completion: TWO calls ..."; `completion-view.test.tsx` "D-3: the work status card links ..." |
| B5 | a failed Fulfillment read treated as the creator | domain integration "S6: a failed Fulfillment read is the retryable port error ..." |
| B6 | superseded rows shown | `completion.test.ts` "shows only the rows nothing supersedes ..." |
| B7 | a record read sent from the screen, outside the loader | `source-scan.test.ts` "FIX-HO-014 D-4 ..." and "FIX-HO-014 Part 1: nothing is sent from the completion page ..." |
| B8 | a refused read shown as an empty record (the non-creator refusal hidden; homeowner rebuilt) | mocked "D-7, AC-3: a 403 on the record reads is the shared refusal ..."; **unmocked** "AC-3: a household member who did not book sees the refusal ..." |

The brief's breaks for the stale version and the double submit have no subject in Part 1: the page sends no command (held by the scans of B7 and by the unmocked journeys' empty write lists). They belong to Part 2. "Offline never commits" is held by the mocked offline test (a lost read is the shared offline state; a lost refresh keeps the record labelled out of date; no request but GET is sent).

### 8.2 Review fix round (2026-11-28; independent HIGH review: approved, no blocker or major)

| Finding | What was done |
| --- | --- |
| MINOR-1 Superseded rows reached the household; only the client filtered them | `queries.ts` `currentForHousehold`: a household viewer reads only the findings and parts no other row supersedes (the `GetServiceOutcome` rule); technician and staff still read every row; the client filter stays as a second guard. OpenAPI descriptions of the two household operations updated and the contracts regenerated; the Service Execution amendment of 2026-11-28 says so. Domain integration (a corrected finding and part: the creator reads two of three, the technician three) and HTTP (`service-completion-policy`: the household reads only the correction) |
| MINOR-2 `outcome_code` in the household answer | Left in place: removing or nulling a required response property is `OAS_BREAKING` (section 7, C-3) |
| MINOR-3 Wider refusal loop | `service-completion-policy.integration.test.ts`: a former member (account closed, membership ended: rows are never deleted, migration 0012), the work order's own technician and staff each meet 403 `AUTH_FORBIDDEN` on the three household routes, in a completed state |
| MINOR-4 Tasks | Section 5: no household work-task read exists and OD-W7-09 names findings, parts and outcome only |
| NIT-1 Destructured price fields | `source-scan.test.ts` "review NIT-1": no price key reached by destructuring (a declaration or a parameter), a computed key or optional chaining, over every file of the lane |
| NIT-2 S6 test title | Retitled, and the test now asserts that a staff viewer still reads while the Fulfillment port fails |
| Conditions and lead rulings for Parts 2 and 3 | Section 4; the register entries G-HO-014-1 and G-HO-014-2 carry the lead's adoption of option A |

**Break-by-hand of the round** (committed first, restored with `git checkout`):

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| R1 | the household reads superseded rows again (`currentForHousehold` returns every row) | domain integration "the creator reads the findings, parts and outcome of completed work ..." and "the creator keeps reading in CUSTOMER_REVIEW and CLOSED ..."; HTTP `service-completion-policy` "no active version refuses ... " (the household listed the corrected finding) |
| R2 | `const { total } = item` in `completion.ts` | `source-scan.test.ts` "review NIT-1 ..." (the earlier scans missed it: the gap the nit named) |
| R3 | a destructured parameter `({ currency }) => currency` in `completion.ts` | `source-scan.test.ts` "FIX-HO-014 D-6 ..." and "review NIT-1 ..." |

## 9. Part 2 (homeowner sign-off, server): plan and record (2026-11-29)

**Branch / worktree:** `req/FIX-HO-014-part2-signoff`, `/Users/nawaz/projects/fixora-wt-ho014p2`, from `origin/train/2026-12-01` at `47a323b3`. Not pushed. Review tier proposed: **HIGH** (a permission, a household command route, a migration, an authorization read).

### 9.1 Decisions (lead-adopted under G-HO-014-2 option A; each the recommended option)

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P2-1 | Command shape | The homeowner's own path of `RecordCustomerSignoff` (application key `recordCustomerSignoffAsHomeowner`), no new section 7 name; the manifest is unchanged | A new section 7 command (the specification already names the command; only the actor path is new) |
| P2-2 | Permission | `work-order.signoff`, property-typed, household owner role only, migration `0096` (next free after `0095` on the train); the command narrows to the creator | Reusing `scope-change.decide` (F2); granting the member role (the command would still refuse, but the key would widen for nothing) |
| P2-3 | Order of refusals | A missing `expected_version` first (`EXPECTED_VERSION_REQUIRED`, in the command itself, review MINOR 2026-11-29), then the creator (Fulfillment port at the command), independence from the technician (`requireIndependentOf`), the served statement, the operation id, `expected_version`, then the pure steps | Statement first (a non-creator household owner would learn the production state) |
| P2-4 | Live assignment | Not checked: Fulfillment's `WORK_COMPLETED` consumer ends the assignment at completion (FIX-SVC-004 amendment, OD-W5-11 A; `domains/marketplace-fulfillment/src/application/commands/consumers.ts`), so the check would refuse every sign-off; the OD-W5-09 person path does not check it either | `requireLiveAssignment` (section 4 condition: stated from the consumer, not assumed) |
| P2-5 | OD-W7-13 | `signoffStatementVersion` composition value; `fixora-api` passes `interimSignoffStatementVersion(APP_ENV)` (`INTERIM_2026_11`, null in production, the `interimAgreementVersion` precedent); null refuses with `SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED` (422) and the read states `can_sign_off` false. The audit row records the version served (a closed code, D-19) | A per-request statement version in the body (no governed statement record exists yet) |
| P2-6 | `can_sign_off` | On `GetServiceOutcome` (the creator-only household read the completion page already makes), with `work_order_version`; computed by the command's own pure steps in the read's transaction (`customerSignoffOptions`) and the independence check after it closed (`withSignoffRight`); a failed port read is the retryable port error | On `GetWorkOrder` (shared by every viewer and every command answer); a new read operation |
| P2-7 | Signer and recorder | Signed by the creator, recorder null (the 0053 check forbids recorder = signer; null means the homeowner signed); `CUSTOMER_SIGNED_OFF` carries `recorded_for_homeowner` false; audit `work-order.signoff.record` | "Signed and recorded by the creator" literally (refused by the 0053 constraint) |

Limits stated, not built: the read cannot see the route's key, so a creator who is no longer a household owner would read `can_sign_off` true and be refused by the route (unreachable today: only owners create requests, and the only role move is member to owner). No client control: the completion page still shows the OD-W7-07 placeholder; the sign-off button, its interim label "INTERIM - pending counsel review" and focus handling are a later client part.

### 9.2 Tests

Domain integration `homeowner-signoff.integration.test.ts` (9 tests: the creator's sign-off with records, audit and the read before and after; replay; stale version; non-creators and an unknown id; a creator who is the technician; before completion; after the person path; no statement; port failures; technician and staff read false) and the command matrix row (`authorization-matrix.integration.test.ts`). API integration: `service-completion-policy.integration.test.ts` (over HTTP: the read states it, co-owner, member and stranger 403, stale 409, the creator 200 to `CUSTOMER_REVIEW`, the real outbox row), `service-matrix.integration.test.ts` (the 43rd row; the recent sign-in refusal), `authorization-matrix.integration.test.ts` (owner link). Unit: routes, staff routes, composition (production null), application contract.

### 9.3 Pins (old -> new)

Service Execution routes 42 -> 43; `apps/api/src/pins/routes.txt` +1 (`recordCustomerSignoffAsHomeowner`; published operations derived); permission keys pin +1 (`work-order.signoff`); household role links 34 -> 35; household owner matrix +1; application commands 19 -> 20; application errors 13 -> 14; Service Execution permissions 11 -> 12; homeowner recent-sign-in routes +1. Migrations: `0096`. No table, function, event, job, retention class, system actor or port edge.

### 9.4 Break-by-hand (committed first at `8492dce7`; each restored with `git checkout`)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | the command skips the creator check | matrix "recordCustomerSignoffAsHomeowner: 9 kinds, admitted creator"; "anyone but the creator meets the one refusal ..."; "OD-W7-13: ... a non-creator still meets the one refusal first"; "S6: ..." |
| B2 | the command skips the independence check | "OD-SVC-005-01: a creator who is the work order technician is refused ..."; "S6: ..." |
| B3 | the statement gate never refuses | "OD-W7-13: a composition that serves no statement (production) refuses the creator ..." |
| B4 | the route authorises `work-order.read` | route unit "the forty-three operations, each authenticated with the permission the plan names ..." |
| B5 | the route drops the recent sign-in | route unit "the creator decision routes need a recent sign-in ..."; staff-routes "no route outside /manage declares a staff rule ..." |
| B6 | `can_sign_off` skips the independence check | "OD-SVC-005-01: ..."; "S6: ..." |
| B7 | `0096` grants the member role too | identity "D6: migration 0019 adds household_role_permissions ..." (35 links); API "the seeded household-role links equal the section 1.2.1 matrix exactly"; the service matrix still passed (the command refuses a member: defense in depth) |
| B8 | production serves the interim statement | composition unit "founder round 25: the bootstrap composes ..." (`interimSignoffStatementVersion('production')`) |
| B9 | the command skips `expected_version` | "a stale version conflicts and writes nothing" |

### 9.5 Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-6 | The completion page's sign-off control (read `can_sign_off` and `work_order_version`, send `expected_version` with one idempotency key, recent sign-in step-up, the interim label, the server's answer only, offline never commits) | this lane, Part 2b |
| H-7 | Lead ruling 2026-11-29 (process deviation from the 2026-11-28 ruling of one shared migration; not a founder matter): the report-a-problem key takes its OWN Customer & Identity migration when Part 3 is built, at the next free number then; `0096` holds `work-order.signoff` only | this lane, Part 3 |

## 10. Part 3 (homeowner "report a problem", server): plan and record (2026-11-29)

**Branch / worktree:** `req/FIX-HO-014-part3-problem`, `/Users/nawaz/projects/fixora-wt-ho014p3`, from Part 2's head `f2d5e77c`. Not pushed. Review tier proposed: **HIGH** (a new command and a household command route, a permission, two migrations, a table holding personal free text, a staff read of that text).

**Migrations (both numbers provisional, renumbered at merge; session A confirmed 0096 to 0098 for this lane).** `0097_identity-work-order-concern-permission.sql` (Customer & Identity: the key and its one household link, plan H-7) and `0098_service-customer-concerns.sql` (Service Execution: the table `service.customer_concerns`). The owner rule of `db:validate` allows one owner per file, so the table cannot share `0097`.

**For the reviewer: `service.customer_concerns` holds personal data.** The `statement` column is the homeowner's own free text and `reported_by_user_id` names them; both are CONFIDENTIAL column comments marked "never logged". The table is append only (UPDATE, DELETE and TRUNCATE refused by trigger), under the deferred work-order retention class `service-customer-concern` (blockedBy OD-W5-11, the `serviceRecord` pattern of section 4; no new class or period), and is in every coverage list the other service personal-data tables are in: the retention registry and its contract test, the service retention test (17 -> 18 tables), the schema suite (classification, marked columns, exact columns, delete and truncate guard), the bundled table list of `platform/database/src/testing.ts`, the migration gate's table count, the proving fingerprint (`CHILD_TABLES`) and the API matrix fingerprint. Service Execution has no ADR-0017 erasure path for any of its tables (OD-W5-11 keeps them until a period is named), so none is added here; the gap is the same as for `technician_findings`.

### 10.1 Decisions (lead-adopted under G-HO-014-1 option A; each the recommended option)

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P3-1 | Command shape | A new section 7 command `RecordCustomerConcern` (application key `recordCustomerConcern`), with the Service Execution specification amendment of 2026-11-29 (Part 3) and the manifest entry | A path of an existing command (none records a homeowner statement); `OpenComplaint` (FIX-RISK-008 owns complaints; staff only under OD-W6-15) |
| P3-2 | Permission | `work-order.concern.record`, property-typed, household owner role only, its own migration `0097` (H-7); the command narrows to the creator | Reusing `work-order.signoff` or `scope-change.decide` (keys whose meaning is another act); the member role |
| P3-3 | Order of refusals | As Part 2: a missing `expected_version` (`EXPECTED_VERSION_REQUIRED`) and an unbounded statement (`SERVICE_REQUEST_INVALID`) before any read; the creator (Fulfillment port at the command, ADR-0011 P1 decision pool as in Part 2); independence from the technician; the operation id; `expected_version`; then the state rule | The state first (a non-creator would learn the work order's state) |
| P3-4 | Recent sign-in | Required on the route (register option A text; OD-W5-05; ADR-0014 decision 2), as the sign-off | No step-up (the statement is a decision-grade act on the creator's own request) |
| P3-5 | Record and version | A work-order child row, append only, several per work order, written under the work-order version (compared and bumped, FIX-SVC-001 D-7), states `COMPLETED` and `CUSTOMER_REVIEW` only (`CHILD_WRITE_STATES.customerConcern`); the work order's state does not change | A column on the work order (one statement only, an UPDATE of the root); a new state (OD-W7-07 A: the work order stays `COMPLETED` until a person acts) |
| P3-6 | Text bound | 1 to 4000 characters, something other than white space, no control character other than tab, line feed and carriage return: the domain's existing `isText` bound, the same CHECK as `technician_findings.description` (an engineering contract value, not a founder value) | A new bound |
| P3-7 | Event | None (section 4 condition): nothing is handed to the transition sink; the outbox is unchanged | A concern event (none in the canonical registry) |
| P3-8 | Reaching a person | `ListOpenCustomerConcerns` (`GET /api/v1/manage/customer-concerns`, `work-order.staff-read`, staff session rules, not a power action): open means the work order is still `COMPLETED` or `CUSTOMER_REVIEW`; oldest first, keyset on `(reported_at, id)`, `LIST_LIMIT` per page, one audit row per page naming the page size only. Answers the statement (the case fact, OD-W8-06 A) and never the homeowner's id | A resolve command or a handled flag (no source names one; registered as an open point); omitting the text (the person could not act) |
| P3-9 | Audit | `work-order.concern.record`: actor, state and version before and after, the concern id; never the text | The text or its length in the audit row |
| P3-10 | Retention | `serviceRecord('service-customer-concern', ...)`, CONFIDENTIAL, deferred, blockedBy OD-W5-11 (lead correction 2026-11-29: not OD-0011-2) | A new class or a period |

Limits stated, not built: no `can_report_problem` on a read (the client part will need one, H-8); a statement does not hold the sign-off or a payout (OD-W7-07 A names no such effect).

### 10.2 Tests

Domain integration `homeowner-concern.integration.test.ts` (9 tests: the creator's statement with the row, the version bump, no event, the audit row without the text, replay and a second statement; after a sign-off in `CUSTOMER_REVIEW`; no version, a stale version and six unbounded statements, the 4000 bound inclusive; non-creators and an unknown id; a creator who is the technician; before completion and after a person closed; port failures; the staff list's order, paging, cursor, audit, open rule and no user id; append only and the state CHECK), the command and query rows of `authorization-matrix.integration.test.ts`, the schema suite. Domain unit: `CHILD_WRITE_STATES` (the state table and every state through the real rule), the application contract (21 commands, the new query, 13 keys), transaction-required walk (47 methods), retention (18 tables). API integration: `service-completion-policy.integration.test.ts` (over HTTP: co-owner, member and stranger 403, stale 409, the creator 200 with `COMPLETED` at the next version, no outbox row, the staff list shows it, technician and homeowner 403 on the list), `service-matrix.integration.test.ts` (two rows; the recent sign-in refusal; the list a routine staff read), `authorization-matrix.integration.test.ts` (owner link). API unit: the route table (45 routes, 13 under `/manage`, the recent-sign-in list, the route shape and body handling), staff routes. Identity: household links 35 -> 36; permission-key pin. Migration gate: service tables 17 -> 18.

### 10.3 Pins (old -> new)

Service Execution routes 43 -> 45; routes under `/manage` 12 -> 13; `apps/api/src/pins/routes.txt` +2 (`listOpenCustomerConcerns`, `recordCustomerConcern`); `apps/api/src/pins/staff-routes.txt` +1 (`listOpenCustomerConcerns`); API matrix rows 43 -> 45; homeowner recent-sign-in routes +1 (`recordCustomerConcern`); permission keys pin +1 (`work-order.concern.record`); household role links 35 -> 36; household owner matrix +1; application commands 20 -> 21; application queries +1; Service Execution permissions 12 -> 13; command matrix 20 -> 21 commands; repository methods 45 -> 47 (repositories 5 -> 6); service tables 17 -> 18 (schema comments, retention test, migration gate); retention classes +1 (registry contract test, the worker start-up list of deferred classes); `CHILD_WRITE_STATES` +1 row; published operations +2 (generated contract and client). Application errors unchanged (14). No event, job, system actor or port edge.

### 10.4 Break-by-hand (committed first at `71d726ab`; each restored with `git checkout`)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| B1 | the command skips the creator check | matrix "recordCustomerConcern: 9 kinds, admitted creator" and "the matrix ran every cell"; "anyone but the creator meets the one refusal ..."; "S6: ..." |
| B2 | the command skips the independence check | "OD-SVC-005-01: a creator who is the work order technician is refused"; "S6: ..." |
| B3 | the command skips the missing `expected_version` refusal | "fail closed: no expected_version, a stale version, and a statement that is not bounded text are refused, and write nothing" |
| B4 | the command skips the text bound | the same "fail closed: ..." |
| B5 | the command skips `requireExpectedVersion` | the same "fail closed: ..." (the stale version passes: the bump compares the version read now) |
| B6 | `prepareCustomerConcern` skips the state rule | "the state rule: before completion and after a person closed ..."; unit "each child record is written only in its listed states > customerConcern" |
| B7 | the staff list drops the open-state filter | "ListOpenCustomerConcerns: ... a closed work order drops out ..." |
| B8 | the audit row carries the statement | "the creator reports a problem: ... one audit row without the text ..." |
| B9 | the route authorises `work-order.read` | route unit "the forty-five operations, each authenticated with the permission the plan names ..."; "a property-typed homeowner POST ..." |
| B10 | the route drops the recent sign-in | route unit "the creator decision routes need a recent sign-in ..."; "a property-typed homeowner POST ..."; staff-routes "no route outside /manage declares a staff rule ..." |
| B11 | the route admits another body field | route unit "the route hands the statement and the version to the command ...; any other body field is refused before the command" |
| B12 | `0097` grants the member role too | identity "D6: migration 0019 adds household_role_permissions ..." (36 links) |

### 10.5 Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-8 | The completion page's "report a problem" control (a read stating whether the creator may report now, `expected_version`, one idempotency key, recent sign-in step-up, bounded text, the server's answer only, offline never commits) | this lane, a later client part |
| H-9 | Open points under G-HO-014-1 (register note 2026-11-29): a handled mark other than the close; whether a statement holds the sign-off or a payout; the OD-W8-06 A reading of the staff list; the client wording | lead / owner |

### 10.6 Review fix round (2026-11-29; independent HIGH review: no blocker or major)

| Finding | Change |
| --- | --- |
| m1 | Each staff page's audit row (`work-order.customer-concern.list`) now names the page's `concern_ids` (identifiers only, never the text) beside `rows` and `after`; the list test checks that the audit rows together name exactly the concerns listed. Break-by-hand B13: the audit row without `concern_ids` fails "ListOpenCustomerConcerns: ..." |
| m2 | Registered, not built: no cap on statements per work order or per user; an owner threshold with no number proposed (register note under G-HO-014-1, point 5) |
| m3 | Documented, response unchanged: the `200` answer of `recordCustomerConcern` carries the statement, so the HTTP idempotency record keeps a copy for 30 days (FD-14 statement 8), the precedent of the technician's finding answer. Retention record: the table's class `service-customer-concern` (OD-W5-11) covers the table only; the key-store copy follows the active `http-idempotency-key` class. Registered under G-HO-014-1 (point 6) as a counsel and retention follow-up |
| Owner questions | OD-HO-014-01 (full text by default or a logged reveal; recommendation: full text with per-concern audit), OD-HO-014-02 (the never-deleted table and account deletion; added to the counsel tracker as a dated note), and the domain-wide gap G-SVC-DEL-1 (Service Execution has no ADR-0017 deletion participant; `docs/execution/wave-5/founder-decisions-needed.md`), OD-HO-014-03 (a statement blocks neither the close nor the sign-off; owner to confirm for the pilot) |

## 11. Hand-offs H-6 and H-8 (the completion page's sign-off and "report a problem"): plan and record (2026-11-29)

**Branch / worktree:** `req/FIX-HO-014-client-controls`, `/Users/nawaz/projects/fixora-wt-ho014c`, from `origin/train/2-base` at `24f48f5b` (Parts 1 to 3 merged there). Not pushed. Review tier proposed: **HIGH** for the server read (`can_report_problem`, an authorization statement on a creator-only read), **STANDARD** for the client (presentation over server statements).

### 11.1 Decisions (lead-adopted; each the recommended option)

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| C-1 | The read H-8 needs | `can_report_problem` on `GetServiceOutcome`, the creator-only household read the page already makes (P2-6 precedent): the creator step (`forRequestCreator`), `RecordCustomerConcern`'s own state rule in the read's transaction (`customerConcernOptions`, the `requireChildWriteState(..., 'customerConcern')` rule `prepareCustomerConcern` runs: `COMPLETED`, `CUSTOMER_REVIEW`), then the same independence check as `can_sign_off`, asked once after the transaction for both statements. No statement gate (OD-W7-13 governs the sign-off wording only). Technician and staff read false. No route, permission, migration or event | A new read operation; a client rule from the state word (the client holds no rule) |
| C-2 | Where the controls live | Below the technician's record and the outcome, in `components/service-work/completion-controls.tsx`, drawn by the screen from `view.actions` (the outcome read's `work_order_version`, `can_sign_off`, `can_report_problem`, all in the allowlist; a missing or mistyped one makes the read unreadable) | A separate page (the route table names one completion page) |
| C-3 | Sign-off wording (OD-W7-13) | The statement "The work was completed as described." (OD-W7-07 A's meaning) under the founder round 16 label `INTERIM_LABEL`, shown only where the read says `can_sign_off` AND the build is Development or Staging (`signoffWordingShown`, the `recordScreensShown` precedent); otherwise "This app does not offer you a sign-off now." and the support link (OD-W5-09's person path). A production build therefore shows no sign-off even if a read said true | Showing the interim statement wherever the server offers it (the client gate is defense in depth, as FIX-HO-016) |
| C-4 | "Report a problem" wording | Presentation wording marked "Placeholder text, not for release." (the FIX-HO-012 precedent), offered wherever the read says `can_report_problem`; its final wording is G-HO-014-1 point 4 (open) | Hiding it in production (the command is not counsel-gated; no source asks for it) |
| C-5 | Confirm, send, key | Each control opens an in-place confirm state (the sign-off: the statement and "Yes, sign off"; the problem: the exact text); nothing is sent before Confirm; Go back sends nothing. One send per confirmed attempt through the command book (`useCommandBook`): step `signoff:<work order>` or `concern:<work order>`, payload the version (and the text), so a retry of the same attempt keeps its `Idempotency-Key` and an edited text or a new version gets a new one. The body is `expected_version` from the read (and `statement`). Every send is in `lib/service-work/completion-actions.ts` | Sending from the first tap (an act that cannot be undone gets a confirm, lane rule 3) |
| C-6 | Answers | From the server only: 200 recorded (the polite notice, then a re-read); 409 conflict ("Nothing was recorded", the command book re-reads); 401 recent sign-in or ended session: the step-up alert, the confirm state kept for the same attempt (ADR-0014; the FIX-HO-012 precedent); 422 `SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED` its own words; 403, 400 their own words; anything else the shared state with its reference. After an answer that re-reads, no new attempt opens until a read newer than the send has landed (so no confirm opens at the version the answer just made stale); a re-read stating another version, or no longer offering the action, closes an open confirm state and says so | An optimistic success; a client retry with a new key |
| C-7 | Offline | `navigator.onLine` false: nothing is sent; the page says it needs a connection and keeps the confirm state for the same attempt. A send whose answer is lost is never shown as recorded; the next confirm reuses the same key (the server replays) | Queueing offline (Homeowner App Specification section 11: final sign-off is never committed offline) |
| C-8 | Text bound | The server's bound (P3-6): 1 to 4000 code points with something other than white space and no control character but tab, line feed and carriage return, checked on Review (`statementProblem`); a counter "N of 4000 characters used" counted as the server counts; a refused Review shows an error summary (an alert linking the field, focused) and the field error (`aria-invalid`, described by the hint, the counter and the error). The text stays in memory only and is cleared once recorded | `maxLength` on the field (cuts a paste silently; counts UTF-16 units) |
| C-9 | Accessibility | One h1; each control a headed section; the confirm heading takes focus when it opens, Go back returns focus to the control that opened it, the notice (in a polite region, no `role="status"`) takes focus after an answer; the step-up is an alert; every control is a native button or a labelled field; axe on every state in the mocked spec | |
| C-10 | No text in logs or analytics | The command module, the controls and the screen call no reporter, console or storage (source scan); the statement is in no notice | |
| C-11 | Service worker | The completion page moves to the critical workflows (a typed statement and a sign-off being sent are held in memory), as the scope-change page | Leaving it non-critical (an update reload would lose a typed statement) |
| C-12 | E2E composition | Serves the interim statement version as the bootstrap does outside production (`interimSignoffStatementVersion('development')`), so the live spec signs off on the real route | A control endpoint to toggle the statement (the production-like case is held by the mocked spec, the domain test and the composition unit test) |

### 11.2 What the page shows (creator, completed work)

Below "Recorded by your technician" and "Outcome": **Sign-off**: in Development and Staging when the read says `can_sign_off`, the interim label, the statement, "Signing off records this statement about the completed work, and nothing else." and "Sign off"; the confirm state "You are about to sign off", the label and statement again, "Fixora records that you signed off with the statement above. This cannot be undone in this app.", "Yes, sign off" and "Go back". Otherwise "This app does not offer you a sign-off now. Fixora support can help". **Report a problem**: when the read says `can_report_problem`, "Placeholder text, not for release.", "Tell Fixora what is wrong with the completed work. A person at Fixora reads what you send." and "Report a problem"; the form "What is the problem?", "Up to 4000 characters.", the counter, "Review" and "Cancel"; the confirm state "You are about to send this to Fixora", "A person at Fixora reads it. It cannot be taken back in this app.", the text, "Yes, send it" and "Go back". Otherwise "This app does not offer you a way to report a problem here now." and support. Answers: "Fixora recorded your sign-off.", "Fixora recorded what you sent. A person at Fixora reads it.", the conflict, not-approved, refused, invalid and offline sentences of `ACTION_WORDS`, and the step-up "Sign in again to continue". No money word and no window, countdown or close (scans). A household member who did not book, another household and a later owner still see the shared refusal (Part 1) and no control.

### 11.3 Tests

Domain unit `child-writes.test.ts` (`customerConcernOptions` agrees with `prepareCustomerConcern` in every state); domain integration `homeowner-concern.integration.test.ts` (2 new: the creator in `COMPLETED` and `CUSTOMER_REVIEW` true, the read and the command agree, false before completion, after the close, for a creator who is the technician, for technician and staff viewers, still offered with no sign-off statement; port failures retryable); API integration `service-completion-policy.integration.test.ts` (over HTTP: `can_report_problem` true at the version the statement then sends, and in `CUSTOMER_REVIEW` with `can_sign_off` false). Client unit `completion-actions.test.ts` (8), component `completion-controls.test.tsx` (10), `completion.test.ts` (+1), `completion-view.test.tsx` (changed), source scans (2 new or changed). Browser: mocked `ho-014-completion-states.spec.ts` (+5: sign-off happy path with keyboard and focus; 409, 422 and production-like; offline and a lost send keeping the key; report a problem with a 403 then a 200; the text bound), unmocked `ho-014-completion-live.spec.ts` (+2 and two changed: the creator sees both controls and sends nothing until used; a member sees no control and both real routes answer 403; a stale version on the real route, then the sign-off recorded and the real read and state agree; report a problem with the bound stopped client-side and refused by the real route, a sign-in older than 15 minutes asked again in place, the same statement then recorded and listed for staff).

### 11.4 Pins (old -> new)

Homeowner pages: critical +1, non-critical -1 (the completion page). Server: none (no route, permission, operation, table, event or migration); the `ServiceOutcomeViewResponse` gains one required property (additive in a response).

### 11.5 Break-by-hand (committed first; each restored with `git checkout`)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| SB1 | `customerConcernOptions` always true | unit "FIX-HO-014 H-8: customerConcernOptions offers the statement in exactly the states ..."; domain integration "H-8 can_report_problem: ..." |
| SB2 | `can_report_problem` skips the independence check | domain integration "H-8 can_report_problem: ..." |
| SB3 | the concern statement stated for every viewer and the port failure swallowed | domain integration "H-8 can_report_problem: ..." and "H-8 S6: ..." |

The client breaks are listed in 11.6.

### 11.6 Break-by-hand, client (committed first at `365481af`; each restored with `git checkout`)

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| CB1 | a 409 settled as recorded | unit "settles from the server answer only: ..." |
| CB2 | the offline check dropped (a send while offline) | unit "offline never commits: ..."; source scan "FIX-HO-014 H-6, H-8: the completion page sends only from its one command module ..." |
| CB3 | the body without `expected_version` | unit "sends exactly the confirmed action with the read version ..." |
| CB4 | the bound counted in UTF-16 units and one over | unit "the statement bound is the server one ..." |
| CB5 | the sign-off offered without the OD-W7-13 environment gate | source scan "FIX-HO-014 H-6, H-8: ..." |
| CB6 | a missing or mistyped statement read as false | unit "H-6, H-8: the version and the two statements are the server's ..." |
| CB7 | one key for an edited text (the text left out of the payload) | unit "one intent per action and work order ..."; "offline never commits: ..." |
| CB8 | a step-up or a lost send drops the attempt (a new key on the next confirm) | unit "a step-up, a lost connection or a failure keeps the attempt ..." |
| CB9 | an optimistic "recorded" notice whatever the answer (homeowner rebuilt) | mocked browser "H-6: a stale version (409) ...", "H-6, H-8 offline never commits: ...", "H-8: report a problem: ..." |

### 11.7 Review fix round (2026-11-29; server HIGH: no blocker or major; client STANDARD: no blocker, two major)

| Finding | What was done |
| --- | --- |
| Client MAJOR-1: the confirm-close and the re-read guard had no browser proof | Mocked specs "review MAJOR-1: a re-read stating another version closes the open confirm state ..." (a re-read at version 2 while the version 1 confirm is open, then the problem offer withdrawn, then the sign-off offer withdrawn: the notice, focus on it, no confirm, no POST) and "review MAJOR-1: after a 200 no new attempt opens until a read newer than the send has landed" (the outcome read held back: the control stays disabled; released: enabled, and the next send carries the new version) |
| Client MAJOR-2: the double tap | Mocked spec "review MAJOR-2: two clicks dispatched in the same tick on a confirm button send ONE command" (two synchronous `click()` calls in one `evaluate`) |
| Client MINOR-3: runtime leak check | Mocked spec "review MINOR-3: the statement leaves the device only in the POST body ...": a unique marker statement is absent from the console, local and session storage, cookies, every request URL and the page once recorded, and appears in exactly one POST body. The source scan of C-10 is narrower: it holds only the three files it reads (no reporter, console or storage call there), not the API client, the session layer or the browser; the runtime check covers what one journey exercises, not every path |
| Client MINOR-4: focus | A re-read that closes an open confirm state moves focus to the notice; a step-up, a lost or offline send and a failed answer keep the confirm state and put focus on its confirm button (it was disabled while sending). Keyboard assertions: the offline spec (focus on the button, Enter sends with the same key) and "review MINOR-4: a failed send (503) ..." |
| Client MINOR-5: a refused attempt and its key | Stated, no change. A refused attempt at the same version and text keeps its key (the command book drops a key only on success; the step-up and offline cases rely on it). The server never replays a refusal: `runIdempotent` stores a record only when the handler commits a success; a handler that throws releases its claim and the request transaction rolls back, so only committed successes are replayed (`platform/idempotency/src/http.ts`, API specification section 8), and the recent sign-in is refused before the route reads anything (`apps/api/src/http/router.ts`). A retry with the same key after the cause is fixed therefore runs as a first request. A 409 conflict, a 422, a 403 and a 400 close the attempt (`keepsAttempt` false), so the next confirm is a new attempt with a new key anyway |
| Client MINOR-6 | The Part 1 amendment of the Homeowner App Specification is marked partly superseded by the 2026-11-29 amendment |
| Server MINOR-2 | As for `can_sign_off` (section 9.1, limits): the read cannot see the route's key, so a creator who is no longer a household owner would read `can_report_problem` true and be refused by the route. It cannot happen today: only owners create requests, and the only role move is member to owner |
| Server MINOR-1 (lead ruling: keep) | A failed independence read while either statement is possible stays the retryable `SERVICE_PORT_UNAVAILABLE` (Part 2 S6). Consequence registered under G-HO-014-1 (point 8) for the owner: while Supply is unavailable the creator's completion page shows the shared unavailable state instead of the record; the softer alternative (both flags false on a failed independence read, the record still shown) is the option recorded there. No code change |

**Break-by-hand of the round** (committed first at `ce2d5662`; homeowner rebuilt for each; restored with `git checkout`):

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| RB1 | `view?.actions.version !== confirming.version ||` removed (the confirm survives a version change) | mocked "review MAJOR-1: a re-read stating another version closes ..." |
| RB2 | `revision <= rereadAfter &&` removed | mocked "review MAJOR-1: after a 200 no new attempt opens ..." (the control never came back: the guard held for good) |
| RB2b | the re-read guard dropped from `busy` (a new attempt may open before the newer read) | mocked "review MAJOR-1: after a 200 no new attempt opens ..." |
| RB3 | the `sending.current` guard removed | mocked "review MAJOR-2: two clicks ... send ONE command" |

## 12. Part 4 (the homeowner's private feedback after sign-off): plan and record (2026-12-01)

**Branch:** `req/FIX-HO-014-part4`, from `origin/main` at `a61a47c1` (founder round 34 merged, PR #558). Not pushed. Review tier per operating model section 13.3: **HIGH** for the server (two routes, two permission keys, two migrations, a consumer actor, an event) and **STANDARD** for the screen.
**Unblocked by:** founder round 34 item 5 (`docs/01-business/founder-decisions/founder-round-34.md`): OD-ENG-001-01 decided (five optional fixed-choice questions, no star score, no free text, nothing published or shown to the technician) and OD-ENG-003-02 option C (no moderation; `SUBMITTED` stays terminal). Round 19, OD-W7-06 option A: "one request after sign-off, a fixed short form ... visible to Fixora staff, never published, no score or quality effect".
**Scope (the requirement's primary flow step 4; API contracts "the review read and submit of FIX-ENG-002"):** Engagement asks the request's creator for feedback once the work is signed off; the completion page shows the five questions to that person and records the answers once. FIX-ENG-002 D-17 and FIX-ENG-004 H-3 hand the review routes, the `RequestReview` trigger and `REVIEW_SUBMITTED` to this part.

### 12.1 The form (founder round 34 item 5, verbatim; codes are engineering identifiers)

| Key | Question (shown exactly) | Answers (shown exactly -> stored code) |
| --- | --- | --- |
| `arrived_in_window` | Did the technician arrive in the scheduled window? | Yes `YES`, No `NO` |
| `work_explained` | Was the work explained clearly before it started? | Yes `YES`, Partly `PARTLY`, No `NO` |
| `problem_fixed` | Is the problem fixed? | Yes `YES`, Partly `PARTLY`, No `NO`, Too early to tell `TOO_EARLY_TO_TELL` |
| `area_left_clean` | Was the work area left clean? | Yes `YES`, No `NO` |
| `would_book_again` | Would you book us again? | Yes `YES`, Maybe `MAYBE`, No `NO` |

Every answer is optional (round 34): a submission may leave any or all unanswered; no other rule (a minimum number of answers, a time limit, a reminder) is invented.

### 12.2 Decisions (lead-adopted under the owner's standing instruction; each the recommended option)

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| P4-1 | When feedback is asked, and of whom | An Engagement consumer of `CUSTOMER_SIGNED_OFF` (`engagement.customer-signed-off`, registered consumer actor, system-actor registry version 38) runs `RequestReview` for the work order's request creator, read through the existing `WorkOrderRequest` and `ServiceRequestParties` ports (FIX-ENG-004 D-7). This is the specification's `RequestReview` job, event-driven. Once per work order (`reviews_work_order_key` and `consumeOnce`); an unknown record is flagged for a person; a person whose erasure is under way is skipped. Sign-off is refused in production until counsel's wording (OD-W7-13), so no feedback is asked in production either | Asking at `WORK_COMPLETED` (round 19 A says after sign-off; requirement step 4); asking the signer (a person at Fixora may record the sign-off on the homeowner's instruction, OD-W5-09); creating the request from the homeowner's read (a read that writes); a scheduled job scanning sign-offs (no fact source but the event) |
| P4-2 | What is stored | Engagement migration (`0119`; placeholder `0109` until the merge of 2026-12-01): five nullable text columns on `engagement.reviews`, each with a CHECK of its closed codes; `reviews_answers_check` (an answer only on a `SUBMITTED` review); the guard extended so answers are written once with the submission; `reviews_submission_undecided_check` dropped (its own comment names this migration) | One `jsonb` column (the schema could not hold the closed codes); a child table (one form per review); free text (round 34: none) |
| P4-3 | `SubmitReview` | The requested person only (anyone else and an unknown review: the one non-participant answer, `AUTH_FORBIDDEN` at the route); `expected_version` required (the route declares it); a closed answer object (unknown key, a value outside the question's codes, `null` or a non-object: `ENGAGEMENT_REQUEST_INVALID`); the operation id claimed once; then `submitReview` (`REQUESTED -> SUBMITTED`): a second submission is `ENGAGEMENT_INVALID_STATE_TRANSITION` (409) and writes nothing. `SUBMITTED` is terminal (OD-ENG-003-02 C). One audit row `engagement.review.submitted` (state and version only, never an answer) | A resubmission that overwrites (round 34: one form; the schema writes it once); answers in the audit row |
| P4-4 | `REVIEW_SUBMITTED` | Registered, version 1, written through the outbox in the submission's transaction: `review_id`, `work_order_id`, `submitted_at`. **No answer** in the event: OD-W7-06 A gives the feedback no quality effect and nothing is shown to the technician, so no consumer may derive a rating from it. No consumer is added | Answers in the payload (a consumer could score technicians); no event (specification section 9 names it; FIX-ENG-004's table refuses the record as undecided until this part decides it) |
| P4-5 | The read | `GetReviewForWorkOrder` (section 8 amendment): the acting person's own review of one work order, with its five answers (`null` when unanswered) and `submitted_at`. Anyone else's, and none yet, is the one non-participant answer (`AUTH_FORBIDDEN`), so a work order id tells a caller nothing. `GetReview` (by review id) stays unrouted | Routing `GetReview` (the completion page knows the work order, not the review); a `200` with `null` (a different answer for "not yours" and "not asked" would be one more thing to keep identical) |
| P4-6 | Routes and permissions | `GET /api/v1/work-orders/{workOrderId}/review` (`getWorkOrderReview`, `review.read`) and `POST /api/v1/reviews/{reviewId}/submit` (`submitReview`, `review.submit`, `Idempotency-Key` required, bounded serialization retry, `expected_version`). Both keys carry no resource type and are checked on the caller's own `user` resource (the `notification.read` precedent); the `homeowner` role holds them; Customer & Identity migration (`0120`; placeholder `0110` until the merge). No recent sign-in: feedback is not on ADR-0014's founder list (power actions, account closure, sign-in changes, money) | Reusing `notification.read` or `work-order.read` (keys whose meaning is another act); a household-role key (feedback belongs to one person, as a notice does) |
| P4-7 | Staff visibility (round 19 A: "visible to Fixora staff") | Not built in this part: no staff route reads answers yet (hand-off H-10). Until then the answers are held, not shown to anyone but the person who gave them | A staff read now (no requirement names its permission, page or list shape) |
| P4-8 | Privacy export and erasure | The person's export section lists their review rows with the five answers (their own data, FD-14); erasure deletes the rows as before (unchanged) | Leaving the answers out of the export |
| P4-9 | The screen | On `/service/:id/complete`, below the sign-off and "report a problem" controls, for completed work only: `getWorkOrderReview` is read beside the page's reads and again after each page re-read. `REQUESTED`: the five questions as radio groups (fieldset and legend, none preselected), all optional, a "Clear this answer" control on each answered question (review m2: a mistaken pick can be taken back), one "Send feedback" button that sends once with the read's version and one idempotency key per attempt through the command book; the outcome only from the server's answer; nothing sent offline; nothing stored on the device. `SUBMITTED`: one line saying Fixora has the feedback (the answers are not repeated). A refusal or no request: no section at all. Text other than the five questions and their answers is presentation, marked not for release | An in-place confirm step (the answers are on screen when sent and affect nobody); repeating the answers (not needed; fewer places for them); preselected answers (each answer is optional) |

### 12.3 Test matrix (acceptance criteria and rules)

| Rule | Test |
| --- | --- |
| Asked once after sign-off, of the creator | domain integration `review-feedback.integration.test.ts`: the consumer asks the creator (not a staff recorder), once per work order, flags an unknown record, skips an erasure |
| Only the requested person; another and an unknown review answer alike | domain integration; API `engagement-routes.integration.test.ts`; `engagement-matrix.integration.test.ts` (the two new rows against every actor kind) |
| Only after completion | the request exists only after `CUSTOMER_SIGNED_OFF`: before it, the creator's read is refused (API integration) |
| Idempotency | HTTP replay with the same key and body returns the stored answer and writes once (API integration) |
| No double feedback | a second submission is 409 and writes nothing (domain unit, domain integration, API integration); the schema writes answers once (repository integration) |
| Stale version | 409 `VERSION_CONFLICT`, nothing written (API integration) |
| Closed answers | unit (`review-operations.test.ts`), schema CHECK (repository integration), 400 at the route |
| Event without answers | engagement events contract and integration tests |
| Screen | homeowner unit (`feedback.test.ts`, `feedback-section.test.tsx`), the source scan, mocked Playwright `ho-014-feedback.spec.ts` |

### 12.4 Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-10 | A staff read of submitted feedback (round 19 A, "visible to Fixora staff"): its permission, list shape and page | lead (a staff requirement, e.g. the Operations console) |
| H-11 | Migrations `0119` (Engagement) and `0120` (Customer & Identity) and registry version 38, renumbered from the placeholders `0109`, `0110` when `main` was merged on 2026-12-01; renumber again if `main` takes them first | lead |

### 12.5 Rules broken by hand (2026-12-01)

Each rule was broken once in the source, the named tests run, and the change reverted (the files compared equal to their copies afterwards).

| # | Rule broken | How | Caught by |
| --- | --- | --- | --- |
| B1 | Only the person asked | `submitReviewCommand` refused only an unknown review | domain `authorization-matrix` and `application` integration: 3 failed |
| B2 | Closed answers | `readFeedbackAnswers` accepted any string | `application.integration.test.ts` failed: the domain operation's own check then refused it as a `TypeError` instead of `ENGAGEMENT_REQUEST_INVALID` (and the column CHECK stands behind both) |
| B3 | No double feedback | the command passed a `SUBMITTED` review to the operation as `REQUESTED` | `review-feedback.integration.test.ts` failed: the database guard on the submitted row refused the second write (`ENGAGEMENT_WRITE_CONFLICT`) where the test wants `ENGAGEMENT_INVALID_STATE_TRANSITION` |
| B4 | No answer in `REVIEW_SUBMITTED` | the payload carried `would_book_again` | events contract test (3 failed, schema `additionalProperties: false`) and `review-feedback.integration.test.ts` (1 failed) |
| B5 | Ask the request's creator, never the signer | the consumer asked `signed_off_by_user_id` | `review-feedback.integration.test.ts`: 2 failed |
| B6 | The route's key | `submitReview` declared `review.read` | `routes/engagement.test.ts`: 1 failed (and the HTTP matrix inventory) |
| B7 | Nothing preselected | the first answer of each question checked by default | `feedback-section.test.tsx`: 2 failed |
| B8 | Nothing sent offline | the offline guard removed | `feedback.test.ts` and the source scan: 2 failed |
| B9 | The export holds the answers (P4-8; review M2) | the answer columns dropped from `EXPORT_REVIEWS_SQL` | `erasure.integration.test.ts` D-11: 1 failed |
| B10 | No answer in an audit row (review m1) | the submission row's `after_summary` carried `would_book_again` | `audit.integration.test.ts`: 1 failed |

### 12.6 Completion record

- **Branch** `req/FIX-HO-014-part4` from `origin/main` at `a61a47c1`. Numbers after merging `main` (H-11): migrations `0119_engagement-review-answers.sql` and `0120_identity-review-permissions.sql`, system-actor registry version 38 (`engagement.customer-signed-off`).
- **Validation**: lint, typecheck and unit tests of every touched package; Engagement integration (15 files, 220 tests); API integration `engagement-matrix` (8 routes x 12 kinds), `engagement-routes`, `authorization-matrix`, `home-permissions`, `supply-matrix`, `ops-review-chain`; worker integration (19 files, on a private Redis); Customer & Identity integration (permission pins updated); `contracts:validate` against the branch base; architecture tests; `node --test scripts/**` (one unrelated Railway spend failure). The Playwright spec typechecks; no browser is installed here, so it did not run.
- **This pull request completes FIX-HO-014.** Its four acceptance criteria were met by Parts 1 to 3 and hand-offs H-6 and H-8, and Part 4 is the last part the plan lists. What stays open is not an acceptance criterion: H-10 (a staff read of the answers, round 19 A) is a hand-off to a staff requirement, and OD-W7-13 is counsel's wording (the chrome text of the feedback section, like the sign-off statement, is marked not for release until it arrives). The lead sets the Status and ledger row in the pull request.

## 13. The staff list on a screen (operations client): plan and record (2026-12-28)

**Why.** The completion page tells a homeowner that a person at Fixora reads what they send (H-8), and Part 3 built the staff read for that person (`listOpenCustomerConcerns`), but no staff screen called it. This part shows it. No server, contract, permission or migration changes.

| # | Question | Taken | Not taken |
| --- | --- | --- | --- |
| S-1 | Where | `/ops/complaints`, above the lookup by work order: the page for "what a customer said went wrong with a job", the only page that can answer it with a complaint | A page of its own; `/ops/exceptions`, whose lists hold no personal data |
| S-2 | Who | A holder of the page's key and of `work-order.staff-read`. Anyone else is told that their account cannot read it, and nothing is asked of the server | Hiding the section, which would read as "no problems" |
| S-3 | The words | In full, as plain text with the customer's line breaks (OD-HO-014-01, founder round 31: full text, each read audited, as built) | A mask with a reveal: the founder chose otherwise |
| S-4 | A refused read | What was shown leaves the screen at once and is no longer held, so only a new successful read shows words again. A lost connection or an unavailable service before any refusal keeps it, marked, as on every list | Keeping a person's words after access ended |
| S-5 | Opening a complaint | "Open a complaint" fills only the work order reference, clears what was chosen for another job, shows the complaints the job already has and moves the focus to the form. It is off while the form is being confirmed or sent, so the job cannot change under a confirmation | Copying the words into the complaint (a complaint takes no text); opening it in one press |
| S-6 | When does an entry go | When the job is closed, and only then (G-HO-014-1 points 1 and 2). The page says so, and says that opening a complaint does not take it off | A "handled" mark, which no source names |
| S-7 | A count on the home | None: the home reads no audited list (FIX-OPSW-011 D-12). The home's entry for the page names the problems | Counting by reading the statements |
| S-8 | Wording | "Customers", the word of every Operations screen; the application's source scan admits no role name | |

**Found on the way.** On a page that also shows a queue's count, a person without the queue's key could never press Refresh: a count that is never asked for reported itself as being read. Corrected in `useWaitingQueue`.

**Limits.** Nothing alerts staff to a new statement: it is seen when someone opens the page or refreshes it. Each time the page is opened, comes back into view or is refreshed, one audited read is recorded. Only `platform_admin` holds both keys in the seed today.

**Tests.** Unit: `reported-problems.test.tsx`, `exceptions-api.test.ts` (path, cursor, GET, no key), `seed.contract.test.ts` (the key in the contract), `source-scan.test.ts` and the forwarded list. Browser: `complaints.spec.ts` (4 new), and the baseline of the page with its read refused. Unmocked: the H-8 test of `ho-014-completion-live.spec.ts` goes on to the real Operations screen, where a staff member finds the statement the homeowner has just sent.

**Review round 1** (2026-12-28). (1) A refusal hid the words but still held them; now they are dropped (`afterFailure` in `use-read.ts`, asked for only by a confidential list). (2) "Enter the code" asked the server for access again but left the old refusal on the page, so a code entered in another tab did not bring the page back; the button now also reads the lists again, here and on the service exceptions. (3) Unit guards for the rules only the browser held. That the page passes "in use" from the form to the list is still held by the browser suite alone. Tests: `use-read.test.ts` (new), 3 more in `reported-problems.test.tsx`, 3 more in `complaints.spec.ts`, 1 more in `exceptions.spec.ts`.

**Break by hand** (each broken once in the source, the named tests run, the change taken back):

| # | Rule broken | Caught by |
| --- | --- | --- |
| SL-1 | A refused read keeps the words on the screen | browser "what customers reported leaves the screen ..." |
| SL-2 | What was chosen for another job stays in the form | browser "a complaint from a reported problem ..." |
| SL-3 | Another problem may change the job under a confirmation | the same |
| SL-4 | The list for everyone who reads complaints | unit "mounts the list only for a holder of its key ..."; browser "each key on its own ..." |
| SL-5 | A count never asked for holds Refresh | browser "what customers reported leaves ..." and "a complaint from ..." |
| SL-6 | The complaints the job already has are not shown | browser "a complaint from a reported problem ..." |
| SL-7 | The cursor is not sent | unit "customer-concerns: the first page has no cursor ..."; browser "... paged by the server's cursor" |
| SL-8 | A missing second factor is not asked for | browser "what customers reported leaves the screen ..." |
| SL-9 | The focus stays on the list | browser "a complaint from a reported problem ..." |
| SL-10 | A refused list is still held, and a later lost answer shows it again | unit "drops a confidential list on a refusal ..."; browser "words the server refused do not come back ..." |
| SL-11 | The reported problems are not read as a confidential list | browser "words the server refused do not come back ..." |
| SL-12 | "Enter the code" leaves the refusal of the problems, of an opening or of the lookup in place (three breaks) | browser "a code entered in another tab ..." (2 tests) |
| SL-13 | "Enter the code" on the service exceptions reads nothing again | browser "a code entered in another tab ..." of `exceptions.spec.ts` |
| SL-14 | SL-2, SL-3 (what counts as in use) and SL-5 again, now also in unit tests | unit "fills the form with the job alone ...", "counts the form as in use ...", "leaves Refresh to a person without the queue key ..." |
