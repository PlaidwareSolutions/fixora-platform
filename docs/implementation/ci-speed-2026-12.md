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

| Change | Where |
| --- | --- |
| Browser suites in four parts, each on its own runner with its own PostgreSQL, API and web servers | `ci.yml` matrix, `scripts/ci-suites.mjs` |
| Integration in three parts: every package but the API (four at a time, then the restore drill), and each half of the API's files | same |
| Pull requests confined to domain packages, the five web apps and documentation run only the affected packages' integration suites | `scripts/ci-prepare.mjs` (`scope`), `scripts/ci-suites.mjs` |
| Draft pull requests run no work job; `ready_for_review` runs the gate | `ci.yml` |
| Only pull request runs cancel a superseded run; each `main` push has its own group and runs to the end | `ci.yml` |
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
in this pull request's runs.

Every part first lists the main config's projects and the packages with a `test:e2e` script and
fails unless they are exactly the ones assigned, so a new project or browser suite cannot be left
out silently.

### 2.2 Affected scope

`affected` applies only to a pull request whose every changed path is documentation, a file inside
one `domains/<name>/` package or one of the five web apps (never a `package.json`). Everything else
is `full`: the API, the two workers, `platform/` (migrations included), `packages/`, `contracts/`,
`tests/`, `scripts/`, `.github/`, the lockfile and other root files; a push to `main`; an unreadable
diff. Under `affected` the integration parts run the changed packages and their dependents
(`turbo ls --filter=...[origin/<base>...HEAD]`); the API depends on every domain, so a domain change
still runs both API halves. The restore drill reads only `platform/database` and `scripts/recovery`,
which are `full` paths, so it runs only in the full scope. The browser suites always run in full:
the specs cross apps (`ci-run-time-2026-11.md` section 7).

### 2.3 Drafts and cancellation

A draft runs no work job, so `checks` is red (not green, not skipped) until the pull request is
marked ready, which runs everything. A skipped required check would count as passing, so the gate is
left unchanged on purpose.

Each `main` push now runs in its own concurrency group. Two main runs can overlap; merges stay one at
a time (the coordinator waits for `main`'s CI and the deploy), and smoke check (10) fails a service
left behind `main` if a deploy is ever skipped or overtaken.

### 2.4 Turborepo arguments

Turborepo passes `--` arguments to every task of a run, dependencies included (a `--dry=json` of
`test:integration --filter=@fixora/api -- --shard=1/2` showed `--shard` on 42 build tasks). A
sharded task therefore runs in two calls: its direct dependencies (read from `--dry=json`, so
`turbo.json` stays the one source), then the task alone with `--only` and the shard arguments.

## 3. Timing

Recorded on the pull request from its own runs (full scope, because it changes the workflow).

## 4. Not done

- **Browser parts by the affected graph.** Rejected again for the reason in the November document.
- **More API halves.** Two halves bring the API under the `rest` part; revisit if `rest` stops being
  the longest integration part.
- **A smaller static job.** At 3.6 minutes warm it is not the critical path.
