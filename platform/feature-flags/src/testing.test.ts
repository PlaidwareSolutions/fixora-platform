import { describe, expect, test } from 'vitest';

import { type InMemoryFlagSourceOptions, createInMemoryFlagSource } from './testing.js';

const state = {
  flag: 'FIXTURE_FLAG',
  version: 'r1',
  rules: [{ target: {}, enabled: true as const }],
};

describe('createInMemoryFlagSource', () => {
  test('answers only the configured flags and counts lookups', async () => {
    const source = createInMemoryFlagSource({ states: [state] });
    expect(source.name).toBe('in-memory-flag-source');
    expect(Object.isFrozen(source)).toBe(true);
    expect(await source.flagState('FIXTURE_FLAG', new Date())).toBe(state);
    expect(await source.flagState('FIXTURE_OTHER', new Date())).toBeUndefined();
    expect(source.lookupCount).toBe(2);
  });

  test('setUnavailable rejects every lookup until setAvailable', async () => {
    const source = createInMemoryFlagSource({ name: 'test-flags', states: [state] });
    const outage = new Error('fixture outage');
    source.setUnavailable(outage);
    await expect(source.flagState('FIXTURE_FLAG', new Date())).rejects.toBe(outage);
    source.setAvailable();
    expect(await source.flagState('FIXTURE_FLAG', new Date())).toBe(state);
    expect(source.name).toBe('test-flags');
  });

  test('a misconfigured state is a programming error', () => {
    for (const options of [
      undefined,
      {},
      { states: [null] },
      { states: [{ ...state, flag: 'bad' }] },
      { states: [state, state] },
    ]) {
      expect(() => createInMemoryFlagSource(options as InMemoryFlagSourceOptions)).toThrow(
        'createInMemoryFlagSource:',
      );
    }
  });
});
