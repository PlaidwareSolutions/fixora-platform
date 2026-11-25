import { node, testOnly } from '@fixora/eslint-config';

export default [
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  // FIX-COM-006: the rule fixtures mint provider facts through the payments test-only entry. A
  // `*.test-support.ts` module is test code here: `tsconfig.build.json` leaves it out of `dist/`, and
  // `src/domain/state-machines/sources.test.ts` holds that no production source names it.
  { files: ['src/**/*.test-support.ts'], ...testOnly },
];
