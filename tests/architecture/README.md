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

| Code                                   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Source                                                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ARCH_DOMAIN_INTERNAL_IMPORT`          | Nothing outside a domain imports its `domain/`, `application/` or `infrastructure/` layers, `src/` or `dist/`; only the exports-map entry points are importable                                                                                                                                                                                                                                                                                                                                                      | Constitution 3.4; Workspace Spec 6; Deployment Spec 7.2 and 35; Data Architecture 29                       |
| `ARCH_DOMAIN_CYCLE`                    | No circular dependency between domain packages, over import edges (public entry points included), package.json dependencies and the ports declared in each manifest (ADR-0011 S4; since FIX-HOME-006); Trust & Risk declares no port                                                                                                                                                                                                                                                                                 | Constitution 30; Deployment Spec 7.6 and 35; Workspace Spec 14                                             |
| `ARCH_DOMAIN_EXTERNAL_IMPORT`          | No third-party module in `domains/*/src`; Node.js built-ins, platform and shared packages are permitted; a governed allowlist starts empty; since FIX-ID-001 a `*.test.<ext>` file may import the test runner `vitest` and nothing else third-party (`DOMAIN_TEST_FILE_ALLOWLIST`)                                                                                                                                                                                                                                   | Workspace Spec 6 allowed list; Constitution 14.1 and 30; Deployment Spec 35; domain manifests              |
| `ARCH_APP_EXTERNAL_IMPORT`             | No third-party module in `apps/*/src` of a deployable extending the Node.js preset; only `*.test.<ext>` files are exempt, because the deployables' builds leave exactly those out of `dist/`; web clients are out of scope; a governed allowlist of its own starts empty (FIX-API-001)                                                                                                                                                                                                                               | Workspace Spec 6 forbidden `controller -> provider SDK`; Constitution 14 and 30; Deployment Spec 35        |
| `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` | No recognisable literal SQL reference in `domains/*/src` to an approved schema other than the domain's own (`platform` included); a static guard, not runtime enforcement (FIX-DATA-003)                                                                                                                                                                                                                                                                                                                             | Constitution 3.2, 3.3 and 30; Data Architecture 4 and 29; Deployment Spec 7.3 and 35; Workspace Spec 14    |
| `ARCH_FOUNDATION_DOMAIN_IMPORT`        | `platform/*` and `packages/*` import no domain package, public entry points included                                                                                                                                                                                                                                                                                                                                                                                                                                 | Workspace Spec 6 closed allowed list (FIX-REPO-005 decision D7)                                            |
| `ARCH_CLIENT_DATABASE_IMPORT`          | A web client imports nothing from `platform/database` (created by FIX-DATA-001; the rule holds from now on)                                                                                                                                                                                                                                                                                                                                                                                                          | Workspace Spec 6 forbidden `client -> database`                                                            |
| `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE` | A relative import never leaves its own workspace package                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Workspace Spec 4 and 10; FIX-REPO-003 package contract                                                     |
| `ARCH_BROWSER_SERVER_IMPORT`           | A browser-bound module of a web client imports nothing server-only: the server entry of `@fixora/platform-config`, `platform/database`, a package extending the Node.js preset, or a Node.js built-in (FIX-SEC-001)                                                                                                                                                                                                                                                                                                  | Constitution 20.5 and 30; Workspace Spec 6 (`client -> secret`); Deployment Manifest 9; Client Standard 30 |
| `ARCH_BROWSER_ENV_READ`                | A browser-bound module of a web client never reads `process.env` (FIX-SEC-001)                                                                                                                                                                                                                                                                                                                                                                                                                                       | Deployment Manifest 9; FIX-PLAT-001 decision S-1                                                           |
| `ARCH_CLIENT_BUILD_TIME_ENV`           | No source file of a web client names a `NEXT_PUBLIC_` key and its `next.config` declares no `env` property (FIX-SEC-001)                                                                                                                                                                                                                                                                                                                                                                                             | Deployment Manifest 9; FIX-PLAT-001 decision S-1                                                           |
| `ARCH_POLICY_BACKDOOR_WRITE`           | No migration, seed or script writes `risk.policy_definitions`, `risk.policy_versions`, `risk.policy_conditions` or `risk.policy_decisions` outside `domains/trust-risk/src/infrastructure/`; a lexical guard over every SQL, shell and JavaScript or TypeScript file of the repository except `docs/` (FIX-RISK-001)                                                                                                                                                                                                 | ADR-0010 PE-21 and Verification                                                                            |
| `ARCH_VENDOR_SDK_SINGLE_MODULE`        | A governed vendor SDK (`@stytch/*`) is imported only by its one adapter module (`packages/auth-client/src/adapters/stytch.ts`), and no web client's source names the vendor outside its composition and configuration modules; lexical, case-insensitive (FIX-HO-001)                                                                                                                                                                                                                                                | Constitution section 14; FIX-HO-001 D16                                                                    |
| `ARCH_DEPLOYABLE_TESTING_IMPORT`       | No module under `apps/<app>/src/` imports a `@fixora/<package>/testing` entry, except test files and `src/test-support/` (FIX-HO-001)                                                                                                                                                                                                                                                                                                                                                                                | FIX-HO-001 D16, AC-17                                                                                      |
| `ARCH_DOMAIN_CROSS_IMPORT`             | No file under `domains/*/src` imports another `@fixora/domain-*` package through any entry point, `.` and `./events` included (FIX-ID-002)                                                                                                                                                                                                                                                                                                                                                                           | ADR-0011 S2 and Verification                                                                               |
| `ARCH_FACADE_TRANSACTION`              | A domain's `src/contracts/public.ts`, and every module it re-exports, takes no `Transaction` from `@fixora/platform-database`: no named, renamed or namespace import, no re-export, no `import()` type (FIX-ID-002)                                                                                                                                                                                                                                                                                                  | ADR-0011 T2 and Verification                                                                               |
| `ARCH_FACADE_ROLE_KEY`                 | No string literal equal to a seeded role key or household-role key (`0007`) in a value or type position of a facade or a module it re-exports; property names and identifiers are not checked (FIX-ID-002)                                                                                                                                                                                                                                                                                                           | ADR-0012 R10; FIX-ID-002 AC-11                                                                             |
| `ARCH_DOMAIN_APPLICATION_IMPORT`       | A domain's optional `./application` entry is imported only from `apps/*/src` of a backend deployable, never from a domain, a platform, shared or test package, a web client or a deployable file outside `src/` (FIX-ID-002)                                                                                                                                                                                                                                                                                         | FIX-ID-002 D5; ADR-0011 composition root                                                                   |
| `ARCH_ROUTE_SINGLE_APPLICATION`        | No module under `apps/*/src` reaches the `./application` entries of two domains through its imports (transitively, type-only imports included), so no route can run two domains' commands in one request transaction; only the composition modules (`src/main.ts`, `src/bootstrap.ts`, `src/routes/index.ts`) and test code may reach several (FIX-ID-002)                                                                                                                                                           | ADR-0011 T1; FIX-ID-002 D5                                                                                 |
| `ARCH_POLICY_PURITY`                   | A non-test module under `domains/*/src/policies/` references no `Date`, `Math.random`, `crypto`, `performance` or `process` and imports only the root entries of `@fixora/platform-policy` and `@fixora/shared-types` and sibling modules in its `policies/` directory (FIX-RISK-002)                                                                                                                                                                                                                                | ADR-0010 PE-23 and Verification                                                                            |
| `ARCH_POLICY_VERSION_WRITE_IMPORT`     | Only the five lifecycle command modules of `domains/trust-risk/src/application/commands/`, the module itself and test files import the policy-version write repository of `domains/trust-risk`, matched by resolved path (FIX-RISK-002)                                                                                                                                                                                                                                                                              | ADR-0010 PE-12 and Verification                                                                            |
| `ARCH_POLICY_DEFINITION_SNAPSHOT`      | `contracts/schemas/policy-definitions.json` equals the code definitions under `domains/*/src/policies/` (read statically, module hashes included) and each `contextSchema` equals its `contracts/schemas/policy-context/` file; no non-test module outside `policies/` imports or calls `definePolicy` (FIX-RISK-002)                                                                                                                                                                                                | ADR-0010 PE-17, PE-25 and Verification                                                                     |
| `ARCH_BULLMQ_IMPORT`                   | `bullmq` (and its subpaths) is imported only by files of `platform/queues`; every other package, test files included, publishes and consumes events through `@fixora/platform-queues` (FIX-ID-004)                                                                                                                                                                                                                                                                                                                   | Constitution vendor SDKs behind adapters; FIX-ID-004 AC-10                                                 |
| `ARCH_ROLE_LITERAL_COMPARISON`         | Outside `domains/customer-identity`, no module under `apps/*/src` or `domains/*/src` (tests and test support included) compares a member named `role`, `roles`, `householdRole` or `household_role` with a string literal: `===`, `!==`, `==`, `!=`, `.includes('<literal>')` or a `switch` with a string `case`; property names, object keys and data assignments pass (FIX-ID-005)                                                                                                                                 | ADR-0012 R10 and Verification; FIX-ID-005 AC-11                                                            |
| `ARCH_MONEY_COLUMN_TYPE`               | In every migration of `platform/database/migrations`, a column named `*_minor` is `bigint NOT NULL` and its table has a `currency text` column with `currency ~ '^[A-Z]{3}$'` and `CONSTRAINT <table>_currency_supported`; no column whose name has `amount`, `price` or `fee` as a word segment or ends in `_minor` is `numeric`, `decimal`, `real`, `double precision`, `float`, `integer` or `smallint`; no column of any name is `money`; lexical, `CREATE TABLE` and `ALTER TABLE ... ADD COLUMN` (FIX-COM-001) | ADR-0018 M-4, M-5, M-15                                                                                    |
| `ARCH_WORKSPACE_INVALID`               | `scripts/validate-workspace.mjs` passes: the thirteen approved domains, closed exports, no package-level domain dependency, manifests valid                                                                                                                                                                                                                                                                                                                                                                          | Deployment Spec 35 (manifests); FIX-REPO-004 record 2.8                                                    |
| `ARCH_SCAN_FAILED`                     | The scan could not see the whole picture; see above                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Constitution 23; Operating Manual 18                                                                       |

A violation prints as `CODE [path:line] "specifier": message`.

## Boundaries of this package

- The structural validation of FIX-REPO-001 to FIX-REPO-004 stays in `scripts/validate-workspace.mjs`
  and runs first under `pnpm lint`; this suite invokes it and never duplicates its rules.
- The generic deep-import rule (`@fixora/*/src` and `/dist`) stays in `@fixora/eslint-config`.
- Provider SDKs in applications and controllers are covered since FIX-API-001 by
  `ARCH_APP_EXTERNAL_IMPORT`: the `src/` of a deployable on the Node.js preset imports no
  third-party module, webhook controllers included because they live in `apps/api/src`
  (FIX-PLAT-008 delivered the adapter conventions and, in `@fixora/eslint-config`, the rule that a
  `/testing` entry is imported only from tests; the proposed ADR of pull request #62 stays parked).
  Only `*.test.<ext>` files are exempt, because the test runner is a third-party module and the
  deployables' builds (`tsconfig.build.json`, `exclude: src/**/*.test.ts`) leave exactly those out
  of `dist/`; a `*.spec.*` file or a `__tests__/` or `test-support/` directory is compiled and
  shipped, so it is covered, and the lint preset's wider test-file list is deliberately not mirrored.
  Web clients are out of scope because their framework is theirs, and the browser rules govern what
  they ship.
- Not covered here, with owners: unregistered event schemas (FIX-EVT-001), CI wiring
  (FIX-DEP-006), SQL issued by applications, platform or shared packages against a domain schema
  (unowned; recorded by FIX-DATA-003 as finding T6), cross-origin policy of the API (unowned;
  recorded by FIX-API-001).
- Known limits of the import scanner, shared by every import rule: a module loaded through a
  `require` obtained from `createRequire(import.meta.url)` is neither recorded nor failed closed,
  because only a call to the bare identifier `require` is recognised; a `/// <reference types="...">`
  directive is not an import edge, so a type-level dependency expressed that way is invisible. Both
  are recorded by FIX-API-001 as scanner follow-ups; human review of a deployable's imports remains
  required.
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
- `ARCH_POLICY_BACKDOOR_WRITE` (FIX-RISK-001 decision D12; ADR-0010 PE-21) is a lexical guard
  that no migration, seed or script creates or changes a policy definition, version, value or
  decision. Unlike the import rules it does not use the package scan: it walks the whole
  repository except the root `docs/` directory and the ignored directories above, reads every
  `.sql`, `.sh` and scanner source file as plain text, and reports a write form (`INSERT INTO`,
  `UPDATE`, `DELETE FROM`, `TRUNCATE` with each listed table, `COPY`, `MERGE INTO`) whose target is
  one of the four `risk` policy tables, schema-qualified, each part bare or double-quoted (an
  escaped quote inside a JavaScript string is read as a quote), in any file outside
  `domains/trust-risk/src/infrastructure/`. A `-- owner: trust-risk` migration is therefore caught
  too, which the owner rule of `db:validate` does not catch. Comments and dollar-quoted bodies are
  read, because a `DO` block in a migration is exactly the back door PE-21 forbids. One statement
  shape is spared: the serialisation bump of the exclusive-activation guard in `0010`, an update of
  the definitions table whose assignment list is exactly `activation_guard = activation_guard + 1`
  followed by `WHERE`, `;` or the end of the text; any other column in the list is reported, and
  widening the exception is a reviewed change to the rule and its test. The rule's own test builds
  its targets from parts at run time, so it needs no exemption. Known limits: SQL assembled or
  interpolated at run time, an unqualified table name and any indirect construct evade it; human
  review remains required. Retention holds are not covered: they are placed by people through
  FIX-RISK-002's commands.
- The three policy rules of FIX-RISK-002 (decisions D15 to D17; ADR-0010 Verification, of which
  FIX-RISK-002 is the single owner) read only the non-test modules directly under
  `domains/*/src/policies/` (the workspace validator keeps that directory flat; none exists in
  Wave 1, so the purity and snapshot rules pass vacuously on the repository).
  `ARCH_POLICY_PURITY` is lexical: a name used as a property name, object key or member passes, a
  type annotation naming `Date` is reported conservatively, and a computed element access on a
  global object is reported because it cannot be checked. `ARCH_POLICY_VERSION_WRITE_IMPORT` sees
  import edges of every form (re-exports and type-only imports included); the same-named domain
  interface under `src/domain/aggregates/` is not matched, and reads go through
  `policy-version-read-repository`. `ARCH_POLICY_DEFINITION_SNAPSHOT` never imports or runs a
  module: a definition module holds exactly one `definePolicy` call whose argument is an object
  literal with literal `name`, `owner`, `parameters` and `reasons`, and exports
  `contextSchema` as a JSON literal; anything else is reported as not statically readable. Its
  `modules` field freezes the definition module and every sibling it reaches through relative
  imports. The rule ties the snapshot to the code; `scripts/contracts/policy-definitions-history.test.mjs`
  (under `pnpm test`, outside the Turbo cache) ties it to `origin/main`, so a merged entry never
  changes or disappears.
- How domain modules call one another is settled by ADR-0011 (Accepted 2026-11-02), and since
  FIX-ID-002 the suite enforces it: a domain imports no other domain package, public entry points
  included (`ARCH_DOMAIN_CROSS_IMPORT`, rule S2); it declares a port under `src/application/ports/`
  that a composition-root adapter implements with the provider's facade. `ARCH_DOMAIN_CYCLE` still
  counts every import and package.json dependency as an edge, and since FIX-HOME-006 (D9) also every
  port a domain declares in its `manifest.yaml` `ports` block (read by `src/lib/ports.ts`, a narrow
  fail-closed reader of that block only; the validator's `REPO_DOMAIN_MANIFEST_PORT` checks each
  port's provider, operation and the `kind: command` allowlist), and it refuses any port Trust & Risk
  declares (S4). The validator's package-level ban between domains stays. The facade rules read each facade and the modules it re-exports
  (`export ... from` a relative path in the same package, transitively) with the TypeScript parser;
  known limits: a `Transaction` reached through a local type alias of another module the facade
  only imports, or a role key assembled at run time, evade them, and review remains required. The
  seeded role keys of `ARCH_FACADE_ROLE_KEY` are held equal to the rows of `0007` by the rule's own
  test.

## Adding to the allowlist

`src/lib/allowlist.ts` names the third-party modules a domain's `src/` may import
(`DOMAIN_EXTERNAL_ALLOWLIST`) and, since FIX-API-001, those the `src/` of a Node.js deployable may
import (`APP_EXTERNAL_ALLOWLIST`). Both are empty. Add an entry only in the requirement that needs
it, with a comment naming that requirement and stating why the module is a library and not a
provider SDK. Provider SDKs are never added to either list; they belong behind platform adapters
(Constitution section 14).
