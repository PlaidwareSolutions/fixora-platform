import { describe, expect, expectTypeOf, test } from 'vitest';

import { ConfigField, type FieldValue, type ParseOutcome, field } from './fields.js';
import type { SecretValue } from './secret.js';

function parsed<T>(outcome: ParseOutcome<T>): T {
  if (!outcome.ok) throw new Error(`expected a parsed value, got: ${outcome.reason}`);
  return outcome.value;
}

function reason<T>(outcome: ParseOutcome<T>): string {
  if (outcome.ok) throw new Error('expected a parse failure');
  return outcome.reason;
}

describe('field.string', () => {
  const text = field.string({ description: 'a name', owner: 'FIX-TEST-000' });

  test('is required, not secret, and keeps the value verbatim', () => {
    expect(text.spec).toMatchObject({
      kind: 'string',
      presence: 'required',
      secret: false,
      defaultValue: undefined,
      description: 'a name',
      owner: 'FIX-TEST-000',
      expected: 'non-empty text',
    });
    expect(parsed(text.spec.parse('fixora-api'))).toBe('fixora-api');
    expect(parsed(text.spec.parse('  padded  '))).toBe('  padded  ');
  });

  test('rejects whitespace-only text', () => {
    expect(reason(text.spec.parse('   '))).toBe('is empty or whitespace only');
    expect(reason(text.spec.parse('\t\n'))).toBe('is empty or whitespace only');
  });
});

describe('field.enum', () => {
  const environment = field.enum(['development', 'staging', 'production']);

  test('accepts exactly the listed values, case-sensitively', () => {
    expect(environment.spec.expected).toBe('one of development, staging, production');
    expect(parsed(environment.spec.parse('staging'))).toBe('staging');
    expect(reason(environment.spec.parse('Staging'))).toBe('is not an allowed value');
    expect(reason(environment.spec.parse('prod'))).toBe('is not an allowed value');
    expect(reason(environment.spec.parse(' staging'))).toBe('is not an allowed value');
  });

  test('infers the union of the listed values', () => {
    expectTypeOf<FieldValue<typeof environment>>().toEqualTypeOf<
      'development' | 'staging' | 'production'
    >();
  });
});

describe('field.integer', () => {
  test('parses safe decimal integers only', () => {
    const count = field.integer();
    expect(count.spec.expected).toBe('an integer');
    expect(parsed(count.spec.parse('0'))).toBe(0);
    expect(parsed(count.spec.parse('42'))).toBe(42);
    expect(parsed(count.spec.parse('-7'))).toBe(-7);
    for (const raw of ['1.5', '1e3', '0x10', '007', '-0', '+1', ' 1', '1_000', 'NaN', 'Infinity']) {
      expect(reason(count.spec.parse(raw))).toBe('is not an integer');
    }
    expect(reason(count.spec.parse('9007199254740993'))).toBe('is outside the safe integer range');
  });

  test('enforces inclusive bounds and describes them', () => {
    const port = field.integer({ min: 1, max: 65535 });
    expect(port.spec.expected).toBe('an integer between 1 and 65535');
    expect(parsed(port.spec.parse('1'))).toBe(1);
    expect(parsed(port.spec.parse('65535'))).toBe(65535);
    expect(reason(port.spec.parse('0'))).toBe('is below the minimum');
    expect(reason(port.spec.parse('65536'))).toBe('is above the maximum');
    expect(field.integer({ min: 0 }).spec.expected).toBe('an integer of at least 0');
    expect(field.integer({ max: 10 }).spec.expected).toBe('an integer of at most 10');
  });
});

describe('field.boolean', () => {
  test('accepts exactly true or false', () => {
    const flag = field.boolean();
    expect(flag.spec.expected).toBe('true or false');
    expect(parsed(flag.spec.parse('true'))).toBe(true);
    expect(parsed(flag.spec.parse('false'))).toBe(false);
    for (const raw of ['TRUE', 'True', '1', '0', 'yes', 'no', 'on', 'off', '']) {
      expect(reason(flag.spec.parse(raw))).toBe('is not true or false');
    }
  });
});

describe('modifiers', () => {
  test('return new fields and leave the original untouched', () => {
    const base = field.string();
    const optional = base.optional();
    const defaulted = base.withDefault('fallback');
    const secret = base.secret();
    expect(base.spec.presence).toBe('required');
    expect(base.spec.secret).toBe(false);
    expect(optional.spec.presence).toBe('optional');
    expect(defaulted.spec).toMatchObject({ presence: 'default', defaultValue: 'fallback' });
    expect(secret.spec.secret).toBe(true);
    expect(secret.spec.presence).toBe('required');
    expect(optional).toBeInstanceOf(ConfigField);
    expect(Object.isFrozen(base.spec)).toBe(true);
  });

  test('optional after a default drops the default', () => {
    const value = field.integer().withDefault(3).optional();
    expect(value.spec).toMatchObject({ presence: 'optional', defaultValue: undefined });
  });

  test('types follow the modifiers', () => {
    expectTypeOf<FieldValue<ReturnType<typeof field.string>>>().toEqualTypeOf<string>();
    expectTypeOf<
      FieldValue<ReturnType<ReturnType<typeof field.string>['optional']>>
    >().toEqualTypeOf<string | undefined>();
    expectTypeOf<
      FieldValue<ReturnType<ReturnType<typeof field.integer>['withDefault']>>
    >().toEqualTypeOf<number>();
    expectTypeOf<
      FieldValue<ReturnType<ReturnType<typeof field.string>['secret']>>
    >().toEqualTypeOf<SecretValue>();
    expectTypeOf<
      FieldValue<ReturnType<ReturnType<ReturnType<typeof field.string>['secret']>['optional']>>
    >().toEqualTypeOf<SecretValue | undefined>();
  });
});
