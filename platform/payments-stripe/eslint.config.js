import { node } from '@fixora/eslint-config';

export default [
  // the compiled test mode run (`port-suite:test-mode`)
  { ignores: ['build/**'] },
  ...node,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
