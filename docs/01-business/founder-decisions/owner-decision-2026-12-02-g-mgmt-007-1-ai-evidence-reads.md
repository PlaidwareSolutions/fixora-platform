# Decision 2026-12-02: Two Server Reads for the AI Evidence (Gap G-MGMT-007-1)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The engineering lead, taking the recommended option under the owner's standing rule for this project (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible); reported in the Growth and Intelligence lane's thread |
| How reached | FIX-MGMT-007 Part 2 (evaluation and cost evidence beside a candidate AI version) cannot start: the AI worker's cost is only a telemetry counter (`diagnosis.ai_cost_micro_usd`) with no stored record and no staff route, and Intelligence reads one evaluation by id (person-linked, audited) with no aggregate of agreement per version set (G-MGMT-007-1) |
| Related | `docs/requirements/wave-9/FIX-DIAG-012.md`; `docs/requirements/wave-9/FIX-INT-006.md`; `docs/requirements/wave-9/FIX-MGMT-007.md`; `docs/execution/wave-9/founder-decisions-needed.md` (G-MGMT-007-1, OD-W9-13, OD-W9-14, OD-W9-15); `docs/implementation/FIX-DIAG-007-plan.md` P2-9 (OD-W2-12) |

## Decision

1. **Two new Wave 9 rows, each an additive staff read, built before FIX-MGMT-007 Part 2.**
   - **FIX-DIAG-012**, Diagnosis & AI: a stored record of each billed AI provider call (usage units and the cost from the committed price list, with no case and no person) and a staff read of a calendar month's cost beside the monthly ceiling the owner already decided (OD-W2-12: $50, monitored, never a hard stop).
   - **FIX-INT-006**, Intelligence: a staff read of the agreement between the AI prediction and the human review for one exact AI version set, as counts under the minimum group size (OD-W9-15), so every figure stays withheld until the owner names that size.

## Options considered

- **Chosen:** two small rows in the owning domains, each one read.
- **Not chosen:** reading the telemetry backend from the Management client (client state and telemetry are not authoritative, Constitution core rules; no staff authorization or audit on it); folding both reads into FIX-MGMT-007 (a client row may not change two domains).

## Consequences (engineering reading, marked as such)

- The catalog grows from 258 to 260 rows, Wave 9 from 20 to 22. Both rows are unnumbered ("before 14"), so no other row is renumbered, and FIX-MGMT-007's dependency column gains both.
- No owner value is invented. The ceiling is the decided OD-W2-12 figure and stays monitored only: no call is refused for cost. The minimum group size stays undecided (`null`), so the agreement read answers `WITHHELD` for every figure until OD-W9-15 is answered.
- "Agreement" is the plain comparison the stored record allows: the prediction's outcome code equals the human review's outcome code, among evaluations that have a review stage. The technician stage carries no coded finding (G-INT-004-5), so it is reported as a count of evaluations with that stage, not as agreement.

## Counsel status

Not required for the reads themselves. The evaluation records stay under OD-W9-14 (consenting homeowners only); the aggregate returns no person, no case and no record id.
