import { node, testOnly } from '@fixora/eslint-config';

export default [
  ...node,
  // Test support by purpose: every file here may build on a package's `/testing` entry.
  testOnly,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
