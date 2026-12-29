# C-10 - Plan: a minimum job price by trade as well as by market

**Source:** founder direction of 2026-12-28, point 6. **Review tier:** HIGH (money). **No amount is decided or set**: the only values are test data and the marked placeholder that existed before.

## In plain words

Staff can already set a minimum price for a place, for example a market. Now they can also set it for one trade in that place. **Example:** plumbing in Houston has one minimum, every other trade in Houston has another. The most specific one counts. The minimums that exist today go on for every trade.

## Decisions (recommended option taken under the part-owner's standing instruction)

| # | Decision | Why |
| --- | --- | --- |
| D-1 | The trade is a scope of the policy version (ADR-0010 PE-1, PE-2), not a parameter in its values | One minimum has one approval, one window and one history, as today. ADR-0010 planned it; the amendment is accepted for the direction of 2026-12-28 only; amounts stay open |
| D-2 | A policy takes trades only when it is declared with `tradeScopes: true`; only `service.minimum-job-price` is | A policy whose callers pass no trade would hold a version that never applies |
| D-3 | The stored value is Supply's trade id. The route refuses an unknown or retired trade; the price check finds the id of a retired trade too | A code can be typed wrongly. A job that is booked keeps its trade |
| D-4 | Order: trade and place, then the place for every trade. Where neither of two versions is more specific, Trust & Risk refuses to activate the second (PE-7) | "The most specific value wins", without a guess |
| D-5 | A placeholder still hides no approved minimum. After one, the same place for every trade and the next wider place for the trade are asked. If two approved minimums remain and neither is more specific: `SERVICE_MINIMUM_PRICE_NOT_USABLE` | As D-10 of G-SVC-006-1, in two dimensions. Such a price records up to ten decisions |
| D-6 | A job whose trade Supply does not hold: the minimums for every trade apply. While a minimum for a single trade is in force anywhere, the price is refused as not usable | Nobody can say whether it is the one of this job. Fail closed, as D-9 does for the place |
| D-7 | With nothing in force no minimum applies, as today | Decision of 2026-12-24, not changed |
| D-8 | A new draft started from a version for a trade that is no longer offered asks for the trade | Leaving it out would silently widen the price rule to every trade |

## Files

Trust & Risk: scope, resolution, conflict rule, repositories, the declaration, the two event payloads, the reads. Supply: two facade reads (`tradeIdOfCode`, `activeTradeExists`). Service Execution: the trade port and `minimum-price.ts`. API: the route's trade check, the contract (`trade` in the scope, `trade_scopes` on a policy). Management: the trade choice in the form of a new version, and the trade in every place that names a scope.

**Migration.** It drops one rule: `policy_versions_scope_trade_id_check`, which kept the column `scope_trade_id` empty. No column, no data. The file has number 0168. The migration runner allows no gap, so this can be merged only after 0167 (#910) is on `main`; until then the migration checks fail on this branch.

## Release and going back

The migration first, then `fixora-worker`, then `fixora-api`, then Management. An earlier release reads a version for one trade as one for every trade, so retire such versions before going back.

## Open

- Every amount (owner).
- "Payment processing thresholds" of the same direction: nothing holds such a threshold yet, so nothing is built here.
- The simulation screen takes the scope as text, so staff type the trade id there.
