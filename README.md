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

| Directory    | Purpose                                                                              | Populated by                                                                                                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/`      | the eight deployables: five web clients, API, worker, AI worker                      | FIX-REPO-002 (skeletons), then the owning requirements                                                                                                                                                                                                                                                                                |
| `domains/`   | the thirteen logical domains of the modular monolith                                 | FIX-REPO-004 (skeletons, manifests), then the domain requirements                                                                                                                                                                                                                                                                     |
| `platform/`  | cross-cutting platform capabilities (config, errors, observability, database, ...)   | FIX-PLAT-001 (typed configuration), FIX-PLAT-003 (application errors), FIX-PLAT-002 (structured logging and correlation), FIX-DATA-001 (PostgreSQL connection and schema baseline), FIX-DATA-002 (source-controlled migrations), FIX-DATA-003 (transaction foundation), then the FIX-PLAT, FIX-DATA, FIX-EVT and FIX-SEC requirements |
| `contracts/` | OpenAPI, canonical event schemas, shared schemas, generated code                     | FIX-API-002, FIX-EVT-001                                                                                                                                                                                                                                                                                                              |
| `packages/`  | shared `@fixora/*` libraries: tooling presets, test utils, shared types, skeletons   | FIX-REPO-003, then owning requirements                                                                                                                                                                                                                                                                                                |
| `tests/`     | repository-level architecture, integration, contract, e2e and failure suites         | FIX-REPO-005 (architecture suite), then the owning requirements                                                                                                                                                                                                                                                                       |
| `scripts/`   | zero-dependency repository tooling, including the co-founder progress site generator | FIX-REPO-001, governance tooling                                                                                                                                                                                                                                                                                                      |
| `docs/`      | governance, architecture, requirements, prompts, ADRs, runbooks, implementation      | governance process                                                                                                                                                                                                                                                                                                                    |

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
| `@fixora/api`            | `apps/api`        | `fixora-api`       | `tsc`   | none yet       |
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
(`ARCH_DOMAIN_CYCLE`), a third-party module in domain source (`ARCH_DOMAIN_EXTERNAL_IMPORT`), a
recognisable literal SQL reference to another domain's or the platform schema in domain source
(`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`, FIX-DATA-003), a
domain imported from `platform/` or `packages/` (`ARCH_FOUNDATION_DOMAIN_IMPORT`), a web client
importing the database package (`ARCH_CLIENT_DATABASE_IMPORT`), a relative import leaving its
package (`ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`), or a workspace the structural validator rejects
(`ARCH_WORKSPACE_INVALID`). Anything the scan cannot analyse is `ARCH_SCAN_FAILED`, never a pass.
See [tests/README.md](tests/README.md) and [tests/architecture/README.md](tests/architecture/README.md).

## Root commands

| Command                             | Status          | Notes                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`    | implemented     | deterministic install from the committed lockfile                                                                                                                                                                                                                                              |
| `pnpm lint`                         | implemented     | workspace validation, root ESLint for `scripts/`, then `turbo run lint` in every package and app                                                                                                                                                                                               |
| `pnpm format` / `pnpm format:check` | implemented     | Prettier over the repository; `docs/` is excluded                                                                                                                                                                                                                                              |
| `pnpm test`                         | implemented     | repository tooling tests, then Vitest in every package that has tests                                                                                                                                                                                                                          |
| `pnpm workspace:validate`           | implemented     | structural validator, see `scripts/README.md`                                                                                                                                                                                                                                                  |
| `pnpm workspace:test`               | implemented     | validator test suite                                                                                                                                                                                                                                                                           |
| `pnpm progress-site:build`          | implemented     | renders the co-founder progress report into `scripts/progress-site/dist/` (see `scripts/progress-site/README.md`)                                                                                                                                                                              |
| `pnpm progress-site:test`           | implemented     | progress-site test suite (also part of `pnpm test`)                                                                                                                                                                                                                                            |
| `pnpm progress-site:dry-run`        | implemented     | pinned Wrangler dry run of the assets-only progress-site Worker; deploys nothing                                                                                                                                                                                                               |
| `pnpm typecheck`                    | implemented     | `tsc --noEmit` everywhere; the five clients generate Next.js route types first                                                                                                                                                                                                                 |
| `pnpm build`                        | implemented     | `tsc` emits `dist/` for packages and backend deployables; `next build` emits `.next/` for the clients                                                                                                                                                                                          |
| `pnpm dev`                          | implemented     | the five Next.js dev servers on ports 3001 to 3005; backend deployables gain `dev` with their servers                                                                                                                                                                                          |
| `pnpm test:architecture`            | implemented     | repository-wide architecture suite (`tests/architecture`): import rules, domain cycles, workspace validator; never cached                                                                                                                                                                      |
| `pnpm test:integration`             | implemented     | first suite: `@fixora/platform-database` against a real PostgreSQL named by `DATABASE_URL` (a dedicated test database); fails closed without it; further suites arrive with later requirements                                                                                                 |
| `pnpm test:contract`                | task graph only | suites arrive with FIX-API-002 and FIX-EVT-001                                                                                                                                                                                                                                                 |
| `pnpm test:e2e`                     | task graph only | suites arrive with later requirements                                                                                                                                                                                                                                                          |
| `pnpm db:validate`                  | implemented     | static validation of `platform/database/migrations` (FIX-DATA-002): names, contiguous versions, checksums, forbidden and destructive statements, schema qualification; no database or variable needed                                                                                          |
| `pnpm db:migrate`                   | implemented     | applies pending migrations to the database named by `DATABASE_URL` (FIX-DATA-002); needs the runtime variables `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` and `DATABASE_URL`; `pnpm db:migrate -- --plan` is the connected, non-mutating check; never run at application startup |
| `pnpm contracts:validate`           | not yet defined | owned by FIX-API-002                                                                                                                                                                                                                                                                           |
| `pnpm events:validate`              | not yet defined | owned by FIX-EVT-001                                                                                                                                                                                                                                                                           |

"Task graph only" means the root command resolves and Turborepo runs the task in every workspace
that defines it. Until such workspaces exist, Turborepo reports that no tasks were executed. That
outcome is "0 tasks executed / not yet applicable", never a passing check.

## Process

Every change implements exactly one requirement from `docs/requirements/`, follows the matching
prompt in `docs/prompts/`, and records its plan and completion evidence in
`docs/implementation/`. Branches are named `req/<REQUIREMENT-ID>-short-title` and commit titles
start with the requirement ID. The Claude Engineering Operating Manual in `docs/00-governance/`
defines the full process.
