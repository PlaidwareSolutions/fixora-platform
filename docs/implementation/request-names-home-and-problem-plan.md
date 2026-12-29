# The request names its home and its problem - plan and implementation record

**Work item:** a usability gap of the homeowner app; not a catalog row, no `**Status:**` to set. Review tier **HIGH**: one homeowner answer names the ids of two resources that hold personal data. No access rule, permission, grant or migration changes.
**Decision rule:** the recommended option, taken under the part-owner's standing instruction. No founder, legal or commercial value is set.
**Authority:** specification `docs/04-domains/05-marketplace-fulfillment.md` section 8 and the visit read model of FIX-FUL-007; `docs/03-apps/client-experience-standard.md`.

## Problem

The request page of a homeowner says that a technician is being looked for, but not for which home or which problem. With two homes, or two requests, they cannot tell the pages apart. The answer of `getServiceRequest` holds no pointer to either.

## Decisions

| # | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | What the answer names | `property_id` and `diagnostic_case_id` of the request, on the homeowner's read only (`HomeownerServiceRequestResponse`), additive. A command's answer, the technician's reads and the staff reads are unchanged | the address or the description themselves in the answer: a copy of data another domain owns, readable under the wrong permission |
| D-2 | Who gets them | exactly who could read the request before: `service-request.read` on the property of the request, held by the owner and the members of its household | a new permission or a field-level rule |
| D-3 | What the ids open | nothing by themselves. The home is read with `property.read` and the case with `diagnostic.read`, each checked by its own domain at that moment | trusting the request's read for them |
| D-4 | A part that is refused or fails | the home and the problem are read apart. What is refused is left out without a word about it; any other failure names only what is missing, with a new try, and what was read stays | hiding every failure; one read for both, where one failure takes the other away |
| D-5 | What the page shows | the address of the home, and the first question about the problem that was answered in writing, as text. The answers about safety are not repeated. Known limit: an answer to a question that is no longer asked is left out, because nothing says whether it was about safety. If the key of the question that asks for the description ever changes, an older request can show its "anything else" answer in that place. | every answer, or a link to the case only |

## Tests

- `apps/api/src/fulfillment-matrix.integration.test.ts`: over the 13 kinds of caller, only the owner and a member get the two ids. Another homeowner, a stranger, the technician and the company get neither the ids nor the home. A case of another home, named by a request, opens for nobody of this household. A person whose account was closed is refused the request and the home, and the refusal names nothing. So is a person whose household's access to the home was taken away while the account stays open, also when that person made the request.
- The key lists of the answer in `fulfillment-access`, `fulfillment-visit-read`, `visit-allowance` and `dto.test.ts` are exact, so a further field fails them.
- Homeowner app: `reported.test.ts`, `request-view.test.ts`; browser: `ho-009-tracking.spec.ts`.
