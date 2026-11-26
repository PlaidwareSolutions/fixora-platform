import { node, testOnly } from '@fixora/eslint-config';

export default [
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  // The package's own test-only entry builds on the adapters' scripted fake (FIX-COM-006 plan D-7);
  // it is itself a `/testing` entry, so the testing-entry ban applies to its importers instead.
  { files: ['src/testing.ts'], ...testOnly },
];
