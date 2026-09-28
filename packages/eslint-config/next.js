// @ts-check
/**
 * @fixora/eslint-config/next - flat ESLint configuration for the Next.js client applications
 * (FIX-REPO-002).
 *
 * `base` plus browser globals, the React hooks rules and the Next.js core-web-vitals rules.
 * Generated Next.js output (`.next/`, `next-env.d.ts`) is never linted. Accessibility linting is
 * not added here; it belongs to the client requirements that introduce real UI.
 */
import nextPlugin from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

import { base } from './index.js';

/** @type {import('eslint').Linter.Config[]} */
export const next = [
  { ignores: ['**/next-env.d.ts'] },
  ...base,
  {
    files: ['**/*.{ts,tsx,js,jsx,mjs}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: {
      '@next/next': nextPlugin,
      'react-hooks': reactHooks,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      ...reactHooks.configs.recommended.rules,
    },
  },
];

export default next;
