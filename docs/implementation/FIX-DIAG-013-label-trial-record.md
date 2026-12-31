# FIX-DIAG-013: record of the label trial

**Status: not run.** The command fills the two places below; a person fills the rest. Nothing here is a verdict: how good is good enough for real people is the owner's later decision (OD-W12-10).

## What it is

- One question: how does the reader read the 14 drawn labels of `apps/api/label-set/`, field by field?
- `pnpm --filter @fixora/api trial:label-set` is a rehearsal with a scripted provider. A paid run needs `--pay first` or `--pay second`. Each word works once.
- One run is 14 calls at most, one after the other and none repeated, with a limit of 1 US dollar. The next label is not sent when the most it can cost no longer fits under the limit.
- It runs on one person's own computer, against a database that exists for the run only.

## The approval

| What | Value |
| --- | --- |
| The owner's yes, word for word | to be filled in |
| Day | to be filled in |

## First run

<!-- first-run:start -->

Not run.

<!-- first-run:end -->

## Second run

Only if the first one stopped early. Both stay in this record.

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
| FAILED | the read failed, so there is no answer to judge |

## What it does not show

- The labels are drawn. Labels in real homes are harder.
- No label in the set is turned sideways, although section 4 of the plan asks for one. Not measured.
- An AI does not answer the same every time. One run shows how these labels were read once.

## After the run

| Step | Done |
| --- | --- |
| The key was deleted at the provider | to be filled in |
| The cost at the provider was compared with the table | to be filled in |
