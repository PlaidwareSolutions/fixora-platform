# FIX-DIAG-013: record of the label trial

**Status: not run.** The command fills the two places below; a person fills the rest. Nothing here is a verdict: how good is good enough for real people is the owner's later decision (OD-W12-10).

## What it is

- One question: how does the reader read the 14 drawn labels of `apps/api/label-set/`, field by field?
- `pnpm --filter @fixora/api trial:label-set` is a rehearsal with a scripted provider. A paid run needs `--pay first` or `--pay second`, and `--i-saw-the-2-dollar-limit-at-the-provider`. Each run works once, and is written into its place below before its first call.
- One run is 14 calls at most, one after the other and none repeated, with a limit of 1 US dollar. The next label is not sent when the most it can cost no longer fits under the limit. The most is counted with 12,000 tokens in. That number is our own assumption: the provider is not told it and does not hold it. So the real number is compared after each call, and the run stops when one is above it.
- The limit of 2 US dollars for both runs together also rests on the limit set at the provider. Without that one no paid run starts. **That limit counts by the calendar month, so both runs belong in one month** (UTC); the command refuses a second run in another month. The first possible day is in January 2027.
- Only one paid run goes at a time. Its result is written below before the database is removed.
- It runs on one person's own computer, against a database that exists for the run only.

## The approval

| What | Value |
| --- | --- |
| The owner's yes, word for word | to be filled in |
| Day | to be filled in |
| The key's own workspace has a limit of 2 US dollars, seen at the provider on | to be filled in |

The command refuses a paid run while one of these is open.

## When box 7 is met

- All 14 labels were sent, and each has an answer or a named failure (TIMEOUT, MALFORMED or PROVIDER). How good the answers are does not matter for the box.
- Every type and every condition of the set has at least one answer. One that only failed is **not measured**, and the box stays open.
- The run stops early after two calls in a row that ended with PROVIDER (the provider did not take them): that is a wrong key or setting. TIMEOUT and MALFORMED are results and never stop it.

## First run

<!-- first-run:start -->

Not run.

<!-- first-run:end -->

## Second run

Only if the first one stopped early (its line "Complete" says NO, or it was never finished), and only in the same calendar month. A complete run is not repeated, also when box 7 is not met: that needs a new yes from the owner. Both runs stay in this record.

<!-- second-run:start -->

Not run.

<!-- second-run:end -->

## How to read the table

| Word | Meaning |
| --- | --- |
| RIGHT, RIGHTLY_EMPTY | the printed value; or nothing, where nothing can be read |
| RIGHT_UNSURE | the printed value, and the person is told to look twice |
| WRONG_CLEAR, INVENTED_CLEAR | the harmful ones: a false value, and the person is not told to look twice |
| WRONG_UNSURE, INVENTED_UNSURE | a false value, and the person is told to look twice |
| MISSED | nothing, where a value can be read |
| FAILED | the read failed, so there is no answer to judge; the column "Call" says how |

## What it does not show

- The labels are drawn. Labels in real homes are harder.
- No label in the set is turned sideways, although section 4 of the plan asks for one. Not measured.
- An AI does not answer the same every time. One run shows how these labels were read once.

## After the run

| Step | Done |
| --- | --- |
| The key was deleted at the provider | to be filled in |
| The cost at the provider was compared with the table | to be filled in |
