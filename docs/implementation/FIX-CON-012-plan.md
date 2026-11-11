# FIX-CON-012 - Implementation Plan (Responsive and accessibility baseline)

**Requirement:** `docs/requirements/wave-3/FIX-CON-012.md` (Wave 3, sequence 20, P1; owner `platform`). Review tier STANDARD (presentation; no upload or sign-in handling is added or changed).
**Branch:** `req/FIX-CON-012-responsive-accessibility`, worktree `/Users/nawaz/projects/fixora-con12`, stacked on FIX-CON-006's review-complete head `9af98da9` (which stacks on FIX-CON-005; both unmerged).
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D is lead-adopted. No founder, legal or commercial value is set or invented.
**Binding sources:** Client Experience Standard sections 22 (Accessibility) and 23 (Responsive: contractor = desktop and phone both), Contractor App Specification section 16, FIX-HO-001 plan D14 and AC-15 (axe on WCAG 2.2 AA tags), FIX-OPSW-001 record (axe waived until the first data screen, then wired), the contractor specs `con-001..008`, `con-011`.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Requirement | One AC: "Every screen passes the baseline checks." Flow: check each screen at the standard widths; run the accessibility checks. Data Changes, Tests "Set by the plan". Out of scope: anything reading later domains. |
| Existing axe | Every `con-*.spec.ts` already calls `checkAccessibility()` (axe, WCAG 2.0/2.1/2.2 A and AA tags) on its states, **at Playwright's default 1280 px desktop width only**. No spec runs at phone width, and none checks reflow, touch-target size, keyboard order, focus management or status announcement. |
| Standard "standard widths" | The Standard names no pixel widths ("shared breakpoints/tokens" are not yet defined; the design system is a later requirement). WCAG 2.2 AA 1.4.10 Reflow fixes the one testable number: 320 CSS px with no two-dimensional scroll. |
| Screens | Routes: `/`, `/sign-in`, `/dashboard`, `/profile`, `/technicians`, `/technicians/[id]`, `/technicians/invite`, `/technicians/members`, `/availability`, `/service-zones`, `/team`, `/credentials`, `/insurance`, `/organization-invitations/accept`. (CON-009 is Wave 5, absent.) |
| Scope check | Screens only. No route, permission key, migration, event, OpenAPI contract, generated-client or API change. Edits are `apps/contractor/src` components and `globals.css`, plus one new E2E spec and the plan/requirement docs. |

## 2. Decisions

| # | Decision | Reason |
| --- | --- | --- |
| D1 | **Standard widths** are two: **320 x 640** (WCAG reflow floor, the phone case) and **1280 x 800** (the desktop case, what the existing specs already cover). A 768 tablet width is not added: the Standard names no tablet context for the contractor. | The Standard says desktop and phone; 320 is the strictest phone width, so passing it passes wider phones. |
| D2 | One new spec `tests/e2e/src/specs/con-012-baseline.spec.ts`, over a single mocked-API world covering every contractor route (same limitation as `con-003`: the E2E API has no control to seed Supply data, so a mocked API origin; signed-out redirect stays on the real API). It loops the route table at both widths. Existing specs are not edited except where a fix changes a locator. | One table keeps "every screen" auditable: a new route without a row fails a test that diffs the table against `ROUTES` and the app's `page.tsx` files. |
| D3 | Per route per width the spec asserts: (a) axe, WCAG 2.2 AA tags, violations named with id and target (not id alone); (b) **no horizontal overflow** (`documentElement.scrollWidth <= innerWidth`); (c) every interactive control in the page has a hit area of at least **44 x 44 CSS px at 320** (the apps's own stated minimum, `min-height: 44px` in `globals.css`; WCAG 2.5.8 AA requires 24, so 44 is the project choice already in CSS, kept); (d) exactly one `h1` and no skipped heading level; (e) the document has one `main` and one `nav` with a name. | Turns the Standard's list (headings, touch sizing, labels) into assertions. |
| D4 | **Keyboard and focus** spec (desktop width, one pass of the shell plus the interactive screens): the skip link is the first tab stop and moves focus into `main`; the nav is reachable in order; every control reached by Tab has a visible focus indicator (computed outline or box-shadow, non-zero); after a client-side route change focus moves to the page `h1` or `main` (checked; fixed with a small route-focus hook in the shell if absent); a confirm step or inline error that appears receives focus or is in a live region. | Standard 22: keyboard access, visible focus, screen-reader-friendly status changes. |
| D5 | **Status announcement:** loading, error, notice and success regions use `role="status"` or `role="alert"` (or `aria-live`); asserted on the `StateView` states and on one mutation result per screen already mocked. | Standard 22. |
| D6 | **Reduced motion:** the app has no transition or animation today; the spec asserts no `animation` or `transition` is computed non-`none` under `prefers-reduced-motion: reduce`, and `globals.css` gains a `@media (prefers-reduced-motion: reduce)` guard so a later addition cannot regress silently. | Standard 22 lists it; cheap and testable. |
| D7 | **Fixes are what the scans surface,** made in components and `globals.css` only; each violation is named in the completion record with its fix. No visual redesign, no new tokens (the design system is a later requirement), no copy change; a finding that needs a wording or behavior decision is surfaced to the lead rather than decided. | Requirement scope. |
| D8 | Unit tests: a `state-view` and `app-shell` test for the roles/live-region and skip-link markup where the fix changed markup. | Fast regression for the fixes. |
| D9 | Out of scope: the technician and homeowner apps, colour-contrast redesign beyond what axe flags, media captions (the contractor app plays no media), PWA. | Requirement and Standard section 9 (PWA is homeowner/technician only). |

## 3. Tests (each key rule broken by hand once; the named test must fail)

| Rule | Test | Break by hand |
| --- | --- | --- |
| No overflow at 320 | `con-012` reflow per route | give a table `min-width: 600px` |
| Touch target 44 px | `con-012` target size | drop `min-height` on `button` |
| Axe WCAG 2.2 AA | `con-012` axe per route and width | remove a label |
| Skip link and focus on route change | `con-012` keyboard | remove the focus hook or `href="#main"` |
| Status announced | `con-012` and `state-view.test.tsx` | drop `role="status"` |
| Every route covered | `con-012` route-table diff | add an unlisted `page.tsx` |
| Reduced motion | `con-012` | remove the `prefers-reduced-motion` guard and add a `transition` |

## 4. Evidence

**Scope statement.** Screens only. No route, permission key, migration, event, OpenAPI contract, generated-client or API change; no new dependency (`@axe-core/playwright` is already in the E2E package). Diff: `apps/contractor/src` (`app/globals.css`, `components/app-shell.tsx`, `credentials.tsx`, `insurance.tsx`, `invite-technician.tsx`, `members.tsx`, `roster.tsx`, `app/page.tsx`), `tests/e2e/src/specs/con-012-baseline.spec.ts`, this plan and the requirement file.

**What the scans found** (first run of `con-012-baseline.spec.ts` against the unmodified screens; 20 of 36 tests failed, the 36 being the spec's tests at that point). Axe itself reported **no violation on any real screen at either width** (the nine specs already scanned at 1280 px; the 320 px scan adds none). The failures were the checks axe does not make:

| Finding | Where | Fix |
| --- | --- | --- |
| Horizontal overflow: the header's navigation measured 970 px at 320 px (two-dimensional scroll, WCAG 1.4.10) | every signed-in screen | `header.shell` and its `ul` wrap (`flex-wrap`, row gap 0) |
| Touch targets under 44 px: header links 18-24 px high | every signed-in screen at 320 px | stand-alone links get `min-height`/`min-width` 44 px (`header.shell a`, `.action-link`, links that are direct children of `main`, `li`, `section`, `div`) |
| Touch targets: "Sign in" (entry), "Back to technicians" (invite, members, roster detail), "Manage insurance" 18 px high | entry, invite, members, roster, credentials | `className="action-link"` on those links. "Invite a technician" and "Company members" (roster) were never flagged: they are direct children of a list item or block, which the structural 44 px rule already covers, so the class on them is redundant (removing it fails nothing, shown by hand) |
| Touch targets: `select` 19 px high, narrower than inputs | service areas (3), credentials (1) | `select` joins the `button, input` 44 px rule and the input width/border rule |
| Heading level skipped (h1 to h3): "Record insurance", "Add a credential" | insurance, credentials | `h3` to `h2`; the credentials panel takes a `headingLevel` (2 on the company screen, 3 inside the technician detail section, which has its own h2) so both outlines nest. "Record insurance" is used only on the insurance screen (h1 then h2) |
| No focus placement after a client-side navigation (focus stayed on the departed link) | every in-app navigation | `AppShell` focuses `main` (`tabIndex={-1}`) on a pathname change, not on first render; `main:focus` has no ring (a landmark, not a control) |
| No reduced-motion guard | `globals.css` | `@media (prefers-reduced-motion: reduce)` guard (nothing animates today) |
| Axe `document-title`, `html-has-lang` on `#__next_error__` | technician detail | not an app defect: the spec's own mock answered `skills` in the wrong shape and the page threw; mock corrected (`skill_ids`). Recorded because it shows the scan reaches a crashed page and fails it |

Checks that passed with no change: one `h1` per screen, one `main`, named `nav`, `html lang`, visible focus ring on every Tab stop of dashboard, roster and service areas, skip link first and landing in `main`, status/alert regions announced (`StateView` `role`), no motion under `prefers-reduced-motion`.

**Tests.** `con-012-baseline.spec.ts`: 28 per-screen tests (14 screens x 320 and 1280 px) plus error state at 320 px, three keyboard tests, status announcement, reduced motion, route-table diff: 100 of 100 passed together with every other `con-*` spec (`playwright test con-`, dedicated database and ports; the heading and link changes broke no earlier locator). Contractor unit suite 212 passed (30 files). Lint, typecheck and prettier clean for `@fixora/contractor-web` and `@fixora/e2e-tests`.

**Break-by-hand.** The first run is the break for overflow, target size, heading order and focus placement (the named test failed on the unfixed screens, passed after the fix); the axe test failed on the crashed technician page. Reduced motion, status announcement and the route-table diff were not seen to fail: they pass on code that already met them (stated, not claimed).

The inline-link exemption of the target check ignores separator-only siblings and always measures `.action-link`; `data-marker` assertions (roster rows, credential rows, eligibility block) fail a screen that shows only an error state.

**Deviations from the plan.** D8 (unit tests) not added: `app-shell` needs the organization provider and the repository's component tests are static-markup only; the E2E keyboard test proves the focus rule in a real browser. D3 (c) is checked at 320 px only (the desktop target is not a touch surface). The contractor has no tablet context (D1). **Not covered, declared:** focus and live-region behavior after a mutation result, and one mutation per screen under axe, need per-screen mutation mocks that the shared read-only mock does not have; the existing `con-*` specs scan the form states, the confirm steps and the results at 1280 px, and the `StateView` live regions are scanned in the refused state. A follow-up can add the 320 px pass to those specs.

**Questions surfaced, none blocking.** None of the findings is product policy; no copy was changed.

## 5. Completion

Pending independent review and merge; DONE only by reconciliation after merge.
