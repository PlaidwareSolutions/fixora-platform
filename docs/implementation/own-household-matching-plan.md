# A technician and a job of their own household - plan and implementation record

**Work item:** an engineering rule of independence for matching; not a catalog row, no `**Status:**` to set. Review tier **HIGH** (authorization).
**Decision rule:** the recommended option, taken under the part-owner's standing instruction. No founder, legal or commercial value is set. OD-SVC-005-01 is not answered by this and stays open.
**Authority:** OD-SVC-003-04 (the same meaning of "independent"; that decision is about the staff person who closes a stranded job); specification `docs/04-domains/05-marketplace-fulfillment.md` section 6, invariants 1, 4 and 6; ADR-0011 S2, S3, S6, P1, P2.

## Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the rule lives | in the one eligibility assembly (`createCandidatePool`), as a seventh block `OWN_HOUSEHOLD` | a check in each command (one could be forgotten) |
| D-2 | The facts | the user of the technician row, which Supply's `technicianMatchingFacts` now carries, and Customer & Identity's `getPropertyAccess`, the read Service Execution makes for the same meaning | a new query, or a copy of memberships in Fulfillment |
| D-3 | Unreadable | the assessment rejects in every mode; each command answers as it does for a source that is down, and an assignment, acceptance or new visit with `FULFILLMENT_PORT_UNAVAILABLE` | "not eligible" (it says nothing about the technician); a pass |
| D-4 | The technician's answer | the block is named `POLICY` for the technician's own commands | the block's own name |
| D-5 | Order | asked last, and only of a technician who is eligible otherwise | one more read for every candidate |
| D-6 | An assignment made before | stays; a new visit is refused and staff can take the request over | ending it automatically |
| D-7 | A technician who becomes a party after the assignment | the refused new visit leaves `ASSIGNED_TECHNICIAN_UNAVAILABLE` / `TECHNICIAN_OWN_HOUSEHOLD` in a transaction of its own (the decision pool), once for each assignment; the dispatch list reads it as for a suspension | a new list or state; a scan of all assignments (older ones appear with their next refusal) |
| D-8 | Moving an agreed visit | the assembly is asked for the availability only and never answers "eligible" in that mode | the household read, which would hold up an agreed visit while it is down |
| D-9 | Data class | `fulfillment_decisions` stays `INTERNAL` here: the class is written in the table's comment and a test holds the two equal, so `CONFIDENTIAL` needs a migration. Proposed as a follow-up; what an account deletion does to the rows stays OD-FUL-RET-01 | a change of the registry alone |
| D-10 | Data class, follow-up (2026-12-28; recommended option taken under the part-owner's standing instruction) | migration `0165` (a provisional number) names `fulfillment_decisions` `CONFIDENTIAL`, and the retention registry with it. The comment only: no right, row or retention rule changes; OD-FUL-RET-01 stays open | leaving D-9 as it was |
| D-11 | A record written while the request is taken over | the dispatch view counts `ASSIGNED_TECHNICIAN_UNAVAILABLE` only while the assignment it is about is live, as the list does. Known limit: when a takeover and a new assignment of the same technician both commit while the record is being written, it counts for the new assignment; staff see a flag with no problem behind it until the job is reassigned, and nothing is blocked | a lock in the second transaction: the refused command's transaction is still open and waits for it |

## Tests

- `own-household.integration.test.ts` (PostgreSQL, the real commands): passed over, not offered, not assignable, cannot accept, cannot plan a visit, for both kinds of party; each source down; a live offer stays. It also covers the record for staff: listed with the reason, once under simultaneous tries, gone after the takeover, a takeover that commits first, a record that cannot be written, and an agreed visit that is moved while the check is down.
- `apps/worker/src/fulfillment-ports.integration.test.ts`: the real rows of Customer & Identity on a decision pool of one connection (owner, member, a home no longer held, an unreadable table).
- `apps/api/src/composition/fulfillment.test.ts`: the shared composition over fake providers.
