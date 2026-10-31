// @ts-check
/**
 * @fixora/eslint-config - shared ESLint flat configurations (FIX-REPO-003).
 *
 * `base`  strict, type-checked TypeScript linting plus the Fixora package-boundary rules.
 * `node`  `base` plus Node.js globals, for packages and tooling that run on the Node.js runtime.
 * `next`  `base` plus browser globals, React hooks and Next.js rules; exported from `./next`
 *         (FIX-REPO-002) so packages that never lint React code do not load those plugins.
 *
 * Domain and layer boundaries (cross-domain repository imports, vendor SDK placement) are owned by
 * the architecture tests of FIX-REPO-005, not by this package.
 */
import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Paths no preset ever lints. */
export const ignores = {
  ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**', '**/.turbo/**', '**/.next/**'],
};

/**
 * Fixora packages are consumed through their public entry point only. Reaching into another
 * package's `src/` or `dist/` bypasses its exports map and its build.
 */
const deepImportPattern = {
  regex: String.raw`^@fixora/[^/]+/(src|dist)(/|$)`,
  message:
    'Import Fixora packages through their public entry point only; deep imports into src/ or dist/ are forbidden.',
};

/**
 * A Fixora package's `/testing` entry (`@fixora/platform-auth/testing`,
 * `@fixora/platform-policy/testing`, `@fixora/platform-feature-flags/testing`,
 * `@fixora/platform-adapters/testing`) carries deterministic fakes and is test-only by contract
 * (FIX-PLAT-004 to FIX-PLAT-008; decision D3 of FIX-PLAT-008). Production code never composes a
 * fake. Static analysis sees static imports, re-exports and literal dynamic imports; a specifier
 * assembled at runtime is outside what any lint rule can prove.
 */
const testingEntryPattern = {
  regex: String.raw`^@fixora/[^/]+/testing$`,
  message:
    'A Fixora package\'s "/testing" entry is test-only; import it from test files and test support only.',
};

/**
 * `no-restricted-imports` sees static imports and re-exports only. The same testing-entry
 * specifier as a string or expression-free template literal in a dynamic `import()` or a
 * `require()` call is caught by these selectors, so a production module cannot compose a fake
 * through a lazy import either. (The esquery regex uses `\u002F` for `/`.)
 */
const testingEntryRegex = String.raw`/^@fixora\u002F[^\u002F]+\u002Ftesting$/`;
const testingEntryLiterals = [
  `Literal[value=${testingEntryRegex}]`,
  `TemplateLiteral[expressions.length=0] > TemplateElement[value.cooked=${testingEntryRegex}]`,
];
const testingEntrySyntax = ['ImportExpression', 'CallExpression[callee.name="require"]'].flatMap(
  (call) =>
    testingEntryLiterals.map((literal) => ({
      selector: `${call} > ${literal}`,
      message: testingEntryPattern.message,
    })),
);

/**
 * Where the testing-entry rule does not apply: test files, `__tests__` directories, a package's
 * top-level `test/`, `tests/` or `test-support/` directory, its `src/test-support/` directory (the
 * repository's place for a package's own test helpers, as in `platform/audit` and
 * `platform/database`) and test configuration. Paths are relative to the package that runs
 * `eslint .`, so a nested `src/tests/` route or any other folder is production code and stays
 * covered. A package whose purpose is test support (`packages/test-utils`)
 * spreads `testOnly` in its own config instead.
 */
const testFiles = [
  '**/*.test.{ts,tsx,mts,cts,js,mjs,cjs}',
  '**/*.spec.{ts,tsx,mts,cts,js,mjs,cjs}',
  '**/__tests__/**',
  'test/**',
  'tests/**',
  'test-support/**',
  'src/test-support/**',
  '**/vitest.config.{ts,mts,cts,js,mjs}',
];

/** The rule set of test-only code: the deep-import ban stays, the testing-entry ban does not. */
const testOnlyRules = {
  'no-restricted-imports': ['error', { patterns: [deepImportPattern] }],
  // No syntax restriction applies to test code; stated as an empty rule, not `off`, so a future
  // selector added to `base` is a deliberate decision here too.
  'no-restricted-syntax': 'error',
};

/**
 * For a package that exists to support tests (`packages/test-utils`): spread after the preset so
 * every file in it may build on a `/testing` entry.
 */
export const testOnly = { rules: testOnlyRules };

/** Config files and plain JavaScript are linted without type information. */
const untypedFiles = ['**/*.{js,mjs,cjs}', '**/*.config.{ts,mts,cts}'];

/** @type {import('eslint').Linter.Config[]} */
export const base = [
  ignores,
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      'no-restricted-imports': ['error', { patterns: [deepImportPattern, testingEntryPattern] }],
      'no-restricted-syntax': ['error', ...testingEntrySyntax],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-import-type-side-effects': 'error',
    },
  },
  {
    files: testFiles,
    rules: testOnlyRules,
  },
  {
    files: untypedFiles,
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
];

/** @type {import('eslint').Linter.Config[]} */
export const node = [
  ...base,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
];

export default base;
