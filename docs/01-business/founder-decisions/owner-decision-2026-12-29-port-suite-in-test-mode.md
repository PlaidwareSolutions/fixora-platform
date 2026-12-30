# Owner Decision 2026-12-29: When the Payment Adapter Has Passed the Port Suite in Test Mode

| Record | |
| --- | --- |
| Date | 2026-12-29 (local time; 2026-12-30 UTC) |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | Asked in plain words, with the exact answer to send if they agreed. They sent it |
| Applies to | Test money only |
| Related | FIX-COM-006, acceptance criterion 4; `docs/implementation/FIX-COM-006-plan.md`, P2-10 (third run, 2026-12-29); G-HO-013-H5-2 and G-COM-005-11 (`docs/execution/wave-6/founder-decisions-needed.md`) |

## Question

FIX-COM-006 is finished when "the adapter passes the same port suite as the fake in test mode". The suite has 131 cases. In the newest run, the third of 2026-12-29, none failed, and six could not be reached, because Stripe's test mode cannot give them on this account. The independent review ruled that the criterion as worded is therefore not met. It needs either the six cases, or a decision that changes the criterion.

## Wording of the criterion

> The adapter passes every case of the port suite that Stripe's test mode can give on this account, with 0 failed. Exceptions: the five outcomes of `adjustAuthorization` (raises are withheld in every environment, G-HO-013-H5-2) and `capture: DECLINED` (G-COM-005-11). Both stay open and block live keys. Cases staged by us are counted apart.

The second half of the criterion, that live keys are refused in Development and Staging, does not change.

## What the newest run showed

The second run, of the 123 cases the suite had before a new card hold could take the place of an earlier one, ended in the same way: 117 passed, 0 failed, and the same six not reached.

| Result | Cases |
| --- | ---: |
| Stripe's own answer | 56 |
| Stripe's own refusal of a request to which the run added an unknown field | 10 |
| The connection failed on our side, on purpose | 27 |
| A real Stripe answer changed on our side; Stripe did not send that outcome | 31 |
| The suite's own table | 1 |
| Failed | 0 |
| Not reached | 6 |

## Options

- **A. Take the proposed wording.** FIX-COM-006 can be completed. The two gaps stay open under their own numbers and must be closed before live keys.
- **B. Keep the criterion as it is.** FIX-COM-006 stays IN PROGRESS until Stripe switches raises on for the account and a way is found to have a charge refused after its hold.

## Decision

**FIX-COM-006 is closed for test money only, with the six cases as named exceptions.** The owner's words: "yes, close COM-006 with the six named exceptions, test money only".

What they were told before they answered: the newest test run had 131 cases and none failed; six could not be triggered in Stripe's test mode and stay listed as exceptions; real payments stay locked.

What they were not shown when they answered: the exact wording of the criterion above, options A and B, and the table of the run. These are engineering's. So they had not been told that 31 of the 125 passes are answers changed on our side, 27 are connections cut on our side and 10 are refusals we provoked. Engineering reads the answer as option A.

## What follows (engineering reading)

- The fourth acceptance criterion of FIX-COM-006 has the wording above, and FIX-COM-006 is complete for test money.
- The six cases are the list `platform/payments-stripe/src/unproven-cases.json`. While one is on it, no live key is taken and Production may select no payment provider.
- Going live without one of them proven needs a reviewed change of that rule with its own decision record.

## Not decided here

- Whether raises are switched on, and any use of real money.

## Counsel status

Not needed. It changes no customer wording, price or fee.
