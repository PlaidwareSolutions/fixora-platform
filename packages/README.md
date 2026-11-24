# packages/

Shared internal libraries consumed by apps, domains and platform code. Package names use the
`@fixora/` scope, are private, and are consumed only through their public entry point
(Repository & Workspace Specification sections 2 and 4). `scripts/validate-workspace.mjs` enforces
the package contract: private ES module, `exports` map, `workspace:*` for internal dependencies,
`catalog:` for external ones, a `tsconfig.json` extending `@fixora/tsconfig`, and the scripts the
root task graph relies on.

| Package                 | Status (FIX-REPO-003) | Contents owned by                                                                                                             |
| ----------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `@fixora/tsconfig`      | implemented           | FIX-REPO-003: strict presets `base`, `library`, `node`; FIX-REPO-002: `next`                                                  |
| `@fixora/eslint-config` | implemented           | FIX-REPO-003: flat presets `base`, `node`, package-boundary rules; FIX-REPO-002: `next`                                       |
| `@fixora/test-utils`    | implemented           | FIX-REPO-003: `FakeClock`, `createDeferred`, Vitest preset                                                                    |
| `@fixora/shared-types`  | implemented           | FIX-REPO-003: `Brand`, JSON types, `assertNever`, `isRecord`                                                                  |
| `@fixora/ui`            | skeleton              | client application requirements (Client Standard section 24)                                                                  |
| `@fixora/design-system` | skeleton              | client application requirements (Client Standard section 24)                                                                  |
| `@fixora/auth-client`   | implemented           | FIX-HO-001: sign-in port, session controller, deep-link store, fixture and identity provider adapters                         |
| `@fixora/api-client`    | implemented           | FIX-HO-001: the client generated from the contract, the typed call, failure classification and the same-key submission runner |
| `@fixora/event-types`   | skeleton              | FIX-EVT-001                                                                                                                   |
| `@fixora/validation`    | skeleton              | not yet assigned in Wave 0                                                                                                    |
| `@fixora/money`         | implemented           | FIX-COM-001: the money value of ADR-0018 (M-14): `Money`, currency table, rates, rounding modes, fee split, allocation, wire  |
| `@fixora/observability` | skeleton              | FIX-OBS-002                                                                                                                   |

A skeleton compiles, typechecks and lints, and exports nothing. Its owning requirement defines its
API; nothing is added ahead of that.

## Package model

- **Compiled packages.** `tsc` emits ESM JavaScript and declarations into `dist/`, and `exports`
  points at `dist/`. Consumers never import source. Turborepo builds dependencies first
  (`^build`) for build, typecheck, lint and test.
- **Browser-safe by default.** `@fixora/tsconfig/library.json` sets `types: []`; only packages
  that run on Node.js extend `node.json`.
- **One version of everything.** External dependencies are declared once in the pnpm catalog in
  `pnpm-workspace.yaml` and referenced as `catalog:`.
- **Tooling is dev-only.** `@fixora/tsconfig`, `@fixora/eslint-config` and `@fixora/test-utils`
  may appear in `devDependencies` only.
- **Dependency direction.** eslint-config depends on nothing internal; tsconfig depends on
  eslint-config (dev); test-utils depends on both (dev); shared-types depends on all three (dev);
  skeletons depend on tsconfig and eslint-config (dev); money depends on tsconfig, eslint-config
  and test-utils (dev) and on nothing at runtime (ADR-0018 M-14). Applications under `apps/` depend on
  packages and are never depended upon (their `exports` is closed; the validator rejects any
  dependency on an application). No cycles.

Standard layout of a TypeScript package:

```text
packages/<name>/
├── package.json          name, private, type module, exports -> dist, scripts, catalog deps
├── tsconfig.json         { "extends": "@fixora/tsconfig/library.json" }
├── tsconfig.build.json   extends ./tsconfig.json, excludes src/**/*.test.ts
├── eslint.config.js      spreads a preset from @fixora/eslint-config
├── vitest.config.ts      defineFixoraTestConfig() from @fixora/test-utils/vitest (when tested)
├── README.md             purpose, owner, boundaries
└── src/
    ├── index.ts          the only public entry point
    └── *.test.ts         tests beside source
```

The client-only packages named in the Client & Experience Architecture Standard (pwa-core,
offline-sync, media-capture, notifications-client) are not part of the workspace specification
and are created by the client requirements that need them.
