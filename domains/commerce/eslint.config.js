import { node, testOnly } from '@fixora/eslint-config';

export default [
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  // FIX-COM-006: the rule fixtures mint provider facts through the payments test-only entry. A
  // `*.test-support.ts` module is test code here: `tsconfig.build.json` leaves it out of `dist/`, and
  // the architecture rule ARCH_DOMAIN_TESTING_IMPORT refuses a production module that imports one
  // (or any `/testing` entry), which this lint exemption alone would not catch.
  { files: ['src/**/*.test-support.ts'], ...testOnly },
];
