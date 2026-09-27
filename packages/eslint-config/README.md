# @fixora/eslint-config

Shared ESLint flat configurations. Every workspace package runs `eslint .` with an
`eslint.config.js` that spreads one of these presets:

| Export | Contents                                                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `base` | recommended JavaScript rules, typescript-eslint strict and stylistic type-checked rules, Fixora rules, Prettier compatibility |
| `node` | `base` plus Node.js globals                                                                                                   |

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
type information.

Domain and layer boundaries (cross-domain repository imports, vendor SDK placement, circular
domain dependencies) are **not** enforced here; they belong to the architecture tests of
FIX-REPO-005. React and Next.js presets arrive with FIX-REPO-002.

Usage in a package:

```js
import { node } from '@fixora/eslint-config';

export default [
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
```

Tests in `test/` run the real ESLint engine against fixtures: clean code passes, deep imports
fail, and console output plus explicit `any` fail.
