# CI run time, November 2026

**Status:** sections 1 to 10 merged with PR #499 (one job, integration four packages at a time).
Section 11 is IN PROGRESS on branch `ci/parallel-browser-job` (not merged): the owner decision of
2026-11-29 accepts more Actions minutes for a shorter wall time, and the run becomes three parallel
jobs gated by `checks`. Owner decision of 2026-11-28 (founder round 25, "Other answers"), for
sections 1 to 10: shorten the run first, inside the ONE job, and report the saving before any budget
change.

## 1. Starting point

CI run 46085308947 (2026-11-28, a full pull request run, ubuntu-latest, one job, about 60 minutes):

| Step | Time |
| --- | --- |
| lint | 5m56s |
| format:check | 58s |
| typecheck | 1m49s |
| test:architecture | 26s |
| test (unit) | 4m20s |
| build | 1m51s |
| contracts:validate, db:validate | about 1s each |
| `pnpm test:integration --concurrency=1 && pnpm test:integration:recovery` | **26m16s** |
| e2e install | 12s |
| `pnpm test:e2e` (570 browser tests) | **17m18s** |

## 2. Measurements (local)

Machine: 16-core Mac shared with up to two other lanes' integration runs (the three-slot rule of
2026-11-28) and other builds. The load average ranged from 4 to 39 during the runs, and the machine
went into idle sleep once (see below). **Treat every local number as rough.** The proofs below are
about pass or fail; the times are indications of the ratio, not CI predictions.

PostgreSQL 16.14 on `localhost:5432` (database `fixora_test_cispeed`); for the runs with Redis
isolation, a private `redis-server` on `127.0.0.1:5669` (a lane owns only one logical database on
the shared Redis, and the per-package isolation needs five or six).

### 2.1 Baseline: origin/main `8350113b`, `--concurrency=1`

A clean worktree at `origin/main`, `pnpm test:integration --concurrency=1 --continue`: **3,611 s
(60 min)** of suites, load average 10 to 34.

| Package | Time |
| --- | --- |
| nine platform packages together | 87 s |
| nine domain packages together | 2,050 s (75 s to 312 s each) |
| `@fixora/ai-worker` | 120 s |
| `@fixora/worker` | 320 s |
| `@fixora/api` (89 files) | 1,190 s |

The baseline itself did not pass on this loaded machine: the platform-database migration-gate cases
timed out at Vitest's default 5 s, eight worker files timed their `beforeAll` out at the default
10 s hook bound, and `@fixora/api` failed `vs-004-book-match-dispatch` (409 instead of 201) and one
hook in `supply-matrix`. A first baseline attempt failed the same migration-gate case. These are
load-sensitivity and clock flaws on `main` (section 6), not effects of this change.

### 2.2 Per-file setup cost

Every integration file's `beforeAll` tears down and re-applies the whole bundled migration set (81
migrations). One `db:migrate` through the CLI into an empty database took 4.3 to 6.3 s under load;
`CREATE DATABASE ... TEMPLATE` of a migrated database took 1.6 s. With about 318 files, migrations are
the largest single part of the serial time (roughly 3.5 s of the 5 to 9 s a file takes).
`synchronous_commit = off` on the database made no measurable difference locally (4.6 to 4.9 s on,
5.6 to 6.3 s off, noise).

### 2.3 New arrangement

1. Full suite, `--concurrency=4`, per-package databases, Redis isolation on (run once, through
   `with-int-slot.sh`, load average 4 to 14 during the first part). The twenty packages other than
   `@fixora/api` all **passed**, and finished **343 s** after the start (1,138 s of task time, so
   3.3 times parallel). The restore drill rehearsal then passed in 34 s. `@fixora/api` started only
   at 259 s, because Turborepo schedules it after the others. During its run the machine went into
   idle sleep (`pmset` log: 15:16 to 19:22 with short wakes), and its 60 s hooks timed out. That
   package's result from this run is invalid.
2. `@fixora/api` alone with the two-worker arrangement (re-run once under `caffeinate`, through the
   slot script; load average up to 34): **1,010 s** wall for 1,806 s of test time (1.8 times). 88
   of 89 files passed. The one failure is `vs-004-book-match-dispatch` (409 instead of 201), the same
   failure the `main` baseline showed on the same day, a Saturday (section 6). With one worker the
   baseline package took 1,190 s under heavier load.
3. After each run only the base database `fixora_test_cispeed` was left: every per-package and
   per-worker database was dropped by the teardown.

Local estimate of the new step: 259 s (until `@fixora/api` starts) plus about 1,010 s, which gives
**about 21 min against 60 min** for the same suites on the same machine.

### 2.4 Lint

`turbo run lint --force --concurrency=4` (cold, every package): 202 s wall, 633 s of task time over
57 packages. The largest are `technician-web` 43 s, `homeowner-web` 42 s, `api` 38 s and
`domain-trust-risk` 35 s. The same command warm (every task a cache hit) took 1 s. Outside Turborepo,
`lint:root` (ESLint over `scripts/`) took 16 s, `secrets:scan` 4 s and `workspace:validate` 2 s.

## 3. What changed

### 3.1 One database per package, four packages at a time (commit 726e899b)

- `@fixora/test-utils/integration` (new, pure): the package's own database
  `<base>__<package slot>` (for example `fixora_test__domain_commerce`), derived from the
  `DATABASE_URL` the step gives and the name in the package's `package.json`. It refuses a base name
  that is not lower-case letters, digits and `_`, a base name that already names a per-package
  database, and a name longer than 63 characters. Under `FIXORA_INTEGRATION_REDIS_ISOLATION=1` it
  also gives each Redis-using package its own logical Redis database from the fixed table
  `REDIS_DATABASES` (queues 1, security 2, api 3 and 6, worker 4, ai-worker 5). A Redis-using
  package missing from the table is refused, so it cannot share a database by accident.
- `@fixora/platform-database/testing-isolation` (new): the Vitest global setup. It creates the
  database empty (`TEMPLATE template0`) and stamps `ISOLATION_MARKER` as its comment. Its teardown
  drops the database after the last file. It drops only a database whose name is
  `<base>__<slot>` and which carries exactly that marker; an existing database of that name without
  the marker is refused and left alone. The maintenance connection is the base database itself. It
  lives in the database package because only that package may hold the `pg` driver.
- `defineFixoraIntegrationConfig` (in `@fixora/test-utils/vitest`) replaces the hand-written
  configuration in all 21 `vitest.integration.config.ts` files. It keeps the include pattern and
  `fileParallelism: false`, adds the package's own `DATABASE_URL` (and `REDIS_URL`) as `test.env`,
  and adds the global setup when the package uses PostgreSQL. Integration bounds default to 30 s a
  test and 60 s a hook unless a package states its own (it was 5 s and 10 s for nine packages). This
  only bounds a hang; no assertion depends on it.
- CI: `pnpm test:integration --concurrency=4 && pnpm test:integration:recovery`, with
  `FIXORA_INTEGRATION_REDIS_ISOLATION: '1'` on the step. `turbo.json` passes the variable through.
  `scripts/check-ci-workflow.mjs` holds the new command and fails a workflow that drops the variable
  (`CI_REDIS_ISOLATION_MISSING`).
- Tests: unit tests of the naming and refusal rules; `testing-isolation.integration.test.ts` proves
  on the real server that this package's suites run in their own marked database, that provisioning
  replaces a marked leftover, that an unmarked or differently commented database is refused by both
  provisioning and drop and survives, and that the setup returns the teardown that drops what it
  created. **Break by hand:** with the marker check disabled in `dropMarked`, "an unmarked database of
  the same name is refused by both and survives" fails (1 failed, 4 passed); restored.

### 3.2 Two workers for the API package (commit 33597361)

`@fixora/api` (89 files) is the critical path once packages run in parallel. `workers: 2` in its
configuration runs two Vitest workers. Each worker has its own database, `<base>__api_w1` and
`<base>__api_w2`, and its own Redis database, 3 and 6. Each worker still runs one file at a time. The
setup file `@fixora/test-utils/integration-worker` applies the worker's environment (by
`VITEST_POOL_ID`) before each file is imported. The global setup provisions and drops every listed
database. A third worker without a Redis database of its own is refused.

### 3.3 Review fix round (draft PR #499, 2026-11-28)

- **Several workers only with Redis isolation (MAJOR).** Without
  `FIXORA_INTEGRATION_REDIS_ISOLATION=1` (the local default), two API workers would share one Redis,
  and files that start a real worker process on the default queue prefix could take each other's
  jobs. `effectiveWorkers` now runs a Redis-using package on one worker unless Redis isolation is on,
  and prints one line on stderr saying why. A package without Redis keeps its workers, since each
  worker has its own database either way.
- **This machine only (MINOR 1).** The global setup refuses to create or drop a database on a server
  that is not local: `localhost`, `127.0.0.1` or `::1`, which is the E2E guard's allowlist. The guard
  now reads that one list from `@fixora/platform-database/testing-isolation`. CI reaches its service
  as `localhost`. There is no override.
- **The gap between CREATE and COMMENT (MINOR 2).** PostgreSQL cannot create a database inside a
  transaction, so the two cannot be made atomic. The setup now creates the database with
  `ALLOW_CONNECTIONS false`, marks it, and only then allows connections. A run killed in between
  leaves an unmarked database that nobody can connect to, so nothing can have been written to it.
  The next run recognises that state and replaces it. A statement that fails after the CREATE drops
  the database at once. Any other unmarked database of that name is still refused, and the refusal
  names the exact statement (`DROP DATABASE "<name>";`) for a person to run after checking it.
- **One base database per lane (MINOR 3).** Two runs of the same package against the same base
  database at the same moment use the same per-package database: each run's setup drops and
  recreates it under the other, and both fail. Concurrent runs, in lanes or anywhere else, must name
  different base databases. Lanes already do (`fixora_test_<lane>`).
- **The suite's own teardown (MINOR 4)** uses the marker-checked drop. The refusal test removes the
  unmarked probe database it made, by exact name, in its own `finally`.
- **The CI check (MINOR 5).** `check-ci-workflow.mjs` now requires
  `FIXORA_INTEGRATION_REDIS_ISOLATION: '1'` in the `env:` block of the step that runs the
  integration command. The same line on the browser step or on a service fails the check.

## 4. The isolation argument

The serialisation existed for two reasons:

- (a) The suites share one database and drop the schemas they own (FIX-SEC-003 S-11, D-11).
- (b) The migration tests counted advisory locks across the whole server. This was fixed on
  2026-11-27: `LOCK_HOLDERS_SQL` filters by the current database.

After this change the following holds:

- **Schemas and rows.** Every package, and every API worker, has its own database. A suite's
  `tearDown` can drop only schemas inside the database its `DATABASE_URL` names. No connection
  crosses databases in PostgreSQL. Every existing guard is unchanged: the schema marker, no
  `CASCADE`, and only approved schemas. Inside one database, files still run one at a time, exactly
  as before. The guarantee the old rule gave is therefore kept per database.
- **Advisory locks.** These are now counted per database (b). Server-wide objects are the
  databases and roles. The suites create no role, and the only databases created are the marked
  per-package ones and the restore drill's own, which runs after the suites.
- **Redis.** The suites already write under run-specific prefixes, but `vs-004-book-match-dispatch`
  deletes every key under the environment's default queue prefix, and BullMQ consumers on a shared
  queue name could take each other's jobs. With `FIXORA_INTEGRATION_REDIS_ISOLATION=1` each package,
  and each API worker, uses its own logical database, so no key is shared. Child processes the
  suites start (`worker-process.ts`) receive the URL from the test's own environment.
- **Ports and files.** The suites listen on port 0 (ephemeral), except the end-to-end server, which
  does not run in this step. Temporary directories come from `mkdtemp`. The one directory sweep
  (`removeStaleWorkDirs` in the AI worker) belongs to one package.
- **What it does not cover.** CPU. Four packages on a 4-vCPU runner slow each statement down. That
  is why the hang bounds were raised (section 3.1). The baseline shows that 5 s and 10 s were already
  too tight under load.

Without `FIXORA_INTEGRATION_REDIS_ISOLATION`, `REDIS_URL` passes through unchanged, and every
Redis-using package runs on one worker (section 3.3). A local `--concurrency=1` run (the lane rule)
is therefore safe as before, and a lane's own logical Redis database is never rewritten to a number
another lane owns. The databases are isolated per run only when concurrent runs name different base
databases (one per lane).

## 5. Expected CI effect (estimates)

| Step | Before | After (estimate) | Basis |
| --- | --- | --- | --- |
| integration + recovery | 26m16s | **9 to 13 min** | locally 60 min to about 21 min; the CI step is about 0.44 times the loaded local baseline; a 4-vCPU runner parallelises less than 16 local cores |
| everything else | about 34 min | unchanged | sections 7 and 8 |
| **job** | **53 to 60 min** | **about 41 to 47 min** | |

The main uncertainty is CPU on the 4-vCPU runner. The PostgreSQL work of four migrating packages
competes with the Node processes. If the runner turns out CPU-bound, `--concurrency=3` is the first
adjustment, and it needs only a one-line change in the workflow and in `INTEGRATION_CONCURRENCY`. The
first CI run of this branch is the real measurement. Compare its integration step time and its
per-package `Duration` lines with run 46085308947.

## 6. Tests that depend on the clock (requested by the lead, 2026-11-28)

> **Status (2026-12-01):** the items below were worked through, with the CI failure history, in
> `docs/implementation/flaky-tests-2026-12.md`; that file says which are fixed, which were already
> fixed on `main`, and which are left and why.

This is a static read of about 1,086 test files. Nothing was run for it except the two
`vs-004` failures observed above. **The findings are unverified.** Each one needs a look before a
fix. Classes: 1 = order or equal-timestamp assumption; 2 = wall clock, date or weekday; 3 = timing
race (sleep, then assert).

**vs-004 (under investigation): the slot choice depends on the clock and the weekday.** In
`apps/api/src/vs-004-book-match-dispatch.integration.test.ts`, `offeredBlock` (about L337-358) takes
the first offered block starting at or after `now() + (days - 1) days`. It takes the real clock plus
`skewMs`, and falls back to `blocks.at(-1)`. The block policy (about L740-754) offers Monday to
Saturday 8-12 and 12-5 in the property's zone, with lead 1 day and horizon 14 days. Callers use days
3, 4, 5, 6, 8, 9 and 10. Across the Sunday gap, two consecutive `days` values land on the same
Monday block, the same technician pool and the same time. The scheduled visits (start plus 2 h) can
then overlap for one technician. This matches the 409 seen in both runs above on Saturday
2026-11-28. Fix direction: pick distinct blocks by index, or inject the clock. The 3 h and 6 h
`skewMs` cases (about L1344-1382) also depend on the time of day.

High confidence:

- `apps/api/src/risk-failures.integration.test.ts` about L244-249 (3): `effective_to = now + 400 ms`,
  sleep 600 ms, then the test expects the version closed. A slow request or a clock difference
  between Node and PostgreSQL decides the result.
- `domains/marketplace-supply/src/application/commands/transition-service.integration.test.ts` about
  L364-368 (3): the credential expires at `Date.now() + 1500`. Three database commands run, then a
  1,700 ms sleep. If the commands are slow, the credential expires before `verifyCredential`.

Medium confidence:

- `platform/security/src/rate-limit.integration.test.ts` about L70-78 (3): a 600 ms window must
  hold four hits and a read.
- `platform/queues/src/redis.integration.test.ts` about L72-78, 106, 122, 147 (3): a 400 ms TTL
  followed by round trips before the "still there" read.
- `apps/worker/src/consumers.integration.test.ts` about L747-753 (3): fixed 500 ms and 1,000 ms
  waits for a Redis outage log line. L215 (1): `ORDER BY recorded_at` over events usually written
  in one transaction, so the timestamps can tie.
- `apps/worker/src/engagement-delivery.integration.test.ts` about L268 (1): `ORDER BY recorded_at`,
  then `toEqual` on the order of two `notification_failed` events. Possible tie.
- `apps/api/src/vertical-slice.integration.test.ts` about L672, `home-waitlist.integration.test.ts`
  about L413, `home-queries.integration.test.ts` about L307 (3): a sleep, then a "nothing happened"
  assertion. Such a check can pass while the bug exists.
- `apps/api/src/waitlist-pools.integration.test.ts` about L100 (3): a sleep of `DEADLINE_MS`, then
  the test expects every straggler to have finished.
- `apps/api/src/supply-matrix.integration.test.ts` about L771 (2): a fixed availability window
  `2026-12-01T14:00Z`, three days away. It breaks if the route refuses past windows. This needs
  confirming.
- `domains/engagement/src/application/commands/erasure.integration.test.ts` about L127-164 and
  L402-420 (2): fixed fixture dates mixed with `Date.now()` offsets.
- `apps/api/src/risk-claim-routes.integration.test.ts` about L94 and `risk-complaint-routes` about
  L108 (1): `ORDER BY created_at` with no tie-breaker. Safe while each list holds one row.

Low to medium confidence: fixed sleeps followed by assertions in `payments-webhook`,
`commerce-routes`, `redispatch` and `bootstrap` (worker); real-time waits in `scheduler.test.ts`; the
3 s offer expiry in `tech-003-accept-decline.spec.ts`; `ORDER BY assigned_at` with positional reads
in vs-004 about L1887 and `takeover.integration.test.ts` about L252; `ORDER BY created_at DESC` in
the supply `application.integration.test.ts` about L1264; fixed past dates in
`con-008-availability.spec.ts`.

General fix rules: order by a unique key (or a sequence) as the tie-breaker; inject the clock rather
than read it; wait for a condition with a deadline rather than sleep; prove "nothing happened" by a
counter the code increments, not by a pause.

## 7. Rejected or deferred, and why

- **Template database cloned per file** instead of migrating per file. Each suite deliberately
  starts with `tearDown()` then `setUp()`, which drops every marked schema and applies the bundled
  set from empty. A clone would be torn down again at once. Making it pay means changing the
  lifecycle of about 300 suites, and it would stop each file proving that the migration set applies
  from empty. Locally a clone saves about 2.5 s a file (about 13 min serial, about 3 min with four
  lanes). Deferred: it is possible, but it needs its own change and a decision on that proof.
- **`fsync` or `synchronous_commit` off on the CI PostgreSQL.** This does not change results, but it
  could not be measured locally (macOS fsync is cheap), and a service container takes no command
  line. Speculative. A trial needs one `ALTER SYSTEM` step, which `check-ci-workflow` does not allow
  today.
- **Browser workers above one.** `playwright.config.ts` sets `workers: 1` and `fullyParallel: false`
  on purpose. One API composition and one database serve every spec, and specs switch global server
  state (`failProvider`, `setMaxWait`, `setFulfillmentConsumers`, fixture policy activation and
  retirement). The `technician` project depends on `chromium` because the fail-closed specs need
  fixtures ABSENT. A second worker, or `pwa` running beside `chromium`, would let one spec's global
  switch hit another's requests. The config does not assume a CPU count. A safe gain needs one API,
  one database and one set of web servers per worker, which is a harness redesign, and 4 vCPUs leave
  little room for it. The servers already start once per run (`webServer`). The 25 fixed
  `waitForTimeout` calls in `specs/` add up to about 45 s, and most of them prove that nothing was
  sent. Shortening them would weaken those checks. No browser configuration was changed, so there is
  no browser-config proof to give.
- **ESLint `--cache`.** The shared preset is type-aware (`strictTypeChecked`, `projectService`).
  ESLint's cache keys a file by its own content and the configuration, not by the types it imports,
  so a cached "clean" could hide a real type-aware failure. Rejected. For `lint:root`, which is
  untyped `.mjs`, it would be exact, but it saves at most about 15 s in exchange for one more
  persisted cache. Not worth it.
- **Turborepo cache.** It is already restored and saved (`actions/cache` of `.turbo/cache`, keyed
  by commit with a prefix restore). A warm lint takes 1 s, so the 6-minute lint of the reference run
  means its tasks missed. A task's hash includes its `^build` dependencies. Any change to a package
  low in the graph, such as a new migration in `platform/database`, whose `migrations/` are build
  inputs, therefore re-runs lint, typecheck and unit tests of everything above it. Narrowing that
  (for example, excluding `migrations/**` from the database build's inputs) could save several
  minutes on migration-only changes. However, unit tests outside the package read the migrations
  without declaring them (for example `apps/operations` `seed.contract.test.ts`, `domains/diagnosis-ai`
  `runtime.test.ts` and `domains/customer-identity` `sql.test.ts`). It is not safe without an audit
  that declares every such input. Deferred.
- **Overlapping the browser suites with the integration suites.** Since this change it is no longer
  ruled out by the database, because the browser suites use the base database and the integration
  suites their own. On 4 vCPUs both are CPU-heavy, though, and the browser suites have 5 s
  expectation bounds. Doing it blind risks new timing flakes, and the workflow contract would need a
  combined step. Deferred until the first CI run shows how much CPU the new integration step leaves.
- **Scoping browser projects by the affected graph.** The specs cross apps. For example,
  `ho-011-scope-live` runs in the `technician` project and opens the homeowner app. Shared packages
  (`ui`, `api-client`, `auth-client`, `design-system`) and the API reach every project. Few changes
  touch one web app alone. The risk of hiding a failure outweighs the gain. Rejected for now.
- **Getting `@fixora/api` to start first.** Turborepo has no task priority. The API started 259 s
  into the local run. Splitting the step into two Turborepo calls running together would fix it, but
  it complicates the workflow contract and saves about 2 minutes in CI. Not done.

## 8. Decisions this needs (not made here)

- None for what was changed. It adds no job, no matrix, no Actions minutes beyond the shorter run,
  no retries and no runner change, and the 75-minute limit stays.
- A larger runner (more vCPUs) would make the four-way integration step and any browser
  parallelism more effective. That is new spend: owner.

## 9. Local three-slot rule: can it become real per-lane isolation?

Yes, for correctness. With this change, a lane's run uses `<lane database>__<package>` databases,
which are distinct per lane because each lane has its own base database. Advisory locks are counted
per database since 2026-11-27. What remains shared:

- **Redis logical databases.** A lane owns one (for example 11). Per-package Redis isolation needs
  six, and sixteen exist in total. Two ways out: each lane runs its own `redis-server` on a port from
  its range (what this lane did, on 5669, with no code change), or the shared server is started
  with `databases 256` and a per-lane offset variable is added to `REDIS_DATABASES`. Until then lanes
  keep `--concurrency=1` locally and leave `FIXORA_INTEGRATION_REDIS_ISOLATION` unset.
- **The base database.** Isolation holds per base database: each lane keeps its own
  (`fixora_test_<lane>`) and never shares it with another run, including its own second run.
- **CPU.** This is what the slots really limit now. Four-way runs in three lanes would mean twelve
  migrating packages on one machine. The 30 s and 60 s bounds help, but a load average above 30 (seen
  today) still slows hooks badly. The slot count becomes a load limit, not a correctness rule. A
  sensible local rule: three slots, and inside a slot `--concurrency=2` with a private Redis.
- **Sleep.** A Mac on idle sleep invalidates a long run (it happened here). `caffeinate -i` around
  the run prevents it.
- **Browser ports.** These are already per lane through the `E2E_*` variables. Note that
  `test:e2e`'s `passThroughEnv` lacks `E2E_STORAGE_PORT` and `E2E_WEB_IDP_PORT`, so through Turborepo
  those fall back to the defaults 4312 and 3102 and collide between lanes. Run Playwright through
  `pnpm --filter @fixora/e2e-tests exec playwright test` with all variables, or add both to
  `passThroughEnv`.

## 10. Risks

- **CPU contention on the runner** turns into hook or test timeouts (bounded now at 30 s and 60 s)
  or slower suites. Mitigation: watch the first runs and fall back to `--concurrency=3`.
- **The clock-dependent tests** in section 6 fail more often under any load. They fail on `main`
  today as well.
- **A new Redis-using package** must be added to `REDIS_DATABASES`. Otherwise it is refused when
  isolation is on (fail closed, a clear message).
- **Leftover databases** after a killed run are either marked, or unmarked and unconnectable (killed
  between CREATE and COMMENT). The next run replaces both. Any other unmarked database of the same
  name stops the run rather than being dropped, and the message names the statement to run by hand.
- **Two runs on one base database** replace each other's per-package databases. Keep one base
  database per lane.

## 11. Three parallel jobs gated by `checks` (owner decision of 2026-11-29)

The owner accepts more Actions minutes for a shorter wall time. PR #499's own run (one job, 54 min)
measured: lint 6.2, typecheck 2.0, test 4.3, build 1.7, integration 19.2 and e2e 17.4 minutes. That
is 50.8 minutes in those steps. The remaining 3.2 minutes are setup and cache save (about 1.5),
format:check (about 1.0), test:architecture (about 0.4), the e2e browser install (0.2) and the small
checks. **Target: a wall time near 30 minutes.**

### 11.1 Layout

| Job | Steps after the shared setup | Services | Timeout | Expected time |
| --- | --- | --- | --- | --- |
| `static` | lint, format:check, typecheck, test:architecture, test, build, bundles:check, contracts:validate, db:validate | none | 30 min | about 17 min |
| `integration` | `test:integration --concurrency=4 && test:integration:recovery` (Redis isolation on) | PostgreSQL, Redis | 40 min | about 21 to 23 min |
| `browser` | e2e:install, test:e2e | PostgreSQL | 40 min | about 20 to 22 min |
| `checks` | the gate (below) | none | 5 min | under 1 min, after the longest job |

Every work job sets up the same way: checkout (full history, since `ci:prepare` diffs against the
base and the progress-metrics tests read `origin/main`), pnpm, Node, its Turborepo cache, the frozen
install and `ci:prepare`. `static` and `integration` also have the conditional FFmpeg step, because
the real-binary suites run in both unit and integration. `browser` does not have it.

- **Cache.** Each job has its own Turborepo cache lineage (`turbo-Linux-<job>-<sha>`, restored from
  `turbo-Linux-<job>-` and then from the old shared prefix). One key per commit could be saved by only
  one of the three jobs, and the other two would lose what they built.
- **Builds.** The integration and browser jobs do not run `pnpm build`. Their Turborepo tasks build
  what turbo.json declares for them: `^build` (the packages a task's package depends on) and, for
  `test:e2e`, the API's E2E build and the four app builds. In the one-job layout, `pnpm build` ran
  before these steps and hid every built artefact that a suite uses without declaring it. The
  review of PR #515 found one such artefact, and the search below found one more:

  | Suite or script | Reads | How it is now satisfied |
  | --- | --- | --- |
  | `@fixora/api` integration: `vertical-slice`, `diagnosis-journey`, `vs-004-book-match-dispatch`, `fulfillment-automatic-matching` (via `src/test-support/worker-process.ts`) | `apps/worker/dist/main.js`; no package depends on `@fixora/worker` | `@fixora/api#test:integration` depends on `@fixora/worker#build` (turbo.json) |
  | The restore drill rehearsal (`pnpm test:integration:recovery`, after the suites in the same step) | `platform/database/dist/cli.js` (`DATABASE_CLI`) | `@fixora/platform-database#test:integration` depends on its own `build` (turbo.json). Until now it was satisfied only because most integration packages depend on the database package |
  | The browser harness (`tests/e2e/src/harness/servers.ts`, `contractor.ts`) | `apps/api/dist/e2e/…`, the `.next` builds of homeowner, technician and contractor | already declared: `test:e2e` depends on `@fixora/api#build:e2e` and the app builds, including operations |

  Searched for `dist/`, `main.js`, `spawn`, `fork`, `execFile` and `spawnSync` in test-support, the
  integration tests, the E2E harness and `scripts/recovery`. The other matches start system tools
  (`git`, `psql`, `ffmpeg`, `sh`, `docker`, `railway`) or fake a `dist/` in a temporary directory
  (`restore-drill.test.mjs`). The `static` job keeps its old order, with `pnpm build` after
  `pnpm test`, so the unit tests see exactly what they saw before. Evidence: with `apps/worker/dist`
  moved aside, `turbo run test:integration --filter=@fixora/api --dry=json` lists
  `@fixora/worker#build` among the API task's dependencies. On the previous turbo.json the same dry
  run has no `@fixora/worker#build` in the graph.
- **Documentation-only pull requests.** The scope rule is unchanged per job. Integration and browser
  skip their suites and finish after setup.
- **Concurrency.** The group (`ci-<ref>`) and `cancel-in-progress` are as before.

**Expected wall time: about 22 to 24 minutes.** This is the longest of integration and browser,
plus the service start-up and the gate. It is an estimate from the #499 step times. The first run of
this branch is the measurement. The integration job is the longest; `browser` and `static` have
some slack.

### 11.2 The gate and why it holds

Branch protection requires a status named exactly `checks`, and the merge tooling reads the run's
conclusion. The design keeps both without a settings change:

1. **`checks` is the job that `needs` the three work jobs.** By default a job whose needed job fails
   is **skipped**, and GitHub treats a skipped required status check as passing ("a job that is
   skipped will report its status as Success", GitHub documentation on required status checks).
   With `needs` alone, a red browser job would therefore leave `checks` skipped, and the merge
   would be allowed. That is exactly the failure to prevent.
2. **`if: always()`** makes `checks` run whatever its needs concluded: success, failure, cancelled
   or skipped. Its one step reads `RESULTS: ${{ join(needs.*.result, ' ') }}` through `env`, and runs
   `test "$RESULTS" = "success success success"`. Any `failure`, `cancelled` (also a timed-out job)
   or `skipped` result makes it exit 1, so `checks` is red. A work job missing from `needs` yields
   two entries, and the test fails as well. The comparison does not depend on the order of the
   entries.
3. **The run's conclusion** is failure whenever any job fails, so the merge tooling's gate holds
   independently of `checks`.
4. **Cancellation.** When a newer push cancels the run (`cancel-in-progress`), `always()` still runs
   `checks`. It sees `cancelled` and fails, and that commit is superseded anyway. `!cancelled()`
   was rejected, because it would let a cancelled run leave `checks` skipped, which reads as passing
   for that commit.

The work jobs carry no job-level `if:` and no `needs`, so none of them can be skipped by a
condition or by another job's failure. `continue-on-error` is refused anywhere in the file, at step
and at job level.

### 11.3 What the workflow checker enforces now

`scripts/check-ci-workflow.mjs` keeps every guarantee it had and extends them per job:

- **Unchanged:** read-only permissions; no secret and no credential in any URL; trust
  authentication on the services; the checkout does not persist credentials; the restore drill is
  chained in the integration step; the Redis isolation line is inside that step's `env:`; the
  documentation-only condition only on code-only steps.
- **Jobs and commands:** exactly the jobs `static`, `integration`, `browser` and `checks`. Each work
  job runs its root commands in order. `ci:prepare` comes right after the install, and the FFmpeg
  step comes right after that only in `static` and `integration`. Nothing else runs with `pnpm`, and
  no foreign step runs.
- **Job settings:** each job has exactly its services; a work job has no job-level `if:` or
  `needs`; every job has a `timeout-minutes`; the concurrency group and `cancel-in-progress` are
  unchanged.
- **The gate:** `checks` is named `checks`, needs exactly `[static, integration, browser]`, runs
  `if: always()`, and has exactly the one gate step with its `RESULTS` env. It has no checkout, no
  action and no service.

New tests prove that each of these weakenings fails:

- a job removed, or a fifth job added;
- the browser job made non-blocking with `continue-on-error`, at job or at step level;
- `checks` without one of its needs, without `if: always()` or with another condition, with a gate
  step that always passes, or renamed;
- a command dropped from a job, or moved to another job;
- a work job that waits for another, carries a condition, lacks its timeout or has the wrong
  services;
- FFmpeg in the browser job;
- a condition on the gate step (a skipped only step would leave `checks` green);
- a `defaults:` block or a `shell:` anywhere;
- an action outside `actions/checkout`, `pnpm/action-setup`, `actions/setup-node` and
  `actions/cache` at `v4` (or those three setup actions out of order), or a non-pnpm run step in a
  work job;
- `cancel-in-progress` turned off.

**Amendment (2026-11-30, owner decision, founder round 32).** The browser job may carry one
`actions/upload-artifact@v4` step, right after `pnpm test:e2e`, that runs only on failure and keeps
the Playwright `test-results` directories for 7 days. The checker allows that action and its one
condition in that one place and shape only (`CI_ARTIFACT_STEP_MISPLACED`,
`CI_ARTIFACT_STEP_INVALID`); the record is in `docs/implementation/FIX-DEP-006-plan.md` section 4.

### 11.4 Billed minutes per run (estimates)

GitHub bills each job separately and rounds each up to the whole minute. Setup (checkout, pnpm,
Node, cache restore and install) is repeated in every job, along with the service start-up and the
builds a job's Turborepo tasks need.

| Layout | Wall time | Billed minutes per full run |
| --- | --- | --- |
| Before: one job (#499) | 54 min | about 54 to 55 |
| Two jobs: A = static + integration, B = browser | about 37 min | about 37 + 21 + 1 = **59** |
| **Three jobs (this change)**: static, integration, browser + gate | **about 22 to 24 min** | about 18 + 22 to 23 + 20 to 22 + 1 = **61 to 64** |

The two-job split misses the target. Job A is the static work plus integration, about 37 minutes.
The three-job split brings the longest job under 25 minutes for about 2 to 5 more billed minutes
than two jobs. A documentation-only pull request costs about 13 billed minutes before and about 18
after: static runs its steps, and the other two set up, skip and stop, at about 2 minutes each plus
the 1-minute gate.

**Monthly effect (estimate).** The change adds about 7 to 10 billed minutes per full run, which is
13 to 19 percent more run minutes. At about 40 runs a day (1,200 a month), that is **about 8,400 to
12,000 more minutes a month**. At GitHub's published rate for the standard Linux runner, $0.008 a
minute (check the account's current rate and any included minutes), that is **about $67 to $96 more
a month**.

The baseline needs a caution. At 40 full one-job runs a day, the bill before this change would
already be about 64,800 minutes, or about $518 a month, far above the repository's $100 monthly
Actions budget. Either most runs are shorter (cache hits, documentation-only runs, cancelled
superseded runs), or the account has included minutes. Over the next week, read the real minutes
from the billing page against the run count. The percentage (13 to 19 percent more) is the more
reliable figure. Three Turborepo cache lineages also use more of the repository's 10 GB cache
storage. Older entries are evicted first, and nothing in this change pays for extra storage.

### 11.5 Not done

- **A fourth job,** for example splitting lint from the unit tests. `static`, at about 17 minutes,
  is not the longest job, so a fourth job would add setup minutes and save no wall time.
- **Sharding the browser suites** across jobs. The specs share global server state (section 7), so
  each shard would need its own API, database and web servers, plus a decision on which specs may
  run apart. The integration job is the longest anyway.
- **Larger runners.** These are new spend and would need the owner's decision.

## 12. The Commerce suite (2026-12-29)

Commerce had become the longest part of the `rest` job: 943 to 1,224 s on GitHub, alone at the end
for 1 to 5 minutes, in a job limited to 30 minutes. No workflow file, limit or required check changes,
and no test is removed, skipped or loosened: 45 files and 1,884 tests before and after.

**Where the time went** (one worker, local PostgreSQL 16 in a container, shared machine, 801 s):

| Part | Time |
| --- | --- |
| `payouts.integration.test.ts`, one file | 331 s |
| of it, five tests that try every order of up to three reports (5,910 rows each) | 225 s |
| resetting the database before and after each file | 166 s |

The five tests wait for the database, not for a clock: about 370,000 short statements each, most of
the time in planning and round trips.

**What changed**

- `workers: 3` for the package, the same mechanism as section 3.2: each worker has its own database
  (`<base>__domain_commerce_w1` to `_w3`) and still runs one file at a time. The package uses no Redis.
  One wait that read `pg_stat_activity` for the whole server now names its own database; the others
  already did.
- `tearDown` of `@fixora/platform-database/testing` asks once which declared objects exist and drops
  40 to a transaction, one statement each, in the same order, still never with `CASCADE` and after the
  same marker check. Before, each of about 500 objects took two transactions. An empty reset fell from
  about 450 ms to 10 ms and a full one from about 1.1 s to 0.3 s. Every package's suites gain this.
- The five tests record the reports that rows have in common once, with a savepoint for each branch,
  and use ten payouts side by side instead of six. Each now also checks that all 5,910 rows were
  judged, once each.

**Result:** old and new run one after the other on the same busy machine took 1,208 s and 438 s.
Three runs with the files in random order passed (381, 483 and 495 s).

**Not done:** a migrated template database per file, for the reason in section 7 (each file still
proves that the migrations apply from empty; about 1.3 s a file). The payouts file is now the limit,
since one file cannot be divided between workers; splitting it means moving its shared helpers.
