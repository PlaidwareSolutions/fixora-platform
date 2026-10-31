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
| D2 | Integration suites in CI | **Yes.** A `postgres:16` service container (the version the FIX-DATA records tested against) with trust authentication, reachable only inside the job; `DATABASE_URL` names it with no password. The database suites and migration checks therefore run on every pull request, closing finding SEC-13 of FIX-SEC-001. No repository secret is read |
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

## 2. Phase 2 implementation record

Appended after implementation and verification.
