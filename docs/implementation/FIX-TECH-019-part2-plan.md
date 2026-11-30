# FIX-TECH-019 Part 2 - Phase 1 Plan and Implementation Record (technician: critical workflow abandonment)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-019.md` (Primary Flow 2, "workflow abandonment"; Technician App Specification section 20, "Critical workflow abandonment"). Part 1 (accessibility baseline and field telemetry) is merged; its plan is `docs/implementation/FIX-TECH-019-plan.md` (sections 0.3 and 6 describe this part). Register entry: G-TECH-019-2 in `docs/execution/wave-5/founder-decisions-needed.md`.
**Branch / worktree:** `feat/tech-019-part2`, `<worktree>`, cut on `afaf4a84`.
**Review tier: STANDARD** (client telemetry only; the reporter is made stricter, never looser; no server, contract, authorization, storage or permission rule changes).
**Server, contract, migration, permission, route, canonical event, configuration key, package, domain:** none. Scope is `apps/technician` and `tests/e2e` only.
**Decision rule:** every decision below is the recommended option, **adopted under the owner's standing rule of 2026-11-30; the owner may reopen**. No founder, legal or commercial value is set: no retention period, no numeric threshold, no timing.

## 1. Understanding

The route alone cannot tell a finished visit from an abandoned one (Part 1 plan, section 0.3). A truthful `workflow_abandoned` report needs each form screen to say "this page holds work the person has not sent": typed words or chosen values, an open in-place confirmation, or a photo in memory. Part 2 adds:

1. one shared signal per form screen, `useHoldsUnsent(route, stage, revision?)`, set from the screen's own state on every commit;
2. one catalogued event, `workflow_abandoned` (kind `funnel`), carrying only the route template and a closed stage code, through the same strict reporter;
3. emission only on a real departure (a route change, or the page being hidden for good: `pagehide`) while a screen holds unsent work; never when nothing is held, never after a successful send, never after the person's "Forget it" (`forget()`).

### 1.1 Facts from the code (base `afaf4a84`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | The strict reporter drops a name outside the catalog, a field outside the ten of Part 1 D-5, and an optional field outside the event's row | `apps/technician/src/lib/reporting.ts`, `lib/telemetry/events.ts` | The new event is one catalog row; the reporter does the rest |
| F2 | `code` passes only a closed app code (`REPORT_CODES`) or a server code the contract declares | `lib/telemetry/vocabulary.ts` | The stage is carried in `code` as a closed list (D-2) |
| F3 | Ten form screens and where their unsent state lives: findings, scope, scope change, parts (`draft`, `outcome`, scope and scope change also `confirming`, scope change `choice`); evidence (`picked` photo, `kind`); completion (`confirming`); visit time (`date`, `start` inside `VisitForm`); availability (`draft` rows against `draftOf(view)`); offer (`detail.confirmingDecline`); appointment (`detail.form`: the reschedule or cancel step) | `components/*.tsx` | D-4 maps each to a stage |
| F4 | "Forget it" on findings, scope, scope change and parts drops the stored send and **puts its words back** in an empty form | `components/findings.tsx` `forget`, and the same in the three others | The signal needs `release()` (D-5), or a forget would be reported as abandonment |
| F5 | A person change remounts the screen under a new key; a sign-out unmounts it; an expired session keeps it mounted | `components/protected.tsx`, `lib/protected-view.ts` | An unmount without a route change is not a departure (D-3) |
| F6 | The root layout wraps every page in `AppProviders` (a client component), so `usePathname` is available there | `app/layout.tsx`, `lib/app-context.tsx` | The route-change watcher lives in `AppProviders` (D-3) |
| F7 | The browser specs read every report from the development sink (the console) | `tests/e2e/src/specs/tech-019-field-telemetry.spec.ts` | The new specs count `workflow_abandoned` reports the same way |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **The event** | `workflow_abandoned`, kind `funnel`, means "a person left a form screen while it held work not sent". Fields: kind, name, route (template), `code` (the stage), plus the app's stamp (app, build, network). Nothing else: no correlation id (no call is described), no state, no operation, no duration, no count, no words | An `error` kind (leaving is not a failure); a duration on the page (a timing is not an option A field) |
| D-2 | **The stage, a closed code** | Carried in the existing `code` field (no eleventh field). Three values, in stage order: `entry_unsent` (words typed or values chosen and not sent), `photo_unsent` (a photo held in memory, not attached), `confirm_open` (an in-place confirmation or action step open, nothing sent). When several hold, the furthest stage is reported. The catalog row lists these codes (`codes`), and the reporter enforces it both ways: `workflow_abandoned` must carry one of them, and no other event may carry a code that a row reserves | A new `stage` field (widens the reporter's field list for one event); free per-screen stage names (an open list) |
| D-3 | **What a departure is** | A route change seen by `usePathname` in `AppProviders`, or the window's `pagehide` (reload, closing the tab, leaving the app). An unmount without a route change (a person change, a sign-out, a form step closing after a send) is not a departure: a holder that unmounts is kept until the end of the current task (`queueMicrotask`) so a route change in the same commit still sees it, then dropped. A sign-out is not reported: it ends the session on purpose and the sign-out rules drop the device's unsent sends (OD-W5-12 option A); a person change is not the person leaving | Every unmount (reports person changes and closed form steps); `beforeunload` (fires before a cancelled leave); a timer (a numeric value) |
| D-4 | **The signal per screen** (pure `unsentStage` function in each component file, unit tested) | Only while the screen's form is shown (`ready`). Findings: words typed and no send in flight or unresolved (`sending`, `pending`). Scope and scope change: the confirm state open is `confirm_open`; otherwise words or a typed price (scope change: or a chosen path) with no send in flight or unresolved is `entry_unsent`. Parts: any field typed or equipment chosen, no send in flight or unresolved. Evidence: a photo picked is `photo_unsent` (also while its upload runs: leaving stops the upload, so it is not attached); a chosen kind alone is `entry_unsent`. Completion: the confirm panel open. Visit time: a day or start chosen in the form. Availability: the rows differ from what Fixora holds, while `ready`. Offer: the decline confirmation open. Appointment: the reschedule or cancel step open | A stored send waiting for an answer counted as unsent (it was sent; the device keeps it and resends it with the same key); counting the visible form alone (an empty form is not work) |
| D-5 | **Never after a successful send or after forget()** | A successful send clears what the screen holds (each screen already does). `release()` on the signal says "nothing is held until the person changes something": it binds to the screen's `revision` (its draft object) at the next commit, and the hold returns only when the revision changes (a new edit). Called by the four "Forget it" handlers (F4). After a report the holder is released the same way, so one departure reports once | Clearing the words on forget (a behaviour change of four screens) |
| D-6 | **One report per departure** | `depart()` reports once, for the furthest stage among the holders, with the route template of the screen that holds it (recorded at the hook, never the address bar). Then every holder is released | One report per holder (only one form screen is mounted at a time; a second would be noise) |
| D-7 | **Where the code lives** | `lib/telemetry/abandonment.ts`: the stages, the pure tracker (`createAbandonmentTracker`), `startDepartureWatch(window, tracker)` and the hook `useHoldsUnsent`. The tracker is built once in `app-context.tsx` (`AppServices.abandonment`) and reports through the app's reporter | A per-screen listener (ten copies of the departure rule) |

None of D-1 to D-7 is a Constitution section 31 trigger.

## 3. Acceptance criteria to tests (this part)

| Rule | Named test | Break by hand |
| --- | --- | --- |
| R1 nothing is reported when nothing is held | unit `abandonment.test.ts` T-AB-1 (departures with no holder, with holders holding nothing: zero reports); browser: each spec counts `workflow_abandoned` reports and requires zero after leaving a screen with nothing typed | `depart()` reports `entry_unsent` with no hold |
| R2 a route change or pagehide while held reports once, route template and stage only | T-AB-2, T-AB-3 (one report, exactly kind, name, route, code; second departure nothing); browser unmocked journey (findings words then a link; scope change confirm open then a link; reload with words) | the route change watcher removed (browser) |
| R3 an unmount without a route change is not a departure | T-AB-4 (a detached holder is dropped after the task; a route change in the same task still sees it) | the deferred drop removed |
| R4 never after a successful send or forget() | T-AB-5 (`release()` binds to the next revision, a new revision re-arms); browser: a saved finding then leave: zero; Forget it on a queued finding (words put back) then leave: zero | `release()` made a no-op |
| R5 the stage per screen | `abandonment-stages.test.ts` T-ST-1 to T-ST-10, one per screen's `unsentStage` | findings counting words during `pending` |
| R6 the closed stage | `reporting.test.ts` (a `workflow_abandoned` without a stage, with another code, and a stage on another event are dropped); `telemetry-fields.test.ts` fuzz includes `workflow_abandoned` | `codes` enforcement removed |
| R7 every screen sets the signal | `telemetry-scan.test.ts` T-TS-10: each of the ten form screen files calls `useHoldsUnsent(` with its route template, and the four forget handlers call `release()` | the call removed from one screen |
| Catalog and section 3 | T-TS-1, T-TS-4 (the row is added to the Part 1 plan's section 3 table) | - |

Browser specs: `tests/e2e/src/specs/tech-019-abandonment.spec.ts` (unmocked: the real E2E composition, no `page.route`) and `tech-019-abandonment-states.spec.ts` (mocked API held to the contract by `checkMockedAnswer`, for states the real server cannot be driven to cheaply). Both count reports from the development sink.

## 4. Out of scope

Any server, contract or event-catalog (canonical) change; a vendor or sink (the sink stays silent outside development, OD-HO-001-05); a retention period; timings; screens that are not form screens (lists, brief, credentials, Sync Center, home); the homeowner app.

## 5. Open decisions and gaps

- G-TECH-019-2 is closed by this part when merged (the register entry is updated with a "Built" note; DONE only by reconciliation).
- Carried: OD-W5-16 values, OD-HO-001-05.

## 6. Implementation record

(Filled in at the end of the build.)
