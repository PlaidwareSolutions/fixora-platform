# tests/

Repository-level test suites that span workspaces: `architecture/`, `integration/`, `contract/`,
`e2e/` and `failure/` (Repository & Workspace Specification section 2). Each suite is a workspace
package under the `tests/*` glob and is populated by the requirement that owns its class. Tests for
repository tooling itself live beside the tooling in `scripts/`.

| Directory       | Package                      | Root command             | Status                                                                                                                                                                                                                                                                                                                                             |
| --------------- | ---------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `architecture/` | `@fixora/architecture-tests` | `pnpm test:architecture` | implemented by **FIX-REPO-005**, extended by FIX-DATA-003 (foreign-schema guard) and FIX-SEC-001 (browser rules); see `architecture/README.md`                                                                                                                                                                                                     |
| `integration/`  |                              | `pnpm test:integration`  | later Wave 0 requirements; the first integration suites (real PostgreSQL: the FIX-DATA-001 baseline suite, the FIX-DATA-002 migration suite and the FIX-DATA-003 transaction suite) live beside their source in `platform/database`, share one guarded test database named by `DATABASE_URL`, run one file at a time, and run through this command |
| `contract/`     |                              | `pnpm test:contract`     | FIX-API-002, FIX-EVT-001                                                                                                                                                                                                                                                                                                                           |
| `e2e/`          |                              | `pnpm test:e2e`          | later requirements                                                                                                                                                                                                                                                                                                                                 |
| `failure/`      |                              |                          | later requirements                                                                                                                                                                                                                                                                                                                                 |

`pnpm test:architecture` runs the architecture suite against the whole repository and is the CI
architecture gate (FIX-DEP-006 wires it). Its Turborepo task depends on `^build` and is never
cached, because its inputs are every source file in the workspace, not the package's own files.
