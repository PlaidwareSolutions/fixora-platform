# Owner Decision 2026-12-31: A Blocked Person May Still Get an Entry in a Campaign's List

| Record | |
| --- | --- |
| Date | 2026-12-31 |
| Decided by | A part-owner |
| How reached | Asked in plain words in the project chat; the part-owner sent the answer offered, the recommended option |
| Applies to | Every environment, Production included |
| Related | G-VS-011-2 and deviation L2 (`docs/implementation/FIX-VS-011-plan.md`, section 5); G-GROW-005-1 (`docs/execution/wave-9/founder-decisions-needed.md`) |

## Question

The requirement FIX-VS-011 says that in a campaign "only the eligible ones get a send request". Growth, which builds the list of a campaign, does not read Engagement's suppression list. So a person on that list can still get an entry and a send request. Engagement then checks again, right before the delivery, and refuses it. May that stay?

## Decision

The part-owner's words:

> For FIX-VS-011 I accept: in a campaign, a blocked person may still get an entry in our list, as long as no message reaches them. This counts for the live site too.

## Options considered

- **Accept it as built (chosen, recommended).** The check at the delivery is the one that decides.
- **Growth reads the suppression list as well.** An earlier refusal and a cleaner count of the run, not a safer outcome: nothing is delivered either way. It needs a new read between two domains and one more check that can fail.

## Consequences (engineering's reading)

- "A blocked person" is a person on Engagement's suppression list. "An entry in our list" is the recipient record of the campaign and its send request.
- **The deviation stays a deviation.** The product does not do what that sentence of the requirement says, and the records go on naming it. It is accepted now, and no longer stands in the way of FIX-VS-011.
- **The condition is part of the answer:** no message reaches the person. The check at the delivery must stay as it is. A change that weakens it, or a send path without it, is not covered and is asked again.
- Growth itself still leaves out a person without marketing consent, or with marketing messages switched off, when it asks for a send. That does not change.

## What this does not decide

- Whether a campaign may reach real people (OD-W9-03, OD-W9-22). Promotional delivery stays off everywhere, except for the test settings of one run on Staging.
- Email and its unsubscribe link (G-VS-011-8).
- Any check of the Staging run: a person still has to do it.

## Counsel status

Not asked. It changes no customer wording and sends nobody a message. What counsel is asked about campaigns (OD-W9-22) stays open.
