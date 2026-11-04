import { base } from '@fixora/eslint-config';

export default [
  // FIX-HO-001 D1: written by pnpm contracts:generate, never edited by hand
  { ignores: ['src/generated/**'] },
  ...base,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
