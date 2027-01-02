# FIX-EVT-003B - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-EVT-003B.md` (redispatch of a job lost from Redis after publication; Wave 2, sequence 17 of 20, P0; owner `platform`; dependencies FIX-EVT-003, FIX-ID-004, both DONE on `main`).
**Branch and PR:** `req/FIX-EVT-003B-lost-job-recovery` from `main` `11aebd2`; draft pull request opened when work began, `fixora-now` block kept current.
**Start:** the founder approved starting this item on 2026-11-04, ahead of the Wave 1 exit gate. The requirement's own early-start note ("CANNOT START before FIX-ID-004 is DONE") is met: FIX-ID-004 is DONE on `main`.
**Decision rule:** the owner removed the per-requirement plan approval (operating model section 2 step 3); the recommended option of every decision in section 1.2 inside the delegated boundary is adopted. Nothing below needs an ADR, a contract change or a new worker variable (section 1.6).

## 1. Phase 1 plan (2026-11-04)

### 1.1 Understanding

**The defect (FIX-ID-004 plan section 1.11, open limitation N).** The outbox dispatcher adds a BullMQ job (job id = event id) and then marks the row `published_at`. From that moment PostgreSQL treats the event as delivered. If Redis loses the job before every registered consumer applied it (a flush, a failover without persistence, an eviction), nothing re-sends it: the row is published, no consumer marker exists, and a homeowner's property access grant never happens. FIX-EVT-003's requirement said a lost job is redispatched from the outbox; the dispatcher alone cannot, because it only claims unpublished rows.

**What exists.**

- The outbox row is the record of the event, immutable in its fourteen event columns (trigger of migration 0003/0005); `published_at` is the dispatcher's mark. Rows expire 30 days after `published_at` (class `delivered-outbox-event`).
- `consumeOnce` writes a marker (`platform.idempotency_records`, operation `event-consumer:<name>`, key = event id) in the consumer's own transaction, with the effects. Markers expire 30 days after the claim (class `consumer-dedupe-marker`; FD-14 statement 8).
- The consumer router (`apps/worker/src/consumers.ts`) re-checks every job against the outbox row before applying, so a re-sent job is as trustworthy as the first one; a consumer that already applied answers `duplicate`.
- A consumer that exhausts its attempts has an open `job_failures` row `event-consumer:<name>` / event id (the retry path and operators own it). A consumer that does not list the event's version is recorded the same way and never applies it.
- `assertRedeliveryHorizon` (`event-consumer-config.ts`) already computes the longest time after first delivery in which an event can still be delivered again from the dispatcher and runner settings, and refuses a configuration where it reaches the 30-day marker window.
- The worker already has a scheduler (`platform/scheduler`): a lease per job in `platform.scheduled_jobs`, a run bound, an interrupted outcome, a run summary of counts and codes.
- BullMQ ignores an `add` whose job id it already holds in any state (including retained completed and failed jobs), so a publish of an envelope whose job is still in Redis is a no-op.

**What is missing.** A way, decided in PostgreSQL, to know which published rows still owe a consumer, and a bounded periodic re-send of those whose job Redis no longer holds.

### 1.2 Decisions

| ID | Topic | Adopted option | Rationale and alternatives |
| --- | --- | --- | --- |
| D1 | Detection rule | **A published row is owed to a consumer when the consumer is registered for its type, lists its version, has no marker for it and has no open failure record for it.** A row owed to at least one consumer whose job is absent from Redis (`Queue.getJob(event id)` returns nothing, any state) is *lost* and is published again through the normal publisher (same envelope read from the row, event id as job id). A job still present (waiting, delayed, active, retained completed or failed) is left alone: it is in flight, being retried or recorded by the existing path. | PostgreSQL decides what is owed; Redis is asked one read-only question (is the job there). Alternatives: publish every owed row without the Redis check (correct, because the job id makes it a no-op, but every in-flight row would be logged and counted as a redispatch, so the metric would not mean "lost"); infer loss from age only (a long back-off would look lost). Excluding consumers with an open failure record or an unlisted version stops the sweep re-sending what the retry path or an operator already owns, and stops a permanent loop on a row no consumer will ever apply. |
| D2 | Publication mark and the sweep's own mark | **`published_at` is unchanged for every row (the dispatcher is not touched).** The sweep gets its own delivery column `platform.outbox_events.redispatch_settled_at` (migration `0022_outbox-redispatch.sql`, expand only, plus the partial index `outbox_events_redispatch_idx (published_at, id) WHERE published_at IS NOT NULL AND redispatch_settled_at IS NULL`). The sweep sets it when nothing is owed, or when the row was recorded for an operator (D3). Rows already published when the migration runs take their own `published_at`. | Without a mark, a row past the marker window could not be told from an applied row whose marker expired (AC-04 needs to record the former and not the latter), and every sweep would rescan 30 days of delivered rows. With it, the scan reads only the rows still watched, which is a short list in steady state (rows settle within a sweep after their consumers apply). The immutability trigger names only the fourteen event columns, so no trigger change is needed. No retention class of its own: the column lives and dies with its row (class `delivered-outbox-event`). The backfill hides nothing real: no homeowner outside the team has used the platform, and the requirement is delivered before the first invited users. Alternative: no migration and a time-band heuristic for AC-04 (rejected: false records for applied rows, or missed rows). |
| D3 | Window arithmetic | **A watched row is redispatched only while `now - published_at < 30 days - redeliveryHorizonMs(dispatch, consumer settings)`** (`maxAgeMs`, computed in the bootstrap from the same settings `assertRedeliveryHorizon` checks, so a configuration that passes the assertion always leaves a positive age). An older watched row that is still owed is **not redispatched**: it is recorded in `platform.job_failures` (`job_type` `event-redispatch`, job id = event id, code `EVENT_REDISPATCH_EXPIRED`, correlation id of the event) and settled. | A consumer that applied an event at time `a >= published_at` keeps its marker until `a + 30 days`. A redispatch at age `x` can lead to deliveries up to one horizon later, so it is safe only if `x + horizon < 30 days`; the cutoff is exactly that. The record appears under Ops Fallback as a job failure record. If the sweep itself was down so long that rows pass 30 days before it sees them, the record may be a row whose markers already expired; recording it for an operator check is the conservative reading and the requirement's. |
| D4 | Sweep interval, run bound, page | **Code constants, no worker variable:** every 60 s, run bound 30 s (below the interval, as the scheduler requires), pages of 200 rows read by keyset on `(published_at, id)`. The job is `event-redispatch` on the existing scheduler, so one replica runs it at a time through the lease. | The requirement leaves the interval to the plan. A sixty-second sweep bounds the unseen loss window to about a minute plus the consumer time. A new required variable would break the Development and Staging worker start until Railway is edited, for a value no environment needs to tune; the migration gate (`MIGRATION_GATE`) is the precedent for engineering constants. Not a founder, legal or commercial value. |
| D5 | Redis unavailable | **The run checks `publisher.isAvailable()` first; if Redis is down nothing is read, sent or marked and the run reports `failed` with `redis_unavailable`.** A Redis or database failure mid-run stops the run with `failed` and the stable code; rows already settled stay settled (their reason was in PostgreSQL), a row not yet sent is not marked, and the next run repeats it. | AC-06. A mark is written only for a decision PostgreSQL alone could make. |
| D6 | Audit and observability | **Per redispatched consumer, one log line `event redispatched` with `event_id`, `event_type`, `consumer`, `correlation_id`, `outcome`, and no payload; a counter `events.redispatch.redispatched` (label `consumer`) and `events.redispatch.expired`; the scheduler's run summary (`scanned`, `settled`, `redispatched`, `expired`, `in_flight`). The expired rows are `job_failures` rows (D3).** | The log line and counters are the same sink the consumer metrics use (FIX-OBS-002, log exporter until a vendor is chosen), so they are on the worker's dashboard when it is built; the durable record of the *result* of a redispatch is the consumer's marker, and of a refusal the failure row. A table of redispatches was considered and rejected: it would need its own retention class for no gain over the marker. |
| D7 | Where the code lives | Outbox reads and the one write of its own table in `@fixora/platform-outbox` (`readWatchedEvents`, `settleRedispatch`, `readOpenJobFailureKeys`); the marker read in `@fixora/platform-idempotency` (`readProcessedEvents`); the Redis lookup in `@fixora/platform-queues` (`hasJob` on the publisher, `getJob` on `QueueLike`, error `EVENT_REDISPATCH_EXPIRED`); the sweep (`createRedispatchJob`) in `apps/worker`, which owns the consumer registry. | Each package touches only what it owns; BullMQ stays behind `platform-queues`; no domain is touched. |
| D8 | Concurrency | **Two sweeps at once cannot happen across replicas (the scheduler lease).** If one ever did, both would publish with the same job id, BullMQ keeps one job, and `consumeOnce` applies it once; the settle is idempotent. | AC-03 and the Concurrency section. |
| D9 | What does not change | No event type, payload, registry entry or consumer; the dispatcher and the consumer runner are untouched; no OpenAPI or event schema; no ADR. | AC-07. |

### 1.3 Scope

In: migration 0022; the three outbox functions, one idempotency function, `hasJob`, one error definition; the worker sweep and its scheduler registration; tests; READMEs (worker, outbox, queues, database); a runbook note. Out: the dispatcher's mark, forged-job handling (review B, closed), any Diagnosis or Home behaviour, a worker dashboard (FIX-OBS), changing job retention.

### 1.4 Design

1. Each run: if Redis is down, stop (`failed`). Otherwise page through watched rows (`published_at IS NOT NULL AND redispatch_settled_at IS NULL`, oldest first, keyset).
2. Per page, three reads: the rows; the markers of the registered consumers for those ids (`readProcessedEvents`, one query); the open failure rows (`readOpenJobFailureKeys`, one query).
3. Per row, `owed` = consumers that read the type and version, with no marker and no open row. Nothing owed: settle. Owed and older than `maxAgeMs`: record `EVENT_REDISPATCH_EXPIRED` and settle (one transaction, with the other settles). Otherwise: `hasJob`; present: leave it (counted `in_flight`); absent: `publish` the stored envelope and log one line per owed consumer. The row is not settled here: the next run settles it once the markers exist.
4. Consumers apply under `consumeOnce` as always; the router's outbox re-check passes because the envelope is the stored one.

### 1.5 Tests

Unit (scripted transaction and publisher): the detection rule (marker, open failure, unlisted version, unregistered type), window arithmetic around the cutoff, the page loop and keyset, Redis down, a `hasJob` or `publish` failure, settings validation; the new `hasJob` and `getJob` stand-in; static checks of migration 0022. Integration (real PostgreSQL and Redis, one run prefix): AC-01 (job removed from Redis after the dispatcher marked the row; before the sweep nothing is applied; after it, one grant, one marker; the real Customer & Identity `property-created` consumer), AC-03 (three sweeps, one application, one publish), AC-05 (log capture: ids only), AC-02 (every consumer applied: not redispatched; a forced redelivery of the same envelope is a `duplicate` and changes no grant, marker or outbox row), AC-04 (row 29 days old: recorded, not sent), AC-06 (Redis down, then a failing lookup, then recovery). Failure test of a redispatched job failing in a consumer: the existing retry and exhaustion records apply (covered by FIX-ID-004's suite; this suite adds that an open `event-consumer` row stops the sweep owing the consumer). AC-07: the contract and event suites are run unchanged. AC-08: section 2.

### 1.6 Critique pass (before implementation)

1. *Is `getJob` a faithful "is it in Redis"?* It reads the job hash by id and is independent of the job's state, so waiting, delayed, active, completed and failed jobs all count as present. A job that moves between sets during the lookup still has its hash. Kept.
2. *Can the sweep resend something a retry is about to deliver?* Only if the job is absent; a delayed retry is a present job. The residual race (job removed by retention between the lookup and the markers read) is harmless: the publish is a no-op or `consumeOnce` says duplicate.
3. *Starvation:* rows that stay unsettled with a present job sit at the front of the oldest-first scan. Keyset paging walks past them inside one run, and their number is bounded by what is in flight.
4. *A consumer that never produces a marker and never an open row* (for example a handler that returns `held` still writes the marker through `consumeOnce`, so none does; a consumer removed from the registry is not owed). Such a row would be redispatched once the retained job expires, once per retention period; the redispatch is idempotent and the log line makes it visible. Accepted.
5. *Sweep down for long:* rows older than the cutoff are recorded for an operator, never silently resent (D3). Rows past 30 days are deleted by the retention job whether or not they were settled; that is the retention contract, stated in the runbook note.
6. *Migration safety:* the column and index are additive; an older worker ignores the column; the new worker waits at the migration gate (FIX-DEP-007 D4) until 0022 is applied. The `UPDATE` backfill touches only published rows at migration time. Renumber if another migration lands first.
7. *The mark could hide a loss:* a row is settled only when nothing is owed, or recorded for an operator; never because Redis was unreachable.
8. *Horizon arithmetic is shared:* `maxAgeMs` uses `redeliveryHorizonMs`, the function `assertRedeliveryHorizon` uses, so the two cannot drift. The sweep adds no redelivery longer than one horizon after its decision.
9. *Migration locking and the backfill's reach:* the `ADD COLUMN`, the backfill `UPDATE` and the `CREATE INDEX` run in one migration transaction, and the `ADD COLUMN` holds `ACCESS EXCLUSIVE` on `platform.outbox_events` while it runs. Acceptable at pre-launch scale (a handful of rows in Development and Staging); a table of real volume would need the steps split (column, batched backfill, concurrent index). The backfill marks every row published before the migration as settled, so **a job already lost from Redis before this migration stays lost**: the sweep never looks at those rows. The reason is that the sweep's mark did not exist for them and nothing real depends on them; the limit is named in section 2.5.
10. *Starvation behind a stuck head:* rows stay unsettled while their job is in Redis, and the scan is oldest first, so a large number of stuck old rows could delay newer ones. Keyset paging walks past them within one run, and the run bound ends the run; at current volume this is theoretical. Follow-up if volume grows: a per-run fairness cap or a retry-after mark.
11. *A consumer added later:* while a row is unsettled (a consumer is still owed it, or the job is in flight), a consumer registered afterwards that reads its type and version is owed it too and can receive an event published before the consumer existed. A settled row is never revisited, so the exposure is limited to rows still being worked at deploy time; consumers must tolerate an older event (they already apply under `consumeOnce` from the stored envelope).
12. *Log content:* ids, event type, consumer name, outcome and code only; asserted by a test that the household and property ids do not appear.

### 1.7 What is raised with the owner

- **New worker variable:** none.
- **Migration:** one, `0022_outbox-redispatch.sql` (next number on `main` at `11aebd2`); expect to renumber if another migration merges first.
- **Contract change:** none (no event, OpenAPI, registry or consumer change). **ADR:** none needed: this adds a scheduled job and a delivery column to the platform's own table inside the Day-4 outbox design (Constitution sections 11, 14, 20, 21, 31); it changes no boundary, vendor or consistency rule.
- **Founder, legal, commercial values:** none invented. The 60 s / 30 s / 200 values are engineering constants.

## 2. Completion evidence

Written at the end of implementation (2026-11-04), on this branch, for PR #208. This branch sets no row of the progress report: DONE there means merged to `main`, and the post-merge reconciliation sets the row. The requirement file is marked DONE here as the completion record, with only the proven boxes ticked. **The full battery is not claimed here:** the lead runs it at the PR head and records it in the pull request.

### 2.1 What was built

- `platform/database/migrations/0022_outbox-redispatch.sql`: `redispatch_settled_at`, the partial index, the backfill (D2). This lane merges first and keeps 0022; FIX-DIAG-002 renumbers after it.
- `@fixora/platform-outbox`: `readWatchedEvents`, `settleRedispatch`, `readOpenJobFailureKeys`. `@fixora/platform-idempotency`: `readProcessedEvents`. `@fixora/platform-queues`: `hasJob` on the publisher (`getJob` on `QueueLike`), `EVENT_REDISPATCH_EXPIRED`.
- `apps/worker/src/redispatch.ts`: `createRedispatchJob`, registered on the scheduler in `bootstrap.ts` beside the retention, policy and account deletion jobs. `maxAgeMs` is `MARKER_WINDOW_MS - redeliveryHorizonMs(dispatch, consumer settings)`.
- READMEs of the worker, outbox, queues and database; the worker README no longer lists limitation N as open.
- **No new worker variable.** The interval (60 s), run bound (30 s) and page size (200) are code constants; the scheduler registers the job by name, so nothing is added to `.env.example`, `deploy/railway/*.json` or the Railway variables. No contract change, no ADR.

### 2.2 Implementation choices the plan left open

- The sweep does not settle a row it has just sent again; the next run settles it once the markers exist, so a sweep never hides a send that did not take effect.
- A failed lookup, send or read ends the run as `failed` with the stable code; rows already settled in that run stay settled.
- The bootstrap smoke test waited for "two jobs finished"; with a fourth, fast job that raced the retention run (outcome `interrupted`), so it now waits for the retention and policy jobs by name.

### 2.3 Validation (local, branch head before the review commit)

Unit, typecheck, lint and `test:architecture` for `platform-outbox`, `platform-queues`, `platform-idempotency`, `platform-database` and `worker` passed. Integration on a fresh local PostgreSQL and Redis, one package at a time: `platform-database` (6 files), `platform-queues` (2), `platform-outbox` (3), `platform-idempotency` (4 files, 28 tests), `worker` (3 files). `events:validate`, format, workspace and secret checks passed. After review, two tests were added (below). Integration suites must run on a fresh database per package. Not run by this lane: the full battery, contract, E2E, PostgreSQL 18 and the recovery drill.

### 2.4 Acceptance criteria to proof

| AC | Proof |
| --- | --- |
| AC-01 | `redispatch.integration.test.ts` AC-01: the dispatcher publishes and marks the row; every Redis key of the run is deleted; with the runner up and no sweep nothing is applied; one sweep later one access grant and one marker exist, one publish |
| AC-02 | Same file AC-02: all consumers applied, the sweep sends nothing and settles; a forced redelivery of the same envelope logs `duplicate` and leaves grant, marker and outbox row counts unchanged |
| AC-03 | Same file AC-01 test (three sweeps, one publish, one grant) and the Concurrency test (two sweeps at once through `Promise.all`: both succeed, one grant, one marker; the job id makes a second add a no-op) |
| AC-04 | Same file AC-04 (row 29 days old: one open `event-redispatch` failure, not sent, not applied, second sweep records nothing); unit tests around the cutoff and past the window; the `events.redispatch.expired` counter asserted in the unit counters test |
| AC-05 | Integration log capture: event id, consumer, correlation id, event type present; household and property ids absent; unit: payload text absent |
| AC-06 | Same file AC-06: Redis reported down, then a failing lookup: `failed`, row unmarked, nothing applied; then a healthy sweep applies it. Unit: nothing is read when down |
| AC-07 | No event, registry, consumer or OpenAPI file changed; `events:validate` passed; the contract suite was not run by this lane |
| AC-08 | This section 2.5 and the worker README: FIX-ID-004 plan section 1.11, item N, is closed |
| Failure test | Same file Failure test: a redispatched job whose consumer always fails retries, exhausts and leaves one open `event-consumer:operations.always-fails` record and no marker; the next sweep sends nothing and settles the row on that record |

### 2.5 Review record and limitations, stated plainly

- **Review.** The independent STANDARD review of head `dec46fd` found no blocker. Its findings are closed here: the two missing tests (concurrency, consumer failure) and the `EVENTS_REDISPATCH_EXPIRED` counter assertion were added; the migration locking and backfill reach (critique item 9) and the two follow-ups (items 10 and 11) are recorded.
- **Limitation N is closed for every row published after migration 0022 ships, with this limit:** the backfill marks every row published before the migration as settled, so a job that was already lost from Redis before 0022 stays lost. The sweep never examines those rows. Development and Staging hold no real events, and no homeowner outside the team has used the platform.
- **Locking.** The migration's `ADD COLUMN`, backfill and index run in one transaction under `ACCESS EXCLUSIVE`; acceptable at pre-launch scale only.
- **Follow-ups, not blockers.** Starvation behind a stuck head of old unsettled rows is theoretical at current volume. A consumer added later can receive an event published before it existed while the row is unsettled.
- **Retention.** A row is deleted 30 days after publication whether or not it was settled; if the sweep were down for 30 days that row is gone.
**Full battery at the final code (lead, 2026-11-04).** Lint, format, typecheck, `test:architecture`, `test` (root 1306 pass), build, `bundles:check`, `contracts:validate`, `test:contract`, `events:validate`, `db:validate`, `test:integration` on local PostgreSQL and on PostgreSQL 18 (42 successful tasks each), `test:integration:recovery` and the planning check all passed on freshly created databases. E2E: 42 passed. The first E2E attempt stopped because the run skipped the E2E build, not on a test; the root `pnpm test:e2e` then passed. This supersedes the "not run" lines above for the contract, E2E, PostgreSQL 18 and recovery suites.

- `/security-review` did not run and no box claims it.

### 2.6 Lifecycle and after merge

- The requirement file is marked DONE on this branch with the proven boxes ticked; the progress report is not edited here.
- **After merge:** the worker applies 0022 through the pre-deploy migration step; the smoke check must pass on Development and Staging (ledger 0022). No Railway variable to add. FIX-DIAG-002 renumbers its migration after 0022.

## Security review by hand, 2027-01-02

The code on `main` at `929c2453a` was reviewed by hand. This was not a run of the `/security-review`
command, and no box is ticked for it. The sweep, the consumer router and migration 0022 were read. A
false job under the id of a lost event was tried against a real database and queue. No finding of
medium severity or higher.
