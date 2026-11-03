import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { definePolicy } from './definition.js';
import {
  type ContractValues,
  type InMemoryPolicySourceOptions,
  type PolicySourceContractHarness,
  createInMemoryPolicySource,
  policySourceContractCases,
} from './testing.js';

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

describe('replaceEntries', () => {
  test('replaces every entry; a bad replacement is refused and leaves the entries as they were', async () => {
    const source = createInMemoryPolicySource({ entries: [{ version }] });
    const next = { ...version, version: 'v2', values: { limit: 7 } };
    source.replaceEntries([{ version: next }]);
    expect(await source.activeVersion('fixture.sample-limit', {}, new Date())).toBe(next);
    expect(() => {
      source.replaceEntries([{ version: next }, { version: next }]);
    }).toThrow('replaceEntries: entry 2 duplicates a policy and scope');
    expect(await source.activeVersion('fixture.sample-limit', {}, new Date())).toBe(next);
    source.replaceEntries([]);
    expect(await source.activeVersion('fixture.sample-limit', {}, new Date())).toBeUndefined();
  });
});

const contractPolicy = definePolicy({
  name: 'fixture.contract-limit',
  owner: 'platform-policy',
  description: 'The policy the PolicySource contract cases ask the in-memory source about.',
  parameters: { limit: 'number', enabled: 'boolean' },
  reasons: ['WITHIN_LIMIT'],
  evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
});

/** The in-memory source under the port-level contract (ADR-0010; FIX-RISK-002 D13, AC-08). */
function inMemoryHarness(): PolicySourceContractHarness<typeof contractPolicy.parameters> {
  const scope = { market: 'fixture-market' };
  const source = createInMemoryPolicySource({ name: 'contract-source', entries: [] });
  let installed = 0;
  return {
    source,
    definition: contractPolicy,
    scope,
    otherPolicy: 'fixture.other-policy',
    values: [
      { limit: 3, enabled: true },
      { limit: 9, enabled: false },
    ],
    honoursAt: false,
    at: () => new Date('2026-11-02T12:00:00.000Z'),
    install: (values: ContractValues) => {
      installed += 1;
      source.replaceEntries([
        {
          scope,
          version: { policy: contractPolicy.name, version: `v${String(installed)}`, values },
        },
      ]);
      return Promise.resolve();
    },
    clear: () => {
      source.replaceEntries([]);
      return Promise.resolve();
    },
    fail: () => {
      source.setUnavailable(new Error('fixture outage'));
      return Promise.resolve();
    },
    restore: () => {
      source.setAvailable();
      return Promise.resolve();
    },
  };
}

describe('policySourceContractCases against the in-memory source', () => {
  const cases = policySourceContractCases(inMemoryHarness());

  test('the suite has seven named cases; the at case is skipped with its reason for a source that ignores at', () => {
    expect(cases).toHaveLength(7);
    expect(Object.isFrozen(cases)).toBe(true);
    expect(cases.filter((item) => item.skip !== undefined).map((item) => item.name)).toEqual([
      'an instant before the installed version applies gives undefined',
    ]);
  });

  for (const item of cases) {
    test.skipIf(item.skip !== undefined)(item.name, () => item.run());
  }

  test('a source that breaks the contract is reported by the case it breaks', async () => {
    const harness = inMemoryHarness();
    const caching: typeof harness = {
      ...harness,
      // a source that keeps answering the first version it saw: the no-caching case must fail
      source: (() => {
        let remembered: unknown;
        return {
          name: 'caching-source',
          async activeVersion(policy, scope, at) {
            remembered ??= await harness.source.activeVersion(policy, scope, at);
            return remembered as never;
          },
        };
      })(),
    };
    const noCaching = policySourceContractCases(caching).find((item) =>
      item.name.startsWith('no caching'),
    );
    await expect(noCaching?.run()).rejects.toThrow(
      'PolicySource contract, "no caching: a change between two calls is seen by the second call"',
    );

    const swallowing: typeof harness = {
      ...harness,
      source: {
        name: 'swallowing-source',
        activeVersion: (policy, scope, at) =>
          harness.source.activeVersion(policy, scope, at).catch(() => undefined),
      },
    };
    const failing = policySourceContractCases(swallowing).find((item) =>
      item.name.startsWith('a failing backing store'),
    );
    await expect(failing?.run()).rejects.toThrow('resolved while its backing store was failing');
  });

  test('a malformed harness is a programming error', () => {
    expect(() => policySourceContractCases({ ...inMemoryHarness(), honoursAt: true })).toThrow(
      'policySourceContractCases: harness must be',
    );
  });
});

test('the shipped testing entry imports no test runner (framework-agnostic contract cases, FIX-RISK-002 D13)', () => {
  const source = readFileSync(new URL('./testing.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/from\s+['"](vitest|jest|node:test)['"]/);
  expect(source).not.toMatch(/import\(['"](vitest|jest|node:test)['"]\)/);
});
