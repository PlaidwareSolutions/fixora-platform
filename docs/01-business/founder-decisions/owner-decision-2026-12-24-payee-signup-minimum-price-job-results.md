# Owner Decision 2026-12-24: Contractor Bank Sign-up, Minimum Job Price and Job Results

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | Question cards, each with its options, an example and a recommended option. The recommended option was chosen on each |
| Related | OD-W6-21 and OD-W6-05 (`docs/execution/wave-6/founder-decisions-needed.md`); OD-SVC-002-02 and OD-SVC-002-03 (`docs/execution/wave-5/founder-decisions-needed.md`); ADR-0021; `owner-decision-2026-12-01-payment-provider-and-platform-fee.md`; `owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md` |

## Decision

1. **OD-W6-21, option B: contractors start their bank sign-up from the contractor app, before any real payout.** They enter their bank details on Stripe's own page. Fixora never holds the numbers.
2. **OD-W6-05, the minimum job price: a quote below the minimum is blocked.** The contractor sees why and has to change the price. The amount is not decided.
3. **OD-SVC-002-02, the job results: resolved; resolved, but needs a check-up; not resolved.** The technician chooses the result and leaves a note for the homeowner.

## Options considered

1. Bank sign-up: from the contractor app, or a link that staff start (today's way). Chosen: the contractor app.
2. Minimum price: block the quote, raise it to the minimum, only warn, or no minimum. Chosen: block the quote.
3. Who chooses the result: the technician, the homeowner, or Fixora staff. Chosen: the technician.

## Consequences (engineering reading)

- **Nothing is built by this record.** Each item needs a requirement of its own, added to the catalog and a wave.
- **Bank sign-up.** Staff keep starting the sign-up until the screen exists. Whether Stripe's status also replaces the manual payment confirmation in Supply (option C) stays open.
- **Minimum price.** With no approved amount, no minimum applies. The rule can be built and tested with a test value only.
- **Job results.** Working codes: `RESOLVED`, `RESOLVED_CHECK_UP_ADVISED`, `NOT_RESOLVED`. Today only a staff command records a result, at the homeowner's instruction, and no route reaches it. A technician recording it is a change to Service Execution, so it needs a specification amendment. Until then recording a result keeps refusing with `SERVICE_OUTCOME_CODES_UNCONFIGURED`.
- **Check-up booking.** Showing the note is the first step. Booking the check-up from it is later work, and a check-up is a new job, never an automatic charge.

## Still open

| Item | Owner | When |
| --- | --- | --- |
| The amount of the minimum job price, and whether it differs by trade or market | Owner | Before live money |
| What a "not resolved" job means for the payment (with OD-W6-06) | Owner | Before live money |
| Option C of OD-W6-21 | Owner | Before real payouts |

## Counsel status

None needed for these choices. The merchant-of-record and refund questions already with counsel are unchanged.
