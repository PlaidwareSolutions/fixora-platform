# @fixora/architecture-tests

The repository-wide architecture suite behind `pnpm test:architecture` (FIX-REPO-005). It enforces
the domain ownership and import rules that the Architecture Constitution (sections 3, 14 and 30),
the Repository & Workspace Specification (sections 6 and 14) and the Initial Deployment
Specification (sections 7 and 35) already define. It decides no policy of its own: every rule cites
its source, and anything the sources leave open is recorded in the implementation record, not
encoded here.

The package is test-time only: `"exports": {}`, no runtime consumer, tooling in `devDependencies`.
It is the CI architecture gate that FIX-DEP-006 wires into the pipeline.

```text
pnpm test:architecture                                  # root: the repository-wide suite (src/suite)
pnpm --filter @fixora/architecture-tests test           # this package's unit and fixture tests (src/lib)
```

## How it works

`src/lib/` scans the workspace and applies the rules; `src/suite/architecture.test.ts` runs them
against the repository, one Vitest test per rule so a failure names the broken rule and lists every
violation.

1. **Discover** every package one level below `apps/`, `domains/`, `platform/`, `packages/`,
   `contracts/` and `tests/`: name, kind, exports-map subpaths, dependency fields, and whether it
   is a web client (it extends `@fixora/tsconfig/next.json`), whether it extends the Node.js
   preset, and the target each exports subpath names (FIX-SEC-001).
2. **Parse** every `.ts .tsx .mts .cts .js .jsx .mjs .cjs` file of those packages with the pinned
   TypeScript compiler, syntax only, no module or type resolution, skipping `node_modules`, `dist`,
   `build`, `coverage`, `.next`, `.turbo` and `.git`. No dependency beyond the workspace catalog is
   used.
3. **Extract** module specifiers from static imports, re-exports, `import type`,
   `import x = require()`, `import('x')` in value and type positions and `require('x')`. Type-only
   imports count: a type import of another domain's repository still couples the two.
4. **Resolve** each specifier to a relative path and its containing package, a Node.js built-in, a
   `@fixora/*` workspace package plus subpath, or a third-party package name.
5. **Rule** functions turn the resolved edges into violations with a stable code, path, line and
   specifier. The workspace validator of FIX-REPO-001 to FIX-REPO-004 is invoked through its
   command-line contract and its findings are mapped to a code of their own.

The suite fails closed. An unreadable manifest, a file the compiler did not parse, a syntax error, a
module specifier that is not a string literal, a `@fixora/*` name no package carries, no domain
package or no source file at all are `ARCH_SCAN_FAILED`, never a pass.

## Codes

| Code                                   | Rule                                                                                                                                                                                                                | Source                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ARCH_DOMAIN_INTERNAL_IMPORT`          | Nothing outside a domain imports its `domain/`, `application/` or `infrastructure/` layers, `src/` or `dist/`; only the exports-map entry points are importable                                                     | Constitution 3.4; Workspace Spec 6; Deployment Spec 7.2 and 35; Data Architecture 29                       |
| `ARCH_DOMAIN_CYCLE`                    | No circular dependency between domain packages, over import edges (public entry points included) and package.json dependencies                                                                                      | Constitution 30; Deployment Spec 7.6 and 35; Workspace Spec 14                                             |
| `ARCH_DOMAIN_EXTERNAL_IMPORT`          | No third-party module in `domains/*/src`; Node.js built-ins, platform and shared packages are permitted; a governed allowlist starts empty                                                                          | Workspace Spec 6 allowed list; Constitution 14.1 and 30; Deployment Spec 35; domain manifests              |
| `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` | No recognisable literal SQL reference in `domains/*/src` to an approved schema other than the domain's own (`platform` included); a static guard, not runtime enforcement (FIX-DATA-003)                            | Constitution 3.2, 3.3 and 30; Data Architecture 4 and 29; Deployment Spec 7.3 and 35; Workspace Spec 14    |
| `ARCH_FOUNDATION_DOMAIN_IMPORT`        | `platform/*` and `packages/*` import no domain package, public entry points included                                                                                                                                | Workspace Spec 6 closed allowed list (FIX-REPO-005 decision D7)                                            |
| `ARCH_CLIENT_DATABASE_IMPORT`          | A web client imports nothing from `platform/database` (created by FIX-DATA-001; the rule holds from now on)                                                                                                         | Workspace Spec 6 forbidden `client -> database`                                                            |
| `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE` | A relative import never leaves its own workspace package                                                                                                                                                            | Workspace Spec 4 and 10; FIX-REPO-003 package contract                                                     |
| `ARCH_BROWSER_SERVER_IMPORT`           | A browser-bound module of a web client imports nothing server-only: the server entry of `@fixora/platform-config`, `platform/database`, a package extending the Node.js preset, or a Node.js built-in (FIX-SEC-001) | Constitution 20.5 and 30; Workspace Spec 6 (`client -> secret`); Deployment Manifest 9; Client Standard 30 |
| `ARCH_BROWSER_ENV_READ`                | A browser-bound module of a web client never reads `process.env` (FIX-SEC-001)                                                                                                                                      | Deployment Manifest 9; FIX-PLAT-001 decision S-1                                                           |
| `ARCH_CLIENT_BUILD_TIME_ENV`           | No source file of a web client names a `NEXT_PUBLIC_` key and its `next.config` declares no `env` property (FIX-SEC-001)                                                                                            | Deployment Manifest 9; FIX-PLAT-001 decision S-1                                                           |
| `ARCH_WORKSPACE_INVALID`               | `scripts/validate-workspace.mjs` passes: the thirteen approved domains, closed exports, no package-level domain dependency, manifests valid                                                                         | Deployment Spec 35 (manifests); FIX-REPO-004 record 2.8                                                    |
| `ARCH_EVENT_CONTRACTS_INVALID`         | The FIX-EVT-001 event contract checker (`platform/events/dist/cli.js validate --json`) passes: no unregistered event contract file, registered events a subset of the catalog, schemas and canonical examples valid | Constitution 30; Workspace Spec 14; Canonical Event Catalog 24 and 25                                      |
| `ARCH_SCAN_FAILED`                     | The scan could not see the whole picture; see above                                                                                                                                                                 | Constitution 23; Operating Manual 18                                                                       |

A violation prints as `CODE [path:line] "specifier": message`.

## Boundaries of this package

- The structural validation of FIX-REPO-001 to FIX-REPO-004 stays in `scripts/validate-workspace.mjs`
  and runs first under `pnpm lint`; this suite invokes it and never duplicates its rules.
- The generic deep-import rule (`@fixora/*/src` and `/dist`) stays in `@fixora/eslint-config`.
- The event contract rules stay in `@fixora/platform-events` (FIX-EVT-001); this suite invokes its
  command-line checker, as it invokes the workspace validator, and maps its findings to
  `ARCH_EVENT_CONTRACTS_INVALID`. `@fixora/platform-events` is a devDependency so `^build` builds
  the checker first.
- Not covered here, with owners: provider SDKs in applications and controllers (FIX-PLAT-008
  adapter conventions, FIX-API-001), CI wiring (FIX-DEP-006), SQL issued by applications, platform
  or shared packages against a domain schema (unowned; recorded by FIX-DATA-003 as finding T6).
- The three browser rules (FIX-SEC-001) are a static, conservative model of what Next.js ships to
  the browser, not a model of its bundler. Roots are the modules whose directive prologue says
  `'use client'`, the `instrumentation-client` entry at the package root or under `src/`, and every
  module under `pages/` or `src/pages/`. From a root the graph follows every static import and
  re-export, `.js` specifiers standing for their `.ts` sources, into the web client's own files
  and, through the exports map (`./dist/<path>.js` to `src/<path>.ts`), into the workspace
  packages it imports. A `'use server'` directive on an intermediate module does not stop the
  walk. Type-only imports are exempt because they are erased. Server-only targets are judged by
  evidence, never by name: the root entry of `platform/config` (its `public` subpath is allowed),
  `platform/database`, any package whose `tsconfig.json` extends `@fixora/tsconfig/node.json`, and
  Node.js built-ins. Anything the graph cannot follow (a relative module that does not exist, a
  workspace subpath without a readable exports target, a target that maps to no source file) is
  `ARCH_SCAN_FAILED`. Known limits: third-party packages are not inspected; a stylesheet, JSON or
  other non-module import is skipped; a value a server component passes to a client component as
  a prop is invisible to import analysis; `globalThis.process` and a key assembled at runtime are
  not recognised; the `env` property of `next.config` is detected in literal object form only.
  Human review of browser-facing code remains required, and `pnpm bundles:check` inspects the
  built output as defence in depth.
- `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` (FIX-DATA-003) is a static guard against recognisable
  literal foreign-schema SQL references, not complete runtime cross-domain enforcement. It reads
  each domain's own schema from `owns.schema` of its manifest and fails closed when that cannot
  be read; it inspects string literals, no-substitution template literals and the static text
  spans of template expressions for a SQL target keyword (`from`, `into`, `update`, `join`,
  `table`, `only`, `truncate`, `lock`) followed by a schema-qualified name, and skips module
  specifiers; bare names fold to lower case, quoted names are taken verbatim. Known limits: SQL
  assembled from fragments or interpolated at runtime, a name consumed through `nextval` or
  another function, and any indirect database construct evade it; human review of every
  repository remains required; database-level enforcement through per-schema roles remains
  deferred (FIX-DATA-001 finding D4, FIX-DATA-002 finding M8).
- How domain modules call one another's public interfaces is not decided here. The suite permits an
  import of another domain's public entry points because the Workspace Specification section 6
  does, and rejects any cycle; the validator's package-level ban between domains stays. Inter-domain
  wiring remains an unresolved architecture decision outside FIX-REPO-005; no ADR was created by
  this requirement, and if resolving the wiring model meets the Architecture Constitution's ADR
  criteria it must be handled through that process by the owning work.

## Adding to the allowlist

`src/lib/allowlist.ts` names the third-party modules a domain's `src/` may import. It is empty. Add
an entry only in the requirement that needs it, with a comment naming that requirement and stating
why the module is a library and not a provider SDK. Provider SDKs are never added; they belong
behind platform adapters (Constitution section 14).

## Provider boundaries (FIX-PLAT-008)

Four additional rules run beside—not instead of—the existing domain, browser, schema and workspace
rules. `pnpm test:architecture` runs the repository suite; `pnpm --filter @fixora/architecture-tests test`
runs scanner unit tests and deliberate-negative temporary fixtures. Existing rules' historical test
counts do not count as new-rule verification.

| Code                                | Scope                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` | All scanned workspace source, including tests/configs/types: exact registered SDK file/literal pairs only                       |
| `ARCH_SCOPED_EXTERNAL_IMPORT`       | Non-test runtime source in three backends, eight named platform packages and `platform/adapters`: classify each external import |
| `ARCH_PROVIDER_ADAPTER_EXPOSED`     | Registered owner exports: concrete SDK/adapter/registered secret identities stay behind dedicated `./server`                    |
| `ARCH_TESTING_ENTRY_IN_RUNTIME`     | Workspace runtime source/export/manifest entry graphs cannot reach test/helper/testing-entry identities                         |

The selected roots are literal in `scoped-external-imports.ts`, not `platform/*`. Known SDK ownership
is global across scanned source; unknown classification is not. The existing domain rule independently
rejects all unclassified external domain imports. Unknown SDKs in unselected shared/client/future
packages or non-src tools are an accepted coverage gap. HTTP calls and vendor behavior hidden inside
libraries require review; external library internals are not scanned.

The initial SDK registry is only `pg`, only literal `pg`, owned by the existing database adapter:
`platform/database/src/pg-driver.ts`, its exact `.test.ts`, and `src/test-support/pg-test-admin.ts`.
Subpaths, sibling tests and another runtime file are forbidden. The database remains Node-only with
its original root exports, public names/type/value/source signature and seven protected SDK/config
edges pinned to the approved baseline. This sole tagged exception affects only the new exposure rule;
it exempts no browser/client/testing/ownership check, and cannot authorize another root or vendor.

New registrations require introducing requirement, accountable owner, reason, exact specifiers/files,
server export and secret-config identities; no glob or directory grant. Library classifications start
empty. Duplicate/overlapping/malformed records fail with `ARCH_SCAN_FAILED`. A human architecture
reviewer—not automation—must approve new classifications/exceptions, with retirement condition for
exceptions. This implementation chooses no new provider/library.

The strict graph preserves source line, literal and import form, follows type edges, literal dynamic
imports/requires, self/cross-workspace exports and cycles. All supported export conditions are unioned,
not first-match. Explicit TS targets, emitted JS-to-source and bare/index mappings require exactly one
source. Wildcards, custom conditions, arrays, escapes, missing/ambiguous targets, aliases (including
inherited tsconfig paths/baseUrl), package imports, visible unsupported loaders/dynamic execution,
assets/JSON/URLs/query/hash targets and symlink/unreadable required paths fail closed. Error witnesses
name the root and intermediate edges. Non-src runtime exports/scripts of selected packages require
review. Existing tool scripts and the exact existing ESLint direct-source exports are documented in
the implementation record. JSON preset exports are configuration, but cannot be imported by a required
source graph. Visible-loader inspection is syntax-based, not whole-program dataflow.

Testing-only status uses the testing export closure C and runtime closure R: explicit tests/helpers
and testing entries are always test-only; C minus R inherits that status; C intersection R remains
runtime and keeps classification. Entering an explicit test identity is a violation, never a way to
remove a path from R. Browser roots and browser type erasure are unchanged; registered server export,
adapter and secret-config identities are additional browser-forbidden targets, including relative
paths. No generated output, dependencies or deployment/worker process is executed by the scanner.
