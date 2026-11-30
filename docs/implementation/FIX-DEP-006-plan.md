# FIX-DEP-006 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-DEP-006.md` (CI pipeline and protected main branch; Wave 0, sequence 35 of 41, P0; owner `ci`; dependencies FIX-REPO-001 and FIX-REPO-005, both DONE).
**Pulled forward** from sequence position 35 to run alongside FIX-PLAT-008 by product-owner decision of 2026-10-31 (handover decision 6, recorded on pull request #63): no automated check runs on pull requests today and `main` is unprotected.
**Branch and PR:** `req/FIX-DEP-006-ci-pipeline`, from `main` `4af752ad943a4278d50d1cf0589e34399a53a475`.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Every pull request must run the repository's own checks automatically, and a failing check must block the merge. The checks already exist as root commands (Repository and Workspace Specification section 9); the Initial Deployment Specification section 34 lists the pipeline every pull request should run, and its section 35 names the architecture suite as the gate, which `pnpm test:architecture` already is (FIX-REPO-005). What is missing is the workflow that runs the commands on every pull request and on `main`, and the branch protection that makes the resulting status required. The PWA manifest and offline-sync checks of section 34 have no root command yet (no client requirement has created them); `test:contract` and `test:e2e` resolve to no task yet. They are recorded here, not invented, and join the gate when their owning requirements create them.

Authority read: Architecture Constitution sections 27, 28, 30 and 34; Initial Deployment Specification sections 34 to 36; Repository and Workspace Specification sections 9, 12 and 14; Operating Manual sections 13 and 23; `engineering/control/README.md` for the existing path-filtered workflow.

### 1.2 Decisions

| ID | Decision | Outcome |
| --- | --- | --- |
| D1 | One sequential job or a matrix | **One job, sequential**, in the order `install, lint, format:check, typecheck, test:architecture, test, build, bundles:check, db:validate, test:integration`. One status to require (`checks`), simplest to read, within free-tier minutes. Split only if a run exceeds roughly fifteen minutes |
| D2 | Integration suites in CI | **Yes.** A `postgres:16` service container (the version the FIX-DATA records tested against) with trust authentication, reachable only inside the job; `DATABASE_URL` names it with no password. The database suites and migration checks therefore run on every pull request, closing finding SEC-13 of FIX-SEC-001. No repository secret is read; one Turborepo task at a time, because the suites share that database (FIX-SEC-003 S-11 / D-11) |
| D3 | Branch protection | **Owner action; AC-01 is not met until it exists.** It requires the GitHub plan upgrade (handover decision 6). Once available: require the `checks` status, require a pull request before merging, forbid force pushes and deletions, require conversation resolution; configured in GitHub and recorded in section 2. Until then the requirement stays `IN_PROGRESS (implemented; awaiting branch protection)` and is never marked DONE on process alone |
| D4 | The existing `engineering-control-check.yml` | **Kept.** It covers planning documents and engineering-control tooling on a path filter and does not overlap with the root checks |
| D5 | Deliberate-failure proof (AC-03) | A deterministic root check, `scripts/check-ci-workflow.mjs`, with tests under `pnpm test`: it reads the workflow and fails on a missing or reordered command, an unfrozen install, a foreign run step, `continue-on-error`, a write permission, a persisted checkout credential, a secret, a password or a missing trigger. Plus, once protection exists, one deliberately failing pull request whose merge is blocked, recorded by its API state and then closed |
| D6 | Third-party actions | Only `actions/checkout@v4`, `actions/setup-node@v4` and `pnpm/action-setup@v4`, as the existing workflows already use the first two; pnpm's version comes from `packageManager`, Node's from `.nvmrc` |

### 1.3 Scope

**In:** `.github/workflows/ci.yml`; `scripts/check-ci-workflow.mjs` and its test (run by `pnpm test` through `workspace:test`); the README root-commands note; this record; the requirement status. **Out:** deployment, Railway, Cloudflare, remote caches, any change to a root command or a package, any change to the OpenAI review workflow or the engineering-control check.

### 1.4 Design

The workflow runs on `pull_request` and on `push` to `main`, with `permissions: contents: read`, one concurrency group per ref with cancellation, telemetry off, a 25-minute timeout, a non-persisting checkout, a frozen install, then the ten root commands in order; the integration step alone receives `DATABASE_URL`. Any failing step fails the job and the `checks` status; nothing continues on error. The file reads no secret and contains no credential: the service uses `POSTGRES_HOST_AUTH_METHOD: trust` and the URL carries only a user and a database name.

### 1.5 Tests

`scripts/check-ci-workflow.test.mjs`: the real workflow produces no finding and its `pnpm` steps equal the required list; eleven deliberately weakened variants each produce the expected finding code; an unreadable path is an error, never a pass. The workflow itself is exercised by GitHub on this pull request.

### 1.6 Architecture gate

No entity, table, event, endpoint, policy, vendor or secret. The gate enforces existing rules; it decides none. No ADR trigger of Constitution section 31.

### 1.7 Risks

| Risk | Handling |
| --- | --- |
| The gate is green but not required, so a merge can still bypass it | D3: explicit, honest status until protection exists; the operating model keeps merges human until then |
| `main` is red today (PR #60 failures), so the first runs fail | Expected and desirable: the gate reports what the local run already shows; PR #64 returns `main` to green |
| A future root command is forgotten | `REQUIRED_COMMANDS` in the checker is the contract; adding a command means updating the list and the workflow together, which the test enforces |
| CI minutes or a slow run | One job, pnpm store cache through `setup-node`, Turborepo local cache per run; split if over fifteen minutes |

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-DEP-006-ci-pipeline` from `main` `4af752a`, pull request #65. Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0, and on GitHub by the workflow itself.

### 2.1 Files

| Path | Change |
| --- | --- |
| `.github/workflows/ci.yml` | new: the gate (section 1.4) |
| `scripts/check-ci-workflow.mjs`, `scripts/check-ci-workflow.test.mjs` | new: the shape check and its 6 tests, run by `pnpm test` through `workspace:test` |
| `README.md` | new "Continuous integration" section |
| `packages/eslint-config/vitest.config.js` | new: 60-second test timeout for the ESLint fixture suite (minimum supporting work, see section 2.2) |
| `packages/tsconfig/vitest.config.js` | new: 60-second test timeout for the preset compile fixtures (minimum supporting work, see section 2.2) |
| `docs/requirements/wave-0/FIX-DEP-006.md` | status `IN_PROGRESS (implemented; awaiting branch protection for AC-01)` |
| this record | sections 1 and 2 |

Untouched: every package, every root command, `turbo.json`, `pnpm-workspace.yaml`, the lockfile, `engineering-control-check.yml`, `engineering-phase1-review.yml`, the progress report (PR #64 rewrites it; the post-merge reconciliation records this requirement).

### 2.2 Commands and results

| Command | Result |
| --- | --- |
| `node scripts/check-ci-workflow.mjs` | OK: 10 root commands in order, read-only permissions, no credential |
| `node --test scripts/check-ci-workflow.test.mjs` | 6 of 6 |
| `pnpm workspace:test` | 284 of 285; the one failure is the inherited `progress-metrics` real-repository test that PR #64 fixes |
| `pnpm exec eslint scripts/check-ci-workflow.mjs scripts/check-ci-workflow.test.mjs` | clean; root `pnpm lint` still carries the two inherited ESLint errors of PR #60 |
| `node scripts/scan-secrets.mjs` (after staging, since it reads the git index) | OK |
| `node scripts/engineering-control/check-planning-docs.mjs` | Planning docs OK |
| Prettier on the changed files | clean |
| GitHub Actions run 41178045066 on the first commit of PR #65 | containers initialised (PostgreSQL service healthy), checkout, `pnpm/action-setup`, `setup-node`, frozen install all succeeded; `pnpm lint` failed: **the secret scanner found a connection URL with a password in `scripts/check-ci-workflow.test.mjs`** (a test fixture written as one literal; the local scan had passed only because the file was not yet in the git index). The gate caught a real defect in its own pull request on its first run. Fixed in the follow-up commit by composing the fixture from parts; the inherited ESLint errors remain until PR #64 merges |
| GitHub Actions run 41178655157 on the branch rebased onto `main` `e423c56` (PRs #64 and #61 merged) | `pnpm lint`, `format:check`, `typecheck` and `test:architecture` passed; `pnpm test` failed in the progress-metrics evidence suite with "no usable main ref among: origin/main, main": `actions/checkout` checks out the pull request's merge commit shallowly, without `origin/main`, which that suite reads by design (Operating Manual section 24). Fixed by `fetch-depth: 0` on the checkout, as the Phase 1 review workflow already does. A gate that fails closed when it cannot see `main` is the intended behaviour; the fix gives it the view |
| GitHub Actions run 41179041687 on `fcec59e` | `pnpm lint`, `format:check`, `typecheck` and `test:architecture` passed; `pnpm test` failed because the first fixture test of `@fixora/eslint-config` took 6.7 seconds on the shared runner under Turborepo's parallel tasks and exceeded Vitest's five-second default (1.1 seconds locally). Minimum supporting fix: `packages/eslint-config/vitest.config.js` sets a 60-second test and hook timeout for that package, whose tests run the real ESLint engine with type-checked rules. No test logic changed |
| GitHub Actions run 41179423762 on `cbb92b4` | the same stages passed; `pnpm test` failed because the Next.js preset test of `@fixora/tsconfig`, which compiles a fixture with the real TypeScript compiler and DOM libraries, took 5.5 seconds on the runner and exceeded the five-second default. Same minimum fix: `packages/tsconfig/vitest.config.js` with a 60-second timeout. These two packages are the only ones whose tests run a compiler or lint engine on fixtures; every other suite is in-process unit tests |
| GitHub Actions run 41179787723 on `e1811f9` | every stage through `pnpm db:validate` passed, the first time the gate reached the integration step; `pnpm test:integration` failed in the audit suite with "A database statement failed": Turborepo ran the database and audit integration suites in parallel against the one shared test database, whose schemas each suite drops and recreates, the hazard FIX-SEC-003 recorded as finding S-11 and answered with decision D-11 (run the audit suite separately). Fix: the step runs `pnpm test:integration --concurrency=1`; the checker's required command list and the README say so |
| GitHub Actions run 41180225291 on `496a67e` | **all stages passed**: frozen install, `lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `db:validate`, and `test:integration --concurrency=1` with 41 database and 7 audit integration tests against the PostgreSQL 16 service. The gate is green end to end on a pull request for the first time |

### 2.3 Acceptance criteria

| AC | Status | Evidence |
| --- | --- | --- |
| AC-01 a failed required gate blocks merge | met (2026-11-01) | the owner upgraded the GitHub account to Pro; branch protection on `main` per D3 (section 2.5); deliberately failing pull request #134: CI run 41354756296 failed and the merge was refused ("the base branch policy prohibits the merge", mergeState BLOCKED); closed unmerged |
| AC-02 Constitution | met | no entity, vendor, secret or decision introduced; read-only token |
| AC-03 deliberate failure caught | met | 11 weakened workflow variants fail the shape check; the gate's own runs caught a credential-shaped fixture, a shallow checkout, two timeouts and the shared-database concurrency hazard before any of them could reach `main` |
| AC-04 root checks green | met | run 41180225291 on `496a67e`: every root check green on the pull request, including the integration suites against a real PostgreSQL |
| AC-05 config, docs, no secret | met | README section, this record, `pnpm secrets:scan` OK, no secret read by the workflow |
| AC-06 completion report | met | this section |

### 2.4 Lifecycle and follow-ups

Closed to DONE on 2026-11-01 by this follow-up commit (section 2.5): branch protection exists and pull request #134 was shown blocked. Originally: requirement `IN_PROGRESS`, to be closed once branch protection exists and one deliberately failing pull request is shown blocked. The owner's actions: merge PR #64, then PR #61 and this PR (each rebased), and upgrade the GitHub plan. Lesson recorded for the operating model: run `pnpm secrets:scan` after `git add`, since it scans the index, not the working tree.

## 3. Amendment: CI cycle time (2026-11-01, owner decision)

The owner approved reducing the time each pull request waits on the gate, without spending more GitHub Actions minutes (parallel jobs were declined). Two changes, in pull request `tooling/ci-cycle-time`:

- **Turborepo's task cache is kept between runs** (`actions/cache` on `.turbo/cache`). A task whose inputs are unchanged is replayed instead of run again; Turborepo hashes every input, so a hit is exact. `scripts/ci-prepare.mjs` removes entries written more than a week ago so the cache does not only grow.
- **A documentation-only pull request skips the code-only steps** (typecheck, the architecture gate, the build, the bundle, contract and migration checks, the integration suites) and still runs the install, `lint` (with the secret scan), `format:check` and `test` (with the progress-report and planning checks). The scope fails toward the full gate: a push to `main`, any non-documentation path or an unreadable diff runs every step.

`scripts/check-ci-workflow.mjs` enforces both: `pnpm ci:prepare` runs once right after the install, only the listed code-only steps may carry the one documentation-only condition, and lint, format:check and test can never be skipped. The required command list and its order are unchanged.

### 2.5 Branch protection and closure (2026-11-01)

The owner upgraded the PlaidwareSolutions GitHub account to Pro the same day, which made branch protection available on this private repository. Applied to `main` through the GitHub API, exactly as D3 lists, plus one engineering choice:

| Setting | Value |
| --- | --- |
| Required status checks | `checks` (the CI job), not strict (a branch need not be rebased on the newest `main`) |
| Pull request before merging | required, 0 approving reviews (the engineering lead merges routine pull requests under the delegated rule; the owner's approval of reserved pull requests is recorded on the pull request) |
| Force pushes, deletion of `main` | refused |
| Conversation resolution | required |
| Enforce for administrators | on (engineering choice: no account, the engineering lead's included, can merge past a failing check; the owner can turn it off in the repository settings for an emergency) |

Proof of AC-01: pull request #134 added a deliberately unformatted file; CI run 41354756296 failed at `pnpm format:check`, and `gh pr merge` was refused with "the base branch policy prohibits the merge" (mergeState BLOCKED). The pull request was closed unmerged and its branch deleted. Requirement record DONE with its boxes ticked; FIX-DEP-007, which depends on this requirement, becomes eligible once the reconciliation lands.

## 4. Amendment: browser failure artifacts (2026-11-30, owner decision, founder round 32)

Owner decision, founder round 32, 2026-11-30 ("Allow, 7 days"): when a step of the `browser` job has failed, one `actions/upload-artifact@v4` step right after `pnpm test:e2e` uploads the Playwright traces and screenshots the suites already keep on failure (`tests/e2e/test-results`, `apps/operations/test-results`, `apps/management/test-results`, Playwright's default output next to each config's `package.json`) as `e2e-test-results`, kept 7 days, under `if: failure() && steps.scope.outputs.docs_only != 'true'`. The step runs only after a failure, so it cannot turn a passing job red, and a failed job stays failed whatever the upload does; `checks` reads the job's conclusion and is unchanged. A cancelled or timed-out job uploads nothing (`failure()` is false after a cancellation). The repository is public, so the artifact is downloadable by any signed-in GitHub user; the job reads no secret and the harness uses fixture identities and tokens only, which must stay so or the step be removed first. `scripts/check-ci-workflow.mjs` allows this one action and this one condition and nothing wider: the action only in `browser`, at most once, only as the step right after the browser suites (`CI_ARTIFACT_STEP_MISPLACED` otherwise); exactly the keys `uses`, `if` and `with`, exactly the inputs `name: e2e-test-results`, `path`, `if-no-files-found: ignore` and `retention-days` of 1 to 7, a `path` of relative `test-results` directories only (no `.`, `..`, glob, `~` or `$`), no `${{ }}` expression and no `continue-on-error` in the step (`CI_ARTIFACT_STEP_INVALID` otherwise). Every other rule of the checker is unchanged.

**Review fix round (2026-11-30).** The checker reads the workflow line by line, so a valid YAML form it misread could hide a step from it. It now fails closed: the file must use LF line endings, and each job's `steps:` (its last key) may hold only `- key: value` steps at six spaces, their lines at eight or more, and comments, or the finding is `CI_STEPS_UNREADABLE` (a bare `-`, a flow-style step, steps at another indent, a comment at less than six spaces followed by more lines, or a step line after a six-space comment that ended its step). Every line of the file that names `upload-artifact` must lie inside the one validated browser step (`CI_ARTIFACT_STEP_MISPLACED` otherwise), and the action and its condition are exempt only when that step validates without a problem, the condition by its exact line number. **Known limit (M3):** on "Re-run failed jobs", `upload-artifact@v4` may refuse a second artifact named `e2e-test-results` in the same run (not verified); the contract keeps a fixed name and refuses `overwrite` and `continue-on-error`, so a re-run's traces may be lost, and the job's conclusion is unaffected, since the step runs only in a job that has already failed. **Pre-existing limits, now closed (review rounds 2 and 3, 2026-11-30):** (1) a `run:` or `uses:` written on a later line of its step (for example after `- name:`) escaped `CI_COMMANDS_MISMATCH`, `CI_FOREIGN_RUN_STEP` and `CI_FOREIGN_ACTION`; every step's first key must now be `run` or `uses`, and no other `run` or `uses` key may appear in a step. (2) Flow-style steps are refused in every job. (3) A plain-scalar value continued on the next, more-indented line was read as its first line only (for example the gate step followed by `|| true`, or an `if:` followed by `&& false`); a line under a step is now accepted only as an eight-space key, a ten-space key under an empty-valued eight-space key other than `run` and `if` (`with:`, `env:`), or a line of a ten-space `|` block-scalar input. (4) A `steps:` line carrying a value, anchor or comment, or a job without exactly one `steps:` line at four spaces, switched the step reader off; both are now refused. All under `CI_STEPS_UNREADABLE`. **What the line reader still cannot see, as far as known:** keys outside `steps:` are still read by single-line patterns (job-level keys such as `needs:`, `if:` and `timeout-minutes:`, the `on:`, `permissions:` and `concurrency:` blocks, and service definitions), so a value continued on a following line or a YAML anchor, alias or merge key there is not resolved; a `${{ }}` expression is checked as text and not evaluated; the reader does not resolve anchors or aliases, so an alias inside a step is read as its literal text, not as the value it stands for (an alias in the place of a `run`, `uses` or `if` value is read as that text and fails the exact-value checks; an alias elsewhere is not followed); and several presence checks match text anywhere in the file or job, so a comment can satisfy them: `DATABASE_URL`, `REDIS_URL`, `id: scope` and `POSTGRES_HOST_AUTH_METHOD: trust`. The bans on `${{ }}` in the upload step, on `continue-on-error` and on `secrets.` are also text matches, so a comment that mentions them is refused, which is the safe direction. **Closed in review round 4 (2026-11-30):** a quoted or flow value left open on a step's line (YAML continues it over the next lines, which the reader took as keys) is refused under `CI_STEPS_UNREADABLE`, and `persist-credentials: false` is now checked as a ten-space key directly under each checkout step's `with:`, no longer as text anywhere in the job.
