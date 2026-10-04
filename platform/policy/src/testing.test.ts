import { describe, expect, test } from 'vitest';

import { type InMemoryPolicySourceOptions, createInMemoryPolicySource } from './testing.js';

const version = { policy: 'fixture.sample-limit', version: 'v1', values: { limit: 5 } };

describe('createInMemoryPolicySource', () => {
  test('answers exactly the configured policy and scope, key order ignored, and counts lookups', async () => {
    const source = createInMemoryPolicySource({
      entries: [{ scope: { market: 'm', trade: 't' }, version }],
    });
    expect(source.name).toBe('in-memory-policy-source');
    expect(Object.isFrozen(source)).toBe(true);
    expect(
      await source.activeVersion('fixture.sample-limit', { trade: 't', market: 'm' }, new Date()),
    ).toBe(version);
    expect(
      await source.activeVersion('fixture.sample-limit', { market: 'm' }, new Date()),
    ).toBeUndefined();
    expect(
      await source.activeVersion('fixture.other', { market: 'm', trade: 't' }, new Date()),
    ).toBeUndefined();
    expect(source.lookupCount).toBe(3);
  });

  test('the scope defaults to the empty object', async () => {
    const source = createInMemoryPolicySource({ entries: [{ version }] });
    expect(await source.activeVersion('fixture.sample-limit', {}, new Date())).toBe(version);
  });

  test('setUnavailable rejects every lookup until setAvailable', async () => {
    const source = createInMemoryPolicySource({ name: 'test-source', entries: [{ version }] });
    const outage = new Error('fixture outage');
    source.setUnavailable(outage);
    await expect(source.activeVersion('fixture.sample-limit', {}, new Date())).rejects.toBe(outage);
    source.setAvailable();
    expect(await source.activeVersion('fixture.sample-limit', {}, new Date())).toBe(version);
    expect(source.name).toBe('test-source');
  });

  test('a misconfigured entry is a programming error', () => {
    for (const options of [
      undefined,
      {},
      { entries: [null] },
      { entries: [{ version: { policy: 'Bad Name', version: 'v1', values: {} } }] },
      { entries: [{ scope: [], version }] },
      { entries: [{ version }, { version }] },
    ]) {
      expect(() => createInMemoryPolicySource(options as InMemoryPolicySourceOptions)).toThrow(
        'createInMemoryPolicySource:',
      );
    }
  });
});
