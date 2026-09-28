# @fixora/tsconfig

Shared strict TypeScript presets. Every TypeScript workspace package and application extends one
of them; the workspace validator rejects a package whose `tsconfig.json` does not, and checks that
each deployable extends the preset for its kind.

| Preset         | Extends        | Use it for                                                                           |
| -------------- | -------------- | ------------------------------------------------------------------------------------ |
| `base.json`    | none           | strictness and module contract only; the other presets build on it                   |
| `library.json` | `base.json`    | compiled shared packages: emits ESM plus declarations to `dist/`, no Node.js globals |
| `node.json`    | `library.json` | packages and backend deployables that run on the Node.js runtime                     |
| `next.json`    | `base.json`    | the five Next.js client applications (FIX-REPO-002)                                  |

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

`next.json` keeps every strictness option of `base.json` and adds only what Next.js requires of a
bundled application: `jsx: preserve`, `module: esnext` with `moduleResolution: bundler` (so client
code is bundled rather than resolved as Node.js modules and relative imports need no extension),
the DOM libraries, `noEmit`, `incremental`, `allowJs`, `resolveJsonModule`, `esModuleInterop` and
the `next` language-service plugin. A client's `tsconfig.json` declares its own `include` and
`exclude` so `next build` finds nothing to rewrite:

```json
{
  "extends": "@fixora/tsconfig/next.json",
  "include": [
    "next-env.d.ts",
    "next.config.ts",
    "src/**/*.ts",
    "src/**/*.tsx",
    ".next/types/**/*.ts"
  ],
  "exclude": ["node_modules"]
}
```

Tests in `test/` compile fixtures with the real `tsc`: a clean library passes, unchecked index
access and exact optional properties fail, a relative import without an extension fails, a clean
Next.js component passes under `next.json`, a component with a type-only import written without
`import type`, an unchecked index and an `undefined` optional fails under `next.json`, and the base
preset is asserted free of TypeScript 7 removals.
