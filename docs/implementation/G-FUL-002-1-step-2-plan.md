# G-FUL-002-1, step 2: the fact "work had started" is kept

Status: plan written before the code. Risk tier: HIGH (it protects payment for work that was done).
Source: `docs/implementation/G-FUL-002-1-staff-cancellation-proposal.md` (pull request #980), section "Order of work", step 2, and founder direction 3 of 2026-12-28 (payment for authorized work and materials is protected).

## The problem in plain words

A work order says that work has started only through its state. When staff close it after the visit was ended, the state becomes `CANCELLED`, and the answer to "had the technician started?" is gone from the place where the other domains can read it. A later step that frees the money hold of a cancelled job could then free the hold of a job where work was done.

## What is built

1. **One new column, `service.work_orders.work_start`**, with three values: `NOT_STARTED`, `STARTED`, `NOT_KNOWN`. Service Execution owns it.
2. **The database keeps it.** A trigger sets `STARTED` when the state becomes `IN_PROGRESS` or any state that only follows it. It never goes back. No command writes it.
3. **`GetApprovedScopeVersion` answers it** as `workStart`, and the API hands it to Commerce's port. It reaches no client.

## Decisions

- **D-1. A migration is needed.** The fact is stored nowhere that a domain may read: after the close only the audit trail and the event stream hold it, and neither is a source for a decision about money. Number `0163`, provisional: the last on `main` is `0162`, and the runner allows no gap. #1036 (open) has the same number: whichever is merged second takes the next one. #910 (`0159`) and #911 (`0161`) need new numbers in any case.
- **D-2. A trigger, not the command.** During a release the old program runs for a while against the new column. If the command wrote it, a start in those minutes would be lost without a trace. The trigger also makes a wrong write impossible: a value that a statement supplies is ignored.
- **D-3. "Not known" is an answer.** Older rows: a state that only follows the start is `STARTED`. A cancelled row with a task, a part or a scope change is `STARTED`, because these can be recorded only after the start. Any other cancelled row is `NOT_KNOWN`. All other rows are `NOT_STARTED`. Nothing is guessed.
- **D-4. The safe reading.** Whoever decides about money treats everything except `NOT_STARTED` as started, an unreadable value included. This is written on the port.
- **D-5. No start time.** The audit row and the `WORK_STARTED` event have it, and no reader needs it.
- **D-6. No behaviour changes.** Commerce refuses and allows exactly what it did before. No hold, charge, refund or fee is touched. No route, event, permission or screen changes.

## Data that changes

The migration adds one column with a default and fills it once for the existing rows. It changes no state, version or time. Going back to the previous program needs no database change: the old program does not read the column.

## Tests

- Every state, set directly, gives the right value, and the list in the database equals the one derived from the transition table.
- The value survives each way into `CANCELLED`, is `NOT_STARTED` for a job that was cancelled before the start, and cannot be written by hand.
- The rows that existed before the migration get the values of D-3 (the migration statement is run on prepared rows).
- The read answers all three values, and the API hands them to Commerce unchanged.

## Not built here

Ending a visit after the start is step 3. Freeing a hold is step 5 (#910 and #912 stay unmerged), and it must use this fact.
