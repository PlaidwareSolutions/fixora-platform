# deploy/railway/

The Railway configuration of Fixora, as source-controlled data (FIX-DEP-001, decisions D1 to D14 in
`docs/implementation/FIX-DEP-001-plan.md`). Railway's Config as Code (`railway.json`) is not used:
new services can no longer adopt it and it stops being read on 2026-12-01. Whether to move to
Railway's Infrastructure as Code later is open with the owner (OD-DEP-001-03).

## development.json

The **Fixora Development** project in the owner-created Fixora workspace: exactly the ten
resources of the Deployment Manifest section 2 (`docs/06-build/railway-cloudflare-deployment-manifest.yaml`)
and, per code service, every setting `scripts/railway/apply.mjs` writes:

| Field                                                        | Meaning                                                                                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workspace.id`, `project.id`, `environment.id`               | Railway IDs (not secret). `null` until provisioning; the script refuses to run anything while one is `null`.                                                             |
| `usageLimit`                                                 | The workspace hard limit, $50 a month (owner decision). Railway limits are per workspace; reaching it takes every workload in the workspace offline, databases included. |
| `name`, `type`, `path`, `package`                            | The Railway service name and the deployable it runs (`APPROVED_DEPLOYABLES`, the manifest YAML).                                                                         |
| `region`                                                     | `us-east4-eqdc4a` (US East) on all ten, set before the databases hold data.                                                                                              |
| `source`                                                     | The GitHub repository, the branch Railway deploys and `checkSuites: true` (wait for CI). The branch is the FIX-DEP-001 pull request's until merge, then `main` (D12).    |
| `build.buildCommand`, `build.watchPatterns`                  | `pnpm turbo run build --filter=<package>...` from the repository root; a rebuild only when the app, a shared tree or a root build file (`.npmrc` included) changes (D6). |
| `deploy.startCommand`                                        | `NODE_ENV=production pnpm --filter <package> start`.                                                                                                                     |
| `deploy.preDeployCommand`                                    | `fixora-api` only: the migration plan, then the migrations (D8). `null` elsewhere.                                                                                       |
| `deploy.healthcheckPath`, `deploy.healthcheckTimeout`        | Railway's deploy-time check, 300 s: `/health/ready` on the API and the worker, `/health` on the web clients, none on the AI worker placeholder (D9, D10).                |
| `deploy.restartPolicyType`, `deploy.restartPolicyMaxRetries` | `ON_FAILURE`, 10 retries.                                                                                                                                                |
| `deploy.sleepApplication`                                    | `true` on the five web clients only (D11).                                                                                                                               |
| `variables`                                                  | Non-secret literals or Railway references. Never a secret.                                                                                                               |
| `template` (`postgres`, `redis`)                             | Railway's database templates as shipped (D2); only their region is set. Versions are recorded at provisioning beside CI's PostgreSQL 16 and Redis 7 (OD-DEP-001-07).     |

`null` means "must be unset". There is no `domains` or TCP proxy field: no service gets a public
address in this requirement (D3).

### Variables

- Every backend: `APP_ENV=development`, `SERVICE_NAME` (its own name) and
  `SERVICE_VERSION=${{RAILWAY_GIT_COMMIT_SHA}}`; `DATABASE_URL=${{postgres.DATABASE_URL}}` (the
  private URL, never `DATABASE_PUBLIC_URL`) and, where the bootstrap composes Redis,
  `REDIS_URL=${{redis.REDIS_URL}}`. `fixora-api` composes no Redis section, so it has no `REDIS_URL`.
- **`NODE_ENV` is never a variable.** Railway exposes service variables to the build, and
  `NODE_ENV=production` would make pnpm skip the devDependencies the build needs; the start and
  pre-deploy commands set it.
- `PORT` on `fixora-api` and the web clients is injected by Railway. On `fixora-worker` it is the
  literal `8080`, equal to `WORKER_HEALTH_PORT`, so Railway's check reaches the worker's private
  listener.
- Web clients: `PUBLIC_APP_ENV=development` and `NEXT_TELEMETRY_DISABLED=1`.
- No R2, Turnstile, AI or provider variable.

### Development values

The required keys without defaults get operational Development values. None is a founder, legal or
commercial threshold (their sections say so); each environment states its own, and each honours its
section's validator, which the manifest test reads from the source.

| Key                                  | Value     | Why                                                                                                    |
| ------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------ |
| `API_BODY_LIMIT_BYTES`               | `1048576` | 1 MiB of JSON, far above any Wave 0 body; minimum 1024.                                                |
| `API_REQUEST_TIMEOUT_MS`             | `10000`   | 10 s per request; minimum 100.                                                                         |
| `API_HEALTH_CHECK_TIMEOUT_MS`        | `2000`    | Must be shorter than the request timeout, so a stalled dependency reports not ready first; minimum 10. |
| `API_CORS_ALLOWED_ORIGINS`           | `none`    | The explicit deny until FIX-DEP-004 names the hostnames.                                               |
| `OUTBOX_DISPATCH_POLL_INTERVAL_MS`   | `1000`    | A one-second look for due rows; minimum 100.                                                           |
| `OUTBOX_DISPATCH_BATCH_SIZE`         | `50`      | Small batches for a small database; 1 to 1000.                                                         |
| `OUTBOX_DISPATCH_MAX_ATTEMPTS`       | `10`      | About four minutes of retries with the backoff below before a row is parked; 1 to 1,000,000.           |
| `OUTBOX_DISPATCH_BACKOFF_BASE_MS`    | `1000`    | 1 s after the first failure, doubling; minimum 100.                                                    |
| `OUTBOX_DISPATCH_BACKOFF_MAX_MS`     | `60000`   | At most a minute between retries; not below the base.                                                  |
| `OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS` | `5000`    | One publish to Redis is bounded at 5 s; minimum 100.                                                   |
| `WORKER_HEALTH_PORT`, `PORT`         | `8080`    | The worker's private health listener and Railway's check port, the same (D9).                          |
| `WORKER_HEALTH_CHECK_TIMEOUT_MS`     | `2000`    | Bound on the database and Redis pings of `/health/ready`; minimum 100.                                 |

## scripts/railway/apply.mjs

```text
node scripts/railway/apply.mjs plan     # read the live project, print the calls apply would make
node scripts/railway/apply.mjs apply    # make them
node scripts/railway/apply.mjs verify   # read-only: the D13 rules against the live project
```

Exit codes: 0 ok, 1 findings or an incomplete apply, 2 usage error or guard refusal.

**Link guard (D1), before anything else.** All three IDs must be set; then
`railway link --workspace <id> --project <id> --environment <id>` runs in the repository root, and
all of the following must hold:

- `railway status --json` names the manifest's project (`id`) and workspace (`workspaceId`);
- the manifest's environment is one of that project's (`environments.edges[].node.id`). Status names
  no linked environment (CLI 5.71.0);
- the CLI's own link record for exactly the repository root (`projects[<repository root>]` in
  `~/.railway/config.json`) holds the manifest's project and environment. The CLI lets a directory
  inherit the link of its nearest linked ancestor, and this checkout has inherited another client's
  project that way, so an ancestor's record never counts. Only the two IDs are read from that file
  and nothing from it is printed.

A `null`, mismatched or unreadable ID refuses with exit 2 before any other call. Commands such as
`railway add` and `railway environment config` act only on the linked project. Every other call
names the project and environment explicitly as well; the usage limit is always set and read with
`--workspace <id>`.

**Every mode re-links this directory, `plan` and `verify` included.** `railway link` changes only the
CLI's local state on this machine (the record above); it changes nothing in Railway. It runs first
in every mode because that record is what `railway add` and `railway environment config` act on,
and only a link made with the manifest's IDs proves the record is Fixora Development's rather than
an inherited one. "Read-only" for `plan` and `verify` means read-only on Railway.

**apply**, in order, each step read back before the next:

1. the workspace hard limit (`railway usage limit set --workspace <id> --target workspace --hard 50`),
   read back with `railway usage limit status --workspace <id>`; nothing is created unless it matches;
2. missing resources: `railway add --database postgres|redis` (renamed from Railway's display name
   to `postgres`/`redis` through `railway api` when needed) and empty services
   (`railway add --service <name>`). A service that still carries the template's display name
   (`Postgres`, `Redis`, with or without a `-N` suffix, any case), left by a run whose rename did not
   happen, is adopted by renaming it instead of adding another database; if there is more than one,
   apply stops (exit 1) and the extra ones are deleted by hand. After each creation only the service
   list is read again;
3. the region: `railway scale --project <id> --service <name> us-east4-eqdc4a=1`, any other region
   set to 0;
4. the settings and variables through `railway environment edit --service-config <service> <path> <value>`:
   `fixora-api` first, then `railway environment config --json` is read back to confirm the stored
   types (arrays, numbers, booleans) before any other service is changed;
5. **remove the templates' public TCP proxies.** Railway's Postgres and Redis templates ship with a
   TCP proxy (their `DATABASE_PUBLIC_URL`/`REDIS_PUBLIC_URL`), which D3 forbids. Before any source
   is connected, apply reads every service's domains and TCP proxies once and stops (exit 1,
   nothing connected) while any service has one. Remove each one, then run apply again:

   ```text
   railway tcp-proxy list --service postgres --json     # and --service redis
   railway tcp-proxy delete <id> --yes
   ```

   A public domain is removed in the service's Networking settings in the Railway dashboard.
   Record "no TCP proxy on postgres or redis" in the D14 evidence;

6. the sources (`railway service source connect --repo --branch`, then `source.checkSuites`): the web
   clients and `fixora-api` first. The two workers are connected only once `fixora-api`'s latest
   deployment has succeeded, so the migrations have run (D8). Until then apply ends with
   `INCOMPLETE` (exit 1); run it again after the API is healthy.

apply never deletes a resource or variable, never unsets a setting and never creates a domain or a
TCP proxy; verify reports anything of that kind for a person to remove. A setting the manifest sets
to `false` (or another platform default) that Railway leaves out of `environment config --json`
counts as stored, so apply does not re-issue it on every run.

**Output.** Service names, setting paths, variable keys and pass or fail; never a variable value
(shown as `<redacted>` in a plan) and never raw CLI output: JSON is parsed in memory and a failed
call is reported by its command words only.

**Assumptions to confirm at the first run.** The shape of `railway status --json` (`id`,
`workspaceId`, `environments.edges`) and the `~/.railway/config.json` link record were observed with
CLI 5.71.0 on another project. The shapes of `railway service list --json`,
`railway environment config --json` (settings keyed by service ID, a template's image at
`source.image`), `railway usage limit status --json`, the template's display name, the template
images (`ghcr.io/railwayapp-templates/postgres-ssl` or `postgres`; `redis`, `bitnami/redis` or
`ghcr.io/railwayapp-templates/redis`), a template's own start command (allowed only when it runs
`postgres` or `redis-server`) and the shell interpretation of the start and pre-deploy commands follow
Railway's documentation but have not been observed against a Fixora project yet. Each reader fails closed: an
unexpected shape is a refusal or a finding, never a pass.

## The rules (D13)

`scripts/railway/rules.mjs` holds one rule set for the manifest and the live project;
`scripts/railway/manifest.test.mjs` proves each rule with a deliberate violation (`pnpm test` runs it).
The references come from the repository:

- names, source paths and types from the manifest YAML and `APPROVED_DEPLOYABLES`;
- a backend's keys from the sections its bootstrap composes (`sections: [...]` in
  `apps/<dir>/src/bootstrap.ts`, plus the runtime section), read from the section sources: a key
  without `.optional()` or `.withDefault(` is required, an integer's `min`/`max` bound its value. A
  web client's keys from its `.env.example`. The test also checks every backend variable against the
  backend's `.env.example`;
- a health path from the application's source: a Next.js `src/app/<path>/route.ts`, or a route
  declaration in a backend's non-test source (`path: '<path>'` in a route table, or
  `path === '<path>'` in a handler whose `path` is the request's). Any other quoted string, such as
  the API's `/health` prefix, is not a route. The path must already be canonical: no `.` or `..`
  segment, no doubled slash and no trailing slash except `/` itself;
- a database's template from its live image, so `verify` reports a service named `postgres` or
  `redis` that has a repository, a build command, a foreign start command or another image. The
  template's own variables are not judged;
- the cross-field rules the API, the worker and the outbox enforce at start-up, including
  `API_SSE_HEARTBEAT_MS` shorter than `API_SSE_MAX_LIFETIME_MS`.

## Deliberately not here

- Public domains and DNS: FIX-DEP-004 (Cloudflare). No Railway-generated domain is created, since it
  would bypass the edge.
- R2 buckets and credentials: FIX-DEP-005. Turnstile keys: with the client requirements that need them.
- Staging and Production: FIX-DEP-002 and FIX-DEP-003, and where they live (OD-DEP-001-06).
- The release pipeline and the release order of migrations, API and workers (finding M13): FIX-DEP-007.
  The pre-deploy migration of `fixora-api` is a Development-only bootstrap.
- A separate migration credential (finding M8, OD-DEP-001-04).
- A soft usage alert (OD-DEP-001-02).

## Provisioning evidence

After apply, the IDs are written into `development.json` (they are not secret) and the evidence of
D14 is recorded in section 2 of `docs/implementation/FIX-DEP-001-plan.md`: each code service's
successful deployment and health check, the start lines with `service_name`, `environment` and
`version`, the references resolving to `*.railway.internal` (host only), a clean `apply.mjs verify`,
the workspace limit read back and Fixora Development's usage. No variable value or credential is
ever recorded.
