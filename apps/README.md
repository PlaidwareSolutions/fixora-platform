# apps/

Deployable application workspaces. One directory per deployable, exactly one level deep. Created
by **FIX-REPO-002** as buildable skeletons; every route, server, job and capability is added by
the requirement that owns it.

Approved deployables (Architecture Constitution section 27, Repository & Workspace Specification
section 2, Deployment Manifest section 13). `scripts/validate-workspace.mjs` holds this list as
`APPROVED_DEPLOYABLES` and fails `pnpm lint` when `apps/` departs from it. Adding a deployable is a
material architecture change that requires an ADR (Constitution section 31).

| Directory     | Package                  | Railway service    | Kind                                        | Preset                       |
| ------------- | ------------------------ | ------------------ | ------------------------------------------- | ---------------------------- |
| `homeowner/`  | `@fixora/homeowner-web`  | `homeowner-web`    | mobile-first PWA (Next.js)                  | `@fixora/tsconfig/next.json` |
| `technician/` | `@fixora/technician-web` | `technician-web`   | mobile-first PWA, native seam (Next.js)     | `@fixora/tsconfig/next.json` |
| `operations/` | `@fixora/operations-web` | `operations-web`   | desktop-first internal web (Next.js)        | `@fixora/tsconfig/next.json` |
| `contractor/` | `@fixora/contractor-web` | `contractor-web`   | responsive contractor web (Next.js)         | `@fixora/tsconfig/next.json` |
| `management/` | `@fixora/management-web` | `management-web`   | desktop-first privileged web (Next.js)      | `@fixora/tsconfig/next.json` |
| `api/`        | `@fixora/api`            | `fixora-api`       | modular-monolith API hosting the 13 domains | `@fixora/tsconfig/node.json` |
| `worker/`     | `@fixora/worker`         | `fixora-worker`    | general async jobs, outbox, projections     | `@fixora/tsconfig/node.json` |
| `ai-worker/`  | `@fixora/ai-worker`      | `fixora-ai-worker` | AI/media specialised worker                 | `@fixora/tsconfig/node.json` |

## Application contract

Every deployable satisfies the workspace package contract of FIX-REPO-003 plus these rules:

- **Closed exports.** `"exports": {}`. A deployable is never imported, and no workspace package or
  other deployable may depend on it (`REPO_APP_EXPORTS_OPEN`, `REPO_APP_AS_DEPENDENCY`).
- **Approved identity.** Directory and package name come from the table above
  (`REPO_APP_UNAPPROVED`, `REPO_APP_MISSING`, `REPO_APP_NAME`).
- **Preset by kind.** Web clients extend `@fixora/tsconfig/next.json` and lint with
  `@fixora/eslint-config/next`; backend processes extend `@fixora/tsconfig/node.json` and lint
  with the `node` preset (`REPO_APP_TSCONFIG_PRESET`).
- **Environment template.** A `.env.example` with names and comments only is committed
  (`REPO_APP_ENV_TEMPLATE_MISSING`). Variable names and their validation are owned by typed
  configuration (`@fixora/platform-config`, FIX-PLAT-001); secret and environment conventions by
  FIX-SEC-001 (root `README.md`, "Secrets and environment"): a template holds comments and empty
  assignments only, enforced by `pnpm secrets:scan`. The startup call that loads them belongs to
  each process bootstrap.
- **Declared dependencies only.** A deployable declares what its code imports today, nothing
  ahead of the requirement that will use it.

## Clients

`next build` writes `.next/` and `next-env.d.ts`; both are generated and ignored by git. The
`typecheck` script runs `next typegen` first so the generated route types are always checked. Local
development ports are fixed in application order: 3001 homeowner, 3002 technician, 3003
operations, 3004 contractor, 3005 management. `next start` reads `PORT` from the environment.

## Backend deployables

`tsc` compiles `src/` to `dist/`. A deployable gains its `start` script with the requirement that
gives the process real work: `fixora-worker` runs the outbox dispatcher since FIX-EVT-003
(`pnpm --filter @fixora/worker start`); `fixora-api` serves `/api/v1` since FIX-API-001
(`pnpm --filter @fixora/api start`, listening on `PORT`); a skeleton never pretends to be a running
server or queue consumer. The AI-worker process bootstrap still has no explicit owner; that gap is
recorded in the FIX-REPO-002 implementation record. A Node.js deployable's `src/` imports no
third-party module (`ARCH_APP_EXTERNAL_IMPORT`, FIX-API-001): provider SDKs stay behind platform
adapters.

## Dependency rules

Specification section 6: apps may import domain public contracts and application facades,
`platform/`, and `packages/`. Apps never import domain repositories or infrastructure, never touch
a database directly, and never receive secrets in browser bundles (for web clients: `ARCH_BROWSER_SERVER_IMPORT`,
`ARCH_BROWSER_ENV_READ`, `ARCH_CLIENT_BUILD_TIME_ENV` and `pnpm bundles:check`, FIX-SEC-001). Business rules and
authoritative state stay server-side (Constitution sections 16 and 17). The 13 domains are logical
modules inside `apps/api`, never 13 deployables.
