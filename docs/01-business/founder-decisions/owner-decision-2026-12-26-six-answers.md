# Owner Decision 2026-12-26: Six Answers (Staging Test, Incidents, Prices, Cancelling, Support)

| Record | |
| --- | --- |
| Date | 2026-12-26 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | Six questions in one message, each with a suggestion. The part-owner answered each in a few words, quoted below |
| Related | OD-0010-1 (`docs/adr/ADR-0010-policy-engine-semantics.md`); OD-RISK-007-02 and G-OPS-004-9 (incidents); OD-W6-05 and OD-W6-06 (FD-12); FD-15 and OD-W11-09 |

**Answers 3, 4 and 6 set no value.** No amount, no hours and no supplier was named.

## Decision

| # | Question | Answer, as given | What it decides |
| --- | --- | --- | --- |
| 1 | In the Staging test, may one person do both staff steps? On the test site only; the live site still needs two people | "yes" | Yes, on the test site only. Neither the question nor the answer names the two steps (see the engineering reading below) |
| 2 | Should an injury or safety incident alert staff right away and open an urgent case? | "yes" | It should do both, for an injury or safety incident. The question did not cover other incidents, such as property damage, theft or loss (see the engineering reading below) |
| 3 | What is the lowest price for a job, in dollars? | "just put a place holder" | **No amount.** A marked placeholder may stand in |
| 4 | Should a job too small to cover the card fee be blocked, so nobody loses money? | "put it on a place holder" | **Not a final yes.** A marked placeholder may stand in |
| 5 | Is cancelling free until the technician is on the way? | "yea i agree.. the payment should be on hold" | Yes. The payment is on hold until then. **No fee was named** for a later cancellation |
| 6 | Who answers customers at the start, and when? | "thinking about" an AI agent that answers first, trained on everything; the hours come later; a demo placeholder for now | **Nothing. This is an idea, not a decision.** A demo placeholder may be shown |

## Not decided

- **Incidents:** a severity scale, who closes an incident and with which reasons, the link to a claim, who owns an incident, response times, and any alert outside the staff screens.
- **Prices:** the lowest price, how "too small for the card fee" is worked out, and any difference by trade or market.
- **Cancelling:** what a homeowner pays once the technician is on the way, who may cancel then, and the refund rules.
- **Support:** who answers, in which hours, by which channel, and whether an AI agent does.

## Consequences (engineering reading)

This section is engineering's reading, not the part-owner's words.

- **Nothing is built by this record.**
- **Answer 1.** Recorded are only the question and the "yes" above. **Engineering's reading, not confirmed by the part-owner:** it is about the Wave 5 Staging run, where one person may sign in with both staff test logins in turn. This is the narrower reading, and **the server's rule does not change:** a step that needs two staff identities still needs two, on Staging and in Production. ADR-0010 is not amended and nothing is built. (Corrected the same day; the first text read the answer as a change to that rule.)
- **Answer 2.** It is built as G-OPS-004-9 (`docs/implementation/G-OPS-004-9-plan.md`). **Every recorded incident opens a `SAFETY` case, also property damage, theft or loss. That is engineering's reading:** the question covered only "an injury or safety incident". Nothing in the system says which reasons are about safety, and sorting them by guess could hide an injury. That every one of them is also treated as urgent is the same reading. "Right away" means on the staff screens: a case, before all others in its queue and marked urgent, and a notice on the staff home (`docs/implementation/G-OPS-004-10-plan.md`). Fixora has no approved email, text message or on-call page for staff (G-OPS-004-10).
- **Answers 3, 4 and 6.** A placeholder is marked as one wherever it is shown. It works outside Production only, is refused in Production, and never becomes an approved value. **Engineering proposal, not decided:** in Production a missing lowest price should refuse, not let through. It does not override the decision of 2026-12-24 (OD-W6-05), which stands: with no approved amount, no minimum applies.
- **Answer 5.** It fits the decision of 2026-12-24: the card is held, and a cancelled job frees the whole hold with nothing charged. What follows once the technician is on the way stays as it is today, without a fee.

## Counsel status

Not asked. OD-W6-06 (cancelling) is the founder's with counsel, so its wording and the later fee wait for counsel before real customers. An AI agent that answers customers needs its own decision and counsel's review.
