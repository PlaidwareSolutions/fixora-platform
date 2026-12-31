# G-PROD-006-5 - Implementation Record (monitoring of incoming payment reports)

**Review tier: HIGH** (the payment provider's webhook path). Test money only: no environment composes a provider today.
**No** migration, table, permission, route, screen or provider call. FIX-PROD-006 stays IN PROGRESS.

## 1. What is built

Two records on the list of failed jobs that staff read in the Operations app. The worker's README ("monitoring of
incoming payment reports") has the table of job types, codes, and when each opens and closes.

## 2. Decisions

| ID | Decision | Why |
| --- | --- | --- |
| D-1 | The first record compares Fixora's own records only: the calls the provider accepted and the receipts of verified reports | Nothing that is sent from outside can open or close it |
| D-2 | Only calls whose report the endpoint subscribes to are waited for: hold, new hold, freed hold, charge, refund, payout (`STRIPE_REPORT_OF_OPERATION`, checked by the compiler against the subscribed types of ADR-0021 SC-6) | No false alarm for a call that nothing reports. A raised hold is left out: it is withheld and its report was not seen in the sandbox. So is a release that found the hold already ended |
| D-3 | A report counts from the start of a call, not from its answer | A report can come before the answer |
| D-4 | Only calls inside the 30 days that receipts are kept, read from the retention registry. An open record closes by an accepted report, never by time | An older receipt may be deleted, so nothing can be said |
| D-5 | The second record opens at the first correctly signed report that is refused because of its content | Only the holder of the webhook secret can sign, so no number has to be chosen |
| D-6 | It closes only once a report was accepted after the last refusal **and** no refusal came for 3 days | The provider sends a refused report again for up to 3 days (`docs/runbooks/payment-webhook-resend.md`). While refused and accepted reports alternate, the record stays open, and its last time shows that refusals go on |
| D-7 | One row per record, written by an upsert | Many reports, two workers or two API instances make one record |
| D-8 | A report without a valid signature is counted (`payment_provider.reports_refused`) and causes no statement | Anybody can send one |
| D-9 | The answer of the webhook route never changes and never waits for the record | The record is a notice, not part of the report |
| D-10 | No body, header, address, id or type of a refused report is stored or logged | |

## 3. The setting

`PAYMENT_REPORT_WAIT_MINUTES` of `fixora-worker`: whole minutes, 10 to 4320 (3 days). Ten minutes are two runs of the job.
Unset it is 60, **a demo value for the owner to decide with the other alert values (OD-W11-22)**. No manifest sets it.

## 4. Tests

- `apps/worker/src/payment-report-arrival.integration.test.ts` (25, PostgreSQL) and `.test.ts` (4: the setting, the composition).
- `apps/api/src/composition/refused-reports.integration.test.ts` (5: real pipeline, the Stripe verifier, PostgreSQL, two instances).
- `platform/payments-stripe/src/reported-operations.test.ts` (2).
- **Not run in one piece:** the API and the worker process together. The worker with a provider would call the provider.
  Both suites use the same database functions and the same record names.
- **Broken by hand, each failed a test and was restored:** the answer's time instead of the start; no window; a release
  that changed nothing waited for; an expired receipt counted; closed when no call is left; no quiet time; closed without
  a later report; a pending refund or payout not waited for; an answer that was read not waited for; the wait counted from
  the start; a record for an unsigned report; the answer waiting for the record.
