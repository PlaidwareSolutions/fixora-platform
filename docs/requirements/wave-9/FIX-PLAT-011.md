# FIX-PLAT-011 - Worker: non-production fixture composition for the FIX-VS-011 Staging run

**Status:** READY
**Wave:** 9 - Growth + Intelligence
**Sequence:** unnumbered row, before 16 (FIX-VS-011 Part 2) (added on 2026-12-02 under the owner's standing rule, gap G-VS-011-7; see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Growth & Demand Orchestration and Engagement (the ports the fixtures stand in for; their product code unchanged); the `fixora-worker` deployable (`apps/worker`) as the only place changed
**Client applications:** none
**Dependencies:** FIX-GROW-004, FIX-GROW-005, FIX-ENG-007, FIX-EVT-003B, FIX-DEP-007
**Required reading:** Initial Deployment Specification (`docs/02-architecture/initial-deployment-specification.md`), the `fixora-worker` sections; Growth & Demand Orchestration Domain Specification (`docs/04-domains/10-growth.md`), sections 16 and 17; the Engagement Wave 9 notes; the FIX-VS-011 record (`docs/implementation/FIX-VS-011-plan.md`, sections 2, 5 and 8, D-3, D-13, G-VS-011-4 to G-VS-011-7, deviation V-5); the FIX-FUL-009 and FIX-ENG-007 records (the per-environment switches refused in production, D-2 and D-12); the FIX-DIAG-009 record (a Staging-only composition of a worker); `docs/execution/wave-9/founder-decisions-needed.md` (OD-W9-05, OD-W7-10, G-GROW-003-1, G-GROW-004-1, G-GROW-004-2, G-VS-011-7); `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-7-worker-fixture-composition.md`

> Added on 2026-12-02 by the decision on gap G-VS-011-7 (option A, the engineering recommendation of the FIX-VS-011 plan, L4), taken under the owner's standing rule (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible). It has no plan; sections left at "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here: every value the fixtures carry is a fixture, never a proposal for the real value. Review tier: HIGH (it changes a deployable).

## Business Objective

Let Staging show a promotional notice in a synthetic homeowner's inbox, so FIX-VS-011 Part 2 can run. On `main` the deployed `fixora-worker` cannot carry a campaign to a delivered notice in any mode: no candidate source is composed (G-GROW-004-2), no frequency policy is declared (G-GROW-004-1, OD-W9-05), no consent-read freshness bound exists (G-GROW-003-1), and Engagement's promotional contact policy port answers only `null`. This row adds a fixture composition of the worker for non-production environments only.

**What Part 2 then proves:** a fixture composition, not the product as deployed. The run record of FIX-VS-011 Part 2 says so in those words and lists every fixture by name.

## User / Actor

The engineer who runs the FIX-VS-011 Part 2 Staging run; the worker's existing Growth and Engagement system actors.

## Preconditions

- FIX-GROW-004, FIX-GROW-005, FIX-ENG-007 and FIX-EVT-003B are DONE (all on `main`).

## Primary Flow

1. A per-environment switch, off unless set, selects the fixture composition in `apps/worker`'s composition root.
2. **Startup refusal in production:** with the switch set and `APP_ENV` `production`, the worker refuses to start before anything opens (the FIX-FUL-009 D-2 and FIX-ENG-007 D-12 shape), with a stable error code and a test.
3. With the switch on, the worker composes fixture ports in place of the missing inputs: a candidate source for the run's fixture regions (G-VS-011-6), a consent-read freshness bound (G-VS-011-5), a Growth frequency answer and an Engagement promotional contact policy answer (G-VS-011-4). The plan sets which; it may reuse the FIX-VS-011 Part 1 fixtures (D-3).
4. **Every fixture is named `*.fixture-*`** (for example `vs011.fixture-frequency`) and the worker logs the full list at start; FIX-VS-011 Part 2's run record shows each one.
5. A run sheet for the Staging composition (with `docs/runbooks/vs-011-staging-run.md` or its own) says how the switch is set and cleared and how the run is cleaned up.

## Business Rules / Invariants

- **No founder value is invented.** Frequency, quiet hours, consent freshness and the candidate source all stay fixtures: no fixture is declared under a real policy name, no fixture value is proposed as the real one, and OD-W9-05, OD-W7-10, G-GROW-003-1 and G-GROW-004-2 stay open.
- **Production refuses it at start.** No production code path composes a fixture.
- **V-5 constraint (from the FIX-VS-011 Part 1 build):** the worker's `event-redispatch` sweep re-sends every published outbox row that no consumer marker settles. The fixture composition must not replay the whole history on Staging: the plan and the run sheet say which outbox rows the composition may receive and how older rows are kept out (for example a start watermark or a settle step named in the run sheet), and a test proves that a published, unsettled row older than the run is not handed to the Growth or Engagement consumers.
- Domain product code is unchanged: the fixtures are adapters at the composition root (vendor and port rules of `CLAUDE.md`), never in `domains/`.
- Every identity reached is synthetic; promotional delivery stays in `TEST` mode; nothing reaches a real person (OD-W9-03, OD-W9-22 open).

## Policy Decisions

None. The fixture answers are fixtures.

## Authorization

No new route or permission.

## API Contracts

None.

## Events Published

None new.

## Events Consumed

None new.

## Background Jobs

None new; the existing Growth and Engagement jobs run with the fixture ports when the switch is on.

## Data Changes

None expected. Set by the plan if the V-5 constraint needs a recorded watermark.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The start log line lists every fixture and the switch's position; no secret or token is logged. The switch off restores the deployed composition unchanged. Set by the plan for the rest.

## Acceptance Criteria

- [ ] With the switch set, `APP_ENV` `production` refuses to start before anything opens; the test fails if the refusal is removed.
- [ ] With the switch off (the default), the worker's composition is unchanged from `main`.
- [ ] With the switch on outside production, a campaign of the enabled type reaches a delivered in-app promotional notice for a synthetic homeowner.
- [ ] Every fixture is named `*.fixture-*` and listed in the start log; FIX-VS-011 Part 2's run record shows each.
- [ ] The event-redispatch sweep does not replay outbox history older than the run to the Growth or Engagement consumers (V-5).
- [ ] No fixture is declared under a real policy name and no founder value is set.

## Tests

Set by the plan, following `apps/worker/src/bootstrap.test.ts` (the production refusals) and the FIX-VS-011 Part 1 suite's fixtures.

## Out of Scope

- The real frequency policy (OD-W9-05), consent freshness (G-GROW-003-1), quiet hours (OD-W7-10) and candidate source (G-GROW-004-2, Home Intelligence hand-off H-3).
- Email delivery (OD-W7-15, G-HO-017-2).
- FIX-VS-011 Part 2 itself.
- Production.

## Hand-offs Carried In

- G-VS-011-7 (`docs/execution/wave-9/founder-decisions-needed.md`), option A; a gate for FIX-VS-011 Part 2 (L4).
- V-5 of the FIX-VS-011 Part 1 build (section 8 item 6 of its plan).

## Open Decisions

None new. OD-W9-03, OD-W9-05, OD-W9-22, OD-W7-10 stay open and are not touched. Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Independent review at HIGH (it changes the `fixora-worker` deployable), CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
