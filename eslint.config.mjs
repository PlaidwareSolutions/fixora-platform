// Root ESLint configuration (FIX-REPO-003). Lints repository tooling under scripts/ with the
// shared node preset. Workspace packages lint themselves through their own eslint.config.js,
// so their directories are ignored here.
import { node } from '@fixora/eslint-config';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '.turbo/**',
      'apps/**',
      'domains/**',
      'platform/**',
      'packages/**',
      'contracts/**',
      'tests/**',
    ],
  },
  ...node,
  {
    files: ['scripts/**/*.mjs'],
    rules: {
      // Repository scripts are command-line tools; console output is their interface.
      'no-console': 'off',
    },
  },
];
