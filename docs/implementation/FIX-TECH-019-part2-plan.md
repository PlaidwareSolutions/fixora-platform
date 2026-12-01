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
3. emission only on a real departure (a route change, or the page being hidden for good: `pagehide`) while a screen holds unsent work; never when nothing is held, never after a successful send, never after the person's "Forget it" (`forget()`). A send of words or a choice that is in flight or waiting for an answer is not unsent work (the device keeps it and resends it with the same key); **the one exception is a photo**, which counts as `photo_unsent` while its upload runs, because leaving the screen aborts the upload and nothing of it is kept (D-4).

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
| D-4 | **The signal per screen** (pure `unsentStage` function in each component file, unit tested) | Only while the screen's form is shown (`ready`), **except typed words on the four text screens** (findings, scope, scope change, parts), which count in every phase: a failed or refused read keeps them on the page as "Your text that was not saved" (amended after the browser run, section 8). Findings: words typed and no send in flight or unresolved (`sending`, `pending`). Scope and scope change: the confirm state open is `confirm_open`; otherwise words or a typed price (scope change: or a chosen path) with no send in flight or unresolved is `entry_unsent`. Parts: any field typed or equipment chosen, no send in flight or unresolved. Evidence: a photo picked is `photo_unsent` (also while its upload runs: leaving stops the upload, so it is not attached); a chosen kind alone is `entry_unsent`. Completion: the confirm panel open. Visit time: a day or start chosen in the form. Availability: the rows differ from what Fixora holds, while `ready`. Offer: the decline confirmation open. Appointment: the reschedule or cancel step open | A stored send waiting for an answer counted as unsent (it was sent; the device keeps it and resends it with the same key); counting the visible form alone (an empty form is not work) |
| D-5 | **Never after a successful send or after forget()** | A successful send clears what the screen holds (each screen already does). `release()` on the signal says "nothing is held until the person changes something": it binds to the screen's `revision` (its draft object) at the next commit, and the hold returns only when the revision or the stage changes (a new edit; a confirmation closed and opened again; amended after the browser run, section 8: a screen with no revision, such as completion, re-armed on nothing). Called by the four "Forget it" handlers (F4). After a report the holder is released the same way, so one departure reports once | Clearing the words on forget (a behaviour change of four screens) |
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

## 6. Implementation record (2026-11-30)

**Built as planned**, with one addition found while building: the visit-time choice lives inside the presentational `VisitForm`, which the static component tests render without the app's providers, so `useHoldsUnsent` does nothing outside `AppProviders` (it reads the context and falls back to an inert holder) instead of throwing. The form calls the signal itself; when the form is replaced (a send, an answer) its holder unmounts without a route change and is dropped (D-3).

**New files:** `apps/technician/src/lib/telemetry/abandonment.ts` (stages, tracker, `pagehide` watch), `lib/telemetry/use-holds-unsent.ts` (the hook), `lib/telemetry/abandonment.test.ts` (T-AB-1 to 7), `components/abandonment-stages.test.ts` (T-ST-1 to 10); `tests/e2e/src/specs/tech-019-abandonment.spec.ts` (unmocked), `tech-019-abandonment-states.spec.ts` (mocked, contract-checked).
**Changed (small, localized):** `lib/telemetry/events.ts` (the row and its closed `codes`; `RESERVED_CODES`), `lib/telemetry/vocabulary.ts` (the stages in `REPORT_CODES`), `lib/reporting.ts` (the closed-code rule both ways), `lib/app-context.tsx` (`AppServices.abandonment`, the route-change watcher on `usePathname`, the `pagehide` watch); the ten form screens (an exported pure `unsentStage` and one `useHoldsUnsent` call each; `release()` first in the four "Forget it" handlers); the reporter, fuzz and scan tests (`reporting.test.ts`, `telemetry-fields.test.ts` T-TF-3b, `telemetry-scan.test.ts` T-TS-10); the Part 1 plan's section 3 table (the new row, pinned by T-TS-4); the requirement's Status; the register (G-TECH-019-2 built note); a dated amendment to the Technician App Specification section 20. No server, contract, generated file, manifest, migration, canonical event, permission or route changed; no dependency added.

### 6.1 Break-by-hand (committed tree first; each restored with `git checkout`; the tree was clean after each)

| Rule broken | Change | Test that failed |
| --- | --- | --- |
| B1 nothing reported when nothing is held | `depart()` reports `entry_unsent` when no holder holds anything | T-AB-1 (and T-AB-2, 4, 5, 5b, 6: the extra report) |
| B2 a route change in the same task still sees an unmounted screen | `detach()` deletes at once | T-AB-4 |
| B3 never after "Forget it" | `release()` a no-op | T-AB-5, T-AB-5b |
| B4 a stored send is not unsent work | findings counts words while `pending` | T-ST-1 |
| B5 the closed stage | the reporter's "row with codes must carry one" rule removed | `reporting.test.ts` "workflow_abandoned carries exactly one closed stage" |
| B6 every form screen sets the signal | the `useHoldsUnsent` call removed from completion | T-TS-10 |

### 6.2 Checks (scoped; CI is the full gate)

| Check | Result |
| --- | --- |
| Technician unit suite (`vitest run` in `apps/technician`) | 91 files, 1675 passed, 1 todo |
| `tsc --noEmit` and `eslint .` (technician); `tsc` and `eslint` on the new e2e specs | clean |
| `prettier --check` (technician `src`, the new specs, the touched docs) | clean |
| `node --test scripts/*.test.mjs` (after merging `train/3-base` 1219a31c) | 264 tests, 263 pass, 1 skipped, 0 fail |
| `check-planning-docs.mjs` | OK (224 files) |
| `@fixora/architecture-tests` `test`; `turbo run test:architecture --concurrency=2` | 38 files, 251 passed; 42 of 42 tasks |
| `pnpm contracts:validate` | OK, 297 operations, generated artefacts current |

## 7. Review fix round (review of `d798b9fb`: no blocker or major; four minors)

| Item | Change | Test that fails when the fix is removed (broken by hand, restored) |
| --- | --- | --- |
| Minor 1: no test proved the hook passes the revision | `lib/telemetry/use-holds-unsent.test.ts` runs `useHoldsUnsent` through a hook harness (React's `useContext`, `useState`, `useEffect` replaced by one component instance that keeps state across renders, runs effects after each render and cleanups at unmount): T-HU-1 "Forget it", the words put back, nothing reported, then a new edit re-arms. T-TS-10 now also requires findings, scope, scope change and parts to pass `draft` as the third argument | M7: `holder.set(stage, undefined)` in the hook: T-HU-1 failed. M7b: the revision removed from the parts call: T-TS-10 failed |
| Minor 2: no unit test of a person change or sign-out before a route change | T-HU-4: the screen remounted under a new key (person change), and unmounted alone (sign-out); the task ends, then a route change reports nothing | the deferred drop disabled in `abandonment.ts`: T-HU-4 failed |
| Minor 3: the photo exception was not stated | The specification amendment (section 20), the register note and section 1 of this plan say it: a photo counts as `photo_unsent` while its upload runs, because leaving aborts the upload | - |
| Minor 4: the new JSDoc and `unsentStage` had been inserted between each screen's own docstring and the screen function | Each block moved above the screen's original docstring, which is again attached to the screen function (nine files; visit time was not affected) | - |

Checks (fix round): technician `vitest run` 92 files, 1679 passed, 1 todo; `tsc`, `eslint .`, `prettier --check` on technician `src` and the touched docs clean. Browser runs still held (the lead's "train 3 gate done" not yet received).

## 8. Browser run (after the lead's "train 3 gate done", 2026-11-30; `beaa3848` merged first)

Technician project, `--no-deps`, ports 5900 to 5906, database `fixora_test_tech019p2_e2e`, one run at a time.

### 8.1 The three untested assumptions, settled

| Assumption | Result |
| --- | --- |
| The old page's unmount and the `usePathname` update land in one passive-effect flush (D-3) | **Holds.** Every route-change test reports exactly once (findings by its own link, evidence and completion by the main navigation, the offer by its back link); the break below proves the report comes from the watcher |
| A report sent during `pagehide` on `page.reload()` reaches Playwright's console listener | **Does not hold, a harness limit, not an app defect.** A diagnostic page (not committed) showed the app does print `workflow_abandoned` at the `pagehide` of a reload, but the unloading document's console message never reaches the listener (and its object handle cannot be read). Both specs now also keep every report the development sink prints in the tab's sessionStorage (an init script around the sink, test side only) and read the left document's report back after the reload |
| The mocked spec's "My jobs" link and the "Keep the offer" button work as written | **Hold** |

### 8.2 Defects the browser run found (fixed, unit tests added)

| Finding | Fix | Test |
| --- | --- | --- |
| A screen with no revision (completion, offer, appointment, evidence, availability, visit time) never reported again after one report: the release bound to `revision: undefined` and nothing changed it | A release (or a report) now holds only until the stage **or** the revision changes (D-5 amended) | `abandonment.test.ts` T-AB-6b |
| After "Forget it" on a kept finding, the findings re-read fails offline and the screen shows the words as "Your text that was not saved": the words are in memory and on the page, but D-4 counted them only on the ready form | On the four text screens (findings, scope, scope change, parts) typed words count in every phase; an open confirmation still counts only on the ready form (D-4 amended). `unsentStage` of findings and parts no longer takes the screen | `abandonment-stages.test.ts` T-ST-1 to 4 |

### 8.3 Results

| Run | Result |
| --- | --- |
| `tech-019-abandonment` and `tech-019-abandonment-states` (after the fixes, app rebuilt) | 12 of 12 passed |
| Regressions: `tech-007`, `tech-019` (all four specs), `tech-020` | 165 of 165 passed (5.2 min), no failure, skip or flake |
| Break-by-hand B7 (browser, committed first, app rebuilt): the route-change watcher's `depart()` removed from `app-context.tsx` | R2 failed (findings words then leave), with the three mocked route-change states (photo, kind alone, completion confirm); restored with `git checkout`, rebuilt, 12 of 12 passed again |
| Unit, after the fixes | technician 92 files, 1680 passed, 1 todo; `tsc`, `eslint`, `prettier` clean |
