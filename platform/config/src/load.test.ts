import { describe, expect, test } from 'vitest';

import { ConfigError } from './error.js';
import { field } from './fields.js';
import { type ConfigSource, isMissing, loadSections } from './load.js';
import { SecretValue } from './secret.js';
import { definePublicSection, defineSection } from './section.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const database = defineSection('database', {
  DATABASE_URL: field.string({ owner: 'FIX-TEST-001' }).secret(),
  DATABASE_POOL_SIZE: field.integer({ min: 1, max: 100 }).withDefault(10),
  DATABASE_SCHEMA: field.string().optional(),
});

const flags = defineSection('flags', {
  FLAG_STRICT: field.boolean(),
  FLAG_MODE: field.enum(['fast', 'safe']),
});

const complete: ConfigSource = {
  DATABASE_URL: `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`,
  DATABASE_POOL_SIZE: '25',
  DATABASE_SCHEMA: 'platform',
  FLAG_STRICT: 'true',
  FLAG_MODE: 'safe',
  UNRELATED: 'ignored',
};

function capture(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('isMissing', () => {
  test('treats undefined and the empty string as missing, nothing else', () => {
    expect(isMissing(undefined)).toBe(true);
    expect(isMissing('')).toBe(true);
    expect(isMissing(' ')).toBe(false);
    expect(isMissing('0')).toBe(false);
    expect(isMissing('false')).toBe(false);
  });
});

describe('loadSections', () => {
  test('loads every declared key, typed, and ignores undeclared source keys', () => {
    const { values, summary } = loadSections([database, flags], complete);
    expect(Object.keys(values)).toEqual(['database', 'flags']);
    expect(values.database?.DATABASE_URL).toBeInstanceOf(SecretValue);
    expect((values.database?.DATABASE_URL as SecretValue).reveal()).toBe(complete.DATABASE_URL);
    expect(values.database?.DATABASE_POOL_SIZE).toBe(25);
    expect(values.database?.DATABASE_SCHEMA).toBe('platform');
    expect(values.flags).toEqual({ FLAG_STRICT: true, FLAG_MODE: 'safe' });
    expect(JSON.stringify(values)).not.toContain('UNRELATED');
    expect(summary.keys.map((key) => `${key.section}.${key.key}=${key.status}`)).toEqual([
      'database.DATABASE_URL=set',
      'database.DATABASE_POOL_SIZE=set',
      'database.DATABASE_SCHEMA=set',
      'flags.FLAG_STRICT=set',
      'flags.FLAG_MODE=set',
    ]);
  });

  test('applies defaults and records absent optional keys, never their values', () => {
    const { values, summary } = loadSections([database], {
      DATABASE_URL: 'postgres://example',
      DATABASE_POOL_SIZE: '',
    });
    expect(values.database?.DATABASE_POOL_SIZE).toBe(10);
    expect(values.database).toHaveProperty('DATABASE_SCHEMA', undefined);
    expect(summary.keys).toEqual([
      {
        section: 'database',
        key: 'DATABASE_URL',
        status: 'set',
        secret: true,
        owner: 'FIX-TEST-001',
      },
      {
        section: 'database',
        key: 'DATABASE_POOL_SIZE',
        status: 'default',
        secret: false,
        owner: undefined,
      },
      {
        section: 'database',
        key: 'DATABASE_SCHEMA',
        status: 'absent',
        secret: false,
        owner: undefined,
      },
    ]);
    expect(JSON.stringify(summary)).not.toContain('postgres://example');
  });

  test('reports every missing required key at once (AC-01)', () => {
    const error = capture(() => loadSections([database, flags], {}));
    expect(error.findings.map((finding) => [finding.code, finding.section, finding.key])).toEqual([
      ['CONFIG_MISSING', 'database', 'DATABASE_URL'],
      ['CONFIG_MISSING', 'flags', 'FLAG_STRICT'],
      ['CONFIG_MISSING', 'flags', 'FLAG_MODE'],
    ]);
    expect(error.message).toContain(
      'CONFIG_MISSING [database.DATABASE_URL]: required; expected non-empty text (owner FIX-TEST-001)',
    );
    expect(error.message).toContain(
      'CONFIG_MISSING [flags.FLAG_MODE]: required; expected one of fast, safe',
    );
  });

  test('an empty string counts as missing', () => {
    const error = capture(() => loadSections([flags], { FLAG_STRICT: '', FLAG_MODE: 'fast' }));
    expect(error.findings.map((finding) => `${finding.code}:${finding.key}`)).toEqual([
      'CONFIG_MISSING:FLAG_STRICT',
    ]);
  });

  test('reports malformed values with the expected shape and never the value', () => {
    const error = capture(() =>
      loadSections([database, flags], {
        ...complete,
        DATABASE_POOL_SIZE: 'lots-9f8e7d',
        FLAG_STRICT: 'yes-please-3a2b1c',
        FLAG_MODE: 'turbo-5d4c3b',
      }),
    );
    expect(error.findings.map((finding) => `${finding.code}:${finding.key}`)).toEqual([
      'CONFIG_INVALID:DATABASE_POOL_SIZE',
      'CONFIG_INVALID:FLAG_STRICT',
      'CONFIG_INVALID:FLAG_MODE',
    ]);
    expect(error.message).toContain(
      'CONFIG_INVALID [database.DATABASE_POOL_SIZE]: is not an integer; expected an integer between 1 and 100',
    );
    for (const offending of ['lots-9f8e7d', 'yes-please-3a2b1c', 'turbo-5d4c3b']) {
      expect(error.message).not.toContain(offending);
      expect(JSON.stringify(error.findings)).not.toContain(offending);
    }
  });

  test('never echoes a malformed secret value either', () => {
    const shape = defineSection('shape', { API_TOKEN: field.enum(['a', 'b']).secret() });
    const error = capture(() => loadSections([shape], { API_TOKEN: 'tok_live_not_a_real_token' }));
    expect(error.message).toContain(
      'CONFIG_INVALID [shape.API_TOKEN]: is not an allowed value; expected one of a, b',
    );
    expect(error.message).not.toContain('tok_live');
  });

  test('collects missing and malformed keys in the same run', () => {
    const error = capture(() => loadSections([flags], { FLAG_MODE: 'nope' }));
    expect(error.findings.map((finding) => finding.code)).toEqual([
      'CONFIG_MISSING',
      'CONFIG_INVALID',
    ]);
  });

  test('rejects duplicate section names before reading any value', () => {
    const twin = defineSection('database', { OTHER: field.string() });
    const error = capture(() => loadSections([database, twin], complete));
    expect(error.findings).toEqual([
      {
        code: 'CONFIG_DUPLICATE_SECTION',
        section: 'database',
        key: '*',
        message: 'a section with this name is already part of the configuration',
        owner: undefined,
      },
    ]);
  });

  test('rejects a key declared by two sections before reading any value', () => {
    const clash = defineSection('replica', {
      DATABASE_URL: field.string({ owner: 'FIX-TEST-002' }),
    });
    const error = capture(() => loadSections([database, clash], {}));
    expect(error.findings).toEqual([
      {
        code: 'CONFIG_DUPLICATE_KEY',
        section: 'replica',
        key: 'DATABASE_URL',
        message: 'key is already declared by section database',
        owner: 'FIX-TEST-002',
      },
    ]);
  });

  test('loads public sections through the same path', () => {
    const client = definePublicSection('client', { PUBLIC_FEATURE_PREVIEW: field.boolean() });
    const { values } = loadSections([client], {
      PUBLIC_FEATURE_PREVIEW: 'false',
      DATABASE_URL: 'x',
    });
    expect(values).toEqual({ client: { PUBLIC_FEATURE_PREVIEW: false } });
  });

  test('the result is frozen and deterministic', () => {
    const first = loadSections([database, flags], complete);
    const second = loadSections([database, flags], complete);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.values)).toBe(true);
    expect(Object.isFrozen(first.values.flags)).toBe(true);
    expect(Object.isFrozen(first.summary.keys)).toBe(true);
    expect(first.values.flags).toEqual(second.values.flags);
    expect(first.summary).toEqual(second.summary);
    expect(first).not.toBe(second);
    const mutable = first.values as Record<string, unknown>;
    expect(() => {
      mutable.injected = 'nope';
    }).toThrow(TypeError);
  });
});
