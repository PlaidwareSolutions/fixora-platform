# Owner Decision 2026-12-02: A Technician Screen Records a Work Task (Gap G-P2a-1)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The owner, choosing an option on a decision card in the project chat |
| How reached | The verification lane's FIX-VS-005 Part 2a work found gap G-P2a-1 (`docs/implementation/FIX-VS-005-plan.md` section 10.4): the route `recordWorkTask` exists, but no technician-app screen calls it |
| Related | `docs/requirements/wave-5/FIX-TECH-022.md`; `docs/execution/wave-5/execution-sequence.md`; `docs/06-build/master-requirements-catalog.md` section 4 |

## Decision

1. **Add a new requirement row** for a small technician screen that records a work task, so the verification journey covers it. The option as put to the owner: "A small technician screen gets planned and built in a lane, and the verification proof covers it." This was the recommended option.

## Options considered

- **Chosen:** add a new requirement row (FIX-TECH-022).
- **Not chosen:** record tasks in Operations (no new screen; staff record the task and the proof notes the workaround).
- **Not chosen:** defer past launch (logged as a known gap; the journey skips this step).

## Consequences (engineering reading, marked as such)

- FIX-TECH-022 is added to Wave 5 as sequence 22; FIX-VS-005 and FIX-VS-006 move to 23 and 24, and FIX-VS-005's dependency column gains FIX-TECH-022. The catalog grows from 255 to 256 rows, Wave 5 from 23 to 24.
- No lane owns `apps/technician` at the time of the decision, so the verification lane plans and builds it.
- FIX-VS-005 and FIX-VS-006 Part 2b record the task on the new screen once it is DONE.

## Counsel status

Not required: a product scope decision with no legal, tax or insurance content.
