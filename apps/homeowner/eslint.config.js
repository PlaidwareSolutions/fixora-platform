import { next } from '@fixora/eslint-config/next';

export default [
  ...next,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
