# Owner Decision 2026-11-29: A Pull Request Marks Its Own Requirement DONE

| Record | |
| --- | --- |
| Date | 2026-11-29 (UTC) |
| Decided by | The owner, in chat with the engineering lead, answering three proposals with one reply: "yes to all three, go ahead" |
| How reached | The lead reported that merging, not building, had become the bottleneck and offered three changes; this record covers the first. The other two are not recorded here |
| Related | `CLAUDE.md` (Process); Operating Manual section 24; `docs/00-governance/claude-led-engineering-operating-model.md` sections 2, 5, 7, 8 and 9; Appendix G of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`; the design and implementation record `docs/implementation/done-in-completing-pr-plan.md` |

## Decision

1. **A pull request may mark its own requirement DONE.** The proposal, as put to the owner: "Let a pull request mark its own requirement DONE, instead of a separate reconciliation after merge. Removes the 'everything fails until reconciled' window and one CI cycle per requirement. Changes your governance rule that DONE is only set after merge". The owner's answer: "yes to all three, go ahead".

## Options considered

- **Chosen:** the proposal quoted above, as worded to the owner.
- **Not chosen:** keep the separate post-merge reconciliation (the rule since 2026-10-31, batched and tool-assisted since 2026-11-01).

## Consequences (engineering reading, marked as such)

- The rule "DONE there means merged to `main`" stands: a requirement is DONE on `main` exactly when the pull request that completes it merges. The rule "a feature branch never marks itself DONE" is replaced, for the pull request that completes its requirement, by the procedure of Operating Manual section 24, "Completing pull request". A branch that does not complete its requirement still never marks it DONE.
- The tooling checks the commit it is given rather than comparing with `main`, so no pull request fails because another one merged. The merge commit and merge date are derived from git history, never hand-written; the ledger row names the pull request that merges to `main` (the batch pull request when there is one) and the day the row was written (never after the merge). Which narrative parts of the report each completing pull request edits is not part of the decision: the default (daily batched refresh) is the lead's, pending the owner's answer to plan question Q1.
- What guards against a false DONE, the finding codes that change, and the procedure are in `docs/implementation/done-in-completing-pr-plan.md`.
- This decision changes governance documents, so the pull request that applies it carries the `needs-owner` label and is merged by the owner. The decision takes effect at that merge.

## Follow-ups

- The design choices the lead could not settle under this decision are listed as questions in the plan (section 5): whether the narrative cells may be refreshed once a day instead of in every completing pull request (until answered, none is dropped); the wording of the progress site's masthead and Live activity; an exception for a requirement that is genuinely documents only. Owner: the owner. Needed: before or at the merge of the pull request that applies this decision.

## Counsel status

Not required: an internal engineering process decision with no legal, tax or insurance content.
