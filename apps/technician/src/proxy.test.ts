import { describe, expect, it } from 'vitest';

import { config } from './proxy';

/** The matcher decides which paths get the security headers; only the exact exclusions are skipped. */
describe('the proxy matcher', () => {
  const source = config.matcher[0]?.source ?? '';
  const matches = (path: string): boolean => new RegExp(`^${source}$`).test(path);

  it('skips only /health, /sw.js (FIX-TECH-015 D2), static assets and the favicon', () => {
    for (const path of [
      '/health',
      '/sw.js',
      '/_next/static/a.js',
      '/_next/image',
      '/favicon.ico',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('applies to every other path', () => {
    for (const path of [
      '/',
      '/home',
      '/sign-in',
      '/health/x',
      '/healthzzz',
      '/faviconXico',
      '/sw.jsx',
      '/swXjs',
      '/version',
      '/manifest.webmanifest',
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });
});
