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
      'no-restricted-imports': ['error', { patterns: [deepImportPattern] }],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-import-type-side-effects': 'error',
    },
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
