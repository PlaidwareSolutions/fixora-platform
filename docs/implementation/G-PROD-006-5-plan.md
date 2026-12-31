# G-PROD-006-5 - Implementation Record (monitoring of incoming payment reports)

**Review tier: HIGH** (the payment provider's webhook path). Test money only: no environment composes a provider today.
Migration `0200` adds two nullable columns. **No** table, permission, route, screen or provider call. FIX-PROD-006 stays IN PROGRESS.

## 1. What is built

Two records on the list of failed jobs that staff read in the Operations app. The worker's README ("monitoring of
incoming payment reports") has the table of job types, codes, and when each opens and closes.

## 2. Decisions

| ID | Decision | Why |
| --- | --- | --- |
| D-1 | The first record compares Fixora's own records only: the calls the provider accepted and the receipts of verified reports | Nothing that is sent from outside can open or close it |
| D-2 | Only calls whose report the endpoint subscribes to are waited for: hold, new hold, freed hold, charge, refund, payout (`STRIPE_REPORT_OF_OPERATION`, checked by the compiler against the subscribed types of ADR-0021 SC-6) | No false alarm for a call that nothing reports. A raised hold is left out: it is withheld and its report was not seen in the sandbox. So is a release that found the hold already ended |
| D-3 | A report counts from the claim of a call, not from its answer. Which came first is asked of two numbers of the counter `platform.event_order_seq`, not of two times (G-COM-005-39): `payment_provider_calls.claimed_no` and `idempotency_records.accepted_no` | A report can come before the answer, and the clock of the database can be set back. Section 3 says why transactions that overlap change nothing |
| D-4 | Only calls inside the 30 days that receipts are kept, read from the retention registry. An open record closes by an accepted report, never by time | An older receipt may be deleted, so nothing can be said |
| D-5 | The second record opens at the first correctly signed report that is refused because of its content | Only the holder of the webhook secret can sign, so no number has to be chosen |
| D-6 | It closes only once no refusal came for 3 days **and** a report was accepted within the last 3 days. Both are ages; nothing asks which came first | The provider sends a refused report again for up to 3 days (`docs/runbooks/payment-webhook-resend.md`). While refused and accepted reports alternate, the record stays open, and its last time shows that refusals go on |
| D-7 | One row per record, written by an upsert | Many reports, two workers or two API instances make one record |
| D-8 | A report without a valid signature is counted (`payment_provider.reports_refused`) and causes no statement | Anybody can send one |
| D-9 | The answer of the webhook route never changes and never waits for the record | The record is a notice, not part of the report |
| D-10 | No body, header, address, id or type of a refused report is stored or logged | |

## 3. The two numbers (migration `0200`)

- **Overlap.** A number is given when a statement runs, not when it commits. The claim of a call is committed before the
  provider is asked, and a report takes its number when Fixora accepts it. So the report of a call always has the higher
  number, whatever else is under way. A report from before the claim has the lower number, also when it commits later, so
  it cannot hide the call. A report that is not committed yet when the job looks counts at the next run, 5 minutes later.
- **Rows without a number.** Rows that were there keep none. A call without one is not waited for, because its report may
  have none either: no false record. The next call has one, so reports that stay away are seen then. A report without a
  number does not count as the last one; until the next accepted report a record may be open.
- **Release.** The migration runs before the new `fixora-api` and `fixora-worker`. A payment provider is switched on only once
  every `fixora-api` runs this version, because an older one accepts reports without a number. No environment has a provider today.
- **`idempotency_records` is written by every API write.** Its column has no default, no index and no constraint, and only the
  receipt of a payment report writes it. The column of the calls gets its default in a statement of its own, so no table is written again.
- **A retry keeps the first number**, as it keeps the row. A report of another call that was accepted between the two attempts
  then counts for it; the next call shows reports that stay away.
- **What is left of the clock:** the ages. A clock that is set back makes the 60 minutes and the 3 days longer. The record of
  refused reports could close too early if a report was accepted, the clock was then set back past that moment or the clock of
  an API instance runs behind the database's, a refusal followed within that difference, and nothing came for 3 days.

## 4. The setting

`PAYMENT_REPORT_WAIT_MINUTES` of `fixora-worker`: whole minutes, 10 to 4320 (3 days). Ten minutes are two runs of the job.
Unset it is 60, **a demo value for the owner to decide with the other alert values (OD-W11-22)**. No manifest sets it.

## 5. Tests

- `apps/worker/src/payment-report-arrival.integration.test.ts` (36, PostgreSQL) and `.test.ts` (4: the setting, the composition).
- `apps/api/src/composition/refused-reports.integration.test.ts` (5: real pipeline, the Stripe verifier, PostgreSQL, two instances).
- `platform/payments-stripe/src/reported-operations.test.ts` (2).
- `platform/payments/src/calls.integration.test.ts` (the claim's number is committed when the provider is asked) and
  `platform/idempotency/src/webhook.integration.test.ts` (only payment receipts are numbered; no default, index or constraint).
- **Not run in one piece:** the API and the worker process together. The worker with a provider would call the provider.
  Both suites use the same database functions and the same record names.
- **Broken by hand, each failed a test and was restored:** the order ignored; a call without a number waited for; no window; a release
  that changed nothing waited for; an expired receipt counted; closed when nothing was accepted; no quiet time; closed without
  a recent report; any report recent; each side of exactly 3 days; every receipt numbered; an index on the receipts; the
  default given in `ADD COLUMN`; a pending refund or payout not waited for; an answer that was read not waited for; the wait counted from
  the start; a record for an unsigned report; the answer waiting for the record.
