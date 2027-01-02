import { node } from '@fixora/eslint-config';

export default [
  // the compiled label trial (`trial:label-set`)
  { ignores: ['build/**'] },
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
