import { describe, expect, it } from 'vitest';

import { config } from './proxy';

/** The matcher decides which paths carry the security headers (review M4). */
const source = config.matcher[0]?.source ?? '';
const matches = (path: string): boolean => new RegExp(`^${source}$`).test(path);

describe('proxy matcher', () => {
  it.each([
    '/',
    '/ops',
    '/ops/cases/1',
    '/nope',
    '/healthzzz',
    '/health-check',
    '/healthy/x',
    '/_next/other',
  ])('carries the headers on %s', (path) => {
    expect(matches(path)).toBe(true);
  });

  it.each([
    '/health',
    '/health/',
    '/health/x',
    '/_next/static/a.js',
    '/_next/image',
    '/favicon.ico',
  ])('leaves %s alone', (path) => {
    expect(matches(path)).toBe(false);
  });

  it('does not treat the dot of favicon.ico as any character', () => {
    expect(matches('/faviconXico')).toBe(true);
  });
});
