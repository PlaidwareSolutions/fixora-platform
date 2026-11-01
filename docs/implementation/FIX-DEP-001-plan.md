# FIX-DEP-001 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-DEP-001.md` (create the Railway Development project and its ten resources; Wave 0, sequence 36 of 41, P0; owner `deployment`; dependencies FIX-REPO-002, FIX-PLAT-001, FIX-DATA-001 and FIX-DATA-005, all DONE).
**Branch and PR:** `req/FIX-DEP-001-railway-development`, from `main` `44b791e` after the FIX-SEC-002 reconciliation.
**Owner decisions (2026-11-01):** spend approved for the Fixora Development project only, with a hard cap of $50 a month; region US East; the Railway GitHub app already reads the repository; the existing Railway project `fixorata` is unrelated and is never touched; `fixora-ai-worker` is a minimal placeholder service. Because Railway sets usage limits per workspace, never per project, and the current workspace holds about eighteen other projects (some in production), the owner chose a **separate Railway workspace for Fixora** with the $50 hard limit on it.
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31; the recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted. Unlike earlier requirements, this pull request touches infrastructure and spend, so **its merge needs the owner's approval** (operating model, merge gate), and nothing is created on Railway before the owner has created the Fixora workspace.

## 1. Phase 1 plan (2026-11-01)

### 1.1 Understanding

FIX-DEP-001 creates the Development topology: "All eight code deployables plus Postgres/Redis exist/connect" (AC-01), a deliberate failure caught (AC-03), and config, manifests and docs updated with no committed secret (AC-05). The ten resources, their names and their ingress are fixed by the Deployment Manifest section 2 and the source-of-truth YAML: five web clients and `fixora-api` public through Cloudflare, `fixora-worker`, `fixora-ai-worker`, `postgres` and `redis` private. Cloudflare (FIX-DEP-004), R2 (FIX-DEP-005), Staging (FIX-DEP-002), Production (FIX-DEP-003) and the release pipeline with its migration pre-deploy step (FIX-DEP-007) are neighbours, not this requirement.

What the code needs before it can run on a host: the API and the worker refuse to start until the fourteen schemas exist (`assertSchemas`), so migrations must run first (Deployment Manifest section 14: migrations before the API and workers); each service needs an explicit build and start command in this pnpm and Turborepo monorepo; required values without defaults need Development values; `fixora-ai-worker` has no start script and an empty `main.ts`. Several earlier records hand their deployment questions to this requirement: probe paths and the worker's health listener (FIX-OBS-001), the Next.js start mode (FIX-REPO-002), the database URL and private networking (FIX-SEC-001, FIX-DATA-001).

Railway facts that shape the design (checked against the CLI 5.71.0 help and Railway's documentation): usage limits are per workspace; per-service settings (build, start, pre-deploy, health check, watch paths, restart policy, region, sleep) are set with `railway environment edit --service-config`; **Config as Code (`railway.json`) can no longer be adopted by new services and stops being read on 2026-12-01**, and its replacement (Infrastructure as Code, `.railway/railway.ts`) needs the `railway` npm package; private networking (`<service>.railway.internal`) exists only at runtime, not during builds; public domains exist only when generated; a project has no region of its own, each service has one (US East is `us-east4-eqdc4a`, to be confirmed on the new workspace).

Sources read: the requirement and its prompt; the Deployment Manifest and its YAML; the Initial Deployment Specification sections on environments, services, ingress, private networking, health, migrations, variables and secrets, and cost; the source-of-truth YAML; the Constitution sections 6, 27 and 31; the Build System Reference sections 6 and 7; the operating model; FIX-DEP-002, FIX-DEP-004, FIX-DEP-005, FIX-DEP-006 and FIX-DEP-007; the FIX-REPO-002, FIX-DATA-001, FIX-DATA-002, FIX-SEC-001, FIX-OBS-001 and FIX-SEC-002 records; every deployable's `package.json`, configuration and `.env.example`; `.github/workflows/ci.yml`.

### 1.2 Decisions

| ID | Topic | Adopted option | Rationale |
| --- | --- | --- | --- |
| D1 | Workspace, project, cap | Project **Fixora Development** in the owner-created Fixora workspace, addressed by ID in every command (never by name, so nothing can resolve to another project); a **$50 hard usage limit** on that workspace (`railway usage limit set --target workspace --hard 50`); no other workspace or project is read beyond listing, or changed. | Owner decisions; Railway limits are per workspace. |
| D2 | Resources | Exactly the ten resources of the Deployment Manifest section 2, with its names: `homeowner-web`, `technician-web`, `operations-web`, `contractor-web`, `management-web`, `fixora-api`, `fixora-worker`, `fixora-ai-worker`, `postgres` (PostgreSQL 16, as CI), `redis` (Redis 7, as CI). | Manifest section 2; AC-01; CI parity. |
| D3 | Ingress | **No public domain on any service in this requirement**, and no TCP proxy on `postgres` or `redis`: a Railway-generated domain would bypass the Cloudflare edge (Initial Deployment Specification section 25; the FIX-SEC-002 baseline), and public addresses arrive with FIX-DEP-004. Services talk over private networking (`*.railway.internal`). Railway's deploy-time health checks need no public domain. | Manifest sections 2 and 11; FIX-SEC-002 OD-05 and OD-07 stay open. |
| D4 | Region | Every service in US East (`us-east4-eqdc4a`, confirmed on the workspace before use), set before the databases hold data. | Owner decision; moving a database later costs a migration. |
| D5 | Configuration in the repository | A source-controlled manifest, `deploy/railway/development.json`: per service its source, build and start commands, pre-deploy command, watch patterns, health check, restart policy, region, sleep setting and variables (literal non-secret values, or Railway references such as `${{postgres.DATABASE_URL}}`; never a secret). `scripts/railway/apply.mjs` turns it into `railway` CLI calls against the project ID: `plan` prints them, `apply` runs them. No new dependency. Railway's own Infrastructure as Code (`railway` npm package) is raised with the owner (OD-DEP-001-03), because it is a new tool dependency; Config as Code is not used, as it is being retired. | Railway's Config as Code retirement; strict catalog; AC-05. |
| D6 | Builds | Shared-monorepo services: the repository root is every service's source (a per-app root directory would break `workspace:*` and `catalog:`); build `pnpm turbo run build --filter=<package>...`; start `pnpm --filter <package> start`; watch patterns cover the app and the shared trees (`platform/**`, `packages/**`, `domains/**`, `contracts/**`, the lockfile, the root manifests), so documentation-only changes rebuild nothing. Railway's default builder (Railpack) takes Node 24.21.0 from `devEngines` and pnpm 12.6.0 from `packageManager`; if it cannot, a Dockerfile is the recorded fallback. | Monorepo layout; FIX-REPO-002 hand-off. |
| D7 | Variables | Runtime on every backend: `APP_ENV=development`, `NODE_ENV=production`, `SERVICE_NAME` (the service name), `SERVICE_VERSION=${{RAILWAY_GIT_COMMIT_SHA}}`. `DATABASE_URL=${{postgres.DATABASE_URL}}` (the private URL, never the public one) and `REDIS_URL=${{redis.REDIS_URL}}` where composed. The required values without defaults get Development values recorded in the manifest (API body limit, request and health timeouts; the six outbox dispatch settings); they are operational settings, not founder thresholds. `API_CORS_ALLOWED_ORIGINS=none` until FIX-DEP-004 names the hostnames. Web clients: `APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`, `PUBLIC_APP_ENV=development`, `NEXT_TELEMETRY_DISABLED=1`. No R2, Turnstile, AI or provider variable (FIX-DEP-005 and later). | Deployment Manifest sections 7 to 10; typed configuration; FIX-SEC-002 D8. |
| D8 | Migrations | `fixora-api` carries the pre-deploy command `pnpm --filter @fixora/platform-database db:migrate -- --plan && pnpm --filter @fixora/platform-database db:migrate`, which runs inside Railway's network before the new API starts, so the database never needs a public address. The workers restart on failure until the schemas exist. This adopts, for Development only, the step FIX-DEP-007 owns for releases; one `DATABASE_URL` credential serves both in Development, and the separate migration credential (finding M8) stays open. | Manifest section 14; private networking only at runtime; FIX-DATA-002 hand-off. |
| D9 | Health checks | `fixora-api`: `/health/ready`. Web clients: `/health`. `fixora-worker`: its private listener (`WORKER_HEALTH_PORT` equal to the port Railway checks, with `WORKER_HEALTH_CHECK_TIMEOUT_MS`), checked on `/health/ready`, still with no public domain. `fixora-ai-worker`: no HTTP check (D10). | Manifest section 6; FIX-OBS-001 hand-off. |
| D10 | AI worker placeholder | A minimal long-running bootstrap in `apps/ai-worker`: it loads the runtime, database and Redis configuration, asserts the schema baseline, pings Redis, logs one start line naming itself a placeholder with no AI processing, and waits for `SIGTERM`; a `start` script; no queue consumer, no AI or R2 variable. That proves "exist/connect" for it without building AI work. | Owner decision; AC-01; the recorded unowned AI-worker gap stays open for AI processing. |
| D11 | Web clients | `next start` on Railway's `PORT`; App Sleeping (serverless) on the five web clients only, to keep Development cost low; never on the API, workers or databases. | Cost cap; cold starts are acceptable in Development. |
| D12 | Deployment source | Each code service deploys from the GitHub repository. While this pull request is open, the services follow its branch so AC-01 is proven before merge; at merge they are switched to `main`, with Railway waiting for the CI checks where that setting is available. No deploy job in `ci.yml` (FIX-DEP-007 owns release automation; the CI workflow contract stays as it is). | Merge gate; FIX-DEP-006 and FIX-DEP-007 boundaries. |
| D13 | Validation (AC-03) | `scripts/railway/manifest.test.mjs` (node --test) checks the manifest against the Deployment Manifest YAML and the code: the ten names and only those; no public domain or proxy on any service; every variable value a literal that is not secret-shaped (FIX-SEC-001 patterns) or a Railway reference; every required key of each backend's configuration sections present; each health path one the app serves; region and restart policy set. Each rule is proven by a deliberate violation. | AC-03; AC-05. |
| D14 | Evidence | After apply: the project and service IDs (not secret) in this record; each code service's successful deployment with its health check; the API's `/health/ready` and the worker's readiness answered inside Railway; start lines carrying `service_name`, `environment` and `version`; the references resolving to `*.railway.internal`; Fixora Development's own usage from `railway usage`. | AC-01. |

Boundary check: spend approved by the owner with a hard cap; no production resource, credential or deploy; no public address; no secret in the repository or a log; no change to another project or workspace; no new dependency; the ten resources match the Deployment Manifest, so no ADR is triggered (Constitution section 31).

### 1.3 Scope

Created: `deploy/railway/development.json`, `deploy/railway/README.md`, `scripts/railway/apply.mjs`, `scripts/railway/manifest.test.mjs`; `apps/ai-worker/src/bootstrap.ts` and tests. Modified: `apps/ai-worker/src/main.ts`, `package.json`, `README.md`, `.env.example`; the deployables' READMEs (deployment notes); the requirement record, the progress report (own rows), this record. Outside the repository: the Fixora Development project and its ten resources in the Fixora workspace, and the workspace's hard limit.

### 1.4 Design

```text
Fixora workspace (owner-created; hard limit $50)
  Fixora Development (US East; private network only; no public domain)
    postgres (16) <------ DATABASE_URL ${{postgres.DATABASE_URL}} -----+
    redis (7)     <------ REDIS_URL    ${{redis.REDIS_URL}} -------+    |
    fixora-api        pre-deploy: db:migrate --plan, db:migrate    |    |  health /health/ready
    fixora-worker     outbox dispatcher                         <--+----+  health /health/ready (private)
    fixora-ai-worker  placeholder: asserts schemas, pings Redis <--+----+  no HTTP check
    homeowner-web | technician-web | operations-web | contractor-web | management-web
                      next start; serverless sleep                         health /health
repository: deploy/railway/development.json --(scripts/railway/apply.mjs plan|apply)--> railway CLI
```

### 1.5 Tests

Unit: the manifest checker's rules, each with a deliberate violation (a renamed or extra service, a domain on the worker, a proxy on postgres, a secret-shaped literal, a missing required key, an unknown health path, a missing region); the apply script's plan output for a fixture manifest (no CLI call in tests); the AI worker bootstrap refusing incomplete configuration and logging no secret. Integration: the AI worker bootstrap against the local PostgreSQL and Redis (asserts the baseline, pings Redis, stops on the signal). Live: D14's evidence on Railway.

### 1.6 Size, risks and what is raised with the owner

Size: about 1,200 lines in the repository, half tests, plus the Railway resources.

Risks: Railpack's handling of pnpm 12 and the Node pin (fallback: a Dockerfile); build-time `NODE_ENV=production` dropping devDependencies (fallback: install with dev dependencies, or set `NODE_ENV` at runtime only); IPv6-only private DNS for ioredis (fallback: `family=0` on the Redis URL); App Sleeping cold starts in Development.

Raised with the owner:

- **OD-DEP-001-01 (blocking provisioning).** Create the Fixora workspace in the Railway dashboard, give it the plan that billing requires, set its preferred region to US East, and make sure the Railway GitHub app can read `fixora-platform` from that workspace; then tell me the workspace name.
- **OD-DEP-001-02.** A soft email alert below the $50 hard limit (for example $40), if wanted.
- **OD-DEP-001-03.** Whether to adopt Railway's Infrastructure as Code (`railway` npm package, `.railway/railway.ts`) later in place of the manifest and script.
- **OD-DEP-001-04.** The separate migration credential (finding M8) before Staging.
- **OD-DEP-001-05 (merge gate).** Approval to merge this pull request once the Development project is verified.

## 2. Phase 2 implementation record

Appended after the implementation is verified.
