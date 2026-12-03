# Owner Decision 2026-12-02: The Minimum of 10 Applies to Counts of Events (G-INT-002-1)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC), 17:03 |
| Decided by | The owner, on a decision card in the Growth and Intelligence lane's thread. Not taken under the standing rule: a privacy choice was left to the owner |
| How reached | OD-W9-15 was decided the same day (minimum group size 10, at service region or market level only). The number is about homes; every metric value is a count of events, and no fact holds a household (G-INT-001-1). Lead item G-INT-002-1 asked whether 10 may be applied to event counts as they are |
| Related | `docs/execution/wave-9/founder-decisions-needed.md` (OD-W9-15, G-INT-002-1, OD-INT-002-02); `docs/implementation/OD-W9-15-minimum-group-size-record.md` section 3 |

## Decision

1. **Yes, 10 events, rounded to tens.** The option as put to the owner: "Dashboard metrics show once a market has 10 events, rounded to tens. Ten events can come from fewer than ten homes." This was the recommended option; its reason on the card: "Market-level event totals rounded to tens say almost nothing about one home, and the dashboards stay empty otherwise. Counsel has not reviewed either choice."

## Options considered

- **Chosen:** apply 10 to event counts, rounded to tens.
- **Not chosen:** keep metrics withheld until a count by homes is designed (a new household key and counsel's view).

## Consequences (engineering reading, marked as such)

- The metric reads compose a minimum of 10 for event counts. A value is shown only when every count it is made of reaches 10, a ratio's remainder does too, and no service region under a market total is below 10 (OD-INT-002-02 A); every shown count is rounded down to a multiple of 10.
- Nothing finer than a service region is returned (OD-W9-15, unchanged).
- Counsel has not reviewed the number or its application to events. If counsel's answer differs, the two constants in `domains/intelligence/src/domain/value-objects/suppression.ts` are the switch.
