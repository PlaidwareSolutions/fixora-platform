# G-PROD-004-1: the privacy export holds no connection while the file store works

Register entry: G-PROD-004-1 in `docs/execution/wave-11/founder-decisions-needed.md` (added by pull request #798; option A decided by the lead, an engineering choice). This change covers its two rows that block live use: building the export, and the three section writers. The other rows stay as the entry says.

Risk tier: HIGH (personal data, erasure, the shared consumer runner). No migration, setting, event or API change.

## The problem

Building one export made about ten file-store calls inside one transaction that also locked the request. A store that does not answer therefore held a pooled connection and the row for up to ten limits. Each section writer held a connection for one call, and the cleanup pass for five.

## Decisions

- **D-1. Three steps.** A short transaction locks the request, moves it to `PREPARING` and reads Identity's own section. The file calls run with nothing held. A second short transaction locks the request, checks it again and marks it.
- **D-2. READY describes the stored file.** Stored files are never overwritten, so two runs may build different bundles but only the first is stored. The size recorded is read back from the store after the write. No checksum is recorded today. The row lock lets one run mark the request; the other changes nothing.
- **D-3. Erasure wins at every point.** Both the last transaction of the build and the transaction that records a section ask again whether the export is open and its person not erased. If not, the files are removed at once, outside a transaction. A removal that fails is left to the cleanup pass, which visits these requests again for 30 days.
- **D-4. The run's own end reaches the calls.** Each call is bounded by the storage limit and by the run (a stop, or the job's run limit). A call cut short this way is reported as `interrupted`, not as an error. An overdue request still fails.
- **D-5. One optional step in the consumer runner.** `EventConsumer.around` runs around the consumer's transaction. A consumer without it gets the same one transaction with the same statements. A failure in the step is an ordinary failed attempt: the same retries, the same failure record. `fileAround` holds the order the three writers share: read, write, record, and remove when the file is no longer wanted.
- **D-6. The section question.** The writers ask Customer & Identity through a port the worker binds (`exportSectionState`), in their own transaction. The answer locks the request in share mode, so an erasure and the recording of a section cannot pass each other.
- **D-7. A bundle that is already READY.** If a writer stopped after its file and the bundle was then built, the repeated delivery still records the section: the file is in the bundle, so the audit row is true. The file goes when the export expires.

- **D-8. The last step locks the person, then the request** (follow-up of the review). An erasure stamps the person first and closes their requests after. Between the two the last step saw no erasure and could still mark READY and publish it. It now takes both locks in the erasure's order: an open erasure is waited for and wins, and the two cannot deadlock.
- **D-9. A failed removal stays visible** (follow-up of the review). When the last attempt failed only at removing a file, the marker was already committed and the failure record was closed at once. Such a failure now has its own code, `EVENT_CONSUMER_FOLLOW_UP_FAILED`, and its record stays open until a delivery ends well. An operator's redelivery repeats the removal and closes it. A later failure of any kind (the time limit, the database, a version this worker does not read) neither replaces that code nor closes the record: `recordJobFailure` takes a `keepCode`, applied in the one upsert statement, so two deliveries at the same time cannot get past it.

## What changes in behaviour

- A failed build leaves the request `PREPARING` instead of returning it to `REQUESTED`. Both count as open everywhere.
- A process that dies between writing and recording can leave a file with no row. The next delivery or run meets it; if the export closed meanwhile, the delivery or the cleanup pass removes it.
- A write the store completes after the client gave up can still land after a removal. The cleanup pass's repeat visits cover it, as before.

- If the last attempt ends by the job's own time limit after the event was recorded, there is a failure record only when an earlier attempt already failed after the apply: otherwise a late finish cannot be told from a stop. The storage limit and the job limit are separate settings and nothing compares them, so a storage limit at or above the job limit makes this easier to reach. The cleanup pass removes the file in every case.

## Proof

- `privacy-export-storage.integration.test.ts` (Customer & Identity): no call finds a transaction open; a silent store for each kind of call; two runs with different content, held before and after the bundle is stored; a stop after each of the ten calls; an erasure at each of the ten calls; a failed removal; the share lock against a real erasure; a real erasure held open across the last step; twenty free races of the two; a run that ends after READY, an erasure and a cleanup.
- `apps/worker/src/privacy-export.integration.test.ts`: for each writer, an erasure between read and write and between write and record; stops; a failed removal, on the last attempt too, with its record and the redelivery that closes it; the unchanged statements of a consumer without the step.
- `apps/worker/src/consumers.integration.test.ts`: a failing step is retried and recorded like any failed attempt.
- `platform/idempotency/src/consume.test.ts`: the step and `fileAround` on their own.
