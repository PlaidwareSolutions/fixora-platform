# Decision 2026-12-02: A Non-Production Fixture Composition of the Worker (Gap G-VS-011-7)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The engineering lead, taking the recommended option under the owner's standing rule for this project (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible); reported in the Growth and Intelligence lane's thread |
| How reached | Planning FIX-VS-011 found that the deployed `fixora-worker` cannot carry a campaign to a delivered notice on `main` in any mode: no candidate source is composed (G-GROW-004-2), no frequency policy is declared (G-GROW-004-1, OD-W9-05), no consent-read freshness bound exists (G-GROW-003-1) and Engagement's promotional contact policy port answers only `null`. FIX-VS-011 Part 2 on Staging needs a synthetic homeowner to see a promotional notice in the inbox (G-VS-011-7, lead ruling L4) |
| Related | `docs/requirements/wave-9/FIX-PLAT-011.md`; `docs/requirements/wave-9/FIX-VS-011.md`; `docs/implementation/FIX-VS-011-plan.md` (G-VS-011-4 to G-VS-011-7, L4, section 8, deviation V-5) on the FIX-VS-011 branch; `docs/execution/wave-9/founder-decisions-needed.md` (G-VS-011-7) |

## Decision

1. **Option A of G-VS-011-7:** a new Wave 9 row, FIX-PLAT-011, that adds a non-production fixture composition of `fixora-worker` so Staging can show a promotional notice in an inbox for FIX-VS-011 Part 2. This was the engineering recommendation of the FIX-VS-011 plan (L4: its own HIGH row, because it changes a deployable).
2. The row must have: a refusal to start in production; every fixture named `*.fixture-*` and shown in the run record; and, as a constraint from V-5, an event-redispatch sweep that does not replay the whole outbox history on Staging.
3. **Part 2 then proves a fixture composition, not the product as deployed.** Its run record says so and lists every fixture.
4. FIX-PLAT-011 is a gate for FIX-VS-011 Part 2; FIX-VS-011's dependencies gain it "for Part 2".

## Options considered

- **Chosen:** (A) a separate, reviewed, non-production composition of the worker (FIX-PLAT-011).
- **Not chosen:** declaring the missing policies or a candidate source with real-looking values (would invent owner values: OD-W9-05, OD-W7-10, G-GROW-003-1, G-GROW-004-2); running Part 2 against the deployed worker, which can only fail closed.

## Consequences (engineering reading, marked as such)

- FIX-PLAT-011 is added to Wave 9 as an unnumbered row ("before 16"), so no other row is renumbered. It takes the platform series (`FIX-PLAT`), as the cross-domain platform rows of the later waves do (FIX-PLAT-009, FIX-PLAT-010), because no worker series exists and the change is to the `fixora-worker` composition root, not to a domain. Owner `platform`; P0, the priority of FIX-VS-011, which depends on it; review tier HIGH. Together with FIX-GROW-006 (gap G-VS-011-3, decided the same day) the catalog grows from 260 to 262 rows and Wave 9 from 22 to 24.
- **No founder value is invented:** frequency, quiet hours, consent freshness and the candidate source all stay fixtures, never declared under a real policy name; OD-W9-03, OD-W9-05, OD-W9-22 and OD-W7-10 stay open. Every identity on the run is synthetic.

## Counsel status

Not required: a non-production test composition that reaches synthetic identities only.
