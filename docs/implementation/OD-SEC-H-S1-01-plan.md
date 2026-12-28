# OD-SEC-H-S1-01: the issuer of an organization invitation does not accept it

**Decision that binds:** founder round 12, 2026-11-10 (`docs/execution/wave-3/founder-decisions-needed.md`, section 6e): refuse self-acceptance, enforced in the invitation command.
**Review tier:** HIGH (authorization). No migration, route, event, permission or error code changes; one line of text on the two screens that show a new link (D-6).

## Plan

| # | Point | Decision |
|---|---|---|
| D-1 | Where | In the transaction of `AcceptOrganizationInvitation`, on the locked invitation row (`organization-transitions.ts`). The issuer is fixed on that row, so no other command can change the answer |
| D-2 | Who | Every issuer, not only staff. The decision names staff; a company administrator is normally refused earlier, because they already belong to the company |
| D-3 | Answer | The existing refusal of an unusable link, so the contract is unchanged. The check for an existing membership comes first, so a member still reads that they already belong |
| D-4 | Effect | Nothing is written. The invitation stays open for the person it is meant for, until its recorded expiry (OD-W3-08, 7 days) |
| D-5 | Audit marker | None: with the refusal, no relationship accepted by its own creator comes into being. The household variant stays recorded for when household invitations ship |
| D-6 | The screens | Where the contractor app and the operations app show a new link, one line says that the person who made it cannot use it. The refusal itself keeps its wording |

## Tests

`organization.integration.test.ts` (Customer & Identity, real PostgreSQL): the issuer is refused for each role, nothing is written, the invitation stays open and the invited person then accepts; a member who issued it still reads that they already belong; an administrator who was removed cannot come back with a link they issued before. `apps/api/src/organization.integration.test.ts`: over HTTP the answer equals that of an unusable link. With the rule removed the first test fails.
