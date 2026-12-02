# FIX-MGMT-011 - Analytics/marketplace-health dashboards

**Status:** DONE
**Wave:** 9 - Growth + Intelligence
**Sequence:** 12 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Moved here from Wave 8 by correction W8-C10, approved in founder round 23 (2026-11-27) (W9-C10); formerly 30 of 30 in Wave 8.
**Priority:** P1
**Owner:** platform
**Participating domains:** Intelligence (Wave 9, not built); platform metrics (FIX-OBS-003)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-SEC-005 (Wave 8, round 23), FIX-INT-002, FIX-INT-005, FIX-OBS-003; OD-W9-15 (Wave 9 outline section 2.4, correction W9-C10; the catalog row keeps the column #447 set)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`), sections 4, 5 and 8; Intelligence Domain Specification (`docs/04-domains/12-intelligence.md`); Architecture Constitution section 25; Day-4 target architecture section 30; the FIX-OBS-003 record; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: correction W8-C10 (approved in founder round 23, 2026-11-27) moved this row to Wave 9, and the owner approved the Wave 9 sequence in founder round 27 (2026-11-28).** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` or `OD-W9-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` or `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

> **Moves to Wave 9 (W8-C10, approved in founder round 23 (2026-11-27)).** Marketplace analytics belong to the Intelligence domain (Wave 9, FIX-INT-001 to 005, not built); "Analytics MUST NOT mutate transactional truth" and transactional and analytical workloads must be separable (Constitution section 25, Day-4 section 30). If the founder keeps it in Wave 8 it is the last row and waits for Wave 9.

## Business Objective

Show administrators marketplace health and analytics from the Intelligence domain's read models, once they exist.

## User / Actor

Staff holding the analytics read permissions the Intelligence rows declare.

## Preconditions

- FIX-INT-002 and FIX-INT-005 are DONE (Wave 9).
- OD-W8-11 decided for any waitlist or small-count display.

## Primary Flow

1. An administrator opens Analytics and sees what is measured (the reviewed metric list), whether the counts are up to date and the newest figures, each shown or withheld as the server decides.
2. They open one metric to see its versions, its figures by period and place and its figures per service region.
3. A holder of the definition key records the next listed version of a metric with a reason.
4. A holder of the rebuild key starts a rebuild of the counts with a reason, after reading what is lost.

Set by the plan (`docs/implementation/FIX-MGMT-011-plan.md` section 2).

## Business Rules / Invariants

- Metric definitions are versioned when semantics matter (Constitution section 25 rule 5).
- No count small enough to identify a person is shown without OD-W8-11; and no count, rate or density is shown at any level until the owner names the minimum group size (OD-W9-15, founder round 27: not named).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

Six Intelligence staff routes under `/api/v1/manage/analytics`: `getAnalyticsMetric`, `getAnalyticsGeoDensity`, `getAnalyticsDashboardProjection`, `defineAnalyticsMetric`, `rebuildAnalyticsProjection` (FIX-INT-002) and one additive read added here, `listAnalyticsCatalog` (plan D-2).

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None in the client. The server gains one read (`listAnalyticsCatalog`, plan D-2) and no table or migration.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-only for authoritative actions: "If disconnected, all mutation controls become unavailable. After reconnect, refetch the current version before allowing edits or activation" (specification section 11).
- Every high-impact change states what it will change, asks for a reason and confirmation (section 17), and is idempotent with an expected version; a conflict refetches.
- Accessibility, analytics (section 15, actor and action accountability) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [x] AC-1 What is measured and the state of the counts are shown; as main composes it every figure is withheld and no number reaches the page.
- [x] AC-2 A figure is shown only when the server shows it, as the counts sent; nothing is worked out from the figures.
- [x] AC-3 The next listed version of a metric is recorded with a reason only, under the version read.
- [x] AC-4 A rebuild states what is lost, names the version read and is a power action.
- [x] AC-5 Offline and stale reads switch every change off; a conflict reads again and keeps what was typed.
- [x] AC-6 No person or model evaluation is read; the gates hold; the added read is refused to every other actor kind.
- [x] AC-7 Accessibility checks pass the agreed gates.

Set by the plan (`docs/implementation/FIX-MGMT-011-plan.md` section 3).

## Tests

As the plan's section 5: unit tests of the rules, the calls and the refusals; a stateful browser stub and six browser tests; the axe baseline; server tests of the added read (route table, contract walk, authorization matrix, integration). Each key rule was broken by hand once and its named test failed (B1 to B10).

## Out of Scope

- Everything in Wave 8 beyond what FIX-OBS-003 metrics already give engineering.

## Hand-offs Carried In

- HOME6-F2: minimum cell size before a Management screen shows waitlist demand (`docs/execution/wave-1/backlog.md`).

## Open Decisions

OD-W8-01 (W8-C10), OD-W8-11.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

Gaps raised by the plan (`docs/execution/wave-9/founder-decisions-needed.md` section 11): G-MGMT-011-1 (platform health has no staff read), G-MGMT-011-2 (waitlist demand has no metric; HOME6-F2 stays open), G-MGMT-011-3 (places are shown by identifier) and G-MGMT-011-4 (only the newest page of figures is reachable).

## Implementation

Plan and implementation record: `docs/implementation/FIX-MGMT-011-plan.md` (decisions D-1 to D-12, acceptance criteria to tests, gaps, break by hand, review). Screens `/manage/analytics` and `/manage/analytics/{metricKey}` over six Intelligence staff routes, one of them added here as an additive read (`listAnalyticsCatalog`). Every figure is the server's answer; on main every figure is withheld until the owner names the minimum group size (OD-W9-15).

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
