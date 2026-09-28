import { next } from '../../../next.js';

export default [
  ...next,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
];
