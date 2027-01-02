# G-COM-005-62 - Plan (a limit for the time a step waits for a lock)

**Status, 2027-01-01: plan approved by an independent review; built; the findings of the code review are built in (items 9 and 10 of section 3).** Review tier HIGH: it touches every transaction of the API, `fixora-worker` and `fixora-ai-worker`. The register entry comes with the pull request of G-COM-002-26. No migration, no new permission, no new error code.

## 1. Why, and what the rules build on

- `Database.transaction` in `platform/database` is the only way to the database, and opens every transaction with one setting (`search_path`). So one limit set there holds for every step. Until now only the event consumers and the media processor set limits of their own: 30 seconds.
- The API's answer is due after 10 seconds (`API_REQUEST_TIMEOUT_MS`). A step behind it should have ended before that, and the person should read that it can be tried again.
- `DATABASE_SERIALIZATION_FAILURE` already says what a wait that ends means: rolled back because of something else at the same moment, nothing written, try again (503). PostgreSQL names it `55P03`.
- **The apps** repeat a 503 by themselves with the same key: three tries, half a second and then a second apart (`runCommand`). Not repeated are the reading of an equipment label in both apps, and in Operations `reconcilePayout` and the "start" of a payout (`ONCE` in `payment-api.ts`): there only the person asks again. Every 5xx counts as "may have been carried out" in the apps (`isOutcomeUnknown`, `packages/api-client/src/failure.ts`), because an earlier try may have gone through.
- **The API** repeats the whole work of a route at once, up to twice, where the route asks for it (`serializationRetries`, `apps/api/src/http/serialization-retry.ts`).
- **What already happened outside** (a provider's answer or report, a paid reading) is saved in a transaction of its own or together with its effect. It must not be lost to a short wait.
- The log leaves the cause of a failure out on purpose (`describeError`), so a wait that ended needs a line of its own.

Details that are not public are kept with the lead.

## 2. Rules

| # | Rule | Why, and what was not chosen |
| --- | --- | --- |
| LL-1 | The limit is set where a transaction is opened, in the same statement as `search_path`, and ends with the transaction | One place for every step, and no extra trip to the database. Not chosen: a limit in each command, which the next command forgets; a setting of the connection or the role, which lives outside the code |
| LL-2 | It limits only the **wait for a lock** (`lock_timeout`), for each lock on its own. Nothing limits how long a statement or a transaction works | So a long but healthy job is never cut. A limit on statements would cut it, and is a separate question (G-INT-005-2 stays open) |
| LL-3 | **API: 3 seconds for each lock.** The API does not repeat by itself after such an end, only after a serialization failure or a deadlock (`40001`, `40P01`), as today. The SQLSTATE on the cause of the error tells them apart; the public code is the same | Locks are held for milliseconds; 3 seconds is far above that. Repeating at once would wait for the same lock again and pass the 10 seconds |
| LL-4 | **Regular jobs and the AI worker: 30 seconds**, as the consumers have. A step that reaches it is rolled back, counted as failed as today, and done in the next run | A job has nobody waiting. The consumers and the media processor keep their own, which are set later in the transaction and win |
| LL-5 | **30 seconds, also in the API, where something outside has already happened:** saving a provider's answer and the step that applies it; the transaction that saves and applies a provider's report, on every webhook route; the transaction after a paid label reading (`read-equipment-label.ts`). `transaction` gets one option for it, at most 30 seconds | What is known or paid for must not be lost because somebody else was writing for three seconds |
| LL-6 | `55P03` becomes `DATABASE_SERIALIZATION_FAILURE`. `transaction.ts` adds the SQLSTATE to its own log line, for this class only, and writes a warning of its own for a wait that reached the limit, which can be counted | The log and error tracking would not show it otherwise. No new code for about 25 lists in the apps and the contracts |
| LL-7 | Constants in `platform/database/src/pools.ts` beside the other technical settings: 3 seconds for the API's request pool, 30 for the main pools of the two workers, and 3 for every decision pool, whose callers hold a connection and locks of their own. Its calls are short reads and two small records of a refusal. The setting is **required in the type** of `createDatabase`, so a deployable without one does not compile; a test or a tool says "none" in words | Not chosen: a source test, which would not see `options.createDatabase ?? createDatabase`. No environment variable: nobody has to tune it, and a variable would amend the deployment specification |
| LL-8 | The migration runner keeps its own rules. It does not use `Database.transaction` | Its waiting is part of a deploy |
| LL-9 | **A decision that reaches the limit is "not decided":** the step that asked fails and comes again, or takes the safe answer it already has for a failed read. It is never a yes, and no answer is kept in a cache. Nothing is written down as refused, with two exceptions that treated every failed read that way before (section 3 item 10): an e-mail whose address cannot be read, and the people of a campaign | The decision pools ask whether something is allowed (rules, blocks, consents, permissions). A late answer says nothing about that |

**Several locks in one transaction (LL-3).** The 3 seconds count for each lock alone. Only a wait that gets its lock before the limit is followed by the next one, so a transaction passes 10 seconds only when several locks in a row are each freed late. It then does its work once or ends at the next lock that is not freed, and the same key never does the work twice. No total is set: PostgreSQL 16 has no limit for a whole transaction (17 has), and one counted in our code would also cut steps that work and do not wait. The pull request names the API step about money with the most locks.

**What a person sees.** Mostly the same words as today, "could not confirm", because the apps count every 5xx as one that may have been carried out. They come sooner. Where the app repeats by itself and the lock stays held, its three tries take about 10 seconds together. A clearer message ("not done, try again") is a later task of its own (G-COM-005-63); the apps are not changed here.

**Nothing is sent by it.** When the claim just before a send reaches the limit, the claim is rolled back: nothing was sent, and the request stays open as it does when a claim fails today.

## 3. What was looked at while building

1. **Every transaction after a call to the outside** is in a list in the code, `scripts/after-outside-transactions.test.mjs`, with what happens at the limit. Where money moves (`platform/payments`, the commands of Commerce) the list is complete, so a new file or a changed number of transactions fails until somebody decides. Of the other callers outside it names the API's pipeline, the label reading, the e-mails of Engagement, the delivery to partners of Ecosystem, the export of a person's data and the deletion of files.
2. **Places that treat one of the two codes in a special way:** the API's repeat (LL-3), the redelivery job, and the saving of a provider's answer. In the last two "try again" is right for a lock as well. The comment in `apps/worker/src/redelivery.ts` is corrected.
3. **Counts of tries that a wait can reach:**
   - *The evaluation of payouts* hands a payout to a person after several failed looks. A wait counts as one of them, as every failure does; the looks that count are spaced in time. At worst a person looks earlier than needed.
   - *The check of the provider's reports:* a wait in its claim uses no try, because the claim is rolled back. A wait after the claim uses one, as any failure there.
   - *The matching of a request with a professional (Marketplace Fulfillment):* for the job a wait is one of the counted failures, and after the last one a person gets the request. When a staff member starts the matching, the request goes to manual dispatch at once, as after any fact that cannot be read.
4. **Erasure** waits for the projection that `ComputeMetrics` and the rebuild hold. At the limit the pass counts the person as kept and goes on; the next run deletes.
5. **Expiry jobs** (`platform/retention`): each batch is one transaction. At the limit it is rolled back, the class is recorded as failed, the run goes on with the next class, and the next run deletes. Most of them take only rows that nobody holds (`SKIP LOCKED`) and never wait.
6. **Saving an answer** is tried three times. If all fail, the regular check takes over.
7. **Questions on a decision pool** (LL-9) and what each makes of a failure:
   - *Blocks of a company, open claims of a job* answer `UNKNOWN`. A release is refused and nothing is recorded; an evaluation says "not known" and the next one decides again. Before a charge is sent, nothing is sent, an item opens for a person and the request stays open.
   - *Rules, consents, permissions, the approved price, the facts of other domains* throw, and the step that asked ends.
   - *A feature flag* counts as off, and the failed read is not kept.
   - *The two records of a refusal* (`refused-completion.ts` in Service Execution, `own-household-flag.ts` in Marketplace Fulfillment) log an error, and the person's answer stays the same. In Fulfillment the next refusal writes the flag.
8. **The API step about money that takes the most locks** is the claim just before a payout is sent. When one of them is not free in time, nothing is sent and the request stays open.
9. **Manual actions of staff (Operations).** The command of the other domain runs in a transaction of its own, and its answer is saved afterwards.
   - *The other domain's command* reaches the limit: it was rolled back, so the same call with the same key is made again, as long as a whole further wait ends inside the ten seconds the action waits for an answer (three tries of 3 seconds). If the last one is rolled back too, the action ends as `FAILED` with the code of the database, because every try is known to have done nothing. Staff read "Failed: the call to the owning domain did not complete. Check the record before proposing it again.", and the same action can be proposed again on the case.
   - *Saving the answer* waits up to 30 seconds (LL-5): the other domain's work is done by then.
   - *What can still stay `EXECUTING`:* a command that waits for several locks in a row and passes the ten seconds, a question to another domain inside it that could not be answered, and a finish that is not free within 30 seconds. Staff then read that the answer is not known yet and that the action must not be proposed again, and it cannot be taken up again in the app. That is the open entry G-OPS-003-3 (with G-OPS-006-5), and its repair is not built here.
10. **Steps of the worker that wrote a failed read down as a no.** The limit makes a failed read a little more likely, so each was looked at:
   - *The recalculation of who may work (Marketplace Supply)* stored "not eligible" and closed the request. **Changed here:** when the rules or the blocks could not be read, no decision is stored and the request stays open for the next run. "No rule is published" is an answer and is stored as before. Nobody became eligible by it before, and nobody does now.
   - *An e-mail whose address cannot be read (Engagement)* ends as failed for good, because no rule for repeating e-mails exists. Not changed: G-ENG-006-4. E-mail is switched off.
   - *The people of a campaign (Growth):* somebody whose facts cannot be read is left out of that campaign, and a list that cannot be read pauses it. Not changed: G-GROW-005-3. No campaign sends today.

## 4. Tests

Each on a real database, with a second connection that holds the lock.

- API: a refund and a payout behind a held lock end after the limit with a 503 that may be repeated, and the work ran once. A deadlock is still repeated by the API. Nothing is written or sent; the same key again after the lock is free does the work once.
- Two locks in a row, each freed after 2 seconds: the step is done. The second one not freed: it ends, nothing is written, and the same key does the work once afterwards.
- The claim before a send, behind a held lock: nothing is sent, and the request can be sent afterwards.
- The answer of a provider behind a lock held for longer than 3 seconds: saved and applied, in the API too.
- A provider's report behind a lock held for longer than 3 seconds, on each of the three webhook routes: saved and applied once; a second delivery is a duplicate.
- A paid label reading behind such a lock: the result is saved, and nobody pays twice.
- The erasure pass behind a held projection: counted as failed at the limit, finished in the next run.
- The log: the SQLSTATE and the warning for a wait that reached the limit, and neither the statement nor a value of it.
- A job step behind a held lock: counted as failed at the limit, done in the next run. With a short limit in the test, a step that works for longer than the limit without waiting is not cut.
- LL-9, for each kind of question asked on a decision pool, with the table it reads locked for longer than the limit: nothing is allowed, nothing is recorded as refused, and the same step is decided rightly once the lock is free.
- A manual action: the other domain's record is held for longer than one wait: done once, with the same key; held for longer than all tries: `FAILED`, nothing changed, and it can be proposed again. The action itself is held when its answer comes: the answer is saved.
- The recalculation of who may work: rules or blocks that cannot be read store nothing, and the next run decides.
- A consumer keeps its own limit.
- The setting does not stay on a pooled connection.
- Broken by hand, each fails a test: the limit left out; a statement limit instead; LL-5 left out, once for each of its places; `55P03` as a failed statement; the API repeating after a lock; a late decision taken as a yes, and as a no that stays; a manual action that is not asked again, or asked again too late; its answer without the longer limit; an unreadable rule stored as a decision.

## 5. Order and size

One pull request: `platform/database` (the option, the mapping, the log, the constants), the compositions of the three deployables, the API's repeat and its webhook branch, LL-5 in `platform/payments`, Commerce, Diagnosis and Operations, the recalculation in Marketplace Supply, tests. The whole API, worker, AI worker, payments and Commerce integration suites have to be green, because every transaction changes.
