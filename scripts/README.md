# scripts/

Repository-level tooling. Scripts here are plain Node.js ES modules with **no third-party
dependencies**, so they run before any workspace package exists and cannot drift with
application dependencies. Tests live beside the script they cover and run with Node's built-in
test runner (`pnpm run workspace:test`); shared test fixtures live in `test-support/`. Workspace
packages use Vitest (see `@fixora/test-utils`). Scripts are linted by the root
`eslint.config.mjs` with the shared node preset (`pnpm run lint:root`).

## validate-workspace.mjs (FIX-REPO-001, extended by FIX-REPO-003)

Validates the monorepo structure and toolchain pins against the Repository & Workspace
Specification, and every workspace package manifest against the shared package contract. It runs
as the first step of `pnpm lint` and can be run directly:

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
