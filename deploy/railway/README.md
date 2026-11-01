# deploy/railway/

The Railway configuration of Fixora, as source-controlled data (FIX-DEP-001, decisions D1 to D15 in
`docs/implementation/FIX-DEP-001-plan.md`). Railway's Config as Code (`railway.json`) is not used:
new services can no longer adopt it and it stops being read on 2026-12-01. Whether to move to
Railway's Infrastructure as Code later is open with the owner (OD-DEP-001-03).

## development.json

The **Fixora Development** project in the existing workspace "Plaidware Solutions's Projects",
which it shares with other clients' projects: exactly the ten
resources of the Deployment Manifest section 2 (`docs/06-build/railway-cloudflare-deployment-manifest.yaml`)
and, per code service, every setting `scripts/railway/apply.mjs` writes:

| Field                                                        | Meaning                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace.id`, `project.id`, `environment.id`               | Railway IDs (not secret). The workspace's is set (the shared client workspace); the project's and environment's are `null` until provisioning. `apply.mjs` refuses to run anything while one is `null`.                                                                                                                                                                           |
| `budget`                                                     | `{ monthlyDollars: 50, enforcement: "monitored" }`: a monitored budget, never a hard stop (D15). There is no `usageLimit`, and the rules refuse one: Railway limits are per workspace, and a limit reached would stop every project in the shared workspace (D1).                                                                                                                 |
| `name`, `type`, `path`, `package`                            | The Railway service name and the deployable it runs (`APPROVED_DEPLOYABLES`, the manifest YAML).                                                                                                                                                                                                                                                                                  |
| `region`                                                     | `us-east4-eqdc4a` (US East) on all ten, set before the databases hold data.                                                                                                                                                                                                                                                                                                       |
| `customDomains`                                              | FIX-DEP-004 (D8): `{ hostname, targetPort }` entries on a public service only, the hostname exactly the one `deploy/cloudflare/development.json` binds to its role: `nawazcoded.me` on `homeowner-web`, `fixora-technician.`, `fixora-contractor.` and `fixora-api.nawazcoded.me`; `targetPort` `8080`, equal to the service's literal `PORT` (`RAILWAY_PORT`). Absent elsewhere. |
| `limits`                                                     | Per-replica ceilings on all ten, written to `deploy.limitOverride.containers.cpu` (vCPU) and `.memoryBytes` (whole bytes): 1 vCPU and 1 GiB, or 0.5 vCPU and 512 MiB on `fixora-ai-worker` and `redis`. They bound a runaway; usage below them is billed the same (D15).                                                                                                          |
| `source`                                                     | The GitHub repository, the branch Railway deploys and `checkSuites: true` (wait for CI). The branch is the FIX-DEP-001 pull request's until merge, then `main` (D12).                                                                                                                                                                                                             |
| `build.buildCommand`, `build.watchPatterns`                  | `pnpm turbo run build --filter=<package>...` from the repository root; a rebuild only when the app, a shared tree or a root build file (`.npmrc` included) changes (D6).                                                                                                                                                                                                          |
| `deploy.startCommand`                                        | `SERVICE_VERSION=$RAILWAY_GIT_COMMIT_SHA NODE_ENV=production pnpm --filter <package> start` (D7).                                                                                                                                                                                                                                                                                 |
| `deploy.preDeployCommand`                                    | `fixora-api` only: the migration plan, then the migrations (D8). `null` elsewhere.                                                                                                                                                                                                                                                                                                |
| `deploy.healthcheckPath`, `deploy.healthcheckTimeout`        | Railway's deploy-time check, 300 s: `/health/ready` on the API and the worker, `/health` on the web clients, none on the AI worker placeholder (D9, D10).                                                                                                                                                                                                                         |
| `deploy.restartPolicyType`, `deploy.restartPolicyMaxRetries` | `ON_FAILURE`, 10 retries.                                                                                                                                                                                                                                                                                                                                                         |
| `deploy.sleepApplication`                                    | `true` on the five web clients only (D11).                                                                                                                                                                                                                                                                                                                                        |
| `variables`                                                  | Non-secret literals or Railway references. Never a secret.                                                                                                                                                                                                                                                                                                                        |
| `template` (`postgres`, `redis`)                             | Railway's database templates as shipped (D2); only their region and ceilings are set. Versions are recorded at provisioning beside CI's PostgreSQL 16 and Redis 7 (OD-DEP-001-07).                                                                                                                                                                                                |

`null` means "must be unset". There is no TCP proxy field and no Railway-generated domain: FIX-DEP-001
gave no service a public address (D3). FIX-DEP-004 (D8) narrows that rule: a public service may carry
one **custom domain**, exactly the hostname the environment's Cloudflare configuration binds to its
role, reached through the Cloudflare proxy. The Cloudflare configuration is the one source of
hostnames; `customDomains` repeats it and the rules refuse any difference. Every Railway-generated
(`*.up.railway.app`) domain, every TCP proxy and every domain on `fixora-worker`, `fixora-ai-worker`,
`postgres` or `redis` is still refused.

### Variables

- Every backend: `APP_ENV=development` and `SERVICE_NAME` (its own name);
  `DATABASE_URL=${{postgres.DATABASE_URL}}` (the
  private URL, never `DATABASE_PUBLIC_URL`) and, where the bootstrap composes Redis,
  `REDIS_URL=${{redis.REDIS_URL}}`. `fixora-api` composes no Redis section, so it has no `REDIS_URL`.
- **`NODE_ENV` is never a variable.** Railway exposes service variables to the build, and
  `NODE_ENV=production` would make pnpm skip the devDependencies the build needs; the start and
  pre-deploy commands set it.
- **`SERVICE_VERSION` is never a variable either.** Railway gives `RAILWAY_GIT_COMMIT_SHA` only to
  the running container; a `${{RAILWAY_GIT_COMMIT_SHA}}` reference resolved to empty text on the
  first deployment and the configuration refused to start. The start and pre-deploy commands set
  `SERVICE_VERSION=$RAILWAY_GIT_COMMIT_SHA`, so every start line carries the commit.
- `PORT` on `fixora-worker` is the literal `8080`, equal to `WORKER_HEALTH_PORT`, so Railway's
  check reaches the worker's private listener (D9). On a service with a custom domain
  (`homeowner-web`, `technician-web`, `contractor-web`, `fixora-api`) it is the literal `8080`, and
  each custom domain's `targetPort` equals it (FIX-DEP-004 D8, amended at provisioning: Railway left
  the target port of a domain created without `--port` `null`, so the port is declared and verified;
  `RAILWAY_PORT`). Elsewhere (`operations-web`, `management-web`) Railway injects it, and a `PORT`
  variable there is a `RAILWAY_PORT` finding.
- Web clients: `PUBLIC_APP_ENV=development` and `NEXT_TELEMETRY_DISABLED=1`.
- No R2, Turnstile, AI or provider variable.

### Development values

The required keys without defaults get operational Development values. None is a founder, legal or
commercial threshold (their sections say so); each environment states its own, and each honours its
section's validator, which the manifest test reads from the source.

| Key                                  | Value                 | Why                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_BODY_LIMIT_BYTES`               | `1048576`             | 1 MiB of JSON, far above any Wave 0 body; minimum 1024.                                                                                                                                                                                                                                                 |
| `API_REQUEST_TIMEOUT_MS`             | `10000`               | 10 s per request; minimum 100.                                                                                                                                                                                                                                                                          |
| `API_HEALTH_CHECK_TIMEOUT_MS`        | `2000`                | Must be shorter than the request timeout, so a stalled dependency reports not ready first; minimum 10.                                                                                                                                                                                                  |
| `API_CORS_ALLOWED_ORIGINS`           | the three web origins | FIX-DEP-004 (D12): exactly `https://nawazcoded.me,https://fixora-technician.nawazcoded.me,https://fixora-contractor.nawazcoded.me`, the bound web roles of `deploy/cloudflare/development.json`; `none` while none is bound. No loopback http (OD-SEC-002-04). `RAILWAY_CORS` refuses drift either way. |
| `OUTBOX_DISPATCH_POLL_INTERVAL_MS`   | `1000`                | A one-second look for due rows; minimum 100.                                                                                                                                                                                                                                                            |
| `OUTBOX_DISPATCH_BATCH_SIZE`         | `50`                  | Small batches for a small database; 1 to 1000.                                                                                                                                                                                                                                                          |
| `OUTBOX_DISPATCH_MAX_ATTEMPTS`       | `10`                  | About four minutes of retries with the backoff below before a row is parked; 1 to 1,000,000.                                                                                                                                                                                                            |
| `OUTBOX_DISPATCH_BACKOFF_BASE_MS`    | `1000`                | 1 s after the first failure, doubling; minimum 100.                                                                                                                                                                                                                                                     |
| `OUTBOX_DISPATCH_BACKOFF_MAX_MS`     | `60000`               | At most a minute between retries; not below the base.                                                                                                                                                                                                                                                   |
| `OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS` | `5000`                | One publish to Redis is bounded at 5 s; minimum 100.                                                                                                                                                                                                                                                    |
| `WORKER_HEALTH_PORT`, `PORT`         | `8080`                | The worker's private health listener and Railway's check port, the same (D9).                                                                                                                                                                                                                           |
| `PORT` (custom-domain services)      | `8080`                | `homeowner-web`, `technician-web`, `contractor-web` and `fixora-api`: the port the process listens on and each custom domain's `targetPort` (FIX-DEP-004 D8). `8080` is the port Railway injected before; the API's start line logged `port=8080`.                                                      |
| `WORKER_HEALTH_CHECK_TIMEOUT_MS`     | `2000`                | Bound on the database and Redis pings of `/health/ready`; minimum 100.                                                                                                                                                                                                                                  |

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
names the project and environment explicitly as well. No mode sets, changes, removes or reads a usage
limit: `apply.mjs` never calls `railway usage` (D1).

**Every mode re-links this directory, `plan` and `verify` included.** `railway link` changes only the
CLI's local state on this machine (the record above); it changes nothing in Railway. It runs first
in every mode because that record is what `railway add` and `railway environment config` act on,
and only a link made with the manifest's IDs proves the record is Fixora Development's rather than
an inherited one. "Read-only" for `plan` and `verify` means read-only on Railway.

**apply**, in order, each step read back before the next:

1. missing resources: `railway add --database postgres|redis` (renamed from Railway's display name
   to `postgres`/`redis` through `railway api` when needed) and empty services
   (`railway add --service <name>`). A service that still carries the template's display name
   (`Postgres`, `Redis`, with or without a `-N` suffix, any case), left by a run whose rename did not
   happen, is adopted by renaming it instead of adding another database; if there is more than one,
   apply stops (exit 1) and the extra ones are deleted by hand. After each creation only the service
   list is read again. A new service starts in the workspace's default region, which
   `deploy.multiRegionConfig` records as `sfo`;
2. the settings, the resource ceilings, the region and the variables as **one JSON patch per service
   on stdin**:

   ```text
   railway environment edit --project <id> --environment <id> --message "FIX-DEP-001 apply <name>" --json < patch
   {"services":{"<service ID>":{"build":{"buildCommand":"..."},
     "deploy":{"limitOverride":{"containers":{"cpu":1}},
               "multiRegionConfig":{"us-east4-eqdc4a":{"numReplicas":1},"sfo":null}},
     "variables":{"APP_ENV":{"value":"..."}}}}}
   ```

   The patch is keyed by service ID and nests each setting path (`build.buildCommand` becomes
   `{"build":{"buildCommand":...}}`). CLI 5.71.0 ignores every `--service-config` flag whenever
   stdin is not a terminal (as under a script or CI) and answers
   `{"committed":false,"message":"No changes to apply"}` with exit 0, so no flag is used and an edit
   passes only on `"committed":true`; anything else stops apply (exit 1) naming the service. The
   region goes in the same patch whenever a service is not in exactly `us-east4-eqdc4a`: one replica
   there and every other region key set to `null`, which removes it (the `sfo` of a new service
   included). `railway scale` is not used: CLI 5.71.0 rejects `sfo` as a region and misreads
   `--project` on it. `fixora-api` is edited first and committed (not `--stage`d), then
   `railway environment config --json` is read back to confirm the stored types (arrays, numbers,
   booleans, the memory ceiling in whole bytes, replicas in exactly the patched region) before any
   other service is changed. The database templates get their ceilings
   (`deploy.limitOverride.containers.cpu` and `.memoryBytes`) and region and nothing else;

3. **remove the templates' public TCP proxies.** Railway's Postgres and Redis templates ship with a
   TCP proxy (their `DATABASE_PUBLIC_URL`/`REDIS_PUBLIC_URL`), which D3 forbids. Before any source
   is connected, apply reads every service's domains and TCP proxies once and stops (exit 1,
   nothing connected) while any service has a TCP proxy or a domain other than its bound custom
   domain. Remove each one, then run apply again:

   ```text
   railway tcp-proxy list --service postgres --json     # and --service redis
   railway tcp-proxy delete <id> --yes
   ```

   A public domain is removed in the service's Networking settings in the Railway dashboard.
   Record "no TCP proxy on postgres or redis" in the D14 evidence;

4. **the bound custom domains** (FIX-DEP-004 D8): for each public service whose role
   `deploy/cloudflare/development.json` binds, `railway domain list --service <name> --json` is read
   and, when the bound hostname is missing,

   ```text
   railway domain <host> --port <targetPort> --service <name> --project <id> --environment <id> --json
   ```

   creates it with the manifest's declared `targetPort` (equal to the service's literal `PORT`,
   written in its patch in step 2). An existing bound domain whose live target port differs from the
   declared one, `null` included, gets

   ```text
   railway domain update <host> --port <targetPort> --service <name> --project <id> --environment <id> --json
   ```

   Only the bound hostname of a manifest service is ever passed. Every created or updated domain is
   read again with `domain list`; a live target port other than the declared one stops apply
   (exit 1), and nothing is connected or deleted. No CLI answer (the create answer carries Railway's
   verification token) is printed. Amended at provisioning (2026-11-01): the four domains created
   without `--port` came back with `targetPort: null`, so the port is declared and verified; there is
   no fallback. The DNS records Railway asks for are written by `scripts/cloudflare/apply.mjs`
   afterwards (`deploy/cloudflare/README.md`);

5. the sources (`railway service source connect --repo --branch`, then `source.checkSuites` in a
   patch as above): the web
   clients and `fixora-api` first. The two workers are connected only once `fixora-api`'s latest
   deployment has succeeded, so the migrations have run (D8). Until then apply ends with
   `INCOMPLETE` (exit 1); run it again after the API is healthy.

apply never deletes a resource, variable or domain, never unsets a setting and never creates a
Railway-generated domain or a TCP proxy; verify reports anything of that kind for a person to
remove. Before anything runs, the Cloudflare configuration of the environment must pass its own
rules (`scripts/cloudflare/rules.mjs`): no role is bound, and so no custom domain created, while a
control would run on a provider default without the owner's decision or interim acceptance
(FIX-DEP-004 D13). A setting the manifest sets
to `false` (or another platform default) that Railway leaves out of `environment config --json`
counts as stored, so apply does not re-issue it on every run.

**Output.** Service names, setting paths, variable keys and pass or fail; never a variable value
and never raw CLI output: JSON is parsed in memory and a failed call is reported by its command
words only. A plan prints each edit as one line, its patch by service name and setting path, every
variable value `<redacted>`:
`railway environment edit ... --json < patch fixora-api: build.buildCommand "...", deploy.multiRegionConfig {"us-east4-eqdc4a":{"numReplicas":1},"sfo":null}, variables.APP_ENV.value <redacted>`.

**Assumptions to confirm at the first run.** The shape of `railway status --json` (`id`,
`workspaceId`, `environments.edges`) and the `~/.railway/config.json` link record were observed with
CLI 5.71.0 on another project. The shapes of `railway service list --json`,
`railway environment config --json` (settings keyed by service ID, a template's image at
`source.image`; a ceiling at `deploy.limitOverride.containers.{cpu,memoryBytes}`, left out when
unset), `railway usage projects --json` and `railway list --json` (read by `spend.mjs`), the
template's display name, the template
images (`ghcr.io/railwayapp-templates/postgres-ssl` or `postgres`; `redis`, `bitnami/redis` or
`ghcr.io/railwayapp-templates/redis`), a template's own start command (allowed only when it runs
`postgres` or `redis-server`) and the shell interpretation of the start and pre-deploy commands follow
Railway's documentation but have not been observed against a Fixora project yet. Each reader fails closed: an
unexpected shape is a refusal or a finding, never a pass.

## Cost control (D15)

The $50 a month is a **monitored budget, not a hard stop**. Fixora Development shares its workspace
with other clients' projects, some in production, and Railway sets usage limits per workspace: a
limit reached would take every one of them offline, databases included. So no usage limit is set,
changed or removed, now or by any script here.

What bounds the cost instead:

- **Per-service ceilings** (`limits`). At Pro prices ($20 per vCPU-month, $10 per GB-month of
  memory, $0.15 per GB-month of volume, $0.05 per GB of egress) the ten ceilings together allow
  9 vCPU and 9 GiB, about $270 to $280 a month if every service ran at its ceiling all month with the
  web clients awake. They bound a runaway; they do not enforce $50, and usage below them is billed
  the same.
- **Sleeping web clients** (D11) and mostly idle backends. Expected Development usage is an
  estimate until the first readouts: roughly $8 to $15 a month, mostly the always-on `fixora-api`,
  `fixora-worker`, `fixora-ai-worker`, `postgres` and `redis` at low memory and near-zero CPU.
- **The readout**, below, refreshed at every delivery and shown on the progress report and the
  progress site's Status tile.

## scripts/railway/spend.mjs

```text
node scripts/railway/spend.mjs            # print Fixora Development's spend against the budget
node scripts/railway/spend.mjs --write    # also refresh the progress report (or --write <report>)
```

Exit codes: 0 not provisioned or within budget, 1 projected over or over budget, 2 usage error,
refusal, CLI failure or unreadable output.

While the manifest's project ID is `null` the status is `not-provisioned` and nothing is called.
Otherwise it makes two read-only calls in the repository root:

- `railway usage projects --workspace <id> --project <id> --json`: the period-to-date dollars and
  the billing period, refused unless the answer names exactly the manifest's workspace and project.
  The dollars are before the workspace's included Pro credit, which other projects share;
- `railway list --json`, only for the project's `createdAt` (refused when absent).

The projection extrapolates the spend over the observed window, from the later of the billing period
start and the project's creation, to the period end; it is never below the spend and is withheld
until 24 hours have been observed. The status is `over-budget` when the spend reaches the budget,
`projected-over` when the projection passes it, otherwise `within-budget`; dollars are compared to
the cent, as printed.

`--write` replaces, in place, the one `<!-- hosting-spend ... -->` block and the one "Hosting spend"
row of section 1 of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` and leaves every other byte;
it refuses (exit 2) when either is missing or appears twice, and a second run changes nothing.

**Output.** Fixora Development's spend, budget, percentage, projection, billing period, read time
and status, and its services' totals by name. Never another project, the workspace total or its
name, raw CLI output or a variable value.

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
- each live domain by hostname and kind (`custom` or `service`), from `domain list --json` and the
  environment configuration's `networking`, de-duplicated by hostname; the bound hostnames and the
  CORS origins from `deploy/cloudflare/<environment>.json` (FIX-DEP-004 D8, D12);
- a database's template from its live image, so `verify` reports a service named `postgres` or
  `redis` that has a repository, a build command, a foreign start command or another image. The
  template's own variables are not judged;
- the cross-field rules the API, the worker and the outbox enforce at start-up, including
  `API_SSE_HEARTBEAT_MS` shorter than `API_SSE_MAX_LIFETIME_MS`.

## Deliberately not here

- DNS, TLS and the edge rules: FIX-DEP-004, `deploy/cloudflare/` and `scripts/cloudflare/`. Only the
  bound custom domains are created here; no Railway-generated domain is, since it would bypass the
  edge. Until origin lock-down (OD-SEC-002-07), a custom domain is still reachable around Cloudflare
  through Railway's shared edge; the owner accepted that for Development (OD-DEP-004-05).
- R2 buckets and credentials: FIX-DEP-005. Turnstile keys: with the client requirements that need them.
- Staging and Production: FIX-DEP-002 and FIX-DEP-003, and where they live (OD-DEP-001-06).
- The release pipeline and the release order of migrations, API and workers (finding M13): FIX-DEP-007.
  The pre-deploy migration of `fixora-api` is a Development-only bootstrap.
- A separate migration credential (finding M8, OD-DEP-001-04).
- A usage limit of any kind on the shared workspace (D1). A live spend tile or alert on the progress
  site needs a read-only Railway token stored as a Worker secret (OD-DEP-001-02).

## Provisioning evidence

After apply, the IDs are written into `development.json` (they are not secret) and the evidence of
D14 is recorded in section 2 of `docs/implementation/FIX-DEP-001-plan.md`: each code service's
successful deployment and health check, the start lines with `service_name`, `environment` and
`version`, the references resolving to `*.railway.internal` (host only), a clean `apply.mjs verify`
(the ceilings included) and a `spend.mjs --write` readout of Fixora Development's spend. No variable
value or credential is ever recorded.
