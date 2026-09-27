# FIX-REPO-001 - Implementation Record

**Requirement:** FIX-REPO-001 - Initialize pnpm/Turborepo monorepo
**Wave / Sequence:** 0 - Platform Foundation / 01 of 41
**Branch:** `req/FIX-REPO-001-initialize-monorepo`
**Plan approved:** 2026-09-27
**Status:** DONE. Implementation and configuration review approved 2026-09-27 (see section 2)

This record does not override architecture authority. The Master Requirements Catalog is an
authoritative baseline and is not modified by this requirement; completion evidence lives here and
in `docs/requirements/wave-0/FIX-REPO-001.md`.

## 1. Approved Plan

### 1.1 Understanding

Create the root pnpm and Turborepo workspace with a pinned toolchain, the root command contract and
the approved top-level folder skeleton. No application, domain, platform, data, event or
deployment functionality. The repository must install deterministically, keep the Architecture
Constitution satisfied, and prove that a deliberate structural violation is caught automatically.

### 1.2 Sources read

- `CLAUDE.md`; Architecture Constitution; Claude Build System Reference; Claude Engineering
  Operating Manual; Requirement and Claude Prompt Templates.
- Repository & Workspace Specification; Initial Deployment Specification section 4 (monorepo
  structure); Day-4 Target Architecture section 56 (repository artifacts).
- `docs/requirements/wave-0/FIX-REPO-001.md`; `docs/prompts/wave-0/FIX-REPO-001_CLAUDE_PROMPT.md`;
  Wave 0 execution sequence and manifest; catalog entry.
- Scope neighbours, read only to draw the boundary: FIX-REPO-002/003/004/005, FIX-PLAT-001,
  FIX-SEC-001, FIX-DEP-006.
- ADRs: none exist yet.

### 1.3 Scope

- Root workspace files: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `pnpm-lock.yaml`.
- Pinned toolchain: Node.js LTS, pnpm, Turborepo, Prettier.
- Root command contract for the commands this requirement can honestly back.
- Top-level directories from the workspace specification, each with a README stating purpose,
  populating requirement and dependency rules.
- Workspace validator with positive and failure-path tests (AC-03).
- Environment-file hygiene in `.gitignore` and a header-only `.env.example`.
- Documentation: this record, root `README.md`, requirement status.

### 1.4 Out of scope (owned elsewhere)

App, domain, platform, contracts and tests subdirectories (FIX-REPO-002/004/003 and the PLAT,
DATA, EVT, API, REPO-005 requirements); ESLint and TypeScript configuration (FIX-REPO-003); CI
(FIX-DEP-006); typed configuration and environment variables (FIX-PLAT-001); secret scanning
(FIX-SEC-001); databases, Redis, R2, Railway, Cloudflare, authentication, business logic.

### 1.5 Toolchain pins

| Tool      | Pin     | Basis                                                                  |
| --------- | ------- | ---------------------------------------------------------------------- |
| Node.js   | 24.21.0 | Active LTS (Krypton) on 2026-09-27; specification requires current LTS |
| pnpm      | 12.6.0  | latest stable, released 2026-09-22                                     |
| Turborepo | 2.11.4  | latest, released 2026-09-24                                            |
| Prettier  | 3.9.9   | root formatter for JSON, YAML, Markdown and scripts                    |

Node is pinned once in `.nvmrc` and mirrored by `engines.node` (major-bounded range) and
`devEngines.runtime` (exact, `onFail: download`). pnpm downloads and uses the pinned runtime for
every `pnpm run` and `pnpm exec`, so neither Corepack nor a version manager is required. pnpm is
pinned by `packageManager`; `.npmrc` carries only the bootstrap setting pnpm 9 needs to honour it.
pnpm settings (`engineStrict`, `saveExact`) live in `pnpm-workspace.yaml` per the pnpm 11+
convention.

### 1.6 Architecture gate

| Gate item                | Answer                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| Files/packages           | Root workspace files, folder skeleton READMEs, `scripts/validate-workspace.mjs` and its tests, docs       |
| Owner/boundary           | Repository tooling. No domain, aggregate or business entity                                               |
| Data/migrations          | None                                                                                                      |
| HTTP/OpenAPI             | None                                                                                                      |
| Events/jobs              | None                                                                                                      |
| Auth/authz/policy        | None introduced; no privileged surface                                                                    |
| Idempotency/concurrency  | Frozen-lockfile install is idempotent; validator is read-only and re-runnable                             |
| Audit/observability      | Validator emits stable error codes and JSON; toolchain versions recorded in lockfile and `package.json`    |
| Failure behaviour        | Wrong Node/pnpm blocks install; validator exits non-zero; commands owned later are absent, not hollow     |
| Tests                    | Positive run on repo, positive fixture, one deliberate violation per rule, CLI exit-code tests            |
| Environment/deployment   | No deployable; Node pin sits in fields Railway reads later; env templates committed, env files ignored    |
| ADR/open decisions       | None required; judgment calls listed in 1.7                                                               |

### 1.7 Review clarifications (approved 2026-09-27)

1. FIX-REPO-001 only; no later requirement.
2. `docs/06-build/master-requirements-catalog.yaml` is not modified.
3. Header-only `.env.example` kept; no application or platform variables.
4. Empty Turborepo runs are reported as "0 tasks executed / not yet applicable", never as passes.
5. Acceptance evidence focuses on deterministic install, exact lockfile, frozen reinstall, lockfile
   stability, workspace validation, positive and failure-path validator tests, formatter validation
   and root command availability where implemented.
6. No application code, shared TypeScript/ESLint configuration, CI, infrastructure or business logic.
7. The numbered `docs/` structure is not moved or reorganised. `docs/` is excluded from Prettier.
8. No ADR required. Any architectural decision not covered by approved documents stops for a
   decision.

Judgment calls recorded for transparency: Node 26 becomes LTS on 2026-10-28, so a controlled bump
from 24.21.0 is a planned follow-up, not an ADR. Repository tooling tests use Node's built-in test
runner so the application test runner remains a FIX-REPO-003 decision. Root formatting (Prettier)
lives here because `pnpm format:check` is a root contract command. Running `npm` inside the
repository on a non-pinned Node fails closed with `EBADDEVENGINES`; the repository standardises on
pnpm.

## 2. Completion Record (2026-09-27)

Verification ran on macOS with system Node v26.4.0 and global pnpm 9.15.9. pnpm switched itself
to 12.6.0 from the `packageManager` pin and executed every script with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                     | Purpose                                                              |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `package.json`                           | root workspace, pins, root command contract, turbo + prettier        |
| `pnpm-workspace.yaml`                    | approved workspace globs, `engineStrict`, `saveExact`                |
| `pnpm-lock.yaml`                         | exact lockfile (pnpm 12, includes managed Node runtime entry)        |
| `turbo.json`                             | task graph: build, dev, lint, typecheck, test, test:\*                |
| `.nvmrc`, `.npmrc`                       | Node pin; pnpm 9 bootstrap setting                                   |
| `.prettierrc.json`, `.prettierignore`    | root formatter configuration; `docs/`, `CLAUDE.md`, `REPO_DOCUMENT_INVENTORY.md` and generated output excluded |
| `.editorconfig`                          | editor baseline matching Prettier                                    |
| `.env.example`                           | header-only environment template, no variables                       |
| `apps/README.md` ... `tests/README.md`   | one README per top-level directory: purpose, owner, dependency rules |
| `scripts/README.md`                      | tooling conventions and validator error-code table                   |
| `scripts/validate-workspace.mjs`         | zero-dependency structural validator (11 rules, stable codes, JSON)  |
| `scripts/validate-workspace.test.mjs`    | 25 tests: 2 positive, 20 deliberate violations, 3 CLI exit-code      |
| `docs/implementation/FIX-REPO-001-plan.md` | this record                                                        |

### 2.2 Files modified

| Path                                       | Change                                                                 |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| `.gitignore`                               | environment section now `.env`, `.env.*`, `!.env.example`              |
| `README.md`                                | rewritten: toolchain, install, layout, root command status table       |
| `docs/requirements/wave-0/FIX-REPO-001.md` | status, acceptance checkboxes, implementation record section           |

Not modified, per review: `docs/06-build/master-requirements-catalog.yaml`, `CLAUDE.md`,
`REPO_DOCUMENT_INVENTORY.md`, the numbered `docs/` structure, and every document under `docs/`
other than this record and the requirement file.

### 2.3 Commands executed and results

| Command                                        | Result                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| `pnpm install`                                 | exit 0; generated `pnpm-lock.yaml`; sha256 prefix `92c47e8427080731`            |
| `pnpm install --frozen-lockfile` (twice)       | exit 0 both; "Lockfile is up to date"; hash unchanged                           |
| `pnpm install` (re-resolve)                    | exit 0; "Already up to date"; hash unchanged. Lockfile stable across 4 installs |
| `pnpm lint`                                    | exit 0; validator `OK (11 rules, 0 workspace packages)`; turbo lint: 0 packages |
| `pnpm format:check`                            | exit 0; "All matched files use Prettier code style!"                            |
| `pnpm test`                                    | exit 0; 25 tests pass, 0 fail; turbo test: 0 packages                           |
| `pnpm workspace:validate`                      | exit 0                                                                          |
| `pnpm workspace:test`                          | exit 0; 25/25                                                                   |
| `pnpm typecheck`, `pnpm build`                 | exit 0; **0 tasks executed / not yet applicable** (no workspaces yet)           |
| `pnpm test:architecture` `:integration` `:contract` `:e2e` | exit 0; **0 tasks executed / not yet applicable**                   |
| `pnpm db:migrate`, `pnpm db:validate`          | not defined; pnpm exit 1 "Command not found"; owned by FIX-DATA-002             |
| `pnpm contracts:validate`                      | not defined; owned by FIX-API-002                                               |
| `pnpm events:validate`                         | not defined; owned by FIX-EVT-001                                               |
| validator against a violating copy             | exit 1; `REPO_PACKAGE_SCOPE` and `REPO_PACKAGE_OUTSIDE_WORKSPACE` reported      |

### 2.4 Acceptance criteria evidence

- **AC-01 deterministic install, root commands resolve.** Frozen reinstall twice and one
  re-resolve left the lockfile byte-identical. Every implemented root command resolves; the four
  commands owned by later requirements are intentionally absent and fail explicitly.
- **AC-02 Constitution satisfied.** No service, database, queue, domain, event, API, deployable or
  secret was introduced. Sections 4, 28, 14.6, 20.5, 31 and 33 were checked against the change.
- **AC-03 deliberate violation caught.** Twenty failure-path tests each inject one structural
  violation and assert the stable code; the CLI demo above exits 1 on a rogue package outside the
  approved layout and an unscoped package name.
- **AC-04 applicable root checks green.** `pnpm lint`, `pnpm format:check`, `pnpm test` exit 0.
  Turborepo tasks report 0 executed and are not counted as evidence. CI itself is FIX-DEP-006.
- **AC-05 config/docs updated, no committed secret.** `.gitignore` hardened, `.env.example` holds
  no values, no credentials anywhere in the change set. Catalog untouched per review.
- **AC-06 completion report.** This section and the requirement file.

### 2.5 Deviations from the approved plan

- `CLAUDE.md` and `REPO_DOCUMENT_INVENTORY.md` were initially given whitespace-only Prettier
  normalisation. The reviewer reverted that and ruled both files out of scope, so they are listed
  in `.prettierignore` instead and `pnpm format:check` covers the rest of the root.
- The test script uses the glob `"scripts/**/*.test.mjs"` because Node's test runner rejects a
  bare directory argument.
- Requirement status was held at `IN_PROGRESS` until the review was approved on 2026-09-27, then
  set to `DONE` as the final closure step.

### 2.6 Unresolved issues and follow-ups

- Node 26 becomes LTS on 2026-10-28 and Node 24 enters maintenance on 2026-10-20. Bump the three
  Node pins together in a controlled dependency update; the validator enforces agreement.
- Requirements that implement `db:migrate`, `db:validate`, `contracts:validate` and
  `events:validate` must add them to `REQUIRED_ROOT_SCRIPTS` in the validator.
- Running `npm` inside the repository on a Node other than 24.x fails closed with
  `EBADDEVENGINES`, and npm warns about the pnpm-only key in `.npmrc`. Intentional: pnpm only.
- pnpm 12 writes `pnpm-lock.yaml` with mode 0600; it was set to 0644. Git ignores the mode.
- Turborepo remote caching is disabled; enabling it is a CI/infra decision for FIX-DEP-006.

### 2.7 Security, privacy and observability

No secrets, tokens or credentials exist in the change set. Environment files are ignored while
templates stay committable. Nothing reaches a browser bundle because no application exists. The
validator reports stable machine-readable codes, file paths and a JSON mode, and records the Node
version it ran under. No runtime telemetry applies because no deployable exists.

### 2.8 Git status

Branch `req/FIX-REPO-001-initialize-monorepo`. Review approved 2026-09-27. Nothing committed or
pushed, per review instruction. Modified: `.gitignore`, `README.md`,
`docs/requirements/wave-0/FIX-REPO-001.md`. Untracked: all files listed in 2.1.

### 2.9 Recommended next step

Commit the change set as `FIX-REPO-001 initialize pnpm/Turborepo monorepo`, then begin sequence 02,
FIX-REPO-003.
