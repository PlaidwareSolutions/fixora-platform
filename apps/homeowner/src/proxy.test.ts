import { describe, expect, it } from 'vitest';

import { config } from './proxy';

/** The matcher decides which paths get the security headers; only the exact exclusions are skipped. */
describe('the proxy matcher', () => {
  const source = config.matcher[0]?.source ?? '';
  const matches = (path: string): boolean => new RegExp(`^${source}$`).test(path);

  it('skips only /health, static assets and the favicon', () => {
    for (const path of [
      '/health',
      '/health/live',
      '/_next/static/a.js',
      '/_next/image',
      '/favicon.ico',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('applies to every other path, including ones that merely start with "health"', () => {
    for (const path of [
      '/',
      '/home',
      '/health/x',
      '/healthzzz',
      '/health-check',
      '/healthy/x',
      '/faviconXico',
      '/diagnose/capture',
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });
});
