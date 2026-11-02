import { node } from '@fixora/eslint-config';

export default [
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
