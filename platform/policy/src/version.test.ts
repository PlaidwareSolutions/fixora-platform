import { describe, expect, test } from 'vitest';

import { definePolicy } from './definition.js';
import { isUnresolved, readVersion, unresolved } from './version.js';

const POLICY = definePolicy({
  name: 'fixture.sample-limit',
  owner: 'FIX-PLAT-006',
  description: 'Test-only sample policy.',
  parameters: {
    limit: 'integer',
    ratio: 'number',
    enabled: 'boolean',
    label: 'string',
    names: 'string-list',
  },
  reasons: ['OK'],
  evaluate: () => ({ outcome: 'allow', reasons: ['OK'] }),
});

const values = { limit: 5, ratio: 0.5, enabled: true, label: 'x', names: ['a', 'b'] };

describe('unresolved and isUnresolved', () => {
  test('a placeholder names its decision and is frozen', () => {
    const placeholder = unresolved('FD-09');
    expect(placeholder).toEqual({ kind: 'unresolved', decision: 'FD-09' });
    expect(Object.isFrozen(placeholder)).toBe(true);
    expect(isUnresolved(placeholder)).toBe(true);
    expect(isUnresolved({ kind: 'unresolved', decision: 'LEGAL-INSURANCE-2' })).toBe(true);
  });

  test('a decision reference must look like FD-09', () => {
    for (const reference of ['', 'fd-09', 'FD', 'FD 09', 'FD-', `FD-${'9'.repeat(70)}`]) {
      expect(() => unresolved(reference)).toThrow(TypeError);
    }
  });

  test('anything else is not a placeholder', () => {
    for (const value of [
      undefined,
      null,
      5,
      'FD-09',
      { kind: 'unresolved' },
      { kind: 'unresolved', decision: 'fd-09' },
      { kind: 'unresolved', decision: 'FD-09', default: 5 },
      { kind: 'resolved', decision: 'FD-09' },
    ]) {
      expect(isUnresolved(value)).toBe(false);
    }
  });
});

describe('readVersion', () => {
  test('a complete version of the policy is resolved, with frozen copies of its values', () => {
    const names = ['a', 'b'];
    const reading = readVersion(
      { policy: POLICY.name, version: 'v1', values: { ...values, names } },
      POLICY,
    );
    expect(reading).toEqual({ kind: 'resolved', version: 'v1', values });
    if (reading.kind !== 'resolved') throw new Error('expected resolved');
    expect(Object.isFrozen(reading.values)).toBe(true);
    expect(reading.values.names).not.toBe(names);
    expect(Object.isFrozen(reading.values.names)).toBe(true);
  });

  test('every placeholder is listed and nothing resolves', () => {
    const reading = readVersion(
      {
        policy: POLICY.name,
        version: 'v2',
        values: { ...values, limit: unresolved('FD-09'), ratio: unresolved('FD-03') },
      },
      POLICY,
    );
    expect(reading).toEqual({ kind: 'unresolved', version: 'v2', decisions: ['FD-09', 'FD-03'] });
  });

  test('anything that is not exactly a version of this policy is invalid, and the reading never throws', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('fixture trap');
        },
      },
    );
    for (const value of [
      undefined,
      [],
      { policy: 'fixture.other', version: 'v1', values },
      { policy: POLICY.name, version: ' ', values },
      { policy: POLICY.name, version: 'v1\u0000', values },
      { policy: POLICY.name, version: 'v1', values: [] },
      { policy: POLICY.name, version: 'v1', values: { ...values, extra: 1 } },
      { policy: POLICY.name, version: 'v1', values: { ...values, limit: 1.5 } },
      {
        policy: POLICY.name,
        version: 'v1',
        values: { ...values, ratio: Number.POSITIVE_INFINITY },
      },
      { policy: POLICY.name, version: 'v1', values: { ...values, enabled: 'yes' } },
      { policy: POLICY.name, version: 'v1', values: { ...values, label: 'x'.repeat(1001) } },
      { policy: POLICY.name, version: 'v1', values: { ...values, names: ['a', 1] } },
      hostile,
    ]) {
      expect(readVersion(value, POLICY).kind).toBe('invalid');
    }
  });
});
