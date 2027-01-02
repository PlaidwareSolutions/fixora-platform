# CI speed, December 2026

**Status:** implemented by the pull request that adds this file. Owner go-ahead of 2026-12-01
(batch 0 of the parallel-delivery plan, CI thread). Follows `ci-run-time-2026-11.md`.

## 1. Starting point

Measured from GitHub Actions, 2026-11-17 to 2026-12-01: 505 CI runs for 170 merged pull requests;
77 of 155 `main` runs cancelled (each one a skipped Railway deploy, because `ci.yml` cancelled
superseded runs on every ref). Run 46586539092 (2026-12-01, `main`, warm cache):

| Job | Time | Longest step |
| --- | --- | --- |
| static | 3m36s | `pnpm test` 59s |
| integration | 15m44s | `@fixora/api` 99 files, 505 s, started last |
| browser | 22m12s | `pnpm test:e2e`, 838 tests on one worker, 21.1 min |

## 2. What changed

The integration parts described in sections 2 to 4 were replaced on 2027-01-02: see section 7.

| Change | Where |
| --- | --- |
| Browser suites in four parts, each on its own runner with its own PostgreSQL, API and web servers | `ci.yml` matrix, `scripts/ci-suites.mjs` |
| Integration in three parts: every package but the API (four at a time, then the restore drill), and each half of the API's files | same |
| Pull requests confined to domain packages, the five web apps and documentation run only the affected packages' integration suites | `scripts/ci-prepare.mjs` (`scope`), `scripts/ci-suites.mjs` |
| Draft pull requests run no work job; `ready_for_review` runs the gate | `ci.yml` |
| Only pull request runs cancel a superseded run in progress; `main` runs always finish, in merge order | `ci.yml` |
| Smoke check (10): a service behind the newest `main` commit fails | `scripts/railway/smoke.mjs` |
| The contract holds the new shape | `scripts/check-ci-workflow.mjs` |

### 2.1 Browser parts

| Part | Runs | Tests |
| --- | --- | --- |
| 1 | `chromium` + `pwa`, shard 1/2 | 191 |
| 2 | `chromium` + `pwa`, shard 2/2, then the operations and management suites | 173 + 106 |
| 3 | `technician` + `technician-pwa`, `--no-deps`, shard 1/2 | 241 |
| 4 | `technician` + `technician-pwa`, `--no-deps`, shard 2/2 | 233 |

The `technician` projects depend on `chromium` only so that `chromium`'s fail-closed specs run
before the technician specs activate fixture policies on the one shared database
(`ci-run-time-2026-11.md` section 7). Each part now has its own database, so there is nothing to
order across parts, and with Playwright sharding a dependency project runs in full in every shard
(`--list` showed all 346 `chromium` tests in each of four shards). Within a part, specs still run on
one worker in file order, a subset of the old order, so a spec that needs fixtures ABSENT still sees
them absent. A spec that relied on an earlier file having created state would fail here; none did
in this pull request's runs. Rule from here on: a technician spec must not rely on state that a
`chromium` spec creates.

Every part first lists the main config's projects and the packages with a `test:e2e` script and
fails unless they are exactly the ones assigned, so a new project or browser suite cannot be left
out silently.

### 2.2 Affected scope

`affected` applies only to a pull request whose every changed path is documentation, a file inside
one `domains/<name>/` package or one of the five web apps (never a `package.json`). Everything else
is `full`: the API, the two workers, `platform/` (migrations included), `packages/`, `contracts/`,
`tests/`, `scripts/`, `.github/`, the lockfile and other root files; a push to `main`; an unreadable
diff. Under `affected` the integration parts run the changed packages and their dependents
(`turbo ls --filter=...[origin/<base>...HEAD]`), widened by the task-level dependencies in
`turbo.json`: `@fixora/api#test:integration` depends on `@fixora/worker#build` (the API suites start
the built worker), so any change that affects the worker (for example a change to the Ecosystem
domain, which the API does not import) still runs both API halves. The diff is read with
`--no-renames`, so a file moved out of shared code lists its old path too and keeps the scope
`full`. The restore drill reads only `platform/database` and `scripts/recovery`,
which are `full` paths, so it runs only in the full scope. The browser suites always run in full:
the specs cross apps (`ci-run-time-2026-11.md` section 7).

### 2.3 Drafts and cancellation

A draft runs no work job, so `checks` is red (not green, not skipped) until the pull request is
marked ready, which runs everything. A skipped required check would count as passing, so the gate is
left unchanged on purpose.

`main` runs share one concurrency group with `cancel-in-progress` off, so a running `main` run is
never cancelled and runs finish in merge order: an older commit can never deploy after a newer one.
GitHub still drops a `main` run that is waiting while a newer one queues (three merges inside one
run). The newer commit's build holds the dropped commit's changes; if the newer commit is
documentation only and deploys nothing, smoke check (10) fails the services left behind `main`, and
merges stay one at a time in any case (the coordinator waits for `main`'s CI and the deploy).

### 2.4 Turborepo arguments

Turborepo passes `--` arguments to every task of a run, dependencies included (a `--dry=json` of
`test:integration --filter=@fixora/api -- --shard=1/2` showed `--shard` on 42 build tasks). A
sharded task therefore runs in two calls: its direct dependencies (read from `--dry=json`, so
`turbo.json` stays the one source), then the task alone with `--only` and the shard arguments.

## 3. Timing

First run of the new layout: run 46600236290 (pull request #539, full scope, because it changes the
workflow), against run 46586539092 (section 1).

| Job or part | Before | After | Suites |
| --- | --- | --- | --- |
| static | 3m36s | 2m10s | unchanged |
| integration, API half 1 / half 2 | (8.4 min of suites inside 15m44s) | 3m49s / 3m50s | 50 / 49 files |
| integration, rest (with restore drill) | | 8m44s | every other package |
| browser parts 1 / 2 / 3 / 4 | 22m12s | 5m14s / 7m02s / 7m15s / 6m36s | 191 / 173 + 106 / 241 / 233 tests |
| **whole run (to `checks`)** | **22m19s** | **8m52s** | 838 + 106 browser tests, 99 API files |

The `rest` integration part is now the critical path. Under the `affected` scope it runs only the
changed packages, so a typical domain pull request should finish closer to the browser parts.

## 4. Not done

- **Browser parts by the affected graph.** Rejected again for the reason in the November document.
- **More API halves.** Two halves bring the API under the `rest` part; revisit if `rest` stops being
  the longest integration part.
- **A smaller static job.** At 3.6 minutes warm it is not the critical path.
- **Cache size.** Each part keeps its own Turborepo cache lineage (eight in all) in the repository's
  10 GB Actions cache. Watch for evictions; if they appear, let the parts of one job share a
  lineage.

## 5. Smoke check (10)

Every service the earlier checks accepted must serve a build that no watched path (and no
migration) has changed since, up to the newest `main` commit. A service behind `main` fails. It is
ambiguous (exit 2) while that commit's `checks` run is unfinished or passed less than 15 minutes ago
(its deploy may still be starting); when `main` is red the failure says so. A newest commit with no
`checks` run at all stays ambiguous.

## 6. Tolerance: browser system packages (2026-12-01)

`pnpm e2e:install` runs `scripts/e2e-install.mjs`. The Chromium download must succeed. The system
packages (`playwright install-deps chromium`) get three attempts of at most four minutes each, 30
and 90 seconds apart. If all three fail, the step still passes, with a `::warning::` annotation that
names the exit status and the runner's sans-serif font, but only when Chromium launches headless and
loads a page without those packages. This is the one tolerated failure inside a work job's commands.
It exists because an Ubuntu mirror outage (apt exit 100, main 31051f39, #560, #566) failed browser
parts whose suites did not need the missing packages, which are mostly optional fonts. A permanent
install-deps failure shows up as the same annotation on every run; treat a repeat on `main` as a
defect. `scripts/ci-media-tools.mjs` runs `apt-get` without retries and is not covered yet.

## 7. Integration parts by package (2027-01-02)

Measured over the 45 newest green full runs (2026-12-31 to 2027-01-02), median minutes: `rest` 29.1 (longest 39.3), browser 1
to 4 24.4, 16.8, 20.0 and 18.3, `api-1` 10.1, `api-2` 10.7, `static` 6.0, the whole run 35.2. In three
runs read in full, the Commerce suites took 24 to 27 of the 26 to 34 minutes of `rest`, and one file,
`payouts.integration.test.ts`, 21 to 23 of them.

The three integration parts are therefore `rest` (every package but two, and the restore drill),
`commerce` and `api` (whole). The number of runners stays the same, and so does the one required
status, `checks`. The same suites run. To be measured on the first runs: no part was timed in this
form before. What bounds `commerce` is the payouts file, because a file runs on one worker.
