# Fixora Platform

Fixora monorepo. Day-4 capable, Day-1 operable.

One repository holds the five client applications, the three backend deployables, the thirteen
logical domains, the platform capabilities, contracts, shared packages, tests and the governing
documentation. Start with [CLAUDE.md](CLAUDE.md), then
[docs/execution/wave-0/START_HERE.md](docs/execution/wave-0/START_HERE.md).

## Toolchain

| Tool      | Pinned version | Where it is pinned                                                   |
| --------- | -------------- | -------------------------------------------------------------------- |
| Node.js   | 24.21.0        | `.nvmrc`, `engines.node` and `devEngines.runtime` in `package.json`  |
| pnpm      | 12.6.0         | `packageManager` in `package.json`                                   |
| Turborepo | 2.11.4         | `devDependencies` in `package.json`                                  |
| Prettier  | 3.9.9          | `devDependencies` in `package.json`                                  |
| Wrangler  | 4.142.0        | pnpm catalog; root `devDependencies` (progress-site deployment tool) |

Versions are exact and change only through controlled dependency updates. External dependencies
of workspace packages are declared once in the pnpm catalog and referenced as `catalog:`, so one
version exists repository-wide: TypeScript 6.0.3, ESLint 10.11.0, Vitest 4.1.11, Next.js 16.3.6
and React 19.3.0 among them (see `pnpm-workspace.yaml`). `scripts/validate-workspace.mjs` fails
`pnpm lint` when the Node pins disagree, the pnpm pin is not exact, a package breaks the package
contract, `apps/` departs from the eight approved deployables, or `domains/` departs from the
thirteen approved domains and their manifests.

## Install

```text
pnpm install --frozen-lockfile
```

Any pnpm 9.x or newer switches itself to the pinned pnpm version (`.npmrc` enables this for
pnpm 9; pnpm 10 and later do it by default). pnpm then provides the pinned Node.js runtime for
every `pnpm run` and `pnpm exec` command, downloading it once when the machine has a different
version. Corepack and a separate Node version manager are not required. Use pnpm, not npm or
yarn, inside this repository.

## Layout

| Directory    | Purpose                                                                              | Populated by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/`      | the eight deployables: five web clients, API, worker, AI worker                      | FIX-REPO-002 (skeletons), then the owning requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `domains/`   | the thirteen logical domains of the modular monolith                                 | FIX-REPO-004 (skeletons, manifests), then the domain requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `platform/`  | cross-cutting platform capabilities (config, errors, observability, database, ...)   | FIX-PLAT-001 (typed configuration), FIX-PLAT-003 (application errors), FIX-PLAT-002 (structured logging and correlation), FIX-DATA-001 (PostgreSQL connection and schema baseline), FIX-DATA-002 (source-controlled migrations), FIX-DATA-003 (transaction foundation), FIX-PLAT-004 (authentication abstraction), FIX-PLAT-005 (authorisation primitives), FIX-SEC-003 (audit records), FIX-PLAT-006 (policy evaluation), FIX-PLAT-007 (feature flag resolution), FIX-PLAT-008 (provider adapter conventions), FIX-EVT-001 (canonical event contracts), FIX-EVT-002 (transactional outbox), FIX-EVT-004 (consumer idempotency), FIX-DATA-005 (Redis foundation), FIX-EVT-003 (outbox dispatcher), then the FIX-PLAT, FIX-DATA, FIX-EVT and FIX-SEC requirements |
| `contracts/` | OpenAPI, canonical event schemas, shared schemas, generated code                     | FIX-API-002, FIX-EVT-001                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `packages/`  | shared `@fixora/*` libraries: tooling presets, test utils, shared types, skeletons   | FIX-REPO-003, then owning requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tests/`     | repository-level architecture, integration, contract, e2e and failure suites         | FIX-REPO-005 (architecture suite), then the owning requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `scripts/`   | zero-dependency repository tooling, including the co-founder progress site generator | FIX-REPO-001, governance tooling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `docs/`      | governance, architecture, requirements, prompts, ADRs, runbooks, implementation      | governance process                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Each directory carries a README with its rules. The full layout and dependency rules are in
[docs/06-build/repository-workspace-specification.md](docs/06-build/repository-workspace-specification.md).

## Applications

The eight deployables live one level deep under `apps/` and map one-to-one to Railway services
(Deployment Manifest section 13). Each is a buildable skeleton until its owning requirements add
real behaviour; see [apps/README.md](apps/README.md).

| Package                  | Directory         | Railway service    | Build   | Local dev port |
| ------------------------ | ----------------- | ------------------ | ------- | -------------- |
| `@fixora/homeowner-web`  | `apps/homeowner`  | `homeowner-web`    | Next.js | 3001           |
| `@fixora/technician-web` | `apps/technician` | `technician-web`   | Next.js | 3002           |
| `@fixora/operations-web` | `apps/operations` | `operations-web`   | Next.js | 3003           |
| `@fixora/contractor-web` | `apps/contractor` | `contractor-web`   | Next.js | 3004           |
| `@fixora/management-web` | `apps/management` | `management-web`   | Next.js | 3005           |
| `@fixora/api`            | `apps/api`        | `fixora-api`       | `tsc`   | `PORT` (env)   |
| `@fixora/worker`         | `apps/worker`     | `fixora-worker`    | `tsc`   | none yet       |
| `@fixora/ai-worker`      | `apps/ai-worker`  | `fixora-ai-worker` | `tsc`   | none yet       |

Build one deployable on its own with `pnpm exec turbo run build --filter=<package>`.

## Domains

The thirteen logical domains live one level deep under `domains/` as `@fixora/domain-<dir>`
packages: buildable skeletons with a `manifest.yaml` transcribed from the domain architecture
specification, a closed public boundary (two contract entry points) and the layer layout of the
Repository & Workspace Specification. They are modules of the `fixora-api` modular monolith, never
deployables, and declare no dependency on one another; see [domains/README.md](domains/README.md).

| Package                                  | Directory                         | Owning schema  |
| ---------------------------------------- | --------------------------------- | -------------- |
| `@fixora/domain-customer-identity`       | `domains/customer-identity`       | `identity`     |
| `@fixora/domain-home-intelligence`       | `domains/home-intelligence`       | `home`         |
| `@fixora/domain-diagnosis-ai`            | `domains/diagnosis-ai`            | `diagnosis`    |
| `@fixora/domain-marketplace-supply`      | `domains/marketplace-supply`      | `supply`       |
| `@fixora/domain-marketplace-fulfillment` | `domains/marketplace-fulfillment` | `fulfillment`  |
| `@fixora/domain-service-execution`       | `domains/service-execution`       | `service`      |
| `@fixora/domain-commerce`                | `domains/commerce`                | `commerce`     |
| `@fixora/domain-trust-risk`              | `domains/trust-risk`              | `risk`         |
| `@fixora/domain-engagement`              | `domains/engagement`              | `engagement`   |
| `@fixora/domain-growth`                  | `domains/growth`                  | `growth`       |
| `@fixora/domain-operations`              | `domains/operations`              | `operations`   |
| `@fixora/domain-intelligence`            | `domains/intelligence`            | `intelligence` |
| `@fixora/domain-ecosystem`               | `domains/ecosystem`               | `ecosystem`    |

## Architecture tests

`pnpm test:architecture` runs `@fixora/architecture-tests` (`tests/architecture`, FIX-REPO-005)
against the whole repository. It parses every workspace source file with the pinned TypeScript
compiler, resolves every import and fails on a stable code when a rule of the Architecture
Constitution or the Repository & Workspace Specification is broken: a domain internal imported
from outside its owner (`ARCH_DOMAIN_INTERNAL_IMPORT`), a cycle between domains
(`ARCH_DOMAIN_CYCLE`), a third-party module in domain source (`ARCH_DOMAIN_EXTERNAL_IMPORT`) or in
the source of a Node.js deployable (`ARCH_APP_EXTERNAL_IMPORT`, FIX-API-001), a
recognisable literal SQL reference to another domain's or the platform schema in domain source
(`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`, FIX-DATA-003), a
domain imported from `platform/` or `packages/` (`ARCH_FOUNDATION_DOMAIN_IMPORT`), a web client
importing the database package (`ARCH_CLIENT_DATABASE_IMPORT`), a relative import leaving its
package (`ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`), a browser-bound module of a web client importing
server configuration, Node-only code or a Node.js built-in (`ARCH_BROWSER_SERVER_IMPORT`,
FIX-SEC-001) or reading `process.env` (`ARCH_BROWSER_ENV_READ`), a web client naming a
`NEXT_PUBLIC_` key or an `env` property in `next.config` (`ARCH_CLIENT_BUILD_TIME_ENV`), or a
workspace the structural validator rejects (`ARCH_WORKSPACE_INVALID`). Anything the scan cannot analyse is `ARCH_SCAN_FAILED`, never a pass.
See [tests/README.md](tests/README.md) and [tests/architecture/README.md](tests/architecture/README.md).

## Secrets and environment

The written home of the secret and environment conventions (FIX-SEC-001). They enforce
Architecture Constitution sections 14.6, 20.5 and 20.7, Deployment Manifest sections 9 and 10,
Initial Deployment Specification section 29 and Repository & Workspace Specification sections 6
and 8.

- **Secrets live in runtime configuration.** A credential, token, key or connection URL exists
  only as a Railway service variable of its environment or in an untracked local `.env` file. It
  is never written into source, a template, a document, a test, a log line, an error or a browser
  bundle. In server code a secret is loaded as a `SecretValue` of `@fixora/platform-config` and
  revealed at the point of use.
- **Templates name, never assign.** `.env.example` and `apps/*/.env.example` hold comments and
  empty `KEY=` lines only; `pnpm secrets:scan` rejects a value or a `NEXT_PUBLIC_` key in them.
- **Only `PUBLIC_*` values may cross to the browser**, as runtime configuration the server side of
  a web client loads through `@fixora/platform-config/public` and delivers. `NEXT_PUBLIC_*`
  build-time substitution and the `env` key of `next.config` are prohibited
  (`ARCH_CLIENT_BUILD_TIME_ENV`, the template rule and `pnpm bundles:check`).
- **Browser-bound code imports nothing server-only.** From every `'use client'` module, the
  `instrumentation-client` entry and any `pages/` module, the architecture suite follows static
  imports and rejects the server entry of `@fixora/platform-config`, `@fixora/platform-database`,
  any package that extends the Node.js preset and any Node.js built-in
  (`ARCH_BROWSER_SERVER_IMPORT`); a browser-bound module never reads `process.env`
  (`ARCH_BROWSER_ENV_READ`). Provider and database credentials never belong in a browser bundle.
- **Built browser output is inspected.** After `pnpm build`, `pnpm bundles:check` rejects any
  server-only key name (`APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`, `DATABASE_URL` and every
  non-public key a template names), the `NEXT_PUBLIC_` prefix and credential-pattern material in
  `apps/*/.next/static`; missing output fails closed.
- **Tracked material is scanned.** `pnpm secrets:scan`, the second step of `pnpm lint`, scans the
  git index against representative patterns and file-name rules (see `scripts/README.md`). A
  clean run means that no tracked material matches the governed patterns; it never means that no
  secret exists. Git history is not scanned, and the scanner is not a substitute for rotating a
  credential that was ever exposed.
- **Test fixtures never match a pattern.** A fake value names itself (`not-a-real-...`), and a
  credential-shaped fixture is assembled at runtime from parts. There is no allowlist.
- **Key files are never tracked.** `.gitignore` excludes `.env`, `.env.*`, `.pem`, `.key`, `.p12`
  and `.pfx`; the scanner rejects any that reaches the index.
- **Logging and error redaction stay where they are.** `@fixora/platform-observability`
  (FIX-PLAT-002) redacts as defence in depth and `@fixora/platform-errors` (FIX-PLAT-003) keeps
  `cause` off the wire; neither is permission to log or return sensitive content.
- **Environment separation and least privilege are deployment responsibilities.** Independent
  secrets per environment, rotation, a dedicated migration credential and database roles are
  provisioned by the deployment requirements (FIX-DEP-001, FIX-DEP-002, FIX-DEP-003); this
  repository documents the convention and provisions nothing.

Every check is static or post-build and has documented limits: third-party packages are not
inspected, a value passed from a server component to a client component as a prop is not seen by
import analysis, and a key assembled at runtime is not recognised. Human review of browser-facing
code remains required.

## Root commands

| Command                             | Status          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`    | implemented     | deterministic install from the committed lockfile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `pnpm lint`                         | implemented     | workspace validation, the tracked-file secret scan, root ESLint for `scripts/`, then `turbo run lint` in every package and app                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm format` / `pnpm format:check` | implemented     | Prettier over the repository; `docs/` is excluded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `pnpm test`                         | implemented     | repository tooling tests, then Vitest in every package that has tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm workspace:validate`           | implemented     | structural validator, see `scripts/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm workspace:test`               | implemented     | validator test suite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm secrets:scan`                 | implemented     | tracked-file secret scanner over the git index (FIX-SEC-001); the second step of `pnpm lint`; exit 2 when git or a tracked file cannot be read                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm bundles:check`                | implemented     | post-build inspection of every web client's `.next/static` for server-only key names, `NEXT_PUBLIC_` and credential material (FIX-SEC-001); run after `pnpm build`; missing output fails closed; not part of `pnpm lint`                                                                                                                                                                                                                                                                                                                       |
| `pnpm progress-site:build`          | implemented     | renders the co-founder progress report into `scripts/progress-site/dist/` (see `scripts/progress-site/README.md`)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `pnpm progress-site:test`           | implemented     | progress-site test suite (also part of `pnpm test`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm progress-site:dry-run`        | implemented     | pinned Wrangler dry run of the assets-only progress-site Worker; deploys nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pnpm typecheck`                    | implemented     | `tsc --noEmit` everywhere; the five clients generate Next.js route types first                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm build`                        | implemented     | `tsc` emits `dist/` for packages and backend deployables; `next build` emits `.next/` for the clients                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm dev`                          | implemented     | the five Next.js dev servers on ports 3001 to 3005; backend deployables gain `dev` with their servers                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm test:architecture`            | implemented     | repository-wide architecture suite (`tests/architecture`): import rules, domain cycles, workspace validator; never cached                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm test:integration`             | implemented     | first suite: `@fixora/platform-database` against a real PostgreSQL named by `DATABASE_URL` (a dedicated test database); fails closed without it; further suites arrive with later requirements                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm test:contract`                | implemented     | first suite: `@fixora/platform-events` validates the registry, the envelope schema and every registered example in `contracts/events` (FIX-EVT-001); since FIX-API-002 `@fixora/platform-api-contract` validates `contracts/api` and `@fixora/api` keeps its router equal to the contract; the same suite runs under `pnpm test`; OpenAPI contracts arrive with FIX-API-002                                                                                                                                                                    |
| `pnpm test:e2e`                     | task graph only | suites arrive with later requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm db:validate`                  | implemented     | static validation of `platform/database/migrations` (FIX-DATA-002): names, contiguous versions, checksums, forbidden and destructive statements, schema qualification; no database or variable needed                                                                                                                                                                                                                                                                                                                                          |
| `pnpm db:migrate`                   | implemented     | applies pending migrations to the database named by `DATABASE_URL` (FIX-DATA-002); needs the runtime variables `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` and `DATABASE_URL`; `pnpm db:migrate -- --plan` is the connected, non-mutating check; never run at application startup                                                                                                                                                                                                                                                 |
| `pnpm contracts:validate`           | implemented     | validates `contracts/api/openapi.yaml` (syntax, shape, paths, operation ids, security, error envelope, references, DTO naming), checks `contracts/generated/api` is current and compares the contract with the last accepted one on `main` for breaking changes (FIX-API-002); the command exits 1 on any finding (an unreadable contract or baseline included) and 2 on a usage error or no repository root; under `turbo` every failure surfaces as 1; `--baseline <ref>` or `--no-baseline` when `origin/main` is not the accepted contract |
| `pnpm contracts:generate`           | implemented     | rewrites the generated artefacts under `contracts/generated/api` from a valid `contracts/api/openapi.yaml` (FIX-API-002); never edit them by hand                                                                                                                                                                                                                                                                                                                                                                                              |
| `pnpm events:validate`              | implemented     | validates `contracts/events` (registry, envelope schema, payload schemas, examples) through `@fixora/platform-events`; the command's own exit codes are 0 clean, 1 findings, 2 unreadable; under `turbo run` any failure surfaces as 1 (FIX-EVT-001)                                                                                                                                                                                                                                                                                           |

"Task graph only" means the root command resolves and Turborepo runs the task in every workspace
that defines it. Until such workspaces exist, Turborepo reports that no tasks were executed. That
outcome is "0 tasks executed / not yet applicable", never a passing check.

## Continuous integration

`.github/workflows/ci.yml` (FIX-DEP-006) runs the root commands above on every pull request and on
every push to `main`, in one sequential job with read-only permissions: a frozen install, `lint`,
`format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `db:validate`
and `test:integration` against a throwaway PostgreSQL 16 service, one package at a time because the
integration suites share that database. Any failing step fails the
`checks` status. `node scripts/check-ci-workflow.mjs` validates the workflow's shape (its tests run
under `pnpm test`); branch protection that makes `checks` required is configured in GitHub and
recorded in `docs/implementation/FIX-DEP-006-plan.md`.

## Process

Every change implements exactly one requirement from `docs/requirements/`, follows the matching
prompt in `docs/prompts/`, and records its plan and completion evidence in
`docs/implementation/`. Branches are named `req/<REQUIREMENT-ID>-short-title` and commit titles
start with the requirement ID. The Claude Engineering Operating Manual in `docs/00-governance/`
defines the full process.
