import { describe, expect, test } from 'vitest';

import { SecretValue } from './secret.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const CREDENTIAL = `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`;
const INSPECT = Symbol.for('nodejs.util.inspect.custom');

describe('SecretValue', () => {
  test('reveal() is the only way to the value', () => {
    const secret = new SecretValue(CREDENTIAL);
    expect(secret.reveal()).toBe(CREDENTIAL);
    expect(Object.keys(secret)).toEqual([]);
    expect(Object.getOwnPropertyNames(secret)).toEqual([]);
    expect(Object.entries(secret)).toEqual([]);
    expect(Object.assign({}, secret)).toEqual({});
    expect(JSON.parse(JSON.stringify({ copy: Object.assign({}, secret) }))).toEqual({ copy: {} });
  });

  test('string conversions are redacted', () => {
    const secret = new SecretValue(CREDENTIAL);
    expect(String(secret)).toBe('[REDACTED]');
    expect(secret.toString()).toBe('[REDACTED]');
    expect(['database url:', secret].join(' ')).toBe('database url: [REDACTED]');
    expect([secret].join()).not.toContain('password');
  });

  test('JSON serialisation is redacted, nested or not', () => {
    const secret = new SecretValue(CREDENTIAL);
    expect(JSON.stringify(secret)).toBe('"[REDACTED]"');
    const serialised = JSON.stringify({ database: { url: secret }, list: [secret] });
    expect(serialised).toBe('{"database":{"url":"[REDACTED]"},"list":["[REDACTED]"]}');
    expect(serialised).not.toContain('password');
  });

  test('Node.js util.inspect and console.log see only the redaction', () => {
    const secret = new SecretValue(CREDENTIAL);
    const hooks = secret as unknown as Record<symbol, unknown>;
    const inspect = hooks[INSPECT];
    expect(typeof inspect).toBe('function');
    expect((inspect as () => string)()).toBe('[REDACTED]');
    expect(Object.prototype.toString.call(secret)).toBe('[object SecretValue]');
  });

  test('wraps any value type without exposing it', () => {
    const numeric = new SecretValue(4242);
    expect(numeric.reveal()).toBe(4242);
    expect([numeric].join()).toBe('[REDACTED]');
    expect(JSON.stringify(numeric)).toBe('"[REDACTED]"');
  });
});
