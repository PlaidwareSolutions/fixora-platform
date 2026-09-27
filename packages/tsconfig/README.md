# @fixora/tsconfig

Shared strict TypeScript presets. Every TypeScript workspace package extends one of them; the
workspace validator rejects a package whose `tsconfig.json` does not.

| Preset         | Extends        | Use it for                                                                           |
| -------------- | -------------- | ------------------------------------------------------------------------------------ |
| `base.json`    | none           | strictness and module contract only; the other presets build on it                   |
| `library.json` | `base.json`    | compiled shared packages: emits ESM plus declarations to `dist/`, no Node.js globals |
| `node.json`    | `library.json` | packages that run on the Node.js runtime and may use Node.js APIs                    |

The base preset is written against TypeScript 6 without any option that TypeScript 7 removes
(`baseUrl`, the `node`, `node10` and `classic` module resolutions), so moving to TypeScript 7 is a
version bump. `module` and `moduleResolution` are `nodenext`, which means relative imports carry
explicit `.js` extensions and `import type` is mandatory for type-only imports
(`verbatimModuleSyntax`).

`library.json` sets `types: []` so shared code cannot depend on Node.js globals by accident and
stays browser-safe. It also fixes `rootDir` to `src/` and `outDir` to `dist/` of the extending
package through `${configDir}`, so a package's `tsconfig.json` is one line:

```json
{ "extends": "@fixora/tsconfig/library.json" }
```

and its `tsconfig.build.json` only excludes tests:

```json
{ "extends": "./tsconfig.json", "exclude": ["src/**/*.test.ts"] }
```

Presets for React and Next.js clients arrive with FIX-REPO-002.

Tests in `test/` compile fixtures with the real `tsc`: a clean library passes, unchecked index
access and exact optional properties fail, a relative import without an extension fails, and the
base preset is asserted free of TypeScript 7 removals.
