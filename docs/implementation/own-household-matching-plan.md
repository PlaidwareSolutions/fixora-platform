# A technician and a job of their own household - plan and implementation record

**Work item:** an engineering rule of independence for matching; not a catalog row, no `**Status:**` to set. Review tier **HIGH** (authorization).
**Decision rule:** the recommended option, taken under the part-owner's standing instruction. No founder, legal or commercial value is set. OD-SVC-005-01 is not answered by this and stays open.
**Authority:** OD-SVC-003-04 (what "independent of the job" excludes); specification `docs/04-domains/05-marketplace-fulfillment.md` section 6, invariants 1, 4 and 6; ADR-0011 S2, S3, S6, P1, P2.

## Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the rule lives | in the one eligibility assembly (`createCandidatePool`), as a seventh block `OWN_HOUSEHOLD` | a check in each command (one could be forgotten) |
| D-2 | The facts | Supply's `technicianAffiliation` and Customer & Identity's `getPropertyAccess`, the reads Service Execution makes for the same rule | a new query, or a copy of memberships in Fulfillment |
| D-3 | Unreadable | the assessment rejects in every mode; each command answers as it does for a source that is down, and an assignment, acceptance or new visit with `FULFILLMENT_PORT_UNAVAILABLE` | "not eligible" (it says nothing about the technician); a pass |
| D-4 | The technician's answer | the block is named `POLICY` for the technician's own commands | the block's own name |
| D-5 | Order | asked last, and only of a technician who is eligible otherwise | two more reads for every candidate |
| D-6 | An assignment made before | stays; a new visit is refused and staff can take the request over | ending it automatically |

## Tests

- `own-household.integration.test.ts` (PostgreSQL, the real commands): passed over, not offered, not assignable, cannot accept, cannot plan a visit, for both kinds of party; each source down; a live offer stays. 20 of its 21 tests fail on the code before this change; the other one is the unaffected technician.
- `apps/worker/src/fulfillment-ports.integration.test.ts`: the real rows of Customer & Identity on a decision pool of one connection (owner, member, a home no longer held, an unreadable table).
- `apps/api/src/composition/fulfillment.test.ts`: the shared composition over fake providers.
