# @fixora/eslint-config

Shared ESLint flat configurations. Every workspace package and application runs `eslint .` with an
`eslint.config.js` that spreads one of these presets:

| Export | Import from                  | Contents                                                                                                                      |
| ------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `base` | `@fixora/eslint-config`      | recommended JavaScript rules, typescript-eslint strict and stylistic type-checked rules, Fixora rules, Prettier compatibility |
| `node` | `@fixora/eslint-config`      | `base` plus Node.js globals                                                                                                   |
| `next` | `@fixora/eslint-config/next` | `base` plus browser globals, React hooks rules and the Next.js core-web-vitals rules (FIX-REPO-002)                           |

Fixora rules in this package stay at the **package boundary**:

- `no-restricted-imports` rejects deep imports into another Fixora package's `src/` or `dist/`.
  Packages are consumed through their public entry point only.
- `no-console` is an error in packages. Repository scripts opt out locally because console output
  is their interface. Platform logging arrives with FIX-PLAT-002.
- `consistent-type-imports` and `no-import-type-side-effects` keep type-only imports explicit,
  matching `verbatimModuleSyntax` in `@fixora/tsconfig`.
- `eqeqeq` always.

Type-checked rules use the typescript-eslint project service, so each package's `tsconfig.json`
must include the files being linted. Plain JavaScript and `*.config.ts` files are linted without
type information. Generated output (`dist/`, `coverage/`, `.next/`, `next-env.d.ts`) is never
linted.

The `next` preset lives in its own entry point so packages that never lint React code do not load
the React and Next.js plugins. It applies the upstream rule severities unchanged: React hooks
violations are errors, most Next.js core-web-vitals findings are warnings. Accessibility linting is
not part of this preset; it belongs to the client requirements that introduce real UI.

Domain and layer boundaries (cross-domain repository imports, vendor SDK placement, circular
domain dependencies) are **not** enforced here; they belong to the architecture tests of
FIX-REPO-005.

Usage in a package:

```js
import { node } from '@fixora/eslint-config';

export default [
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
```

Usage in a Next.js client:

```js
import { next } from '@fixora/eslint-config/next';

export default [
  ...next,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
```

Tests in `test/` run the real ESLint engine against fixtures: clean code passes, deep imports
fail, console output plus explicit `any` fail, a clean React component passes the `next` preset,
and a conditionally called hook plus a raw `<img>` are reported by it.
