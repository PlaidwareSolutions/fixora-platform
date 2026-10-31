import { describe, expect, test } from 'vitest';

import { redisSection } from './config.js';

describe('the redis configuration section', () => {
  const spec = redisSection.fields.REDIS_URL.spec;

  test('declares exactly REDIS_URL as a required secret owned by FIX-DATA-005', () => {
    expect(Object.keys(redisSection.fields)).toEqual(['REDIS_URL']);
    expect(redisSection.name).toBe('redis');
    expect(spec.presence).toBe('required');
    expect(spec.secret).toBe(true);
    expect(spec.owner).toBe('FIX-DATA-005');
  });

  test('accepts lower-case redis:// and rediss:// URLs verbatim and refuses everything else, upper-case schemes included, without echoing the value', () => {
    for (const ok of [
      'redis://localhost:6379',
      'redis://:p@host:6379/0',
      'rediss://cache.internal:6380',
    ]) {
      const outcome = spec.parse(ok);
      expect(outcome.ok, ok).toBe(true);
      if (outcome.ok) expect(outcome.value).toBe(ok);
    }
    for (const bad of [
      '',
      '   ',
      'postgres://host/db',
      'http://host',
      'redis://',
      'redis:/host',
      'redis://[bad',
      'REDIS://host',
      'REDISS://host',
      'Rediss://host',
    ]) {
      const outcome = spec.parse(bad);
      expect(outcome.ok, bad).toBe(false);
      if (!outcome.ok && bad.trim() !== '') expect(outcome.reason).not.toContain(bad);
    }
  });
});
