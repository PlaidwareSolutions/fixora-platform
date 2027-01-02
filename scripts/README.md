# scripts/

Repository-level tooling. Scripts here are plain Node.js ES modules with **no third-party
dependencies**, so they run before any workspace package exists and cannot drift with
application dependencies. Tests live beside the script they cover and run with Node's built-in
test runner (`pnpm run workspace:test`); shared test fixtures live in `test-support/`. Workspace
packages use Vitest (see `@fixora/test-utils`). Scripts are linted by the root
`eslint.config.mjs` with the shared node preset (`pnpm run lint:root`). The one root
`devDependency` that belongs to this directory, `wrangler`, is a deployment tool invoked by a root
command (`pnpm progress-site:dry-run`); no script imports it.

## validate-workspace.mjs (FIX-REPO-001, extended by FIX-REPO-003, FIX-REPO-002 and FIX-REPO-004)

Validates the monorepo structure and toolchain pins against the Repository & Workspace
Specification, every workspace package manifest against the shared package contract, `apps/`
against the eight approved deployables, and `domains/` against the thirteen approved logical
domains and their manifests. It runs as the first step of `pnpm lint` and can be run directly:

```text
pnpm run workspace:validate            # human-readable, exit 0 on success, 1 on findings
node scripts/validate-workspace.mjs --json
node scripts/validate-workspace.mjs --root <dir>
```

Each finding carries a stable code so CI and humans can act on it without parsing prose:

| Code                             | Meaning                                                             |
| -------------------------------- | ------------------------------------------------------------------- |
| `REPO_ROOT_FILE_MISSING`         | A required root file is absent                                      |
| `REPO_ROOT_FILE_INVALID`         | A required root file cannot be parsed                               |
| `REPO_ROOT_NOT_PRIVATE`          | Root `package.json` is not `private: true`                          |
| `REPO_PACKAGE_MANAGER_PIN`       | `packageManager` is not an exact `pnpm@x.y.z` pin                   |
| `REPO_NODE_PIN`                  | `.nvmrc`, `engines.node` and `devEngines.runtime` disagree          |
| `REPO_PNPM_SETTING`              | A required pnpm setting is missing from `pnpm-workspace.yaml`       |
| `REPO_WORKSPACE_GLOBS`           | `pnpm-workspace.yaml` packages differ from the approved list        |
| `REPO_TOP_LEVEL_DIR_MISSING`     | A required top-level directory is absent                            |
| `REPO_PACKAGE_OUTSIDE_WORKSPACE` | A `package.json` exists outside an approved workspace location      |
| `REPO_PACKAGE_NAME_MISSING`      | A workspace package has no `name`                                   |
| `REPO_PACKAGE_SCOPE`             | A workspace package name is not in the `@fixora/` scope             |
| `REPO_ROOT_SCRIPT_MISSING`       | A root command from the command contract is missing                 |
| `REPO_TURBO_TASK_MISSING`        | A root script delegates to a Turborepo task that `turbo.json` lacks |
| `REPO_GITIGNORE_PATTERN_MISSING` | `.gitignore` lacks an environment-file protection pattern           |

Package-contract codes added by FIX-REPO-003 (`REPO_PACKAGE_NOT_PRIVATE`, `REPO_PACKAGE_TYPE_MODULE`,
`REPO_PACKAGE_EXPORTS_MISSING`, `REPO_PACKAGE_INTERNAL_DEP_PROTOCOL`,
`REPO_PACKAGE_EXTERNAL_DEP_PROTOCOL`, `REPO_PACKAGE_TOOLING_DEP_NOT_DEV`,
`REPO_PACKAGE_SCRIPT_MISSING`, `REPO_PACKAGE_TSCONFIG_EXTENDS`, `REPO_PACKAGE_TSCONFIG_INVALID`,
`REPO_PACKAGE_JSON_INVALID`) are described in `packages/README.md`.

Deployable-application codes added by FIX-REPO-002 (the approved list is `APPROVED_DEPLOYABLES` in
the validator; see `apps/README.md`):

| Code                            | Meaning                                                                |
| ------------------------------- | ---------------------------------------------------------------------- |
| `REPO_APP_UNAPPROVED`           | A directory under `apps/` is not one of the eight approved deployables |
| `REPO_APP_MISSING`              | An approved deployable has no `apps/<dir>/package.json`                |
| `REPO_APP_NAME`                 | A deployable's package name is not the approved name for its directory |
| `REPO_APP_EXPORTS_OPEN`         | A deployable exposes entry points; `exports` must be `{}`              |
| `REPO_APP_AS_DEPENDENCY`        | A workspace package or deployable depends on a deployable              |
| `REPO_APP_TSCONFIG_PRESET`      | A deployable does not extend the TypeScript preset for its kind        |
| `REPO_APP_ENV_TEMPLATE_MISSING` | A deployable has no committed `.env.example`                           |

Domain codes added by FIX-REPO-004 (the approved list is `APPROVED_DOMAINS` in the validator; see
`domains/README.md` for the package contract and the manifest fields):

| Code                              | Meaning                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `REPO_DOMAIN_UNAPPROVED`          | A directory under `domains/` is not one of the thirteen approved domains                               |
| `REPO_DOMAIN_MISSING`             | An approved domain has no `domains/<dir>/package.json`                                                 |
| `REPO_DOMAIN_NAME`                | A domain's package name is not `@fixora/domain-<dir>`                                                  |
| `REPO_DOMAIN_EXPORTS`             | A domain exposes anything other than its two contract entry points                                     |
| `REPO_DOMAIN_DEPENDENCY`          | A domain package depends on another domain package                                                     |
| `REPO_DOMAIN_TSCONFIG_PRESET`     | A domain does not extend the library or node preset                                                    |
| `REPO_DOMAIN_LAYOUT`              | A layer or contract entry is missing, or a file sits outside the approved layer leaves                 |
| `REPO_DOMAIN_MANIFEST_MISSING`    | A domain has no `manifest.yaml`                                                                        |
| `REPO_DOMAIN_MANIFEST_INVALID`    | A manifest is unreadable, misses a required field, has an unknown key or the wrong shape               |
| `REPO_DOMAIN_MANIFEST_IDENTITY`   | A manifest's domain, spec, schema or observability label disagrees with the approved table             |
| `REPO_DOMAIN_MANIFEST_EVENT`      | Published events differ from the registry's events for this owner, or a consumed event is unregistered |
| `REPO_DOMAIN_MANIFEST_DEPENDENCY` | A manifest widens or narrows the fixed dependency vocabulary                                           |
| `REPO_DOMAIN_EVENT_REGISTRY`      | The canonical event registry is missing or unreadable, so manifests cannot be checked                  |

## secret-patterns.mjs and scan-secrets.mjs (FIX-SEC-001)

`scan-secrets.mjs` scans every file in the git index (tracked and staged files, the set a commit
would carry) against the governed secret-leakage patterns of `secret-patterns.mjs`, the
environment-template rules and the file-name rules for environment and key files. It runs as the
second step of `pnpm lint` and can be run directly:

```text
pnpm secrets:scan                      # human-readable; exit 0 clean, 1 findings, 2 cannot read
node scripts/scan-secrets.mjs --json
node scripts/scan-secrets.mjs --root <dir>
```

`scripts/check-conflict-markers.mjs` (2026-12-01) fails when a tracked file carries git conflict
markers (a line starting with seven `<` or `>`, and a seven-`=` separator in such a file). It runs as
the third step of `pnpm lint`:

```text
pnpm conflicts:check                   # exit 0 clean, 1 findings, 2 git could not be asked
```

A finding names a path, a line number, a stable code and a pattern name. It never contains the
matched value, the offending line or any file content. Binary files (a NUL byte within the first
8000 bytes) are counted and skipped. The scan reads the working-tree content of every indexed path
and fails closed when git is unavailable or a file cannot be read.

| Code                             | Meaning                                                                                                                                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECRET_ENV_FILE_TRACKED`        | A tracked `.env` or `.env.<suffix>` other than `.env.example`                                                                                                                                                                         |
| `SECRET_KEY_FILE_TRACKED`        | A tracked `.pem`, `.key`, `.p12` or `.pfx` file                                                                                                                                                                                       |
| `SECRET_TEMPLATE_VALUE`          | A template line that is not a comment, blank, or an empty `KEY=` assignment                                                                                                                                                           |
| `SECRET_TEMPLATE_BUILD_TIME_KEY` | A template names a `NEXT_PUBLIC_` key                                                                                                                                                                                                 |
| `SECRET_PRIVATE_KEY_BLOCK`       | A private-key block header                                                                                                                                                                                                            |
| `SECRET_CREDENTIAL_URL`          | A `postgres`, `postgresql`, `redis`, `rediss`, `mysql`, `mongodb` or `amqp` URL whose authority carries a user name and a password (RFC 3986 user-info characters)                                                                    |
| `SECRET_PROVIDER_TOKEN`          | AWS access key identifier, GitHub token, payment provider secret key, Slack token, Google API key, SendGrid API key, Anthropic API key, Cloudflare API token (`cfut_`, `cfat_`; FIX-DEP-004), JSON web token, npm registry auth token |
| `SECRET_SCAN_FAILED`             | git, the index or a tracked file could not be read; exit 2                                                                                                                                                                            |

The pattern set is representative, not exhaustive, and carries no allowlist or content-based
exemption: a fixture that must look like a credential is assembled at runtime from parts (see
`test-support/secret-samples.mjs`), and every pattern is written so that its own source text does
not match it. A clean run supports exactly one claim: no tracked material matches the governed
patterns. Git history is not scanned. The progress-site output guard keeps its own,
report-specific list.

## check-browser-bundles.mjs (FIX-SEC-001)

Post-build inspection of the files Next.js serves to browsers. For every approved web client
(`APPROVED_DEPLOYABLES` of kind `web` in the validator) it reads `apps/<client>/.next/static` and
rejects:

| Code                         | Meaning                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BUNDLE_SERVER_KEY`          | A server-only configuration key name appears as a whole word: the closed baseline `APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`, `DATABASE_URL` (the runtime section of FIX-PLAT-001 and the database section of FIX-DATA-001) plus every key the root template and the client's template name, minus `PUBLIC_*` keys and `NODE_ENV` |
| `BUNDLE_BUILD_TIME_KEY`      | The `NEXT_PUBLIC_` prefix appears                                                                                                                                                                                                                                                                                                   |
| `BUNDLE_CREDENTIAL_MATERIAL` | A governed content pattern of `secret-patterns.mjs` matches                                                                                                                                                                                                                                                                         |
| `BUNDLE_OUTPUT_MISSING`      | A client has no `.next/static` to inspect; exit 2, never a pass                                                                                                                                                                                                                                                                     |
| `BUNDLE_SCAN_FAILED`         | An output file could not be read; exit 2                                                                                                                                                                                                                                                                                            |

```text
pnpm build && pnpm bundles:check       # exit 0 clean, 1 findings, 2 output missing or unreadable
node scripts/check-browser-bundles.mjs --client apps/homeowner --json
```

Findings name a path and a key or pattern name, never file content. The command is defence in
depth behind the static browser rules of the architecture suite and is not part of `pnpm lint`;
FIX-DEP-006 wires it after the build in continuous integration. Only `.next/static` is read: server
chunks under `.next/server` are not browser output, and a value a server component passes to a
client component at request time is in no static file.

## manifest-yaml.mjs (FIX-REPO-004)

Constrained, dependency-free reader for the block-style YAML subset used by the domain manifests
and the canonical event registry: nested maps, sequences of scalars or of flat maps, plain and
quoted scalars, `[]` and `{}` as explicit empties, comments. Tabs, document markers, anchors,
aliases, tags, block scalars, non-empty flow collections, multi-line scalars, duplicate keys and
bare scalar documents are rejected with a `YamlSubsetError` that names the line. `pnpm-workspace.yaml`
is outside the subset (quoted keys) and keeps its own minimal reader in the validator.

## railway/ (FIX-DEP-001, FIX-DEP-002)

`railway/apply.mjs plan|apply|verify` applies `deploy/railway/development.json` to the Railway
Development project through the `railway` CLI. Every mode first runs `railway link` for the
manifest's workspace, project and environment (local CLI state only), then refuses unless
`railway status --json` names that project and workspace, the environment belongs to the project,
and the CLI's link record for exactly the repository root (never an inherited ancestor link) holds
those IDs. `verify` makes no change on Railway. `railway/rules.mjs` is the one rule set the manifest
test and `verify` share, including the monitored budget (a `usageLimit` is refused: Railway limits
are per workspace and the workspace is shared with other clients' projects) and each service's
CPU and memory ceilings (`deploy.limitOverride.containers`), which `apply` writes and `verify`
checks for drift. `apply` writes each service's settings, ceilings, region and variables as one
JSON patch, keyed by service ID, on the stdin of `railway environment edit` (CLI 5.71.0 ignores
`--service-config` whenever stdin is not a terminal) and fails unless Railway answers that it
committed the patch; every other call gets empty stdin. It never calls `railway scale`: a new
service starts in the workspace's default region (`sfo`), which the patch removes. `apply.mjs` never
calls `railway usage`. `railway/manifest.test.mjs` proves each rule with a deliberate violation and
never calls the CLI. No output carries a variable value.

FIX-DEP-004 (D8, D12) amends the ingress rule. `readLive` returns each service's domains by
hostname and kind (`custom` or `service`, from `domain list --json`, `networking.customDomains` and
`networking.serviceDomains`, de-duplicated by hostname). A custom domain is allowed only on a public
service and only exactly the hostname `deploy/cloudflare/<environment>.json` binds to its role,
which the manifest repeats as `customDomains`; every Railway-generated domain, every TCP proxy and
every domain on a private service is still `RAILWAY_INGRESS`. Each `customDomains` entry is
`{ hostname, targetPort }`, and a service with one declares `PORT` as a literal port equal to every
`targetPort` (`RAILWAY_PORT`; amended at provisioning, since Railway left a domain created without
`--port` at `targetPort: null`). `apply` creates a missing bound domain with `railway domain <host>
--port <targetPort> --service --project --environment --json`, and updates an existing one whose
live target port differs (`null` included) with `railway domain update <host> --port <targetPort>`
and the same scope, after the settings (which write `PORT`) and before the sources; it reads each
such domain again and stops with exit code 1, connecting nothing, unless the live target port is
the declared one. `verify` reports a missing, `null` or differing target port. `fixora-api`'s `API_CORS_ALLOWED_ORIGINS` must
be exactly the https origins of the bound web roles, or `none` (`RAILWAY_CORS`). The Cloudflare
configuration's own rules must pass before anything runs. With every host `null` the behaviour is
FIX-DEP-001's.

FIX-DEP-002 (D3, D4, D9) makes the environment a parameter: `--environment development|staging`
(default `development`) reads `deploy/railway/<environment>.json`, and the run links its own
directory, the repository root for Development and the git-ignored `.railway-link/<environment>/`
otherwise; a Staging run refuses (exit 2) when its link changed the root's link record or wrote none
for its directory. Edits carry the manifest's own requirement (`FIX-DEP-002 apply <service>` on
Staging). Rules over every manifest together: `RAILWAY_ISOLATION` (each file names its own
environment and owning requirement, no shared-variable reference, no project ID, environment ID or
project name in two files) and the shared `RAILWAY_BUDGET` (`budget.shared`, identical in each
manifest of one budget).

`railway/spend.mjs [--environment <name> | --manifest <path>] [--write [<report>]]` reads the
period-to-date spend of every project in the manifest's budget (by default Fixora Development's and
Fixora Staging's, which share the $50; `railway usage projects --workspace <id> --project <id>
--json`, refused unless it names exactly that manifest's workspace and project; each project's
`createdAt` from `railway list --json`), projects it to the end of the billing period once 24 hours
are observed, and compares both with the $50 monitored budget. A budget shared by several projects (FIX-DEP-002 D9: Development and Staging)
is read project by project, each answer refused unless it names exactly that project, and summed;
an unprovisioned project adds nothing and is named, and the projection waits until every provisioned
project has one. The block keeps its ten keys (`project: Fixora Development and Fixora Staging`) and
the row splits the sum by project. Exit 0 not provisioned (no CLI call while the project ID is `null`) or within
budget, 1 projected over or over budget, 2 usage error, refusal or CLI failure. `--write` replaces
the progress report's `hosting-spend` block and its section 1 "Hosting spend" row in place, nothing
else. It never prints a project outside the budget, the workspace total or name, or raw CLI output;
`railway/spend.test.mjs` covers it with a fake CLI. See `deploy/railway/README.md`.

FIX-DEP-007 (D5, D6) adds `railway/smoke.mjs --environment staging|development [--sha <commit>]`,
the read-only smoke check the engineering lead runs after each merge to `main` that touches a
deployable's watched paths: it refuses a commit that is not on `main` or whose `checks` run failed
or was cancelled, waits for every `<project> - <service>` commit status to be terminal (the combined
status through `gh api --method GET`), then checks the deployments, health and TLS through the edge,
the API contract and CORS, routing (each request ID in the HTTP log of the deployment its status
names, unbound names not resolving), the workers (the deployment of the commit still current and
SUCCESS), the migration gate line and the start line of every backend deployed at the commit
(`railway deployment list --json`, `railway logs <deploymentId> --lines N --json`, after the link
guard of `apply.mjs`; its guard admits no other Railway call). A service a newer `main` commit
deployed is superseded, unless `--rolled-back` with `--sha` says that Staging was put back to that older
commit on purpose; then it is judged by what serves, as Production is. Exit 0 pass, 1 a check failed, 2 refused or ambiguous.
`railway/smoke.test.mjs` proves each refusal and failure with a deliberate case against fakes of
GitHub, Railway, the hosts, TLS and DNS. See "scripts/railway/smoke.mjs" in `deploy/railway/README.md`.

## cloudflare/ (FIX-DEP-004, FIX-DEP-005)

`cloudflare/apply.mjs plan|apply|verify [--environment <name>]` applies
`deploy/cloudflare/<environment>.json` (Development's by default; Staging's from FIX-DEP-002) to the
owner's non-production Cloudflare zone through the Cloudflare REST API v4 over the global `fetch` (no
Wrangler, no dependency). The token comes only from `CLOUDFLARE_API_TOKEN`, goes only in the
`Authorization` header and is never printed. Before any call, the edge baseline must validate with
`validateEdgeBaseline` from the built `@fixora/platform-security` (an unbuilt package refuses, exit 2) and the configuration must pass `cloudflare/rules.mjs`; then the zone guard
(`GET /zones/{id}` answers exactly the configured name, `active`, else exit 2). For each bound host
the records come from Railway's `domain status --json` under the FIX-DEP-001 link guard: the route
CNAME proxied, the ownership TXT and any ACME record DNS only. `apply` writes the D7 TLS settings,
the API cache bypass rule and one DNS batch; it never changes or deletes a record without the
`fixora FIX-DEP-004` comment, never replaces a phase holding a rule it did not write (Cloudflare's
Free Managed Ruleset default is recognised and kept), and writes no WAF rule while OD-SEC-002-02 or
-03 is open (the translator is built and tested offline). `verify` is read-only: TLS, DNS, per-host
overrides (Configuration, Origin, redirect and cache rules, Page Rules, Worker routes), challenges on
the API host, Bot Fight Mode; a 403 on any read is `CLOUDFLARE_SCOPE`, never a pass. Origin
lock-down and the open WAF decisions are reported as standing lines. Exit 0 ok, 1 findings or an
incomplete apply, 2 usage error or guard refusal. Output carries hostnames, record types, setting
names, phases, rule references and codes; never a token, TXT value or record target.
FIX-DEP-002 (D7, D8): each environment binds under its own owner decision (Development
OD-DEP-004-05, Staging OD-DEP-002-01), and one zone may hold several configurations: a sibling's
names are kept by `apply` and skipped by `verify`, the cache phase is the union of every
configuration's rules in one fixed order, and a sibling that breaks its own rules, declares the same
environment, differs in `tls` or `dedicatedNonProduction` or binds a host of this one refuses the
run (`CLOUDFLARE_ZONE_SHARED`, exit 2, before any call).
`cloudflare/cloudflare.test.mjs` proves each `CLOUDFLARE_*` code with a deliberate violation against
an in-memory Cloudflare behind an injected `fetch` and a fake Railway CLI. See
`deploy/cloudflare/README.md`.

`cloudflare/r2.mjs plan|apply|verify|prove` (FIX-DEP-005) applies `deploy/cloudflare/r2/<environment>.json`,
one private R2 bucket per environment, through the same REST API over the global `fetch`.
`cloudflare/r2-rules.mjs` holds its rules and reuses `finding`, `formatFinding` and `webOrigins`
from `cloudflare/rules.mjs`: the CORS origins are derived from the environment's bound web roles and
never written in the R2 file. `plan`, `apply` and `verify` take the administrative token from
`CLOUDFLARE_R2_API_TOKEN` only (a name distinct from the zone token's), sent only in the
`Authorization` header; the account guard reads only the configured bucket, never the bucket list
(R2 not enabled is `R2_NOT_ENABLED`, a permission answer `R2_SCOPE`, anything unclassified exit 2).
The rules run over every file of `deploy/cloudflare/r2/`, not only the target, and pin each bucket
name to `fixora-<environment>-private`, so `apply` never adopts another project's bucket in the
shared account. `apply` creates the bucket when absent, turns the r2.dev managed domain off (first)
and writes the one CORS rule; it never writes lifecycle, never deletes anything and never touches another bucket. `verify` is
read-only. `prove` takes one environment's bucket-scoped keys from `R2_<ENVIRONMENT>_ACCESS_KEY` and
`R2_<ENVIRONMENT>_SECRET_KEY` and imports the built `platform/storage/dist` and
`platform/config/dist` by file path (no root dependency; an unbuilt package, or a built file whose
own import is unbuilt, refuses, exit 2) to run
the signed upload, verification, read and the negatives against the real bucket; `prove --isolation`
sends each environment's keys to the other bucket (`R2_ISOLATION`). Exit 0 ok, 1 findings or a
failed proof, 2 usage error or guard refusal. Output never carries a token, a key, a signed link or
another bucket's name. `cloudflare/r2.test.mjs` proves each `R2_*` code with a deliberate violation
against an in-memory Cloudflare account and R2 endpoint behind an injected `fetch`, with a test
stand-in for the storage functions (the tests run before the build). See
`deploy/cloudflare/README.md`.

## recovery/ (FIX-DATA-006)

`recovery/restore-drill.mjs plan|run|cleanup --environment <development|staging>` rehearses a
PostgreSQL restore without touching the source: it dumps the environment's own database and
restores it into a scratch database `restore_drill_<YYYYMMDDHHMM>` on the same server, marked with a
`COMMENT ON DATABASE`, compares the `platform.schema_versions` rows and every approved-schema
table's row count, runs `migrate --plan` against the copy, drops it (`DROP DATABASE ... WITH
(FORCE)`, only on a marked database whose name matches the pattern) and prints one evidence record.
Any other environment, `production` included, is refused before anything runs. `run` and `cleanup`
pass the link guard of `railway/apply.mjs`, then reach `postgres` and `fixora-api` over `railway
ssh`; each remote script ends with its own `DRILL step=N rc=` line, every call has a 600-second
timeout, and only the drill's own `DRILL` lines and the one `database.migrate.plan` log line are read
from remote output. Exit 0 passed, 1 `RESTORE_DRILL_MISMATCH` or `RESTORE_DRILL_MIGRATION`, 2 usage
error, refusal or inconclusive (`RESTORE_DRILL_ENVIRONMENT`, `RESTORE_DRILL_TARGET`,
`RESTORE_DRILL_STALE`, `RESTORE_DRILL_TOOLING`, `RESTORE_DRILL_DEPLOYING`,
`RESTORE_DRILL_INCONCLUSIVE`, and the link guard's refusal as `RAILWAY_LINK_GUARD`).
`recovery/restore-drill-rules.mjs` holds the pure parts (scripts, parsing, comparisons, codes).
`recovery/restore-drill.test.mjs` proves each guard with a deliberate violation against an in-memory
server and CLI; `recovery/restore-drill.integration.mjs` (`pnpm test:integration:recovery`, run by
CI in the integration step) rehearses the same steps on a real PostgreSQL through the local
transport, on a synthetic source database it creates and drops, and fails closed without
`DATABASE_URL`. See `docs/runbooks/restore-drill.md`.

`recovery/production-restore-rules.mjs` (FIX-PROD-001, preparation) holds the rules of a Production
drill: a restored copy only, never the live database, a typed confirmation, and only the run's own
scratch database dropped (`RESTORE_DRILL_LIVE`, `RESTORE_DRILL_CONFIRMATION`). The command line still
refuses `production`; `recovery/production-restore.integration.mjs` proves the rules on containers
of its own.

## progress-metrics.mjs (governance)

Derives factual development-progress metrics from repository evidence and checks the co-founder
report `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` against them (Operating Manual
section 24). Zero dependencies; git is invoked on the command line.

```text
node scripts/progress-metrics.mjs                 # summary against origin/main (falls back to main)
node scripts/progress-metrics.mjs --json
node scripts/progress-metrics.mjs --main <ref>    # explicit authoritative ref
node scripts/progress-metrics.mjs --check         # compare the report's claims block with evidence
```

Since the owner's decision of 2026-11-29 a pull request that completes a requirement marks it
DONE itself (`docs/implementation/done-in-completing-pr-plan.md`), so the metrics are a pure
function of the commit being checked (`HEAD`; in CI on a pull request, GitHub's merge of it into
current `main`). `DONE` requires both a `**Status:** DONE` requirement file in the checked tree and
an implementation commit whose subject starts with the requirement ID reachable from `HEAD`; on
`main` that is the earlier rule word for word. A merge in progress (`MERGE_HEAD`) is checked as the
merge it will commit. Check failures carry stable codes: `PROGRESS_BASE_INVALID` (`main_sha` is not
a commit on both the checked history and `main`), `PROGRESS_AS_OF_MISMATCH`,
`PROGRESS_COUNT_MISMATCH` (totals and every wave row of sections 3 and 5),
`PROGRESS_DONE_MISMATCH`, `PROGRESS_FALSE_DONE`, `PROGRESS_STATUS_MISMATCH`,
`PROGRESS_NEXT_MISMATCH`, `PROGRESS_COMPLETION_PR_MISMATCH` (a ledger row's
`completed by pull request #N` against the merge that set DONE), `PROGRESS_LEDGER_EVIDENCE_MISSING`,
`PROGRESS_LEDGER_DATE_INVALID` and
`PROGRESS_CLAIMS_BLOCK_MISSING`; evidence discrepancies are `DONE_WITHOUT_REACHABLE_COMMIT`,
`MERGED_COMMIT_WITHOUT_DONE_STATUS`, `DONE_WITHOUT_PLAN_RECORD`, `DONE_WITHOUT_CODE_COMMIT` and
`DONE_STATUS_QUALIFIED` (the last two for a requirement the change makes DONE), `NOT_IN_CATALOG`,
`DONE_REQUIREMENT_FILE_MISSING`, `REQUIREMENT_FILE_MISSING`, `DUPLICATE_REQUIREMENT_FILE`,
`ROLLBACK_INVALID` and `NOT_IMPLEMENTATION_INVALID`. `PROGRESS_REPORT_STALE` was removed on
2026-11-29. On a branch, a finding that `main`'s own state (or the merge base's) also has is printed
as `INHERITED` and does not fail the run; on `main` every finding fails. The same check runs in CI as
the "committed report" test of `progress-metrics.test.mjs`. Every requirement file on main is still
checked when the tree deletes it.

`next` comes from the current wave: the lowest wave with `docs/execution/wave-N/execution-sequence.md`
and a requirement not DONE. It is the first row of that sequence that is NOT STARTED and whose
dependencies are met; a requirement dependency is met when DONE, an `ADR-NNNN` dependency only when
`docs/adr/ADR-NNNN-*.md` at `HEAD` has `**Status:** Accepted`. `last_completed` is the DONE
requirement whose status most recently became DONE on the first-parent history, computed as if the
branch were merged; `--json` lists each DONE requirement's completion commit, date and pull request.

## reconcile.mjs (governance)

```text
node scripts/reconcile.mjs --sync [--pr <N>]           # rewrite every computed part of the report
node scripts/reconcile.mjs --sync --dry-run            # exit 1 if the report would change
node scripts/pre-merge-check.mjs                       # the merge tooling's gate on a PR merged with current main (0/1/2)
node scripts/reconcile.mjs --manifest <file.json>      # the same, plus a batched narrative refresh
```

`--sync` is the one command a completing pull request runs after setting its status. With
`--pr <N>` (the pull request that merges to `main`, the batch pull request when there is one) it
also sets every ledger row the branch makes DONE to `completed by pull request #N on <today>`. It
is never blocked by findings inherited from `main` (they are printed). It it writes the claims block (all keys but `rollbacks`, `not_implementation` and `next_step`),
the "As of `main` commit" and "Last updated" rows and the counts of the section 3 and 5 wave rows,
and after `git merge origin/main` it first resolves a conflict that lies only in those lines or in
ledger rows each side made DONE; any other conflict is refused with its line number.

## release-gates/ (FIX-PROD-007)

```text
node scripts/release-gates/check.mjs [--json] [--root <dir>]   # 0 nothing blocks, 1 blocked, 2 could not read
```

Lists every gate that still refuses Production and every placeholder still unset. It searches the
source, `deploy/`, the edge baseline, the unproven payment cases
(`platform/payments-stripe/src/unproven-cases.json`) and the tools' environment lists (`detect.mjs`), and compares
each find with `register.json` and with the paid-pilot checklist
(`docs/execution/wave-11/paid-pilot-readiness-checklist.md`). A find nobody registered, a register
entry that matches nothing and a checklist row that disagrees all block. So does a wrong count in the
checklist. It is read only, contacts
nothing, needs no secret and prints no code line or value. Its exit code is not a CI check, because open
gates block it. `register-current.test.mjs` is (`pnpm workspace:test`): it runs the same check over this
repository and fails on a line nobody registered, a stale entry or a checklist row that disagrees, never
on an open gate. The other tests use their own small trees.

**When it reports a line that is not in the register:** add a site (file and exact line without
comments, or a setting name) to an entry, or a new entry. The class decides what it means:

| Class        | Meaning                                                                   | Blocks |
| ------------ | ------------------------------------------------------------------------- | ------ |
| `gate`       | Refuses or is unset until a person decides; its checklist row has a state | yes    |
| `permanent`  | One of the two refusals of outline section 5; no other file may use it    | no     |
| `protection` | Stricter in Production on purpose, and meant to stay                      | no     |
| `outside`    | The repository cannot show it, such as an approved policy version         | no     |
| `neutral`    | Matches a search word and refuses nobody                                  | no     |

Every entry has exactly one row in the checklist: a gate in section 3, any other class in section 14.
The record types without a decided keeping period are also compared by name (`deferredClasses` in
`register.json`, every `deferred` id of `platform/retention/src/registry.ts`): a period decided for one
while another is left open is reported, both by name. Add or remove the id there. Other equal lines of one
file are only counted: one removed and another added in the same change goes unnoticed.

A line that refuses by environment cannot be `neutral`; the check says so. It follows a local variable
or small function that holds an environment test inside one file, not across files.

A site marked `support` belongs to a gate and does not hold it open by itself. **When a gate is
lifted,** the same change removes or reclassifies its entry and updates the checklist row with the
evidence. The check cannot see that approved wording replaced a placeholder that stays in the code
for tests, so the reviewer of that change reads the register entry.

## progress-site/ (governance tooling)

Renders the co-founder report `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` into a private,
read-only static website for Cloudflare Workers Static Assets behind Cloudflare Access. The
Markdown report on `main` stays the single source of truth; the output under
`scripts/progress-site/dist/` is derived, git-ignored and never edited by hand, and publishing it
changes no requirement status or count. Zero dependencies, deterministic, fail-closed with
`SITE_*` codes; the report Markdown renderer supports the report's grammar only. Since 2026-10-31
a small Worker (`scripts/progress-site/worker.mjs`) serves `/` and adds a non-authoritative "Live
activity" section read from GitHub (open pull requests, CI results, recent commits, and whether
`main` is ahead of the report's evidence commit); the static report remains the single source of
truth and the page is served unchanged whenever the live section cannot be produced.

```text
pnpm progress-site:build      # render docs/progress/... into scripts/progress-site/dist/
pnpm progress-site:test       # this directory's tests (also run by pnpm test)
pnpm progress-site:dry-run    # pinned wrangler deploy --dry-run; deploys nothing
```

See `scripts/progress-site/README.md` for the failure codes, the Cloudflare configuration that is
applied manually after merge, and the rule that authentication belongs to Cloudflare Access, never
to the site.
