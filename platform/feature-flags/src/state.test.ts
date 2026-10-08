import { describe, expect, test } from 'vitest';

import { readFlagState } from './state.js';

describe('readFlagState', () => {
  test('a well-formed state is read as a deep frozen copy in the supplied order', () => {
    const rules = [
      { target: { market: 'm' }, enabled: true as const, percentage: 10 },
      { target: { environment: 'staging', trade: 't', cohort: 'c' }, enabled: false as const },
      { target: {}, enabled: true as const },
    ];
    const state = readFlagState({ flag: 'FIXTURE_FLAG', version: 'r1', rules }, 'FIXTURE_FLAG');
    expect(state).toEqual({ flag: 'FIXTURE_FLAG', version: 'r1', rules });
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state?.rules)).toBe(true);
    expect(Object.isFrozen(state?.rules[0]?.target)).toBe(true);
    expect(state?.rules).not.toBe(rules);
  });

  test('anything that is not exactly a state of this flag is undefined, and reading never throws', () => {
    const rule = { target: {}, enabled: true };
    for (const value of [
      undefined,
      [],
      { flag: 'OTHER', version: 'r1', rules: [rule] },
      { flag: 'FIXTURE_FLAG', version: 'r\u0000', rules: [rule] },
      { flag: 'FIXTURE_FLAG', version: 'r1', rules: {} },
      { flag: 'FIXTURE_FLAG', version: 'r1', rules: [{ target: [], enabled: true }] },
      { flag: 'FIXTURE_FLAG', version: 'r1', rules: [{ target: { market: 1 }, enabled: true }] },
      {
        flag: 'FIXTURE_FLAG',
        version: 'r1',
        rules: [{ target: {}, enabled: true, percentage: -1 }],
      },
      { flag: 'FIXTURE_FLAG', version: 'r1', rules: Array.from({ length: 1001 }, () => rule) },
      new Proxy(
        {},
        {
          ownKeys() {
            throw new Error('fixture trap');
          },
        },
      ),
    ]) {
      expect(readFlagState(value, 'FIXTURE_FLAG')).toBeUndefined();
    }
  });
});
