import { next } from '@fixora/eslint-config/next';

// the React hooks and browser rules of the client applications; this package is their shared shell
export default [
  ...next,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  // a library has no pages directory; the Next.js link rule applies to the apps
  { rules: { '@next/next/no-html-link-for-pages': 'off' } },
];
