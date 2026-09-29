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

## manifest-yaml.mjs (FIX-REPO-004)

Constrained, dependency-free reader for the block-style YAML subset used by the domain manifests
and the canonical event registry: nested maps, sequences of scalars or of flat maps, plain and
quoted scalars, `[]` and `{}` as explicit empties, comments. Tabs, document markers, anchors,
aliases, tags, block scalars, non-empty flow collections, multi-line scalars, duplicate keys and
bare scalar documents are rejected with a `YamlSubsetError` that names the line. `pnpm-workspace.yaml`
is outside the subset (quoted keys) and keeps its own minimal reader in the validator.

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

`DONE` requires both a `**Status:** DONE` requirement file on the main ref and an implementation
commit whose subject starts with the requirement ID reachable from that ref. Commits that exist
only on a feature branch are not reachable and never count. Check failures carry stable codes:
`PROGRESS_REPORT_STALE`, `PROGRESS_COUNT_MISMATCH`, `PROGRESS_DONE_MISMATCH`,
`PROGRESS_FALSE_DONE`, `PROGRESS_STATUS_MISMATCH`, `PROGRESS_NEXT_MISMATCH`,
`PROGRESS_CLAIMS_BLOCK_MISSING`; evidence discrepancies are `DONE_WITHOUT_REACHABLE_COMMIT`,
`MERGED_COMMIT_WITHOUT_DONE_STATUS` and `NOT_IN_CATALOG`.

## progress-site/ (governance tooling)

Renders the co-founder report `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` into a private,
read-only static website for Cloudflare Workers Static Assets behind Cloudflare Access. The
Markdown report on `main` stays the single source of truth; the output under
`scripts/progress-site/dist/` is derived, git-ignored and never edited by hand, and publishing it
changes no requirement status or count. Zero dependencies, deterministic, fail-closed with
`SITE_*` codes; the report Markdown renderer supports the report's grammar only.

```text
pnpm progress-site:build      # render docs/progress/... into scripts/progress-site/dist/
pnpm progress-site:test       # this directory's tests (also run by pnpm test)
pnpm progress-site:dry-run    # pinned wrangler deploy --dry-run; deploys nothing
```

See `scripts/progress-site/README.md` for the failure codes, the Cloudflare configuration that is
applied manually after merge, and the rule that authentication belongs to Cloudflare Access, never
to the site.
