# FIX-MGMT-011 - Plan (analytics/marketplace-health dashboards)

**Requirement:** `docs/requirements/wave-9/FIX-MGMT-011.md` (Wave 9, sequence 12, P1; owner platform; client Management).
**State of this plan:** written before build on 2026-12-02, on `main` at `cffb9548` (FIX-INT-004 #643 and FIX-INT-005 #648 merged), with FIX-MGMT-010 (#652) underneath, whose shared pieces these screens follow.
**Review tier:** HIGH (the requirement: staff authority and protected data).
**Decision rule:** recommended options adopted (owner's standing rule). No founder, legal or commercial value is set: OD-W9-13 A (the metric list), OD-W9-15 (the minimum group size, not named) and OD-INT-002-02 (complement and secondary suppression, not answered) are as they stand.

## 1. What exists on `main` (verified)

- Six staff routes under `/api/v1/manage/analytics` (FIX-INT-002, FIX-INT-005): `getAnalyticsMetric`, `getAnalyticsGeoDensity`, `getAnalyticsDashboardProjection` (key `analytics.read`), `defineAnalyticsMetric` (`analytics-metric.define`), `rebuildAnalyticsProjection` (`analytics-projection.rebuild`) and `getModelEvaluation` (`analytics-evaluation.read`). Every key is held by `platform_admin` only. Both commands are staff power actions.
- The metric list is code (`METRIC_CATALOG`, OD-W9-13 A): five event-count metrics, each one version, with no target, band or colour. One projection, `OPERATIONAL_EVENT_COUNTS`, made by the worker when a consumer or a scheduled job first runs.
- Every count is a `DisplayedValue` the server decides: `WITHHELD` while the owner has not named the minimum group size (`null` on main: every value withheld), `WITHHELD` below it, and `WITHHELD` when its projection is not `CURRENT`. Nothing finer than a service region exists.
- A rebuild deletes every fact and value and re-derives only what the canonical event source still holds (30 days, G-INT-004-1).
- **No route lists the metrics or the projection** (finding F-1): `getAnalyticsMetric` answers 404 for a listed metric with no recorded version, and a screen would have to hold the keys itself.
- FIX-OBS-003's platform metrics (workflow health) are engineering telemetry; no staff HTTP read of them exists (finding F-2).

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Routes and gate | `/manage/analytics` (what is measured, the counts, the newest figures) and `/manage/analytics/{metricKey}` (one metric); navigation "Analytics"; gate `analytics.read`. Each command is shown only to a holder of its own key; every route authorises again | One long page; a `/manage/health` page with nothing to read (F-2) |
| D-2 | The missing list (F-1) | One additive read in Intelligence, the minimum for a usable screen (the FIX-MGMT-012 `listRoles` and FIX-MGMT-010 list precedent): **`listAnalyticsCatalog`** (`GET /manage/analytics/catalog`, `analytics.read`): the minimum group size as composed, each metric of the list with every listed version and the instant it was recorded (or `null`), and the known projection with its state, state change and version (or `null` while no row exists). It reads `metric_definitions` and `event_projections` only, through the existing repository reads; no migration. It reads no fact and no value, so it carries no count | The keys hard-coded in the client (a second copy of the list that drifts); a client probing each key and reading 404s |
| D-3 | Calls | Six routes through the shared command layer (`src/lib/analytics/analytics-api.ts`): the list, the three reads and the two commands. A projection with no row and a metric with no recorded version are not asked for | Reading and showing 404s |
| D-4 | Standing notice | While the minimum is `null`: "Every count, rate and density is withheld until the owner names the smallest group that may be shown" (OD-W9-15). Once named: the rule in words with the number the server composed | A figure-free screen with no explanation |
| D-5 | A figure | The server's answer only. `SHOWN`: a count is its number; a ratio is its two counts as sent ("12 of 40"). `WITHHELD`: the reason in words. A malformed shown value reads as withheld. The client never decides to show | The client applying the minimum itself (a second copy of a privacy rule) |
| D-6 | No arithmetic | No total, average, percentage, trend or chart is worked out: a sum over shown cells, or a ratio turned into a rate beside its denominator, can reveal a withheld cell (OD-INT-002-02 is open) | Charts and totals |
| D-7 | Record a version | On the metric page, when the list holds a version after the newest recorded: a reason only; the statement shows the meaning from the list. `expected_version` is the newest recorded version read, absent for a first version. Power action | Typing a key, an event or a kind |
| D-8 | Rebuild | On the overview, from `CURRENT` or `STALE` only, under the version read: the statement says every count and figure is deleted and worked out again from the 30 days of events held, so earlier figures are gone for good, that no figure shows while it runs and that it cannot be stopped here. Power action | A rebuild with no statement of loss |
| D-9 | Refusals | Every `INTELLIGENCE_*` code of the six routes (nine codes) mapped to closed copy, held to the contract by a test. No server prose reaches the screen | |
| D-10 | People | No person, household or model evaluation is read or shown; `getModelEvaluation` is not called (it belongs to FIX-MGMT-007 Part 2). A place is a market or service region, shown by a short identifier | A region name join (G-MGMT-011-3) |
| D-11 | Analytics | `analytics_opened`, `analytics_load_failed`, `analytics_metric_opened`, `analytics_metric_load_failed`, `analytics_changed`, `analytics_action`; README catalogue rows. The metric key is never sent | |
| D-12 | Real data | Rule R-1: proven on stubs, not-for-real-data notice | |

## 3. Acceptance criteria and tests

| AC | Proof |
| --- | --- |
| AC-1 What is measured and the state of the counts are shown; as main composes it, every figure is withheld and no number reaches the page | `analytics.spec.ts` test 1; `intelligence-routes.integration.test.ts` (ListAnalyticsCatalog) |
| AC-2 A figure is shown only when the server shows it, as the counts sent; nothing is worked out from the figures; a value of counts that are not up to date is never shown | `rules.test.ts`; `analytics.spec.ts` test 2 |
| AC-3 The next listed version is recorded with a reason only, under the version read; nothing is asked about a metric with no recorded version | `analytics-api.test.ts`; `analytics.spec.ts` test 3 |
| AC-4 A rebuild states what is lost, names the version read and is a power action | `analytics-api.test.ts`; `power-actions` test; `analytics.spec.ts` tests 4 and 5 |
| AC-5 Offline and stale reads switch every change off; a conflict reads again and keeps what was typed | `analytics.spec.ts` test 4 |
| AC-6 No person or model evaluation is read; the gates hold; the new read is refused to every other actor kind | `analytics.spec.ts` test 6; `intelligence-matrix.integration.test.ts` (7 routes x 10 kinds); `intelligence-contract.test.ts` |
| AC-7 Accessibility checks pass the agreed gates | axe in every browser test; `baseline.spec.ts` entries `analytics` and `analytics metric` |

## 4. Gaps registered

`docs/execution/wave-9/founder-decisions-needed.md` section 11: G-MGMT-011-1 (platform health has no staff read), G-MGMT-011-2 (waitlist demand, HOME6-F2, has no metric), G-MGMT-011-3 (places are shown by identifier), G-MGMT-011-4 (only the newest page of figures is reachable).

## 5. Implementation record

- **Server.** `listAnalyticsCatalog` in `domains/intelligence/src/application/queries/queries.ts`, composed in `contracts/application.ts`, routed in `apps/api/src/routes/intelligence.ts`; contract (`AnalyticsCatalogResponse` and three schemas), pins, generated client. Tests: the route table, the contract walk (no free text, no person, nothing below a region), the authorization matrix (now 7 routes x 10 kinds: 12 allowed, 58 refused), the route integration test and the domain integration test.
- **Client.** `src/lib/analytics/{rules,refusals,analytics-api}.ts` with tests; `src/components/analytics/{analytics-forms,analytics-screen,metric-screen}.tsx`; pages `src/app/manage/analytics/page.tsx` and `[metricKey]/page.tsx`; `ANALYTICS_READ_PERMISSION`, `AnalyticsOnly`, navigation, the home link, six forwarded operations, two power operations, the source scan entries, README.
- **Browser.** `e2e/analytics-stub.ts` (stateful, applies the small-group rule, the version rules, the power-action rule and idempotency; counts chosen so no number can be mistaken) and `e2e/specs/analytics.spec.ts` (six tests); two baseline entries.
- **Broken by hand, each failing its named test.** B1 a withheld value printing its count (`rules.test.ts`); B2 a ratio shown as a percentage (`rules.test.ts`); B3 counts with no row asked for (`analytics-api.test.ts`); B4 an unrecorded metric asked for (`analytics-api.test.ts`); B5 a code left unmapped (`refusals.test.ts`); B6 a rebuild naming another version (`analytics-api.test.ts`); B7 a first version sending an expected version (`analytics-api.test.ts`); B8 a rebuild offered while one runs (`rules.test.ts`); B9 the rebuild not a power action (the power-action list test); B10 the list under another permission (`routes/intelligence.test.ts`).

## 6. Independent review (HIGH, with a security read)

An independent reviewer read the three commits on 2026-12-02. No privacy or authorization defect: the added read carries no count, person or place and is authorised and tested as the other analytics reads; the client prints no withheld number, fails closed and does no arithmetic; the commands send the versions the server expects.

| Finding | Resolution |
| --- | --- |
| M-1 DONE without its ledger row and sync | Row added and report synced in the completing pull request |
| m-1 Copy promised more than the minimum gives (OD-INT-002-02 open) | The promise removed; the README names the open question |
| m-2 "No counted event" untrue for missing counts | Now "the scheduled calculation has not run" |
| m-3 Out-of-date counts unexplained | The notice says they stay so until rebuilt |
| m-4 "Figures appear after the next calculation" inexact | Statement and outcome say: only while the counts are up to date, for each closed day still held |
| m-5 Figures stayed on screen after a rebuild started | Hidden as soon as the command answers, also when the re-read fails (browser test) |
| m-6 Older version's figures unreachable; draft key without the version | Statement says the page then shows the new version only; draft keyed by version; G-MGMT-011-4 extended |
| m-7 Test gaps | Single-key holders tested; leak checks read the markup; the counts moved between the two reads; the stub's region rows cross-referenced to G-INT-004-3 |
| Nits | "Data Changes" corrected; the cell title and row headers left (G-MGMT-011-3) |

The marketplace-health half of the title is not delivered: platform health has no staff read (G-MGMT-011-1). The acceptance criteria were set by this plan, as the requirement directs.
