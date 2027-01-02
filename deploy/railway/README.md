# deploy/railway/

The Railway configuration of Fixora, as source-controlled data (FIX-DEP-001, decisions D1 to D15 in
`docs/implementation/FIX-DEP-001-plan.md`), one manifest per environment: `development.json` and
`staging.json` (FIX-DEP-002, decisions D1 to D12 in `docs/implementation/FIX-DEP-002-plan.md`), each
its own project in the same workspace, applied by one toolset with the environment as a parameter.
`production.json` (FIX-DEP-003 Part 1, decisions D-1 to D-9 in `docs/implementation/FIX-DEP-003-plan.md`) is configuration only: Production does not exist, and `apply.mjs` refuses it while any ID, the region, the budget or the backup posture is unset (section "production.json" below). Railway's Config as Code (`railway.json`) is not used:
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
| `sealedVariables`                                            | Optional, code services only (FIX-HO-001 D8): the **names** of variables the owner creates as sealed Railway variables, never their values. Each is a key the service reads and none is also in `variables` (`RAILWAY_VARIABLE_SEALED`). See "Sealed variables and the identity provider".                                                                                        |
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
  `REDIS_URL=${{redis.REDIS_URL}}`. `fixora-api` has no `REDIS_URL` while label
  reading is off (below): it needs Redis for nothing else.
- **`NODE_ENV` is never a variable.** Railway exposes service variables to the build, and
  `NODE_ENV=production` would make pnpm skip the devDependencies the build needs; the start and
  pre-deploy commands set it.
- **`SERVICE_VERSION` is never a variable either.** Railway gives `RAILWAY_GIT_COMMIT_SHA` only to
  the running container; a `${{RAILWAY_GIT_COMMIT_SHA}}` reference resolved to empty text on the
  first deployment and the configuration refused to start. The start and pre-deploy commands set
  `SERVICE_VERSION=$RAILWAY_GIT_COMMIT_SHA`, so every start line carries the commit.
- `PORT` on `fixora-worker` is the literal `8080`, equal to `WORKER_HEALTH_PORT`, so Railway's
  check reaches the worker's private listener (D9). On a service with a custom domain
  (`homeowner-web`, `technician-web`, `operations-web`, `contractor-web`, `management-web`,
  `fixora-api`) it is the literal `8080`, and
  each custom domain's `targetPort` equals it (FIX-DEP-004 D8, amended at provisioning: Railway left
  the target port of a domain created without `--port` `null`, so the port is declared and verified;
  `RAILWAY_PORT`). Elsewhere Railway injects it, and a `PORT` variable there is a `RAILWAY_PORT`
  finding.
- The staff web applications (`operations-web`, `management-web`; FIX-SEC-005 Part 3b): the Cloudflare
  Access team domain and audience tag (`STAFF_EDGE_ACCESS_TEAM_DOMAIN`, `STAFF_EDGE_ACCESS_AUDIENCE`,
  neither a secret, the same four times: one Access application), `STAFF_APP_ORIGIN` (their own
  origin), `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER=stytch`, and the sealed `STYTCH_PROJECT_ID`,
  `STYTCH_SECRET`, `STYTCH_ENV` the owner sets to the same values as the environment's `fixora-api`.
  In Production, while a staff role has no host, none of these is required
  (`PRODUCTION_STAFF_KEYS`); the service answers nobody without the edge keys. The staff origins are
  not CORS origins of the API or the bucket (their browsers call only their own origin).
- Web clients: `PUBLIC_APP_ENV=development` and `NEXT_TELEMETRY_DISABLED=1`.
- `fixora-api`: `AUTH_PROVIDER=stytch` (FIX-HO-001 D5); `homeowner-web`: `PUBLIC_API_BASE_URL`,
  the API domain already bound in the environment (`https://fixora-api.nawazcoded.me` here,
  `https://fixora-staging-api.nawazcoded.me` on Staging), and `PUBLIC_AUTH_PROVIDER=stytch`
  (FIX-HO-001 D7, D8). The Stytch keys are sealed variables, never manifest values (below).
- R2 on `fixora-api` (FIX-VS-002 Part 2), `fixora-worker` (FIX-ID-006 Part C) and `fixora-ai-worker` (FIX-DIAG-009, below): `R2_ACCOUNT_ID`, `R2_BUCKET` and `STORAGE_SIGNED_URL_TTL_SECONDS` are manifest variables (account and bucket from `deploy/cloudflare/r2/<environment>.json`, the lifetime cap equal to the Diagnosis upload-link lifetime, 900 s), `R2_ACCESS_KEY` and `R2_SECRET_KEY` are sealed variables the owner sets. All five are set together or none: with none the API composes no store (Diagnosis uploads keep refusing `DIAGNOSIS_STORAGE_UNAVAILABLE`); with only some the API refuses to start. On `fixora-api` and `fixora-worker`, which read storage whenever the keys are present, **the owner seals the two credentials before `apply` writes the other three**; on `fixora-ai-worker`, which reads storage only with `DIAGNOSIS_PROCESSING=on`, the owner may seal at any time and `apply` refuses only to switch processing on before the seal (below). No Turnstile variable. The AI worker carries `DIAGNOSIS_AI_PROVIDER=none` (FIX-DIAG-007 Part 2), below.

### Sealed variables and the identity provider (FIX-HO-001 D8)

A provider credential never sits in a manifest, and a `${{shared.*}}` reference is refused
(`RAILWAY_ISOLATION`), so a variable the owner sets by hand has a declared place: a service's
`sealedVariables` lists its **names**. On Development and Staging:

| Service            | `sealedVariables`                                  | Selected by                                 |
| ------------------ | -------------------------------------------------- | ------------------------------------------- |
| `fixora-api`       | `STYTCH_PROJECT_ID`, `STYTCH_SECRET`, `STYTCH_ENV` | `AUTH_PROVIDER` (`stytch`)                  |
| `homeowner-web`    | `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`                | `PUBLIC_AUTH_PROVIDER` (`stytch`)           |
| `technician-web`   | `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`                | `PUBLIC_AUTH_PROVIDER` (`stytch`)           |
| `contractor-web`   | `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`                | `PUBLIC_AUTH_PROVIDER` (`stytch`)           |
| `fixora-ai-worker` | `DIAGNOSIS_ANTHROPIC_API_KEY`                      | `DIAGNOSIS_AI_PROVIDER` (`anthropic`)       |
| `fixora-ai-worker` | `R2_ACCESS_KEY`, `R2_SECRET_KEY`                   | `DIAGNOSIS_PROCESSING` (`on`; FIX-DIAG-009) |
| `fixora-api`       | `LABEL_READING_PROVIDER_API_KEY`                   | `LABEL_READING_PROVIDER` (`anthropic`)      |
| `fixora-api`       | `INTEGRATION_SECRET_TEST_RECEIVER`                 | `INTEGRATION_SCRIPTED_PARTNER` (not `off`)  |
| `fixora-worker`    | `INTEGRATION_SECRET_TEST_RECEIVER`                 | `INTEGRATION_SCRIPTED_PARTNER` (not `off`)  |

- `rules.mjs`: each name is a key the service reads and is not also in `variables`
  (`RAILWAY_VARIABLE_SEALED`); a web client's sealed names are exempt from "every `.env.example` key
  is required". Every key a configuration section declares as a secret is refused in `variables` by its
  name, listed as sealed or not (`RAILWAY_VARIABLE_SECRET`). A field no rule knows
  (`RAILWAY_FIELD_UNKNOWN`) and a name given twice are refused too.
- `apply.mjs`: never writes a sealed name; `verify` reads a live sealed variable by presence only
  (never its value, and never as "not in the manifest"), and reports each sealed name **absent** live
  while the service's provider key (`AUTH_PROVIDER` or `PUBLIC_AUTH_PROVIDER`) is `stytch` as
  `RAILWAY_DRIFT`: the service would refuse to start.
- Both environments' providers are `stytch`, with the sealed variables confirmed present by name. A
  live email-code sign-in passed in Development on 2026-11-04: the account reached `ACTIVE`. To undo
  in an environment, set `AUTH_PROVIDER` to `unselected` and `PUBLIC_AUTH_PROVIDER` to `none`; the
  API then answers a credential with `AUTH_PROVIDER_UNAVAILABLE`, and the entry screen says sign-in
  is not available yet.

**Owner action (OD-HO-001-03), per environment.** Create the Stytch project (its `test` environment
for Development and Staging), then in Railway set on `fixora-api` the sealed variables
`STYTCH_PROJECT_ID`, `STYTCH_SECRET` and `STYTCH_ENV` (`test`), and on `homeowner-web` the sealed
variable `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` (the project's public token). Then flip
`AUTH_PROVIDER` and `PUBLIC_AUTH_PROVIDER` to `stytch` in the manifest, one line each, and run
`apply`; `verify` then reports any sealed variable still missing. The adapter is unverified against
a live Stytch project until this is done (`platform/auth-stytch/README.md`).

**Stytch dashboard steps, per Test environment (state on 2026-11-04).** Already done on both the
Development and Staging Test environments: authorised domains and redirect URLs (including
`<homeowner origin>/auth/callback`), email one-time codes, passwords, OAuth and passkeys enabled,
and the maximum session length set to 43200 minutes (30 days). Left off on purpose: "Manage user
data" and TOTP. Google and Apple OAuth also need provider credentials entered in the dashboard,
which nobody has yet; the app does not offer those buttons until they are configured.

**Do not flip `AUTH_PROVIDER` or `PUBLIC_AUTH_PROVIDER` to `stytch` before the FIX-HO-001 review fix
for the server render is deployed** (the browser provider read `window` during server rendering, so
every page answered 500 with `stytch`). The fix is on the FIX-HO-001 branch; flip only after it has
merged and released.

### Diagnosis case processing on the AI worker (FIX-DIAG-009)

`fixora-ai-worker` checks and prepares uploaded videos and routes every case to a person when
`DIAGNOSIS_PROCESSING` is `on`; with it `off` (both manifests at merge) or unset, the process is the
placeholder and reads **none** of the storage or processing keys. No AI provider is composed: `on`
with `DIAGNOSIS_AI_PROVIDER` other than `none` is refused by the rules and by the process, and the
process refuses `on` in production.

- **Storage:** `R2_ACCOUNT_ID`, `R2_BUCKET` (the environment's private bucket) and
  `STORAGE_SIGNED_URL_TTL_SECONDS` (`900`) are manifest variables; `R2_ACCESS_KEY` and `R2_SECRET_KEY`
  are sealed, from the AI worker's **own** R2 token (FIX-DEP-005 D10: Object Read & Write, the
  environment's bucket only), never the API's pair. **Seal any time:** `apply` writes every value with
  the switch `off` whether or not the names are sealed, and refuses (exit 1, `seal first: ...`) only to
  switch `DIAGNOSIS_PROCESSING` on while either sealed name is absent live; `verify` reports them as
  `RAILWAY_DRIFT` only while the switch is `on`.
- **Worker settings** (engineering values unless named; the rules mirror the start-up checks):
  `DIAGNOSIS_PROCESSING_CONCURRENCY` `1` (the only value allowed on 512 MiB), `_MAX_ATTEMPTS` `10`,
  `_BACKOFF_BASE_MS` `5000`, `_BACKOFF_MAX_MS` `120000`, `_JOB_TIMEOUT_MS` `900000` (at least five
  steps), `_JOB_RETENTION_MS` `86400000`, `_STEP_TIMEOUT_MS` `180000`, `_READ_LINK_SECONDS` `600` (at
  most the store's link lifetime), `_FRAME_COUNT` `8`, `_FRAME_MAX_EDGE_PIXELS` `1280`,
  `_AUDIO_CODECS` `aac,opus`, `_MAX_IMAGE_PIXELS` `100000000`, `_MAX_DERIVED_BYTES` `8388608`, and the
  decided OD-W2-02 values `_VIDEO_CODECS` `h264,hevc` and 1080p as `_MAX_VIDEO_LONG_EDGE` `1920` and
  `_MAX_VIDEO_SHORT_EDGE` `1080`. `DIAGNOSIS_PROCESSING_TOOL_DIR` is for local development and refused
  in a manifest.
- **The image:** `RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg` (Railpack's deploy-image apt list), on this
  service only and with this value only (`RAILWAY_BUILD`). FFmpeg is a system package, never an npm
  dependency; the process finds it in `/usr/bin` or `/usr/local/bin` only, checks its components and
  runs a self-test on an embedded clip (FFmpeg 5.1 or later), and refuses to start naming what failed.
- The activation steps and the residual risk of the token are in `docs/runbooks/diagnosis-slice.md`
  (Activation record) and `docs/implementation/FIX-DIAG-009-plan.md` sections 3a and 7.

### Label reading in the API (FIX-DIAG-013 step 3, ADR-0016 amendment of 2026-12-25)

`LABEL_READING_PROVIDER` is **`none` in all three manifests** (the code default too): no photo of a
label is received and the forms are typed. Setting it to `none` again is the off switch, and it does
not touch diagnosis. Its key is its own, never the AI worker's; the name is in `sealedVariables` on
Development and Staging, and no key has been created. Production refuses a provider (D-5, OD-W2-09).

Switching it on is the owners' step, in this order: a key used for nothing else, **with a spend limit
of its own at the provider**, because this service faces the internet; the sealed variable; then in
the manifest the month's limit (`LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD`, OD-W12-08), the rate
limit (`LABEL_READING_RATE_LIMIT`, `LABEL_READING_RATE_WINDOW_MS`), the day's limits
(`LABEL_READING_PERSON_DAILY_LIMIT`, `LABEL_READING_HOME_DAILY_LIMIT`, `LABEL_READING_DAILY_LIMIT`,
`LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD`), `REDIS_URL` (the private reference) and the provider.
Nobody has decided the day's limits: outside Production a missing one is a low placeholder for tests
(5 reads a person, 10 a home, 25 in all, one US dollar), and the start line of the log says so. The rules refuse a manifest, and the API refuses to start, with only some of them.
The API also refuses to start when the day's or the month's money does not cover one call at its highest
cost, or when one person may have as many reads in a day as everybody together.
Even then no label is read before an approved rollout of label reading is active.

`PUBLIC_LABEL_PHOTO` of `homeowner-web` (FIX-HO-023) is **`off` in all three manifests**. It shows the
photo of a label on the equipment pages, and is the last switch: the rules refuse `on` while the API's
provider is `none`, and Production refuses it.

`PUBLIC_LABEL_PHOTO` of `technician-web` (FIX-TECH-023) is **`off` in all three manifests** as well. It
shows the photo of a label on the parts screen. The same rule holds, and it may be `on` in Development
only: anywhere else the app answers every page with an error (it checks the setting on each request, not
at its start), because the API reads no photo of a technician outside Development (OD-W12-04).

### The scripted partner (FIX-VS-012 Part 2b)

`INTEGRATION_SCRIPTED_PARTNER` is **`off` in all three manifests** (the code default too) on
`fixora-api` and `fixora-worker`: no partner is composed and `fixora-api` has no test receiver. It
exists for the partner run on Staging (`docs/runbooks/partner-staging-run.md`), where the owner sets
one secret, `INTEGRATION_SECRET_TEST_RECEIVER`, to the same value on both services, and then the
switch to `answering` or `down`. Both programs refuse to start on an unknown value, or without the
secret while it is on. Production refuses every value but `off`, in the programs and in the rules.

### The address of a job for its technician (OD-W4-09)

`TECHNICIAN_CUSTOMER_DISCLOSURE` of `fixora-api` is **set in no manifest**, which is `off`: no address is
read for a technician. `test-data` is accepted in Development and Staging, where every home is made up. Nothing checks that:
tell testers not to enter a real address before the switch goes on.
`fixora-api` refuses to start with it in Production, and the rules refuse it there, until counsel's
answer is recorded.

### The delivery failure drill (FIX-VS-010, plan section 12)

`ENGAGEMENT_DELIVERY_DRILL_RECIPIENT` of `fixora-api` is **set in no manifest**, which is off: the route
`failNotificationForDrill` answers "not found". Its value is the user id of one made-up customer, and an
administrator can then make one waiting in-app message to that customer fail. The owner sets it for a run on
Staging and empties it afterwards. It is one of three refusals in Production: `fixora-api` does not start with it,
the command refuses every environment but Development and Staging whatever the setting says, and the rules refuse it.

### The AI provider of the AI worker (FIX-DIAG-007 Part 2, ADR-0016)

`fixora-ai-worker` selects its AI provider with `DIAGNOSIS_AI_PROVIDER`, **`none` in both manifests**
(the code default too): no provider is composed and no case is analysed. Its one sealed variable,
`DIAGNOSIS_ANTHROPIC_API_KEY`, is named in `sealedVariables` and never written by `apply`; `verify`
reports it absent as `RAILWAY_DRIFT` only while the selector is `anthropic`, so the provider merges
and ships off with the key unset. The process refuses to start with `anthropic` selected and the key
missing; and it refuses `anthropic` in `production` until the signed vendor terms are
recorded (OD-W2-09). Since FIX-DIAG-009 the case-submitted event is routed to `ai-media`, but the
only orchestration a deployment composes is route-only, and processing refuses a selected provider,
so selecting the provider starts no analysis. The owner's steps are in the FIX-DIAG-007 plan,
section 13. Since FIX-DIAG-011 the versions the analysis runs as are not variables: the worker reads
the active AI rollout of its environment (the Diagnosis rollout record, `/api/v1/manage/ai-rollouts`)
before each call and sends nothing without one, so no version id is set on either manifest (the
three `DIAGNOSIS_AI_*_VERSION_ID` variables belong to the one-call controlled run only).

### Development values

The required keys without defaults get operational Development values. None is a founder, legal or
commercial threshold (their sections say so); each environment states its own, and each honours its
section's validator, which the manifest test reads from the source.

| Key                                    | Value                 | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_BODY_LIMIT_BYTES`                 | `1048576`             | 1 MiB of JSON, far above any Wave 0 body; minimum 1024.                                                                                                                                                                                                                                                                                                                                                                                              |
| `API_REQUEST_TIMEOUT_MS`               | `10000`               | 10 s per request; minimum 100.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `API_HEALTH_CHECK_TIMEOUT_MS`          | `2000`                | Must be shorter than the request timeout, so a stalled dependency reports not ready first; minimum 10.                                                                                                                                                                                                                                                                                                                                               |
| `API_CORS_ALLOWED_ORIGINS`             | the three web origins | FIX-DEP-004 (D12): exactly `https://nawazcoded.me,https://fixora-technician.nawazcoded.me,https://fixora-contractor.nawazcoded.me`, the bound web roles of `deploy/cloudflare/development.json`; `none` while none is bound. No loopback http (OD-SEC-002-04). `RAILWAY_CORS` refuses drift either way.                                                                                                                                              |
| `OUTBOX_DISPATCH_POLL_INTERVAL_MS`     | `1000`                | A one-second look for due rows; minimum 100.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `OUTBOX_DISPATCH_BATCH_SIZE`           | `50`                  | Small batches for a small database; 1 to 1000.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `OUTBOX_DISPATCH_MAX_ATTEMPTS`         | `10`                  | About four minutes of retries with the backoff below before a row is parked; 1 to 1,000,000.                                                                                                                                                                                                                                                                                                                                                         |
| `OUTBOX_DISPATCH_BACKOFF_BASE_MS`      | `1000`                | 1 s after the first failure, doubling; minimum 100.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `OUTBOX_DISPATCH_BACKOFF_MAX_MS`       | `60000`               | At most a minute between retries; not below the base.                                                                                                                                                                                                                                                                                                                                                                                                |
| `OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS`   | `5000`                | One publish to Redis is bounded at 5 s; minimum 100.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `RETENTION_EXPIRY_INTERVAL_MS`         | `3600000`             | FIX-DATA-007 (D10): one retention expiry run an hour after the previous one ended; 60000 to 86400000.                                                                                                                                                                                                                                                                                                                                                |
| `RETENTION_EXPIRY_BATCH_SIZE`          | `500`                 | Rows one expiry batch deletes, in one transaction with its audit record; 1 to 10000.                                                                                                                                                                                                                                                                                                                                                                 |
| `RETENTION_EXPIRY_MAX_BATCHES_PER_RUN` | `100`                 | One budget for the whole run over the active classes: at most 50,000 rows a run; 1 to 100000, not below the number of active classes.                                                                                                                                                                                                                                                                                                                |
| `RETENTION_EXPIRY_RUN_BOUND_MS`        | `600000`              | A run stops between batches after 10 minutes and records `interrupted`; its lease lasts 20 minutes. Shorter than the interval (`RAILWAY_VARIABLE_INVALID` otherwise).                                                                                                                                                                                                                                                                                |
| `POLICY_EFFECTIVE_DATE_INTERVAL_MS`    | `300000`              | FIX-RISK-004 (D9): the Trust & Risk policy effective-date job runs five minutes after the previous run ended; 60000 to 86400000.                                                                                                                                                                                                                                                                                                                     |
| `POLICY_EFFECTIVE_DATE_RUN_BOUND_MS`   | `60000`               | A run stops between versions after one minute and records `interrupted`; its lease lasts two minutes. Shorter than the interval (`RAILWAY_VARIABLE_INVALID` otherwise).                                                                                                                                                                                                                                                                              |
| `EVENT_CONSUMER_CONCURRENCY`           | `4`                   | FIX-ID-004 (D8, D16): the consumer runner processes four `event.dispatch` jobs at once; 1 to 64.                                                                                                                                                                                                                                                                                                                                                     |
| `EVENT_CONSUMER_MAX_ATTEMPTS`          | `8`                   | Attempts of one job before its failing consumers are recorded in `platform.job_failures`; 1 to 100.                                                                                                                                                                                                                                                                                                                                                  |
| `EVENT_CONSUMER_BACKOFF_BASE_MS`       | `1000`                | Retry delay after the first failed attempt, doubling per attempt; 100 to 3600000.                                                                                                                                                                                                                                                                                                                                                                    |
| `EVENT_CONSUMER_BACKOFF_MAX_MS`        | `60000`               | Upper bound of the retry delay; not below the base (`RAILWAY_VARIABLE_INVALID` otherwise). With the dispatcher's settings the redelivery horizon stays far below the 30-day consumer marker window (D13; the worker refuses to start otherwise).                                                                                                                                                                                                     |
| `EVENT_CONSUMER_JOB_TIMEOUT_MS`        | `30000`               | Upper bound on one attempt, also the consumer transaction's statement and lock timeout; the BullMQ lock lasts twice this.                                                                                                                                                                                                                                                                                                                            |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`  | `45`                  | G-PROD-004-6, both workers: how long Railway waits between the stop signal and the end of the old deployment (0 without it). Proposed, and to be confirmed in the Staging drill. From 1 to 300, and longer than `EVENT_CONSUMER_JOB_TIMEOUT_MS` (`RAILWAY_VARIABLE_INVALID` otherwise). It covers the usual case: a job with several slow statements, a scheduled job and a media job may take longer, and a job that is cut off is delivered again. |
| `EVENT_CONSUMER_JOB_RETENTION_MS`      | `86400000`            | BullMQ keeps finished consumer jobs one day; on a quiet queue the worker removes them after 29 days (G-PROD-005-1). `platform.job_failures` is the lasting record.                                                                                                                                                                                                                                                                                   |
| `ACCOUNT_DELETION_INTERVAL_MS`         | `86400000`            | FIX-ID-004 (D10): `AccountDeletionWorkflow` runs a day after the previous run ended; it publishes nothing while OD-0011-2 is open. 60000 to 604800000.                                                                                                                                                                                                                                                                                               |
| `ACCOUNT_DELETION_RUN_BOUND_MS`        | `60000`               | A run stops between users after one minute; shorter than the interval (`RAILWAY_VARIABLE_INVALID` otherwise).                                                                                                                                                                                                                                                                                                                                        |
| `WORKER_HEALTH_PORT`, `PORT`           | `8080`                | The worker's private health listener and Railway's check port, the same (D9).                                                                                                                                                                                                                                                                                                                                                                        |
| `PORT` (custom-domain services)        | `8080`                | `homeowner-web`, `technician-web`, `contractor-web` and `fixora-api`: the port the process listens on and each custom domain's `targetPort` (FIX-DEP-004 D8). `8080` is the port Railway injected before; the API's start line logged `port=8080`.                                                                                                                                                                                                   |
| `WORKER_HEALTH_CHECK_TIMEOUT_MS`       | `2000`                | Bound on the database and Redis pings of `/health/ready`; minimum 100.                                                                                                                                                                                                                                                                                                                                                                               |

## staging.json

The **Fixora Staging** project (FIX-DEP-002), in the same workspace as Fixora Development, set up
exactly as Development (the owner's answer of 2026-11-01): the same ten resources, region, private
networking, ceilings, sleeping web clients, build, start and pre-deploy commands, watch paths, health
checks, restart policy and operational values. A test compares the two files and allows only these
differences:

| Field                         | Staging                                                                                                                                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requirement`                 | `FIX-DEP-002` (`RAILWAY_ISOLATION` requires the owner of each environment's manifest).                                                                                                                                                                                                        |
| `project`, `environment`      | `Fixora Staging`, `staging`; the IDs `null` until provisioning, and `apply` refuses (exit 2) to run until both are set.                                                                                                                                                                       |
| `APP_ENV`, `PUBLIC_APP_ENV`   | `staging`.                                                                                                                                                                                                                                                                                    |
| `source.branch`               | `req/FIX-DEP-002-railway-staging` while PR #130 is open, so Staging is proven before the merge; switched to `main` right after it (D6). Staging then deploys every `main` commit once CI passes, as Development does (OD-DEP-002-03); FIX-DEP-007 kept that path as Staging's promotion (D1). |
| `customDomains`, `PORT`, CORS | While `deploy/cloudflare/staging.json` binds nothing: no custom domain, no `PORT` on the web clients or `fixora-api` (`fixora-worker` keeps `PORT` = `WORKER_HEALTH_PORT` = `8080`), `API_CORS_ALLOWED_ORIGINS` `none`.                                                                       |
| `PUBLIC_API_BASE_URL`         | `https://fixora-staging-api.nawazcoded.me`, the Staging API domain (`homeowner-web`, FIX-HO-001 D8).                                                                                                                                                                                          |
| `budget`                      | Identical to Development's: the one shared $50 monitored budget (D9).                                                                                                                                                                                                                         |

`DATABASE_URL` and `REDIS_URL` are the same Railway references, which resolve inside the Staging
project to its own `postgres` and `redis`; no secret; the `R2_*` and `STORAGE_*` variables of `fixora-api` are described above (FIX-VS-002 Part 2; OD-DEP-005-05 held until then). The
pre-deploy migration step of `fixora-api` runs with the single `DATABASE_URL`; it is the release
step of Development and Staging ("Release order" below), and the owner's acceptance OD-DEP-002-02,
extended by the answer to OD-DEP-007-01 (2026-11-01), holds until FIX-DEP-008 delivers the separate
migration credential and no later than the first Production release. **Staging holds synthetic data only**: the
owner's acceptances OD-DEP-002-01 (the interim edge controls) and OD-DEP-002-02 hold only on that
condition and end if production-derived or real personal data enters Staging, a restore of a
non-synthetic backup included. Once the approved hosts `fixora-staging-<role>.nawazcoded.me` are
bound (the last live step before the merge, `deploy/cloudflare/README.md`), the four public services
gain `PORT` `8080` and their `customDomains`, and the API its three Staging web origins, as
Development's did.

Provisioning order (D1), each step in `.railway-link/staging/`, never the repository root: record
the root's link record; `railway init --name "Fixora Staging" --workspace <id> --json`, then stop if
the root's record changed or no record for `.railway-link/staging/` appeared; `railway environment
new staging --json`; link the directory to `staging`; delete the project's default environment
(Railway names it `production` and the CLI cannot rename it), all before the first `apply`. No usage
limit is set, changed or removed, and no other project or workspace setting is touched.

## scripts/railway/apply.mjs

```text
node scripts/railway/apply.mjs plan     # read the live project, print the calls apply would make
node scripts/railway/apply.mjs apply    # make them
node scripts/railway/apply.mjs verify   # read-only: the D13 rules against the live project
node scripts/railway/apply.mjs verify --environment staging   # the same for Fixora Staging
```

`--environment` is `development` (the default, so every command above is unchanged) or `staging`,
and reads `deploy/railway/<environment>.json`; `--manifest <path>` names a file instead (not both),
of any name: the rules over every manifest check it in the place of `deploy/railway/<its
environment>.json`. The manifest's own environment must be the one named, else exit 2 before any
call. Exit codes: 0
ok, 1 findings or an incomplete apply, 2 usage error or guard refusal.

**Link directory (FIX-DEP-002 D3).** `railway add` and `railway environment config` have no
`--project` flag and act on the directory's link, so each environment links its own directory: the
repository root for `development` (Development's link is untouched) and `.railway-link/<environment>/`
(git-ignored, created by the script at its first CLI call, so a run refused before any call leaves
nothing on disk) for any other. A Staging run never runs `railway link` in the
root. For such a run the guard also reads the root's link record before linking, and refuses
(exit 2) when the link changed it (the CLI keyed the link by an ancestor), naming the command that
re-links the root (`node scripts/railway/apply.mjs plan` from the repository root), or when it wrote
no record for the link directory itself.

**Link guard (D1), before any other call.** All three IDs must be set, and the manifest must pass
every rule (the rules over all of `deploy/railway/` and the edge configurations' included,
FIX-DEP-002), before the first CLI call; then
`railway link --workspace <id> --project <id> --environment <id>` runs in the link directory, and
all of the following must hold:

- `railway status --json` names the manifest's project (`id`) and workspace (`workspaceId`), and
  the project's `name` is the manifest's `project.name`, so IDs pasted into the wrong environment's
  manifest are refused before any change (the link itself has then already re-linked the directory
  to that project; correct the IDs and run again);
- the manifest's environment is one of that project's (`environments.edges[].node.id`) and carries
  the manifest's `environment.name` (`node.name`). Status names no linked environment (CLI 5.71.0);
- the CLI's own link record for exactly the link directory (`projects[<directory>]` in
  `~/.railway/config.json`) holds the manifest's project and environment. The CLI lets a directory
  inherit the link of its nearest linked ancestor, and this checkout has inherited another client's
  project that way, so an ancestor's record never counts. Only the two IDs are read from that file
  and nothing from it is printed.

A `null`, mismatched or unreadable ID refuses with exit 2 before any other call. Commands such as
`railway add` and `railway environment config` act only on the linked project. Every other call
names the project and environment explicitly as well. No mode sets, changes, removes or reads a usage
limit: `apply.mjs` never calls `railway usage` (D1).

**Every mode re-links its link directory, `plan` and `verify` included.** `railway link` changes only the
CLI's local state on this machine (the record above); it changes nothing in Railway. It runs first
in every mode because that record is what `railway add` and `railway environment config` act on,
and only a link made with the manifest's IDs proves the record is the manifest's project rather than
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
   railway environment edit --project <id> --environment <id> --message "<requirement> apply <name>" --json < patch
   {"services":{"<service ID>":{"build":{"buildCommand":"..."},
     "deploy":{"limitOverride":{"containers":{"cpu":1}},
               "multiRegionConfig":{"us-east4-eqdc4a":{"numReplicas":1},"sfo":null}},
     "variables":{"APP_ENV":{"value":"..."}}}}}
   ```

   The message names the requirement that owns the manifest (`FIX-DEP-001` for Development,
   `FIX-DEP-002` for Staging). The patch is keyed by service ID and nests each setting path (`build.buildCommand` becomes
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
   `deploy/cloudflare/<environment>.json` binds, `railway domain list --service <name> --json` is read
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

The $50 a month is a **monitored budget, not a hard stop**, and **one budget shared by Fixora
Development and Fixora Staging** (the owner's answer of 2026-11-01, FIX-DEP-002 D9): both manifests
carry the identical `budget` with `shared: ["development", "staging"]`. Both projects share their
workspace with other clients' projects, some in production, and Railway sets usage limits per
workspace: a limit reached would take every one of them offline, databases included. So no usage
limit is set, changed or removed, now or by any script here.

What bounds the cost instead:

- **Per-service ceilings** (`limits`). At Pro prices ($20 per vCPU-month, $10 per GB-month of
  memory, $0.15 per GB-month of volume, $0.05 per GB of egress) the ten ceilings together allow
  9 vCPU and 9 GiB per project, about $270 to $280 a month if every service ran at its ceiling all
  month with the web clients awake, so about $540 to $560 for both projects. They bound a runaway;
  they do not enforce $50, and usage below them is billed the same.
- **Sleeping web clients** (D11) and mostly idle backends. Expected Development usage is an
  estimate until the first readouts: roughly $8 to $15 a month, mostly the always-on `fixora-api`,
  `fixora-worker`, `fixora-ai-worker`, `postgres` and `redis` at low memory and near-zero CPU.
  Staging is expected to cost about the same, so roughly $16 to $30 a month together, an estimate
  until the readouts replace it. Staging redeploying every `main` commit doubles the builds.
- **The readout**, below, refreshed at every delivery and shown on the progress report and the
  progress site's Status tile.

## scripts/railway/spend.mjs

```text
node scripts/railway/spend.mjs            # print the shared budget's spend (both projects)
node scripts/railway/spend.mjs --write    # also refresh the progress report (or --write <report>)
```

`--environment` or `--manifest` names the manifest whose budget is read (Development's by default;
either project gives the same shared readout). Exit codes: 0 not provisioned or within budget, 1
projected over or over budget, 2 usage error, refusal, CLI failure or unreadable output.

Every environment of the budget's `shared` list is read from `deploy/railway/<environment>.json`
and must carry the identical budget (else exit 2, nothing called). A project whose ID is `null` adds
nothing and is named as not provisioned; while none is provisioned the status is `not-provisioned`
and nothing is called. Otherwise it makes read-only calls in the repository root (no link is
needed):

- one `railway usage projects --workspace <id> --project <id> --json` per provisioned project: the
  period-to-date dollars and the billing period, each refused unless the answer names exactly that
  manifest's workspace and project. The dollars are before the workspace's included Pro credit,
  which other projects share;
- one `railway list --json`, only for each project's `createdAt` (refused when absent).

Each project's spend is projected over its own observed window, from the later of the billing
period start and the project's creation, to the period end; a projection is never below the spend
and is withheld until 24 hours have been observed. The figures are summed, and the sum's projection
stays withheld until every provisioned project has one; the projects must report the same billing
period. The status, judged on the sum, is `over-budget` when the spend reaches the budget,
`projected-over` when the projection passes it, otherwise `within-budget`; dollars are compared to
the cent, as printed.

`--write` replaces, in place, the one `<!-- hosting-spend ... -->` block and the one "Hosting spend"
row of section 1 of `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` and leaves every other byte;
it refuses (exit 2) when either is missing or appears twice, and a second run changes nothing.

The block keeps its ten keys, with `project: Fixora Development and Fixora Staging`, so the progress
site reads it unchanged; the "Hosting spend" row splits the sum, for example
`$4.35 of the $50 monthly budget (8%; Development $3.10, Staging $1.25)`.

**Output.** Each project's spend and its services' totals, named by project (both use the same
service names), then the budget, percentage, projection, billing period, read time and status of
the sum. Never another project, a project ID, the workspace total or its name, raw CLI output or a
variable value.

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
  `API_SSE_HEARTBEAT_MS` shorter than `API_SSE_MAX_LIFETIME_MS`;
- across every manifest of this directory (FIX-DEP-002 D4, D9): `RAILWAY_ISOLATION` refuses a file
  whose `environment.name` is not its file name or not `development`, `staging` or `production`, a
  `requirement` other than the environment's owner (`FIX-DEP-001`, `FIX-DEP-002`, `FIX-DEP-003`), any shared-variable Railway
  reference, and one project ID, environment ID or project name in two files; `RAILWAY_BUDGET`
  refuses a `shared` list that does not name its own environment, names one with no manifest, or
  manifests of one shared budget whose budgets differ. Findings name the files, never an ID.
- a code service's `sealedVariables` (FIX-HO-001 D8): `RAILWAY_VARIABLE_SEALED` refuses a name the
  service does not read, a name listed twice, a list that is not of names, or a name also in
  `variables`; on a database template the field is a `RAILWAY_SOURCE_PATH` finding;
- the declared backup posture (FIX-DATA-006 D7): `RAILWAY_RECOVERY` refuses a missing `recovery`
  block, a provider backup schedule, `pitr: true`, another drill or any other key (see "Recovery").

**Isolation (AC-01 of FIX-DEP-002).** The environment secrets of Deployment Manifest section 10 and
the data stores are per project: each project has its own `postgres` and `redis`, and the
references resolve only inside it. No manifest holds a secret, so isolation holds by construction;
the live evidence is Staging's first migration log (all five migrations pending on a fresh
database) and the Staging-owned service and volume IDs of `postgres` and `redis`. The operator
credentials (the Railway CLI login, the Cloudflare `fixora-ops` token) serve both environments by
design and are not environment secrets.

## Recovery (FIX-DATA-006)

Each manifest declares its backup posture in `recovery`: `providerBackups` `"none"`, `pitr` `false`,
and `drill` `scripts/recovery/restore-drill.mjs` (D7). The rule `RAILWAY_RECOVERY` refuses any other
value, so turning provider backups or point-in-time recovery on is an owner decision that amends the
rule (OD-DATA-006-02: none in Development or Staging; a schedule also chooses Railway's fixed
retention). The block is **declared, not checked live**: `apply` never writes a backup setting and
`verify` reads no backup schedule or PITR state; the actual state is read once, read-only, during
the drill's live run and recorded in the FIX-DATA-006 record.

The restore drill (`node scripts/recovery/restore-drill.mjs plan|run|cleanup --environment
<development|staging>`) passes this directory's link guard, then dumps the environment's own
database and restores it into a marked scratch database `restore_drill_<12 digits>` on the same
`postgres` service over `railway ssh`, checks it and drops it: no new service, no TCP proxy, nothing
leaves Railway, and no data crosses environments. Staging stays synthetic: never restore into it a
backup or dump that did not come from Staging itself. See `docs/runbooks/restore-drill.md` and
`docs/runbooks/postgresql-restore.md`.

## Release order on Development and Staging (FIX-DEP-007)

**Promotion is the existing path (D1).** Every code service deploys from `main` with
`source.checkSuites`: a commit reaches Development and Staging only after the required `checks`
passed on its pull request and on `main`, and Railway builds that exact commit in each environment
(the same commit and frozen lockfile; one image promoted across environments is decided with
FIX-DEP-008, OD-DEP-007-05). No promotion job, no deploy step in `ci.yml` and no Railway token in
GitHub.

**The order inside a release (D3)**, kept by the owner's answer to OD-DEP-007-01:

1. **Migrations.** `fixora-api`'s pre-deploy command `db:migrate --plan && db:migrate` (the
   release step) runs inside Railway's private network before the new API starts: static
   validation, the try-lock (`DATABASE_MIGRATION_LOCKED`), the drift refusal
   (`DATABASE_MIGRATION_DRIFT`), the plan, then each pending migration in its own transaction. On
   failure the deployment does not proceed and the previous API keeps serving. It runs as
   `fixora-api`, so its log lines carry the service, the environment and the commit (finding M4).
   It stays on the API alone: on a worker the try-lock would fail that worker's deployment whenever
   it raced the API.
2. **API and workers together.** Railway starts them in parallel. Each worker waits at the
   migration gate (`Database.awaitMigrations`, `platform/database/README.md`) after its schema
   check until the ledger holds every migration its build carries: up to 240 s, re-reading every
   5 s, inside the 300 s health-check window, and ending at once on SIGTERM; the API checks the
   same with no wait. The gate does **not** order the API before the workers: if the pre-deploy
   migrates and the new API then fails its health check, the old API keeps serving while the new
   workers pass the gate. So, under the expand rule (IDS section 37), a worker change never depends
   on an API surface introduced in the same release, and an API change stays compatible with the
   workers already running. A refused gate exits the process; `fixora-worker`'s health check then
   never passes and its previous deployment keeps running, but `fixora-ai-worker` has no health
   check, so Railway has already retired the previous AI worker: the smoke check reports it
   (check 5) and "A bad Staging deployment" below recovers it.
3. **Smoke**, after every service's status for the commit is terminal (`smoke.mjs` below).

**Clients deploy with the API: a recorded deviation (OD-DEP-007-03, accepted for Development and
Staging).** Every web client watches the shared trees, so a migration or shared-package commit
redeploys all five clients at the same time as the API and before the smoke, where Deployment
Manifest section 14 puts clients after the smoke and allows independent client deploys only for
compatible frontend-only changes. This is safe only while every API change is backward compatible;
a client change that needs a new API surface merges in a later pull request than that surface,
after the smoke has shown it on Staging. The specification wording is reconciled with FIX-DEP-008.

## scripts/railway/smoke.mjs (FIX-DEP-007)

```sh
node scripts/railway/smoke.mjs --environment staging [--sha <merge commit>]
node scripts/railway/smoke.mjs --environment development [--sha <merge commit>]
```

**When (D7).** The engineering lead runs it locally after every merge to `main` that touches a
deployable's watched paths, whatever kind of pull request it was, and posts the output as a comment
on that merged pull request; a failure or an exit 2 is fixed or reverted by a follow-up pull
request (a superseded result is rerun for the newer commit, see below). It is a local run: no
automatic run exists in GitHub (OD-DEP-007-02: a step in `checks` or a `push: main` workflow
deadlocks with Railway's Wait for CI, and the full form would need a Railway token stored in
GitHub). A failure or an ambiguous result stops new work until a rerun passes (operating model
section 7, "Smoke check after each deployable merge"; OD-DEP-007-07).

**What it reads.** Without `--sha`, the newest `main` commit whose statuses include a real
deployment of the environment. It refuses at once (exit 2) a commit that is not an ancestor of
`main` and one whose `checks` run concluded `cancelled`, `failure` or anything but `success`
(Railway skips it); then it proves the Railway link (the link guard of `apply.mjs`, the
environment's link directory) and waits, up to 15 minutes, until `checks` succeeded and every
`<project> - <service>` status of the commit is terminal. A service that a newer `main` commit has
deployed, or is deploying, is superseded (exit 2, naming that commit), whether the target commit's
status is still pending or already terminal: run the smoke for the newer commit. GitHub is read with
`gh api --method GET` and the local login (the combined status, which keeps the latest state per
context; never the raw status list); Railway only with `railway deployment list --json` and
`railway logs <deploymentId> --deployment|--http --lines N --json` (the tool's guard admits exactly
the whole forms of `link`, `status`, `deployment list` and `logs` that it uses, flags included, so never `deployment up` or `redeploy`), every log
read naming its deployment, never a streaming or ID-less log read (without an ID the CLI reads the
service's latest successful deployment, whatever the commit); the hosts with anonymous GET and
preflight requests, `node:tls` and `node:dns`. Hosts, origins and services come from
`deploy/cloudflare/<environment>.json` and `<environment>.json` here.

**The checks (D5)**, each service first classified at the commit as deployed or skipped ("No
deployment needed"): (1) exactly the eight statuses, each `success`; a skipped service's current
deployment (the newest SUCCESS, SLEEPING or CRASHED one: a newer deployment still building or failed
before going live never took the traffic, and is printed as a NOTE) healthy, and the commit it runs
recorded; a public service deployed at the commit whose deployment is CRASHED fails, although its status
stays green (in Production its deployment must also still be the current one, below); (2) `/health` on each bound web host, `/health/live` and `/health/ready` on the API host,
TLS 1.2 or 1.3, `cf-ray`, `cf-cache-status` never `HIT`, http redirected to https; (3) the
`GET /api/v1` envelope with `meta.request_id` equal to `x-request-id`, `API_ROUTE_NOT_FOUND`, bound
origins' preflights allowed and a foreign one refused; (4) routing: the API envelope on the API host
and on no web host; each host's `x-railway-request-id` found, as a record carrying exactly that
request ID, in the HTTP log of the deployment its status names (five attempts 15 s apart); when it
is not there, the other routed services' deployments and the service's own newer and previous ones
are read once, so a misrouted host fails naming the service that answered, the previous deployment
answering fails, and a newer one answering is superseded (exit 2); and the unbound role names plus
one undeclared name not resolving (only "no such name" counts; a resolver failure is ambiguous); (5)
each worker deployed at the commit: the deployment its status names is still the current one and
SUCCESS in `railway deployment list` (a newer current one supersedes it, exit 2; CRASHED, FAILED or
REMOVED fails), for `fixora-worker`, whose status followed its health check only once, and
`fixora-ai-worker`, which has none; a skipped worker by (1); (6) the `database migrations current`
line of each backend deployed at the commit, and the API's pre-deploy lines when the deployment log
holds them (otherwise a NOTE: record them from the dashboard); (7) each deployed backend's start
line carrying the commit and the environment; (8) a real page: `GET /` on each web service's public
origin must answer below 500 (a 200 or a redirect passes, only the status is printed), because
`/health` answers from the server process alone and cannot see a client that fails on a missing
required variable; a 5xx or no answer is retried like a cold start (three attempts, `BUDGETS`) and
then fails. A web service with no public origin (no bound host and no domain in its manifest) gets
`NOTE (8)` saying its page could not be checked, never a silent pass. A host behind Cloudflare Access
(`operations-web`, `management-web`; `STAFF_ROLES`) is judged by what a visitor with no session gets:
a redirect to the team's `*.cloudflareaccess.com` sign-in and nothing of the application, on `/` and
on `/health` (an unauthenticated 200, or a redirect elsewhere, fails (2) and (8)); it has no Railway
request id, so check (4)'s routing lookup skips it; (9) the live configuration: `node scripts/railway/apply.mjs verify --environment
<environment>` run read-only with the same Railway login and link, any finding failing the smoke
(a required variable missing or changed live is `RAILWAY_DRIFT`; names only, no value). Not in the
smoke: the signed upload through the
Staging API, which needs an uploading feature and is assigned to FIX-HO-005 (OD-DEP-007-04; the
bucket-level `r2.mjs prove` result of FIX-DEP-002 section 2.2 is the interim evidence), the pages
of Operations and Management while they have no public origin (a NOTE, check 8), and any
authenticated or mutating request.

**Production** is judged by what serves, not by what `main` deployed later: the deployment of every
public service must be the current one and SUCCESS (or SLEEPING where the app may sleep). A crashed one
fails; a newer one of another commit, one on its way, or a missing one is no pass (exit 2). On Staging
and Development only a crash of the running deployment fails. For a staff app, whose page is behind
Cloudflare Access, these are not noticed there: another commit deployed by hand, an empty deployment
list, a state the tool does not know, and a FAILED or REMOVED deployment with nothing running. Refusing
every newer deployment would also refuse a healthy redeploy of the same commit.

**A Staging that was rolled back on purpose** (FIX-DEP-008 D-8): `--environment staging --sha <older
commit> --rolled-back`. The commit is always given, never guessed. Staging is then judged like Production,
by what serves: every service has to run that commit now (or, where the commit did not touch it, a build
that is current up to it), healthy, with no deployment on its way. Nothing else changes, and one check is
stricter: each backend deployed at the commit must find its database at exactly the version its build
expects (6). Refused, exit 2: without `--sha`, outside Staging, when `main` has deployed nothing newer, and when a
migration lies between the commit and the newest one of `main` (also one whose release failed: its
migration may have run). The SUMMARY line carries
`rolled_back=true`, and `promote.mjs` does not accept it for a promotion.

**A proven skip.** When a merge touches no path a service watches, Railway marks that service's
deployment at the commit `SKIPPED` and keeps the previous one serving. The smoke accepts that only
when it proves it: it finds the running deployment (the newest SUCCESS, or SLEEPING for a client
that sleeps) and its commit; the commit must be a full SHA, present in the local git (`git fetch
origin` first) and an ancestor of the target; `git diff --name-only` between the two is matched
against the service's `build.watchPatterns` in the manifest, and any match fails (a real deploy was
missed). Every migration file lives under `/platform/**`, which every service watches, so a
migration in the range fails every skipped service (a migration no pattern covers fails too). An
unknown, absent or non-ancestor running commit refuses (exit 2); nothing is inferred. The per-service
checks then read the running deployment instead: the request-answered-by check (4), the gate line
(6, which for a skip must also match the highest migration in the repository at the target) and the
start line (7, carrying the running commit), and check (5) for a worker. The line is
`PASS (1) <service>: skipped at <sha>, serving <running sha> (deployment ..), no watched path
changed`, and the summary adds `proven_skips=N` when N is above zero. Only SKIPPED qualifies: FAILED,
CRASHED, BUILDING and REMOVED at the commit are unchanged.

**Exit codes.** 0 every check passed; 1 a check failed; 2 refused or ambiguous: usage, an off-`main`
or CI-failed commit, a superseded service, a status description or deployment state it does not
recognise (Railway's wording is undocumented: a new wording stops the smoke until it is added to
`STATUS_DESCRIPTIONS` in a reviewed change), the 15-minute budget, a log lookup with no hit after
five attempts 15 s apart, a missing gate or start line, a resolver failure, a missing `gh` login or
Railway link. When checks both fail and stay ambiguous, the exit is 1. Web hosts get three attempts
for a sleeping client's cold start. The output is one line per check and a summary line with the
commit and the UTC time; never a header beyond the fields checked, a cookie, a token, a body or raw
CLI output. The budgets and retries are engineering values (`BUDGETS`).

**Before the migration gate is on `main`** (the pre-merge runs of FIX-DEP-007 D11), every backend
deployed at the commit has no `database migrations current` line, so the expected result is exit 2
with one `REFUSED (6)` per such backend, each naming "a build from before the migration gate" since
its start line is there, no FAIL line and every other check passing. After the merge, any `REFUSED
(6)` is a real absence.

## A bad Staging deployment (FIX-DEP-007 D9)

- **No migration between the two commits:** in Railway's dashboard, open each service the release changed,
  its Deployments, the menu of its previous deployment, **Rollback**; or revert the pull request on `main`.
  The CLI has `railway deployment redeploy --commit <sha>` (5.71.0 or newer), which deploys an older commit
  once; whether that comes to the same as the dashboard's Rollback is not established, so the rehearsal uses
  the dashboard. If the pre-deploy step runs, it finds nothing to apply; whether a Rollback runs it is not known
  before the Staging rehearsal. Freeze merges to `main` meanwhile: the next green
  commit deploys over the rollback. Then run the smoke for the older commit with the option for it:
  `node scripts/railway/smoke.mjs --environment staging --sha <older commit> --rolled-back`. Without the
  option every service is superseded (exit 2).
- **Across a migration:** roll forward with a fix commit. Never revert or delete a migration file:
  the older build's runner sees the database ahead and refuses (`DATABASE_MIGRATION_DRIFT`), which
  fails closed, while the migration gate lets an older worker run against the newer ledger.
- **Gate timeout:** if the API's build and pre-deploy finish more than 240 s after a worker
  started, that worker's deployment fails (`fixora-ai-worker` crash-loops instead) and nothing
  redeploys it until a later commit touches its paths. Once the smoke shows the ledger current
  (check 6 on the API), redeploy that commit for the worker:
  `railway deployment redeploy --service <worker> --environment staging --commit <sha>` from
  `.railway-link/staging/` (needs CLI 5.71.0 or newer; an older one does not know `--commit`), or in the
  dashboard the worker's Deployments, the menu of the failed deployment **of that commit**, **Redeploy**. A
  live write, recorded with its commit and UTC time; then rerun the smoke. If the smoke then
  refuses with "the newer deployment ... of commit <the same commit> now runs", Railway kept the first
  deployment's name in its status; the next release that touches the worker settles it.

The Production rollback is the next section (FIX-DEP-008, finding M5).

## Production promotion and rollback (FIX-DEP-008)

Written before Production exists (FIX-DEP-008 Part 1, plan `docs/implementation/FIX-DEP-008-plan.md`);
the Staging rehearsal of the rollback and the first promotion are Part 2. Nothing here creates
Production, a login or a key: those are the owner's (OD-W11-03, OD-W11-06, OD-W11-15).

**Production must never deploy on its own.** That is the rule; `production.json` does not follow it yet
(G-DEP-008-3 in `docs/execution/wave-11/founder-decisions-needed.md`: it would deploy every green
commit), so it is changed before the first `apply` of Production. Development and Staging release every green `main` commit
(FIX-DEP-007 D1); Production releases one commit at a time with the owner's recorded approval
(Deployment Manifest section 15).

**The two database logins (D-2; OD-W11-23 A; finding M8).** Once, on the empty Production database
before the first release, the owner prints the statements and runs them as the database's
administrator in one transaction, then sets each password with `\password <role>`:

```sh
pnpm --filter @fixora/platform-database db:roles --database <name> --migrator <role> --app <role> > roles.sql
psql -v ON_ERROR_STOP=1 --single-transaction -f roles.sql   # as the administrator
```

The statements refuse to run when an approved schema already exists.

The migration login owns every schema and table the migrations create; it is
`DATABASE_MIGRATION_URL` on `fixora-api` only, read by the pre-deploy step and by no running process.
The application login (`DATABASE_URL` of every service) holds `SELECT`, `INSERT`, `UPDATE` and
`DELETE` on tables and `USAGE`, `SELECT` on sequences (no `setval`), through default privileges for
whatever the migration login creates, and only `SELECT` on the migration ledger
`platform.schema_versions`; it owns nothing: it cannot run DDL, `TRUNCATE`, make a
temporary table or disable an append-only trigger (proved on PostgreSQL in CI:
`platform/database/src/least-privilege.integration.test.ts`). With `APP_ENV=production`, `db:migrate`
refuses to run without `DATABASE_MIGRATION_URL` or when it names the application login's user; the pre-deploy
command text is unchanged. Gap G-DEP-008-1: Railway runs the pre-deploy inside `fixora-api`, so the
migration URL is in that service's environment; a separate migration service closing it is the
owner's (spend, with FIX-DEP-003).

**Promotion, in order.**

1. **Approval:** a pull request labelled `needs-owner` adds
   `deploy/railway/promotions/production/<UTC date>-<sha7>.json` (format in that directory's README),
   naming the commit, the passing Staging smoke SUMMARY line at that commit and the commit Production
   runs now; the owner merges it.
2. **Check:** `node scripts/railway/promote.mjs check --sha <commit>` (read-only) must exit 0: the
   commit is on `main` with the `checks` run of GitHub Actions green, the smoke line (the owner's
   attestation) is a staging pass at that commit timed between the commit and the approval, the
   checkout's `origin` is the manifest's repository, the record is well formed, unedited, and reached `main` through one `needs-owner` pull request the
   repository owner merged. It prints these steps.
3. **Backup:** a fresh Production backup (FIX-DATA-006 runbook), its time noted on the approval pull
   request.
4. **Release:** the person OD-W11-15 names deploys the commit to every Production service. The API's
   pre-deploy migrates with the migration login; the API and the workers start only when the ledger
   holds every migration their build carries **and none newer** (D-3: `DATABASE_MIGRATION_AHEAD` in
   Production).
5. **Smoke:** `smoke.mjs --environment production --sha <commit>`, once FIX-DEP-003 adds the
   Production manifest (hand-off H-1). It judges the released commit: `main` may be ahead, but a service
   left out of the release fails, and every service has to run that commit now, the staff apps too. A failure or exit 2 stops every further promotion until it is
   fixed or reverted.
6. **Record:** the smoke SUMMARY line and the UTC time as a comment on the approval pull request.

**Rollback ("Bad deployment rollback", IDS section 57).**

- **No migration between the running commit and `rollback_to`:** roll each service back to its previous
  deployment in Railway's dashboard (the menu of that deployment, Rollback); the record of the bad release names `rollback_to`. Note the time and the reason on the
  approval pull request, then run the Production smoke **for the commit that runs again**
  (`--sha <rollback_to>`). It passes although `main` had a newer release, and a service the rollback
  forgot is no pass. What Railway writes on the older commit after a redeploy is seen at the Staging
  rehearsal.
- **Across a migration:** never redeploy the older build. In Production the gate refuses it
  (`DATABASE_MIGRATION_AHEAD`) and the runner refuses a ledger ahead of the repository
  (`DATABASE_MIGRATION_DRIFT`), so it fails closed instead of running old code on a new schema. Roll
  forward: a fix commit, through Staging and a new approval record. A data fix is a migration too.
- **Destructive changes** follow expand, migrate, contract (IDS section 37): a column is dropped only
  in a release after the one whose code stopped using it, so the previous release always runs on the
  current schema.
- **Prefer a flag** to an emergency branch (IDS section 36): switching a feature off is not a
  release.

## production.json (FIX-DEP-003 Part 1)

Production exists only when the owner creates it (OD-W11-03). Until then this file describes it and
nothing applies it:

| Field                                     | Value and rule                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace`, `project`, `environment` IDs | `null`; the workspace name too (where Production lives is OD-W11-03). `apply`, `plan`, `verify` and the smoke refuse, exit 2, no call (D1). No project ID, environment ID or project name in two manifests (`RAILWAY_ISOLATION`)                                                                                                                                                                                                                                 |
| every service's `region`                  | `null` until OD-W11-03; once set, only `us-east4-eqdc4a` passes until a decision amends `REGION` (`RAILWAY_REGION`)                                                                                                                                                                                                                                                                                                                                              |
| `budget`                                  | `null` until OD-W11-03; once set, a monitored budget of Production alone: no `shared`, and no test environment's `shared` may name `production` (`RAILWAY_BUDGET`, D-3). `spend.mjs` refuses it while null                                                                                                                                                                                                                                                       |
| `recovery`                                | exactly `{ providerBackups: null, pitr: null, drill }` until OD-W11-05; no other value passes until that answer amends `RAILWAY_RECOVERY` (D-4)                                                                                                                                                                                                                                                                                                                  |
| adapters                                  | `AUTH_PROVIDER` `unselected`, `PUBLIC_AUTH_PROVIDER` `none`, `EMAIL_PROVIDER` `none`, `DIAGNOSIS_AI_PROVIDER` `none`, `DIAGNOSIS_PROCESSING` `off`, `LABEL_READING_PROVIDER` `none`, `PUBLIC_LABEL_PHOTO` `off`, `FULFILLMENT_MATCHING_ENABLED` `false`, `ACCOUNT_ERASURE_DECISIONS_ENABLED` `false`; no `R2_*` key, no `PUBLIC_STORAGE_ORIGIN` and no `PUBLIC_EVIDENCE_ORIGIN`. Anything else is `RAILWAY_PRODUCTION` (D-5); switching one on is FIX-PROD-008's |
| sealed variables                          | `fixora-api` seals exactly `DATABASE_MIGRATION_URL`, the three public web clients only `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`, every other service nothing (`PRODUCTION_SEALED_ALLOWED`): an adapter or storage key moved into `sealedVariables` is `RAILWAY_PRODUCTION`, since `verify` reads a sealed name by presence only                                                                                                                                       |
| `fixora-api` migration login              | `DATABASE_MIGRATION_URL`, the migration login `db:migrate` requires in Production (FIX-DEP-008 D-2); its absence is `RAILWAY_PRODUCTION`                                                                                                                                                                                                                                                                                                                         |
| host-derived web keys                     | `PUBLIC_API_BASE_URL`, `PUBLIC_TECHNICIAN_APP_ORIGIN` and `PUBLIC_CONTRACTOR_APP_ORIGIN` are absent while the role has no Production host, and exactly its `https://` origin once it has one (D-6)                                                                                                                                                                                                                                                               |

`apply.mjs` checks, in order: the IDs (D1), then `productionUnset` (region, budget,
`recovery.providerBackups`, `recovery.pitr`), then every rule, and only then links. Because
`RAILWAY_RECOVERY` accepts no Production posture yet, Production cannot be applied before OD-W11-05 is
answered and recorded, whatever else is filled in. Part 2 (the owner's creation, then `apply` and
`verify` at the owner's cue) records its evidence in `docs/implementation/FIX-DEP-003-plan.md`.

## Before Production (hand-offs to FIX-DEP-003)

Decisions other requirements left for the Production project, each needing the owner's decision before
it changes:

- **Automatic matching (FIX-FUL-009 decision D-2).** `fixora-worker` refuses to start with
  `FULFILLMENT_MATCHING_ENABLED=true` when `APP_ENV=production` (`fulfillmentMatchingModeFrom` in
  `apps/worker/src/fulfillment-config.ts`, the `if (enabled && environment === 'production')` refusal).
  Nobody has decided that Production matches by itself: switching it on there means removing that
  refusal in a reviewed change, setting the variable in the Production manifest, and the owner's yes.
  Until then Production matching is the staff commands (OD-W4-01).
- **How long an old worker may take to stop (G-PROD-004-6).** Development and Staging name 45 seconds
  (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, both workers); `production.json` names none, and Railway then
  waits 0 seconds. The owners decide it for Production after the Staging drill.

## Deliberately not here

- DNS, TLS and the edge rules: FIX-DEP-004, `deploy/cloudflare/` and `scripts/cloudflare/`. Only the
  bound custom domains are created here; no Railway-generated domain is, since it would bypass the
  edge. Until origin lock-down (OD-SEC-002-07), a custom domain is still reachable around Cloudflare
  through Railway's shared edge; the owner accepted that for Development (OD-DEP-004-05).
- R2 buckets and credentials: FIX-DEP-005. Turnstile keys: with the client requirements that need them.
- Production's creation, where it lives and its budget: the owner (OD-W11-03; OD-DEP-001-06 is
  answered for Staging only). Its manifest is `production.json` above (FIX-DEP-003 Part 1). Its promotion, approval and rollback are the
  section above (FIX-DEP-008); the Deployment Manifest section 14 and IDS section 36 wording (finding
  M13) carries a dated FIX-DEP-008 note.
- A separate migration credential on Development and Staging: deferred by OD-DEP-002-02 (one login);
  `db:migrate` uses `DATABASE_MIGRATION_URL` there too whenever it is set (FIX-DEP-008 D-2).
- The Redis key convention `fixora:<environment>:<queue>` of the IDS: implemented in no environment
  (finding DEP2-1, owner unassigned). Staging isolates Redis by instance.
- A usage limit of any kind on the shared workspace (D1). A live spend tile or alert on the progress
  site needs a read-only Railway token stored as a Worker secret (OD-DEP-001-02).

## Provisioning evidence

Staging's IDs and its evidence (FIX-DEP-002 D12) go into `staging.json` and section 2 of
`docs/implementation/FIX-DEP-002-plan.md`. After apply, the IDs are written into `development.json` (they are not secret) and the evidence of
D14 is recorded in section 2 of `docs/implementation/FIX-DEP-001-plan.md`: each code service's
successful deployment and health check, the start lines with `service_name`, `environment` and
`version`, the references resolving to `*.railway.internal` (host only), a clean `apply.mjs verify`
(the ceilings included) and a `spend.mjs --write` readout of Fixora Development's spend. No variable
value or credential is ever recorded.
