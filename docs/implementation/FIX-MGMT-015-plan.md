# FIX-MGMT-015 - Plan and Implementation Record (Privileged security baseline), Part 1 of 2

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-015.md` (Wave 8, sequence 28 of 30, P1; owner platform; client Management).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management).
**Review tier:** HIGH (the requirement's Definition of Done: staff authority and protected data), with `/security-review` of the same diff.
**Decision rule:** every decision is the recommended option (the owner's standing rule, restated on 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); OD-W8-26 A (closed report names, axe with the WCAG 2.2 AA tags, Chromium only); ADR-0013, ADR-0014, ADR-0015.
**Server and contract:** none.

## 0. Why two parts

The requirement's preconditions are not all met: FIX-SEC-005 (a dependency) is IN PROGRESS, its Part 3 waiting on OD-W8-13, and section 22 asks for checks "against staging" and a recorded screen-reader pass, which need a person and a deployed Staging. Recommended and adopted: **Part 1** (this change) proves in the repository everything that can be proven there and records the evidence of each section 22 item; **Part 2** runs the Staging items and the screen-reader pass once FIX-SEC-005 is DONE and its live proof recorded, and only then marks the requirement DONE. Part 1 does not mark it DONE.

## 1. Facts verified in the code

| #   | Fact                                                                                                                                       | Where                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Every page response carries the content security policy and the security headers; `/health` alone does not need them                       | `src/proxy.ts` (`@fixora/staff-shell/security-headers`); `e2e/specs/shell.spec.ts` "every page response carries the CSP"                  |
| F2  | The browser holds only an HttpOnly first-party cookie; the bearer is added by the server; the session routes refuse another origin or none | `e2e/specs/session-transport.spec.ts` AC-11, AC-12                                                                                        |
| F3  | The forwarder forwards only the operations the app calls                                                                                   | `src/lib/server/forwarded-operations.ts`; `source-scan.test.ts`; session-transport "an operation this app does not call is not forwarded" |
| F4  | No storage entry, no script-readable cookie, no secret in a URL or the console; revealed text and typed reasons stay out of storage        | `e2e/specs/storage.spec.ts` AC-3; `audit.spec.ts` and `access.spec.ts` (the reveals)                                                      |
| F5  | Nothing renders before the server admits the person; every page has its own permission gate                                                | `shell.spec.ts` AC-2, AC-1a; `require-permission.tsx`                                                                                     |
| F6 | The audit list and the access list did not report a failed read, unlike every other screen | `audit-screen.tsx` `AuditList`, `access-screen.tsx` `UserList` (before this change) |
| F7  | No analytics catalogue existed; report names are spread over screens and the staff shell                                                   | source                                                                                                                                    |

## 2. Decisions

| ID  | Topic                                     | Adopted option                                                                                                                                                                                                                                                                                                                                   | Rejected alternatives                              |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| D-1 | Split                                     | Part 1 in the repository now; Part 2 (Staging, screen reader, after FIX-SEC-005) later (section 0)                                                                                                                                                                                                                                               | Waiting for FIX-SEC-005 to build anything          |
| D-2 | Evidence                                  | One matrix (section 3) naming, for each section 22 item and each primary-flow check, the test or file that proves it, or Part 2                                                                                                                                                                                                                  | A prose claim                                      |
| D-3 | Accessibility, every screen and state | `e2e/specs/baseline.spec.ts`: home, the policies list, markets, trades, a policy, access, an account and the audit history, each ready and offline; each keyed screen also with its own read failing (an alert whose support reference equals the error report's correlation id, reported under its catalogue name) and refused; the audit history also while reading and empty; every state with axe (WCAG 2.2 AA tags) | Axe on the ready state only |
| D-4 | CSRF on every mutation                    | A test over every state-changing operation the app forwards: from another origin, with no origin, and marked cross-site, each is 403 and nothing reaches the API; the same request from the app's origin is forwarded (the control)                                                                                                              | The session routes only (as before)                |
| D-5 | Analytics documented (section 15, item 8) | A catalogue in the README (name, kind, route, when, state; the actions), held to the source by `report-catalog.test.ts`. Accountability is the server's audit row per change, joined to an error report by its correlation id; the client reports carry no actor by design. The audit list now reports a failed read (`audit_load_failed`, F6)   | A vendor event schema (no vendor chosen, OD-W8-26) |

## 3. Section 22 and the primary flow: evidence

| Item                                              | Evidence (repository)                                                                                                                                                                                                                                                                                                           | Part 2                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 1. Authentication and authorization proven        | `shell.spec.ts` (AC-1a, AC-2), `second-factor.spec.ts` (AC-1b, AC-1c), `session-transport.spec.ts` (AC-11, AC-12, D-4), the refused state of every keyed screen (`baseline.spec.ts`), `apps/api` `staff-routes.test.ts` (staff rules and power actions on every `/manage` route) and `authorization-matrix.integration.test.ts` | The FIX-SEC-005 live proof                   |
| 2. Core navigation stable                         | `shell.spec.ts` (deep link kept, unknown path, `/` to `/manage`), `access.test.ts` (navigation by permission)                                                                                                                                                                                                                   |                                              |
| 3. Critical journeys end-to-end against Staging   | The journeys on stubs: every screen spec                                                                                                                                                                                                                                                                                        | Run against Staging                          |
| 4. Loading, error and empty states                | `baseline.spec.ts` (failing read, offline, refused); empty states in `audit.spec.ts` ("No entry matches"), `policies.spec.ts`                                                                                                                                                                                                   |                                              |
| 5. Audit-relevant actions reach backend audit     | Every mutation goes through `Command` to an audited route (FIX-MGMT-014 D-1); the server's integration tests of each command's audit row; `audit.spec.ts` (the reveal's own row)                                                                                                                                                | Seen in the Staging audit history            |
| 6. Correlation ids in client and server telemetry | `baseline.spec.ts` (every failing read shows the support reference, the correlation id), the reporter's `correlationId` on every error report, FIX-OBS-002 on the server                                                                                                                                                        | Seen in Staging logs                         |
| 7. Accessibility passes agreed gates              | `baseline.spec.ts` and every screen spec's axe (OD-W8-26 A)                                                                                                                                                                                                                                                                     | The recorded keyboard and screen-reader pass |
| 8. Analytics documented                           | README "Analytics catalogue"; `report-catalog.test.ts`                                                                                                                                                                                                                                                                          |                                              |
| 9. Failure paths have recovery                    | `shell.spec.ts` (the server down: a retry that recovers), each screen's "read again" control, refetch on a version conflict and step-up keeping drafts (the screen specs), offline and back (`shell.spec.ts` D9)                                                                                                                |                                              |
| 10. No client-only business invariant             | The server decides every rule; the client shows its answers (`power-actions.test.ts` pins the power-action list to the server's; FIX-MGMT-014)                                                                                                                                                                                  |                                              |
| CSP                                               | `shell.spec.ts` (F1)                                                                                                                                                                                                                                                                                                            |                                              |
| CSRF on every mutation                            | `session-transport.spec.ts` (D-4)                                                                                                                                                                                                                                                                                               |                                              |
| No data outside the gate                          | `shell.spec.ts` AC-2                                                                                                                                                                                                                                                                                                            |                                              |
| No secret or session in storage                   | `storage.spec.ts` AC-3; the reveals in `audit.spec.ts`, `access.spec.ts`                                                                                                                                                                                                                                                        |                                              |

## 4. Acceptance criteria to tests

| AC                                          | Test                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Every screen passes the agreed gates        | `baseline.spec.ts`; the screen specs; `report-catalog.test.ts`; `session-transport.spec.ts` (D-4) |
| Section 22 items 1 to 10 are each evidenced | Section 3; items 3, 5, 6 (Staging halves), 7 (screen reader) and 1 (live proof) in Part 2         |

## 5. Open decisions and gaps

- The person's screen-reader and keyboard pass has its sheet: `docs/runbooks/staff-screen-reader-check.md` (seven parts of 20 to 30 minutes). What was fixed before it: section 11 of `docs/implementation/FIX-OPSW-015-plan.md`.
- Page titles, fixed 2026-12-29: every page has a title of its own (`docs/implementation/FIX-OPSW-015-plan.md`, section 10).
- Every page checked by itself, added 2026-12-29: `every-page.spec.ts` takes each page of `e2e/screens.ts` by keyboard, in a window of 320 pixels, signed out, while it reads, with each read refused and with nothing to show; a page without one of these checks has its reason written in the spec, and `global-error.tsx` has its own test. `tests/e2e/src/specs/mgmt-015-staff-journeys.spec.ts` runs four staff journeys on the real API, each with its audit entries. That a person cannot approve their own policy version is proven by `domains/trust-risk/src/infrastructure/repositories/policy-version-lifecycle.integration.test.ts` ("self-approval is refused outside Development and allowed for a Development sole holder"), not by the journey. No flag is declared and every model switch is refused (RG-34), so neither has a journey.
- Second browser, added 2026-12-31 (OD-W8-26 A, G-MGMT-001-3): 37 tests also run in Firefox, every page by axe and by keyboard, the signed-out screen and the refusal. Section 13 of `docs/implementation/FIX-OPSW-015-plan.md`.
- Carried: rule R-1, FIX-SEC-005 Part 3 (OD-W8-13).

## 6. Implementation record

- `apps/management/e2e/specs/baseline.spec.ts` (new, 7 tests): every screen and state with axe (D-3).
- `apps/management/e2e/specs/session-transport.spec.ts`: every forwarded mutation refused from another origin, with none and cross-site, with the same-origin control (D-4).
- `apps/management/README.md` "Analytics catalogue" and `src/lib/report-catalog.test.ts` (D-5); `audit-screen.tsx` reports `audit_load_failed` and `access-screen.tsx` reports `access_read` on a failed list read (F6).
- Results: management unit 348/348; browser 89/89 (baseline 9/9).
- Broken by hand: a catalogue row removed (`audit_load_failed`): `report-catalog.test.ts` fails. The CSRF test's control proves its refusals are the origin check (the same request from the app's origin is forwarded).

## 7. Review

HIGH tier, with `/security-review` of the same diff.

| Finding | Fix |
| --- | --- |
| The baseline did not cover the policies list, loading or empty states | Added: the policies list ready and offline; the audit history while reading and empty |
| A failing read was checked for the alert only, not for its report | Each failing read now asserts its catalogue report and that the support reference equals the report's correlation id |
| The access list did not report a failed read | `access_read` reported (F6) |
| The catalogue test missed the second-factor reports and could pass with a stale row | Second-factor rows added; a reverse check holds every row to the source |
| `/security-review` | No findings |
